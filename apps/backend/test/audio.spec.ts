/**
 * docs/39 Audio Mode, phase A: an episode is written (simulated writer) for its hosts, becomes an audio project whose
 * one video's script is the episode's lines (each with its host's voice); a person edits it; one run speaks every
 * line in its voice, mixes the music bed under it, masters it to −16 LUFS as an MP3 with chapters, renders the
 * waveform video as the master version, checks the sound and waits for the client's approval.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join as joinPath } from 'path';
import {
  EpisodeDraft, episodeChecks, episodePlan, episodeProblems, episodeScenes, episodeShowNotes, EPISODE_RUN_NODES, voiceTurns, type EpisodeView,
} from '@cf/shared';
import { encodeWav16 } from '../src/modules/ai-gateway/internal/engines/wav';
import { episodeMetadata, speakersAss, wrapText } from '../src/modules/render/internal/episode';
import { episodeQc } from '../src/modules/production/internal/episode-steps';
import { simulateEpisode, topicSubject } from '../src/modules/audio/internal/episode-prompt';
import { RenderService } from '../src/modules/render/public';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { config } from '../src/platform/config';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.73.${ipSeq++}`;

interface Session { agent: TestAgent; csrf: string; workspaceId: string }
interface Run { id: string; status: string; gateReason: string | null; steps: { node: string; status: string; output: any; error?: any }[] }

async function workspace(key: string, role: 'admin' | 'editor' = 'admin'): Promise<Session> {
  const ws = await prisma.workspace.create({ data: { name: `Audio ${key}` } });
  const user = await prisma.user.create({ data: { email: `a-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'A', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws.id };
}
const send = (s: Session, method: 'post' | 'patch', url: string, body?: object, ifMatch?: string) => {
  const req = s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf);
  if (ifMatch) req.set('If-Match', ifMatch);
  return req.send(body);
};
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);

async function waitRun(s: Session, id: string, pred: (r: Run) => boolean, ms = 120_000): Promise<Run> {
  const end = Date.now() + ms;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${id}`)).body;
    if (pred(last!)) return last!;
    if (last?.status === 'failed') break;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`run ended: ${last?.status}/${last?.gateReason} ${last?.steps.map((x) => `${x.node}:${x.status}${x.error ? `(${JSON.stringify(x.error).slice(0, 200)})` : ''}`).join(' ')}`);
}

beforeAll(async () => {
  // An episode's voice step speaks minutes of multi-host dialogue (dozens of simulated speech + alignment calls); the
  // suite-wide 0.005 scale gives it 6 s. 0.1 = 120 s for voice, still far under the real 20 minutes.
  Object.assign(config, { STEP_TIMEOUT_SCALE: 0.1 });
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

const HOSTS = [{ id: 'h1', name: 'Maya', role: 'Host', voice: 'af_heart' }, { id: 'h2', name: 'Dev', role: 'Co-host', voice: 'am_michael' }];

describe('episode writer simulator and rules', () => {
  it.each([3, 8, 15])('writes a valid %i-minute episode: the plan\'s segments, every host speaks, roughly the target length', (minutes) => {
    const plan = episodePlan(minutes);
    const w = simulateEpisode({ topic: 'Why most people quit learning a language after a month', format: 'cohost', language: 'en', minutes, hosts: HOSTS, plan, seed: 'x' });
    const d = { ...w, hosts: HOSTS };
    expect(EpisodeDraft.safeParse(d).success).toBe(true);
    expect(w.segments.map((s) => s.kind)).toEqual(plan);
    expect(episodeProblems(d)).toEqual([]);
    const len = episodeChecks(d, { language: 'en', minutes, format: 'cohost' }).find((c) => c.key === 'length')!;
    expect(len.status).toBe('ok');
  });

  it('titles a simulated episode from the topic\'s first clause, cut at a word', () => {
    expect(topicSubject('Why short daily walks beat weekend gym marathons for busy founders, with simple ways to start this week.')).toBe('Why short daily walks beat weekend gym marathons for busy founders');
    expect(topicSubject('Budgeting basics. Then more detail here.')).toBe('Budgeting basics');
    const long = topicSubject('a'.repeat(5) + ' word'.repeat(40));
    expect(long.length).toBeLessThanOrEqual(81);
    expect(long.endsWith('word')).toBe(true);
  });

  it('finds unknown speakers, a missing outro, silent hosts and shared voices', () => {
    const segs = [{ segmentNo: 1, title: 'Intro', kind: 'intro' as const, lines: [{ speaker: 'h1', text: 'Hello there.' }, { speaker: 'h3', text: 'Who am I?' }] }, { segmentNo: 2, title: 'Main', kind: 'segment' as const, lines: [{ speaker: 'h1', text: 'Only me.' }] }];
    const p = episodeProblems({ hosts: HOSTS, segments: segs });
    expect(p.join(' ')).toMatch(/unknown speaker "h3"/);
    expect(p.join(' ')).toMatch(/last segment must be the outro/);
    expect(p.join(' ')).toMatch(/Dev never speaks/);
    const checks = episodeChecks({ hosts: [HOSTS[0], { ...HOSTS[1], voice: 'af_heart' }], segments: segs }, { language: 'en', minutes: 5, format: 'cohost' });
    expect(checks.find((c) => c.label === 'Distinct voices')?.status).toBe('warn');
    expect(checks.find((c) => c.key === 'hook')?.status).toBe('warn'); // no cold open
  });

  it('numbers the script scenes across segments with each host\'s voice; voice turns follow the speakers', () => {
    const segs = [
      { segmentNo: 1, title: 'Cold open', kind: 'cold_open' as const, lines: [{ speaker: 'h1', text: 'A.' }, { speaker: 'h1', text: 'B.' }] },
      { segmentNo: 2, title: 'Outro', kind: 'outro' as const, lines: [{ speaker: 'h2', text: 'C.' }, { speaker: 'h1', text: 'D.' }] },
    ];
    const scenes = episodeScenes({ hosts: HOSTS, segments: segs });
    expect(scenes.map((s) => [s.sceneNo, s.voice, s.segmentNo])).toEqual([[1, 'af_heart', 1], [2, 'af_heart', 1], [3, 'am_michael', 2], [4, 'af_heart', 2]]);
    expect(voiceTurns(scenes.map((s) => s.text), scenes.map((s) => s.voice))).toHaveLength(3);
    expect(episodeShowNotes('About things.', HOSTS, [{ title: 'Cold open', startMs: 0 }, { title: 'Outro', startMs: 65_000 }])).toBe('About things.\n\nWith Maya (Host), Dev (Co-host).\n\nChapters\n0:00 Cold open\n1:05 Outro');
  });

  it('writes MP3 metadata with escaped tags and chapter ends; speaker labels merge back-to-back lines; titles wrap', () => {
    const m = episodeMetadata({ title: 'A=B; c#', artist: 'Maya', album: 'Show', comment: 'x', language: 'en' }, [{ title: 'One', startMs: 0 }, { title: 'Two', startMs: 5000 }], 9000);
    expect(m).toContain('title=A\\=B\\; c\\#');
    expect(m).toMatch(/START=0\nEND=5000\ntitle=One/);
    expect(m).toMatch(/START=5000\nEND=9000\ntitle=Two/);
    const ass = speakersAss([{ name: 'Maya', role: 'Host', startMs: 0, endMs: 1000 }, { name: 'Maya', role: 'Host', startMs: 1200, endMs: 2000 }, { name: 'Dev', role: 'Co-host', startMs: 2300, endMs: 3000 }], { width: 1920, height: 1080, accent: '#7c6cf0' });
    expect(ass.split('\n').filter((l) => l.startsWith('Dialogue:'))).toHaveLength(2);
    expect(wrapText('one two three four five six seven', 9, 2)).toEqual(['one two', 'three…']);
  });

  it('QC: loudness, true peak, dead air inside the speech only, length, chapters', () => {
    const base = { probe: { durationMs: 70_000, audioCodec: 'mp3' }, out: { introMs: 3000, outroMs: 4000, voiceMs: 63_000, expectedSpeechMs: 60_000 }, chapterCount: 4, segments: 4 };
    const ok = episodeQc({ ...base, analysis: { lufs: -16.2, truePeak: -1.6, silences: [{ start: 0, end: 2.9 }, { start: 66.5, end: 70 }] } });
    expect(ok.overall).toBe('pass');
    const loud = episodeQc({ ...base, analysis: { lufs: -12, truePeak: 0.4, silences: [{ start: 20, end: 29 }] } });
    expect(Object.fromEntries(loud.checks.map((c) => [c.id, c.result]))).toMatchObject({ loudness: 'fail', true_peak: 'fail', dead_air: 'fail' });
    const meh = episodeQc({ ...base, chapterCount: 3, analysis: { lufs: -17.5, truePeak: -0.5, silences: [{ start: 20, end: 24 }] } });
    expect(meh.overall).toBe('warn');
    expect(Object.fromEntries(meh.checks.map((c) => [c.id, c.result]))).toMatchObject({ loudness: 'warn', true_peak: 'warn', dead_air: 'warn', chapters: 'warn' });
  });
});

describe('mastering (docs/39 §5)', () => {
  const dir = mkdtempSync(joinPath(tmpdir(), 'cf-episode-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  // A speech-like test voice: a 220 Hz tone that pulses on and off (syllables) for 8 s.
  const voice = () => {
    const rate = 24_000, n = rate * 8, x = new Float32Array(n);
    for (let i = 0; i < n; i++) { const t = i / rate; x[i] = (Math.sin(t * Math.PI * 4) > -0.2 ? 0.3 : 0) * Math.sin(2 * Math.PI * 220 * t); }
    return encodeWav16(x, rate);
  };

  it.each([['with a music bed', 'lofi' as const], ['voice only', null]])('%s: −16 LUFS, true peak under −1, an MP3 with tags and one chapter per segment', async (_label, music) => {
    const render = app.get(RenderService);
    const v = joinPath(dir, `voice-${music ?? 'none'}.wav`);
    writeFileSync(v, voice());
    const out = { wav: joinPath(dir, `m-${music ?? 'none'}.wav`), mp3: joinPath(dir, `e-${music ?? 'none'}.mp3`) };
    const r = await render.masterEpisode({
      voice: v, music, introMs: 3000, outroMs: 4000, chapters: [{ title: 'Intro', startMs: 0 }, { title: 'Main', startMs: 6000 }, { title: 'Outro', startMs: 10_000 }],
      tags: { title: 'Test episode', artist: 'Maya, Dev', album: 'Test show', comment: 'A test', language: 'en' },
    }, out, AbortSignal.timeout(60_000));
    expect(r.durationMs).toBe(15_000);
    expect(r.lufs).not.toBeNull();
    expect(Math.abs(r.lufs! + 16)).toBeLessThanOrEqual(1);
    const probe = await render.probePath(out.mp3);
    expect(probe.audioCodec).toMatch(/mp3/);
    expect(Math.abs(probe.durationMs - 15_000)).toBeLessThan(300);
    const a = await render.analyzePath(out.mp3, AbortSignal.timeout(30_000));
    expect(a.truePeak!).toBeLessThanOrEqual(-1);
    expect(await render.chapterCount(out.mp3, AbortSignal.timeout(10_000))).toBe(3);
  });
});

describe('long music beds', () => {
  it('crossfades copies of one generated segment: exact length, no dips at the joins', async () => {
    const { writeBed } = await import('../src/modules/render/internal/episode');
    const { JobScope } = await import('../src/modules/render/internal/util');
    const dir = mkdtempSync(joinPath(tmpdir(), 'cf-bed-'));
    try {
      await writeBed('calm', 200, dir, new JobScope([AbortSignal.timeout(120_000)]));
      // The segment is generated once per style; the next episode's bed is only an FFmpeg crossfade.
      const t0 = Date.now();
      await writeBed('calm', 200, dir, new JobScope([AbortSignal.timeout(60_000)]));
      expect(Date.now() - t0).toBeLessThan(5_000);
      const render = app.get(RenderService);
      const p = await render.probePath(joinPath(dir, 'music.wav'));
      expect(Math.abs(p.durationMs - 200_000)).toBeLessThan(100);
      const a = await render.analyzePath(joinPath(dir, 'music.wav'), AbortSignal.timeout(30_000));
      expect(a.silences.filter((x) => x.start > 5 && x.end < 195)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});

describe('Audio Mode (docs/39 phase A)', () => {
  let s: Session;
  let clientId: string;
  let ep: EpisodeView;
  let etag: string;

  beforeAll(async () => {
    s = await workspace('a');
    const c = await send(s, 'post', '/clients', { name: `Podcast Co ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
    expect(c.status).toBe(201);
    clientId = c.body.id;
  });

  it('refuses a bad brief, a wrong number of hosts and a client of another workspace', async () => {
    expect((await send(s, 'post', '/episodes', { clientId, topic: 'short' })).status).toBe(400);
    expect((await send(s, 'post', '/episodes', { clientId, topic: 'A long enough topic for an episode', minutes: 30 })).status).toBe(400);
    expect((await send(s, 'post', '/episodes', { clientId, topic: 'A long enough topic for an episode', format: 'solo', hosts: [{ name: 'A', role: 'Host', voice: 'af_heart' }, { name: 'B', role: 'Host', voice: 'am_michael' }] })).status).toBe(400);
    const other = await workspace('stranger', 'editor');
    expect((await send(other, 'post', '/episodes', { clientId, topic: 'A long enough topic for an episode' })).status).toBe(404);
  });

  it('writes the episode: an audio project with one video whose script is the lines in each host\'s voice, billed outside any run', async () => {
    const r = await send(s, 'post', '/episodes', { clientId, topic: 'How small daily habits beat big new-year resolutions', format: 'cohost', minutes: 3, hosts: [{ name: 'Maya', role: 'Host', voice: 'af_heart' }, { name: 'Dev', role: 'Co-host', voice: 'am_michael' }], music: 'lofi' });
    expect(r.status).toBe(201);
    ep = r.body;
    etag = r.headers.etag;
    expect(etag).toBe('"v1"');
    expect(ep).toMatchObject({ format: 'cohost', minutes: 3, music: 'lofi', state: 'draft', stale: false, master: null, simulated: true });
    expect(ep.hosts.map((h) => h.id)).toEqual(['h1', 'h2']);
    expect(ep.segments.map((x) => x.kind)).toEqual(episodePlan(3));
    expect(ep.estSeconds).toBeGreaterThan(120);
    expect(ep.checks.length).toBeGreaterThan(3);

    const project = await prisma.project.findUniqueOrThrow({ where: { id: ep.projectId } });
    expect(project).toMatchObject({ kind: 'audio', aspectRatio: '16x9', platforms: ['youtube'], voice: 'af_heart', clientId });
    const videos = await prisma.video.findMany({ where: { projectId: ep.projectId } });
    expect(videos.map((v) => v.id)).toEqual([ep.videoId]);
    expect(videos[0]!.music).toBe('lofi');
    const script = await prisma.script.findFirstOrThrow({ where: { videoId: ep.videoId } });
    const scenes = script.scenes as { sceneNo: number; text: string; speaker: string; voice: string; segmentNo: number }[];
    expect(scenes.map((x) => x.text)).toEqual(ep.segments.flatMap((x) => x.lines.map((l) => l.text)));
    expect(scenes.every((x) => x.voice === (x.speaker === 'h1' ? 'af_heart' : 'am_michael'))).toBe(true);
    expect(scenes.at(-1)!.sceneNo).toBe(scenes.length);
    expect((await prisma.aiUsage.findMany({ where: { workspaceId: s.workspaceId, runId: null } })).length).toBeGreaterThanOrEqual(1);

    const list = await get(s, '/episodes');
    expect(list.body.items).toEqual([expect.objectContaining({ id: ep.id, state: 'draft', durationMs: null })]);
    const dash = (await get(s, '/dashboard?mode=audio')).body;
    expect(dash.projects.total).toBe(1);
    expect((await get(s, '/projects?kind=audio')).body.items.map((p: { id: string }) => p.id)).toEqual([ep.projectId]);
    const other = await workspace('other');
    expect((await get(other, `/episodes/${ep.id}`)).status).toBe(404);
  });

  it('edits need If-Match and valid speakers; changed lines become a new script version', async () => {
    const segments = ep.segments.map(({ estSeconds: _e, ...x }) => x);
    expect((await send(s, 'patch', `/episodes/${ep.id}`, { title: 'Small habits win' })).status).toBe(412);
    expect((await send(s, 'patch', `/episodes/${ep.id}`, { title: 'Small habits win' }, '"v9"')).status).toBe(412);
    const bad = structuredClone(segments);
    bad[1]!.lines[0]!.speaker = 'h4';
    expect((await send(s, 'patch', `/episodes/${ep.id}`, { segments: bad }, etag)).status).toBe(400);

    const edited = structuredClone(segments);
    edited[0]!.lines[0]!.text = 'Here is a question: what if one tiny habit beats every resolution you ever made?';
    const r = await send(s, 'patch', `/episodes/${ep.id}`, { title: 'Small habits win', segments: edited }, etag);
    expect(r.status).toBe(200);
    etag = r.headers.etag;
    ep = r.body;
    expect(ep.title).toBe('Small habits win');
    const scripts = await prisma.script.findMany({ where: { videoId: ep.videoId }, orderBy: { version: 'asc' } });
    expect(scripts.map((x) => x.source)).toEqual(['generated', 'edited']);
    expect((scripts[1]!.scenes as { text: string }[])[0]!.text).toMatch(/^Here is a question/);
  });

  it('one run speaks, mixes, masters and renders the episode, checks the sound and waits for the client', async () => {
    const r = await send(s, 'post', `/episodes/${ep.id}/runs`, {});
    expect(r.status).toBe(201);
    expect((await send(s, 'post', `/episodes/${ep.id}/runs`, {})).status).toBe(409);
    // The voice watchdog grows with the episode (5× the expected speech + 5 min); the base stays for other steps.
    const opts = (await prisma.workflowRun.findUniqueOrThrow({ where: { id: r.body.runId } })).options as { stepTimeoutsMs?: Record<string, number> };
    expect(opts.stepTimeoutsMs?.voice).toBeGreaterThan(300_000);
    expect(Object.keys(opts.stepTimeoutsMs ?? {})).toEqual(['voice']);
    const run = await waitRun(s, r.body.runId, (x) => x.status === 'waiting' && x.gateReason === 'client_approval');
    expect(run.steps.filter((x) => x.status !== 'disabled').map((x) => x.node)).toEqual([...EPISODE_RUN_NODES]);

    const voice = run.steps.find((x) => x.node === 'voice')!.output;
    expect([...voice.voices].sort()).toEqual(['af_heart', 'am_michael']);
    const edit = run.steps.find((x) => x.node === 'edit')!.output;
    expect(edit.chapters.map((c: { title: string }) => c.title)).toEqual(ep.segments.map((x) => x.title));
    expect(edit.chapters[0].startMs).toBe(0);
    expect(edit.chapters.every((c: { startMs: number }, k: number, all: { startMs: number }[]) => k === 0 || c.startMs > all[k - 1]!.startMs)).toBe(true);
    expect(edit.durationMs).toBe(edit.introMs + edit.voiceMs + edit.outroMs);
    expect(Math.abs(edit.lufs + 16)).toBeLessThanOrEqual(1);
    expect(edit.showNotes).toContain('Chapters\n0:00 Cold open');

    const mp3 = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: edit.mp3AssetId } });
    expect(mp3).toMatchObject({ kind: 'render', mime: 'audio/mpeg' });
    const mv = await prisma.mediaVersion.findUniqueOrThrow({ where: { id: edit.mediaVersionId } });
    expect(mv).toMatchObject({ format: '16x9', master: true, version: 1 });
    expect(mv.width).toBeGreaterThan(mv.height);
    const qc = run.steps.find((x) => x.node === 'qc')!.output;
    expect(qc.checks.map((c: { id: string }) => c.id)).toEqual(['loudness', 'true_peak', 'dead_air', 'length', 'voice', 'chapters']);
    expect(qc.checks.find((c: { id: string }) => c.id === 'chapters').result).toBe('pass');
    expect(qc.overall).not.toBe('fail');
    const approval = await prisma.approval.findFirstOrThrow({ where: { mediaVersionId: mv.id } });
    expect(approval.status).toBe('pending');

    const v = (await get(s, `/episodes/${ep.id}`)).body as EpisodeView;
    expect(v).toMatchObject({ state: 'in_review', runId: r.body.runId, stale: false });
    expect(v.master).toMatchObject({ mediaVersionId: mv.id, version: 1, music: 'lofi', approval: 'pending' });
    expect(v.master!.mp3Url).toBe(`/api/v1/media/${edit.mp3AssetId}/file`);
    expect(v.master!.chapters).toHaveLength(ep.segments.length);
    expect((await get(s, '/episodes')).body.items[0]).toMatchObject({ state: 'in_review', durationMs: edit.durationMs });
    expect((await get(s, '/dashboard?mode=audio')).body.awaitingApproval.count).toBe(1);

    // Editing a produced episode marks it stale until it is produced again.
    const segments = v.segments.map(({ estSeconds: _e, ...x }) => x);
    segments[1]!.lines[0]!.text = `${segments[1]!.lines[0]!.text} One more thought.`;
    const u = await send(s, 'patch', `/episodes/${ep.id}`, { segments }, `"v${v.version}"`);
    expect(u.status).toBe(200);
    expect(u.body.stale).toBe(true);
  }, 300_000);
});
