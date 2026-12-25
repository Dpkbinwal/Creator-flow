import { Injectable } from '@nestjs/common';
import { Prisma, type Post, type PublishAttempt } from '@prisma/client';
import {
  PLATFORM_CAN_DELETE, PLATFORM_RULES,
  type AttemptState, type CreatePostsBody, type PostStatus, type PostTarget, type PostView, type PublishAttemptView, type PublishSetupView, type SocialPlatform, type Visibility,
} from '@cf/shared';
import { publishSimulation } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher } from '../../../platform/realtime';
import { settingsOf, touchVideo } from '../../../platform/videos';
import { ApprovalService } from '../../approval/public';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';
import { AccountsService } from './accounts.service';

type Tx = Prisma.TransactionClient;
const EDITABLE: PostStatus[] = ['scheduled', 'queued', 'held', 'needs_decision', 'failed'];
const conflict = (m: string, details?: unknown) => new AppError(409, 'INVALID_TRANSITION', m, details);
export const approvalRequired = (mediaVersionId: string, approvalStatus: string | null, why = 'This version has not been approved by the client.') =>
  new AppError(409, 'APPROVAL_REQUIRED', why, { mediaVersionId, approvalStatus });

/** Posts: create, schedule, edit, retry (FR-PUB-02..07, FR-CAL-01/02). Publishing itself runs in PublisherService. */
@Injectable()
export class PostsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly approvals: ApprovalService,
    private readonly media: MediaService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimePublisher,
  ) {}

  changed(p: { id: string; workspaceId: string; status: string }) {
    this.realtime.workspace(p.workspaceId, { type: 'post.updated', payload: { postId: p.id, status: p.status, at: new Date().toISOString() } });
    // docs/23: the video's status follows its posts (scheduled → published / failed).
    void this.prisma.post.findUnique({ where: { id: p.id }, select: { videoId: true } }).then((r) => touchVideo(this.prisma, r?.videoId)).catch(() => null);
  }

  async views(rows: (Post & { attempt: PublishAttempt | null })[]): Promise<PostView[]> {
    if (!rows.length) return [];
    const [projects, clients, accounts, versions] = await Promise.all([
      this.prisma.project.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.projectId))] } }, select: { id: true, title: true } }),
      this.prisma.client.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.clientId))] } }, select: { id: true, name: true, timezone: true } }),
      this.prisma.socialAccount.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.accountId))] } }, select: { id: true, displayName: true } }),
      this.prisma.mediaVersion.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.mediaVersionId))] } }, select: { id: true, version: true, thumbAssetId: true } }),
    ]);
    return rows.map((p) => {
      const c = clients.find((x) => x.id === p.clientId);
      const v = versions.find((x) => x.id === p.mediaVersionId);
      return {
        id: p.id, projectId: p.projectId, videoId: p.videoId, projectTitle: projects.find((x) => x.id === p.projectId)?.title ?? '', clientId: p.clientId, clientName: c?.name ?? '', runId: p.runId,
        mediaVersionId: p.mediaVersionId, version: v?.version ?? 0, accountId: p.accountId, accountName: accounts.find((x) => x.id === p.accountId)?.displayName ?? '', platform: p.platform as SocialPlatform,
        title: p.title, caption: p.caption, hashtags: p.hashtags, visibility: p.visibility as Visibility, firstComment: p.firstComment, aiDisclosure: p.aiDisclosure,
        coverUrl: p.coverAssetId ? this.media.fileUrl(p.coverAssetId) : null, thumbUrl: v?.thumbAssetId ? this.media.fileUrl(v.thumbAssetId) : null,
        publishAt: p.publishAt?.toISOString() ?? null, status: p.status as PostStatus, holdReason: p.holdReason, nextTryAt: p.nextTryAt?.toISOString() ?? null,
        externalPostId: p.externalPostId, permalink: p.permalink, publishedAt: p.publishedAt?.toISOString() ?? null, error: p.error,
        attempt: p.attempt ? { state: p.attempt.state as AttemptState, attempts: p.attempt.attempts, updatedAt: p.attempt.updatedAt.toISOString() } : null,
        clientTimezone: c?.timezone ?? 'UTC', createdAt: p.createdAt.toISOString(), editable: EDITABLE.includes(p.status as PostStatus) && (!p.attempt || p.attempt.state === 'initiated' || p.attempt.state === 'failed'),
      };
    });
  }

  private async findPost(a: AuthContext, id: string) {
    const p = await this.prisma.post.findFirst({ where: { id, workspaceId: a.workspaceId }, include: { attempt: true } });
    if (!p) throw Errors.notFound('Post');
    return p;
  }
  async get(a: AuthContext, id: string) { return (await this.views([await this.findPost(a, id)]))[0]!; }

  async list(a: AuthContext, q: { from?: string; to?: string; clientId?: string; projectId?: string; videoId?: string; platform?: SocialPlatform; status?: PostStatus; cursor?: string; limit?: number }) {
    const range = q.from || q.to ? { gte: q.from ? new Date(q.from) : undefined, lt: q.to ? new Date(q.to) : undefined } : undefined;
    const where = {
      workspaceId: a.workspaceId, status: q.status ?? { not: 'cancelled' as const }, ...(q.clientId ? { clientId: q.clientId } : {}), ...(q.projectId ? { projectId: q.projectId } : {}), ...(q.videoId ? { videoId: q.videoId } : {}), ...(q.platform ? { platform: q.platform } : {}),
      // A post sits on the calendar at its publish time, or when it was published / created.
      ...(range ? { OR: [{ publishAt: range }, { publishedAt: range }, { publishAt: null, publishedAt: null, createdAt: range }] } : {}),
    };
    if (range || q.projectId || q.videoId) {
      // Calendar / one project / one video: up to 500 in time order (NFR-PERF-02); `truncated` says there are more.
      const rows = await this.prisma.post.findMany({ where, include: { attempt: true }, orderBy: [{ publishAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }, { id: 'asc' }], take: 501 });
      return { items: await this.views(rows.slice(0, 500)), truncated: rows.length > 500, nextCursor: null };
    }
    // Most recent first, keyset-paged (docs/29 §4.3): the cursor is the last post of the previous page.
    const limit = q.limit ?? 100;
    if (q.cursor && !(await this.prisma.post.count({ where: { id: q.cursor, workspaceId: a.workspaceId } }))) throw Errors.validation([{ path: ['cursor'], message: 'Unknown cursor; start again without it.' }]);
    const rows = await this.prisma.post.findMany({
      where, include: { attempt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    return { items: await this.views(page), truncated: false, nextCursor: rows.length > limit ? page[page.length - 1]!.id : null };
  }

  /** Script-based defaults for the publish form (and the run's Publish step), from the video's newest script. */
  async defaults(videoId: string) {
    const s = await this.prisma.script.findFirst({ where: { videoId }, orderBy: [{ createdAt: 'desc' }] });
    const video = await this.prisma.video.findUniqueOrThrow({ where: { id: videoId }, include: { project: true } });
    const p = { title: settingsOf(video.project, video).title };
    // docs/37 phase C: a story's full cut has no script; its caption is the description with the chapter timestamps.
    if (video.storyChapterNo === 0) {
      const story = await this.prisma.story.findUnique({ where: { projectId: video.projectId }, select: { title: true, fullCut: true } });
      const cut = story?.fullCut as { description?: string } | null;
      if (story && cut?.description) {
        const words = story.title.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3).slice(0, 3);
        return { title: story.title.slice(0, 100), caption: cut.description.slice(0, 4500), hashtags: words.map((w) => `#${w.toLowerCase()}`) };
      }
    }
    // docs/34 Phase 5: the newest render's post kit, when one was made, gives the caption and hashtags.
    const newest = await this.prisma.mediaVersion.findFirst({ where: { videoId, master: true }, orderBy: { version: 'desc' }, select: { id: true } });
    const kit = newest ? await this.prisma.postKit.findUnique({ where: { mediaVersionId: newest.id } }) : null;
    if (kit) return { title: (s?.title ?? p.title).slice(0, 100), caption: kit.caption, hashtags: kit.hashtags };
    const words = (s?.title ?? p.title).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3).slice(0, 3);
    return {
      title: (s?.title ?? p.title).slice(0, 100),
      caption: s ? `${s.hook}\n\n${s.cta}`.trim() : p.title,
      hashtags: words.map((w) => `#${w.toLowerCase()}`),
    };
  }

  /** The live approval of a version, if approved AND bound to the version's current hash (FR-PUB-03). */
  async approvedOrThrow(versionId: string) {
    const v = await this.prisma.mediaVersion.findUniqueOrThrow({ where: { id: versionId }, select: { sha256: true } });
    const ap = await this.approvals.liveFor(versionId);
    if (!ap || ap.status !== 'approved') throw approvalRequired(versionId, ap?.status ?? null);
    if (ap.sha256 !== v.sha256) throw approvalRequired(versionId, ap.status, 'The video changed after it was approved.');
    return ap;
  }

  async setup(a: AuthContext, versionId: string): Promise<PublishSetupView> {
    const v = await this.prisma.mediaVersion.findFirst({ where: { id: versionId, workspaceId: a.workspaceId } });
    if (!v) throw Errors.notFound('Media version');
    const p = await this.prisma.project.findUniqueOrThrow({ where: { id: v.projectId }, include: { client: true } });
    const settings = settingsOf(p, await this.prisma.video.findUniqueOrThrow({ where: { id: v.videoId } }));
    const ap = await this.approvals.liveFor(versionId);
    const accounts = await this.prisma.socialAccount.findMany({ where: { workspaceId: a.workspaceId, clientId: p.clientId }, orderBy: { platform: 'asc' } });
    const existing = await this.prisma.post.findMany({ where: { mediaVersionId: versionId, status: { not: 'cancelled' } }, include: { attempt: true } });
    return {
      mediaVersionId: v.id, version: v.version, approved: ap?.status === 'approved' && ap.sha256 === v.sha256, approvalStatus: ap?.status ?? null, approvedBy: ap?.status === 'approved' ? ap.decidedByName : null,
      projectId: p.id, clientId: p.clientId, clientName: p.client.name, clientTimezone: p.client.timezone, projectPlatforms: settings.platforms, publishAt: settings.publishAt?.toISOString() ?? null,
      defaults: await this.defaults(v.videoId), accounts: await this.accounts.views(accounts), existing: await this.views(existing),
      thumbUrl: v.thumbAssetId ? this.media.fileUrl(v.thumbAssetId) : null, durationMs: v.durationMs,
    };
  }

  /** Field limits per platform (FR-PUB-02). Errors use the request path so the form can show them in place. */
  validate(platform: SocialPlatform, t: Pick<PostTarget, 'title' | 'caption' | 'hashtags' | 'visibility' | 'firstComment'>, i: number) {
    const r = PLATFORM_RULES[platform];
    const issues: { path: (string | number)[]; message: string }[] = [];
    if (r.titleMax !== null && !t.title?.trim()) issues.push({ path: ['targets', i, 'title'], message: `${r.name} needs a title.` });
    if (r.titleMax !== null && (t.title?.length ?? 0) > r.titleMax) issues.push({ path: ['targets', i, 'title'], message: `${r.name} titles are at most ${r.titleMax} characters.` });
    const full = `${t.caption}${t.hashtags.length ? ' ' + t.hashtags.join(' ') : ''}`;
    if (full.length > r.captionMax) issues.push({ path: ['targets', i, 'caption'], message: `${r.name} allows ${r.captionMax} characters including hashtags (this has ${full.length}).` });
    if (t.hashtags.length > r.hashtagsMax) issues.push({ path: ['targets', i, 'hashtags'], message: `${r.name} allows at most ${r.hashtagsMax} hashtag${r.hashtagsMax === 1 ? '' : 's'}.` });
    if (!r.visibilities.includes(t.visibility as Visibility)) issues.push({ path: ['targets', i, 'visibility'], message: `${r.name} supports: ${r.visibilities.join(', ')}.` });
    if (t.firstComment && !r.firstComment) issues.push({ path: ['targets', i, 'firstComment'], message: `${r.name} does not support a first comment.` });
    return issues;
  }

  async create(a: AuthContext, versionId: string, body: CreatePostsBody) {
    const v = await this.prisma.mediaVersion.findFirst({ where: { id: versionId, workspaceId: a.workspaceId } });
    if (!v) throw Errors.notFound('Media version');
    await this.approvedOrThrow(v.id); // TC-PUB-01
    if (body.simulate && !publishSimulation) throw Errors.validation([{ path: ['simulate'], message: 'Fault injection is only available on simulated platforms.' }]);
    const p = await this.prisma.project.findUniqueOrThrow({ where: { id: v.projectId } });
    const accounts = await this.prisma.socialAccount.findMany({ where: { id: { in: body.targets.map((t) => t.accountId) }, workspaceId: a.workspaceId } });
    const issues = body.targets.flatMap((t, i) => {
      const acc = accounts.find((x) => x.id === t.accountId);
      if (!acc) return [{ path: ['targets', i, 'accountId'], message: 'Account not found.' }];
      if (acc.clientId !== p.clientId) return [{ path: ['targets', i, 'accountId'], message: "This account belongs to another client." }];
      if (acc.status === 'disconnected') return [{ path: ['targets', i, 'accountId'], message: `${acc.displayName} is disconnected. Connect it first.` }];
      return this.validate(acc.platform as SocialPlatform, t, i);
    });
    if (issues.length) throw Errors.validation(issues);
    if (new Set(body.targets.map((t) => t.accountId)).size !== body.targets.length) throw Errors.validation([{ path: ['targets'], message: 'Each account can be used once.' }]);
    const created = await this.prisma.$transaction(async (tx) => {
      const out: string[] = [];
      for (const t of body.targets) {
        const acc = accounts.find((x) => x.id === t.accountId)!;
        out.push(await this.insert(tx, { workspaceId: a.workspaceId, projectId: p.id, videoId: v.videoId, clientId: p.clientId, runId: null, mediaVersionId: v.id, accountId: acc.id, platform: acc.platform as SocialPlatform, createdBy: a.userId, simulate: body.simulate ?? null, needsReconnect: acc.status === 'needs_reconnect' ? acc.displayName : null }, t));
      }
      return out;
    }).catch((e) => {
      if ((e as { code?: string }).code === 'P2002') throw new AppError(409, 'CONFLICT', 'A post for this version already exists on one of these accounts. Edit or cancel it instead.');
      throw e;
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'post.create', targetType: 'media_version', targetId: v.id, after: { postIds: created, platforms: body.targets.length }, ip: a.ip });
    const rows = await this.prisma.post.findMany({ where: { id: { in: created } }, include: { attempt: true } });
    for (const r of rows) this.changed(r);
    return { items: await this.views(rows) };
  }

  /** Insert one post (also used by the run's Publish step, inside its transaction). */
  async insert(tx: Tx, base: { id?: string; workspaceId: string; projectId: string; videoId: string; clientId: string; runId: string | null; mediaVersionId: string; accountId: string; platform: SocialPlatform; createdBy: string | null; simulate: object | null; needsReconnect: string | null }, t: Pick<PostTarget, 'title' | 'caption' | 'hashtags' | 'visibility' | 'firstComment' | 'publishAt' | 'coverAssetId'> & { aiDisclosure?: boolean }) {
    const when = t.publishAt ? new Date(t.publishAt) : null;
    const future = !!when && when.getTime() > Date.now() + 1000;
    const status: PostStatus = base.needsReconnect ? 'held' : future ? 'scheduled' : 'queued';
    const row = await tx.post.create({
      data: {
        ...(base.id ? { id: base.id } : {}), workspaceId: base.workspaceId, projectId: base.projectId, videoId: base.videoId, clientId: base.clientId, runId: base.runId, mediaVersionId: base.mediaVersionId, accountId: base.accountId, platform: base.platform,
        title: t.title ?? null, caption: t.caption ?? '', hashtags: (t.hashtags ?? []).map((h) => (h.startsWith('#') ? h : `#${h}`)), visibility: t.visibility ?? 'public', firstComment: t.firstComment ?? null, aiDisclosure: t.aiDisclosure ?? true,
        coverAssetId: t.coverAssetId ?? null, publishAt: when ?? new Date(), status, holdReason: base.needsReconnect ? `Reconnect ${base.needsReconnect} to publish` : null,
        simulate: (base.simulate ?? undefined) as Prisma.InputJsonValue | undefined, createdBy: base.createdBy,
      },
    });
    return row.id;
  }

  async update(a: AuthContext, id: string, body: { title?: string; caption?: string; hashtags?: string[]; visibility?: Visibility; firstComment?: string | null; publishAt?: string | null; aiDisclosure?: boolean }) {
    const p = await this.findPost(a, id);
    const view = (await this.views([p]))[0]!;
    if (!view.editable) throw conflict(p.status === 'published' ? 'Published posts are locked.' : 'This post is already being published and can no longer be edited.');
    const next = { title: body.title ?? p.title ?? undefined, caption: body.caption ?? p.caption, hashtags: body.hashtags ?? p.hashtags, visibility: body.visibility ?? (p.visibility as Visibility), firstComment: body.firstComment === undefined ? p.firstComment ?? undefined : body.firstComment ?? undefined };
    const issues = this.validate(p.platform as SocialPlatform, next, 0).map((x) => ({ ...x, path: x.path.slice(2) }));
    if (issues.length) throw Errors.validation(issues);
    let status: PostStatus = p.status as PostStatus;
    let publishAt = p.publishAt;
    if (body.publishAt !== undefined) {
      publishAt = body.publishAt ? new Date(body.publishAt) : new Date();
      if (publishAt.getTime() < Date.now() - 60_000) throw Errors.validation([{ path: ['publishAt'], message: 'Pick a time in the future.' }]);
      if (status !== 'held' || !p.holdReason?.startsWith('Reconnect')) status = publishAt.getTime() > Date.now() + 1000 ? 'scheduled' : 'queued';
    }
    const r = await this.prisma.post.updateMany({
      where: { id, version: p.version },
      data: { title: next.title ?? null, caption: next.caption, hashtags: next.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)), visibility: next.visibility, firstComment: next.firstComment ?? null, ...(body.aiDisclosure !== undefined ? { aiDisclosure: body.aiDisclosure } : {}), publishAt, status, ...(status !== p.status ? { holdReason: null, nextTryAt: null, error: null } : {}), version: { increment: 1 } },
    });
    if (!r.count) throw conflict('The post changed meanwhile. Reload and try again.');
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'post.update', targetType: 'post', targetId: id,
      // docs/29 B13: the whole package, so any change after the video was approved is on record (who, what, when).
      before: { publishAt: p.publishAt, status: p.status, title: p.title, caption: p.caption, hashtags: p.hashtags, visibility: p.visibility, firstComment: p.firstComment, aiDisclosure: p.aiDisclosure },
      after: { publishAt, status, title: next.title ?? null, caption: next.caption, hashtags: next.hashtags, visibility: next.visibility, firstComment: next.firstComment ?? null, aiDisclosure: body.aiDisclosure ?? p.aiDisclosure }, ip: a.ip });
    const out = await this.get(a, id);
    this.changed({ id, workspaceId: a.workspaceId, status: out.status });
    return out;
  }

  /** Retry a failed / held / missed post with the SAME idempotency key (docs/07 §7.3: failed → initiated). */
  async retry(a: AuthContext, id: string, now = false) {
    const p = await this.findPost(a, id);
    const allowed: PostStatus[] = now ? ['scheduled', 'held', 'needs_decision', 'queued'] : ['failed', 'held', 'needs_decision'];
    if (!allowed.includes(p.status as PostStatus)) throw conflict(`A ${p.status} post can not be ${now ? 'published now' : 'retried'}.`);
    const acc = await this.prisma.socialAccount.findUniqueOrThrow({ where: { id: p.accountId } });
    if (acc.status === 'needs_reconnect' || acc.status === 'disconnected') throw conflict(`Reconnect ${acc.displayName} first.`);
    await this.prisma.$transaction(async (tx) => {
      // A person's retry gets a fresh set of automatic tries (dispatchSeq counts failures, docs/29 §10.1 #1).
      await tx.post.update({ where: { id }, data: { status: 'queued', holdReason: null, nextTryAt: null, error: null, ...(now ? { publishAt: new Date() } : {}), leaseUntil: null, leaseOwner: null, dispatchSeq: 0, version: { increment: 1 } } });
      if (p.attempt?.state === 'failed') {
        const ev = [...((p.attempt.events as unknown[]) ?? []), { at: new Date().toISOString(), message: 'Retry requested by the team (same idempotency key)' }];
        await tx.publishAttempt.update({ where: { id: p.attempt.id }, data: { state: 'initiated', errorClass: null, error: null, events: ev as Prisma.InputJsonValue } });
      }
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: now ? 'post.publish_now' : 'post.retry', targetType: 'post', targetId: id, before: { status: p.status }, ip: a.ip });
    const out = await this.get(a, id);
    this.changed({ id, workspaceId: a.workspaceId, status: out.status });
    return out;
  }

  async cancel(a: AuthContext, id: string) {
    const p = await this.findPost(a, id);
    if (p.attempt && p.attempt.state !== 'initiated' && p.attempt.state !== 'failed') throw conflict('This post is already being published.');
    if (p.status === 'published') throw conflict('Published posts are locked.');
    await this.prisma.$transaction(async (tx) => {
      if (p.attempt) await tx.publishAttempt.delete({ where: { id: p.attempt.id } }); // frees the idempotency key for a new post
      await tx.post.update({ where: { id }, data: { status: 'cancelled', leaseUntil: null, leaseOwner: null, version: { increment: 1 } } });
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'post.cancel', targetType: 'post', targetId: id, ip: a.ip });
    this.changed({ id, workspaceId: a.workspaceId, status: 'cancelled' });
    return this.get(a, id);
  }

  /**
   * Take a live post down (docs/35 G18). `delete` asks the platform to delete it; `mark` records that it was already
   * deleted on the platform. The row stays (status `removed`) so the calendar, analytics and audit keep the history.
   */
  async unpublish(a: AuthContext, id: string, mode: 'delete' | 'mark') {
    const p = await this.findPost(a, id);
    if (p.status === 'removed') return this.get(a, id);
    if (p.status !== 'published' || !p.externalPostId) throw conflict('Only published posts can be taken down.');
    const platform = p.platform as SocialPlatform;
    const name = PLATFORM_RULES[platform].name;
    if (mode === 'delete') {
      const acc = await this.prisma.socialAccount.findUniqueOrThrow({ where: { id: p.accountId } });
      const adapter = this.accounts.adapterFor(acc);
      if (!PLATFORM_CAN_DELETE[platform] || !adapter.unpublish) throw conflict(`${name} does not let apps delete posts. Delete it in the ${name} app, then mark it as deleted here.`, { canMark: true });
      const token = await this.accounts.accessToken(acc);
      if (!token) throw conflict(`${acc.displayName} needs to be reconnected before the post can be deleted.`, { canMark: true });
      try {
        await adapter.unpublish({ ...this.accounts.ref(acc), accessToken: token }, p.externalPostId);
      } catch (e) {
        throw conflict(`${name} did not delete the post: ${(e as Error).message} Delete it on ${name}, then mark it as deleted here.`, { canMark: true });
      }
    }
    await this.prisma.post.update({ where: { id }, data: { status: 'removed', version: { increment: 1 } } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: mode === 'delete' ? 'post.unpublish' : 'post.mark_removed', targetType: 'post', targetId: id, before: { status: p.status, permalink: p.permalink }, after: { status: 'removed' }, ip: a.ip });
    this.changed({ id, workspaceId: a.workspaceId, status: 'removed' });
    return this.get(a, id);
  }

  async attempts(a: AuthContext, id: string): Promise<{ items: PublishAttemptView[] }> {
    const p = await this.findPost(a, id);
    if (!p.attempt) return { items: [] };
    const t = p.attempt;
    return { items: [{ id: t.id, state: t.state as AttemptState, idempotencyKey: t.idempotencyKey, attempts: t.attempts, uploadUri: t.uploadUri, containerId: t.containerId, externalPostId: t.externalPostId, errorClass: t.errorClass, error: t.error, startedAt: t.startedAt.toISOString(), updatedAt: t.updatedAt.toISOString(), events: (t.events as { at: string; message: string }[]) ?? [] }] };
  }
}
