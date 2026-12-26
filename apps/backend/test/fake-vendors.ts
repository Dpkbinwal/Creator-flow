// An in-process stand-in for the Gemini, Groq and Cloudflare Workers AI REST APIs (docs/22 G1). It replaces `fetch`
// for the live adapters (setVendorFetchForTests), records every request, and answers in each vendor's wire format,
// so the adapters are exercised end to end without network access or keys.

export interface VendorRequest {
  vendor: 'gemini' | 'groq' | 'cloudflare' | 'replicate' | 'fal' | 'pexels' | 'pixabay' | 'unknown';
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  /** Parsed JSON body, or the multipart fields (files as { name, type, size, bytes }). */
  body: Record<string, unknown> | null;
}
/** `bytes` sends a binary body (a downloaded clip) instead of JSON. */
export interface VendorReply { status?: number; json?: unknown; bytes?: Buffer; headers?: Record<string, string> }

const vendorOf = (host: string): VendorRequest['vendor'] =>
  host.includes('generativelanguage') ? 'gemini' : host.includes('groq') ? 'groq' : host.includes('cloudflare') ? 'cloudflare'
    : host.includes('replicate') ? 'replicate' : host.includes('fal.run') || host.includes('fal.media') ? 'fal' : host.includes('pexels') ? 'pexels' : host.includes('pixabay') ? 'pixabay' : 'unknown';

/** Default answers: a successful call for every endpoint the adapters use. */
export function defaultReply(r: VendorRequest): VendorReply {
  if (r.method === 'GET') return { json: { models: [], data: [], result: [], success: true } };
  if (r.vendor === 'gemini' && r.path.includes('tts')) {
    const pcm = Buffer.alloc(24_000 * 2); // 1 s of silence at 24 kHz
    return { json: { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64') } }] }, finishReason: 'STOP' }] } };
  }
  if (r.vendor === 'gemini') return { json: { candidates: [{ content: { parts: [{ text: '{"ok":true}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } } };
  if (r.vendor === 'groq' && r.path.endsWith('/audio/transcriptions')) return { json: { duration: 1, words: [{ word: 'hello', start: 0.1, end: 0.5 }] } };
  if (r.vendor === 'groq') return { json: { choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } } };
  if (r.vendor === 'cloudflare') return { json: { success: true, result: { image: FAKE_JPEG.toString('base64') } } };
  return { status: 404, json: { error: 'unknown endpoint' } };
}

/** The smallest byte string the adapters accept as a JPEG (SOI marker). */
export const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);

export function startFakeVendors() {
  const requests: VendorRequest[] = [];
  let next: (r: VendorRequest) => VendorReply = defaultReply;

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const signal = init?.signal;
    if (signal?.aborted) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    let body: VendorRequest['body'] = null;
    if (typeof init?.body === 'string') body = JSON.parse(init.body) as Record<string, unknown>;
    else if (init?.body instanceof FormData) {
      body = {};
      for (const [k, v] of init.body.entries()) {
        body[k] = typeof v === 'string' ? v : { name: (v as File).name, type: v.type, size: v.size, bytes: Buffer.from(await v.arrayBuffer()) };
      }
    }
    const req: VendorRequest = { vendor: vendorOf(url.host), method: init?.method ?? 'GET', url: url.href, path: url.pathname + url.search, headers, body };
    requests.push(req);
    const reply = next(req);
    if (reply.bytes) return new Response(new Uint8Array(reply.bytes), { status: reply.status ?? 200, headers: { 'content-type': 'video/mp4', 'content-length': String(reply.bytes.length), ...(reply.headers ?? {}) } });
    return new Response(JSON.stringify(reply.json ?? {}), { status: reply.status ?? 200, headers: { 'content-type': 'application/json', ...(reply.headers ?? {}) } });
  };

  return {
    fetch: fetchImpl,
    requests,
    /** Set how the fake answers; return undefined fields to fall back to the default success reply. */
    reply(fn: (r: VendorRequest) => VendorReply | undefined) { next = (r) => fn(r) ?? defaultReply(r); },
    reset() { next = defaultReply; requests.length = 0; },
  };
}
