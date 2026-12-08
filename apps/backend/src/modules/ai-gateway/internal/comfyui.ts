// docs/29 §7 V5: ComfyUI adapter. A local (or own-GPU-box) image engine behind the gateway.
//
// - Workflows are versioned templates with NAMED inputs: each input names the node and field it fills, so a workflow
//   exported from the ComfyUI editor can be updated without touching code, and every image records which template
//   version made it. A template lists the model files it needs; a server without them is refused up front with a
//   clear message instead of failing deep inside a run.
// - Flow: POST /prompt → poll GET /history/<id> (the source of truth; WebSocket progress is only for a live UI) → GET
//   /view for the output file. A character reference is uploaded first (POST /upload/image) and fed to the template's
//   `reference` input; templates without one use the prompt alone.
// - ComfyUI is GPL-3.0: we only talk to it over HTTP and never ship it, which is fine. Custom nodes and model weights
//   have their own licences: only templates whose models allow commercial use are listed here (FLUX.1-schnell:
//   Apache 2.0). Pin the ComfyUI image digest, custom-node commits and model hashes in the GPU box's deployment.
import { randomUUID } from 'crypto';
import { BadOutputError, PermanentError, TransientError } from '@cf/shared';
import { intSeed } from './cloudflare';
import { vendorJson, vendorRequest } from './http';

const VENDOR = 'ComfyUI';
const POLL_MS = 750;

type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
interface InputSlot { node: string; field: string }

export interface ComfyWorkflow {
  /** name@version, recorded on every output. */
  id: string;
  providerId: string;
  /** Model files the server must have: folder (as in /models/<folder>) and file name. */
  requires: { folder: string; file: string }[];
  inputs: { prompt: InputSlot; seed: InputSlot; width: InputSlot; height: InputSlot; reference?: InputSlot };
  /** The node whose `images` output is the result. */
  output: string;
  graph: Graph;
}

/** FLUX.1-schnell text-to-image, 4 steps (Apache 2.0 weights). Sizes are rounded to multiples of 16. */
export const FLUX_SCHNELL_V1: ComfyWorkflow = {
  id: 'flux-schnell@1',
  providerId: 'comfyui-flux',
  requires: [{ folder: 'checkpoints', file: 'flux1-schnell-fp8.safetensors' }],
  inputs: { prompt: { node: '6', field: 'text' }, seed: { node: '3', field: 'seed' }, width: { node: '5', field: 'width' }, height: { node: '5', field: 'height' } },
  output: '9',
  graph: {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'flux1-schnell-fp8.safetensors' } },
    '5': { class_type: 'EmptySD3LatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['4', 1] } },
    '3': { class_type: 'KSampler', inputs: { seed: 0, steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'creatorflow', images: ['8', 0] } },
  },
};

export const COMFY_WORKFLOWS: Record<string, ComfyWorkflow> = { 'comfyui-flux': FLUX_SCHNELL_V1 };

/** The template's graph with its named inputs filled. Unknown slots are a template bug, refused loudly. */
export function fillWorkflow(w: ComfyWorkflow, v: { prompt: string; seed: number; width: number; height: number; reference?: string }): Graph {
  const graph = JSON.parse(JSON.stringify(w.graph)) as Graph;
  const set = (slot: InputSlot, value: unknown) => {
    const node = graph[slot.node];
    if (!node || !(slot.field in node.inputs)) throw PermanentError(`ComfyUI template ${w.id}: no input ${slot.node}.${slot.field}`);
    node.inputs[slot.field] = value;
  };
  const r16 = (n: number) => Math.max(256, Math.min(2048, Math.round(n / 16) * 16));
  set(w.inputs.prompt, v.prompt);
  set(w.inputs.seed, v.seed);
  set(w.inputs.width, r16(v.width));
  set(w.inputs.height, r16(v.height));
  if (w.inputs.reference && v.reference) set(w.inputs.reference, v.reference);
  return graph;
}

interface HistoryEntry {
  status?: { status_str?: string; completed?: boolean; messages?: [string, { exception_message?: string }][] };
  outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[] }>;
}

export class ComfyClient {
  private checked: Promise<void> | null = null;
  constructor(private readonly base: string) {}

  private url(p: string) {
    return `${this.base.replace(/\/+$/, '')}${p}`;
  }

  /** The server is up and has every model the template needs (cached once it passes). */
  ensureReady(w: ComfyWorkflow, signal: AbortSignal): Promise<void> {
    this.checked ??= (async () => {
      await vendorJson(VENDOR, this.url('/system_stats'), { method: 'GET' }, signal);
      for (const folder of new Set(w.requires.map((r) => r.folder))) {
        const have = await vendorJson<string[]>(VENDOR, this.url(`/models/${folder}`), { method: 'GET' }, signal);
        const missing = w.requires.filter((r) => r.folder === folder && !have.includes(r.file));
        if (missing.length) throw PermanentError(`ComfyUI is missing ${missing.map((m) => `${m.folder}/${m.file}`).join(', ')} for ${w.id}.`);
      }
    })().catch((e) => { this.checked = null; throw e; });
    return this.checked;
  }

  async uploadReference(png: Buffer, signal: AbortSignal): Promise<string> {
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(png)], { type: 'image/png' }), `cf-ref-${randomUUID()}.png`);
    form.append('overwrite', 'true');
    const r = await vendorJson<{ name: string; subfolder?: string }>(VENDOR, this.url('/upload/image'), { method: 'POST', body: form }, signal);
    return r.subfolder ? `${r.subfolder}/${r.name}` : r.name;
  }

  /** Runs a filled graph and returns the first output image's bytes. */
  async run(graph: Graph, outputNode: string, signal: AbortSignal, timeoutMs = 300_000): Promise<Buffer> {
    const queued = await vendorJson<{ prompt_id?: string; error?: unknown; node_errors?: Record<string, unknown> }>(
      VENDOR, this.url('/prompt'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: `creatorflow-${randomUUID()}` }) }, signal,
    );
    if (!queued.prompt_id) throw PermanentError(`ComfyUI refused the workflow: ${JSON.stringify(queued.error ?? queued.node_errors ?? {}).slice(0, 300)}`);
    const id = queued.prompt_id;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (signal.aborted) {
        await vendorRequest(VENDOR, this.url('/interrupt'), { method: 'POST' }, new AbortController().signal).catch(() => undefined);
        throw signal.reason instanceof Error ? signal.reason : new Error('aborted');
      }
      const h = (await vendorJson<Record<string, HistoryEntry>>(VENDOR, this.url(`/history/${id}`), { method: 'GET' }, signal))[id];
      if (h?.status?.status_str === 'error') {
        const msg = h.status.messages?.find((m) => m[0] === 'execution_error')?.[1]?.exception_message ?? 'execution error';
        throw BadOutputError(`ComfyUI failed: ${String(msg).slice(0, 300)}`);
      }
      const img = h?.status?.completed ? h.outputs?.[outputNode]?.images?.[0] : undefined;
      if (img) {
        const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder ?? '', type: img.type ?? 'output' });
        const res = await vendorRequest(VENDOR, this.url(`/view?${q}`), { method: 'GET' }, signal);
        return Buffer.from(await res.arrayBuffer());
      }
      if (h?.status?.completed) throw BadOutputError('ComfyUI finished without an image.');
      if (Date.now() > deadline) throw TransientError(`ComfyUI did not finish within ${Math.round(timeoutMs / 1000)} s`);
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }

  /** One image for a scene through a template. */
  async image(w: ComfyWorkflow, input: { prompt: string; width: number; height: number; seed: string; reference?: Buffer }, signal: AbortSignal) {
    await this.ensureReady(w, signal);
    const reference = w.inputs.reference && input.reference ? await this.uploadReference(input.reference, signal) : undefined;
    const graph = fillWorkflow(w, { prompt: `${input.prompt}. No text or lettering.`, seed: intSeed(input.seed), width: input.width, height: input.height, reference });
    const bytes = await this.run(graph, w.output, signal);
    const png = bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47;
    const jpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8;
    if (!png && !jpeg) throw BadOutputError('ComfyUI returned a file that is neither PNG nor JPEG.');
    return { data: bytes, units: { images: 1 }, workflow: w.id };
  }
}
