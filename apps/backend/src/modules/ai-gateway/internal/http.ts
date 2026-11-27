// Shared plumbing for the REST-based live adapters (Gemini, Groq, Cloudflare). Claude uses its official SDK instead.
//
// - One fetch override for tests: a local fake answers every vendor, so CI never calls a real API (docs/22 §4).
// - Vendor HTTP status → pipeline error class (docs/07 §6): 401/403 → AuthError, 429 → QuotaError (Retry-After),
//   408 / 5xx / network → TransientError, other 4xx → PermanentError. Aborts are re-thrown untouched (the run stopped).
// - No retries here: the gateway owns retries, fallback and circuit breakers.
import { PermanentError, StepError, TransientError } from '@cf/shared';

let fetchOverride: typeof fetch | undefined;
/** Tests route every vendor call to a local fake. */
export function setVendorFetchForTests(f: typeof fetch | undefined) { fetchOverride = f; }

export const vendorFetch: typeof fetch = (input, init) => (fetchOverride ?? fetch)(input, init);

const isAbort = (e: unknown, signal: AbortSignal) => signal.aborted || (e as Error)?.name === 'AbortError';

function retryAfterMs(res: Response): number | undefined {
  const v = res.headers.get('retry-after');
  if (!v) return undefined;
  const s = Number(v);
  if (Number.isFinite(s)) return Math.round(s * 1000);
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

/** A short, key-free description of the vendor's error body. */
async function errorText(res: Response): Promise<string> {
  const raw = await res.text().catch(() => '');
  try {
    const j = JSON.parse(raw) as { error?: { message?: string } | string; errors?: { message?: string }[]; message?: string; detail?: string };
    const m = typeof j.error === 'string' ? j.error : j.error?.message ?? j.errors?.[0]?.message ?? j.message ?? j.detail;
    if (m) return m.slice(0, 200);
  } catch { /* not JSON */ }
  return raw.slice(0, 200);
}

/** Vendor HTTP error → pipeline error class. */
export async function httpError(vendor: string, res: Response): Promise<StepError> {
  const detail = await errorText(res);
  const s = res.status;
  if (s === 401 || s === 403) return new StepError('AuthError', `${vendor} rejected the API key (${s}).`);
  if (s === 429) return new StepError('QuotaError', `${vendor} rate limit or quota reached (429)${detail ? `: ${detail}` : ''}.`, retryAfterMs(res));
  if (s === 408 || s >= 500) return TransientError(`${vendor} is unavailable (${s})${detail ? `: ${detail}` : ''}.`, retryAfterMs(res));
  return PermanentError(`${vendor} refused the request (${s})${detail ? `: ${detail}` : ''}.`);
}

/** fetch with the vendor's error mapping. Returns the OK response; throws a StepError otherwise. */
export async function vendorRequest(vendor: string, url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await vendorFetch(url, { ...init, signal });
  } catch (e) {
    if (isAbort(e, signal)) throw signal.reason ?? e;
    throw TransientError(`Could not reach ${vendor} (network or timeout).`);
  }
  if (!res.ok) throw await httpError(vendor, res);
  return res;
}

export async function vendorJson<T>(vendor: string, url: string, init: RequestInit, signal: AbortSignal): Promise<T> {
  const res = await vendorRequest(vendor, url, init, signal);
  try {
    return (await res.json()) as T;
  } catch (e) {
    if (isAbort(e, signal)) throw signal.reason ?? e;
    throw TransientError(`${vendor} returned an unreadable response.`);
  }
}
