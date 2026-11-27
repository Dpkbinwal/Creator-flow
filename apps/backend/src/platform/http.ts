import type { Response } from 'express';
import type { z, ZodTypeAny } from 'zod';
import { Errors } from './errors';

/** Validates input with a shared Zod schema; failures become 400 VALIDATION_FAILED. */
export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.output<T> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    throw Errors.validation(r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
}

/** Optimistic concurrency (docs/09 §1): versioned resources return an ETag ... */
export function setEtag(res: Response, version: number) {
  res.setHeader('ETag', `"v${version}"`);
}

/** ... and updates must send If-Match with that version, otherwise 412. */
export function requireIfMatch(header: string | undefined): number {
  if (!header) throw Errors.precondition('The If-Match header is required for this update.');
  const m = header.trim().match(/^(?:W\/)?"?v?(\d+)"?$/);
  if (!m) throw Errors.precondition('The If-Match header is not a valid version tag.');
  return Number(m[1]);
}

/** Cursor pagination on time-ordered uuid v7 ids (newest first). */
export function page<T extends { id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
}
