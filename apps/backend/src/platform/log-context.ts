// NFR-OBS-01 (docs/22 G6): every log line written while a job runs carries the job's identity (run_id, step_id,
// job_id, attempt, provider…), wherever in the code it is written: the worker opens a context when it picks up a job,
// the gateway adds the provider it calls, and the logger's mixin copies the current context onto each line.
// AsyncLocalStorage follows the job through every await, so no logger has to be passed around.
import { AsyncLocalStorage } from 'node:async_hooks';

export type LogContext = Record<string, string | number | boolean | null | undefined>;

const storage = new AsyncLocalStorage<LogContext>();

/** Runs `fn` with these fields on every log line it (and anything it awaits) writes. Nested contexts add fields. */
export function withLogContext<T>(fields: LogContext, fn: () => T): T {
  return storage.run({ ...(storage.getStore() ?? {}), ...fields }, fn);
}

/** Adds fields to the current context (e.g. the attempt once the step is claimed, the provider being called). */
export function addLogContext(fields: LogContext): void {
  const store = storage.getStore();
  if (store) Object.assign(store, fields);
}

/** The current context without empty fields: pino's mixin. */
export function logContext(): LogContext {
  const store = storage.getStore();
  if (!store) return {};
  return Object.fromEntries(Object.entries(store).filter(([, v]) => v !== undefined && v !== null));
}
