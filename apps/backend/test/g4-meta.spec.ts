/**
 * G4 (docs/22): real Instagram, Facebook Page and Threads adapters against a scripted fake of the Graph / Threads APIs
 * (no network). Covers connect (code → long-lived token → account), refresh, runtime daily limits (FR-PUB-07), the
 * publish flow with a durable handle (container / video id) and resumable upload, status mapping, permalinks, crash
 * recovery by hidden tag (FR-PUB-06), metrics (FR-ANL-01) and error classes (190 → reconnect, rate limits → retry).
 */
import { FacebookAdapter } from '../src/modules/publishing/internal/facebook';
import { InstagramAdapter } from '../src/modules/publishing/internal/instagram';
import { ThreadsAdapter } from '../src/modules/publishing/internal/threads';
import type { AccountRef, UploadInput } from '../src/modules/publishing/internal/platforms';

interface Req { method: string; url: URL; headers: Record<string, string>; form: Record<string, string>; bytes: number }
type Reply = { status?: number; json?: unknown };
function fakeMeta(route: (r: Req) => Reply | undefined) {
  const requests: Req[] = [];
  const f: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const form = typeof init?.body === 'string' ? Object.fromEntries(new URLSearchParams(init.body)) : {};
    const bytes = init?.body instanceof Uint8Array ? init.body.length : 0;
    const req: Req = { method: init?.method ?? 'GET', url, headers, form, bytes };
    requests.push(req);
    const r = route(req) ?? { status: 404, json: { error: { message: `no route for ${req.method} ${url.pathname}`, code: 100 } } };
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch: f, requests };
}
const path = (r: Req) => r.url.pathname;
const BYTES = Buffer.alloc(4096, 1);
const input: UploadInput = { tag: 'cf:abc123', title: null, caption: 'Five café tools\n\ncf:abc123', assetId: 'asset-1', bytes: BYTES, visibility: 'public', synthetic: true };
const account = (externalId: string, token = 'tok-1'): AccountRef => ({ platform: 'instagram', externalId, displayName: 'x', simConfig: null, accessToken: token });

describe('Instagram (Reels via Graph API)', () => {
  const cfg = { appId: 'app-1', appSecret: 'sec-1', redirectUri: 'https://cf.test/api/v1/social-accounts/callback/instagram', version: 'v21.0', graphBase: 'https://graph.facebook.com' };

  it('connect: Facebook dialog with IG scopes; code → long-lived token → the Page\'s linked IG account', async () => {
    const fake = fakeMeta((r) => {
      if (path(r) === '/v21.0/oauth/access_token' && r.url.searchParams.get('code')) return { json: { access_token: 'short-1' } };
      if (path(r) === '/v21.0/oauth/access_token' && r.url.searchParams.get('grant_type') === 'fb_exchange_token') return { json: { access_token: 'long-1', expires_in: 5_184_000 } };
      if (path(r) === '/v21.0/me/accounts') return { json: { data: [{ id: 'p0', name: 'No IG page' }, { id: 'p1', name: 'Brewline', instagram_business_account: { id: 'ig-77', username: 'brewline', name: 'Brewline Café' } }] } };
      return undefined;
    });
    const ig = new InstagramAdapter(cfg, fake.fetch);
    const url = new URL(ig.authorizeUrl('state-1'));
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v21.0/dialog/oauth');
    expect(url.searchParams.get('scope')).toContain('instagram_content_publish');
    const r = await ig.exchangeCode('code-1');
    expect(r).toMatchObject({ externalId: 'ig-77', displayName: 'Brewline Café', handle: '@brewline', tokens: { accessToken: 'long-1', refreshToken: 'long-1' } });
    expect(r.tokens.expiresAt.getTime()).toBeGreaterThan(Date.now() + 59 * 86_400_000);
    // The long-lived token goes in the Authorization header, never in the URL.
    const me = fake.requests.find((x) => path(x) === '/v21.0/me/accounts')!;
    expect(me.headers.authorization).toBe('Bearer long-1');
    expect(me.url.search).not.toContain('long-1');
  });

  it('connect without a linked Instagram professional account is refused clearly', async () => {
    const fake = fakeMeta((r) => (path(r).endsWith('/oauth/access_token') ? { json: { access_token: 't', expires_in: 100 } } : path(r).endsWith('/me/accounts') ? { json: { data: [{ id: 'p0', name: 'Page' }] } } : undefined));
    await expect(new InstagramAdapter(cfg, fake.fetch).exchangeCode('c')).rejects.toMatchObject({ errorClass: 'PermanentError', message: expect.stringMatching(/No Instagram professional account/) });
  });

  it('publish: REELS container (durable id) → rupload → status → media_publish → permalink; limits read at runtime', async () => {
    let polls = 0;
    const fake = fakeMeta((r) => {
      if (r.method === 'POST' && path(r) === '/v21.0/ig-77/media') return { json: { id: 'cont-1', uri: 'https://rupload.facebook.com/ig-api-upload/v21.0/cont-1' } };
      if (r.url.host === 'rupload.facebook.com') return { json: { success: true } };
      if (path(r) === '/v21.0/cont-1') return { json: { status_code: ++polls < 2 ? 'IN_PROGRESS' : 'FINISHED' } };
      if (r.method === 'POST' && path(r) === '/v21.0/ig-77/media_publish') return { json: { id: 'media-9' } };
      if (path(r) === '/v21.0/media-9') return { json: { permalink: 'https://www.instagram.com/reel/AbC123/' } };
      if (path(r) === '/v21.0/ig-77/content_publishing_limit') return { json: { data: [{ quota_usage: 3, config: { quota_total: 50, quota_duration: 86400 } }] } };
      return undefined;
    });
    const ig = new InstagramAdapter(cfg, fake.fetch);
    const acc = account('ig-77');
    expect(await ig.limits(acc)).toEqual({ used: 3, max: 50, resetsAt: null });
    const h = await ig.startUpload(acc, input);
    expect(h).toEqual({ uploadUri: 'https://rupload.facebook.com/ig-api-upload/v21.0/cont-1', containerId: 'cont-1' });
    expect(fake.requests.find((x) => path(x) === '/v21.0/ig-77/media')!.form).toMatchObject({ media_type: 'REELS', upload_type: 'resumable', caption: input.caption, share_to_feed: 'true' });
    await ig.upload(acc, h, input);
    const up = fake.requests.find((x) => x.url.host === 'rupload.facebook.com')!;
    expect(up.headers).toMatchObject({ authorization: 'OAuth tok-1', offset: '0', file_size: String(BYTES.length) });
    expect(up.bytes).toBe(BYTES.length);
    expect((await ig.status(acc, h)).status).toBe('processing');
    expect((await ig.status(acc, h)).status).toBe('ready');
    expect(await ig.publish(acc, h)).toEqual({ externalId: 'media-9' });
    expect(ig.permalink('media-9')).toBe('https://www.instagram.com/reel/AbC123/');
  });

  it('recovery by hidden tag; metrics from insights; a deleted post has no metrics', async () => {
    const fake = fakeMeta((r) => {
      if (path(r) === '/v21.0/ig-77/media') return { json: { data: [{ id: 'm1', caption: 'other' }, { id: 'm2', caption: 'Five café tools cf:abc123', permalink: 'https://www.instagram.com/reel/Xy/' }] } };
      if (path(r) === '/v21.0/m2/insights') return { json: { data: [{ name: 'views', values: [{ value: 1200 }] }, { name: 'likes', values: [{ value: 80 }] }, { name: 'comments', values: [{ value: 6 }] }, { name: 'shares', total_value: { value: 4 } }] } };
      if (path(r) === '/v21.0/gone/insights') return { status: 400, json: { error: { message: 'Object does not exist', code: 100 } } };
      return undefined;
    });
    const ig = new InstagramAdapter(cfg, fake.fetch);
    expect(await ig.findByTag(account('ig-77'), 'cf:abc123')).toBe('m2');
    expect(ig.permalink('m2')).toBe('https://www.instagram.com/reel/Xy/');
    expect(await ig.metrics(account('ig-77'), 'm2')).toEqual({ views: 1200, likes: 80, comments: 6, shares: 4, watchTimeS: 0, retention: null });
    expect(await ig.metrics(account('ig-77'), 'gone')).toBeNull();
  });

  it('errors (docs/29 §10.1 #1): an expired/revoked token (190) means reconnect; rate limits (4/17/32) hold; 5xx retries', async () => {
    const run = (reply: Reply) => new InstagramAdapter(cfg, fakeMeta(() => reply).fetch).limits(account('ig-77'));
    await expect(run({ status: 400, json: { error: { message: 'Error validating access token', type: 'OAuthException', code: 190, error_subcode: 463 } } }))
      .rejects.toMatchObject({ errorClass: 'AuthError', publishClass: 'reconnect', message: expect.stringMatching(/reconnect the account/) });
    await expect(run({ status: 400, json: { error: { message: 'Application request limit reached', code: 4 } } })).rejects.toMatchObject({ errorClass: 'QuotaError', publishClass: 'quota_hold' });
    await expect(run({ status: 500, json: { error: { message: 'Unknown error', code: 1, is_transient: true } } })).rejects.toMatchObject({ errorClass: 'TransientError' });
    await expect(run({ status: 400, json: { error: { message: 'Invalid parameter', code: 100 } } })).rejects.toMatchObject({ errorClass: 'PermanentError' });
  });

  it('refresh extends the long-lived token; a revoked one fails (→ needs_reconnect upstream)', async () => {
    const ok = fakeMeta((r) => (r.url.searchParams.get('fb_exchange_token') === 'long-1' ? { json: { access_token: 'long-2', expires_in: 5_184_000 } } : undefined));
    expect(await new InstagramAdapter(cfg, ok.fetch).refresh(account('ig-77'), 'long-1')).toMatchObject({ accessToken: 'long-2', refreshToken: 'long-2' });
    const bad = fakeMeta(() => ({ status: 400, json: { error: { message: 'Session has expired', code: 190 } } }));
    await expect(new InstagramAdapter(cfg, bad.fetch).refresh(account('ig-77'), 'long-1')).rejects.toMatchObject({ errorClass: 'AuthError' }); // a refusal: needs_reconnect upstream
  });
});

describe('Facebook Page (Reels via video_reels)', () => {
  const cfg = { appId: 'app-1', appSecret: 'sec-1', redirectUri: 'https://cf.test/cb/facebook', version: 'v21.0', graphBase: 'https://graph.facebook.com', dailyReels: 30 };
  const acc = { ...account('page-5', 'page-tok'), platform: 'facebook' as const };

  it('connect keeps the PAGE token and the long-lived user token for renewing it; refresh re-reads the same Page', async () => {
    const fake = fakeMeta((r) => {
      if (r.url.searchParams.get('code')) return { json: { access_token: 'short' } };
      if (r.url.searchParams.get('grant_type') === 'fb_exchange_token') return { json: { access_token: `user-long-${r.url.searchParams.get('fb_exchange_token')}`, expires_in: 5_184_000 } };
      if (path(r) === '/v21.0/me/accounts') return { json: { data: [{ id: 'page-5', name: 'Brewline', username: 'brewline', access_token: `page-tok-for-${r.headers.authorization}` }] } };
      return undefined;
    });
    const fb = new FacebookAdapter(cfg, null, fake.fetch);
    const c = await fb.exchangeCode('code');
    expect(c).toMatchObject({ externalId: 'page-5', displayName: 'Brewline', handle: '@brewline', tokens: { accessToken: 'page-tok-for-Bearer user-long-short', refreshToken: 'user-long-short' } });
    const t = await fb.refresh(acc, 'user-long-short');
    expect(t).toMatchObject({ refreshToken: 'user-long-user-long-short', accessToken: 'page-tok-for-Bearer user-long-user-long-short' });
  });

  it('publish: start (video id = durable handle) → rupload → finish PUBLISHED with the caption → status published → reel permalink', async () => {
    let finished = false;
    const fake = fakeMeta((r) => {
      if (r.method === 'POST' && path(r) === '/v21.0/page-5/video_reels' && r.form.upload_phase === 'start') return { json: { video_id: 'vid-3', upload_url: 'https://rupload.facebook.com/video-upload/v21.0/vid-3' } };
      if (r.url.host === 'rupload.facebook.com') return { json: { success: true } };
      if (r.method === 'POST' && path(r) === '/v21.0/page-5/video_reels' && r.form.upload_phase === 'finish') { finished = true; return { json: { success: true } }; }
      if (path(r) === '/v21.0/vid-3') return { json: { status: finished
        ? { video_status: 'ready', uploading_phase: { status: 'complete' }, processing_phase: { status: 'complete' }, publishing_phase: { status: 'complete', publish_status: 'published' } }
        : { video_status: 'processing', uploading_phase: { status: 'complete' }, processing_phase: { status: 'in_progress' } } } };
      return undefined;
    });
    const fb = new FacebookAdapter(cfg, null, fake.fetch);
    const h = await fb.startUpload(acc);
    expect(h).toEqual({ uploadUri: 'https://rupload.facebook.com/video-upload/v21.0/vid-3', containerId: 'vid-3' });
    await fb.upload(acc, h, input);
    expect(fake.requests.find((x) => x.url.host === 'rupload.facebook.com')!.headers.authorization).toBe('OAuth page-tok');
    expect((await fb.status(acc, h)).status).toBe('ready'); // uploaded: ready to finish (processing starts after it)
    expect(await fb.publish(acc, h, {})).toEqual({ externalId: 'vid-3' });
    expect(fake.requests.find((x) => x.form.upload_phase === 'finish')!.form).toMatchObject({ video_id: 'vid-3', video_state: 'PUBLISHED', description: input.caption });
    expect(await fb.status(acc, h)).toEqual({ status: 'published', externalId: 'vid-3' });
    expect(fb.permalink('vid-3')).toBe('https://www.facebook.com/reel/vid-3');
    expect(await fb.limits(acc)).toEqual({ used: 0, max: 30, resetsAt: null });
  });

  it('recovery by hidden tag in the description; metrics from counts (+ plays when insights allow)', async () => {
    const fake = fakeMeta((r) => {
      if (path(r) === '/v21.0/page-5/video_reels') return { json: { data: [{ id: 'v1', description: 'x' }, { id: 'v2', description: 'Five café tools cf:abc123' }] } };
      if (path(r) === '/v21.0/v2') return { json: { likes: { summary: { total_count: 12 } }, comments: { summary: { total_count: 3 } } } };
      if (path(r) === '/v21.0/v2/video_insights') return { json: { data: [{ name: 'blue_reels_play_count', values: [{ value: 450 }] }] } };
      return undefined;
    });
    const fb = new FacebookAdapter(cfg, null, fake.fetch);
    expect(await fb.findByTag(acc, 'cf:abc123')).toBe('v2');
    expect(await fb.metrics(acc, 'v2')).toEqual({ views: 450, likes: 12, comments: 3, shares: 0, watchTimeS: 0, retention: null });
  });
});

describe('Threads (video from a URL)', () => {
  const cfg = { appId: 'th-app', appSecret: 'th-sec', redirectUri: 'https://cf.test/cb/threads', graphBase: 'https://graph.threads.net' };
  const acc = { ...account('th-user-8', 'th-tok'), platform: 'threads' as const };

  it('connect: code → short → long-lived (60 days) → profile; refresh uses th_refresh_token', async () => {
    const fake = fakeMeta((r) => {
      if (r.method === 'POST' && path(r) === '/oauth/access_token') return { json: { access_token: 'th-short', user_id: 8 } };
      if (path(r) === '/access_token') return { json: { access_token: 'th-long', expires_in: 5_184_000 } };
      if (path(r) === '/v1.0/me') return { json: { id: 'th-user-8', username: 'brewline', name: 'Brewline' } };
      if (path(r) === '/refresh_access_token') return { json: { access_token: 'th-long-2', expires_in: 5_184_000 } };
      return undefined;
    });
    const th = new ThreadsAdapter(cfg, async () => 'https://cdn.test/x.mp4', fake.fetch);
    expect(new URL(th.authorizeUrl('s')).searchParams.get('scope')).toContain('threads_content_publish');
    expect(await th.exchangeCode('code')).toMatchObject({ externalId: 'th-user-8', handle: '@brewline', tokens: { accessToken: 'th-long' } });
    expect(fake.requests[0]!.form).toMatchObject({ grant_type: 'authorization_code', code: 'code', client_id: 'th-app' });
    expect(await th.refresh(acc, 'th-long')).toMatchObject({ accessToken: 'th-long-2' });
  });

  it('publish: a VIDEO container from the approved file\'s URL (no byte upload) → FINISHED → threads_publish → permalink', async () => {
    const fake = fakeMeta((r) => {
      if (r.method === 'POST' && path(r) === '/v1.0/th-user-8/threads') return { json: { id: 'tc-1' } };
      if (path(r) === '/v1.0/tc-1') return { json: { status: 'FINISHED' } };
      if (r.method === 'POST' && path(r) === '/v1.0/th-user-8/threads_publish') return { json: { id: 'thread-42' } };
      if (path(r) === '/v1.0/thread-42') return { json: { permalink: 'https://www.threads.net/@brewline/post/Zz' } };
      if (path(r) === '/v1.0/th-user-8/threads_publishing_limit') return { json: { data: [{ quota_usage: 1, config: { quota_total: 250 } }] } };
      return undefined;
    });
    const urls: string[] = [];
    const th = new ThreadsAdapter(cfg, async (id) => { urls.push(id); return `https://cdn.test/${id}.mp4?sig=1`; }, fake.fetch);
    const h = await th.startUpload(acc, input);
    expect(urls).toEqual(['asset-1']);
    expect(fake.requests[0]!.form).toMatchObject({ media_type: 'VIDEO', video_url: 'https://cdn.test/asset-1.mp4?sig=1', text: input.caption });
    await th.upload();
    expect((await th.status(acc, h)).status).toBe('ready');
    expect(await th.publish(acc, h)).toEqual({ externalId: 'thread-42' });
    expect(th.permalink('thread-42')).toBe('https://www.threads.net/@brewline/post/Zz');
    expect(await th.limits(acc)).toEqual({ used: 1, max: 250, resetsAt: null });
  });

  it('metrics: replies count as comments; reposts + quotes + shares as shares', async () => {
    const fake = fakeMeta((r) => (path(r) === '/v1.0/thread-42/insights'
      ? { json: { data: ['views:900', 'likes:40', 'replies:5', 'reposts:2', 'quotes:1', 'shares:3'].map((x) => ({ name: x.split(':')[0], values: [{ value: Number(x.split(':')[1]) }] })) } }
      : undefined));
    expect(await new ThreadsAdapter(cfg, async () => '', fake.fetch).metrics(acc, 'thread-42')).toEqual({ views: 900, likes: 40, comments: 5, shares: 6, watchTimeS: 0, retention: null });
  });
});
