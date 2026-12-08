/**
 * docs/29 §7 V5: the ComfyUI adapter against a local fake ComfyUI server (no GPU, no network).
 *  - Named inputs fill the template's nodes (prompt, seed, size rounded to 16); unknown slots are refused.
 *  - The client checks the server has the template's models, uploads a reference when the template takes one, queues
 *    the prompt, polls /history and downloads the output from /view. Errors and missing models are clear.
 *  - With COMFYUI_URL set, the gateway routes an image call to ComfyUI as a real (not simulated) result, and the
 *    provider is available even on a machine without a GPU (the ComfyUI box has it).
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { AppModule } from '../src/app.module';
import { AiGatewayService } from '../src/modules/ai-gateway/internal/gateway.service';
import { ComfyClient, fillWorkflow, FLUX_SCHNELL_V1, type ComfyWorkflow } from '../src/modules/ai-gateway/internal/comfyui';
import { config } from '../src/platform/config';

jest.setTimeout(120_000);
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f3cf6b0000000049454e44ae426082', 'hex');
const sig = () => new AbortController().signal;

interface Fake { server: Server; url: string; prompts: Record<string, unknown>[]; uploads: number; models: string[]; fail: boolean; polls: number }
async function fakeComfy(): Promise<Fake> {
  const f: Fake = { server: null as never, url: '', prompts: [], uploads: 0, models: ['flux1-schnell-fp8.safetensors'], fail: false, polls: 0 };
  f.server = createServer((req, res) => {
    const json = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      if (url.pathname === '/system_stats') return json(200, { system: { comfyui_version: '0.3.60' }, devices: [{ name: 'fake GPU' }] });
      if (url.pathname === '/models/checkpoints') return json(200, f.models);
      if (url.pathname === '/upload/image') { f.uploads++; return json(200, { name: 'ref.png', subfolder: '', type: 'input' }); }
      if (url.pathname === '/prompt') { f.prompts.push(JSON.parse(Buffer.concat(chunks).toString()).prompt); return json(200, { prompt_id: `p${f.prompts.length}`, number: 1 }); }
      if (url.pathname.startsWith('/history/')) {
        const id = url.pathname.split('/')[2];
        f.polls++;
        if (f.polls % 2 === 1) return json(200, {}); // still running on the first look
        if (f.fail) return json(200, { [id]: { status: { status_str: 'error', completed: false, messages: [['execution_error', { exception_message: 'CUDA out of memory' }]] }, outputs: {} } });
        return json(200, { [id]: { status: { status_str: 'success', completed: true }, outputs: { '9': { images: [{ filename: 'creatorflow_00001_.png', subfolder: '', type: 'output' }] } } } });
      }
      if (url.pathname === '/view') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG); }
      json(404, { error: 'not found' });
    });
  });
  await new Promise<void>((r) => f.server.listen(0, '127.0.0.1', r));
  f.url = `http://127.0.0.1:${(f.server.address() as AddressInfo).port}`;
  return f;
}

it('fills named inputs and refuses a template slot that does not exist', () => {
  const g = fillWorkflow(FLUX_SCHNELL_V1, { prompt: 'a red fox', seed: 42, width: 1080, height: 1925 });
  expect(g['6'].inputs.text).toBe('a red fox');
  expect(g['3'].inputs.seed).toBe(42);
  expect([g['5'].inputs.width, g['5'].inputs.height]).toEqual([1088, 1920]);
  expect(FLUX_SCHNELL_V1.graph['6'].inputs.text).toBe(''); // the template itself is untouched
  const broken: ComfyWorkflow = { ...FLUX_SCHNELL_V1, inputs: { ...FLUX_SCHNELL_V1.inputs, prompt: { node: '99', field: 'text' } } };
  expect(() => fillWorkflow(broken, { prompt: 'x', seed: 1, width: 512, height: 512 })).toThrow(/no input 99.text/);
});

it('runs a template end to end: model check, prompt, history polling, view; uploads a reference when the template takes one', async () => {
  const f = await fakeComfy();
  try {
    const client = new ComfyClient(f.url);
    const out = await client.image(FLUX_SCHNELL_V1, { prompt: 'a lighthouse at dusk', width: 1080, height: 1920, seed: 'scene-1' }, sig());
    expect(out.data.equals(PNG)).toBe(true);
    expect(out.workflow).toBe('flux-schnell@1');
    expect(f.prompts).toHaveLength(1);
    const sent = f.prompts[0] as Record<string, { inputs: Record<string, unknown> }>;
    expect(sent['6'].inputs.text).toMatch(/^a lighthouse at dusk\. No text/);
    expect(f.uploads).toBe(0); // FLUX schnell has no reference input

    // Same seed string → same integer seed (a retry asks for the same picture).
    await client.image(FLUX_SCHNELL_V1, { prompt: 'a lighthouse at dusk', width: 1080, height: 1920, seed: 'scene-1' }, sig());
    expect((f.prompts[1] as typeof sent)['3'].inputs.seed).toBe(sent['3'].inputs.seed);

    // A template with a reference input gets the uploaded file name.
    const withRef: ComfyWorkflow = {
      ...FLUX_SCHNELL_V1, id: 'flux-ref@1',
      inputs: { ...FLUX_SCHNELL_V1.inputs, reference: { node: '10', field: 'image' } },
      graph: { ...FLUX_SCHNELL_V1.graph, '10': { class_type: 'LoadImage', inputs: { image: '' } } },
    };
    await new ComfyClient(f.url).image(withRef, { prompt: 'p', width: 512, height: 512, seed: 's', reference: PNG }, sig());
    expect(f.uploads).toBe(1);
    expect((f.prompts[2] as typeof sent)['10'].inputs.image).toBe('ref.png');

    // An execution error is a clear bad-output error.
    f.fail = true;
    await expect(client.image(FLUX_SCHNELL_V1, { prompt: 'p', width: 512, height: 512, seed: 's' }, sig())).rejects.toThrow(/CUDA out of memory/);
    f.fail = false;

    // A server without the template's model is refused before anything is queued.
    f.models = [];
    const queued = f.prompts.length;
    await expect(new ComfyClient(f.url).image(FLUX_SCHNELL_V1, { prompt: 'p', width: 512, height: 512, seed: 's' }, sig())).rejects.toThrow(/missing checkpoints\/flux1-schnell-fp8/);
    expect(f.prompts.length).toBe(queued);
  } finally {
    f.server.close();
  }
});

describe('through the gateway', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let f: Fake;
  beforeAll(async () => {
    f = await fakeComfy();
    (config as { COMFYUI_URL?: string }).COMFYUI_URL = f.url;
    prisma = new PrismaClient();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false });
    await app.init();
  });
  afterAll(async () => {
    (config as { COMFYUI_URL?: string }).COMFYUI_URL = undefined;
    f.server.close();
    await app?.close();
    await prisma?.$disconnect();
  });

  it('routes an image to ComfyUI as a real result, without a GPU on this machine', async () => {
    const ws = await prisma.workspace.create({ data: { name: 'Comfy' } });
    const client = await prisma.client.create({ data: { workspaceId: ws.id, name: 'C' } });
    const project = await prisma.project.create({ data: { workspaceId: ws.id, clientId: client.id, title: 'P', platforms: ['youtube'] } });
    await prisma.aiRoute.create({ data: { workspaceId: ws.id, capability: 'image', mode: 'local', providerIds: ['comfyui-flux'] } });
    const gw = app.get(AiGatewayService);
    const listed = (await gw.providers(ws.id)).find((p) => p.id === 'comfyui-flux');
    expect(listed?.health.status).toBe('up');
    const before = f.prompts.length;
    const r = await gw.call<Buffer>(
      { workspaceId: ws.id, projectId: project.id, node: 'image', sceneNo: 1, attempt: 1 },
      'image',
      { kind: 'image', prompt: 'a calm sea', caption: 'Sea', palette: { bg: '#000000', fg: '#ffffff', accent: '#ff0000' }, sceneNo: 1, seed: 'gw-1', width: 1080, height: 1920 },
      sig(),
    );
    expect(f.prompts.length).toBe(before + 1);
    expect((r as unknown as { providerId: string }).providerId).toBe('comfyui-flux');
    expect((r as unknown as { simulated: boolean }).simulated).toBe(false);
    expect(Buffer.from((r as unknown as { data: Buffer }).data).equals(PNG)).toBe(true);
  });
});
