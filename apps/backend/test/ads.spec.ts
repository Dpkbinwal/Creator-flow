/**
 * docs/38 §3.3 Product to ad.
 *  - Page reading (pure): JSON-LD Product first (name, description, images, offers, brand), Open Graph second; the
 *    simulated claims are the first three factual sentences of the description.
 *  - SSRF guard: a private, loopback or metadata address is refused when private addresses are not allowed (the request
 *    check and the fetcher's own resolve-and-check).
 *  - End to end against a local shop (127.0.0.1, allowed only in tests): a brief is read on a worker (title, price, brand,
 *    real photos imported into the media library, a non-image refused by its bytes), claims are editable, variants are
 *    written per selected angle with the brand's banned words removed, a customer story without a pasted review is a
 *    labelled dramatisation, Remake rewrites one variant, and "make" creates the video, saves the variant as its script
 *    and starts a custom run (no niche/research/script) whose storyboard uses the product photos as scene assets.
 *  - robots.txt and HTTP errors fail the brief with a plain sentence; other workspaces get 404s; API keys are refused.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AD_RUN_NODES, CreateBriefBody, type AdVariantView, type BriefView } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { checkPageUrl } from '../src/modules/ads/internal/ads.service';
import { factualSentences, parseProductPage, sniffImage } from '../src/modules/ads/internal/product-page';
import { numbersIn } from '../src/modules/ads/internal/prompts';
import { resolveTarget } from '../src/platform/ssrf';

const API = '/api/v1';
const PW = 'correct horse battery staple';
jest.setTimeout(240_000);
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
// Two real 1×1 PNGs (different pixels).
const PNG_A = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PNG_B = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const PRODUCT_HTML = `<!doctype html><html><head><title>Cold brew | Bean &amp; Co shop</title>
<meta property="og:title" content="OG title should lose to JSON-LD">
<meta property="og:image" content="/img/og.png">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"BreadcrumbList","itemListElement":[]},
{"@type":"Product","name":"Cold brew concentrate, 1 L","description":"Brewed for 18 hours in small batches. Makes 8 glasses per bottle. Is it the best? The best coffee you will ever taste. No added sugar.",
"image":["/img/1.png",{"@type":"ImageObject","url":"/img/2.png"},"/img/fake.png"],"brand":{"@type":"Brand","name":"Bean & Co"},
"offers":{"@type":"Offer","price":"1299.00","priceCurrency":"INR"}}]}</script></head><body><h1>Cold brew</h1></body></html>`;
const OG_HTML = `<html><head><meta property="og:title" content="Steel bottle &amp; cap"><meta property="og:description" content="Keeps drinks cold for 24 hours. Fits car cup holders.">
<meta property="og:image" content="https://cdn.example.com/a.jpg"><meta property="product:price:amount" content="₹899"><meta property="product:price:currency" content="inr"></head><body></body></html>`;

let app: INestApplication;
let prisma: PrismaClient;
let shop: Server;
let base = '';

interface S { agent: TestAgent; csrf: string; workspaceId: string; userId: string }
async function login(workspaceId: string, role: 'owner' | 'admin' | 'editor' = 'owner'): Promise<S> {
  const u = await prisma.user.create({ data: { email: `ads-${role}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, name: role, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: u.id, role } });
  const agent = request.agent(app.getHttpServer()) as TestAgent;
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', `10.${ipBase}.83.${ipSeq++}`).send({ email: u.email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId, userId: u.id };
}
const send = (s: S, method: 'post' | 'patch' | 'delete', url: string, body?: object) => s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: S, url: string) => s.agent.get(`${API}${url}`);
async function until<T>(what: string, fn: () => Promise<T | null | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}
const settled = (s: S, id: string) => until<BriefView>('the brief', async () => {
  const b = (await get(s, `/ads/briefs/${id}`)).body as BriefView;
  return b.status === 'ready' || b.status === 'failed' ? b : null;
});

beforeAll(async () => {
  prisma = new PrismaClient();
  shop = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const send = (status: number, type: string, body: string | Buffer) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
    if (path === '/robots.txt') return send(200, 'text/plain', 'User-agent: *\nDisallow: /private\n');
    if (path === '/p/cold-brew') return send(200, 'text/html; charset=utf-8', PRODUCT_HTML);
    if (path === '/p/redirect') { res.writeHead(302, { location: '/p/cold-brew' }); return res.end(); }
    if (path === '/private/secret') return send(200, 'text/html', PRODUCT_HTML);
    if (path === '/img/1.png') return send(200, 'image/png', PNG_A);
    if (path === '/img/2.png') return send(200, 'image/png', PNG_B);
    if (path === '/img/fake.png') return send(200, 'image/png', '<html>not a picture, whatever the header says</html>');
    return send(404, 'text/html', '<html><title>Not found</title></html>');
  });
  await new Promise<void>((r) => shop.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(shop.address() as AddressInfo).port}`;
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = mod.createNestApplication({ logger: false });
  configureHttp(app);
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await new Promise((r) => shop?.close(r));
  await prisma?.$disconnect();
});

describe('reading a product page (pure)', () => {
  it('prefers JSON-LD Product over Open Graph, resolves image URLs, normalises price and brand', () => {
    const f = parseProductPage(PRODUCT_HTML, 'https://shop.example.com/p/cold-brew');
    expect(f).toMatchObject({ title: 'Cold brew concentrate, 1 L', price: '1299', currency: 'INR', brand: 'Bean & Co', source: 'json-ld' });
    expect(f.images).toEqual(['https://shop.example.com/img/1.png', 'https://shop.example.com/img/2.png', 'https://shop.example.com/img/fake.png']);
    const og = parseProductPage(OG_HTML, 'https://shop.example.com/x');
    expect(og).toMatchObject({ title: 'Steel bottle & cap', price: '899', currency: 'INR', source: 'open-graph', images: ['https://cdn.example.com/a.jpg'] });
  });

  it('claims (simulated) are the first three factual sentences: no questions, no hype', () => {
    expect(factualSentences('Brewed for 18 hours in small batches. Makes 8 glasses per bottle. Is it the best? The best coffee you will ever taste. No added sugar.'))
      .toEqual(['Brewed for 18 hours in small batches', 'Makes 8 glasses per bottle', 'No added sugar']);
    expect(factualSentences(null)).toEqual([]);
    expect(sniffImage(PNG_A)).toBe('image/png');
    expect(sniffImage(Buffer.from('<html>'))).toBeNull();
  });
});

describe('SSRF guard (private addresses not allowed, as in production)', () => {
  it('refuses private, loopback and metadata addresses before any fetch, and again when resolving', async () => {
    for (const u of ['http://169.254.169.254/latest/meta-data/', 'https://169.254.169.254/', 'https://10.0.0.5/p', 'https://127.0.0.1/p', 'https://[::ffff:127.0.0.1]/p', 'https://localhost/p', 'https://metadata.google.internal/x']) {
      expect(() => checkPageUrl(u, false)).toThrow();
    }
    expect(() => checkPageUrl('https://user:pw@shop.example.com/p', false)).toThrow();
    expect(checkPageUrl('https://shop.example.com/p/1', false).hostname).toBe('shop.example.com');
    await expect(resolveTarget('https://169.254.169.254/latest/meta-data/', false)).rejects.toThrow(/private or internal/);
    await expect(resolveTarget('https://[::ffff:a9fe:a9fe]/', false)).rejects.toThrow(/private or internal/);
    await expect(resolveTarget('https://192.168.1.10/', false)).rejects.toThrow(/private or internal/);
    // "shop.example.com/x" without a scheme is read as https.
    expect(CreateBriefBody.parse({ url: 'shop.example.com/cold-brew-1l', clientId: '00000000-0000-4000-8000-000000000000' }).url).toBe('https://shop.example.com/cold-brew-1l');
  });
});

describe('Product to ad, end to end', () => {
  let owner: S;
  let clientId: string;
  let projectId: string;
  let brief: BriefView;

  beforeAll(async () => {
    const ws = await prisma.workspace.create({ data: { name: `Ads ${Date.now()}` } });
    owner = await login(ws.id, 'owner');
    clientId = (await send(owner, 'post', '/clients', { name: 'Bean & Co', defaultPlatforms: ['youtube'] })).body.id;
    await prisma.brandKit.upsert({ where: { clientId }, create: { workspaceId: ws.id, clientId, tone: 'warm, upbeat', bannedWords: ['concentrate'], colors: { primary: '#5B3A26' } }, update: { bannedWords: ['concentrate'] } });
    projectId = (await send(owner, 'post', '/projects', { clientId, title: 'Cold brew ads', targetSeconds: 15, videoMode: 'cheap' })).body.id;
  });

  it('reads the page on a worker: facts, claims and real photos (a fake image is refused by its bytes)', async () => {
    const r = await send(owner, 'post', '/ads/briefs', { url: `${base}/p/redirect`, clientId });
    expect(r.status).toBe(202);
    expect(r.body.status).toBe('queued');
    brief = await settled(owner, r.body.id);
    expect(brief).toMatchObject({
      status: 'ready', error: null, title: 'Cold brew concentrate, 1 L', price: '1299', currency: 'INR', brand: 'Bean & Co', source: 'json-ld',
      finalUrl: `${base}/p/cold-brew`, imagesFound: 3, clientName: 'Bean & Co',
      claims: ['Brewed for 18 hours in small batches', 'Makes 8 glasses per bottle', 'No added sugar'],
      brandKit: { tone: 'warm, upbeat', bannedWords: ['concentrate'], accent: '#5B3A26', hasLogo: false },
    });
    expect(brief.images).toHaveLength(2);
    const assets = await prisma.mediaAsset.findMany({ where: { id: { in: brief.images.map((i) => i.assetId) } } });
    expect(assets.map((x) => [x.workspaceId, x.kind, x.mime, x.providerId])).toEqual(brief.images.map(() => [owner.workspaceId, 'image', 'image/png', 'product-page']));
    expect(brief.images[0]!.url).toBe(`/api/v1/media/${brief.images[0]!.assetId}/file`);
    const list = (await get(owner, `/ads/briefs?clientId=${clientId}`)).body.items;
    expect(list[0]).toMatchObject({ id: brief.id, title: 'Cold brew concentrate, 1 L', status: 'ready', imageUrl: brief.images[0]!.url, variants: 0 });
  });

  it('claims are editable (trimmed, de-duplicated)', async () => {
    const r = await send(owner, 'patch', `/ads/briefs/${brief.id}`, { claims: ['Brewed for 18 hours in small batches', ' Makes 8 glasses per bottle ', 'makes 8 glasses per bottle', 'No added sugar'] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ claims: ['Brewed for 18 hours in small batches', 'Makes 8 glasses per bottle', 'No added sugar'], claimsEdited: true });
    expect((await send(owner, 'patch', `/ads/briefs/${brief.id}`, { claims: ['x'] })).status).toBe(400);
  });

  let variants: AdVariantView[];
  it('writes variants per selected angle; banned words removed; photos mapped onto product scenes; a story without a review is a dramatisation', async () => {
    expect((await send(owner, 'post', `/ads/briefs/${brief.id}/variants`, { angles: [], lengthSec: 15 })).status).toBe(400);
    expect((await send(owner, 'post', `/ads/briefs/${brief.id}/variants`, { angles: ['problem'], lengthSec: 20 })).status).toBe(400);
    const r = await send(owner, 'post', `/ads/briefs/${brief.id}/variants`, { angles: ['problem', 'story', 'unboxing'], lengthSec: 15 });
    expect(r.status).toBe(200);
    variants = r.body.variants;
    expect(variants.map((v) => v.angle).sort()).toEqual(['problem', 'problem', 'story', 'unboxing']);
    for (const v of variants) {
      expect(v.lengthSec).toBe(15);
      expect(v.lines).toHaveLength(4); // AD_SCENES[15]
      expect(v.lines[0]!.text).toBe(v.hook);
      expect(JSON.stringify(v).toLowerCase()).not.toContain('concentrate');
      for (const l of v.lines) expect(l.imageIndex === null || [0, 1].includes(l.imageIndex)).toBe(true);
      expect(v.kept).toBe(false);
      expect(v.videoId).toBeNull();
    }
    const story = variants.find((v) => v.angle === 'story')!;
    expect(story).toMatchObject({ dramatised: true, reviewText: null });
    expect(story.hook).toMatch(/dramatisation/i);
    const unboxing = variants.find((v) => v.angle === 'unboxing')!;
    expect(unboxing.lines.map((l) => l.imageIndex)).toEqual([0, 1, 0, 1]);
    expect(unboxing.lines.some((l) => l.text.includes('Brewed for 18 hours'))).toBe(true);
    // Only facts from the page: every number used is one the page gave.
    for (const n of numbersIn(variants.flatMap((v) => v.lines.map((l) => l.text)).join(' '))) expect(['18', '8', '1', '1299']).toContain(n);
  });

  it('keeps survive a new set; a pasted review makes a real customer story; Remake rewrites one variant', async () => {
    const unboxing = variants.find((v) => v.angle === 'unboxing')!;
    const k = await send(owner, 'patch', `/ads/variants/${unboxing.id}`, { kept: true });
    expect(k.status).toBe(200);
    expect(k.body.kept).toBe(true);
    const review = 'I stopped buying iced coffee outside. It tastes like the café one and lasts the whole week.';
    const r = await send(owner, 'post', `/ads/briefs/${brief.id}/variants`, { angles: ['story'], lengthSec: 15, reviewText: review });
    expect(r.status).toBe(200);
    const now: AdVariantView[] = r.body.variants;
    expect(now.map((v) => v.angle).sort()).toEqual(['story', 'unboxing']);
    const story = now.find((v) => v.angle === 'story')!;
    expect(story).toMatchObject({ dramatised: false, reviewText: review });
    expect(story.hook).toContain('I stopped buying iced coffee outside.');
    const re = await send(owner, 'post', `/ads/variants/${story.id}/remake`);
    expect(re.status).toBe(200);
    expect(re.body.id).toBe(story.id);
    expect(re.body.hook).not.toBe(story.hook);
    expect(re.body.hook).toContain('I stopped buying iced coffee outside.');
    variants = now;
  });

  it('make: a video in the project, the variant saved as its script with the photos per scene, and a custom run whose storyboard binds them', async () => {
    const unboxing = variants.find((v) => v.angle === 'unboxing')!;
    const other = (await send(owner, 'post', '/clients', { name: 'Someone else', defaultPlatforms: ['youtube'] })).body.id;
    const otherProject = (await send(owner, 'post', '/projects', { clientId: other, title: 'Other', targetSeconds: 15, videoMode: 'cheap' })).body.id;
    expect((await send(owner, 'post', `/ads/variants/${unboxing.id}/make`, { projectId: otherProject })).status).toBe(400);

    const r = await send(owner, 'post', `/ads/variants/${unboxing.id}/make`, { projectId });
    expect(r.status).toBe(200);
    const made = r.body.results[0];
    expect(made).toMatchObject({ variantId: unboxing.id, error: null });
    expect(made.videoId).toBeTruthy();
    expect(made.runId).toBeTruthy();
    expect(r.body.brief.variants.find((v: AdVariantView) => v.id === unboxing.id)).toMatchObject({ videoId: made.videoId, runId: made.runId });

    const video = await prisma.video.findUniqueOrThrow({ where: { id: made.videoId } });
    expect(video).toMatchObject({ projectId, clientId, targetSeconds: 15, language: 'en' });
    expect(video.title).toContain('Unboxing');
    const script = await prisma.script.findFirstOrThrow({ where: { videoId: made.videoId } });
    expect(script).toMatchObject({ version: 1, source: 'edited', language: 'en', hook: unboxing.hook });
    const photos = brief.images.map((i) => i.assetId);
    expect((script.scenes as { assetId?: string }[]).map((s) => s.assetId)).toEqual([photos[0], photos[1], photos[0], photos[1]]);

    const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: made.runId }, include: { steps: true } });
    expect(run.templateKey).toBe('custom');
    const enabled = run.steps.filter((s) => s.status !== 'disabled').map((s) => s.node).sort();
    expect(enabled).toEqual([...AD_RUN_NODES].sort());
    for (const n of ['niche', 'research', 'script', 'publish']) expect(run.steps.find((s) => s.node === n)!.status).toBe('disabled');

    const sb = await until('the storyboard', () => prisma.storyboard.findFirst({ where: { videoId: made.videoId, runId: made.runId }, include: { scenes: { orderBy: { sceneNo: 'asc' } } } }), 120_000);
    expect(sb.scenes.map((s) => s.assetId)).toEqual([photos[0], photos[1], photos[0], photos[1]]);

    // Once only.
    expect((await send(owner, 'post', `/ads/variants/${unboxing.id}/make`, { projectId })).status).toBe(409);
    expect((await send(owner, 'post', `/ads/variants/${unboxing.id}/remake`)).status).toBe(409);
  });

  it('"Make N videos" makes every kept variant not made yet', async () => {
    const story = variants.find((v) => v.angle === 'story')!;
    await send(owner, 'patch', `/ads/variants/${story.id}`, { kept: true });
    const r = await send(owner, 'post', `/ads/briefs/${brief.id}/make`, { projectId });
    expect(r.status).toBe(200);
    expect(r.body.results).toHaveLength(1);
    expect(r.body.results[0]).toMatchObject({ variantId: story.id, error: null });
    expect((await send(owner, 'post', `/ads/briefs/${brief.id}/make`, { projectId })).status).toBe(409); // nothing left to make
  });

  it('robots.txt and HTTP errors fail the brief with a plain sentence; a failed brief can be read again', async () => {
    const blocked = await settled(owner, (await send(owner, 'post', '/ads/briefs', { url: `${base}/private/secret`, clientId })).body.id);
    expect(blocked).toMatchObject({ status: 'failed', error: 'The site\'s robots.txt does not allow reading this page.' });
    const missing = await settled(owner, (await send(owner, 'post', '/ads/briefs', { url: `${base}/p/gone`, clientId })).body.id);
    expect(missing).toMatchObject({ status: 'failed', error: 'The site answered 404. Check the address.' });
    const again = await send(owner, 'post', `/ads/briefs/${missing.id}/read`);
    expect(again.status).toBe(202);
    expect((await settled(owner, missing.id)).status).toBe('failed');
    expect((await send(owner, 'post', `/ads/briefs/${brief.id}/read`)).status).toBe(409); // a ready brief is not re-read
    expect((await send(owner, 'post', `/ads/briefs/${blocked.id}/variants`, { angles: ['offer'], lengthSec: 15 })).status).toBe(409);
  });

  it('other workspaces get 404s; API keys cannot use it', async () => {
    const ws = await prisma.workspace.create({ data: { name: `Ads other ${Date.now()}` } });
    const stranger = await login(ws.id, 'owner');
    const theirClient = (await send(stranger, 'post', '/clients', { name: 'Theirs', defaultPlatforms: ['youtube'] })).body.id;
    const theirProject = (await send(stranger, 'post', '/projects', { clientId: theirClient, title: 'Theirs', targetSeconds: 15, videoMode: 'cheap' })).body.id;
    const v = variants.find((x) => x.angle === 'story')!;
    expect((await get(stranger, `/ads/briefs/${brief.id}`)).status).toBe(404);
    expect((await send(stranger, 'patch', `/ads/briefs/${brief.id}`, { claims: ['Hacked claim'] })).status).toBe(404);
    expect((await send(stranger, 'patch', `/ads/variants/${v.id}`, { kept: false })).status).toBe(404);
    expect((await send(stranger, 'post', `/ads/variants/${v.id}/remake`)).status).toBe(404);
    expect((await send(stranger, 'post', `/ads/briefs/${brief.id}/make`, { projectId: theirProject })).status).toBe(404);
    expect((await send(stranger, 'post', '/ads/briefs', { url: `${base}/p/cold-brew`, clientId })).status).toBe(404); // our client
    expect((await get(stranger, '/ads/briefs')).body.items).toEqual([]);

    const key = await send(owner, 'post', '/api-keys', { name: 'zapier', scopes: ['read', 'write', 'spend'] });
    expect(key.status).toBe(201);
    const viaKey = await request(app.getHttpServer()).get(`${API}/ads/briefs`).set('Authorization', `Bearer ${key.body.key}`);
    expect(viaKey.status).toBe(403);
  });
});
