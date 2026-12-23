import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';

// One .env for the whole repo: take ONLY the web keys from the root .env (never the backend's secrets). A value already
// in the environment, or in apps/web/.env.local (Next loads it itself), wins. Absent in Docker builds: build args apply.
const WEB_KEYS = ['BACKEND_URL', 'NEXT_PUBLIC_WS_URL', 'NEXT_PUBLIC_CONTACT_EMAIL', 'NEXT_PUBLIC_DOCS_URL', 'NEXT_DIST_DIR'];
const rootEnv = resolve(dirname(fileURLToPath(import.meta.url)), '../../.env');
if (existsSync(rootEnv)) {
  const vars = parse(readFileSync(rootEnv));
  for (const k of WEB_KEYS) if (process.env[k] === undefined && vars[k]) process.env[k] = vars[k];
}

/** @type {import('next').NextConfig} */
const BACKEND = process.env.BACKEND_URL ?? 'http://localhost:4000';

export default {
  transpilePackages: ['@cf/shared'],
  // A second server (e.g. a preview on another port) can build into its own folder without clobbering .next.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  poweredByHeader: false,
  // The rewrite proxy below gives up after 30 s by default; "Back up now" and "Run restore drill" (Ops) answer only when
  // they finish (10–60 s, longer on a big database). The Ops page also polls the lists if the connection drops anyway.
  experimental: { proxyTimeout: 300_000 },
  // The review portal carries a secret token in its URL: never leak it as a Referer, never cache or index the page.
  // docs/35 G14: the client results report (/report/<token>) is the same kind of page.
  async headers() {
    const secret = [
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      { key: 'Cache-Control', value: 'no-store' },
    ];
    return [{ source: '/review/:path*', headers: secret }, { source: '/report/:path*', headers: secret }];
  },
  // Same-origin API: the browser talks to /api/v1 on the web origin, so the session cookie stays
  // first-party (HttpOnly, SameSite=Lax) and no CORS is needed. In production a reverse proxy does this.
  async rewrites() {
    return [
      { source: '/api/v1/:path*', destination: `${BACKEND}/api/v1/:path*` },
      // docs/29 §6.2: OAuth discovery for MCP clients (RFC 9728 protected resource, RFC 8414 authorization server).
      { source: '/.well-known/oauth-protected-resource', destination: `${BACKEND}/api/v1/oauth/metadata/resource` },
      { source: '/.well-known/oauth-protected-resource/:path*', destination: `${BACKEND}/api/v1/oauth/metadata/resource` },
      { source: '/.well-known/oauth-authorization-server', destination: `${BACKEND}/api/v1/oauth/metadata/server` },
      { source: '/.well-known/oauth-authorization-server/:path*', destination: `${BACKEND}/api/v1/oauth/metadata/server` },
    ];
  },
};
