import type { AsrOutput, TextImage } from './types';
// Live provider adapters (docs/07 §7.1, docs/10 §8). Used only when AI_SIMULATE=false and a real key is stored.
//
// To take a provider live once its real key is added:
//   1. Implement LiveAdapter for it (Claude: ./claude.ts with the official @anthropic-ai/sdk): honour the AbortSignal,
//      map vendor errors to the pipeline classes (429/5xx → Transient/Quota, 401/403 → AuthError, content refusal →
//      BadOutputError), and return usage units so cost = price × units.
//   2. Register it in LIVE_ADAPTERS. 3. Add contract tests with recorded responses. 4. Set AI_SIMULATE=false.
// Until an adapter exists, a provider with a real key shows "Live adapter not built yet" and the router skips it
// in live mode, so nothing silently falls back to simulated output.
import { claudeAdapter } from './claude';
import { cloudflareImageAdapter } from './cloudflare';
import type { AlignOutput, SynthInput, SynthOutput } from './engines/voice';
import { geminiTextAdapter, geminiTtsAdapter } from './gemini';
import { groqTextAdapter, groqWhisperAdapter } from './groq';
import { falImageAdapter, falVideoAdapter } from './fal';
import { replicateVideoAdapter } from './replicate';
import { pexelsAdapter, pixabayAdapter, type StockClip, type StockInput } from './stock';
import type { NodeRequest } from './types';

type Units = Record<string, number>;

/** A text call as the content steps make it: a versioned system prompt, the user prompt, and an output budget. */
export interface TextInput { promptId: string; system: string; user: string; maxOutTokens: number; /** docs/27: images to read first (vision providers). */ images?: TextImage[] }
/** One still per scene. The adapter returns PNG or JPEG bytes; Ken Burns scales and crops them to the frame. */
export interface ImageInput {
  prompt: string; width: number; height: number; seed: string;
  /** FR-SB-03: a character reference image. Providers with image input use it; text-only ones (FLUX schnell on
   * Cloudflare) rely on the character description, which is always in the prompt too. */
  reference?: Buffer;
  /** docs/34: style negative prompt and LoRA, for providers that take them. */
  negativePrompt?: string;
  lora?: { url: string; scale: number };
}
/** Word timings for a known script (alignment, not recognition: captions keep the script words; spike S6). */
export interface TranscribeInput { wav: Buffer; text: string; language: string; durationMs: number }
/** docs/38 §3.2: free speech recognition (no script): every word with its time, for the Clip finder. */
export interface AsrInput { wav: Buffer; durationMs: number; language?: string }
/** Image-to-video for one scene (Premium). The production step conforms the result to the scene's size and length. */
export interface VideoInput { png: Buffer; prompt: string; durationMs: number; width: number; height: number; fps: number; seed: string; /** docs/34 */ negativePrompt?: string }

export interface LiveAdapter {
  /** Whole-node calls (providers that produce a step's output directly). */
  invoke?(req: NodeRequest, key: string, signal: AbortSignal): Promise<{ data: Record<string, unknown>; units: Units }>;
  /** Text generation for the content steps and Motion HTML: returns the model's answer (JSON text) and usage units. */
  text?(input: TextInput, key: string, signal: AbortSignal): Promise<{ text: string; units: Units }>;
  /** Image generation (Cheap and Premium modes). */
  image?(input: ImageInput, key: string, signal: AbortSignal): Promise<{ data: Buffer; units: Units }>;
  /** Text to speech: a WAV, like the local engines return. */
  speech?(input: SynthInput, key: string, signal: AbortSignal): Promise<{ data: SynthOutput; units: Units }>;
  /** Speech to word timings, mapped onto the script words. */
  transcribe?(input: TranscribeInput, key: string, signal: AbortSignal): Promise<{ data: AlignOutput; units: Units }>;
  /** Speech recognition without a script (Clip finder transcripts). */
  asr?(input: AsrInput, key: string, signal: AbortSignal): Promise<{ data: AsrOutput; units: Units }>;
  /** Scene video (Premium): MP4 bytes at the provider's own size, fps and length. */
  video?(input: VideoInput, key: string, signal: AbortSignal): Promise<{ data: Buffer; units: Units }>;
  /** Stock footage search + download (FR-VID-02). null = no good match. */
  stock?(input: StockInput, key: string, signal: AbortSignal): Promise<{ data: StockClip | null; units: Units }>;
  /** Cheapest possible authenticated call, for the "Test key" button. */
  test(key: string, signal: AbortSignal): Promise<void>;
}

export const LIVE_ADAPTERS: Record<string, LiveAdapter> = {
  'claude-haiku-5-5': claudeAdapter('claude-haiku-5-5'),
  'claude-sonnet-5-5': claudeAdapter('claude-sonnet-5-5'),
  'claude-opus-5-5': claudeAdapter('claude-opus-5-5'),
  'gemini-flash': geminiTextAdapter(),
  'gemini-tts': geminiTtsAdapter(),
  'groq-llama': groqTextAdapter(),
  'groq-whisper': groqWhisperAdapter(),
  'cloudflare-flux': cloudflareImageAdapter(),
  'replicate-wan': replicateVideoAdapter(),
  // docs/34: fal.ai, one key for every model (keyGroup 'fal').
  'fal-flux': falImageAdapter('fal-flux'),
  'fal-flux-kontext-pro': falImageAdapter('fal-flux-kontext-pro'),
  'fal-flux-kontext-lora': falImageAdapter('fal-flux-kontext-lora'),
  'fal-veo-lite': falVideoAdapter('fal-veo-lite'),
  'fal-wan': falVideoAdapter('fal-wan'),
  'fal-kling-std': falVideoAdapter('fal-kling-std'),
  'fal-hailuo': falVideoAdapter('fal-hailuo'),
  'fal-veo-fast': falVideoAdapter('fal-veo-fast'),
  'fal-kling-pro': falVideoAdapter('fal-kling-pro'),
  'fal-veo': falVideoAdapter('fal-veo'),
  'fal-seedance': falVideoAdapter('fal-seedance'),
  pexels: pexelsAdapter(),
  pixabay: pixabayAdapter(),
};
