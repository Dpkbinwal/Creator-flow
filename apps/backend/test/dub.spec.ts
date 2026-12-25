/**
 * docs/38 §3.4 Dub studio.
 *  - Checks (pure): the fit limit (DUB_FIT_RATIO × the original's characters), the simulated shortening (fillers out),
 *    the drift score of a back-translation.
 *  - End to end (simulated AI): a source video made by the pipeline (script, storyboard, scene clips from its run, a
 *    master render) is refused until its client approves the render; "Same voice" is refused without a consent record;
 *    a language without a voice is refused. Dubbing Hindi + Spanish makes two derived videos in the same project with
 *    the translated script in those languages, a native voice, the storyboard copied scene for scene with the source
 *    clips bound (a Motion scene with translated on-screen text is redrawn), a fit report with a shortened line and a
 *    flagged one, and a run that starts at the voice. A failed dub is retried in place. Other workspaces get 404s.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { DUB_FIT_RATIO, DUB_RUN_NODES, type DubsView, type DubView } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { driftScore, fits, maxCharsFor, shortenSim } from '../src/modules/dub/internal/prompts';

const API = '/api/v1';
const PW = 'correct horse battery staple';
jest.setTimeout(240_000);
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);

let app: INestApplication;
let prisma: PrismaClient;

interface S { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function login(workspaceId: string, role: 'owner' | 'admin' | 'editor' = 'owner'): Promise<S> {
  const u = await prisma.user.create({ data: { email: `dub-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: role, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: u.id, role } });
  const agent = request.agent(app.getHttpServer()) as TestAgent;
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.${ipBase}.93.${ipSeq++}`).send({ email: u.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId, userId: u.id };
}
const post = (s: S, url: string, body?: object) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: S, url: string) => s.agent.get(`${API}${url}`);
async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 90_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}
/** Waits until the dub left queued/translating/starting; a failure shows its error in the assertion. */
const settled = (s: S, id: string) => until<DubView>('the dub', async () => {
  const d = (await get(s, `/dubs/${id}`)).body as DubView;
  return d.status === 'producing' || d.status === 'failed' ? d : null;
});

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
});

describe('fit and drift checks (pure)', () => {
  it('a translated line may run DUB_FIT_RATIO × longer; shortening drops fillers; drift counts lost content words', () => {
    expect(DUB_FIT_RATIO).toBe(1.25);
    expect(maxCharsFor('Go now.')).toBe(9); // ceil(7 × 1.25)
    expect(fits('[hi] Go now.', 'Go now.')).toBe(false);
    expect(fits('Ve ahora ya.', 'Go now right.')).toBe(true);
    expect(shortenSim('[hi] Just try it (it is free).')).toBe('[hi] try it.');
    expect(shortenSim('[es] Go now.')).toBe('[es] Go now.');
    expect(driftScore('Open the café at seven every morning', 'Open the café at seven every morning')).toBe(1);
    expect(driftScore('Open the café at seven every morning', 'Close the shop tonight')).toBeLessThan(0.5);
    expect(driftScore('Hi', 'anything')).toBe(1); // nothing to lose
  });
});

describe('Dub studio, end to end', () => {
  let owner: S;
  let projectId: string;
  let sourceId: string;
  let clips: string[];
  let versionId: string;
  const SCENES = [
    { text: 'Cafés lose hours every week to slow orders and long lines at the counter.', caption: 'Hours lost every week' },
    { text: 'Just try it.', caption: 'Try it' },
    { text: 'Go now.', caption: 'Go now' },
  ];

  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: `Dub ${Date.now()}` } });
    owner = await login(ws.id, 'owner');
    const clientId = (await post(owner, '/clients', { name: 'Café Sol', defaultPlatforms: ['youtube'] })).body.id;
    await prisma.brandKit.upsert({ where: { clientId }, create: { workspaceId: ws.id, clientId, tone: 'warm' }, update: {} });
    const p = await post(owner, '/projects', { clientId, title: '3 AI tools for cafés', targetSeconds: 15, videoMode: 'cheap', language: 'en' });
    expect(p.status).toBe(201);
    projectId = p.body.id;
    const list = await get(owner, `/projects/${projectId}/videos`);
    sourceId = list.body.items[0].id;

    // What the pipeline left behind: a run whose Video step made a clip per scene (scene 2 in Motion), the script and
    // storyboard it used, and the master render.
    const asset = (kind: string, mime: string) => prisma.mediaAsset.create({ data: { workspaceId: ws.id, projectId, videoId: sourceId, kind, storageKey: `test/${randomUUID()}`, sha256: randomUUID().replace(/-/g, ''), bytes: 10, mime, idempotencyKey: randomUUID() } });
    const run = await prisma.workflowRun.create({ data: { workspaceId: ws.id, projectId, videoId: sourceId, templateKey: 'full', runMode: 'hybrid', videoMode: 'cheap', status: 'completed', createdBy: owner.userId } });
    const step = await prisma.workflowStep.create({ data: { runId: run.id, workspaceId: ws.id, node: 'video', position: 7, status: 'succeeded' } });
    clips = [];
    for (const [i, mode] of ['cheap', 'motion', 'cheap'].entries()) {
      const c = await asset('clip', 'video/mp4');
      clips.push(c.id);
      await prisma.stepTask.create({ data: { stepId: step.id, runId: run.id, workspaceId: ws.id, sceneNo: i + 1, status: 'succeeded', output: { sceneNo: i + 1, mode, clipAssetId: c.id } } });
    }
    const script = await prisma.script.create({
      data: {
        workspaceId: ws.id, projectId, videoId: sourceId, runId: run.id, version: 1, language: 'en', title: '3 AI tools for cafés', hook: SCENES[0]!.text,
        body: 'Three tools that take the busywork out of a café day.', cta: 'Go now.', scenes: SCENES.map((s, i) => ({ sceneNo: i + 1, ...s })),
        estDurationMs: 9000, targetMs: 15000, source: 'generated', bannedFound: [],
      },
    });
    await prisma.storyboard.create({
      data: {
        workspaceId: ws.id, projectId, videoId: sourceId, runId: run.id, scriptId: script.id, version: 1, style: 'warm café', source: 'generated',
        scenes: { create: SCENES.map((s, i) => ({ workspaceId: ws.id, sceneNo: i + 1, durationMs: [6000, 4000, 5000][i]!, narration: s.text, caption: s.caption, prompt: `Scene ${i + 1} in a sunny café`, camera: 'medium', movement: 'static', transition: 'cut', hasCharacter: false })) },
      },
    });
    const render = await asset('render', 'video/mp4');
    versionId = (await prisma.mediaVersion.create({ data: { workspaceId: ws.id, projectId, videoId: sourceId, runId: run.id, version: 1, master: true, assetId: render.id, sha256: render.sha256, durationMs: 15000, width: 1080, height: 1920, fps: 30, sizeBytes: 10, qcStatus: 'pass' } })).id;
    await prisma.video.update({ where: { id: sourceId }, data: { status: 'in_review' } });
  });

  it('a source without an approved (or final) render is refused with a clear code', async () => {
    const v = (await get(owner, `/videos/${sourceId}/dubs`)).body as DubsView;
    expect(v.source).toMatchObject({ videoId: sourceId, language: 'en', version: null, sameVoiceAllowed: false, dubOf: null });
    expect(v.source.blocked).toMatch(/approved/);
    expect(v.items).toEqual([]);
    const r = await post(owner, `/videos/${sourceId}/dubs`, { languages: ['hi'] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('DUB_SOURCE_NOT_APPROVED');
    expect(await prisma.dubJob.count({ where: { sourceVideoId: sourceId } })).toBe(0);
  });

  it('after approval: same voice without consent, unknown or voiceless languages and the source language are refused', async () => {
    const mv = await prisma.mediaVersion.findUniqueOrThrow({ where: { id: versionId } });
    await prisma.approval.create({ data: { workspaceId: owner.workspaceId, projectId, videoId: sourceId, runId: mv.runId, mediaVersionId: mv.id, sha256: mv.sha256, status: 'approved', decidedAt: new Date(), decidedByName: 'Client' } });
    const v = (await get(owner, `/videos/${sourceId}/dubs`)).body as DubsView;
    expect(v.source).toMatchObject({ blocked: null, version: { id: versionId, version: 1, basis: 'approved' } });

    const same = await post(owner, `/videos/${sourceId}/dubs`, { languages: ['hi'], voiceMode: 'same' });
    expect(same.status).toBe(403);
    expect(same.body.error.code).toBe('VOICE_CONSENT_REQUIRED');
    for (const [lang, re] of [['ta', /Tamil: no voice/], ['en', /already in English/], ['xx', /not a language/]] as const) {
      const r = await post(owner, `/videos/${sourceId}/dubs`, { languages: ['hi', lang] });
      expect(r.status).toBe(422);
      expect(r.body.error).toMatchObject({ code: 'LANGUAGE_UNSUPPORTED', message: expect.stringMatching(re) });
    }
    expect((await post(owner, `/videos/${sourceId}/dubs`, { languages: [] })).status).toBe(400);
    expect((await post(owner, `/videos/${sourceId}/dubs`, { languages: ['hi'], lipSync: true })).status).toBe(400); // lip-sync needs a vendor: not accepted
    expect(await prisma.dubJob.count({ where: { sourceVideoId: sourceId } })).toBe(0);
  });

  let hi: DubView;
  let es: DubView;
  it('dub Hindi + Spanish: two derived videos, translated scripts, native voices, storyboard and clips copied, runs from the voice', async () => {
    const r = await post(owner, `/videos/${sourceId}/dubs`, { languages: ['hi', 'es'], voiceMode: 'native', translateOnScreen: true, publishAs: 'posts' });
    expect(r.status).toBe(202);
    expect(r.body.items.map((d: DubView) => [d.language, d.status, d.costCredits, d.nativeName])).toEqual([['hi', 'queued', 2, 'हिन्दी'], ['es', 'queued', 2, 'Español']]);
    hi = await settled(owner, r.body.items[0].id);
    es = await settled(owner, r.body.items[1].id);
    expect([hi.error, es.error]).toEqual([null, null]);
    expect([hi.status, es.status]).toEqual(['producing', 'producing']);

    for (const [d, lang, voice] of [[hi, 'hi', 'hf_alpha'], [es, 'es', 'cloud_f']] as const) {
      expect(d.target).toBeTruthy();
      expect(d.run).toBeTruthy();
      expect(d.voice).toBe(voice);
      const video = await prisma.video.findUniqueOrThrow({ where: { id: d.target!.videoId } });
      expect(video).toMatchObject({ projectId, language: lang, voice, targetSeconds: 15, videoMode: 'cheap' });
      expect(video.title).toContain(lang === 'hi' ? 'Hindi' : 'Spanish');
      expect(video.id).not.toBe(sourceId);

      const script = await prisma.script.findFirstOrThrow({ where: { videoId: video.id } });
      expect(script).toMatchObject({ language: lang, version: 1, hook: `[${lang}] ${SCENES[0]!.text}` });
      const sc = script.scenes as { text: string; caption: string }[];
      expect(sc[0]).toMatchObject({ text: `[${lang}] ${SCENES[0]!.text}`, caption: `[${lang}] Hours lost every week` });
      expect(sc[1]!.text).toBe(`[${lang}] try it.`); // shortened to fit

      const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: d.run!.id }, include: { steps: true } });
      expect(run).toMatchObject({ videoId: video.id, templateKey: 'custom' });
      expect(run.steps.filter((s) => s.status !== 'disabled').map((s) => s.node).sort()).toEqual([...DUB_RUN_NODES].sort());
      for (const n of ['niche', 'research', 'script', 'story', 'publish']) expect(run.steps.find((s) => s.node === n)!.status).toBe('disabled');

      const sb = await prisma.storyboard.findFirstOrThrow({ where: { videoId: video.id }, include: { scenes: { orderBy: { sceneNo: 'asc' } } } });
      expect(sb).toMatchObject({ version: 1, style: 'warm café', source: 'dubbed', scriptId: script.id });
      expect(sb.scenes.map((s) => s.durationMs)).toEqual([6000, 4000, 5000]);
      expect(sb.scenes.map((s) => s.narration)).toEqual([`[${lang}] ${SCENES[0]!.text}`, `[${lang}] try it.`, `[${lang}] Go now.`]);
      // Scenes 1 and 3 reuse the approved render's clips; scene 2 (Motion, its caption translated) is redrawn.
      expect(sb.scenes.map((s) => s.assetId)).toEqual([clips[0], null, clips[2]]);
      expect(sb.scenes[1]).toMatchObject({ videoModeOverride: 'motion', caption: `[${lang}] Try it` });
    }
    // The run starts at the voice: a Hindi voice-over in the native Hindi voice.
    const track = await until('the Hindi voice track', () => prisma.voiceTrack.findFirst({ where: { videoId: hi.target!.videoId } }), 120_000);
    expect(track).toMatchObject({ language: 'hi', voice: 'hf_alpha' });
  });

  it('the fit report: each spoken line with its back-translation; a shortened line passes, one that still runs long is flagged', async () => {
    const d = (await get(owner, `/dubs/${hi.id}`)).body as DubView;
    expect(d.fitReport).toHaveLength(3);
    expect(d.fitReport![0]).toMatchObject({ n: 1, source: SCENES[0]!.text, translated: `[hi] ${SCENES[0]!.text}`, back: SCENES[0]!.text, shortened: false, flag: null });
    expect(d.fitReport![1]).toMatchObject({ n: 2, source: 'Just try it.', translated: '[hi] try it.', back: 'try it.', shortened: true, flag: null });
    expect(d.fitReport![2]).toMatchObject({ n: 3, source: 'Go now.', translated: '[hi] Go now.', back: 'Go now.', shortened: false, flag: 'long' });
    expect(d.fitReport![2]!.ratio).toBeGreaterThan(DUB_FIT_RATIO);
    expect(d.flagged).toBe(1);

    const v = (await get(owner, `/videos/${sourceId}/dubs`)).body as DubsView;
    expect(v.items.map((x) => x.language)).toEqual(['hi', 'es']);
    const all = (await get(owner, '/dubs')).body.items;
    expect(all.map((x: { language: string }) => x.language).sort()).toEqual(['es', 'hi']);
    expect(all[0]).toMatchObject({ sourceTitle: '3 AI tools for cafés', clientName: 'Café Sol' });
  });

  it('one dub per language; a dub cannot be dubbed again', async () => {
    const again = await post(owner, `/videos/${sourceId}/dubs`, { languages: ['hi'] });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/Hindi has a dub already/);
    const ofDub = (await get(owner, `/videos/${hi.target!.videoId}/dubs`)).body as DubsView;
    expect(ofDub.source.dubOf).toMatchObject({ sourceVideoId: sourceId, language: 'hi' });
    expect((await post(owner, `/videos/${hi.target!.videoId}/dubs`, { languages: ['es'] })).status).toBe(409);
  });

  it('with the speaker\'s consent, "Same voice" is accepted (one more credit); audio-track intent is kept', async () => {
    await prisma.voiceConsent.create({ data: { workspaceId: owner.workspaceId, speakerName: 'Asha', recordedBy: owner.userId } });
    expect(((await get(owner, `/videos/${sourceId}/dubs`)).body as DubsView).source.sameVoiceAllowed).toBe(true);
    const r = await post(owner, `/videos/${sourceId}/dubs`, { languages: ['fr'], voiceMode: 'same', publishAs: 'audio_tracks', translateOnScreen: false });
    expect(r.status).toBe(202);
    const fr = await settled(owner, r.body.items[0].id);
    expect(fr).toMatchObject({ status: 'producing', voiceMode: 'same', voice: 'cloud_f', costCredits: 3, publishAs: 'audio_tracks', translateOnScreen: false });
    // On-screen text left as it was: captions untouched and the Motion scene keeps its clip.
    const sb = await prisma.storyboard.findFirstOrThrow({ where: { videoId: fr.target!.videoId }, include: { scenes: { orderBy: { sceneNo: 'asc' } } } });
    expect(sb.scenes.map((s) => s.caption)).toEqual(SCENES.map((s) => s.caption));
    expect(sb.scenes.map((s) => s.assetId)).toEqual(clips);
  });

  it('a failed dub is retried in place: the same video, a new run from the voice', async () => {
    const before = await prisma.dubJob.findUniqueOrThrow({ where: { id: es.id } });
    // As if its run had failed (the source clips in this test are not real files, so the render would fail anyway).
    await prisma.workflowRun.update({ where: { id: before.runId! }, data: { status: 'failed' } });
    await prisma.dubJob.update({ where: { id: es.id }, data: { status: 'failed', error: 'The run did not start: plan limit.' } });
    const r = await post(owner, `/dubs/${es.id}/retry`);
    expect(r.status).toBe(202);
    expect(r.body.status).toBe('queued');
    const d = await settled(owner, es.id);
    expect(d).toMatchObject({ status: 'producing', error: null });
    expect(d.target!.videoId).toBe(before.targetVideoId);
    expect(d.run!.id).not.toBe(before.runId);
    expect(await prisma.video.count({ where: { projectId, language: 'es' } })).toBe(1);
    expect(await prisma.script.count({ where: { videoId: before.targetVideoId!, language: 'es' } })).toBe(1);
    // A dub that is fine is not retried.
    const fresh = await prisma.dubJob.findUniqueOrThrow({ where: { id: hi.id } });
    const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: fresh.runId! } });
    if (!['failed', 'cancelled'].includes(run.status)) expect((await post(owner, `/dubs/${hi.id}/retry`)).status).toBe(409);
  });

  it('other workspaces get 404s; API keys cannot use it', async () => {
    const ws = await prisma.workspace.create({ data: { name: `Dub other ${Date.now()}` } });
    const stranger = await login(ws.id, 'owner');
    expect((await get(stranger, `/videos/${sourceId}/dubs`)).status).toBe(404);
    expect((await post(stranger, `/videos/${sourceId}/dubs`, { languages: ['mr'] })).status).toBe(404);
    expect((await get(stranger, `/dubs/${hi.id}`)).status).toBe(404);
    expect((await post(stranger, `/dubs/${hi.id}/retry`)).status).toBe(404);
    expect((await get(stranger, '/dubs')).body.items).toEqual([]);
    expect(await prisma.dubJob.count({ where: { sourceVideoId: sourceId, language: 'mr' } })).toBe(0);

    const key = await post(owner, '/api-keys', { name: 'zapier', scopes: ['read', 'write', 'spend'] });
    expect(key.status).toBe(201);
    expect((await request(app.getHttpServer()).get(`${API}/dubs`).set('Authorization', `Bearer ${key.body.key}`)).status).toBe(403);
  });
});
