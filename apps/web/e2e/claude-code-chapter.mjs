// Claude Code on this laptop, end to end in a real browser: switch it on in AI models, let it write a new story, draw
// every character's reference picture, then produce chapter 1 for real (writing, Motion scenes and pictures by the
// signed-in `claude` CLI; voices and captions by the local engines). Hero lines become Motion (AI video needs a paid
// provider). Spends the signed-in person's Claude Code subscription. Screenshots: e2e/screenshots/claude-code.
//   BASE=http://localhost:3200 node e2e/claude-code-chapter.mjs     (STORY_ID=… to resume with an existing story)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.BASE ?? process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.env.SHOTS ?? path.resolve(here, 'screenshots/claude-code');
fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const errors = [];

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
page.setDefaultTimeout(60_000);
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
const shot = (name, full = true) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: full });

await page.goto(`${BASE}/login`);
await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
await page.getByRole('button', { name: /sign in|log in/i }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'));

// Calls the API with the page's session (long timeouts: Claude Code answers in seconds to a couple of minutes).
const api = (method, url, body, headers = {}) => page.evaluate(async ({ method, url, body, headers }) => {
  const me = await (await fetch('/api/v1/me')).json();
  const r = await fetch(`/api/v1${url}`, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, etag: r.headers.get('etag'), json, text: text.slice(0, 500) };
}, { method, url, body, headers });

// 1. AI models → Claude Code: switch on.
await page.goto(`${BASE}/ai#claude-code`);
const sw = page.getByRole('switch', { name: 'Use Claude Code on this laptop' });
await sw.waitFor();
await page.locator('#claude-code').screenshot({ path: path.join(OUT, '1-switch-before.png') });
if ((await sw.getAttribute('aria-checked')) !== 'true') await sw.click();
await page.getByText(/On · (sonnet|haiku|opus)/).waitFor();
await page.locator('#claude-code').screenshot({ path: path.join(OUT, '2-switch-on.png') });
const routes = (await api('GET', '/ai/routes')).json;
log('switch', routes.claudeCode, 'text route', routes.routes.find((r) => r.capability === 'text').order.join(' > '));

// 2. A new story written by Claude Code (or resume one).
let id = process.env.STORY_ID;
if (!id) {
  const clients = (await api('GET', '/clients?limit=100')).json;
  log('writing the story with Claude Code…');
  const t0 = Date.now();
  const r = await api('POST', '/stories', { clientId: clients.items[0].id, idea: 'Meera, a shy potter\'s daughter in a desert village, shapes a small clay lamp that glows only when someone tells the truth. When the village well runs dry, the lamp shows her who has been hiding the water.', genre: 'folk', style: 'storybook', language: 'en', minutes: 3 });
  if (r.status !== 200 && r.status !== 201) throw new Error(`story create ${r.status}: ${r.text}`);
  id = r.json.id;
  log(`story ${id} "${r.json.title}" in ${Math.round((Date.now() - t0) / 1000)} s, simulated=${r.json.simulated}, chapters=${r.json.chapters.length}, characters=${r.json.bible.characters.length}`);
}
let story = await api('GET', `/stories/${id}`);

// 3. Chapter 1: hero lines → Motion (no AI video provider here).
const ch1 = story.json.chapters.find((c) => c.chapterNo === 1);
const heroes = ch1.lines.filter((l) => l.kind === 'hero').length;
if (heroes) {
  const chapters = story.json.chapters.map((c) => ({ chapterNo: c.chapterNo, title: c.title, beat: c.beat, summary: c.summary, music: c.music ?? null, lines: c.lines.map((l) => ({ speaker: l.speaker, text: l.text, caption: l.caption, place: l.place, cast: l.cast, time: l.time, shot: l.shot, kind: c.chapterNo === 1 && l.kind === 'hero' ? 'motion' : l.kind })) }));
  const p = await api('PATCH', `/stories/${id}`, { chapters }, { 'If-Match': story.etag });
  if (p.status !== 200) throw new Error(`patch ${p.status}: ${p.text}`);
  log(`chapter 1: ${heroes} hero line(s) set to Motion`);
}
story = await api('GET', `/stories/${id}`);
const kinds = story.json.chapters[0].lines.map((l) => l.kind);
log('chapter 1 lines', kinds.length, kinds.join(','));

// 4. Every character's reference picture, drawn by Claude Code.
for (const c of story.json.bible.characters) {
  if (story.json.refs.some((r) => r.characterId === c.id && r.current)) continue;
  const t0 = Date.now();
  const r = await api('POST', `/stories/${id}/characters/${c.id}/reference`, {});
  log(`reference ${c.id} ${c.name}: ${r.status} in ${Math.round((Date.now() - t0) / 1000)} s${r.status !== 200 ? ` ${r.text}` : ''}`);
  if (r.status === 200) story = r;
}
await page.goto(`${BASE}/stories/${id}`);
await page.getByText('Story bible').waitFor();
await page.waitForTimeout(1500);
await shot('3-story');

// 5. Produce chapter 1 and follow the run.
const est = await api('POST', `/stories/${id}/estimate`, {});
log('estimate', JSON.stringify({ remaining: est.json?.remainingUsd, simulated: est.json?.simulated, ch1: est.json?.chapters?.[0]?.lines?.map((l) => `${l.node}:${l.providerId ?? 'none'}`) }));
const run = await api('POST', `/stories/${id}/chapters/1/runs`, {});
if (run.status !== 200 && run.status !== 201) throw new Error(`run ${run.status}: ${run.text}`);
const { runId, videoId } = run.json;
log(`run ${runId} video ${videoId}`);
const deadline = Date.now() + 75 * 60_000;
let last = '';
let r;
for (;;) {
  r = (await api('GET', `/runs/${runId}`)).json;
  const steps = (r.steps ?? []).map((s) => `${s.node}:${s.status}${s.tasks?.length ? `[${s.tasks.filter((t) => t.status === 'succeeded').length}/${s.tasks.length}]` : ''}`).join(' ');
  const line = `${r.status} ${steps}`;
  if (line !== last) { log(line); last = line; }
  const gate = (r.steps ?? []).find((s) => s.status === 'waiting_gate');
  if (['completed', 'failed', 'cancelled'].includes(r.status) || (gate && gate.node === 'approval')) break;
  if (gate && gate.node !== 'approval') { log('waiting at gate', gate.node, JSON.stringify(gate.gate ?? gate.gateReason ?? '')); break; }
  if (Date.now() > deadline) { log('deadline reached'); break; }
  await page.waitForTimeout(10_000);
}
fs.writeFileSync(path.join(OUT, 'run.json'), JSON.stringify(r, null, 2));

// 6. The produced chapter in the app.
await page.goto(`${BASE}/stories/${id}`);
await page.getByText('Story bible').waitFor();
await page.waitForTimeout(2000);
await shot('4-story-after');
await page.goto(`${BASE}/projects/${story.json.projectId}/videos/${videoId}/video`).catch(() => {});
await page.waitForTimeout(4000);
await shot('5-video');
console.log(JSON.stringify({ storyId: id, runId, videoId, runStatus: r.status, errors }, null, 2));
await browser.close();
