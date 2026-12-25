/**
 * docs/38 §3.1 Create chat against the real app (simulated AI, real tiny renders, real Redis queues):
 * a prompt becomes a plan (queued job), "Change the plan" rewrites it, Make it creates the video in the workspace's
 * Inbox project (created once, even for two Make its at the same moment), saves the outline as the script and starts a
 * run that skips script writing; "make scene 3 brighter" becomes a confirm card and, once confirmed, remakes scene 3
 * only and a new cut (v2); the agent acts with the person's role (editors get no admin changes, the regeneration limit
 * applies); conversations are private to their author (admins may read) and never visible to another workspace.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import type { AgentConversationView } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { shorten } from '../src/modules/agent/internal/agent.service';
import { editPrompt, planPrompt } from '../src/modules/agent/internal/prompts';

const API = '/api/v1';
const PW = 'correct horse battery staple';
jest.setTimeout(600_000);
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.38.${ipSeq++}`;

interface S { agent: TestAgent; csrf: string; userId: string; workspaceId: string }
let app: INestApplication;
let prisma: PrismaClient;

async function member(workspaceId: string, role: 'owner' | 'admin' | 'editor'): Promise<S> {
  const email = `agent-${randomUUID().slice(0, 8)}@test.local`;
  const u = await prisma.user.create({ data: { email, name: `Asha ${email.slice(6, 10)}`, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: u.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, userId: u.id, workspaceId };
}
const newWorkspace = async (name: string) => (await prisma.workspace.create({ data: { name: `${name} ${randomUUID().slice(0, 6)}`, defaultVideoMode: 'cheap' } })).id;
const post = (s: S, url: string, body: object = {}) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: S, url: string) => s.agent.get(`${API}${url}`);

async function waitConv(s: S, id: string, pred: (c: AgentConversationView) => boolean, ms = 300_000): Promise<AgentConversationView> {
  const end = Date.now() + ms;
  let last: AgentConversationView | undefined;
  while (Date.now() < end) {
    const r = await get(s, `/agent/conversations/${id}`);
    expect(r.status).toBe(200);
    last = r.body;
    if (pred(last!)) return last!;
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`timeout; last: ${last?.phase} pending=${last?.pending} run=${last?.run?.status}/${last?.run?.gateReason} ${last?.run?.steps.map((x) => `${x.node}:${x.status}`).join(' ')} err=${last?.run?.error} msgs=${last?.messages.map((m) => m.text.slice(0, 80)).join(' | ')}`);
}
const idle = (c: AgentConversationView) => c.pending === null;
const lastCard = (c: AgentConversationView) => c.messages[c.messages.length - 1]!.cards;
const PROMPT = 'A 30-second reel on 3 AI tools every café should use. Claymation look, friendly English voice, for Instagram.';

async function planned(s: S, prompt = PROMPT) {
  const r = await post(s, '/agent/conversations', { prompt });
  expect(r.status).toBe(201);
  expect(r.body.pending).toBe('plan');
  return waitConv(s, r.body.id, (c) => idle(c) && c.phase === 'planned', 60_000);
}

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

describe('Create chat: plan → make → edit by chat', () => {
  let ws: string;
  let owner: S;
  let editor: S;
  let editor2: S;
  let conv: AgentConversationView;

  beforeAll(async () => {
    ws = await newWorkspace('Agent');
    owner = await member(ws, 'owner');
    editor = await member(ws, 'editor');
    editor2 = await member(ws, 'editor');
  });

  it('writes a plan in the background, and "Change the plan" rewrites it before anything is made', async () => {
    conv = await planned(editor);
    const plan = conv.plan!;
    expect(plan.lines).toHaveLength(5); // hook + 3 tools + call to action
    expect(plan.lines[0]!.text).toMatch(/café/i);
    expect(plan).toMatchObject({ lengthSeconds: 30, look: 'Claymation', voice: 'af_heart', platforms: ['instagram'], target: { kind: 'inbox' }, version: 1 });
    // Cheap mode runs on the free stack in simulation, so the honest estimate may be 0 credits.
    expect(plan.estimate.credits).toBeGreaterThanOrEqual(0);
    expect(plan.estimate.minutes).toBeGreaterThan(0);
    expect(conv.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(conv.messages[1]!.text).toMatch(/Inbox project/);
    expect(conv.run).toBeNull();
    // The plan writer is billed outside any run, like other editor actions.
    expect(await prisma.aiUsage.count({ where: { workspaceId: ws, runId: null } })).toBeGreaterThan(0);

    const r = await post(editor, `/agent/conversations/${conv.id}/messages`, { text: 'Make it 20 seconds and use a British male voice' });
    expect(r.status).toBe(200);
    conv = await waitConv(editor, conv.id, (c) => idle(c) && c.plan?.version === 2, 60_000);
    expect(conv.plan).toMatchObject({ lengthSeconds: 20, voice: 'bm_george', look: 'Claymation' });
    expect(conv.plan!.lines).toHaveLength(5);
    expect(lastCard(conv)[0]).toMatchObject({ type: 'plan' });
  });

  it('Make it: Inbox client + project created, outline saved as the script, a run without script writing started', async () => {
    const r = await post(editor, `/agent/conversations/${conv.id}/make`);
    expect(r.status).toBe(200);
    conv = r.body;
    expect(conv.run).not.toBeNull();
    expect(conv.project).toMatchObject({ title: 'Inbox', clientName: 'Inbox', inbox: true });
    expect(conv.messages[conv.messages.length - 1]!.versionLabel).toBe('v1');
    // Make it twice: refused, no second video.
    expect((await post(editor, `/agent/conversations/${conv.id}/make`)).status).toBe(409);

    const script = await prisma.script.findFirstOrThrow({ where: { videoId: conv.videoId! }, orderBy: { version: 'desc' } });
    expect(script.version).toBe(1);
    expect((script.scenes as { text: string }[]).map((x) => x.text)).toEqual(conv.plan!.lines.map((l) => l.text));
    const video = await prisma.video.findUniqueOrThrow({ where: { id: conv.videoId! } });
    expect(video).toMatchObject({ targetSeconds: 20, voice: 'bm_george', language: 'en', seq: 1 }); // the Inbox's Video #1 was used, not left empty
    const steps = await prisma.workflowStep.findMany({ where: { runId: conv.run!.id } });
    const st = Object.fromEntries(steps.map((x) => [x.node, x]));
    expect(['niche', 'research', 'script', 'publish'].map((n) => st[n]!.status)).toEqual(['disabled', 'disabled', 'disabled', 'disabled']);
    expect(st.story!.guidance).toMatch(/Claymation/);
    expect(await prisma.agentInbox.count({ where: { workspaceId: ws } })).toBe(1);
    expect(await prisma.client.count({ where: { workspaceId: ws, name: 'Inbox' } })).toBe(1);
  });

  it('progress comes from the run; the first cut becomes v1 with a playable final video', async () => {
    conv = await waitConv(editor, conv.id, (c) => c.phase === 'ready' || c.run?.status === 'failed');
    expect(conv.phase).toBe('ready');
    expect(conv.run!.steps.map((x) => x.node)).toEqual(['story', 'voice', 'image', 'video', 'edit', 'qc', 'approval']);
    expect(conv.run!.scenes).toEqual({ done: 5, total: 5 });
    expect(conv.final?.url).toMatch(/^https?:\/\//);
    expect(conv.final?.downloadUrl).toBeTruthy();
    expect(conv.versions).toHaveLength(1);
    expect(conv.versions[0]).toMatchObject({ label: 'v1', status: 'ready' });
    expect(conv.spentCredits).toBeGreaterThanOrEqual(0);
  });

  it('"make scene 3 brighter" → confirm card with a cost → only scene 3 is remade → v2', async () => {
    const before = await prisma.stepTask.findMany({ where: { runId: conv.run!.id, step: { node: 'image' } }, orderBy: { sceneNo: 'asc' } });
    expect(before.map((t) => t.regen)).toEqual([0, 0, 0, 0, 0]);
    const sbBefore = await prisma.storyboard.findFirstOrThrow({ where: { videoId: conv.videoId! }, orderBy: { version: 'desc' }, include: { scenes: true } });

    expect((await post(editor, `/agent/conversations/${conv.id}/messages`, { text: 'Make scene 3 brighter' })).status).toBe(200);
    conv = await waitConv(editor, conv.id, idle, 60_000);
    const msg = conv.messages[conv.messages.length - 1]!;
    const card = msg.cards.find((c) => c.type === 'confirm');
    expect(card).toMatchObject({ type: 'confirm', operation: { op: 'regenerate_scene', sceneNo: 3, status: 'proposed' } });
    if (card?.type !== 'confirm') throw new Error('no confirm card');
    expect(card.operation.credits).toBeGreaterThanOrEqual(0);
    expect(card.operation.touches).toMatch(/Scene 3/);
    expect(card.operation.guidance).toMatch(/brighter|daylight/i);
    // Nothing ran yet: proposing spends nothing on the video.
    expect((await prisma.stepTask.findMany({ where: { runId: conv.run!.id, step: { node: 'image' } } })).every((t) => t.regen === 0)).toBe(true);

    const r = await post(editor, `/agent/conversations/${conv.id}/messages/${msg.id}/confirm`);
    expect(r.status).toBe(200);
    expect((await post(editor, `/agent/conversations/${conv.id}/messages/${msg.id}/confirm`)).status).toBe(409); // twice: refused
    conv = await waitConv(editor, conv.id, (c) => idle(c) && c.messages.find((m) => m.id === msg.id)!.cards.some((x) => x.type === 'confirm' && x.operation.status !== 'running'), 120_000);
    const done = conv.messages.find((m) => m.id === msg.id)!;
    expect(done.cards.find((x) => x.type === 'confirm')).toMatchObject({ operation: { status: 'done' } });
    expect(done.versionLabel).toBe('v2');
    conv = await waitConv(editor, conv.id, (c) => c.phase === 'ready' && c.versions[1]?.status === 'ready');

    const after = await prisma.stepTask.findMany({ where: { runId: conv.run!.id, step: { node: 'image' } }, orderBy: { sceneNo: 'asc' } });
    expect(after.map((t) => t.regen)).toEqual([0, 0, 1, 0, 0]);
    const sbAfter = await prisma.storyboard.findFirstOrThrow({ where: { videoId: conv.videoId! }, orderBy: { version: 'desc' }, include: { scenes: true } });
    expect(sbAfter.version).toBe(sbBefore.version + 1);
    const changed = sbAfter.scenes.filter((x) => x.prompt !== sbBefore.scenes.find((y) => y.sceneNo === x.sceneNo)!.prompt).map((x) => x.sceneNo);
    expect(changed).toEqual([3]);
    expect(conv.versions.map((v) => v.label)).toEqual(['v1', 'v2']);
    expect(conv.versions[1]!.media!.version).toBeGreaterThan(conv.versions[0]!.media!.version);
    expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: { in: ['agent.confirm', 'agent.operation'] } } })).toBeGreaterThanOrEqual(2);
  });

  it('the agent acts with the person\'s role: no admin changes for an editor; the regeneration limit applies', async () => {
    await post(editor, `/agent/conversations/${conv.id}/messages`, { text: 'Raise the budget so we can regenerate more' });
    conv = await waitConv(editor, conv.id, idle, 60_000);
    const reply = conv.messages[conv.messages.length - 1]!;
    expect(reply.text).toMatch(/Your role \(editor\) cannot/);
    expect(reply.cards.some((c) => c.type === 'confirm')).toBe(false);

    // A cancelled card cannot be confirmed later.
    await post(editor, `/agent/conversations/${conv.id}/messages`, { text: 'Put our logo on the end card' });
    conv = await waitConv(editor, conv.id, idle, 60_000);
    const logo = conv.messages[conv.messages.length - 1]!;
    expect(logo.cards.find((c) => c.type === 'confirm')).toMatchObject({ operation: { op: 'rerender' } });
    expect((await post(editor, `/agent/conversations/${conv.id}/messages/${logo.id}/cancel`)).status).toBe(200);
    expect((await post(editor, `/agent/conversations/${conv.id}/messages/${logo.id}/confirm`)).status).toBe(409);

    // docs/35 G23: one regeneration per step per run. Scene 3 was already remade once, so a second is refused before spending.
    await prisma.workspace.update({ where: { id: ws }, data: { maxRegenerations: 1 } });
    await post(editor, `/agent/conversations/${conv.id}/messages`, { text: 'Make scene 3 darker' });
    conv = await waitConv(editor, conv.id, idle, 60_000);
    const again = conv.messages[conv.messages.length - 1]!;
    expect(again.cards.find((c) => c.type === 'confirm')).toMatchObject({ operation: { op: 'regenerate_scene', sceneNo: 3 } });
    const usage = await prisma.aiUsage.count({ where: { runId: conv.run!.id } });
    const refused = await post(editor, `/agent/conversations/${conv.id}/messages/${again.id}/confirm`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('LIMIT_REACHED');
    expect(await prisma.aiUsage.count({ where: { runId: conv.run!.id } })).toBe(usage);
    await prisma.workspace.update({ where: { id: ws }, data: { maxRegenerations: 0 } });
  });

  it('conversations are private to their author: admins may read but not change them, other editors see nothing', async () => {
    expect((await get(owner, `/agent/conversations/${conv.id}`)).status).toBe(200);
    expect((await post(owner, `/agent/conversations/${conv.id}/messages`, { text: 'make scene 1 brighter' })).status).toBe(403);
    expect((await get(editor2, `/agent/conversations/${conv.id}`)).status).toBe(404);
    expect((await post(editor2, `/agent/conversations/${conv.id}/make`)).status).toBe(404);
    expect((await get(editor2, '/agent/conversations')).body.items).toEqual([]);
    const mine = (await get(editor, '/agent/conversations')).body.items;
    expect(mine).toEqual([expect.objectContaining({ id: conv.id, phase: 'ready', versions: 2 })]);
  });

  it('another workspace cannot read or act on a conversation', async () => {
    const other = await member(await newWorkspace('Other'), 'owner');
    expect((await get(other, `/agent/conversations/${conv.id}`)).status).toBe(404);
    expect((await post(other, `/agent/conversations/${conv.id}/messages`, { text: 'hello' })).status).toBe(404);
    expect((await post(other, `/agent/conversations/${conv.id}/make`)).status).toBe(404);
    expect((await post(other, `/agent/conversations/${conv.id}/messages/${conv.messages[0]!.id}/confirm`)).status).toBe(404);
    expect((await get(other, '/agent/conversations')).body.items).toEqual([]);
  });

  it('validates input', async () => {
    expect((await post(editor, '/agent/conversations', { prompt: 'x' })).status).toBe(400);
    expect((await post(editor, '/agent/conversations', { prompt: 'A reel about coffee', projectId: randomUUID() })).status).toBe(404);
    expect((await post(editor, `/agent/conversations/${conv.id}/messages`, { text: '' })).status).toBe(400);
  });

  /** Proposes `text`, confirms the card it gets, waits for the new cut; returns the confirmed operation. */
  async function change(text: string, op: string) {
    expect((await post(editor, `/agent/conversations/${conv.id}/messages`, { text })).status).toBe(200);
    conv = await waitConv(editor, conv.id, idle, 60_000);
    const msg = conv.messages[conv.messages.length - 1]!;
    expect(msg.cards.find((c) => c.type === 'confirm')).toMatchObject({ operation: { op, status: 'proposed' } });
    expect((await post(editor, `/agent/conversations/${conv.id}/messages/${msg.id}/confirm`)).status).toBe(200);
    const n = conv.versions.length + 1;
    conv = await waitConv(editor, conv.id, (c) => idle(c) && c.phase === 'ready' && c.versions.length === n && c.versions[n - 1]!.status === 'ready');
    const done = conv.messages.find((m) => m.id === msg.id)!.cards.find((c) => c.type === 'confirm');
    expect(done).toMatchObject({ operation: { status: 'done' } });
  }

  it('"Switch to a Hindi voice": script translated (simulated), voice and language changed, pictures kept → v3', async () => {
    const images = await prisma.stepTask.findMany({ where: { runId: conv.run!.id, step: { node: 'image' } }, orderBy: { sceneNo: 'asc' }, select: { regen: true } });
    await change('Switch to a Hindi voice', 'revoice');
    const video = await prisma.video.findUniqueOrThrow({ where: { id: conv.videoId! } });
    expect(video).toMatchObject({ language: 'hi', voice: 'hf_alpha' });
    expect(await prisma.script.count({ where: { videoId: conv.videoId!, language: 'hi' } })).toBe(1);
    const track = await prisma.voiceTrack.findFirstOrThrow({ where: { videoId: conv.videoId! }, orderBy: { version: 'desc' } });
    expect(track).toMatchObject({ language: 'hi', voice: 'hf_alpha' });
    expect((await prisma.stepTask.findMany({ where: { runId: conv.run!.id, step: { node: 'image' } }, orderBy: { sceneNo: 'asc' }, select: { regen: true } }))).toEqual(images);
    expect(conv.versions.map((v) => v.label)).toEqual(['v1', 'v2', 'v3']);
  });

  it('"Make the intro shorter": a new script version with a shorter line 1, re-voiced → v4', async () => {
    const before = await prisma.script.findFirstOrThrow({ where: { videoId: conv.videoId!, language: 'hi' }, orderBy: { version: 'desc' } });
    await change('Make the intro shorter', 'trim_hook');
    const after = await prisma.script.findFirstOrThrow({ where: { videoId: conv.videoId!, language: 'hi' }, orderBy: { version: 'desc' } });
    expect(after.version).toBe(before.version + 1);
    const line1 = (s: typeof before) => (s.scenes as { text: string }[])[0]!.text;
    expect(line1(after).length).toBeLessThan(line1(before).length);
    expect((after.scenes as { text: string }[]).slice(1)).toEqual((before.scenes as { text: string }[]).slice(1));
    const track = await prisma.voiceTrack.findFirstOrThrow({ where: { videoId: conv.videoId! }, orderBy: { version: 'desc' } });
    expect(track.scriptId).toBe(after.id);
    expect(conv.versions.map((v) => v.label)).toEqual(['v1', 'v2', 'v3', 'v4']);
  });
});

describe('Create chat: the Inbox is created once', () => {
  it('two Make its at the same moment in a new workspace share one Inbox client and project', async () => {
    const ws = await newWorkspace('Inbox race');
    const s = await member(ws, 'admin');
    const [a, b] = await Promise.all([planned(s, 'A 20-second short about latte art'), planned(s, 'A 20-second reel on 3 ways to sell more pastries')]);
    const [ra, rb] = await Promise.all([post(s, `/agent/conversations/${a.id}/make`), post(s, `/agent/conversations/${b.id}/make`)]);
    expect([ra.status, rb.status]).toEqual([200, 200]);
    expect(ra.body.project.id).toBe(rb.body.project.id);
    expect(await prisma.client.count({ where: { workspaceId: ws } })).toBe(1);
    expect(await prisma.project.count({ where: { workspaceId: ws } })).toBe(1);
    const videos = await prisma.video.findMany({ where: { workspaceId: ws }, orderBy: { seq: 'asc' } });
    expect(videos.map((v) => v.seq)).toEqual([1, 2]); // Video #1 used, one new video; no empty leftover
    expect(new Set([ra.body.videoId, rb.body.videoId])).toEqual(new Set(videos.map((v) => v.id)));
    // A third conversation naming no client reuses it too.
    const c = await planned(s, 'A 15-second short on cold brew');
    const rc = await post(s, `/agent/conversations/${c.id}/make`);
    expect(rc.status).toBe(200);
    expect(rc.body.project.id).toBe(ra.body.project.id);
    expect(await prisma.client.count({ where: { workspaceId: ws, name: 'Inbox' } })).toBe(1);
    expect(await prisma.agentInbox.count({ where: { workspaceId: ws } })).toBe(1);
  });
});

describe('Create chat: planner rules (simulation)', () => {
  const edit = (text: string) => editPrompt.simulate({ text, sceneCount: 5, captions: ['a', 'b', 'c', 'd', 'e'], voice: 'af_heart', language: 'en', seed: 's' });
  it('maps each kind of request to the smallest operation', () => {
    expect(edit('Make scene 3 brighter')).toMatchObject({ op: 'regenerate_scene', sceneNo: 3 });
    expect(edit('the last scene should look like anime')).toMatchObject({ op: 'restyle_scene', sceneNo: 5 });
    expect(edit('Switch to a Hindi voice')).toMatchObject({ op: 'revoice', language: 'hi', voice: 'hf_alpha' });
    expect(edit('Use a British male voice')).toMatchObject({ op: 'revoice', voice: 'bm_george' });
    expect(edit('Make the intro shorter')).toMatchObject({ op: 'trim_hook' });
    expect(edit('Put our logo on the end card')).toMatchObject({ op: 'rerender' });
    expect(edit('Make another video about pastries')).toMatchObject({ op: 'new_video' });
    expect(edit('Connect our Instagram account')).toMatchObject({ op: 'admin_only' });
    expect(edit('More energy overall')).toMatchObject({ op: 'regenerate' });
    for (const t of ['Make scene 3 brighter', 'Switch to a Hindi voice', 'Make the intro shorter']) expect(editPrompt.schema.safeParse(edit(t)).success).toBe(true);
  });
  it('plans from plain words and keeps the plan valid', () => {
    const p = planPrompt.simulate({ prompt: 'A 45-second explainer of our loyalty card, flat illustration, upbeat female voice, for Instagram and Facebook.', feedback: null, previous: null, clientName: null, tone: null, language: 'en', defaultVoice: 'af_heart', defaultSeconds: 60, seed: 's' });
    expect(p).toMatchObject({ lengthSeconds: 45, look: 'Flat illustration', voice: 'af_heart', platforms: ['instagram', 'facebook'] });
    expect(planPrompt.schema.safeParse(p).success).toBe(true);
  });
  it('shortens an opening line', () => {
    expect(shorten('Every café is losing hours a week to work these 3 AI tools can do.')).toBe('Every café is losing hours a week.');
    expect(shorten('Stop scrolling: this changes everything.')).toBe('Stop scrolling.');
  });
});
