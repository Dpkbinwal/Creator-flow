/**
 * docs/37 Story Mode, phase A: a story is written (simulated story writer), becomes a 16:9 project with one video per
 * chapter whose script is the chapter's lines; a person edits the bible and lines; one chapter runs from storyboard to
 * the client's approval with the story bible in its scene prompts.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { chapterMusic, speakerBreaks, STORY_KIND_MODE, storyChecks, storyDescription, storyMusicFor, storyStamp, storyChapterCount, storyProblems, STORY_BEATS, StoryDraft, voiceTurns, type StoryEstimate, type StoryView, type VoiceView } from '@cf/shared';
import { joinWavs } from '../src/modules/ai-gateway/public';
import { encodeWav16, parseWav } from '../src/modules/ai-gateway/internal/engines/wav';
import { captionsAss } from '../src/modules/render/internal/captions';
import { ffmpeg } from '../src/modules/render/internal/ffmpeg';
import { MediaService } from '../src/modules/media/public';
import { ApprovalService } from '../src/modules/approval/public';
import { RenderService } from '../src/modules/render/public';
import { fullCutQc } from '../src/modules/story/internal/story.service';
import { createHash } from 'crypto';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join as joinPath } from 'path';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { simulateRewrite, simulateStory } from '../src/modules/story/internal/story-prompt';
import { musicBed } from '../src/modules/render/internal/audio';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.71.${ipSeq++}`;

interface Session { agent: TestAgent; csrf: string; workspaceId: string }
interface Run { id: string; status: string; gateReason: string | null; steps: { node: string; status: string; output: any }[] }

async function workspace(key: string, role: 'admin' | 'editor' = 'admin'): Promise<Session> {
  const ws = await prisma.workspace.create({ data: { name: `Story ${key}` } });
  const user = await prisma.user.create({ data: { email: `s-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'S', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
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

async function waitRun(s: Session, id: string, pred: (r: Run) => boolean, ms = 60_000): Promise<Run> {
  const end = Date.now() + ms;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${id}`)).body;
    if (pred(last!)) return last!;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timeout; last: ${last?.status}/${last?.gateReason} ${last?.steps.map((x) => `${x.node}:${x.status}`).join(' ')}`);
}

beforeAll(async () => {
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

describe('story writer simulator', () => {
  it.each([3, 8, 12])('writes a valid %i-minute story: right chapter count, ids resolve, every chapter under 180 s', (minutes) => {
    const d = simulateStory({ idea: 'A girl who can hear the river speak saves her village', genre: 'folk', style: 'storybook', language: 'en', minutes, narratorVoice: 'bm_george', voices: [{ id: 'af_heart', label: 'Heart', gender: 'female' }, { id: 'am_michael', label: 'Michael', gender: 'male' }, { id: 'bm_george', label: 'George', gender: 'male' }], seed: 'x' });
    expect(StoryDraft.safeParse(d).success).toBe(true);
    expect(d.chapters).toHaveLength(storyChapterCount(minutes));
    expect(storyProblems(d)).toEqual([]);
    expect(d.bible.characters.every((c) => c.voice !== 'bm_george')).toBe(true); // the narrator's voice is not reused
  });
});

describe('multi-voice pieces (docs/37 phase B)', () => {
  it('groups consecutive lines in the same voice into one turn', () => {
    expect(voiceTurns(['a', 'b', 'c', 'd'], ['n', 'n', 'x', 'n'])).toEqual([
      { voice: 'n', text: 'a b', from: 0, to: 1 }, { voice: 'x', text: 'c', from: 2, to: 2 }, { voice: 'n', text: 'd', from: 3, to: 3 },
    ]);
    expect(voiceTurns(['a', 'b'], ['n', 'n'])).toHaveLength(1);
  });

  it('joins turns into one track with a pause between, resampling to the first rate', () => {
    const tone = (ms: number, rate: number) => encodeWav16(new Float32Array(Math.round((ms / 1000) * rate)).fill(0.25), rate);
    const j = joinWavs([tone(500, 24_000), tone(300, 16_000), tone(200, 24_000)], 250);
    expect(j.sampleRate).toBe(24_000);
    expect(j.startsMs).toEqual([0, 750, 1300]);
    expect(j.durationMs).toBe(1500);
    expect(parseWav(j.wav).durationMs).toBe(1500);
  });

  it('captions break where another speaker starts, even mid-sentence', () => {
    const words = ['The', 'lamp', 'went', 'dark', 'Who', 'is', 'there'].map((w, i) => ({ w, s: i * 0.4, e: i * 0.4 + 0.3 }));
    const scenes = [{ text: 'The lamp went dark', speaker: 'narrator' }, { text: 'Who is there', speaker: 'c1', voice: 'af_bella' }];
    const breaks = speakerBreaks(scenes, words, 3000);
    expect(breaks).toHaveLength(1);
    expect(breaks[0]).toBeGreaterThan(1.5);
    expect(breaks[0]).toBeLessThan(1.6);
    expect(speakerBreaks([{ text: 'a b c', speaker: 'narrator' }, { text: 'd e', speaker: 'narrator' }], words.slice(0, 5), 2000)).toEqual([]);
    for (const style of ['karaoke', 'clean'] as const) {
      const lines = (b?: number[]) => captionsAss({ words, width: 1920, height: 1080, style, breaks: b }).split('\n').filter((l) => l.startsWith('Dialogue:'));
      expect(lines()).toHaveLength(1); // no punctuation, no pause: one phrase
      const split = lines(breaks);
      expect(split).toHaveLength(2);
      expect(split[0]).toContain('dark');
      expect(split[0]).not.toContain('Who');
      expect(split[1]).toContain('Who');
    }
  });
});

describe('Story Mode (docs/37 phase A)', () => {
  let s: Session;
  let clientId: string;
  let story: StoryView;
  let etag: string;

  beforeAll(async () => {
    s = await workspace('a');
    const c = await send(s, 'post', '/clients', { name: `Kahaani ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
    expect(c.status).toBe(201);
    clientId = c.body.id;
  });

  it('refuses a bad brief and a client of another workspace', async () => {
    expect((await send(s, 'post', '/stories', { clientId, idea: 'short' })).status).toBe(400);
    expect((await send(s, 'post', '/stories', { clientId, idea: 'A long enough idea for a story', minutes: 30 })).status).toBe(400);
    const other = await workspace('stranger', 'editor');
    expect((await send(other, 'post', '/stories', { clientId, idea: 'A long enough idea for a story' })).status).toBe(404);
  });

  it('writes the story: a 16:9 project, one video per chapter, each with the chapter lines as its script, billed outside any run', async () => {
    const r = await send(s, 'post', '/stories', { clientId, idea: 'A lamp-maker\'s daughter discovers the lamps of her village can hold memories', genre: 'folk', style: 'storybook', language: 'en', minutes: 6, narratorVoice: 'bm_george' });
    expect(r.status).toBe(201);
    story = r.body;
    etag = r.headers.etag;
    expect(etag).toBe('"v1"');
    expect(story.chapters).toHaveLength(storyChapterCount(6));
    expect(story.narratorVoice).toBe('bm_george');
    expect(story.simulated).toBe(true);
    expect(story.chapters.every((c) => c.videoId && c.state === 'draft' && !c.stale && c.estSeconds > 15 && c.estSeconds <= 180)).toBe(true);
    expect(story.estSeconds).toBeGreaterThan(240);

    const project = await prisma.project.findUniqueOrThrow({ where: { id: story.projectId } });
    expect(project).toMatchObject({ aspectRatio: '16x9', voice: 'bm_george', platforms: ['youtube'], clientId });
    const videos = await prisma.video.findMany({ where: { projectId: story.projectId }, orderBy: { seq: 'asc' } });
    expect(videos.map((v) => v.storyChapterNo)).toEqual(story.chapters.map((c) => c.chapterNo));
    const script = await prisma.script.findFirstOrThrow({ where: { videoId: videos[0].id } });
    const scenes = script.scenes as { sceneNo: number; text: string; speaker: string }[];
    expect(scenes.map((x) => x.text)).toEqual(story.chapters[0].lines.map((l) => l.text));
    expect(script.cta).toBe(`Next: ${story.chapters[1].title}`);
    const usage = await prisma.aiUsage.findMany({ where: { workspaceId: s.workspaceId, runId: null } });
    expect(usage.length).toBeGreaterThanOrEqual(1);

    const list = await get(s, '/stories');
    expect(list.body.items).toEqual([expect.objectContaining({ id: story.id, chapters: story.chapters.length, approvedChapters: 0 })]);
    // Another workspace cannot see it.
    const other = await workspace('other');
    expect((await get(other, `/stories/${story.id}`)).status).toBe(404);
  });

  it('edits need If-Match, keep ids consistent, and changed lines become a new script version of that chapter', async () => {
    const chapters = story.chapters.map(({ videoId: _v, estSeconds: _e, state: _s, runId: _r, runStatus: _rs, stale: _st, ...c }) => c);
    expect((await send(s, 'patch', `/stories/${story.id}`, { title: 'The Memory Lamps' })).status).toBe(412);
    const bad = structuredClone(chapters);
    bad[0].lines[0].speaker = 'c9';
    expect((await send(s, 'patch', `/stories/${story.id}`, { chapters: bad }, etag)).status).toBe(400);
    expect((await send(s, 'patch', `/stories/${story.id}`, { chapters: chapters.slice(0, 2) }, etag)).status).toBe(400);

    const edited = structuredClone(chapters);
    edited[1].lines[0].text = 'Nobody noticed when the first lamp went dark, except Tara.';
    const bible = { ...story.bible, characters: story.bible.characters.map((c, k) => (k === 0 ? { ...c, look: 'young woman, indigo sari with silver border, a brass lamp always in hand' } : c)) };
    const r = await send(s, 'patch', `/stories/${story.id}`, { title: 'The Memory Lamps', chapters: edited, bible }, etag);
    expect(r.status).toBe(200);
    expect(r.headers.etag).toBe('"v2"');
    expect(r.body.title).toBe('The Memory Lamps');
    expect(r.body.bible.characters[0].look).toContain('brass lamp');
    etag = r.headers.etag;
    story = r.body;
    const ch2 = await prisma.script.findMany({ where: { videoId: story.chapters[1].videoId! }, orderBy: { version: 'asc' } });
    expect(ch2.map((x) => x.source)).toEqual(['generated', 'edited']);
    expect((ch2[1].scenes as { text: string }[])[0].text).toContain('first lamp went dark');
    expect(await prisma.script.count({ where: { videoId: story.chapters[2].videoId! } })).toBe(1); // untouched chapter
    expect((await send(s, 'patch', `/stories/${story.id}`, { title: 'Stale' }, '"v1"')).status).toBe(412);
  });

  it('a chapter runs storyboard → client approval in 16:9, drawn from the story bible', async () => {
    const r = await send(s, 'post', `/stories/${story.id}/chapters/1/runs`, { simulate: { fakeMedia: true } });
    expect(r.status).toBe(201);
    const run = await waitRun(s, r.body.runId, (x) => x.status === 'waiting' && x.gateReason === 'client_approval');
    const on = run.steps.filter((x) => x.status !== 'disabled').map((x) => x.node);
    expect(on).toEqual(['start', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval']);
    const board = await prisma.storyboard.findFirstOrThrow({ where: { videoId: story.chapters[0].videoId! }, include: { scenes: { orderBy: { sceneNo: 'asc' } } } });
    expect(board.scenes).toHaveLength(story.chapters[0].lines.length);
    expect(board.style).toMatch(/storybook/i);
    expect((board.character as { description: string }).description).toContain('brass lamp');
    expect(board.scenes.every((x) => /Horizontal 16:9/.test(x.prompt) && !/Vertical 9:16/.test(x.prompt))).toBe(true);
    const placeName = story.bible.places.find((p) => p.id === story.chapters[0].lines[0].place)!.name;
    expect(board.scenes[0].prompt).toContain(placeName);
    const motionLines = story.chapters[0].lines.map((l, k) => (l.kind === 'motion' ? k + 1 : 0)).filter(Boolean);
    expect(board.scenes.filter((x) => x.videoModeOverride === 'motion').map((x) => x.sceneNo)).toEqual(motionLines);

    const v = (await get(s, `/stories/${story.id}`)).body as StoryView;
    expect(v.chapters[0]).toMatchObject({ state: 'in_review', runId: r.body.runId, stale: false });
    // Starting the same chapter again while it waits is refused; "start all" skips it and starts the rest.
    expect((await send(s, 'post', `/stories/${story.id}/chapters/1/runs`, {})).status).toBe(409);
  });

  it('phase B: each line is spoken in its speaker\'s voice, one speech call and one word alignment per turn', async () => {
    story = (await get(s, `/stories/${story.id}`)).body;
    const ch = story.chapters[0];
    const script = await prisma.script.findFirstOrThrow({ where: { videoId: ch.videoId! }, orderBy: { version: 'desc' } });
    const scenes = script.scenes as { text: string; speaker: string; voice?: string }[];
    const own = new Map(story.bible.characters.map((c) => [c.id, c.voice]));
    expect(story.bible.characters.some((c) => c.voice && c.voice !== story.narratorVoice)).toBe(true);
    scenes.forEach((sc, k) => {
      expect(sc.speaker).toBe(ch.lines[k].speaker);
      expect(sc.voice).toBe(sc.speaker === 'narrator' ? undefined : own.get(sc.speaker) ?? undefined);
    });
    const voices = scenes.map((sc) => sc.voice ?? story.narratorVoice);
    const turns = voiceTurns(scenes.map((sc) => sc.text), voices);
    expect(turns.length).toBeGreaterThan(1);

    const run = (await get(s, `/runs/${ch.runId}`)).body as Run;
    const out = run.steps.find((x) => x.node === 'voice')!.output;
    expect(out).toMatchObject({ voice: story.narratorVoice, turns: turns.length });
    expect([...out.voices].sort()).toEqual([...new Set(voices)].sort());
    const usage = await prisma.aiUsage.findMany({ where: { runId: ch.runId! } });
    expect(usage.filter((u) => 'chars' in (u.units as object))).toHaveLength(turns.length);
    expect(usage.filter((u) => 'minutes' in (u.units as object))).toHaveLength(turns.length); // aligned turn by turn

    const track = (await get(s, `/videos/${ch.videoId}/voice`)).body as VoiceView;
    expect(track.voice).toBe(story.narratorVoice);
    expect(track.lines.map((l) => l.voice)).toEqual(voices);
    expect(track.lines[0].startMs).toBe(0);
    expect(track.lines.at(-1)!.endMs).toBe(track.durationMs);
  });

  it('phase B: changing a character\'s voice re-scripts only the chapters they speak in', async () => {
    const speakerOf = (no: number) => new Set(story.chapters[no - 1].lines.map((l) => l.speaker));
    const c = story.bible.characters.find((x) => speakerOf(1).has(x.id))!;
    const next = story.bible.characters.map((x) => x.voice).concat('af_heart', 'am_fenrir', 'bf_emma').find((v) => v && v !== c.voice && v !== story.narratorVoice)!;
    const counts = async () => Promise.all(story.chapters.map((x) => prisma.script.count({ where: { videoId: x.videoId! } })));
    const before = await counts();
    const bible = { ...story.bible, characters: story.bible.characters.map((x) => (x.id === c.id ? { ...x, voice: next } : x)) };
    const r = await send(s, 'patch', `/stories/${story.id}`, { bible }, etag);
    expect(r.status).toBe(200);
    etag = r.headers.etag;
    story = r.body;
    const after = await counts();
    story.chapters.forEach((x, k) => expect(after[k] - before[k]).toBe(speakerOf(x.chapterNo).has(c.id) ? 1 : 0));
    const latest = await prisma.script.findFirstOrThrow({ where: { videoId: story.chapters[0].videoId! }, orderBy: { version: 'desc' } });
    expect((latest.scenes as { speaker: string; voice?: string }[]).filter((x) => x.speaker === c.id).every((x) => x.voice === next)).toBe(true);
    expect(story.chapters[0].stale).toBe(true); // its voice-over used the old voice
  });

  it('editing a storyboarded chapter marks it stale until it runs again', async () => {
    const chapters = story.chapters.map(({ videoId: _v, estSeconds: _e, state: _s, runId: _r, runStatus: _rs, stale: _st, ...c }) => c);
    chapters[0].lines[1].text = 'The lamps flickered, and in their light the old songs returned.';
    const r = await send(s, 'patch', `/stories/${story.id}`, { chapters }, etag);
    expect(r.status).toBe(200);
    expect(r.body.chapters[0].stale).toBe(true);
    expect(r.body.chapters[1].stale).toBe(false);
  });
});

describe('full-story pieces (docs/37 phase C)', () => {
  it('writes YouTube timestamps and checks the cut', () => {
    expect([0, 59_999, 61_000, 3_725_000].map(storyStamp)).toEqual(['0:00', '0:59', '1:01', '1:02:05']);
    const marks = [{ chapterNo: 1, title: 'The Sign', startMs: 0 }, { chapterNo: 2, title: 'The Warning', startMs: 80_000 }, { chapterNo: 3, title: 'Home', startMs: 161_500 }];
    expect(storyDescription('A boy and a promise.', marks)).toBe('A boy and a promise.\n\nChapters\n0:00 1. The Sign\n1:20 2. The Warning\n2:41 3. Home');
    expect(fullCutQc({ durationMs: 240_000, sumMs: 240_100, marks, lufs: -14.2, width: 1920, height: 1080 }).status).toBe('pass');
    const two = fullCutQc({ durationMs: 160_000, sumMs: 160_000, marks: marks.slice(0, 2), lufs: -20, width: 1920, height: 1080 });
    expect(two.status).toBe('warn');
    expect(two.checks.filter((c) => !c.ok).map((c) => c.key)).toEqual(['chapters', 'loudness']);
    expect(fullCutQc({ durationMs: 165_000, sumMs: 165_000, marks: [...marks.slice(0, 2), { chapterNo: 3, title: 'x', startMs: 160_000 }], lufs: -14, width: 1080, height: 1920 }).checks.filter((c) => !c.ok).map((c) => c.key)).toEqual(['chapters', 'format']);
  });
});

describe('Story Mode (docs/37 phase C): joining the chapters', () => {
  jest.setTimeout(300_000);
  let s: Session;
  let story: StoryView;

  beforeAll(async () => {
    s = await workspace('join');
    const c = await send(s, 'post', '/clients', { name: `Kahaani ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
    const r = await send(s, 'post', '/stories', { clientId: c.body.id, idea: 'A fisher girl and a talking heron search for the river that went missing', genre: 'folk', style: 'storybook', language: 'en', minutes: 4 });
    expect(r.status).toBe(201);
    story = r.body;
    expect(story.chapters).toHaveLength(3);
    expect(story.fullCut).toBeNull();
    expect(story.join).toMatchObject({ ready: false, approved: 0, total: 3 });
  });

  /** A small real MP4 (test pattern + tone), as a chapter render. */
  const clip = async (file: string, o: { w: number; h: number; sec: number; freq: number }) => {
    await ffmpeg(['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=size=${o.w}x${o.h}:rate=24:duration=${o.sec}`, '-f', 'lavfi', '-i', `sine=frequency=${o.freq}:sample_rate=48000:duration=${o.sec}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file], { signal: AbortSignal.timeout(60_000) });
  };
  /** What a finished chapter run leaves: a master render of the chapter video and its pending approval. */
  const rendered = async (videoId: string, sec: number) => {
    const dir = mkdtempSync(joinPath(tmpdir(), 'story-ch-'));
    try {
      const file = joinPath(dir, 'ch.mp4');
      await clip(file, { w: 640, h: 360, sec, freq: 330 + sec * 10 });
      const video = await prisma.video.findUniqueOrThrow({ where: { id: videoId } });
      const meta = { workspaceId: video.workspaceId, projectId: video.projectId, videoId, runId: null };
      const asset = await app.get(MediaService).putFile({ ...meta, kind: 'render', file, mime: 'video/mp4', durationMs: sec * 1000, idempotencyKey: `test-ch:${videoId}:${sec}` });
      const n = ((await prisma.mediaVersion.aggregate({ where: { videoId }, _max: { version: true } }))._max.version ?? 0) + 1;
      const mv = await prisma.mediaVersion.create({ data: { workspaceId: video.workspaceId, projectId: video.projectId, videoId, version: n, format: '16x9', master: true, assetId: asset.id, sha256: asset.sha256, durationMs: sec * 1000, width: 640, height: 360, fps: 24, sizeBytes: asset.bytes, qcStatus: 'pass' } });
      await prisma.$transaction((tx) => app.get(ApprovalService).ensureLive(tx, mv, null));
      return mv;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };

  const approve = async (videoId: string) => {
    const ap = await prisma.approval.findFirstOrThrow({ where: { videoId, status: { not: 'void' } }, orderBy: { createdAt: 'desc' } });
    const r = await send(s, 'post', `/approvals/${ap.id}/decision`, { decision: 'approve' });
    expect(r.status).toBe(200);
  };

  it('refuses until every chapter is approved, then joins them into a pending full-story video', async () => {
    const none = await send(s, 'post', `/stories/${story.id}/join`);
    expect(none.status).toBe(409);
    expect(JSON.stringify(none.body)).toContain('not produced yet');
    for (const [k, ch] of story.chapters.entries()) await rendered(ch.videoId!, 11 + k);
    for (const ch of story.chapters.slice(0, 2)) await approve(ch.videoId!);
    const early = await send(s, 'post', `/stories/${story.id}/join`);
    expect(early.status).toBe(409);
    expect(JSON.stringify(early.body)).toContain('Chapter 3');
    await approve(story.chapters[2].videoId!);

    const v = (await get(s, `/stories/${story.id}`)).body as StoryView;
    expect(v.join).toMatchObject({ ready: true, approved: 3, blockers: [] });
    const r = await send(s, 'post', `/stories/${story.id}/join`);
    expect(r.status).toBe(200);
    const cut = (r.body as StoryView).fullCut!;
    const chapterVersions = await Promise.all(story.chapters.map((ch) => prisma.mediaVersion.findFirstOrThrow({ where: { videoId: ch.videoId!, master: true }, orderBy: { version: 'desc' } })));
    const sum = chapterVersions.reduce((t, x) => t + x.durationMs, 0);
    expect(Math.abs(cut.durationMs - sum)).toBeLessThanOrEqual(1000);
    expect(cut.chapters.map((c) => c.startMs)).toEqual([0, chapterVersions[0].durationMs, chapterVersions[0].durationMs + chapterVersions[1].durationMs]);
    expect(cut.description).toContain(`0:00 1. ${story.chapters[0].title}`);
    expect(cut.mode).toBe('copy');
    expect(cut.approval).toBe('pending');
    expect(cut.outdated).toBe(false);
    expect(cut.qc.checks.map((c) => c.key)).toEqual(['length', 'chapters', 'loudness', 'format']);
    expect(cut.qc.checks.find((c) => c.key === 'length')!.ok).toBe(true);
    expect(cut.qc.checks.find((c) => c.key === 'format')!.ok).toBe(true);
    expect(cut.lufs).not.toBeNull();

    const full = await prisma.video.findUniqueOrThrow({ where: { id: cut.videoId } });
    expect(full).toMatchObject({ storyChapterNo: 0, projectId: story.projectId, status: 'in_review' });
    const mv = await prisma.mediaVersion.findUniqueOrThrow({ where: { id: cut.versionId } });
    expect(mv).toMatchObject({ videoId: full.id, version: 1, format: '16x9', master: true, width: chapterVersions[0].width, height: chapterVersions[0].height });
    // The chapter marks are inside the file too.
    const dir = mkdtempSync(joinPath(tmpdir(), 'story-join-'));
    try {
      const file = joinPath(dir, 'full.mp4');
      await app.get(MediaService).downloadToFile(mv.assetId, file);
      const banner = (await ffmpeg(['-i', file], { signal: AbortSignal.timeout(30_000), okCodes: [0, 1] })).stderr;
      expect((banner.match(/Chapter #/g) ?? []).length).toBe(3);
      expect(banner).toContain(`1. ${story.chapters[0].title}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }

    // Chapters stay chapters: the full cut is not counted as one.
    const after = (await get(s, `/stories/${story.id}`)).body as StoryView;
    expect(after.chapters).toHaveLength(3);
    const list = await get(s, '/stories');
    expect(list.body.items[0]).toMatchObject({ chapters: 3, approvedChapters: 3 });
    // Joining the same approved chapters again returns the same cut.
    const again = await send(s, 'post', `/stories/${story.id}/join`);
    expect(again.body.fullCut.versionId).toBe(cut.versionId);
    expect(await prisma.mediaVersion.count({ where: { videoId: full.id } })).toBe(1);
  });

  it('the full cut is approved like any video, then the publish form starts from the chapter description', async () => {
    const v = (await get(s, `/stories/${story.id}`)).body as StoryView;
    const cut = v.fullCut!;
    await approve(cut.videoId);
    const after = (await get(s, `/stories/${story.id}`)).body as StoryView;
    expect(after.fullCut!.approval).toBe('approved');
    expect((await prisma.video.findUniqueOrThrow({ where: { id: cut.videoId } })).status).toBe('approved');
    const setup = await get(s, `/versions/${cut.versionId}/publish-setup`);
    expect(setup.status).toBe(200);
    expect(setup.body.approved).toBe(true);
    expect(setup.body.defaults.title).toBe(after.title.slice(0, 100));
    expect(setup.body.defaults.caption).toBe(cut.description);
    // A chapter can't be produced again through the full cut's number.
    expect((await send(s, 'post', `/stories/${story.id}/chapters/0/runs`, {})).status).toBe(404);
  });

  it('a newer approved chapter render makes the cut outdated; joining again makes version 2 and voids the old approval', async () => {
    const before = ((await get(s, `/stories/${story.id}`)).body as StoryView).fullCut!;
    await rendered(story.chapters[1].videoId!, 14);
    const waiting = (await get(s, `/stories/${story.id}`)).body as StoryView;
    expect(waiting.join.ready).toBe(false);
    expect(waiting.fullCut!.outdated).toBe(true);
    await approve(story.chapters[1].videoId!);
    const r = await send(s, 'post', `/stories/${story.id}/join`);
    expect(r.status).toBe(200);
    const cut = (r.body as StoryView).fullCut!;
    expect(cut.version).toBe(2);
    expect(cut.outdated).toBe(false);
    expect(cut.approval).toBe('pending');
    expect(cut.chapters[2].startMs - cut.chapters[1].startMs).toBe(14_000);
    expect((await prisma.approval.findFirstOrThrow({ where: { mediaVersionId: before.versionId } })).status).toBe('void');
  });

  it('chapters of different sizes are re-encoded to the first one\'s frame', async () => {
    const dir = mkdtempSync(joinPath(tmpdir(), 'story-enc-'));
    try {
      const a = joinPath(dir, 'a.mp4'), b = joinPath(dir, 'b.mp4'), out = joinPath(dir, 'out.mp4');
      await clip(a, { w: 640, h: 360, sec: 3, freq: 440 });
      await clip(b, { w: 320, h: 240, sec: 2, freq: 550 });
      const r = await app.get(RenderService).joinFiles([a, b], out, { titles: ['One', 'Two'] }, AbortSignal.timeout(120_000));
      expect(r.mode).toBe('encode');
      expect(r.startsMs[0]).toBe(0);
      expect(Math.abs(r.startsMs[1]! - 3000)).toBeLessThan(150);
      expect(Math.abs(r.durationMs - 5000)).toBeLessThan(250);
      const probe = await app.get(RenderService).probePath(out);
      expect([probe.width, probe.height]).toEqual([640, 360]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('phase D pieces (docs/37 §9)', () => {
  const voices = [{ id: 'af_heart', label: 'Heart', gender: 'female' }, { id: 'am_michael', label: 'Michael', gender: 'male' }, { id: 'bm_george', label: 'George', gender: 'male' }];
  const draft = (minutes: number) => simulateStory({ idea: 'A boy follows a lantern into the hills', genre: 'folk', style: 'storybook', language: 'en', minutes, narratorVoice: 'bm_george', voices, seed: 'd' });

  it('picks a music bed from the beat and genre; a chapter\'s own choice wins', () => {
    expect(storyMusicFor('hook', 'folk')).toBe('suspense');
    expect(storyMusicFor('climax', 'folk')).toBe('cinematic');
    expect(storyMusicFor('resolution', 'folk')).toBe('calm');
    expect(STORY_BEATS.map((b) => storyMusicFor(b, 'kids'))).not.toContain('suspense'); // bedtime stories never get the suspense bed
    expect(storyMusicFor('rising', 'horror')).toBe('suspense');
    expect(chapterMusic({ beat: 'hook', music: 'upbeat' }, 'folk')).toBe('upbeat');
    expect(chapterMusic({ beat: 'hook', music: null }, 'folk')).toBe('suspense');
  });

  it('the suspense bed is audible, does not clip and differs from the calm one', async () => {
    const [sus, calm] = await Promise.all([musicBed('suspense', 4), musicBed('calm', 4)]);
    let peak = 0, sq = 0;
    const n = (sus.length - 44) / 2;
    for (let i = 0; i < n; i++) { const x = sus.readInt16LE(44 + i * 2) / 32768; peak = Math.max(peak, Math.abs(x)); sq += x * x; }
    expect(peak).toBeLessThan(0.99);
    expect(Math.sqrt(sq / n)).toBeGreaterThan(0.01);
    expect(sus.equals(calm)).toBe(false);
  });

  it('checks a story for YouTube before producing', () => {
    const d = draft(8);
    const ok = storyChecks(d, { language: 'en', minutes: 8, style: 'storybook' });
    const by = (xs: typeof ok, k: string) => xs.find((c) => c.key === k)!;
    expect(by(ok, 'hook').status).toBe('ok');
    expect(by(ok, 'chapters').status).toBe('ok');
    expect(by(ok, 'disclosure').status).toBe('info');
    const flat = structuredClone(d);
    flat.chapters[0].beat = 'rising';
    flat.chapters.forEach((c) => c.lines.forEach((l) => { l.speaker = 'narrator'; l.kind = 'still'; }));
    const bad = storyChecks(flat, { language: 'en', minutes: 8, style: 'cinematic' });
    expect(by(bad, 'hook').status).toBe('warn');
    expect(by(bad, 'slideshow').status).toBe('warn');
    expect(by(bad, 'disclosure').status).toBe('warn');
    expect(by(storyChecks({ chapters: d.chapters.slice(0, 2) }, { language: 'en', minutes: 8, style: 'ink' }), 'chapters').status).toBe('warn');
  });

  it('the rewrite simulator keeps the line usable and honours "shorter"', () => {
    const base = { title: 'T', logline: 'L', chapterTitle: 'C', language: 'en', speaker: 'Narrator', prev: null, next: null, seed: 's' };
    const text = 'The river rose higher than anyone could remember, and the whole village gathered on the steps to watch.';
    const r = simulateRewrite({ ...base, text, instruction: null });
    expect(r.text).not.toBe(text);
    expect(r.caption.length).toBeLessThanOrEqual(60);
    expect(simulateRewrite({ ...base, text, instruction: 'make it shorter' }).text.split(/\s+/).length).toBeLessThan(text.split(/\s+/).length);
  });
});

describe('Story Mode (docs/37 phase D): hero clips, music, references, estimate, rewrite', () => {
  jest.setTimeout(240_000);
  let s: Session;
  let story: StoryView;
  let etag: string;
  const plain = (v: StoryView) => v.chapters.map(({ videoId: _v, estSeconds: _e, state: _s, runId: _r, runStatus: _rs, stale: _st, ...c }) => c);

  beforeAll(async () => {
    s = await workspace('phase-d');
    const c = await send(s, 'post', '/clients', { name: `Kahaani ${Math.random().toString(36).slice(2, 6)}`, defaultPlatforms: ['youtube'] });
    const r = await send(s, 'post', '/stories', { clientId: c.body.id, idea: 'A shepherd girl and her grandfather guard a mountain pass from a winter spirit', genre: 'folk', style: 'storybook', language: 'en', minutes: 3 });
    expect(r.status).toBe(201);
    story = r.body;
    etag = r.headers.etag;
    expect(story.refs).toEqual([]);
  });

  it('each chapter video gets the music bed of its beat; choosing one on the story moves it to the video', async () => {
    const vids = await prisma.video.findMany({ where: { projectId: story.projectId, storyChapterNo: { gt: 0 } }, orderBy: { storyChapterNo: 'asc' } });
    expect(vids.map((v) => v.music)).toEqual(story.chapters.map((c) => storyMusicFor(c.beat, 'folk')));
    const chapters = plain(story);
    chapters[1].music = 'upbeat';
    // Chapter 1, four short lines covering each case: two characters in the picture (focus = the first), a motion
    // line, a character speaking among others (focus = the speaker), and a hero line with nobody in it.
    const [c1, c2] = story.bible.characters;
    const base = { caption: 'The pass', place: story.bible.places[0].id, time: 'dusk' as const, shot: 'wide' as const };
    chapters[0].lines = [
      { ...base, speaker: 'narrator', text: 'Snow came early to the pass that year, and the old bells rang by themselves.', cast: [c1.id, c2.id], kind: 'still' },
      { ...base, speaker: 'narrator', text: 'Three roads met at the pass, and only one of them led home.', cast: [], kind: 'motion' },
      { ...base, speaker: c2.id, text: 'Stay close to the fire tonight, little one. Something is walking on the ridge.', cast: [c1.id, c2.id], shot: 'close', kind: 'still' },
      { ...base, speaker: 'narrator', text: 'Then the wind stopped, and every lantern on the mountain went out at once.', cast: [], kind: 'hero' },
    ];
    const r = await send(s, 'patch', `/stories/${story.id}`, { chapters }, etag);
    expect(r.status).toBe(200);
    etag = r.headers.etag;
    story = r.body;
    expect(story.chapters[1].music).toBe('upbeat');
    expect((await prisma.video.findUniqueOrThrow({ where: { id: story.chapters[1].videoId! } })).music).toBe('upbeat');
    expect((await prisma.video.findUniqueOrThrow({ where: { id: story.chapters[0].videoId! } })).music).toBe(storyMusicFor(story.chapters[0].beat, 'folk'));
  });

  it('prices every chapter from its lines (hero clips cost more) and the character pictures still to draw', async () => {
    const r = await send(s, 'post', `/stories/${story.id}/estimate`, {});
    expect(r.status).toBe(200);
    const e = r.body as StoryEstimate;
    expect(e.chapters.map((c) => c.chapterNo)).toEqual(story.chapters.map((c) => c.chapterNo));
    expect(e.chapters[0]).toMatchObject({ hero: 1, motion: 1, scenes: story.chapters[0].lines.length, toProduce: true });
    expect(e.chapters.every((c) => c.costUsd >= 0)).toBe(true); // stills on free tiers can cost nothing
    const inPicture = new Set(story.chapters.flatMap((c) => c.lines.flatMap((l) => l.cast)));
    expect(e.references.missing).toBe(inPicture.size);
    expect(e.remainingUsd).toBeCloseTo(e.chapters.reduce((t, c) => t + c.costUsd, 0) + e.references.costUsd, 3);
    expect(e.simulated).toBe(true);
    // Unsaved edits are priced as sent: every line a hero clip costs more than one.
    const allHero = await send(s, 'post', `/stories/${story.id}/estimate`, { chapters: [{ chapterNo: 1, lines: story.chapters[0].lines.map((l) => ({ text: l.text, kind: 'hero' })) }] });
    expect(allHero.status).toBe(200);
    expect(allHero.body.chapters[0].costUsd).toBeGreaterThan(e.chapters[0].costUsd);
    expect(allHero.body.chapters[1].costUsd).toBeCloseTo(e.chapters[1].costUsd, 6); // not sent: as saved
    expect((await send(s, 'post', `/stories/${story.id}/estimate`, { chapters: [{ chapterNo: 1, lines: [{ text: 'x', kind: 'giant' }] }] })).status).toBe(400);
  });

  it('rewrites one line without saving it, billed outside any run', async () => {
    const before = await prisma.aiUsage.count({ where: { workspaceId: s.workspaceId, runId: null } });
    const r = await send(s, 'post', `/stories/${story.id}/rewrite`, { chapterNo: 1, line: 0, instruction: 'more suspense' });
    expect(r.status).toBe(200);
    expect(r.body.text).not.toBe(story.chapters[0].lines[0].text);
    expect(r.body.caption.length).toBeGreaterThan(0);
    expect(r.body.simulated).toBe(true);
    expect(await prisma.aiUsage.count({ where: { workspaceId: s.workspaceId, runId: null } })).toBe(before + 1);
    const again = (await get(s, `/stories/${story.id}`)).body as StoryView;
    expect(again.version).toBe(story.version); // nothing saved
    expect((await send(s, 'post', `/stories/${story.id}/rewrite`, { chapterNo: 1, line: 19 })).status).toBe(404);
    expect((await send(s, 'post', `/stories/${story.id}/rewrite`, { chapterNo: 1, line: 0, instruction: 'x'.repeat(201) })).status).toBe(400);
  });

  it('draws a character reference picture once per look; redraw replaces it; a new look makes it out of date', async () => {
    const c1 = story.bible.characters[0];
    const r = await send(s, 'post', `/stories/${story.id}/characters/${c1.id}/reference`, {});
    expect(r.status).toBe(200);
    const ref = (r.body as StoryView).refs.find((x) => x.characterId === c1.id)!;
    expect(ref).toMatchObject({ current: true });
    const same = await send(s, 'post', `/stories/${story.id}/characters/${c1.id}/reference`, {});
    expect(same.body.refs.find((x: { characterId: string }) => x.characterId === c1.id).url).toBe(ref.url);
    expect(await prisma.storyCharacterRef.count({ where: { storyId: story.id, characterId: c1.id } })).toBe(1);
    const redrawn = await send(s, 'post', `/stories/${story.id}/characters/${c1.id}/reference`, { redraw: true });
    expect(redrawn.status).toBe(200);
    expect(redrawn.body.refs.find((x: { characterId: string }) => x.characterId === c1.id).url).not.toBe(ref.url);
    expect(await prisma.storyCharacterRef.count({ where: { storyId: story.id, characterId: c1.id } })).toBe(1);
    expect((await send(s, 'post', `/stories/${story.id}/characters/c9/reference`, {})).status).toBe(404);
    expect((await send(s, 'post', `/stories/${story.id}/characters/x1/reference`, {})).status).toBe(404);

    const bible = structuredClone(story.bible);
    bible.characters[0].look = `${bible.characters[0].look}, a red woollen scarf`;
    const p = await send(s, 'patch', `/stories/${story.id}`, { bible }, etag);
    expect(p.status).toBe(200);
    etag = p.headers.etag;
    story = p.body;
    expect(story.refs.find((x) => x.characterId === c1.id)).toMatchObject({ current: false });
    const e = (await send(s, 'post', `/stories/${story.id}/estimate`, {})).body as StoryEstimate;
    expect(e.references.missing).toBe(new Set(story.chapters.flatMap((c) => c.lines.flatMap((l) => l.cast))).size); // c1's new look needs a new picture
  });

  it('a chapter run makes hero lines AI clips and draws each scene\'s own character with that character\'s reference', async () => {
    // Real image and clip steps (simulated providers, tiny renders), so the story reference path actually runs.
    const r = await send(s, 'post', `/stories/${story.id}/chapters/1/runs`, {});
    expect(r.status).toBe(201);
    await waitRun(s, r.body.runId, (x) => x.status === 'waiting' && x.gateReason === 'client_approval', 200_000);
    const ch = story.chapters[0];
    const board = await prisma.storyboard.findFirstOrThrow({ where: { videoId: ch.videoId! }, include: { scenes: { orderBy: { sceneNo: 'asc' } } } });
    expect(board.scenes.map((x) => x.videoModeOverride)).toEqual(ch.lines.map((l) => STORY_KIND_MODE[l.kind]));
    const step = await prisma.workflowStep.findFirstOrThrow({ where: { runId: r.body.runId, node: 'image' } });
    const tasks = await prisma.stepTask.findMany({ where: { stepId: step.id }, orderBy: { sceneNo: 'asc' } });
    const refs = await prisma.storyCharacterRef.findMany({ where: { storyId: story.id } });
    const lookSha = (look: string) => createHash('sha256').update(look.trim()).digest('hex');
    let checked = 0;
    for (const t of tasks) {
      const line = ch.lines[t.sceneNo! - 1];
      const out = t.output as { characterRefAssetId?: string; skipped?: string };
      if (line.kind === 'motion') { expect(out.skipped).toMatch(/Motion/); continue; }
      const focusId = line.cast.includes(line.speaker) ? line.speaker : line.cast[0];
      if (!focusId) { expect(out.characterRefAssetId).toBeUndefined(); continue; }
      const c = story.bible.characters.find((x) => x.id === focusId)!;
      const row = refs.find((x) => x.characterId === focusId && x.lookSha === lookSha(c.look));
      expect(row).toBeTruthy();
      expect(out.characterRefAssetId).toBe(row!.assetId);
      checked++;
    }
    expect(checked).toBe(2); // line 1 (focus c1) and line 3 (focus c2, the speaker)
    expect(new Set(tasks.map((t) => (t.output as { characterRefAssetId?: string }).characterRefAssetId).filter(Boolean)).size).toBe(2); // two different faces
    const clip = await prisma.workflowStep.findFirstOrThrow({ where: { runId: r.body.runId, node: 'video' } });
    const heroNo = ch.lines.findIndex((l) => l.kind === 'hero') + 1;
    const heroTask = await prisma.stepTask.findFirstOrThrow({ where: { stepId: clip.id, sceneNo: heroNo } });
    expect((heroTask.output as { mode: string }).mode).toBe('premium');
    // The view now shows every character in chapter 1's pictures with a current reference.
    const v = (await get(s, `/stories/${story.id}`)).body as StoryView;
    const drawn = new Set(ch.lines.filter((l) => l.kind !== 'motion').map((l) => (l.cast.includes(l.speaker) ? l.speaker : l.cast[0])).filter(Boolean));
    for (const id of drawn) expect(v.refs.find((x) => x.characterId === id)).toMatchObject({ current: true });
  });
});

