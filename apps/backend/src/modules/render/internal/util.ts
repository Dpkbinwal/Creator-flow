// Small helpers shared by the render engine: abort plumbing, a FIFO semaphore, temp dirs, hashing, a seeded PRNG.
import { createHash, randomUUID } from 'crypto';
import { promises as fsp } from 'fs';
import * as path from 'path';
import { PermanentError } from '@cf/shared';

/** The error to reject with when `signal` aborts: its reason (an Error) or an AbortError wrapping it. */
export function abortError(signal: AbortSignal): Error {
  const r: unknown = signal.reason;
  if (r instanceof Error) return r;
  const e = new Error(typeof r === 'string' ? r : 'Render aborted');
  e.name = 'AbortError';
  return e;
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError(signal);
}

/** Resolves/rejects with `p`, or rejects with the abort reason as soon as `signal` aborts (p keeps running). */
export function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    p.catch(() => {});
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      p.catch(() => {});
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** Resolves after `ms` (rejects early on abort). */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError(signal!));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * A job scope: one AbortController linked to the caller's signal (and the service shutdown signal), with an
 * optional deadline whose expiry aborts with `onTimeout()`. Cleanups registered with `defer` run on abort.
 */
export class JobScope {
  private readonly ctrl = new AbortController();
  private readonly unlink: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(signals: AbortSignal[]) {
    for (const s of signals) {
      if (s.aborted) {
        this.ctrl.abort(s.reason);
        break;
      }
      const on = () => this.ctrl.abort(s.reason);
      s.addEventListener('abort', on, { once: true });
      this.unlink.push(() => s.removeEventListener('abort', on));
    }
  }

  get signal(): AbortSignal {
    return this.ctrl.signal;
  }

  /** Aborts the scope after `ms` with the error from `reason()` (e.g. a TransientError "timed out"). */
  deadline(ms: number, reason: () => Error): this {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.ctrl.abort(reason()), ms);
    return this;
  }

  abort(reason: Error): void {
    this.ctrl.abort(reason);
  }

  /** Run `fn` once when the scope aborts (kill a child, close a browser context, …). */
  onAbort(fn: () => unknown): () => void {
    const on = () => {
      try {
        const r = fn();
        if (r && typeof (r as Promise<unknown>).catch === 'function') (r as Promise<unknown>).catch(() => {});
      } catch {
        /* cleanup is best effort */
      }
    };
    if (this.ctrl.signal.aborted) {
      on();
      return () => {};
    }
    this.ctrl.signal.addEventListener('abort', on, { once: true });
    return () => this.ctrl.signal.removeEventListener('abort', on);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const u of this.unlink.splice(0)) u();
  }
}

/** FIFO counting semaphore; queued waiters leave the queue when their signal aborts. */
export class Semaphore {
  private active = 0;
  private readonly queue: { grant: () => void; signal: AbortSignal; onAbort: () => void }[] = [];

  constructor(private readonly max: number) {}

  get running(): number {
    return this.active;
  }
  get waiting(): number {
    return this.queue.length;
  }

  /** Resolves with a release function once a slot is free. */
  acquire(signal: AbortSignal): Promise<() => void> {
    throwIfAborted(signal);
    const release = once(() => {
      this.active--;
      this.next();
    });
    if (this.active < this.max) {
      this.active++;
      return Promise.resolve(release);
    }
    return new Promise((resolve, reject) => {
      const entry = {
        signal,
        grant: () => {
          signal.removeEventListener('abort', entry.onAbort);
          this.active++;
          resolve(release);
        },
        onAbort: () => {
          const i = this.queue.indexOf(entry);
          if (i >= 0) this.queue.splice(i, 1);
          reject(abortError(signal));
        },
      };
      signal.addEventListener('abort', entry.onAbort, { once: true });
      this.queue.push(entry);
    });
  }

  private next(): void {
    while (this.active < this.max && this.queue.length) {
      const e = this.queue.shift()!;
      if (e.signal.aborted) continue;
      e.grant();
    }
  }
}

function once(fn: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    fn();
  };
}

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/** A safe directory name for a caller-supplied key (no traversal, bounded length). */
export function safeKey(key: string): string {
  const clean = key.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 80);
  return clean === key && clean.length > 0 ? clean : `${clean.slice(0, 40)}-${sha256(key).slice(0, 16)}`;
}

/** Creates a fresh temp dir under `root/tmp`; the returned cleanup removes it (retrying while Windows releases handles). */
/** Temp dirs held by jobs of this process: the timed sweep never removes these, however old. */
const liveTemp = new Set<string>();
export const isLiveTemp = (dir: string) => liveTemp.has(path.resolve(dir));

export async function makeTempDir(root: string): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = path.resolve(root, 'tmp', randomUUID());
  liveTemp.add(dir);
  try {
    await fsp.mkdir(dir, { recursive: true });
  } catch (e) {
    liveTemp.delete(dir);
    throw e;
  }
  return {
    dir,
    cleanup: () =>
      fsp
        .rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
        .catch(() => {})
        .finally(() => liveTemp.delete(dir)),
  };
}

/** Deterministic PRNG (mulberry32) seeded from a string. */
export function prng(seed: string): () => number {
  let s = parseInt(sha256(seed).slice(0, 8), 16) | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** libx264 + yuv420p need even dimensions; scene sizes are validated, not silently changed. */
export function assertDims(width: number, height: number, fps?: number): void {
  const okDim = (v: number) => Number.isInteger(v) && v >= 16 && v <= 4096 && v % 2 === 0;
  if (!okDim(width) || !okDim(height)) throw PermanentError(`width/height must be even integers in 16..4096 (got ${width}x${height})`);
  if (fps !== undefined && !(Number.isInteger(fps) && fps >= 1 && fps <= 120)) throw PermanentError(`fps must be an integer in 1..120 (got ${fps})`);
}

/** Yield to the event loop (keeps BullMQ lock renewals flowing during long JS loops). */
export const yieldLoop = () => new Promise<void>((r) => setImmediate(r));
