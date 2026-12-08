/**
 * docs/29 §5.3 Capability Registry, router side: providers are matched on what the call needs (licence, language,
 * vision, character reference) in one place; a reference a provider cannot use is reported, never dropped silently,
 * and providers that can use it go first; a provider failing for several workspaces trips one platform-wide circuit
 * (one probe for everyone, closed for everyone by a success), while rejected keys or quotas never count as an outage.
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { providerDef, type ProviderDef } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { AiGateway } from '../src/modules/ai-gateway/public';
import { fit, rank } from '../src/modules/ai-gateway/internal/capabilities';
import { BreakerService } from '../src/modules/ai-gateway/internal/state.services';
import type { CallRequest } from '../src/modules/ai-gateway/internal/types';
import { config } from '../src/platform/config';

jest.setTimeout(120_000);
const text = (images = 0): CallRequest => ({ kind: 'text', promptId: 'p', promptVersion: 'p@1', system: 's', user: 'u', maxOutTokens: 10, simulate: () => '{}', ...(images ? { images: Array.from({ length: images }, () => ({ mime: 'image/png', data: Buffer.from('x') })) } : {}) } as CallRequest);
const image = (reference?: Buffer): CallRequest => ({ kind: 'image', prompt: 'a barista', caption: 'c', palette: { bg: '#000', fg: '#fff', accent: '#f00' }, sceneNo: 1, seed: 's', width: 108, height: 192, ...(reference ? { reference } : {}) });

describe('fit', () => {
  const flux = providerDef('cloudflare-flux')!;
  it('refuses weights that forbid commercial use, languages it cannot speak, and images it cannot read', () => {
    const dev: ProviderDef = { ...flux, id: 'flux-dev', label: 'FLUX.1 [dev]', licence: { name: 'FLUX.1 [dev] non-commercial', commercial: false } };
    expect(fit(dev, image())).toEqual({ ok: false, reason: 'its licence (FLUX.1 [dev] non-commercial) does not allow commercial use' });
    expect(fit(providerDef('kokoro')!, { kind: 'speech', text: 'hola', voice: 'v', speed: 1, language: 'es' })).toMatchObject({ ok: false, reason: 'does not speak Spanish' });
    expect(fit(providerDef('groq-llama')!, text(1))).toEqual({ ok: false, reason: 'cannot read images' });
    expect(fit(providerDef('gemini-flash')!, text(1))).toMatchObject({ ok: true });
  });

  it('a character reference is preferred: providers that take it rank first; the others say it was not used', () => {
    const withRefs: ProviderDef = { ...flux, id: 'ref-model', label: 'Ref model', features: { references: 4 } };
    expect(fit(withRefs, image(Buffer.from('ref')))).toEqual({ ok: true, note: null, score: 1 });
    expect(fit(flux, image(Buffer.from('ref')))).toMatchObject({ ok: true, score: 0, note: expect.stringMatching(/cannot take the character reference/) });
    expect(fit(flux, image())).toEqual({ ok: true, note: null, score: 0 });
    expect(rank(['a', 'b', 'c', 'd'], (id) => (id === 'c' ? 1 : 0))).toEqual(['c', 'a', 'b', 'd']);
  });
});

describe('gateway and platform-wide breaker', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  let breaker: BreakerService;
  const ws = async (n: string) => (await prisma.workspace.create({ data: { name: `cap-${n}` } })).id;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    breaker = app.get(BreakerService);
  });
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  it('an image call with a reference on a provider that cannot take it says so in the notes', async () => {
    const w = await ws('ref');
    const c = await prisma.client.create({ data: { workspaceId: w, name: 'C' } });
    const p = await prisma.project.create({ data: { workspaceId: w, clientId: c.id, title: 'P', platforms: ['youtube'] } });
    const gw = app.get(AiGateway);
    const r = await gw.call({ workspaceId: w, projectId: p.id, node: 'image', attempt: 1, label: 'Scene 1 image' }, 'image', image(Buffer.from('png')), new AbortController().signal);
    expect(r.notes.join(' ')).toMatch(/Scene 1 image: .* cannot take the character reference/);
    const plain = await gw.call({ workspaceId: w, projectId: p.id, node: 'image', attempt: 1, label: 'Scene 1 image' }, 'image', image(), new AbortController().signal);
    expect(plain.notes.join(' ')).not.toMatch(/reference/);
  });

  it('failures in several workspaces trip one circuit for all; one probe; a success closes it for everyone', async () => {
    const cfg = config as { BREAKER_GLOBAL_WORKSPACES: number };
    const before = cfg.BREAKER_GLOBAL_WORKSPACES;
    cfg.BREAKER_GLOBAL_WORKSPACES = 3;
    const id = 'groq-whisper';
    try {
      const [a, b, c, d] = [await ws('a'), await ws('b'), await ws('c'), await ws('d')];
      await breaker.failure(a, id, 'TransientError');
      await breaker.failure(b, id, 'TransientError');
      expect(await breaker.globalOpen(id)).toBe(false);
      await breaker.failure(c, id, 'TransientError');
      expect(await breaker.globalOpen(id)).toBe(true);
      // d never failed, but the vendor is down for everyone
      expect(await breaker.state(d, id)).toBe('open');
      const probes = await Promise.all([breaker.allow(d, id), breaker.allow(a, id), breaker.allow(b, id)]);
      expect(probes.filter(Boolean)).toHaveLength(1);
      await breaker.success(d, id);
      expect(await breaker.globalOpen(id)).toBe(false);
      expect(await breaker.allow(a, id)).toBe(true);

      // Rejected keys and quotas are each workspace's own problem: never an outage.
      const [e, f, g] = [await ws('e'), await ws('f'), await ws('g')];
      for (const w of [e, f, g]) { await breaker.failure(w, id, 'AuthError'); await breaker.failure(w, id, 'QuotaError'); }
      expect(await breaker.globalOpen(id)).toBe(false);
    } finally {
      cfg.BREAKER_GLOBAL_WORKSPACES = before;
      await breaker.success('cleanup', id);
    }
  });
});
