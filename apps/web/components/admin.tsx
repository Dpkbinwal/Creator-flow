'use client';
// Admin Panel building blocks (ADR-010): status / plan badges, a responsive data table, pagination, a series legend
// and section cards. Built on the app's own kit (ui.tsx, list-kit.tsx) so the panel looks like the product.
import Link from 'next/link';
import { Icon, type IconName } from './icons';
import { cx } from './list-kit';
import { Badge, Button, Card, Skeleton } from './ui';
import { PLAN_NAME } from '../lib/platform';

export function WsStatusBadge({ status }: { status: string }) {
  if (status === 'active') return <Badge tone="ok">Active</Badge>;
  if (status === 'suspended') return <Badge tone="bad">Suspended</Badge>;
  return <Badge tone="neutral">Deleted</Badge>;
}

const SUB_TONE: Record<string, 'ok' | 'info' | 'bad' | 'neutral'> = { active: 'ok', trialing: 'info', past_due: 'bad', canceled: 'neutral' };
const SUB_LABEL: Record<string, string> = { active: 'Paid', trialing: 'Trial', past_due: 'Past due', canceled: 'Canceled' };
export function PlanBadge({ planId, status }: { planId: string | null; status?: string | null }) {
  if (!planId) return <span className="text-sm text-fg-3">No plan yet</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className="text-sm font-medium">{PLAN_NAME[planId] ?? planId}</span>
      {status && <Badge tone={SUB_TONE[status] ?? 'neutral'}>{SUB_LABEL[status] ?? status}</Badge>}
    </span>
  );
}

export function RunStatusBadge({ status }: { status: string }) {
  const tone = status === 'completed' ? 'ok' : status === 'failed' ? 'bad' : status === 'cancelled' ? 'neutral' : status === 'waiting' ? 'warn' : 'info';
  return <Badge tone={tone}><span className="capitalize">{status}</span></Badge>;
}

export function SeverityBadge({ severity }: { severity: string }) {
  const tone = severity === 'critical' ? 'bad' : severity === 'high' ? 'warn' : severity === 'medium' ? 'info' : 'neutral';
  return <Badge tone={tone}><span className="capitalize">{severity}</span></Badge>;
}

export interface Column<T> { key: string; head: string; cell: (row: T) => React.ReactNode; className?: string; hideBelow?: 'sm' | 'md' | 'lg' | 'xl' }
const HIDE: Record<NonNullable<Column<unknown>['hideBelow']>, string> = { sm: 'hidden sm:table-cell', md: 'hidden md:table-cell', lg: 'hidden lg:table-cell', xl: 'hidden xl:table-cell' };

/**
 * A data table that stays inside the page width: less important columns hide on narrow screens (hideBelow) and the
 * table scrolls inside its card instead of the page. Rows link to a detail page when `href` is given.
 */
export function DataTable<T>({ rows, columns, rowKey, href, loading, empty, label }: {
  rows: T[] | undefined; columns: Column<T>[]; rowKey: (r: T) => string; href?: (r: T) => string; loading?: boolean; empty: React.ReactNode; label: string;
}) {
  if (loading && !rows) {
    return <Card className="space-y-2 p-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-9 w-full" />)}</Card>;
  }
  if (!rows?.length) return <Card className="p-8 text-center text-base text-fg-2">{empty}</Card>;
  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm" aria-label={label}>
          <thead className="border-b border-line bg-surface-2/60 text-xs uppercase tracking-[0.04em] text-fg-3">
            <tr>{columns.map((c) => <th key={c.key} scope="col" className={cx('whitespace-nowrap px-4 py-2.5 font-medium', c.hideBelow && HIDE[c.hideBelow], c.className)}>{c.head}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={rowKey(r)} className={cx('align-middle', href && 'cursor-pointer hover:bg-surface-2')}>
                {columns.map((c, i) => (
                  <td key={c.key} className={cx('px-4 py-3', c.hideBelow && HIDE[c.hideBelow], c.className)}>
                    {href && i === 0 ? <Link href={href(r)} className="block font-medium text-fg hover:underline">{c.cell(r)}</Link> : c.cell(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return <p className="mt-3 text-sm text-fg-3">{total} result{total === 1 ? '' : 's'}</p>;
  return (
    <div className="mt-3 flex items-center justify-between gap-3 text-sm text-fg-3">
      <span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}</span>
      <span className="flex gap-1.5">
        <Button variant="secondary" className="h-8 px-2.5 text-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button variant="secondary" className="h-8 px-2.5 text-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
      </span>
    </div>
  );
}

export function Section({ title, subtitle, actions, children, className }: { title: string; subtitle?: string; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <Card className={cx('p-4 sm:p-5', className)}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-semibold tracking-tight">{title}</h2>
          {subtitle && <p className="mt-0.5 text-sm text-fg-3">{subtitle}</p>}
        </div>
        {actions}
      </div>
      {children}
    </Card>
  );
}

/** Legend for multi-series charts: a swatch next to the series name (identity never by colour alone: names in text). */
export function Legend({ items }: { items: { name: string; color: string; total?: string }[] }) {
  return (
    <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-fg-2" aria-label="Legend">
      {items.map((i) => (
        <li key={i.name} className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-0.5 w-4 rounded-full" style={{ background: i.color, height: 3 }} />
          {i.name}{i.total && <span className="font-mono text-fg">{i.total}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Usage vs limit meter; null limit = unlimited. Status colours only at 80% / 100%. */
export function Meter({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const tone = !limit ? 'bg-accent' : pct >= 100 ? 'bg-bad' : pct >= 80 ? 'bg-warn' : 'bg-accent';
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="text-fg-2">{label}</span>
        <span className="font-mono">{used}<span className="text-fg-3"> / {limit === null ? '∞' : limit}</span></span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-label={label} aria-valuenow={limit ? pct : undefined} aria-valuemin={0} aria-valuemax={100}>
        <div className={cx('h-full rounded-full', tone)} style={{ width: limit ? `${Math.max(pct, used ? 2 : 0)}%` : '0%' }} />
      </div>
    </div>
  );
}

export function KV({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
      {items.map(([k, v]) => <div key={k} className="contents"><dt className="text-fg-3">{k}</dt><dd className="min-w-0 break-words text-fg">{v}</dd></div>)}
    </dl>
  );
}

export function IconLink({ href, icon, children }: { href: string; icon: IconName; children: React.ReactNode }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline">
      <Icon name={icon} className="h-3.5 w-3.5" />{children}
    </Link>
  );
}
