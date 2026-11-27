/**
 * FR-SCR-02 (docs/22 G1): script languages beyond English and Hindi. The local voice engine (Kokoro) speaks English
 * and Hindi only; for other languages the router skips it and the cloud voice (Gemini TTS) speaks, as the owner chose.
 * A local-only route waits with a clear reason instead of mispronouncing. Simulation mode (tests use instant voices).
 */
import type { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { Test } from '@nestjs/testing';
import { defaultVoice, estimateSpeechMs, languageDef, SCRIPT_LANGUAGES, voicesFor } from '@cf/shared';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/bootstrap';
import { hashPassword } from '../src/modules/auth/public';
import { AiGateway } from '../src/modules/ai-gateway/public';
import { kokoroVoice } from '../src/modules/ai-gateway/internal/engines/voice';
import { scriptPrompt } from '../src/modules/content/internal/prompts';

jest.setTimeout(180_000);

describe('FR-SCR-02: languages, voices and estimates (unit)', () => {
  it('nine languages; only English and Hindi are local; each has its own speaking rate', () => {
    expect(SCRIPT_LANGUAGES.map((l) => l.id)).toEqual(['en', 'hi', 'mr', 'es', 'fr', 'de', 'pt', 'it', 'id']);
    expect(SCRIPT_LANGUAGES.filter((l) => l.local).map((l) => l.id)).toEqual(['en', 'hi']);
    expect(languageDef('es')).toMatchObject({ label: 'Spanish', whisper: 'spanish' });
    expect(languageDef('xx').id).toBe('en'); // unknown → English, never a crash
    expect(estimateSpeechMs('uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece', 'es')).toBe(5000); // 13 / 2.6
  });

  it('voices: a non-local language offers the cloud voices (default female); local ones keep their own', () => {
    expect(voicesFor('es').map((v) => v.id)).toEqual(['cloud_f', 'cloud_m']);
    expect(voicesFor('hi').map((v) => v.id)).toEqual(expect.arrayContaining(['cloud_f', 'cloud_m', 'hf_alpha', 'hm_omega']));
    expect([defaultVoice('es'), defaultVoice('en'), defaultVoice('hi')]).toEqual(['cloud_f', 'af_heart', 'hf_alpha']);
  });

  it('a cloud voice spoken locally uses a Kokoro voice of the same gender (Hindi voices for Hindi)', () => {
    expect(kokoroVoice('cloud_m', 'es')).toBe('am_michael');
    expect(kokoroVoice('cloud_f', 'fr')).toBe('af_heart');
    expect(kokoroVoice('cloud_m', 'hi')).toBe('hm_omega');
    expect(kokoroVoice('bf_emma', 'en')).toBe('bf_emma');
  });

  it('the script prompt names the language and asks for every line in it', () => {
    const r = scriptPrompt.render({ topic: 'Café tips', angle: null, niche: null, targetMs: 30_000, language: 'es', tone: null, bannedWords: [], guidance: null, seed: 's' } as Parameters<typeof scriptPrompt.render>[0]);
    expect(r).toContain('Language: Spanish (write every narration and caption in this language)');
  });
});

describe('FR-SCR-02: routing a voice-over by language', () => {
  let app: INestApplication;
  const prisma = new PrismaClient();
  let agent: request.Agent;
  let csrf = '';
  let ws = '';
  let projectId = '';
  type CallResult = { providerId: string; simulated: boolean; data: { wav: Buffer; durationMs: number } };
  let gateway: { call: (...a: unknown[]) => Promise<CallResult> };
  const speak = (language: string, voice = 'cloud_f') => gateway.call(
    { workspaceId: ws, projectId, node: 'voice', attempt: 1, label: 'Voice generation' },
    'speech', { kind: 'speech', text: 'Hola, bienvenidos a nuestro café.', voice, speed: 1, language }, new AbortController().signal,
  );
  const put = (path: string, body: unknown) => agent.put(`/api/v1${path}`).set('X-CSRF-Token', csrf).send(body as object);

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
    gateway = app.get(AiGateway) as unknown as typeof gateway;
    ws = (await prisma.workspace.create({ data: { name: 'Languages' } })).id;
    const u = await prisma.user.create({ data: { email: `lang-${Date.now()}@test.local`, name: 'Lia', passwordHash: await hashPassword('correct horse battery staple'), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    agent = request.agent(app.getHttpServer());
    csrf = (await agent.post('/api/v1/auth/login').set('X-Forwarded-For', '10.77.9.1').send({ email: u.email, password: 'correct horse battery staple' })).body.csrfToken;
    const c = await agent.post('/api/v1/clients').set('X-CSRF-Token', csrf).send({ name: 'Café Sol', defaultPlatforms: ['youtube'] });
    const p = await agent.post('/api/v1/projects').set('X-CSRF-Token', csrf).send({ clientId: c.body.id, title: 'Café en español', language: 'es', targetSeconds: 15 });
    expect(p.status).toBe(201);
    projectId = p.body.id;
  });
  afterAll(async () => { await app?.close(); await prisma.$disconnect(); });

  it('Hybrid (Kokoro → Gemini TTS): Spanish skips Kokoro and is spoken by Gemini TTS; English stays on Kokoro', async () => {
    const es = await speak('es');
    expect(es).toMatchObject({ providerId: 'gemini-tts', simulated: true });
    expect(es.data.durationMs).toBeGreaterThan(0);
    expect((await speak('en', 'af_heart')).providerId).toBe('kokoro');
  });

  it('a local-only voice route waits for Spanish with a clear reason (never mispronounces)', async () => {
    expect((await put('/ai/routes', { routes: [{ capability: 'speech', mode: 'local', order: ['kokoro'] }] })).status).toBe(200);
    await expect(speak('es')).rejects.toMatchObject({ name: 'GateRequired', reason: 'no_provider', message: expect.stringMatching(/Kokoro-82M: does not speak Spanish/) });
    expect((await speak('hi', 'hf_alpha')).providerId).toBe('kokoro');
    expect((await put('/ai/routes', { preset: 'hybrid' })).status).toBe(200);
  });

  it('a Spanish run: script, storyboard and a voice track in Spanish via the cloud voice', async () => {
    const r = await agent.post(`/api/v1/projects/${projectId}/runs`).set('X-CSRF-Token', csrf).send({ templateKey: 'custom', nodes: ['script', 'story', 'voice'], topic: 'Tres trucos para un café perfecto', targetSeconds: 15 });
    expect(r.status).toBe(201);
    let run: { status: string } | undefined;
    for (const end = Date.now() + 150_000; Date.now() < end;) {
      run = (await agent.get(`/api/v1/runs/${r.body.runId}`)).body;
      if (run && ['completed', 'failed', 'waiting'].includes(run.status)) break;
      await new Promise((res) => setTimeout(res, 150));
    }
    expect(run?.status).toBe('completed');
    const script = await prisma.script.findFirstOrThrow({ where: { projectId }, orderBy: { version: 'desc' } });
    expect(script.language).toBe('es');
    const track = await prisma.voiceTrack.findFirstOrThrow({ where: { projectId }, orderBy: { version: 'desc' } });
    expect(track).toMatchObject({ language: 'es', voice: 'cloud_f', providerId: 'gemini-tts' });
  });

  it('the content API accepts every script language and refuses unknown ones', async () => {
    expect((await agent.get(`/api/v1/projects/${projectId}/scripts?language=es`)).status).toBe(200);
    expect((await agent.get(`/api/v1/projects/${projectId}/scripts?language=zz`)).status).toBe(400);
  });
});
