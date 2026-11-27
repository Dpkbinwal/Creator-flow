// Live adapter for Cloudflare Workers AI images (FLUX.1 schnell). docs/22 G1.
//
// - The stored key is "<account id>:<API token>": Workers AI URLs need the account, and keys are per workspace, so
//   both travel together (docs/11: one agency's key never pays for another's calls).
// - FLUX schnell on Workers AI returns a square JPEG (base64). Ken Burns scales and crops any still to 1080×1920, so
//   the prompt asks for a centred subject that survives the vertical crop.
// - The scene seed (a string) becomes the model's integer seed, so a retry of the same scene asks for the same image.
import { createHash } from 'crypto';
import { BadOutputError, providerDef, StepError } from '@cf/shared';
import { config } from '../../../platform/config';
import type { LiveAdapter } from './adapters';
import { vendorJson } from './http';

const VENDOR = 'Cloudflare Workers AI';
const PROMPT_MAX = 2048;

export function parseCloudflareKey(key: string): { accountId: string; token: string } {
  const i = key.indexOf(':');
  const accountId = i > 0 ? key.slice(0, i).trim() : '';
  const token = i > 0 ? key.slice(i + 1).trim() : '';
  if (!/^[0-9a-f]{32}$/i.test(accountId) || !token) {
    throw new StepError('AuthError', 'The Cloudflare key must be "<account id>:<API token>" (the 32-character account id, a colon, then a Workers AI token).');
  }
  return { accountId, token };
}

/** A stable 32-bit seed from the scene's seed string. */
export const intSeed = (seed: string) => createHash('sha256').update(seed).digest().readUInt32BE(0) % 2_147_483_647;

interface CfResponse<T> { success?: boolean; result?: T; errors?: { message?: string }[] }

export function cloudflareImageAdapter(model = providerDef('cloudflare-flux')!.model): LiveAdapter {
  return {
    async image(input, key, signal) {
      const { accountId, token } = parseCloudflareKey(key);
      const prompt = `${input.prompt}. Vertical 9:16 framing, subject centred, no text or lettering.`.slice(0, PROMPT_MAX);
      const r = await vendorJson<CfResponse<{ image?: string }>>(VENDOR, `${config.CLOUDFLARE_BASE_URL}/accounts/${accountId}/ai/run/${model}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt, steps: 4, seed: intSeed(input.seed) }),
      }, signal);
      if (r.success === false || !r.result?.image) {
        throw BadOutputError(`Cloudflare returned no image${r.errors?.[0]?.message ? `: ${r.errors[0].message.slice(0, 200)}` : ''}.`);
      }
      const bytes = Buffer.from(r.result.image, 'base64');
      const png = bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47;
      const jpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8;
      if (!png && !jpeg) throw BadOutputError('Cloudflare returned an image that is neither PNG nor JPEG.');
      return { data: bytes, units: { images: 1 } };
    },
    async test(key, signal) {
      const { accountId, token } = parseCloudflareKey(key);
      await vendorJson(VENDOR, `${config.CLOUDFLARE_BASE_URL}/accounts/${accountId}/ai/models/search?per_page=1`, { method: 'GET', headers: { authorization: `Bearer ${token}` } }, signal);
    },
  };
}
