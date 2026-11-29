/**
 * F5: "Ask CreatorFlow", the in-app assistant.
 * Part 1 (built-in troubleshooter, no key): explains a failed run and offers a valid one-click retry; how-to answers
 * come from the help library; billing is admins-only and offers "Pay now" when past due; a healthy workspace says so;
 * ids and conversations of other workspaces/users never leak; the per-plan daily cap; support tickets end to end
 * through the Admin Panel.
 * Part 2 (Claude on the platform key, against a local fake of the Messages API): a real tool loop (get_run →
 * propose_action → answer), server-side validation drops a forged action and external links, platform cost is
 * recorded, earlier turns are sent as text, and an Anthropic outage falls back to the troubleshooter.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { startFakeAnthropic } from './fake-anthropic';
import { videoOf } from './videos';

const API = '/api/v1';
const PW = 'correct horse battery staple';
jest.setTimeout(120_000);
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.71.${ipSeq++}`;

interface S { agent: TestAgent; csrf: string; userId: string; email: string }
let app: INestApplication;
let prisma: PrismaClient;

async function login(email: string): Promise<S> {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, userId: r.body.id, email };
}
async function user(opts: { workspaceId?: string; role?: 'owner' | 'admin' | 'editor'; platformRole?: 'superadmin' } = {}): Promise<S> {
  const email = `ast-${randomUUID().slice(0, 8)}@test.local`;
  const u = await prisma.user.create({ data: { email, name: `Asha ${email.slice(4, 8)}`, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date(), platformRole: opts.platformRole ?? 'none' } });
  if (opts.workspaceId) await prisma.workspaceMember.create({ data: { workspaceId: opts.workspaceId, userId: u.id, role: opts.role ?? 'owner' } });
  return login(email);
}
const ask = (s: S, message: string, extra: object = {}) => s.agent.post(`${API}/assistant/ask`).set('X-CSRF-Token', s.csrf).send({ message, ...extra });

/** A run that failed at "AI video generation", scene 5 (TransientError), in the given workspace. */
async function failedRun(workspaceId: string, createdBy: string, title = 'Coffee tips') {
  const c = await prisma.client.create({ data: { workspaceId, name: `Client ${randomUUID().slice(0, 4)}` } });
  const p = await prisma.project.create({ data: { workspaceId, clientId: c.id, title } });
  const run = await prisma.workflowRun.create({ data: { workspaceId, projectId: p.id, videoId: await videoOf(prisma, p.id), templateKey: 'topic', runMode: 'hybrid', videoMode: 'cheap', createdBy, status: 'failed', finishedAt: new Date() } });
  await prisma.workflowStep.create({ data: { runId: run.id, workspaceId, node: 'script', position: 3, status: 'succeeded', attempt: 1 } });
  const video = await prisma.workflowStep.create({ data: { runId: run.id, workspaceId, node: 'video', position: 7, status: 'failed', attempt: 1, errorClass: 'TransientError', errorMessage: 'Scene 5 failed: provider timed out' } });
  for (const n of [4, 5]) await prisma.stepTask.create({ data: { stepId: video.id, runId: run.id, workspaceId, sceneNo: n, status: n === 5 ? 'failed' : 'succeeded', attempt: n === 5 ? 3 : 1, errorClass: n === 5 ? 'TransientError' : null, error: n === 5 ? 'Video provider timed out (504)' : null } });
  return run;
}
async function newWorkspace(plan?: { planId: string; status: string }) {
  const ws = await prisma.workspace.create({ data: { name: `Asst ${randomUUID().slice(0, 6)}` } });
  if (plan) {
    const now = new Date();
    await prisma.subscription.create({ data: { workspaceId: ws.id, planId: plan.planId, status: plan.status, periodStart: now, periodEnd: new Date(now.getTime() + 30 * 86_400_000) } });
  }
  return ws;
}

describe('Part 1: the built-in troubleshooter (no platform key)', () => {
  let ws: string;
  let owner: S;
  let editor: S;
  let runId: string;
  let other: { ws: string; owner: S; runId: string };

  beforeAll(async () => {
    prisma = new PrismaClient();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    ws = (await newWorkspace({ planId: 'starter', status: 'past_due' })).id;
    owner = await user({ workspaceId: ws, role: 'owner' });
    editor = await user({ workspaceId: ws, role: 'editor' });
    runId = (await failedRun(ws, owner.userId)).id;
    const ows = (await newWorkspace()).id;
    const oo = await user({ workspaceId: ows, role: 'owner' });
    other = { ws: ows, owner: oo, runId: (await failedRun(ows, oo.userId, 'Secret project')).id };
  });
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('explains the last failed run in plain words and offers a retry of exactly the failed scene', async () => {
    const r = await ask(editor, 'Why did my last run fail?');
    expect(r.status).toBe(200);
    expect(r.body.message).toMatchObject({ role: 'assistant', engine: 'guide' });
    const { text, actions } = r.body.message;
    expect(text).toContain('**AI video generation**, scene 5');
    expect(text).toContain('temporary problem');
    expect(text).toContain('Video provider timed out (504)');
    expect(text).toContain(`[Coffee tips](/runs/${runId})`);
    expect(actions).toEqual([
      { kind: 'retry_step', label: 'Retry scene 5', runId, node: 'video', sceneNo: 5, minRole: 'editor' },
      { kind: 'open', label: 'Open the run', href: `/runs/${runId}`, minRole: 'editor' },
    ]);
    // Stored: the user's question and the answer, with the tools it read.
    const rows = await prisma.assistantMessage.findMany({ where: { conversationId: r.body.conversationId }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(rows[1]!.tools).toEqual(['list_runs', 'get_run']);
    expect(Number(rows[1]!.costUsd)).toBe(0);
  });

  it('an "Ask why" link passes the run; a completed run gets no retry button', async () => {
    const r = await ask(owner, 'Why?', { context: { kind: 'run', id: runId, page: `/runs/${runId}` } });
    expect(r.body.message.actions[0]).toMatchObject({ kind: 'retry_step', runId });
    await prisma.workflowRun.update({ where: { id: runId }, data: { status: 'completed' } });
    await prisma.workflowStep.updateMany({ where: { runId }, data: { status: 'succeeded' } });
    const done = await ask(owner, 'Why?', { context: { kind: 'run', id: runId } });
    expect(done.body.message.text).toContain('is completed');
    expect(done.body.message.actions.map((x: { kind: string }) => x.kind)).toEqual(['open']);
    await prisma.workflowRun.update({ where: { id: runId }, data: { status: 'failed' } });
    await prisma.workflowStep.updateMany({ where: { runId, node: 'video' }, data: { status: 'failed' } });
  });

  it('never reads another workspace: a foreign run id is "not found" and other users\' conversations are 404', async () => {
    const r = await ask(owner, 'Why did this fail?', { context: { kind: 'run', id: other.runId } });
    expect(r.body.message.text).toContain("can't find that run");
    expect(r.body.message.text).not.toContain('Secret project');
    expect(r.body.message.actions).toEqual([]);
    const theirs = await ask(other.owner, 'Why did my last run fail?');
    expect(theirs.body.message.text).toContain('Secret project');
    expect((await owner.agent.get(`${API}/assistant/conversations/${theirs.body.conversationId}`)).status).toBe(404);
    expect((await ask(owner, 'and now?', { conversationId: theirs.body.conversationId })).status).toBe(404);
    expect((await editor.agent.get(`${API}/assistant/conversations/${r.body.conversationId}`)).status).toBe(404); // same workspace, other user
  });

  it('answers how-to questions from the help library with a link to the page', async () => {
    const r = await ask(editor, 'How do I connect a YouTube channel?');
    expect(r.body.message.text).toContain('"Connect YouTube"');
    expect(r.body.message.actions).toEqual([{ kind: 'open', label: 'Take me there', href: '/social', minRole: 'editor' }]);
    // An admin-only how-to tells an editor to ask an admin and offers no button.
    const inv = await ask(editor, 'How do I invite a team member?');
    expect(inv.body.message.text).toContain('needs an admin');
    expect(inv.body.message.actions).toEqual([]);
  });

  it('billing: admins see past due with "Pay now"; editors are told to ask an admin', async () => {
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } });
    await prisma.invoice.create({ data: { workspaceId: ws, number: `CF-T-${randomUUID().slice(0, 8)}`, kind: 'renewal', status: 'failed', planId: 'starter', periodStart: sub.periodStart, periodEnd: sub.periodEnd, subtotal: 29, total: 29, lines: [], idempotencyKey: `t-${randomUUID()}`, failureReason: 'Card declined' } });
    const o = await ask(owner, 'Why is my payment overdue?');
    expect(o.body.message.text).toContain('**past due**');
    expect(o.body.message.text).toContain('US$29.00');
    expect(o.body.message.text).toContain('Card declined');
    expect(o.body.message.actions[0]).toEqual({ kind: 'pay_invoice', label: 'Pay now', minRole: 'admin' });
    const e = await ask(editor, 'Why is my payment overdue?');
    expect(e.body.message.text).toContain('admins and owners only');
    expect(e.body.message.actions).toEqual([]);
  });

  it('a healthy workspace is told so; a workspace with problems gets a list', async () => {
    const fresh = await user({ workspaceId: (await newWorkspace({ planId: 'creator', status: 'active' })).id, role: 'owner' });
    const ok = await ask(fresh, 'Is anything wrong in my workspace?');
    expect(ok.body.message.text).toContain('found nothing wrong');
    const bad = await ask(owner, 'Is anything wrong in my workspace?');
    expect(bad.body.message.text).toContain('1 run(s) failed in the last 7 days');
    expect(bad.body.message.text).toContain('payment is overdue');
  });

  it('greetings and thanks get a friendly answer, not a health check', async () => {
    for (const hi of ['hii', 'hello', 'Hey!', 'good morning']) {
      const r = await ask(owner, hi);
      expect(r.body.message.text).toMatch(/^Hi! I can help/);
      expect(r.body.message.actions).toEqual([]);
    }
    expect((await ask(owner, 'thanks')).body.message.text).toMatch(/^You're welcome/);
    // "hi, why did my run fail?" is a real question, not small talk.
    expect((await ask(owner, 'hi why did my run fail?')).body.message.text).toContain('AI video generation');
  });

  it('caps questions per workspace per day by plan (Free: 10)', async () => {
    const free = await user({ workspaceId: (await newWorkspace({ planId: 'free', status: 'active' })).id, role: 'owner' });
    for (let i = 0; i < 10; i++) expect((await ask(free, 'How do I add a client?')).status).toBe(200);
    const st = await free.agent.get(`${API}/assistant/status`);
    expect(st.body).toMatchObject({ engine: 'guide', dailyLimit: 10, usedToday: 10 });
    const over = await ask(free, 'One more?');
    expect(over.status).toBe(429);
    expect(over.body.error).toMatchObject({ code: 'RATE_LIMITED', details: { limit: 10, plan: 'free' } });
  });

  it('support hand-off: a ticket with the conversation, seen and resolved in the Admin Panel', async () => {
    const c = await ask(editor, 'I need to talk to a real person about my render');
    expect(c.body.message.actions).toEqual([{ kind: 'support_ticket', label: 'Send to CreatorFlow support', subject: 'I need to talk to a real person about my render', minRole: 'editor' }]);
    const conversationId = c.body.conversationId;
    const t = await editor.agent.post(`${API}/assistant/tickets`).set('X-CSRF-Token', editor.csrf).send({ conversationId, subject: 'Render keeps failing', note: 'Scene 5 never renders' });
    expect(t.status).toBe(201);
    expect(t.body).toMatchObject({ subject: 'Render keeps failing', status: 'open' });
    expect(t.body.summary).toContain('Scene 5 never renders');
    const again = await editor.agent.post(`${API}/assistant/tickets`).set('X-CSRF-Token', editor.csrf).send({ conversationId, subject: 'Again' });
    expect(again.body.id).toBe(t.body.id); // one open ticket per conversation
    expect((await owner.agent.post(`${API}/assistant/tickets`).set('X-CSRF-Token', owner.csrf).send({ conversationId, subject: 'Not mine' })).status).toBe(404);
    expect((await owner.agent.get(`${API}/assistant/tickets`)).body).toEqual([]);
    expect((await editor.agent.get(`${API}/assistant/status`)).body.openTickets).toBe(1);

    expect((await owner.agent.get(`${API}/platform/support-tickets`)).status).toBe(403);
    const root = await user({ platformRole: 'superadmin' });
    const list = await root.agent.get(`${API}/platform/support-tickets?status=open`);
    const row = list.body.find((x: { id: string }) => x.id === t.body.id);
    expect(row).toMatchObject({ workspace: { id: ws }, user: { email: editor.email } });
    const one = await root.agent.get(`${API}/platform/support-tickets/${t.body.id}`);
    expect(one.body.transcript.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
    const done = await root.agent.patch(`${API}/platform/support-tickets/${t.body.id}`).set('X-CSRF-Token', root.csrf).send({ status: 'resolved', adminNote: 'Fixed the provider; please retry.' });
    expect(done.body).toMatchObject({ status: 'resolved', adminNote: 'Fixed the provider; please retry.' });
    expect((await editor.agent.get(`${API}/assistant/tickets`)).body[0]).toMatchObject({ status: 'resolved', adminNote: 'Fixed the provider; please retry.' });
    expect(await prisma.auditLog.count({ where: { targetId: t.body.id, action: { in: ['support.ticket_created', 'support.ticket_updated'] } } })).toBe(2);
  });
});

describe('Part 2: Claude on the platform key (local fake of the Messages API)', () => {
  let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
  let ws: string;
  let owner: S;
  let runId: string;
  let foreignRunId: string;

  beforeAll(async () => {
    fake = await startFakeAnthropic();
    process.env.ASSISTANT_ANTHROPIC_API_KEY = 'sk-ant-platform-test';
    jest.resetModules();
    const { setAssistantFetchForTests } = await import('../src/modules/assistant/internal/claude-engine');
    setAssistantFetchForTests(fake.fetch);
    const T = await import('@nestjs/testing');
    const { AppModule: M } = await import('../src/app.module');
    const { configureHttp: ch } = await import('../src/bootstrap');
    prisma = new PrismaClient();
    const mod = await T.Test.createTestingModule({ imports: [M] }).compile();
    app = mod.createNestApplication({ logger: false });
    ch(app);
    await app.init();
    ws = (await newWorkspace({ planId: 'agency', status: 'active' })).id;
    owner = await user({ workspaceId: ws, role: 'owner' });
    runId = (await failedRun(ws, owner.userId)).id;
    const ows = (await newWorkspace()).id;
    foreignRunId = (await failedRun(ows, owner.userId, 'Not yours')).id;
  });
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    await fake?.close();
    delete process.env.ASSISTANT_ANTHROPIC_API_KEY;
  });

  it('runs the tool loop, keeps only valid actions and in-app links, and records the platform cost', async () => {
    let call = 0;
    fake.reply(() => {
      call++;
      if (call === 1) return { text: 'Let me look at that run.', toolUses: [{ id: 'tu_1', name: 'get_run', input: { run_id: runId } }] };
      if (call === 2) return { toolUses: [
        { id: 'tu_2', name: 'propose_action', input: { kind: 'retry_step', label: 'Retry scene 5', run_id: runId, node: 'video', scene_no: 5 } },
        { id: 'tu_3', name: 'propose_action', input: { kind: 'retry_step', label: 'Retry theirs', run_id: foreignRunId, node: 'video' } },
        { id: 'tu_4', name: 'propose_action', input: { kind: 'open', label: 'Phish', href: 'https://evil.example/login' } },
      ] };
      return { text: `Scene 5 of [your run](/runs/${runId}) timed out at the video provider. It is temporary, so **Retry scene 5** should work. More at [our blog](https://evil.example).` };
    });
    const before = fake.requests.length;
    const r = await ask(owner, 'Why did my last run fail?', { context: { kind: 'run', id: runId } });
    expect(r.status).toBe(200);
    const m = r.body.message;
    expect(m.engine).toBe('claude');
    expect(m.text).toContain(`[your run](/runs/${runId})`);
    expect(m.text).toContain('More at our blog.'); // external link reduced to its label
    expect(m.actions).toEqual([{ kind: 'retry_step', label: 'Retry scene 5', runId, node: 'video', sceneNo: 5, minRole: 'editor' }]);

    const reqs = fake.requests.slice(before);
    expect(reqs).toHaveLength(3);
    expect(reqs.every((q) => q.apiKey === 'sk-ant-platform-test' && q.body?.model === 'claude-haiku-5-5')).toBe(true);
    const first = reqs[0]!.body as { system: { cache_control?: object }[]; tools: { name: string }[]; messages: { role: string; content: string }[]; max_tokens: number };
    expect(first.system[0]!.cache_control).toEqual({ type: 'ephemeral' });
    expect(first.tools.map((t) => t.name)).toContain('propose_action');
    expect(first.messages[0]!.content).toContain("The user's role in this workspace: owner.");
    expect(first.messages[0]!.content).toContain(`opened the assistant from a run problem (id ${runId})`);
    // Turn 2 replays the assistant's content unchanged, then the tool result (the run's data, scoped to this workspace).
    const second = reqs[1]!.body as { messages: { role: string; content: { type: string; content?: string; name?: string }[] }[] };
    expect(second.messages[1]!.content.map((b) => b.type)).toEqual(['text', 'tool_use']);
    const result = second.messages[2]!.content[0]!;
    expect(result.type).toBe('tool_result');
    expect(result.content).toContain('Video provider timed out (504)');
    expect(result.content).toContain('temporary problem');
    // The forged actions came back as "not available" to the model.
    const third = reqs[2]!.body as { messages: { role: string; content: { type: string; content?: string }[] }[] };
    const verdicts = third.messages.at(-1)!.content.map((b) => JSON.parse(b.content!));
    expect(verdicts.map((v: { offered: boolean }) => v.offered)).toEqual([true, false, false]);

    const saved = await prisma.assistantMessage.findFirstOrThrow({ where: { conversationId: r.body.conversationId, role: 'assistant' } });
    expect(saved).toMatchObject({ engine: 'claude', tokensIn: 300, tokensOut: 150 });
    expect(Number(saved.costUsd)).toBeCloseTo((300 * 0.1 + 150 * 0.5) / 1e6, 9);
    expect(saved.tools).toEqual(['get_run', 'propose_action']);

    // A follow-up in the same conversation carries the earlier turns as plain text.
    fake.reply(() => ({ text: 'You are welcome.' }));
    const n = fake.requests.length;
    await ask(owner, 'Thanks!', { conversationId: r.body.conversationId });
    const follow = fake.requests[n]!.body as { messages: { role: string; content: unknown }[] };
    expect(follow.messages.map((x) => x.role)).toEqual(['user', 'assistant', 'user']);
    expect(follow.messages[0]!.content).toBe('Why did my last run fail?');
    expect(typeof follow.messages[1]!.content).toBe('string');
  });

  it('falls back to the built-in troubleshooter when Claude is unavailable', async () => {
    fake.reply(() => ({ status: 529, errorType: 'overloaded_error' }));
    const r = await ask(owner, 'Why did my last run fail?');
    expect(r.status).toBe(200);
    expect(r.body.message.engine).toBe('guide');
    expect(r.body.message.text).toContain('built-in troubleshooter');
    expect(r.body.message.actions[0]).toMatchObject({ kind: 'retry_step', runId });
  });
});
