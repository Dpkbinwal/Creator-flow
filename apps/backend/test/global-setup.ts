// Once per test run: reset the test database schema and apply all migrations.
import { spawnSync } from 'child_process';
import * as path from 'path';
import * as dotenv from 'dotenv';
import Redis from 'ioredis';
import { Client } from 'pg';

export default async function globalSetup() {
  dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL!.replace(/\/creatorflow(\?|$)/, '/creatorflow_test$1');
  if (!/test/.test(url)) throw new Error(`Refusing to reset a non-test database: ${url.replace(/:[^:@/]+@/, ':***@')}`);

  const db = new Client({ connectionString: url });
  await db.connect();
  await db.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await db.end();

  const cli = path.join(path.dirname(require.resolve('prisma/package.json')), 'build', 'index.js');
  const r = spawnSync(process.execPath, [cli, 'migrate', 'deploy'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: url },
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`migrate deploy failed:\n${r.stdout}\n${r.stderr}`);

  // Login rate-limit counters live 60 s in Redis; clear them so back-to-back runs start clean.
  const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1 });
  const keys = await redis.keys('cf:rl:login:10.*');
  if (keys.length) await redis.del(...keys);
  redis.disconnect();
}
