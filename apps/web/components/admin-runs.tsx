'use client';
import Link from 'next/link';
import { RunStatusBadge, type Column } from './admin';
import { fmtAgo } from './list-kit';
import { fmtUsd, type PlatformRunView } from '../lib/platform';

/** Run columns for the Admin Panel (workspace detail and the cross-tenant Runs page). */
export const RUN_COLUMNS: Column<PlatformRunView>[] = [
  { key: 'project', head: 'Project', cell: (r) => <span className="block max-w-[240px] truncate">{r.projectTitle}</span> },
  { key: 'status', head: 'Status', cell: (r) => <RunStatusBadge status={r.status} /> },
  { key: 'error', head: 'Error', hideBelow: 'md', cell: (r) => <span className="block max-w-[360px] truncate text-fg-2" title={r.error ?? undefined}>{r.error ?? (r.gateReason ? `Waiting: ${r.gateReason}` : '—')}</span> },
  { key: 'cost', head: 'Cost', hideBelow: 'sm', className: 'text-right', cell: (r) => <span className="font-mono">{fmtUsd(r.costUsd)}</span> },
  { key: 'updated', head: 'Updated', hideBelow: 'lg', cell: (r) => <span className="whitespace-nowrap text-fg-2">{fmtAgo(r.updatedAt)}</span> },
];


/** Same, plus which customer the run belongs to. */
export const RUN_COLUMNS_WITH_WS: Column<PlatformRunView>[] = [
  { key: 'ws', head: 'Workspace', cell: (r) => <Link href={`/admin/workspaces/${r.workspaceId}`} className="block max-w-[200px] truncate font-medium hover:underline">{r.workspaceName}</Link> },
  ...RUN_COLUMNS,
];
