// Live adapter for Replicate video models (Premium mode, docs/22 G2). Image-to-video: the scene's still is the first
// frame, so Premium clips stay consistent with the storyboard images.
//
// - Create a prediction (`Prefer: wait` lets short jobs finish in the first request), then poll its `urls.get` until it
//   succeeds, fails or is cancelled. A stopped run cancels the prediction, so it stops costing money.
// - The output (a URL, or a list of URLs) is downloaded and returned as MP4 bytes. The production step then conforms it
//   to the scene (RenderService.conformClip): size, fps and exact duration.
// - Billing uses the requested clip seconds (the catalog prices video per second); Replicate's own predict time is
//   kept in the units for reconciliation.
import { BadOutputError, TransientError } from '@cf/shared';
import { config } from '../../../platform/config';
import type { LiveAdapter } from './adapters';
import { vendorJson, vendorRequest } from './http';

const VENDOR = 'Replicate';
const MAX_CLIP_BYTES = 200 * 1024 * 1024;

interface Prediction {
  id: string;
  status: 'starting' | 'processing' | 'succeeded' | 'failed' | 'canceled';
  output?: string | string[] | null;
  error?: string | null;
  urls?: { get?: string; cancel?: string };
  metrics?: { predict_time?: number };
}

const auth = (key: string) => ({ authorization: `Bearer ${key}` });
const isTerminal = (s: Prediction['status']) => s === 'succeeded' || s === 'failed' || s === 'canceled';

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });
}

/** Tests shorten the poll interval. */
let pollMs = 3_000;
export function setReplicatePollForTests(ms: number) { pollMs = ms; }

export function replicateVideoAdapter(model = config.REPLICATE_VIDEO_MODEL): LiveAdapter {
  return {
    async video(input, key, signal) {
      const mime = input.png[0] === 0xff && input.png[1] === 0xd8 ? 'image/jpeg' : 'image/png';
      let p = await vendorJson<Prediction>(VENDOR, `${config.REPLICATE_BASE_URL}/models/${model}/predictions`, {
        method: 'POST',
        headers: { ...auth(key), 'content-type': 'application/json', prefer: 'wait=30' },
        body: JSON.stringify({ input: { prompt: input.prompt, image: `data:${mime};base64,${input.png.toString('base64')}` } }),
      }, signal);
      try {
        while (!isTerminal(p.status)) {
          await sleep(pollMs, signal);
          if (!p.urls?.get) throw TransientError('Replicate did not return a status URL for the prediction.');
          p = await vendorJson<Prediction>(VENDOR, p.urls.get, { method: 'GET', headers: auth(key) }, signal);
        }
      } catch (e) {
        // The run was stopped (or polling failed for good): cancel, so the GPU stops billing. Best effort.
        if (p.urls?.cancel) await vendorRequest(VENDOR, p.urls.cancel, { method: 'POST', headers: auth(key) }, AbortSignal.timeout(10_000)).catch(() => {});
        throw e;
      }
      if (p.status === 'canceled') throw TransientError('The Replicate prediction was cancelled.');
      if (p.status === 'failed') {
        const why = (p.error ?? 'unknown error').slice(0, 200);
        // NSFW / safety refusals are about the content: another provider may accept it. Anything else: try again.
        throw /nsfw|safety|flagged|sensitive/i.test(why) ? BadOutputError(`Replicate refused the clip: ${why}`) : TransientError(`Replicate failed: ${why}`);
      }
      const url = Array.isArray(p.output) ? p.output.find((u) => typeof u === 'string') : p.output;
      if (!url) throw BadOutputError('Replicate finished without a video.');
      const res = await vendorRequest(VENDOR, url, { method: 'GET' }, signal);
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len > MAX_CLIP_BYTES) throw BadOutputError(`Replicate's clip is too large (${Math.round(len / 1e6)} MB).`);
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length < 1000) throw BadOutputError('Replicate returned an empty clip.');
      return { data, units: { seconds: Math.round(input.durationMs / 100) / 10, predictSeconds: p.metrics?.predict_time ?? 0 } };
    },
    async test(key, signal) {
      await vendorJson(VENDOR, `${config.REPLICATE_BASE_URL}/account`, { method: 'GET', headers: auth(key) }, signal);
    },
  };
}
