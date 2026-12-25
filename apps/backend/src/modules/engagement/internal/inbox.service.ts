import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import type { EngagementComment, SocialAccount } from '@prisma/client';
import {
  COMMENT_INTENTS, INBOX_FETCH_MINUTES, PLATFORM_RULES, SOCIAL_PLATFORMS,
  type CommentIntent, type CommentStatus, type CommentView, type InboxCounts, type InboxPermissionGap, type InboxQuery, type InboxSettingsView, type InboxView, type SocialPlatform,
} from '@cf/shared';
import { publishSimulation } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';
import { MessagesService } from '../../notifications/public';
import { AccountsService, hasEngagementScope } from '../../publishing/public';
import { bannedIn } from './rules';
import { InboxSyncService } from './sync.service';

/** A reply claim older than this is treated as abandoned (the process died mid-call) and may be taken again. */
const CLAIM_MS = 2 * 60_000;
const LIVE_STATUSES = ['connected', 'expiring'];

/**
 * docs/38 §3.8 Engagement inbox, the person's side: the sorted list with counts, the editable reply draft, sending
 * the reply (idempotent; through the platform adapter, or simulated for sample comments), hiding a comment, marking it
 * done, and "send to client as a lead" (one email to the client's contact through MessagesService, idempotent).
 * Settings: the workspace switch (admin) and clients left out of the inbox.
 */
@Injectable()
export class InboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly messages: MessagesService,
    private readonly media: MediaService,
    private readonly audit: AuditService,
    private readonly sync: InboxSyncService,
  ) {}

  // ───────────────────────── reads ─────────────────────────

  async inbox(a: AuthContext, q: InboxQuery): Promise<InboxView> {
    Policy.assert(a, 'inbox.read');
    const db = this.prisma.tenant(a.workspaceId);
    if (q.clientId && !(await db.client.count({ where: { id: q.clientId } }))) throw Errors.notFound('Client');
    const s = await db.inboxSetting.findUnique({ where: { workspaceId: a.workspaceId } });
    const scope = q.clientId ? { clientId: q.clientId } : {};
    const where = { ...scope, ...(q.intent ? { intent: q.intent } : {}), status: q.status ?? { not: 'hidden' } };
    if (q.cursor && !(await db.engagementComment.count({ where: { id: q.cursor } }))) throw Errors.validation([{ path: ['cursor'], message: 'Unknown cursor; start again without it.' }]);
    const [rows, groups, hidden, needReply, waiting] = await Promise.all([
      db.engagementComment.findMany({ where, orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}) }),
      db.engagementComment.groupBy({ by: ['intent'], where: { ...scope, status: { not: 'hidden' } }, _count: { _all: true } }),
      db.engagementComment.count({ where: { ...scope, status: 'hidden' } }),
      db.engagementComment.count({ where: { ...scope, status: 'new', intent: { in: COMMENT_INTENTS.filter((i) => i !== 'spam') } } }),
      this.waiting(a.workspaceId, q.clientId),
    ]);
    const page = rows.slice(0, q.limit);
    const counts = { all: 0, hidden } as InboxCounts;
    for (const i of COMMENT_INTENTS) counts[i] = 0;
    for (const g of groups) {
      counts.all += g._count._all;
      if (g.intent && (COMMENT_INTENTS as readonly string[]).includes(g.intent)) counts[g.intent as CommentIntent] = g._count._all;
    }
    const items = await this.views(page);
    const kits = items.length ? await db.brandKit.findMany({ where: { clientId: { in: [...new Set(items.map((c) => c.clientId))] } }, select: { clientId: true, tone: true, bannedWords: true } }) : [];
    return {
      enabled: !!s?.enabled, items, nextCursor: rows.length > q.limit ? page[page.length - 1]!.id : null, counts, needReply, waiting,
      simulated: items.some((c) => c.simulated), lastFetchedAt: s?.lastFetchedAt?.toISOString() ?? null,
      brands: Object.fromEntries(kits.map((k) => [k.clientId, { tone: k.tone, bannedWords: k.bannedWords }])),
    };
  }

  async get(a: AuthContext, id: string): Promise<CommentView> {
    Policy.assert(a, 'inbox.read');
    return (await this.views([await this.find(a, id)]))[0]!;
  }

  private async find(a: AuthContext, id: string): Promise<EngagementComment> {
    const c = await this.prisma.tenant(a.workspaceId).engagementComment.findFirst({ where: { id } });
    if (!c) throw Errors.notFound('Comment');
    return c;
  }

  /** Live accounts (outside simulation) that cannot be read for comments yet: their token lacks the permission. */
  private async waiting(workspaceId: string, clientId?: string): Promise<InboxPermissionGap[]> {
    if (publishSimulation) return [];
    const accs = await this.prisma.socialAccount.findMany({ where: { workspaceId, simulated: false, status: { in: LIVE_STATUSES }, ...(clientId ? { clientId } : {}) }, select: { platform: true, scopes: true } });
    const gaps = new Map<SocialPlatform, number>();
    for (const x of accs) if (!hasEngagementScope(x.platform as SocialPlatform, x.scopes)) gaps.set(x.platform as SocialPlatform, (gaps.get(x.platform as SocialPlatform) ?? 0) + 1);
    return [...gaps].map(([platform, accounts]) => ({ platform, accounts }));
  }

  async views(rows: EngagementComment[]): Promise<CommentView[]> {
    if (!rows.length) return [];
    const [clients, posts, users] = await Promise.all([
      this.prisma.client.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.clientId))] } }, select: { id: true, name: true, contactEmail: true } }),
      this.prisma.post.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.postId))] } }, select: { id: true, title: true, videoId: true, projectId: true, mediaVersionId: true, permalink: true, externalPostId: true } }),
      this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.repliedBy).filter((x): x is string => !!x))] } }, select: { id: true, name: true } }),
    ]);
    const [titles, versions] = await Promise.all([
      this.sync.titles(posts),
      this.prisma.mediaVersion.findMany({ where: { id: { in: [...new Set(posts.map((p) => p.mediaVersionId))] } }, select: { id: true, thumbAssetId: true } }),
    ]);
    return rows.map((c) => {
      const client = clients.find((x) => x.id === c.clientId);
      const post = posts.find((x) => x.id === c.postId);
      const thumb = versions.find((v) => v.id === post?.mediaVersionId)?.thumbAssetId;
      const link = !c.simulated && c.platform === 'youtube' && post?.externalPostId
        ? `https://www.youtube.com/watch?v=${encodeURIComponent(post.externalPostId)}&lc=${encodeURIComponent(c.externalId)}`
        : post?.permalink ?? null;
      return {
        id: c.id, clientId: c.clientId, clientName: client?.name ?? '', clientHasContact: !!client?.contactEmail, postId: c.postId, videoId: c.videoId,
        platform: c.platform as SocialPlatform, videoTitle: titles.get(c.postId) ?? '', thumbUrl: thumb ? this.media.fileUrl(thumb) : null, link,
        authorName: c.authorName, authorHandle: c.authorHandle, text: c.text, publishedAt: c.publishedAt.toISOString(),
        intent: (c.intent as CommentIntent | null) ?? null, reason: c.reason, sortedBy: (c.sortedBy as 'ai' | 'rules' | null) ?? null, status: c.status as CommentStatus,
        replyDraft: c.replyDraft, replyText: c.replyText, repliedAt: c.repliedAt?.toISOString() ?? null, repliedByName: users.find((u) => u.id === c.repliedBy)?.name ?? null,
        leadSentAt: c.leadSentAt?.toISOString() ?? null, simulated: c.simulated,
      };
    });
  }

  // ───────────────────────── actions ─────────────────────────

  async saveDraft(a: AuthContext, id: string, replyDraft: string): Promise<CommentView> {
    Policy.assert(a, 'inbox.manage');
    const c = await this.find(a, id);
    if (c.status === 'replied') throw Errors.conflict('This comment already has a reply.');
    await this.prisma.engagementComment.updateMany({ where: { id: c.id, workspaceId: a.workspaceId, repliedAt: null }, data: { replyDraft } });
    return this.get(a, id);
  }

  /** The platform account the comment's post went out on, ready for a live call (token fresh, permission present). */
  private async liveAccount(c: EngagementComment, need: 'replyToComment' | 'hideComment') {
    const post = await this.prisma.post.findUnique({ where: { id: c.postId }, include: { account: true } });
    const acc: SocialAccount | undefined = post?.account;
    const name = PLATFORM_RULES[c.platform as SocialPlatform].name;
    if (!acc || !LIVE_STATUSES.includes(acc.status)) throw Errors.conflict(`The ${name} account of this post needs to be reconnected first.`);
    if (!hasEngagementScope(c.platform as SocialPlatform, acc.scopes)) throw Errors.conflict(`${name} has not given CreatorFlow permission to manage comments on this account yet. Reconnect it from Social accounts with the inbox turned on.`);
    const adapter = this.accounts.adapterFor(acc);
    if (!adapter[need]) throw Errors.conflict(`${name} does not support this from CreatorFlow yet.`);
    const token = await this.accounts.accessToken(acc);
    if (!token) throw Errors.conflict(`The ${name} account of this post needs to be reconnected first.`);
    return { adapter, ref: { ...this.accounts.ref(acc), accessToken: token } };
  }

  /**
   * Sends the reply a person wrote (idempotent: a comment is answered once; a second call returns it as it is). The
   * comment is claimed first, so two quick clicks never post twice. Sample comments get a simulated reply.
   */
  async reply(a: AuthContext, id: string, text: string): Promise<CommentView> {
    Policy.assert(a, 'inbox.reply');
    const c = await this.find(a, id);
    if (c.status === 'replied') return this.get(a, id);
    if (c.status === 'hidden') throw Errors.conflict('This comment is hidden. Replies go to visible comments only.');
    const kit = await this.prisma.brandKit.findUnique({ where: { clientId: c.clientId }, select: { bannedWords: true } });
    const banned = bannedIn(text, kit?.bannedWords ?? []);
    if (banned.length) throw Errors.validation([{ path: ['text'], message: `The brand kit bans ${banned.map((b) => `"${b}"`).join(', ')}. Reword the reply.` }]);
    const now = new Date();
    const claimed = await this.prisma.engagementComment.updateMany({
      where: { id: c.id, workspaceId: a.workspaceId, repliedAt: null, OR: [{ replyClaimedAt: null }, { replyClaimedAt: { lt: new Date(now.getTime() - CLAIM_MS) } }] },
      data: { replyClaimedAt: now },
    });
    if (!claimed.count) {
      const again = await this.find(a, id);
      if (again.status === 'replied') return this.get(a, id);
      throw Errors.conflict('This reply is being sent already.');
    }
    let externalId: string;
    try {
      if (c.simulated) externalId = `sim-reply-${randomUUID().slice(0, 12)}`;
      else {
        const { adapter, ref } = await this.liveAccount(c, 'replyToComment');
        externalId = (await adapter.replyToComment!(ref, c.externalId, text)).externalId;
      }
    } catch (e) {
      await this.prisma.engagementComment.updateMany({ where: { id: c.id, repliedAt: null }, data: { replyClaimedAt: null } });
      if (e instanceof AppError) throw e;
      logger.warn({ commentId: c.id, platform: c.platform, err: (e as Error).message }, 'inbox reply failed');
      throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', `${PLATFORM_RULES[c.platform as SocialPlatform].name} did not accept the reply: ${(e as Error).message}`);
    }
    await this.prisma.engagementComment.updateMany({
      where: { id: c.id, repliedAt: null },
      data: { status: 'replied', replyText: text, replyDraft: text, replyExternalId: externalId, repliedAt: new Date(), repliedBy: a.userId, replyClaimedAt: null },
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'comment.reply', targetType: 'comment', targetId: c.id, after: { platform: c.platform, simulated: c.simulated }, ip: a.ip });
    return this.get(a, id);
  }

  /** Hides the comment on the platform (idempotent). Sample comments are hidden here only. */
  async hide(a: AuthContext, id: string): Promise<CommentView> {
    Policy.assert(a, 'inbox.hide');
    const c = await this.find(a, id);
    if (c.status === 'hidden') return this.get(a, id);
    if (!c.simulated) {
      const { adapter, ref } = await this.liveAccount(c, 'hideComment');
      try { await adapter.hideComment!(ref, c.externalId); } catch (e) {
        throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', `${PLATFORM_RULES[c.platform as SocialPlatform].name} did not hide the comment: ${(e as Error).message}`);
      }
    }
    await this.prisma.engagementComment.updateMany({ where: { id: c.id, workspaceId: a.workspaceId }, data: { status: 'hidden' } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'comment.hide', targetType: 'comment', targetId: c.id, after: { platform: c.platform, simulated: c.simulated }, ip: a.ip });
    return this.get(a, id);
  }

  /** Done without a reply (praise that needs nothing). Idempotent; a replied or hidden comment keeps its status. */
  async dismiss(a: AuthContext, id: string): Promise<CommentView> {
    Policy.assert(a, 'inbox.manage');
    const c = await this.find(a, id);
    await this.prisma.engagementComment.updateMany({ where: { id: c.id, workspaceId: a.workspaceId, status: 'new' }, data: { status: 'dismissed' } });
    return this.get(a, id);
  }

  /** Emails the comment to the client's contact as a lead, once (a second call returns the comment as it is). */
  async lead(a: AuthContext, id: string): Promise<CommentView> {
    Policy.assert(a, 'inbox.lead');
    const c = await this.find(a, id);
    if (c.leadSentAt) return this.get(a, id);
    const client = await this.prisma.client.findFirstOrThrow({ where: { id: c.clientId, workspaceId: a.workspaceId }, select: { name: true, contactEmail: true } });
    if (!client.contactEmail) throw Errors.conflict(`Add a contact email to ${client.name} first (Clients → ${client.name}).`, { reason: 'NO_CONTACT_EMAIL' });
    const claimed = await this.prisma.engagementComment.updateMany({ where: { id: c.id, workspaceId: a.workspaceId, leadSentAt: null }, data: { leadSentAt: new Date(), leadSentBy: a.userId } });
    if (!claimed.count) return this.get(a, id);
    const [view] = await this.views([c]);
    const [ws, me] = await Promise.all([
      this.prisma.workspace.findUnique({ where: { id: a.workspaceId }, select: { name: true } }),
      this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } }),
    ]);
    let sent;
    try {
      sent = await this.messages.send({
        workspaceId: a.workspaceId, channel: 'email', to: client.contactEmail, kind: 'client.lead', template: 'client.lead',
        vars: {
          clientName: client.name, workspaceName: ws?.name ?? 'your agency', senderName: me?.name ?? 'Your agency', platform: PLATFORM_RULES[c.platform as SocialPlatform].name,
          authorName: c.authorName, authorHandle: c.authorHandle ?? '', comment: c.text, videoTitle: view?.videoTitle ?? '', reason: c.intent === 'lead' ? (c.reason ?? '') : '', link: view?.link ?? '',
        },
      });
    } catch (e) {
      sent = { status: 'failed' as const, error: (e as Error).message };
    }
    if (sent.status === 'failed' || sent.status === 'skipped') {
      await this.prisma.engagementComment.updateMany({ where: { id: c.id }, data: { leadSentAt: null, leadSentBy: null } });
      if (sent.status === 'skipped') throw Errors.conflict('The "New lead from a comment" email is switched off in Admin → Email templates.');
      throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', `The email could not be sent${sent.error ? ` (${sent.error})` : ''}. Try again.`);
    }
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'comment.lead_sent', targetType: 'comment', targetId: c.id, after: { clientId: c.clientId, intent: c.intent, delivery: sent.status }, ip: a.ip });
    return this.get(a, id);
  }

  // ───────────────────────── settings ─────────────────────────

  async settings(a: AuthContext): Promise<InboxSettingsView> {
    Policy.assert(a, 'inbox.read');
    const s = await this.prisma.inboxSetting.findUnique({ where: { workspaceId: a.workspaceId } });
    const [clients, accs] = await Promise.all([
      this.prisma.client.findMany({ where: { workspaceId: a.workspaceId, archivedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true, contactEmail: true } }),
      this.prisma.socialAccount.findMany({ where: { workspaceId: a.workspaceId, status: { in: LIVE_STATUSES } }, select: { platform: true, scopes: true, simulated: true } }),
    ]);
    const off = new Set(s?.disabledClientIds ?? []);
    return {
      enabled: !!s?.enabled,
      clients: clients.map((c) => ({ clientId: c.id, name: c.name, enabled: !off.has(c.id), hasContact: !!c.contactEmail })),
      platforms: SOCIAL_PLATFORMS.map((p) => {
        const mine = accs.filter((x) => x.platform === p);
        return { platform: p, accounts: mine.length, withPermission: mine.filter((x) => x.simulated || hasEngagementScope(p, x.scopes)).length, simulated: mine.filter((x) => x.simulated).length };
      }),
      lastFetchedAt: s?.lastFetchedAt?.toISOString() ?? null,
      fetchEveryMinutes: INBOX_FETCH_MINUTES,
      needsPlatformReview: !publishSimulation,
    };
  }

  async setEnabled(a: AuthContext, enabled: boolean): Promise<InboxSettingsView> {
    Policy.assert(a, 'inbox.settings');
    await this.prisma.inboxSetting.upsert({ where: { workspaceId: a.workspaceId }, create: { workspaceId: a.workspaceId, enabled, updatedBy: a.userId }, update: { enabled, updatedBy: a.userId } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: enabled ? 'inbox.enabled' : 'inbox.disabled', targetType: 'workspace', targetId: a.workspaceId, ip: a.ip });
    return this.settings(a);
  }

  async setClientEnabled(a: AuthContext, clientId: string, enabled: boolean): Promise<InboxSettingsView> {
    Policy.assert(a, 'inbox.settings');
    if (!(await this.prisma.client.count({ where: { id: clientId, workspaceId: a.workspaceId } }))) throw Errors.notFound('Client');
    const s = await this.prisma.inboxSetting.findUnique({ where: { workspaceId: a.workspaceId } });
    const off = new Set(s?.disabledClientIds ?? []);
    if (enabled) off.delete(clientId); else off.add(clientId);
    await this.prisma.inboxSetting.upsert({
      where: { workspaceId: a.workspaceId }, create: { workspaceId: a.workspaceId, disabledClientIds: [...off], updatedBy: a.userId }, update: { disabledClientIds: [...off], updatedBy: a.userId },
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'inbox.client', targetType: 'client', targetId: clientId, after: { enabled }, ip: a.ip });
    return this.settings(a);
  }
}
