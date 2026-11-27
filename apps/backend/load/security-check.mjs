/**
 * Phase 9 security checks against the real built API (docs/11, docs/12 TC-SEC-*). Run AFTER load/run-load.mjs: it reuses
 * the load-test data in `creatorflow_chaos` (admin, approvals, published simulated posts).
 *
 * Usage (from apps/backend): node load/security-check.mjs      → prints a JSON summary, writes load/logs/security.json
 * Starts its own API processes (ROLE=api) on :4102 (development) and :4103 (NODE_ENV=production) and kills them after.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pg = require('pg');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, '..');
require('dotenv').config({ path: path.resolve(BACKEND, '../../.env') });
const LOAD_DB = process.env.DATABASE_URL.replace(/\/creatorflow(\?|$)/, '/creatorflow_chaos$1');
const EMAIL = 'load-admin@load.local';
const PW = 'load-test-password-1';
const PREFIX = `cfsec-${randomBytes(3).toString('hex')}`;
const LOG = fs.createWriteStream(path.join(HERE, 'logs', 'security-api.log'), { flags: 'w' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];

async function startApi(port, extra = {}) {
  const child = spawn(process.execPath, [path.join(BACKEND, 'dist', 'main.js')], {
    cwd: BACKEND, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'development', ROLE: 'api', PORT: String(port), DATABASE_URL: LOAD_DB, QUEUE_PREFIX: PREFIX, LOCAL_VOICE: 'sim', PUBLISH_SIMULATE: 'true', AI_SIMULATE: 'true', LOG_LEVEL: 'info', ...extra },
  });
  const p = { child, exited: false };
  procs.push(p);
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => LOG.write(`:${port} ${d}`));
  child.on('exit', () => { p.exited = true; });
  for (let i = 0; i < 240; i++) {
    if (p.exited) throw new Error(`API :${port} died at startup`);
    try { if ((await fetch(`http://localhost:${port}/health`)).ok) return p; } catch { /* not yet */ }
    await sleep(250);
  }
  throw new Error(`API :${port} not healthy`);
}

let ipSeq = 0;
const freshIp = () => `10.77.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;
async function req(base, method, url, { body, cookie, csrf, ip, headers = {}, redirect = 'manual' } = {}) {
  const h = { 'content-type': 'application/json', 'x-forwarded-for': ip ?? freshIp(), ...headers };
  if (cookie) h.cookie = cookie;
  if (csrf) h['x-csrf-token'] = csrf;
  const r = await fetch(`${base}${url}`, { method, headers: h, redirect, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, headers: r.headers, text, json };
}
async function login(base) {
  const r = await req(base, 'POST', '/api/v1/auth/login', { body: { email: EMAIL, password: PW } });
  if (r.status !== 200) throw new Error(`login ${r.status} ${r.text.slice(0, 200)}`);
  const setCookie = r.headers.getSetCookie();
  return { cookie: setCookie.map((c) => c.split(';')[0]).find((c) => c.startsWith('cf_session=')), csrf: r.json.csrfToken, setCookie };
}
const HDRS = ['content-security-policy', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'strict-transport-security', 'cross-origin-opener-policy', 'cache-control', 'x-powered-by'];
const pickHeaders = (h) => Object.fromEntries(HDRS.map((k) => [k, h.get(k)]));
const cookieFlags = (sc) => (sc ?? []).filter((c) => c.startsWith('cf_session=')).map((c) => c.split(';').slice(1).map((x) => x.trim()).join('; '));

async function main() {
  const out = {};
  const pool = new pg.Pool({ connectionString: LOAD_DB, max: 2 });
  const dev = 'http://localhost:4102';
  await startApi(4102, { COOKIE_SECURE: '' });
  const s = await login(dev);

  // 1. Headers
  out.headers = {
    json_authenticated: pickHeaders((await req(dev, 'GET', '/api/v1/projects', { cookie: s.cookie })).headers),
    json_401: pickHeaders((await req(dev, 'GET', '/api/v1/projects')).headers),
    health: pickHeaders((await req(dev, 'GET', '/health')).headers),
  };
  const [post] = (await pool.query(`SELECT platform::text, external_id FROM sim_platform_posts WHERE status = 'published' AND external_id IS NOT NULL LIMIT 1`)).rows;
  if (post) {
    const r = await req(dev, 'GET', `/api/v1/sim-platform/${post.platform}/${post.external_id}`);
    out.headers.sim_platform_html = { status: r.status, ...pickHeaders(r.headers) };
    out.simPlatformPage = { status: r.status, bytes: r.text.length, text: r.text };
  }
  const bb = await req(dev, 'GET', '/api/v1/admin/queues', { cookie: s.cookie });
  out.headers.bull_board_html = { status: bb.status, ...pickHeaders(bb.headers) };
  out.bullBoardUnauthenticated = (await req(dev, 'GET', '/api/v1/admin/queues')).status;

  // 2. Cookie flags (dev, COOKIE_SECURE unset)
  out.cookieDev = cookieFlags(s.setCookie);

  // 3. CSRF on mutations
  const csrf = {};
  csrf.post_no_header = (await req(dev, 'POST', '/api/v1/clients', { cookie: s.cookie, body: { name: 'CSRF probe' } })).status;
  csrf.post_wrong_header = (await req(dev, 'POST', '/api/v1/clients', { cookie: s.cookie, csrf: 'x'.repeat(32), body: { name: 'CSRF probe' } })).status;
  const [anyProject] = (await pool.query(`SELECT id FROM projects LIMIT 1`)).rows;
  csrf.patch_no_header = (await req(dev, 'PATCH', `/api/v1/projects/${anyProject.id}`, { cookie: s.cookie, body: { title: 'CSRF probe' } })).status;
  const [anyClient] = (await pool.query(`SELECT id FROM clients LIMIT 1`)).rows;
  csrf.delete_no_header = (await req(dev, 'DELETE', `/api/v1/clients/${anyClient.id}`, { cookie: s.cookie })).status;
  csrf.logout_no_header = (await req(dev, 'POST', '/api/v1/auth/logout', { cookie: s.cookie })).status;
  const okPost = await req(dev, 'POST', '/api/v1/clients', { cookie: s.cookie, csrf: s.csrf, body: { name: 'CSRF probe (allowed)' } });
  csrf.post_with_header = okPost.status;
  if (okPost.json?.id) await req(dev, 'DELETE', `/api/v1/clients/${okPost.json.id}`, { cookie: s.cookie, csrf: s.csrf });
  out.csrf = csrf;

  // 4. Login rate limit (per IP, LOGIN_RATE_LIMIT_PER_MIN default 20) and lockout (5 failures)
  const ip = freshIp();
  const codes = [];
  for (let i = 0; i < 25; i++) codes.push((await req(dev, 'POST', '/api/v1/auth/login', { ip, body: { email: `nobody-${i}@load.local`, password: 'wrong-password-123' } })).status);
  out.loginRateLimit = { statuses: codes.join(','), first429At: codes.indexOf(429) + 1 };
  const r429 = await req(dev, 'POST', '/api/v1/auth/login', { ip, body: { email: 'x@y.z', password: 'wrong-password-123' } });
  out.loginRateLimit.retryAfter = r429.headers.get('retry-after');
  out.loginRateLimit.body = r429.json;
  // Spoofing check: X-Forwarded-For is trusted only from loopback ('trust proxy' = loopback). Locally every request comes
  // from loopback, so a rotating XFF resets the limiter — that is expected here and is only safe behind a proxy that
  // overwrites/append XFF (see SECURITY.md).
  const lockEmail = `lock-${randomBytes(3).toString('hex')}@load.local`;
  const { hash } = require('@node-rs/argon2');
  const [ws] = (await pool.query(`SELECT id FROM workspaces LIMIT 1`)).rows;
  const ph = await hash('lockout-probe-password-1', { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const uid = (await pool.query(`INSERT INTO users (id, email, name, password_hash, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'Lockout probe', $2, now(), now()) RETURNING id`, [lockEmail, ph])).rows[0].id;
  await pool.query(`INSERT INTO workspace_members (workspace_id, user_id, role, created_at, updated_at) VALUES ($1, $2, 'editor', now(), now())`, [ws.id, uid]);
  const lock = [];
  for (let i = 0; i < 6; i++) lock.push((await req(dev, 'POST', '/api/v1/auth/login', { body: { email: lockEmail, password: 'wrong-password-123' } })).status);
  lock.push((await req(dev, 'POST', '/api/v1/auth/login', { body: { email: lockEmail, password: 'lockout-probe-password-1' } })).status);
  out.lockout = { statuses: lock.join(','), note: '6 wrong passwords, then the right one (should still be refused while locked)' };

  // 5. Review portal: token-only API, 60 req/min per token, no secrets in the payload
  const [appr] = (await pool.query(`SELECT a.media_version_id FROM approvals a WHERE a.status = 'pending' LIMIT 1`)).rows;
  if (appr) {
    const sent = await req(dev, 'POST', `/api/v1/versions/${appr.media_version_id}/approvals`, { cookie: s.cookie, csrf: s.csrf, body: { message: 'security probe' } });
    const url = sent.json?.url ?? sent.json?.link?.url ?? sent.json?.reviewUrl;
    const token = url ? url.split('/review/')[1] : null;
    out.reviewSend = { status: sent.status, keys: sent.json ? Object.keys(sent.json) : null, gotToken: !!token };
    if (token) {
      const codesR = [];
      let portal = null;
      for (let i = 0; i < 65; i++) {
        const r = await req(dev, 'GET', '/api/v1/review', { headers: { authorization: `Review ${token}` } });
        codesR.push(r.status);
        if (!portal && r.status === 200) portal = r;
      }
      out.reviewRateLimit = { first429At: codesR.indexOf(429) + 1, counts: codesR.reduce((m, c) => ({ ...m, [c]: (m[c] ?? 0) + 1 }), {}) };
      out.reviewPortal = { status: portal?.status, headers: portal ? pickHeaders(portal.headers) : null, keys: portal?.json ? Object.keys(portal.json) : null, text: portal?.text };
      out.reviewBadToken = (await req(dev, 'GET', '/api/v1/review', { headers: { authorization: `Review ${'A'.repeat(43)}` } })).status;
      out.reviewNoToken = (await req(dev, 'GET', '/api/v1/review')).status;
      const randomTokens = [];
      for (let i = 0; i < 70; i++) randomTokens.push((await req(dev, 'GET', '/api/v1/review', { ip: '10.99.0.1', headers: { authorization: `Review ${randomBytes(32).toString('base64url')}` } })).status);
      out.reviewRandomTokensSameIp = randomTokens.reduce((m, c) => ({ ...m, [c]: (m[c] ?? 0) + 1 }), {});
    }
  }

  // 6. Production mode: Secure cookie + HSTS
  try {
    const prod = 'http://localhost:4103';
    await startApi(4103, { NODE_ENV: 'production', COOKIE_SECURE: '', ALLOW_INTERNAL_APPROVAL: '' });
    const sp = await login(prod);
    out.cookieProd = cookieFlags(sp.setCookie);
    out.headers.prod_json = pickHeaders((await req(prod, 'GET', '/api/v1/projects', { cookie: sp.cookie })).headers);
    out.prodInternalApproval = 'see logs';
  } catch (e) { out.prodError = e.message; }

  await pool.end();
  fs.writeFileSync(path.join(HERE, 'logs', 'security.json'), JSON.stringify(out, null, 2));
  const brief = JSON.parse(JSON.stringify(out));
  if (brief.simPlatformPage) brief.simPlatformPage.text = `${brief.simPlatformPage.text.length} chars`;
  if (brief.reviewPortal) brief.reviewPortal.text = `${brief.reviewPortal.text?.length} chars`;
  console.log(JSON.stringify(brief, null, 2));
}

async function stopAll() {
  for (const p of procs) if (!p.exited) { try { process.kill(p.child.pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const p of procs) for (let i = 0; i < 100 && !p.exited; i++) await sleep(50);
  // our queue prefix only
  try {
    const Redis = require('ioredis');
    const r = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 2 });
    let cursor = '0';
    do { const [n, keys] = await r.scan(cursor, 'MATCH', `${PREFIX}:*`, 'COUNT', 500); cursor = n; if (keys.length) await r.del(...keys); } while (cursor !== '0');
    r.disconnect();
  } catch { /* best effort */ }
  LOG.end();
}
main().then(() => stopAll().then(() => process.exit(0)), (e) => { console.error(e); stopAll().then(() => process.exit(1)); });
