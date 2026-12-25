import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma, type Post, type PublishAttempt, type SocialAccount } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { hostname } from 'os';
import { PLATFORM_RULES, type PostSimulate, type SocialPlatform } from '@cf/shared';
import { config, runsWorker } from '../../../platform/config';
import { AppError } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { metrics } from '../../../platform/metrics';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { MediaService } from '../../media/public';
import { AccountsService } from './accounts.service';
import type { Handle, UploadInput } from './platforms';
import { PostsService } from './posts.service';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
type Sim = PostSimulate & { crashed?: boolean; timedOut?: boolean; failedOnce?: boolean };
type Full = Post & { attempt: PublishAttempt | null; account: SocialAccount };
type Ev = { at: string; message: string };
/** When this attempt began (its first event), so recovery scans stop at older posts. */
const startedAt = (a: PublishAttempt) => { const t = Date.parse((a.events as Ev[] | null)?.[0]?.at ?? ''); return Number.isNaN(t) ? undefined : new Date(t); };

/** Thrown by the chaos hook: behaves like the process dying (no state written, lease left to expire). */
class SimulatedCrash extends Error {}
const isPermanent = (e: unknown) => {
  const c = (e as { errorClass?: string }).errorClass;
  return c === 'permanent' || c === 'PermanentError' || c === 'BadOutputError' || (e as { code?: string }).code === 'APPROVAL_REQUIRED';
};

/**
 * The publish worker (docs/07 §7.3, FR-PUB-04..08). Postgres is the queue: a post is claimed with a lease
 * (`FOR UPDATE SKIP LOCKED`), at most one per account at a time. Every step writes its durable handle BEFORE the
 * next platform call, so a crash at any point resumes from the saved state; an expired lease is how a crash shows.
 * "Published" is written only with the platform's live post id, and a partial unique index makes a second
 * published attempt for the same version + platform + account impossible.
 */
@Injectable()
export class PublisherService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly owner = `${hostname()}:${process.pid}:${randomBytes(3).toString('hex')}`;
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private readonly inflight = new Set<Promise<void>>();
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly posts: PostsService,
    private readonly media: MediaService,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap() {
    if (!runsWorker) return;
    this.timer = setInterval(() => void this.tick(), config.PUBLISH_TICK_MS);
  }
  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await Promise.allSettled([...this.inflight]);
  }

  /** One scheduler pass: promote due posts, then claim and run as many as the concurrency allows. Exposed for tests. */
  async tick() {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      await this.promote();
      while (this.inflight.size < 3) {
        const id = await this.claim();
        if (!id) break;
        const p = this.run(id).finally(() => this.inflight.delete(p));
        this.inflight.add(p);
      }
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'publish tick failed');
    } finally {
      this.ticking = false;
    }
  }

  /** Waits until nothing is in flight (tests). */
  async drain() { await Promise.allSettled([...this.inflight]); }

  // ───────────────────────── scheduling ─────────────────────────

  /** Suspended / deleted workspaces (ADR-010) publish nothing: their posts wait (and ask a person once reactivated). */
  private async promote() {
    // FR-PUB-04 / CH-12: a slot missed by more than the workspace grace window asks a person; inside it, publish now.
    const missed = await this.prisma.$queryRaw<{ id: string; workspace_id: string }[]>`
      UPDATE posts p SET status = 'needs_decision', version = p.version + 1, updated_at = now(),
        hold_reason = 'Missed its slot at ' || to_char(p.publish_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC while publishing was offline. Publish now or reschedule.'
      FROM workspaces w
      WHERE p.workspace_id = w.id AND w.status = 'active' AND p.status = 'scheduled' AND p.publish_at < now() - make_interval(mins => w.publish_grace_min)
      RETURNING p.id, p.workspace_id`;
    const due = await this.prisma.$queryRaw<{ id: string; workspace_id: string }[]>`
      UPDATE posts SET status = 'queued', version = version + 1, updated_at = now()
      WHERE status = 'scheduled' AND publish_at <= now() AND workspace_id IN (SELECT id FROM workspaces WHERE status = 'active') RETURNING id, workspace_id`;
    const retry = await this.prisma.$queryRaw<{ id: string; workspace_id: string }[]>`
      UPDATE posts SET status = 'queued', hold_reason = NULL, version = version + 1, updated_at = now()
      WHERE status = 'held' AND next_try_at IS NOT NULL AND next_try_at <= now() AND workspace_id IN (SELECT id FROM workspaces WHERE status = 'active') RETURNING id, workspace_id`;
    for (const r of missed) this.posts.changed({ id: r.id, workspaceId: r.workspace_id, status: 'needs_decision' });
    for (const r of [...due, ...retry]) this.posts.changed({ id: r.id, workspaceId: r.workspace_id, status: 'queued' });
  }

  private async claim(): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      WITH c AS (
        SELECT p.id FROM posts p
        WHERE p.status IN ('queued', 'uploading', 'processing')
          AND p.workspace_id IN (SELECT id FROM workspaces WHERE status = 'active') -- suspended / deleted: nothing goes out (ADR-010)
          AND (p.lease_until IS NULL OR p.lease_until < now())
          AND (p.next_try_at IS NULL OR p.next_try_at <= now())
          AND NOT EXISTS (SELECT 1 FROM posts o WHERE o.account_id = p.account_id AND o.id <> p.id AND o.lease_until > now() AND o.status IN ('queued', 'uploading', 'processing'))
        -- docs/23 P6: YouTube's upload quota is shared by every workspace, so when uploads compete the workspace with the
        -- fewest YouTube uploads in the last 24 h goes first (round robin); other platforms and ties keep slot order.
        ORDER BY (CASE WHEN p.platform = 'youtube' THEN (
            SELECT count(*) FROM publish_attempts a JOIN posts q ON q.id = a.post_id
            WHERE q.workspace_id = p.workspace_id AND a.platform = 'youtube' AND a.container_id IS NOT NULL AND a.started_at >= now() - interval '1 day'
          ) ELSE 0 END), p.publish_at NULLS FIRST, p.created_at
        LIMIT 1 FOR UPDATE SKIP LOCKED)
      UPDATE posts SET lease_until = now() + make_interval(secs => ${config.PUBLISH_LEASE_MS / 1000}), lease_owner = ${this.owner}
      FROM c WHERE posts.id = c.id RETURNING posts.id`;
    return rows[0]?.id ?? null;
  }

  private async release(id: string, data: Prisma.PostUpdateManyMutationInput = {}) {
    await this.prisma.post.updateMany({ where: { id, leaseOwner: this.owner }, data: { leaseUntil: null, leaseOwner: null, ...data } });
  }

  // ───────────────────────── one post ─────────────────────────

  private async run(id: string) {
    let post: Full | null = null;
    try {
      post = await this.prisma.post.findUnique({ where: { id }, include: { attempt: true, account: true } });
      if (!post || !['queued', 'uploading', 'processing'].includes(post.status)) return void (await this.release(id));
      await this.advance(post);
    } catch (e) {
      if (e instanceof SimulatedCrash) { logger.warn({ postId: id }, 'simulated publish worker crash'); return; } // nothing written; lease expires
      await this.failure(id, e).catch((err) => logger.error({ err: (err as Error).message, postId: id }, 'could not record a publish failure'));
    }
  }

  private async event(attempt: PublishAttempt, message: string, data: Prisma.PublishAttemptUpdateInput = {}) {
    const events = [...((attempt.events as Ev[]) ?? []), { at: new Date().toISOString(), message }].slice(-50);
    return this.prisma.publishAttempt.update({ where: { id: attempt.id }, data: { ...data, events: events as Prisma.InputJsonValue } });
  }

  private async postStatus(p: Post, status: string, extra: Prisma.PostUpdateManyMutationInput = {}) {
    await this.prisma.post.updateMany({ where: { id: p.id, leaseOwner: this.owner }, data: { status, version: { increment: 1 }, leaseUntil: new Date(Date.now() + config.PUBLISH_LEASE_MS), ...extra } });
    this.posts.changed({ id: p.id, workspaceId: p.workspaceId, status });
  }

  private async advance(p: Full) {
    const platform = p.platform as SocialPlatform;
    const adapter = this.accounts.adapterFor(p.account);
    const ref = this.accounts.ref(p.account);
    const sim = (p.simulate as Sim | null) ?? {};
    const setSim = (patch: Partial<Sim>) => this.prisma.post.update({ where: { id: p.id }, data: { simulate: { ...sim, ...patch } as Prisma.InputJsonValue } });

    // FR-PUB-08 / TC-PUB-05: an account whose token can't be refreshed pauses ITS posts only.
    const token = await this.accounts.accessToken(p.account);
    if (!token) {
      await this.release(p.id, { status: 'held', holdReason: `Reconnect ${p.account.displayName} to publish`, nextTryAt: null, version: { increment: 1 } });
      return this.posts.changed({ id: p.id, workspaceId: p.workspaceId, status: 'held' });
    }
    ref.accessToken = token; // live adapters call the platform with it

    const key = `${p.mediaVersionId}:${platform}:${p.accountId}`;
    let attempt = p.attempt ?? await this.prisma.publishAttempt.create({
      data: { workspaceId: p.workspaceId, postId: p.id, idempotencyKey: key, mediaVersionId: p.mediaVersionId, platform, accountId: p.accountId, tag: `cf:${sha(key).slice(0, 12)}`, events: [{ at: new Date().toISOString(), message: 'Publishing started' }] },
    });
    const handle = (): Handle => ({ containerId: attempt.containerId!, uploadUri: attempt.uploadUri });
    let input: UploadInput | null = null;
    const loadInput = async () => {
      // FR-PUB-03 / TC-PUB-06: re-check the approval and hash the exact bytes we are about to upload.
      const v = await this.prisma.mediaVersion.findUniqueOrThrow({ where: { id: p.mediaVersionId } });
      const ap = await this.posts.approvedOrThrow(v.id);
      const bytes = await this.media.getBuffer(v.assetId);
      if (sha(bytes) !== ap.sha256) throw new AppError(409, 'APPROVAL_REQUIRED', 'The file about to be uploaded does not match the approved version (hash mismatch). Upload stopped.', { mediaVersionId: v.id });
      const caption = `${p.caption}${p.hashtags.length ? `\n\n${p.hashtags.join(' ')}` : ''}`;
      // docs/38 §3.7: Instagram takes the cover with the container (a URL Meta fetches within the hour); YouTube gets it after (applyCover).
      const coverUrl = platform === 'instagram' && !adapter.simulated && p.coverAssetId ? await this.media.signedUrl(p.coverAssetId, 3600).catch(() => null) : null;
      return { tag: attempt.tag, title: p.title, caption: `${caption}\n${attempt.tag}`.trim(), assetId: v.assetId, bytes, visibility: p.visibility, synthetic: p.aiDisclosure, coverUrl };
    };

    if (attempt.state === 'published') return this.finish(p, attempt, attempt.externalPostId!);

    if (attempt.state === 'initiated') {
      // A previous try may have posted before it could save the handle: look for our tag first (docs/07 §7.3).
      if (attempt.attempts > 0 || attempt.containerId) {
        const found = await adapter.findByTag(ref, attempt.tag, startedAt(attempt));
        if (found) return this.finish(p, await this.event(attempt, `Found the post on ${PLATFORM_RULES[platform].name} by its tag: no second upload`), found);
      }
      // FR-PUB-07 / TC-PUB-03: hold at the daily limit with the next slot.
      const lim = await adapter.limits(ref);
      if (lim.max !== null && lim.used >= lim.max) {
        const at = lim.resetsAt ?? new Date(Date.now() + 3600_000);
        attempt = await this.event(attempt, `Daily limit reached (${lim.used}/${lim.max}); holding until ${at.toISOString()}`);
        await this.release(p.id, { status: 'held', holdReason: `Daily limit reached (${lim.used}/${lim.max}), will post at ${at.toISOString()}`, nextTryAt: at, version: { increment: 1 } });
        return this.posts.changed({ id: p.id, workspaceId: p.workspaceId, status: 'held' });
      }
      input = await loadInput();
      // The durable handle is saved BEFORE any bytes are sent.
      const h = await adapter.startUpload(ref, input);
      attempt = await this.event(attempt, `Upload session created (${h.containerId})`, { state: 'uploading', containerId: h.containerId, uploadUri: h.uploadUri, attempts: { increment: 1 } });
      await this.postStatus(p, 'uploading', { error: null });
    }

    if (attempt.state === 'uploading') {
      input ??= await loadInput();
      if (sim.failUpload && !sim.failedOnce) {
        await setSim({ failedOnce: true });
        throw sim.failUpload === 'transient' ? Object.assign(new Error('Simulated network error during upload'), { errorClass: 'transient' }) : Object.assign(new Error('Simulated: the platform rejected the file'), { errorClass: 'permanent' });
      }
      await adapter.upload(ref, handle(), input);
      attempt = await this.event(attempt, 'Upload accepted; the platform is processing the video', { state: 'processing' });
      await this.postStatus(p, 'processing', { dispatchSeq: 0 });
    }

    if (attempt.state === 'processing') {
      const st = await adapter.status(ref, handle());
      if (st.status === 'published') {
        // docs/29 B4: Instagram / Threads report PUBLISHED on the container without the live media id. Find it by our
        // tag; never finish without the real id, and never publish a second time.
        const live = st.externalId ?? await adapter.findByTag(ref, attempt.tag, startedAt(attempt));
        if (live) return this.finish(p, await this.event(attempt, 'The platform reports the post as already published (recovered)'), live);
        await this.event(attempt, 'The platform says the post is live but has not listed it yet; checking again shortly');
        return this.release(p.id, { nextTryAt: new Date(Date.now() + config.PUBLISH_POLL_MS) });
      }
      if (st.status === 'expired' || st.status === 'missing') {
        attempt = await this.event(attempt, `Upload session ${st.status}; a new one will be created`, { state: 'initiated', containerId: null, uploadUri: null });
        return this.release(p.id, { status: 'queued', version: { increment: 1 } });
      }
      if (st.status === 'failed') throw Object.assign(new Error('The platform could not process the video.'), { errorClass: 'permanent' });
      if (st.status !== 'ready') return this.release(p.id, { nextTryAt: new Date(Date.now() + config.PUBLISH_POLL_MS) });
      const timeout = !!sim.timeoutAfterAccept && !sim.timedOut;
      if (timeout) await setSim({ timedOut: true });
      // The caption without re-downloading the file (Facebook takes the text when the Reel is published).
      const caption = `${p.caption}${p.hashtags.length ? `\n\n${p.hashtags.join(' ')}` : ''}\n${attempt.tag}`.trim();
      const res = await adapter.publish(ref, handle(), { timeoutAfterAccept: timeout }, { caption });
      if (sim.crashAfterAccept && !sim.crashed) {
        await setSim({ crashed: true });
        throw new SimulatedCrash('crash after the platform accepted the post'); // CH-09
      }
      return this.finish(p, attempt, res.externalId);
    }
  }

  /** Published = the platform returned the live post id (FR-PUB-05). One transaction for the attempt and the post. */
  private async finish(p: Post, attempt: PublishAttempt, externalId: string) {
    const platform = p.platform as SocialPlatform;
    const account = await this.prisma.socialAccount.findUnique({ where: { id: p.accountId }, select: { platform: true, simulated: true } });
    const permalink = (account ? this.accounts.adapterFor(account) : this.accounts.adapter(platform)).permalink(externalId);
    const events = [...((attempt.events as Ev[]) ?? []), { at: new Date().toISOString(), message: `Published: ${externalId}` }].slice(-50);
    await this.prisma.$transaction(async (tx) => {
      await tx.publishAttempt.update({ where: { id: attempt.id }, data: { state: 'published', externalPostId: externalId, errorClass: null, error: null, events: events as Prisma.InputJsonValue } });
      await tx.post.update({ where: { id: p.id }, data: { status: 'published', externalPostId: externalId, permalink, publishedAt: new Date(), error: null, holdReason: null, nextTryAt: null, leaseUntil: null, leaseOwner: null, dispatchSeq: 0, version: { increment: 1 } } });
    });
    metrics.posts.inc({ platform, outcome: 'published' });
    await this.audit.record({ workspaceId: p.workspaceId, actorKind: 'system', action: 'post.published', targetType: 'post', targetId: p.id, after: { platform, externalId, mediaVersionId: p.mediaVersionId, accountId: p.accountId } });
    this.posts.changed({ id: p.id, workspaceId: p.workspaceId, status: 'published' });
    // After the post is recorded as published, and never able to undo that (a throw here would reach failure()).
    await this.applyCover(p, externalId).catch((e) => logger.warn({ postId: p.id, err: (e as Error).message }, 'post cover step failed'));
  }

  /**
   * docs/38 §3.7: the post's cover picture (Post.coverAssetId), set on platforms that take it after the upload (YouTube
   * thumbnails.set). Never fatal: the video is already live, so a refused cover is written to the attempt's log and
   * audited as post.cover_failed, and the post stays published.
   */
  private async applyCover(p: Post, externalId: string) {
    if (!p.coverAssetId) return;
    const account = await this.prisma.socialAccount.findUnique({ where: { id: p.accountId } });
    if (!account) return;
    const adapter = this.accounts.adapterFor(account);
    if (!adapter.setCover) return;
    const note = async (message: string) => {
      const attempt = await this.prisma.publishAttempt.findUnique({ where: { postId: p.id } });
      if (attempt) await this.event(attempt, message);
    };
    try {
      const asset = await this.media.findInWorkspace(p.coverAssetId, p.workspaceId);
      if (!asset) throw new Error('the cover picture no longer exists');
      const ref = this.accounts.ref(account);
      ref.accessToken = await this.accounts.accessToken(account);
      await adapter.setCover(ref, externalId, { assetId: asset.id, bytes: await this.media.getBuffer(asset.id), mime: asset.mime });
      await note('Cover set');
    } catch (e) {
      const message = (e as Error).message ?? String(e);
      logger.warn({ postId: p.id, err: message }, 'post cover not set');
      await note(`Published, but the cover was not set: ${message}`).catch(() => {});
      await this.audit.record({ workspaceId: p.workspaceId, actorKind: 'system', action: 'post.cover_failed', targetType: 'post', targetId: p.id, after: { platform: p.platform, error: message } }).catch(() => {});
    }
  }

  private async failure(id: string, e: unknown) {
    const p = await this.prisma.post.findUnique({ where: { id }, include: { attempt: true } });
    if (!p) return;
    const message = (e as Error).message ?? String(e);
    const permanent = isPermanent(e);
    const errorClass = (e as { code?: string }).code === 'APPROVAL_REQUIRED' ? 'APPROVAL_REQUIRED' : permanent ? 'permanent' : 'transient';
    const failures = p.dispatchSeq + 1;
    const giveUp = permanent || failures >= config.PUBLISH_MAX_ATTEMPTS;
    if (p.attempt) await this.event(p.attempt, `${giveUp ? 'Failed' : 'Will retry'}: ${message}`, { ...(giveUp ? { state: 'failed' } : {}), errorClass, error: message });
    const next = giveUp ? null : new Date(Date.now() + config.PUBLISH_BACKOFF_MS * 2 ** (failures - 1));
    await this.release(id, { ...(giveUp ? { status: 'failed' } : {}), error: message, nextTryAt: next, dispatchSeq: failures, version: { increment: 1 } });
    if (giveUp) {
      metrics.posts.inc({ platform: p.platform, outcome: 'failed' });
      await this.audit.record({ workspaceId: p.workspaceId, actorKind: 'system', action: 'post.failed', targetType: 'post', targetId: id, after: { errorClass, error: message } });
      this.posts.changed({ id, workspaceId: p.workspaceId, status: 'failed' });
    }
    logger.warn({ postId: id, errorClass, err: message, giveUp }, 'publish attempt failed');
  }
}
