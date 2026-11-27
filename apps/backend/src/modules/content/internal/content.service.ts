import { Injectable } from '@nestjs/common';
import { Prisma, type Scene, type Script } from '@prisma/client';
import { createHash } from 'crypto';
import type { z } from 'zod';
import {
  BadOutputError, estimateSpeechMs, StepError, VOICES,
  type IdeasView, type NichesView, type PatchSceneBody, type SaveScriptBody, type ScriptsView, type ScriptView, type StoryboardView, type VoicePreview, type VoiceView,
} from '@cf/shared';
import { AppError, Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { AiBudget, AiGateway, GateRequired, type CallScope, type UsageCall } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';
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

/** Projects' content documents (docs/09 §2.4): niches, ideas, script versions, storyboard versions, voice tracks. */
@Injectable()
export class ContentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimePublisher,
    private readonly audit: AuditService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly media: MediaService,
  ) {}

  private async project(a: AuthContext, projectId: string) {
    const p = await this.prisma.project.findFirst({ where: { id: projectId, workspaceId: a.workspaceId } });
    if (!p) throw Errors.notFound('Project');
    return p;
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

  async ideas(a: AuthContext, projectId: string): Promise<IdeasView> {
    await this.project(a, projectId);
    const latest = await this.prisma.contentIdea.findFirst({ where: { projectId }, orderBy: { setVersion: 'desc' }, select: { setVersion: true } });
    if (!latest) throw Errors.notFound('Ideas');
    const rows = await this.prisma.contentIdea.findMany({ where: { projectId, setVersion: latest.setVersion }, orderBy: { rank: 'asc' } });
    return {
      setVersion: latest.setVersion, runId: rows[0]?.runId ?? null, niche: rows[0]?.niche ?? null, createdAt: rows[0]?.createdAt.toISOString() ?? new Date().toISOString(),
      items: rows.map((r) => ({
        id: r.id, rank: r.rank, chosen: r.chosen, chosenBy: (r.chosenBy as 'auto' | 'user' | null) ?? null,
        hook: r.hook, angle: r.angle, format: r.format as IdeasView['items'][number]['format'], whyNow: r.whyNow, score: r.score, source: r.source as IdeasView['items'][number]['source'],
      })),
    };
  }

  async chooseIdea(a: AuthContext, projectId: string, ideaId: string): Promise<IdeasView> {
    await this.project(a, projectId);
    const idea = await this.prisma.contentIdea.findFirst({ where: { id: ideaId, projectId } });
    if (!idea) throw Errors.notFound('Idea');
    const latest = await this.prisma.contentIdea.aggregate({ where: { projectId }, _max: { setVersion: true } });
    if (idea.setVersion !== latest._max.setVersion) throw Errors.conflict('This idea is from an older research set. Choose from the latest ideas.');
    await this.prisma.$transaction([
      this.prisma.contentIdea.updateMany({ where: { projectId, setVersion: idea.setVersion }, data: { chosen: false, chosenBy: null, chosenAt: null } }),
      this.prisma.contentIdea.update({ where: { id: idea.id }, data: { chosen: true, chosenBy: 'user', chosenAt: new Date() } }),
    ]);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'content.idea.choose', targetType: 'project', targetId: projectId, after: { ideaId, hook: idea.hook }, ip: a.ip });
    await this.event(idea.runId, a.workspaceId, 'content.idea_chosen', `You chose the idea "${idea.hook}". Regenerate the script to use it.`);
    return this.ideas(a, projectId);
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

  async scripts(a: AuthContext, projectId: string, language?: string): Promise<ScriptsView> {
    const p = await this.project(a, projectId);
    const lang = language ?? p.language;
    const rows = await this.prisma.script.findMany({ where: { projectId, language: lang }, orderBy: { version: 'desc' } });
    const names = await this.names(rows.map((r) => r.createdBy));
    return {
      current: rows[0] ? this.scriptView(rows[0], names) : null,
      versions: rows.map((s) => ({ id: s.id, version: s.version, language: s.language, source: s.source as ScriptView['source'], estDurationMs: s.estDurationMs, createdAt: s.createdAt.toISOString(), createdBy: s.createdBy ? names.get(s.createdBy) ?? "A teammate" : null })),
    };
  }

  async scriptVersion(a: AuthContext, projectId: string, version: number, language?: string): Promise<ScriptView> {
    const p = await this.project(a, projectId);
    const s = await this.prisma.script.findUnique({ where: { projectId_language_version: { projectId, language: language ?? p.language, version } } });
    if (!s) throw Errors.notFound('Script version');
    return this.scriptView(s, await this.names([s.createdBy]));
  }

  private async newScriptVersion(a: AuthContext, projectId: string, language: string, basedOn: Script, data: Pick<Script, 'title' | 'hook' | 'body' | 'cta'> & { scenes: unknown }, source: 'edited' | 'restored') {
    const proj = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { clientId: true } });
    const kit = await this.prisma.brandKit.findUnique({ where: { clientId: proj.clientId } });
    const scenes = data.scenes as { text: string; caption: string }[];
    const narration = scenes.map((s) => s.text).join(' ');
    const est = estimateSpeechMs(narration, language);
    const banned = findBanned(`${data.title} ${data.hook} ${data.body} ${data.cta} ${narration} ${scenes.map((s) => s.caption).join(' ')}`, kit?.bannedWords ?? []);
    try {
      const s = await this.prisma.$transaction(async (tx) => {
        const latest = await tx.script.findFirst({ where: { projectId, language }, orderBy: { version: 'desc' } });
        return tx.script.create({
          data: {
            workspaceId: a.workspaceId, projectId, runId: basedOn.runId, version: (latest?.version ?? 0) + 1, language, title: data.title, hook: data.hook, body: data.body, cta: data.cta,
            scenes: json(data.scenes), estDurationMs: est, targetMs: basedOn.targetMs, source, basedOnVersion: basedOn.version, bannedFound: banned, createdBy: a.userId,
          },
        });
      });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: `content.script.${source === 'edited' ? 'save' : 'restore'}`, targetType: 'project', targetId: projectId, after: { version: s.version, basedOn: basedOn.version }, ip: a.ip });
      await this.event(basedOn.runId, a.workspaceId, 'content.script_saved', `Script version ${s.version} ${source === 'edited' ? 'saved' : `restored from version ${basedOn.version}`}${banned.length ? ` (banned words: ${banned.join(', ')})` : ''}`);
      return this.scriptView(s, await this.names([s.createdBy]));
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.precondition('Someone saved a newer version just now. Reload to see it.');
      throw e;
    }
  }

  async saveScript(a: AuthContext, projectId: string, input: z.output<typeof SaveScriptBody>): Promise<ScriptView> {
    await this.project(a, projectId);
    const latest = await this.prisma.script.findFirst({ where: { projectId, language: input.language }, orderBy: { version: 'desc' } });
    if (!latest) {
      // The first script in this language (FR-SCR-02), e.g. a Hindi version written or pasted by the team.
      if (input.basedOnVersion !== 0) throw Errors.precondition(`There is no ${input.language} script yet; save it as the first version (basedOnVersion 0).`, { currentVersion: 0 });
      return this.firstScript(a, projectId, input);
    }
    if (input.basedOnVersion === 0) throw Errors.precondition(`A ${input.language} script already exists (version ${latest.version}). Reload to edit it.`, { currentVersion: latest.version });
    if (latest.version !== input.basedOnVersion) throw Errors.precondition(`Version ${latest.version} was saved after the one you edited (${input.basedOnVersion}). Reload, then re-apply your changes.`, { currentVersion: latest.version });
    const scenes = input.scenes.map((s, i) => ({ sceneNo: i + 1, text: s.text, caption: s.caption }));
    return this.newScriptVersion(a, projectId, input.language, latest, { title: input.title, hook: input.hook, body: input.body, cta: input.cta, scenes }, 'edited');
  }

  private async firstScript(a: AuthContext, projectId: string, input: z.output<typeof SaveScriptBody>): Promise<ScriptView> {
    const p = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const kit = await this.prisma.brandKit.findUnique({ where: { clientId: p.clientId } });
    const scenes = input.scenes.map((s, i) => ({ sceneNo: i + 1, text: s.text, caption: s.caption }));
    const narration = scenes.map((s) => s.text).join(' ');
    const banned = findBanned(`${input.title} ${input.hook} ${input.body} ${input.cta} ${narration} ${scenes.map((s) => s.caption).join(' ')}`, kit?.bannedWords ?? []);
    try {
      const s = await this.prisma.script.create({
        data: {
          workspaceId: a.workspaceId, projectId, version: 1, language: input.language, title: input.title, hook: input.hook, body: input.body, cta: input.cta,
          scenes: json(scenes), estDurationMs: estimateSpeechMs(narration, input.language), targetMs: p.targetSeconds * 1000, source: 'edited', bannedFound: banned, createdBy: a.userId,
        },
      });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'content.script.save', targetType: 'project', targetId: projectId, after: { version: 1, language: input.language }, ip: a.ip });
      return this.scriptView(s, await this.names([s.createdBy]));
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.precondition('Someone saved this language just now. Reload to see it.');
      throw e;
    }
  }

  async restoreScript(a: AuthContext, projectId: string, version: number, language: string): Promise<ScriptView> {
    await this.project(a, projectId);
    const old = await this.prisma.script.findUnique({ where: { projectId_language_version: { projectId, language, version } } });
    if (!old) throw Errors.notFound('Script version');
    return this.newScriptVersion(a, projectId, language, old, { title: old.title, hook: old.hook, body: old.body, cta: old.cta, scenes: old.scenes }, 'restored');
  }

  // ───────────────────────── storyboard ─────────────────────────

  private async storyboardView(projectId: string, sb: { id: string; version: number; scriptId: string; style: string; character: Prisma.JsonValue; createdAt: Date; scenes: Scene[] }): Promise<StoryboardView> {
    const script = await this.prisma.script.findUnique({ where: { id: sb.scriptId } });
    const latestScript = script ? await this.prisma.script.findFirst({ where: { projectId, language: script.language }, orderBy: { version: 'desc' }, select: { id: true } }) : null;
    const scenes = [...sb.scenes].sort((x, y) => x.sceneNo - y.sceneNo);
    return {
      id: sb.id, version: sb.version, scriptId: sb.scriptId, scriptVersion: script?.version ?? 0, stale: !!latestScript && latestScript.id !== sb.scriptId,
      style: sb.style, character: (sb.character as { description: string } | null) ?? null,
      totalMs: scenes.reduce((s, c) => s + c.durationMs, 0), scriptMs: script?.estDurationMs ?? 0, createdAt: sb.createdAt.toISOString(),
      versions: await this.prisma.storyboard.count({ where: { projectId } }),
      scenes: scenes.map((c) => ({
        id: c.id, sceneNo: c.sceneNo, durationMs: c.durationMs, narration: c.narration, caption: c.caption, prompt: c.prompt,
        camera: c.camera as StoryboardView['scenes'][number]['camera'], movement: c.movement as StoryboardView['scenes'][number]['movement'],
        transition: c.transition as StoryboardView['scenes'][number]['transition'], hasCharacter: c.hasCharacter,
        videoModeOverride: c.videoModeOverride as StoryboardView['scenes'][number]['videoModeOverride'],
      })),
    };
  }

  async storyboard(a: AuthContext, projectId: string): Promise<StoryboardView> {
    await this.project(a, projectId);
    const sb = await this.prisma.storyboard.findFirst({ where: { projectId }, orderBy: { version: 'desc' }, include: { scenes: true } });
    if (!sb) throw Errors.notFound('Storyboard');
    return this.storyboardView(projectId, sb);
  }

  /** Every scene change is a new storyboard version (history kept); only the target scene differs (FR-SB-02). */
  private async sceneContext(a: AuthContext, sceneId: string) {
    const scene = await this.prisma.scene.findFirst({ where: { id: sceneId, workspaceId: a.workspaceId }, include: { storyboard: { include: { scenes: true } } } });
    if (!scene) throw Errors.notFound('Scene');
    const latest = await this.prisma.storyboard.aggregate({ where: { projectId: scene.storyboard.projectId }, _max: { version: true } });
    if (scene.storyboard.version !== latest._max.version) throw Errors.conflict('This scene belongs to an older storyboard version. Edit the latest one.');
    return scene;
  }

  private async copyStoryboard(tx: Tx, a: AuthContext, sb: { id: string; projectId: string; runId: string | null; scriptId: string; style: string; character: Prisma.JsonValue; scenes: Scene[] }, sceneNo: number, patch: Partial<Scene>, source: 'edited' | 'scene_regenerated') {
    const v = (await tx.storyboard.aggregate({ where: { projectId: sb.projectId }, _max: { version: true } }))._max.version ?? 0;
    return tx.storyboard.create({
      data: {
        workspaceId: a.workspaceId, projectId: sb.projectId, runId: sb.runId, scriptId: sb.scriptId, version: v + 1, style: sb.style,
        character: sb.character === null ? Prisma.DbNull : json(sb.character), source, createdBy: a.userId,
        scenes: {
          create: sb.scenes.map((c) => {
            const x = c.sceneNo === sceneNo ? { ...c, ...patch } : c;
            return { workspaceId: a.workspaceId, sceneNo: x.sceneNo, durationMs: x.durationMs, narration: x.narration, caption: x.caption, prompt: x.prompt, camera: x.camera, movement: x.movement, transition: x.transition, hasCharacter: x.hasCharacter, videoModeOverride: x.videoModeOverride };
          }),
        },
      },
      include: { scenes: true },
    });
  }

  async patchScene(a: AuthContext, sceneId: string, input: z.output<typeof PatchSceneBody>): Promise<StoryboardView> {
    const scene = await this.sceneContext(a, sceneId);
    const sb = await this.prisma.$transaction((tx) => this.copyStoryboard(tx, a, scene.storyboard, scene.sceneNo, input as Partial<Scene>, 'edited'));
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'content.scene.edit', targetType: 'project', targetId: scene.storyboard.projectId, after: { sceneNo: scene.sceneNo, ...input, version: sb.version }, ip: a.ip });
    await this.event(scene.storyboard.runId, a.workspaceId, 'content.scene_edited', `Storyboard scene ${scene.sceneNo} edited (version ${sb.version})`);
    return this.storyboardView(scene.storyboard.projectId, sb);
  }

  async regenerateScene(a: AuthContext, sceneId: string, guidance?: string): Promise<StoryboardView> {
    const scene = await this.sceneContext(a, sceneId);
    const sb = scene.storyboard;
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
    return this.storyboardView(sb.projectId, next);
  }

  // ───────────────────────── voice ─────────────────────────

  async voice(a: AuthContext, projectId: string): Promise<VoiceView> {
    await this.project(a, projectId);
    const t = await this.prisma.voiceTrack.findFirst({ where: { projectId }, orderBy: { version: 'desc' } });
    if (!t) throw Errors.notFound('Voice track');
    const script = await this.prisma.script.findUnique({ where: { id: t.scriptId }, select: { version: true, language: true } });
    const latestScript = await this.prisma.script.findFirst({ where: { projectId, language: script?.language ?? t.language }, orderBy: { version: 'desc' }, select: { id: true } });
    const words = (JSON.parse((await this.media.getBuffer(t.timingsAssetId)).toString('utf8')) as { words: VoiceView['words'] }).words;
    return {
      id: t.id, version: t.version, scriptId: t.scriptId, scriptVersion: script?.version ?? 0, stale: !!latestScript && latestScript.id !== t.scriptId,
      voice: t.voice, speed: Number(t.speed), language: t.language, providerId: t.providerId, alignerId: t.alignerId, simulated: t.simulated,
      durationMs: t.durationMs, audioUrl: this.media.fileUrl(t.audioAssetId), words, createdAt: t.createdAt.toISOString(),
    };
  }

  async setProjectVoice(a: AuthContext, projectId: string, voice: string, speed: number) {
    await this.project(a, projectId);
    await this.prisma.project.update({ where: { id: projectId }, data: { voice, voiceSpeed: speed, version: { increment: 1 } } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'content.voice.set', targetType: 'project', targetId: projectId, after: { voice, speed }, ip: a.ip });
    return { voice, speed };
  }

  /** A short sample with the project's speech route (FR-VO-01). Same text + voice + speed reuses the stored sample. */
  async preview(a: AuthContext, projectId: string, voice: string, speed: number, text: string): Promise<VoicePreview> {
    const p = await this.project(a, projectId);
    const language = VOICES.find((v) => v.id === voice)?.language ?? 'en';
    const key = `preview:${a.workspaceId}:${sha(`${voice}|${speed}|${text}`)}`;
    const existing = await this.prisma.mediaAsset.findUnique({ where: { idempotencyKey: key } });
    if (existing) return { audioUrl: this.media.fileUrl(existing.id), durationMs: existing.durationMs ?? 0, providerId: existing.providerId ?? 'kokoro', simulated: false };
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
