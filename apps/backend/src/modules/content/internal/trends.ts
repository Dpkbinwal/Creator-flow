// FR-RES-01 (docs/22 G2): trend signals for the research step.
//
// - Simulation mode: the simulated signals (one carries a prompt-injection attempt, so TC-SEC-04 runs every time).
// - Live with YOUTUBE_API_KEY: popular recent Shorts for the niche from the YouTube Data API search (videos from the
//   last 30 days, short duration, by view count). Each signal carries the video's URL, so ideas cite a real source.
// - Live without a key, or when the search fails: no signals. Ideas then say "no live trend signal" instead of
//   presenting made-up trends as real. Research never fails because of trends.
// - Google Trends has no official API, so it is not used live.
// - Results are cached per niche + language for 6 hours: a search costs 100 of the project's 10,000 daily quota units.
// Everything a signal contains is untrusted web text; the research prompt fences it as data (FR-RES-02).
import { aiSimulation, config } from '../../../platform/config';
import { logger } from '../../../platform/logger';
import { trendSignals as simulatedSignals, type TrendSignal } from './prompts';

const CACHE_MS = 6 * 3600_000;
const cache = new Map<string, { at: number; signals: TrendSignal[] }>();

let fetchOverride: typeof fetch | undefined;
/** Tests answer the YouTube API with a local fake (and reset the cache). */
export function setTrendsFetchForTests(f: typeof fetch | undefined) { fetchOverride = f; cache.clear(); }

interface SearchResponse {
  items?: { id?: { videoId?: string }; snippet?: { title?: string; description?: string; channelTitle?: string; publishedAt?: string } }[];
}

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/** Live YouTube search → signals. Throws on HTTP/network errors (the caller decides what that means). */
export async function youtubeSignals(niche: string, language: string, signal: AbortSignal, now = new Date()): Promise<TrendSignal[]> {
  const q = new URLSearchParams({
    part: 'snippet', type: 'video', videoDuration: 'short', order: 'viewCount', maxResults: '8', safeSearch: 'moderate',
    q: niche.slice(0, 100), relevanceLanguage: language.slice(0, 2),
    publishedAfter: new Date(now.getTime() - 30 * 86_400_000).toISOString(),
    key: config.YOUTUBE_API_KEY ?? '',
  });
  const res = await (fetchOverride ?? fetch)(`${config.YOUTUBE_DATA_BASE_URL}/search?${q}`, { signal });
  // The URL carries the key: never log it; report only the status.
  if (!res.ok) throw new Error(`YouTube search answered ${res.status}`);
  const body = (await res.json()) as SearchResponse;
  return (body.items ?? [])
    .filter((it) => it.id?.videoId && it.snippet?.title)
    .map((it) => {
      const s = it.snippet!;
      const when = s.publishedAt ? ` · published ${s.publishedAt.slice(0, 10)}` : '';
      return {
        kind: 'youtube' as const,
        title: decode(s.title!).slice(0, 200),
        snippet: `${s.channelTitle ? `${decode(s.channelTitle)}: ` : ''}${decode(s.description ?? '').slice(0, 240)}${when}`.trim(),
        url: `https://www.youtube.com/watch?v=${it.id!.videoId}`,
      };
    });
}

/** The signals for one research step. Never throws (except when the run is stopped). */
export async function trendSignalsFor(niche: string, language: string, signal: AbortSignal): Promise<TrendSignal[]> {
  if (aiSimulation) return simulatedSignals(niche);
  if (!config.YOUTUBE_API_KEY) return [];
  const key = `${language}|${niche.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.signals;
  try {
    const signals = await youtubeSignals(niche, language, signal);
    cache.set(key, { at: Date.now(), signals });
    return signals;
  } catch (e) {
    if (signal.aborted) throw e;
    logger.warn({ err: (e as Error).message }, 'trend search failed; research continues without live trend signals');
    return [];
  }
}
