/**
 * Real YouTube adapter against a scripted fake of Google's HTTP APIs (no network): OAuth code exchange picks up the
 * channel the person chose, token refresh, resumable upload → processing → publish, crash recovery by tag, statistics,
 * error classification (retryable vs permanent) and the Google-sign-in URL.
 */
import { YouTubeAdapter, YOUTUBE_SCOPES, titleOf } from '../src/modules/publishing/internal/youtube';
import type { AccountRef, UploadInput } from '../src/modules/publishing/internal/platforms';

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
type Reply = { status?: number; json?: unknown; text?: string; headers?: Record<string, string> };

function fakeGoogle(routes: (c: Call) => Reply | undefined) {
  const calls: Call[] = [];
  const http = (async (input: string | URL, init: RequestInit = {}) => {
    const c: Call = { url: String(input), method: init.method ?? 'GET', headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body };
    calls.push(c);
    const r = routes(c) ?? { status: 404, json: { error: { message: 'no route', errors: [{ reason: 'notFound' }] } } };
    const body = r.text ?? (r.json === undefined ? '' : JSON.stringify(r.json));
    return new Response(r.status === 308 || body === '' ? null : body, { status: r.status ?? 200, headers: r.headers });
  }) as unknown as typeof fetch;
  return { http, calls };
}

const cfg = { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'secret', redirectUri: 'https://app.example/api/v1/social-accounts/callback/youtube', dailyUploads: 6 };
const account: AccountRef = { platform: 'youtube', externalId: 'UC123', displayName: 'Acme', simConfig: null, accessToken: 'ya29.token' };
const input: UploadInput = { tag: 'cf:abc123', title: null, caption: 'Café owners: 3 tips <wow>\nMore text\ncf:abc123', assetId: 'a', bytes: Buffer.from('0123456789'), visibility: 'unlisted', synthetic: true };

describe('YouTube adapter', () => {
  it('sends people to Google sign-in with offline access, account chooser and the two scopes', () => {
    const yt = new YouTubeAdapter(cfg, null, fakeGoogle(() => undefined).http);
    const u = new URL(yt.authorizeUrl('state-1'));
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('prompt')).toContain('select_account');
    expect(u.searchParams.get('scope')).toBe(YOUTUBE_SCOPES.join(' '));
    expect(u.searchParams.get('redirect_uri')).toBe(cfg.redirectUri);
    expect(u.searchParams.get('state')).toBe('state-1');
  });

  it('exchanges the code and connects the channel the person picked (name + handle)', async () => {
    const g = fakeGoogle((c) => {
      if (c.url.startsWith('https://oauth2.googleapis.com/token')) return { json: { access_token: 'at1', refresh_token: 'rt1', expires_in: 3599, scope: YOUTUBE_SCOPES.join(' ') } };
      if (c.url.includes('/channels?part=snippet&mine=true')) return { json: { items: [{ id: 'UCreal', snippet: { title: 'Meera Cooks', customUrl: '@meeracooks' } }] } };
      return undefined;
    });
    const r = await new YouTubeAdapter(cfg, null, g.http).exchangeCode('4/0Acode');
    expect(r).toMatchObject({ externalId: 'UCreal', displayName: 'Meera Cooks', handle: '@meeracooks', tokens: { accessToken: 'at1', refreshToken: 'rt1' } });
    expect(String(g.calls[0]!.body)).toContain('grant_type=authorization_code');
    expect(g.calls[1]!.headers.authorization).toBe('Bearer at1');
  });

  it('refuses a Google account without a channel, or without the upload permission', async () => {
    const noChannel = fakeGoogle((c) => (c.url.includes('token') ? { json: { access_token: 'a', expires_in: 3600, scope: YOUTUBE_SCOPES.join(' ') } } : { json: { items: [] } }));
    await expect(new YouTubeAdapter(cfg, null, noChannel.http).exchangeCode('c')).rejects.toThrow(/no YouTube channel/);
    const noUpload = fakeGoogle(() => ({ json: { access_token: 'a', expires_in: 3600, scope: YOUTUBE_SCOPES[1] } }));
    await expect(new YouTubeAdapter(cfg, null, noUpload.http).exchangeCode('c')).rejects.toThrow(/upload videos was not granted/);
  });

  it('refreshes the access token and keeps the refresh token; a revoked grant is permanent (reconnect)', async () => {
    const ok = fakeGoogle(() => ({ json: { access_token: 'at2', expires_in: 3600 } }));
    expect(await new YouTubeAdapter(cfg, null, ok.http).refresh(account, 'rt1')).toMatchObject({ accessToken: 'at2', refreshToken: 'rt1' });
    const revoked = fakeGoogle(() => ({ status: 400, json: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } }));
    await expect(new YouTubeAdapter(cfg, null, revoked.http).refresh(account, 'rt1')).rejects.toMatchObject({ errorClass: 'PermanentError' });
  });

  it('uploads resumably: session (handle) → bytes → processing → ready → live video id and Shorts link', async () => {
    let processed = false;
    const g = fakeGoogle((c) => {
      if (c.method === 'POST' && c.url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable')) return { headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=UP1' } };
      if (c.url.includes('upload_id=UP1') && c.method === 'PUT') return { json: { id: 'VID1' } };
      if (c.url.includes('/videos?part=status&id=VID1')) return { json: { items: [{ status: { uploadStatus: processed ? 'processed' : 'uploaded' } }] } };
      return undefined;
    });
    const yt = new YouTubeAdapter(cfg, null, g.http);
    const h = await yt.startUpload(account, input);
    expect(h).toEqual({ uploadUri: expect.stringContaining('upload_id=UP1'), containerId: 'UP1' });
    const meta = JSON.parse(String(g.calls[0]!.body));
    expect(meta.snippet.title).toBe('Café owners: 3 tips wow'); // < > stripped
    expect(meta.snippet.description).toContain('cf:abc123'); // the recovery tag travels in the description
    expect(meta.status).toEqual({ privacyStatus: 'unlisted', selfDeclaredMadeForKids: false, containsSyntheticMedia: true });
    expect(g.calls[0]!.headers['x-upload-content-length']).toBe('10');

    await yt.upload(account, h, input);
    expect(await yt.status(account, h)).toEqual({ status: 'processing', externalId: 'VID1' });
    processed = true;
    expect(await yt.status(account, h)).toEqual({ status: 'ready', externalId: 'VID1' });
    expect(await yt.publish(account, h)).toEqual({ externalId: 'VID1' });
    expect(yt.permalink('VID1')).toBe('https://www.youtube.com/shorts/VID1');
  });

  it('after a crash (fresh process) asks the upload session for the video; a dead session is "expired"', async () => {
    const g = fakeGoogle((c) => {
      if (c.url.includes('upload_id=UP2') && c.headers['content-range'] === 'bytes */*') return { status: 308 };
      if (c.url.includes('upload_id=UP3') && c.headers['content-range'] === 'bytes */*') return { json: { id: 'VID3' } };
      if (c.url.includes('/videos?part=status&id=VID3')) return { json: { items: [{ status: { uploadStatus: 'processed' } }] } };
      if (c.url.includes('upload_id=UP4')) return { status: 404, text: 'Not Found' };
      return undefined;
    });
    const yt = new YouTubeAdapter(cfg, null, g.http);
    const h = (id: string) => ({ uploadUri: `https://www.googleapis.com/upload/youtube/v3/videos?upload_id=${id}`, containerId: id });
    expect((await yt.status(account, h('UP2'))).status).toBe('uploading');
    expect(await yt.status(account, h('UP3'))).toEqual({ status: 'ready', externalId: 'VID3' });
    expect((await yt.status(account, h('UP4'))).status).toBe('expired');
  });

  it('finds a post by its hidden tag in the channel uploads (no duplicate upload after a lost handle)', async () => {
    const g = fakeGoogle((c) => {
      if (c.url.includes('/channels?part=contentDetails')) return { json: { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UUabc' } } }] } };
      if (c.url.includes('/playlistItems')) return { json: { items: [{ snippet: { description: 'other', resourceId: { videoId: 'X' } } }, { snippet: { description: 'hello\ncf:abc123', resourceId: { videoId: 'VIDT' } } }] } };
      return undefined;
    });
    const yt = new YouTubeAdapter(cfg, null, g.http);
    expect(await yt.findByTag(account, 'cf:abc123')).toBe('VIDT');
    expect(await yt.findByTag(account, 'cf:none')).toBeNull();
  });

  it('reads statistics; a deleted video is null; quota and server errors are classified', async () => {
    const g = fakeGoogle((c) => {
      if (c.url.includes('id=VIDS')) return { json: { items: [{ statistics: { viewCount: '1200', likeCount: '45', commentCount: '6' } }] } };
      if (c.url.includes('id=GONE')) return { json: { items: [] } };
      if (c.url.includes('id=QUOTA')) return { status: 403, json: { error: { message: 'quota', errors: [{ reason: 'quotaExceeded' }] } } };
      if (c.url.includes('id=DOWN')) return { status: 503, json: { error: { message: 'backend', errors: [{ reason: 'backendError' }] } } };
      return undefined;
    });
    const yt = new YouTubeAdapter(cfg, null, g.http);
    expect(await yt.metrics(account, 'VIDS')).toEqual({ views: 1200, likes: 45, comments: 6, shares: 0, watchTimeS: 0, retention: null });
    expect(await yt.metrics(account, 'GONE')).toBeNull();
    await expect(yt.metrics(account, 'QUOTA')).rejects.toMatchObject({ errorClass: 'QuotaError', publishClass: 'quota_hold', message: expect.stringMatching(/quotaExceeded/) }); // docs/29 §10.1 #1: wait for the reset
    await expect(yt.metrics(account, 'DOWN')).rejects.toMatchObject({ errorClass: 'TransientError' });
    await expect(yt.metrics({ ...account, accessToken: null }, 'VIDS')).rejects.toThrow(/no access token/);
  });

  it('titles: the post title wins; otherwise the first caption line, max 100 characters', () => {
    expect(titleOf({ title: 'My <b>title</b>', caption: 'x' })).toBe('My btitle/b');
    expect(titleOf({ title: null, caption: `${'a'.repeat(150)}\nsecond` })).toHaveLength(100);
    expect(titleOf({ title: '  ', caption: '' })).toBe('Untitled');
  });
});
