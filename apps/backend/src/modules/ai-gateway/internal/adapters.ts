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
import type { NodeRequest } from './types';

/** A text call as the content steps make it: a versioned system prompt, the user prompt, and an output budget. */
export interface TextInput { promptId: string; system: string; user: string; maxOutTokens: number }

export interface LiveAdapter {
  /** Whole-node calls (providers that produce a step's output directly). */
  invoke?(req: NodeRequest, key: string, signal: AbortSignal): Promise<{ data: Record<string, unknown>; units: Record<string, number> }>;
  /** Text generation for the content steps and Motion HTML: returns the model's answer (JSON text) and usage units. */
  text?(input: TextInput, key: string, signal: AbortSignal): Promise<{ text: string; units: Record<string, number> }>;
  /** Cheapest possible authenticated call, for the "Test key" button. */
  test(key: string, signal: AbortSignal): Promise<void>;
}

export const LIVE_ADAPTERS: Record<string, LiveAdapter> = {
  'claude-haiku-5-5': claudeAdapter('claude-haiku-5-5'),
  'claude-sonnet-5-5': claudeAdapter('claude-sonnet-5-5'),
  'claude-opus-5-5': claudeAdapter('claude-opus-5-5'),
};
