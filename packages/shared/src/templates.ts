// docs/29 §7 V10: the Motion template registry. A template is data, not code: a named, versioned set of brand tokens
// (colours, type, motion feel) plus the presets the Motion writer may use. Projects pick a template; every Motion
// scene of the project renders with its tokens and presets, and the scene output records the template version used.
// The presets themselves (the tested, deterministic HTML builders) are listed here with their slots and a sample.
import { z } from 'zod';
import { ASPECT_RATIOS } from './api';
import { MOTION_PRESET_IDS, type MotionPresetId } from './style';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1A2B3C.');

/** Brand tokens as a schema: every field optional; unset fields come from the client's brand kit and approved look. */
export const BrandTokens = z
  .object({
    bg: hex.optional(),
    fg: hex.optional(),
    accent: hex.optional(),
    weight: z.enum(['regular', 'bold', 'black']).optional(),
    case: z.enum(['upper', 'sentence', 'mixed']).optional(),
    fontClass: z.enum(['condensed', 'geometric', 'serif', 'rounded', 'handwritten']).optional(),
    easing: z.enum(['smooth', 'snappy', 'bouncy']).optional(),
    energy: z.enum(['calm', 'medium', 'punchy']).optional(),
  })
  .strict();
export type BrandTokens = z.infer<typeof BrandTokens>;

export const TOKEN_LABEL: Record<keyof BrandTokens, string> = {
  bg: 'Background', fg: 'Text', accent: 'Accent', weight: 'Text weight', case: 'Letter case', fontClass: 'Type style', easing: 'Motion', energy: 'Energy',
};

/** Presets that can draw any scene from its caption alone; a template keeps at least one so no scene is left without. */
export const ALWAYS_FITS: readonly MotionPresetId[] = ['hook', 'kinetic', 'sketch'];

export const TEMPLATE_KEY = z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}$/, 'Lowercase letters, digits and dashes (2–39).');

export const SaveMotionTemplateBody = z
  .object({
    name: z.string().trim().min(2, 'Give it a name.').max(60),
    description: z.string().trim().max(300).nullable().optional(),
    tokens: BrandTokens,
    presets: z.array(z.enum(MOTION_PRESET_IDS)).min(1).max(MOTION_PRESET_IDS.length)
      .refine((xs) => new Set(xs).size === xs.length, 'Each preset once.')
      .refine((xs) => xs.some((p) => ALWAYS_FITS.includes(p)), 'Keep at least one of Hook, Kinetic text or Sketch explainer, so every scene can be drawn.'),
  })
  .strict();
export const CreateMotionTemplateBody = SaveMotionTemplateBody.and(z.object({ key: TEMPLATE_KEY.optional() }));
export type SaveMotionTemplateBody = z.infer<typeof SaveMotionTemplateBody>;

export interface MotionTemplateView {
  id: string;
  key: string;
  version: number;
  name: string;
  description: string | null;
  tokens: BrandTokens;
  presets: MotionPresetId[];
  createdAt: string;
  /** Versions saved so far (this is the latest). */
  versions: number;
  /** Projects that use it. */
  projects: number;
}

export interface MotionPresetInfo { id: MotionPresetId; label: string; slots: string; use: string; sample: Record<string, unknown> }

export const PreviewMotionBody = z
  .object({
    preset: z.enum(MOTION_PRESET_IDS),
    /** The preset's slots; omitted = its sample. */
    slots: z.record(z.unknown()).optional(),
    tokens: BrandTokens.optional(),
    /** Use this client's brand kit for anything the tokens leave unset. */
    clientId: z.string().uuid().optional(),
    aspectRatio: z.enum(ASPECT_RATIOS).optional(),
    durationS: z.number().min(1).max(15).optional(),
  })
  .strict();
export interface MotionPreview { html: string; ok: boolean; problems: string[]; width: number; height: number; durationS: number }
