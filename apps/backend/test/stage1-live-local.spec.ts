/**
 * docs/29 B9: in live mode (AI_SIMULATE=false) a local provider without a real engine on this machine is unavailable,
 * instead of quietly answering with simulated text, images or video. Runs the gateway with fresh modules so the
 * live/GPU flags are read the way production reads them.
 */
describe('B9: local engines in live mode', () => {
  let app: import('@nestjs/common').INestApplication;
  let prisma: import('@prisma/client').PrismaClient;
  let providers: (ws: string) => Promise<{ id: string; health: { status: string; reason: string | null } }[]>;
  let ws = '';
  const saved = { AI_SIMULATE: process.env.AI_SIMULATE, LOCAL_GPU: process.env.LOCAL_GPU, LOCAL_VOICE: process.env.LOCAL_VOICE };
  jest.setTimeout(60_000);

  async function boot(env: Record<string, string>) {
    await app?.close();
    Object.assign(process.env, env);
    jest.resetModules();
    const { Test } = await import('@nestjs/testing');
    const { AppModule } = await import('../src/app.module');
    const { AiGateway } = await import('../src/modules/ai-gateway/public');
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    await app.init();
    const g = app.get(AiGateway) as unknown as { providers: typeof providers };
    providers = (w) => g.providers(w);
  }
  const status = async (id: string) => (await providers(ws)).find((p) => p.id === id)!.health;

  beforeAll(async () => {
    const { PrismaClient } = await import('@prisma/client');
    prisma = new PrismaClient();
    ws = (await prisma.workspace.create({ data: { name: 'B9 live local' } })).id;
  });
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    Object.assign(process.env, saved);
  });

  it('live mode with a GPU: Ollama and ComfyUI have no engine, so they are not offered', async () => {
    await boot({ AI_SIMULATE: 'false', LOCAL_GPU: 'true', LOCAL_VOICE: 'real' });
    for (const id of ['ollama-qwen', 'comfyui-flux', 'comfyui-wan']) {
      expect(await status(id)).toMatchObject({ status: 'not_configured', reason: 'local engine not built yet' });
    }
    // The real CPU voice engines stay available.
    expect((await status('kokoro')).status).toBe('up');
    expect((await status('whisper-cpp')).status).toBe('up');
  });

  it('live mode with the voice engines simulated: Kokoro would be a stand-in, so it is not offered either', async () => {
    await boot({ AI_SIMULATE: 'false', LOCAL_GPU: 'true', LOCAL_VOICE: 'sim' });
    expect((await status('kokoro')).status).toBe('not_configured');
  });

  it('simulation mode is unchanged: local engines are offered (with a GPU)', async () => {
    await boot({ AI_SIMULATE: 'true', LOCAL_GPU: 'true', LOCAL_VOICE: 'sim' });
    expect((await status('ollama-qwen')).status).toBe('up');
    expect((await status('kokoro')).status).toBe('up');
  });
});
