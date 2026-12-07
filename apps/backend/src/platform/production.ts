import { readFileSync } from 'fs';
import path from 'path';
import { aiSimulation, config, cookieSecure, internalApprovalAllowed, motionPreviewOrigin, publishSimulation, webPublicUrl } from './config';

export interface ConfigCheck { key: string; label: string; ok: boolean; detail: string }

/** Values from .env.example, docker-compose.yml and common defaults: never acceptable as production secrets. */
const WEAK = new Set(['creatorflow', 'creatorflow-secret', 'postgres', 'password', 'changeme', 'admin', 'secret', 'root', 'redis', 'minioadmin', 'rustfsadmin']);
const parse = (u: string) => { try { return new URL(u); } catch { return null; } };
const strong = (s: string | null | undefined) => !!s && s.length >= 16 && !WEAK.has(s.toLowerCase());

/**
 * Production configuration checks (go-live checklist, docs/15 §8; NFR-SEC-08). The API and worker refuse to start in
 * production while any of these fail; the Launch page shows the same list in every environment.
 * `ALLOW_SIMULATION_IN_PRODUCTION=true` is for a staging stack only: it lets simulated AI / platforms run there.
 */
/**
 * FR-MOT-04: Motion previews are AI-written HTML. They must load from a host of their own: the app's hostnames carry
 * the session cookie (cookies ignore ports), so the same hostname on another port is not enough. HTTPS too.
 */
export function previewOriginCheck(preview = motionPreviewOrigin, appOrigins = [webPublicUrl, ...config.WEB_ORIGINS.split(',')]): ConfigCheck {
  const p = parse(preview);
  const appHosts = new Set(appOrigins.map((o) => parse(o.trim())?.hostname).filter(Boolean));
  const ok = !!p && p.protocol === 'https:' && !appHosts.has(p.hostname);
  return {
    key: 'preview_origin', label: 'Motion preview origin', ok,
    detail: `Motion previews load from ${preview}: it must be https and a hostname other than the app's (${[...appHosts].join(', ')}). Set MOTION_PREVIEW_ORIGIN`,
  };
}

export function productionChecks(): ConfigCheck[] {
  const db = parse(config.DATABASE_URL);
  const redis = parse(config.REDIS_URL);
  const sims = [aiSimulation && 'AI', publishSimulation && 'publishing'].filter(Boolean) as string[];
  const allowSim = process.env.ALLOW_SIMULATION_IN_PRODUCTION === 'true';
  return [
    { key: 'https', label: 'HTTPS', ok: cookieSecure && webPublicUrl.startsWith('https://'), detail: 'Secure session cookies on and WEB_PUBLIC_URL starts with https://' },
    { key: 'db_password', label: 'Database password', ok: strong(db ? decodeURIComponent(db.password) : null), detail: 'DATABASE_URL has a non-default password of 16+ characters' },
    { key: 'redis_password', label: 'Redis password', ok: strong(redis ? decodeURIComponent(redis.password) : null), detail: 'REDIS_URL carries a password of 16+ characters (requirepass)' },
    { key: 's3_secret', label: 'Storage secret', ok: strong(config.S3_SECRET_KEY), detail: 'S3_SECRET_KEY is not a default and has 16+ characters' },
    { key: 'internal_approval', label: 'Client approval required', ok: !internalApprovalAllowed, detail: 'ALLOW_INTERNAL_APPROVAL is off: only clients approve their videos' },
    {
      key: 'simulation', label: 'Real providers', ok: sims.length === 0 || allowSim,
      detail: sims.length ? `Simulated: ${sims.join(', ')}${allowSim ? ' (allowed: staging)' : ''}. Set AI_SIMULATE=false / PUBLISH_SIMULATE=false with real keys` : 'AI and publishing use real providers',
    },
    {
      key: 'backup_key', label: 'Separate backup key',
      ok: !!config.BACKUP_ENCRYPTION_KEY && config.BACKUP_ENCRYPTION_KEY !== config.ENCRYPTION_KEY,
      detail: 'BACKUP_ENCRYPTION_KEY is set and differs from ENCRYPTION_KEY, so one leaked key does not expose both the data and its backups (docs/29 §4.5)',
    },
    previewOriginCheck(),
    clientIpCheck(),
  ];
}

/**
 * docs/29 B1: in production the API sits behind the web container (and an edge such as Cloudflare), so trusting only
 * loopback makes every user the same IP: login and review rate limits become platform-wide and audit IPs are useless.
 */
export function clientIpCheck(trustProxy = config.TRUST_PROXY): ConfigCheck {
  const v = trustProxy.trim().toLowerCase();
  return {
    key: 'client_ip', label: 'Real client IPs', ok: v !== 'loopback' && v !== 'false' && v !== '',
    detail: `TRUST_PROXY is "${trustProxy}". Set it to the proxy network in front of the API (Docker: "loopback, linklocal, uniquelocal") and CLIENT_IP_HEADER=cf-connecting-ip behind Cloudflare`,
  };
}

/** Called at start-up: in production, any failed check stops the process with the list of problems. */
export function assertProductionReady(): void {
  if (config.NODE_ENV !== 'production') return;
  const bad = productionChecks().filter((c) => !c.ok);
  if (!bad.length) return;
  // eslint-disable-next-line no-console
  console.error(`Refusing to start in production. Fix:\n${bad.map((c) => `  - ${c.label}: ${c.detail}`).join('\n')}`);
  process.exit(1);
}

let pkgVersion = '0.0.0';
try {
  pkgVersion = (JSON.parse(readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')) as { version: string }).version;
} catch { /* bundled without package.json */ }
const startedAt = new Date().toISOString();
/** What is running: shown by GET /health/version and on the Ops / Launch pages (deploy + rollback checks). */
export const buildInfo = () => ({ version: pkgVersion, commit: process.env.GIT_SHA ?? null, environment: config.NODE_ENV, role: config.ROLE, startedAt });
