import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { BadOutputError, CLAIM_VERDICTS, PermanentError, STORY_KIND_MODE, STORY_STYLE_PROMPTS, defaultVoice, estimateSpeechMs, isScriptLanguage, NicheSet, nodeDef, storyboardStyleLines, styleLine, videoStyleDef, VOICES, voicesFor, voiceTurns, type NodeId, type ScriptLanguage, type StoryKind, type StyleRoute } from '@cf/shared';
import { config } from '../../../platform/config';
import { PrismaService } from '../../../platform/platform.module';
import { runVideo } from '../../../platform/videos';
import { AiGateway, joinWavs, type CallScope, type NodeRequest, type NodeResult, type UsageCall } from '../../ai-gateway/public';
import { IntelService, quoteMatches } from '../../intel/public';
import { LearningService } from '../../learning/public';
import { MediaService } from '../../media/public';
import { RenderService } from '../../render/public';
import { graphicScenes, lookRef, storyboardLookLines, storyboardStyle, StyleLookService } from '../../style/public';
import { digest, SKILL_PINS, skillByVersion, skillNamed, type ContextProvider } from './skills';
import { factCheckPrompt, fitDurations, nichePrompt, repairSystem, researchPrompt, scriptPrompt, splitSentences, storyboardPrompt, type Prompt, type TrendSignal } from './prompts';
import { trendSignalsFor } from './trends';
import { SceneLibraryService } from './scene-library.service';

export const CONTENT_NODES: NodeId[] = ['niche', 'research', 'script', 'story', 'voice'];

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
/** Hook text compared without case and punctuation (de-duplicating ideas inside a project). */
const normHook = (h: string) => h.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const sumCost = (calls: UsageCall[]) => Math.round(calls.reduce((s, c) => s + c.costUsd, 0) * 1e6) / 1e6;
const findBanned = (text: string, banned: string[]) =>
  banned.filter((w) => new RegExp(`(^|[^\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'iu').test(text));

interface Ctx {
  req: NodeRequest; scope: CallScope; sourceKey: string; runOptions: { topic?: string; targetSeconds?: number; skills?: Record<string, string>; styleRoute?: StyleRoute; styleLock?: { id: string; character: { description?: string } | null; characterRefAssetId: string | null } };
  /** docs/29 §5.4: digest of the step's main skill input (its first structured call), recorded with the output. */
  inputDigest?: string;
  /** docs/29 §5.4 context providers: loads made for this step (once each) and the providers they came from. */
  loaded: Map<string, Promise<unknown>>;
  used: Set<ContextProvider>;
  /** The run's video with its effective settings (video override, else project default) — docs/23. */
  project: { id: string; videoId: string; workspaceId: string; title: string; language: string; topic: string | null; targetSeconds: number; voice: string | null; voiceSpeed: number; clientId: string; brief: string | null; videoMode: string; opportunityId: string | null; aspectRatio: string; storyChapterNo: number | null };
  client: { name: string; lockedNiche: { title: string; audience: string } | null }; brand: { tone: string | null; bannedWords: string[]; defaultVoice: string | null }; guidance: string | null;
}

/**
 * Content step processors (docs/20 Phase 4): input → routed model call → Zod validation (one repair) → result whose
 * domain rows are written in the same transaction as the step output and ai_usage (idempotent by source key).
 */
@Injectable()
export class ContentProcessor {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: AiGateway,
    private readonly media: MediaService,
    private readonly looks: StyleLookService,
    private readonly learning: LearningService,
    private readonly intel: IntelService,
    private readonly library: SceneLibraryService,
    private readonly render: RenderService,
  ) {}

  handles(node: string) {
    return CONTENT_NODES.includes(node as NodeId);
  }

  async process(req: NodeRequest, signal: AbortSignal): Promise<NodeResult> {
    const ctx = await this.context(req);
    // docs/29 §5.4: the run pinned each step's skill version at start; a pin this build cannot serve fails clearly.
    const pin = ctx.runOptions.skills?.[req.node] ?? SKILL_PINS[req.node] ?? null;
    if (pin && !skillByVersion(pin)) throw PermanentError(`This run was started with skill ${pin}, which this version of CreatorFlow no longer has. Start a new run.`);
    const res = await this.dispatch(ctx, signal);
    return pin ? { ...res, data: { ...res.data, skill: pin, inputDigest: ctx.inputDigest ?? null, context: [...ctx.used].sort() } } : res;
  }

  private dispatch(ctx: Ctx, signal: AbortSignal): Promise<NodeResult> {
    switch (ctx.req.node) {
      case 'niche': return this.niche(ctx, signal);
      case 'research': return this.research(ctx, signal);
      case 'script': return this.script(ctx, signal);
      case 'story': return this.storyboard(ctx, signal);
      case 'voice': return this.voice(ctx, signal);
      default: throw new Error(`not a content node: ${ctx.req.node}`);
    }
  }

  // ───────────────────────── shared plumbing ─────────────────────────

  private async context(req: NodeRequest): Promise<Ctx> {
    const run = await this.prisma.workflowRun.findUniqueOrThrow({ where: { id: req.runId } });
    const step = await this.prisma.workflowStep.findUniqueOrThrow({ where: { id: req.stepId }, select: { guidance: true, regen: true } });
    const { project, video, settings } = await runVideo(this.prisma, run);
    const c = await this.prisma.client.findUniqueOrThrow({ where: { id: project.clientId }, select: { name: true, lockedNiche: true } });
    const lock = c.lockedNiche as { title?: string; audience?: string } | null;
    const client = { name: c.name, lockedNiche: lock?.title ? { title: lock.title, audience: lock.audience ?? '' } : null };
    const kit = await this.prisma.brandKit.findUnique({ where: { clientId: project.clientId } });
    return {
      req,
      scope: { runId: req.runId, stepId: req.stepId, node: req.node, attempt: req.attempt, simulate: req.simulate },
      sourceKey: `${req.stepId}:r${step.regen}`,
      runOptions: (run.options ?? {}) as Ctx['runOptions'],
      project: {
        id: project.id, videoId: video.id, workspaceId: project.workspaceId, title: settings.title, language: settings.language, topic: settings.topic,
        targetSeconds: settings.targetSeconds, voice: settings.voice, voiceSpeed: settings.voiceSpeed, clientId: project.clientId, brief: project.brief, videoMode: settings.videoMode,
        opportunityId: project.opportunityId ?? null, aspectRatio: project.aspectRatio, storyChapterNo: video.storyChapterNo ?? null,
      },
      client,
      brand: { tone: kit?.tone ?? null, bannedWords: kit?.bannedWords ?? [], defaultVoice: kit?.defaultVoice ?? null },
      guidance: step.guidance,
      loaded: new Map(),
      used: new Set(),
    };
  }

  /**
   * docs/29 §5.4 context providers. A skill reads only the context it declares in its sidecar (`contextProviders`):
   * the engine enforces this, not the prompt. Each load runs once per step (keyed), and the providers used are recorded
   * on the step output. Steps without a skill (voice) pass null. Brand kit and brief are loaded with the step itself.
   */
  private provide<T>(ctx: Ctx, skill: string | null, provider: ContextProvider, key: string, load: () => Promise<T>): Promise<T> {
    if (skill) {
      const def = skillNamed(skill);
      if (!def) throw new Error(`Unknown skill ${skill}`);
      if (!def.contextProviders.includes(provider)) throw new Error(`Skill ${skill} reads ${provider} context without declaring it (docs/29 §5.4).`);
    }
    ctx.used.add(provider);
    const id = `${provider}:${key}`;
    let hit = ctx.loaded.get(id) as Promise<T> | undefined;
    if (!hit) { hit = load(); ctx.loaded.set(id, hit); }
    return hit;
  }

  /** One structured model call, validated; an invalid answer gets exactly one repair attempt, then BadOutputError. */
  private async structured<I, O>(ctx: Ctx, prompt: Prompt<I, O>, input: I, signal: AbortSignal): Promise<{ value: O; calls: UsageCall[] }> {
    const user = prompt.render(input);
    ctx.inputDigest ??= digest({ skill: prompt.version, input });
    const breakFirst = ctx.req.simulate?.badOutput === ctx.req.node;
    const first = await this.gateway.call<string>(ctx.scope, 'text', {
      kind: 'text', promptId: prompt.id, promptVersion: prompt.version, system: prompt.system, user, maxOutTokens: prompt.maxOutTokens,
      simulate: () => (breakFirst ? '{"oops": "the model stopped mid-answer' : JSON.stringify(prompt.simulate(input))),
    }, signal);
    const calls: UsageCall[] = [strip(first)];
    const tryParse = (raw: string) => { try { return prompt.schema.safeParse(JSON.parse(raw)); } catch (e) { return { success: false as const, error: e as Error }; } };
    const p1 = tryParse(first.data);
    if (p1.success) return { value: p1.data, calls };

    const problem = 'error' in p1 && p1.error instanceof Error ? p1.error.message.slice(0, 600) : 'invalid JSON';
    const second = await this.gateway.call<string>({ ...ctx.scope, label: `${nodeDef(ctx.req.node)?.label} (repair)` }, 'text', {
      kind: 'text', promptId: `${prompt.id}.repair`, promptVersion: prompt.version, system: repairSystem,
      user: `${user}\n\nYour previous answer:\n${first.data.slice(0, 4000)}\n\nProblem: ${problem}\nReturn the corrected JSON only.`,
      maxOutTokens: prompt.maxOutTokens, simulate: () => JSON.stringify(prompt.simulate(input)),
    }, signal);
    calls.push({ ...strip(second), notes: [...second.notes, `${nodeDef(ctx.req.node)?.label}: the first answer failed validation (${problem.slice(0, 120)}); repaired`] });
    const p2 = tryParse(second.data);
    if (p2.success) return { value: p2.data, calls };
    throw BadOutputError(`${nodeDef(ctx.req.node)?.label}: the model's answer did not match the required format, even after one repair.`);
  }

  private result(data: Record<string, unknown>, calls: UsageCall[], persist: NodeResult['persist']): NodeResult {
    const main = calls[0];
    return {
      data, calls, persist,
      providerId: main.providerId, model: main.model, costUsd: sumCost(calls), latencyMs: calls.reduce((s, c) => s + c.latencyMs, 0),
      units: main.units, holdId: null, notes: calls.flatMap((c) => c.notes), simulated: calls.every((c) => c.simulated),
    };
  }

  private nicheChoice = (ctx: Ctx, skill: string) => this.provide(ctx, skill, 'prior_outputs', 'niche', async () => {
    // This run's pick at the niche gate; else the client's locked niche (FR-NIC-02); else nothing.
    const step = await this.prisma.workflowStep.findFirst({ where: { runId: ctx.req.runId, node: 'niche', status: 'succeeded' }, select: { selection: true, outputId: true } });
    const out = step?.outputId ? await this.prisma.stepOutput.findUnique({ where: { id: step.outputId } }) : null;
    const idx = (step?.selection as { nicheIndex?: number } | null)?.nicheIndex;
    const items = (out?.data as { niches?: { title: string; audience: string }[] } | null)?.niches;
    if (items && idx !== undefined && items[idx]) return items[idx];
    return ctx.client.lockedNiche;
  });

  // ───────────────────────── steps ─────────────────────────

  private async niche(ctx: Ctx, signal: AbortSignal): Promise<NodeResult> {
    const { value, calls } = await this.structured(ctx, nichePrompt, {
      client: ctx.client.name, tone: ctx.brand.tone, project: ctx.project.title, language: ctx.project.language, guidance: ctx.guidance, seed: ctx.sourceKey, brief: ctx.project.brief,
      topic: ctx.runOptions.topic ?? ctx.project.topic ?? null,
    }, signal);
    const items = NicheSet.parse(value).niches;
    const id = randomUUID();
    return this.result({ niches: items, nichesId: id, promptVersion: nichePrompt.version }, calls, async (tx) => {
      const v = (await tx.contentNiches.aggregate({ where: { projectId: ctx.project.id }, _max: { version: true } }))._max.version ?? 0;
      await tx.contentNiches.createMany({
        data: [{ id, workspaceId: ctx.project.workspaceId, projectId: ctx.project.id, runId: ctx.req.runId, stepId: ctx.req.stepId, version: v + 1, items: json(items), guidance: ctx.guidance, promptVersion: nichePrompt.version, providerId: calls[0].providerId, sourceKey: ctx.sourceKey }],
        skipDuplicates: true,
      });
    });
  }

  private async research(ctx: Ctx, signal: AbortSignal): Promise<NodeResult> {
    const picked = await this.nicheChoice(ctx, 'idea-researcher');
    const niche = picked?.title ?? ctx.runOptions.topic ?? ctx.project.topic ?? ctx.project.title;
    // docs/23: ideas stay on the project brief and do not repeat hooks the project already has.
    const used = await this.provide(ctx, 'idea-researcher', 'prior_outputs', 'hooks', () => this.prisma.contentIdea.findMany({ where: { projectId: ctx.project.id }, orderBy: { createdAt: 'desc' }, take: 200, select: { hook: true } }));
    const seen = new Set(used.map((u) => normHook(u.hook)));
    // docs/29 §8.3: the client's own stored passages come first, then live trend signals; the model never sees raw web text.
    const query = [niche, ctx.project.topic, ctx.project.brief?.slice(0, 400)].filter(Boolean).join(' ');
    // docs/35 G38: a project made from an opportunity reads the passages that opportunity was found in first.
    const fromOpp = ctx.project.opportunityId
      ? await this.provide(ctx, 'idea-researcher', 'sources', `opportunity:${ctx.project.opportunityId}`, () => this.intel.opportunityPassages(ctx.project.clientId, ctx.project.opportunityId!).catch(() => []))
      : [];
    const searched = await this.provide(ctx, 'idea-researcher', 'sources', query, () => this.intel.retrieve(ctx.project.clientId, query, 5).catch(() => []));
    const corpus = [...fromOpp, ...searched.filter((c) => !fromOpp.some((o) => o.url === c.url && o.text === c.text))].slice(0, 8);
    const signals: TrendSignal[] = [
      ...corpus.map((c) => ({ kind: 'source' as const, title: c.title.slice(0, 160), snippet: c.text.replace(/\s+/g, ' ').slice(0, 300), url: c.url })),
      ...(await trendSignalsFor(niche, ctx.project.language, signal)),
    ];
    const { value, calls } = await this.structured(ctx, researchPrompt, {
      niche, audience: picked?.audience ?? 'general audience', language: ctx.project.language, signals, guidance: ctx.guidance, seed: ctx.sourceKey,
      brief: ctx.project.brief, avoid: [...new Set(used.map((u) => u.hook))].slice(0, 40),
    }, signal);
    const checked = checkCitations(value.ideas, signals);
    value.ideas = checked.ideas;
    if (checked.dropped) calls[0] = { ...calls[0], notes: [...calls[0].notes, `Research: ${checked.dropped} idea citation${checked.dropped === 1 ? '' : 's'} did not match a source it was given and ${checked.dropped === 1 ? 'was' : 'were'} removed`] };
    const fresh = value.ideas.filter((x) => !seen.has(normHook(x.hook)));
    const ranked = [...(fresh.length ? fresh : value.ideas)].sort((a, b) => b.score - a.score);
    return this.result({ ideas: ranked, niche, promptVersion: researchPrompt.version, groundedOn: corpus.length, droppedCitations: checked.dropped }, calls, async (tx) => {
      if (await tx.contentIdea.findFirst({ where: { sourceKey: ctx.sourceKey }, select: { id: true } })) return;
      // The set goes to the project's idea backlog; the top idea is claimed by this run's video (docs/23) unless the
      // video already has an idea a person picked (Make a video) or the schedule claimed for it: that one is kept and
      // the new set only fills the backlog (docs/35 G3).
      const v = (await tx.contentIdea.aggregate({ where: { projectId: ctx.project.id }, _max: { setVersion: true } }))._max.setVersion ?? 0;
      const video = await tx.video.findUnique({ where: { id: ctx.project.videoId }, select: { ideaId: true } });
      const kept = await tx.contentIdea.findFirst({ where: { projectId: ctx.project.id, videoId: ctx.project.videoId, chosen: true, OR: [{ chosenBy: 'user' }, ...(video?.ideaId ? [{ id: video.ideaId }] : [])] }, select: { id: true } });
      if (!kept) await tx.contentIdea.updateMany({ where: { projectId: ctx.project.id, videoId: ctx.project.videoId }, data: { chosen: false, chosenBy: null, chosenAt: null, videoId: null } });
      const claim = (k: number) => !kept && k === 0;
      await tx.contentIdea.createMany({
        data: ranked.map((idea, k) => ({
          workspaceId: ctx.project.workspaceId, projectId: ctx.project.id, runId: ctx.req.runId, setVersion: v + 1, rank: k + 1, niche,
          hook: idea.hook, angle: idea.angle, format: idea.format, whyNow: idea.whyNow, score: idea.score, source: json(idea.source),
          chosen: claim(k), chosenBy: claim(k) ? 'auto' : null, chosenAt: claim(k) ? new Date() : null, videoId: claim(k) ? ctx.project.videoId : null, sourceKey: ctx.sourceKey,
        })),
        skipDuplicates: true,
      });
    });
  }

  private async script(ctx: Ctx, signal: AbortSignal): Promise<NodeResult> {
    const language: ScriptLanguage = isScriptLanguage(ctx.project.language) ? ctx.project.language : 'en';
    const targetMs = (ctx.runOptions.targetSeconds ?? ctx.project.targetSeconds) * 1000;
    // Input: a topic typed for this run wins; else the idea this video uses (picked by a person, claimed by the schedule
    // or the top one research found; docs/35 G3); else the video/project topic; else its title.
    const idea = ctx.runOptions.topic ? null : await this.provide(ctx, 'script-writer', 'prior_outputs', 'idea', () => this.prisma.contentIdea.findFirst({ where: { projectId: ctx.project.id, videoId: ctx.project.videoId, chosen: true }, orderBy: [{ setVersion: 'desc' }, { chosenAt: 'desc' }] }));
    const topic = ctx.runOptions.topic ?? idea?.hook ?? ctx.project.topic ?? ctx.project.title;
    const { value, calls } = await this.structured(ctx, scriptPrompt, {
      topic, angle: idea?.angle ?? null, niche: idea?.niche ?? null, targetMs, language, tone: ctx.brand.tone, bannedWords: ctx.brand.bannedWords, guidance: ctx.guidance, seed: ctx.sourceKey,
      brief: ctx.project.brief,
      // docs/29 §9.3: the client's playbook steers the hook; seeded by the step so a retry keeps the same pick.
      playbook: await this.provide(ctx, 'script-writer', 'playbook', ctx.sourceKey, () => this.learning.contextFor(ctx.project.clientId, ctx.sourceKey).catch(() => null)),
    }, signal);
    const narration = value.scenes.map((s) => s.text).join(' ');
    const estDurationMs = estimateSpeechMs(narration, language);
    const hookMs = estimateSpeechMs(value.hook, language);
    const bannedFound = findBanned(`${value.title} ${value.hook} ${value.body} ${value.cta} ${narration} ${value.scenes.map((s) => s.caption).join(' ')}`, ctx.brand.bannedWords);
    const withinTarget = Math.abs(estDurationMs - targetMs) <= targetMs * 0.1;
    const id = randomUUID();
    const warnings = [
      !withinTarget ? `Script: estimated ${(estDurationMs / 1000).toFixed(0)} s is outside the ${(targetMs / 1000).toFixed(0)} s target ±10%; review before the storyboard` : null,
      hookMs > 3000 ? `Script: the hook takes about ${(hookMs / 1000).toFixed(1)} s to say (target ≤ 3 s)` : null,
      bannedFound.length ? `Script: banned words found (${bannedFound.join(', ')}); review before the storyboard` : null,
    ].filter((x): x is string => !!x);
    // docs/29 §8.3: check the script's factual claims against the client's own sources (only when it has some).
    const fc = await this.factCheck(ctx, value, language, signal);
    if (fc?.summary.unsupported) warnings.push(`Fact check: ${fc.summary.unsupported} statement${fc.summary.unsupported === 1 ? ' has' : 's have'} no support in the client's sources; check before publishing`);
    if (fc?.summary.contradicted) warnings.push(`Fact check: ${fc.summary.contradicted} statement${fc.summary.contradicted === 1 ? ' is' : 's are'} contradicted by the client's sources`);
    const allCalls = fc ? [...calls, ...fc.calls] : calls;
    const callsWithWarnings = warnings.length ? [{ ...allCalls[0], notes: [...allCalls[0].notes, ...warnings] }, ...allCalls.slice(1)] : allCalls;
    const gate = fc?.summary.contradicted && config.FACT_CHECK_BLOCK !== 'false' ? 'fact_review' as const : undefined;
    const res = this.result(
      { ...value, scriptId: id, language, estDurationMs, targetMs, withinTarget, hookMs, bannedFound, ideaId: idea?.id ?? null, promptVersion: scriptPrompt.version, hookType: value.hookType ?? null, factCheck: fc?.summary ?? null, ...(gate ? { gate } : {}) },
      callsWithWarnings,
      async (tx) => {
        const v = (await tx.script.aggregate({ where: { videoId: ctx.project.videoId, language }, _max: { version: true } }))._max.version ?? 0;
        await tx.script.createMany({
          data: [{
            id, workspaceId: ctx.project.workspaceId, projectId: ctx.project.id, videoId: ctx.project.videoId, runId: ctx.req.runId, version: v + 1, language, title: value.title, hook: value.hook,
            body: value.body, cta: value.cta, scenes: json(value.scenes), estDurationMs, targetMs, source: 'generated', bannedFound, hookType: value.hookType ?? null,
            promptVersion: scriptPrompt.version, providerId: calls[0].providerId, sourceKey: ctx.sourceKey,
          }],
          skipDuplicates: true,
        });
        if (fc?.rows.length && (await tx.script.findUnique({ where: { id }, select: { id: true } }))) {
          await tx.claim.createMany({ data: fc.rows.map((c) => ({ id: c.id, workspaceId: ctx.project.workspaceId, clientId: ctx.project.clientId, scriptId: id, seq: c.seq, sentence: c.sentence, text: c.text, verdict: c.verdict })), skipDuplicates: true });
          await tx.claimEvidence.createMany({ data: fc.rows.flatMap((c) => c.evidence.map((e) => ({ claimId: c.id, chunkId: e.chunkId, url: e.url, title: e.title, quote: e.quote, stance: e.stance }))) });
        }
      },
    );
    return gate ? { ...res, gate } : res;
  }

  /**
   * docs/29 §8.3 fact check: the script's sentences and the client's best-matching stored passages go to the
   * fact-check model; every quote it returns must appear in the passage it names, or it is dropped, and a verdict with
   * no surviving quote becomes "unsupported". Null when the client has no sources (nothing to check against).
   */
  private async factCheck(ctx: Ctx, value: { title: string; scenes: { text: string }[] }, language: string, signal: AbortSignal) {
    if (!(await this.provide(ctx, 'fact-checker', 'sources', '?', () => this.intel.hasCorpus(ctx.project.clientId)))) return null;
    const narration = value.scenes.map((s) => s.text).join(' ');
    const query = `${value.title} ${narration}`;
    const passages = await this.provide(ctx, 'fact-checker', 'sources', query, () => this.intel.retrieve(ctx.project.clientId, query, 8));
    if (!passages.length) return null;
    const sentences = splitSentences(narration).slice(0, 60).map((text, k) => ({ n: k + 1, text }));
    const evidence = passages.map((p, k) => ({ ref: k + 1, title: p.title, url: p.url, text: p.text.slice(0, 1500) }));
    const { value: out, calls } = await this.structured(ctx, factCheckPrompt, { sentences, evidence, seed: `${ctx.sourceKey}:${language}` }, signal);
    let droppedQuotes = 0;
    const rows = out.claims.map((c, k) => {
      const ev = c.evidence.filter((e) => {
        const p = evidence[e.ref - 1];
        const ok = !!p && quoteMatches(e.quote, p.text);
        if (!ok) droppedQuotes++;
        return ok;
      }).map((e) => ({ chunkId: passages[e.ref - 1]!.chunkId, url: passages[e.ref - 1]!.url, title: passages[e.ref - 1]!.title.slice(0, 300), quote: e.quote.slice(0, 400), stance: e.stance }));
      const backed = c.verdict === 'supported' ? ev.some((e) => e.stance === 'supports') : c.verdict === 'contradicted' ? ev.some((e) => e.stance === 'contradicts') : true;
      const verdict = backed ? c.verdict : 'unsupported';
      return { id: randomUUID(), seq: k + 1, sentence: c.sentence, text: c.text, verdict, evidence: verdict === 'unsupported' ? [] : ev };
    });
    const count = (v: (typeof CLAIM_VERDICTS)[number]) => rows.filter((r) => r.verdict === v).length;
    return { rows, calls, summary: { claims: rows.length, supported: count('supported'), contradicted: count('contradicted'), unsupported: count('unsupported'), droppedQuotes, passages: passages.length } };
  }

  private async latestScript(ctx: Ctx, skill: string | null) {
    const s = await this.provide(ctx, skill, 'prior_outputs', 'script', () => this.prisma.script.findFirst({ where: { videoId: ctx.project.videoId, language: ctx.project.language }, orderBy: { version: 'desc' } }));
    if (!s) throw BadOutputError('There is no script for this video yet. Run or write the script first.');
    return s;
  }

  private async storyboard(ctx: Ctx, signal: AbortSignal): Promise<NodeResult> {
    const script = await this.latestScript(ctx, 'storyboard-artist');
    const scriptScenes = script.scenes as { sceneNo: number; text: string; caption: string; assetId?: string }[];
    const scenes = scriptScenes.map((s) => ({ sceneNo: s.sceneNo, text: s.text, caption: s.caption, estMs: estimateSpeechMs(s.text, script.language) }));
    // docs/38 §3.3: a script scene that names a Media Library asset (a product photo) uses it for that scene.
    const sceneAsset = (k: number) => scriptScenes[k]?.assetId ?? null;
    const totalMs = script.estDurationMs;
    // docs/27 phase D: the project's approved look steers the storyboard (visual language, original character, mix).
    const look = await this.provide(ctx, 'storyboard-artist', 'style_look', '', () => this.looks.active(ctx.project.id));
    // docs/37: a story chapter is drawn from the story bible (fixed looks), with who and where per line.
    const story = await this.storyChapter(ctx);
    const aspect = (['9x16', '16x9', '1x1'] as const).find((x) => x === ctx.project.aspectRatio) ?? '9x16';
    // docs/34: the run's named video style (resolved when the run started).
    const named = ctx.runOptions.styleRoute ? videoStyleDef(ctx.runOptions.styleRoute.style) ?? null : null;
    const { value, calls } = await this.structured(ctx, storyboardPrompt, {
      title: script.title, niche: null, tone: ctx.brand.tone, scenes, totalMs, seed: ctx.sourceKey, guidance: ctx.guidance,
      look: look ? { lines: storyboardLookLines(look.pack), style: storyboardStyle(look.pack) } : null,
      aspect, story: story?.prompt ?? null,
      videoStyle: named ? { lines: storyboardStyleLines(named), style: styleLine(named) } : null,
    }, signal);
    if (story) {
      value.style = story.prompt.style;
      if (story.character) value.character = { description: story.character.slice(0, 600) };
      // docs/37 phase D: each line's kind decides its scene's mode, whatever the project's: still = picture + camera
      // move (Cheap), motion = Motion scene, hero = an AI video clip (Premium).
      value.scenes = value.scenes.map((sc, k) => ({ ...sc, videoModeOverride: STORY_KIND_MODE[story.kinds[k] as StoryKind] ?? sc.videoModeOverride ?? null }));
    } else if (named && !look) {
      value.style = styleLine(named); // docs/34: the named style is the storyboard's style line
    } else if (look) {
      value.style = named ? styleLine(named) : storyboardStyle(look.pack);
      const brief = look.pack.characterBrief?.trim();
      if (brief) value.character = { description: brief.slice(0, 600) };
    }
    // The references' picture/graphic mix: graphic-suited scenes become Motion scenes (a Motion project already is).
    const graphic = look && !named && ctx.project.videoMode !== 'motion' ? new Set(graphicScenes(look.pack, scenes)) : new Set<number>();
    // Durations are re-fitted to the script length; scene numbering follows the script (FR-SB-01).
    const durations = fitDurations(value.scenes.map((s) => s.durationMs), totalMs);
    // docs/29 §7 V6: scenes are tagged with the client's library entities they mention; the main character joins
    // every character scene and replaces an invented one (its description, and its reference image when it has one).
    const library = await this.library.forClient(ctx.project.workspaceId, ctx.project.clientId);
    const main = library.find((e) => e.isDefault && e.kind === 'character') ?? null;
    if (main && value.scenes.some((s) => s.hasCharacter)) value.character = { description: main.description.slice(0, 600) };
    const cards = this.library.tag(value.scenes.map((s, k) => ({
      ...s, sceneNo: k + 1, durationMs: durations[k], narration: scenes[k]?.text ?? '', caption: scenes[k]?.caption ?? '',
      videoModeOverride: s.videoModeOverride ?? (graphic.has(k + 1) ? ('motion' as const) : null), assetId: sceneAsset(k),
    })), library);
    let characterRef = main && value.character && main.referenceAssetId ? main.referenceAssetId : null;
    // docs/34 Phase 5: a style lock (pilot → series) wins: the pilot's character and its reference image, so every video
    // of the series shows the same face.
    const locked = ctx.runOptions.styleLock;
    if (locked?.character?.description && value.scenes.some((s) => s.hasCharacter)) {
      value.character = { description: locked.character.description.slice(0, 600) };
      characterRef = locked.characterRefAssetId ?? null;
    }
    const id = randomUUID();
    return this.result(
      { storyboardId: id, scriptId: script.id, scriptVersion: script.version, style: value.style, character: value.character, totalMs, scenes: cards, promptVersion: storyboardPrompt.version, stylePack: lookRef(look), graphicScenes: [...graphic], entities: library.filter((e) => cards.some((c) => c.entityIds.includes(e.id))).map((e) => ({ id: e.id, kind: e.kind, name: e.name })) },
      calls,
      async (tx) => {
        if (await tx.storyboard.findUnique({ where: { sourceKey: ctx.sourceKey } })) return;
        const v = (await tx.storyboard.aggregate({ where: { videoId: ctx.project.videoId }, _max: { version: true } }))._max.version ?? 0;
        await tx.storyboard.create({
          data: {
            id, workspaceId: ctx.project.workspaceId, projectId: ctx.project.id, videoId: ctx.project.videoId, runId: ctx.req.runId, scriptId: script.id, version: v + 1, style: value.style,
            character: value.character ? json(value.character) : Prisma.DbNull, characterRefAssetId: characterRef, source: 'generated', providerId: calls[0].providerId, sourceKey: ctx.sourceKey,
            scenes: { create: cards.map((c) => ({ workspaceId: ctx.project.workspaceId, sceneNo: c.sceneNo, durationMs: c.durationMs, narration: c.narration, caption: c.caption, prompt: c.prompt, camera: c.camera, movement: c.movement, transition: c.transition, hasCharacter: c.hasCharacter, videoModeOverride: c.videoModeOverride, assetId: c.assetId, entityIds: c.entityIds })) },
          },
        });
      },
    );
  }

  /**
   * docs/37: when the run's video is a chapter of a story, the bible and the chapter's lines as storyboard input.
   * The script's scenes are the chapter's lines (same order), so scene k is line k.
   */
  private storyChapter = (ctx: Ctx) => this.provide(ctx, 'storyboard-artist', 'prior_outputs', 'story', async () => {
    if (ctx.project.storyChapterNo === null) return null;
    const s = await this.prisma.story.findUnique({ where: { projectId: ctx.project.id } });
    if (!s) return null;
    type Line = { speaker: string; place: string | null; cast: string[]; time: string; shot: string; kind: string };
    const bible = s.bible as { characters: { id: string; name: string; role: string; look: string }[]; places: { id: string; name: string; look: string }[] };
    const ch = (s.chapters as { chapterNo: number; lines: Line[] }[]).find((c) => c.chapterNo === ctx.project.storyChapterNo);
    if (!ch) return null;
    const who = (id: string) => bible.characters.find((c) => c.id === id);
    const where = (id: string | null) => (id ? bible.places.find((p) => p.id === id) : undefined);
    const style = STORY_STYLE_PROMPTS[s.style as keyof typeof STORY_STYLE_PROMPTS] ?? s.style;
    const scenes = ch.lines.map((l, k) => {
      const cast = l.cast.map(who).filter((c): c is NonNullable<typeof c> => !!c);
      const place = where(l.place);
      const subject = [
        cast.length ? `character: ${cast.map((c) => `${c.name} (${c.look})`).join(' and ')}` : '',
        place ? `${cast.length ? 'in' : 'scene:'} ${place.name} (${place.look})` : '',
        `at ${l.time}`,
      ].filter(Boolean).join(', ');
      return { sceneNo: k + 1, subject, shot: l.shot };
    });
    return {
      prompt: { style, bible: [...bible.characters.map((c) => `${c.name} — ${c.role}: ${c.look}`), ...bible.places.map((p) => `${p.name}: ${p.look}`)], scenes },
      character: bible.characters[0] ? `${bible.characters[0].name}: ${bible.characters[0].look}` : null,
      kinds: ch.lines.map((l) => l.kind),
    };
  });

  private async voice(ctx: Ctx, signal: AbortSignal): Promise<NodeResult> {
    const script = await this.latestScript(ctx, null);
    const language: ScriptLanguage = isScriptLanguage(script.language) ? script.language : 'en';
    const scenes = script.scenes as { text: string; voice?: string }[];
    const text = scenes.map((s) => s.text).join(' ');
    const configured = ctx.project.voice ?? ctx.brand.defaultVoice;
    const voice = configured && VOICES.some((v) => v.id === configured) ? configured : defaultVoice(language);
    const speed = ctx.project.voiceSpeed || 1;
    // docs/34 Phase 5: the creator's own recording replaces speech synthesis (no paid call; aligned for captions).
    const own = (await this.prisma.video.findUnique({ where: { id: ctx.project.videoId }, select: { ownVoiceAssetId: true } }))?.ownVoiceAssetId;
    if (own) return this.ownVoice(ctx, script, text, language, own, signal);

    // docs/37 phase B: a line may name its own voice (a story character's); one speech call per run of lines in the
    // same voice, joined with a short pause, then one alignment of the whole track. One voice = exactly as before.
    const usable = new Set(voicesFor(language).map((v) => v.id));
    const turns = voiceTurns(scenes.map((s) => s.text), scenes.map((s) => (s.voice && usable.has(s.voice) ? s.voice : voice)));
    const spoken: { wav: Buffer; durationMs: number; providerId: string; simulated: boolean; calls: UsageCall[] } = { wav: Buffer.alloc(0), durationMs: 0, providerId: '', simulated: false, calls: [] };
    // Multi-voice: each turn's own word timings (relative to the turn), aligned in the same lane right after its speech.
    type Word = { w: string; s: number; e: number };
    let turnWords: { words: Word[]; startMs: number; providerId: string; call: UsageCall }[] = [];
    if (turns.length === 1) {
      const tts = await this.gateway.call<{ wav: Buffer; durationMs: number }>({ ...ctx.scope, label: 'Voice generation' }, 'speech', { kind: 'speech', text, voice: turns[0]!.voice, speed, language }, signal);
      Object.assign(spoken, { wav: tts.data.wav, durationMs: tts.data.durationMs, providerId: tts.providerId, simulated: tts.simulated, calls: [strip(tts)] });
    } else {
      // Up to TURN_CONCURRENCY turns at a time (each is its own speech call, then its own alignment); joined in script order.
      // A turn is short, so the aligner never merges long windows (one pass over an 85 s chapter drifted by seconds).
      const done: { wav: Buffer; durationMs: number; providerId: string; simulated: boolean; call: UsageCall; words: Word[]; alignedBy: string; alignCall: UsageCall }[] = new Array(turns.length);
      let next = 0;
      const lane = async () => {
        for (let k = next++; k < turns.length; k = next++) {
          const t = turns[k]!;
          const tts = await this.gateway.call<{ wav: Buffer; durationMs: number }>({ ...ctx.scope, label: `Voice generation (${k + 1}/${turns.length})` }, 'speech', { kind: 'speech', text: t.text, voice: t.voice, speed, language }, signal);
          const a = await this.gateway.call<{ words: Word[] }>({ ...ctx.scope, label: `Voice word timings (${k + 1}/${turns.length})` }, 'transcribe', { kind: 'transcribe', wav: tts.data.wav, text: t.text, language, durationMs: tts.data.durationMs }, signal);
          done[k] = { wav: tts.data.wav, durationMs: tts.data.durationMs, providerId: tts.providerId, simulated: tts.simulated, call: strip(tts), words: a.data.words, alignedBy: a.providerId, alignCall: strip(a) };
        }
      };
      await Promise.all(Array.from({ length: Math.min(TURN_CONCURRENCY, turns.length) }, lane));
      spoken.calls = done.map((d) => d.call);
      spoken.providerId = done[0]!.providerId;
      spoken.simulated = done.some((d) => d.simulated);
      const joined = joinWavs(done.map((d) => d.wav), TURN_GAP_MS);
      spoken.wav = joined.wav;
      spoken.durationMs = joined.durationMs;
      turnWords = done.map((d, k) => ({ words: d.words, startMs: joined.startsMs[k]!, providerId: d.alignedBy, call: d.alignCall }));
    }
    const tts = { data: spoken, providerId: spoken.providerId, simulated: spoken.simulated };
    const audio = await this.media.put({
      workspaceId: ctx.project.workspaceId, projectId: ctx.project.id, videoId: ctx.project.videoId, runId: ctx.req.runId, kind: 'audio', body: tts.data.wav, mime: 'audio/wav',
      durationMs: tts.data.durationMs, providerId: tts.providerId, licence: 'Apache 2.0 (Kokoro-82M)', idempotencyKey: `${ctx.sourceKey}:audio`,
    });
    // Word timings: a multi-voice track's per-turn timings shifted to where each turn starts in the joined track.
    const aligned: { words: Word[]; providerId: string; calls: UsageCall[] } = { words: [], providerId: '', calls: [] };
    if (turnWords.length) {
      for (const t of turnWords) {
        const at = t.startMs / 1000;
        aligned.words.push(...t.words.map((w) => ({ w: w.w, s: round2(w.s + at), e: round2(w.e + at) })));
        aligned.calls.push(t.call);
      }
      aligned.providerId = turnWords[0]!.providerId;
    } else {
      const a = await this.gateway.call<{ words: Word[] }>({ ...ctx.scope, label: 'Voice word timings' }, 'transcribe', { kind: 'transcribe', wav: tts.data.wav, text, language, durationMs: tts.data.durationMs }, signal);
      Object.assign(aligned, { words: a.data.words, providerId: a.providerId, calls: [strip(a)] });
    }
    const align = { data: { words: aligned.words }, providerId: aligned.providerId };
    const timings = await this.media.put({
      workspaceId: ctx.project.workspaceId, projectId: ctx.project.id, videoId: ctx.project.videoId, runId: ctx.req.runId, kind: 'timings', body: Buffer.from(JSON.stringify({ words: align.data.words })), mime: 'application/json',
      providerId: align.providerId, idempotencyKey: `${ctx.sourceKey}:timings`,
    });
    const calls = [...spoken.calls, ...aligned.calls];
    const id = randomUUID();
    const voices = [...new Set(turns.map((t) => t.voice))];
    return this.result(
      { voiceTrackId: id, scriptId: script.id, scriptVersion: script.version, voice, voices, turns: turns.length, speed, language, durationMs: tts.data.durationMs, words: align.data.words.length, audioAssetId: audio.id, timingsAssetId: timings.id, provider: tts.providerId, aligner: align.providerId, simulated: tts.simulated },
      calls,
      async (tx) => {
        const v = (await tx.voiceTrack.aggregate({ where: { videoId: ctx.project.videoId }, _max: { version: true } }))._max.version ?? 0;
        await tx.voiceTrack.createMany({
          data: [{
            id, workspaceId: ctx.project.workspaceId, projectId: ctx.project.id, videoId: ctx.project.videoId, runId: ctx.req.runId, scriptId: script.id, version: v + 1, voice, speed, language,
            providerId: tts.providerId, alignerId: align.providerId, simulated: tts.simulated, audioAssetId: audio.id, timingsAssetId: timings.id, durationMs: tts.data.durationMs, sourceKey: ctx.sourceKey,
          }],
          skipDuplicates: true,
        });
      },
    );
  }

  /** docs/34 Phase 5: the voice-over from the creator's own recording: converted, aligned to the script, stored as a voice track. */
  private async ownVoice(ctx: Ctx, script: { id: string; version: number }, text: string, language: ScriptLanguage, assetId: string, signal: AbortSignal): Promise<NodeResult> {
    const t0 = Date.now();
    const src = await this.prisma.mediaAsset.findFirst({ where: { id: assetId, workspaceId: ctx.project.workspaceId } });
    if (!src) throw BadOutputError('The own-voice recording was deleted. Upload it again or switch back to the synthetic voice.');
    const { wav, durationMs } = await this.render.toVoiceWav(await this.media.getBuffer(src.id), { maxMs: 180_000 }, signal);
    const audio = await this.media.put({
      workspaceId: ctx.project.workspaceId, projectId: ctx.project.id, videoId: ctx.project.videoId, runId: ctx.req.runId, kind: 'audio', body: wav, mime: 'audio/wav',
      durationMs, providerId: 'own-voice', licence: 'Creator recording', idempotencyKey: `${ctx.sourceKey}:audio`,
    });
    const align = await this.gateway.call<{ words: { w: string; s: number; e: number }[] }>({ ...ctx.scope, label: 'Own voice word timings' }, 'transcribe', { kind: 'transcribe', wav, text, language, durationMs }, signal);
    const timings = await this.media.put({
      workspaceId: ctx.project.workspaceId, projectId: ctx.project.id, videoId: ctx.project.videoId, runId: ctx.req.runId, kind: 'timings', body: Buffer.from(JSON.stringify({ words: align.data.words })), mime: 'application/json',
      providerId: align.providerId, idempotencyKey: `${ctx.sourceKey}:timings`,
    });
    const convert: UsageCall = { providerId: 'own-voice', model: 'ffmpeg-pcm', costUsd: 0, latencyMs: Date.now() - t0, units: { calls: 1 }, holdId: null, notes: ["Voice-over: the creator's own recording (no speech synthesis)"], simulated: false };
    const calls = [convert, strip(align)];
    const id = randomUUID();
    return this.result(
      { voiceTrackId: id, scriptId: script.id, scriptVersion: script.version, voice: 'own', speed: 1, language, durationMs, words: align.data.words.length, audioAssetId: audio.id, timingsAssetId: timings.id, provider: 'own-voice', aligner: align.providerId, simulated: false, ownVoiceAssetId: src.id },
      calls,
      async (tx) => {
        const v = (await tx.voiceTrack.aggregate({ where: { videoId: ctx.project.videoId }, _max: { version: true } }))._max.version ?? 0;
        await tx.voiceTrack.createMany({
          data: [{
            id, workspaceId: ctx.project.workspaceId, projectId: ctx.project.id, videoId: ctx.project.videoId, runId: ctx.req.runId, scriptId: script.id, version: v + 1, voice: 'own', speed: 1, language,
            providerId: 'own-voice', alignerId: align.providerId, simulated: false, audioAssetId: audio.id, timingsAssetId: timings.id, durationMs, sourceKey: ctx.sourceKey,
          }],
          skipDuplicates: true,
        });
      },
    );
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** docs/37 phase B: the pause between two speakers' turns in a multi-voice track. */
const TURN_GAP_MS = 250;
/** docs/37 phase B: speech calls of one multi-voice track made at the same time (the local engine queues the rest). */
const TURN_CONCURRENCY = 3;

/** A call's billing fields only (drops the payload, which may be a large audio buffer). */
function strip(c: UsageCall & { data?: unknown; capability?: unknown }): UsageCall {
  return { providerId: c.providerId, model: c.model, costUsd: c.costUsd, latencyMs: c.latencyMs, units: c.units, holdId: c.holdId, notes: c.notes, simulated: c.simulated, ...(c.paidStyle ? { paidStyle: true } : {}) };
}

/**
 * docs/29 §8.3 citation check for research ideas: a cited URL must be one of the sources the model was given (or, for
 * YouTube / Google Trends signals without a link, the matching search page). Anything else is removed and counted.
 */
export function checkCitations<T extends { source: { kind: 'youtube' | 'google_trends' | 'source' | 'none'; label: string; url: string | null } }>(ideas: T[], signals: TrendSignal[]): { ideas: T[]; dropped: number } {
  let dropped = 0;
  const search = (url: string, kind: string) => (kind === 'youtube' && /^https:\/\/www\.youtube\.com\/results\?search_query=/.test(url)) || (kind === 'google_trends' && /^https:\/\/trends\.google\.com\/trends\/explore\?/.test(url));
  const out = ideas.map((x) => {
    const s = x.source;
    if (s.kind === 'none') { if (s.url) { dropped++; return { ...x, source: { ...s, url: null } }; } return x; }
    const byUrl = s.url ? signals.find((g) => g.url && g.url === s.url) : undefined;
    if (byUrl) return { ...x, source: { ...s, kind: byUrl.kind } };
    const sameKind = signals.some((g) => g.kind === s.kind);
    if (sameKind && s.kind !== 'source' && (!s.url || search(s.url, s.kind))) return x;
    dropped++;
    return { ...x, source: { kind: 'none' as const, label: `Unverified: ${s.label}`.slice(0, 160), url: null } };
  });
  return { ideas: out, dropped };
}
