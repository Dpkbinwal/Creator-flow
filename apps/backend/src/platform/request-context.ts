// docs/29 §5.1: what a request acts through. The bearer guard marks API-key and connected-app (OAuth) calls, and the
// audit trail records it on every row written during the request (`audit_logs.via`), so "who did this" stays the
// person while "how" names the key or app, without each of the ~100 audit call sites passing it along.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';

interface RequestContext { via?: string }

const storage = new AsyncLocalStorage<RequestContext>();

/** Express middleware: every request gets its own (empty) context. */
export function requestContext(_req: Request, _res: Response, next: NextFunction) {
  storage.run({}, next);
}

/** Marks the current request as acting through a key or app, e.g. `api_key:<id>`, `oauth:<grantId>`. */
export function setVia(via: string) {
  const store = storage.getStore();
  if (store) store.via = via;
}

export const currentVia = (): string | null => storage.getStore()?.via ?? null;
