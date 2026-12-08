// docs/29 §5.1: what a request acts through. The bearer guard marks API-key and connected-app (OAuth) calls, and the
// audit trail records it on every row written during the request (`audit_logs.via`), so "who did this" stays the
// person while "how" names the key or app, without each of the ~100 audit call sites passing it along.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { withLogContext } from './log-context';
import { formatTraceparent, spanFrom } from './trace';

interface RequestContext { via?: string }

const storage = new AsyncLocalStorage<RequestContext>();

/**
 * Express middleware: every request gets its own context and its own span (docs/29 §4.4): it continues the caller's
 * W3C traceparent or starts a trace, every log line of the request carries the ids, and the response names the span.
 */
export function requestContext(req: Request, res: Response, next: NextFunction) {
  const span = spanFrom(req.headers.traceparent);
  res.setHeader('traceparent', formatTraceparent(span.traceId, span.spanId));
  storage.run({}, () => withLogContext({ ...span }, next));
}

/** Marks the current request as acting through a key or app, e.g. `api_key:<id>`, `oauth:<grantId>`. */
export function setVia(via: string) {
  const store = storage.getStore();
  if (store) store.via = via;
}

export const currentVia = (): string | null => storage.getStore()?.via ?? null;
