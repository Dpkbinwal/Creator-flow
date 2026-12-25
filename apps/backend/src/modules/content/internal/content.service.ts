import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type Scene, type Script } from '@prisma/client';
import { createHash } from 'crypto';
import type { z } from 'zod';
import {
  BadOutputError, estimateSpeechMs, isScriptLanguage, providerDef, StepError, VOICES, voicesFor, type BacklogIdea, type ScriptLanguage, type VideoStatus,
  type ClaimVerdict, type FactCheckView, type IdeasView, type NichesView, type PatchSceneBody, type SaveScriptBody, type ScriptsView, type ScriptView, type StoryboardView, type VoicePreview, type VoiceView,
} from '@cf/shared';
import { aiSimulation } from '../../../platform/config';
import { AppError, Errors } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { resolveVideo, videoTitle, type VideoScope } from '../../../platform/videos';
import { AiBudget, AiGateway, GateRequired, type CallScope, type UsageCall } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';
import { RenderService } from '../../render/public';
import { voiceLines } from './voice-lines';
import { SceneLibraryService } from './scene-library.service';
import { scenePrompt } from './prompts';

type Tx = Prisma.TransactionClient;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const findBanned = (text: string, banned: string[]) =>
  banned.filter((w) => new RegExp(`(^|[^\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'iu').test(text));

/** Gateway gate/format errors raised during an interactive edit become clear HTTP errors. */
function asHttp(e: unknown): never {
  if (e instanceof GateRequired) throw new AppError(409, 'CONFLICT', e.message, { gate: e.reason });
  if (e instanceof StepError) throw new AppError(e.errorClass === 'TransientError' ? 503 : 422, e.errorClass === 'TransientError' ? 'DEPENDENCY_UNAVAILABLE' : 'VALIDATION_FAILED', e.message);
  throw e;
}

/** Which video a request is about: a video id, or a project id = that project's newest video (docs/23). */
export type VideoRef = { videoId: string } | { projectId: string };

/** Projects' content documents (docs/09 §2.4): niches, ideas, script versions, storyboard versions, voice tracks. */
@Injectable()
export class ContentService implements OnModuleInit {
  // docs/29 Stage 2: the three editor actions that call AI run on a worker's interactive lane (see platform/interactive.ts).
  @Inject(InteractiveJobs) private readonly jobs!: InteractiveJobs;

  onModuleInit() {
    this.jobs.register<{ a: AuthContext; sceneId: string; guidance?: string }>('content.regenerateScene', (d) => this.regenerateSceneNow(d.a, d.sceneId, d.guidance));
    this.jobs.register<{ a: AuthContext; ref: VideoRef; lineNo: number }>('content.regenerateLine', (d) => this.regenerateLineNow(d.a, d.ref, d.lineNo));
    this.jobs.register<{ a: AuthContext; ref: VideoRef; voice: string; speed: number; text: string }>('content.preview', (d) => this.previewNow(d.a, d.ref, d.voice, d.speed, d.text));
  }
  regenerateScene(a: AuthContext, sceneId: string, guidance?: string) { return this.jobs.run<StoryboardView>('content.regenerateScene', { a, sceneId, guidance }); }
  regenerateLine(a: AuthContext, ref: VideoRef, lineNo: number) { return this.jobs.run<VoiceView>('content.regenerateLine', { a, ref, lineNo }); }
  preview(a: AuthContext, ref: VideoRef, voice: string, speed: number, text: string) { return this.jobs.run<VoicePreview>('content.preview', { a, ref, voice, speed, text }); }

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimePublisher,
    private readonly audit: AuditService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly media: MediaService,
    private readonly render: RenderService,
    private readonly library: SceneLibraryService,
  ) {}

  private async project(a: AuthContext, projectId: string) {
    const p = await this.prisma.project.findFirst({ where: { id: projectId, workspaceId: a.workspaceId } });
    if (!p) throw Errors.notFound('Project');
    return p;
  }

  private scope(a: AuthContext, ref: VideoRef): Promise<VideoScope> {
    return resolveVideo(this.prisma, a.workspaceId, ref);
  }

  /** Bills an interactive (non-pipeline) call: one ai_usage row and its budget hold settled together. */
  private async bill(tx: Tx, a: AuthContext, runId: string | null, key: string, c: UsageCall, alerts: RealtimeEvent[]) {
    const u = await tx.aiUsage.createMany({
      data: [{ workspaceId: a.workspaceId, runId, providerId: c.providerId, model: c.model, units: json(c.units), cost: c.costUsd, latencyMs: c.latencyMs, idempotencyKey: sha(key) }],
      skipDuplicates: true,
    });
    if (c.holdId) await this.budget.settle(tx, (e) => alerts.push(e), c.holdId, c.costUsd, u.count > 0);
  }

  private event(runId: string | null, workspaceId: string, type: string, message: string) {
    if (!runId) return Promise.resolve();
    return this.prisma.stepEvent.create({ data: { runId, workspaceId, type, message } }).then(() =>
      this.realtime.publish(runId, workspaceId, [{ type: 'step.event', payload: { runId, type, message, at: new Date().toISOString() } }]),
    );
  }

  // ───────────────────────── niches & ideas ─────────────────────────

  async niches(a: AuthContext, projectId: string, version?: number): Promise<NichesView> {
    await this.project(a, projectId);
    const row = await this.prisma.contentNiches.findFirst({ where: { projectId, ...(version ? { version } : {}) }, orderBy: { version: 'desc' } });
    if (!row) throw Errors.notFound('Niches');
    const step = row.stepId ? await this.prisma.workflowStep.findUnique({ where: { id: row.stepId }, select: { selection: true } }) : null;
    const versions = await this.prisma.contentNiches.count({ where: { projectId } });
    return {
      id: row.id, version: row.version, runId: row.runId, items: row.items as NichesView['items'],
      selectedIndex: (step?.selection as { nicheIndex?: number } | null)?.nicheIndex ?? null,
      guidance: row.guidance, providerId: row.providerId, createdAt: row.createdAt.toISOString(), versions,
    };
  }

  /** The project's latest idea set; `chosen` = the idea this video uses (ideas are a project-level backlog). */
  async ideas(a: AuthContext, ref: VideoRef): Promise<IdeasView> {
    const { project, video } = await this.scope(a, ref);
    const latest = await this.prisma.contentIdea.findFirst({ where: { projectId: project.id }, orderBy: { setVersion: 'desc' }, select: { setVersion: true } });
    if (!latest) throw Errors.notFound('Ideas');
    const rows = await this.prisma.contentIdea.findMany({ where: { projectId: project.id, setVersion: latest.setVersion }, orderBy: { rank: 'asc' } });
    return {
      setVersion: latest.setVersion, runId: rows[0]?.runId ?? null, niche: rows[0]?.niche ?? null, createdAt: rows[0]?.createdAt.toISOString() ?? new Date().toISOString(),
      items: rows.map((r) => {
        const mine = r.chosen && (r.videoId === video.id || r.videoId === null);
        return {
          id: r.id, rank: r.rank, chosen: mine, chosenBy: mine ? ((r.chosenBy as 'auto' | 'user' | null) ?? null) : null, usedByVideoId: r.videoId,
          hook: r.hook, angle: r.angle, format: r.format as IdeasView['items'][number]['format'], whyNow: r.whyNow, score: r.score, source: r.source as IdeasView['items'][number]['source'],
        };
      }),
    };
  }

  /** The video now uses this idea; its previous idea goes back to the project's backlog. An idea serves one video. */
  async chooseIdea(a: AuthContext, ref: VideoRef, ideaId: string): Promise<IdeasView> {
    const { project, video } = await this.scope(a, ref);
    const projectId = project.id;
    const idea = await this.prisma.contentIdea.findFirst({ where: { id: ideaId, projectId } });
    if (!idea) throw Errors.notFound('Idea');
    // docs/23: ideas are a project backlog, so an idea from an earlier research set can still be used by a video.
    if (idea.videoId && idea.videoId !== video.id) {
      const other = await this.prisma.video.findUnique({ where: { id: idea.videoId }, select: { seq: true } });
      throw Errors.conflict(`This idea is already used by video #${other?.seq ?? '?'} in this project. Choose another idea.`);
    }
    await this.prisma.$transaction([
      this.prisma.contentIdea.updateMany({ where: { projectId, videoId: video.id }, data: { chosen: false, chosenBy: null, chosenAt: null, videoId: null } }),
      this.prisma.contentIdea.updateMany({ where: { projectId, setVersion: idea.setVersion, videoId: null }, data: { chosen: false, chosenBy: null, chosenAt: null } }),
      this.prisma.contentIdea.update({ where: { id: idea.id }, data: { chosen: true, chosenBy: 'user', chosenAt: new Date(), videoId: video.id } }),
      this.prisma.video.update({ where: { id: video.id }, data: { ideaId: idea.id, version: { increment: 1 } } }),
    ]);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'content.idea.choose', targetType: 'project', targetId: projectId, after: { ideaId, hook: idea.hook, videoId: video.id }, ip: a.ip });
    await this.event(idea.runId, a.workspaceId, 'content.idea_chosen', `You chose the idea "${idea.hook}". Regenerate the script to use it.`);
    return this.ideas(a, { videoId: video.id });
  }

  /** Every idea of the project (newest research first) and which video used it (docs/23 P5: the Ideas list). */
  async backlog(a: AuthContext, projectId: string): Promise<{ items: BacklogIdea[] }> {
    const p = await this.project(a, projectId);
    const rows = await this.prisma.contentIdea.findMany({ where: { projectId }, orderBy: [{ setVersion: 'desc' }, { rank: 'asc' }], take: 300 });
    const vids = await this.prisma.video.findMany({ where: { id: { in: rows.map((r) => r.videoId).filter((x): x is string => !!x) } } });
    return {
      items: rows.map((r) => {
        const v = r.videoId ? vids.find((x) => x.id === r.videoId) : undefined;
        return {
          id: r.id, setVersion: r.setVersion, rank: r.rank, hook: r.hook, angle: r.angle, format: r.format, score: r.score, niche: r.niche, createdAt: r.createdAt.toISOString(),
          usedBy: v ? { videoId: v.id, seq: v.seq, title: videoTitle(p, v), status: v.status as VideoStatus } : null,
        };
      }),
    };
  }

  // ───────────────────────── scripts ─────────────────────────

  /** User ids → display names, so version lists say who saved them (AI-generated versions have no author). */
  private async names(ids: (string | null)[]) {
    const want = [...new Set(ids.filter((x): x is string => !!x))];
    if (!want.length) return new Map<string, string>();
    const users = await this.prisma.user.findMany({ where: { id: { in: want } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  private scriptView(s: Script, names = new Map<string, string>()): ScriptView {
    const scenes = s.scenes as ScriptView['scenes'];
    const hookMs = estimateSpeechMs(s.hook, s.language);
    return {
      id: s.id, version: s.version, language: s.language, title: s.title, hook: s.hook, body: s.body, cta: s.cta, scenes,
      source: s.source as ScriptView['source'], basedOnVersion: s.basedOnVersion, estDurationMs: s.estDurationMs, targetMs: s.targetMs,
      withinTarget: Math.abs(s.estDurationMs - s.targetMs) <= s.targetMs * 0.1, hookMs, bannedFound: s.bannedFound,
      providerId: s.providerId, promptVersion: s.promptVersion, createdAt: s.createdAt.toISOString(), createdBy: s.createdBy ? names.get(s.createdBy) ?? "A teammate" : null,
    };
  }

  async scripts(a: AuthContext, ref: VideoRef, language?: string): Promise<ScriptsView> {
    const { video, settings } = await this.scope(a, ref);
    const lang = language ?? settings.language;
    const rows = await this.prisma.script.findMany({ where: { videoId: video.id, language: lang }, orderBy: { version: 'desc' } });
    const names = await this.names(rows.map((r) => r.createdBy));
    return {
      current: rows[0] ? { ...this.scriptView(rows[0], names), factCheck: await this.factCheckView(rows) } : null,
      versions: rows.map((s) => ({ id: s.id, version: s.version, language: s.language, source: s.source as ScriptView['source'], estDurationMs: s.estDurationMs, createdAt: s.createdAt.toISOString(), createdBy: s.createdBy ? names.get(s.createdBy) ?? "A teammate" : null })),
    };
  }

  /** docs/29 §8.3: the newest fact check among these versions (newest first), with each claim's kept quotes. */
  private async factCheckView(rows: Script[]): Promise<FactCheckView | null> {
    if (!rows.length) return null;
    const claims = await this.prisma.claim.findMany({ where: { scriptId: { in: rows.map((r) => r.id) } }, include: { evidence: true }, orderBy: { seq: 'asc' } });
    const checked = rows.find((r) => claims.some((c) => c.scriptId === r.id));
    if (!checked) return null;
    const mine = claims.filter((c) => c.scriptId === checked.id);
    const n = (v: string) => mine.filter((c) => c.verdict === v).length;
    return {
      scriptVersion: checked.version, supported: n('supported'), contradicted: n('contradicted'), unsupported: n('unsupported'), droppedQuotes: 0,
      claims: mine.map((c) => ({ id: c.id, seq: c.seq, text: c.text, verdict: c.verdict as ClaimVerdict, overriddenAt: c.overriddenAt?.toISOString() ?? null, overrideReason: c.overrideReason, evidence: c.evidence.map((e) => ({ url: e.url, title: e.title, quote: e.quote, stance: e.stance as 'supports' | 'contradicts' })) })),
    };
  }

  async scriptVersion(a: AuthContext, ref: VideoRef, version: number, language?: string): Promise<ScriptView> {
    const { video, settings } = await this.scope(a, ref);
    const s = await this.prisma.script.findUnique({ where: { videoId_language_version: { videoId: video.id, language: language ?? settings.language, version } } });
    if (!s) throw Errors.notFound('Script version');
    return this.scriptView(s, await this.names([s.createdBy]));
  }

  private async newScriptVersion(a: AuthContext, sc: VideoScope, language: string, basedOn: Script, data: Pick<Script, 'title' | 'hook' | 'body' | 'cta'> & { scenes: unknown }, source: 'edited' | 'restored') {
    const projectId = sc.project.id;
    const videoId = sc.video.id;
    const kit = await this.prisma.brandKit.findUnique({ where: { clientId: sc.project.clientId } });
    const scenes = data.scenes as { text: string; caption: string }[];
    const narration = scenes.map((s) => s.text).join(' ');
    const est = estimateSpeechMs(narration, language);
    const banned = findBanned(`${data.title} ${data.hook} ${data.body} ${data.cta} ${narration} ${scenes.map((s) => s.caption).join(' ')}`, kit?.bannedWords ?? []);
    try {
      const s = await this.prisma.$transaction(async (tx) => {
        const latest = await tx.script.findFirst({ where: { videoId, language }, orderBy: { version: 'desc' } });
        return tx.script.create({
          data: {
            workspaceId: a.workspaceId, projectId, videoId, runId: basedOn.runId, version: (latest?.version ?? 0) + 1, language, title: data.title, hook: data.hook, body: data.body, cta: data.cta,
            scenes: json(data.scenes), estDurationMs: est, targetMs: basedOn.targetMs, source, basedOnVersion: basedOn.version, bannedFound: banned, createdBy: a.userId,
          },
        });
      });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: `content.script.${source === 'edited' ? 'save' : 'restore'}`, targetType: 'project', targetId: projectId, after: { version: s.version, basedOn: basedOn.version, videoId }, ip: a.ip });
      await this.event(basedOn.runId, a.workspaceId, 'content.script_saved', `Script version ${s.version} ${source === 'edited' ? 'saved' : `restored from version ${basedOn.version}`}${banned.length ? ` (banned words: ${banned.join(', ')})` : ''}`);
      return this.scriptView(s, await this.names([s.createdBy]));
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.precondition('Someone saved a newer version just now. Reload to see it.');
      throw e;
    }
  }

  async saveScript(a: AuthContext, ref: VideoRef, input: z.output<typeof SaveScriptBody>): Promise<ScriptView> {
    const sc = await this.scope(a, ref);
    const latest = await this.prisma.script.findFirst({ where: { videoId: sc.video.id, language: input.language }, orderBy: { version: 'desc' } });
    if (!latest) {
      // The first script in this language (FR-SCR-02), e.g. a Hindi version written or pasted by the team.
      if (input.basedOnVersion !== 0) throw Errors.precondition(`There is no ${input.language} script yet; save it as the first version (basedOnVersion 0).`, { currentVersion: 0 });
      return this.firstScript(a, sc, input);
    }
    if (input.basedOnVersion === 0) throw Errors.precondition(`A ${input.language} script already exists (version ${latest.version}). Reload to edit it.`, { currentVersion: latest.version });
    if (latest.version !== input.basedOnVersion) throw Errors.precondition(`Version ${latest.version} was saved after the one you edited (${input.basedOnVersion}). Reload, then re-apply your changes.`, { currentVersion: latest.version });
    const scenes = await this.sceneAssets(a, input.scenes);
    return this.newScriptVersion(a, sc, input.language, latest, { title: input.title, hook: input.hook, body: input.body, cta: input.cta, scenes }, 'edited');
  }

  /**
   * docs/38 §3.3: a script scene keeps its Media Library asset (the Storyboard step binds it to that scene) only when it
   * is a picture or clip of this workspace; anything else is dropped silently.
   */
  private async sceneAssets(a: AuthContext, scenes: { text: string; caption: string; assetId?: string | null }[]) {
    const ids = [...new Set(scenes.map((s) => s.assetId).filter((x): x is string => !!x))];
    const rows = ids.length ? await this.prisma.mediaAsset.findMany({ where: { id: { in: ids }, workspaceId: a.workspaceId }, select: { id: true, mime: true } }) : [];
    const ok = new Set(rows.filter((m) => /^(image|video)\//.test(m.mime)).map((m) => m.id));
    return scenes.map((s, i) => ({ sceneNo: i + 1, text: s.text, caption: s.caption, ...(s.assetId && ok.has(s.assetId) ? { assetId: s.assetId } : {}) }));
  }

  private async firstScript(a: AuthContext, sc: VideoScope, input: z.output<typeof SaveScriptBody>): Promise<ScriptView> {
    const projectId = sc.project.id;
    const kit = await this.prisma.brandKit.findUnique({ where: { clientId: sc.project.clientId } });
    const scenes = await this.sceneAssets(a, input.scenes);
    const narration = scenes.map((s) => s.text).join(' ');
    const banned = findBanned(`${input.title} ${input.hook} ${input.body} ${input.cta} ${narration} ${scenes.map((s) => s.caption).join(' ')}`, kit?.bannedWords ?? []);
    try {
      const s = await this.prisma.script.create({
        data: {
          workspaceId: a.workspaceId, projectId, videoId: sc.video.id, version: 1, language: input.language, title: input.title, hook: input.hook, body: input.body, cta: input.cta,
          scenes: json(scenes), estDurationMs: estimateSpeechMs(narration, input.language), targetMs: sc.settings.targetSeconds * 1000, source: 'edited', bannedFound: banned, createdBy: a.userId,
        },
      });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'content.script.save', targetType: 'project', targetId: projectId, after: { version: 1, language: input.language, videoId: sc.video.id }, ip: a.ip });
      return this.scriptView(s, await this.names([s.createdBy]));
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.precondition('Someone saved this language just now. Reload to see it.');
      throw e;
    }
  }

  async restoreScript(a: AuthContext, ref: VideoRef, version: number, language: string): Promise<ScriptView> {
    const sc = await this.scope(a, ref);
    const old = await this.prisma.script.findUnique({ where: { videoId_language_version: { videoId: sc.video.id, language, version } } });
    if (!old) throw Errors.notFound('Script version');
    return this.newScriptVersion(a, sc, language, old, { title: old.title, hook: old.hook, body: old.body, cta: old.cta, scenes: old.scenes }, 'restored');
  }

  // ───────────────────────── storyboard ─────────────────────────

  private async storyboardView(videoId: string, sb: { id: string; version: number; scriptId: string; style: string; character: Prisma.JsonValue; characterRefAssetId?: string | null; createdAt: Date; scenes: Scene[] }): Promise<StoryboardView> {
    const script = await this.prisma.script.findUnique({ where: { id: sb.scriptId } });
    const latestScript = script ? await this.prisma.script.findFirst({ where: { videoId, language: script.language }, orderBy: { version: 'desc' }, select: { id: true } }) : null;
    const scenes = [...sb.scenes].sort((x, y) => x.sceneNo - y.sceneNo);
    const assetIds = scenes.map((c) => c.assetId).filter((x): x is string => !!x);
    const assets = new Map((assetIds.length ? await this.prisma.mediaAsset.findMany({ where: { id: { in: assetIds } }, select: { id: true, mime: true } }) : []).map((m) => [m.id, m.mime]));
    // docs/29 V6: the library entities the scenes reference (archived ones still show on the version that used them).
    const entityIds = [...new Set(scenes.flatMap((c) => c.entityIds))];
    const entities = new Map((entityIds.length ? await this.prisma.sceneEntity.findMany({ where: { id: { in: entityIds } }, select: { id: true, kind: true, name: true, referenceAssetId: true, archivedAt: true } }) : []).map((e) => [e.id, e]));
    const entityView = (ids: string[]) => ids.map((id) => entities.get(id)).filter((e): e is NonNullable<typeof e> => !!e).map((e) => ({
      id: e.id, kind: e.kind as 'character' | 'setting' | 'prop', name: e.name, referenceUrl: e.referenceAssetId ? this.media.fileUrl(e.referenceAssetId) : null, archived: !!e.archivedAt,
    }));
    const assetView = (id: string | null) => {
      const mime = id ? assets.get(id) : undefined;
      return id && mime ? { id, url: this.media.fileUrl(id), kind: mime.startsWith('video/') ? 'video' as const : 'image' as const } : null;
    };
    return {
      id: sb.id, version: sb.version, scriptId: sb.scriptId, scriptVersion: script?.version ?? 0, stale: !!latestScript && latestScript.id !== sb.scriptId,
      style: sb.style, character: (sb.character as { description: string } | null) ?? null,
      characterRef: sb.characterRefAssetId ? { id: sb.characterRefAssetId, url: this.media.fileUrl(sb.characterRefAssetId) } : null,
      totalMs: scenes.reduce((s, c) => s + c.durationMs, 0), scriptMs: script?.estDurationMs ?? 0, createdAt: sb.createdAt.toISOString(),
      versions: await this.prisma.storyboard.count({ where: { videoId } }),
      scenes: scenes.map((c) => ({
        id: c.id, sceneNo: c.sceneNo, durationMs: c.durationMs, narration: c.narration, caption: c.caption, prompt: c.prompt,
        camera: c.camera as StoryboardView['scenes'][number]['camera'], movement: c.movement as StoryboardView['scenes'][number]['movement'],
        transition: c.transition as StoryboardView['scenes'][number]['transition'], hasCharacter: c.hasCharacter,
        videoModeOverride: c.videoModeOverride as StoryboardView['scenes'][number]['videoModeOverride'],
        asset: assetView(c.assetId),
        entities: entityView(c.entityIds),
      })),
    };
  }

  async storyboard(a: AuthContext, ref: VideoRef): Promise<StoryboardView> {
    const { video } = await this.scope(a, ref);
    const sb = await this.prisma.storyboard.findFirst({ where: { videoId: video.id }, orderBy: { version: 'desc' }, include: { scenes: true } });
    if (!sb) throw Errors.notFound('Storyboard');
    return this.storyboardView(video.id, sb);
  }

  /** Every scene change is a new storyboard version (history kept); only the target scene differs (FR-SB-02). */
  private async sceneContext(a: AuthContext, sceneId: string) {
    const scene = await this.prisma.scene.findFirst({ where: { id: sceneId, workspaceId: a.workspaceId }, include: { storyboard: { include: { scenes: true } } } });
    if (!scene) throw Errors.notFound('Scene');
    const latest = await this.prisma.storyboard.aggregate({ where: { videoId: scene.storyboard.videoId }, _max: { version: true } });
    if (scene.storyboard.version !== latest._max.version) throw Errors.conflict('This scene belongs to an older storyboard version. Edit the latest one.');
    return scene;
  }

  private async copyStoryboard(tx: Tx, a: AuthContext, sb: { id: string; projectId: string; videoId: string; runId: string | null; scriptId: string; style: string; character: Prisma.JsonValue; characterRefAssetId: string | null; scenes: Scene[] }, sceneNo: number, patch: Partial<Scene>, source: 'edited' | 'scene_regenerated') {
    const v = (await tx.storyboard.aggregate({ where: { videoId: sb.videoId }, _max: { version: true } }))._max.version ?? 0;
    return tx.storyboard.create({
      data: {
        workspaceId: a.workspaceId, projectId: sb.projectId, videoId: sb.videoId, runId: sb.runId, scriptId: sb.scriptId, version: v + 1, style: sb.style,
        characterRefAssetId: sb.characterRefAssetId, // FR-SB-03: the reference image carries over to every new version
        character: sb.character === null ? Prisma.DbNull : json(sb.character), source, createdBy: a.userId,
        scenes: {
          create: sb.scenes.map((c) => {
            const x = c.sceneNo === sceneNo ? { ...c, ...patch } : c;
            return { workspaceId: a.workspaceId, sceneNo: x.sceneNo, durationMs: x.durationMs, narration: x.narration, caption: x.caption, prompt: x.prompt, camera: x.camera, movement: x.movement, transition: x.transition, hasCharacter: x.hasCharacter, videoModeOverride: x.videoModeOverride, assetId: x.assetId, entityIds: x.entityIds };
          }),
        },
      },
      include: { scenes: true },
    });
  }

  async patchScene(a: AuthContext, sceneId: string, input: z.output<typeof PatchSceneBody>): Promise<StoryboardView> {
    const scene = await this.sceneContext(a, sceneId);
    if (input.assetId) {
      // FR-MED-03: only this workspace's pictures and clips (404 across workspaces, like every other id).
      const asset = await this.prisma.mediaAsset.findFirst({ where: { id: input.assetId, workspaceId: a.workspaceId }, select: { mime: true } });
      if (!asset) throw Errors.notFound('Media asset');
      if (!/^(image|video)\//.test(asset.mime)) throw new AppError(400, 'VALIDATION_FAILED', 'Only a picture or a video clip can be used for a scene.');
    }
    if (input.entityIds?.length) {
      // docs/29 V6: only live entities from this project's client library.
      const project = await this.prisma.project.findFirstOrThrow({ where: { id: scene.storyboard.projectId, workspaceId: a.workspaceId }, select: { clientId: true } });
      await this.library.assertUsable(a.workspaceId, project.clientId, input.entityIds);
    }
    const sb = await this.prisma.$transaction((tx) => this.copyStoryboard(tx, a, scene.storyboard, scene.sceneNo, input as Partial<Scene>, 'edited'));
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'content.scene.edit', targetType: 'project', targetId: scene.storyboard.projectId, after: { sceneNo: scene.sceneNo, ...input, version: sb.version }, ip: a.ip });
    await this.event(scene.storyboard.runId, a.workspaceId, 'content.scene_edited', `Storyboard scene ${scene.sceneNo} edited (version ${sb.version})`);
    return this.storyboardView(scene.storyboard.videoId, sb);
  }

  /**
   * docs/35 G23 (FR-BUD-04): scene regenerations count toward the storyboard step's regeneration limit for the run
   * (the same count the run page shows). 0 = no limit.
   */
  private async regenGuard(a: AuthContext, runId: string, sceneNo: number) {
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId }, select: { maxRegenerations: true } });
    if (ws.maxRegenerations) {
      const used = await this.prisma.runCommand.count({ where: { runId, targetNode: 'story', command: 'regenerate' } });
      if (used >= ws.maxRegenerations) throw new AppError(409, 'LIMIT_REACHED', `The storyboard was already regenerated ${used} times in this run, the workspace limit. An admin can raise it in Settings → Workspace.`);
    }
    await this.prisma.runCommand.create({ data: { runId, workspaceId: a.workspaceId, command: 'regenerate', targetNode: 'story', sceneNo, actorId: a.userId, handledAt: new Date() } });
  }

  /** Runs on a worker (interactive lane). */
  async regenerateSceneNow(a: AuthContext, sceneId: string, guidance?: string): Promise<StoryboardView> {
    const scene = await this.sceneContext(a, sceneId);
    const sb = scene.storyboard;
    if (sb.runId) await this.regenGuard(a, sb.runId, scene.sceneNo);
    const input = { style: sb.style, scene: { sceneNo: scene.sceneNo, text: scene.narration, caption: scene.caption, estMs: scene.durationMs }, guidance: guidance ?? null, seed: `${sceneId}:${Date.now()}` };
    const scope: CallScope = { workspaceId: a.workspaceId, projectId: sb.projectId, runId: sb.runId, node: 'story', attempt: 1, label: `Storyboard, scene ${scene.sceneNo} (regenerate)` };
    let call;
    try {
      call = await this.gateway.call<string>(scope, 'text', {
        kind: 'text', promptId: scenePrompt.id, promptVersion: scenePrompt.version, system: scenePrompt.system, user: scenePrompt.render(input), maxOutTokens: scenePrompt.maxOutTokens,
        simulate: () => JSON.stringify(scenePrompt.simulate(input)),
      }, AbortSignal.timeout(120_000));
    } catch (e) { asHttp(e); }
    let parsed;
    try { parsed = scenePrompt.schema.safeParse(JSON.parse(call.data)); } catch { parsed = { success: false as const }; }
    if (!parsed.success) asHttp(BadOutputError('The model returned an invalid scene. Try again.'));
    const fresh = parsed.data;
    const alerts: RealtimeEvent[] = [];
    const next = await this.prisma.$transaction(async (tx) => {
      await this.bill(tx, a, sb.runId, `scene-regen:${sceneId}:${call.holdId ?? Date.now()}`, call, alerts);
      return this.copyStoryboard(tx, a, sb, scene.sceneNo, { prompt: fresh.prompt, camera: fresh.camera, movement: fresh.movement, transition: fresh.transition, hasCharacter: fresh.hasCharacter }, 'scene_regenerated');
    });
    alerts.forEach((e) => this.realtime.workspace(a.workspaceId, e));
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'content.scene.regenerate', targetType: 'project', targetId: sb.projectId, after: { sceneNo: scene.sceneNo, guidance, version: next.version, providerId: call.providerId }, ip: a.ip });
    await this.event(sb.runId, a.workspaceId, 'content.scene_regenerated', `Storyboard scene ${scene.sceneNo} regenerated with ${call.providerId} (version ${next.version})`);
    return this.storyboardView(sb.videoId, next);
  }

  // ───────────────────────── voice ─────────────────────────

  async voice(a: AuthContext, ref: VideoRef): Promise<VoiceView> {
    const { video } = await this.scope(a, ref);
    const t = await this.prisma.voiceTrack.findFirst({ where: { videoId: video.id }, orderBy: { version: 'desc' } });
    if (!t) throw Errors.notFound('Voice track');
    const script = await this.prisma.script.findUnique({ where: { id: t.scriptId }, select: { version: true, language: true, scenes: true } });
    const latestScript = await this.prisma.script.findFirst({ where: { videoId: video.id, language: script?.language ?? t.language }, orderBy: { version: 'desc' }, select: { id: true } });
    const words = (JSON.parse((await this.media.getBuffer(t.timingsAssetId)).toString('utf8')) as { words: VoiceView['words'] }).words;
    return {
      id: t.id, version: t.version, scriptId: t.scriptId, scriptVersion: script?.version ?? 0, stale: !!latestScript && latestScript.id !== t.scriptId,
      voice: t.voice, speed: Number(t.speed), language: t.language, providerId: t.providerId, alignerId: t.alignerId, simulated: t.simulated,
      durationMs: t.durationMs, audioUrl: this.media.fileUrl(t.audioAssetId), words, createdAt: t.createdAt.toISOString(),
      lines: lineVoices(t, (script?.scenes ?? []) as { text: string; voice?: string }[], words),
    };
  }

  /**
   * FR-VO-03: regenerate one line of the newest voice track without regenerating the rest. The line (one script scene)
   * is spoken again with the track's voice, speed and language, spliced in over its span with short crossfades, and the
   * whole track is re-aligned (word timings shift for everything after it). The result is a new voice track version;
   * re-render (Edit & render) to use it in the video.
   */
  /** Runs on a worker (interactive lane). */
  async regenerateLineNow(a: AuthContext, ref: VideoRef, lineNo: number): Promise<VoiceView> {
    const { project, video } = await this.scope(a, ref);
    const t = await this.prisma.voiceTrack.findFirst({ where: { videoId: video.id }, orderBy: { version: 'desc' } });
    if (!t) throw Errors.notFound('Voice track');
    const script = await this.prisma.script.findUniqueOrThrow({ where: { id: t.scriptId }, select: { scenes: true } });
    const scenes = script.scenes as { text: string; voice?: string }[];
    const texts = scenes.map((x) => x.text);
    if (!Number.isInteger(lineNo) || lineNo < 1 || lineNo > texts.length) throw Errors.notFound('Voice line');
    const words = (JSON.parse((await this.media.getBuffer(t.timingsAssetId)).toString('utf8')) as { words: VoiceView['words'] }).words;
    // docs/37 phase B: the line is spoken again in its own voice (a story character's), not the track's main voice.
    const line = lineVoices(t, scenes, words)[lineNo - 1]!;
    const language: ScriptLanguage = isScriptLanguage(t.language) ? t.language : 'en';
    const scope: CallScope = { workspaceId: a.workspaceId, projectId: project.id, node: 'voice', attempt: 1, label: `Voice, line ${lineNo} (regenerate)` };
    const signal = AbortSignal.timeout(300_000);
    let tts, align;
    try {
      tts = await this.gateway.call<{ wav: Buffer; durationMs: number }>(scope, 'speech', { kind: 'speech', text: line.text, voice: line.voice, speed: Number(t.speed), language }, signal);
    } catch (e) { asHttp(e); }
    const wav = await this.render.spliceAudio(await this.media.getBuffer(t.audioAssetId), tts.data.wav, { startS: line.startMs / 1000, endS: line.endMs / 1000 }, signal);
    const durationMs = (await this.render.probe(wav)).durationMs;
    try {
      align = await this.gateway.call<{ words: VoiceView['words'] }>({ ...scope, label: 'Voice word timings (line regenerate)' }, 'transcribe', { kind: 'transcribe', wav, text: texts.join(' '), language, durationMs }, signal);
    } catch (e) { asHttp(e); }
    const key = `voice-line:${t.id}:${lineNo}:${Date.now()}`;
    const meta = { workspaceId: a.workspaceId, projectId: project.id, videoId: video.id, runId: t.runId };
    const audio = await this.media.put({ ...meta, kind: 'audio', body: wav, mime: 'audio/wav', durationMs, providerId: tts.providerId, idempotencyKey: `${key}:audio` });
    const timings = await this.media.put({ ...meta, kind: 'timings', body: Buffer.from(JSON.stringify({ words: align.data.words })), mime: 'application/json', providerId: align.providerId, idempotencyKey: `${key}:timings` });
    const alerts: RealtimeEvent[] = [];
    const created = await this.prisma.$transaction(async (tx) => {
      const v = (await tx.voiceTrack.aggregate({ where: { videoId: video.id }, _max: { version: true } }))._max.version ?? 0;
      const row = await tx.voiceTrack.create({
        data: {
          workspaceId: a.workspaceId, projectId: project.id, videoId: video.id, runId: t.runId, scriptId: t.scriptId, version: v + 1, voice: t.voice, speed: t.speed, language: t.language,
          providerId: tts.providerId, alignerId: align.providerId, simulated: tts.simulated, audioAssetId: audio.id, timingsAssetId: timings.id, durationMs, sourceKey: key,
        },
      });
      await this.bill(tx, a, null, `${key}:tts`, tts, alerts);
      await this.bill(tx, a, null, `${key}:align`, align, alerts);
      return row;
    });
    alerts.forEach((e) => this.realtime.workspace(a.workspaceId, e));
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'content.voice.line_regenerated', targetType: 'project', targetId: project.id, after: { videoId: video.id, lineNo, fromVersion: t.version, version: created.version }, ip: a.ip });
    await this.event(t.runId, a.workspaceId, 'content.voice_line', `Voice line ${lineNo} regenerated (voice version ${created.version}). Re-render to use it.`);
    return this.voice(a, ref);
  }

  /** Project route: the project default (all videos without their own voice). Video route: that video's override. */
  async setVoice(a: AuthContext, ref: VideoRef, voice: string, speed: number) {
    if ('videoId' in ref) {
      const { project, video } = await this.scope(a, ref);
      await this.prisma.video.update({ where: { id: video.id }, data: { voice, voiceSpeed: speed, version: { increment: 1 } } });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'content.voice.set', targetType: 'project', targetId: project.id, after: { voice, speed, videoId: video.id }, ip: a.ip });
      return { voice, speed };
    }
    const projectId = ref.projectId;
    await this.project(a, projectId);
    await this.prisma.project.update({ where: { id: projectId }, data: { voice, voiceSpeed: speed, version: { increment: 1 } } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'content.voice.set', targetType: 'project', targetId: projectId, after: { voice, speed }, ip: a.ip });
    return { voice, speed };
  }

  /** A short sample with the project's speech route (FR-VO-01). Same text + voice + speed reuses the stored sample. */
  /** Runs on a worker (interactive lane). */
  async previewNow(a: AuthContext, ref: VideoRef, voice: string, speed: number, text: string): Promise<VoicePreview> {
    const { project: p } = await this.scope(a, ref);
    // A local voice speaks its own language; a cloud voice (FR-SCR-02) speaks the project's.
    const own = VOICES.find((v) => v.id === voice)?.language ?? 'en';
    const language: ScriptLanguage = own !== 'multi' ? own : isScriptLanguage(p.language) ? p.language : 'en';
    // v2: samples made before simulated cloud voices spoke (quiet tones) are not reused. The simulation mode is part of
    // the key, so a sample made in simulation is never served once real keys are live (and vice versa).
    const key = `preview@2:${a.workspaceId}:${sha(`${voice}|${speed}|${text}|${language}|${aiSimulation ? 'sim' : 'live'}`)}`;
    const existing = await this.prisma.mediaAsset.findUnique({ where: { idempotencyKey: key } });
    if (existing) {
      const providerId = existing.providerId ?? 'kokoro';
      return { audioUrl: this.media.fileUrl(existing.id), durationMs: existing.durationMs ?? 0, providerId, simulated: aiSimulation && providerDef(providerId)?.tier !== 'local' };
    }
    const scope: CallScope = { workspaceId: a.workspaceId, projectId: p.id, node: 'voice', attempt: 1, label: 'Voice preview' };
    let call;
    try {
      call = await this.gateway.call<{ wav: Buffer; durationMs: number }>(scope, 'speech', { kind: 'speech', text, voice, speed, language }, AbortSignal.timeout(60_000));
    } catch (e) { asHttp(e); }
    const asset = await this.media.put({ workspaceId: a.workspaceId, projectId: p.id, kind: 'preview', body: call.data.wav, mime: 'audio/wav', durationMs: call.data.durationMs, providerId: call.providerId, idempotencyKey: key });
    const alerts: RealtimeEvent[] = [];
    await this.prisma.$transaction((tx) => this.bill(tx, a, null, key, call, alerts));
    alerts.forEach((e) => this.realtime.workspace(a.workspaceId, e));
    return { audioUrl: this.media.fileUrl(asset.id), durationMs: call.data.durationMs, providerId: call.providerId, simulated: call.simulated };
  }
}

/**
 * FR-VO-03 line spans plus (docs/37 phase B) each line's voice: the scene's own voice when it can speak the track's
 * language, else the track's voice, as the voice step chose them.
 */
function lineVoices(t: { voice: string; language: string; durationMs: number }, scenes: { text: string; voice?: string }[], words: VoiceView['words']) {
  const usable = new Set(voicesFor(t.language).map((v) => v.id));
  return voiceLines(scenes.map((x) => x.text), words, t.durationMs).map((l, i) => {
    const own = scenes[i]?.voice;
    return { ...l, voice: own && usable.has(own) ? own : t.voice };
  });
}
