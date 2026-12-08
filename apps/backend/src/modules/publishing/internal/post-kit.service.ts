import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { Prisma, type MediaVersion, type PostKit } from '@prisma/client';
import { createHash } from 'crypto';
import { normalizeHashtags, PostKitAnswer, StepError, type PostKitView } from '@cf/shared';
import { AppError, Errors } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { resolveVideo } from '../../../platform/videos';
import { AiBudget, AiGateway, GateRequired, type CallScope } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const POST_KIT_VERSION = 'post-kit@1';

export interface PostKitInput { title: string; hook: string; cta: string; narration: string; topic: string | null; language: string; platforms: string[]; seed: string }

export const postKitSystem = [
  'You write what goes with a short vertical video when it is posted on Instagram Reels, TikTok, YouTube Shorts and Facebook.',
  'Return: a caption (1–3 short lines, the first line is the hook, end with the call to action; at most 600 characters),',
  '3 to 5 hashtags (specific to the topic first, then one broader tag; no spaces; no brand or celebrity names),',
  'and a cover line (at most 6 words, shown on the cover image; it makes people stop scrolling, no clickbait lies).',
  'Write in the video’s language. Never invent facts, prices or numbers that are not in the script.',
  'Answer with a single JSON object only: {"caption": string, "hashtags": string[], "coverLine": string}.',
].join('\n');

export const postKitUser = (i: PostKitInput) => [
  `Title: ${i.title.slice(0, 160)}`,
  i.topic ? `Topic: ${i.topic.slice(0, 200)}` : null,
  `Language: ${i.language}`,
  `Platforms: ${i.platforms.join(', ') || 'all short-video platforms'}`,
  `Hook: ${i.hook.slice(0, 300)}`,
  `Call to action: ${i.cta.slice(0, 300)}`,
  `Script: ${i.narration.slice(0, 1500)}`,
].filter(Boolean).join('\n');

const FILLER = new Set(['three', 'four', 'five', 'better', 'best', 'this', 'that', 'with', 'your', 'from', 'what', 'when', 'will', 'more', 'most', 'into', 'about', 'these', 'those', 'than', 'they', 'have', 'just', 'make', 'ways', 'tips']);
/** Deterministic stand-in (simulated providers): built from the script only. */
export function simulatePostKit(i: PostKitInput): PostKitAnswer {
  const words = `${i.title} ${i.topic ?? ''}`.split(/[^\p{L}\p{N}]+/u).map((w) => w.toLowerCase()).filter((w) => w.length > 3 && !FILLER.has(w));
  const tags = [...new Set(words)].slice(0, 3);
  while (tags.length < 3) tags.push(['shorts', 'reels', 'learn'][tags.length]!);
  const cover = i.title.split(/\s+/).slice(0, 6).join(' ').slice(0, 60) || 'Watch this';
  return { caption: `${i.hook}\n\n${i.cta}`.trim().slice(0, 600) || i.title.slice(0, 600), hashtags: [...tags, 'shorts'], coverLine: cover };
}

/**
 * docs/34 Phase 5: the post kit of a rendered version: caption, 3–5 hashtags, a cover line and the cover frame (the
 * version's thumbnail). Written by the text model on a worker's interactive lane (no AI call inside the HTTP request),
 * billed like other editor actions, and used as the Publish form's defaults.
 */
@Injectable()
export class PostKitService implements OnModuleInit {
  @Inject(InteractiveJobs) private readonly jobs!: InteractiveJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly media: MediaService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimePublisher,
  ) {}

  onModuleInit() {
    this.jobs.register<{ a: AuthContext; videoId: string }>('publishing.postKit', (d) => this.generateNow(d.a, d.videoId));
  }

  view(k: PostKit, v: Pick<MediaVersion, 'version'>): PostKitView {
    return {
      mediaVersionId: k.mediaVersionId, version: v.version, caption: k.caption, hashtags: k.hashtags, coverLine: k.coverLine,
      coverUrl: k.coverAssetId ? this.media.fileUrl(k.coverAssetId) : null, providerId: k.providerId, simulated: k.simulated, createdAt: k.createdAt.toISOString(),
    };
  }

  private async latest(workspaceId: string, videoId: string) {
    const { project, video, settings } = await resolveVideo(this.prisma, workspaceId, { videoId });
    const version = await this.prisma.mediaVersion.findFirst({ where: { videoId: video.id, master: true }, orderBy: { version: 'desc' } });
    return { project, video, settings, version };
  }

  /** The newest version's kit (null when there is no render yet, or no kit for it). */
  async get(a: AuthContext, videoId: string): Promise<PostKitView | null> {
    Policy.assert(a, 'video.read');
    const { version } = await this.latest(a.workspaceId, videoId);
    if (!version) return null;
    const kit = await this.prisma.postKit.findUnique({ where: { mediaVersionId: version.id } });
    return kit ? this.view(kit, version) : null;
  }

  generate(a: AuthContext, videoId: string) {
    Policy.assert(a, 'video.update');
    return this.jobs.run<PostKitView>('publishing.postKit', { a, videoId });
  }

  /** Writes (or rewrites) the kit of the newest rendered version. */
  async generateNow(a: AuthContext, videoId: string): Promise<PostKitView> {
    Policy.assert(a, 'video.update');
    const { project, video, settings, version } = await this.latest(a.workspaceId, videoId);
    if (!version) throw Errors.conflict('Render the video first: the post kit is made for a finished version.');
    const script = await this.prisma.script.findFirst({ where: { videoId: video.id }, orderBy: [{ createdAt: 'desc' }] });
    const narration = script ? (script.scenes as { text: string }[]).map((s) => s.text).join(' ') : '';
    const input: PostKitInput = {
      title: script?.title ?? settings.title, hook: script?.hook ?? '', cta: script?.cta ?? '', narration, topic: settings.topic, language: settings.language,
      platforms: settings.platforms, seed: `${version.id}:${Date.now()}`,
    };
    const scope: CallScope = { workspaceId: a.workspaceId, projectId: project.id, runId: null, node: 'publish', attempt: 1, label: 'Post kit' };
    let call;
    try {
      call = await this.gateway.call<string>(scope, 'text', {
        kind: 'text', promptId: 'post-kit', promptVersion: POST_KIT_VERSION, system: postKitSystem, user: postKitUser(input), maxOutTokens: 600,
        simulate: () => JSON.stringify(simulatePostKit(input)),
      }, AbortSignal.timeout(90_000));
    } catch (e) {
      if (e instanceof GateRequired) throw new AppError(409, 'CONFLICT', e.message, { gate: e.reason });
      if (e instanceof StepError) throw new AppError(e.errorClass === 'TransientError' ? 503 : 422, e.errorClass === 'TransientError' ? 'DEPENDENCY_UNAVAILABLE' : 'VALIDATION_FAILED', e.message);
      throw e;
    }
    const alerts: RealtimeEvent[] = [];
    // Billed whatever the answer: the provider was paid for it.
    await this.prisma.$transaction(async (tx) => {
      const u = await tx.aiUsage.createMany({
        data: [{ workspaceId: a.workspaceId, runId: null, providerId: call.providerId, model: call.model, units: call.units as Prisma.InputJsonValue, cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`post-kit:${version.id}:${call.holdId ?? input.seed}`) }],
        skipDuplicates: true,
      });
      if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
    });
    alerts.forEach((e) => this.realtime.workspace(a.workspaceId, e));
    let parsed;
    try { parsed = PostKitAnswer.safeParse(JSON.parse(call.data)); } catch { parsed = { success: false as const }; }
    if (!parsed.success) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', 'The model returned an unusable post kit. Try again.');
    const hashtags = normalizeHashtags(parsed.data.hashtags);
    if (hashtags.length < 3) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', 'The model returned fewer than 3 usable hashtags. Try again.');
    const data = {
      caption: parsed.data.caption, hashtags, coverLine: parsed.data.coverLine, coverAssetId: version.thumbAssetId, providerId: call.providerId, simulated: call.simulated,
    };
    const kit = await this.prisma.postKit.upsert({
      where: { mediaVersionId: version.id },
      create: { mediaVersionId: version.id, workspaceId: a.workspaceId, videoId: video.id, ...data },
      update: { ...data, createdAt: new Date() },
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'video.post_kit', targetType: 'project', targetId: project.id, after: { videoId: video.id, mediaVersionId: version.id, providerId: call.providerId }, ip: a.ip });
    return this.view(kit, version);
  }
}
