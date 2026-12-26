// docs/29 §14.3 / Stage 7: extension contracts. CreatorFlow does not run third-party code yet (that waits for a
// sandbox), but the five extension points are defined now so built-in adapters, partner builds and a later marketplace
// all meet the same versioned interface:
//
//   provider adapter   an AI vendor behind the gateway (text, image, video, speech, transcribe, stock, embed, vision)
//   social connector   a publishing platform (connect, upload, publish, find, metrics)
//   skill package      a versioned prompt with evals (open Agent Skills SKILL.md + a typed sidecar)
//   tool               an action agents and MCP clients can call, bound to one policy action
//   source connector   a content-intelligence source (fetch, extract, cite)
//
// Every extension ships a manifest naming the contract and the contract version it was built against. Compatibility
// follows Activepieces-style semver rules (compatibleWith below): the major must match; the host's minor must be at
// least the extension's minor (hosts only ADD optional members within a major); patch never matters. Breaking a
// contract means a new major, and the host keeps the previous major for one deprecation window (DEPRECATION_DAYS).
import { z } from 'zod';

export const CONTRACT_KINDS = ['provider', 'social', 'skill', 'tool', 'source'] as const;
export type ContractKind = (typeof CONTRACT_KINDS)[number];

/** What this build of CreatorFlow implements, per contract. Bump the minor when adding an optional member. */
export const HOST_CONTRACTS: Record<ContractKind, { current: string; supported: string[] }> = {
  provider: { current: '1.3.0', supported: ['1'] },
  social: { current: '1.1.0', supported: ['1'] },
  skill: { current: '1.1.0', supported: ['1'] },
  tool: { current: '1.0.0', supported: ['1'] },
  source: { current: '1.0.0', supported: ['1'] },
};
/** How long a superseded contract major keeps working after its successor ships. */
export const DEPRECATION_DAYS = 180;

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
export const parseSemver = (v: string): [number, number, number] | null => {
  const m = SEMVER.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/**
 * Whether an extension built against `built` runs on a host implementing `host` of the same contract.
 * Same major, host minor ≥ extension minor; prereleases only match the exact same version.
 */
export function compatibleWith(host: string, built: string): { ok: boolean; reason?: string } {
  const h = parseSemver(host);
  const e = parseSemver(built);
  if (!h || !e) return { ok: false, reason: 'Not a semantic version (major.minor.patch).' };
  if (built.includes('-') && built !== host) return { ok: false, reason: `Prerelease ${built} only runs on host ${built}.` };
  if (h[0] !== e[0]) return { ok: false, reason: `Built for contract ${e[0]}.x; this host implements ${h[0]}.x.` };
  if (h[1] < e[1]) return { ok: false, reason: `Needs contract ${e[0]}.${e[1]} or newer; this host implements ${host}.` };
  return { ok: true };
}

// ───────────────────────── manifest ─────────────────────────

const ID = z.string().regex(/^[a-z0-9][a-z0-9-]{1,48}(\/[a-z0-9][a-z0-9-]{1,48})?$/, 'Use lowercase letters, digits and dashes, optionally vendor/name.');

/** The file every extension ships (creatorflow.extension.json). */
export const ExtensionManifest = z
  .object({
    id: ID,
    name: z.string().trim().min(2).max(80),
    /** The extension's own version (semver). */
    version: z.string().regex(SEMVER, 'Use major.minor.patch.'),
    contract: z.enum(CONTRACT_KINDS),
    /** The contract version it was built and tested against. */
    contractVersion: z.string().regex(SEMVER, 'Use major.minor.patch.'),
    publisher: z.string().trim().min(2).max(80),
    licence: z.object({ spdx: z.string().min(2).max(60), commercialUse: z.boolean(), notes: z.string().max(400).optional() }).strict(),
    /** Outbound hosts it calls. The future sandbox allows only these (SSRF guard as for intel sources). */
    egress: z.array(z.string().regex(/^(\*\.)?[a-z0-9.-]+\.[a-z]{2,}$/i)).max(20).default([]),
    /** Secrets it needs from the workspace (stored encrypted, never shown again), e.g. ["apiKey"]. */
    secrets: z.array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{1,40}$/)).max(10).default([]),
    homepage: z.string().url().optional(),
  })
  .strict();
export type ExtensionManifest = z.infer<typeof ExtensionManifest>;

/** Checks a manifest against this host: schema, contract version, licence for paid production use. */
export function checkManifest(raw: unknown): { ok: true; manifest: ExtensionManifest } | { ok: false; problems: string[] } {
  const p = ExtensionManifest.safeParse(raw);
  if (!p.success) return { ok: false, problems: p.error.issues.map((i) => `${i.path.join('.') || 'manifest'}: ${i.message}`) };
  const m = p.data;
  const host = HOST_CONTRACTS[m.contract];
  const problems: string[] = [];
  const c = compatibleWith(host.current, m.contractVersion);
  if (!c.ok) problems.push(c.reason!);
  if (!host.supported.includes(String(parseSemver(m.contractVersion)?.[0]))) problems.push(`Contract ${m.contract} ${m.contractVersion} is no longer supported.`);
  if (m.contract === 'provider' && !m.licence.commercialUse) problems.push('Provider weights or terms forbid commercial use; it can run in the lab but never in production routes.');
  return problems.length ? { ok: false, problems } : { ok: true, manifest: m };
}

// ───────────────────────── 1. provider adapter (contract provider@1) ─────────────────────────

export type ProviderOperationKind = 'text' | 'image' | 'video' | 'speech' | 'transcribe' | 'stock' | 'embed' | 'vision';

/** What one operation of a provider can do; the router matches requests on these (docs/29 §5.3). */
export interface ProviderOperationV1 {
  kind: ProviderOperationKind;
  features?: {
    references?: number; tools?: boolean; streaming?: boolean; aspect?: string[]; maxDurationS?: number; contextTokens?: number; languages?: string[];
    /** @since 1.3 (docs/34): image takes a style LoRA; video animates a still; video can make sound; price band. */
    lora?: boolean; i2v?: boolean; audio?: boolean; band?: 'budget' | 'mid' | 'top';
  };
  limits?: { rpm?: number; rpd?: number; concurrency?: number; maxBytes?: number };
  /** Price per unit; the gateway turns units into USD for estimates, holds and ai_usage. @since 1.1 */
  price?: { kind: 'free' | 'tokens' | 'per_image' | 'per_1k_chars' | 'per_second' | 'per_minute'; usd?: number; inPerM?: number; outPerM?: number };
}

export interface ProviderCallV1 {
  kind: ProviderOperationKind;
  /** Operation input (prompt, image bytes, text to speak …), validated by the host before the call. */
  input: Record<string, unknown>;
  /** Abort on watchdog, run stop or budget. */
  signal: AbortSignal;
  /** The workspace's secrets named in the manifest. */
  secrets: Record<string, string>;
  /** W3C traceparent to forward to the vendor where it accepts one. @since 1.2 */
  traceparent?: string;
}

export interface ProviderResultV1 {
  output: unknown;
  /** Billed units (tokensIn/tokensOut, images, chars, seconds …). */
  units: Record<string, number>;
  model: string;
}

/** Thrown (as `code`) so the gateway knows whether to fall back, retry or stop. */
export type ProviderErrorCode = 'auth' | 'rate_limited' | 'quota' | 'bad_input' | 'content_refused' | 'unavailable' | 'timeout';

export interface ProviderAdapterV1 {
  readonly id: string;
  readonly vendor: string;
  readonly tier: 'local' | 'cloud_free' | 'cloud_paid';
  readonly operations: ProviderOperationV1[];
  call(req: ProviderCallV1): Promise<ProviderResultV1>;
  /** A cheap request that proves the key works ("Test" on the AI models page). */
  test(secrets: Record<string, string>, signal: AbortSignal): Promise<{ ok: boolean; message?: string }>;
}

// ───────────────────────── 2. social connector (contract social@1) ─────────────────────────

export interface SocialTokensV1 { accessToken: string; refreshToken: string | null; expiresAt: string; scopes: string[] }
export interface SocialAccountV1 { externalId: string; handle: string; displayName: string }
export type SocialRemoteStatusV1 = 'uploading' | 'processing' | 'ready' | 'published' | 'expired' | 'failed' | 'missing';
export interface SocialUploadV1 {
  /** Hidden tag the host puts in the caption so a lost publish can be found again (findByTag). */
  tag: string;
  title: string | null;
  caption: string;
  /** The approved master render, streamed. */
  file: { path: string; bytes: number; mime: 'video/mp4' };
  visibility: 'public' | 'unlisted' | 'private';
  /** Set the platform's AI-generated-content label. */
  synthetic: boolean;
}
export interface SocialMetricsV1 { views: number; likes: number; comments: number; shares: number; watchTimeS: number; retention: number[] | null; saves?: number; follows?: number }

export interface SocialConnectorV1 {
  readonly platform: string;
  /** OAuth scopes requested at connect (reviews approve a fixed list). */
  readonly scopes: string[];
  authorizeUrl(state: string, redirectUri: string): string;
  exchangeCode(code: string, redirectUri: string): Promise<{ tokens: SocialTokensV1; account: SocialAccountV1 }>;
  refresh(account: SocialAccountV1, refreshToken: string | null): Promise<SocialTokensV1>;
  /** Posts used / allowed in the platform's current window. */
  limits(account: SocialAccountV1, tokens: SocialTokensV1): Promise<{ used: number; max: number | null; resetsAt: string | null }>;
  /** Start, send and publish are separate so a crash between them never posts twice (the host keeps the handle). */
  startUpload(account: SocialAccountV1, tokens: SocialTokensV1, input: SocialUploadV1): Promise<{ handle: string }>;
  upload(account: SocialAccountV1, tokens: SocialTokensV1, handle: string, input: SocialUploadV1): Promise<void>;
  status(account: SocialAccountV1, tokens: SocialTokensV1, handle: string): Promise<{ status: SocialRemoteStatusV1; externalId: string | null }>;
  publish(account: SocialAccountV1, tokens: SocialTokensV1, handle: string): Promise<{ externalId: string }>;
  findByTag(account: SocialAccountV1, tokens: SocialTokensV1, tag: string, since: string): Promise<string | null>;
  permalink(externalId: string): string;
  /** Lifetime totals as of a UTC day end; null = the post is gone. @since 1.1 (saves, follows) */
  metrics(account: SocialAccountV1, tokens: SocialTokensV1, externalId: string, dayEnd: string): Promise<SocialMetricsV1 | null>;
}

// ───────────────────────── 3. skill package (contract skill@1) ─────────────────────────

/** The typed sidecar next to SKILL.md (docs/29 §5.4). */
export const SkillSidecarV1 = z
  .object({
    name: ID,
    /** name@major; bumping the major changes the run pin and the step input hash. */
    version: z.string().regex(/^[a-z0-9-]+@\d+$/),
    description: z.string().min(20).max(1024),
    node: z.string().nullable(),
    requiredCapabilities: z.array(z.enum(['text', 'vision', 'embed'])).min(1),
    /** Context the host may give it; anything else is withheld (and recorded). */
    contextProviders: z.array(z.enum(['brand_kit', 'brief', 'style_look', 'prior_outputs', 'playbook', 'sources'])),
    costClass: z.enum(['low', 'medium', 'high']),
    /**
     * JSON Schemas of the input and the structured output. Required for packages from outside this repo; built-in
     * skills carry zod schemas in code (SkillDef.prompt.schema), which CI checks directly.
     */
    inputSchema: z.record(z.unknown()).optional(),
    outputSchema: z.record(z.unknown()).optional(),
    /** Golden cases: input, and the simulated output's checks. At least one. */
    evals: z.array(z.object({ name: z.string().min(2), input: z.record(z.unknown()), expect: z.record(z.unknown()).optional() }).strict()).min(1),
  })
  .strict();
export type SkillSidecarV1 = z.infer<typeof SkillSidecarV1>;

// ───────────────────────── 4. tool (contract tool@1) ─────────────────────────

/** A tool binds to exactly one policy action; its scope and hints come from the policy table, never from the tool. */
export interface ToolV1 {
  name: string;
  title: string;
  description: string;
  /** JSON Schema, `additionalProperties: false`. */
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  /** A policy action name (docs/29 §5.1). Tools for human-only actions are refused at registration. */
  action: string;
  /** Long-running tools return a task id the host can poll (MCP tasks). */
  longRunning?: boolean;
  run(args: Record<string, unknown>, ctx: { workspaceId: string; idempotencyKey?: string; signal: AbortSignal }): Promise<unknown>;
}

// ───────────────────────── 5. source connector (contract source@1) ─────────────────────────

export interface SourceItemV1 {
  /** Stable id within the source (guid, video id, URL), for dedupe. */
  externalId: string;
  url: string;
  title: string;
  publishedAt: string | null;
  /** Plain text for chunking and citation; the host strips markup again. */
  text: string;
  author?: string;
  /** Licence or terms note shown next to citations. */
  rights?: string;
}

export interface SourceConnectorV1 {
  readonly kind: string;
  /** Whether a URL (or handle) belongs to this connector, for auto-detection when someone adds a source. */
  matches(input: string): boolean;
  /** Validate and normalise what the person typed; returns a canonical URL and a display title. */
  resolve(input: string, ctx: { fetch: (url: string) => Promise<{ status: number; body: string; contentType: string }> }): Promise<{ url: string; title: string }>;
  /**
   * New items since the cursor. All network goes through ctx.fetch (the host's SSRF-safe, robots-aware fetcher);
   * a connector never opens sockets itself.
   */
  fetch(source: { url: string; cursor: string | null }, ctx: { fetch: (url: string) => Promise<{ status: number; body: string; contentType: string }>; signal: AbortSignal }): Promise<{ items: SourceItemV1[]; cursor: string | null }>;
  /** Minimum minutes between fetches of one source (the host may wait longer). */
  readonly minIntervalMin: number;
}
