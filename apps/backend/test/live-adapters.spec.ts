/**
 * G1 (docs/22): live adapters for Gemini (text + TTS), Groq (text + Whisper) and Cloudflare Workers AI (FLUX images),
 * exercised against an in-process fake of each vendor's REST API (no network, no keys). Part 1 tests each adapter
 * alone: request shape, usage units, content failures and HTTP error mapping. Part 2 runs the whole app with
 * AI_SIMULATE=false: keys are stored, routes point at the live providers, and calls through the gateway use them,
 * including a fallback from Gemini (429) to Groq.
 */
import { FAKE_JPEG, startFakeVendors } from './fake-vendors';

jest.setTimeout(120_000);
type Fake = ReturnType<typeof startFakeVendors>;
const signal = () => new AbortController().signal;
const textInput = { promptId: 'script', system: 'You write short video scripts. Answer with JSON only.', user: 'Topic: cafés', maxOutTokens: 2500 };
const CF_KEY = `${'a'.repeat(32)}:cf-token-123`;

/** A 2 s 440 Hz tone as a 24 kHz WAV (what Kokoro and Gemini TTS produce). */
async function toneWav() {
  const { encodeWav16 } = await import('../src/modules/ai-gateway/internal/engines/wav');
  const s = new Float32Array(48_000);
  for (let i = 0; i < s.length; i++) s[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / 24_000);
  return encodeWav16(s, 24_000);
}

describe('G1 live adapters (fake vendors)', () => {
  let fake: Fake;
  let http: typeof import('../src/modules/ai-gateway/internal/http');
  let gemini: typeof import('../src/modules/ai-gateway/internal/gemini');
  let groq: typeof import('../src/modules/ai-gateway/internal/groq');
  let cf: typeof import('../src/modules/ai-gateway/internal/cloudflare');
  beforeAll(async () => {
    fake = startFakeVendors();
    http = await import('../src/modules/ai-gateway/internal/http');
    gemini = await import('../src/modules/ai-gateway/internal/gemini');
    groq = await import('../src/modules/ai-gateway/internal/groq');
    cf = await import('../src/modules/ai-gateway/internal/cloudflare');
    http.setVendorFetchForTests(fake.fetch);
  });
  afterAll(() => http.setVendorFetchForTests(undefined));
  beforeEach(() => fake.reset());

  describe('Gemini text', () => {
    it('sends the prompt as a system instruction in JSON mode with thinking room; skips thought parts; bills thinking as output', async () => {
      fake.reply(() => ({ json: {
        candidates: [{ content: { parts: [{ text: 'planning…', thought: true }, { text: '```json\n{"title":"Café tools"}\n```' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 120, thoughtsTokenCount: 80 },
      } }));
      const r = await gemini.geminiTextAdapter().text!(textInput, 'AIza-test', signal());
      expect(JSON.parse(r.text)).toEqual({ title: 'Café tools' });
      expect(r.units).toEqual({ tokensIn: 400, tokensOut: 200, thoughtTokens: 80 });
      const req = fake.requests.at(-1)!;
      expect(req).toMatchObject({ vendor: 'gemini', method: 'POST', path: '/v1beta/models/gemini-flash-latest:generateContent' });
      expect(req.headers['x-goog-api-key']).toBe('AIza-test');
      expect(req.body).toMatchObject({
        systemInstruction: { parts: [{ text: textInput.system }] },
        contents: [{ role: 'user', parts: [{ text: 'Topic: cafés' }] }],
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 2500 + 8000 },
      });
    });

    it('a blocked prompt, a safety stop and a cut-off answer are BadOutputError', async () => {
      const call = () => gemini.geminiTextAdapter().text!(textInput, 'k', signal());
      fake.reply(() => ({ json: { promptFeedback: { blockReason: 'SAFETY' } } }));
      await expect(call()).rejects.toMatchObject({ errorClass: 'BadOutputError', message: expect.stringMatching(/blocked/) });
      fake.reply(() => ({ json: { candidates: [{ content: { parts: [{ text: '{}' }] }, finishReason: 'SAFETY' }] } }));
      await expect(call()).rejects.toMatchObject({ errorClass: 'BadOutputError', message: expect.stringMatching(/SAFETY/) });
      fake.reply(() => ({ json: { candidates: [{ content: { parts: [{ text: '{"ti' }] }, finishReason: 'MAX_TOKENS' }] } }));
      await expect(call()).rejects.toMatchObject({ errorClass: 'BadOutputError', message: expect.stringMatching(/cut off/) });
    });

    it('maps HTTP errors: 401/403 → AuthError, 429 → QuotaError with Retry-After, 503 → TransientError, 400 → PermanentError', async () => {
      const call = () => gemini.geminiTextAdapter().text!(textInput, 'k', signal());
      fake.reply(() => ({ status: 403, json: { error: { message: 'API key not valid' } } }));
      await expect(call()).rejects.toMatchObject({ errorClass: 'AuthError' });
      fake.reply(() => ({ status: 429, json: { error: { message: 'Resource has been exhausted' } }, headers: { 'retry-after': '12' } }));
      await expect(call()).rejects.toMatchObject({ errorClass: 'QuotaError', retryAfterMs: 12_000, message: expect.stringMatching(/exhausted/) });
      fake.reply(() => ({ status: 503, json: { error: { message: 'overloaded' } } }));
      await expect(call()).rejects.toMatchObject({ errorClass: 'TransientError' });
      fake.reply(() => ({ status: 400, json: { error: { message: 'bad field' } } }));
      await expect(call()).rejects.toMatchObject({ errorClass: 'PermanentError', message: expect.stringMatching(/bad field/) });
    });

    it('a stopped run aborts before any request; the key never appears in an error message', async () => {
      const ac = new AbortController();
      ac.abort();
      await expect(gemini.geminiTextAdapter().text!(textInput, 'k', ac.signal)).rejects.toThrow();
      fake.reply(() => ({ status: 401, json: { error: { message: 'denied' } } }));
      const e = await gemini.geminiTextAdapter().text!(textInput, 'AIza-SECRET-1', signal()).catch((x: Error) => x);
      expect((e as Error).message).not.toContain('AIza-SECRET-1');
    });
  });

  describe('Gemini TTS', () => {
    it('wraps the 24 kHz PCM in a WAV, picks a voice of the same gender, and bills characters', async () => {
      fake.reply(() => ({ json: { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: Buffer.alloc(24_000 * 3).toString('base64') } }] }, finishReason: 'STOP' }] } }));
      const r = await gemini.geminiTtsAdapter().speech!({ text: 'Five tools every café needs.', voice: 'am_michael', speed: 1, language: 'en' }, 'k', signal());
      const { parseWav } = await import('../src/modules/ai-gateway/internal/engines/wav');
      expect(parseWav(r.data.wav)).toMatchObject({ sampleRate: 24_000, channels: 1, durationMs: 1500 });
      expect(r.data).toMatchObject({ durationMs: 1500, sampleRate: 24_000 });
      expect(r.units).toEqual({ chars: 'Five tools every café needs.'.length });
      expect(fake.requests.at(-1)!.body).toMatchObject({
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } } },
      });
      expect(gemini.geminiVoice('hf_alpha')).toBe('Kore');
    });

    it('no audio is BadOutputError', async () => {
      fake.reply(() => ({ json: { candidates: [{ content: { parts: [{ text: 'sorry' }] }, finishReason: 'STOP' }] } }));
      await expect(gemini.geminiTtsAdapter().speech!({ text: 'Hi', voice: 'af_heart', speed: 1, language: 'en' }, 'k', signal())).rejects.toMatchObject({ errorClass: 'BadOutputError' });
    });
  });

  describe('Groq', () => {
    it('text: OpenAI-style chat in JSON mode; usage → units; a cut-off answer is BadOutputError', async () => {
      fake.reply(() => ({ json: { choices: [{ message: { content: '{"hook":"Stop scrolling"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 321, completion_tokens: 45 } } }));
      const r = await groq.groqTextAdapter().text!(textInput, 'gsk_test', signal());
      expect(JSON.parse(r.text)).toEqual({ hook: 'Stop scrolling' });
      expect(r.units).toEqual({ tokensIn: 321, tokensOut: 45 });
      const req = fake.requests.at(-1)!;
      expect(req).toMatchObject({ vendor: 'groq', path: '/openai/v1/chat/completions', headers: { authorization: 'Bearer gsk_test' } });
      expect(req.body).toMatchObject({ model: 'llama-3.3-70b-versatile', max_tokens: 2500, response_format: { type: 'json_object' }, messages: [{ role: 'system' }, { role: 'user' }] });
      fake.reply(() => ({ json: { choices: [{ message: { content: '{"ho' }, finish_reason: 'length' }] } }));
      await expect(groq.groqTextAdapter().text!(textInput, 'k', signal())).rejects.toMatchObject({ errorClass: 'BadOutputError' });
    });

    it('whisper: uploads 16 kHz WAV for word timestamps and maps them onto the SCRIPT words', async () => {
      const wav = await toneWav();
      fake.reply((r) => (r.path.endsWith('/audio/transcriptions')
        ? { json: { duration: 2, words: [{ word: 'hello', start: 0.12, end: 0.5 }, { word: 'their', start: 0.6, end: 0.95 }, { word: 'world', start: 1.1, end: 1.6 }] } }
        : undefined));
      const r = await groq.groqWhisperAdapter().transcribe!({ wav, text: 'Hello there, world.', language: 'en', durationMs: 2000 }, 'gsk_test', signal());
      // Captions keep the script's spelling and punctuation; Whisper only supplies timings.
      expect(r.data.words.map((w) => w.w)).toEqual(['Hello', 'there,', 'world.']);
      for (let i = 0; i < r.data.words.length; i++) {
        expect(r.data.words[i]!.e).toBeGreaterThanOrEqual(r.data.words[i]!.s);
        if (i) expect(r.data.words[i]!.s).toBeGreaterThanOrEqual(r.data.words[i - 1]!.s);
      }
      expect(r.units.minutes).toBeCloseTo(2 / 60, 6);
      const req = fake.requests.at(-1)!;
      expect(req.body).toMatchObject({ model: 'whisper-large-v3-turbo', response_format: 'verbose_json', 'timestamp_granularities[]': 'word', language: 'en' });
      const { parseWav } = await import('../src/modules/ai-gateway/internal/engines/wav');
      expect(parseWav((req.body!.file as { bytes: Buffer }).bytes)).toMatchObject({ sampleRate: 16_000, channels: 1 });
    });

    it('whisper: no words back is BadOutputError; an empty script needs no call', async () => {
      const wav = await toneWav();
      fake.reply(() => ({ json: { duration: 2, words: [] } }));
      await expect(groq.groqWhisperAdapter().transcribe!({ wav, text: 'Hello world', language: 'en', durationMs: 2000 }, 'k', signal())).rejects.toMatchObject({ errorClass: 'BadOutputError' });
      const before = fake.requests.length;
      await expect(groq.groqWhisperAdapter().transcribe!({ wav, text: '…', language: 'en', durationMs: 2000 }, 'k', signal())).resolves.toMatchObject({ data: { words: [] } });
      expect(fake.requests.length).toBe(before);
    });
  });

  describe('Cloudflare FLUX', () => {
    it('posts to the account\'s model URL with an integer seed that is stable per scene; returns the image bytes', async () => {
      const a = await cf.cloudflareImageAdapter().image!({ prompt: 'A barista pouring latte art', width: 1080, height: 1920, seed: 'cloudflare-flux|scene-3' }, CF_KEY, signal());
      expect(a.data.equals(FAKE_JPEG)).toBe(true);
      expect(a.units).toEqual({ images: 1 });
      const req = fake.requests.at(-1)!;
      expect(req).toMatchObject({ vendor: 'cloudflare', path: `/client/v4/accounts/${'a'.repeat(32)}/ai/run/@cf/black-forest-labs/flux-1-schnell`, headers: { authorization: 'Bearer cf-token-123' } });
      expect(req.body).toMatchObject({ steps: 4, prompt: expect.stringMatching(/^A barista pouring latte art\. Vertical 9:16/) });
      const seed = (req.body as { seed: number }).seed;
      expect(Number.isInteger(seed)).toBe(true);
      expect(cf.intSeed('cloudflare-flux|scene-3')).toBe(seed);
      expect(cf.intSeed('cloudflare-flux|scene-4')).not.toBe(seed);
    });

    it('a malformed key is an AuthError before any request; a failed or non-image answer is BadOutputError', async () => {
      const before = fake.requests.length;
      await expect(cf.cloudflareImageAdapter().image!({ prompt: 'x', width: 1, height: 1, seed: 's' }, 'just-a-token', signal())).rejects.toMatchObject({ errorClass: 'AuthError', message: expect.stringMatching(/account id/) });
      expect(fake.requests.length).toBe(before);
      fake.reply(() => ({ json: { success: false, errors: [{ message: 'NSFW content detected' }] } }));
      await expect(cf.cloudflareImageAdapter().image!({ prompt: 'x', width: 1, height: 1, seed: 's' }, CF_KEY, signal())).rejects.toMatchObject({ errorClass: 'BadOutputError', message: expect.stringMatching(/NSFW/) });
      fake.reply(() => ({ json: { success: true, result: { image: Buffer.from('not an image').toString('base64') } } }));
      await expect(cf.cloudflareImageAdapter().image!({ prompt: 'x', width: 1, height: 1, seed: 's' }, CF_KEY, signal())).rejects.toMatchObject({ errorClass: 'BadOutputError' });
    });

    it('test(key) lists one model for the account', async () => {
      await expect(cf.cloudflareImageAdapter().test(CF_KEY, signal())).resolves.toBeUndefined();
      expect(fake.requests.at(-1)).toMatchObject({ method: 'GET', path: `/client/v4/accounts/${'a'.repeat(32)}/ai/models/search?per_page=1` });
    });
  });
});

describe('G1 through the app with AI_SIMULATE=false', () => {
  let fake: Fake;
  let app: import('@nestjs/common').INestApplication;
  let prisma: import('@prisma/client').PrismaClient;
  let agent: import('supertest').Agent;
  let csrf = '';
  let ws = '';
  let projectId = '';
  type CallResult = { data: unknown; providerId: string; costUsd: number; simulated: boolean; units: Record<string, number>; notes: string[] };
  let gateway: { call: (...a: unknown[]) => Promise<CallResult> };
  const scope = () => ({ workspaceId: ws, projectId, node: 'script', attempt: 1, label: 'Script generation' });
  const put = (path: string, body: unknown) => agent.put(`/api/v1${path}`).set('X-CSRF-Token', csrf).send(body as object);

  beforeAll(async () => {
    process.env.AI_SIMULATE = 'false';
    jest.resetModules();
    fake = startFakeVendors();
    (await import('../src/modules/ai-gateway/internal/http')).setVendorFetchForTests(fake.fetch);
    const { Test } = await import('@nestjs/testing');
    const { AppModule } = await import('../src/app.module');
    const { configureHttp } = await import('../src/bootstrap');
    const { hashPassword } = await import('../src/modules/auth/public');
    const { AiGateway } = await import('../src/modules/ai-gateway/public');
    const { PrismaClient } = await import('@prisma/client');
    const request = (await import('supertest')).default;
    prisma = new PrismaClient();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    gateway = app.get(AiGateway) as unknown as typeof gateway;
    ws = (await prisma.workspace.create({ data: { name: 'G1 live' } })).id;
    const email = `g1-${Date.now()}@test.local`;
    const u = await prisma.user.create({ data: { email, name: 'Gita', passwordHash: await hashPassword('correct horse battery staple'), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    const c = await prisma.client.create({ data: { workspaceId: ws, name: 'Brewline' } });
    projectId = (await prisma.project.create({ data: { workspaceId: ws, clientId: c.id, title: 'Live G1' } })).id;
    agent = request.agent(app.getHttpServer());
    const r = await agent.post('/api/v1/auth/login').set('X-Forwarded-For', '10.77.2.1').send({ email, password: 'correct horse battery staple' });
    csrf = r.body.csrfToken;
    for (const [id, key] of [['gemini-flash', 'AIza-live-1'], ['groq-llama', 'gsk_live_1'], ['gemini-tts', 'AIza-live-1'], ['groq-whisper', 'gsk_live_1'], ['cloudflare-flux', CF_KEY]] as const) {
      expect((await put(`/ai/providers/${id}/key`, { key })).status).toBe(200);
    }
  });
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    (await import('../src/modules/ai-gateway/internal/http')).setVendorFetchForTests(undefined);
    process.env.AI_SIMULATE = 'true';
  });
  beforeEach(() => fake.reset());

  it('"Test key" reaches each vendor for real (never simulated)', async () => {
    for (const id of ['gemini-flash', 'groq-llama', 'cloudflare-flux']) {
      const t = await agent.post(`/api/v1/ai/providers/${id}/test`).set('X-CSRF-Token', csrf).send({});
      expect(t.body).toMatchObject({ ok: true, simulated: false });
    }
    expect(fake.requests.map((r) => r.vendor)).toEqual(['gemini', 'groq', 'cloudflare']);
  });

  it('text goes to Gemini; when Gemini answers 429 the same call falls back to Groq and says so', async () => {
    expect((await put('/ai/routes', { routes: [{ capability: 'text', mode: 'cloud_free', order: ['gemini-flash', 'groq-llama'] }] })).status).toBe(200);
    const req = { kind: 'text', promptId: 'script', promptVersion: 'script@1', system: 'Answer with JSON only.', user: 'Topic: cafés', maxOutTokens: 2500, simulate: () => '{"title":"SIMULATED"}' };
    fake.reply((r) => (r.vendor === 'gemini' ? { json: { candidates: [{ content: { parts: [{ text: '{"title":"From Gemini"}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } } } : undefined));
    const a = await gateway.call(scope(), 'text', req, signal());
    expect(a).toMatchObject({ providerId: 'gemini-flash', simulated: false, data: '{"title":"From Gemini"}', costUsd: 0 });

    fake.reply((r) => (r.vendor === 'gemini' ? { status: 429, json: { error: { message: 'quota' } } } : { json: { choices: [{ message: { content: '{"title":"From Groq"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } } }));
    const b = await gateway.call(scope(), 'text', req, signal());
    expect(b).toMatchObject({ providerId: 'groq-llama', simulated: false, data: '{"title":"From Groq"}' });
    expect(b.notes.join(' ')).toMatch(/used backup provider Groq/);
    expect(fake.requests.map((r) => r.vendor)).toEqual(['gemini', 'gemini', 'groq']);
  });

  it('image, speech and transcribe calls use the live adapters', async () => {
    expect((await put('/ai/routes', { routes: [
      { capability: 'image', mode: 'cloud_free', order: ['cloudflare-flux'] },
      { capability: 'speech', mode: 'cloud_free', order: ['gemini-tts'] },
      { capability: 'transcribe', mode: 'cloud_free', order: ['groq-whisper'] },
    ] })).status).toBe(200);
    const img = await gateway.call({ ...scope(), node: 'image', sceneNo: 1 }, 'image', { kind: 'image', prompt: 'A café at dawn', caption: 'Dawn', palette: { bg: '#000', fg: '#fff', accent: '#f80' }, sceneNo: 1, seed: 'k1', width: 1080, height: 1920 }, signal());
    expect(img).toMatchObject({ providerId: 'cloudflare-flux', simulated: false, units: { images: 1 } });
    expect((img.data as Buffer).equals(FAKE_JPEG)).toBe(true);

    const voice = await gateway.call({ ...scope(), node: 'voice' }, 'speech', { kind: 'speech', text: 'Hello there, world.', voice: 'af_heart', speed: 1, language: 'en' }, signal());
    expect(voice).toMatchObject({ providerId: 'gemini-tts', simulated: false, data: { durationMs: 1000, sampleRate: 24_000 } });

    const wav = await toneWav();
    const words = await gateway.call({ ...scope(), node: 'edit' }, 'transcribe', { kind: 'transcribe', wav, text: 'Hello', language: 'en', durationMs: 2000 }, signal());
    expect(words).toMatchObject({ providerId: 'groq-whisper', simulated: false });
    expect((words.data as { words: { w: string }[] }).words.map((w) => w.w)).toEqual(['Hello']);
    expect(fake.requests.map((r) => r.vendor)).toEqual(['cloudflare', 'gemini', 'groq']);
  });
});
