/**
 * docs/34 Phase 1: the video style catalog (12 styles × 3 tiers), style routing, IP-safe prompts, and the fal.ai
 * adapters (queue submit → poll → result → download, cancel on stop, error classes) against a local fake.
 * Pure unit tests: no database, no network.
 */
import {
  BANNED_STYLE_TERMS, CAPTION_STYLE_IDS, MUSIC_TRACK_IDS, PROVIDERS, QUALITY_TIERS, VIDEO_STYLES, VIDEO_STYLE_IDS,
  keySiblings, providerDef, resolveStyleRoute, styleTermProblems, videoStyleDef,
} from '@cf/shared';
import { FAKE_JPEG, startFakeVendors } from './fake-vendors';

const sig = () => new AbortController().signal;

describe('docs/34: style catalog', () => {
  it('has the 12 launch styles, each once, with a recipe, caption style and music the renderer knows', () => {
    expect(VIDEO_STYLES.map((s) => s.id).sort()).toEqual([...VIDEO_STYLE_IDS].sort());
    for (const s of VIDEO_STYLES) {
      expect(CAPTION_STYLE_IDS).toContain(s.recipe.captionStyle);
      expect(MUSIC_TRACK_IDS).toContain(s.recipe.music);
      expect(s.version).toBeGreaterThanOrEqual(1);
      if (s.id !== 'motion_graphics') expect(s.recipe.stylePrompt.length).toBeGreaterThan(20);
    }
  });

  it('every tier names real providers with the right capability, and the lane matches the lists', () => {
    for (const s of VIDEO_STYLES) {
      for (const t of QUALITY_TIERS) {
        const plan = s.tiers[t];
        for (const id of plan.image) expect([s.id, t, id, providerDef(id)?.capabilities.includes('image')]).toEqual([s.id, t, id, true]);
        for (const id of plan.video) expect([s.id, t, id, providerDef(id)?.capabilities.includes('video')]).toEqual([s.id, t, id, true]);
        if (plan.lane === 'ai_video') { expect(plan.video.length).toBeGreaterThan(0); expect(plan.heroSeconds).toBeGreaterThan(0); }
        else { expect(plan.video).toEqual([]); expect(plan.heroSeconds).toBe(0); }
        if (plan.lane === 'code') expect(plan.image).toEqual([]);
      }
      // Standard never spends on AI video (it rides the plan's video quota, docs/34 §2).
      expect(s.tiers.standard.lane).not.toBe('ai_video');
    }
  });

  it('realistic needs AI video on Pro and Ultra and always carries the AI label; sketch is code at every tier', () => {
    expect(videoStyleDef('realistic_cinematic')).toMatchObject({ alwaysAiLabel: true, tiers: { pro: { lane: 'ai_video' }, ultra: { lane: 'ai_video' } } });
    for (const t of QUALITY_TIERS) expect(videoStyleDef('sketch_whiteboard')!.tiers[t].lane).toBe('code');
    expect(videoStyleDef('claymation')!.postFx).toContain('frame_step_12');
  });

  it('every style prompt is IP-safe (no studio, brand or franchise names)', () => {
    for (const s of VIDEO_STYLES) {
      const text = [s.label, s.description, ...Object.values(s.recipe)].join(' ');
      expect([s.id, styleTermProblems(text)]).toEqual([s.id, []]);
    }
  });

  it('styleTermProblems finds whole-word brand names in any case, and ignores look-alike words', () => {
    expect(styleTermProblems('In the style of Pixar and LEGO bricks')).toEqual(['pixar', 'lego']);
    expect(styleTermProblems('a Studio Ghibli sky')).toEqual(['ghibli']);
    expect(styleTermProblems('legond marvellous disneyesque')).toEqual([]);
    expect(BANNED_STYLE_TERMS.length).toBeGreaterThan(20);
  });
});

describe('docs/34: resolveStyleRoute', () => {
  it('Pro claymation: AI video on 20 s of a 60 s video, mid-band models first, keyframes that take a LoRA', () => {
    const r = resolveStyleRoute('claymation', 'pro');
    expect(r).toMatchObject({ style: 'claymation', tier: 'pro', downgraded: false, lane: 'ai_video', heroSeconds: 20, kit: 'parallax_layers' });
    expect(r.video[0]).toBe('fal-kling-std');
    expect(r.image[0]).toBe('fal-flux-kontext-lora');
  });

  it('hero seconds scale with the video length, the slider overrides them, and they never exceed the video', () => {
    expect(resolveStyleRoute('anime', 'ultra', { durationS: 30 }).heroSeconds).toBe(20);
    expect(resolveStyleRoute('anime', 'pro', { durationS: 30, heroSeconds: 12 }).heroSeconds).toBe(12);
    expect(resolveStyleRoute('anime', 'pro', { durationS: 15, heroSeconds: 90 }).heroSeconds).toBe(15);
    expect(resolveStyleRoute('sketch_whiteboard', 'ultra', { heroSeconds: 30 }).heroSeconds).toBe(0);
  });

  it('a tier the plan does not allow is lowered to the best allowed one', () => {
    expect(resolveStyleRoute('3d_animation', 'ultra', { allowedTiers: ['standard', 'pro'] })).toMatchObject({ tier: 'pro', requestedTier: 'ultra', downgraded: true, lane: 'ai_video' });
    expect(resolveStyleRoute('3d_animation', 'ultra', { allowedTiers: ['standard'] })).toMatchObject({ tier: 'standard', downgraded: true, lane: 'hybrid', video: [], heroSeconds: 0 });
  });

  it('returns copies: changing a route never changes the catalog', () => {
    const r = resolveStyleRoute('anime', 'pro');
    r.video.length = 0;
    expect(resolveStyleRoute('anime', 'pro').video.length).toBeGreaterThan(0);
  });

  it('unknown style throws', () => {
    expect(() => resolveStyleRoute('watercolour' as never, 'pro')).toThrow(/Unknown video style/);
  });
});

describe('docs/34: fal catalog entries', () => {
  it('all fal models share one key group and are commercial, paid, priced', () => {
    const fal = PROVIDERS.filter((p) => p.vendor === 'fal.ai');
    expect(fal.length).toBeGreaterThanOrEqual(11);
    for (const p of fal) {
      expect(p).toMatchObject({ keyGroup: 'fal', tier: 'cloud_paid', licence: { commercial: true } });
      expect(p.price.kind === 'per_image' || p.price.kind === 'per_second').toBe(true);
    }
    expect(keySiblings('fal-veo').sort()).toEqual(fal.map((p) => p.id).sort());
    expect(keySiblings('cloudflare-flux')).toEqual(['cloudflare-flux']);
    for (const p of fal.filter((x) => x.capabilities.includes('video'))) expect(p.features).toMatchObject({ i2v: true, band: expect.any(String) });
  });
});

describe('docs/34: fal.ai adapters (fake queue API)', () => {
  type Fake = ReturnType<typeof startFakeVendors>;
  let fake: Fake;
  let http: typeof import('../src/modules/ai-gateway/internal/http');
  let fal: typeof import('../src/modules/ai-gateway/internal/fal');
  const CLIP = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(4000, 7)]);
  const Q = 'https://queue.fal.run/fal-ai/kling-video/requests/r1';
  const submit = { request_id: 'r1', status_url: `${Q}/status`, response_url: Q, cancel_url: `${Q}/cancel` };
  const video = { png: FAKE_JPEG, prompt: 'A clay fox waves', durationMs: 6200, width: 1080, height: 1920, fps: 30, seed: 'fal-kling-std|s1', negativePrompt: 'text, watermark' };

  beforeAll(async () => {
    fake = startFakeVendors();
    http = await import('../src/modules/ai-gateway/internal/http');
    fal = await import('../src/modules/ai-gateway/internal/fal');
    http.setVendorFetchForTests(fake.fetch);
    fal.setFalPollForTests(5);
  });
  afterAll(() => { http.setVendorFetchForTests(undefined); fal.setFalPollForTests(3000); });
  beforeEach(() => fake.reset());

  it('pickDuration: shortest allowed length covering the scene, else the longest', () => {
    expect(fal.pickDuration([5, 10], 4000)).toBe(5);
    expect(fal.pickDuration([5, 10], 6200)).toBe(10);
    expect(fal.pickDuration([4, 6, 8], 12_000)).toBe(8);
  });

  it('video: submits image-to-video, polls to COMPLETED, downloads the clip and bills the seconds fal makes', async () => {
    let polls = 0;
    fake.reply((r) => {
      if (r.method === 'POST') return { json: submit };
      if (r.url === `${Q}/status`) return { json: { status: ++polls < 3 ? 'IN_PROGRESS' : 'COMPLETED' } };
      if (r.url === Q) return { json: { video: { url: 'https://v3.fal.media/files/out.mp4' } } };
      if (r.url.startsWith('https://v3.fal.media/')) return { bytes: CLIP };
      return undefined;
    });
    const r = await fal.falVideoAdapter('fal-kling-std').video!(video, 'fal_test', sig());
    expect(r.data.equals(CLIP)).toBe(true);
    expect(r.units).toEqual({ seconds: 10 });
    const create = fake.requests[0]!;
    expect(create).toMatchObject({ vendor: 'fal', method: 'POST', path: '/fal-ai/kling-video/v3/standard/image-to-video', headers: { authorization: 'Key fal_test' } });
    expect(create.body).toMatchObject({ prompt: 'A clay fox waves', duration: '10', aspect_ratio: '9:16', negative_prompt: 'text, watermark', image_url: `data:image/jpeg;base64,${FAKE_JPEG.toString('base64')}` });
    expect(polls).toBe(3);
    expect(fake.requests.at(-1)!.headers.authorization).toBeUndefined(); // the CDN download carries no key
  });

  it('Veo: duration as "6s", sound switched off, no negative prompt where the model has none', async () => {
    fake.reply((r) => (r.method === 'POST' ? { json: submit } : r.url.endsWith('/status') ? { json: { status: 'COMPLETED' } } : r.url === Q ? { json: { video: { url: 'https://v3.fal.media/a.mp4' } } } : { bytes: CLIP }));
    await fal.falVideoAdapter('fal-veo').video!({ ...video, durationMs: 5000 }, 'k', sig());
    expect(fake.requests[0]!.body).toMatchObject({ duration: '6s', generate_audio: false, negative_prompt: 'text, watermark' });
    fake.reset();
    fake.reply((r) => (r.method === 'POST' ? { json: submit } : r.url.endsWith('/status') ? { json: { status: 'COMPLETED' } } : r.url === Q ? { json: { video: { url: 'https://v3.fal.media/a.mp4' } } } : { bytes: CLIP }));
    await fal.falVideoAdapter('fal-hailuo').video!(video, 'k', sig());
    expect(fake.requests[0]!.body!.negative_prompt).toBeUndefined();
  });

  it('a stopped run cancels the request so it stops billing', async () => {
    const ac = new AbortController();
    fake.reply((r) => {
      if (r.method === 'POST') return { json: submit };
      if (r.url === `${Q}/status`) { ac.abort(); return { json: { status: 'IN_QUEUE' } }; }
      return undefined;
    });
    await expect(fal.falVideoAdapter('fal-wan').video!(video, 'k', ac.signal)).rejects.toBeDefined();
    expect(fake.requests.some((r) => r.method === 'PUT' && r.url === `${Q}/cancel`)).toBe(true);
  });

  it('error classes: content refusal → BadOutputError, server failure → TransientError, bad key → AuthError, no output → BadOutputError', async () => {
    const run = () => fal.falVideoAdapter('fal-kling-pro').video!(video, 'k', sig());
    const flow = (result: { status?: number; json: unknown }) => fake.reply((r) => (r.method === 'POST' ? { json: submit } : r.url.endsWith('/status') ? { json: { status: 'COMPLETED' } } : r.url === Q ? result : undefined));
    flow({ status: 422, json: { detail: [{ msg: 'Content policy violation: flagged' }] } });
    await expect(run()).rejects.toMatchObject({ errorClass: 'BadOutputError' });
    flow({ status: 500, json: { detail: 'GPU worker crashed' } });
    await expect(run()).rejects.toMatchObject({ errorClass: 'TransientError' });
    flow({ json: {} });
    await expect(run()).rejects.toMatchObject({ errorClass: 'BadOutputError' });
    fake.reply(() => ({ status: 401, json: { detail: 'Invalid key' } }));
    await expect(run()).rejects.toMatchObject({ errorClass: 'AuthError' });
  });

  it('image: Kontext uses text-to-image without a reference and the edit endpoint with one; LoRA only where supported', async () => {
    const ok = (r: { method: string; url: string }) => (r.method === 'POST' ? { json: submit } : r.url.endsWith('/status') ? { json: { status: 'COMPLETED' } } : r.url === Q ? { json: { images: [{ url: 'https://v3.fal.media/i.jpg' }] } } : { bytes: FAKE_JPEG });
    const img = { prompt: 'clay fox', width: 1080, height: 1920, seed: 'x|1', negativePrompt: 'text', lora: { url: 'https://example.com/clay.safetensors', scale: 0.8 } };
    fake.reply(ok);
    const a = await fal.falImageAdapter('fal-flux-kontext-pro').image!(img, 'k', sig());
    expect(a.units).toEqual({ images: 1 });
    expect(fake.requests[0]).toMatchObject({ path: '/fal-ai/flux-pro/kontext/text-to-image' });
    expect(fake.requests[0]!.body!.loras).toBeUndefined();
    fake.reset(); fake.reply(ok);
    await fal.falImageAdapter('fal-flux-kontext-lora').image!({ ...img, reference: FAKE_JPEG }, 'k', sig());
    expect(fake.requests[0]).toMatchObject({ path: '/fal-ai/flux-kontext-lora' });
    expect(fake.requests[0]!.body).toMatchObject({ image_url: expect.stringMatching(/^data:image\/jpeg;base64,/), loras: [{ path: 'https://example.com/clay.safetensors', scale: 0.8 }], image_size: { width: 1080, height: 1920 } });
  });

  it('image: an NSFW flag is BadOutputError', async () => {
    fake.reply((r) => (r.method === 'POST' ? { json: submit } : r.url.endsWith('/status') ? { json: { status: 'COMPLETED' } } : { json: { images: [{ url: 'https://v3.fal.media/i.jpg' }], has_nsfw_concepts: [true] } }));
    await expect(fal.falImageAdapter('fal-flux').image!({ prompt: 'x', width: 64, height: 64, seed: 's' }, 'k', sig())).rejects.toMatchObject({ errorClass: 'BadOutputError' });
  });

  it('test(key): a 404 for an unknown request proves the key; 401 is AuthError', async () => {
    fake.reply(() => ({ status: 404, json: { detail: 'Request not found' } }));
    await expect(fal.falVideoAdapter('fal-veo').test('k', sig())).resolves.toBeUndefined();
    fake.reply(() => ({ status: 401, json: { detail: 'bad key' } }));
    await expect(fal.falVideoAdapter('fal-veo').test('k', sig())).rejects.toMatchObject({ errorClass: 'AuthError' });
  });
});
