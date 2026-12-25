// docs/38 §3.7 Hook lab: pure scoring and simulation. No database, no clock (time comes in as hours): a predicted
// score is the learning loop's arm mean for the hook type, mapped to 0–100, plus small, named heuristic adjustments,
// so every number on the card can be checked by hand.
import {
  HOOK_COVER_MAX_WORDS, HOOK_TYPE_LABELS, HOOK_TYPES,
  type HookBasisSource, type HookLabel, type HookMetricsRow, type HookScoreFactor, type HookType, type HookWriterOut,
} from '@cf/shared';
import { seeded } from './stats';

export interface Basis { source: HookBasisSource; n: number; mean: number }

/**
 * Starting points (in the playbook's σ units) before a client or workspace has results for a hook type. Kept small so
 * a handful of real posts outweighs them: concrete numbers and open loops tend to hold short-form viewers a little
 * better than a plain claim.
 */
export const HOOK_PRIORS: Record<HookType, number> = { statistic: 0.15, story: 0.12, question: 0.1, pattern_interrupt: 0.08, how_to: 0.05, bold_claim: 0 };

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const NUMBER_WORDS = /\b(two|three|four|five|six|seven|eight|nine|ten|twelve|twenty|hundred|thousand|million|half|double|triple)\b/i;

/** Words before the first turn (comma, full stop, colon, dash, question or exclamation mark): roughly the first 2 seconds heard. */
export function turnWords(hook: string): number {
  const first = hook.split(/[,.:;!?—–]|\s-\s/)[0] ?? hook;
  return words(first).length || words(hook).length;
}

/** The base: 62 at an average arm, up to ±22 as the arm moves away from the account's usual (tanh keeps it bounded). */
export const baseScore = (mean: number) => Math.round(62 + 22 * Math.tanh(mean / 0.8));

function leadOf(t: HookType, b: Basis): string {
  const label = HOOK_TYPE_LABELS[t];
  if (b.source === 'prior') return `No results for ${label.toLowerCase()} yet, so this starts from a neutral prior`;
  const who = b.source === 'client' ? 'for this client' : 'across this workspace';
  const posts = `${b.n} post${b.n === 1 ? '' : 's'}`;
  const m = b.mean;
  if (Math.abs(m) < 0.05) return `${label} perform about average ${who} (${posts})`;
  const strength = Math.abs(m) >= 0.5 ? 'clearly ' : Math.abs(m) >= 0.15 ? '' : 'slightly ';
  return m > 0 ? `${label} did ${strength}better than usual ${who} (${posts})` : `${label} did ${strength}worse than usual ${who} (${posts})`;
}

/** Predicted score (0–100) for one opening, the factors that make it up, and one sentence saying why. */
export function scoreHook(v: { hookText: string; coverText: string; hookType: HookType }, basis: Basis): { score: number; why: string; factors: HookScoreFactor[] } {
  const base = baseScore(basis.mean);
  const tw = turnWords(v.hookText);
  const turn = tw <= 7 ? 6 : tw <= 10 ? 0 : -Math.min(12, Math.round((tw - 10) * 2));
  const number = /\d/.test(v.hookText) ? 5 : NUMBER_WORDS.test(v.hookText) ? 3 : 0;
  const cw = words(v.coverText).length;
  const cover = cw <= HOOK_COVER_MAX_WORDS ? 4 : -Math.min(10, (cw - HOOK_COVER_MAX_WORDS) * 2);
  const total = words(v.hookText).length;
  const length = total > 16 ? -4 : 0;
  const baseLabel = basis.source === 'client' ? `${HOOK_TYPE_LABELS[v.hookType]} for this client` : basis.source === 'workspace' ? `${HOOK_TYPE_LABELS[v.hookType]} in this workspace` : 'Starting prior (no results yet)';
  const factors: HookScoreFactor[] = [
    { key: 'base', label: baseLabel, points: base },
    { key: 'turn', label: `${tw} word${tw === 1 ? '' : 's'} before the turn`, points: turn },
    { key: 'number', label: number ? 'A number up front' : 'No number', points: number },
    { key: 'cover', label: `Cover: ${cw} word${cw === 1 ? '' : 's'}`, points: cover },
    ...(length ? [{ key: 'length' as const, label: `${total} words in all`, points: length }] : []),
  ];
  const score = clamp(base + turn + number + cover + length, 5, 97);
  // The one heuristic worth saying: the biggest adjustment (a fix to make wins a tie).
  const notes: { pts: number; text: string }[] = [
    { pts: turn, text: turn < 0 ? `${tw} words before the turn; try cutting it to 7` : `the point lands in the first ${tw} words` },
    { pts: number, text: 'a specific number up front' },
    { pts: cover, text: cover < 0 ? `the cover runs ${cw} words; ${HOOK_COVER_MAX_WORDS} or fewer reads at a glance` : 'a cover short enough to read at a glance' },
    { pts: length, text: `${total} words is long for an opening` },
  ].filter((n) => n.pts !== 0).sort((a, b) => Math.abs(b.pts) - Math.abs(a.pts) || a.pts - b.pts);
  const note = notes[0]?.text;
  return { score, factors, why: `${cap(leadOf(v.hookType, basis))}${note ? `; ${note}` : ''}.` };
}

// ───────────────────────── simulated writer ─────────────────────────

export interface WriterInput { hook: string | null; topic: string; title: string; seed: string; guidance: string | null; context: string[] }

/** The topic as a short noun phrase for the simulated rewrites (≤ 7 words, no trailing punctuation). */
function subjectOf(topic: string): string {
  const t = topic.replace(/[.!?:;,]+$/g, '').replace(/\s+/g, ' ').trim() || 'this';
  const w = words(t).slice(0, 7).join(' ');
  return /^[A-Z]{2,}/.test(w) ? w : w.charAt(0).toLowerCase() + w.slice(1);
}

/** Deterministic rewrites, one per hook type: a loss with a number, a question, a curiosity gap. */
export function simulateWriter(i: WriterInput): HookWriterOut {
  const s = subjectOf(i.topic);
  const n = 2 + Math.floor(seeded(i.seed)() * 5);
  return {
    variants: [
      { hookText: `${n} mistakes with ${s} that cost you every week`, coverText: `${n} COSTLY MISTAKES`, hookType: 'statistic' },
      { hookText: `Why does nobody tell you this about ${s}?`, coverText: 'NOBODY TELLS YOU THIS', hookType: 'question' },
      { hookText: `I tried ${s} for a month. Here's what broke`, coverText: 'WHAT BROKE', hookType: 'story' },
    ],
  };
}

// ───────────────────────── simulated live test ─────────────────────────

/** What a test stores per variant: the opening it showed plus its numbers. */
export interface StoredMetrics extends HookMetricsRow { hookText: string; coverText: string; hookType: HookType }

/**
 * Deterministic, plausible numbers for a simulated test after `hours` (no randomness between refreshes): views grow as
 * reach × (1 − e^(−h / 30 h)); the 3-second hold leans on the predicted score with per-variant noise, so the
 * prediction usually but not always wins.
 */
export function simulateMetrics(seed: string, variants: { label: HookLabel; score: number; hookText: string; coverText: string; hookType: HookType; shownAs: string }[], hours: number): StoredMetrics[] {
  return variants.map((v) => {
    const r = seeded(`${seed}:${v.label}`);
    const reach = 900 + r() * 700;
    const views = Math.max(0, Math.round(reach * (1 - Math.exp(-Math.max(0, hours) / 30))));
    const hold3s = Math.round(clamp(0.3 + (v.score / 100) * 0.5 + (r() - 0.5) * 0.12, 0.1, 0.95) * 1000) / 1000;
    const avgWatched = Math.round(clamp(hold3s * 0.7 + (r() - 0.5) * 0.08, 0.05, 0.9) * 1000) / 1000;
    const shares = Math.round(views * (0.004 + hold3s * 0.02));
    return { label: v.label, shownAs: v.shownAs, views, hold3s, avgWatched, shares, hookText: v.hookText, coverText: v.coverText, hookType: v.hookType };
  });
}

/** The variant ahead: best 3-second hold, then average watched; none before there are enough views to tell. */
export function leaderOf(rows: HookMetricsRow[]): HookLabel | null {
  if (rows.reduce((s, r) => s + r.views, 0) < 50) return null;
  return [...rows].sort((a, b) => b.hold3s - a.hold3s || b.avgWatched - a.avgWatched || a.label.localeCompare(b.label))[0]?.label ?? null;
}

/**
 * What a decided test teaches the hook arms: each variant's 3-second hold against the test's own mean, in standard
 * deviations (spread at least 3 points), capped at ±2 and halved, because a split test is a smaller, noisier sample
 * than a post's full outcome. Variants without views teach nothing.
 */
export function testObservations(rows: { hookType: string; views: number; hold3s: number }[]): { hookType: HookType; score: number }[] {
  const seen = rows.filter((r) => r.views > 0 && (HOOK_TYPES as readonly string[]).includes(r.hookType));
  if (seen.length < 2) return [];
  const mean = seen.reduce((s, r) => s + r.hold3s, 0) / seen.length;
  const sd = Math.max(0.03, Math.sqrt(seen.reduce((s, r) => s + (r.hold3s - mean) ** 2, 0) / (seen.length - 1)));
  return seen.map((r) => ({ hookType: r.hookType as HookType, score: Math.round(clamp((r.hold3s - mean) / sd, -2, 2) * 0.5 * 1000) / 1000 }));
}
