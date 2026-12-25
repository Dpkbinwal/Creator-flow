// Product to ad (docs/38 §3.3): a product page read into a brief (facts, claims, the real photos), ad variants written
// per angle from it, and a kept variant made into a video (its script saved, a run started with the photos as scenes).
import { z } from 'zod';

export const AD_ANGLES = ['problem', 'story', 'unboxing', 'compare', 'offer'] as const;
export type AdAngle = (typeof AD_ANGLES)[number];
export const AD_ANGLE_LABELS: Record<AdAngle, string> = {
  problem: 'Problem to fix', story: 'Customer story', unboxing: 'Unboxing', compare: 'Side by side', offer: 'Offer',
};
export const AD_LENGTHS = [15, 30, 45] as const;
export type AdLength = (typeof AD_LENGTHS)[number];
/** Script scenes per ad length (one line each; the first is the hook, the last the call to action). */
export const AD_SCENES: Record<AdLength, number> = { 15: 4, 30: 6, 45: 8 };
/** At most this many product photos are imported from a page. */
export const MAX_BRIEF_IMAGES = 6;
export const MAX_BRIEF_CLAIMS = 8;
export const BRIEF_STATUSES = ['queued', 'reading', 'ready', 'failed'] as const;
export type BriefStatus = (typeof BRIEF_STATUSES)[number];
/** Where the product facts came from: schema.org JSON-LD, Open Graph tags, or the page's title and text only. */
export type BriefSource = 'json-ld' | 'open-graph' | 'html';
/** The pipeline steps a made ad runs (no niche, research or script: the variant is the script). */
export const AD_RUN_NODES = ['start', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'] as const;

/** "shop.example.com/x" is read as https://shop.example.com/x. */
const pageUrl = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() && !/^[a-z][a-z0-9+.-]*:\/\//i.test(v.trim()) ? `https://${v.trim()}` : v),
  z.string().trim().url('Enter the product page address, e.g. https://shop.example.com/product').max(2000),
);

export const CreateBriefBody = z.object({ url: pageUrl, clientId: z.string().uuid() }).strict();
export type CreateBriefBody = z.infer<typeof CreateBriefBody>;

export const BriefsQuery = z.object({ clientId: z.string().uuid().optional() }).strict();

const claim = z.string().trim().min(2, 'A claim needs a few words').max(200);
export const PatchBriefBody = z.object({ claims: z.array(claim).max(MAX_BRIEF_CLAIMS) }).strict();
export type PatchBriefBody = z.infer<typeof PatchBriefBody>;

export const GenerateVariantsBody = z.object({
  angles: z.array(z.enum(AD_ANGLES)).min(1, 'Pick at least one angle').max(AD_ANGLES.length).refine((xs) => new Set(xs).size === xs.length, 'Each angle once'),
  lengthSec: z.union([z.literal(15), z.literal(30), z.literal(45)]),
  /** A real customer review for "Customer story". Without one, that variant is labelled a dramatisation. */
  reviewText: z.string().trim().min(10, 'Paste the whole review').max(1000).optional(),
}).strict();
export type GenerateVariantsBody = z.infer<typeof GenerateVariantsBody>;

export const KeepVariantBody = z.object({ kept: z.boolean() }).strict();
export const MakeAdsBody = z.object({ projectId: z.string().uuid() }).strict();
export type MakeAdsBody = z.infer<typeof MakeAdsBody>;

export interface AdLine {
  text: string;
  caption: string;
  /** Which brief photo this scene shows (index into the brief's images); null = the pipeline draws the scene. */
  imageIndex: number | null;
}

export interface AdVariantView {
  id: string;
  briefId: string;
  angle: AdAngle;
  hook: string;
  /** Short on-screen text for the cover (the first scene's caption). */
  cover: string;
  style: string;
  lengthSec: AdLength;
  lines: AdLine[];
  kept: boolean;
  reviewText: string | null;
  /** A customer story written without a real review: shown and posted as a dramatisation. */
  dramatised: boolean;
  videoId: string | null;
  runId: string | null;
  createdAt: string;
}

export interface BriefImage { assetId: string; url: string }

export interface BriefSummary {
  id: string;
  clientId: string;
  clientName: string;
  url: string;
  title: string | null;
  status: BriefStatus;
  imageUrl: string | null;
  variants: number;
  kept: number;
  made: number;
  createdAt: string;
}

export interface BriefView {
  id: string;
  clientId: string;
  clientName: string;
  url: string;
  finalUrl: string | null;
  title: string | null;
  description: string | null;
  price: string | null;
  currency: string | null;
  brand: string | null;
  claims: string[];
  claimsEdited: boolean;
  images: BriefImage[];
  /** Photos the page listed (more than were imported when it had over MAX_BRIEF_IMAGES, fewer when some were refused). */
  imagesFound: number;
  source: BriefSource | null;
  status: BriefStatus;
  error: string | null;
  brandKit: { tone: string | null; bannedWords: string[]; accent: string | null; hasLogo: boolean } | null;
  variants: AdVariantView[];
  createdAt: string;
  updatedAt: string;
}

export interface MadeAd { variantId: string; videoId: string | null; runId: string | null; error: string | null }
export interface MakeAdsResult { results: MadeAd[]; brief: BriefView }

/** "1299" + "INR" → "₹1,299"; unknown currencies keep their code. */
export function formatPrice(price: string | null, currency: string | null): string | null {
  if (!price) return null;
  const n = Number(price);
  if (!Number.isFinite(n)) return currency ? `${price} ${currency}` : price;
  try {
    return new Intl.NumberFormat('en-IN', currency ? { style: 'currency', currency, maximumFractionDigits: n % 1 ? 2 : 0 } : { maximumFractionDigits: 2 }).format(n);
  } catch {
    return currency ? `${price} ${currency}` : price;
  }
}
