// API contracts (docs/09 §2.1–2.2). Shared by backend (validation) and web (types + forms).
import { z } from 'zod';
import { providerDef } from './ai';
import { CAPTION_STYLE_IDS } from './media';
import { QUALITY_TIERS, VIDEO_STYLE_IDS } from './video-styles';

export const THEME_PREFS = ['system', 'light', 'dark'] as const;
/** Workspace roles, highest first. A route marked @Roles('admin') also admits the owner (rank check). */
export const MEMBER_ROLES = ['owner', 'admin', 'editor'] as const;
/** Roles an admin can grant by invite or role change; ownership moves only by transfer. */
export const ASSIGNABLE_ROLES = ['admin', 'editor'] as const;
/** SaaS operator roles (not workspace roles): support = read-only platform access, superadmin = full. */
export const PLATFORM_ROLES = ['none', 'support', 'superadmin'] as const;
export const WORKSPACE_STATUSES = ['active', 'suspended', 'deleted'] as const;
export const PLATFORMS = ['youtube', 'instagram', 'facebook', 'threads'] as const;
export const RUN_MODES = ['all_local', 'hybrid', 'all_cloud'] as const;
export const PROJECT_STATUSES = ['draft', 'active', 'archived'] as const;
const VIDEO_MODE = z.enum(['cheap', 'motion', 'premium']);

export type MemberRole = (typeof MEMBER_ROLES)[number];
export type PlatformRole = (typeof PLATFORM_ROLES)[number];
export type WorkspaceStatus = (typeof WORKSPACE_STATUSES)[number];
export type Platform = (typeof PLATFORMS)[number];

const name = z.string().trim().min(1).max(200);
const email = z.string().trim().toLowerCase().email().max(320);
const lang = z.string().trim().min(2).max(10);
const tz = z.string().trim().min(1).max(64);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #RRGGBB colour');

// ---------- auth & team ----------
export const LoginBody = z.object({ email, password: z.string().min(1).max(200) });
/** Appearance (Settings → Appearance). A palette has a light and a dark variant; the user picks one for each mode. */
export const PALETTES = ['creatorflow', 'studio', 'canopy', 'current', 'hearth', 'orchid'] as const;
export const UI_FONTS = ['geist', 'inter', 'system'] as const;
export const UI_SCALES = [90, 100, 110, 125] as const;
export const AppearancePrefs = z
  .object({
    lightPalette: z.enum(PALETTES),
    darkPalette: z.enum(PALETTES),
    glass: z.boolean(),
    sidebarPinned: z.boolean(),
    font: z.enum(UI_FONTS),
    scale: z.union([z.literal(90), z.literal(100), z.literal(110), z.literal(125)]),
  })
  .strict();
export type AppearancePrefs = z.infer<typeof AppearancePrefs>;
export const DEFAULT_APPEARANCE: AppearancePrefs = {
  lightPalette: 'creatorflow', darkPalette: 'creatorflow', glass: false, sidebarPinned: false, font: 'geist', scale: 100,
};
export const UpdateMeBody = z
  .object({ name: name.optional(), locale: lang.optional(), themePref: z.enum(THEME_PREFS).optional(), appearance: AppearancePrefs.partial().strict().optional() })
  .strict();
export const InviteBody = z.object({ email, name: name.optional(), role: z.enum(ASSIGNABLE_ROLES) }).strict();
export const UpdateMemberBody = z
  .object({ role: z.enum(ASSIGNABLE_ROLES).optional(), deactivated: z.boolean().optional() })
  .strict();
export const TransferOwnershipBody = z.object({ userId: z.string().uuid() }).strict();

/** New passwords: 12+ chars (docs/11 §3.1, same floor as the seed admin). */
export const newPassword = z.string().min(12, 'Use at least 12 characters.').max(200);
export const SignupBody = z.object({ name, email, password: newPassword, workspaceName: name }).strict();
export const TokenBody = z.object({ token: z.string().min(10).max(200) }).strict();
export const ForgotPasswordBody = z.object({ email }).strict();
export const ResetPasswordBody = z.object({ token: z.string().min(10).max(200), password: newPassword }).strict();
/** Settings → Security (G27). Both need the current password, so a borrowed signed-in tab cannot take the account over. */
export const ChangeEmailBody = z.object({ newEmail: email, password: z.string().min(1).max(200) }).strict();
export const ChangePasswordBody = z.object({ currentPassword: z.string().min(1).max(200), newPassword }).strict();
export interface SessionView {
  id: string;
  createdAt: string;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
  workspaceName: string | null;
  current: boolean;
  support: boolean;
}
/** Accepting an invite: a new account sends name + password; an existing account sends its password (or is signed in). */
export const AcceptInviteBody = z.object({ name: name.optional(), password: z.string().min(1).max(200).optional() }).strict();
export const SwitchWorkspaceBody = z.object({ workspaceId: z.string().uuid() }).strict();
export const CreateWorkspaceBody = z.object({ name }).strict();

// ---------- workspace ----------
export const UpdateWorkspaceBody = z
  .object({
    name: name.optional(),
    timezone: tz.optional(),
    defaultVideoMode: VIDEO_MODE.optional(),
    defaultRunMode: z.enum(RUN_MODES).optional(),
    publishGraceMin: z.number().int().min(0).max(24 * 60).optional(),
    /** docs/35 G23: regenerations allowed per step and run (0 = no limit). */
    maxRegenerations: z.number().int().min(0).max(100).optional(),
  })
  .strict();

// ---------- clients ----------
export const CreateClientBody = z
  .object({
    name,
    contactEmail: email.nullish(),
    language: lang.default('en'),
    timezone: tz.default('UTC'),
    defaultPlatforms: z.array(z.enum(PLATFORMS)).max(4).default([]),
  })
  .strict();
/** FR-NIC-02: a client's locked niche. Runs for the client skip the Niche step and write for this niche. */
export const LockedNiche = z.object({ title: z.string().trim().min(3).max(80), audience: z.string().trim().min(3).max(160) }).strict();
export type LockedNiche = z.infer<typeof LockedNiche>;
export const UpdateClientBody = CreateClientBody.partial()
  .extend({ archived: z.boolean().optional(), lockedNiche: LockedNiche.nullable().optional() })
  .strict();

/**
 * FR-WS-02 brand fonts: bundled with the backend (apps/backend/assets/fonts, SIL OFL 1.1) because renders fetch
 * nothing from the network. The brand kit stores the family in fonts.heading; captions and Motion scenes use it.
 */
export const BRAND_FONTS = [
  { family: 'Poppins', file: 'Poppins-Bold.ttf', label: 'Poppins', kind: 'Geometric sans' },
  { family: 'Archivo Black', file: 'ArchivoBlack-Regular.ttf', label: 'Archivo Black', kind: 'Heavy sans' },
  { family: 'Anton', file: 'Anton-Regular.ttf', label: 'Anton', kind: 'Condensed display' },
  { family: 'Bebas Neue', file: 'BebasNeue-Regular.ttf', label: 'Bebas Neue', kind: 'All-caps display' },
  { family: 'DM Serif Display', file: 'DMSerifDisplay-Regular.ttf', label: 'DM Serif Display', kind: 'Serif display' },
] as const;
export type BrandFont = (typeof BRAND_FONTS)[number];
export const brandFontOf = (family: string | null | undefined): BrandFont | null =>
  BRAND_FONTS.find((f) => f.family.toLowerCase() === (family ?? '').trim().toLowerCase()) ?? null;

export const BrandKitBody = z
  .object({
    colors: z
      .object({ primary: hex.optional(), secondary: hex.optional(), accent: hex.optional(), background: hex.optional(), text: hex.optional() })
      .strict()
      .default({}),
    // heading = the brand font (one of BRAND_FONTS) for captions and Motion; body is kept for reference.
    fonts: z.object({ heading: z.string().max(100).refine((f) => !!brandFontOf(f), 'Pick one of the bundled brand fonts').optional(), body: z.string().max(100).optional() }).strict().default({}),
    tone: z.string().max(500).nullish(),
    bannedWords: z.array(z.string().trim().min(1).max(60)).max(200).default([]),
    defaultVoice: z.string().max(100).nullish(),
    musicStyle: z.string().max(100).nullish(),
    /** docs/26: the default caption style for this client's videos (null = karaoke). */
    captionStyle: z.enum(CAPTION_STYLE_IDS).nullish(),
    /** FR-WS-02: the logo, an image (PNG, JPEG or WebP) uploaded to this workspace's Media Library; null removes it. */
    logoAssetId: z.string().uuid().nullish(),
    /** FR-REN-01: open and close every video on the logo. Left out = unchanged. */
    introOutro: z.boolean().optional(),
  })
  .strict();

// ---------- projects ----------
/**
 * docs/29 §7 V9: the formats a project can render in natively. The project's aspect ratio is its master format (made
 * by the pipeline: image prompts, Motion layout, captions and QC all in that shape); FR-REN-04 extra formats are
 * reframed copies of the master (the whole picture on a blurred fill).
 */
export const ASPECT_RATIOS = ['9x16', '16x9', '1x1'] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];
export const ASPECT_LABEL: Record<AspectRatio, string> = { '9x16': 'Vertical 9:16', '16x9': 'Horizontal 16:9', '1x1': 'Square 1:1' };
/** Pixel size of a format, from the render size's short and long side (1080 and 1920 by default). */
export function formatSize(format: string, short: number, long: number): { width: number; height: number } {
  if (format === '16x9') return { width: long, height: short };
  if (format === '1x1') return { width: short, height: short };
  return { width: short, height: long };
}
/** FR-REN-04: formats a render can also be copied to (any format but the project's own). */
export const EXTRA_FORMATS = ASPECT_RATIOS;
export type ExtraFormat = AspectRatio;
export const CreateProjectBody = z
  .object({
    clientId: z.string().uuid(),
    title: name,
    videoMode: VIDEO_MODE.optional(), // defaults to the workspace default
    platforms: z.array(z.enum(PLATFORMS)).max(4).optional(), // defaults to the client's platforms
    language: lang.optional(),
    publishAt: z.string().datetime().nullish(),
    noFreeTiers: z.boolean().default(false),
    budgetCap: z.number().positive().max(100000).nullish(),
    topic: z.string().trim().min(3).max(300).nullish(), // used when the run has no research step
    // docs/35 G38: made from a client's intel opportunity: unset length/platforms/topic/brief come from it, and it is marked used
    opportunityId: z.string().uuid().optional(),
    targetSeconds: z.number().int().min(15).max(180).optional(), // video length (default 60)
    // docs/23: the shared brief every video and idea in the project is generated for (brand, product, offer, audience)
    brief: z.string().trim().max(4000).nullish(),
    // FR-MOT-02: preferred Motion HTML writer; null = the workspace route (AI models page)
    motionWriter: z.string().refine((id) => !!providerDef(id)?.capabilities.includes('motion_html'), 'Not a Motion HTML writer').nullish(),
    // FR-VID-02: Cheap-mode scenes try a matching stock clip (Pexels/Pixabay) before the Ken Burns still
    stockFootage: z.boolean().optional(),
    // FR-REN-04: also make reframed copies of every render in these formats
    extraFormats: z.array(z.enum(EXTRA_FORMATS)).max(2).refine((xs) => new Set(xs).size === xs.length, 'Each format once').optional(),
    // docs/29 V9: the format the pipeline renders natively (default vertical 9:16)
    aspectRatio: z.enum(ASPECT_RATIOS).optional(),
    // docs/29 V10: the workspace Motion template its Motion scenes use (latest version); null = brand kit and look only
    motionTemplateKey: z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}$/).nullish(),
    // docs/34: the named video style and quality tier new videos use (null = no named style / Standard)
    defaultStyle: z.enum(VIDEO_STYLE_IDS).nullish(),
    defaultQualityTier: z.enum(QUALITY_TIERS).nullish(),
  })
  .strict();
export const UpdateProjectBody = CreateProjectBody.omit({ clientId: true, opportunityId: true })
  .partial()
  .extend({ status: z.enum(PROJECT_STATUSES).optional() })
  .strict();

export const ListQuery = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  clientId: z.string().uuid().optional(),
});

/** Migration 0094: what a project makes. The home dashboard's mode switch (All · Shorts · Story · Audio) filters by it. */
export const PROJECT_KINDS = ['shorts', 'story', 'audio'] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];
/** Kinds a person can make today; the rest are planned (Audio mode: docs/38). */
export const LIVE_PROJECT_KINDS: readonly ProjectKind[] = ['shorts', 'story', 'audio'];
export const ProjectListQuery = ListQuery.extend({ kind: z.enum(PROJECT_KINDS).optional() });
export const DashboardQuery = z.object({ mode: z.enum(PROJECT_KINDS).optional() });

export type LoginInput = z.infer<typeof LoginBody>;
export type CreateClientInput = z.input<typeof CreateClientBody>;
export type CreateProjectInput = z.input<typeof CreateProjectBody>;
export type BrandKitInput = z.input<typeof BrandKitBody>;

// ---------- errors (docs/09 §1) ----------
export type ErrorCode =
  | 'VALIDATION_FAILED' | 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT'
  | 'PRECONDITION_FAILED' | 'INSUFFICIENT_SCOPE' | 'RATE_LIMITED' | 'DEPENDENCY_UNAVAILABLE' | 'INTERNAL'
  | 'RUN_ALREADY_ACTIVE' | 'INVALID_TRANSITION' | 'PRESET_UNAVAILABLE' | 'CLAUDE_CODE_UNAVAILABLE' | 'REVIEW_LINK_INVALID' | 'APPROVAL_REQUIRED'
  // multi-tenant SaaS (ADR-010)
  | 'NO_WORKSPACE' | 'WORKSPACE_SUSPENDED' | 'EMAIL_UNVERIFIED' | 'READ_ONLY' | 'PLAN_LIMIT' | 'CREDITS_NEEDED' | 'INVITE_INVALID' | 'MFA_REQUIRED'
  // docs/35 G23: a loop guard (regenerations per step) was reached
  | 'LIMIT_REACHED'
  // docs/38 §3.2: a link the Clip finder will not download (YouTube and other video sites: upload the file instead)
  | 'SOURCE_UNSUPPORTED'
  // docs/38 §3.4 Dub studio: the source has no approved/final version; a cloned voice without the speaker's consent; a language without a voice
  | 'DUB_SOURCE_NOT_APPROVED' | 'VOICE_CONSENT_REQUIRED' | 'LANGUAGE_UNSUPPORTED';
export interface ApiErrorBody {
  error: { code: ErrorCode; message: string; details?: unknown; requestId?: string };
}

// ---------- client offboarding (G5, NFR-PRV-04) ----------
export const OFFBOARDING_STATUSES = ['exporting', 'ready', 'deleted', 'failed', 'cancelled'] as const;
export type OffboardingStatus = (typeof OFFBOARDING_STATUSES)[number];
/** Deleting needs the client's exact name typed back, so it cannot happen by a stray click. */
export const DeleteClientDataBody = z.object({ confirmName: z.string().trim().min(1).max(200) }).strict();
export interface ClientOffboardingView {
  id: string; clientId: string; clientName: string; status: OffboardingStatus;
  requestedAt: string; dueAt: string; exportedAt: string | null; deletedAt: string | null;
  /** The export zip (records as JSON plus every stored file), while status is ready or deleted. */
  export: { url: string; bytes: number } | null;
  /** Rows per table (export: what the zip holds; after delete: what was removed). */
  counts: Record<string, number> | null;
  error: string | null;
  /** docs/35 G36: "Export data" only: no deletion follows, so no due date applies. */
  exportOnly?: boolean;
}

/** docs/35 G36: a records-only export of the whole workspace (files come with each client's export). */
export interface WorkspaceExportView {
  id: string; status: 'exporting' | 'ready' | 'failed'; requestedAt: string; finishedAt: string | null;
  export: { url: string; bytes: number } | null; counts: Record<string, number> | null; error: string | null;
}
/** docs/35 G36: the owner's pending "Delete workspace" (null = none). */
export interface WorkspaceDeletionView { requestedAt: string; dueAt: string; requestedByName: string | null }
export const DeleteWorkspaceBody = z.object({ confirmName: z.string().min(1).max(200) }).strict();
