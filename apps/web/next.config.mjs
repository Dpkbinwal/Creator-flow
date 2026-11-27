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
  async headers() {
    return [{
      source: '/review/:path*',
      headers: [
        { key: 'Referrer-Policy', value: 'no-referrer' },
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        { key: 'Cache-Control', value: 'no-store' },
      ],
    }];
  },
  // Same-origin API: the browser talks to /api/v1 on the web origin, so the session cookie stays
  // first-party (HttpOnly, SameSite=Lax) and no CORS is needed. In production a reverse proxy does this.
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: `${BACKEND}/api/v1/:path*` }];
  },
};
