/**
 * G2 (docs/22): Premium video for real. (1) RenderService.conformClip fits a provider's clip to its scene: size, fps,
 * exact length, no audio; a short clip is slowed before the last frame is held. (2) The Replicate image-to-video
 * adapter against a fake of its API: create → poll → download, cancel on stop, failure classes.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FAKE_JPEG, startFakeVendors } from './fake-vendors';

jest.setTimeout(180_000);
const sig = () => new AbortController().signal;
const WORK = path.join(os.tmpdir(), `cf-g2-${process.pid}`);

describe('G2: conformClip (real ffmpeg)', () => {
  let svc: import('../src/modules/render/public').RenderService;
  let ffmpeg: typeof import('../src/modules/render/internal/ffmpeg');
  /** A test pattern with a tone: `seconds` long at 320×240, 25 fps (a provider's own format). */
  const sourceClip = async (seconds: number) => {
    const dir = fs.mkdtempSync(path.join(WORK, 'src-'));
    await ffmpeg.ffmpeg(['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=f=440',
      '-t', String(seconds), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', 'src.mp4'], { signal: sig(), cwd: dir });
    return fs.readFileSync(path.join(dir, 'src.mp4'));
  };
  const frames = async (mp4: Buffer) => {
    const f = path.join(WORK, `count-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`);
    fs.writeFileSync(f, mp4);
    return ffmpeg.countFrames(f, sig());
  };

  beforeAll(async () => {
    fs.mkdirSync(WORK, { recursive: true });
    const { RenderService } = await import('../src/modules/render/public');
    ffmpeg = await import('../src/modules/render/internal/ffmpeg');
    svc = new RenderService({ workDir: WORK, concurrency: 2, motionPages: 1 });
    await svc.onModuleInit();
  });
  afterAll(async () => { await svc?.onModuleDestroy(); fs.rmSync(WORK, { recursive: true, force: true }); });

  it('a 2 s clip for a 3 s scene: scene size and fps, exactly 90 frames, no audio', async () => {
    const out = await svc.conformClip(await sourceClip(2), { durationMs: 3000, width: 180, height: 320, fps: 30 }, sig());
    const p = await svc.probe(out);
    expect(p).toMatchObject({ width: 180, height: 320, fps: 30, audioCodec: null });
    expect(await frames(out)).toBe(90);
  });

  it('a longer clip is trimmed to the scene (4 s → 2 s = 60 frames)', async () => {
    const out = await svc.conformClip(await sourceClip(4), { durationMs: 2000, width: 180, height: 320, fps: 30 }, sig());
    expect(await frames(out)).toBe(60);
  });

  it('a short clip moves the whole scene: slowed (≤ 1.6×), so the last frames are not one frozen picture', async () => {
    // 2 s → 3 s needs 1.5× (within the limit): the last 0.5 s must still change frame to frame.
    const out = await svc.conformClip(await sourceClip(2), { durationMs: 3000, width: 180, height: 320, fps: 30 }, sig());
    const a = await svc.thumbnail(out, { atMs: 2600 });
    const b = await svc.thumbnail(out, { atMs: 2950 });
    expect(a.equals(b)).toBe(false);
  });

  it('bytes that are not a video are a PermanentError', async () => {
    await expect(svc.conformClip(Buffer.from('not a video at all'), { durationMs: 1000, width: 180, height: 320, fps: 30 }, sig())).rejects.toMatchObject({ errorClass: 'PermanentError' });
  });
});

describe('G2: stock footage (FR-VID-02) search, choice and adapters (fake APIs)', () => {
  type Fake = ReturnType<typeof startFakeVendors>;
  let fake: Fake;
  let http: typeof import('../src/modules/ai-gateway/internal/http');
  let stock: typeof import('../src/modules/ai-gateway/internal/stock');
  const CLIP = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(3000, 3)]);
  beforeAll(async () => {
    fake = startFakeVendors();
    http = await import('../src/modules/ai-gateway/internal/http');
    stock = await import('../src/modules/ai-gateway/internal/stock');
    http.setVendorFetchForTests(fake.fetch);
  });
  afterAll(() => http.setVendorFetchForTests(undefined));
  beforeEach(() => fake.reset());

  it('stockQuery keeps the concrete words of an image prompt and drops camera/style words', () => {
    expect(stock.stockQuery('Cinematic close-up shot of a barista pouring latte art, warm soft lighting, 4k, shallow depth of field')).toBe('barista pouring latte art');
    expect(stock.stockQuery('…')).toBe('');
  });

  it('pickClip: portrait first, long enough (or within the 1.6× slow-down), then the smallest sharp file', () => {
    const c = (durationS: number, files: [number, number][], page = `p${durationS}`) => ({ pageUrl: page, author: 'A', durationS, files: files.map(([width, height]) => ({ url: `${page}-${width}x${height}`, width, height })) });
    // An 8 s scene needs ≥ 5 s of footage. The 3 s clip is too short; the landscape one loses to any portrait file.
    const pick = stock.pickClip([c(3, [[1080, 1920]]), c(12, [[3840, 2160]]), c(9, [[2160, 3840], [1080, 1920], [540, 960]])], 8000);
    expect(pick?.f.url).toBe('p9-1080x1920');
    expect(stock.pickClip([c(2, [[1080, 1920]])], 8000)).toBeNull();
    // Nothing portrait: the sharpest landscape file is still usable (cropped).
    expect(stock.pickClip([c(10, [[640, 360], [1920, 1080]])], 6000)?.f.url).toBe('p10-1920x1080');
  });

  it('Pexels: portrait search with the key in the Authorization header; downloads the chosen file; source and licence kept', async () => {
    fake.reply((r) => {
      if (r.vendor === 'pexels' && r.path.startsWith('/videos/search')) return { json: { videos: [
        { url: 'https://www.pexels.com/video/latte-1/', duration: 4, user: { name: 'Short Clip' }, video_files: [{ link: 'https://videos.pexels.com/short.mp4', width: 1080, height: 1920, file_type: 'video/mp4' }] },
        { url: 'https://www.pexels.com/video/latte-2/', duration: 14, user: { name: 'Ana Barista' }, video_files: [
          { link: 'https://videos.pexels.com/2-uhd.mp4', width: 2160, height: 3840, file_type: 'video/mp4' },
          { link: 'https://videos.pexels.com/2-hd.mp4', width: 1080, height: 1920, file_type: 'video/mp4' },
        ] },
      ] } };
      if (r.url === 'https://videos.pexels.com/2-hd.mp4') return { bytes: CLIP };
      return undefined;
    });
    const r = await stock.pexelsAdapter().stock({ query: 'barista latte', durationMs: 7500 }, 'pexels-key-1', sig());
    expect(r.data).toMatchObject({ sourceUrl: 'https://www.pexels.com/video/latte-2/', author: 'Ana Barista', licence: 'Pexels License', widthPx: 1080, heightPx: 1920 });
    expect(r.data!.mp4.equals(CLIP)).toBe(true);
    const search = fake.requests[0]!;
    expect(search.headers.authorization).toBe('pexels-key-1');
    expect(search.path).toMatch(/query=barista\+latte/);
    expect(search.path).toMatch(/orientation=portrait/);
  });

  it('no usable match is not an error: data is null (the scene falls back to Ken Burns)', async () => {
    fake.reply((r) => (r.vendor === 'pexels' ? { json: { videos: [] } } : undefined));
    await expect(stock.pexelsAdapter().stock({ query: 'zzz', durationMs: 5000 }, 'k', sig())).resolves.toEqual({ data: null, units: { searches: 1 } });
  });

  it('Pixabay: key in the query string, safe search on; a rejected key never shows the key in the error', async () => {
    fake.reply((r) => {
      if (r.url === 'https://cdn.pixabay.com/large.mp4') return { bytes: CLIP };
      if (r.vendor === 'pixabay') return { json: { hits: [{ pageURL: 'https://pixabay.com/videos/coffee-9/', duration: 20, user: 'Pix', videos: {
        large: { url: 'https://cdn.pixabay.com/large.mp4', width: 1920, height: 1080 },
        medium: { url: 'https://cdn.pixabay.com/medium.mp4', width: 1280, height: 720 },
      } }] } };
      return undefined;
    });
    const r = await stock.pixabayAdapter().stock({ query: 'coffee', durationMs: 6000 }, 'PIXA-SECRET', sig());
    expect(r.data).toMatchObject({ sourceUrl: 'https://pixabay.com/videos/coffee-9/', licence: 'Pixabay Content License', widthPx: 1920 });
    expect(fake.requests[0]!.path).toMatch(/key=PIXA-SECRET.*safesearch=true|safesearch=true.*key=PIXA-SECRET/);
    fake.reply(() => ({ status: 400, json: { message: '[ERROR 400] Invalid or missing API key' } }));
    const e = await stock.pixabayAdapter().stock({ query: 'coffee', durationMs: 6000 }, 'PIXA-SECRET', sig()).catch((x: Error) => x);
    expect((e as Error).message).not.toContain('PIXA-SECRET');
  });
});

describe('G2: Replicate image-to-video adapter (fake API)', () => {
  type Fake = ReturnType<typeof startFakeVendors>;
  let fake: Fake;
  let http: typeof import('../src/modules/ai-gateway/internal/http');
  let replicate: typeof import('../src/modules/ai-gateway/internal/replicate');
  const CLIP = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(4000, 7)]);
  const input = { png: FAKE_JPEG, prompt: 'Steam rising from a latte', durationMs: 4500, width: 1080, height: 1920, fps: 30, seed: 'replicate-wan|s1' };
  const pred = (status: string, extra: Record<string, unknown> = {}) => ({
    id: 'p1', status, urls: { get: 'https://api.replicate.com/v1/predictions/p1', cancel: 'https://api.replicate.com/v1/predictions/p1/cancel' }, ...extra,
  });

  beforeAll(async () => {
    fake = startFakeVendors();
    http = await import('../src/modules/ai-gateway/internal/http');
    replicate = await import('../src/modules/ai-gateway/internal/replicate');
    http.setVendorFetchForTests(fake.fetch);
    replicate.setReplicatePollForTests(5);
  });
  afterAll(() => { http.setVendorFetchForTests(undefined); replicate.setReplicatePollForTests(3000); });
  beforeEach(() => fake.reset());

  it('creates an image-to-video prediction, polls until it succeeds, downloads the clip and bills the clip seconds', async () => {
    let polls = 0;
    fake.reply((r) => {
      if (r.method === 'POST' && r.path.endsWith('/predictions')) return { json: pred('starting') };
      if (r.path === '/v1/predictions/p1') return { json: ++polls < 3 ? pred('processing') : pred('succeeded', { output: 'https://replicate.delivery/x/out.mp4', metrics: { predict_time: 41.5 } }) };
      if (r.url.startsWith('https://replicate.delivery/')) return { bytes: CLIP };
      return undefined;
    });
    const r = await replicate.replicateVideoAdapter().video!(input, 'r8_test', sig());
    expect(r.data.equals(CLIP)).toBe(true);
    expect(r.units).toEqual({ seconds: 4.5, predictSeconds: 41.5 });
    const create = fake.requests[0]!;
    expect(create).toMatchObject({ vendor: 'replicate', method: 'POST', path: '/v1/models/wan-video/wan-2.1-i2v-480p/predictions', headers: { authorization: 'Bearer r8_test', prefer: 'wait=30' } });
    expect(create.body).toMatchObject({ input: { prompt: 'Steam rising from a latte', image: `data:image/jpeg;base64,${FAKE_JPEG.toString('base64')}` } });
    expect(polls).toBe(3);
    // The download carries no Replicate key (it goes to the delivery CDN).
    expect(fake.requests.at(-1)!.headers.authorization).toBeUndefined();
  });

  it('a stopped run cancels the prediction so it stops billing', async () => {
    const ac = new AbortController();
    fake.reply((r) => {
      if (r.method === 'POST' && r.path.endsWith('/predictions')) return { json: pred('starting') };
      if (r.path === '/v1/predictions/p1') { ac.abort(); return { json: pred('processing') }; }
      return undefined;
    });
    await expect(replicate.replicateVideoAdapter().video!(input, 'r8_test', ac.signal)).rejects.toBeDefined();
    expect(fake.requests.some((r) => r.method === 'POST' && r.path === '/v1/predictions/p1/cancel')).toBe(true);
  });

  it('a safety refusal is BadOutputError (next provider); another failure is TransientError (retry); no output is BadOutputError', async () => {
    const run = () => replicate.replicateVideoAdapter().video!(input, 'k', sig());
    fake.reply((r) => (r.method === 'POST' ? { json: pred('failed', { error: 'NSFW content detected in the input image' }) } : undefined));
    await expect(run()).rejects.toMatchObject({ errorClass: 'BadOutputError', message: expect.stringMatching(/NSFW/) });
    fake.reply((r) => (r.method === 'POST' ? { json: pred('failed', { error: 'CUDA out of memory' }) } : undefined));
    await expect(run()).rejects.toMatchObject({ errorClass: 'TransientError' });
    fake.reply((r) => (r.method === 'POST' ? { json: pred('succeeded', { output: null }) } : undefined));
    await expect(run()).rejects.toMatchObject({ errorClass: 'BadOutputError' });
    fake.reply(() => ({ status: 402, json: { detail: 'You have insufficient credit' } }));
    await expect(run()).rejects.toMatchObject({ errorClass: 'PermanentError', message: expect.stringMatching(/insufficient credit/) });
  });

  it('test(key) reads the account', async () => {
    await expect(replicate.replicateVideoAdapter().test('r8_test', sig())).resolves.toBeUndefined();
    expect(fake.requests.at(-1)).toMatchObject({ method: 'GET', path: '/v1/account' });
  });
});
