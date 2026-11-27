/**
 * Phase 4 — media storage (real Postgres + RustFS) and the local voice engines in simulation mode.
 * Media: content-addressed put, idempotency, round-trip, signed URLs, the /media/:id/file redirect and its
 * workspace isolation, storage-down → 503. Voice: sim WAV/timings/abort, and the script-word alignment used by the
 * real engine (fed with Whisper-like output, so no models are needed here; scripts/voice-smoke.mjs runs the models).
 */
import { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { configureHttp } from '../src/bootstrap';
import { AuditModule } from '../src/modules/audit/public';
import { AuthModule, hashPassword } from '../src/modules/auth/public';
import { MediaModule, MediaService } from '../src/modules/media/public';
import { alignScript, type AsrChunk } from '../src/modules/ai-gateway/internal/engines/align-words';
import { scriptWords, voiceEngines, wavDurationMs } from '../src/modules/ai-gateway/internal/engines/voice';
import { parseWav } from '../src/modules/ai-gateway/internal/engines/wav';
import { config, localVoiceMode } from '../src/platform/config';
import { AppError } from '../src/platform/errors';
import { AllExceptionsFilter } from '../src/platform/exception.filter';
import { PlatformModule, PrismaService } from '../src/platform/platform.module';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const s3 = new S3Client({
  endpoint: config.S3_ENDPOINT,
  region: config.S3_REGION,
  forcePathStyle: true,
  credentials: { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY },
});
const Bucket = config.S3_BUCKET;
const run = Math.random().toString(36).slice(2, 8);
const key = (k: string) => `media-spec:${run}:${k}`;

let app: INestApplication;
let prisma: PrismaClient;
let media: MediaService;
const workspaces: string[] = [];

async function member(name: string) {
  const ws = await prisma.workspace.create({ data: { name: `Media ${name}` } });
  workspaces.push(ws.id);
  const user = await prisma.user.create({ data: { email: `media-${name}-${run}@test.local`, name: 'Media', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: 'editor' } });
  const agent: TestAgent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.${50 + Math.floor(Math.random() * 150)}.77.${workspaces.length}`).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, workspaceId: ws.id };
}

const objectsUnder = async (prefix: string) =>
  (await s3.send(new ListObjectsV2Command({ Bucket, Prefix: prefix }))).Contents?.map((o) => o.Key!) ?? [];

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({
    imports: [PlatformModule, AuditModule, AuthModule, MediaModule],
    providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
  }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  media = app.get(MediaService);
});

afterAll(async () => {
  for (const ws of workspaces) {
    for (const Key of await objectsUnder(`ws/${ws}/`).catch(() => [])) await s3.send(new DeleteObjectCommand({ Bucket, Key })).catch(() => {});
  }
  s3.destroy();
  await app?.close();
  await prisma?.$disconnect();
});

describe('media storage', () => {
  let a: Awaited<ReturnType<typeof member>>;
  let b: Awaited<ReturnType<typeof member>>;
  const body = Buffer.from(`hello media ${run} ${'x'.repeat(2048)}`);
  let assetId: string;

  beforeAll(async () => {
    a = await member('a');
    b = await member('b');
  });

  it('put stores the object under a content-addressed key and registers a media_assets row', async () => {
    const res = await media.put({ workspaceId: a.workspaceId, kind: 'audio', body, mime: 'audio/wav', durationMs: 1234.4, providerId: 'kokoro', idempotencyKey: key('one') });
    assetId = res.id;
    expect(res.bytes).toBe(body.length);
    expect(res.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(res.storageKey).toBe(`ws/${a.workspaceId}/audio/${res.sha256}.wav`);
    const row = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: res.id } });
    expect(row).toMatchObject({ workspaceId: a.workspaceId, kind: 'audio', mime: 'audio/wav', bytes: body.length, durationMs: 1234, providerId: 'kokoro', sha256: res.sha256 });
    const head = await s3.send(new HeadObjectCommand({ Bucket, Key: res.storageKey }));
    expect(head.ContentLength).toBe(body.length);
    expect(head.ContentType).toBe('audio/wav');
  });

  it('the same idempotency key returns the same asset with no second object; same bytes share one object', async () => {
    const again = await media.put({ workspaceId: a.workspaceId, kind: 'audio', body, mime: 'audio/wav', idempotencyKey: key('one') });
    expect(again.id).toBe(assetId);
    const other = await media.put({ workspaceId: a.workspaceId, kind: 'audio', body, mime: 'audio/wav', idempotencyKey: key('one-copy') });
    expect(other.id).not.toBe(assetId);
    expect(other.storageKey).toBe(again.storageKey);
    expect(await prisma.mediaAsset.count({ where: { idempotencyKey: key('one') } })).toBe(1);
    expect(await objectsUnder(`ws/${a.workspaceId}/audio/`)).toEqual([again.storageKey]);
  });

  it('concurrent puts with one idempotency key resolve to one asset', async () => {
    const input = { workspaceId: a.workspaceId, kind: 'timings' as const, body: Buffer.from('{"words":[]}'), mime: 'application/json', idempotencyKey: key('race') };
    const results = await Promise.all([media.put(input), media.put(input), media.put(input)]);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results[0].storageKey).toMatch(/\.json$/);
  });

  it('an idempotency key owned by another workspace is a conflict, not a leak', async () => {
    await expect(media.put({ workspaceId: b.workspaceId, kind: 'audio', body, mime: 'audio/wav', idempotencyKey: key('one') })).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
  });

  it('getBuffer round-trips the bytes', async () => {
    expect((await media.getBuffer(assetId)).equals(body)).toBe(true);
    await expect(media.getBuffer('00000000-0000-7000-8000-000000000000')).rejects.toMatchObject({ status: 404 });
  });

  it('signedUrl is fetchable and expires', async () => {
    const url = await media.signedUrl(assetId);
    expect(url).toContain('X-Amz-Expires=300');
    const r = await fetch(url);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('audio/wav');
    expect(Buffer.from(await r.arrayBuffer()).equals(body)).toBe(true);
    expect(await media.signedUrl(assetId, 60)).toContain('X-Amz-Expires=60');
    expect(media.fileUrl(assetId)).toBe(`/api/v1/media/${assetId}/file`);
  });

  it('GET /media/:id/file redirects members of the owning workspace to a fresh signed URL', async () => {
    const r = await a.agent.get(`${API}/media/${assetId}/file`);
    expect(r.status).toBe(302);
    expect(r.headers['cache-control']).toContain('no-store');
    expect(r.headers.location).toContain(`${Bucket}/ws/${a.workspaceId}/audio/`);
    const f = await fetch(r.headers.location);
    expect(f.status).toBe(200);
    expect(Buffer.from(await f.arrayBuffer()).equals(body)).toBe(true);
  });

  it('GET /media/:id/file is 404 for another workspace, unknown or malformed ids, and 401 signed out', async () => {
    const other = await b.agent.get(`${API}/media/${assetId}/file`);
    expect(other.status).toBe(404);
    expect(other.body.error.code).toBe('NOT_FOUND');
    expect((await a.agent.get(`${API}/media/00000000-0000-7000-8000-000000000000/file`)).status).toBe(404);
    expect((await a.agent.get(`${API}/media/not-a-uuid/file`)).status).toBe(404);
    expect((await request(app.getHttpServer()).get(`${API}/media/${assetId}/file`)).status).toBe(401);
  });

  it('storage being down is a clean 503 DEPENDENCY_UNAVAILABLE (no crash)', async () => {
    const svc = new MediaService(app.get(PrismaService));
    const internals = svc as unknown as { s3: S3Client; bucketReady: unknown };
    internals.s3.destroy();
    internals.s3 = new S3Client({
      endpoint: 'http://127.0.0.1:1', region: 'us-east-1', forcePathStyle: true, maxAttempts: 1,
      credentials: { accessKeyId: 'x', secretAccessKey: 'y' },
    });
    internals.bucketReady = null;
    const err = await svc.put({ workspaceId: a.workspaceId, kind: 'image', body: Buffer.from('png?'), mime: 'image/png', idempotencyKey: key('down') }).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });
    expect(await prisma.mediaAsset.count({ where: { idempotencyKey: key('down') } })).toBe(0);
    await expect(svc.onModuleInit()).resolves.toBeUndefined(); // startup tolerates storage being down
    svc.onModuleDestroy();
  });
});

describe('voice engines (sim)', () => {
  const engine = voiceEngines('sim');
  const text = 'Phones are the hidden thief of calm mornings. Try this for one week, and notice how different you feel!';
  const n = scriptWords(text).length;
  const live = () => new AbortController().signal;

  it('runs in sim mode under test and is a singleton', () => {
    expect(localVoiceMode).toBe('sim');
    expect(engine.mode).toBe('sim');
    expect(voiceEngines('sim')).toBe(engine);
  });

  it('synthesize returns a 16-bit PCM mono 24 kHz WAV of the estimated speech length, with audible content', async () => {
    expect(n).toBe(19);
    const out = await engine.synthesize({ text, voice: 'af_heart', speed: 1, language: 'en' }, live());
    const info = parseWav(out.wav);
    expect(info).toMatchObject({ format: 1, channels: 1, sampleRate: 24_000, bitsPerSample: 16 });
    expect(out.sampleRate).toBe(24_000);
    expect(out.durationMs).toBe(Math.round((n / 2.5) * 1000));
    expect(wavDurationMs(out.wav)).toBe(out.durationMs);
    let peak = 0;
    for (let i = info.dataOffset; i < info.dataOffset + info.dataBytes; i += 2) peak = Math.max(peak, Math.abs(out.wav.readInt16LE(i)));
    expect(peak).toBeGreaterThan(1000); // audible …
    expect(peak).toBeLessThan(8000); // … but quiet

    const fast = await engine.synthesize({ text, voice: 'af_heart', speed: 2, language: 'en' }, live());
    expect(fast.durationMs).toBe(Math.round((n / 2.5 / 2) * 1000));
    const hi = await engine.synthesize({ text: 'नमस्ते दोस्तों, आज हम बात करेंगे।', voice: 'hf_alpha', speed: 1, language: 'hi' }, live());
    expect(hi.durationMs).toBe(Math.round((6 / 2.2) * 1000));
  });

  it('align returns one timing per script word, script spelling, monotonic, within the WAV duration', async () => {
    const { wav, durationMs } = await engine.synthesize({ text, voice: 'af_heart', speed: 1, language: 'en' }, live());
    const { words } = await engine.align({ wav, text, language: 'en' }, live());
    expect(words.map((w) => w.w)).toEqual(scriptWords(text));
    expect(words[0].w).toBe('Phones');
    expect(words[words.length - 1].w).toBe('feel!');
    words.forEach((w, i) => {
      expect(w.e).toBeGreaterThan(w.s);
      if (i) expect(w.s).toBeGreaterThanOrEqual(words[i - 1].e);
    });
    expect(words[words.length - 1].e).toBeLessThanOrEqual(durationMs / 1000);
  });

  it('honours the AbortSignal', async () => {
    const pre = new AbortController();
    pre.abort();
    await expect(engine.synthesize({ text, voice: 'af_heart', speed: 1, language: 'en' }, pre.signal)).rejects.toThrow();
    const mid = new AbortController();
    const p = engine.synthesize({ text, voice: 'af_heart', speed: 1, language: 'en' }, mid.signal);
    mid.abort(new Error('cancelled'));
    await expect(p).rejects.toThrow('cancelled');
    const { wav } = await engine.synthesize({ text, voice: 'af_heart', speed: 1, language: 'en' }, live());
    const late = new AbortController();
    const q = engine.align({ wav, text, language: 'en' }, late.signal);
    late.abort();
    await expect(q).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('script-word alignment (real engine post-processing)', () => {
  const chunk = (text: string, s: number, e: number): AsrChunk => ({ text, timestamp: [s, e] });
  const check = (text: string, words: { w: string; s: number; e: number }[], dur: number) => {
    expect(words.map((w) => w.w)).toEqual(scriptWords(text));
    words.forEach((w, i) => {
      expect(w.s).toBeLessThanOrEqual(w.e);
      expect(w.e).toBeLessThanOrEqual(dur);
      if (i) expect(w.s).toBeGreaterThanOrEqual(words[i - 1].e);
    });
  };

  it('keeps script words while taking Whisper timings through misspellings and numbers', () => {
    const text = 'Phones are thieves. In 2024, 3,000 people slept 8.5 hours!';
    const chunks = [
      chunk(' Fones', 0.3, 0.7), chunk(' are', 0.7, 0.9), chunk(' thieves.', 0.9, 1.5),
      chunk(' In', 2.0, 2.1), chunk(' twenty', 2.1, 2.4), chunk(' twenty-four,', 2.4, 2.9),
      chunk(' 3000', 3.0, 3.6), chunk(' people', 3.6, 4.0), chunk(' slept', 4.0, 4.3), chunk(' 8.5', 4.3, 4.9), chunk(' hours!', 4.9, 5.4),
    ];
    const words = alignScript(text, chunks, 6);
    check(text, words, 6);
    const at = (w: string) => words.find((x) => x.w === w)!;
    expect(at('Phones')).toMatchObject({ s: 0.3, e: 0.7 });
    expect(at('2024,')).toMatchObject({ s: 2.1, e: 2.9 }); // spread over "twenty twenty-four"
    expect(at('3,000')).toMatchObject({ s: 3.0, e: 3.6 });
    expect(at('8.5')).toMatchObject({ s: 4.3, e: 4.9 });
  });

  it('splits a merged Whisper word and interpolates words Whisper missed', () => {
    const text = 'Wake up every day at the same time, then walk outside.';
    const chunks = [chunk(' Wake', 0, 0.3), chunk(' up', 0.3, 0.5), chunk(' everyday', 0.5, 1.1), chunk(' at', 1.1, 1.2), chunk(' same', 1.4, 1.7), chunk(' time,', 1.7, 2.1), chunk(' walk', 2.6, 2.9), chunk(' outside.', 2.9, 3.5)];
    const words = alignScript(text, chunks, 4);
    check(text, words, 4);
    const at = (w: string) => words.find((x) => x.w === w)!;
    expect(at('every').s).toBeCloseTo(0.5, 2);
    expect(at('day').e).toBeCloseTo(1.1, 2);
    expect(at('every').e).toBeLessThanOrEqual(at('day').s);
    expect(at('the').s).toBeGreaterThanOrEqual(1.2); // missed → between "at" and "same"
    expect(at('the').e).toBeLessThanOrEqual(1.4);
    expect(at('then').s).toBeGreaterThanOrEqual(2.1);
  });

  it('matches Devanagari script words against Whisper output in Urdu script', () => {
    const text = 'नमस्ते दोस्तों! आज हम सुबह बात करेंगे।';
    // Whisper skipped "आज" and split "करेंगे" in two (real whisper-base behaviour on Kokoro Hindi).
    const chunks = [chunk(' نمسطی', 0.4, 1.1), chunk(' دوستوں', 1.1, 1.6), chunk(' ہم', 2.2, 2.4), chunk(' سبح', 2.4, 2.9), chunk(' بات', 3.0, 3.3), chunk(' کریں', 3.3, 3.6), chunk(' گے', 3.6, 3.8)];
    const words = alignScript(text, chunks, 4.2);
    check(text, words, 4.2);
    const at = (w: string) => words.find((x) => x.w === w)!;
    expect(at('नमस्ते')).toMatchObject({ s: 0.4, e: 1.1 });
    expect(at('आज').s).toBeGreaterThanOrEqual(1.6);
    expect(at('आज').e).toBeLessThanOrEqual(2.2);
    expect(at('हम')).toMatchObject({ s: 2.2, e: 2.4 });
    expect(at('सुबह')).toMatchObject({ s: 2.4, e: 2.9 });
    expect(at('करेंगे।').s).toBe(3.3);
    expect(at('करेंगे।').e).toBe(3.8);
  });

  it('falls back to an even spread when Whisper heard nothing usable', () => {
    const text = 'नमस्ते दोस्तों, आज हम बात करेंगे।';
    const words = alignScript(text, [], 3);
    check(text, words, 3);
    expect(words[0].s).toBe(0);
    expect(words[words.length - 1].e).toBe(3);
  });
});
