'use client';
// Platform audit table (Admin Panel): who did what, where; expandable before/after.
import Link from 'next/link';
import { useState } from 'react';
import { Badge } from './ui';
import { cx } from './list-kit';
import { fmtDateTime, type PlatformAuditEntry } from '../lib/platform';

const KIND_TONE: Record<string, 'accent' | 'info' | 'neutral' | 'warn'> = { platform: 'accent', user: 'info', system: 'neutral', anonymous: 'warn', client: 'neutral' };
const KIND_LABEL: Record<string, string> = { platform: 'Staff', user: 'User', system: 'System', anonymous: 'Anonymous', client: 'Client' };

export function AuditTable({ rows, showWorkspace = true }: { rows: PlatformAuditEntry[]; showWorkspace?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!rows.length) return <p className="py-6 text-center text-sm text-fg-3">No entries.</p>;
  return (
    <ul className="divide-y divide-line">
      {rows.map((r) => {
        const expanded = open === r.id;
        const hasDiff = r.before !== null || r.after !== null;
        return (
          <li key={r.id} className="py-2">
            <button type="button" disabled={!hasDiff} onClick={() => setOpen(expanded ? null : r.id)} aria-expanded={hasDiff ? expanded : undefined}
              className={cx('flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-left text-sm', hasDiff && 'hover:text-fg')}>
              <span className="w-[120px] shrink-0 whitespace-nowrap font-mono text-xs text-fg-3">{fmtDateTime(r.at)}</span>
              <Badge tone={KIND_TONE[r.actorKind] ?? 'neutral'}>{KIND_LABEL[r.actorKind] ?? r.actorKind}</Badge>
              <span className="min-w-0 truncate font-medium">{r.actorName ?? (r.actorId ? r.actorId.slice(0, 8) : '—')}</span>
              <code className="min-w-0 truncate rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs">{r.action}</code>
              {showWorkspace && r.workspaceId && (
                <Link href={`/admin/workspaces/${r.workspaceId}`} onClick={(e) => e.stopPropagation()} className="min-w-0 truncate text-xs text-accent hover:underline">{r.workspaceName ?? r.workspaceId.slice(0, 8)}</Link>
              )}
              {r.ip && <span className="hidden font-mono text-xs text-fg-3 lg:inline">{r.ip}</span>}
            </button>
            {expanded && (
              <div className="mt-2 grid gap-2 md:grid-cols-2">
                {(['before', 'after'] as const).map((k) => (
                  <div key={k} className="min-w-0">
                    <p className="mb-1 text-xs uppercase tracking-[0.04em] text-fg-3">{k}</p>
                    <pre className="max-h-48 overflow-auto rounded-ctl bg-surface-2 p-2 font-mono text-xs">{r[k] === null ? '—' : JSON.stringify(r[k], null, 2)}</pre>
                  </div>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
