/**
 * docs/29 Stage 1, batch 1 (security). B1: the real client IP behind Docker + Cloudflare.
 * Supertest always connects over loopback, so requests from a container peer are built on Express's own request
 * prototype: req.ip then runs the exact proxy-addr logic production runs.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { Express, Request } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp, edgeClientIp, trustValue } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { matchesMime, peek } from '../src/modules/media/internal/sniff';
import { AlertsService } from '../src/modules/ops/public';
import { ffmpeg, hardenInputs } from '../src/modules/render/internal/ffmpeg';
import { clientIpCheck } from '../src/platform/production';
import { RealtimePublisher } from '../src/platform/realtime';

const DOCKER_TRUST = 'loopback, linklocal, uniquelocal';

/** A request as Express sees it, arriving from `peer` with the given headers. */
function fakeReq(http: Express, peer: string, headers: Record<string, string> = {}): Request {
  const req = Object.create(http.request) as Request & { app: Express };
  Object.assign(req, { app: http, socket: { remoteAddress: peer }, connection: { remoteAddress: peer }, headers });
  return req;
}
const runMw = (mw: ReturnType<typeof edgeClientIp>, req: Request) => new Promise<void>((done) => mw(req, {} as never, () => done()));

describe('B1: client IP behind proxies', () => {
  let app: INestApplication;
  let http: Express;
  jest.setTimeout(60_000);

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app, { trustProxy: DOCKER_TRUST, clientIpHeader: 'cf-connecting-ip' });
    await app.init();
    http = app.getHttpAdapter().getInstance() as Express;
  });
  afterAll(async () => { await app?.close(); });

  it('env strings become Express trust values', () => {
    expect(trustValue('true')).toBe(true);
    expect(trustValue('2')).toBe(2);
    expect(trustValue(' loopback, uniquelocal ')).toBe('loopback, uniquelocal');
  });

  it('a request through the web container gets the client IP from X-Forwarded-For, not the container IP', () => {
    // Cloudflare → cloudflared (172.18.0.4) → web (172.18.0.5) → backend
    const req = fakeReq(http, '172.18.0.5', { 'x-forwarded-for': '203.0.113.7, 172.18.0.4' });
    expect(req.ip).toBe('203.0.113.7');
  });

  it('a forged X-Forwarded-For from the client is ignored past the first untrusted hop', () => {
    const req = fakeReq(http, '172.18.0.5', { 'x-forwarded-for': '6.6.6.6, 203.0.113.7, 172.18.0.4' });
    expect(req.ip).toBe('203.0.113.7');
  });

  it('two users behind the same web container are two IPs (rate limits stay per user)', () => {
    const a = fakeReq(http, '172.18.0.5', { 'x-forwarded-for': '203.0.113.7' });
    const b = fakeReq(http, '172.18.0.5', { 'x-forwarded-for': '198.51.100.9' });
    expect(a.ip).not.toBe(b.ip);
  });

  it('the old loopback-only setting would have made every user the container IP (the bug)', () => {
    const old = Object.create(http) as Express;
    const trust = (addr: string) => addr === '127.0.0.1' || addr === '::1';
    old.get = ((k: string) => (k === 'trust proxy fn' ? trust : http.get(k))) as Express['get'];
    const req = fakeReq(old, '172.18.0.5', { 'x-forwarded-for': '203.0.113.7' });
    expect(req.ip).toBe('172.18.0.5');
  });

  it('the edge header wins when the peer is a trusted proxy', async () => {
    const req = fakeReq(http, '172.18.0.5', { 'cf-connecting-ip': '2001:db8::42', 'x-forwarded-for': '203.0.113.7' });
    await runMw(edgeClientIp('cf-connecting-ip'), req);
    expect(req.ip).toBe('2001:db8::42');
  });

  it('the edge header is ignored from an untrusted peer, and when it is not an IP', async () => {
    const direct = fakeReq(http, '203.0.113.50', { 'cf-connecting-ip': '1.1.1.1' });
    await runMw(edgeClientIp('cf-connecting-ip'), direct);
    expect(direct.ip).toBe('203.0.113.50');
    const junk = fakeReq(http, '172.18.0.5', { 'cf-connecting-ip': 'not-an-ip', 'x-forwarded-for': '203.0.113.7' });
    await runMw(edgeClientIp('cf-connecting-ip'), junk);
    expect(junk.ip).toBe('203.0.113.7');
  });

  it('production refuses to start while only loopback is trusted', () => {
    expect(clientIpCheck('loopback').ok).toBe(false);
    expect(clientIpCheck('').ok).toBe(false);
    expect(clientIpCheck(DOCKER_TRUST).ok).toBe(true);
    expect(clientIpCheck('loopback').detail).toMatch(/TRUST_PROXY/);
  });

  // ───────────── B8: untrusted media never makes FFmpeg read anything but local files ─────────────
  describe('B8: uploads and FFmpeg inputs', () => {
    const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5d8a9b10000000049454e44ae426082', 'hex');
    const HLS = Buffer.from('#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nhttp://127.0.0.1:9/secret.ts\n#EXT-X-ENDLIST\n');

    it('file signatures must match the claimed type', () => {
      expect(matchesMime(PNG, 'image/png')).toBe(true);
      expect(matchesMime(HLS, 'video/mp4')).toBe(false);
      expect(matchesMime(PNG, 'video/mp4')).toBe(false);
      expect(matchesMime(Buffer.from('\x00\x00\x00\x18ftypmp42'), 'video/mp4')).toBe(true);
      expect(matchesMime(Buffer.from('RIFF\x00\x00\x00\x00WAVEfmt '), 'audio/wav')).toBe(true);
      expect(matchesMime(Buffer.from('ID3\x04'), 'audio/mpeg')).toBe(true);
      expect(matchesMime(Buffer.from('<html>'), 'image/jpeg')).toBe(false);
    });

    it('peek keeps every byte of the stream', async () => {
      const src = Readable.from([Buffer.from('ab'), Buffer.from('cdefghijklmnopqrstuvwxyz')]);
      const { head, stream } = await peek(src, 4);
      expect(head.toString()).toBe('abcd');
      const all: Buffer[] = [];
      for await (const c of stream) all.push(c as Buffer);
      expect(Buffer.concat(all).toString()).toBe('abcdefghijklmnopqrstuvwxyz');
    });

    it('every -i gets a local-only protocol whitelist', () => {
      expect(hardenInputs(['-y', '-i', 'a.mp4', '-i', '-', 'out.mp4'])).toEqual(['-y', '-protocol_whitelist', 'file,pipe,fd', '-i', 'a.mp4', '-protocol_whitelist', 'file,pipe,fd', '-i', '-', 'out.mp4']);
    });

    it('FFmpeg refuses a playlist that points at a URL', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b8-'));
      const f = path.join(dir, 'evil.m3u8');
      fs.writeFileSync(f, HLS);
      try {
        await expect(ffmpeg(['-loglevel', 'error', '-i', f, '-f', 'null', '-'], { signal: AbortSignal.timeout(20_000) }))
          .rejects.toThrow(/Protocol 'http' not on whitelist/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('the upload API refuses a renamed file and accepts a real one', async () => {
      const prisma = new PrismaClient();
      try {
        const ws = await prisma.workspace.create({ data: { name: `B8 ${randomUUID().slice(0, 6)}` } });
        const email = `b8-${randomUUID().slice(0, 8)}@test.local`;
        const u = await prisma.user.create({ data: { email, name: 'B8', passwordHash: await hashPassword('correct horse battery staple') } });
        await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: u.id, role: 'owner' } });
        const agent = request.agent(app.getHttpServer());
        const login = await agent.post('/api/v1/auth/login').set('X-Forwarded-For', `10.88.${Math.floor(Math.random() * 250)}.1`).send({ email, password: 'correct horse battery staple' });
        expect(login.status).toBe(200);
        const up = (name: string, mime: string, body: Buffer) => agent.post(`/api/v1/media/uploads?filename=${name}`).set('X-CSRF-Token', login.body.csrfToken).set('Content-Type', mime).send(body);
        const bad = await up('clip.mp4', 'video/mp4', HLS);
        expect(bad.status).toBe(415);
        expect(bad.body.error.message).toMatch(/not video\/mp4/);
        expect((await up('logo.png', 'image/png', PNG)).status).toBe(201);
      } finally {
        await prisma.$disconnect();
      }
    });
  });

  // ───────────── B2: system alerts reach the platform operator only ─────────────
  describe('B2: system alerts', () => {
    let prisma: PrismaClient;
    const tag = randomUUID().slice(0, 8);
    let staffWs: string;
    let tenantWs: string;
    let staffEmail: string;
    let tenantEmail: string;

    beforeAll(async () => {
      prisma = new PrismaClient();
      const mk = async (who: string, platformRole: 'none' | 'superadmin') => {
        const ws = await prisma.workspace.create({ data: { name: `B2 ${who} ${tag}` } });
        const email = `b2-${who}-${tag}@test.local`;
        const u = await prisma.user.create({ data: { email, name: who, passwordHash: 'x', platformRole } });
        await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: u.id, role: 'owner' } });
        return { ws: ws.id, email };
      };
      ({ ws: staffWs, email: staffEmail } = await mk('staff', 'superadmin'));
      ({ ws: tenantWs, email: tenantEmail } = await mk('tenant', 'none'));
    });
    afterAll(async () => { await prisma?.$disconnect(); });

    it('a disk alert is emailed to platform staff, never to tenant owners, and only staff workspaces get the live nudge', async () => {
      const alerts = app.get(AlertsService);
      const rt = app.get(RealtimePublisher);
      const spy = jest.spyOn(rt, 'workspace');
      const a = await alerts.raise({ workspaceId: null, kind: 'disk_low', title: 'Disk space low', message: `test ${tag}`, dedupeKey: `b2:${tag}`, severity: 'critical' });
      const nudged = spy.mock.calls.map((c) => c[0]);
      spy.mockRestore();
      expect(nudged).toContain(staffWs);
      expect(nudged).not.toContain(tenantWs);

      await alerts.deliver();
      const sentTo = (await prisma.outboundMessage.findMany({ where: { kind: 'alert.disk_low', createdAt: { gte: a.at } }, select: { to: true, workspaceId: true } }));
      expect(sentTo.map((m) => m.to)).toContain(staffEmail);
      expect(sentTo.map((m) => m.to)).not.toContain(tenantEmail);
      expect(sentTo.every((m) => m.workspaceId === null)).toBe(true); // platform messages, not charged to any tenant's log
    });
  });
});
