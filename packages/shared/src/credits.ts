// docs/34 §4: credits on top of plans. Credits pay only for paid style work (Pro / Ultra keyframes and AI-motion
// seconds); a Standard video keeps using the plan's video quota, so the existing billing is unchanged.
// 1 credit = $0.01 retail. A paid call costing `costUsd` (our vendor cost) is charged ceil(costUsd × 100 × markup).
import { z } from 'zod';
import { providerDef } from './ai';
import type { PlanId } from './billing';
import { QUALITY_TIERS, VIDEO_STYLE_IDS, type QualityTier, type RenderLane, type SceneKit, type StyleRoute, type VideoStyleId } from './video-styles';

/** Retail value of one credit (USD). */
export const CREDIT_USD = 0.01;
/** Default markup over vendor cost (2.5 ≈ 60% gross margin). Admin can change it later (docs/34 §4). */
export const CREDIT_MARKUP = 2.5;

/** Credits charged for a paid call that cost us `costUsd`. Rounded up per call; a free call is 0. */
export function creditsFor(costUsd: number, markup = CREDIT_MARKUP): number {
  if (!(costUsd > 0)) return 0;
  return Math.ceil(Math.round(costUsd * 100 * markup * 1e6) / 1e6);
}

/**
 * Credits each plan grants per billing period (proposal, docs/34 §4; owner decision D1). Plan credits expire at the end
 * of the period; purchased packs last PACK_VALID_DAYS. Plan credits are spent first.
 */
export const PLAN_CREDITS: Record<PlanId, number> = { free: 100, starter: 1000, creator: 3000, agency: 12000, enterprise: 12000 };

/**
 * Quality tiers each plan may use (docs/34 §4 plan gating). Free gets a Pro taster (its 100 credits buy one short
 * hero clip); Ultra needs Creator or above. A higher tier asked for on a lower plan is lowered (StyleRoute.downgraded).
 */
export const PLAN_TIERS: Record<PlanId, readonly QualityTier[]> = {
  free: ['standard', 'pro'], starter: ['standard', 'pro'], creator: ['standard', 'pro', 'ultra'], agency: ['standard', 'pro', 'ultra'], enterprise: ['standard', 'pro', 'ultra'],
};
/** The cheapest plan that allows a tier (for upgrade hints). */
export function planForTier(tier: QualityTier): PlanId {
  return (['free', 'starter', 'creator', 'agency', 'enterprise'] as const).find((p) => PLAN_TIERS[p].includes(tier)) ?? 'enterprise';
}

export interface CreditPackDef { id: string; credits: number; priceUsd: number; priceInr: number; label: string }
/** Top-up packs (proposal, docs/34 §4). */
export const CREDIT_PACKS: CreditPackDef[] = [
  { id: 'pack_1k', credits: 1000, priceUsd: 10, priceInr: 899, label: '1,000 credits' },
  { id: 'pack_5k', credits: 5000, priceUsd: 45, priceInr: 3999, label: '5,000 credits' },
  { id: 'pack_20k', credits: 20000, priceUsd: 160, priceInr: 13999, label: '20,000 credits' },
];
export const CREDIT_PACK_IDS = ['pack_1k', 'pack_5k', 'pack_20k'] as const;
export type CreditPackId = (typeof CREDIT_PACK_IDS)[number];
export const creditPack = (id: string) => CREDIT_PACKS.find((p) => p.id === id);
/** Purchased credits stay valid this long. */
export const PACK_VALID_DAYS = 365;

/** Append-only ledger entry kinds. Signed `credits`: + adds to the balance, − takes from it; hold/release move `held`. */
export const CREDIT_LEDGER_KINDS = ['grant', 'expire', 'purchase', 'hold', 'release', 'spend', 'refund', 'adjust'] as const;
export type CreditLedgerKind = (typeof CREDIT_LEDGER_KINDS)[number];

/** GET /credits/wallet */
export interface CreditWalletView {
  planId: PlanId;
  /** Plan credits left this period (expire at planPeriodEnd). */
  planBalance: number;
  /** Purchased credits left (may be negative after a run spent more than it estimated; the next pack pays it back). */
  packBalance: number;
  /** Set aside for runs in progress. */
  held: number;
  /** What a new run can use: planBalance + packBalance − held. */
  available: number;
  planGrant: number;
  planPeriodEnd: string | null;
  tiers: QualityTier[];
  creditUsd: number;
}
export interface CreditLedgerEntryView { id: string; kind: CreditLedgerKind; credits: number; planAfter: number; packAfter: number; heldAfter: number; runId: string | null; packId: string | null; reason: string; createdAt: string }
export interface CreditLedgerPage { entries: CreditLedgerEntryView[]; nextCursor: string | null }
/** details of a 402 CREDITS_NEEDED (the web shows the top-up dialog). */
export interface CreditsNeededDetails { needed: number; available: number; packs: CreditPackDef[] }

// ───────────────────────── estimate (docs/34 §4 flow) ─────────────────────────

/** Average scene length the storyboard aims for; used before the storyboard exists. */
export const EST_SCENE_SECONDS = 5;

export interface StyleEstimate {
  style: string;
  tier: QualityTier;
  requestedTier: QualityTier;
  downgraded: boolean;
  lane: StyleRoute['lane'];
  heroSeconds: number;
  scenes: number;
  /** Our expected vendor cost (USD) of the paid style calls. */
  costUsd: number;
  /** Credits this video is expected to use (0 on Standard: it uses the plan's video quota). */
  credits: number;
  models: { image: string | null; video: string | null };
  perScene: { kind: 'keyframe' | 'hero_clip'; count: number; seconds?: number; credits: number }[];
}

const priceOne = (id: string | undefined, seconds = 0): number => {
  const p = id ? providerDef(id)?.price : undefined;
  if (!p) return 0;
  if (p.kind === 'per_image') return p.usd;
  if (p.kind === 'per_second') return p.usd * seconds;
  if (p.kind === 'per_minute') return (p.usd * seconds) / 60;
  return 0;
};

/**
 * What a styled video is expected to cost in credits. Paid tiers bill every keyframe still (one per scene, on the
 * route's first image model) and the hero seconds (on its first video model). Standard is 0 credits.
 */
export function estimateStyleCredits(route: StyleRoute, durationS: number, markup = CREDIT_MARKUP): StyleEstimate {
  const scenes = Math.max(1, Math.round(Math.max(1, durationS) / EST_SCENE_SECONDS));
  const paid = route.tier !== 'standard';
  const needsStill = route.lane !== 'code';
  const imageId = needsStill ? route.image[0] ?? null : null;
  const videoId = route.lane === 'ai_video' && route.heroSeconds > 0 ? route.video[0] ?? null : null;
  const stillUsd = paid && imageId ? priceOne(imageId) * scenes : 0;
  const clipUsd = paid && videoId ? priceOne(videoId, route.heroSeconds) : 0;
  const perScene: StyleEstimate['perScene'] = [];
  if (stillUsd > 0) perScene.push({ kind: 'keyframe', count: scenes, credits: creditsFor(stillUsd, markup) });
  if (clipUsd > 0) perScene.push({ kind: 'hero_clip', count: Math.max(1, Math.ceil(route.heroSeconds / EST_SCENE_SECONDS)), seconds: route.heroSeconds, credits: creditsFor(clipUsd, markup) });
  return {
    style: route.style, tier: route.tier, requestedTier: route.requestedTier, downgraded: route.downgraded, lane: route.lane, heroSeconds: route.heroSeconds, scenes,
    costUsd: Math.round((stillUsd + clipUsd) * 1e6) / 1e6,
    credits: perScene.reduce((s, x) => s + x.credits, 0),
    models: { image: paid ? imageId : null, video: paid ? videoId : null },
    perScene,
  };
}

// ───────────────────────── request bodies ─────────────────────────

export const CreditLedgerQuery = z.object({ cursor: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).strict();
export type CreditLedgerQuery = z.infer<typeof CreditLedgerQuery>;
/** Super admin: add or take credits by hand (support, goodwill, a refund). */
export const CreditAdjustBody = z.object({ credits: z.number().int().min(-1_000_000).max(1_000_000).refine((n) => n !== 0, 'Must not be 0'), reason: z.string().trim().min(3).max(300) }).strict();
export type CreditAdjustBody = z.infer<typeof CreditAdjustBody>;
/** GET /credits/estimate: what a styled video would cost before it starts (also used by the future mobile app). */
export const StyleEstimateQuery = z.object({
  style: z.enum(VIDEO_STYLE_IDS), tier: z.enum(QUALITY_TIERS).default('standard'),
  durationS: z.coerce.number().int().min(5).max(600).default(60), heroSeconds: z.coerce.number().int().min(0).max(180).optional(),
}).strict();
export type StyleEstimateQuery = z.infer<typeof StyleEstimateQuery>;

/** GET /credits/estimate */
export interface StyleEstimateView extends StyleEstimate { quotaUse: number; available: number; enough: boolean; upgradeTo: PlanId | null }
/** GET /styles */
export interface StyleCatalogItem {
  id: VideoStyleId; label: string; description: string; kit: SceneKit; version: number;
  tiers: Record<QualityTier, { lane: RenderLane; heroSeconds: number; allowed: boolean; estimate60s: number }>;
}
export interface StylesCatalogView { planId: PlanId; tiers: QualityTier[]; allTiers: readonly QualityTier[]; styles: StyleCatalogItem[] }
