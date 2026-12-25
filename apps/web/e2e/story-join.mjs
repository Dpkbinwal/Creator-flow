// docs/37 phase C in a real browser: write a 4-minute story (3 chapters) and produce every chapter through the API
// (real simulated renders, no fake media), approve each chapter as the team, then join them from the story page and
// check the Full story panel (player, chapter marks, checks, description). Run against a running web + backend:
//   node e2e/story-join.mjs   (BASE defaults to WEB_URL from the root .env; producing takes a few minutes)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../../../.env') });
const BASE = process.env.BASE ?? process.env.WEB_URL ?? 'http://localhost:3000';
const OUT = process.env.SHOTS ?? path.resolve(here, 'screenshots/story');
fs.mkdirSync(OUT, { recursive: true });
const errors = [];
const log = (m) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
let signedIn = false;
page.on('console', (m) => { if (signedIn && m.type() === 'error' && !/favicon|WebSocket|socket\.io/i.test(m.text())) errors.push(`console: ${m.text()}`); });
const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });

await page.goto(`${BASE}/login`);
await page.getByLabel('Email').fill(process.env.SEED_ADMIN_EMAIL);
await page.getByLabel('Password').fill(process.env.SEED_ADMIN_PASSWORD);
await page.getByRole('button', { name: /sign in|log in/i }).click();
await page.waitForURL((u) => !u.pathname.startsWith('/login'));
signedIn = true;

/** A JSON call with the page's session and CSRF token. */
const call = (method, url, body) => page.evaluate(async ({ method, url, body }) => {
  const me = await (await fetch('/api/v1/me')).json();
  const r = await fetch(`/api/v1${url}`, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}, { method, url, body });

// STORY_ID=<id> resumes a story whose chapters are already being produced.
let id = process.env.STORY_ID;
if (!id) {
let clients = (await call('GET', '/clients?limit=100')).body.items;
if (!clients.length) clients = [(await call('POST', '/clients', { name: 'Kahaani Studio', defaultPlatforms: ['youtube'] })).body];
const made = await call('POST', '/stories', { clientId: clients[0].id, idea: 'A fisher girl and a talking heron search for the river that went missing one morning', genre: 'folk', style: 'storybook', language: 'en', minutes: 4 });
if (made.status !== 201) throw new Error(`create: ${made.status} ${JSON.stringify(made.body)}`);
id = made.body.id;
log(`story ${id}: ${made.body.chapters.length} chapters`);
const all = await call('POST', `/stories/${id}/runs`, {});
log(`started ${all.body.started.length} chapter runs`);
}

// Wait for every chapter to reach the client's approval (real simulated renders).
const end = Date.now() + 25 * 60_000;
let story;
for (;;) {
  story = (await call('GET', `/stories/${id}`)).body;
  const states = story.chapters.map((c) => c.state);
  if (states.every((s) => s === 'in_review' || s === 'approved')) break;
  if (states.includes('failed')) throw new Error(`a chapter failed: ${states.join(',')}`);
  if (Date.now() > end) throw new Error(`timeout: ${states.join(',')}`);
  await new Promise((r) => setTimeout(r, 5000));
}
log('all chapters waiting for approval');

await page.goto(`${BASE}/stories/${id}`);
await page.getByRole('region', { name: 'Full story' }).waitFor();
await shot('6-join-blocked');
const blockedButton = await page.getByRole('button', { name: /Join 3 chapters/ }).isDisabled();

// Approve each chapter as the team (the approvals list, then the team decision).
for (const ch of story.chapters) {
  const list = (await call('GET', `/approvals?status=pending&videoId=${ch.videoId}&limit=10`)).body;
  const ap = list.items[0];
  const r = await call('POST', `/approvals/${ap.id}/decision`, { decision: 'approve' });
  if (r.status !== 200) throw new Error(`approve chapter ${ch.chapterNo}: ${r.status} ${JSON.stringify(r.body)}`);
}
log('chapters approved');

await page.reload();
const join = page.getByRole('button', { name: /Join 3 chapters/ });
await join.waitFor();
await join.click();
await page.locator('video[src]').waitFor({ timeout: 300_000 });
await page.getByText('Full-story checks').waitFor();
const marks = await page.getByRole('list', { name: 'Chapter marks' }).getByRole('button').count();
const description = await page.locator('pre').first().textContent();
await shot('7-full-story');

await page.setViewportSize({ width: 390, height: 844 });
await page.reload();
await page.getByRole('region', { name: 'Full story' }).waitFor();
const overflow = await page.evaluate(() => document.documentElement.scrollWidth);
await shot('8-full-story-mobile');
await browser.close();
console.log(JSON.stringify({ errors, blockedButton, marks, description, mobileScrollWidth: overflow, shots: OUT }, null, 1));
if (errors.length) process.exitCode = 1;
