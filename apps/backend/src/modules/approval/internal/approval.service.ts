import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma, type Approval, type ReviewComment, type ReviewLink } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import {
  REVIEW_TTL_DAYS_DEFAULT,
  type ApprovalCounts, type ApprovalPage, type ApprovalStatus, type ApprovalView, type ReviewCommentBody, type ReviewCommentView, type ReviewDecisionBody, type ReviewLinkView,
  type ReviewPortalView, type SceneSpan, type SendForReviewBody, type SendForReviewResult, sceneAt,
} from '@cf/shared';
import { config, runsWorker, webPublicUrl } from '../../../platform/config';
import { PeriodicJobs } from '../../../platform/scheduler';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService, RedisService } from '../../../platform/platform.module';
import { RealtimePublisher } from '../../../platform/realtime';
import { settingsOf, touchVideo, videoTitle } from '../../../platform/videos';
import { AuditService } from '../../audit/public';
import { type AuthContext, Policy } from '../../auth/public';
import { MediaService } from '../../media/public';
import { MessagesService } from '../../notifications/public';
import { AlertsService } from '../../ops/public';

type Tx = Prisma.TransactionClient;
type ApprovalFull = Approval & { links: ReviewLink[]; comments: ReviewComment[] };

/** What orchestration does when a client decides (registered at start-up: approval never imports orchestration). */
export interface ApprovalDecisionEvent {
  kind: 'approved' | 'changes_requested' | 'reopened';
  approvalId: string; workspaceId: string; runId: string | null; mediaVersionId: string; by: string; comment: string | null;
  /** Who decided (docs/23, ADR-013): the client in the review portal (default), a team member in the app, or auto-approve. */
  via?: 'client' | 'team' | 'auto';
}
export type ApprovalDecisionHandler = (e: ApprovalDecisionEvent) => Promise<void>;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const invalidLink = () => new AppError(401, 'REVIEW_LINK_INVALID', 'This review link is no longer valid. Ask the team for a new one.');
const conflict = (message: string) => new AppError(409, 'INVALID_TRANSITION', message);
const LIVE: ApprovalStatus[] = ['pending', 'changes_requested', 'approved'];

/** Client approval bound to one media version and its SHA-256 (FR-APR-01..06, docs/07 §5.3, docs/11 §3.2). */
@Injectable()
export class ApprovalService implements OnApplicationBootstrap, OnModuleDestroy {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private handlers: ApprovalDecisionHandler[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly realtime: RealtimePublisher,
    private readonly media: MediaService,
    private readonly audit: AuditService,
    private readonly messages: MessagesService,
    private readonly alerts: AlertsService,
  ) {}

  private reminderTimer?: NodeJS.Timeout;
  onApplicationBootstrap() {
    this.periodic.every('approval.reminders', config.APPROVAL_REMINDER_TICK_MS, () => this.remind());
  }
  onModuleDestroy() { if (this.reminderTimer) clearInterval(this.reminderTimer); }

  /** The review e-mail (FR-APR-01): link, version, due date and the team's message. */
  private async emailClient(workspaceId: string, approvalId: string, to: string, url: string, reminder: boolean) {
    const r = await this.prisma.approval.findUniqueOrThrow({ where: { id: approvalId }, include: { mediaVersion: { select: { version: true } } } });
    const proj = await this.prisma.project.findUniqueOrThrow({ where: { id: r.projectId }, select: { title: true, workspace: { select: { name: true } } } });
    const video = await this.prisma.video.findUniqueOrThrow({ where: { id: r.videoId }, select: { title: true, seq: true } });
    const p = { ...proj, title: videoTitle(proj, video) };
    const kind = reminder ? 'approval.reminder' : 'approval.review_link';
    return this.messages.send({
      workspaceId, channel: 'email', to, kind, template: kind,
      vars: { workspaceName: p.workspace.name, videoTitle: p.title, version: r.mediaVersion.version, message: r.message ?? '', dueDate: r.dueAt ? r.dueAt.toUTCString().slice(0, 16) : '', link: url },
    });
  }

  /**
   * FR-APR-07: remind the client 24 h before the due date and when overdue, at most once a day. A review link's token
   * is never stored, so each reminder carries a fresh link (the earlier ones keep working until they expire).
   */
  async remind() {
    const soon = new Date(Date.now() + 24 * 3600_000);
    const dayAgo = new Date(Date.now() - 24 * 3600_000);
    const due = await this.prisma.approval.findMany({ where: { status: 'pending', clientEmail: { not: null }, dueAt: { not: null, lte: soon }, OR: [{ remindedAt: null }, { remindedAt: { lt: dayAgo } }] }, take: 50 });
    let sent = 0;
    for (const a of due) {
      const claimed = await this.prisma.approval.updateMany({ where: { id: a.id, OR: [{ remindedAt: null }, { remindedAt: { lt: dayAgo } }] }, data: { remindedAt: new Date() } });
      if (!claimed.count) continue;
      const token = randomBytes(32).toString('base64url');
      const link = await this.prisma.reviewLink.create({ data: { workspaceId: a.workspaceId, approvalId: a.id, tokenHash: sha(token), expiresAt: new Date(Math.max(Date.now() + 7 * 86_400_000, (a.dueAt?.getTime() ?? 0) + 3 * 86_400_000)) } });
      await this.emailClient(a.workspaceId, a.id, a.clientEmail!, `${webPublicUrl}/review/${token}`, true);
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'system', action: 'approval.reminder', targetType: 'approval', targetId: a.id, after: { linkId: link.id, overdue: !!a.dueAt && a.dueAt < new Date() } });
      sent++;
    }
    await this.dueAlerts();
    return { sent };
  }

  /**
   * docs/35 G15: the team hears when a client review is due within a day or overdue (with or without a client
   * email), and the alert clears once the client decides or the review is closed.
   */
  async dueAlerts() {
    const soon = new Date(Date.now() + 24 * 3600_000);
    const due = await this.prisma.approval.findMany({ where: { status: 'pending', dueAt: { not: null, lte: soon } }, take: 200 });
    for (const a of due) {
      const overdue = a.dueAt! <= new Date();
      const what = await this.what(a);
      await this.alerts.raise({
        workspaceId: a.workspaceId, kind: 'approval_due', title: overdue ? 'Client approval overdue' : 'Client approval due',
        message: `${what.label} ${overdue ? 'was due' : 'is due'} ${a.dueAt!.toUTCString().slice(0, 22)} UTC and the client has not decided yet.${a.clientEmail ? ' A reminder was emailed.' : ' Nudge the client or send the link again.'}`,
        dedupeKey: `approval_due:${a.id}`, link: what.link, severity: overdue ? 'medium' : undefined,
      });
    }
    const open = await this.prisma.alert.findMany({ where: { kind: 'approval_due', resolvedAt: null }, select: { dedupeKey: true } });
    const still = new Set(due.map((a) => a.id));
    for (const k of open) if (!still.has(k.dedupeKey.split(':')[1]!)) await this.alerts.resolveKey(k.dedupeKey);
    // A newer render voids the old review inside the render transaction: its change request and comments are done with.
    const asks = await this.prisma.alert.findMany({ where: { kind: { in: ['approval_changes_requested', 'review_comment'] }, resolvedAt: null }, select: { dedupeKey: true } });
    const ids = [...new Set(asks.map((k) => k.dedupeKey.split(':')[1]!))];
    const live = new Set((await this.prisma.approval.findMany({ where: { id: { in: ids }, status: { in: ['pending', 'changes_requested'] } }, select: { id: true } })).map((x) => x.id));
    for (const k of asks) if (!live.has(k.dedupeKey.split(':')[1]!)) await this.alerts.resolveKey(k.dedupeKey);
  }

  /** "Project — Video 2" and the link to the video's review, for team notices. */
  private async what(a: { projectId: string; videoId: string }) {
    const p = await this.prisma.project.findUnique({ where: { id: a.projectId }, select: { title: true } });
    const v = await this.prisma.video.findUnique({ where: { id: a.videoId }, select: { title: true, seq: true } });
    const label = p ? `"${v ? videoTitle(p, v) : p.title}"` : 'A video';
    return { label, link: `/projects/${a.projectId}/videos/${a.videoId}/video` };
  }

  /**
   * docs/35 G9 (FR-APR-04, FR-NOT-01): a client's decision reaches the team through the bell (and email when the
   * workspace's alert settings say so), not only screens that happen to be open. Decisions made in the app are
   * already known to the person who made them, so only client decisions notify.
   */
  private async teamNotice(e: ApprovalDecisionEvent) {
    const a = await this.prisma.approval.findUnique({ where: { id: e.approvalId }, select: { projectId: true, videoId: true, workspaceId: true, mediaVersion: { select: { version: true } } } });
    if (!a) return;
    if (e.kind === 'reopened') { await this.alerts.resolveKey(`approval_changes:${e.approvalId}`); return; }
    await this.alerts.resolveKey(`review_comment:${e.approvalId}`);
    await this.alerts.resolveKey(`approval_due:${e.approvalId}`);
    if (e.via === 'team' || e.via === 'auto') return;
    const what = await this.what(a);
    const note = e.comment ? `: "${e.comment.length > 200 ? `${e.comment.slice(0, 199)}…` : e.comment}"` : '.';
    if (e.kind === 'approved') {
      await this.alerts.raise({ workspaceId: a.workspaceId, kind: 'approval_approved', title: 'Client approved', message: `${e.by} approved ${what.label} v${a.mediaVersion.version}${note}`, dedupeKey: `approval_approved:${e.approvalId}`, link: what.link, once: true });
    } else {
      await this.alerts.raise({ workspaceId: a.workspaceId, kind: 'approval_changes_requested', title: 'Client asked for changes', message: `${e.by} asked for changes to ${what.label} v${a.mediaVersion.version}${note}`, dedupeKey: `approval_changes:${e.approvalId}`, link: what.link });
    }
  }

  /** Closed reviews (withdrawn, or replaced by a newer render) no longer need anyone. */
  async clearNotices(approvalIds: string[]) {
    for (const id of approvalIds) for (const k of ['approval_changes', 'review_comment', 'approval_due']) await this.alerts.resolveKey(`${k}:${id}`);
  }

  onDecision(h: ApprovalDecisionHandler) { this.handlers.push(h); }

  /** Keeps the video's status in step with its approval (docs/23). */
  private async touch(approvalId: string) {
    const r = await this.prisma.approval.findUnique({ where: { id: approvalId }, select: { videoId: true } });
    await touchVideo(this.prisma, r?.videoId);
  }

  private async notify(e: ApprovalDecisionEvent) {
    await this.touch(e.approvalId);
    this.realtime.workspace(e.workspaceId, { type: 'approval.updated', payload: { approvalId: e.approvalId, versionId: e.mediaVersionId, status: e.kind === 'reopened' ? 'pending' : e.kind, at: new Date().toISOString() } });
    try { await this.teamNotice(e); } catch (err) { logger.warn({ err: (err as Error).message, approvalId: e.approvalId }, 'approval notice failed'); }
    for (const h of this.handlers) {
      try { await h(e); } catch (err) { logger.error({ err: (err as Error).message, approvalId: e.approvalId }, 'approval decision handler failed'); }
    }
  }
  private changed(workspaceId: string, a: Approval) {
    this.realtime.workspace(workspaceId, { type: 'approval.updated', payload: { approvalId: a.id, versionId: a.mediaVersionId, status: a.status, at: new Date().toISOString() } });
  }

  // ───────────────────────── views ─────────────────────────

  private linkView(l: ReviewLink, names: Map<string, string>): ReviewLinkView {
    const status = l.revokedAt ? 'revoked' : l.expiresAt <= new Date() ? 'expired' : 'active';
    return { id: l.id, expiresAt: l.expiresAt.toISOString(), revokedAt: l.revokedAt?.toISOString() ?? null, createdAt: l.createdAt.toISOString(), lastUsedAt: l.lastUsedAt?.toISOString() ?? null, createdByName: l.createdBy ? names.get(l.createdBy) ?? null : null, status };
  }
  commentView(c: ReviewComment, timeline?: SceneSpan[]): ReviewCommentView {
    // docs/35 G11: a decision without a time (atMs 0) is about the whole video, not scene 1.
    const sceneNo = timeline && !(c.isDecision && c.atMs === 0) ? sceneAt(timeline, c.atMs) : undefined;
    return { id: c.id, atMs: c.atMs, authorKind: c.authorKind as 'client' | 'team', authorName: c.authorName, body: c.body, parentId: c.parentId, resolvedAt: c.resolvedAt?.toISOString() ?? null, createdAt: c.createdAt.toISOString(), isDecision: c.isDecision, fromVersion: c.fromVersion ?? null, ...(timeline ? { sceneNo: sceneNo ?? null } : {}) };
  }

  /** docs/35 G11: where each scene sits in a rendered version (the render step records it; older renders have none). */
  async sceneTimeline(runId: string | null, versionId: string): Promise<SceneSpan[]> {
    if (!runId) return [];
    const out = await this.prisma.stepOutput.findFirst({ where: { runId, node: 'edit', data: { path: ['mediaVersionId'], equals: versionId } }, orderBy: { version: 'desc' }, select: { data: true } });
    return ((out?.data as { sceneTimeline?: SceneSpan[] } | null)?.sceneTimeline ?? []).filter((s) => s.endMs > s.startMs);
  }

  private async views(rows: ApprovalFull[], withComments: boolean): Promise<ApprovalView[]> {
    if (!rows.length) return [];
    const versions = await this.prisma.mediaVersion.findMany({ where: { id: { in: rows.map((r) => r.mediaVersionId) } } });
    const projects = await this.prisma.project.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.projectId))] } }, select: { id: true, title: true, clientId: true, client: { select: { name: true } } } });
    const latest = await this.prisma.mediaVersion.groupBy({ by: ['videoId'], where: { videoId: { in: [...new Set(rows.map((r) => r.videoId))] }, master: true }, _max: { version: true } });
    const videos = await this.prisma.video.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.videoId))] } }, select: { id: true, title: true, seq: true } });
    const userIds = [...new Set(rows.flatMap((r) => r.links.map((l) => l.createdBy)).filter((x): x is string => !!x))];
    const users = userIds.length ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
    const names = new Map(users.map((u) => [u.id, u.name]));
    const now = new Date();
    const timelines = withComments ? await Promise.all(rows.map((r) => { const v = versions.find((x) => x.id === r.mediaVersionId)!; return this.sceneTimeline(r.runId ?? v.runId, v.id); })) : [];
    return rows.map((r, i) => {
      const v = versions.find((x) => x.id === r.mediaVersionId)!;
      const timeline = timelines[i];
      const p = projects.find((x) => x.id === r.projectId)!;
      const newest = latest.find((x) => x.videoId === r.videoId)?._max.version ?? v.version;
      const vid = videos.find((x) => x.id === r.videoId);
      return {
        id: r.id, status: r.status as ApprovalStatus, projectId: r.projectId, projectTitle: p.title, clientId: p.clientId, clientName: p.client.name,
        videoId: r.videoId, videoTitle: vid ? videoTitle(p, vid) : p.title,
        runId: r.runId, mediaVersionId: r.mediaVersionId, version: v.version, sha256: r.sha256,
        videoUrl: this.media.fileUrl(v.assetId), thumbUrl: v.thumbAssetId ? this.media.fileUrl(v.thumbAssetId) : null, durationMs: v.durationMs, width: v.width, height: v.height,
        dueAt: r.dueAt?.toISOString() ?? null, overdue: !!r.dueAt && r.dueAt < now && (r.status === 'pending' || r.status === 'changes_requested'),
        message: r.message, clientEmail: r.clientEmail, decidedAt: r.decidedAt?.toISOString() ?? null, decidedByName: r.decidedByName, decisionComment: r.decisionComment,
        createdAt: r.createdAt.toISOString(), commentCount: r.comments.length, openCommentCount: r.comments.filter((c) => !c.resolvedAt).length,
        links: r.links.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).map((l) => this.linkView(l, names)),
        comments: withComments ? r.comments.sort((a, b) => a.atMs - b.atMs || a.createdAt.getTime() - b.createdAt.getTime()).map((c) => this.commentView(c, timeline)) : undefined,
        ...(timeline ? { scenes: timeline } : {}),
        newerVersion: r.status === 'void' && newest > v.version ? newest : null,
      };
    });
  }

  // ───────────────────────── team side ─────────────────────────

  /**
   * FR-APR-06: one page of the queue, sorted by due date (none last), then newest, then id. Keyset pagination: the
   * cursor is the last item's id and the comparison runs against that row inside SQL (exact timestamps, and the
   * nullable due date handled explicitly, which Prisma's own cursor gets wrong). Counts cover the whole filter.
   */
  async list(a: AuthContext, q: { status: string; projectId?: string; videoId?: string; q?: string; cursor?: string; limit: number }): Promise<ApprovalPage> {
    const statuses = q.status === 'open' ? ['pending', 'changes_requested'] : q.status === 'all' ? null : [q.status];
    const filter: Prisma.Sql[] = [Prisma.sql`a.workspace_id = ${a.workspaceId}::uuid`];
    if (q.projectId) filter.push(Prisma.sql`a.project_id = ${q.projectId}::uuid`);
    if (q.videoId) filter.push(Prisma.sql`a.video_id = ${q.videoId}::uuid`);
    if (q.q) {
      const like = `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      filter.push(Prisma.sql`EXISTS (SELECT 1 FROM projects p JOIN clients c ON c.id = p.client_id WHERE p.id = a.project_id AND (p.title ILIKE ${like} OR c.name ILIKE ${like}))`);
    }
    const base = Prisma.join(filter, ' AND ');
    const where = [base];
    if (statuses) where.push(Prisma.sql`a.status = ANY(${statuses}::text[])`);
    if (q.cursor) {
      where.push(Prisma.sql`EXISTS (SELECT 1 FROM approvals k WHERE k.id = ${q.cursor}::uuid AND k.workspace_id = ${a.workspaceId}::uuid AND (
        (k.due_at IS NOT NULL AND (a.due_at IS NULL OR a.due_at > k.due_at OR (a.due_at = k.due_at AND (a.created_at, a.id) < (k.created_at, k.id))))
        OR (k.due_at IS NULL AND a.due_at IS NULL AND (a.created_at, a.id) < (k.created_at, k.id))))`);
    }
    const ids = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT a.id FROM approvals a WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY a.due_at ASC NULLS LAST, a.created_at DESC, a.id DESC LIMIT ${q.limit + 1}`;
    const more = ids.length > q.limit;
    const pageIds = ids.slice(0, q.limit).map((r) => r.id);
    const rows = pageIds.length ? await this.prisma.approval.findMany({ where: { id: { in: pageIds } }, include: { links: true, comments: true } }) : [];
    const order = new Map(pageIds.map((id, i) => [id, i]));
    rows.sort((x, y) => order.get(x.id)! - order.get(y.id)!);
    return { items: await this.views(rows, false), nextCursor: more ? pageIds[pageIds.length - 1]! : null, counts: await this.counts(base) };
  }

  private async counts(base: Prisma.Sql): Promise<ApprovalCounts> {
    const [c] = await this.prisma.$queryRaw<Record<string, number | null>[]>`
      SELECT
        count(*) FILTER (WHERE a.status = 'pending')::int AS pending,
        count(*) FILTER (WHERE a.status = 'changes_requested')::int AS changes_requested,
        count(*) FILTER (WHERE a.status = 'approved')::int AS approved,
        count(*) FILTER (WHERE a.status = 'void')::int AS void,
        count(*)::int AS all,
        count(*) FILTER (WHERE a.status IN ('pending', 'changes_requested') AND a.due_at < now())::int AS overdue,
        count(*) FILTER (WHERE a.status = 'pending' AND EXISTS (SELECT 1 FROM review_links l WHERE l.approval_id = a.id)
          AND NOT EXISTS (SELECT 1 FROM review_links l WHERE l.approval_id = a.id AND l.last_used_at IS NOT NULL))::int AS unopened,
        (avg(EXTRACT(EPOCH FROM (a.decided_at - a.created_at)) * 1000) FILTER (WHERE a.status = 'approved' AND a.decided_at IS NOT NULL))::float8 AS avg_turn
      FROM approvals a WHERE ${base}`;
    const n = (k: string) => Number(c?.[k] ?? 0);
    return {
      open: n('pending') + n('changes_requested'), pending: n('pending'), changes_requested: n('changes_requested'), approved: n('approved'), void: n('void'), all: n('all'),
      overdue: n('overdue'), unopened: n('unopened'), avgTurnaroundMs: c?.avg_turn == null ? null : Math.round(Number(c.avg_turn)),
    };
  }

  private async find(a: AuthContext, id: string) {
    const r = await this.prisma.approval.findFirst({ where: { id, workspaceId: a.workspaceId }, include: { links: true, comments: true } });
    if (!r) throw Errors.notFound('Approval');
    return r;
  }

  async get(a: AuthContext, id: string) {
    return (await this.views([await this.find(a, id)], true))[0]!;
  }

  /** The live (not void) approval of a version, if any (publishing checks status + sha256, FR-PUB-03). */
  liveFor(mediaVersionId: string) {
    return this.prisma.approval.findFirst({ where: { mediaVersionId, status: { not: 'void' } } });
  }

  /** The live approval for a version, created if missing. Refuses a version that a newer render replaced. */
  async ensureLive(tx: Tx, v: { id: string; workspaceId: string; projectId: string; videoId: string; runId: string | null; version: number; sha256: string }, createdBy: string | null, id?: string) {
    const live = await tx.approval.findFirst({ where: { mediaVersionId: v.id, status: { not: 'void' } } });
    if (live) return { approval: live, created: false };
    const newer = await tx.mediaVersion.count({ where: { videoId: v.videoId, master: true, version: { gt: v.version } } });
    if (newer) throw conflict(`Version ${v.version} was replaced by a newer render. Send the newest version instead.`);
    const approval = await tx.approval.create({ data: { ...(id ? { id } : {}), workspaceId: v.workspaceId, projectId: v.projectId, videoId: v.videoId, runId: v.runId, mediaVersionId: v.id, sha256: v.sha256, createdBy } });
    await this.carryOver(tx, approval.id, v);
    return { approval, created: true };
  }

  async send(a: AuthContext, versionId: string, body: SendForReviewBody): Promise<SendForReviewResult> {
    const v = await this.prisma.mediaVersion.findFirst({ where: { id: versionId, workspaceId: a.workspaceId } });
    if (!v) throw Errors.notFound('Media version');
    // FR-REN-04: 1:1 / 16:9 copies are downloads; the client reviews (and posts publish) the 9:16 master they come from.
    if (!v.master) throw conflict(`This is the ${v.format.replace('x', ':')} copy of v${v.version}. Send the main version for review.`);
    const token = randomBytes(32).toString('base64url'); // 256 bits; only its hash is stored
    const days = body.expiresInDays ?? REVIEW_TTL_DAYS_DEFAULT;
    let reopened: Approval | null = null;
    const { approval, link } = await this.prisma.$transaction(async (tx) => {
      const { approval: live } = await this.ensureLive(tx, v, a.userId);
      let approval = live;
      // Sending a version again after "changes requested" means the team stands by it: it is open for a decision again.
      if (live.status === 'changes_requested') {
        approval = await tx.approval.update({ where: { id: live.id }, data: { status: 'pending', decidedAt: null, decidedByName: null, decisionComment: null, version: { increment: 1 } } });
        reopened = approval;
      }
      approval = await tx.approval.update({
        where: { id: approval.id },
        data: { ...(body.dueAt !== undefined ? { dueAt: new Date(body.dueAt) } : {}), ...(body.message !== undefined ? { message: body.message || null } : {}), ...(body.clientEmail !== undefined ? { clientEmail: body.clientEmail } : {}), version: { increment: 1 } },
      });
      const link = await tx.reviewLink.create({ data: { workspaceId: a.workspaceId, approvalId: approval.id, tokenHash: sha(token), expiresAt: new Date(Date.now() + days * 86_400_000), createdBy: a.userId } });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'review_link.create', targetType: 'approval', targetId: approval.id, after: { linkId: link.id, mediaVersionId: v.id, version: v.version, expiresAt: link.expiresAt, clientEmail: body.clientEmail ?? null }, ip: a.ip }, tx);
      return { approval, link };
    });
    if (reopened) await this.notify({ kind: 'reopened', approvalId: approval.id, workspaceId: a.workspaceId, runId: approval.runId, mediaVersionId: v.id, by: 'team', comment: null });
    else { this.changed(a.workspaceId, approval); await this.touch(approval.id); }
    const view = await this.get(a, approval.id);
    const url = `${webPublicUrl}/review/${token}`;
    const names = new Map([[a.userId, (await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } }))?.name ?? '']]);
    // E-mail delivery arrives with the notifications work (Phase 9); until then the team copies the link.
    let emailed = false;
    let emailNote = 'Copy the link and send it to your client.';
    if (body.clientEmail) {
      const m = await this.emailClient(a.workspaceId, approval.id, body.clientEmail, url, false);
      emailed = m.status === 'sent';
      emailNote = m.status === 'sent' ? `Emailed to ${body.clientEmail}. You can also copy the link.`
        : m.status === 'simulated' ? `Email sending is not set up yet (simulated: the message is in Ops → Messages), so nothing was sent to ${body.clientEmail}. Copy the link and send it yourself.`
        : `The email to ${body.clientEmail} failed (${m.error ?? 'unknown error'}). Copy the link and send it yourself.`;
    }
    return { approval: view, link: { ...this.linkView(link, names), url }, emailed, emailNote };
  }

  async revoke(a: AuthContext, linkId: string): Promise<ReviewLinkView> {
    const l = await this.prisma.reviewLink.findFirst({ where: { id: linkId, workspaceId: a.workspaceId } });
    if (!l) throw Errors.notFound('Review link');
    const updated = l.revokedAt ? l : await this.prisma.reviewLink.update({ where: { id: l.id }, data: { revokedAt: new Date() } });
    if (!l.revokedAt) await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'review_link.revoke', targetType: 'approval', targetId: l.approvalId, after: { linkId: l.id }, ip: a.ip });
    const names = new Map<string, string>();
    return this.linkView(updated, names);
  }

  async teamComment(a: AuthContext, id: string, body: { atMs: number; body: string; parentId?: string }) {
    const r = await this.find(a, id);
    if (body.parentId && !r.comments.some((c) => c.id === body.parentId)) throw Errors.notFound('Comment');
    const me = await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } });
    const c = await this.prisma.reviewComment.create({ data: { workspaceId: a.workspaceId, approvalId: r.id, atMs: body.atMs, authorKind: 'team', authorName: me?.name ?? 'Team', authorId: a.userId, body: body.body, parentId: body.parentId ?? null } });
    this.changed(a.workspaceId, r);
    return this.commentView(c);
  }

  async resolveComment(a: AuthContext, id: string, commentId: string) {
    const r = await this.find(a, id);
    const c = r.comments.find((x) => x.id === commentId);
    if (!c) throw Errors.notFound('Comment');
    const updated = c.resolvedAt ? c : await this.prisma.reviewComment.update({ where: { id: c.id }, data: { resolvedAt: new Date(), resolvedBy: a.userId } });
    this.changed(a.workspaceId, r);
    return this.commentView(updated);
  }

  /**
   * A new final render exists: every other live approval on the video is void (FR-APR-05). Called in the same
   * transaction that creates the media version, so an approval can never outlive the version it approved.
   */
  /**
   * docs/35 G12: the client's open notes on the previous reviewed version come along to the new one, marked "from vN",
   * so nothing they asked for is lost when the team re-renders. Replies and resolved notes stay with the old version.
   */
  private async carryOver(tx: Tx, approvalId: string, v: { id: string; videoId: string; version: number }) {
    const prev = await tx.approval.findFirst({
      where: { videoId: v.videoId, id: { not: approvalId }, mediaVersion: { version: { lt: v.version } } },
      orderBy: { createdAt: 'desc' }, include: { mediaVersion: { select: { version: true } } },
    });
    if (!prev) return 0;
    const open = await tx.reviewComment.findMany({ where: { approvalId: prev.id, parentId: null, resolvedAt: null }, orderBy: { createdAt: 'asc' } });
    if (!open.length) return 0;
    await tx.reviewComment.createMany({
      data: open.map((c) => ({
        workspaceId: c.workspaceId, approvalId, atMs: c.atMs, authorKind: c.authorKind, authorName: c.authorName, authorId: c.authorId,
        body: c.body, isDecision: c.isDecision, fromVersion: c.fromVersion ?? prev.mediaVersion.version, createdAt: c.createdAt,
      })),
    });
    return open.length;
  }

  async voidForNewVersion(tx: Tx, videoId: string, newVersionId: string) {
    const r = await tx.approval.updateMany({ where: { videoId, mediaVersionId: { not: newVersionId }, status: { in: LIVE } }, data: { status: 'void', voidedAt: new Date(), version: { increment: 1 } } });
    return r.count;
  }

  /**
   * The team withdrew the video from client review (its run was stopped, or the video was cancelled or skipped):
   * open approvals become void and every review link on them is revoked, so the client can no longer approve a
   * video the team has dropped. A decided approval stays as history. Returns the approvals it closed.
   */
  async withdrawForVideo(tx: Tx, videoId: string) {
    const open = await tx.approval.findMany({ where: { videoId, status: { in: ['pending', 'changes_requested'] } }, select: { id: true, workspaceId: true, mediaVersionId: true } });
    if (!open.length) return [];
    const ids = open.map((x) => x.id);
    const now = new Date();
    await tx.approval.updateMany({ where: { id: { in: ids } }, data: { status: 'void', voidedAt: now, version: { increment: 1 } } });
    await tx.reviewLink.updateMany({ where: { approvalId: { in: ids }, revokedAt: null }, data: { revokedAt: now } });
    return open;
  }

  /** Tell the team's open screens about approvals closed by withdrawForVideo (call after the transaction commits). */
  announceWithdrawn(closed: { id: string; workspaceId: string; mediaVersionId: string }[]) {
    const at = new Date().toISOString();
    for (const c of closed) this.realtime.workspace(c.workspaceId, { type: 'approval.updated', payload: { approvalId: c.id, versionId: c.mediaVersionId, status: 'void', at } });
    void this.clearNotices(closed.map((c) => c.id)).catch(() => {});
  }

  /** A void approval was either replaced by a newer render, or withdrawn by the team. Say which. */
  private async voidConflict(db: Tx, a: { videoId: string; mediaVersionId: string }, replacedMessage: string) {
    const newest = await db.mediaVersion.findFirst({ where: { videoId: a.videoId }, orderBy: { createdAt: 'desc' }, select: { id: true } });
    return conflict(newest && newest.id !== a.mediaVersionId ? replacedMessage : 'The team withdrew this video from review. Nothing more is needed from you.');
  }

  /** Dev/test shortcut behind ALLOW_INTERNAL_APPROVAL: record a team approval (audited, marked as internal). */
  async approveInternally(a: AuthContext, approvalId: string) {
    Policy.assert(a, 'approval.decide');
    const me = await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } });
    const r = await this.prisma.approval.updateMany({
      where: { id: approvalId, workspaceId: a.workspaceId, status: { in: ['pending', 'changes_requested'] } },
      data: { status: 'approved', decidedAt: new Date(), decidedByName: `${me?.name ?? 'Team'} (internal)`, version: { increment: 1 } },
    });
    if (r.count) {
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'approval.approve_internal', targetType: 'approval', targetId: approvalId, ip: a.ip });
      await this.touch(approvalId);
      this.realtime.workspace(a.workspaceId, { type: 'approval.updated', payload: { approvalId, status: 'approved', at: new Date().toISOString() } });
    }
  }

  // ───────────────────────── client portal ─────────────────────────

  /**
   * Authorization: Review <token>. Unknown, expired or revoked → 401 REVIEW_LINK_INVALID; 60 requests/min per token.
   * An IP that sends REVIEW_BAD_TOKENS_PER_MIN invalid tokens within a minute gets 429 before any lookup: the tokens
   * cannot be guessed, this just stops the noise and the database work.
   */
  async resolveToken(header: string | undefined, ip: string | null = null) {
    const badKey = `cf:rl:review-bad:${ip ?? 'unknown'}`;
    const bad = await this.redis.get(badKey).catch(() => null);
    if (bad && Number(bad) >= config.REVIEW_BAD_TOKENS_PER_MIN) throw Errors.rateLimited();
    const fail = async () => {
      try {
        const n = await this.redis.incr(badKey);
        if (n === 1) await this.redis.expire(badKey, 60);
      } catch { /* fail open, like the other limiters */ }
      return invalidLink();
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
    const link = await this.prisma.reviewLink.findUnique({ where: { tokenHash: hash }, include: { approval: true } });
    if (!link || link.revokedAt || link.expiresAt <= new Date()) throw await fail();
    if (!link.lastUsedAt || Date.now() - link.lastUsedAt.getTime() > 60_000) {
      await this.prisma.reviewLink.update({ where: { id: link.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
    }
    return link;
  }

  async captions(runId: string | null, versionId: string) {
    if (!runId) return [];
    const out = await this.prisma.stepOutput.findFirst({ where: { runId, node: 'edit', data: { path: ['mediaVersionId'], equals: versionId } }, orderBy: { version: 'desc' } });
    const assetId = (out?.data as { captionsAssetId?: string | null } | null)?.captionsAssetId;
    if (!assetId) return [];
    const ass = (await this.media.getBuffer(assetId)).toString('utf8');
    const t = (s: string) => { const [h, m, sec] = s.split(':'); return Math.round(((Number(h) * 60 + Number(m)) * 60 + Number(sec)) * 1000); };
    return ass.split(/\r?\n/).filter((l) => l.startsWith('Dialogue:')).map((l) => {
      const parts = l.slice('Dialogue:'.length).split(',');
      const text = parts.slice(9).join(',').replace(/\{[^}]*\}/g, '').replace(/\\N/g, ' ').replace(/\s+/g, ' ').trim();
      return { startMs: t(parts[1]!.trim()), endMs: t(parts[2]!.trim()), text };
    }).filter((c) => c.text);
  }

  async portal(header: string | undefined, ip: string | null = null): Promise<ReviewPortalView> {
    const link = await this.resolveToken(header, ip);
    return this.portalView(link.approvalId, link.expiresAt);
  }

  async portalVersion(header: string | undefined, version: number, ip: string | null = null): Promise<ReviewPortalView> {
    const link = await this.resolveToken(header, ip);
    const v = await this.prisma.mediaVersion.findUniqueOrThrow({ where: { id: link.approval.mediaVersionId }, select: { version: true, videoId: true } });
    if (v.version === version) return this.portalView(link.approvalId, link.expiresAt);
    // docs/35 G12: an EARLIER version of the same video that was sent for review opens read-only, to compare.
    // Later versions, and versions never sent to the client, stay closed to this link (TC-APR-04).
    if (version > v.version) throw Errors.notFound('Version');
    const older = await this.prisma.approval.findFirst({ where: { videoId: v.videoId, mediaVersion: { version, master: true } }, orderBy: { createdAt: 'desc' } });
    if (!older) throw Errors.notFound('Version');
    return { ...(await this.portalView(older.id, link.expiresAt, v.version)), readOnly: true };
  }

  private async portalView(approvalId: string, expiresAt: Date, linkVersion?: number): Promise<ReviewPortalView> {
    const r = await this.prisma.approval.findUniqueOrThrow({ where: { id: approvalId }, include: { comments: true, mediaVersion: true } });
    const v = r.mediaVersion;
    const p = await this.prisma.project.findUniqueOrThrow({ where: { id: r.projectId }, include: { client: { include: { brandKit: true } }, workspace: { select: { name: true } } } });
    const settings = settingsOf(p, await this.prisma.video.findUniqueOrThrow({ where: { id: r.videoId } }));
    const versions = await this.prisma.mediaVersion.findMany({ where: { videoId: r.videoId, master: true }, orderBy: { version: 'desc' }, include: { approvals: { orderBy: { createdAt: 'desc' }, take: 1 } } });
    const colors = (p.client.brandKit?.colors ?? {}) as Record<string, string>;
    const timeline = await this.sceneTimeline(r.runId ?? v.runId, v.id);
    return {
      approvalId: r.id, status: r.status as ApprovalStatus, workspaceName: p.workspace.name, clientName: p.client.name, projectTitle: settings.title,
      brandColor: colors.primary ?? colors.accent ?? null,
      version: v.version, sha256: r.sha256,
      // Short-lived signed URLs straight from storage: the portal has no session, so the same-origin /media route can't serve it.
      videoUrl: await this.media.signedUrl(v.assetId, 3600), posterUrl: v.thumbAssetId ? await this.media.signedUrl(v.thumbAssetId, 3600) : null,
      durationMs: v.durationMs, width: v.width, height: v.height,
      captions: await this.captions(r.runId ?? v.runId, v.id),
      scenes: timeline,
      platforms: settings.platforms, publishAt: settings.publishAt?.toISOString() ?? null,
      dueAt: r.dueAt?.toISOString() ?? null, message: r.message, expiresAt: expiresAt.toISOString(),
      decidedAt: r.decidedAt?.toISOString() ?? null, decidedByName: r.decidedByName, decisionComment: r.decisionComment,
      comments: r.comments.sort((a, b) => a.atMs - b.atMs || a.createdAt.getTime() - b.createdAt.getTime()).map((c) => this.commentView(c, timeline)),
      history: versions.map((x) => ({
        version: x.version, createdAt: x.createdAt.toISOString(), status: (x.approvals[0]?.status as ApprovalStatus | undefined) ?? null, current: x.id === v.id,
        viewable: x.version < (linkVersion ?? v.version) && x.approvals.length > 0,
      })),
      newerVersion: r.status === 'void' && versions[0] && versions[0].version > v.version ? versions[0].version : null,
    };
  }

  /** docs/35 G9: one notice per review that counts the client's open comments (repeats update it, never pile up). */
  private async commentNotice(r: Approval, by: string) {
    const n = await this.prisma.reviewComment.count({ where: { approvalId: r.id, authorKind: 'client', resolvedAt: null, isDecision: false } });
    const what = await this.what(r);
    await this.alerts.raise({ workspaceId: r.workspaceId, kind: 'review_comment', title: 'New client comments', message: `${by} commented on ${what.label} (${n} open comment${n === 1 ? '' : 's'}).`, dedupeKey: `review_comment:${r.id}`, link: what.link });
  }

  async clientComment(header: string | undefined, body: ReviewCommentBody, ip: string | null) {
    const link = await this.resolveToken(header, ip);
    return this.clientCommentOn(link.approvalId, body, { linkId: link.id }, ip);
  }

  /** A client's time-pinned comment, from the video's review link or the project's batch link (docs/35 G13). */
  async clientCommentOn(approvalId: string, body: ReviewCommentBody, via: { linkId: string } | { projectLinkId: string }, ip: string | null) {
    const r = await this.prisma.approval.findUniqueOrThrow({ where: { id: approvalId }, include: { comments: { select: { id: true } } } });
    if (r.status === 'void') throw await this.voidConflict(this.prisma, r, 'This version was replaced by a newer one, so it can no longer be commented on.');
    if (body.parentId && !r.comments.some((c) => c.id === body.parentId)) throw Errors.notFound('Comment');
    const c = await this.prisma.reviewComment.create({ data: { workspaceId: r.workspaceId, approvalId: r.id, atMs: body.atMs, authorKind: 'client', authorName: body.authorName, body: body.body, parentId: body.parentId ?? null } });
    await this.audit.record({ workspaceId: r.workspaceId, actorKind: 'client', action: 'review.comment', targetType: 'approval', targetId: r.id, after: { commentId: c.id, atMs: body.atMs, by: body.authorName, ...via }, ip });
    this.changed(r.workspaceId, r);
    await this.commentNotice(r, body.authorName).catch((err) => logger.warn({ err: (err as Error).message, approvalId: r.id }, 'comment notice failed'));
    return this.commentView(c);
  }

  /**
   * A team member (or the schedule's auto-approve) decides in the app (ADR-013: team approval is the default for
   * scheduled videos). Same rules as the client portal: the exact version and its sha256, one decision wins.
   */
  async teamDecide(
    actor: { workspaceId: string; userId: string | null; name: string; via: 'team' | 'auto'; ip: string | null },
    approvalId: string,
    body: { decision: 'approve' | 'request_changes'; comment?: string | null },
  ): Promise<ApprovalView> {
    const approve = body.decision === 'approve';
    const comment = body.comment?.trim() || null;
    if (!approve && !comment) throw Errors.validation([{ path: ['comment'], message: 'Say what should change.' }]);
    const r = await this.prisma.$transaction(async (tx) => {
      const cur = await tx.approval.findFirst({ where: { id: approvalId, workspaceId: actor.workspaceId }, include: { mediaVersion: { select: { sha256: true, qcStatus: true } } } });
      if (!cur) throw Errors.notFound('Approval');
      if (cur.status === 'void') throw await this.voidConflict(tx, cur, 'This version was replaced by a newer one. Review the newest version.');
      if (cur.status === 'approved') throw conflict('This version is already approved.');
      if (!approve && cur.status === 'changes_requested') throw conflict('Changes were already requested for this version.');
      if (cur.mediaVersion.sha256 !== cur.sha256) throw conflict('This video changed after it was sent for review.');
      if (actor.via === 'auto' && cur.mediaVersion.qcStatus !== 'pass') throw conflict('Auto-approve only approves a video that passed every quality check.');
      const upd = await tx.approval.updateMany({
        where: { id: cur.id, status: cur.status, version: cur.version },
        data: { status: approve ? 'approved' : 'changes_requested', decidedAt: new Date(), decidedByName: actor.name, decisionComment: comment, version: { increment: 1 } },
      });
      if (!upd.count) throw conflict('Someone else just decided on this version. Reload to see it.');
      if (comment) await tx.reviewComment.create({ data: { workspaceId: cur.workspaceId, approvalId: cur.id, atMs: 0, authorKind: 'team', authorName: actor.name, authorId: actor.userId, body: comment, isDecision: !approve } });
      await this.audit.record({
        workspaceId: cur.workspaceId, actorKind: actor.via === 'auto' ? 'system' : 'user', actorId: actor.userId,
        action: approve ? (actor.via === 'auto' ? 'approval.auto_approve' : 'approval.team_approve') : 'approval.team_request_changes',
        targetType: 'approval', targetId: cur.id, before: { status: cur.status }, after: { status: approve ? 'approved' : 'changes_requested', by: actor.name, sha256: cur.sha256 }, ip: actor.ip,
      }, tx);
      return cur;
    });
    await this.notify({ kind: approve ? 'approved' : 'changes_requested', approvalId: r.id, workspaceId: r.workspaceId, runId: r.runId, mediaVersionId: r.mediaVersionId, by: actor.name, comment, via: actor.via });
    return (await this.views([await this.prisma.approval.findUniqueOrThrow({ where: { id: r.id }, include: { links: true, comments: true } })], true))[0]!;
  }

  /**
   * The client decides on one approval through the project review link (docs/23 P5). The link was checked by
   * BatchReviewService (token, project). Same rules as the single-version portal; audited with the name, link and IP.
   */
  async clientDecideOnProject(approvalId: string, body: { decision: 'approve' | 'request_changes'; comment?: string; authorName: string; linkId: string; ip: string | null }) {
    const approve = body.decision === 'approve';
    const comment = body.comment?.trim() || null;
    if (!approve && !comment) throw Errors.validation([{ path: ['comment'], message: 'Say what should change.' }]);
    const r = await this.prisma.$transaction(async (tx) => {
      const cur = await tx.approval.findUniqueOrThrow({ where: { id: approvalId }, include: { mediaVersion: { select: { sha256: true } } } });
      if (cur.status === 'void') throw await this.voidConflict(tx, cur, 'This version was replaced by a newer one. Reload to see the newest.');
      if (cur.status === 'approved') throw conflict('This version is already approved.');
      if (!approve && cur.status === 'changes_requested') throw conflict('Changes were already requested for this version.');
      if (cur.mediaVersion.sha256 !== cur.sha256) throw conflict('This video changed after it was sent for review. Reload to see it.');
      const upd = await tx.approval.updateMany({
        where: { id: cur.id, status: cur.status, version: cur.version },
        data: { status: approve ? 'approved' : 'changes_requested', decidedAt: new Date(), decidedByName: body.authorName, decisionComment: comment, version: { increment: 1 } },
      });
      if (!upd.count) throw conflict('Someone else just decided on this version. Reload to see it.');
      if (comment) await tx.reviewComment.create({ data: { workspaceId: cur.workspaceId, approvalId: cur.id, atMs: 0, authorKind: 'client', authorName: body.authorName, body: comment, isDecision: !approve } });
      await this.audit.record({ workspaceId: cur.workspaceId, actorKind: 'client', action: approve ? 'approval.approve' : 'approval.request_changes', targetType: 'approval', targetId: cur.id, before: { status: cur.status }, after: { status: approve ? 'approved' : 'changes_requested', by: body.authorName, sha256: cur.sha256, projectLinkId: body.linkId }, ip: body.ip }, tx);
      return cur;
    });
    await this.notify({ kind: approve ? 'approved' : 'changes_requested', approvalId: r.id, workspaceId: r.workspaceId, runId: r.runId, mediaVersionId: r.mediaVersionId, by: body.authorName, comment, via: 'client' });
  }

  /** Approve this exact version, or request changes (comment required). Audited with the reviewer's name and IP. */
  async decide(header: string | undefined, body: ReviewDecisionBody, ip: string | null): Promise<ReviewPortalView> {
    const link = await this.resolveToken(header, ip);
    const approve = body.decision === 'approve';
    const r = await this.prisma.$transaction(async (tx) => {
      const cur = await tx.approval.findUniqueOrThrow({ where: { id: link.approvalId }, include: { mediaVersion: { select: { sha256: true } } } });
      if (cur.status === 'void') throw await this.voidConflict(tx, cur, 'This version was replaced by a newer one. The team will send you a new link.');
      if (cur.status === 'approved') throw conflict('This version is already approved.');
      if (!approve && cur.status === 'changes_requested') throw conflict('Changes were already requested for this version.');
      if (cur.mediaVersion.sha256 !== cur.sha256) throw conflict('This video changed after it was sent for review. Ask the team for a new link.');
      // Conditional update: two decisions racing on the same approval can't both win.
      const upd = await tx.approval.updateMany({
        where: { id: cur.id, status: cur.status, version: cur.version },
        data: { status: approve ? 'approved' : 'changes_requested', decidedAt: new Date(), decidedByName: body.authorName, decisionComment: body.comment?.trim() || null, version: { increment: 1 } },
      });
      if (!upd.count) throw conflict('Someone else just decided on this version. Reload to see it.');
      if (body.comment?.trim()) {
        await tx.reviewComment.create({ data: { workspaceId: cur.workspaceId, approvalId: cur.id, atMs: body.atMs ?? 0, authorKind: 'client', authorName: body.authorName, body: body.comment.trim(), isDecision: !approve } });
      }
      await this.audit.record({ workspaceId: cur.workspaceId, actorKind: 'client', action: approve ? 'approval.approve' : 'approval.request_changes', targetType: 'approval', targetId: cur.id, before: { status: cur.status }, after: { status: approve ? 'approved' : 'changes_requested', by: body.authorName, sha256: cur.sha256, linkId: link.id }, ip }, tx);
      return cur;
    });
    await this.notify({ kind: approve ? 'approved' : 'changes_requested', approvalId: r.id, workspaceId: r.workspaceId, runId: r.runId, mediaVersionId: r.mediaVersionId, by: body.authorName, comment: body.comment?.trim() || null });
    return this.portalView(r.id, link.expiresAt);
  }
}
