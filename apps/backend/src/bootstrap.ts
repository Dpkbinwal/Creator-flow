import { INestApplication, RequestMethod } from '@nestjs/common';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import cookieParser from 'cookie-parser';
import type { Express, NextFunction, Request, Response } from 'express';
import { isIP } from 'net';
import { SessionsService } from './modules/auth/public';
import { config, cookieSecure, platformTotpRequired } from './platform/config';
import { httpLogger } from './platform/logger';
import { QueueService } from './platform/queues';
import { requestContext } from './platform/request-context';

const BULL_BOARD_PATH = '/api/v1/admin/queues';

export interface ClientIpOptions { trustProxy: string; clientIpHeader?: string }

/** HTTP setup shared by main.ts and the integration tests, so tests exercise the real stack. */
export function configureHttp(app: INestApplication, ip: ClientIpOptions = { trustProxy: config.TRUST_PROXY, clientIpHeader: config.CLIENT_IP_HEADER }) {
  const http = app.getHttpAdapter().getInstance() as Express;
  http.set('etag', false); // we set version ETags ourselves (docs/09 §1)
  // Which proxies may report the client IP (docs/29 B1). Every rate limit, audit IP and the admin IP allow-list read req.ip.
  http.set('trust proxy', trustValue(ip.trustProxy));
  http.disable('x-powered-by');
  if (ip.clientIpHeader) app.use(edgeClientIp(ip.clientIpHeader.toLowerCase()));
  app.use(requestContext);
  app.use(securityHeaders);
  app.use(httpLogger);
  app.use(cookieParser());
  mountBullBoard(app);
  app.setGlobalPrefix('api/v1', { exclude: [{ path: 'health', method: RequestMethod.GET }, { path: 'health/live', method: RequestMethod.GET }, { path: 'health/ready', method: RequestMethod.GET }, { path: 'health/version', method: RequestMethod.GET }] });
  app.enableShutdownHooks();
}

/** Express accepts true/false, a hop count, or a comma list of names/CIDRs; env values arrive as strings. */
export function trustValue(v: string): boolean | number | string {
  const s = v.trim();
  if (s === 'true' || s === 'false') return s === 'true';
  return /^\d+$/.test(s) ? Number(s) : s;
}

/**
 * Uses the edge's client-IP header (e.g. Cloudflare's cf-connecting-ip) when the request came from a trusted proxy.
 * A request straight from the internet can't set it: the direct peer must pass the same "trust proxy" rule.
 */
export function edgeClientIp(header: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const trust = req.app.get('trust proxy fn') as (addr: string, i: number) => boolean;
    const peer = req.socket?.remoteAddress;
    const value = req.headers[header];
    const claimed = typeof value === 'string' ? value.trim() : undefined;
    if (peer && claimed && isIP(claimed) && trust(peer, 0)) Object.defineProperty(req, 'ip', { value: claimed, configurable: true });
    next();
  };
}

/** The few routes that serve HTML (Bull Board, the simulated OAuth consent and "live post" pages) keep their inline styles/scripts. */
const HTML_ROUTES = /^\/api\/v1\/(admin\/queues|social-accounts\/sim-consent\/|sim-platform\/|billing\/sim-checkout\/)/;

/**
 * Baseline security headers on every API response (Phase 9 security check, docs/11). The API answers JSON, so by
 * default nothing may load, frame or submit anything; the HTML routes above only forbid framing.
 */
function securityHeaders(req: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store'); // session data and signed media URLs never sit in browser or shared caches
  res.setHeader('Content-Security-Policy', HTML_ROUTES.test(req.originalUrl) ? "frame-ancestors 'none'" : "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (cookieSecure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains'); // HTTPS deployments only (NFR-SEC-01)
  next();
}

/** Bull Board, platform super admins only (queues hold every tenant's jobs; ADR-010). Express middleware, so it checks the session itself. */
function mountBullBoard(app: INestApplication) {
  const sessions = app.get(SessionsService);
  const adapter = new ExpressAdapter();
  adapter.setBasePath(BULL_BOARD_PATH);
  createBullBoard({ queues: app.get(QueueService).all().map((q) => new BullMQAdapter(q)), serverAdapter: adapter });
  const adminOnly = async (req: Request, res: Response, next: NextFunction) => {
    const s = await sessions.resolve(req.cookies?.cf_session).catch(() => null);
    if (!s) return res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Sign in required.' } });
    if (s.platformRole !== 'superadmin' || s.impersonatorUserId) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Platform admins only.' } });
    const fresh = !!s.platformVerifiedAt && Date.now() - s.platformVerifiedAt.getTime() < 12 * 3600 * 1000;
    if ((platformTotpRequired || s.totpEnabled) && !fresh) return res.status(403).json({ error: { code: 'MFA_REQUIRED', message: 'Open the Admin Panel and enter your authenticator code first.' } });
    next();
  };
  const board = adapter.getRouter() as Express;
  board.disable?.('x-powered-by'); // Bull Board's own Express sub-app would announce "Express" again
  app.use(BULL_BOARD_PATH, adminOnly, board);
}
