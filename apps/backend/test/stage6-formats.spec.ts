/**
 * docs/29 §7 V9: native aspect ratios. A 16:9 project is made in 16:9 end to end (scene clips, final master, captions
 * placed for a horizontal frame, QC checked against 16:9) instead of a 9:16 video padded with blur; its 9:16 copy is a
 * reframed extra that is not the master; a square Motion project renders square. Vertical captions stay unchanged.
 * Real FFmpeg / Chromium at the small test size (RENDER_WIDTH × RENDER_HEIGHT = 108 × 192).
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { formatSize } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { RenderService } from '../src/modules/render/public';
import { pickClip } from '../src/modules/ai-gateway/internal/stock';
import { captionShape } from '../src/modules/render/internal/captions';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const S = Number(process.env.RENDER_WIDTH); // short side (108 in tests)
const L = Number(process.env.RENDER_HEIGHT); // long side (192)
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
jest.setTimeout(400_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string }
interface Run { id: string; status: string; gateReason: string | null; steps: { node: string; status: string; errorMessage: string | null }[] }

beforeAll(async () => {
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => { await app?.close(); await prisma?.$disconnect(); });

async function workspace(key: string): Promise<Session> {
  const w = await prisma.workspace.create({ data: { name: `Formats ${key}` } });
  const user = await prisma.user.create({ data: { email: `fmt-${key}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'F', passwordHash: await hashPassword(PW) } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: user.id, role: 'admin' } });
  const agent = request.agent(app.getHttpServer()) as TestAgent;
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.${ipBase}.77.${ipSeq++}`).send({ email: user.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: w.id };
}
const post = (s: Session, url: string, body?: object) => s.agent.post(`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`);
async function waitRun(s: Session, id: string, ms = 300_000): Promise<Run> {
  const end = Date.now() + ms;
  let last: Run | undefined;
  while (Date.now() < end) {
    last = (await get(s, `/runs/${id}`)).body;
    if (['completed', 'failed'].includes(last!.status) || last!.gateReason) return last!;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timeout: ${last?.steps.map((x) => `${x.node}:${x.status}`).join(' ')}`);
}
const failure = (r: Run) => r.steps.filter((x) => x.errorMessage).map((x) => `${x.node}: ${x.errorMessage}`).join('; ');

it('sizes each format from the short and long side; vertical captions are unchanged; stock search follows the shape', () => {
  expect(formatSize('9x16', 1080, 1920)).toEqual({ width: 1080, height: 1920 });
  expect(formatSize('16x9', 1080, 1920)).toEqual({ width: 1920, height: 1080 });
  expect(formatSize('1x1', 1080, 1920)).toEqual({ width: 1080, height: 1080 });
  expect(captionShape(1080, 1920)).toEqual({ margin: 1, size: 1, chars: 1 });
  expect(captionShape(1920, 1080).margin).toBeLessThan(1);
  const c = (files: [number, number][]) => ({ pageUrl: 'p', author: 'a', durationS: 20, files: files.map(([w, h]) => ({ url: `${w}x${h}`, width: w, height: h })) });
  const both = [c([[1080, 1920], [1920, 1080]])];
  expect(pickClip(both, 8000)?.f.url).toBe('1080x1920');
  expect(pickClip(both, 8000, 'landscape')?.f.url).toBe('1920x1080');
});

it('V9: a 16:9 project renders a native 16:9 master; its 9:16 copy is a reframed extra; QC passes for 16:9', async () => {
  const s = await workspace('wide');
  const client = await post(s, '/clients', { name: 'Wide Co', defaultPlatforms: ['youtube'] });
  const p = await post(s, '/projects', { clientId: client.body.id, title: 'Wide', targetSeconds: 15, videoMode: 'cheap', aspectRatio: '16x9', extraFormats: ['9x16', '16x9'] });
  expect(p.status).toBe(201);
  expect(p.body.aspectRatio).toBe('16x9');
  const r = await post(s, `/projects/${p.body.id}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'Three habits for better sleep', targetSeconds: 15 });
  const run = await waitRun(s, r.body.runId);
  if (run.status !== 'completed') throw new Error(`run ${run.status}/${run.gateReason}: ${failure(run)}`);

  const wide = formatSize('16x9', S, L);
  const render = app.get(RenderService);
  const media = app.get(MediaService);
  // Every scene clip is already 16:9 (made natively, not cropped later).
  const video = await prisma.workflowStep.findFirstOrThrow({ where: { runId: r.body.runId, node: 'video' }, include: { tasks: true } });
  for (const t of video.tasks) {
    const clip = await render.probe(await media.getBuffer((t.output as { clipAssetId: string }).clipAssetId));
    expect({ width: clip.width, height: clip.height }).toEqual(wide);
  }
  // The master is 16:9; the 9:16 copy is a reframed extra; the master's own format is not copied again.
  const versions = await prisma.mediaVersion.findMany({ where: { projectId: p.body.id }, orderBy: { format: 'asc' } });
  expect(versions.map((v) => ({ format: v.format, master: v.master, width: v.width, height: v.height }))).toEqual([
    { format: '16x9', master: true, ...wide },
    { format: '9x16', master: false, ...formatSize('9x16', S, L) },
  ]);
  const master = versions.find((v) => v.master)!;
  const probe = await render.probe(await media.getBuffer(master.assetId));
  expect({ width: probe.width, height: probe.height }).toEqual(wide);

  // The video page shows the 16:9 master with its 9:16 copy; QC checked it as 16:9 (resolution and caption safe area pass).
  const v = (await get(s, `/projects/${p.body.id}/video`)).body;
  expect(v.final).toMatchObject({ id: master.id, format: '16x9', ...wide });
  expect(v.final.extraFormats.map((x: { format: string }) => x.format)).toEqual(['9x16']);
  const check = (id: string) => v.qc.checks.find((c: { id: string }) => c.id === id);
  expect(check('resolution').result).toBe('pass');
  expect(check('safe_area').result).toBe('pass');
  expect(['pass', 'warn']).toContain(v.qc.overall);

  // Review and approval use the master; the copy cannot be sent.
  const copy = versions.find((x) => !x.master)!;
  expect((await post(s, `/versions/${copy.id}/approvals`, { clientEmail: 'client@test.local' })).status).toBe(409);
});

it('V9: a square Motion project renders square Motion scenes and a square master', async () => {
  const s = await workspace('square');
  const client = await post(s, '/clients', { name: 'Square Co', defaultPlatforms: ['instagram'] });
  const p = await post(s, '/projects', { clientId: client.body.id, title: 'Square', targetSeconds: 15, videoMode: 'motion', aspectRatio: '1x1' });
  expect(p.status).toBe(201);
  const r = await post(s, `/projects/${p.body.id}/runs`, { templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'Five ways to save water', targetSeconds: 15 });
  const run = await waitRun(s, r.body.runId);
  if (run.status !== 'completed') throw new Error(`run ${run.status}/${run.gateReason}: ${failure(run)}`);
  const square = formatSize('1x1', S, L);
  const render = app.get(RenderService);
  const media = app.get(MediaService);
  const video = await prisma.workflowStep.findFirstOrThrow({ where: { runId: r.body.runId, node: 'video' }, include: { tasks: true } });
  for (const t of video.tasks) {
    const out = t.output as { mode: string; clipAssetId: string };
    expect(out.mode).toBe('motion');
    const clip = await render.probe(await media.getBuffer(out.clipAssetId));
    expect({ width: clip.width, height: clip.height }).toEqual(square);
  }
  const master = await prisma.mediaVersion.findFirstOrThrow({ where: { projectId: p.body.id, master: true } });
  expect({ format: master.format, width: master.width, height: master.height }).toEqual({ format: '1x1', ...square });
});
