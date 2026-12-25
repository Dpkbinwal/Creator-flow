/**
 * AI models → Claude Code: a workspace switch that puts the signed-in `claude` CLI on this machine first for writing,
 * Motion scenes and pictures (billed to the person's own subscription, no API key). Off by default; owned by the switch
 * (saved routes never hold it); real even in simulation mode; never given an Anthropic key; drawings are cleaned SVG
 * rendered to PNG that carry their source, so a character reference is copied by later scenes. Uses a fake CLI only.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

jest.setTimeout(180_000);

const LOG = join(mkdtempSync(join(tmpdir(), 'cf-fake-claude-')), 'calls.jsonl');
type Call = { args: string[]; stdin: string; cwd: string; anthropicEnv: string[]; maxOut: string | null };
const calls = (): Call[] => { try { return readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Call); } catch { return []; } };
const arg = (c: Call, name: string) => c.args[c.args.indexOf(name) + 1];
// 1×1 PNG from another provider: no drawing source inside.
const PLAIN_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

describe('Claude Code engine pieces', () => {
  let cc: typeof import('../src/modules/ai-gateway/internal/engines/claude-code');
  beforeAll(async () => { cc = await import('../src/modules/ai-gateway/internal/engines/claude-code'); });

  it('cleans model SVG: no scripts, handlers, foreign content or outside links; sized to the canvas', () => {
    const raw = cc.extractSvg('sure!\n<svg viewBox="0 0 10 10" width="5" onload="x()"><script>evil()</script><rect width="10" height="10" fill="url(#g)" style="fill:url(https://x.test/a)"/><foreignObject><p>x</p></foreignObject><image href="https://x.test/i.png"/><a href="https://x.test"><circle r="2"/></a><use xlink:href="#g"/></svg> bye')!;
    expect(raw.startsWith('<svg')).toBe(true);
    const s = cc.prepareSvg(raw, 108, 192);
    for (const bad of ['<script', 'onload', 'foreignObject', 'x.test', '<image', '<a ']) expect(s).not.toContain(bad);
    expect(s).toContain('fill="url(#g)"');
    expect(s).toContain('xlink:href="#g"');
    expect(s).toMatch(/<svg viewBox="0 0 10 10" xmlns="http:\/\/www.w3.org\/2000\/svg" width="108" height="192" preserveAspectRatio="xMidYMid slice">/);
    expect(() => cc.prepareSvg('<svg><g/></svg>', 10, 10)).toThrow(/no shapes/);
    expect(cc.extractSvg('no drawing here')).toBeNull();
  });

  it('a drawing travels inside its PNG and comes back out; other pictures carry none', () => {
    const svg = '<svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg>';
    const png = cc.pngWithSvg(PLAIN_PNG, svg);
    expect(png.subarray(0, 8).equals(PLAIN_PNG.subarray(0, 8))).toBe(true);
    expect(png.toString('ascii', png.length - 8, png.length - 4)).toBe('IEND');
    expect(cc.svgFromPng(png)).toBe(svg);
    expect(cc.svgFromPng(PLAIN_PNG)).toBeNull();
    expect(cc.svgFromPng(Buffer.from('not a png'))).toBeNull();
  });

  it('maps CLI failures: limits wait, sign-in problems are auth errors, the rest retry', () => {
    expect(cc.claudeCodeError('Claude AI usage limit reached|1767225600')).toMatchObject({ errorClass: 'QuotaError' });
    expect(cc.claudeCodeError("You've hit your limit · resets 3pm")).toMatchObject({ errorClass: 'QuotaError' });
    expect(cc.claudeCodeError('Invalid API key · Please run /login')).toMatchObject({ errorClass: 'AuthError' });
    expect(cc.claudeCodeError('socket hang up')).toMatchObject({ errorClass: 'TransientError' });
  });

  it('under tests only a fake script may run, never an installed CLI', async () => {
    const { config } = await import('../src/platform/config');
    const c = config as { CLAUDE_CODE_BIN?: string };
    const before = c.CLAUDE_CODE_BIN;
    try {
      c.CLAUDE_CODE_BIN = 'C:/Users/x/.local/bin/claude.exe';
      expect(cc.claudeCodeBin()).toBeNull();
      c.CLAUDE_CODE_BIN = undefined;
      expect(cc.claudeCodeBin()).toBeNull();
      c.CLAUDE_CODE_BIN = '/tmp/fake.mjs';
      expect(cc.claudeCodeBin()).toEqual({ cmd: process.execPath, pre: ['/tmp/fake.mjs'] });
    } finally { c.CLAUDE_CODE_BIN = before; }
  });
});

describe('Claude Code switch (AI models)', () => {
  let app: import('@nestjs/common').INestApplication;
  let prisma: import('@prisma/client').PrismaClient;
  let agent: import('supertest').Agent;
  let csrf = '';
  let ws = '';
  let projectId = '';
  let gateway: import('../src/modules/ai-gateway/public').AiGateway;
  const signal = () => new AbortController().signal;
  const text = (user = 'Topic: lamps') => ({ kind: 'text' as const, promptId: 'p', promptVersion: 'p@1', system: 'Answer with JSON only.', user, maxOutTokens: 2000, simulate: () => '{"simulated":true}' });
  const image = (reference?: Buffer) => ({ kind: 'image' as const, prompt: 'A girl with a lamp at night', caption: '', palette: { bg: '#102030', fg: '#ffffff', accent: '#ff8800' }, sceneNo: 1, seed: 's1', width: 108, height: 192, ...(reference ? { reference } : {}) });
  const put = (model: string | null) => agent.put('/api/v1/ai/claude-code').set('X-CSRF-Token', csrf).send({ model });

  beforeAll(async () => {
    process.env.CLAUDE_CODE_BIN = resolve(__dirname, 'fake-claude-code.mjs');
    process.env.FAKE_CLAUDE_LOG = LOG;
    process.env.ANTHROPIC_API_KEY = 'sk-ant-must-not-reach-the-cli';
    writeFileSync(LOG, '');
    jest.resetModules();
    const { Test } = await import('@nestjs/testing');
    const { AppModule } = await import('../src/app.module');
    const { configureHttp } = await import('../src/bootstrap');
    const { hashPassword } = await import('../src/modules/auth/public');
    const { AiGateway } = await import('../src/modules/ai-gateway/public');
    const { resetClaudeCodeProbe } = await import('../src/modules/ai-gateway/internal/engines/claude-code');
    const { PrismaClient } = await import('@prisma/client');
    const request = (await import('supertest')).default;
    resetClaudeCodeProbe();
    prisma = new PrismaClient();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    gateway = app.get(AiGateway);
    ws = (await prisma.workspace.create({ data: { name: 'Claude Code switch' } })).id;
    const email = `cc-${Date.now()}@test.local`;
    const u = await prisma.user.create({ data: { email, name: 'Cody', passwordHash: await hashPassword('correct horse battery staple'), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    const c = await prisma.client.create({ data: { workspaceId: ws, name: 'Lamps' } });
    projectId = (await prisma.project.create({ data: { workspaceId: ws, clientId: c.id, title: 'Lamp story' } })).id;
    agent = request.agent(app.getHttpServer());
    const r = await agent.post('/api/v1/auth/login').set('X-Forwarded-For', '10.77.3.1').send({ email, password: 'correct horse battery staple' });
    csrf = r.body.csrfToken;
  });
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    delete process.env.CLAUDE_CODE_BIN;
    delete process.env.FAKE_CLAUDE_LOG;
    delete process.env.FAKE_CLAUDE_MODE;
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('is off by default: not in any route, its providers say how to turn it on', async () => {
    const r = await agent.get('/api/v1/ai/routes');
    expect(r.body.claudeCode).toMatchObject({ model: null, installed: true, version: expect.stringMatching(/fake/), blocked: null });
    for (const route of r.body.routes) expect(route.order).not.toEqual(expect.arrayContaining(['claude-code']));
    const p = (await agent.get('/api/v1/ai/providers')).body.items.find((x: { id: string }) => x.id === 'claude-code');
    expect(p).toMatchObject({ tier: 'local', key: null, price: { kind: 'free' }, health: { status: 'not_configured', reason: expect.stringMatching(/turned off/) } });
    const res = await gateway.call({ workspaceId: ws, projectId, node: 'script', attempt: 1 }, 'text', text(), signal());
    expect(res.providerId).not.toBe('claude-code');
    expect(calls()).toHaveLength(0);
  });

  it('turned on: first for writing, Motion and pictures; audited; saved routes never hold it', async () => {
    const r = await put('haiku');
    expect(r.status).toBe(200);
    expect(r.body.claudeCode.model).toBe('haiku');
    const order = (cap: string) => r.body.routes.find((x: { capability: string }) => x.capability === cap).order;
    expect(order('text')[0]).toBe('claude-code');
    expect(order('motion_html')[0]).toBe('claude-code');
    expect(order('image')[0]).toBe('claude-code-draw');
    expect(order('speech')).not.toContain('claude-code');
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: 'ai.claude_code.set' } })).toBe(1);
    expect((await put('haiku')).status).toBe(200); // same value: no new audit row
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: 'ai.claude_code.set' } })).toBe(1);

    const saved = await agent.put('/api/v1/ai/routes').set('X-CSRF-Token', csrf).send({ routes: [{ capability: 'text', mode: 'cloud_paid', order: ['claude-code', 'gemini-flash', 'groq-llama'] }] });
    expect(saved.status).toBe(200);
    expect((await prisma.aiRoute.findFirst({ where: { workspaceId: ws, capability: 'text' } }))!.providerIds).toEqual(['gemini-flash', 'groq-llama']);
    expect(saved.body.routes.find((x: { capability: string }) => x.capability === 'text').order).toEqual(['claude-code', 'gemini-flash', 'groq-llama']);
    expect((await agent.put('/api/v1/ai/claude-code').set('X-CSRF-Token', csrf).send({ model: 'gpt' })).status).toBe(400);
  });

  it('writes for real through the CLI (even in simulation mode), with its own login and no tools', async () => {
    const res = await gateway.call({ workspaceId: ws, projectId, node: 'script', attempt: 1 }, 'text', text('Topic: lamps at night'), signal());
    expect(res).toMatchObject({ providerId: 'claude-code', simulated: false, costUsd: 0 });
    expect(JSON.parse(res.data as string)).toEqual({ ok: true, echo: 'Topic: lamps at nigh' });
    expect(res.units).toMatchObject({ tokensIn: 1260, tokensOut: 20 });
    const c = calls().at(-1)!;
    expect(c.stdin).toBe('Topic: lamps at night');
    expect(c.anthropicEnv).toEqual([]);
    expect(arg(c, '--model')).toBe('haiku');
    expect(arg(c, '--system-prompt')).toBe('Answer with JSON only.');
    expect(arg(c, '--tools')).toBe('');
    expect(arg(c, '--setting-sources')).toBe('');
    expect(c.args).toEqual(expect.arrayContaining(['--print', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']));
    expect(c.args).not.toContain('--bare');
    expect(c.cwd).toMatch(/cf-claude-code$/);

    // It beats a project's preferred Motion writer while it is on.
    const m = await gateway.call({ workspaceId: ws, projectId, node: 'video', attempt: 1, prefer: 'claude-sonnet-5-5' }, 'motion_html', text('scene 1'), signal());
    expect(m.providerId).toBe('claude-code');
    const est = await gateway.estimate(ws, ['story', 'image', 'video'], projectId, 'cheap');
    expect(est.lines.find((l) => l.node === 'image')).toMatchObject({ providerId: 'claude-code-draw', costUsd: 0 });
    expect(est.lines.find((l) => l.node === 'story')).toMatchObject({ providerId: 'claude-code', costUsd: 0 });
  });

  it('draws: a cleaned SVG rendered to PNG that carries its source; a reference drawing is copied, other pictures are not', async () => {
    const first = await gateway.call<Buffer>({ workspaceId: ws, projectId, node: 'image', attempt: 1 }, 'image', image(), signal());
    expect(first).toMatchObject({ providerId: 'claude-code-draw', simulated: false, costUsd: 0 });
    const png = first.data;
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    const { svgFromPng } = await import('../src/modules/ai-gateway/internal/engines/claude-code');
    const svg = svgFromPng(png)!;
    expect(svg).toContain('viewBox="0 0 108 192"');
    for (const bad of ['<script', 'onload', 'evil.test', 'foreignObject', '<image']) expect(svg).not.toContain(bad);
    expect(calls().at(-1)!.stdin).not.toMatch(/Character reference/);
    expect(calls().at(-1)!.stdin).toMatch(/viewBox="0 0 108 192"/);

    await gateway.call({ workspaceId: ws, projectId, node: 'image', attempt: 1 }, 'image', image(png), signal());
    const withRef = calls().at(-1)!.stdin;
    expect(withRef).toMatch(/Character reference/);
    expect(withRef).toContain(svg);

    const other = await gateway.call({ workspaceId: ws, projectId, node: 'image', attempt: 1 }, 'image', image(PLAIN_PNG), signal());
    expect(other.providerId).toBe('claude-code-draw');
    expect(calls().at(-1)!.stdin).not.toMatch(/Character reference/);
  });

  it('a limit or a bad answer falls back to the rest of the route and says why', async () => {
    process.env.FAKE_CLAUDE_MODE = 'limit';
    try {
      const res = await gateway.call({ workspaceId: ws, projectId, node: 'script', attempt: 1, label: 'Script generation' }, 'text', text(), signal());
      expect(res.providerId).not.toBe('claude-code');
      expect(res.notes.join(' ')).toMatch(/Claude Code · this laptop failed \(Claude Code limit reached/);
      process.env.FAKE_CLAUDE_MODE = 'nosvg';
      const pic = await gateway.call({ workspaceId: ws, projectId, node: 'image', attempt: 1, label: 'Scene 2 image' }, 'image', image(), signal());
      expect(pic.providerId).not.toBe('claude-code-draw');
      expect(pic.notes.join(' ')).toMatch(/did not answer with an SVG drawing/);
    } finally {
      delete process.env.FAKE_CLAUDE_MODE;
    }
    const { BreakerService } = await import('../src/modules/ai-gateway/internal/state.services');
    const breaker = app.get(BreakerService);
    await breaker.success(ws, 'claude-code');
    await breaker.success(ws, 'claude-code-draw');
  });

  it('turned off: out of every route again, and calls go back to the usual providers', async () => {
    const before = calls().length;
    const r = await put(null);
    expect(r.body.claudeCode.model).toBeNull();
    for (const route of r.body.routes) expect(route.order.some((id: string) => id.startsWith('claude-code'))).toBe(false);
    const res = await gateway.call({ workspaceId: ws, projectId, node: 'script', attempt: 1 }, 'text', text(), signal());
    expect(res.providerId).not.toBe('claude-code');
    expect(calls().length).toBe(before);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: 'ai.claude_code.set' } })).toBe(2);
  });
});
