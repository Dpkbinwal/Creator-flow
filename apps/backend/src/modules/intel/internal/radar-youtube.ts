// docs/38 §3.6: a competitor's public YouTube channel through the YouTube Data API v3 (the same key and base URL as
// the research step's trend search, content/internal/trends.ts). Quota: channels and playlistItems and videos cost 1 unit
// each, a channel search (only when the handle cannot be resolved directly) 100. The URL carries the key: never log it.
import { config } from '../../../platform/config';

let fetchOverride: typeof fetch | undefined;
/** Tests answer the YouTube API with a local fake. */
export function setRadarFetchForTests(f: typeof fetch | undefined) { fetchOverride = f; }

export interface YtChannel { id: string; title: string; uploads: string | null }
export interface YtVideo { videoId: string; title: string; publishedAt: Date }

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

async function yt<T>(path: string, params: Record<string, string>, signal: AbortSignal): Promise<T> {
  const q = new URLSearchParams({ ...params, key: config.YOUTUBE_API_KEY ?? '' });
  const res = await (fetchOverride ?? fetch)(`${config.YOUTUBE_DATA_BASE_URL}/${path}?${q}`, { signal });
  if (!res.ok) throw new Error(res.status === 403 ? 'YouTube refused the request (quota or key). Try again later.' : `YouTube answered ${res.status}.`);
  return (await res.json()) as T;
}

interface ChannelsResponse { items?: { id?: string; snippet?: { title?: string }; contentDetails?: { relatedPlaylists?: { uploads?: string } } }[] }

/** A channel id, an @handle or a name → the channel (id, title, uploads playlist). Throws a plain message when not found. */
export async function resolveChannel(ref: { channelId: string | null; handle: string }, signal: AbortSignal): Promise<YtChannel> {
  const pick = (r: ChannelsResponse) => {
    const c = r.items?.[0];
    return c?.id ? { id: c.id, title: decode(c.snippet?.title ?? c.id), uploads: c.contentDetails?.relatedPlaylists?.uploads ?? null } : null;
  };
  const part = 'snippet,contentDetails';
  if (ref.channelId) {
    const c = pick(await yt<ChannelsResponse>('channels', { part, id: ref.channelId }, signal));
    if (c) return c;
  } else if (ref.handle.startsWith('@')) {
    const c = pick(await yt<ChannelsResponse>('channels', { part, forHandle: ref.handle }, signal));
    if (c) return c;
  }
  const s = await yt<{ items?: { id?: { channelId?: string } }[] }>('search', { part: 'snippet', type: 'channel', maxResults: '1', q: ref.handle.replace(/^@/, '').slice(0, 100) }, signal);
  const id = s.items?.[0]?.id?.channelId;
  const c = id ? pick(await yt<ChannelsResponse>('channels', { part, id }, signal)) : null;
  if (!c) throw new Error('Could not find this YouTube channel. Use its address (youtube.com/@name or /channel/UC…).');
  return c;
}

/** The channel's latest uploads (newest first, at most 30). */
export async function recentUploads(uploadsPlaylistId: string, signal: AbortSignal, max = 30): Promise<YtVideo[]> {
  const r = await yt<{ items?: { snippet?: { title?: string; publishedAt?: string; resourceId?: { videoId?: string } }; contentDetails?: { videoId?: string; videoPublishedAt?: string } }[] }>(
    'playlistItems', { part: 'snippet,contentDetails', playlistId: uploadsPlaylistId, maxResults: String(max) }, signal,
  );
  return (r.items ?? []).flatMap((it) => {
    const id = it.contentDetails?.videoId ?? it.snippet?.resourceId?.videoId;
    const when = it.contentDetails?.videoPublishedAt ?? it.snippet?.publishedAt;
    if (!id || !when || !it.snippet?.title) return [];
    return [{ videoId: id, title: decode(it.snippet.title).slice(0, 300), publishedAt: new Date(when) }];
  });
}

/** Public counts per video id (views, likes, comments; likes/comments may be hidden by the owner → null). */
export async function videoStats(ids: string[], signal: AbortSignal): Promise<Map<string, { views: number; likes: number | null; comments: number | null }>> {
  const out = new Map<string, { views: number; likes: number | null; comments: number | null }>();
  for (let i = 0; i < ids.length; i += 50) {
    const r = await yt<{ items?: { id?: string; statistics?: { viewCount?: string; likeCount?: string; commentCount?: string } }[] }>('videos', { part: 'statistics', id: ids.slice(i, i + 50).join(',') }, signal);
    for (const v of r.items ?? []) {
      if (!v.id) continue;
      const n = (s?: string) => (s === undefined ? null : Number(s));
      out.set(v.id, { views: n(v.statistics?.viewCount) ?? 0, likes: n(v.statistics?.likeCount), comments: n(v.statistics?.commentCount) });
    }
  }
  return out;
}
