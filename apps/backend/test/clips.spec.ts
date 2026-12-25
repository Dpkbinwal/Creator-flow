/**
 * docs/38 §3.2 Clip finder: an uploaded long video → transcript (simulated ASR on the `transcribe` route) → moments
 * ranked best-first → two moments made into 9:16 shorts, each a video in the project with a playable master media
 * version and a pending approval. Links: YouTube (and other video sites) are refused with SOURCE_UNSUPPORTED, private
 * addresses are refused, and another workspace can neither see nor use a source.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import type { ClipSourceDetail } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { RenderService } from '../src/modules/render/public';
import { FFMPEG_PATH } from '../src/modules/render/internal/ffmpeg';
import { buildSentences, candidateWindows, rankMomentsPrompt, toMoments } from '../src/modules/clips/internal/moments';

const API = '/api/v1';
const PW = 'correct horse battery staple';
jest.setTimeout(180_000);
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.73.${ipSeq++}`;

interface S { agent: TestAgent; csrf: string; userId: string }
let app: INestApplication;
let prisma: PrismaClient;
let dir: string;
let fixture: Buffer;

async function login(email: string): Promise<S> {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, userId: r.body.id };
}
async function member(workspaceId: string, role: 'owner' | 'admin' | 'editor' = 'owner'): Promise<S> {
  const email = `clip-${randomUUID().slice(0, 8)}@test.local`;
  const u = await prisma.user.create({ data: { email, name: `Clip ${email.slice(5, 9)}`, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: u.id, role } });
  return login(email);
}
async function workspace() {
  const ws = await prisma.workspace.create({ data: { name: `Clips ${randomUUID().slice(0, 6)}` } });
  const c = await prisma.client.create({ data: { workspaceId: ws.id, name: 'Founder Podcast' } });
  const p = await prisma.project.create({ data: { workspaceId: ws.id, clientId: c.id, title: 'Podcast shorts' } });
  return { ws: ws.id, clientId: c.id, projectId: p.id };
}
const post = (s: S, p: string, body: object) => s.agent.post(`${API}${p}`).set('X-CSRF-Token', s.csrf).send(body);
const upload = (s: S, buf: Buffer, name = 'episode-42.mp4') =>
  s.agent.post(`${API}/media/uploads?filename=${name}`).set('X-CSRF-Token', s.csrf).set('Content-Type', 'video/mp4').send(buf);

async function waitFor(s: S, id: string, done: (d: ClipSourceDetail) => boolean, ms = 120_000): Promise<ClipSourceDetail> {
  const until = Date.now() + ms;
  let last: ClipSourceDetail | null = null;
  while (Date.now() < until) {
    const r = await s.agent.get(`${API}/clips/sources/${id}`);
    expect(r.status).toBe(200);
    last = r.body as ClipSourceDetail;
    if (done(last)) return last;
    await new Promise((x) => setTimeout(x, 300));
  }
  throw new Error(`timed out; last state ${JSON.stringify({ status: last?.status, error: last?.error, moments: last?.candidates.map((c) => [c.makeStatus, c.makeError]) })}`);
}

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  // A 16 s "long video": a wide 16:9 test picture with a tone (the simulated transcript stands in for speech).
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-clips-'));
  const out = path.join(dir, 'episode.mp4');
  execFileSync(FFMPEG_PATH, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=f=300:sample_rate=48000',
    '-t', '16', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out]);
  fixture = fs.readFileSync(out);
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

describe('moment ranking (pure)', () => {
  it('cuts on sentence boundaries and keeps the model inside its windows', () => {
    const words = 'Why did we stop? We lost forty lakh. Then it doubled. The end.'.split(' ').map((w, k) => ({ w, s: k * 2, e: k * 2 + 1.5 }));
    const sentences = buildSentences(words);
    expect(sentences.map((s) => s.text)).toEqual(['Why did we stop?', 'We lost forty lakh.', 'Then it doubled.', 'The end.']);
    const windows = candidateWindows(sentences, 26_000);
    expect(windows.length).toBeGreaterThan(0);
    for (const w of windows) expect([w.startMs, w.endMs]).toEqual([sentences[w.from]!.startMs, sentences[w.to]!.endMs]);
    const input = { title: 't', durationMs: 26_000, windows, sentences };
    // A sub-range outside the window is pulled back inside it; an unknown window is dropped.
    const m = toMoments({ moments: [{ window: windows[0]!.id, fromSentence: 99, toSentence: 99, title: 'T', hook: 'H', reason: 'R', score: 80 }, { window: 999, title: 'x', hook: 'x', reason: 'x', score: 99 }] }, input);
    expect(m).toHaveLength(1);
    expect(m[0]!.startMs).toBe(windows[0]!.startMs);
    expect(rankMomentsPrompt.render(input)).toContain('<transcript>');
  });
});

describe('cutting a short', () => {
  it('every reframe mode gives a 9:16 H.264/AAC file of the moment, with or without captions', async () => {
    const render = app.get(RenderService);
    const src = path.join(dir, 'episode.mp4');
    const words = [{ w: 'We', s: 0.2, e: 0.5 }, { w: 'stopped', s: 0.6, e: 1.0 }, { w: 'ads.', s: 1.1, e: 1.6 }];
    for (const [mode, style] of [['centre', 'clean'], ['split', 'karaoke'], ['track', null]] as const) {
      const out = path.join(dir, `cut-${mode}.mp4`);
      const ass = style ? render.captionsAss({ words, width: 108, height: 192, durationMs: 2500, style }) : null;
      const r = await render.cutShort(src, out, { startMs: 3000, endMs: 5500, width: 108, height: 192, fps: 30, mode, captionsAss: ass }, new AbortController().signal);
      const p = await render.probePath(out);
      expect({ mode, w: p.width, h: p.height, v: p.videoCodec, a: !!p.audioCodec }).toEqual({ mode, w: 108, h: 192, v: 'h264', a: true });
      expect(Math.abs(r.durationMs - 2500)).toBeLessThan(200);
    }
  });
});

describe('Clip finder', () => {
  let t: Awaited<ReturnType<typeof workspace>>;
  let owner: S;
  let source: ClipSourceDetail;

  beforeAll(async () => {
    t = await workspace();
    owner = await member(t.ws);
  });

  it('an uploaded video becomes a transcript and moments ranked best-first', async () => {
    const up = await upload(owner, fixture);
    expect(up.status).toBe(201);
    const r = await post(owner, '/clips/sources', { assetId: up.body.id, projectId: t.projectId });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'queued', origin: 'upload', title: 'episode-42', projectId: t.projectId, clientId: t.clientId });
    source = await waitFor(owner, r.body.id, (d) => d.status === 'ready' || d.status === 'failed');
    expect(source.error).toBeNull();
    expect(source.status).toBe('ready');
    expect(source.durationMs).toBeGreaterThan(15_000);
    expect([source.width, source.height]).toEqual([320, 180]);
    expect(source.wordCount).toBeGreaterThan(10);
    expect(source.simulated).toBe(true);
    expect(source.asrProvider).toBeTruthy();
    expect(source.thumbUrl).toMatch(/^\/api\/v1\/media\/.+\/file$/);
    const c = source.candidates;
    expect(c.length).toBeGreaterThanOrEqual(2);
    expect(c.map((x) => x.rank)).toEqual(c.map((_, k) => k + 1));
    for (let k = 1; k < c.length; k++) expect(c[k - 1]!.score).toBeGreaterThanOrEqual(c[k]!.score);
    for (const x of c) {
      expect(x.startMs).toBeGreaterThanOrEqual(0);
      expect(x.endMs).toBeGreaterThan(x.startMs);
      expect(x.endMs).toBeLessThanOrEqual(source.durationMs! + 50);
      expect(x.title.length).toBeGreaterThan(0);
      expect(x.reason.length).toBeGreaterThan(0);
      expect(x.excerpt.length).toBeGreaterThan(0);
      expect(x.thumbUrl).toBeTruthy();
      expect(x.makeStatus).toBe('idle');
    }
    expect(c.filter((x) => x.selected).length).toBe(Math.min(3, c.length));
    // Both AI calls were billed outside any run.
    expect(await prisma.aiUsage.count({ where: { workspaceId: t.ws, runId: null } })).toBeGreaterThanOrEqual(2);
    const list = await owner.agent.get(`${API}/clips/sources`);
    expect(list.status).toBe(200);
    expect(list.body.items[0]).toMatchObject({ id: source.id, candidateCount: c.length, madeCount: 0 });
  });

  it('the selection is saved', async () => {
    const pick = source.candidates.slice(0, 2).map((c) => c.id);
    const r = await owner.agent.put(`${API}/clips/sources/${source.id}/selection`).set('X-CSRF-Token', owner.csrf).send({ candidateIds: pick });
    expect(r.status).toBe(200);
    expect((r.body as ClipSourceDetail).candidates.filter((c) => c.selected).map((c) => c.id)).toEqual(pick);
    const bad = await owner.agent.put(`${API}/clips/sources/${source.id}/selection`).set('X-CSRF-Token', owner.csrf).send({ candidateIds: [randomUUID()] });
    expect(bad.status).toBe(400);
  });

  it('making 2 moments gives 2 videos with playable 9:16 media versions waiting for approval', async () => {
    const pick = source.candidates.slice(0, 2);
    const r = await post(owner, `/clips/sources/${source.id}/make`, { candidateIds: pick.map((c) => c.id), projectId: t.projectId, reframe: 'track', captionStyle: 'word_pop' });
    expect(r.status).toBe(202);
    expect((r.body as ClipSourceDetail).candidates.filter((c) => c.makeStatus === 'queued')).toHaveLength(2);
    // Asking again while they are being made is refused.
    const again = await post(owner, `/clips/sources/${source.id}/make`, { candidateIds: [pick[0]!.id], projectId: t.projectId });
    expect(again.status).toBe(409);
    const done = await waitFor(owner, source.id, (d) => d.candidates.filter((c) => pick.some((p) => p.id === c.id)).every((c) => c.makeStatus === 'made' || c.makeStatus === 'failed'));
    const made = done.candidates.filter((c) => pick.some((p) => p.id === c.id));
    expect(made.map((c) => [c.makeStatus, c.makeError])).toEqual([['made', null], ['made', null]]);
    expect(done.madeCount).toBe(2);

    const media = app.get(MediaService);
    const render = app.get(RenderService);
    for (const c of made) {
      expect(c.video).toMatchObject({ projectId: t.projectId, title: c.title, status: 'in_review' });
      const v = await prisma.video.findUniqueOrThrow({ where: { id: c.video!.id } });
      expect(v.workspaceId).toBe(t.ws);
      const versions = await prisma.mediaVersion.findMany({ where: { videoId: v.id } });
      expect(versions).toHaveLength(1);
      const mv = versions[0]!;
      expect(mv).toMatchObject({ master: true, format: '9x16', version: 1, width: 108, height: 192, runId: null, qcStatus: 'pass' });
      expect(Math.abs(mv.durationMs - (c.endMs - c.startMs))).toBeLessThan(400);
      const asset = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: mv.assetId } });
      expect(asset).toMatchObject({ kind: 'render', mime: 'video/mp4', videoId: v.id, projectId: t.projectId });
      // Playable: the file route redirects to the stored file, which is a real H.264/AAC 9:16 video.
      const f = await owner.agent.get(`${API}/media/${mv.assetId}/file`);
      expect(f.status).toBe(302);
      const p = await render.probe(await media.getBuffer(mv.assetId));
      expect([p.width, p.height, p.videoCodec, !!p.audioCodec]).toEqual([108, 192, 'h264', true]);
      const approval = await prisma.approval.findFirstOrThrow({ where: { mediaVersionId: mv.id } });
      expect(approval.status).toBe('pending');
    }
    // The approvals list shows them like any rendered video.
    const ap = await owner.agent.get(`${API}/approvals?status=pending`);
    expect(ap.status).toBe(200);
    // Made moments cannot be made twice.
    const twice = await post(owner, `/clips/sources/${source.id}/make`, { candidateIds: pick.map((c) => c.id), projectId: t.projectId });
    expect(twice.status).toBe(409);
  });

  it('YouTube and other video-site links are refused with SOURCE_UNSUPPORTED', async () => {
    for (const url of ['https://www.youtube.com/watch?v=founder-podcast-ep42', 'youtu.be/abc123', 'https://vimeo.com/12345', 'https://www.instagram.com/reel/xyz/']) {
      const r = await post(owner, '/clips/sources', { url });
      expect({ url, status: r.status, code: r.body.error?.code }).toEqual({ url, status: 422, code: 'SOURCE_UNSUPPORTED' });
      expect(r.body.error.message).toMatch(/upload/i);
    }
  });

  it('links to private or internal addresses are refused (SSRF guard)', async () => {
    for (const url of ['https://127.0.0.1/episode.mp4', 'https://10.0.0.5/episode.mp4', 'https://192.168.1.20/a.mp4', 'http://example.com/a.mp4', 'https://[::1]/a.mp4']) {
      const r = await post(owner, '/clips/sources', { url });
      expect({ url, status: r.status, code: r.body.error?.code }).toEqual({ url, status: 422, code: 'VALIDATION_FAILED' });
    }
    expect(await prisma.sourceVideo.count({ where: { workspaceId: t.ws, origin: 'url' } })).toBe(0);
    // Both an upload and a link at once is a validation error.
    const both = await post(owner, '/clips/sources', { url: 'https://example.com/a.mp4', assetId: randomUUID() });
    expect(both.status).toBe(400);
  });

  it('another workspace can neither see nor use a source, its moments or its uploaded file', async () => {
    const other = await workspace();
    const stranger = await member(other.ws);
    expect((await stranger.agent.get(`${API}/clips/sources/${source.id}`)).status).toBe(404);
    expect((await stranger.agent.get(`${API}/clips/sources`)).body.items).toEqual([]);
    const mk = await post(stranger, `/clips/sources/${source.id}/make`, { candidateIds: [source.candidates[2]?.id ?? source.candidates[0]!.id], projectId: other.projectId });
    expect(mk.status).toBe(404);
    const sel = await stranger.agent.put(`${API}/clips/sources/${source.id}/selection`).set('X-CSRF-Token', stranger.csrf).send({ candidateIds: [] });
    expect(sel.status).toBe(404);
    const steal = await post(stranger, '/clips/sources', { assetId: source.assetId });
    expect(steal.status).toBe(404);
    const del = await stranger.agent.delete(`${API}/clips/sources/${source.id}`).set('X-CSRF-Token', stranger.csrf);
    expect(del.status).toBe(404);
    // Making into another workspace's project from our own source is refused too.
    const cross = await post(owner, `/clips/sources/${source.id}/make`, { candidateIds: [source.candidates[source.candidates.length - 1]!.id], projectId: other.projectId });
    expect(cross.status).toBe(404);
  });

  it('deleting a source keeps the videos made from it', async () => {
    const made = (await prisma.clipCandidate.findMany({ where: { sourceId: source.id, makeStatus: 'made' } })).map((c) => c.videoId!);
    const r = await owner.agent.delete(`${API}/clips/sources/${source.id}`).set('X-CSRF-Token', owner.csrf);
    expect(r.status).toBe(204);
    expect(await prisma.clipCandidate.count({ where: { sourceId: source.id } })).toBe(0);
    expect(await prisma.video.count({ where: { id: { in: made } } })).toBe(2);
    expect((await owner.agent.get(`${API}/clips/sources/${source.id}`)).status).toBe(404);
  });
});
