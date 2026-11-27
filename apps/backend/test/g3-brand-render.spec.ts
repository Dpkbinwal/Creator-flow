/**
 * G3 (docs/22), FR-WS-02 brand in the render: captions light each spoken word in the client's brand colour, keep a
 * readable text colour and drop a highlight that would not stand out against the outline. End to end: a run's final
 * captions carry the brand kit's colour.
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { MediaService } from '../src/modules/media/public';
import { captionsAss, contrast, luminance } from '../src/modules/render/internal/captions';

jest.setTimeout(300_000);
const PW = 'correct horse battery staple';
const API = '/api/v1';
const words = [{ w: 'Brand', s: 0, e: 0.4 }, { w: 'colours', s: 0.4, e: 0.9 }, { w: 'everywhere', s: 0.9, e: 1.5 }];
const style = (ass: string) => ass.split('\n').find((l) => l.startsWith('Style: Caption,'))!.split(',');

describe('FR-WS-02: brand colours in captions', () => {
  it('contrast follows WCAG', () => {
    expect(luminance('#FFFFFF')).toBeCloseTo(1, 5);
    expect(luminance('#000')).toBeCloseTo(0, 5);
    expect(luminance('not a colour')).toBeNull();
    expect(contrast('#FFFFFF', '#000000')).toBeCloseTo(21, 1);
    expect(contrast('#777777', '#777777')).toBeCloseTo(1, 5);
  });

  it('spoken words fill with the brand colour; unspoken ones show solid text colour', () => {
    const s = style(captionsAss({ words, width: 1080, height: 1920, primary: '#FFFFFF', outline: '#000000', highlight: '#FF5500' }));
    expect(s[3]).toBe('&H000055FF'); // PrimaryColour (spoken): the brand orange, as &HAABBGGRR
    expect(s[4]).toBe('&H00FFFFFF'); // SecondaryColour (not yet spoken): opaque white
    expect(s[5]).toBe('&H00000000'); // outline black
  });

  it('a brand colour too dark for the black outline is ignored (the old translucent → solid fill stays)', () => {
    const s = style(captionsAss({ words, width: 1080, height: 1920, primary: '#FFFFFF', outline: '#000000', highlight: '#1A1A40' }));
    expect(s[3]).toBe('&H00FFFFFF');
    expect(s[4]).toBe('&H70FFFFFF');
    const none = style(captionsAss({ words, width: 1080, height: 1920 }));
    expect(none[3]).toBe('&H00FFFFFF');
    expect(none[4]).toBe('&H70FFFFFF');
  });

  describe('end to end', () => {
    let app: INestApplication;
    const prisma = new PrismaClient();
    afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

    it("the run's captions use the client's brand kit", async () => {
      const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
      app = mod.createNestApplication({ logger: false });
      configureHttp(app);
      await app.init();
      const ws = (await prisma.workspace.create({ data: { name: 'Brand render' } })).id;
      const u = await prisma.user.create({ data: { email: `brand-${Date.now()}@test.local`, name: 'Brand', passwordHash: await hashPassword(PW), emailVerifiedAt: new Date() } });
      await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
      const agent = request.agent(app.getHttpServer());
      const csrf = (await agent.post(`${API}/auth/login`).set('X-Forwarded-For', '10.70.1.1').send({ email: u.email, password: PW })).body.csrfToken as string;
      const clientId = (await agent.post(`${API}/clients`).set('X-CSRF-Token', csrf).send({ name: 'Orange Co', defaultPlatforms: ['youtube'] })).body.id;
      expect((await agent.put(`${API}/clients/${clientId}/brand-kit`).set('X-CSRF-Token', csrf).send({ colors: { primary: '#FF5500' } })).status).toBe(200);
      const projectId = (await agent.post(`${API}/projects`).set('X-CSRF-Token', csrf).send({ clientId, title: 'Brand captions', targetSeconds: 15 })).body.id;
      const r = await agent.post(`${API}/projects/${projectId}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes: ['script', 'story', 'voice', 'image', 'video', 'edit'], topic: 'Three ways a café saves an hour a day', targetSeconds: 15 });
      expect(r.status).toBe(201);
      let status = '';
      for (const end = Date.now() + 240_000; Date.now() < end;) {
        status = (await agent.get(`${API}/runs/${r.body.runId}`)).body.status;
        if (['completed', 'failed', 'waiting'].includes(status)) break;
        await new Promise((res) => setTimeout(res, 250));
      }
      expect(status).toBe('completed');
      const edit = await prisma.workflowStep.findFirstOrThrow({ where: { runId: r.body.runId, node: 'edit' } });
      const out = (await prisma.stepOutput.findUniqueOrThrow({ where: { id: edit.outputId! } })).data as { captionsAssetId: string };
      const ass = (await app.get(MediaService).getBuffer(out.captionsAssetId)).toString('utf8');
      expect(style(ass)[3]).toBe('&H000055FF');
    });
  });
});
