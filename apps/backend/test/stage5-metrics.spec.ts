/**
 * docs/29 §9.1 metric definitions m2: YouTube Analytics (engaged views, average view %, watch time, subscribers, the
 * audienceWatchRatio curve) when the channel granted yt-analytics.readonly, Instagram reel skip rate / saves / reach,
 * and the composite score learning from hook hold, completion, saves and follows when the account's baseline has them
 * (and scoring exactly as m1 when it does not).
 */
import type { RichMetrics } from '@cf/shared';
import { compositeScore, ratesOf, type Rates } from '../src/modules/learning/internal/stats';
import { YouTubeAdapter, YOUTUBE_SCOPES } from '../src/modules/publishing/internal/youtube';

const counters = (views: number, k = 1) => ({ views, likes: Math.round(views * 0.05 * k), comments: Math.round(views * 0.005 * k), shares: Math.round(views * 0.01 * k), watchTimeS: Math.round(views * 12 * k) });

describe('composite score m2', () => {
  const baseline: Rates[] = [1000, 1200, 900, 1100, 1050].map((v, i) => ratesOf({ ...counters(v), skipRate: 0.3 + i * 0.01, avgViewPct: 40 + i, saves: Math.round(v * 0.005), follows: Math.round(v * 0.001) }));

  it('without rich numbers it scores exactly as m1', () => {
    const plain = [1000, 1200, 900, 1100, 1050].map((v) => ratesOf(counters(v)));
    const post = ratesOf(counters(1500, 1.2));
    expect(post).toMatchObject({ hookHold: null, completion: null, saveRate: null, followRate: null });
    // The m1 formula, by hand: only the four core terms.
    const m1 = compositeScore({ views: post.views, engagementRate: post.engagementRate, shareRate: post.shareRate, watchPerView: post.watchPerView }, plain, 'reach');
    expect(compositeScore(post, plain, 'reach')).toBe(m1);
    // Rich numbers on the post but not in the baseline change nothing either.
    expect(compositeScore(ratesOf({ ...counters(1500, 1.2), skipRate: 0.1 }), plain, 'reach')).toBe(m1);
  });

  it('a better hook (lower skip rate) and more saves raise the score when the baseline has them', () => {
    const same = { ...counters(1050) };
    const weakHook = compositeScore(ratesOf({ ...same, skipRate: 0.6, avgViewPct: 42, saves: 5, follows: 1 }), baseline, 'reach');
    const strongHook = compositeScore(ratesOf({ ...same, skipRate: 0.1, avgViewPct: 42, saves: 5, follows: 1 }), baseline, 'reach');
    expect(strongHook).toBeGreaterThan(weakHook);
    const fewSaves = compositeScore(ratesOf({ ...same, skipRate: 0.32, avgViewPct: 42, saves: 1, follows: 1 }), baseline, 'community');
    const manySaves = compositeScore(ratesOf({ ...same, skipRate: 0.32, avgViewPct: 42, saves: 40, follows: 1 }), baseline, 'community');
    expect(manySaves).toBeGreaterThan(fewSaves);
  });

  it('hook hold and completion fall back to the retention curve; saves are per reach when reach is known', () => {
    const r = ratesOf({ ...counters(1000), retention: [100, 72, 60, 50, 44, 40, 37, 35, 33, 31] });
    expect(r.hookHold).toBeCloseTo(0.72);
    expect(r.completion).toBeCloseTo(0.31);
    expect(ratesOf({ ...counters(1000), skipRate: 0.25, avgViewPct: 55, retention: [100, 10] })).toMatchObject({ hookHold: 0.75, completion: 0.55 });
    expect(ratesOf({ ...counters(1000), saves: 20, reach: 500 }).saveRate).toBeCloseTo(0.04);
  });
});

describe('YouTube Analytics', () => {
  const cfg = { clientId: 'c', clientSecret: 's', redirectUri: 'http://x/cb', dailyUploads: 5 };
  const account = { platform: 'youtube' as const, externalId: 'UC1', displayName: 'Ch', simConfig: null, accessToken: 'at' };
  const http = (routes: (u: URL) => unknown) => (async (input: string | URL) => {
    const u = new URL(String(input));
    const body = routes(u);
    return body === undefined ? new Response(JSON.stringify({ error: { message: 'forbidden', errors: [{ reason: 'insufficientPermissions' }] } }), { status: 403 }) : new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  const stats = { items: [{ statistics: { viewCount: '1000', likeCount: '50', commentCount: '4' } }] };

  it('asks for yt-analytics.readonly', () => {
    expect(YOUTUBE_SCOPES).toContain('https://www.googleapis.com/auth/yt-analytics.readonly');
  });

  it('reads engaged views, watch time, subscribers and the retention curve', async () => {
    const yt = new YouTubeAdapter(cfg, null, http((u) => {
      if (u.pathname.endsWith('/videos')) return stats;
      if (u.hostname === 'youtubeanalytics.googleapis.com') {
        expect(u.searchParams.get('filters')).toBe('video==V1');
        if (u.searchParams.get('dimensions') === 'elapsedVideoTimeRatio') return { columnHeaders: [{ name: 'elapsedVideoTimeRatio' }, { name: 'audienceWatchRatio' }], rows: Array.from({ length: 100 }, (_, i) => [(i + 1) / 100, Math.max(0.2, 1 - i / 100)]) };
        return { columnHeaders: ['engagedViews', 'averageViewPercentage', 'estimatedMinutesWatched', 'shares', 'subscribersGained'].map((name) => ({ name })), rows: [[640, 47.5, 150, 12, 3]] };
      }
      return undefined;
    }));
    const m = await yt.metrics(account, 'V1');
    expect(m).toMatchObject({ views: 1000, likes: 50, comments: 4, shares: 12, watchTimeS: 9000, rich: { engagedViews: 640, avgViewPct: 47.5, follows: 3 } });
    expect(m!.retention).toHaveLength(10);
    expect(m!.retention![0]).toBe(100);
    const rich: RichMetrics = m!.rich!;
    expect(ratesOf({ ...m!, ...rich }).completion).toBeCloseTo(0.475);
  });

  it('without the analytics scope the counters still arrive', async () => {
    const yt = new YouTubeAdapter(cfg, null, http((u) => (u.pathname.endsWith('/videos') ? stats : undefined)));
    expect(await yt.metrics(account, 'V1')).toEqual({ views: 1000, likes: 50, comments: 4, shares: 0, watchTimeS: 0, retention: null });
  });
});

describe('the simulated platforms', () => {
  it('report each platform’s rich numbers, deterministically (Threads has no watch numbers)', async () => {
    const { SimulatedPlatform } = await import('../src/modules/publishing/internal/platforms');
    const { PrismaService } = await import('../src/platform/platform.module');
    const prisma = new PrismaService();
    try {
      const out: Record<string, unknown> = {};
      for (const platform of ['youtube', 'instagram', 'facebook', 'threads'] as const) {
        const ext = `rich-${platform}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        await prisma.simPlatformPost.create({ data: { platform, accountExternalId: 'acc', containerId: ext, externalId: ext, tag: 'cf:t', status: 'published', publishedAt: new Date(Date.now() - 10 * 86_400_000) } });
        const sim = new SimulatedPlatform(platform, prisma, 'http://x');
        const acc = { platform, externalId: 'acc', displayName: 'A', simConfig: null };
        const m = await sim.metrics(acc, ext, new Date());
        expect(await sim.metrics(acc, ext, new Date())).toEqual(m);
        out[platform] = m!.rich;
      }
      expect(out.youtube).toMatchObject({ engagedViews: expect.any(Number), avgViewPct: expect.any(Number), follows: expect.any(Number) });
      expect(out.instagram).toMatchObject({ skipRate: expect.any(Number), saves: expect.any(Number), reach: expect.any(Number) });
      expect(out.facebook).toMatchObject({ avgViewPct: expect.any(Number) });
      expect(out.threads).toEqual({ reach: expect.any(Number) });
    } finally { await prisma.$disconnect(); }
  });
});
