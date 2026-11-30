// Live adapter for Anthropic Claude (official @anthropic-ai/sdk). Used for the text capabilities (niche, research,
// script, storyboard, scene edits) and Motion HTML once a real key is stored and AI_SIMULATE=false.
//
// - Streaming + finalMessage(): long answers never hit request timeouts, and the SDK assembles the message.
// - Thinking: Claude 5.5 models think adaptively by default; we leave it on (better structured output) and give the
//   answer room on top of the prompt's own output budget.
// - Prompt caching: the versioned system prompt is identical across calls, so it is marked cacheable. Below the model's
//   minimum cacheable length the API simply does not cache it (no error, no extra cost).
// - Cost: usage is converted to "full-price input token" equivalents (cache writes 1.25×, reads 0.1×), so the
//   gateway's price × units formula bills cached prompts correctly.
// - Errors map to the pipeline's classes (docs/07 §6): 401/403 → AuthError, 429 → QuotaError (Retry-After),
//   5xx / overloaded / network / timeout → TransientError, other 4xx → PermanentError, refusal or cut-off → BadOutputError
//   (the gateway then tries the next provider in the route).
import Anthropic from '@anthropic-ai/sdk';
import { BadOutputError, PermanentError, StepError, TransientError } from '@cf/shared';
import { config } from '../../../platform/config';
import type { LiveAdapter, TextInput } from './adapters';

/** Room for adaptive thinking on top of the prompt's own output budget. */
const THINKING_HEADROOM = 8_000;
const MAX_TOKENS_CAP = 64_000;

/** Tests inject a fake fetch; production uses the runtime's fetch. */
let fetchOverride: typeof fetch | undefined;
export function setClaudeFetchForTests(f: typeof fetch | undefined) { fetchOverride = f; }

const client = (apiKey: string) =>
  new Anthropic({
    apiKey,
    // The gateway owns retries, fallback and circuit breakers; one quick SDK retry would only hide failures.
    maxRetries: 0,
    timeout: 180_000,
    ...(config.ANTHROPIC_BASE_URL ? { baseURL: config.ANTHROPIC_BASE_URL } : {}),
    ...(fetchOverride ? { fetch: fetchOverride } : {}),
  });

/** The model was asked for JSON only; tolerate a ```json fence or a sentence around it. */
export function extractJson(text: string): string {
  const t = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(t);
  const body = fenced ? fenced[1]!.trim() : t;
  try { JSON.parse(body); return body; } catch { /* fall through */ }
  const start = body.search(/[{[]/);
  const end = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'));
  if (start >= 0 && end > start) {
    const slice = body.slice(start, end + 1);
    try { JSON.parse(slice); return slice; } catch { /* leave it to the caller's repair step */ }
  }
  return body;
}

function retryAfterMs(headers: Headers | undefined): number | undefined {
  const v = headers?.get('retry-after');
  if (!v) return undefined;
  const s = Number(v);
  return Number.isFinite(s) ? Math.round(s * 1000) : undefined;
}

/** SDK errors → pipeline error classes. Aborts are re-thrown untouched (the run was stopped). */
export function mapClaudeError(e: unknown): Error {
  if (e instanceof Anthropic.APIUserAbortError) return e;
  if (e instanceof StepError) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new StepError('AuthError', `Anthropic rejected the API key (${e.status}).`);
  }
  if (e instanceof Anthropic.RateLimitError) {
    return new StepError('QuotaError', 'Anthropic rate limit reached (429).', retryAfterMs(e.headers));
  }
  if (e instanceof Anthropic.InternalServerError) {
    return TransientError(`Anthropic is unavailable (${e.status}${e instanceof Anthropic.OverloadedError ? ', overloaded' : ''}).`, retryAfterMs(e.headers));
  }
  if (e instanceof Anthropic.APIConnectionError) return TransientError('Could not reach Anthropic (network or timeout).');
  if (e instanceof Anthropic.RequestTimeoutError) return TransientError('Anthropic timed out (408).');
  if (e instanceof Anthropic.APIError) return PermanentError(`Anthropic refused the request (${e.status}): ${e.message.slice(0, 200)}`);
  return TransientError((e as Error).message ?? 'Unknown error calling Anthropic');
}

export function claudeAdapter(model: string): LiveAdapter {
  return {
    async text(input: TextInput, key: string, signal: AbortSignal) {
      try {
        const stream = client(key).messages.stream(
          {
            model,
            max_tokens: Math.min(MAX_TOKENS_CAP, input.maxOutTokens + THINKING_HEADROOM),
            system: [{ type: 'text', text: input.system, cache_control: { type: 'ephemeral' } }],
            messages: [{
              role: 'user',
              content: input.images?.length
                // docs/27: images first, then the instructions that refer to them.
                ? [...input.images.map((im) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: im.mime, data: im.data.toString('base64') } })), { type: 'text' as const, text: input.user }]
                : input.user,
            }],
          },
          { signal },
        );
        const msg = await stream.finalMessage();
        if (msg.stop_reason === 'refusal') {
          const details = (msg as unknown as { stop_details?: { category?: string | null } }).stop_details;
          throw BadOutputError(`Claude declined to answer${details?.category ? ` (${details.category})` : ''}.`);
        }
        if (msg.stop_reason === 'max_tokens') throw BadOutputError(`Claude's answer was cut off at ${msg.usage.output_tokens} tokens.`);
        const text = msg.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('');
        if (!text.trim()) throw BadOutputError('Claude returned no text.');
        const u = msg.usage;
        const cacheWrite = u.cache_creation_input_tokens ?? 0;
        const cacheRead = u.cache_read_input_tokens ?? 0;
        return {
          text: extractJson(text),
          units: {
            tokensIn: Math.round(u.input_tokens + cacheWrite * 1.25 + cacheRead * 0.1),
            tokensOut: u.output_tokens,
            inputTokens: u.input_tokens, cacheWriteTokens: cacheWrite, cacheReadTokens: cacheRead,
          },
        };
      } catch (e) {
        throw mapClaudeError(e);
      }
    },
    async test(key: string, signal: AbortSignal) {
      try { await client(key).models.list({ limit: 1 }, { signal }); } catch (e) { throw mapClaudeError(e); }
    },
  };
}
