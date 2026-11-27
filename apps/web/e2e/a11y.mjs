/**
 * E2E-07 (docs/12): every screen in light and dark has no serious or critical axe violations (WCAG 2.1 A/AA).
 * axe-core is injected from a pinned CDN version (test-only), so no package install is needed.
 * Needs backend (:4000) + web (:3000) and the seeded admin in the root .env.   node e2e/a11y.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.WEB_URL ?? 'http://localhost:3000';
const API = `${BASE}/api/v1`;
const AXE = 'https://cdn.jsdelivr.net/npm/axe-core@4.10.2/axe.min.js';
const out = path.join(here, 'screenshots');
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const results = [];
let failures = 0;

async function scan(page, label) {
  await page.addScriptTag({ url: AXE });
  const r = await page.evaluate(async () => {
    // eslint-disable-next-line no-undef
    const res = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] });
    return res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => n.target.join(' ') + ' — ' + (n.failureSummary ?? '').split('\n').slice(1, 2).join('').trim()) }));
  });
  if (r.length) {
    failures += r.length;
    results.push(`❌ ${label}: ${r.length} serious/critical`);
    for (const v of r) results.push(`    - [${v.impact}] ${v.id}: ${v.help}\n${v.nodes.map((n) => `        · ${n}`).join('\n')}`);
  } else results.push(`✅ ${label}`);
}

const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const page = await ctx.newPage();
// Logged out: login and an invalid review link.
for (const scheme of ['light', 'dark']) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto(`${BASE}/login`); await page.getByLabel('Email').waitFor();
  await scan(page, `/login (${scheme})`);
  await page.goto(`${BASE}/review/not-a-real-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`); await page.waitForLoadState('networkidle');
  await scan(page, `/review/<invalid> (${scheme})`);
}
await page.emulateMedia({ colorScheme: 'light' });
await page.goto(`${BASE}/login`);
await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
await page.getByRole('button', { name: 'Sign in' }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'));

// Pick real ids so detail screens have data.
const j = (u) => page.evaluate(async (url) => (await fetch(url, { credentials: 'include' })).json(), u);
const projects = (await j(`${API}/projects?limit=20`)).items ?? [];
const runs = (await j(`${API}/runs`)).items ?? [];
const withRender = projects[0]?.id;
const runId = runs[0]?.id;
const routes = ['/', '/runs', '/projects', '/clients', '/media', '/approvals', '/calendar', '/social', '/analytics', '/ai', '/team', '/settings', '/ops', '/alerts', '/audit', '/billing', '/launch', '/privacy', '/terms', '/data-deletion'];
if (withRender) for (const t of ['', '/automation', '/niche', '/research', '/script', '/storyboard', '/voice', '/video', '/publish']) routes.push(`/projects/${withRender}${t}`);
if (runId) routes.push(`/runs/${runId}`);

// The app keeps the theme on the profile: set it explicitly per pass.
const setTheme = (t) => page.evaluate(async ([api, theme]) => {
  const csrf = (await (await fetch(`${api}/me`, { credentials: 'include' })).json()).csrfToken;
  await fetch(`${api}/me`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, body: JSON.stringify({ themePref: theme }) });
}, [API, t]);

const before = (await j(`${API}/me`)).themePref ?? 'system';
for (const theme of ['light', 'dark']) {
  await setTheme(theme);
  for (const r of routes) {
    await page.goto(`${BASE}${r}`);
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(400);
    await scan(page, `${r} (${theme})`);
  }
  // "Ask CreatorFlow" open over the dashboard, with an answer and its action buttons (Phase F5).
  await page.goto(`${BASE}/`);
  await page.getByRole('button', { name: 'Ask CreatorFlow' }).click();
  await page.getByTestId('assistant-panel').getByRole('button', { name: 'How do I connect a YouTube channel?' }).click();
  await page.getByTestId('assistant-answer').last().getByRole('button').first().waitFor({ timeout: 30_000 });
  await scan(page, `Ask CreatorFlow panel (${theme})`);
}
await setTheme(before);
await browser.close();
console.log(results.join('\n'));
console.log(`\n${failures ? `❌ ${failures} serious/critical violations` : '✅ no serious or critical violations'} across ${routes.length + 3} screens × 2 themes`);
process.exit(failures ? 1 : 0);
