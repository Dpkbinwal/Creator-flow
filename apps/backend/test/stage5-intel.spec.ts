/**
 * docs/29 §8 content intelligence, part 1: feeds and pages are fetched through the SSRF-safe fetcher (robots.txt,
 * caps, conditional GET), parsed (RSS, Atom, HTML), deduplicated (exact + SimHash, same vs other source), chunked,
 * and clustered into scored opportunities whose citations point only at stored chunks of fetched items. Failures back
 * off and end in "error"; everything is tenant-scoped; MCP can list opportunities.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { IntelService } from '../src/modules/intel/public';
import { chunk, hamming, htmlToText, keywords, parseFeed, robotsAllows, simhash } from '../src/modules/intel/internal/extract';
import { safeGet } from '../src/platform/ssrf';

const API = '/api/v1';
const PW = 'correct horse battery staple';
let app: INestApplication;
let prisma: PrismaClient;
let intel: IntelService;
jest.setTimeout(180_000);
interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
let ipSeq = 1;
const nextIp = () => `10.${150 + Math.floor(Math.random() * 90)}.85.${ipSeq++}`;

async function member(role: 'admin' | 'editor', workspaceId?: string): Promise<Session> {
  const ws = workspaceId ?? (await prisma.workspace.create({ data: { name: 'Intel', defaultVideoMode: 'cheap' } })).id;
  const u = await prisma.user.create({ data: { email: `intel-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: 'I', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role } });
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email: u.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId: ws, userId: u.id };
}

// ── a local "internet" ──
const para = (s: string, n = 6, more = 'adds detail about roasting, grind size and extraction time for home baristas.') => Array.from({ length: n }, (_, i) => `${s} Sentence ${i + 1} ${more}`).join(' ');
const COLD = para('Cold brew coffee sales doubled this summer as cafes launched new nitro cold brew menus.');
const COLD_COPY = COLD.replace('doubled', 'nearly doubled');
const BALL = para('The football league announced a new transfer window schedule for the coming season.', 6, 'covers clubs, players, contracts and stadium plans.');
const now = new Date();
const rss = (items: { title: string; link: string; body: string }[]) => `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Bean Times</title>
${items.map((i) => `<item><title><![CDATA[${i.title}]]></title><link>${i.link}</link><pubDate>${now.toUTCString()}</pubDate><description><![CDATA[${i.body}]]></description></item>`).join('\n')}
</channel></rss>`;
let base = '';
let server: Server;
let feedStatus = 200;
const hits: Record<string, number> = {};
function routes(path: string, h: Record<string, string | string[] | undefined>): { status: number; type?: string; body?: string; headers?: Record<string, string> } {
  switch (path) {
    case '/robots.txt': return { status: 200, type: 'text/plain', body: 'User-agent: *\nDisallow: /private\nAllow: /private/ok\n' };
    case '/feed.xml':
      if (feedStatus !== 200) return { status: feedStatus, body: 'boom' };
      if (h['if-none-match'] === '"v1"') return { status: 304 };
      return {
        status: 200, type: 'application/rss+xml', headers: { etag: '"v1"' },
        body: rss([
          { title: 'Cold brew coffee sales double', link: `${base}/a/cold`, body: `<p>${COLD}</p>` },
          { title: 'Cold brew coffee: the nitro trend', link: `${base}/a/nitro`, body: 'Short teaser.' }, // thin: the article page is fetched
          { title: 'Football transfer window news', link: `${base}/a/ball`, body: `<p>${BALL}</p>` },
        ]),
      };
    case '/feed2.xml': return { status: 200, type: 'application/rss+xml', body: rss([{ title: 'Cold brew coffee sales double', link: `${base}/b/cold`, body: `<p>${COLD_COPY}</p>` }]) };
    case '/atom.xml': return { status: 200, type: 'application/atom+xml', body: `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Beans</title><entry><title>Espresso &amp; milk</title><link rel="alternate" href="/x/espresso"/><updated>${now.toISOString()}</updated><content type="html">&lt;p&gt;${para('Espresso with oat milk is the most ordered drink this month in city cafes.')}&lt;/p&gt;</content></entry></feed>` };
    case '/a/nitro': return { status: 200, type: 'text/html', body: `<html><head><title>Nitro</title></head><body><nav>Home | About</nav><article><h1>Nitro cold brew</h1><p>${para('Nitro cold brew coffee is poured from a tap and tastes creamy without milk.')}</p></article><footer>© Bean Times</footer><script>alert(1)</script></body></html>` };
    case '/page.html': return { status: 200, type: 'text/html', body: `<html><head><title>Roaster news page</title></head><body><main><p>${para('Our roastery now sells single origin cold brew coffee concentrate in glass bottles.')}</p></main></body></html>` };
    case '/not-a-feed': return { status: 200, type: 'text/html', body: '<html><body><p>Hello</p></body></html>' };
    case '/redirect': return { status: 302, headers: { location: '/atom.xml' } };
    case '/private/feed.xml': return { status: 200, type: 'application/rss+xml', body: rss([]) };
    default: return { status: 404, body: 'nope' };
  }
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    hits[path] = (hits[path] ?? 0) + 1;
    const r = routes(path, req.headers);
    res.writeHead(r.status, { ...(r.type ? { 'content-type': r.type } : {}), ...(r.headers ?? {}) });
    res.end(r.body ?? '');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
  intel = app.get(IntelService);
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
  server?.close();
});

describe('extraction', () => {
  it('parses RSS and Atom, and reads pages without navigation or scripts', () => {
    const f = parseFeed(rss([{ title: 'A &amp; B', link: '/rel/1', body: '<p>x</p>' }]), 'https://example.com/feed');
    expect(f.title).toBe('Bean Times');
    expect(f.items[0]).toMatchObject({ title: 'A & B', url: 'https://example.com/rel/1' });
    const atom = parseFeed(routes('/atom.xml', {}).body!, 'https://example.com/atom.xml');
    expect(atom.items[0]).toMatchObject({ title: 'Espresso & milk', url: 'https://example.com/x/espresso' });
    expect(htmlToText(atom.items[0]!.html).text).toMatch(/^Espresso with oat milk/);
    const page = htmlToText(routes('/a/nitro', {}).body!);
    expect(page.title).toBe('Nitro');
    expect(page.text).toMatch(/^Nitro cold brew\n/);
    expect(page.text).not.toMatch(/Home \| About|alert|©/);
  });

  it('SimHash: an edited copy is near, another story is far; keywords, chunks and robots rules', () => {
    expect(hamming(simhash(COLD), simhash(COLD_COPY))).toBeLessThanOrEqual(3);
    expect(hamming(simhash(COLD), simhash(BALL))).toBeGreaterThan(10);
    expect(keywords('Cold brew coffee sales double', COLD).slice(0, 3)).toEqual(expect.arrayContaining(['cold', 'brew', 'coffee']));
    const cs = chunk(Array.from({ length: 12 }, (_, i) => `Paragraph ${i} ${'word '.repeat(40)}`).join('\n'));
    expect(cs.length).toBeGreaterThan(2);
    expect(cs.every((c) => c.length <= 1600)).toBe(true);
    const robots = 'User-agent: *\nDisallow: /private\nAllow: /private/ok\n\nUser-agent: CreatorFlowBot\nDisallow: /only-us\n';
    expect(robotsAllows(robots, '/feed.xml')).toBe(true);
    expect(robotsAllows(robots, '/only-us/x')).toBe(false); // our own group replaces "*"
    expect(robotsAllows('User-agent: *\nDisallow: /private\nAllow: /private/ok', '/private/x')).toBe(false);
    expect(robotsAllows('User-agent: *\nDisallow: /private\nAllow: /private/ok', '/private/ok/1')).toBe(true);
  });

  it('the fetcher refuses private addresses unless allowed, follows redirects and caps the body', async () => {
    await expect(safeGet(`${base}/feed.xml`, { allowPrivate: false })).rejects.toThrow(/https|private/);
    const r = await safeGet(`${base}/redirect`, { allowPrivate: true });
    expect(r.url).toBe(`${base}/atom.xml`);
    const capped = await safeGet(`${base}/a/nitro`, { allowPrivate: true, maxBytes: 100 });
    expect(capped.truncated).toBe(true);
    expect(capped.body.length).toBe(100);
  });
});

describe('sources and opportunities', () => {
  it('adds a feed, fetches thin articles, dedupes, scores cited opportunities, and re-fetches with ETag', async () => {
    const s = await member('editor');
    const client = await prisma.client.create({ data: { workspaceId: s.workspaceId, name: 'Bean Co', lockedNiche: { title: 'Cold brew coffee', audience: 'home baristas' }, defaultPlatforms: ['instagram'] } });
    const add = await s.agent.post(`${API}/clients/${client.id}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/feed.xml` });
    expect(add.status).toBe(201);
    expect(add.body).toMatchObject({ kind: 'rss', title: 'Bean Times', status: 'active', items: 3, added: 3 });
    const nitro = await prisma.intelItem.findFirstOrThrow({ where: { clientId: client.id, url: `${base}/a/nitro` } });
    expect(nitro.text).toMatch(/tastes creamy without milk/); // the thin entry got its article page
    expect(await prisma.intelChunk.count({ where: { itemId: nitro.id } })).toBeGreaterThan(0);

    // The same story from another source: kept as a mention, not chunked.
    const add2 = await s.agent.post(`${API}/clients/${client.id}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/feed2.xml`, title: 'Other paper' });
    expect(add2.status).toBe(201);
    const copy = await prisma.intelItem.findFirstOrThrow({ where: { clientId: client.id, url: `${base}/b/cold` } });
    const orig = await prisma.intelItem.findFirstOrThrow({ where: { clientId: client.id, url: `${base}/a/cold` } });
    expect(copy.duplicateOf).toBe(orig.id);
    expect(await prisma.intelChunk.count({ where: { itemId: copy.id } })).toBe(0);

    const ops = await s.agent.get(`${API}/clients/${client.id}/opportunities`);
    expect(ops.status).toBe(200);
    const list = ops.body.items as { title: string; score: number; mentions: number; sources: number; factors: { relevance: number }; citations: { url: string; chunkId: string | null; quote: string }[]; hooks: { type: string; text: string }[]; platform: string }[];
    const cold = list.find((o) => /cold brew/i.test(o.title) && o.mentions >= 2)!;
    const ball = list.find((o) => /football/i.test(o.title))!;
    expect(cold).toBeDefined();
    expect(cold.sources).toBe(2);
    expect(cold.factors.relevance).toBeGreaterThan(ball.factors.relevance); // the client's niche is coffee
    expect(cold.score).toBeGreaterThan(ball.score);
    expect(cold.hooks).toHaveLength(3);
    expect(cold.platform).toBe('instagram');
    // Citations point only at fetched items, and each quote is the start of a stored chunk.
    const urls = new Set((await prisma.intelItem.findMany({ where: { clientId: client.id }, select: { url: true } })).map((i) => i.url));
    for (const c of cold.citations) {
      expect(urls.has(c.url)).toBe(true);
      if (c.chunkId) {
        const ch = await prisma.intelChunk.findUniqueOrThrow({ where: { id: c.chunkId } });
        expect(ch.text.replace(/\s+/g, ' ').startsWith(c.quote.replace(/…$/, ''))).toBe(true);
      }
    }

    // Fetch again: the feed answers 304 to our ETag, nothing new.
    const src = await prisma.intelSource.findFirstOrThrow({ where: { clientId: client.id, url: `${base}/feed.xml` } });
    expect(src.etag).toBe('"v1"');
    const again = await s.agent.post(`${API}/intel/sources/${src.id}/fetch`).set('X-CSRF-Token', s.csrf);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ added: 0, items: 3, lastError: null });

    // Dismissing keeps it out of "new" across rescoring.
    const id = (await prisma.intelOpportunity.findFirstOrThrow({ where: { clientId: client.id, title: { contains: 'Football' } } })).id;
    expect((await s.agent.patch(`${API}/intel/opportunities/${id}`).set('X-CSRF-Token', s.csrf).send({ status: 'dismissed' })).status).toBe(200);
    await intel.rescore(client.id);
    const fresh = await s.agent.get(`${API}/clients/${client.id}/opportunities`);
    expect(fresh.body.items.some((o: { id: string }) => o.id === id)).toBe(false);
    expect((await s.agent.get(`${API}/clients/${client.id}/opportunities?status=dismissed`)).body.items.map((o: { id: string }) => o.id)).toContain(id);
  });

  it('web pages and Atom feeds work; robots.txt, non-feeds and duplicates are refused with readable errors', async () => {
    const s = await member('editor');
    const client = await prisma.client.create({ data: { workspaceId: s.workspaceId, name: 'Roaster' } });
    const page = await s.agent.post(`${API}/clients/${client.id}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/page.html` });
    expect(page.status).toBe(201);
    expect(page.body).toMatchObject({ kind: 'web', title: 'Roaster news page', items: 1 });
    const atom = await s.agent.post(`${API}/clients/${client.id}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/redirect` });
    expect(atom.status).toBe(201);
    expect(atom.body).toMatchObject({ kind: 'rss', title: 'Atom Beans', items: 1 });

    const blocked = await s.agent.post(`${API}/clients/${client.id}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/private/feed.xml` });
    expect(blocked.status).toBe(400);
    expect(JSON.stringify(blocked.body)).toMatch(/robots\.txt/);
    expect(hits['/private/feed.xml']).toBeUndefined(); // never requested
    const notFeed = await s.agent.post(`${API}/clients/${client.id}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/not-a-feed`, kind: 'rss' });
    expect(notFeed.status).toBe(400);
    expect(JSON.stringify(notFeed.body)).toMatch(/not an RSS or Atom feed/);
    const missing = await s.agent.post(`${API}/clients/${client.id}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/gone` });
    expect(missing.status).toBe(400);
    expect((await s.agent.post(`${API}/clients/${client.id}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/page.html` })).status).toBe(409);

    const other = await member('editor');
    expect((await other.agent.get(`${API}/clients/${client.id}/sources`)).status).toBe(404);
    expect((await other.agent.post(`${API}/intel/sources/${page.body.id}/fetch`).set('X-CSRF-Token', other.csrf)).status).toBe(404);
    expect((await other.agent.delete(`${API}/intel/sources/${page.body.id}`).set('X-CSRF-Token', other.csrf)).status).toBe(404);
    expect((await s.agent.delete(`${API}/intel/sources/${page.body.id}`).set('X-CSRF-Token', s.csrf)).status).toBe(204);
    expect(await prisma.intelItem.count({ where: { sourceId: page.body.id } })).toBe(0);
  });

  it('a failing source backs off, ends in "error" after 5 failures, and the worker tick fetches due sources', async () => {
    const s = await member('editor');
    const client = await prisma.client.create({ data: { workspaceId: s.workspaceId, name: 'Flaky' } });
    const add = await s.agent.post(`${API}/clients/${client.id}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/feed.xml`, fetchEveryMinutes: 30 });
    expect(add.status).toBe(201);
    feedStatus = 500;
    try {
      // A fresh ETag-less fetch each time (clear the ETag so the server's 500 is what we get).
      for (let i = 1; i <= 5; i++) {
        await prisma.intelSource.update({ where: { id: add.body.id }, data: { etag: null } });
        const r = await s.agent.post(`${API}/intel/sources/${add.body.id}/fetch`).set('X-CSRF-Token', s.csrf);
        expect(r.status).toBe(200);
        expect(r.body.lastError).toBe('The site answered 500.');
        expect(r.body.status).toBe(i < 5 ? 'active' : 'error');
      }
      const row = await prisma.intelSource.findUniqueOrThrow({ where: { id: add.body.id } });
      expect(row.failCount).toBe(5);
      expect(row.nextFetchAt!.getTime()).toBeGreaterThan(Date.now() + 30 * 60_000); // backed off past the normal interval
    } finally {
      feedStatus = 200;
    }
    // Resume → due now → the worker tick picks it up and clears the error.
    const resumed = await s.agent.patch(`${API}/intel/sources/${add.body.id}`).set('X-CSRF-Token', s.csrf).send({ paused: false });
    expect(resumed.body).toMatchObject({ status: 'active', lastError: null });
    const t = await intel.tick();
    expect(t.fetched).toBeGreaterThanOrEqual(1);
    const row = await prisma.intelSource.findUniqueOrThrow({ where: { id: add.body.id } });
    expect(row).toMatchObject({ failCount: 0, lastError: null, leaseUntil: null });
  });

  it('opportunities are readable over MCP with a read key', async () => {
    const s = await member('admin');
    const client = await prisma.client.create({ data: { workspaceId: s.workspaceId, name: 'Mcp beans', lockedNiche: { title: 'coffee', audience: 'cafes' } } });
    expect((await s.agent.post(`${API}/clients/${client.id}/sources`).set('X-CSRF-Token', s.csrf).send({ url: `${base}/feed.xml` })).status).toBe(201);
    const key = `cfk_${randomBytes(32).toString('base64url')}`;
    await prisma.apiKey.create({ data: { workspaceId: s.workspaceId, createdBy: s.userId, name: 'intel', prefix: key.slice(0, 12), tokenHash: createHash('sha256').update(key).digest('hex'), scopes: ['read'] } });
    const r = await request(app.getHttpServer()).post(`${API}/mcp`).set('Authorization', `Bearer ${key}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_opportunities', arguments: { clientId: client.id, limit: 5 } } });
    expect(r.status).toBe(200);
    expect(r.body.result.isError).toBeUndefined();
    expect(r.body.result.structuredContent.items.length).toBeGreaterThan(0);
    expect(r.body.result.structuredContent.items[0].citations[0].url).toMatch(/^http:\/\/127\.0\.0\.1/);
    // Adding a source is not open to keys.
    const w = await request(app.getHttpServer()).post(`${API}/clients/${client.id}/sources`).set('Authorization', `Bearer ${key}`).send({ url: `${base}/atom.xml` });
    expect([401, 403]).toContain(w.status);
  });
});
