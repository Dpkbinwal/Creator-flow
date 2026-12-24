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
import { speakerBreaks, storyChapterCount, storyProblems, StoryDraft, voiceTurns, type StoryView, type VoiceView } from '@cf/shared';
import { joinWavs } from '../src/modules/ai-gateway/public';
import { encodeWav16, parseWav } from '../src/modules/ai-gateway/internal/engines/wav';
import { captionsAss } from '../src/modules/render/internal/captions';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { simulateStory } from '../src/modules/story/internal/story-prompt';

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

  it('phase B: each line is spoken in its speaker\'s voice, one speech call per turn, then one alignment', async () => {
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
    expect(usage.filter((u) => 'minutes' in (u.units as object))).toHaveLength(1);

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
