/**
 * G3 (docs/22), FR-REN-02 music library and swap: four generated beds (calm, upbeat, cinematic, lo-fi) plus "none".
 * The brand kit's music style picks the default; a video can swap its own track (versioned PATCH); the next render
 * uses it and records which track it used.
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { musicTrackFor } from '@cf/shared';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { musicBed, parseWavHeader, type BedStyle } from '../src/modules/render/internal/audio';

jest.setTimeout(400_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';

const peakAndRms = (wav: Buffer) => {
  let peak = 0, sq = 0;
  const n = (wav.length - 44) / 2;
  for (let i = 0; i < n; i++) { const x = wav.readInt16LE(44 + i * 2) / 32768; peak = Math.max(peak, Math.abs(x)); sq += x * x; }
  return { peak, rms: Math.sqrt(sq / n) };
};

describe('FR-REN-02: music library', () => {
  it('maps the brand kit music style to a track', () => {
    expect(musicTrackFor(null)).toBe('calm');
    expect(musicTrackFor('Upbeat lo-fi')).toBe('lofi'); // lo-fi wins: it names the genre
    expect(musicTrackFor('Energetic pop')).toBe('upbeat');
    expect(musicTrackFor('Epic, cinematic')).toBe('cinematic');
    expect(musicTrackFor('No music please')).toBe('none');
    expect(musicTrackFor('something gentle')).toBe('calm');
  });

  it('every style is a deterministic, audible, non-clipping WAV of the asked length, and they differ', async () => {
    const styles: BedStyle[] = ['calm', 'upbeat', 'cinematic', 'lofi'];
    const beds = await Promise.all(styles.map((s) => musicBed(s, 6)));
    for (const [k, b] of beds.entries()) {
      expect(parseWavHeader(b)!.durationMs).toBeCloseTo(6000, -1);
      const { peak, rms } = peakAndRms(b);
      expect(peak).toBeLessThan(0.99); // no clipping
      expect(rms).toBeGreaterThan(0.01); // audible
      expect((await musicBed(styles[k]!, 6)).equals(b)).toBe(true); // deterministic
    }
    for (let a = 0; a < beds.length; a++) for (let b = a + 1; b < beds.length; b++) expect(beds[a]!.equals(beds[b]!)).toBe(false);
  });

  describe('end to end', () => {
    let app: INestApplication;
    const prisma = new PrismaClient();
    afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

    it('the brand style is the default, a video can swap it, and "none" renders voice only', async () => {
      const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
      app = mod.createNestApplication({ logger: false });
      configureHttp(app);
      await app.init();
      const ws = (await prisma.workspace.create({ data: { name: 'Music' } })).id;
      const u = await prisma.user.create({ data: { email: `music-${Date.now()}@test.local`, name: 'Music', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
      await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
      const agent = request.agent(app.getHttpServer());
      const csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', '10.72.1.1').send({ email: u.email, password: PW })).body.csrfToken as string;
      const clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Music Co', defaultPlatforms: ['youtube'] })).body.id;
      await agent.put(`${API}/clients/${clientId}/brand-kit`).set('X-CSRF-Token', csrf).send({ musicStyle: 'Cinematic and moody' });
      const projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'Music swap', targetSeconds: 15 })).body.id;

      type Out = { music: string; mediaVersionId: string };
      const editOut = async (runId: string) => {
        const edit = await prisma.workflowStep.findFirstOrThrow({ where: { runId, node: 'edit' } });
        return edit.outputId ? (await prisma.stepOutput.findUniqueOrThrow({ where: { id: edit.outputId } })).data as Out : null;
      };
      const settle = async (runId: string, done: () => Promise<boolean>) => {
        for (const end = Date.now() + 240_000; Date.now() < end;) {
          const status = (await agent.get(`${API}/runs/${runId}`)).body.status;
          if (status === 'failed') throw new Error('run failed');
          if (status === 'completed' && await done()) return;
          await new Promise((res) => setTimeout(res, 250));
        }
        throw new Error('timeout');
      };
      let runId = '';
      const render = async () => {
        const r = await agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit', 'qc'], topic: 'A café owner tries three new playlists', targetSeconds: 15 });
        expect(r.status).toBe(201);
        runId = r.body.runId;
        await settle(runId, async () => !!(await editOut(runId)));
        return { runId, out: (await editOut(runId))! };
      };
      /** Re-render (FR-REN-03): regenerate Edit on the same run, wait for a new version and its QC. */
      const rerender = async () => {
        const before = (await editOut(runId))!.mediaVersionId;
        expect((await agent.post(`${API}/runs/${runId}/steps/edit/commands`).set('X-CSRF-Token', csrf).send({ command: 'regenerate' })).status).toBe(201);
        await settle(runId, async () => {
          const o = await editOut(runId);
          return !!o && o.mediaVersionId !== before && (await prisma.qcReport.count({ where: { mediaVersionId: o.mediaVersionId } })) === 1;
        });
        return { out: (await editOut(runId))! };
      };

      // 1. No video choice: the brand kit's "Cinematic and moody".
      const first = await render();
      expect(first.out.music).toBe('cinematic');
      const videoId = (await prisma.workflowRun.findUniqueOrThrow({ where: { id: first.runId } })).videoId!;

      // 2. Swap on the video (versioned); invalid values are refused.
      const v = (await agent.get(`${API}/videos/${videoId}`)).body;
      expect(v.music).toBeNull();
      expect((await agent.patch(`${API}/videos/${videoId}`).set('X-CSRF-Token', csrf).set('If-Match', `"v${v.version}"`).send({ music: 'polka' })).status).toBe(400);
      const sw = await agent.patch(`${API}/videos/${videoId}`).set('X-CSRF-Token', csrf).set('If-Match', `"v${v.version}"`).send({ music: 'upbeat' });
      expect(sw.status).toBe(200);
      expect(sw.body.music).toBe('upbeat');
      const second = await rerender();
      expect(second.out.music).toBe('upbeat');

      // 3. "none": voice only; the render still passes QC's loudness (the voice carries it).
      const v2 = (await agent.get(`${API}/videos/${videoId}`)).body;
      expect((await agent.patch(`${API}/videos/${videoId}`).set('X-CSRF-Token', csrf).set('If-Match', `"v${v2.version}"`).send({ music: 'none' })).status).toBe(200);
      const third = await rerender();
      expect(third.out.music).toBe('none');
      const qc = await prisma.qcReport.findUniqueOrThrow({ where: { mediaVersionId: third.out.mediaVersionId } });
      expect((qc.checks as { id: string; result: string }[]).find((c) => c.id === 'loudness')!.result).toBe('pass');

      // 4. Back to the brand default.
      const v3 = (await agent.get(`${API}/videos/${videoId}`)).body;
      expect((await agent.patch(`${API}/videos/${videoId}`).set('X-CSRF-Token', csrf).set('If-Match', `"v${v3.version}"`).send({ music: null })).body.music).toBeNull();
    });
  });
});
