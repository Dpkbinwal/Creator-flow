// docs/29 §4.4 tracing, W3C Trace Context (https://www.w3.org/TR/trace-context/): one trace id follows the work from
// the HTTP request that started it, through the outbox and every queued step and scene task, to each provider call.
// Every log line written along the way carries trace_id and span_id (through the log context), and responses echo a
// `traceparent`, so a support ticket's trace id finds the whole story in the logs. The ids are the standard format, so
// an OpenTelemetry SDK and collector can be added at deploy time and continue the same traces; nothing here exports.
import { randomBytes } from 'crypto';
import { addLogContext, logContext } from './log-context';

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE = '0'.repeat(32);
const ZERO_SPAN = '0'.repeat(16);

export interface TraceIds { traceId: string; spanId: string; parentSpanId: string | null }

export const newTraceId = () => randomBytes(16).toString('hex');
export const newSpanId = () => randomBytes(8).toString('hex');

/** The trace id and parent span of a valid traceparent header, else null (invalid or all-zero ids are ignored). */
export function parseTraceparent(v: unknown): { traceId: string; parentSpanId: string } | null {
  if (typeof v !== 'string') return null;
  const m = TRACEPARENT.exec(v.trim().toLowerCase());
  if (!m || m[1] === ZERO_TRACE || m[2] === ZERO_SPAN) return null;
  return { traceId: m[1]!, parentSpanId: m[2]! };
}

export const formatTraceparent = (traceId: string, spanId: string) => `00-${traceId}-${spanId}-01`;

/** A new span: continuing `incoming` when it is a valid traceparent, else starting a new trace. */
export function spanFrom(incoming: unknown): TraceIds {
  const p = parseTraceparent(incoming);
  return { traceId: p?.traceId ?? newTraceId(), spanId: newSpanId(), parentSpanId: p?.parentSpanId ?? null };
}

/** The current span as a traceparent (for a job or call this span starts), or null outside any trace. */
export function currentTraceparent(): string | null {
  const c = logContext();
  return typeof c.traceId === 'string' && typeof c.spanId === 'string' ? formatTraceparent(c.traceId, c.spanId) : null;
}

/** Joins the current context to `incoming` (e.g. an MCP `_meta.traceparent`) as a new child span. */
export function continueTrace(incoming: unknown) {
  if (!parseTraceparent(incoming)) return;
  addLogContext({ ...spanFrom(incoming) });
}
