import * as fs from 'fs';
import { config } from './config';
import { logger } from './logger';

/**
 * Chaos hooks for the harness in apps/backend/chaos (docs/12 §4). Opt-in only: nothing happens unless
 * CHAOS_FREEZE_FILE is set, and never in production.
 *
 * CH-03 "laptop sleep": Windows has no SIGSTOP, so the process freezes itself. It polls CHAOS_FREEZE_FILE
 * every 500 ms; when the file appears it reads a number of milliseconds from it and blocks its own event
 * loop synchronously (Atomics.wait) for that long. No timers, no BullMQ lock renewals, no socket reads run
 * while frozen, exactly like a sleeping laptop. The file is deleted after the freeze, so the harness can see
 * when the process woke up.
 */
export function startChaosHooks() {
  const file = config.CHAOS_FREEZE_FILE;
  if (!file) return;
  if (config.NODE_ENV === 'production') {
    logger.warn('[chaos] CHAOS_FREEZE_FILE ignored in production');
    return;
  }
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const timer = setInterval(() => {
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      return; // no freeze requested
    }
    const ms = Math.min(Math.max(Math.round(Number(raw.trim()) || 0), 0), 3_600_000);
    logger.warn({ ms }, '[chaos] freezing the event loop');
    const t0 = Date.now();
    if (ms > 0) Atomics.wait(cell, 0, 0, ms); // nobody ever notifies: blocks for exactly `ms`
    try { fs.unlinkSync(file); } catch { /* already gone */ }
    logger.warn({ frozenMs: Date.now() - t0 }, '[chaos] event loop resumed');
  }, 500);
  timer.unref();
  logger.warn({ file }, '[chaos] freeze hook armed (CHAOS_FREEZE_FILE)');
}
