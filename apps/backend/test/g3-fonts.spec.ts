/**
 * G3 (docs/22), FR-WS-02 brand fonts: the brand kit picks one of the bundled fonts (SIL OFL); burned-in captions use it
 * through FFmpeg's fontsdir and Motion pages get it inlined (no network). The bundled files are served for previews.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { BRAND_FONTS } from '@cf/shared';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { RenderService } from '../src/modules/render/public';
import { FFMPEG_PATH } from '../src/modules/render/internal/ffmpeg';
import { brandFont, FONTS_DIR, withBrandFont } from '../src/platform/fonts';
import { crc32 } from '../src/platform/zip';
import { deflateSync } from 'node:zlib';

function png(w: number, h: number, rgba: [number, number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgba).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

jest.setTimeout(400_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';
const sig = () => new AbortController().signal;

function silence(ms: number): Buffer {
  const sr = 24_000, n = Math.round((ms / 1000) * sr), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8, 'ascii'); b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(n * 2, 40);
  return b;
}
/** One frame at time t as raw RGB bytes. */
function frameAt(mp4: Buffer, t: number): Buffer {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'font-'));
  try {
    fs.writeFileSync(path.join(dir, 'v.mp4'), mp4);
    return execFileSync(FFMPEG_PATH, ['-loglevel', 'error', '-ss', String(t), '-i', 'v.mp4', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { cwd: dir });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

describe('FR-WS-02: brand fonts', () => {
  it('every listed font is bundled with its licence', () => {
    for (const f of BRAND_FONTS) {
      const font = brandFont(f.family)!;
      expect(font.data.subarray(0, 4).toString('hex')).toBe('00010000'); // TrueType
      expect(brandFont(f.family.toUpperCase())!.file).toBe(f.file); // case-insensitive
    }
    expect(brandFont('Comic Sans MS')).toBeNull();
    expect(fs.readdirSync(path.join(FONTS_DIR, 'licences')).length).toBe(BRAND_FONTS.length);
  });

  it('Motion pages get the font inlined before </head>, nothing to fetch', () => {
    const font = brandFont('Anton')!;
    const html = withBrandFont('<!doctype html><html><head><style>body{font-family:Arial}</style></head><body>Hi</body></html>', font);
    expect(html.indexOf('data-cf="brand-font"')).toBeLessThan(html.indexOf('</head>'));
    expect(html).toContain('src:url(data:font/ttf;base64,');
    expect(html).toContain('font-family:"Anton"');
    expect(html).not.toMatch(/https?:\/\//);
    expect(withBrandFont('<p>x</p>', null)).toBe('<p>x</p>');
  });

  describe('with the app', () => {
    let app: INestApplication;
    const prisma = new PrismaClient();
    beforeAll(async () => {
      const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
      app = mod.createNestApplication({ logger: false });
      configureHttp(app);
      await app.init();
    });
    afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

    it('captions are drawn in the bundled font (fontsdir), not a fallback', async () => {
      const render = app.get(RenderService);
      const W = 216, H = 384;
      const words = [{ w: 'BRAND', s: 0.1, e: 0.6 }, { w: 'FONTS', s: 0.6, e: 1.2 }, { w: 'WORK', s: 1.2, e: 1.8 }];
      const clip = await render.logoCard(png(2, 2, [0, 0, 0, 0]), { durationMs: 2000, width: W, height: H, fps: 30, background: '#202020' }, sig());
      const make = async (family: string | null) => {
        const font = brandFont(family);
        const ass = render.captionsAss({ words, width: W, height: H, durationMs: 2000, ...(font ? { font: font.family } : {}) });
        return (await render.assemble({ clips: [clip], voiceWav: silence(2000), captionsAss: ass, music: null, fonts: font ? [{ name: font.file, data: font.data }] : [], width: W, height: H, fps: 30 }, sig())).mp4;
      };
      const [plain, bebas, anton] = [await make(null), await make('Bebas Neue'), await make('Anton')];
      const [p, b, a] = [frameAt(plain, 1.5), frameAt(bebas, 1.5), frameAt(anton, 1.5)];
      expect(b.equals(p)).toBe(false); // Bebas Neue really used (a missing font would fall back to the default)
      expect(a.equals(b)).toBe(false); // and two brand fonts look different
    });

    it('the brand kit takes a bundled font only; the run uses it in captions and Motion; files are served publicly', async () => {
      const ws = (await prisma.workspace.create({ data: { name: 'Fonts' } })).id;
      const u = await prisma.user.create({ data: { email: `fonts-${Date.now()}@test.local`, name: 'Fonts', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
      await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
      const agent = request.agent(app.getHttpServer());
      const csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', '10.76.1.1').send({ email: u.email, password: PW })).body.csrfToken as string;
      const clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Font Co', defaultPlatforms: ['youtube'] })).body.id;
      expect((await agent.put(`${API}/clients/${clientId}/brand-kit`).set('X-CSRF-Token', csrf).send({ fonts: { heading: 'Comic Sans MS' } })).status).toBe(400);
      expect((await agent.put(`${API}/clients/${clientId}/brand-kit`).set('X-CSRF-Token', csrf).send({ fonts: { heading: 'DM Serif Display' } })).status).toBe(200);
      const projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'Serif story', targetSeconds: 15, videoMode: 'motion' })).body.id;
      const r = await agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes: ['script', 'story', 'voice', 'video', 'edit'], topic: 'Why serif fonts feel trustworthy', targetSeconds: 15 });
      expect(r.status).toBe(201);
      let status = '';
      for (const end = Date.now() + 300_000; Date.now() < end;) {
        status = (await agent.get(`${API}/runs/${r.body.runId}`)).body.status;
        if (['completed', 'failed', 'waiting'].includes(status)) break;
        await new Promise((res) => setTimeout(res, 250));
      }
      expect(status).toBe('completed');
      const media = app.get(MediaService);
      const edit = await prisma.workflowStep.findFirstOrThrow({ where: { runId: r.body.runId, node: 'edit' } });
      const out = (await prisma.stepOutput.findUniqueOrThrow({ where: { id: edit.outputId! } })).data as { captionsAssetId: string };
      const ass = (await media.getBuffer(out.captionsAssetId)).toString('utf8');
      expect(ass.split('\n').find((l) => l.startsWith('Style: Caption,'))!.split(',')[1]).toBe('DM Serif Display');
      const motion = await prisma.motionVersion.findFirstOrThrow({ where: { runId: r.body.runId }, orderBy: { sceneNo: 'asc' } });
      expect(motion.status).not.toBe('failed');
      const html = (await media.getBuffer(motion.htmlAssetId)).toString('utf8');
      expect(html).toContain('data-cf="brand-font"');
      expect(html).toContain('font-family:"DM Serif Display"');

      const anon = request(app.getHttpServer());
      const ttf = await anon.get(`${API}/brand-fonts/DMSerifDisplay-Regular.ttf`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
      expect(ttf.status).toBe(200);
      expect(ttf.headers['content-type']).toBe('font/ttf');
      expect((ttf.body as Buffer).subarray(0, 4).toString('hex')).toBe('00010000');
      expect((await anon.get(`${API}/brand-fonts/..%2Fpackage.json`)).status).toBe(404);
    });
  });
});
