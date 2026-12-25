// AI gateway contracts (docs/07 §7, docs/10). Shared by the backend router and the AI Model Settings page.
// Prices and limits are data: they live in this catalog (seeded into provider_configs), never in adapter code.
import { z } from 'zod';
import type { NodeId } from './pipeline';

export const CAPABILITIES = ['text', 'image', 'speech', 'transcribe', 'video', 'motion_html', 'stock'] as const;
export type Capability = (typeof CAPABILITIES)[number];
export const CAPABILITY_LABEL: Record<Capability, string> = {
  text: 'Text (niche, research, script, storyboard)', image: 'Images', speech: 'Voice-over', transcribe: 'Captions and word timings',
  video: 'Scene video', motion_html: 'Motion HTML writer', stock: 'Stock footage (Cheap mode)',
};

export const TIERS = ['local', 'cloud_free', 'cloud_paid'] as const;
export type Tier = (typeof TIERS)[number];
/** A capability's mode is the most expensive tier it may use: local ⊂ cloud_free ⊂ cloud_paid. */
export const MODES = TIERS;
export type Mode = Tier;
export const tierAllowed = (tier: Tier, mode: Mode) => TIERS.indexOf(tier) <= TIERS.indexOf(mode);

export const PRESETS = ['all_local', 'hybrid', 'all_cloud'] as const;
export type Preset = (typeof PRESETS)[number];

/** Price per unit in USD. Text is per million tokens; the rest per unit named. 0 = local or free tier. */
export type Price =
  | { kind: 'free' }
  | { kind: 'tokens'; inPerM: number; outPerM: number }
  | { kind: 'per_image'; usd: number }
  | { kind: 'per_1k_chars'; usd: number }
  | { kind: 'per_second'; usd: number }
  | { kind: 'per_minute'; usd: number };

export interface ProviderDef {
  id: string;
  label: string;
  vendor: string;
  model: string;
  capabilities: Capability[];
  tier: Tier;
  licence: { name: string; commercial: boolean };
  price: Price;
  /** Free-tier daily request cap (resets 00:00 UTC). */
  limits: { rpd?: number };
  /** Local engines that need an NVIDIA GPU (S1: this laptop has none). */
  needsGpu?: boolean;
  /** Relative speed for the simulator (1 = the node's base duration). */
  speed: number;
  /** Key format hint shown in the UI; cloud providers only. */
  keyHint?: string;
  /** FR-SCR-02: languages it can voice/align; absent = every script language. The router skips it for others. */
  languages?: readonly string[];
  /** docs/27: reads images in a text call (style references). The router skips the others for image-bearing calls. */
  vision?: boolean;
  /** docs/29 §5.3: what an operation accepts beyond its capability. references = character/style images it can condition on. */
  features?: ProviderFeatures;
  /**
   * docs/34: providers that share one vendor account share one key (every fal.ai model uses the same fal key). A
   * workspace stores the key once, on any provider of the group, and the others use it.
   */
  keyGroup?: string;
}

/** docs/29 §5.3 + docs/34 §3: what a provider's operation accepts, matched by the router (`fit`). */
export interface ProviderFeatures {
  /** Character/style reference images it can condition on. */
  references?: number;
  /** Image: accepts a style LoRA. */
  lora?: boolean;
  /** Video: animates a still (image-to-video). Every video provider in the catalog is image-to-video today. */
  i2v?: boolean;
  /** Video: the longest clip it makes in one call, in seconds (longer scenes are slowed/held by conformClip). */
  maxClipSec?: number;
  /** Video: can generate a soundtrack with the clip (off by default; the edit step owns the audio). */
  audio?: boolean;
  /** docs/34 §2: the price band a video model sits in (budget, mid, top). */
  band?: VideoBand;
}
export const VIDEO_BANDS = ['budget', 'mid', 'top'] as const;
export type VideoBand = (typeof VIDEO_BANDS)[number];

// docs/10 §2. Claude model ids per docs/10 §6. Verify prices against each vendor before go-live.
export const PROVIDERS: ProviderDef[] = [
  // text + motion writer
  { id: 'ollama-qwen', label: 'Ollama · Qwen 3 8B', vendor: 'Ollama (local)', model: 'qwen3:8b', capabilities: ['text', 'motion_html'], tier: 'local', licence: { name: 'Apache 2.0', commercial: true }, price: { kind: 'free' }, limits: {}, needsGpu: true, speed: 1.6 },
  { id: 'gemini-flash', label: 'Gemini Flash', vendor: 'Google AI Studio', model: 'gemini-flash-latest', capabilities: ['text', 'motion_html'], tier: 'cloud_free', licence: { name: 'Google API terms', commercial: true }, price: { kind: 'free' }, limits: { rpd: 1500 }, speed: 0.8, keyHint: 'AIza…', vision: true },
  { id: 'groq-llama', label: 'Groq · Llama 3.3 70B', vendor: 'Groq', model: 'llama-3.3-70b-versatile', capabilities: ['text'], tier: 'cloud_free', licence: { name: 'Llama 3.3 licence', commercial: true }, price: { kind: 'free' }, limits: { rpd: 1000 }, speed: 0.4, keyHint: 'gsk_…' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', vendor: 'Anthropic', model: 'claude-haiku-5-5', capabilities: ['text', 'motion_html'], tier: 'cloud_paid', licence: { name: 'Anthropic commercial terms', commercial: true }, price: { kind: 'tokens', inPerM: 0.1, outPerM: 0.5 }, limits: {}, speed: 0.7, keyHint: 'sk-ant-…', vision: true },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', vendor: 'Anthropic', model: 'claude-sonnet-5-5', capabilities: ['text', 'motion_html'], tier: 'cloud_paid', licence: { name: 'Anthropic commercial terms', commercial: true }, price: { kind: 'tokens', inPerM: 2, outPerM: 10 }, limits: {}, speed: 1.1, keyHint: 'sk-ant-…', vision: true },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', vendor: 'Anthropic', model: 'claude-opus-5-5', capabilities: ['motion_html'], tier: 'cloud_paid', licence: { name: 'Anthropic commercial terms', commercial: true }, price: { kind: 'tokens', inPerM: 4, outPerM: 20 }, limits: {}, speed: 1.4, keyHint: 'sk-ant-…' },
  // Claude Code on this laptop: the signed-in `claude` CLI, billed to the person's own subscription (no API key).
  // Only used when the workspace turns it on (AI models → Claude Code); never in production.
  { id: 'claude-code', label: 'Claude Code · this laptop', vendor: 'Your Claude Code subscription', model: 'sonnet', capabilities: ['text', 'motion_html'], tier: 'local', licence: { name: 'Anthropic terms (your subscription)', commercial: true }, price: { kind: 'free' }, limits: {}, speed: 1.2 },
  // images
  { id: 'comfyui-flux', label: 'ComfyUI · FLUX.1-schnell', vendor: 'ComfyUI (local)', model: 'flux1-schnell', capabilities: ['image'], tier: 'local', licence: { name: 'Apache 2.0', commercial: true }, price: { kind: 'free' }, limits: {}, needsGpu: true, speed: 2 },
  { id: 'cloudflare-flux', label: 'Cloudflare Workers AI · FLUX schnell', vendor: 'Cloudflare', model: '@cf/black-forest-labs/flux-1-schnell', capabilities: ['image'], tier: 'cloud_free', licence: { name: 'Apache 2.0 (model)', commercial: true }, price: { kind: 'free' }, limits: { rpd: 230 }, speed: 1, keyHint: '<account id>:<API token>' },
  { id: 'claude-code-draw', label: 'Claude Code · drawings', vendor: 'Your Claude Code subscription', model: 'sonnet', capabilities: ['image'], tier: 'local', licence: { name: 'Anthropic terms (your subscription)', commercial: true }, price: { kind: 'free' }, limits: {}, speed: 1.5, features: { references: 1 } },
  { id: 'fal-flux', label: 'fal · FLUX schnell', vendor: 'fal.ai', model: 'fal-ai/flux/schnell', capabilities: ['image'], tier: 'cloud_paid', licence: { name: 'Apache 2.0 (model)', commercial: true }, price: { kind: 'per_image', usd: 0.003 }, limits: {}, speed: 0.6, keyHint: 'fal key', keyGroup: 'fal' },
  // docs/34 §2: style keyframes. Kontext takes a reference image (character / style lock) — closes docs/29 V4.
  // fal bills Kontext LoRA per megapixel rounded up ($0.035/MP): a 1080×1920 or 1024² still is 2 MP = $0.07.
  // Endpoint ids and prices are third-party readings (Sep–Nov 2026): confirm on fal.ai in Phase 0 (docs/34 §6d).
  { id: 'fal-flux-kontext-pro', label: 'fal · FLUX Kontext Pro', vendor: 'fal.ai', model: 'fal-ai/flux-pro/kontext', capabilities: ['image'], tier: 'cloud_paid', licence: { name: 'BFL API terms (via fal)', commercial: true }, price: { kind: 'per_image', usd: 0.04 }, limits: {}, speed: 0.8, keyHint: 'fal key', keyGroup: 'fal', features: { references: 1 } },
  { id: 'fal-flux-kontext-lora', label: 'fal · FLUX Kontext + style LoRA', vendor: 'fal.ai', model: 'fal-ai/flux-kontext-lora', capabilities: ['image'], tier: 'cloud_paid', licence: { name: 'BFL API terms (via fal)', commercial: true }, price: { kind: 'per_image', usd: 0.07 }, limits: {}, speed: 0.9, keyHint: 'fal key', keyGroup: 'fal', features: { references: 1, lora: true } },
  // voice
  { id: 'kokoro', label: 'Kokoro-82M', vendor: 'Kokoro (local, CPU)', model: 'kokoro-82m', capabilities: ['speech'], tier: 'local', licence: { name: 'Apache 2.0', commercial: true }, price: { kind: 'free' }, limits: {}, speed: 1.5, languages: ['en', 'hi'] },
  { id: 'gemini-tts', label: 'Gemini TTS', vendor: 'Google AI Studio', model: 'gemini-tts', capabilities: ['speech'], tier: 'cloud_free', licence: { name: 'Google API terms', commercial: true }, price: { kind: 'free' }, limits: { rpd: 100 }, speed: 0.8, keyHint: 'AIza…' },
  { id: 'google-tts', label: 'Google Cloud TTS', vendor: 'Google Cloud', model: 'standard', capabilities: ['speech'], tier: 'cloud_paid', licence: { name: 'Google Cloud terms', commercial: true }, price: { kind: 'per_1k_chars', usd: 0.004 }, limits: {}, speed: 0.6, keyHint: 'service-account key' },
  { id: 'elevenlabs', label: 'ElevenLabs multilingual v2', vendor: 'ElevenLabs', model: 'eleven_multilingual_v2', capabilities: ['speech'], tier: 'cloud_paid', licence: { name: 'ElevenLabs commercial plan', commercial: true }, price: { kind: 'per_1k_chars', usd: 0.15 }, limits: {}, speed: 0.9, keyHint: 'sk_…' },
  // captions
  { id: 'whisper-cpp', label: 'whisper.cpp', vendor: 'whisper.cpp (local, CPU)', model: 'small.en', capabilities: ['transcribe'], tier: 'local', licence: { name: 'MIT', commercial: true }, price: { kind: 'free' }, limits: {}, speed: 1.2 },
  { id: 'groq-whisper', label: 'Groq Whisper', vendor: 'Groq', model: 'whisper-large-v3-turbo', capabilities: ['transcribe'], tier: 'cloud_free', licence: { name: 'MIT (model)', commercial: true }, price: { kind: 'free' }, limits: { rpd: 2000 }, speed: 0.3, keyHint: 'gsk_…' },
  // scene video
  { id: 'comfyui-wan', label: 'ComfyUI · Wan 2.x 1.3B', vendor: 'ComfyUI (local)', model: 'wan2.1-t2v-1.3b', capabilities: ['video'], tier: 'local', licence: { name: 'Apache 2.0', commercial: true }, price: { kind: 'free' }, limits: {}, needsGpu: true, speed: 4 },
  { id: 'replicate-wan', label: 'Replicate · Wan 2.x', vendor: 'Replicate', model: 'wan-video/wan-2.1-i2v-480p', capabilities: ['video'], tier: 'cloud_paid', licence: { name: 'Apache 2.0 (model)', commercial: true }, price: { kind: 'per_second', usd: 0.05 }, limits: {}, speed: 1, keyHint: 'r8_…', features: { i2v: true, maxClipSec: 5, band: 'budget' } },
  // docs/34 §2: style video models on fal.ai, by price band. Image-to-video only (keyframe-first keeps every scene on style).
  // Per-second prices without audio; fal bills the clip length it makes, so units = the clip seconds chosen (fal.ts).
  { id: 'fal-veo-lite', label: 'fal · Veo 3.1 Lite', vendor: 'fal.ai', model: 'fal-ai/veo3.1/lite/image-to-video', capabilities: ['video'], tier: 'cloud_paid', licence: { name: 'Google API terms (via fal)', commercial: true }, price: { kind: 'per_second', usd: 0.03 }, limits: {}, speed: 0.8, keyHint: 'fal key', keyGroup: 'fal', features: { i2v: true, maxClipSec: 8, audio: true, band: 'budget' } },
  { id: 'fal-wan', label: 'fal · Wan i2v', vendor: 'fal.ai', model: 'fal-ai/wan/v2.6/image-to-video', capabilities: ['video'], tier: 'cloud_paid', licence: { name: 'Apache 2.0 (model)', commercial: true }, price: { kind: 'per_second', usd: 0.1 }, limits: {}, speed: 1, keyHint: 'fal key', keyGroup: 'fal', features: { i2v: true, maxClipSec: 10, band: 'budget' } },
  { id: 'fal-kling-std', label: 'fal · Kling 3 Standard', vendor: 'fal.ai', model: 'fal-ai/kling-video/v3/standard/image-to-video', capabilities: ['video'], tier: 'cloud_paid', licence: { name: 'Kling API terms (via fal)', commercial: true }, price: { kind: 'per_second', usd: 0.084 }, limits: {}, speed: 1.2, keyHint: 'fal key', keyGroup: 'fal', features: { i2v: true, maxClipSec: 10, band: 'mid' } },
  { id: 'fal-hailuo', label: 'fal · Hailuo 02 Pro', vendor: 'fal.ai', model: 'fal-ai/minimax/hailuo-02/pro/image-to-video', capabilities: ['video'], tier: 'cloud_paid', licence: { name: 'MiniMax API terms (via fal)', commercial: true }, price: { kind: 'per_second', usd: 0.08 }, limits: {}, speed: 1.2, keyHint: 'fal key', keyGroup: 'fal', features: { i2v: true, maxClipSec: 10, band: 'mid' } },
  { id: 'fal-veo-fast', label: 'fal · Veo 3.1 Fast', vendor: 'fal.ai', model: 'fal-ai/veo3.1/fast/image-to-video', capabilities: ['video'], tier: 'cloud_paid', licence: { name: 'Google API terms (via fal)', commercial: true }, price: { kind: 'per_second', usd: 0.1 }, limits: {}, speed: 1, keyHint: 'fal key', keyGroup: 'fal', features: { i2v: true, maxClipSec: 8, audio: true, band: 'mid' } },
  { id: 'fal-kling-pro', label: 'fal · Kling 3 Pro', vendor: 'fal.ai', model: 'fal-ai/kling-video/v3/pro/image-to-video', capabilities: ['video'], tier: 'cloud_paid', licence: { name: 'Kling API terms (via fal)', commercial: true }, price: { kind: 'per_second', usd: 0.112 }, limits: {}, speed: 1.4, keyHint: 'fal key', keyGroup: 'fal', features: { i2v: true, maxClipSec: 10, band: 'mid' } },
  { id: 'fal-veo', label: 'fal · Veo 3.1', vendor: 'fal.ai', model: 'fal-ai/veo3.1/image-to-video', capabilities: ['video'], tier: 'cloud_paid', licence: { name: 'Google API terms (via fal)', commercial: true }, price: { kind: 'per_second', usd: 0.2 }, limits: {}, speed: 1.6, keyHint: 'fal key', keyGroup: 'fal', features: { i2v: true, maxClipSec: 8, audio: true, band: 'top' } },
  { id: 'fal-seedance', label: 'fal · Seedance 2.0', vendor: 'fal.ai', model: 'fal-ai/bytedance/seedance/v2/image-to-video', capabilities: ['video'], tier: 'cloud_paid', licence: { name: 'ByteDance API terms (via fal)', commercial: true }, price: { kind: 'per_second', usd: 0.3 }, limits: {}, speed: 1.6, keyHint: 'fal key', keyGroup: 'fal', features: { i2v: true, maxClipSec: 10, band: 'top' } },
  { id: 'ltx-fast', label: 'LTX-2.5 Fast', vendor: 'Lightricks', model: 'ltx-2.5-fast-720p', capabilities: ['video'], tier: 'cloud_paid', licence: { name: 'LTX commercial terms', commercial: true }, price: { kind: 'per_second', usd: 0.09 }, limits: {}, speed: 0.7, keyHint: 'ltx key' },
  // stock footage (FR-VID-02, Cheap mode): free libraries; each clip records its source, author and licence
  { id: 'pexels', label: 'Pexels videos', vendor: 'Pexels', model: 'videos/search', capabilities: ['stock'], tier: 'cloud_free', licence: { name: 'Pexels License', commercial: true }, price: { kind: 'free' }, limits: { rpd: 600 }, speed: 0.4, keyHint: 'Pexels API key' },
  { id: 'pixabay', label: 'Pixabay videos', vendor: 'Pixabay', model: 'api/videos', capabilities: ['stock'], tier: 'cloud_free', licence: { name: 'Pixabay Content License', commercial: true }, price: { kind: 'free' }, limits: { rpd: 5000 }, speed: 0.4, keyHint: 'Pixabay API key' },
];
export const providerDef = (id: string) => PROVIDERS.find((p) => p.id === id);
/** docs/34: the providers that share `id`'s key (itself included). */
export const keySiblings = (id: string) => { const g = providerDef(id)?.keyGroup; return g ? PROVIDERS.filter((p) => p.keyGroup === g).map((p) => p.id) : [id]; };

// ───────────────────────── Claude Code on this laptop ─────────────────────────

/** The providers the Claude Code switch turns on, and the capability each one goes first for. */
export const CLAUDE_CODE_PROVIDERS: Partial<Record<Capability, string>> = { text: 'claude-code', motion_html: 'claude-code', image: 'claude-code-draw' };
export const CLAUDE_CODE_IDS: readonly string[] = ['claude-code', 'claude-code-draw'];
export const isClaudeCode = (id: string) => CLAUDE_CODE_IDS.includes(id);
export const CLAUDE_CODE_MODELS = ['sonnet', 'haiku', 'opus'] as const;
export type ClaudeCodeModel = (typeof CLAUDE_CODE_MODELS)[number];
export const CLAUDE_CODE_MODEL_LABEL: Record<ClaudeCodeModel, string> = {
  sonnet: 'Sonnet (best balance)', haiku: 'Haiku (fastest, uses the least of your limit)', opus: 'Opus (best drawings, slowest)',
};

/** A route order with the Claude Code provider first when the switch is on; never in it when off (the switch owns it). */
export function withClaudeCode(capability: Capability, order: readonly string[], on: boolean): string[] {
  const rest = order.filter((id) => !isClaudeCode(id));
  const id = CLAUDE_CODE_PROVIDERS[capability];
  return on && id ? [id, ...rest] : rest;
}

export interface ClaudeCodeView {
  /** null = off; otherwise the model it uses. */
  model: ClaudeCodeModel | null;
  /** The CLI was found and answers on this machine. */
  installed: boolean;
  version: string | null;
  /** Why it cannot be turned on here (production, not installed); null = it can. */
  blocked: string | null;
}
export const PutClaudeCodeBody = z.object({ model: z.enum(CLAUDE_CODE_MODELS).nullable() }).strict();

/**
 * The main capability each pipeline node uses. null = internal work (no AI provider). The Voice step also makes a
 * `transcribe` call (word timings for captions). Phase 5 splits video by video mode.
 */
export const NODE_CAPABILITY: Record<NodeId, Capability | null> = {
  start: null, niche: 'text', research: 'text', script: 'text', story: 'text', voice: 'speech', image: 'image',
  video: 'video', edit: null, qc: null, approval: null, publish: null, analytics: null,
};

/** docs/10 §3: ordered fallback list and mode per capability, for each preset. */
export const PRESET_ROUTES: Record<Preset, Record<Capability, { mode: Mode; order: string[] }>> = {
  all_local: {
    text: { mode: 'local', order: ['ollama-qwen'] }, image: { mode: 'local', order: ['comfyui-flux'] }, speech: { mode: 'local', order: ['kokoro'] },
    transcribe: { mode: 'local', order: ['whisper-cpp'] }, video: { mode: 'local', order: ['comfyui-wan'] }, motion_html: { mode: 'local', order: ['ollama-qwen'] },
    stock: { mode: 'local', order: [] }, // stock libraries are online; All Local never calls them (Cheap mode uses Ken Burns)
  },
  hybrid: {
    text: { mode: 'cloud_paid', order: ['gemini-flash', 'groq-llama', 'claude-haiku-5-5'] }, image: { mode: 'cloud_free', order: ['comfyui-flux', 'cloudflare-flux'] },
    speech: { mode: 'cloud_free', order: ['kokoro', 'gemini-tts'] }, transcribe: { mode: 'local', order: ['whisper-cpp'] },
    video: { mode: 'cloud_paid', order: ['replicate-wan'] }, motion_html: { mode: 'cloud_paid', order: ['claude-sonnet-5-5'] },
    stock: { mode: 'cloud_free', order: ['pexels', 'pixabay'] },
  },
  all_cloud: {
    text: { mode: 'cloud_paid', order: ['gemini-flash', 'claude-haiku-5-5'] }, image: { mode: 'cloud_paid', order: ['cloudflare-flux', 'fal-flux'] },
    speech: { mode: 'cloud_paid', order: ['gemini-tts', 'google-tts'] }, transcribe: { mode: 'cloud_free', order: ['groq-whisper'] },
    video: { mode: 'cloud_paid', order: ['replicate-wan'] }, motion_html: { mode: 'cloud_paid', order: ['claude-sonnet-5-5'] },
    stock: { mode: 'cloud_free', order: ['pexels', 'pixabay'] },
  },
};

/** Default budgets (docs/10 §4). */
export const BUDGET_DEFAULTS = { workspaceMonthlyCap: 60, runCap: 6 };

// ───────────────────────── API views ─────────────────────────

export const HEALTH_STATUSES = ['up', 'degraded', 'down', 'unavailable', 'circuit_open', 'not_configured'] as const;
export type HealthStatus = (typeof HEALTH_STATUSES)[number];
export const SIM_FAULTS = ['none', 'down', 'rate_limited', 'auth', 'slow'] as const;
export type SimFault = (typeof SIM_FAULTS)[number];

export interface AiProviderView extends Omit<ProviderDef, 'speed'> {
  /** null for local engines (no key). The key value itself is never returned. */
  key: { configured: boolean; masked: string | null; simulated: boolean; updatedAt: string | null } | null;
  health: { status: HealthStatus; reason: string | null; latencyMs: number | null; checkedAt: string };
  breaker: 'closed' | 'open' | 'half_open';
  quota: { used: number; limit: number | null; resetAt: string };
  /** Simulation lab fault currently injected (simulation mode only). */
  simFault: SimFault;
  /** `price` and `limits` above are the EFFECTIVE values; these are the code catalog's, for "reset" (FR-AI-07). */
  catalog: { price: Price; limits: { rpd?: number } };
  /** The workspace's own values, when an admin changed them. */
  override: { price: Price | null; rpd: number | null; hasRpd: boolean; updatedAt: string } | null;
}
export interface AiRouteView { capability: Capability; mode: Mode; order: string[]; customized: boolean }
export interface AiRoutesView { preset: Preset; simulation: boolean; machine: { gpu: boolean }; routes: AiRouteView[]; claudeCode: ClaudeCodeView }
export interface AlertView { id: string; kind: string; message: string; at: string }
export interface BudgetsView {
  month: string;
  workspace: { cap: number; spent: number; held: number };
  runCap: number;
  clients: { clientId: string; name: string; cap: number | null; spent: number }[];
  alerts: AlertView[];
}
export interface UsageRow { key: string; label: string; calls: number; cost: number }
export interface UsageView { month: string; groupBy: 'day' | 'provider' | 'client' | 'capability'; rows: UsageRow[]; total: { calls: number; cost: number } }
export interface KeyTestResult { ok: boolean; latencyMs: number; errorClass?: string; message?: string; simulated: boolean }

// ───────────────────────── request bodies ─────────────────────────

export const SetKeyBody = z.object({ key: z.string().trim().min(8).max(500) }).strict();
const providerId = z.string().refine((id) => !!providerDef(id), 'Unknown provider');
export const PutRoutesBody = z.union([
  z.object({ preset: z.enum(PRESETS) }).strict(),
  z.object({ routes: z.array(z.object({ capability: z.enum(CAPABILITIES), mode: z.enum(MODES), order: z.array(providerId).max(8) }).strict()).min(1).max(CAPABILITIES.length) }).strict(),
]);
const money = z.number().min(0).max(1_000_000);
export const PutBudgetsBody = z
  .object({
    workspaceMonthlyCap: money.optional(),
    runCap: money.optional(),
    clientCaps: z.array(z.object({ clientId: z.string().uuid(), cap: money.nullable() }).strict()).max(500).optional(),
  })
  .strict();
export const SimFaultBody = z.object({ fault: z.enum(SIM_FAULTS) }).strict();

const usd = z.number().min(0).max(10_000);
export const PriceSchema: z.ZodType<Price> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('free') }).strict(),
  z.object({ kind: z.literal('tokens'), inPerM: usd, outPerM: usd }).strict(),
  z.object({ kind: z.literal('per_image'), usd }).strict(),
  z.object({ kind: z.literal('per_1k_chars'), usd }).strict(),
  z.object({ kind: z.literal('per_second'), usd }).strict(),
  z.object({ kind: z.literal('per_minute'), usd }).strict(),
]);
/**
 * FR-AI-07: an admin's own price and/or daily request limit for a provider. The price must keep the catalog's kind
 * (usage units don't change), except that any provider can be made free. `rpd: null` = no daily cap.
 */
export const PutProviderOverrideBody = z
  .object({ price: PriceSchema.optional(), rpd: z.number().int().min(0).max(10_000_000).nullable().optional() })
  .strict()
  .refine((b) => b.price !== undefined || b.rpd !== undefined, 'Give a price, a daily limit or both');
export const UsageQuery = z.object({ groupBy: z.enum(['day', 'provider', 'client', 'capability']).default('provider'), month: z.string().regex(/^\d{4}-\d{2}$/).optional() });

/** Masks a key for display: first 4 + last 4 characters only. */
export const maskKey = (k: string) => (k.length <= 12 ? `${k.slice(0, 2)}…${k.slice(-2)}` : `${k.slice(0, 4)}…${k.slice(-4)}`);
