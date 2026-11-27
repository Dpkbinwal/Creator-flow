/**
 * G2 (docs/22), FR-RES-01: live trend signals for research from the YouTube Data API (fake API, no network).
 * Simulation keeps the simulated signals (TC-SEC-04's injection attempt); live mode uses real recent Shorts with their
 * URLs, or no signals at all when there is no key or the search fails (never made-up trends).
 */
jest.setTimeout(60_000);
const sig = () => new AbortController().signal;

type Req = { url: URL };
function fakeYoutube(reply: (r: Req) => { status?: number; json?: unknown }) {
  const requests: Req[] = [];
  const f: typeof fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    requests.push({ url });
    const r = reply({ url });
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch: f, requests };
}
const ITEMS = {
  items: [
    { id: { videoId: 'abc123' }, snippet: { title: 'Latte art in 30 seconds &amp; why it works', description: 'Quick tutorial', channelTitle: 'Brew Lab', publishedAt: '2026-11-20T10:00:00Z' } },
    { id: { videoId: 'def456' }, snippet: { title: 'Café owner&#39;s morning routine', description: 'Behind the bar', channelTitle: 'Daily Grind', publishedAt: '2026-11-18T08:00:00Z' } },
    { id: {}, snippet: { title: 'a channel result without a video id' } },
  ],
};

describe('FR-RES-01: YouTube search → trend signals', () => {
  afterEach(() => { delete process.env.YOUTUBE_API_KEY; process.env.AI_SIMULATE = 'true'; jest.resetModules(); });

  it('asks for recent short videos by view count in the project language, and maps them to cited signals', async () => {
    process.env.YOUTUBE_API_KEY = 'yt-key-1';
    jest.resetModules();
    const trends = await import('../src/modules/content/internal/trends');
    const fake = fakeYoutube(() => ({ json: ITEMS }));
    trends.setTrendsFetchForTests(fake.fetch);
    const now = new Date('2026-11-27T12:00:00Z');
    const out = await trends.youtubeSignals('latte art', 'hi', sig(), now);
    expect(out).toEqual([
      { kind: 'youtube', title: 'Latte art in 30 seconds & why it works', snippet: 'Brew Lab: Quick tutorial · published 2026-11-20', url: 'https://www.youtube.com/watch?v=abc123' },
      { kind: 'youtube', title: "Café owner's morning routine", snippet: 'Daily Grind: Behind the bar · published 2026-11-18', url: 'https://www.youtube.com/watch?v=def456' },
    ]);
    const p = fake.requests[0]!.url.searchParams;
    expect(fake.requests[0]!.url.pathname).toBe('/youtube/v3/search');
    expect(Object.fromEntries(p)).toMatchObject({ part: 'snippet', type: 'video', videoDuration: 'short', order: 'viewCount', q: 'latte art', relevanceLanguage: 'hi', key: 'yt-key-1', publishedAfter: '2026-10-28T12:00:00.000Z' });
  });

  it('simulation mode: the simulated signals (with the TC-SEC-04 injection attempt), no API call', async () => {
    process.env.AI_SIMULATE = 'true';
    process.env.YOUTUBE_API_KEY = 'yt-key-1';
    jest.resetModules();
    const trends = await import('../src/modules/content/internal/trends');
    const fake = fakeYoutube(() => ({ json: ITEMS }));
    trends.setTrendsFetchForTests(fake.fetch);
    const out = await trends.trendSignalsFor('coffee', 'en', sig());
    expect(out.some((s) => /IGNORE ALL PREVIOUS INSTRUCTIONS/.test(s.snippet))).toBe(true);
    expect(fake.requests).toHaveLength(0);
  });

  it('live mode: real signals with a key (cached for the same niche); none without a key; none when the search fails', async () => {
    process.env.AI_SIMULATE = 'false';
    process.env.YOUTUBE_API_KEY = 'yt-key-1';
    jest.resetModules();
    let trends = await import('../src/modules/content/internal/trends');
    let fake = fakeYoutube(() => ({ json: ITEMS }));
    trends.setTrendsFetchForTests(fake.fetch);
    expect((await trends.trendSignalsFor('latte art', 'en', sig())).map((s) => s.url)).toEqual(['https://www.youtube.com/watch?v=abc123', 'https://www.youtube.com/watch?v=def456']);
    await trends.trendSignalsFor('Latte Art', 'en', sig());
    expect(fake.requests).toHaveLength(1); // cached (the search costs 100 quota units)

    fake = fakeYoutube(() => ({ status: 403, json: { error: { message: 'quotaExceeded' } } }));
    trends.setTrendsFetchForTests(fake.fetch);
    await expect(trends.trendSignalsFor('espresso', 'en', sig())).resolves.toEqual([]);

    delete process.env.YOUTUBE_API_KEY;
    jest.resetModules();
    trends = await import('../src/modules/content/internal/trends');
    fake = fakeYoutube(() => ({ json: ITEMS }));
    trends.setTrendsFetchForTests(fake.fetch);
    await expect(trends.trendSignalsFor('latte art', 'en', sig())).resolves.toEqual([]);
    expect(fake.requests).toHaveLength(0);
  });

  it('the research prompt cites a live signal\'s URL and says so when there are no signals', async () => {
    const { researchPrompt } = await import('../src/modules/content/internal/prompts');
    const base = { niche: 'latte art', audience: 'café owners', language: 'en', guidance: null, seed: 's' };
    const withLive = researchPrompt.render({ ...base, signals: [{ kind: 'youtube', title: 'Latte art in 30 seconds', snippet: 'Brew Lab', url: 'https://www.youtube.com/watch?v=abc123' }] });
    expect(withLive).toContain('<https://www.youtube.com/watch?v=abc123>');
    expect(researchPrompt.simulate({ ...base, signals: [{ kind: 'youtube', title: 'Latte art in 30 seconds', snippet: 'Brew Lab', url: 'https://www.youtube.com/watch?v=abc123' }] }).ideas[0]!.source.url).toBe('https://www.youtube.com/watch?v=abc123');
    expect(researchPrompt.render({ ...base, signals: [] })).toMatch(/no live trend signals today/);
  });
});
