// A local stand-in for the Anthropic Messages API, speaking its wire format (JSON errors and the SSE stream events),
// so the real @anthropic-ai/sdk is exercised end to end without network access or credits.
import http from 'http';
import type { AddressInfo } from 'net';

export interface FakeReply {
  status?: number;
  /** Text the model "writes" (streamed as text deltas). */
  text?: string;
  stopReason?: 'end_turn' | 'max_tokens' | 'refusal' | 'tool_use';
  /** Tool calls the model makes after its text (streamed as tool_use blocks with input_json_delta); stop_reason becomes tool_use. */
  toolUses?: { id: string; name: string; input: Record<string, unknown> }[];
  usage?: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  errorType?: string;
  headers?: Record<string, string>;
}
export interface FakeRequest { path: string; method: string; apiKey: string | undefined; body: Record<string, unknown> | null }

export async function startFakeAnthropic() {
  const requests: FakeRequest[] = [];
  let next: (r: FakeRequest) => FakeReply = () => ({ text: '{}' });
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      // SDK 1.x sends "Authorization: Bearer <key>"; older SDKs sent "x-api-key". Accept both.
      const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
      const r: FakeRequest = { path: req.url ?? '', method: req.method ?? '', apiKey: bearer ?? (req.headers['x-api-key'] as string | undefined), body };
      requests.push(r);
      const reply = next(r);
      if (reply.status && reply.status >= 400) {
        res.writeHead(reply.status, { 'content-type': 'application/json', ...(reply.headers ?? {}) });
        res.end(JSON.stringify({ type: 'error', error: { type: reply.errorType ?? 'api_error', message: `fake ${reply.status}` } }));
        return;
      }
      if (req.method === 'GET' && r.path.startsWith('/v1/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ type: 'model', id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5', created_at: '2026-01-01T00:00:00Z' }], has_more: false, first_id: 'claude-haiku-5-5', last_id: 'claude-haiku-5-5' }));
        return;
      }
      const usage = reply.usage ?? { input_tokens: 100, output_tokens: 50 };
      const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(ev('message_start', { message: { id: 'msg_fake', type: 'message', role: 'assistant', model: (body?.model as string) ?? 'claude', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: usage.input_tokens, output_tokens: 1, cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0, cache_read_input_tokens: usage.cache_read_input_tokens ?? 0 } } }));
      const text = reply.text ?? '';
      // Like the real API, a turn that only calls tools has no (empty) text block.
      const hasText = text.length > 0 || !reply.toolUses?.length;
      if (hasText) {
        res.write(ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }));
        for (let i = 0; i < text.length; i += 40) res.write(ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 40) } }));
        res.write(ev('content_block_stop', { index: 0 }));
      }
      (reply.toolUses ?? []).forEach((t, i) => {
        const index = i + (hasText ? 1 : 0);
        res.write(ev('content_block_start', { index, content_block: { type: 'tool_use', id: t.id, name: t.name, input: {} } }));
        const json = JSON.stringify(t.input);
        for (let j = 0; j < json.length; j += 25) res.write(ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: json.slice(j, j + 25) } }));
        res.write(ev('content_block_stop', { index }));
      });
      const stop = reply.stopReason ?? (reply.toolUses?.length ? 'tool_use' : 'end_turn');
      res.write(ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } }));
      res.write(ev('message_stop', {}));
      res.end();
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  /** A fetch that sends every Anthropic request to this server instead. */
  const fetchViaFake: typeof fetch = async (input, init) => {
    // The SDK may pass a Request (headers inside) or a URL + init: rebuild the same request against the fake.
    const original = new Request(input as RequestInfo, init);
    const url = new URL(original.url);
    const body = original.method === 'GET' || original.method === 'HEAD' ? undefined : await original.text();
    return fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, { method: original.method, headers: original.headers, body, signal: original.signal });
  };
  return {
    requests,
    reply(fn: (r: FakeRequest) => FakeReply) { next = fn; },
    fetch: fetchViaFake,
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}
