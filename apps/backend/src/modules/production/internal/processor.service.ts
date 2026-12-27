import { Injectable } from '@nestjs/common';
import { Prisma, type Scene } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { readFile, rm, writeFile } from 'fs/promises';
import { deflateSync } from 'zlib';
import { BadOutputError, DEFAULT_CAPTION_STYLE, QC_UNCHECKED_ALWAYS, safeZoneText, effectiveMode, formatSize, KIT_PRESETS, laneSceneMode, pickHeroScenes, videoStyleDef, type StyleRoute, type VideoStyleDef, type AspectRatio, musicTrackFor, nodeDef, PermanentError, speakerBreaks, storyRefPrompt, TransientError, type SpokenScene, type CaptionStyle, type MusicTrack, type NodeId, type VideoMode } from '@cf/shared';
import { config } from '../../../platform/config';
import { PrismaService } from '../../../platform/platform.module';
import { brandFont, withBrandFont } from '../../../platform/fonts';
import { runVideo } from '../../../platform/videos';
import { AiGateway, GateRequired, RegenerateScenes, stockQuery, type CallScope, type NodeRequest, type NodeResult, type StockClip, type UsageCall } from '../../ai-gateway/public';
import { logger } from '../../../platform/logger';
import { ApprovalService } from '../../approval/public';
import { MediaService } from '../../media/public';
import { contrast, RenderService, SEGMENT_FRAMES, type Palette, type WordTiming } from '../../render/public';
import { MotionFarm } from './motion-farm';
import { captionStyleFor, clipMotion, lookRef, motionLook, musicFor, styleSuffix, StyleLookService, StyleScoreService, type ActiveLook } from '../../style/public';
import { buildPreset, type PresetId } from './presets';
import { applyTokens, MotionTemplateService, type ResolvedTemplate } from './templates.service';
import { MotionOutput, motionRepairUser, motionSystem, motionUser, MOTION_PROMPT_VERSION, simulateMotion, withPreviewDriver, type MotionFault, type MotionInput } from './motion';
import { runQc } from './qc';
import { EpisodeSteps } from './episode-steps';
import { runStoryboard, sceneSig } from './storyboard-lineage';
import { SCENE_QC_MAX_AUTO, SCENE_QC_VERSION, sceneChecks, SceneJudgement, sceneJudgeSystem, sceneJudgeUser, simulateJudgement, type SceneQcInput } from './scene-qc';

/** FR-REN-01 logo card lengths: under QC's frozen (2 s) and silence (1.5 s, the music bed plays) limits. */
const INTRO_MS = 1200;
const OUTRO_MS = 1600;

export const PRODUCTION_NODES: NodeId[] = ['image', 'video', 'edit', 'qc'];
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const DEFAULT_PALETTE: Palette = { bg: '#14141a', fg: '#f5f3ee', accent: '#7c6cf0' };
const FREE: Omit<UsageCall, 'latencyMs'> = { providerId: 'internal', model: 'local-render', costUsd: 0, units: { calls: 1 }, holdId: null, notes: [], simulated: false };

/** Size of the output video (1080×1920@30 by default; tests shrink it for speed). */
/** docs/29 V9: the pixel size of a format. RENDER_WIDTH × RENDER_HEIGHT is the 9:16 size (short side × long side). */
const size = (format: string = '9x16') => ({ ...formatSize(format, config.RENDER_WIDTH, config.RENDER_HEIGHT), fps: config.RENDER_FPS });
const asFormat = (x: string | null | undefined): AspectRatio => (x === '16x9' || x === '1x1' ? x : '9x16');
/** Image prompts for other shapes say so (vertical prompts stay exactly as they were). */
const COMPOSITION: Record<AspectRatio, string> = { '9x16': '', '16x9': ' Wide horizontal 16:9 composition.', '1x1': ' Square 1:1 composition, subject centred.' };
const ORIENTATION = { '9x16': 'portrait', '16x9': 'landscape', '1x1': 'square' } as const;

const ENTITY_LABEL: Record<string, string> = { character: 'Character', setting: 'Setting', prop: 'Prop' };

interface SceneCtx {
  /** docs/29 V9: the project's native format; every scene image, clip and Motion page is made in it. */
  format: AspectRatio;
  req: NodeRequest; scope: CallScope; sourceKey: string; projectId: string; videoId: string; workspaceId: string; videoMode: VideoMode;
  storyboard: { id: string; style: string; character: { description: string } | null }; scene: Scene; sceneStartMs: number;
  palette: Palette; brandName: string; voiceWords: WordTiming[]; guidance: string | null; font: { family: string; data: Buffer } | null;
  /** FR-MOT-02: the project's preferred Motion HTML writer (null = the workspace route). */
  motionWriter: string | null;
  /** FR-VID-02: Cheap scenes try a stock clip before the Ken Burns still. */
  stockFootage: boolean;
  /** docs/27 phase D: the project's approved Style Pack (null = brand kit and defaults). */
  look: ActiveLook | null;
  /** docs/29 V10: the project's Motion template (latest version), or null. */
  template: ResolvedTemplate | null;
  /** docs/29 V6: the scene library entities this scene shows. */
  entities: { id: string; kind: string; name: string; description: string; referenceAssetId: string | null; seed: number }[];
  /** docs/37 phase D: when the video is a story chapter, who is in this scene's picture (from the story bible). */
  story: StoryScene | null;
  /** docs/34: the run's named style route (null = no named style), its catalog entry and the hero scenes. */
  style: StyleRoute | null;
  styleDef: VideoStyleDef | null;
  heroes: Set<number>;
}

/** docs/37 phase D: a story chapter scene's cast; `focus` is the speaker when they are in the picture, else the first. */
interface StoryScene { storyId: string; style: string; cast: { id: string; name: string; look: string }[]; focus: { id: string; name: string; look: string } | null }

/**
 * Visual steps (docs/20 Phase 5): image → scene clip (by the scene's video mode) → final assembly → QC.
 * Files go to S3 through MediaService; database rows are written in the step's own transaction (persist).
 */
@Injectable()
export class ProductionProcessor {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: AiGateway,
    private readonly media: MediaService,
    private readonly render: RenderService,
    private readonly approvals: ApprovalService,
    private readonly looks: StyleLookService,
    private readonly scores: StyleScoreService,
    private readonly templates: MotionTemplateService,
    private readonly farm: MotionFarm,
    private readonly episodes: EpisodeSteps,
  ) {}

  handles(node: string) {
    return PRODUCTION_NODES.includes(node as NodeId);
  }

  // ───────────────────────── shared context ─────────────────────────

  private async storyboardFor(runId: string, videoId: string) {
    // docs/35 G2: this run's storyboard with every scene edit saved since (not the version the run first made).
    return runStoryboard(this.prisma, runId, videoId);
  }

  /** The fingerprint of the scene each scene task was made from (docs/35 G2), added to the task output by process(). */
  private readonly madeFrom = new WeakMap<NodeRequest, { sceneSig: string; storyboardVersion: number }>();

  private async brand(projectId: string) {
    const p = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, include: { client: { include: { brandKit: true } } } });
    const colors = (p.client.brandKit?.colors ?? {}) as Record<string, string>;
    const palette: Palette = { bg: colors.background ?? colors.bg ?? DEFAULT_PALETTE.bg, fg: colors.text ?? colors.fg ?? DEFAULT_PALETTE.fg, accent: colors.primary ?? colors.accent ?? DEFAULT_PALETTE.accent };
    // FR-WS-02 captions: white text (or the brand text colour when it reads on the black outline) and spoken words lit
    // in the brand colour (captions.ts drops the highlight if it would not stand out).
    const textOk = colors.text && contrast(colors.text, '#000000') >= 4.5;
    const caption = { primary: textOk ? colors.text! : '#FFFFFF', outline: '#000000', highlight: colors.primary ?? colors.accent };
    // FR-REN-01: logo intro/outro on the brand background.
    const musicStyle = p.client.brandKit?.musicStyle ?? null;
    const captionStyle = (p.client.brandKit?.captionStyle as CaptionStyle | null) ?? DEFAULT_CAPTION_STYLE;
    const logo = p.client.brandKit?.introOutro && p.client.brandKit.logoAssetId ? { assetId: p.client.brandKit.logoAssetId, background: colors.background ?? colors.bg ?? '#111111' } : null;
    // FR-WS-02: the brand font (bundled files only).
    const font = brandFont((p.client.brandKit?.fonts as { heading?: string } | null)?.heading);
    return { project: p, palette, caption: { ...caption, ...(font ? { font: font.family } : {}) }, captionStyle, logo, musicStyle, font, brandName: p.client.name, bannedWords: p.client.brandKit?.bannedWords ?? [] };
  }

  private async voiceFor(videoId: string) {
    const t = await this.prisma.voiceTrack.findFirst({ where: { videoId }, orderBy: { version: 'desc' } });
    if (!t) return null;
    const words = (JSON.parse((await this.media.getBuffer(t.timingsAssetId)).toString('utf8')) as { words: WordTiming[] }).words;
    // docs/37 phase B: where another speaker starts (multi-voice story chapters), so captions break there.
    const script = await this.prisma.script.findUnique({ where: { id: t.scriptId }, select: { scenes: true } });
    const breaks = script ? speakerBreaks(script.scenes as unknown as SpokenScene[], words, t.durationMs) : [];
    return { track: t, words, breaks };
  }

  /**
   * The scene's per-scene choices (mode override, FR-MED-03 library asset) in the video's newest storyboard, when that
   * is newer than `currentId`: a choice made after this run's storyboard applies to regenerations too (undefined = no newer version).
   */
  async latestOverride(videoId: string, sceneNo: number, currentId: string) {
    const latest = await this.prisma.storyboard.findFirst({ where: { videoId }, orderBy: { version: 'desc' }, select: { id: true, scenes: { where: { sceneNo }, select: { videoModeOverride: true, assetId: true, entityIds: true } } } });
    if (!latest || latest.id === currentId || !latest.scenes[0]) return undefined;
    return latest.scenes[0];
  }

  private async sceneCtx(req: NodeRequest): Promise<SceneCtx> {
    const run = await this.prisma.workflowRun.findUniqueOrThrow({ where: { id: req.runId } });
    const sb = await this.storyboardFor(req.runId, run.videoId);
    if (!sb) throw PermanentError('There is no storyboard for this video yet. Run the Storyboard step first.');
    const found = sb.scenes.find((s) => s.sceneNo === req.sceneNo);
    if (!found) throw PermanentError(`Scene ${req.sceneNo} is not in storyboard version ${sb.version}.`);
    // A per-scene mode set after this run's storyboard (it saves a newer storyboard version) applies to regenerations here too.
    const override = await this.latestOverride(run.videoId, found.sceneNo, sb.id);
    const scene = override === undefined ? found : { ...found, videoModeOverride: override.videoModeOverride, assetId: override.assetId, entityIds: override.entityIds };
    this.madeFrom.set(req, { sceneSig: sceneSig(scene), storyboardVersion: sb.version });
    const entityRows = scene.entityIds.length ? await this.prisma.sceneEntity.findMany({ where: { id: { in: scene.entityIds }, workspaceId: run.workspaceId }, select: { id: true, kind: true, name: true, description: true, referenceAssetId: true, seed: true } }) : [];
    const entities = scene.entityIds.map((id) => entityRows.find((e) => e.id === id)).filter((e): e is (typeof entityRows)[number] => !!e);
    const { project, palette, brandName, font } = await this.brand(run.projectId);
    const { settings } = await runVideo(this.prisma, run);
    const style = ((run.options as { styleRoute?: StyleRoute } | null)?.styleRoute) ?? null;
    const voice = await this.voiceFor(run.videoId);
    const sceneStartMs = sb.scenes.filter((s) => s.sceneNo < scene.sceneNo).reduce((n, s) => n + s.durationMs, 0);
    const task = await this.prisma.stepTask.findUniqueOrThrow({ where: { id: req.taskId! }, select: { regen: true, step: { select: { regen: true, guidance: true } } } });
    return {
      req, scope: { runId: req.runId, stepId: req.stepId, taskId: req.taskId, node: req.node, sceneNo: req.sceneNo, attempt: req.attempt, simulate: req.simulate },
      sourceKey: `${req.taskId}:r${task.step.regen}.${task.regen}`, projectId: run.projectId, videoId: run.videoId, workspaceId: run.workspaceId,
      videoMode: settings.videoMode as VideoMode, storyboard: { id: sb.id, style: sb.style, character: sb.character as SceneCtx['storyboard']['character'] },
      scene, sceneStartMs, palette, brandName, font, voiceWords: voice?.words ?? [], guidance: task.step.guidance, format: asFormat(project.aspectRatio),
      motionWriter: project.motionWriter,
      stockFootage: project.stockFootage,
      look: await this.looks.active(run.projectId),
      entities,
      template: await this.templates.forProject(run.workspaceId, project.motionTemplateKey),
      story: await this.storyScene(run.videoId, run.projectId, scene.sceneNo),
      style,
      styleDef: style ? videoStyleDef(style.style) ?? null : null,
      heroes: new Set(style ? pickHeroScenes(sb.scenes, style.heroSeconds) : []),
    };
  }

  /**
   * The scene's video mode: its own override, else (docs/34) its style lane (code → Motion; hybrid → Cheap; AI video →
   * Premium on hero scenes, Cheap elsewhere), else the run's mode.
   */
  private sceneMode(c: SceneCtx): VideoMode {
    const base = c.style ? laneSceneMode(c.style.lane, c.heroes.has(c.scene.sceneNo)) : c.videoMode;
    return effectiveMode(c.scene.videoModeOverride, base);
  }

  /** docs/34: the style's provider order for a capability, and whether its paid tier may use paid providers. */
  private styleScope(c: SceneCtx, ids: string[] | undefined) {
    return c.style && ids?.length ? { preferList: ids, paidStyle: c.style.tier !== 'standard' } : {};
  }

  /** docs/34: the style's finishing passes on a finished scene clip. */
  private async finish(c: SceneCtx, mp4: Buffer, signal: AbortSignal): Promise<Buffer> {
    if (!c.styleDef?.postFx.length) return mp4;
    const { width, height, fps } = size(c.format);
    return this.render.postFx(mp4, c.styleDef.postFx, { durationMs: c.scene.durationMs, width, height, fps }, signal);
  }

  /** Phase 2's failure injection still works on the visual steps (retry tests). */
  private injectFailure(req: NodeRequest) {
    const f = req.simulate?.failScene;
    if (f && f.node === req.node && f.sceneNo === req.sceneNo && req.attempt <= f.times) {
      throw f.kind === 'transient' ? TransientError(`Simulated provider timeout on scene ${req.sceneNo}`) : PermanentError(`Simulated content-policy rejection on scene ${req.sceneNo}`);
    }
  }

  private result(data: Record<string, unknown>, calls: UsageCall[], persist?: NodeResult['persist']): NodeResult {
    const main = calls[0];
    return {
      data, calls, persist, providerId: main.providerId, model: main.model, costUsd: Math.round(calls.reduce((s, c) => s + c.costUsd, 0) * 1e6) / 1e6,
      latencyMs: calls.reduce((s, c) => s + c.latencyMs, 0), units: main.units, holdId: null, notes: calls.flatMap((c) => c.notes), simulated: calls.some((c) => c.simulated),
    };
  }

  private async putThumb(ctx: { workspaceId: string; projectId: string; videoId: string; runId: string }, file: Buffer, key: string, atMs = 0) {
    const jpg = await this.render.thumbnail(file, { atMs, maxWidth: 360 });
    return this.media.put({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, videoId: ctx.videoId, runId: ctx.runId, kind: 'thumbnail', body: jpg, mime: 'image/jpeg', idempotencyKey: key });
  }

  async process(req: NodeRequest, signal: AbortSignal): Promise<NodeResult> {
    switch (req.node) {
      case 'image': return this.stamp(req, await this.image(req, signal));
      case 'video': return this.stamp(req, await this.video(req, signal));
      // docs/39: an audio episode is mixed, mastered and checked as sound (no scenes, no clips).
      case 'edit': return (await this.episodes.isEpisode(req.runId)) ? this.episodes.edit(req, signal) : this.edit(req, signal);
      case 'qc': return (await this.episodes.isEpisode(req.runId)) ? this.episodes.qc(req, signal) : this.qc(req, signal);
      default: throw new Error(`not a production node: ${req.node}`);
    }
  }

  private stamp(req: NodeRequest, r: NodeResult): NodeResult {
    const m = this.madeFrom.get(req);
    return m ? { ...r, data: { ...r.data, ...m } } : r;
  }

  // ───────────────────────── image (per scene) ─────────────────────────

  private async image(req: NodeRequest, signal: AbortSignal): Promise<NodeResult> {
    this.injectFailure(req);
    const c = await this.sceneCtx(req);
    const mode = this.sceneMode(c);
    const t0 = Date.now();
    // FR-MED-03: a scene with a Media Library asset uses it instead of generating (whatever the mode).
    const lib = await this.libraryAsset(c);
    if (lib) {
      // A clip gives its middle frame; a WebP/GIF/AVIF still is converted, since Ken Burns takes PNG or JPEG.
      const imageAssetId = lib.isVideo || !/^image\/(png|jpeg)$/.test(lib.mime)
        ? (await this.media.put({ workspaceId: c.workspaceId, projectId: c.projectId, videoId: c.videoId, runId: req.runId, kind: 'image', body: await this.render.thumbnail(lib.body, lib.isVideo ? { atMs: Math.round((lib.durationMs ?? 0) / 2) } : { maxWidth: 2160 }), mime: 'image/jpeg', providerId: 'media-library', idempotencyKey: `${c.sourceKey}:image` })).id
        : lib.id;
      return this.result({ sceneNo: c.scene.sceneNo, mode, imageAssetId, libraryAssetId: lib.id, providerId: 'media-library', storyboardId: c.storyboard.id }, [{ ...FREE, providerId: 'media-library', model: 'reuse', latencyMs: Date.now() - t0 }]);
    }
    if (mode === 'motion') {
      // Motion scenes are drawn by HTML: no still needed.
      return this.result({ sceneNo: c.scene.sceneNo, mode, skipped: 'Motion scene: no image needed' }, [{ ...FREE, latencyMs: Date.now() - t0 }]);
    }
    // docs/37 phase D: a story scene draws the characters actually in it (their bible looks), not the story's first
    // character, and carries the reference picture of the one in focus.
    const character = c.story ? (c.story.focus ? { description: `${c.story.focus.name}: ${c.story.focus.look}` } : null)
      : c.scene.hasCharacter && c.storyboard.character ? c.storyboard.character : null;
    const alsoIn = c.story ? c.story.cast.filter((x) => x.id !== c.story!.focus?.id).map((x) => ` Also in the picture: ${x.name}: ${x.look}.`).join('') : '';
    // docs/29 V6: the library entities in the scene are described in the prompt (the storyboard's own character once).
    const sameAsMain = (e: SceneCtx['entities'][number]) => e.kind === 'character' && !!character && e.description.trim() === character.description.trim();
    const library = c.entities.filter((e) => !sameAsMain(e)).map((e) => ` ${ENTITY_LABEL[e.kind] ?? 'Element'} "${e.name}": ${e.description}`).join('');
    const base = (character ? `${c.scene.prompt} Character: ${character.description}` : c.scene.prompt) + alsoIn + library;
    const guided = c.guidance ? `${base} Changes requested: ${c.guidance}` : base; // a regenerate with guidance (docs/27 phase E)
    // docs/34: the named style's look (unless the storyboard already wrote it into the scene prompt).
    const styled = c.styleDef?.recipe.stylePrompt && !guided.includes(c.styleDef.recipe.stylePrompt) ? `${guided} Style: ${c.styleDef.recipe.stylePrompt}.` : guided;
    const prompt = (c.look ? `${styled} ${styleSuffix(c.look.pack)}` : styled) + COMPOSITION[c.format]; // docs/27 phase D
    const { width, height } = size(c.format);
    // FR-SB-03: every character scene carries the storyboard's one reference image (made on first need).
    // V6: without a storyboard character, the scene's own library reference (character, then setting, then prop).
    const ref = c.story ? (c.story.focus ? await this.storyRef(c, c.story, c.story.focus, signal) : null)
      : character ? await this.characterRef(c, character.description, signal) : await this.entityRef(c);
    const call = await this.gateway.call<Buffer>({ ...c.scope, label: `Image generation, scene ${c.scene.sceneNo}`, ...this.styleScope(c, c.style?.image) }, 'image', {
      kind: 'image', prompt, caption: c.scene.caption, palette: c.palette, sceneNo: c.scene.sceneNo, seed: c.sourceKey, width, height,
      ...(ref ? { reference: ref.body } : {}),
      ...(c.styleDef?.recipe.negativePrompt ? { negativePrompt: c.styleDef.recipe.negativePrompt } : {}),
    }, signal);
    const asset = await this.media.put({ workspaceId: c.workspaceId, projectId: c.projectId, videoId: c.videoId, runId: req.runId, kind: 'image', body: call.data, mime: call.data[0] === 0xff && call.data[1] === 0xd8 ? 'image/jpeg' : 'image/png', providerId: call.providerId, idempotencyKey: `${c.sourceKey}:image` });
    const { data: _d, capability: _cap, ...usage } = call;
    return this.result(
      { sceneNo: c.scene.sceneNo, mode, imageAssetId: asset.id, providerId: call.providerId, storyboardId: c.storyboard.id, ...(ref ? { characterRefAssetId: ref.id } : {}), stylePack: lookRef(c.look), ...(c.style ? { videoStyle: { style: c.style.style, tier: c.style.tier, version: c.style.recipeVersion, hero: c.heroes.has(c.scene.sceneNo) } } : {}) },
      ref?.usage ? [usage, ref.usage] : [usage],
    );
  }

  /**
   * FR-SB-03: the storyboard's character reference image. Made once from the character description (neutral
   * background, full figure) the first time a character scene needs it, then reused by every character scene and kept
   * on new storyboard versions. Scenes run in parallel, so two may race to make it: the first one stored wins (a
   * conditional update) and the other's image is dropped; at worst that is one extra image call, never two references.
   */
  private async characterRef(c: SceneCtx, description: string, signal: AbortSignal): Promise<{ id: string; body: Buffer; usage: UsageCall | null }> {
    const sb = await this.prisma.storyboard.findUniqueOrThrow({ where: { id: c.storyboard.id }, select: { characterRefAssetId: true } });
    if (sb.characterRefAssetId) return { id: sb.characterRefAssetId, body: await this.media.getBuffer(sb.characterRefAssetId), usage: null };
    // docs/27 phase D: the approved pack's character sheet is the reference while the storyboard uses that character.
    const sheet = c.look?.characterSheetAssetId && c.look.characterSheetBrief?.trim() === description.trim() ? c.look.characterSheetAssetId : null;
    if (sheet) {
      await this.prisma.storyboard.updateMany({ where: { id: c.storyboard.id, characterRefAssetId: null }, data: { characterRefAssetId: sheet } });
      const winner = (await this.prisma.storyboard.findUniqueOrThrow({ where: { id: c.storyboard.id }, select: { characterRefAssetId: true } })).characterRefAssetId!;
      return { id: winner, body: await this.media.getBuffer(winner), usage: null };
    }
    const { width, height } = size(c.format);
    // V6: the client's library character is drawn from its own seed, and the sheet is kept in the library so later
    // storyboards and videos reuse the same face.
    const entity = c.entities.find((e) => e.kind === 'character' && e.description.trim() === description.trim()) ?? null;
    const call = await this.gateway.call<Buffer>({ ...c.scope, label: 'Character reference image', ...this.styleScope(c, c.style?.image) }, 'image', {
      kind: 'image', prompt: `Character reference sheet: ${description}. Full figure, front view, neutral plain background, even light.${c.styleDef?.recipe.stylePrompt ? ` Style: ${c.styleDef.recipe.stylePrompt}.` : ''}`,
      caption: '', palette: c.palette, sceneNo: 0, seed: entity ? `entity:${entity.seed}` : `${c.storyboard.id}:character`, width, height,
    }, signal);
    const asset = await this.media.put({ workspaceId: c.workspaceId, projectId: c.projectId, videoId: c.videoId, runId: c.req.runId, kind: 'image', body: call.data, mime: call.data[0] === 0xff && call.data[1] === 0xd8 ? 'image/jpeg' : 'image/png', providerId: call.providerId, idempotencyKey: `${c.storyboard.id}:character-ref` });
    await this.prisma.storyboard.updateMany({ where: { id: c.storyboard.id, characterRefAssetId: null }, data: { characterRefAssetId: asset.id } });
    const winner = (await this.prisma.storyboard.findUniqueOrThrow({ where: { id: c.storyboard.id }, select: { characterRefAssetId: true } })).characterRefAssetId!;
    if (entity) await this.prisma.sceneEntity.updateMany({ where: { id: entity.id, workspaceId: c.workspaceId, referenceAssetId: null }, data: { referenceAssetId: winner } });
    const { data: _d, capability: _cap, ...usage } = call;
    return { id: winner, body: winner === asset.id ? call.data : await this.media.getBuffer(winner), usage: { ...usage, notes: [...usage.notes, 'Character reference image (made once per storyboard)'] } };
  }

  /**
   * docs/37 phase D: a story character's reference picture, one per character and look, shared by every scene of every
   * chapter they appear in. Made on first need (or ahead of time from the story page); parallel scenes that race to make
   * it keep the first one stored (unique row), so at worst one extra image call is made, never two references.
   */
  private async storyRef(c: SceneCtx, st: StoryScene, ch: { id: string; name: string; look: string }, signal: AbortSignal): Promise<{ id: string; body: Buffer; usage: UsageCall | null }> {
    const lookSha = sha256(ch.look.trim());
    const where = { storyId_characterId_lookSha: { storyId: st.storyId, characterId: ch.id, lookSha } };
    const have = await this.prisma.storyCharacterRef.findUnique({ where });
    if (have) return { id: have.assetId, body: await this.media.getBuffer(have.assetId), usage: null };
    const { width, height } = size(c.format);
    const call = await this.gateway.call<Buffer>({ ...c.scope, label: `Character reference: ${ch.name}` }, 'image', {
      kind: 'image', prompt: storyRefPrompt(ch, st.style), caption: '', palette: c.palette, sceneNo: 0, seed: `${st.storyId}:${ch.id}:${lookSha}`, width, height,
    }, signal);
    const asset = await this.media.put({ workspaceId: c.workspaceId, projectId: c.projectId, videoId: null, runId: c.req.runId, kind: 'image', body: call.data, mime: call.data[0] === 0xff && call.data[1] === 0xd8 ? 'image/jpeg' : 'image/png', providerId: call.providerId, idempotencyKey: `story-ref:${st.storyId}:${ch.id}:${lookSha}` });
    await this.prisma.storyCharacterRef.createMany({ data: [{ id: randomUUID(), workspaceId: c.workspaceId, storyId: st.storyId, characterId: ch.id, lookSha, assetId: asset.id }], skipDuplicates: true });
    const winner = (await this.prisma.storyCharacterRef.findUniqueOrThrow({ where })).assetId;
    const { data: _d, capability: _cap, ...usage } = call;
    return { id: winner, body: winner === asset.id ? call.data : await this.media.getBuffer(winner), usage: { ...usage, notes: [...usage.notes, `Character reference for ${ch.name} (made once per look, reused by every chapter)`] } };
  }

  /** docs/37 phase D: the story bible's cast of this scene, when the video is a story chapter (scene k = line k). */
  private async storyScene(videoId: string, projectId: string, sceneNo: number): Promise<StoryScene | null> {
    const video = await this.prisma.video.findUnique({ where: { id: videoId }, select: { storyChapterNo: true } });
    if (!video?.storyChapterNo) return null;
    const s = await this.prisma.story.findUnique({ where: { projectId }, select: { id: true, style: true, bible: true, chapters: true } });
    if (!s) return null;
    const bible = s.bible as { characters: { id: string; name: string; look: string }[] };
    const line = (s.chapters as { chapterNo: number; lines: { speaker: string; cast: string[] }[] }[]).find((c) => c.chapterNo === video.storyChapterNo)?.lines[sceneNo - 1];
    if (!line) return null;
    const cast = line.cast.map((id) => bible.characters.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c).map(({ id, name, look }) => ({ id, name, look }));
    return { storyId: s.id, style: s.style, cast, focus: cast.find((c) => c.id === line.speaker) ?? cast[0] ?? null };
  }

  /** docs/29 V6: the first library reference image among the scene's entities (character, then setting, then prop). */
  private async entityRef(c: SceneCtx): Promise<{ id: string; body: Buffer; usage: UsageCall | null } | null> {
    const order = ['character', 'setting', 'prop'];
    const e = [...c.entities].filter((x) => x.referenceAssetId).sort((x, y) => order.indexOf(x.kind) - order.indexOf(y.kind))[0];
    return e ? { id: e.referenceAssetId!, body: await this.media.getBuffer(e.referenceAssetId!), usage: null } : null;
  }

  // ───────────────────────── video (per scene, by mode) ─────────────────────────

  private async imageFor(req: NodeRequest): Promise<Buffer> {
    const imageStep = await this.prisma.workflowStep.findFirst({ where: { runId: req.runId, node: 'image' }, select: { id: true, status: true } });
    const task = imageStep ? await this.prisma.stepTask.findFirst({ where: { stepId: imageStep.id, sceneNo: req.sceneNo } }) : null;
    const id = (task?.output as { imageAssetId?: string } | null)?.imageAssetId;
    if (id) return this.media.getBuffer(id);
    throw PermanentError(`Scene ${req.sceneNo} has no image. Run Image generation for this scene first (or switch the scene to Motion).`);
  }

  private async video(req: NodeRequest, signal: AbortSignal): Promise<NodeResult> {
    this.injectFailure(req);
    const c = await this.sceneCtx(req);
    const mode = this.sceneMode(c);
    const { width, height, fps } = size(c.format);
    const meta = { workspaceId: c.workspaceId, projectId: c.projectId, videoId: c.videoId, runId: req.runId };
    const t0 = Date.now();

    // FR-MED-03: a library CLIP is the scene clip in any mode (fitted to the scene). A library image goes through the
    // normal path below as the scene's still (the image step already used it).
    const lib = await this.libraryAsset(c);
    if (lib?.isVideo) {
      const body = await this.render.conformClip(lib.body, { durationMs: c.scene.durationMs, width, height, fps }, signal);
      const clip = await this.media.put({ ...meta, kind: 'clip', body, mime: 'video/mp4', durationMs: c.scene.durationMs, providerId: 'media-library', licence: lib.licence, idempotencyKey: `${c.sourceKey}:clip` });
      const thumb = await this.putThumb(meta, body, `${c.sourceKey}:thumb`, Math.round(c.scene.durationMs / 2));
      return this.result({ sceneNo: c.scene.sceneNo, mode, clipAssetId: clip.id, thumbAssetId: thumb.id, libraryAssetId: lib.id, providerId: 'media-library' }, [{ ...FREE, providerId: 'media-library', model: 'reuse', latencyMs: Date.now() - t0 }]);
    }
    const sceneMode = lib && mode === 'motion' ? 'cheap' : mode; // a library still in a Motion scene moves like Cheap

    if (sceneMode === 'cheap') {
      const png = await this.imageFor(req);
      // A scene with its own library image never swaps it for stock; a named style keeps its drawn look (docs/34),
      // except Realistic, where real footage fits.
      if (c.stockFootage && !lib && (!c.style || c.style.style === 'realistic_cinematic')) {
        const stock = await this.stockClip(c, png, signal);
        if (stock) return stock;
      }
      const mp4 = await this.finish(c, await this.render.kenBurns(png, { durationMs: c.scene.durationMs, width, height, fps, movement: c.scene.movement, seed: c.sourceKey }, signal), signal);
      const clip = await this.media.put({ ...meta, kind: 'clip', body: mp4, mime: 'video/mp4', durationMs: c.scene.durationMs, providerId: 'ffmpeg-kenburns', idempotencyKey: `${c.sourceKey}:clip` });
      const thumb = await this.putThumb(meta, mp4, `${c.sourceKey}:thumb`, Math.round(c.scene.durationMs / 2));
      return this.result({ sceneNo: c.scene.sceneNo, mode, clipAssetId: clip.id, thumbAssetId: thumb.id, providerId: 'ffmpeg-kenburns' }, [{ ...FREE, providerId: 'ffmpeg-kenburns', model: 'zoompan', latencyMs: Date.now() - t0 }]);
    }

    if (sceneMode === 'premium') {
      const png = await this.imageFor(req);
      // docs/34: the style's motion words and negative prompt; its provider order (paid tiers may use paid models).
      const motionWords = c.styleDef?.recipe.motion ? ` Motion: ${c.styleDef.recipe.motion}.` : '';
      const call = await this.gateway.call<Buffer>({ ...c.scope, label: `AI video generation, scene ${c.scene.sceneNo}`, ...this.styleScope(c, c.style?.video) }, 'video', {
        kind: 'video', png, prompt: (c.look ? `${c.scene.prompt} ${clipMotion(c.look.pack)}` : c.scene.prompt) + motionWords, durationMs: c.scene.durationMs, seed: c.sourceKey, width, height, fps,
        ...(c.styleDef?.recipe.negativePrompt ? { negativePrompt: c.styleDef.recipe.negativePrompt } : {}),
      }, signal);
      // A real provider returns its own size, fps and length; fit it to the scene so later scenes stay on the voice.
      // (Simulated clips are already exact.)
      const body = await this.finish(c, call.simulated ? call.data : await this.render.conformClip(call.data, { durationMs: c.scene.durationMs, width, height, fps }, signal), signal);
      const clip = await this.media.put({ ...meta, kind: 'clip', body, mime: 'video/mp4', durationMs: c.scene.durationMs, providerId: call.providerId, idempotencyKey: `${c.sourceKey}:clip` });
      const thumb = await this.putThumb(meta, body, `${c.sourceKey}:thumb`, Math.round(c.scene.durationMs / 2));
      const { data: _d, capability: _cap, ...usage } = call;
      return this.result({ sceneNo: c.scene.sceneNo, mode, clipAssetId: clip.id, thumbAssetId: thumb.id, providerId: call.providerId }, [usage]);
    }

    return this.motion(c, signal);
  }

  /**
   * FR-MED-03: the Media Library asset chosen for this scene (an image or a video in this workspace), or null.
   * An asset that was deleted or is not a picture/clip is ignored, so the scene generates as usual.
   */
  private async libraryAsset(c: SceneCtx): Promise<{ id: string; mime: string; isVideo: boolean; body: Buffer; durationMs: number | null; licence: string | null } | null> {
    const id = c.scene.assetId;
    if (!id) return null;
    const a = await this.prisma.mediaAsset.findFirst({ where: { id, workspaceId: c.workspaceId }, select: { id: true, mime: true, durationMs: true, licence: true } });
    if (!a || !/^(image|video)\//.test(a.mime)) {
      logger.warn({ assetId: id, sceneNo: c.scene.sceneNo }, 'scene library asset missing or not a picture/clip; generating instead');
      return null;
    }
    return { id: a.id, mime: a.mime, isVideo: a.mime.startsWith('video/'), body: await this.media.getBuffer(a.id), durationMs: a.durationMs, licence: a.licence };
  }

  /**
   * FR-VID-02: a matching stock clip for a Cheap scene, conformed to the scene, with its source, author and licence
   * kept on the media asset. Stock is optional: no match, no stock provider, or a provider failure all return null and
   * the scene uses the Ken Burns still instead (the run never waits or fails for stock).
   */
  private async stockClip(c: SceneCtx, png: Buffer, signal: AbortSignal): Promise<NodeResult | null> {
    const { width, height, fps } = size(c.format);
    const meta = { workspaceId: c.workspaceId, projectId: c.projectId, videoId: c.videoId, runId: c.req.runId };
    const query = stockQuery(c.scene.prompt) || stockQuery(c.scene.caption);
    if (!query) return null;
    const t0 = Date.now();
    let call;
    try {
      call = await this.gateway.call<StockClip | null>({ ...c.scope, label: `Stock footage, scene ${c.scene.sceneNo}` }, 'stock', { kind: 'stock', query, durationMs: c.scene.durationMs, png, orientation: ORIENTATION[c.format] }, signal);
    } catch (e) {
      if (signal.aborted) throw e;
      if (!(e instanceof GateRequired)) logger.warn({ err: (e as Error).message, sceneNo: c.scene.sceneNo }, 'stock footage unavailable; using the Ken Burns still');
      return null;
    }
    const { data: found, capability: _cap, ...usage } = call;
    if (!found) return null;
    const body = await this.render.conformClip(found.mp4, { durationMs: c.scene.durationMs, width, height, fps }, signal);
    const licence = `${found.licence} · ${found.author} · ${found.sourceUrl}`.slice(0, 500);
    const clip = await this.media.put({ ...meta, kind: 'clip', body, mime: 'video/mp4', durationMs: c.scene.durationMs, providerId: call.providerId, licence, idempotencyKey: `${c.sourceKey}:clip` });
    const thumb = await this.putThumb(meta, body, `${c.sourceKey}:thumb`, Math.round(c.scene.durationMs / 2));
    return this.result(
      { sceneNo: c.scene.sceneNo, mode: 'cheap', clipAssetId: clip.id, thumbAssetId: thumb.id, providerId: call.providerId, stock: { query, sourceUrl: found.sourceUrl, author: found.author, licence: found.licence } },
      [{ ...usage, latencyMs: Date.now() - t0 }],
    );
  }

  /**
   * Presets a Motion scene may use: docs/34 a style's kit narrows them (sketch → the drawn explainer, retro → low-poly),
   * intersected with the project's Motion template (docs/29 V10). A kit preset the template lacks still wins: the
   * style was chosen for this video.
   */
  private allowedPresets(c: SceneCtx): PresetId[] | null {
    const kit = c.styleDef ? (KIT_PRESETS[c.styleDef.kit] as PresetId[] | null) : null;
    const tpl = c.template?.presets ?? null;
    if (!kit) return tpl;
    const both = tpl ? kit.filter((p) => (tpl as string[]).includes(p)) : kit;
    return both.length ? both : kit;
  }

  /** Motion mode (docs/07 §8): writer → sandbox validation → one repair → checkpointed deterministic render. */
  private async motion(c: SceneCtx, signal: AbortSignal): Promise<NodeResult> {
    const { width, height, fps } = size(c.format);
    const meta = { workspaceId: c.workspaceId, projectId: c.projectId, videoId: c.videoId, runId: c.req.runId };
    const startS = c.sceneStartMs / 1000;
    const endS = startS + c.scene.durationMs / 1000;
    const words = c.voiceWords.filter((w) => w.s >= startS - 0.05 && w.s < endS).map((w) => ({ w: w.w, s: Math.max(0, w.s - startS), e: Math.max(0, w.e - startS) }));
    // docs/29 V10: the project's Motion template sets tokens over the brand kit and approved look, and narrows the presets.
    const themed = applyTokens(c.palette, c.look ? motionLook(c.look.pack) : null, c.template);
    const input: MotionInput = {
      sceneNo: c.scene.sceneNo, caption: c.scene.caption, narration: c.scene.narration, durationS: c.scene.durationMs / 1000, width, height,
      palette: themed.palette, style: c.storyboard.style, brandName: c.brandName, words, instructions: c.guidance, seed: c.sourceKey, font: c.font?.family ?? null,
      look: themed.look, allowedPresets: this.allowedPresets(c),
    };
    const fault = c.req.simulate?.motionFault as MotionFault | undefined;
    const user = motionUser(input);
    const calls: UsageCall[] = [];
    const write = async (prompt: string, broken: boolean, label: string) => {
      const call = await this.gateway.call<string>({ ...c.scope, label, prefer: c.motionWriter }, 'motion_html', {
        kind: 'text', promptId: 'motion', promptVersion: MOTION_PROMPT_VERSION, system: motionSystem, user: prompt, maxOutTokens: 16_000,
        simulate: () => JSON.stringify(simulateMotion(input, broken ? fault : undefined)),
      }, signal);
      const { data, capability: _cap, ...usage } = call;
      calls.push(usage);
      const fail = (problems: string[]) => ({ html: '', preset: null, check: { ok: false, problems, networkAttempts: [], duration: null, fps: null, probeFrames: [] }, writer: call.providerId });
      let parsed: MotionOutput;
      try { parsed = MotionOutput.parse(JSON.parse(data)); } catch { return fail(['The writer did not return {preset, slots} or {html, duration} JSON']); }
      // docs/26: a preset choice is rendered here from tested templates; a bad slot goes back to the writer to repair.
      let raw: string;
      if ('preset' in parsed) {
        if (input.allowedPresets?.length && !input.allowedPresets.includes(parsed.preset)) return fail([`Preset "${parsed.preset}" is not in this project's Motion template. Use one of: ${input.allowedPresets.join(', ')}.`]);
        const built = buildPreset(parsed.preset, parsed.slots, input);
        if (!built.ok) return fail(built.problems);
        raw = built.html;
      } else raw = parsed.html;
      const html = withBrandFont(raw, c.font); // FR-WS-02
      const check = await this.render.validateMotion(html, { width, height }, signal);
      return { html, preset: 'preset' in parsed ? parsed.preset : null, check, writer: call.providerId };
    };

    let attempt = await write(user, !!fault, `Motion HTML, scene ${c.scene.sceneNo}`);
    let status: 'valid' | 'repaired' | 'failed' = 'valid';
    const firstProblems = attempt.check.problems;
    if (!attempt.check.ok) {
      attempt = await write(motionRepairUser(user, attempt.check.problems), !!c.req.simulate?.motionFaultTwice, `Motion HTML, scene ${c.scene.sceneNo} (repair)`);
      status = attempt.check.ok ? 'repaired' : 'failed';
      calls[calls.length - 1] = { ...calls[calls.length - 1], notes: [...calls[calls.length - 1].notes, `Motion HTML, scene ${c.scene.sceneNo}: the first file failed the contract (${firstProblems.join('; ').slice(0, 300)}); ${status === 'repaired' ? 'repaired' : 'the repair failed too'}`] };
    }

    // Keep the exact HTML (also the failed one, so it can be inspected) as a versioned motion asset.
    const htmlAsset = attempt.html
      ? await this.media.put({ ...meta, kind: 'motion_html', body: Buffer.from(attempt.html, 'utf8'), mime: 'text/html', providerId: attempt.writer, idempotencyKey: `${c.sourceKey}:motion:${status}` })
      : null;
    const preview = attempt.html && status !== 'failed'
      ? await this.media.put({ ...meta, kind: 'motion_html', body: Buffer.from(withPreviewDriver(attempt.html), 'utf8'), mime: 'text/html', providerId: attempt.writer, idempotencyKey: `${c.sourceKey}:motion-preview` })
      : null;
    const motionId = randomUUID();
    const persistMotion = async (tx: Prisma.TransactionClient) => {
      if (!htmlAsset) return;
      const v = (await tx.motionVersion.aggregate({ where: { videoId: c.videoId, sceneNo: c.scene.sceneNo }, _max: { version: true } }))._max.version ?? 0;
      await tx.motionVersion.createMany({
        data: [{ id: motionId, workspaceId: c.workspaceId, projectId: c.projectId, videoId: c.videoId, runId: c.req.runId, storyboardId: c.storyboard.id, sceneNo: c.scene.sceneNo, version: v + 1, htmlAssetId: htmlAsset.id, previewAssetId: preview?.id ?? null, writerProviderId: attempt.writer, status, problems: status === 'valid' ? [] : firstProblems.concat(status === 'failed' ? attempt.check.problems : []), sourceKey: `${c.sourceKey}:${status}` }],
        skipDuplicates: true,
      });
    };
    if (status === 'failed') {
      // Record the failed version for inspection, then fail the scene for good (TC-MOT-04).
      await this.prisma.$transaction((tx) => persistMotion(tx));
      throw BadOutputError(`Scene ${c.scene.sceneNo}: the Motion HTML failed the contract checks twice (${attempt.check.problems.join('; ').slice(0, 300)}).`);
    }

    const out = await this.farm.renderScene(attempt.html, htmlAsset?.id ?? null, { width, height, fps, durationS: c.scene.durationMs / 1000, checkpointKey: `motion-${c.sourceKey.replace(/[^\w.-]/g, '_')}` }, signal);
    const clip = await this.media.put({ ...meta, kind: 'clip', body: out.mp4, mime: 'video/mp4', durationMs: c.scene.durationMs, providerId: 'chromium-render', idempotencyKey: `${c.sourceKey}:clip` });
    const thumb = await this.putThumb(meta, out.mp4, `${c.sourceKey}:thumb`, Math.round(c.scene.durationMs / 2));
    const renderNote = [
      ...(out.resumedFromSegment > 0 ? [`Motion render, scene ${c.scene.sceneNo}: resumed from checkpoint segment ${out.resumedFromSegment}`] : []),
      ...(out.renderedHere !== undefined && out.renderedHere < Math.ceil(out.frames / SEGMENT_FRAMES) ? [`Motion render, scene ${c.scene.sceneNo}: ${Math.ceil(out.frames / SEGMENT_FRAMES) - out.renderedHere} segment(s) rendered by other render workers`] : []),
    ];
    calls.push({ ...FREE, providerId: 'chromium-render', model: 'frame-capture', units: { frames: out.frames }, latencyMs: 0, notes: renderNote });
    return this.result(
      { sceneNo: c.scene.sceneNo, mode: 'motion', clipAssetId: clip.id, thumbAssetId: thumb.id, motionVersionId: motionId, motionStatus: status, motionPreset: attempt.preset, motionTemplate: c.template ? { key: c.template.key, version: c.template.version } : null, frames: out.frames, providerId: attempt.writer, stylePack: lookRef(c.look) },
      calls, persistMotion,
    );
  }

  // ───────────────────────── edit (final assembly) ─────────────────────────

  private async edit(req: NodeRequest, signal: AbortSignal): Promise<NodeResult> {
    const run = await this.prisma.workflowRun.findUniqueOrThrow({ where: { id: req.runId } });
    const step = await this.prisma.workflowStep.findUniqueOrThrow({ where: { id: req.stepId }, select: { regen: true } });
    const sourceKey = `${req.stepId}:r${step.regen}`;
    // docs/29 V9: the master is made in the project's own format; the extra formats are reframed from it.
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: run.projectId }, select: { extraFormats: true, aspectRatio: true } });
    const format = asFormat(project.aspectRatio);
    const { width, height, fps } = size(format);
    const meta = { workspaceId: run.workspaceId, projectId: run.projectId, videoId: run.videoId, runId: run.id };
    const t0 = Date.now();

    const videoStep = await this.prisma.workflowStep.findFirst({ where: { runId: run.id, node: 'video' }, include: { tasks: { orderBy: { sceneNo: 'asc' } } } });
    const clipIds = (videoStep?.tasks ?? []).map((t) => (t.output as { clipAssetId?: string } | null)?.clipAssetId);
    if (!clipIds.length || clipIds.some((x) => !x)) throw PermanentError('Some scenes have no video clip yet. Finish the AI video generation step first.');
    const voice = await this.voiceFor(run.videoId);
    const sb = await this.storyboardFor(run.id, run.videoId);
    const totalMs = sb ? sb.scenes.reduce((n, s) => n + s.durationMs, 0) : 0;
    const fault = req.simulate?.qcFault;

    const { caption, captionStyle, logo, musicStyle, font } = await this.brand(run.projectId);
    // FR-REN-02: the video's own track, else the brand kit's music style; 'none' = voice only.
    const videoRow = run.videoId ? await this.prisma.video.findUnique({ where: { id: run.videoId }, select: { music: true, captionStyle: true, sceneTrims: true } }) : null;
    // FR-REN-02 trim: keep [start, duration - end] of each trimmed scene's clip, never less than 0.5 s.
    const trims = (videoRow?.sceneTrims as { sceneNo: number; startMs: number; endMs: number }[] | null) ?? [];
    const clipTrims = (sb?.scenes ?? []).map((s) => {
      const t = trims.find((x) => x.sceneNo === s.sceneNo);
      if (!t || (!t.startMs && !t.endMs)) return null;
      const start = Math.min(t.startMs, Math.max(0, s.durationMs - 500));
      const end = Math.max(start + 500, s.durationMs - t.endMs);
      return { startS: start / 1000, endS: end / 1000 };
    });
    // docs/27 phase D: video choice → the project's approved look → brand kit.
    const look = await this.looks.active(run.projectId);
    // docs/34: a named style's caption style and music come after the video's own choice, before the look and brand kit.
    const named = videoStyleDef(((run.options as { styleRoute?: StyleRoute } | null)?.styleRoute)?.style ?? '') ?? null;
    const track = musicFor((videoRow?.music as MusicTrack | null) ?? named?.recipe.music ?? null, look, musicTrackFor(musicStyle));
    // FR-REN-01: the logo opens (1.2 s) and closes (1.6 s, fading out) the video; the voice and captions start after it.
    const introMs = logo ? INTRO_MS : 0;
    const introS = introMs / 1000;
    const words = voice ? voice.words.map((w) => ({ ...w, s: w.s + introS, e: w.e + introS })) : [];
    // docs/34 Phase 5: a style lock carries the pilot's caption style to the rest of the series.
    const lockedCaption = ((run.options as { styleLock?: { captionStyle?: string | null } } | null)?.styleLock?.captionStyle ?? null) as CaptionStyle | null;
    const captionLook = captionStyleFor((videoRow?.captionStyle as CaptionStyle | null) ?? lockedCaption ?? named?.recipe.captionStyle ?? null, look, captionStyle);
    const captions = voice ? this.render.captionsAss({ words, width, height, durationMs: voice.track.durationMs + introMs, ...caption, style: captionLook, breaks: voice.breaks.map((b) => b + introS) }) : null;
    // docs/29 §7 V7: where each scene sits in the final render, so QC can blame a scene (intro + clips, after trims).
    const sceneTimeline: { sceneNo: number; startMs: number; endMs: number }[] = [];
    {
      let at = introMs;
      for (const [i, sc] of (sb?.scenes ?? []).entries()) {
        const t = clipTrims.length === clipIds.length ? clipTrims[i] : null;
        const ms = t ? Math.round((t.endS - t.startS) * 1000) : sc.durationMs;
        sceneTimeline.push({ sceneNo: sc.sceneNo, startMs: at, endMs: at + ms });
        at += ms;
      }
    }

    // docs/29 §7 V12: clips, voice and renders go storage → disk → FFmpeg → disk → storage in one private work dir;
    // no whole video is held in memory (peak memory used to be the sum of every clip plus the master plus each copy).
    const made = await this.render.withWorkDir(async (dir) => {
      const at = (name: string) => `${dir}/${name}`;
      const clipFiles = clipIds.map((_, i) => at(`clip-${String(i).padStart(3, '0')}.mp4`));
      await Promise.all(clipIds.map((id, i) => this.media.downloadToFile(id!, clipFiles[i])));
      if (fault === 'black') await writeFile(clipFiles[0], await this.render.kenBurns(blackPng(), { durationMs: sb?.scenes[0]?.durationMs ?? 3000, width, height, fps, movement: 'static', seed: 'black' }, signal));
      const voiceFile = at('voice.wav');
      if (voice) await this.media.downloadToFile(voice.track.audioAssetId, voiceFile);
      else await writeFile(voiceFile, silenceWav(totalMs || 10_000));
      if (fault === 'silence') await writeFile(voiceFile, muteStart(await readFile(voiceFile), 3500));
      let intro: { file: string; ms: number } | null = null;
      let outro: { file: string; ms: number } | null = null;
      if (logo) {
        const img = await this.media.getBuffer(logo.assetId); // a logo image: small
        await writeFile(at('intro.mp4'), await this.render.logoCard(img, { durationMs: INTRO_MS, width, height, fps, background: logo.background }, signal));
        await writeFile(at('outro.mp4'), await this.render.logoCard(img, { durationMs: OUTRO_MS, width, height, fps, background: logo.background, fadeOut: true }, signal));
        intro = { file: at('intro.mp4'), ms: INTRO_MS };
        outro = { file: at('outro.mp4'), ms: OUTRO_MS };
      }
      const finalFile = at('final.mp4');
      // docs/35 G25: the final encode is most of this step; store how far it has got (at most every 2 s) for the ETA.
      let lastWrite = 0;
      const onProgress = (f: number) => {
        if (Date.now() - lastWrite < 2000 && f < 1) return;
        lastWrite = Date.now();
        void this.prisma.workflowStep.updateMany({ where: { id: req.stepId, status: 'running' }, data: { progress: Math.round(f * 1000) / 1000 } }).catch(() => {});
      };
      void this.prisma.workflowStep.updateMany({ where: { id: req.stepId }, data: { progress: 0 } }).catch(() => {});
      const { durationMs } = await this.render.assembleFiles({ onProgress, clips: clipFiles, voice: voiceFile, captionsAss: captions, music: fault === 'silence' || track === 'none' ? null : track, fonts: font ? [{ name: font.file, data: font.data }] : [], intro, outro, clipTrims: clipTrims.length === clipIds.length ? clipTrims : undefined, width, height, fps }, finalFile, signal);
      // The clips are no longer needed: free the disk before the copies are made.
      await Promise.all(clipFiles.map((f) => rm(f, { force: true })));
      const probe = await this.render.probePath(finalFile);
      const asset = await this.media.putFile({ ...meta, kind: 'render', file: finalFile, mime: 'video/mp4', durationMs, providerId: 'ffmpeg-assembly', idempotencyKey: `${sourceKey}:render` });
      const jpg = await this.render.thumbnailPath(finalFile, { atMs: Math.min(1500, durationMs / 3), maxWidth: 360 });
      const thumb = await this.media.put({ ...meta, kind: 'thumbnail', body: jpg, mime: 'image/jpeg', idempotencyKey: `${sourceKey}:thumb` });
      // FR-REN-04: the project's extra formats, reframed from this master (each its own media version, same number).
      // Only the formats the project asked for, never the master's own shape (V12: no unrequested reframes).
      const extras: { format: string; id: string; assetId: string; sha256: string; width: number; height: number; sizeBytes: number }[] = [];
      for (const extra of [...new Set(project.extraFormats)].filter((x) => (x === '9x16' || x === '1x1' || x === '16x9') && x !== format)) {
        const { width: W, height: H } = size(extra);
        const file = at(`extra-${extra}.mp4`);
        await this.render.reframeFile(finalFile, file, { width: W, height: H, fps }, signal);
        const a = await this.media.putFile({ ...meta, kind: 'render', file, mime: 'video/mp4', durationMs, providerId: 'ffmpeg-reframe', idempotencyKey: `${sourceKey}:render:${extra}` });
        await rm(file, { force: true });
        extras.push({ format: extra, id: randomUUID(), assetId: a.id, sha256: a.sha256, width: W, height: H, sizeBytes: a.bytes });
      }
      return { durationMs, probe, asset, thumb, extras, outroMs: outro?.ms ?? 0 };
    });
    const { durationMs, probe, asset, thumb, extras } = made;
    const digest = asset.sha256;
    const intro = introMs ? { ms: introMs } : null;
    const outro = made.outroMs ? { ms: made.outroMs } : null;
    const captionsAsset = captions ? await this.media.put({ ...meta, kind: 'timings', body: Buffer.from(captions, 'utf8'), mime: 'text/x-ssa', idempotencyKey: `${sourceKey}:captions` }) : null;
    const versionId = randomUUID();
    return this.result(
      { mediaVersionId: versionId, stylePack: lookRef(look), captionStyle: captionLook, renderAssetId: asset.id, captionsAssetId: captionsAsset?.id ?? null, introMs: intro?.ms ?? 0, outroMs: outro?.ms ?? 0, music: track, sceneTrims: trims, sceneTimeline, durationMs, width: probe.width, height: probe.height, fps: probe.fps, sha256: digest, voiceTrackId: voice?.track.id ?? null, format, formats: [format, ...extras.map((x) => x.format)], extraVersionIds: Object.fromEntries(extras.map((x) => [x.format, x.id])) },
      [{ ...FREE, providerId: 'ffmpeg-assembly', model: 'libx264+aac', units: { seconds: Math.round(durationMs / 100) / 10 }, latencyMs: Date.now() - t0, notes: voice ? [] : ['Edit & render: no voice-over yet, so the video has silence where the voice goes'] }],
      async (tx) => {
        if (await tx.mediaVersion.findUnique({ where: { sourceKey } })) return;
        const v = (await tx.mediaVersion.aggregate({ where: { videoId: run.videoId, master: true }, _max: { version: true } }))._max.version ?? 0;
        // FR-APR-05: a new render voids every earlier approval of this video, in the same transaction.
        await this.approvals.voidForNewVersion(tx, run.videoId, versionId);
        await tx.mediaVersion.create({
          data: { id: versionId, workspaceId: run.workspaceId, projectId: run.projectId, videoId: run.videoId, runId: run.id, version: v + 1, format, master: true, assetId: asset.id, thumbAssetId: thumb.id, sha256: digest, durationMs, width: probe.width, height: probe.height, fps: Math.round(probe.fps), sizeBytes: probe.sizeBytes, sourceKey },
        });
        // docs/27 phase E: a render made with an approved look gets an advisory style-match score.
        if (look && run.videoId) await this.scores.enqueue(tx, { workspaceId: run.workspaceId, projectId: run.projectId, videoId: run.videoId, mediaVersionId: versionId, renderAssetId: asset.id, stylePackId: look.id, stylePackVersion: look.version });
        // Extra formats carry the master's version number; approval and publishing stay on the master.
        for (const x of extras) {
          await tx.mediaVersion.create({
            data: { id: x.id, workspaceId: run.workspaceId, projectId: run.projectId, videoId: run.videoId, runId: run.id, version: v + 1, format: x.format, master: false, assetId: x.assetId, thumbAssetId: thumb.id, sha256: x.sha256, durationMs, width: x.width, height: x.height, fps: Math.round(probe.fps), sizeBytes: x.sizeBytes, sourceKey: `${sourceKey}:${x.format}` },
          });
        }
      },
    );
  }

  // ───────────────────────── QC ─────────────────────────

  private async qc(req: NodeRequest, signal: AbortSignal): Promise<NodeResult> {
    const run = await this.prisma.workflowRun.findUniqueOrThrow({ where: { id: req.runId } });
    const t0 = Date.now();
    const editStep = await this.prisma.workflowStep.findFirst({ where: { runId: run.id, node: 'edit', status: 'succeeded' }, select: { outputId: true } });
    const editOut = editStep?.outputId ? ((await this.prisma.stepOutput.findUnique({ where: { id: editStep.outputId } }))?.data as { mediaVersionId?: string; captionsAssetId?: string | null; introMs?: number; outroMs?: number; sceneTimeline?: { sceneNo: number; startMs: number; endMs: number }[] } | null) : null;
    const version = editOut?.mediaVersionId ? await this.prisma.mediaVersion.findUnique({ where: { id: editOut.mediaVersionId } }) : null;
    if (!version) throw PermanentError('There is no final render to check. Run Auto edit & render first.');
    // docs/29 §7 V12: the master is streamed to disk once; probe, analysis and the scene frames all read that file.
    // docs/29 §7 V7: a vision judge looks at one frame from the middle of every scene and blames scenes, not the video.
    const sb = await this.storyboardFor(run.id, run.videoId);
    const { probe, analysis, scene } = await this.render.withWorkDir(async (dir) => {
      const file = `${dir}/master.mp4`;
      await this.media.downloadToFile(version.assetId, file);
      const probe = await this.render.probePath(file);
      const analysis = await this.render.analyzePath(file, signal);
      const frameAt = (atMs: number) => this.render.thumbnailPath(file, { atMs, maxWidth: 540 });
      const named = videoStyleDef(((run.options as { styleRoute?: StyleRoute } | null)?.styleRoute)?.style ?? '') ?? null;
      const { width: fw, height: fh } = size(version.format);
      const judgeCtx = { style: named ? { label: named.label, look: named.recipe.stylePrompt } : null, safeZone: safeZoneText(fw, fh) };
      const scene = sb ? await this.sceneContent(req, run.workspaceId, sb, frameAt, editOut?.sceneTimeline ?? null, editOut?.introMs ?? 0, judgeCtx, signal) : null;
      return { probe, analysis, scene };
    });
    const { bannedWords } = await this.brand(run.projectId);
    const voice = await this.voiceFor(run.videoId);
    const captions = editOut?.captionsAssetId ? (await this.media.getBuffer(editOut.captionsAssetId)).toString('utf8') : null;
    const { width, height, fps } = size(version.format); // docs/29 V9: checked against the master's own format
    // The logo intro/outro (FR-REN-01) is part of the expected length.
    const bookends = (editOut?.introMs ?? 0) + (editOut?.outroMs ?? 0);
    const report = runQc({ probe, analysis, expected: { width, height, fps, voiceMs: voice ? voice.track.durationMs + bookends : null }, words: voice?.words ?? [], captions, bannedWords });
    const calls: UsageCall[] = [{ ...FREE, providerId: 'ffmpeg-qc', model: 'ffprobe+ebur128', latencyMs: Date.now() - t0, notes: [] }];

    // docs/34 Phase 5: an honest report says what it did not check.
    const unchecked: string[] = [...QC_UNCHECKED_ALWAYS];
    if (!sb) unchecked.push('Scene pictures (there is no storyboard to compare with)');
    else if (scene?.skipped) unchecked.push(`Scene pictures: ${scene.skipped}`.slice(0, 300));
    if (!captions) unchecked.push('Caption timing and placement (this video has no captions)');
    if (scene) {
      report.checks.push(scene.check);
      if (scene.call) calls.push(scene.call);
      if (scene.check.result === 'fail') report.overall = 'fail';
      else if (scene.check.result === 'warn' && report.overall === 'pass') report.overall = 'warn';
    }

    const reportId = randomUUID();
    const persist = async (tx: Prisma.TransactionClient) => {
      // A re-run (Retry at the QC gate) replaces the report, unless someone already overrode it.
      const existing = await tx.qcReport.findUnique({ where: { mediaVersionId: version.id } });
      if (existing?.overriddenAt) return;
      const data = { overall: report.overall, checks: report.checks as unknown as Prisma.InputJsonValue, unchecked: unchecked as unknown as Prisma.InputJsonValue };
      if (existing) await tx.qcReport.update({ where: { id: existing.id }, data });
      else await tx.qcReport.create({ data: { id: reportId, workspaceId: run.workspaceId, mediaVersionId: version.id, ...data } });
      await tx.mediaVersion.update({ where: { id: version.id }, data: { qcStatus: report.overall } });
    };
    const result = () => this.result({ overall: report.overall, mediaVersionId: version.id, reportId, checks: report.checks, unchecked }, calls, persist);
    if (report.overall === 'fail') {
      // docs/29 §7 V8: when only the picture of some scenes is wrong, remake just those scenes and render again; each
      // scene gets SCENE_QC_MAX_AUTO tries before a person decides. Anything else (black frames, loudness, …) waits for a person.
      const onlyScenes = report.checks.every((x) => x.result !== 'fail' || x.id === 'scene_content');
      if (scene && onlyScenes && scene.failing.length && scene.failing.every((n) => scene.eligible.includes(n))) {
        const why = scene.failing.map((n) => `scene ${n}: ${scene.notes.get(n)}`).join('; ');
        throw new RegenerateScenes(scene.failing, `Quality control found problems in ${why}. Regenerating ${scene.failing.length === 1 ? 'that scene' : 'those scenes'} automatically.`.slice(0, 900), result());
      }
      // A failing render waits for a person: override with a reason, or fix and re-render (FR-QC-02). The report and the
      // judge's bill are saved with the gate.
      const failed = report.checks.filter((x) => x.result === 'fail').map((x) => `${x.label}: ${x.detail}`).join('; ');
      throw new GateRequired('qc_review', `Quality control failed: ${failed}. Override with a reason, or fix and re-render.`, result());
    }
    calls[0].notes = report.checks.filter((x) => x.result === 'warn').map((x) => `QC warning: ${x.label} (${x.detail})`);
    return result();
  }

  /**
   * docs/29 §7 V7: one mid-scene frame per scene → the vision judge → a "Scene content" check that names scenes.
   * No vision model (or no budget) is not a failure: the check says it was not run. `eligible`: scenes V8 may remake
   * (not a Media Library asset, and fewer than SCENE_QC_MAX_AUTO automatic tries so far).
   */
  private async sceneContent(
    req: NodeRequest, workspaceId: string, sb: NonNullable<Awaited<ReturnType<ProductionProcessor['storyboardFor']>>>, frameAt: (atMs: number) => Promise<Buffer>,
    timeline: { sceneNo: number; startMs: number; endMs: number }[] | null, introMs: number,
    judgeCtx: { style: { label: string; look: string } | null; safeZone: string }, signal: AbortSignal,
  ) {
    if (!sb.scenes.length) return null;
    let at = introMs;
    const spans = sb.scenes.map((sc) => {
      const t = timeline?.find((x) => x.sceneNo === sc.sceneNo);
      const span = t ?? { sceneNo: sc.sceneNo, startMs: at, endMs: at + sc.durationMs };
      at = span.endMs;
      return span;
    });
    const frames = await Promise.all(spans.map((x) => frameAt(Math.round((x.startMs + x.endMs) / 2))));
    const character = (sb.character as { description?: string } | null)?.description ?? null;
    const input: SceneQcInput = { character, ...judgeCtx, scenes: sb.scenes.map((sc) => ({ sceneNo: sc.sceneNo, caption: sc.caption, hasCharacter: sc.hasCharacter && !!character })) };

    // How often each scene was already remade automatically in this run.
    const tries = new Map<number, number>();
    for (const e of await this.prisma.stepEvent.findMany({ where: { runId: req.runId, type: 'qc.auto_regenerate' }, select: { payload: true } })) {
      for (const n of (e.payload as { scenes?: number[] } | null)?.scenes ?? []) tries.set(n, (tries.get(n) ?? 0) + 1);
    }
    const failSim = (req.simulate?.sceneQcFail ?? []).filter((n) => (tries.get(n) ?? 0) < (req.simulate?.sceneQcFailTimes ?? 1));
    const offStyleSim = (req.simulate?.sceneQcOffStyle ?? []).filter((n) => (tries.get(n) ?? 0) < 1);

    const scope: CallScope = { runId: req.runId, stepId: req.stepId, workspaceId, node: 'qc', attempt: req.attempt, simulate: req.simulate, label: 'Scene check' };
    let judgement: SceneJudgement | null = null;
    let call: UsageCall | null = null;
    let skipped = '';
    try {
      const r = await this.gateway.call<string>(scope, 'text', {
        kind: 'text', promptId: 'scene-qc', promptVersion: SCENE_QC_VERSION, system: sceneJudgeSystem, user: sceneJudgeUser(input), maxOutTokens: 1200,
        images: frames.map((data) => ({ mime: 'image/jpeg' as const, data })), simulate: () => JSON.stringify(simulateJudgement(input, failSim, offStyleSim)),
      }, signal);
      const { data, capability: _c, ...usage } = r;
      call = usage;
      let parsed;
      try { parsed = SceneJudgement.safeParse(JSON.parse(data)); } catch { parsed = null; }
      if (parsed?.success) judgement = { scenes: parsed.data.scenes.filter((x) => sb.scenes.some((sc) => sc.sceneNo === x.sceneNo)) };
      else skipped = 'the vision model did not answer in the right shape';
    } catch (e) {
      if (!(e instanceof GateRequired)) throw e;
      skipped = e.message;
    }
    if (!judgement) {
      return { check: { id: 'scene_content', label: 'Scene content', result: 'warn' as const, detail: `Not checked: ${skipped}`.slice(0, 300) }, failing: [], eligible: [], notes: new Map<number, string>(), call, skipped };
    }
    const out = sceneChecks(judgement, { styled: !!input.style });
    const eligible = sb.scenes.filter((sc) => !sc.assetId && (tries.get(sc.sceneNo) ?? 0) < SCENE_QC_MAX_AUTO).map((sc) => sc.sceneNo);
    return { ...out, eligible, call, skipped: null as string | null };
  }
}

// ───────────────────────── small audio/image helpers ─────────────────────────

/** 16-bit mono 24 kHz silence. */
function silenceWav(ms: number) {
  const rate = 24_000;
  const n = Math.round((rate * ms) / 1000);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
}

/** QC fault injection: zero the first `ms` of a 16-bit PCM WAV. */
function muteStart(wav: Buffer, ms: number) {
  const out = Buffer.from(wav);
  const rate = out.readUInt32LE(24);
  const channels = out.readUInt16LE(22);
  const dataAt = out.indexOf('data') + 8;
  out.fill(0, dataAt, Math.min(out.length, dataAt + Math.round((rate * ms) / 1000) * 2 * channels));
  return out;
}

/** A solid black 16×16 RGB PNG, built properly (signature, IHDR, IDAT, IEND with CRCs). QC fault injection. */
function blackPng() {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(t));
    return Buffer.concat([len, t, sum]);
  };
  const w = 16, h = 16;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const raw = Buffer.alloc((w * 3 + 1) * h); // filter byte 0 + black pixels
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export const productionLabel = (node: string) => nodeDef(node)?.label ?? node;
