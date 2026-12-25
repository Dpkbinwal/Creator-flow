// docs/38 §3.7 Hook lab: three openings (spoken hook + cover text) for one video, scored before posting by the
// learning loop, then tested on real viewers. Live split tests need platform features that are not approved yet
// (Instagram trial reels, YouTube Test & Compare), so tests are simulated and say so.
import { z } from 'zod';
import { HOOK_TYPES, type HookType } from './content';

export const HOOK_LABELS = ['A', 'B', 'C'] as const;
export type HookLabel = (typeof HOOK_LABELS)[number];
export const HOOK_TEST_STATUSES = ['draft', 'running', 'decided'] as const;
export type HookTestStatus = (typeof HOOK_TEST_STATUSES)[number];

/** A test picks its winner on its own after this long (auto-pick on) … */
export const HOOK_AUTO_PICK_HOURS = 48;
/** … or once the variants together have this many views. */
export const HOOK_AUTO_PICK_VIEWS = 2000;
/** Simulated tests run on a fast clock so a demo finishes in under an hour: one real minute counts as this many minutes. */
export const HOOK_SIM_TIME_SCALE = 60;
/** Cover text reads at a glance up to this many words. */
export const HOOK_COVER_MAX_WORDS = 5;

/** Short names per hook type for chips ("Question", "Statistic" …). */
export const HOOK_TYPE_SHORT: Record<HookType, string> = {
  question: 'Question', bold_claim: 'Bold claim', statistic: 'Number', pattern_interrupt: 'Pattern interrupt', story: 'Curiosity', how_to: 'How-to',
};

/** One part of a predicted score: the learning-loop base, or a heuristic adjustment (points, signed). */
export interface HookScoreFactor { key: 'base' | 'turn' | 'number' | 'cover' | 'length'; label: string; points: number }
/** Where the base of the score came from: this client's own posts, the workspace's, or a starting prior. */
export type HookBasisSource = 'client' | 'workspace' | 'prior';

export interface HookVariantView {
  label: HookLabel;
  hookText: string;
  coverText: string;
  hookType: HookType;
  hookTypeLabel: string;
  score: number;
  why: string;
  factors: HookScoreFactor[];
  basis: { source: HookBasisSource; n: number; mean: number };
  coverAssetId: string | null;
  coverUrl: string | null;
  scriptVersion: number | null;
  simulated: boolean;
  createdAt: string;
}

export interface HookMetricsRow {
  label: HookLabel;
  /** How the opening is shown during the test: "Main post", "Trial reel", "Test & Compare". */
  shownAs: string;
  views: number;
  /** Share of viewers still watching after 3 seconds (0–1). */
  hold3s: number;
  /** Average share of the video watched (0–1). */
  avgWatched: number;
  shares: number;
}

export interface HookTestView {
  id: string;
  status: HookTestStatus;
  startedAt: string | null;
  decidedAt: string | null;
  /** Hours the test has been live (simulated tests: on the fast clock). */
  hoursIn: number;
  totalViews: number;
  winnerLabel: HookLabel | null;
  decidedBy: 'manual' | 'auto' | null;
  /** The variant ahead right now (best 3-second hold, then average watched). */
  leader: HookLabel | null;
  autoPick: boolean;
  /** When auto-pick will decide at the latest (null = off or decided). */
  autoPickAt: string | null;
  simulated: boolean;
  appliedScriptVersion: number | null;
  metrics: HookMetricsRow[];
}

export interface HookLabView {
  videoId: string;
  projectId: string;
  /** The video's newest still (the cover preview background); null before the first render. */
  thumbUrl: string | null;
  /** The opening line of the newest script, null without a script. */
  currentHook: string | null;
  scriptVersion: number | null;
  /** Why openings cannot be written yet (no script), else null. */
  blocked: string | null;
  /** Variants, best predicted score first. */
  variants: HookVariantView[];
  /** The test of these variants (running or decided), null before one is started. */
  test: HookTestView | null;
  /** True when every split test is simulated (no platform access yet). */
  simulatedTests: boolean;
}

export const GenerateHooksBody = z.object({ guidance: z.string().trim().max(200).optional() }).strict();
export type GenerateHooksBody = z.infer<typeof GenerateHooksBody>;

export const EditHookVariantBody = z.object({
  hookText: z.string().trim().min(3).max(200).optional(),
  coverText: z.string().trim().min(1).max(60).optional(),
  hookType: z.enum(HOOK_TYPES).optional(),
  coverAssetId: z.string().uuid().nullable().optional(),
}).strict();
export type EditHookVariantBody = z.infer<typeof EditHookVariantBody>;

export const StartHookTestBody = z.object({ autoPick: z.boolean().default(true) }).strict();
export type StartHookTestBody = z.input<typeof StartHookTestBody>;

export const PatchHookTestBody = z.object({ autoPick: z.boolean() }).strict();
export type PatchHookTestBody = z.infer<typeof PatchHookTestBody>;

export const PickHookWinnerBody = z.object({
  label: z.enum(HOOK_LABELS),
  /** Also re-voice the video from the new script (a regeneration of the voice step; counts toward the regen limit). */
  rerender: z.boolean().default(false),
}).strict();
export type PickHookWinnerBody = z.input<typeof PickHookWinnerBody>;

export interface PickHookWinnerResult {
  view: HookLabView;
  /** What happened to the script and the render. */
  applied: { scriptVersion: number | null; note: string | null };
  rerender: { started: boolean; message: string } | null;
}

/** Model output of the hook writer: three openings, each a different hook type. */
export const HookWriterOut = z.object({
  variants: z.array(z.object({
    hookText: z.string().trim().min(3).max(200),
    coverText: z.string().trim().min(1).max(60),
    hookType: z.enum(HOOK_TYPES),
  })).length(3),
});
export type HookWriterOut = z.infer<typeof HookWriterOut>;
