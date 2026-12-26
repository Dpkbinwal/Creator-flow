// Live adapters for fal.ai (docs/34 §3): style keyframes (FLUX, FLUX Kontext) and image-to-video (Kling, Veo, Wan,
// Hailuo, Seedance). One adapter shape, many models: each catalog entry names its fal endpoint in `model`.
//
// fal's queue API: POST {queue}/{endpoint} → { request_id, status_url, response_url, cancel_url }; poll status_url
// until COMPLETED; GET response_url for the result ({ video: { url } } or { images: [{ url }] }). A stopped run cancels
// the request (PUT cancel_url) so it stops costing money. Auth header: `Authorization: Key <key>`.
//
// Models differ in the clip lengths they accept: we ask for the shortest allowed length that covers the scene (or the
// longest one), and RenderService.conformClip fits the clip to the scene. Billing uses the length fal makes (units).
import { BadOutputError, providerDef, TransientError } from '@cf/shared';
import { config } from '../../../platform/config';
import type { ImageInput, LiveAdapter, VideoInput } from './adapters';
import { vendorFetch, vendorJson, vendorRequest } from './http';

const VENDOR = 'fal.ai';
const MAX_CLIP_BYTES = 200 * 1024 * 1024;
const MAX_IMAGE_BYTES = 40 * 1024 * 1024;

interface QueueSubmit { request_id: string; status_url?: string; response_url?: string; cancel_url?: string }
interface QueueStatus { status: 'IN_QUEUE' | 'IN_PROGRESS' | 'COMPLETED' | string; error?: string | null }

/** How one video endpoint wants its inputs. Durations are what the model accepts, in seconds. */
interface VideoSpec {
  durations: number[];
  /** How the duration is written: 5 · "5" · "5s". */
  durationAs: 'number' | 'string' | 'seconds';
  negative: boolean;
  /** Models that can make sound get it switched off (the edit step owns the audio). */
  audioParam?: string;
}
const VIDEO_SPECS: Record<string, VideoSpec> = {
  'fal-veo-lite': { durations: [4, 6, 8], durationAs: 'seconds', negative: true, audioParam: 'generate_audio' },
  'fal-veo-fast': { durations: [4, 6, 8], durationAs: 'seconds', negative: true, audioParam: 'generate_audio' },
  'fal-veo': { durations: [4, 6, 8], durationAs: 'seconds', negative: true, audioParam: 'generate_audio' },
  'fal-kling-std': { durations: [5, 10], durationAs: 'string', negative: true },
  'fal-kling-pro': { durations: [5, 10], durationAs: 'string', negative: true },
  'fal-hailuo': { durations: [6, 10], durationAs: 'string', negative: false },
  'fal-wan': { durations: [5, 10], durationAs: 'string', negative: true },
  'fal-seedance': { durations: [5, 10], durationAs: 'string', negative: false },
};

/** The clip length to ask for: the shortest allowed one that covers the scene, else the longest. */
export function pickDuration(allowed: number[], sceneMs: number): number {
  const s = [...allowed].sort((a, b) => a - b);
  return s.find((d) => d * 1000 >= sceneMs) ?? s[s.length - 1];
}

const auth = (key: string) => ({ authorization: `Key ${key}` });
const mimeOf = (b: Buffer) => (b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : 'image/png');
const dataUri = (b: Buffer) => `data:${mimeOf(b)};base64,${b.toString('base64')}`;

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });
}

/** Tests shorten the poll interval. */
let pollMs = 3_000;
export function setFalPollForTests(ms: number) { pollMs = ms; }

/** Submit to the queue, wait for the result, return its JSON. Cancels on stop. */
async function runQueued<T>(endpoint: string, input: Record<string, unknown>, key: string, signal: AbortSignal): Promise<T> {
  const base = config.FAL_QUEUE_URL.replace(/\/$/, '');
  const sub = await vendorJson<QueueSubmit>(VENDOR, `${base}/${endpoint}`, {
    method: 'POST', headers: { ...auth(key), 'content-type': 'application/json' }, body: JSON.stringify(input),
  }, signal);
  if (!sub.request_id) throw TransientError('fal.ai did not return a request id.');
  // fal's status/result URLs live under the model's app path (without sub-paths); use theirs when given.
  const app = endpoint.split('/').slice(0, 2).join('/');
  const statusUrl = sub.status_url ?? `${base}/${app}/requests/${sub.request_id}/status`;
  const responseUrl = sub.response_url ?? `${base}/${app}/requests/${sub.request_id}`;
  const cancelUrl = sub.cancel_url ?? `${base}/${app}/requests/${sub.request_id}/cancel`;
  try {
    for (;;) {
      const st = await vendorJson<QueueStatus>(VENDOR, statusUrl, { method: 'GET', headers: auth(key) }, signal);
      if (st.status === 'COMPLETED') break;
      if (st.status !== 'IN_QUEUE' && st.status !== 'IN_PROGRESS') throw TransientError(`fal.ai request ended as ${st.status}${st.error ? `: ${st.error.slice(0, 200)}` : ''}.`);
      await sleep(pollMs, signal);
    }
  } catch (e) {
    // Stopped run (or polling failed for good): cancel so the GPU stops billing. Best effort.
    await vendorRequest(VENDOR, cancelUrl, { method: 'PUT', headers: auth(key) }, AbortSignal.timeout(10_000)).catch(() => {});
    throw e;
  }
  const res = await vendorFetch(responseUrl, { method: 'GET', headers: auth(key), signal }).catch((e) => {
    if (signal.aborted) throw signal.reason ?? e;
    throw TransientError('Could not reach fal.ai for the result.');
  });
  const body = (await res.json().catch(() => null)) as (T & { detail?: unknown }) | null;
  if (!res.ok) {
    const why = JSON.stringify(body?.detail ?? body ?? '').slice(0, 200);
    // 422 with a content-policy reason: another provider may accept it. Other 4xx/5xx: try again elsewhere.
    if (/nsfw|safety|content.?policy|flagged|sensitive/i.test(why)) throw BadOutputError(`fal.ai refused the content: ${why}`);
    if (res.status === 401 || res.status === 403) throw TransientError(`fal.ai rejected the key while fetching the result (${res.status}).`);
    throw TransientError(`fal.ai failed (${res.status}): ${why}`);
  }
  if (!body) throw TransientError('fal.ai returned an unreadable result.');
  return body;
}

async function download(url: string, max: number, what: string, signal: AbortSignal): Promise<Buffer> {
  if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  const res = await vendorRequest(VENDOR, url, { method: 'GET' }, signal);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > max) throw BadOutputError(`fal.ai's ${what} is too large (${Math.round(len / 1e6)} MB).`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length < 10) throw BadOutputError(`fal.ai returned an empty ${what}.`);
  return data;
}

/** A numeric seed from our string seed (stable per scene and provider). */
function numericSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return (h >>> 0) % 2_147_483_647;
}

/** Test key: a status call for a request that does not exist. 401/403 = bad key; anything else proves the key. */
async function testKey(key: string, signal: AbortSignal) {
  const base = config.FAL_QUEUE_URL.replace(/\/$/, '');
  await vendorRequest(VENDOR, `${base}/fal-ai/flux/requests/00000000-0000-0000-0000-000000000000/status`, { method: 'GET', headers: auth(key) }, signal)
    .catch((e: { errorClass?: string }) => { if (e?.errorClass === 'AuthError') throw e; });
}

export function falImageAdapter(providerId: string): LiveAdapter {
  const def = providerDef(providerId);
  if (!def) throw new Error(`Unknown fal provider ${providerId}`);
  const kontext = /kontext/.test(def.model);
  return {
    async image(input: ImageInput, key, signal) {
      // Kontext edits a reference when one is given (character/style lock); without one it draws from text.
      const endpoint = kontext ? (input.reference ? def.model : `${def.model}/text-to-image`) : def.model;
      const body: Record<string, unknown> = {
        prompt: input.prompt, seed: numericSeed(input.seed), num_images: 1, output_format: 'jpeg',
        image_size: { width: input.width, height: input.height }, enable_safety_checker: true,
      };
      if (input.reference && kontext) body.image_url = dataUri(input.reference);
      if (input.negativePrompt) body.negative_prompt = input.negativePrompt;
      if (input.lora && def.features?.lora) body.loras = [{ path: input.lora.url, scale: input.lora.scale }];
      const r = await runQueued<{ images?: { url: string }[]; has_nsfw_concepts?: boolean[] }>(endpoint, body, key, signal);
      if (r.has_nsfw_concepts?.[0]) throw BadOutputError('fal.ai flagged the image as unsafe.');
      const url = r.images?.[0]?.url;
      if (!url) throw BadOutputError('fal.ai finished without an image.');
      return { data: await download(url, MAX_IMAGE_BYTES, 'image', signal), units: { images: 1 } };
    },
    test: testKey,
  };
}

export function falVideoAdapter(providerId: string): LiveAdapter {
  const def = providerDef(providerId);
  const spec = VIDEO_SPECS[providerId];
  if (!def || !spec) throw new Error(`Unknown fal video provider ${providerId}`);
  return {
    async video(input: VideoInput, key, signal) {
      const seconds = pickDuration(spec.durations, input.durationMs);
      const body: Record<string, unknown> = {
        prompt: input.prompt, image_url: dataUri(input.png),
        duration: spec.durationAs === 'number' ? seconds : spec.durationAs === 'seconds' ? `${seconds}s` : String(seconds),
        aspect_ratio: input.width === input.height ? '1:1' : input.width > input.height ? '16:9' : '9:16',
        seed: numericSeed(input.seed),
      };
      if (spec.negative && input.negativePrompt) body.negative_prompt = input.negativePrompt;
      if (spec.audioParam) body[spec.audioParam] = false;
      const r = await runQueued<{ video?: { url: string } }>(def.model, body, key, signal);
      const url = r.video?.url;
      if (!url) throw BadOutputError('fal.ai finished without a video.');
      const data = await download(url, MAX_CLIP_BYTES, 'clip', signal);
      if (data.length < 1000) throw BadOutputError('fal.ai returned an empty clip.');
      return { data, units: { seconds } };
    },
    test: testKey,
  };
}
