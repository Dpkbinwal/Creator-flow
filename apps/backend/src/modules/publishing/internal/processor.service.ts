import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PermanentError, PLATFORM_RULES, type SocialPlatform } from '@cf/shared';
import { PrismaService } from '../../../platform/platform.module';
import { runVideo } from '../../../platform/videos';
import type { NodeRequest, NodeResult } from '../../ai-gateway/public';
import { PostsService } from './posts.service';

/**
 * The run's "Publish everywhere" step: one post per project platform on the client's connected account, for the
 * version the client approved in this run. Posting itself happens in the publish worker (scheduled or now), so
 * the step finishes once the posts exist. No connected accounts → the step finishes with a note, not a failure.
 */
@Injectable()
export class PublishProcessor {
  constructor(private readonly prisma: PrismaService, private readonly posts: PostsService) {}

  handles(node: string) { return node === 'publish'; }

  async process(req: NodeRequest): Promise<NodeResult> {
    const t0 = Date.now();
    const run = await this.prisma.workflowRun.findUniqueOrThrow({ where: { id: req.runId } });
    const step = await this.prisma.workflowStep.findUnique({ where: { runId_node: { runId: run.id, node: 'approval' } }, select: { outputId: true, status: true } });
    const out = step?.outputId ? await this.prisma.stepOutput.findUnique({ where: { id: step.outputId } }) : null;
    const versionId = (out?.data as { mediaVersionId?: string } | null)?.mediaVersionId;
    if (!versionId) throw PermanentError('There is no approved version in this run to publish.');
    await this.posts.approvedOrThrow(versionId).catch(() => { throw PermanentError('This version is not approved by the client, so it can not be published.'); });

    // docs/23: platforms and publish time are the video's (its own, else the project's).
    const { project: proj, settings } = await runVideo(this.prisma, run);
    const project = { id: proj.id, clientId: proj.clientId, platforms: settings.platforms, publishAt: settings.publishAt };
    // docs/23: a scheduled video posts to the accounts its schedule chose (none chosen = the client's newest per platform).
    const chosen = proj.id ? (await this.prisma.postingSchedule.findUnique({ where: { projectId: proj.id }, select: { accountIds: true } }))?.accountIds ?? [] : [];
    const scheduled = chosen.length ? (await this.prisma.video.findUnique({ where: { id: run.videoId }, select: { origin: true } }))?.origin === 'schedule' : false;
    const accounts = await this.prisma.socialAccount.findMany({ where: { workspaceId: run.workspaceId, clientId: project.clientId, status: { not: 'disconnected' }, platform: { in: project.platforms }, ...(scheduled ? { id: { in: chosen } } : {}) }, orderBy: { connectedAt: 'desc' } });
    const byPlatform = new Map<string, (typeof accounts)[number]>();
    for (const a of accounts) if (!byPlatform.has(a.platform)) byPlatform.set(a.platform, a);
    const existing = await this.prisma.post.findMany({ where: { mediaVersionId: versionId, status: { not: 'cancelled' } }, select: { accountId: true, id: true } });
    const targets = [...byPlatform.values()].filter((a) => !existing.some((e) => e.accountId === a.id));
    const missing = project.platforms.filter((p) => !byPlatform.has(p)).map((p) => PLATFORM_RULES[p as SocialPlatform].name);

    const defaults = await this.posts.defaults(run.videoId);
    const publishAt = project.publishAt && project.publishAt.getTime() > Date.now() ? project.publishAt.toISOString() : undefined;
    const ids = targets.map(() => randomUUID());
    const skipped = !byPlatform.size
      ? `Nothing was published: ${project.platforms.length ? `connect ${missing.join(', ')} for this client` : 'this project has no platforms'}, then publish from the Publish page.`
      : missing.length ? `Not connected: ${missing.join(', ')}.` : null;
    const data = { postIds: [...existing.map((e) => e.id), ...ids], mediaVersionId: versionId, scheduledFor: publishAt ?? 'now', skipped };
    return {
      data, calls: [{ providerId: 'internal', model: 'publish', costUsd: 0, units: { calls: 1 }, holdId: null, notes: [], simulated: false, latencyMs: Date.now() - t0 }],
      providerId: 'internal', model: 'publish', costUsd: 0, latencyMs: Date.now() - t0, units: { calls: 1 }, holdId: null, simulated: false,
      notes: [skipped ?? `${ids.length} post${ids.length === 1 ? '' : 's'} ${publishAt ? `scheduled for ${publishAt}` : 'queued to publish now'}.`].filter(Boolean),
      persist: async (tx) => {
        for (const [i, a] of targets.entries()) {
          const platform = a.platform as SocialPlatform;
          const rules = PLATFORM_RULES[platform];
          const hashtags = defaults.hashtags.slice(0, rules.hashtagsMax);
          const room = rules.captionMax - (hashtags.join(' ').length + 1);
          await this.posts.insert(tx, {
            id: ids[i], workspaceId: run.workspaceId, projectId: project.id, videoId: run.videoId, clientId: project.clientId, runId: run.id, mediaVersionId: versionId, accountId: a.id, platform,
            createdBy: run.createdBy, simulate: null, needsReconnect: a.status === 'needs_reconnect' ? a.displayName : null,
          }, { title: rules.titleMax ? defaults.title.slice(0, rules.titleMax) : undefined, caption: defaults.caption.slice(0, Math.max(0, room)), hashtags, visibility: 'public', publishAt });
        }
      },
    };
  }
}
