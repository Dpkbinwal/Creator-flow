import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import type { BatchLinkCreated, BatchLinkView, BatchPortalItem, BatchPortalView, CreateBatchLinkBody, ReviewCommentBody } from '@cf/shared';
import { config, webPublicUrl } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { settingsOf, videoTitle } from '../../../platform/videos';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';
import { MessagesService } from '../../notifications/public';
import { ApprovalService } from './approval.service';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const invalid = () => new AppError(401, 'REVIEW_LINK_INVALID', 'This review link is no longer valid. Ask the team for a new one.');
const DAY = 86_400_000;

/** What happens when the client answers a late video (registered by orchestration, which owns the planner). */
export type LateDecisionHandler = (e: { workspaceId: string; videoId: string; decision: 'post_late' | 'skip'; by: string }) => Promise<unknown>;

/**
 * The project review link (docs/23 P5, ADR-013): one private link per project for the client, listing every video
 * waiting for review and every late video. Same rules as the single-version portal: the token is only stored as a
 * SHA-256, no session or CSRF, 60 requests a minute per token, bad tokens throttled per IP; every decision is audited.
 */
@Injectable()
export class BatchReviewService {
  private lateHandler: LateDecisionHandler | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly approvals: ApprovalService,
    private readonly media: MediaService,
    private readonly audit: AuditService,
    private readonly messages: MessagesService,
  ) {}

  onLateDecision(h: LateDecisionHandler) { this.lateHandler = h; }

  // ───────── team side ─────────

  private view(l: { id: string; expiresAt: Date; revokedAt: Date | null; lastUsedAt: Date | null; createdAt: Date; clientEmail: string | null; createdBy: string | null }, names: Map<string, string>): BatchLinkView {
    return {
      id: l.id, expiresAt: l.expiresAt.toISOString(), revokedAt: l.revokedAt?.toISOString() ?? null, lastUsedAt: l.lastUsedAt?.toISOString() ?? null,
      createdAt: l.createdAt.toISOString(), createdByName: l.createdBy ? names.get(l.createdBy) ?? null : null, clientEmail: l.clientEmail,
      status: l.revokedAt ? 'revoked' : l.expiresAt <= new Date() ? 'expired' : 'active',
    };
  }

  async list(a: AuthContext, projectId: string): Promise<{ items: BatchLinkView[] }> {
    const p = await this.prisma.project.findFirst({ where: { id: projectId, workspaceId: a.workspaceId }, select: { id: true } });
    if (!p) throw Errors.notFound('Project');
    const rows = await this.prisma.projectReviewLink.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, take: 20 });
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.createdBy).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
    const names = new Map(users.map((u) => [u.id, u.name]));
    return { items: rows.map((r) => this.view(r, names)) };
  }

  /** A new link (the token is shown once). With a client e-mail, it is also e-mailed. */
  async create(a: AuthContext | null, projectId: string, workspaceId: string, body: CreateBatchLinkBody, why: 'team' | 'digest' = 'team'): Promise<BatchLinkCreated> {
    const p = await this.prisma.project.findFirst({ where: { id: projectId, workspaceId }, include: { client: true, workspace: { select: { name: true } } } });
    if (!p) throw Errors.notFound('Project');
    const token = randomBytes(32).toString('base64url');
    const link = await this.prisma.projectReviewLink.create({
      data: {
        workspaceId, projectId, tokenHash: sha(token), expiresAt: new Date(Date.now() + body.expiresInDays * DAY), createdBy: a?.userId ?? null,
        clientEmail: body.clientEmail ?? null, message: body.message || null,
      },
    });
    await this.audit.record({ workspaceId, actorKind: a ? 'user' : 'system', actorId: a?.userId ?? null, action: 'review_batch.create', targetType: 'project', targetId: projectId, after: { linkId: link.id, expiresAt: link.expiresAt, clientEmail: body.clientEmail ?? null, why }, ip: a?.ip ?? null });
    const url = `${webPublicUrl}/review/batch/${token}`;
    let emailed = false;
    let emailNote = 'Copy the link and send it to your client.';
    if (body.clientEmail) {
      const pending = await this.prisma.approval.count({ where: { projectId, status: 'pending' } });
      const late = await this.prisma.video.count({ where: { projectId, status: 'late', lateDecision: null } });
      const kind = why === 'digest' ? 'approval.digest' : 'approval.review_batch';
      const m = await this.messages.send({
        workspaceId, channel: 'email', to: body.clientEmail, kind, template: kind,
        vars: { workspaceName: p.workspace.name, projectTitle: p.title, pending, late: late || '', message: body.message ?? '', expiresAt: link.expiresAt.toUTCString().slice(0, 16), link: url },
      });
      emailed = m.status === 'sent';
      emailNote = m.status === 'sent' ? `Emailed to ${body.clientEmail}. You can also copy the link.`
        : m.status === 'simulated' ? `Email sending is not set up (simulated), so nothing reached ${body.clientEmail}. Copy the link and send it yourself.`
        : `The email to ${body.clientEmail} failed. Copy the link and send it yourself.`;
    }
    const names = new Map<string, string>();
    if (a) names.set(a.userId, (await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } }))?.name ?? '');
    return { link: this.view(link, names), url, emailed, emailNote };
  }

  async revoke(a: AuthContext, linkId: string): Promise<BatchLinkView> {
    const l = await this.prisma.projectReviewLink.findFirst({ where: { id: linkId, workspaceId: a.workspaceId } });
    if (!l) throw Errors.notFound('Review link');
    const updated = l.revokedAt ? l : await this.prisma.projectReviewLink.update({ where: { id: l.id }, data: { revokedAt: new Date() } });
    if (!l.revokedAt) await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'review_batch.revoke', targetType: 'project', targetId: l.projectId, after: { linkId: l.id }, ip: a.ip });
    return this.view(updated, new Map());
  }

  // ───────── client side ─────────

  private async resolve(header: string | undefined, ip: string | null) {
    const badKey = `cf:rl:review-bad:${ip ?? 'unknown'}`;
    const bad = await this.redis.get(badKey).catch(() => null);
    if (bad && Number(bad) >= config.REVIEW_BAD_TOKENS_PER_MIN) throw Errors.rateLimited();
    const fail = async () => {
      try { const n = await this.redis.incr(badKey); if (n === 1) await this.redis.expire(badKey, 60); } catch { /* fail open */ }
      return invalid();
    };
    const m = /^Review\s+([A-Za-z0-9_-]{20,200})$/.exec(header?.trim() ?? '');
    if (!m) throw await fail();
    const hash = sha(m[1]!);
    try {
      const key = `cf:rl:review:${hash.slice(0, 32)}`;
      const n = await this.redis.incr(key);
      if (n === 1) await this.redis.expire(key, 60);
      if (n > config.REVIEW_RATE_LIMIT_PER_MIN) throw Errors.rateLimited();
    } catch (e) {
      if ((e as { code?: string }).code === 'RATE_LIMITED') throw e;
      logger.warn({ err: (e as Error).message }, 'review rate limiter unavailable; failing open');
    }
    const link = await this.prisma.projectReviewLink.findUnique({ where: { tokenHash: hash } });
    if (!link || link.revokedAt || link.expiresAt <= new Date()) throw await fail();
    if (!link.lastUsedAt || Date.now() - link.lastUsedAt.getTime() > 60_000) await this.prisma.projectReviewLink.update({ where: { id: link.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
    return link;
  }

  async portal(header: string | undefined, ip: string | null): Promise<BatchPortalView> {
    const link = await this.resolve(header, ip);
    return this.portalView(link.projectId, link.expiresAt, link.message);
  }

  private async portalView(projectId: string, expiresAt: Date, message: string | null): Promise<BatchPortalView> {
    const p = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, include: { client: { include: { brandKit: true } }, workspace: { select: { name: true } } } });
    const weekAgo = new Date(Date.now() - 7 * DAY);
    // Videos with something to decide, plus the ones decided in the last 7 days (so the client sees what happened).
    const videos = await this.prisma.video.findMany({
      where: { projectId, OR: [{ status: { in: ['in_review', 'late'] } }, { updatedAt: { gte: weekAgo }, status: { in: ['approved', 'scheduled', 'published', 'skipped'] } }] },
      orderBy: [{ slotAt: { sort: 'asc', nulls: 'last' } }, { seq: 'asc' }], take: 100,
    });
    const approvals = videos.length ? await this.prisma.approval.findMany({ where: { videoId: { in: videos.map((v) => v.id) }, status: { not: 'void' } }, include: { mediaVersion: true, comments: true }, orderBy: { createdAt: 'desc' } }) : [];
    // docs/35 G13: live links (and what is scheduled) per video.
    const posts = videos.length ? await this.prisma.post.findMany({ where: { videoId: { in: videos.map((v) => v.id) }, status: { in: ['scheduled', 'queued', 'uploading', 'processing', 'published'] } }, select: { videoId: true, platform: true, status: true, permalink: true, publishAt: true, publishedAt: true }, orderBy: { publishAt: 'asc' } }) : [];
    const items: BatchPortalItem[] = [];
    for (const v of videos) {
      const s = settingsOf(p, v);
      const ap = approvals.find((x) => x.videoId === v.id);
      const timeline = ap ? await this.approvals.sceneTimeline(ap.runId ?? ap.mediaVersion.runId, ap.mediaVersion.id) : [];
      items.push({
        videoId: v.id, seq: v.seq, title: videoTitle(p, v), topic: s.topic, videoStatus: v.status, slotAt: s.publishAt?.toISOString() ?? null, platforms: s.platforms,
        lateDecision: (v.lateDecision as BatchPortalItem['lateDecision']) ?? null,
        approval: ap ? {
          id: ap.id, status: ap.status as NonNullable<BatchPortalItem['approval']>['status'], version: ap.mediaVersion.version, sha256: ap.sha256,
          // Short-lived signed URLs from storage: the page has no session, so the same-origin /media route can't serve it.
          videoUrl: await this.media.signedUrl(ap.mediaVersion.assetId, 3600), posterUrl: ap.mediaVersion.thumbAssetId ? await this.media.signedUrl(ap.mediaVersion.thumbAssetId, 3600) : null,
          durationMs: ap.mediaVersion.durationMs, decidedByName: ap.decidedByName, decisionComment: ap.decisionComment,
          width: ap.mediaVersion.width, height: ap.mediaVersion.height,
          comments: ap.comments.sort((a, b) => a.atMs - b.atMs || a.createdAt.getTime() - b.createdAt.getTime()).map((c) => this.approvals.commentView(c, timeline)),
          captions: await this.approvals.captions(ap.runId ?? ap.mediaVersion.runId, ap.mediaVersion.id),
          scenes: timeline,
        } : null,
        posts: posts.filter((x) => x.videoId === v.id).map((x) => ({ platform: x.platform, status: x.status, permalink: x.status === 'published' ? x.permalink : null, publishAt: x.publishAt?.toISOString() ?? null, publishedAt: x.publishedAt?.toISOString() ?? null })),
      });
    }
    const colors = (p.client.brandKit?.colors ?? {}) as Record<string, string>;
    return {
      workspaceName: p.workspace.name, clientName: p.client.name, projectTitle: p.title, brandColor: colors.primary ?? colors.accent ?? null, message, expiresAt: expiresAt.toISOString(), items,
      counts: {
        toReview: items.filter((x) => x.approval?.status === 'pending').length,
        late: items.filter((x) => x.videoStatus === 'late' && !x.lateDecision).length,
        done: items.filter((x) => ['approved', 'scheduled', 'published', 'skipped'].includes(x.videoStatus)).length,
      },
    };
  }

  /** Approve / request changes on one video of the link's project (the approval must belong to it and be live). */
  async decide(header: string | undefined, approvalId: string, body: { decision: 'approve' | 'request_changes'; comment?: string; authorName: string }, ip: string | null) {
    const link = await this.resolve(header, ip);
    const ap = await this.prisma.approval.findFirst({ where: { id: approvalId, projectId: link.projectId } });
    if (!ap) throw Errors.notFound('Video');
    await this.approvals.clientDecideOnProject(ap.id, { ...body, linkId: link.id, ip });
    return this.portalView(link.projectId, link.expiresAt, link.message);
  }

  /** docs/35 G13: a time-pinned comment on one video of the link's project (the approval must belong to it). */
  async comment(header: string | undefined, approvalId: string, body: ReviewCommentBody, ip: string | null) {
    const link = await this.resolve(header, ip);
    const ap = await this.prisma.approval.findFirst({ where: { id: approvalId, projectId: link.projectId } });
    if (!ap) throw Errors.notFound('Video');
    await this.approvals.clientCommentOn(ap.id, body, { projectLinkId: link.id }, ip);
    return this.portalView(link.projectId, link.expiresAt, link.message);
  }

  /** Post late / skip a late video of the link's project. */
  async late(header: string | undefined, videoId: string, body: { decision: 'post_late' | 'skip'; authorName: string }, ip: string | null) {
    const link = await this.resolve(header, ip);
    const v = await this.prisma.video.findFirst({ where: { id: videoId, projectId: link.projectId } });
    if (!v) throw Errors.notFound('Video');
    if (!this.lateHandler) throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Late decisions are not available right now. Try again in a minute.');
    await this.lateHandler({ workspaceId: v.workspaceId, videoId, decision: body.decision, by: body.authorName });
    await this.audit.record({ workspaceId: v.workspaceId, actorKind: 'client', action: `review_batch.late_${body.decision}`, targetType: 'project', targetId: v.projectId, after: { videoId, seq: v.seq, by: body.authorName, linkId: link.id }, ip });
    return this.portalView(link.projectId, link.expiresAt, link.message);
  }
}
