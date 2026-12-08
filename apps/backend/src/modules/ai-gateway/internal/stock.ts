// Live adapters for free stock footage (FR-VID-02, Cheap mode, docs/22 G2): Pexels and Pixabay video search.
//
// - A search answers with candidate clips; we pick the best match for a vertical scene: portrait first, long enough
//   to cover the scene (or within the conform step's slow-down limit), then the smallest file at or above 1080 px wide
//   (less to download, no visible quality loss after the 1080×1920 crop).
// - No match is not an error: `data` is null and the production step falls back to the Ken Burns still.
// - Every clip carries its source page, author and licence, recorded on the media asset (NFR-CMP-03; both licences
//   allow commercial use without attribution, but we keep it for the client's records).
// - Pixabay takes its key in the query string; error messages never include the URL, so the key never leaks.
import { BadOutputError } from '@cf/shared';
import { config } from '../../../platform/config';
import { vendorJson, vendorRequest } from './http';

/** docs/29 V9: the shape the scene is rendered in (the project's aspect ratio). */
export type StockOrientation = 'portrait' | 'landscape' | 'square';
export interface StockInput { query: string; durationMs: number; orientation?: StockOrientation }
export interface StockClip { mp4: Buffer; sourceUrl: string; author: string; licence: string; widthPx: number; heightPx: number; durationS: number }
export interface StockAdapter {
  stock(input: StockInput, key: string, signal: AbortSignal): Promise<{ data: StockClip | null; units: Record<string, number> }>;
  test(key: string, signal: AbortSignal): Promise<void>;
}

const MAX_CLIP_BYTES = 150 * 1024 * 1024;
/** Must match RenderService.conformClip's MAX_STRETCH: a clip this much shorter than the scene still fills it. */
const MAX_STRETCH = 1.6;
const TARGET_W = 1080;

export interface Candidate { pageUrl: string; author: string; durationS: number; files: { url: string; width: number; height: number; bytes?: number }[] }

/** The best file across candidates for a scene of `durationMs`, or null. Exported for tests. */
export function pickClip(candidates: Candidate[], durationMs: number, orientation: StockOrientation = 'portrait'): { c: Candidate; f: Candidate['files'][number] } | null {
  const [rw, rh] = orientation === 'landscape' ? [16, 9] : orientation === 'square' ? [1, 1] : [9, 16];
  const needS = durationMs / 1000 / MAX_STRETCH;
  let best: { c: Candidate; f: Candidate['files'][number]; score: number } | null = null;
  for (const c of candidates) {
    if (!(c.durationS >= needS)) continue; // too short even when slowed down
    for (const f of c.files) {
      if (!f.url || !(f.width > 0) || !(f.height > 0)) continue;
      const shaped = orientation === 'square' ? true : orientation === 'landscape' ? f.width > f.height : f.height > f.width;
      // The short side left after cropping to the scene's shape must stay sharp (1080 px short side = TARGET_W).
      const covers = Math.min(f.width / rw, f.height / rh) * Math.min(rw, rh) >= TARGET_W * 0.6;
      // Lower is better: the scene's orientation first, then sharp enough, then the smallest such file.
      const score = (shaped ? 0 : 1e9) + (covers ? 0 : 1e8) + (covers ? f.width * f.height : -f.width * f.height);
      if (!best || score < best.score) best = { c, f, score };
    }
  }
  return best ? { c: best.c, f: best.f } : null;
}

async function download(vendor: string, url: string, signal: AbortSignal): Promise<Buffer> {
  const res = await vendorRequest(vendor, url, { method: 'GET' }, signal);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > MAX_CLIP_BYTES) throw BadOutputError(`${vendor} clip is too large (${Math.round(len / 1e6)} MB).`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length < 1000) throw BadOutputError(`${vendor} returned an empty clip.`);
  return data;
}

// ───────────────────────── Pexels ─────────────────────────

interface PexelsSearch {
  videos?: { url: string; duration: number; user?: { name?: string }; video_files?: { link: string; width: number | null; height: number | null; file_type?: string }[] }[];
}

export function pexelsAdapter(): StockAdapter {
  const VENDOR = 'Pexels';
  return {
    async stock(input, key, signal) {
      const q = new URLSearchParams({ query: input.query, orientation: input.orientation ?? 'portrait', size: 'medium', per_page: '15' });
      const r = await vendorJson<PexelsSearch>(VENDOR, `${config.PEXELS_BASE_URL}/videos/search?${q}`, { method: 'GET', headers: { authorization: key } }, signal);
      const candidates: Candidate[] = (r.videos ?? []).map((v) => ({
        pageUrl: v.url, author: v.user?.name ?? 'Pexels contributor', durationS: v.duration,
        files: (v.video_files ?? []).filter((f) => !f.file_type || f.file_type === 'video/mp4').map((f) => ({ url: f.link, width: f.width ?? 0, height: f.height ?? 0 })),
      }));
      const pick = pickClip(candidates, input.durationMs, input.orientation);
      if (!pick) return { data: null, units: { searches: 1 } };
      const mp4 = await download(VENDOR, pick.f.url, signal);
      return { data: { mp4, sourceUrl: pick.c.pageUrl, author: pick.c.author, licence: 'Pexels License', widthPx: pick.f.width, heightPx: pick.f.height, durationS: pick.c.durationS }, units: { searches: 1 } };
    },
    async test(key, signal) {
      await vendorJson(VENDOR, `${config.PEXELS_BASE_URL}/videos/popular?per_page=1`, { method: 'GET', headers: { authorization: key } }, signal);
    },
  };
}

// ───────────────────────── Pixabay ─────────────────────────

interface PixabayFile { url: string; width: number; height: number; size?: number }
interface PixabaySearch { hits?: { pageURL: string; duration: number; user?: string; videos?: Record<'large' | 'medium' | 'small' | 'tiny', PixabayFile | undefined> }[] }

export function pixabayAdapter(): StockAdapter {
  const VENDOR = 'Pixabay';
  const url = (key: string, extra: Record<string, string>) => `${config.PIXABAY_BASE_URL}/videos/?${new URLSearchParams({ key, safesearch: 'true', ...extra })}`;
  return {
    async stock(input, key, signal) {
      const r = await vendorJson<PixabaySearch>(VENDOR, url(key, { q: input.query.slice(0, 100), per_page: '20' }), { method: 'GET' }, signal);
      const candidates: Candidate[] = (r.hits ?? []).map((h) => ({
        pageUrl: h.pageURL, author: h.user ?? 'Pixabay contributor', durationS: h.duration,
        files: Object.values(h.videos ?? {}).filter((f): f is PixabayFile => !!f?.url).map((f) => ({ url: f.url, width: f.width, height: f.height, bytes: f.size })),
      }));
      const pick = pickClip(candidates, input.durationMs, input.orientation);
      if (!pick) return { data: null, units: { searches: 1 } };
      const mp4 = await download(VENDOR, pick.f.url, signal);
      return { data: { mp4, sourceUrl: pick.c.pageUrl, author: pick.c.author, licence: 'Pixabay Content License', widthPx: pick.f.width, heightPx: pick.f.height, durationS: pick.c.durationS }, units: { searches: 1 } };
    },
    async test(key, signal) {
      await vendorJson(VENDOR, url(key, { q: 'test', per_page: '3' }), { method: 'GET' }, signal);
    },
  };
}

// ───────────────────────── query ─────────────────────────

const STOP = new Set(('a an the and or of to in on at for with by from into over under as is are be this that these those its it their his her ' +
  'cinematic shot close closeup close-up wide medium angle camera lens lighting light soft warm cool vertical frame framing style ' +
  'photo photograph photorealistic realistic hyperrealistic 4k 8k hd detailed high quality render scene background foreground ' +
  'focus depth field bokeh shallow slow motion dolly pan zoom tracking aerial view centred centered subject no text lettering').split(/\s+/));

/** Stock libraries match short keyword queries, not image prompts: the first few concrete words of the scene prompt. */
export function stockQuery(prompt: string, maxWords = 4): string {
  const words = prompt.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
  return [...new Set(words)].slice(0, maxWords).join(' ');
}
