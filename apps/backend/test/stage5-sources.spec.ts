/**
 * docs/29 §8, Stage 5 exit "RSS + uploads + YouTube sources": a YouTube channel address becomes its Atom feed (video
 * descriptions are the text); a document the team uploads becomes a source that is never fetched, never ages out and
 * is never pruned, cited as upload://<id>; both feed retrieval, so research grounding and the fact check use them.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { IntelService } from '../src/modules/intel/public';
import { channelIdFromPage, isYoutubeChannelPage, parseFeed, youtubeChannelId, youtubeFeedUrl } from '../src/modules/intel/internal/extract';
import { PruneService } from '../src/modules/ops/internal/prune.service';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const CH = 'UCabcdefghijklmnopqrstuv';
let app: INestApplication;
let prisma: PrismaClient;
let server: Server;
let base = '';
jest.setTimeout(180_000);

const desc = (s: string) => Array.from({ length: 6 }, (_, i) => `${s} Part ${i + 1} explains grind size, water ratio and steeping time for home baristas.`).join(' ');
const ytFeed = () => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <title>Bean Lab</title>
 <entry><id>yt:video:abc</id><yt:videoId>abc</yt:videoId><title>Cold brew in ten minutes</title><link rel="alternate" href="https://www.youtube.com/watch?v=abc"/><published>${new Date().toISOString()}</published>
  <media:group><media:title>Cold brew in ten minutes</media:title><media:description>${desc('A fast cold brew method using a French press.')}</media:description></media:group></entry>
</feed>`;

async function session() {
  const ws = (await prisma.workspace.create({ data: { name: 'Sources', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `src-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'S', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'editor' } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.93.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`).send({ email: u.email, password: PW });
  const client = await prisma.client.create({ data: { workspaceId: ws, name: 'Bean Co', lockedNiche: { title: 'Cold brew coffee', audience: 'home baristas' } } });
  return { agent: agent as TestAgent, csrf: r.body.csrfToken as string, clientId: client.id };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('User-agent: *\nAllow: /\n'); return; }
    if (path === '/yt/feed.xml') { res.writeHead(200, { 'content-type': 'application/atom+xml' }); res.end(ytFeed()); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => { await app?.close(); await prisma?.$disconnect(); server?.close(); });

describe('YouTube channels', () => {
  it('recognises channel addresses and reads video descriptions from the channel feed', () => {
    expect(youtubeChannelId(`https://www.youtube.com/channel/${CH}`)).toBe(CH);
    expect(youtubeChannelId(`https://www.youtube.com/feeds/videos.xml?channel_id=${CH}`)).toBe(CH);
    expect(youtubeChannelId('https://example.com/channel/UCx')).toBeNull();
    expect(youtubeFeedUrl(CH)).toBe(`https://www.youtube.com/feeds/videos.xml?channel_id=${CH}`);
    expect(isYoutubeChannelPage('https://www.youtube.com/@beanlab')).toBe(true);
    expect(isYoutubeChannelPage('https://www.youtube.com/watch?v=abc')).toBe(false);
    expect(channelIdFromPage(`<html><link rel="canonical" href="https://www.youtube.com/channel/${CH}"></html>`)).toBe(CH);
    expect(channelIdFromPage(`<script>var x = {"externalId":"${CH}"}</script>`)).toBe(CH);
    const f = parseFeed(ytFeed(), 'https://www.youtube.com/feeds/videos.xml');
    expect(f.title).toBe('Bean Lab');
    expect(f.items[0]).toMatchObject({ title: 'Cold brew in ten minutes', url: 'https://www.youtube.com/watch?v=abc' });
    expect(f.items[0]!.html).toMatch(/French press/);
  });

  it('a channel feed added as a YouTube source stores each video with its description', async () => {
    const s = await session();
    const r = await s.agent.post(`${API}/clients/${s.clientId}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/yt/feed.xml`, kind: 'youtube' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ kind: 'youtube', title: 'Bean Lab', items: 1, added: 1 });
    const item = await prisma.intelItem.findFirstOrThrow({ where: { clientId: s.clientId } });
    expect(item.text).toMatch(/French press/);
  });
});

describe('uploaded documents', () => {
  it('an upload is a kept source: chunked, retrievable after 90 days, never fetched or pruned, cited as upload://', async () => {
    const s = await session();
    const facts = 'Our cold brew concentrate is steeped for 18 hours. ' + desc('The Bean Co cold brew concentrate is sold in one litre glass bottles.');
    const short = await s.agent.post(`${API}/clients/${s.clientId}/sources/upload`).set('X-CSRF-Token', s.csrf).send({ title: 'Too short', text: 'tiny' });
    expect(short.status).toBe(400);
    const r = await s.agent.post(`${API}/clients/${s.clientId}/sources/upload`).set('X-CSRF-Token', s.csrf).send({ title: 'Product facts', text: facts });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ kind: 'upload', title: 'Product facts', added: 1, url: `upload://${r.body.id}` });
    const src = await prisma.intelSource.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(src.nextFetchAt).toBeNull();
    expect(await prisma.intelChunk.count({ where: { clientId: s.clientId } })).toBeGreaterThan(0);
    expect((await s.agent.post(`${API}/intel/sources/${src.id}/fetch`).set('X-CSRF-Token', s.csrf)).status).toBe(400);

    // HTML uploads are read as text.
    const html = await s.agent.post(`${API}/clients/${s.clientId}/sources/upload`).set('X-CSRF-Token', s.csrf).send({ title: 'Menu page', format: 'html', text: `<html><body><nav>Home</nav><main><p>${desc('Our nitro menu changes every season.')}</p></main><script>x()</script></body></html>` });
    expect(html.status).toBe(201);
    const hi = await prisma.intelItem.findFirstOrThrow({ where: { sourceId: html.body.id } });
    expect(hi.text).not.toMatch(/<p>|x\(\)|Home/);

    // Age the upload past the 90-day window: still retrieved, and the pruner keeps it.
    await prisma.intelItem.updateMany({ where: { clientId: s.clientId }, data: { fetchedAt: new Date(Date.now() - 200 * 86_400_000) } });
    const hits = await app.get(IntelService).retrieve(s.clientId, 'cold brew concentrate steeped hours', 5);
    expect(hits.some((h) => h.url === `upload://${src.id}`)).toBe(true);
    await app.get(PruneService).runOnce(new Date());
    expect(await prisma.intelItem.count({ where: { sourceId: src.id } })).toBe(1);

    // The upload grounds the fact check: a script that contradicts it stops at fact_review, citing upload://.
    const p = await s.agent.post(`${API}/projects`).set('X-CSRF-Token', s.csrf).send({ clientId: s.clientId, title: 'Facts reel', targetSeconds: 15 });
    const run = await s.agent.post(`${API}/projects/${p.body.id}/runs`).set('X-CSRF-Token', s.csrf).send({ templateKey: 'custom', nodes: ['script'], topic: 'A morning stretching routine', targetSeconds: 15 });
    expect(run.status).toBe(201);
    const wait = async (ok: (x: { status: string; steps: { node: string; gateReason: string | null }[] }) => boolean) => {
      for (const end = Date.now() + 120_000; Date.now() < end;) {
        const x = (await s.agent.get(`${API}/runs/${run.body.runId}`)).body;
        if (ok(x) || x.status === 'failed') return x;
        await new Promise((res) => setTimeout(res, 150));
      }
      return null;
    };
    expect((await wait((x) => x.status === 'completed'))?.status).toBe('completed');
    await s.agent.post(`${API}/runs/${run.body.runId}/steps/script/commands`).set('X-CSRF-Token', s.csrf).send({ command: 'regenerate', guidance: 'Include: "Our cold brew concentrate is steeped for 12 hours."' });
    const gated = await wait((x) => x.steps.some((st) => st.node === 'script' && st.gateReason === 'fact_review'));
    expect(gated?.steps.find((st: { node: string }) => st.node === 'script')?.gateReason).toBe('fact_review');
    const fc = (await s.agent.get(`${API}/projects/${p.body.id}/scripts`)).body.current.factCheck;
    const bad = fc.claims.find((c: { verdict: string }) => c.verdict === 'contradicted');
    expect(bad.evidence[0]).toMatchObject({ url: `upload://${src.id}`, title: 'Product facts', stance: 'contradicts' });
  });
});
