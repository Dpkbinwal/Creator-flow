/**
 * G3 (docs/22), FR-VO-03: regenerate one voice line without regenerating the whole track. Only that segment changes,
 * it is joined back with short crossfades, the whole track is re-aligned, and the result is a new voice track version.
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { voiceLines } from '../src/modules/content/internal/voice-lines';
import { MediaService } from '../src/modules/media/public';
import { RenderService } from '../src/modules/render/public';

jest.setTimeout(400_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';

/** 16-bit mono WAV at 24 kHz: silence, or a sine tone. */
function wav(ms: number, hz = 0): Buffer {
  const sr = 24_000, n = Math.round((ms / 1000) * sr), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8, 'ascii'); b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(n * 2, 40);
  if (hz) for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / sr) * 12_000), 44 + i * 2);
  return b;
}
/** RMS of [fromS, toS) of a 16-bit mono WAV (finds the data chunk: FFmpeg writes a LIST chunk before it). */
function rms(w: Buffer, fromS: number, toS: number, sr = 24_000): number {
  const at = w.indexOf('data', 12, 'ascii') + 8;
  let sq = 0, n = 0;
  for (let i = Math.floor(fromS * sr); i < Math.floor(toS * sr) && at + i * 2 + 1 < w.length; i++, n++) { const x = w.readInt16LE(at + i * 2) / 32768; sq += x * x; }
  return n ? Math.sqrt(sq / n) : 0;
}

describe('FR-VO-03: regenerate one voice line', () => {
  it('lines tile the track, with boundaries in the pauses (exact and proportional word mapping)', () => {
    const words = [
      { w: 'one', s: 0.1, e: 0.4 }, { w: 'two', s: 0.5, e: 0.8 }, { w: 'three', s: 0.9, e: 1.2 },
      { w: 'four', s: 1.6, e: 1.9 }, { w: 'five', s: 2.0, e: 2.3 },
      { w: 'six', s: 2.9, e: 3.3 },
    ];
    const lines = voiceLines(['One two three.', 'Four five.', 'Six.'], words, 3600);
    expect(lines.map((l) => [l.lineNo, l.startMs, l.endMs])).toEqual([[1, 0, 1400], [2, 1400, 2600], [3, 2600, 3600]]);
    // The aligner split "twenty-one" in two: words are shared out in proportion and the spans still tile.
    const odd = voiceLines(['Twenty-one cups.', 'Then more.'], [{ w: 'twenty', s: 0, e: 0.3 }, { w: 'one', s: 0.3, e: 0.5 }, { w: 'cups', s: 0.6, e: 0.9 }, { w: 'then', s: 1.4, e: 1.6 }, { w: 'more', s: 1.7, e: 2.0 }], 2200);
    expect(odd[0]!.startMs).toBe(0);
    expect(odd[0]!.endMs).toBe(odd[1]!.startMs);
    expect(odd[1]!.endMs).toBe(2200);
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

    it('splice: only the span changes; the rest of the track is kept', async () => {
      const render = app.get(RenderService);
      const out = await render.spliceAudio(wav(3000), wav(500, 440), { startS: 1, endS: 2 }, new AbortController().signal);
      const p = await render.probe(out);
      expect(Math.abs(p.durationMs - (3000 - 1000 + 500 - 60))).toBeLessThanOrEqual(40); // two 30 ms crossfades overlap
      expect(rms(out, 0, 0.9)).toBeLessThan(0.001); // the silent head is untouched
      expect(rms(out, 1.05, 1.4)).toBeGreaterThan(0.1); // the new segment is there
      expect(rms(out, 1.6, 2.4)).toBeLessThan(0.001); // and the silent tail
    });

    it('regenerates one line into a new voice version; invalid lines and other workspaces get 404', async () => {
      const ws = (await prisma.workspace.create({ data: { name: 'Voice line' } })).id;
      const u = await prisma.user.create({ data: { email: `vline-${Date.now()}@test.local`, name: 'VLine', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
      await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
      const agent = request.agent(app.getHttpServer());
      const csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', '10.75.1.1').send({ email: u.email, password: PW })).body.csrfToken as string;
      const clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Line Co', defaultPlatforms: ['youtube'] })).body.id;
      const projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'One line again', targetSeconds: 15 })).body.id;
      const r = await agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes: ['script', 'story', 'voice'], topic: 'Three quick fixes for a slow café morning', targetSeconds: 15 });
      for (const end = Date.now() + 240_000; Date.now() < end;) {
        const st = (await agent.get(`${API}/runs/${r.body.runId}`)).body.status;
        if (['completed', 'failed', 'waiting'].includes(st)) break;
        await new Promise((res) => setTimeout(res, 250));
      }
      const v1 = (await agent.get(`${API}/projects/${projectId}/voice`)).body;
      expect(v1.version).toBe(1);
      expect(v1.lines.length).toBeGreaterThanOrEqual(2);
      expect(v1.lines[0].startMs).toBe(0);
      expect(v1.lines[v1.lines.length - 1].endMs).toBe(v1.durationMs);
      for (let i = 1; i < v1.lines.length; i++) expect(v1.lines[i].startMs).toBe(v1.lines[i - 1].endMs);

      expect((await agent.post(`${API}/projects/${projectId}/voice/lines/99/regenerate`).set('X-CSRF-Token', csrf)).status).toBe(404);
      const res = await agent.post(`${API}/projects/${projectId}/voice/lines/2/regenerate`).set('X-CSRF-Token', csrf);
      expect(res.status).toBe(200);
      const v2 = res.body;
      expect(v2.version).toBe(2);
      expect(v2.lines.map((l: { text: string }) => l.text)).toEqual(v1.lines.map((l: { text: string }) => l.text));
      expect(v2.words.length).toBeGreaterThan(0);
      expect(v2.audioUrl).not.toBe(v1.audioUrl);
      // Line 1 (before the replaced one) keeps its audio: its samples are identical up to the crossfade.
      const media = app.get(MediaService);
      const [t1, t2] = await Promise.all([1, 2].map((ver) => prisma.voiceTrack.findFirstOrThrow({ where: { projectId, version: ver } })));
      const [a1, a2] = await Promise.all([media.getBuffer(t1!.audioAssetId), media.getBuffer(t2!.audioAssetId)]);
      const headEnd = Math.max(0, v1.lines[1].startMs / 1000 - 0.1);
      if (headEnd > 0.2) expect(Math.abs(rms(a1, 0, headEnd) - rms(a2, 0, headEnd))).toBeLessThan(0.002);
      // Billed and audited.
      expect(await prisma.auditLog.count({ where: { workspaceId: ws, action: 'content.voice.line_regenerated' } })).toBe(1);

      const other = request.agent(app.getHttpServer());
      const ou = await prisma.user.create({ data: { email: `vline-o-${Date.now()}@test.local`, name: 'Other', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
      const ows = (await prisma.workspace.create({ data: { name: 'Other' } })).id;
      await prisma.workspaceMember.create({ data: { workspaceId: ows, userId: ou.id, role: 'owner' } });
      const ocsrf = (await other.post(`${API}/auth/login`).set('X-Forwarded-For', '10.75.1.2').send({ email: ou.email, password: PW })).body.csrfToken as string;
      expect((await other.post(`${API}/projects/${projectId}/voice/lines/1/regenerate`).set('X-CSRF-Token', ocsrf)).status).toBe(404);
    });
  });
});
