// Disk space guard (CH-13, NFR-OBS-05): renders need temp space; below DISK_MIN_FREE_PCT new renders are refused (a
// retryable error, so steps resume once space is freed) and stale temp files are purged.
import { promises as fs } from 'fs';
import * as path from 'path';
import { config, renderWorkDir } from './config';
import { logger } from './logger';

export interface DiskInfo { path: string; freeBytes: number; totalBytes: number; freePct: number; rendersPaused: boolean }

export async function diskInfo(p: string = renderWorkDir): Promise<DiskInfo> {
  await fs.mkdir(p, { recursive: true }).catch(() => {});
  const s = await fs.statfs(p);
  const total = Number(s.blocks) * Number(s.bsize);
  let free = Number(s.bavail) * Number(s.bsize);
  // Chaos tests (CH-13) pretend the disk is full; read at call time so a test can switch it on and off.
  const override = process.env.DISK_FREE_OVERRIDE_PCT ?? (config.DISK_FREE_OVERRIDE_PCT === undefined ? undefined : String(config.DISK_FREE_OVERRIDE_PCT));
  if (override !== undefined && override !== "") free = Math.round((total * Number(override)) / 100);
  const freePct = total ? Math.round((free / total) * 1000) / 10 : 100;
  return { path: p, freeBytes: free, totalBytes: total, freePct, rendersPaused: freePct < config.DISK_MIN_FREE_PCT };
}

/** Deletes temp render files older than `olderThanMs` (checkpoints of in-flight renders are newer and survive). */
export async function purgeTemp(dir: string = renderWorkDir, olderThanMs = 3600_000): Promise<number> {
  let removed = 0;
  const walk = async (d: string) => {
    let entries: import('fs').Dirent[];
    try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      try {
        const st = await fs.stat(full);
        if (Date.now() - st.mtimeMs < olderThanMs) continue;
        await fs.rm(full, { recursive: true, force: true });
        removed++;
      } catch { /* in use or gone */ }
    }
  };
  await walk(dir);
  if (removed) logger.warn({ removed, dir }, 'purged stale render temp files (disk low)');
  return removed;
}
