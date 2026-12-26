import type { Prisma } from '@prisma/client';
import type { Capability, GateReason, NodeId, ScriptLanguage } from '@cf/shared';

export interface SimulateOptions {
  failScene?: { node: 'image' | 'video'; sceneNo: number; kind: 'permanent' | 'transient'; times: number };
  hangNode?: string;
  badOutput?: string;
  motionFault?: 'network' | 'no_cf' | 'loop' | 'blank';
  motionFaultTwice?: boolean;
  qcFault?: 'black' | 'silence';
  sceneQcFail?: number[];
  sceneQcFailTimes?: number;
  sceneQcOffStyle?: number[];
  fakeMedia?: boolean;
}

export interface NodeRequest {
  node: NodeId;
  runId: string;
  stepId: string;
  taskId?: string | null;
  sceneNo?: number;
  attempt: number; // 1-based execution count of this step/task
  regen: number;
  simulate?: SimulateOptions;
  context?: Record<string, unknown>; // e.g. the project's platforms
}

/** One provider call, as billed: becomes one ai_usage row (and settles its budget hold) in the step's transaction. */
export interface UsageCall {
  providerId: string;
  model: string;
  costUsd: number;
  latencyMs: number;
  units: Record<string, number>;
  /** Budget hold to settle in the same transaction that records ai_usage (null for free calls). */
  holdId: string | null;
  /** Fallback notes for the run log, e.g. "used backup provider Groq (Gemini Flash failed: 429)". */
  notes: string[];
  simulated: boolean;
  /** docs/34 §4: a paid style-tier call (Pro / Ultra): charged in credits too, in the transaction that records it. */
  paidStyle?: boolean;
}

export interface NodeResult extends UsageCall {
  data: Record<string, unknown>;
  /** Several provider calls in one step (e.g. voice = TTS + alignment). When set, these are billed instead of the summary. */
  calls?: UsageCall[];
  /** Domain rows to write in the same transaction as the step output (idempotent: keyed by the input hash). */
  persist?: (tx: Prisma.TransactionClient) => Promise<void>;
  /** docs/29 §8.3: stop at this gate after saving the output (the script step when the fact check finds a contradiction). */
  gate?: 'fact_review';
}

/** Who/what a provider call is for (billing, budget scope, run log). */
export interface CallScope {
  /** Pipeline calls carry the run (per-run budget applies). Edits outside a run (scene regenerate, voice preview) pass the project. */
  runId?: string | null;
  stepId?: string | null;
  workspaceId?: string;
  projectId?: string;
  taskId?: string | null;
  node: NodeId;
  sceneNo?: number;
  attempt: number;
  simulate?: SimulateOptions;
  /** Shown in fallback notes, e.g. "Script generation". */
  label?: string;
  /** A provider to try first (FR-MOT-02: the project's Motion HTML writer). The route stays as the fallback. */
  prefer?: string | null;
  /**
   * docs/34 §3: a video style's provider order (resolveStyleRoute). Tried first, in order, before the route. When
   * `paidStyle` is set the user is paying credits for this tier, so these providers may use paid tiers even when the
   * workspace's route mode is free-only; every other rule (key, quota, breaker, budget, fit) still applies.
   */
  preferList?: string[];
  paidStyle?: boolean;
}

/** docs/27: an image sent with a text call (JPEG or PNG bytes). */
export interface TextImage { mime: 'image/jpeg' | 'image/png'; data: Buffer }

export type CallRequest =
  /** A structured-output prompt. `simulate` produces the simulated model's answer (raw JSON text). */
  | { kind: 'text'; promptId: string; promptVersion: string; system: string; user: string; maxOutTokens: number; simulate: () => string;
      /** docs/27: images the model must read (only vision providers are tried). */
      images?: TextImage[] }
  | { kind: 'speech'; text: string; voice: string; speed: number; language: ScriptLanguage }
  | { kind: 'transcribe'; wav: Buffer; text: string; language: ScriptLanguage; durationMs: number }
  /**
   * docs/38 §3.2: free speech recognition (no script) on the `transcribe` route: words with times, for the Clip finder.
   * `simulate` is the transcript a simulated provider returns (the local Whisper engine runs for real when LOCAL_VOICE=real).
   */
  | { kind: 'asr'; wav: Buffer; durationMs: number; language?: ScriptLanguage; simulate: () => AsrOutput }
  /** A still per scene (Cheap and Premium modes). Returns a PNG. */
  | { kind: 'image'; prompt: string; caption: string; palette: { bg: string; fg: string; accent: string }; sceneNo: number; seed: string; width: number; height: number;
      /** FR-SB-03: the storyboard's character reference image, for providers that accept an image input. */
      reference?: Buffer;
      /** docs/34: the style's negative prompt and LoRA (providers that take them; the rest ignore them). */
      negativePrompt?: string; lora?: { url: string; scale: number } }
  /** Image-to-video per scene (Premium mode). Returns an MP4 without audio. */
  | { kind: 'video'; png: Buffer; prompt: string; durationMs: number; seed: string; width: number; height: number; fps: number;
      /** docs/34: style negative prompt. */
      negativePrompt?: string }
  /**
   * FR-VID-02: a stock clip for a Cheap-mode scene. Returns StockClip | null (null = no good match: use Ken Burns).
   * `png` is the scene's still, used only by the simulator to stand in for footage.
   */
  | { kind: 'stock'; query: string; durationMs: number; png: Buffer; orientation?: 'portrait' | 'landscape' | 'square' }
  /** Phase 2/3 stand-in for nodes whose real processors arrive later (image, video). */
  | { kind: 'node'; req: NodeRequest };

/** Recognised words (seconds) and the plain text. */
export interface AsrOutput { words: { w: string; s: number; e: number }[]; text: string }

export interface CallResult<T = unknown> extends UsageCall {
  data: T;
  capability: Capability;
}

/**
 * Marks "every allowed provider was tried and failed". The worker retries it with backoff like any transient error,
 * but when the retries run out the step waits for a provider (no_provider gate) instead of failing (TC-AI-03).
 */
const EXHAUSTED = Symbol('providersExhausted');
export const markExhausted = <E extends Error>(e: E) => Object.assign(e, { [EXHAUSTED]: true });
export const isProvidersExhausted = (e: unknown) => !!e && typeof e === 'object' && EXHAUSTED in e;

/**
 * Thrown when no provider may run this call: the step waits at a gate instead of failing (docs/07 §7.2).
 * `no_provider`: everything allowed is down, out of quota or circuit-open. `budget_reached`: a cap blocks every paid option.
 */
export class GateRequired extends Error {
  /** `result`: what the step already did and paid for (QC's report and its judge call), saved with the gate. */
  constructor(readonly reason: Extract<GateReason, 'no_provider' | 'budget_reached' | 'qc_review'>, message: string, readonly result?: NodeResult) {
    super(message);
    this.name = 'GateRequired';
  }
}

/**
 * docs/29 §7 V8: QC named the scenes whose picture is wrong (garbled text, a different character, unsafe content).
 * The engine regenerates only those scenes and renders again, instead of opening the review gate.
 */
export class RegenerateScenes extends Error {
  /** `result`: the checking step's own calls (billed) and rows (the QC report), written with the regeneration. */
  constructor(readonly scenes: number[], message: string, readonly result?: NodeResult) {
    super(message);
    this.name = 'RegenerateScenes';
  }
}
