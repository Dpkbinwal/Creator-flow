/**
 * docs/38 §3.9 Client results report v2: the narrative (written by a job from the numbers, cached per client and month,
 * no invented numbers), sections on/off, white label, agency branding, the PDF (team and token routes), "Send now"
 * through the normal email path, and refusals (no or bad token, editors, other workspaces).
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient, type Platform } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { encryptSecret } from '../src/platform/crypto';
import { ClientReportNarrativeService } from '../src/modules/analytics/internal/client-report-narrative.service';
import { checkNarrative, numbersIn, rulesNarrative, type NarrativeFacts } from '../src/modules/analytics/internal/report-narrative';
import { hashPassword } from '../src/modules/auth/public';
import { videoOf } from './videos';

const API = '/api/v1';
const PW = 'correct horse battery staple';
const DAY = 86_400_000;
let app: INestApplication;
let prisma: PrismaClient;
let ipSeq = 1;
const ipBase = 10 + Math.floor(Math.random() * 200);
const nextIp = () => `10.${ipBase}.108.${ipSeq++}`;
jest.setTimeout(240_000);

interface Session { agent: TestAgent; csrf: string; workspaceId: string; userId: string; email: string }

async function login(email: string, workspaceId: string, userId: string): Promise<Session> {
  const agent = request.agent(app.getHttpServer());
  const r = await agent.post(`${API}/auth/login`).set('X-Forwarded-For', nextIp()).send({ email, password: PW });
  expect(r.status).toBe(200);
  return { agent, csrf: r.body.csrfToken, workspaceId, userId, email };
}
async function member(workspaceId: string, role: 'owner' | 'admin' | 'editor', key: string): Promise<Session> {
  const user = await prisma.user.create({ data: { email: `rv2-${key}-${randomUUID().slice(0, 8)}@test.local`, name: `${key} Person`, passwordHash: await hashPassword(PW), emailVerifiedAt: new Date(), lastWorkspaceId: workspaceId } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role } });
  return login(user.email, workspaceId, user.id);
}
async function workspace(key: string) {
  const w = await prisma.workspace.create({ data: { name: `Report v2 ${key} ${randomUUID().slice(0, 4)}`, defaultVideoMode: 'cheap' } });
  return member(w.id, 'admin', key);
}
const send = (s: Session, method: 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) =>
  s.agent[method](`${API}${url}`).set('X-CSRF-Token', s.csrf).set('X-Forwarded-For', nextIp()).send(body);
const get = (s: Session, url: string) => s.agent.get(`${API}${url}`).set('X-Forwarded-For', nextIp());
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const binary = (res: any, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

async function account(s: Session, clientId: string, platform: Platform) {
  const externalId = `sim-${platform}-${randomUUID().slice(0, 8)}`;
  return prisma.socialAccount.create({
    data: { workspaceId: s.workspaceId, clientId, platform, externalId, displayName: `${platform} acct`, accessTokenEnc: encryptSecret('sim-at-x'), refreshTokenEnc: encryptSecret('sim-rt-x'), expiresAt: new Date(Date.now() + 3600_000), scopes: [], simulated: true, status: 'connected' },
  });
}
async function published(s: Session, o: { projectId: string; clientId: string; account: { id: string; externalId: string; platform: Platform }; daysAgo: number; title: string }) {
  const publishedAt = new Date(Date.now() - o.daysAgo * DAY);
  const externalId = `${o.account.platform.slice(0, 2)}_${randomUUID().slice(0, 8)}`;
  await prisma.simPlatformPost.create({ data: { platform: o.account.platform, accountExternalId: o.account.externalId, containerId: `c_${randomUUID()}`, externalId, tag: 'cf:test', title: o.title, status: 'published', publishedAt } });
  return prisma.post.create({
    data: {
      workspaceId: s.workspaceId, projectId: o.projectId, videoId: await videoOf(prisma, o.projectId), clientId: o.clientId, mediaVersionId: randomUUID(), accountId: o.account.id, platform: o.account.platform, title: o.title, caption: 'caption',
      status: 'published', externalPostId: externalId, permalink: `http://localhost:3000/api/v1/sim-platform/${o.account.platform}/${externalId}`, publishedAt, publishAt: publishedAt,
    },
  });
}
async function asset(workspaceId: string, mime = 'image/png') {
  return prisma.mediaAsset.create({ data: { workspaceId, kind: 'upload', storageKey: `${workspaceId}/test/${randomUUID()}.png`, sha256: randomUUID().replace(/-/g, ''), bytes: 10, mime, idempotencyKey: `rv2:${randomUUID()}` } });
}

/** A workspace with one client that has published results on two platforms. */
async function setup(key: string, contactEmail: string | null = `maya-${randomUUID().slice(0, 6)}@brewline.test`) {
  const s = await workspace(key);
  const c = await prisma.client.create({ data: { workspaceId: s.workspaceId, name: `Brewline ${randomUUID().slice(0, 5)}`, contactEmail, defaultPlatforms: ['youtube', 'instagram'] } });
  const p = await prisma.project.create({ data: { workspaceId: s.workspaceId, clientId: c.id, title: `Cafe tools ${randomUUID().slice(0, 4)}`, platforms: ['youtube', 'instagram'], videoMode: 'cheap' } });
  const yt = await account(s, c.id, 'youtube');
  const ig = await account(s, c.id, 'instagram');
  await published(s, { projectId: p.id, clientId: c.id, account: yt, daysAgo: 4, title: 'Your cafe is losing 2 hours a day' });
  await published(s, { projectId: p.id, clientId: c.id, account: ig, daysAgo: 3, title: 'The Monday special that fills seats' });
  expect((await send(s, 'post', '/analytics/pull', {})).status).toBe(200);
  return { s, c, p };
}
async function makeLink(s: Session, clientId: string, body: object = {}) {
  const r = await send(s, 'post', `/clients/${clientId}/report-links`, { rangeDays: 30, expiresInDays: 30, ...body });
  expect(r.status).toBe(201);
  return { id: r.body.link.id as string, token: r.body.url.split('/report/')[1] as string, link: r.body.link };
}
const open = (token: string) => request(app.getHttpServer()).get(`${API}/client-report`).set('Authorization', `Report ${token}`).set('X-Forwarded-For', nextIp());
const monthNow = () => new Date().toISOString().slice(0, 7);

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

const FACTS: NarrativeFacts = {
  client: 'Brewline', month: '2026-12', monthLabel: 'December 2026', nextMonthLabel: 'January 2027', periodDays: 30,
  views: 48210, viewsPrev: 34935, viewsChangePct: 38, posts: 13, postsPrev: 10, engagementPct: 4.2,
  platforms: [{ name: 'Instagram', views: 30000, sharePct: 62 }, { name: 'YouTube', views: 18210, sharePct: 38 }],
  topVideo: { title: 'Your cafe is losing 2 hours a day', views: 41200 }, bestHook: { label: 'Question hooks', posts: 9 },
  bestHour: { time: '19:00', posts: 5 }, scheduled: 12, perWeek: 3, opportunity: { title: 'Protein coffee' },
};

describe('narrative: written from the numbers, never with invented ones', () => {
  it('the rule-based text only uses numbers from the facts', () => {
    const t = rulesNarrative(FACTS);
    expect(t.summary).toContain('48.2k');
    expect(t.summary).toContain('38%');
    expect(t.worked.length).toBeGreaterThan(0);
    expect(t.next.some((x) => x.includes('12 videos'))).toBe(true);
    expect(checkNarrative(FACTS, t).dropped).toBe(0);
  });

  it('drops sentences and bullets that use a number not in the input, keeps the rest', () => {
    const out = checkNarrative(FACTS, {
      summary: 'Views grew 38% to 48,210. Followers grew 21% as well.',
      worked: ['Question hooks worked best across 9 posts.', 'Posts at 18:30 beat others by 40%.'],
      next: ['12 videos are planned.', 'Five new dubs for 4 videos.'],
    });
    expect(out.summary).toBe('Views grew 38% to 48,210.');
    expect(out.worked).toEqual(['Question hooks worked best across 9 posts.']);
    expect(out.next).toEqual(['12 videos are planned.']);
    expect(out.dropped).toBe(3);
    // Everything invented → the rule-based text, never an empty section.
    const all = checkNarrative(FACTS, { summary: 'Views grew 99%.', worked: ['7 wins.'], next: ['500 videos.'] });
    expect(all.summary).toBe(rulesNarrative(FACTS).summary);
    expect(all.worked.length).toBeGreaterThan(0);
    expect(numbersIn('48,210 and 4.20 and 07')).toEqual(['48210', '4.2', '7']);
  });

  it('a job writes it once per client and month; Refresh rewrites the cached row; the report reads the cache', async () => {
    const { s, c } = await setup('narr');
    const { token } = await makeLink(s, c.id);
    // Before (or while) the queued job runs the page already has words: the rule-based text from the numbers.
    const first = await open(token);
    expect(first.status).toBe(200);
    expect(first.body.narrative.summary).toBeTruthy();
    expect(first.body.narrative.month).toBe(monthNow());

    const r = await send(s, 'post', `/clients/${c.id}/report/narrative/refresh`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ month: monthNow(), source: 'ai', simulated: true });
    expect(r.body.summary).toMatch(/views/);
    const rows = await prisma.clientReportNarrative.findMany({ where: { clientId: c.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.numbersHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]!.dropped).toBe(0);

    // Every number in the cached text is one of the computed numbers.
    const svc = app.get(ClientReportNarrativeService);
    const facts = await svc.facts(s.workspaceId, c.id);
    expect(facts.views).toBeGreaterThan(0);
    expect(facts.platforms.map((p) => p.name).sort()).toEqual(['Instagram', 'YouTube']);
    expect(checkNarrative(facts, { summary: rows[0]!.summary, worked: rows[0]!.worked as string[], next: rows[0]!.next as string[] }).dropped).toBe(0);

    expect((await send(s, 'post', `/clients/${c.id}/report/narrative/refresh`)).status).toBe(200);
    expect(await prisma.clientReportNarrative.count({ where: { clientId: c.id } })).toBe(1);

    const page = await open(token);
    expect(page.body.narrative).toMatchObject({ source: 'ai', summary: rows[0]!.summary });
    expect(page.body.sample).toBe(true); // simulated accounts and simulated AI
    expect(page.body.platforms.length).toBe(2);

    const ed = await member(s.workspaceId, 'editor', 'narr-ed');
    expect((await send(ed, 'post', `/clients/${c.id}/report/narrative/refresh`)).status).toBe(403);
    const other = await workspace('narr-other');
    expect((await send(other, 'post', `/clients/${c.id}/report/narrative/refresh`)).status).toBe(404);
  });
});

describe('sections, white label and agency branding', () => {
  it('sections switched off are left out of the report data, not only hidden', async () => {
    const { s, c } = await setup('sections');
    const { id, token } = await makeLink(s, c.id);
    const full = await open(token);
    expect(full.body.top.length).toBeGreaterThan(0);
    expect(full.body.sections).toEqual({ summary: true, top: true, platforms: true, learned: true, next: true });

    const p = await send(s, 'patch', `/report-links/${id}`, { sections: { top: false, next: false, platforms: false } });
    expect(p.status).toBe(200);
    expect(p.body.sections).toEqual({ summary: true, top: false, platforms: false, learned: true, next: false });
    const r = await open(token);
    expect(r.body.top).toEqual([]);
    expect(r.body.videos).toEqual([]);
    expect(r.body.platforms).toEqual([]);
    expect(r.body.narrative.next).toEqual([]);
    expect(r.body.narrative.worked.length).toBeGreaterThan(0);
    expect(r.body.kpis.length).toBeGreaterThan(0);

    await send(s, 'patch', `/report-links/${id}`, { sections: { summary: false } });
    const r2 = await open(token);
    expect(r2.body.kpis).toEqual([]);
    expect(r2.body.narrative.summary).toBeNull();

    // The team's preview keeps every section's data (the builder hides them locally) with the link's settings.
    const prev = await get(s, `/clients/${c.id}/report/preview?linkId=${id}`);
    expect(prev.status).toBe(200);
    expect(prev.body.top.length).toBeGreaterThan(0);
    expect(prev.body.sections.top).toBe(false);

    expect((await send(s, 'patch', `/report-links/${id}`, {})).status).toBe(400);
    expect((await send(s, 'patch', `/report-links/${id}`, { sections: { costs: true } })).status).toBe(400);
    const ed = await member(s.workspaceId, 'editor', 'sec-ed');
    expect((await send(ed, 'patch', `/report-links/${id}`, { whiteLabel: true })).status).toBe(403);
    const other = await workspace('sec-other');
    expect((await send(other, 'patch', `/report-links/${id}`, { whiteLabel: true })).status).toBe(404);
  });

  it('white label hides every CreatorFlow mention; the agency name and logo head the report', async () => {
    const { s, c } = await setup('brand');
    const { id, token } = await makeLink(s, c.id);
    const plain = await open(token);
    expect(plain.body.branding).toMatchObject({ whiteLabel: false, poweredBy: 'CreatorFlow', logoUrl: null });
    expect(plain.body.branding.agencyName).toMatch(/^Report v2 brand/); // the workspace name until one is set

    const logo = await asset(s.workspaceId);
    const b = await send(s, 'put', '/report-branding', { agencyName: '  Northwind Studio ', agencyLogoAssetId: logo.id });
    expect(b.status).toBe(200);
    expect(b.body).toMatchObject({ agencyName: 'Northwind Studio', agencyLogoAssetId: logo.id });
    expect((await get(s, '/report-branding')).body.agencyName).toBe('Northwind Studio');

    expect((await send(s, 'patch', `/report-links/${id}`, { whiteLabel: true })).status).toBe(200);
    const wl = await open(token);
    expect(wl.body.branding).toMatchObject({ agencyName: 'Northwind Studio', whiteLabel: true, poweredBy: null });
    expect(typeof wl.body.branding.logoUrl).toBe('string');
    expect(wl.body.workspaceName).toBe('Northwind Studio');
    // (The signed logo URL is left out: in tests the storage credentials are literally named "creatorflow".)
    expect(JSON.stringify({ ...wl.body, branding: { ...wl.body.branding, logoUrl: null } })).not.toMatch(/creatorflow/i);

    // The logo must be an image of this workspace; editors cannot change branding.
    const other = await workspace('brand-other');
    const foreign = await asset(other.workspaceId);
    expect((await send(s, 'put', '/report-branding', { agencyLogoAssetId: foreign.id })).status).toBe(400);
    const pdfAsset = await asset(s.workspaceId, 'application/pdf');
    expect((await send(s, 'put', '/report-branding', { agencyLogoAssetId: pdfAsset.id })).status).toBe(400);
    const ed = await member(s.workspaceId, 'editor', 'brand-ed');
    expect((await send(ed, 'put', '/report-branding', { agencyName: 'Hijack' })).status).toBe(403);
    expect((await send(s, 'put', '/report-branding', { agencyName: null, agencyLogoAssetId: null })).body).toMatchObject({ agencyName: null, agencyLogoAssetId: null });
  });
});

describe('PDF and Send now', () => {
  it('team and token PDF routes return a PDF; missing, bad or revoked tokens and other workspaces are refused', async () => {
    const { s, c } = await setup('pdf');
    const { id, token } = await makeLink(s, c.id, { whiteLabel: true });
    const team = await get(s, `/report-links/${id}/pdf`).buffer(true).parse(binary);
    if (team.status === 503) {
      console.warn('Chromium unavailable: PDF content checks skipped');
    } else {
      expect(team.status).toBe(200);
      expect(team.headers['content-type']).toMatch(/^application\/pdf/);
      expect(team.headers['content-disposition']).toMatch(/attachment; filename=".+-results-\d{4}-\d{2}\.pdf"/);
      expect((team.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');

      const viaHeader = await request(app.getHttpServer()).get(`${API}/client-report/pdf`).set('Authorization', `Report ${token}`).set('X-Forwarded-For', nextIp()).buffer(true).parse(binary);
      expect(viaHeader.status).toBe(200);
      expect((viaHeader.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
      const viaQuery = await request(app.getHttpServer()).get(`${API}/client-report/pdf?t=${token}`).set('X-Forwarded-For', nextIp()).buffer(true).parse(binary);
      expect(viaQuery.status).toBe(200);
      expect(viaQuery.headers['content-type']).toMatch(/^application\/pdf/);
    }
    expect((await request(app.getHttpServer()).get(`${API}/client-report/pdf`).set('X-Forwarded-For', nextIp())).status).toBe(401);
    expect((await request(app.getHttpServer()).get(`${API}/client-report/pdf?t=not-a-real-token-at-all-xx`).set('X-Forwarded-For', nextIp())).status).toBe(401);
    expect((await request(app.getHttpServer()).get(`${API}/client-report/pdf`).set('Authorization', 'Report not-a-real-token-at-all-xx').set('X-Forwarded-For', nextIp())).status).toBe(401);

    const other = await workspace('pdf-other');
    expect((await get(other, `/report-links/${id}/pdf`)).status).toBe(404);
    const ed = await member(s.workspaceId, 'editor', 'pdf-ed');
    expect((await get(ed, `/report-links/${id}/pdf`)).status).toBe(403);

    expect((await send(s, 'delete', `/report-links/${id}`)).status).toBe(200);
    expect((await request(app.getHttpServer()).get(`${API}/client-report/pdf?t=${token}`).set('X-Forwarded-For', nextIp())).status).toBe(401);
  });

  it('Send now emails the client once through the email path, with the summary and without the token in the stored copy', async () => {
    const { s, c } = await setup('send');
    const { id, token, link } = await makeLink(s, c.id);
    expect(link.canSend).toBe(true);
    await send(s, 'post', `/clients/${c.id}/report/narrative/refresh`);
    const r = await send(s, 'post', `/report-links/${id}/send`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ sent: true, to: c.contactEmail });
    expect(r.body.link.lastEmailedAt).toBeTruthy();
    const mails = await prisma.outboundMessage.findMany({ where: { to: c.contactEmail!, templateKey: 'client.report' } });
    expect(mails).toHaveLength(1);
    expect(mails[0]!.body).not.toContain(token);
    const cached = await prisma.clientReportNarrative.findFirstOrThrow({ where: { clientId: c.id } });
    expect(cached.summary).toContain('videos reached');
    expect(mails[0]!.body).toContain('videos reached'); // the month in one line, in the email too

    const ed = await member(s.workspaceId, 'editor', 'send-ed');
    expect((await send(ed, 'post', `/report-links/${id}/send`)).status).toBe(403);
    const other = await workspace('send-other');
    expect((await send(other, 'post', `/report-links/${id}/send`)).status).toBe(404);
    expect(await prisma.outboundMessage.count({ where: { to: c.contactEmail!, templateKey: 'client.report' } })).toBe(1);

    // No contact email: refused with a clear message; monthly email cannot be switched on either.
    const noMail = await setup('send-nomail', null);
    const l2 = await makeLink(noMail.s, noMail.c.id);
    expect(l2.link.canSend).toBe(false);
    expect((await send(noMail.s, 'post', `/report-links/${l2.id}/send`)).status).toBe(400);
    expect((await send(noMail.s, 'patch', `/report-links/${l2.id}`, { monthlyEmail: true })).status).toBe(400);
  });
});
