/**
 * Evidence for the slow read endpoints (load/REPORT.md): times the pieces of /dashboard, /analytics/summary and
 * /ops/summary in isolation against the load-test data in `creatorflow_chaos`, plus EXPLAIN ANALYZE of the heavy queries.
 * Read-only. Usage (from apps/backend): node load/profile-endpoints.mjs
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, '..');
require('dotenv').config({ path: path.resolve(BACKEND, '../../.env') });
const LOAD_DB = process.env.DATABASE_URL.replace(/\/creatorflow(\?|$)/, '/creatorflow_chaos$1');
const { PrismaClient } = require('@prisma/client');
const { S3Client, HeadBucketCommand } = require('@aws-sdk/client-s3');
const pg = require('pg');

const out = [];
const say = (s) => { console.log(s); out.push(s); };
async function time(label, fn, n = 20) {
  await fn();
  const t = [];
  for (let i = 0; i < n; i++) { const s = performance.now(); await fn(); t.push(performance.now() - s); }
  t.sort((a, b) => a - b);
  say(`| ${label} | ${t[Math.floor(n / 2)].toFixed(1)} | ${t[Math.floor(n * 0.95) - 1].toFixed(1)} |`);
  return t[Math.floor(n / 2)];
}

const prisma = new PrismaClient({ datasourceUrl: LOAD_DB });
const ws = (await prisma.workspace.findFirst({ select: { id: true } })).id;
const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
const day90 = new Date(Date.now() - 90 * 86_400_000);

say('| Piece | median ms | p95 ms |');
say('|---|---|---|');
// /dashboard: 13 counts/aggregates + views30 (90 days of snapshots into JS)
const dashQueries = [
  () => prisma.client.count({ where: { workspaceId: ws, archivedAt: null } }),
  () => prisma.project.count({ where: { workspaceId: ws } }),
  () => prisma.project.count({ where: { workspaceId: ws, createdAt: { gte: monthStart } } }),
  () => prisma.mediaVersion.count({ where: { workspaceId: ws } }),
  () => prisma.mediaVersion.count({ where: { workspaceId: ws, createdAt: { gte: monthStart } } }),
  () => prisma.approval.findMany({ where: { workspaceId: ws, status: 'pending' }, select: { updatedAt: true }, orderBy: { updatedAt: 'asc' } }),
  () => prisma.workflowRun.count({ where: { workspaceId: ws, status: { in: ['running', 'waiting', 'paused'] } } }),
  () => prisma.workflowRun.count({ where: { workspaceId: ws, status: 'completed', finishedAt: { gte: monthStart } } }),
  () => prisma.aiUsage.aggregate({ where: { workspaceId: ws, at: { gte: monthStart } }, _sum: { cost: true } }),
  () => prisma.workspace.findUniqueOrThrow({ where: { id: ws }, select: { aiMonthlyCap: true } }),
  () => prisma.post.count({ where: { workspaceId: ws, status: 'published' } }),
  () => prisma.post.count({ where: { workspaceId: ws, status: 'published', publishedAt: { gte: monthStart } } }),
  () => prisma.post.findMany({ where: { workspaceId: ws, status: 'scheduled' }, select: { publishAt: true }, orderBy: { publishAt: 'asc' } }),
];
await time('dashboard: one count query (clients)', dashQueries[0]);
await time('dashboard: all 13 count/aggregate queries, sequential', async () => { for (const q of dashQueries) await q(); });
await time('dashboard: all 13 in parallel (as the app does, 10 + 3)', async () => { await Promise.all(dashQueries.slice(0, 10).map((q) => q())); await Promise.all(dashQueries.slice(10).map((q) => q())); });
const snaps90 = await prisma.analyticsSnapshot.findMany({ where: { workspaceId: ws, day: { gte: day90 } } });
await time(`dashboard: views30 fetch (${snaps90.length} snapshot rows, 90 days)`, () => prisma.analyticsSnapshot.findMany({ where: { workspaceId: ws, day: { gte: day90 } } }));

// /analytics/summary: every published post (all time) + all their snapshots, then JS aggregation
const posts = await prisma.post.findMany({ where: { workspaceId: ws, status: 'published' }, select: { id: true } });
await time(`analytics: published posts (${posts.length})`, () => prisma.post.findMany({ where: { workspaceId: ws, status: 'published' }, select: { id: true, projectId: true, clientId: true, platform: true, title: true, caption: true, permalink: true, publishedAt: true } }));
const allSnaps = await prisma.analyticsSnapshot.findMany({ where: { postId: { in: posts.map((p) => p.id) } } });
await time(`analytics: all-time snapshots of those posts (${allSnaps.length} rows, IN list of ${posts.length})`, () => prisma.analyticsSnapshot.findMany({ where: { postId: { in: posts.map((p) => p.id) }, day: { lte: new Date() } } }));

// /ops/summary pieces
const s3 = new S3Client({ endpoint: process.env.S3_ENDPOINT ?? 'http://localhost:9000', region: process.env.S3_REGION ?? 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: process.env.S3_ACCESS_KEY ?? 'creatorflow', secretAccessKey: process.env.S3_SECRET_KEY ?? 'creatorflow-secret' } });
await time('ops: S3 HeadBucket (storage health probe, every request)', () => s3.send(new HeadBucketCommand({ Bucket: process.env.S3_BUCKET ?? 'media' })));
await time('ops: fs.statfs (disk)', () => fs.promises.statfs(BACKEND));
await time('ops: playwright chromium.executablePath() + existsSync (sync, every request)', async () => { const pw = require('playwright'); fs.existsSync(pw.chromium.executablePath()); });

// EXPLAIN ANALYZE of the heavy SQL
const c = new pg.Client({ connectionString: LOAD_DB });
await c.connect();
const explain = async (label, sql, params) => {
  const r = await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${sql}`, params);
  say(`\n**${label}**\n\n\`\`\`\n${r.rows.map((x) => x['QUERY PLAN']).join('\n')}\n\`\`\``);
};
await explain('views30 snapshots', `SELECT * FROM analytics_snapshots WHERE workspace_id = $1 AND day >= $2`, [ws, day90]);
await explain('analytics: published posts', `SELECT id, project_id, client_id, platform, title, caption, permalink, published_at FROM posts WHERE workspace_id = $1 AND status = 'published'`, [ws]);
await explain('dashboard: ai_usage month sum', `SELECT sum(cost) FROM ai_usage WHERE workspace_id = $1 AND at >= $2`, [ws, monthStart]);
await c.end();
await prisma.$disconnect();
fs.writeFileSync(path.join(HERE, 'logs', 'profile.md'), out.join('\n') + '\n');
