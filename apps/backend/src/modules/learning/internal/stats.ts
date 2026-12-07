// Pure statistics for the learning loop (docs/29 §9). No database, no clock: every function is deterministic given its
// inputs (Thompson sampling takes its random source), so the numbers in a playbook can be checked by hand.
import { HOOK_TYPES, type ContentGoal, type HookType } from '@cf/shared';

export interface Rates { views: number; engagementRate: number; shareRate: number; watchPerView: number }

/**
 * Composite weights per client goal. Reach is log(views) so one viral post does not swamp the rest; it is never the
 * only term (docs/29 §9.2: "never views alone").
 */
export const WEIGHTS: Record<ContentGoal, { reach: number; engagement: number; share: number; watch: number }> = {
  reach: { reach: 0.35, engagement: 0.1, share: 0.35, watch: 0.2 },
  community: { reach: 0.1, engagement: 0.5, share: 0.2, watch: 0.2 },
  conversion: { reach: 0.15, engagement: 0.25, share: 0.2, watch: 0.4 },
};

/** Fewer earlier posts than this on the account = no baseline yet; the outcome is stored with score 0 and not learned from. */
export const MIN_BASELINE = 3;
export const BASELINE_POSTS = 20;
/** Prior strength of the shrinkage: an effect seen on n posts is pulled toward 0 by n / (n + K). */
export const SHRINK_K = 4;
const Z_CAP = 4;

export function ratesOf(m: { views: number; likes: number; comments: number; shares: number; watchTimeS: number }): Rates {
  const v = Math.max(0, m.views);
  return {
    views: v,
    engagementRate: v ? (m.likes + m.comments + m.shares) / v : 0,
    shareRate: v ? m.shares / v : 0,
    watchPerView: v ? m.watchTimeS / v : 0,
  };
}

function meanSd(xs: number[]) {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length - 1));
  return { mean, sd };
}
function z(x: number, xs: number[]) {
  const { mean, sd: raw } = meanSd(xs);
  // A near-flat baseline would turn tiny differences into huge z-scores: the spread is at least 5% of the mean.
  const sd = Math.max(raw, Math.abs(mean) * 0.05);
  if (!(sd > 1e-9)) return 0; // all zeros: nothing to compare against
  return Math.max(-Z_CAP, Math.min(Z_CAP, (x - mean) / sd));
}

/** The post's composite score in standard deviations from the account's own recent posts (0 without a baseline). */
export function compositeScore(post: Rates, baseline: Rates[], goal: ContentGoal): number {
  if (baseline.length < MIN_BASELINE) return 0;
  const w = WEIGHTS[goal];
  const s = w.reach * z(Math.log1p(post.views), baseline.map((b) => Math.log1p(b.views)))
    + w.engagement * z(post.engagementRate, baseline.map((b) => b.engagementRate))
    + w.share * z(post.shareRate, baseline.map((b) => b.shareRate))
    + w.watch * z(post.watchPerView, baseline.map((b) => b.watchPerView));
  return Math.round(s * 1000) / 1000;
}

/** Shrunken (Bayesian, normal prior at 0) mean effect: small groups are pulled toward "no difference". */
export function shrunkMean(scores: number[], k = SHRINK_K) {
  return scores.reduce((a, b) => a + b, 0) / (scores.length + k);
}

export interface Arm { hookType: HookType; mean: number; n: number }

/** Posterior per hook type (mean = shrunken mean, n = posts); types never tried get n = 0, mean 0. */
export function hookArms(rows: { hookType: string | null; score: number }[]): Arm[] {
  return HOOK_TYPES.map((h) => {
    const xs = rows.filter((r) => r.hookType === h).map((r) => r.score);
    return { hookType: h, mean: Math.round(shrunkMean(xs) * 1000) / 1000, n: xs.length };
  });
}

function gaussian(rand: () => number) {
  const u = Math.max(rand(), 1e-12);
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * Thompson sampling over hook types: draw once from each type's posterior N(mean, 1/√(n+K)) and take the best draw.
 * Proven types win most draws; uncertain ones win sometimes, so the system keeps testing (docs/29 §9.3).
 * `experiment` = the draw did not pick the type with the best mean.
 */
export function thompsonPick(arms: Arm[], rand: () => number): { hookType: HookType; experiment: boolean } {
  let best = arms[0]!;
  for (const a of arms) if (a.mean > best.mean || (a.mean === best.mean && a.n > best.n)) best = a;
  let pick = arms[0]!;
  let top = -Infinity;
  for (const a of arms) {
    const draw = a.mean + gaussian(rand) / Math.sqrt(a.n + SHRINK_K);
    if (draw > top) { top = draw; pick = a; }
  }
  return { hookType: pick.hookType, experiment: pick.hookType !== best.hookType };
}

/** A small seeded generator (mulberry32) so a run's pick is repeatable from its id. */
export function seeded(seed: string) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const lengthBucket = (ms: number) => (ms < 20_000 ? 'under 20 s' : ms < 40_000 ? '20–40 s' : ms < 70_000 ? '40–70 s' : 'over 70 s');
export const hourBucket = (h: number) => (h < 6 ? 'night (0–6)' : h < 11 ? 'morning (6–11)' : h < 15 ? 'midday (11–15)' : h < 19 ? 'afternoon (15–19)' : 'evening (19–24)');
export const hashtagBucket = (n: number) => (n === 0 ? 'none' : n <= 3 ? '1–3' : n <= 7 ? '4–7' : '8+');
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Local hour and weekday of an instant in an IANA timezone (falls back to UTC for an unknown zone). */
export function localTime(at: Date, timeZone: string): { hour: number; weekday: number; zone: string } {
  for (const zone of [timeZone, 'UTC']) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(at);
      const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
      const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.find((p) => p.type === 'weekday')?.value ?? 'Sun');
      return { hour, weekday: Math.max(0, weekday), zone };
    } catch { /* unknown zone: try UTC */ }
  }
  return { hour: at.getUTCHours(), weekday: at.getUTCDay(), zone: 'UTC' };
}
