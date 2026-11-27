/**
 * F2: the live Claude adapter (official @anthropic-ai/sdk), exercised over HTTP against a local fake of the Messages
 * API (no network, no credits). Part 1 tests the adapter alone; part 2 runs the whole app with AI_SIMULATE=false: a key
 * is stored, the text route points at Claude, and a call through the gateway is billed from real usage.
 */
import { startFakeAnthropic } from './fake-anthropic';

jest.setTimeout(120_000);
type Fake = Awaited<ReturnType<typeof startFakeAnthropic>>;

describe('Claude adapter (SDK over HTTP)', () => {
  let fake: Fake;
  let claude: typeof import('../src/modules/ai-gateway/internal/claude');
  beforeAll(async () => {
    fake = await startFakeAnthropic();
    claude = await import('../src/modules/ai-gateway/internal/claude');
    claude.setClaudeFetchForTests(fake.fetch);
  });
  afterAll(async () => { claude.setClaudeFetchForTests(undefined); await fake.close(); });
  const input = { promptId: 'script', system: 'You write short video scripts. Answer with JSON only.', user: 'Topic: cafés', maxOutTokens: 2500 };

  it('streams the answer, strips a ```json fence, sends a cacheable system prompt and bills cache-aware units', async () => {
    fake.reply(() => ({ text: 'Here you go:\n```json\n{"title":"Five café tools","scenes":[1,2]}\n```', usage: { input_tokens: 300, output_tokens: 120, cache_creation_input_tokens: 1000, cache_read_input_tokens: 2000 } }));
    const r = await claude.claudeAdapter('claude-haiku-5-5').text!(input, 'sk-ant-test-key-123', new AbortController().signal);
    expect(JSON.parse(r.text)).toEqual({ title: 'Five café tools', scenes: [1, 2] });
    expect(r.units).toEqual({ tokensIn: 300 + 1250 + 200, tokensOut: 120, inputTokens: 300, cacheWriteTokens: 1000, cacheReadTokens: 2000 });
    const req = fake.requests.at(-1)!;
    expect(req.path).toBe('/v1/messages');
    expect(req.apiKey).toBe('sk-ant-test-key-123');
    expect(req.body).toMatchObject({
      model: 'claude-haiku-5-5', stream: true, max_tokens: 2500 + 8000,
      system: [{ type: 'text', text: input.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'Topic: cafés' }],
    });
    expect(req.body).not.toHaveProperty('thinking'); // 5.5 models think adaptively by default
  });

  it('extractJson keeps clean JSON, unwraps fences and trims prose; leaves garbage for the repair step', () => {
    expect(claude.extractJson('{"a":1}')).toBe('{"a":1}');
    expect(claude.extractJson('```\n[1,2]\n```')).toBe('[1,2]');
    expect(claude.extractJson('Sure! {"a":{"b":2}} Hope that helps.')).toBe('{"a":{"b":2}}');
    expect(claude.extractJson('not json at all')).toBe('not json at all');
  });

  it('refusal and a cut-off answer are BadOutputError (the gateway moves to the next provider)', async () => {
    fake.reply(() => ({ text: '', stopReason: 'refusal' }));
    await expect(claude.claudeAdapter('claude-sonnet-5-5').text!(input, 'k', new AbortController().signal)).rejects.toMatchObject({ errorClass: 'BadOutputError', message: expect.stringMatching(/declined/) });
    fake.reply(() => ({ text: '{"title":"Fi', stopReason: 'max_tokens', usage: { input_tokens: 10, output_tokens: 10_500 } }));
    await expect(claude.claudeAdapter('claude-sonnet-5-5').text!(input, 'k', new AbortController().signal)).rejects.toMatchObject({ errorClass: 'BadOutputError', message: expect.stringMatching(/cut off at 10500/) });
  });

  it('maps HTTP errors: 401 → AuthError, 429 → QuotaError with Retry-After, 529 → TransientError, 400 → PermanentError', async () => {
    const call = () => claude.claudeAdapter('claude-haiku-5-5').text!(input, 'k', new AbortController().signal);
    fake.reply(() => ({ status: 401, errorType: 'authentication_error' }));
    await expect(call()).rejects.toMatchObject({ errorClass: 'AuthError' });
    fake.reply(() => ({ status: 429, errorType: 'rate_limit_error', headers: { 'retry-after': '7' } }));
    await expect(call()).rejects.toMatchObject({ errorClass: 'QuotaError', retryAfterMs: 7000 });
    fake.reply(() => ({ status: 529, errorType: 'overloaded_error' }));
    await expect(call()).rejects.toMatchObject({ errorClass: 'TransientError', message: expect.stringMatching(/overloaded/) });
    fake.reply(() => ({ status: 400, errorType: 'invalid_request_error' }));
    await expect(call()).rejects.toMatchObject({ errorClass: 'PermanentError' });
  });

  it('a stopped run aborts the request', async () => {
    fake.reply(() => ({ text: '{"slow":true}' }));
    const ac = new AbortController();
    ac.abort();
    await expect(claude.claudeAdapter('claude-haiku-5-5').text!(input, 'k', ac.signal)).rejects.toThrow();
  });

  it('test(key) is one cheap models.list call; a bad key is an AuthError', async () => {
    fake.reply((r) => (r.apiKey === 'sk-ant-bad' ? { status: 401, errorType: 'authentication_error' } : {}));
    await expect(claude.claudeAdapter('claude-haiku-5-5').test('sk-ant-good', new AbortController().signal)).resolves.toBeUndefined();
    expect(fake.requests.at(-1)).toMatchObject({ method: 'GET', path: expect.stringMatching(/^\/v1\/models\?limit=1/) });
    await expect(claude.claudeAdapter('claude-haiku-5-5').test('sk-ant-bad', new AbortController().signal)).rejects.toMatchObject({ errorClass: 'AuthError' });
  });
});

describe('through the app with AI_SIMULATE=false', () => {
  let fake: Fake;
  let app: import('@nestjs/common').INestApplication;
  let prisma: import('@prisma/client').PrismaClient;
  let agent: import('supertest').Agent;
  let csrf = '';
  let ws = '';
  let projectId = '';
  let gateway: { call: (...a: unknown[]) => Promise<{ data: unknown; providerId: string; costUsd: number; simulated: boolean; units: Record<string, number> }> };

  beforeAll(async () => {
    process.env.AI_SIMULATE = 'false';
    jest.resetModules();
    fake = await startFakeAnthropic();
    const claude = await import('../src/modules/ai-gateway/internal/claude');
    claude.setClaudeFetchForTests(fake.fetch);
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
    const w = await prisma.workspace.create({ data: { name: 'Claude live' } });
    ws = w.id;
    const email = `claude-${Date.now()}@test.local`;
    const u = await prisma.user.create({ data: { email, name: 'Cara', passwordHash: await hashPassword('correct horse battery staple'), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    const c = await prisma.client.create({ data: { workspaceId: ws, name: 'Brewline' } });
    projectId = (await prisma.project.create({ data: { workspaceId: ws, clientId: c.id, title: 'Live script' } })).id;
    agent = request.agent(app.getHttpServer());
    const r = await agent.post('/api/v1/auth/login').set('X-Forwarded-For', '10.77.1.1').send({ email, password: 'correct horse battery staple' });
    csrf = r.body.csrfToken;
  });
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    await fake?.close();
    process.env.AI_SIMULATE = 'true';
  });

  it('a stored key + a text route to Claude: the gateway calls Claude for real and bills its usage', async () => {
    expect((await agent.put('/api/v1/ai/providers/claude-haiku-5-5/key').set('X-CSRF-Token', csrf).send({ key: 'sk-ant-live-test-0001' })).status).toBe(200);
    const t = await agent.post('/api/v1/ai/providers/claude-haiku-5-5/test').set('X-CSRF-Token', csrf).send({});
    expect(t.body).toMatchObject({ ok: true, simulated: false });
    expect(fake.requests.at(-1)).toMatchObject({ method: 'GET', apiKey: 'sk-ant-live-test-0001' });
    const routes = await agent.put('/api/v1/ai/routes').set('X-CSRF-Token', csrf).send({ routes: [{ capability: 'text', mode: 'cloud_paid', order: ['claude-haiku-5-5'] }] });
    expect(routes.status).toBe(200);

    fake.reply(() => ({ text: '{"title":"Live title"}', usage: { input_tokens: 2000, output_tokens: 1000 } }));
    const res = await gateway.call(
      { workspaceId: ws, projectId, node: 'script', attempt: 1, label: 'Script generation' },
      'text',
      { kind: 'text', promptId: 'script', promptVersion: 'script@1', system: 'Answer with JSON only.', user: 'Topic: cafés', maxOutTokens: 2500, simulate: () => '{"title":"SIMULATED"}' },
      new AbortController().signal,
    );
    expect(res).toMatchObject({ providerId: 'claude-haiku-5-5', simulated: false, data: '{"title":"Live title"}' });
    // $0.10 / $0.50 per million tokens (docs: Claude Haiku 5.5): 2000 in + 1000 out = $0.0007.
    expect(res.costUsd).toBeCloseTo(0.0007, 6);
    expect(fake.requests.at(-1)).toMatchObject({ path: '/v1/messages', apiKey: 'sk-ant-live-test-0001', body: { model: 'claude-haiku-5-5' } });
  });

  it('a rejected key surfaces as AuthError in "Test key" (never silently simulated)', async () => {
    fake.reply(() => ({ status: 401, errorType: 'authentication_error' }));
    const t = await agent.post('/api/v1/ai/providers/claude-haiku-5-5/test').set('X-CSRF-Token', csrf).send({});
    expect(t.body).toMatchObject({ ok: false, errorClass: 'AuthError', simulated: false });
  });
});
