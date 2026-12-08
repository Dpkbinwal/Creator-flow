'use client';
// Audit log (Phase 9, admins: docs/09 §2.8). Who did what and when: filter by action, actor kind and date range, expand a
// row to see the before / after values, load older entries page by page, and export the filtered log as CSV.
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Fragment, Suspense, useEffect, useMemo, useState } from 'react';
import { Icon } from '../../../components/icons';
import { cx } from '../../../components/publishing';
import { Button, Card, Empty, ErrorBanner, Field, Input, PageHeader, Select, Spinner } from '../../../components/ui';
import type { AuditEntry } from '../../../lib/api';
import { ACTOR_KINDS, auditExportUrl, dayEnd, dayStart, fmtExact, useAudit, type AuditFilters } from '../../../lib/ops';
import { useMe } from '../../../lib/session';
import { atLeast } from '../../../lib/api';

const ACTOR_LABEL: Record<(typeof ACTOR_KINDS)[number], string> = { user: 'User', system: 'System', anonymous: 'Anonymous', client: 'Client (review portal)', platform: 'CreatorFlow support' };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export default function AuditPage() {
  return <Suspense fallback={<Spinner />}><Audit /></Suspense>;
}

function Audit() {
  const { data: me } = useMe();
  const isAdmin = atLeast(me?.role, 'admin');
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();

  const [action, setAction] = useState(() => params.get('action') ?? '');
  const [debounced, setDebounced] = useState(action);
  const [actorKind, setActorKind] = useState<'' | (typeof ACTOR_KINDS)[number]>(() => ((ACTOR_KINDS as readonly string[]).includes(params.get('actorKind') ?? '') ? (params.get('actorKind') as (typeof ACTOR_KINDS)[number]) : ''));
  const [from, setFrom] = useState(() => (DATE.test(params.get('from') ?? '') ? params.get('from')! : ''));
  const [to, setTo] = useState(() => (DATE.test(params.get('to') ?? '') ? params.get('to')! : ''));
  useEffect(() => { const t = setTimeout(() => setDebounced(action.trim()), 350); return () => clearTimeout(t); }, [action]);

  // Keep the address shareable.
  useEffect(() => {
    const q = new URLSearchParams();
    if (debounced) q.set('action', debounced);
    if (actorKind) q.set('actorKind', actorKind);
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    if (q.toString() !== params.toString()) router.replace(`${path}${q.toString() ? `?${q}` : ''}`, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, actorKind, from, to]);

  const rangeError = from && to && from > to ? 'The start date is after the end date.' : undefined;
  const filters: AuditFilters = useMemo(() => ({
    ...(debounced ? { action: debounced } : {}),
    ...(actorKind ? { actorKind } : {}),
    ...(from && !rangeError ? { from: dayStart(from) } : {}),
    ...(to && !rangeError ? { to: dayEnd(to) } : {}),
  }), [debounced, actorKind, from, to, rangeError]);

  const audit = useAudit(filters, { enabled: isAdmin });
  const rows = audit.data?.pages.flatMap((p) => p.items) ?? [];
  const [openRow, setOpenRow] = useState<string | null>(null);
  const filtered = !!(debounced || actorKind || from || to);

  if (!me) return <Spinner />;
  if (!isAdmin) {
    return (
      <>
        <PageHeader title="Audit log" />
        <Empty title="Only admins can open the audit log" body="Ask a workspace admin." />
      </>
    );
  }

  return (
    <div data-testid="audit" data-state={audit.isLoading ? 'loading' : audit.data ? 'ready' : 'error'} className="flex min-w-0 flex-col gap-5">
      <PageHeader
        title="Audit log"
        subtitle="Every change made in this workspace: by whom, when, from where, and what it changed. Times are in your timezone."
        actions={
          <>
            <Link href="/ops" className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium hover:bg-surface-2">
              <Icon name="pulse" className="h-4 w-4" />Ops
            </Link>
            <a href={auditExportUrl(filters)} download data-testid="audit-export" className="inline-flex h-9 items-center justify-center gap-2 rounded-ctl bg-ink px-3.5 text-base font-medium text-ink-fg hover:opacity-90">
              <Icon name="download" className="h-4 w-4" />Export CSV
            </a>
          </>
        }
      />

      <form role="search" aria-label="Filter the audit log" onSubmit={(e) => { e.preventDefault(); setDebounced(action.trim()); }} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-end">
        <Field label="Action"><Input value={action} onChange={(e) => setAction(e.target.value)} placeholder="e.g. alert.test, backup" spellCheck={false} /></Field>
        <Field label="Actor">
          <Select value={actorKind} onChange={(e) => setActorKind(e.target.value as typeof actorKind)}>
            <option value="">Anyone</option>
            {ACTOR_KINDS.map((k) => <option key={k} value={k}>{ACTOR_LABEL[k]}</option>)}
          </Select>
        </Field>
        <Field label="From" error={rangeError}><Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Field>
        <div className="flex gap-2">
          {filtered && <Button type="button" variant="ghost" onClick={() => { setAction(''); setDebounced(''); setActorKind(''); setFrom(''); setTo(''); }}>Clear</Button>}
        </div>
      </form>

      {audit.error && !audit.data && <ErrorBanner error={audit.error} />}
      {audit.isLoading ? <Spinner /> : audit.data && rows.length === 0 ? (
        <Empty title={filtered ? 'No entries match these filters' : 'No audit entries yet'} body={filtered ? 'Try a shorter action or a wider date range.' : 'Changes made in the app are recorded here.'} />
      ) : rows.length > 0 && (
        <Card className={cx('min-w-0 overflow-hidden transition-opacity', audit.isPlaceholderData && 'opacity-60')}>
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm" data-testid="audit-table">
              <thead className="border-b border-line">
                <tr>
                  {['Time', 'Actor', 'Action', 'Target', 'IP'].map((h) => <th key={h} scope="col" className="whitespace-nowrap px-3 py-2 text-left text-xs font-medium text-fg-3">{h}</th>)}
                  <th scope="col" className="px-3 py-2"><span className="sr-only">Changes</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <AuditRow key={r.id} r={r} open={openRow === r.id} onToggle={() => setOpenRow((o) => (o === r.id ? null : r.id))} />
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3 text-sm text-fg-3">
            <span aria-live="polite">{rows.length} entr{rows.length === 1 ? 'y' : 'ies'}{audit.hasNextPage ? ' shown' : ''}</span>
            {audit.hasNextPage && (
              <Button variant="secondary" data-testid="audit-load-more" onClick={() => audit.fetchNextPage()} disabled={audit.isFetchingNextPage} className="!h-8 !text-sm">
                {audit.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </Button>
            )}
          </div>
          {audit.error && audit.data && <div className="px-4 pb-3"><ErrorBanner error={audit.error} /></div>}
        </Card>
      )}
    </div>
  );
}

const json = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v, null, 2));

function AuditRow({ r, open, onToggle }: { r: AuditEntry; open: boolean; onToggle: () => void }) {
  const before = json(r.before), after = json(r.after);
  const has = before !== null || after !== null;
  const detailsId = `audit-${r.id}`;
  return (
    <Fragment>
      <tr data-testid="audit-row" data-action={r.action} data-actor-kind={r.actorKind} className={cx(open && 'bg-surface-2/60')}>
        <td className="whitespace-nowrap px-3 py-2 tabular-nums text-fg-2" title={fmtExact(r.at)}>
          {new Date(r.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
        </td>
        <td className="max-w-[220px] px-3 py-2">
          <span className="block truncate">{r.actorName ?? (r.actorKind === 'system' ? 'System' : '—')}</span>
          <span className="block text-xs text-fg-3">{ACTOR_LABEL[r.actorKind] ?? r.actorKind}</span>
          {r.via && (
            <span data-testid="audit-via" className="mt-0.5 inline-flex max-w-full items-center gap-1 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-fg-2" title={r.via.kind === 'api_key' ? 'Done with an API key this person made' : 'Done by an app this person connected'}>
              <Icon name={r.via.kind === 'api_key' ? 'key' : 'link'} className="h-3 w-3 shrink-0" />
              <span className="truncate">via {r.via.kind === 'api_key' ? 'API key' : 'app'} “{r.via.name}”</span>
            </span>
          )}
        </td>
        <td className="whitespace-nowrap px-3 py-2 font-mono text-[13px]">{r.action}</td>
        <td className="max-w-[240px] px-3 py-2">
          {r.targetType ? (
            <>
              <span className="block truncate">{r.targetType}</span>
              {r.targetId && <span className="block truncate font-mono text-xs text-fg-3" title={r.targetId}>{r.targetId}</span>}
            </>
          ) : <span className="text-fg-3">—</span>}
        </td>
        <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-fg-2">{r.ip ?? '—'}</td>
        <td className="whitespace-nowrap px-3 py-2 text-right">
          {has && (
            <button type="button" aria-expanded={open} aria-controls={detailsId} onClick={onToggle} className="inline-flex items-center gap-1 rounded-ctl px-2 py-1 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">
              Changes<Icon name="down" className={cx('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />
            </button>
          )}
        </td>
      </tr>
      {open && has && (
        <tr id={detailsId} data-testid="audit-details">
          <td colSpan={6} className="bg-surface-2/60 px-3 pb-3 pt-1">
            <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
              {[['Before', before], ['After', after]].map(([label, v]) => (
                <div key={label} className="min-w-0">
                  <p className="mb-1 text-xs font-medium text-fg-3">{label}</p>
                  <pre tabIndex={0} className="max-h-[320px] overflow-auto whitespace-pre-wrap break-all rounded-ctl border border-line bg-surface p-2.5 font-mono text-xs">{v ?? '—'}</pre>
                </div>
              ))}
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}
