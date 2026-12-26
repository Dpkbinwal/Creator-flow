import { Injectable } from '@nestjs/common';
import {
  BadOutputError, CAPABILITY_LABEL, CLAUDE_CODE_PROVIDERS, isClaudeCode, languageDef, NODE_CAPABILITY, nodeDef, PermanentError, PROVIDERS, providerDef, StepError, tierAllowed, TransientError,
  type AiProviderView, type Capability, type HealthStatus, type KeyTestResult, type NodeId, type ProviderDef, type SimFault, type VideoMode,
} from '@cf/shared';
import { aiSimulation, config, localGpu } from '../../../platform/config';
import { addLogContext } from '../../../platform/log-context';
import { logger } from '../../../platform/logger';
import { metrics } from '../../../platform/metrics';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher } from '../../../platform/realtime';
import { LIVE_ADAPTERS } from './adapters';
import { COMFY_WORKFLOWS, ComfyClient, type ComfyWorkflow } from './comfyui';
import { BudgetService } from './budget.service';
import { BASE_SECONDS, simulatedOutput, USAGE } from './content';
import { deferBusyLocalVoice, fit, rank } from './capabilities';
import { BreakerService, costOf, KeysService, OverridesService, QuotaService, round6, RoutesService, SimulationService, type BreakerState, type KeyState } from './state.services';
import { GateRequired, markExhausted, type CallRequest, type CallResult, type CallScope, type NodeRequest, type NodeResult } from './types';
import { localVoiceBacklog, voiceEngines } from './engines/voice';
import { askClaudeCode, claudeCodeStatus, DRAW_SYSTEM, drawUser, extractSvg, pngWithSvg, prepareSvg, svgFromPng } from './engines/claude-code';
import { RenderService } from '../../render/public';

/** What the estimate prices the visual steps on (docs/35 G22). */
export interface EstimateShape {
  /** The video's length (default: the project's). */
  targetSeconds?: number;
  /** The video's storyboard scenes, when it has one. */
  scenes?: { durationMs: number; videoModeOverride: string | null; assetId: string | null }[];
}

/** Scenes to price: the storyboard's, each in its own mode; else the story step's count for the length (3–12, ~7.5 s each). */
export function estimateScenes(mode: VideoMode, targetSeconds: number, scenes?: EstimateShape['scenes']) {
  if (scenes?.length) return scenes.map((s) => ({ mode: (s.videoModeOverride as VideoMode | null) ?? mode, seconds: s.durationMs / 1000, asset: !!s.assetId }));
  const n = Math.max(3, Math.min(12, Math.round(targetSeconds / 7.5)));
  return Array.from({ length: n }, () => ({ mode, seconds: targetSeconds / n, asset: false }));
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });
}

/**
 * The Claude Code switch beats a project's preferred provider (e.g. its Motion writer): the route only holds the
 * Claude Code provider when the switch is on, so keep it first whatever else was put in front of it.
 */
function claudeCodeFirst(capability: Capability, order: string[]): string[] {
  const id = CLAUDE_CODE_PROVIDERS[capability];
  return id && order.includes(id) ? [id, ...order.filter((x) => x !== id)] : order;
}

/** A failure of the content itself (not the provider): rethrown as-is, no fallback, no breaker impact. */
class ContentFailure extends Error { constructor(readonly inner: StepError) { super(inner.message); } }

/** ~4 characters per token: good enough to price simulated calls and size budget holds. */
const tokens = (s: string) => Math.ceil(s.length / 4);

/** Usage units of a call: worst case for the budget hold, actual after the call. */
function unitsFor(r: CallRequest, _when: 'estimate'): Record<string, number> {
  switch (r.kind) {
    // An image costs roughly (w × h) / 750 tokens; a contact sheet ≈ 1,600.
    case 'text': return { tokensIn: tokens(r.system + r.user) + (r.images?.length ?? 0) * 1600, tokensOut: r.maxOutTokens };
    case 'speech': return { chars: r.text.length };
    case 'transcribe': return { minutes: r.durationMs / 60_000 };
    case 'asr': return { minutes: r.durationMs / 60_000 };
    case 'image': return { images: 1 };
    case 'video': return { seconds: Math.round(r.durationMs / 100) / 10 };
    case 'stock': return { searches: 1 };
    case 'node': return USAGE[r.req.node] ?? { calls: 1 };
  }
}

interface Availability { ok: boolean; status: HealthStatus; reason: string | null; /** an incident worth a run-log line (vs. a standing config fact) */ incident: boolean }

const FAULT_ERROR: Record<Exclude<SimFault, 'none' | 'slow'>, () => StepError> = {
  down: () => TransientError('503 Service Unavailable'),
  rate_limited: () => TransientError('429 Too Many Requests', 30_000),
  auth: () => new StepError('AuthError', '401 Invalid API key'),
};

/**
 * The Provider Router (docs/07 §7.2): mode → ordered providers → skip what isn't allowed, healthy, within quota or
 * within budget → call → fall back on failure. No provider → the step waits at a gate instead of failing.
 * In simulation mode every call is simulated with realistic latency, usage and price.
 */
@Injectable()
export class AiGatewayService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimePublisher,
    private readonly keys: KeysService,
    private readonly routes: RoutesService,
    private readonly breaker: BreakerService,
    private readonly quota: QuotaService,
    private readonly sim: SimulationService,
    private readonly budget: BudgetService,
    private readonly render: RenderService,
    private readonly overrides: OverridesService,
  ) {}

  // ───────────────────────── availability ─────────────────────────

  /** Local providers backed by a real engine in this process (the voice worker), only when it runs for real. */
  private hasLocalEngine(id: string): boolean {
    return ((id === 'kokoro' || id === 'whisper-cpp') && config.LOCAL_VOICE === 'real') || this.comfyFor(id) !== null;
  }

  private comfy: ComfyClient | null = null;
  /** docs/29 §7 V5: the ComfyUI template for a provider, when COMFYUI_URL points at a server. */
  private comfyFor(id: string): ComfyWorkflow | null {
    return config.COMFYUI_URL ? COMFY_WORKFLOWS[id] ?? null : null;
  }

  /**
   * AI models → Claude Code: on for this workspace, not production, and the CLI answers here. Real in simulation mode
   * too (like Kokoro): turning the switch on is asking for real writing and drawings from the person's subscription.
   */
  private async claudeCodeAvailability(ws: string): Promise<Availability> {
    if (!(await this.routes.all(ws)).claudeCode) return { ok: false, status: 'not_configured', reason: 'turned off (AI models → Claude Code)', incident: false };
    if (config.NODE_ENV === 'production') return { ok: false, status: 'unavailable', reason: 'Claude Code runs only on a developer laptop, never in production', incident: false };
    const st = await claudeCodeStatus();
    return st.installed ? { ok: true, status: 'up', reason: null, incident: false } : { ok: false, status: 'unavailable', reason: st.reason ?? 'Claude Code is not installed on this machine', incident: false };
  }

  private async availability(ws: string, def: ProviderDef, key?: KeyState, fault?: SimFault): Promise<Availability> {
    if (isClaudeCode(def.id)) return this.claudeCodeAvailability(ws);
    fault ??= await this.sim.fault(ws, def.id);
    if (def.tier === 'local') {
      // A ComfyUI server brings its own GPU (it may be another machine), so this one needs none.
      if (def.needsGpu && !localGpu && !this.comfyFor(def.id)) return { ok: false, status: 'unavailable', reason: 'needs an NVIDIA GPU (none on this machine)', incident: false };
      // docs/29 B9: live mode never answers with simulated output. A local provider needs a real engine on this
      // machine (Kokoro and Whisper today); Ollama/ComfyUI have none yet and would fall into the simulator.
      if (!aiSimulation && !this.hasLocalEngine(def.id)) return { ok: false, status: 'not_configured', reason: 'local engine not built yet', incident: false };
      if (fault === 'down') return { ok: false, status: 'down', reason: 'local engine not responding', incident: true };
      return { ok: true, status: fault === 'slow' ? 'degraded' : 'up', reason: fault === 'slow' ? 'slow responses' : null, incident: false };
    }
    key ??= await this.keys.state(ws, def.id);
    if (!key.configured) return { ok: false, status: 'not_configured', reason: 'no API key', incident: false };
    if (!aiSimulation && key.simulated) return { ok: false, status: 'not_configured', reason: 'dummy key; add a real key to go live', incident: false };
    if (!aiSimulation && !LIVE_ADAPTERS[def.id]) return { ok: false, status: 'not_configured', reason: 'live adapter not built yet', incident: false };
    return { ok: true, status: 'up', reason: null, incident: false };
  }

  // ───────────────────────── calls ─────────────────────────

  /** Pipeline nodes without a content processor (image/video until Phase 5; internal steps). */
  async execute(req: NodeRequest, signal: AbortSignal): Promise<NodeResult> {
    const capability = NODE_CAPABILITY[req.node];
    if (!capability) {
      if (req.simulate?.hangNode === req.node) await sleep(24 * 3600_000, signal); // only the watchdog or Stop ends this
      return this.internal(req, signal);
    }
    const r = await this.call<Record<string, unknown>>(
      { runId: req.runId, stepId: req.stepId, taskId: req.taskId, node: req.node, sceneNo: req.sceneNo, attempt: req.attempt, simulate: req.simulate },
      capability,
      { kind: 'node', req },
      signal,
    );
    const { capability: _c, ...usage } = r;
    return usage;
  }

  /**
   * One routed provider call (docs/07 §7.2): mode → ordered providers → skip what isn't allowed, available, within
   * quota, circuit-closed or within budget → call → fall back on failure. Nothing left → a gate (no_provider /
   * budget_reached) instead of a failure. Paid calls reserve their worst-case cost first.
   */
  async call<T = unknown>(scope: CallScope, capability: Capability, request: CallRequest, signal: AbortSignal): Promise<CallResult<T>> {
    if (scope.simulate?.hangNode === scope.node) await sleep(24 * 3600_000, signal); // only the watchdog or Stop ends this
    const run = scope.runId
      ? await this.prisma.workflowRun.findUniqueOrThrow({ where: { id: scope.runId }, select: { workspaceId: true, projectId: true } })
      : { workspaceId: scope.workspaceId!, projectId: scope.projectId! };
    const ws = run.workspaceId;
    const project = await this.prisma.project.findFirst({ where: { id: run.projectId, workspaceId: ws }, select: { noFreeTiers: true } });
    const route = await this.routes.route(ws, capability);
    const stepLabel = scope.label ?? `${nodeDef(scope.node)?.label}${scope.sceneNo ? `, scene ${scope.sceneNo}` : ''}`;
    const estUnits = unitsFor(request, 'estimate');

    const skipped: string[] = [];
    const incidents: string[] = [];
    const failures: StepError[] = [];
    let budgetBlock: string | null = null;
    const overrides = await this.overrides.all(ws);
    // FR-MOT-02: a project can prefer a provider (e.g. its Motion HTML writer). It goes first, but every rule below
    // (mode, free tiers, key, quota, breaker, budget) still applies, and the rest of the route stays as the fallback.
    // docs/34 §3: a style's ordered list works the same way, ahead of the single preference; Claude Code still goes first when it is on.
    const preferred = [...(scope.preferList ?? []), ...(scope.prefer ? [scope.prefer] : [])]
      .filter((id, i, a) => a.indexOf(id) === i && providerDef(id)?.capabilities.includes(capability));
    const paidOk = new Set(scope.paidStyle ? scope.preferList ?? [] : []);
    const routed = claudeCodeFirst(capability, preferred.length ? [...preferred, ...route.order.filter((id) => !preferred.includes(id))] : route.order);
    // docs/29 §5.3: providers that can use more of the request (e.g. a character reference) go first.
    const ranked = rank(routed, (id) => { const d = providerDef(id); const f = d ? fit(d, request) : null; return f?.ok ? f.score : 0; });
    const deferred = deferBusyLocalVoice(ranked, capability, (id) => providerDef(id)?.tier === 'local', localVoiceBacklog(), config.VOICE_BACKLOG_MAX);
    const order = deferred.order;
    let fitNote: string | null = null;

    for (const id of order) {
      const catalogDef = providerDef(id);
      if (!catalogDef || !catalogDef.capabilities.includes(capability)) continue;
      const def = OverridesService.apply(catalogDef, overrides.get(id));
      if (!tierAllowed(def.tier, route.mode) && !paidOk.has(id)) { skipped.push(`${def.label}: not allowed in this mode`); continue; }
      if (project?.noFreeTiers && def.tier === 'cloud_free') { skipped.push(`${def.label}: free tiers are off for this project`); continue; }
      // docs/29 §5.3: licence, language, vision and reference requirements, in one place (capabilities.ts).
      const f = fit(def, request);
      if (!f.ok) { skipped.push(`${def.label}: ${f.reason}`); continue; }
      fitNote = f.note;
      const avail = await this.availability(ws, def);
      if (!avail.ok) {
        skipped.push(`${def.label}: ${avail.reason}`);
        if (avail.incident) incidents.push(`${def.label} skipped (${avail.reason})`);
        continue;
      }
      if (await this.quota.exhausted(ws, def)) { skipped.push(`${def.label}: daily free quota used`); incidents.push(`${def.label} skipped (daily free quota used)`); continue; }
      if (!(await this.breaker.allow(ws, id))) {
        const why = (await this.breaker.globalOpen(id)) ? 'circuit open: failing for several workspaces (likely a provider outage)' : 'circuit open after repeated failures';
        skipped.push(`${def.label}: circuit open`); incidents.push(`${def.label} skipped (${why})`); continue;
      }

      const estimate = round6(costOf(def.price, estUnits));
      let holdId: string | null = null;
      if (estimate > 0) {
        const r = await this.budget.reserve({ workspaceId: ws, projectId: run.projectId, runId: scope.runId ?? null, stepId: scope.stepId ?? null, taskId: scope.taskId, providerId: id }, estimate);
        if (!r.ok) { budgetBlock = BudgetService.blockedMessage(r, estimate); skipped.push(`${def.label}: budget`); continue; }
        holdId = r.holdId;
      }

      const t0 = Date.now();
      try {
        addLogContext({ provider: id, capability }); // NFR-OBS-01: lines written during this call name the provider
        const { data, units, simulated } = await this.invoke(ws, def, scope, request, signal);
        const latencyMs = Date.now() - t0;
        await Promise.all([this.breaker.success(ws, id), this.breaker.setLatency(ws, id, latencyMs), this.quota.count(ws, def)]);
        // The hold covered the worst case; the charge is the actual usage (never above the hold for text: max_tokens).
        const costUsd = Math.min(round6(costOf(def.price, units)), estimate || Infinity);
        metrics.providerCalls.inc({ provider: id, capability, outcome: 'ok' });
        metrics.providerSeconds.observe({ provider: id }, latencyMs / 1000);
        if (costUsd > 0) metrics.aiCostUsd.inc({ provider: id }, costUsd);
        return {
          data: data as T, capability, providerId: id, model: def.model, costUsd, latencyMs, units, holdId, simulated,
          // docs/34 §4: credits pay for paid style calls on the platform's key; a workspace's own key (BYOK) pays the vendor.
          ...(scope.paidStyle && costUsd > 0 && !(await this.keys.state(ws, id)).own ? { paidStyle: true } : {}),
          notes: [...(incidents.length ? [`${stepLabel}: used backup provider ${def.label} (${incidents.join('; ')})`] : []), ...(fitNote ? [`${stepLabel}: ${fitNote}`] : []), ...(deferred.note && def.tier !== 'local' ? [`${stepLabel}: ${deferred.note}`] : [])],
        };
      } catch (e) {
        if (holdId) await this.budget.release(holdId).catch((err) => logger.warn({ err: (err as Error).message }, 'hold release failed; the reconciler will retry'));
        if (signal.aborted) throw e;
        if (e instanceof ContentFailure) throw e.inner;
        const err = e instanceof StepError ? e : TransientError((e as Error).message);
        metrics.providerCalls.inc({ provider: id, capability, outcome: 'error' });
        failures.push(err);
        const opened = await this.breaker.failure(ws, id, err.errorClass);
        await this.breaker.setLatency(ws, id, Date.now() - t0);
        incidents.push(`${def.label} failed (${err.message})${opened ? ', circuit opened' : ''}`);
        if (opened) await this.alert(ws, 'ai.circuit_open', `${def.label} circuit opened after repeated failures; calls go to the next provider.`, `cb:${ws}:${id}:${Math.floor(Date.now() / 600_000)}`, { providerId: id });
      }
    }

    if (failures.length) {
      // Something was allowed but failed: retry later with backoff (breakers will skip the broken ones). When the
      // retries run out, the worker turns this into a no_provider gate rather than a failed step (TC-AI-03).
      const all = incidents.join('; ') + (skipped.length ? `. Not used: ${skipped.join('; ')}` : '');
      throw markExhausted(failures.every((f) => f.errorClass === 'AuthError')
        ? new StepError('AuthError', `Every allowed provider rejected its key: ${all}. Fix the key in AI models, then continue.`)
        : TransientError(`All allowed providers failed: ${all}.`));
    }
    if (budgetBlock) throw new GateRequired('budget_reached', budgetBlock);
    const why = skipped.length ? skipped.join('; ') : 'no provider is configured for it';
    const message = `No ${CAPABILITY_LABEL[capability].toLowerCase()} provider is available in ${route.mode.replace('_', ' ')} mode: ${why}.`;
    await this.alert(ws, 'ai.no_provider', `${stepLabel} is waiting: ${message}`, `noprov:${scope.stepId ?? run.projectId}:${scope.taskId ?? '-'}:${Math.floor(Date.now() / 3_600_000)}`, { runId: scope.runId ?? null, stepId: scope.stepId ?? null });
    throw new GateRequired('no_provider', message);
  }

  /** Runs the call on one provider: live adapter when configured, otherwise the simulator / local engines. */
  private async invoke(ws: string, def: ProviderDef, scope: CallScope, request: CallRequest, signal: AbortSignal): Promise<{ data: unknown; units: Record<string, number>; simulated: boolean }> {
    const key = def.tier === 'local' ? null : await this.keys.state(ws, def.id);
    const live = LIVE_ADAPTERS[def.id];
    if (!aiSimulation && key && !key.simulated && live) {
      if (request.kind === 'node' && live.invoke) {
        const r = await live.invoke(request.req, key.secret!, signal);
        return { data: r.data, units: r.units, simulated: false };
      }
      if (request.kind === 'text' && live.text) {
        // Real model output; the caller validates it against the prompt's schema (with one repair attempt).
        const r = await live.text({ promptId: request.promptId, system: request.system, user: request.user, maxOutTokens: request.maxOutTokens, ...(request.images?.length ? { images: request.images } : {}) }, key.secret!, signal);
        return { data: r.text, units: r.units, simulated: false };
      }
      if (request.kind === 'image' && live.image) {
        const r = await live.image({ prompt: request.prompt, width: request.width, height: request.height, seed: `${def.id}|${request.seed}`, ...(request.reference ? { reference: request.reference } : {}), ...(request.negativePrompt ? { negativePrompt: request.negativePrompt } : {}), ...(request.lora ? { lora: request.lora } : {}) }, key.secret!, signal);
        return { data: r.data, units: r.units, simulated: false };
      }
      if (request.kind === 'speech' && live.speech) {
        const r = await live.speech({ text: request.text, voice: request.voice, speed: request.speed, language: request.language }, key.secret!, signal);
        return { data: r.data, units: r.units, simulated: false };
      }
      if (request.kind === 'transcribe' && live.transcribe) {
        const r = await live.transcribe({ wav: request.wav, text: request.text, language: request.language, durationMs: request.durationMs }, key.secret!, signal);
        return { data: r.data, units: r.units, simulated: false };
      }
      if (request.kind === 'asr' && live.asr) {
        const r = await live.asr({ wav: request.wav, durationMs: request.durationMs, language: request.language }, key.secret!, signal);
        return { data: r.data, units: r.units, simulated: false };
      }
      if (request.kind === 'video' && live.video) {
        const r = await live.video({ png: request.png, prompt: request.prompt, durationMs: request.durationMs, width: request.width, height: request.height, fps: request.fps, seed: `${def.id}|${request.seed}`, ...(request.negativePrompt ? { negativePrompt: request.negativePrompt } : {}) }, key.secret!, signal);
        return { data: r.data, units: r.units, simulated: false };
      }
      if (request.kind === 'stock' && live.stock) {
        const r = await live.stock({ query: request.query, durationMs: request.durationMs, orientation: request.orientation }, key.secret!, signal);
        return { data: r.data, units: r.units, simulated: false };
      }
      // Live mode must never answer with simulated output; the router moves on to the next provider.
      throw PermanentError(`${def.label} has no live adapter for ${request.kind} requests.`);
    }
    if (isClaudeCode(def.id)) return this.claudeCodeInvoke(ws, def, request, signal);
    const comfyWorkflow = request.kind === 'image' ? this.comfyFor(def.id) : null;
    if (comfyWorkflow && request.kind === 'image') {
      this.comfy ??= new ComfyClient(config.COMFYUI_URL!);
      const r = await this.comfy.image(comfyWorkflow, { prompt: request.prompt, width: request.width, height: request.height, seed: `${def.id}|${request.seed}`, ...(request.reference ? { reference: request.reference } : {}) }, signal);
      return { data: r.data, units: r.units, simulated: false };
    }
    if (!aiSimulation && def.tier === 'local' && !this.hasLocalEngine(def.id)) throw PermanentError(`${def.label} has no local engine yet (docs/29 B9).`);
    const fault = await this.sim.fault(ws, def.id);
    const pace = (fault === 'slow' ? 6 : 1) * config.FAKE_SPEED * def.speed * 1000;

    switch (request.kind) {
      case 'text': {
        await sleep(Math.round(BASE_SECONDS[scope.node] * pace), signal);
        if (fault !== 'none' && fault !== 'slow') throw FAULT_ERROR[fault]();
        const raw = request.simulate();
        return { data: raw, units: { tokensIn: tokens(request.system + request.user), tokensOut: Math.min(tokens(raw), request.maxOutTokens) }, simulated: true };
      }
      case 'speech': {
        // Kokoro is local and free: the real engine runs here even in simulation mode (LOCAL_VOICE=real). A simulated
        // CLOUD voice (Gemini TTS, ElevenLabs…) is spoken by the same local engine too, so a simulated video has a real,
        // audible voice-over (like simulated images are real pixels). The track stays marked simulated.
        const engine = voiceEngines(config.LOCAL_VOICE as 'real' | 'sim', config.VOICE_WORKERS);
        if (engine.mode === 'sim') await sleep(Math.round(BASE_SECONDS.voice * pace), signal);
        if (fault !== 'none' && fault !== 'slow') throw FAULT_ERROR[fault]();
        const out = await engine.synthesize({ text: request.text, voice: request.voice, speed: request.speed, language: request.language }, signal);
        // Only a local engine running for real is a real result; a cloud provider here is always a stand-in.
        return { data: out, units: { chars: request.text.length }, simulated: def.tier !== 'local' || engine.mode === 'sim' };
      }
      case 'transcribe': {
        // Same for caption timings: a simulated cloud transcriber (Groq Whisper) aligns with the local Whisper, so captions
        // stay in sync with the real voice above.
        const engine = voiceEngines(config.LOCAL_VOICE as 'real' | 'sim', config.VOICE_WORKERS);
        if (fault !== 'none' && fault !== 'slow') throw FAULT_ERROR[fault]();
        const out = await engine.align({ wav: request.wav, text: request.text, language: request.language }, signal);
        return { data: out, units: { minutes: request.durationMs / 60_000 }, simulated: def.tier !== 'local' || engine.mode === 'sim' };
      }
      case 'asr': {
        // docs/38 §3.2: the local Whisper engine recognises speech for real when it runs (LOCAL_VOICE=real); otherwise
        // (tests, demos, a simulated cloud transcriber) the caller's simulated transcript stands in.
        const engine = voiceEngines(config.LOCAL_VOICE as 'real' | 'sim', config.VOICE_WORKERS);
        if (fault !== 'none' && fault !== 'slow') throw FAULT_ERROR[fault]();
        if (def.tier === 'local' && engine.recognize) {
          const out = await engine.recognize({ wav: request.wav, language: request.language ?? 'en' }, signal);
          return { data: out, units: { minutes: request.durationMs / 60_000 }, simulated: false };
        }
        await sleep(Math.round(BASE_SECONDS.voice * pace * 0.5), signal);
        return { data: request.simulate(), units: { minutes: request.durationMs / 60_000 }, simulated: true };
      }
      case 'image': {
        // Simulated image provider: real art rendered locally (Chromium) from the prompt, so every later step works on real pixels.
        await sleep(Math.round(BASE_SECONDS.image * pace), signal);
        if (fault !== 'none' && fault !== 'slow') throw FAULT_ERROR[fault]();
        const png = await this.render.stillImage({ prompt: request.prompt, caption: request.caption, palette: request.palette, sceneNo: request.sceneNo, seed: `${def.id}|${request.seed}`, width: request.width, height: request.height }, signal);
        return { data: png, units: { images: 1 }, simulated: true };
      }
      case 'video': {
        await sleep(Math.round(BASE_SECONDS.video * pace), signal);
        if (fault !== 'none' && fault !== 'slow') throw FAULT_ERROR[fault]();
        const mp4 = await this.render.simulatedVideoClip(request.png, { durationMs: request.durationMs, width: request.width, height: request.height, fps: request.fps, seed: `${def.id}|${request.seed}` }, signal);
        return { data: mp4, units: { seconds: Math.round(request.durationMs / 100) / 10 }, simulated: true };
      }
      case 'stock': {
        // Simulated stock library: "footage" is a camera move over the scene's still, clearly labelled as such.
        await sleep(Math.round(BASE_SECONDS.video * pace * 0.3), signal);
        if (fault !== 'none' && fault !== 'slow') throw FAULT_ERROR[fault]();
        const mp4 = await this.render.simulatedVideoClip(request.png, { durationMs: request.durationMs, width: 540, height: 960, fps: 30, seed: `${def.id}|${request.query}` }, signal);
        return {
          data: { mp4, sourceUrl: `simulated:${def.id}`, author: 'Simulator', licence: `Simulated ${def.label} (no real footage)`, widthPx: 540, heightPx: 960, durationS: request.durationMs / 1000 },
          units: { searches: 1 }, simulated: true,
        };
      }
      case 'node': {
        const req = request.req;
        await sleep(Math.round(BASE_SECONDS[req.node] * pace), signal);
        if (fault !== 'none' && fault !== 'slow') throw FAULT_ERROR[fault]();
        const f = req.simulate?.failScene;
        if (f && f.node === req.node && f.sceneNo === req.sceneNo && req.attempt <= f.times) {
          throw new ContentFailure(f.kind === 'transient'
            ? TransientError(`Simulated provider timeout on scene ${req.sceneNo}`)
            : PermanentError(`Simulated content-policy rejection on scene ${req.sceneNo}`));
        }
        return { data: simulatedOutput(req, def.label), units: USAGE[req.node] ?? { calls: 1 }, simulated: true };
      }
    }
  }

  /** The signed-in `claude` CLI: JSON answers for text and Motion; an SVG drawing rendered to PNG for pictures. */
  private async claudeCodeInvoke(ws: string, def: ProviderDef, request: CallRequest, signal: AbortSignal): Promise<{ data: unknown; units: Record<string, number>; simulated: boolean }> {
    const model = (await this.routes.all(ws)).claudeCode ?? 'sonnet';
    if (request.kind === 'text') {
      const r = await askClaudeCode({ system: request.system, user: request.user, model, maxOutTokens: request.maxOutTokens, json: true }, signal);
      return { data: r.text, units: r.units, simulated: false };
    }
    if (request.kind === 'image') {
      // A reference drawn by Claude Code carries its SVG: the scene copies that exact character. Other pictures are ignored.
      const reference = request.reference ? svgFromPng(request.reference) : null;
      const r = await askClaudeCode({ system: DRAW_SYSTEM, user: drawUser({ prompt: request.prompt, width: request.width, height: request.height, palette: request.palette, reference }), model, maxOutTokens: 20_000, json: false }, signal);
      const raw = extractSvg(r.text);
      if (!raw) throw BadOutputError('Claude Code did not answer with an SVG drawing.');
      const svg = prepareSvg(raw, request.width, request.height);
      const png = await this.render.svgImage(svg, request.width, request.height, signal);
      return { data: pngWithSvg(png, svg), units: { ...r.units, images: 1 }, simulated: false };
    }
    throw PermanentError(`${def.label} cannot answer ${request.kind} requests.`);
  }

  /** Steps that use no AI provider (start, QC checks, gates, publish/analytics stand-ins until their phases). */
  private async internal(req: NodeRequest, signal: AbortSignal): Promise<NodeResult> {
    const t0 = Date.now();
    await sleep(Math.round(BASE_SECONDS[req.node] * 1000 * config.FAKE_SPEED), signal);
    return { data: simulatedOutput(req, 'internal'), providerId: 'internal', model: `internal-${req.node}`, costUsd: 0, latencyMs: Date.now() - t0, units: { calls: 1 }, holdId: null, notes: [], simulated: true };
  }

  /**
   * TC-AI-03: the worker gates a step or task at no_provider when its retries ran out with every allowed provider
   * failing. That waits for a person just like "no provider available", so it alerts the same way (same dedupe key:
   * one alert per step, task and hour, whichever path got there first).
   */
  async noProviderAlert(ws: string, ids: { runId: string; stepId: string; taskId: string | null; projectId?: string }, message: string) {
    await this.alert(ws, 'ai.no_provider', `Waiting for an AI provider: ${message}`.slice(0, 1000), `noprov:${ids.stepId}:${ids.taskId ?? '-'}:${Math.floor(Date.now() / 3_600_000)}`, { runId: ids.runId, stepId: ids.stepId });
  }

  private async alert(ws: string, kind: string, message: string, dedupeKey: string, payload: Record<string, unknown>) {
    try {
      const r = await this.prisma.alert.createMany({ data: [{ workspaceId: ws, kind, message, dedupeKey, payload: payload as object }], skipDuplicates: true });
      // The bell and toasts listen for alert.raised (docs/35 G20), same shape as AlertsService.raise.
      if (r.count) this.realtime.workspace(ws, { type: 'alert.raised', payload: { alertId: dedupeKey, kind: kind === 'ai.circuit_open' ? 'provider_circuit_open' : 'run_failed', severity: 'medium', title: kind === 'ai.circuit_open' ? 'Provider circuit open' : 'Waiting for an AI provider', at: new Date().toISOString() } });
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'alert write failed');
    }
  }

  // ───────────────────────── estimates ─────────────────────────

  /**
   * Expected cost of a run: the first provider each capability would use, ignoring transient health (docs/35 G22).
   * `shape` sizes the visual steps: the video's storyboard scenes (each in its own mode, with its own length), or a
   * scene count from the video length when there is no storyboard yet (the same rule the story step uses).
   */
  async estimate(ws: string, nodes: NodeId[], projectId?: string, videoMode?: VideoMode, shape?: EstimateShape) {
    const { routes } = await this.routes.all(ws);
    const overrides = await this.overrides.all(ws);
    const project = projectId ? await this.prisma.project.findFirst({ where: { id: projectId, workspaceId: ws }, select: { noFreeTiers: true, videoMode: true, motionWriter: true, targetSeconds: true } }) : null;
    const mode = videoMode ?? project?.videoMode as VideoMode | undefined ?? (await this.prisma.workspace.findUniqueOrThrow({ where: { id: ws }, select: { defaultVideoMode: true } })).defaultVideoMode as VideoMode;
    const seconds = shape?.targetSeconds ?? project?.targetSeconds ?? 60;
    const scenes = estimateScenes(mode, seconds, shape?.scenes);
    const totalSeconds = scenes.reduce((n, s) => n + s.seconds, 0);
    let total = 0;
    // A line with providerId null means the step cannot run right now; `reason` says why (shown in the mode picker
    // instead of a misleading $0.00).
    const lines: { node: NodeId; providerId: string | null; costUsd: number; reason?: string; scenes?: number }[] = [];
    const pick = async (cap: Capability) => {
      const route = routes.find((r) => r.capability === cap)!;
      const skipped: string[] = [];
      const prefer = cap === 'motion_html' ? project?.motionWriter : null;
      const order = claudeCodeFirst(cap, prefer ? [prefer, ...route.order.filter((id) => id !== prefer)] : route.order);
      for (const id of order) {
        const catalogDef = providerDef(id);
        const def = catalogDef && catalogDef.capabilities.includes(cap) ? OverridesService.apply(catalogDef, overrides.get(id)) : undefined;
        if (!def) continue;
        if (!tierAllowed(def.tier, route.mode)) { skipped.push(`${def.label}: tier not allowed by the route`); continue; }
        if (project?.noFreeTiers && def.tier === 'cloud_free') { skipped.push(`${def.label}: free tiers are off for this project`); continue; }
        const av = await this.availability(ws, def, undefined, 'none');
        if (av.ok) return { def, skipped };
        skipped.push(`${def.label}: ${av.reason ?? av.status}`);
      }
      return { def: undefined, skipped };
    };
    // One priced line per capability a step uses. Visual steps depend on each scene's mode (FR-VID-04): Cheap = image +
    // local Ken Burns, Motion = HTML writer (no image), Premium = image + AI video. A library asset needs no picture.
    const jobs: { node: NodeId; cap: Capability; units: Record<string, number>; count: number; scenes?: number }[] = [];
    for (const node of nodes) {
      const cap = NODE_CAPABILITY[node];
      if (node === 'image') {
        const n = scenes.filter((s) => s.mode !== 'motion' && !s.asset).length;
        if (cap && n) jobs.push({ node, cap, units: USAGE.image ?? { images: 1 }, count: n, scenes: n });
      } else if (node === 'video') {
        const premium = scenes.filter((s) => s.mode === 'premium');
        const motion = scenes.filter((s) => s.mode === 'motion').length;
        if (cap && premium.length) jobs.push({ node, cap, units: { seconds: premium.reduce((x, s) => x + s.seconds, 0) }, count: 1, scenes: premium.length });
        if (motion) jobs.push({ node, cap: 'motion_html', units: { tokensIn: 3000, tokensOut: 6000 }, count: motion, scenes: motion });
      } else if (cap) {
        // Length-dependent steps scale from the 60 s baseline in USAGE (voice characters, caption minutes).
        const base = USAGE[node] ?? {};
        const units = node === 'voice' || node === 'edit' ? Object.fromEntries(Object.entries(base).map(([k, v]) => [k, (v * totalSeconds) / 60])) : base;
        jobs.push({ node, cap, units, count: 1 });
      }
    }
    for (const j of jobs) {
      const { def, skipped } = await pick(j.cap);
      const cost = def ? costOf(def.price, j.units) * j.count : 0;
      total += cost;
      const many = j.scenes ? { scenes: j.scenes } : {};
      lines.push(def
        ? { node: j.node, providerId: def.id, costUsd: round6(cost), ...many }
        : { node: j.node, providerId: null, costUsd: 0, reason: skipped.length ? skipped.join('; ') : 'no provider supports this step', ...many });
    }
    return { costUsd: Number(total.toFixed(2)), lines, simulated: aiSimulation, scenes: scenes.length, seconds: Math.round(totalSeconds) };
  }

  // ───────────────────────── views & admin ─────────────────────────

  async providers(ws: string): Promise<AiProviderView[]> {
    const [keys, faults, used, overrides] = await Promise.all([this.keys.all(ws), this.sim.faults(ws, PROVIDERS.map((p) => p.id)), this.quota.usedToday(ws), this.overrides.all(ws)]);
    const tomorrow = new Date(new Date().toISOString().slice(0, 10));
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    return Promise.all(
      PROVIDERS.map(async (catalogDef) => {
        const o = overrides.get(catalogDef.id);
        const def = OverridesService.apply(catalogDef, o);
        const { speed: _speed, ...rest } = def;
        const fault = faults.get(def.id) ?? 'none';
        const stored = keys.get(def.id);
        const key = def.tier === 'local' ? null : stored ?? (aiSimulation ? { configured: true, masked: 'sim-…auto', simulated: true, updatedAt: null, secret: null } : { configured: false, masked: null, simulated: false, updatedAt: null, secret: null });
        const avail = await this.availability(ws, def, key ?? undefined, fault);
        const breaker: BreakerState = def.tier === 'local' ? 'closed' : await this.breaker.state(ws, def.id);
        const q = used.get(def.id) ?? 0;
        let status = avail.status;
        let reason = avail.reason;
        if (avail.ok && breaker === 'open') { status = 'circuit_open'; reason = 'too many recent failures; cooling down'; }
        else if (avail.ok && def.tier !== 'local' && (fault === 'down' || fault === 'auth')) { status = 'down'; reason = fault === 'auth' ? 'key rejected (401)' : 'not responding (503)'; }
        else if (avail.ok && (fault === 'rate_limited' || fault === 'slow')) { status = 'degraded'; reason = fault === 'slow' ? 'slow responses' : 'rate limited (429)'; }
        else if (avail.ok && def.limits.rpd && q >= def.limits.rpd) { status = 'degraded'; reason = 'daily free quota used'; }
        if (aiSimulation && fault !== 'none' && reason) reason += ' · simulated';
        return {
          ...rest,
          key: key ? { configured: key.configured, masked: key.masked, simulated: key.simulated, updatedAt: key.updatedAt ? key.updatedAt.toISOString() : null } : null,
          health: { status, reason, latencyMs: await this.breaker.lastLatency(ws, def.id), checkedAt: new Date().toISOString() },
          breaker,
          quota: { used: q, limit: def.limits.rpd ?? null, resetAt: tomorrow.toISOString() },
          simFault: fault,
          catalog: { price: catalogDef.price, limits: catalogDef.limits },
          override: o ? { price: o.price, rpd: o.rpd, hasRpd: o.hasRpd, updatedAt: o.updatedAt.toISOString() } : null,
        };
      }),
    );
  }

  /** "Test key": a cheap authenticated call. Never returns the key. */
  async testKey(ws: string, id: string): Promise<KeyTestResult> {
    const def = providerDef(id)!;
    const t0 = Date.now();
    if (def.tier === 'local') {
      const a = await this.availability(ws, def);
      return { ok: a.ok, latencyMs: Date.now() - t0, simulated: aiSimulation, ...(a.ok ? {} : { errorClass: 'ResourceError', message: a.reason ?? undefined }) };
    }
    const key = await this.keys.state(ws, id);
    if (!key.configured) return { ok: false, latencyMs: 0, errorClass: 'AuthError', message: 'No key is stored for this provider.', simulated: aiSimulation };
    const done = (r: Omit<KeyTestResult, 'latencyMs' | 'simulated'>) => {
      const latencyMs = Date.now() - t0;
      void this.breaker.setLatency(ws, id, latencyMs);
      return { ...r, latencyMs, simulated: aiSimulation };
    };
    if (!aiSimulation && !key.simulated) {
      const live = LIVE_ADAPTERS[id];
      if (!live) return done({ ok: false, errorClass: 'PermanentError', message: 'The key is stored. The live adapter for this provider is not built yet, so it cannot be tested.' });
      try { await live.test(key.secret!, AbortSignal.timeout(15_000)); return done({ ok: true }); }
      catch (e) { const err = e instanceof StepError ? e : TransientError((e as Error).message); return done({ ok: false, errorClass: err.errorClass, message: err.message }); }
    }
    await new Promise((r) => setTimeout(r, Math.round(150 + 250 * def.speed)));
    const fault = await this.sim.fault(ws, id);
    if (fault === 'auth' || /invalid|bad|wrong/i.test(key.secret ?? '')) return done({ ok: false, errorClass: 'AuthError', message: 'The provider rejected this key (401).' });
    if (fault === 'down') return done({ ok: false, errorClass: 'TransientError', message: 'The provider is not responding (503). Try again later.' });
    if (fault === 'rate_limited') return done({ ok: false, errorClass: 'QuotaError', message: 'Rate limited (429). The key works, but the quota is used up for now.' });
    return done({ ok: true });
  }
}
