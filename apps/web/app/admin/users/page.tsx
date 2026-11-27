'use client';
import { useEffect, useState } from 'react';
import { DataTable, Pager, type Column } from '../../../components/admin';
import { Avatar, fmtAgo, SearchBox, Segmented } from '../../../components/list-kit';
import { Badge, ErrorBanner, PageHeader } from '../../../components/ui';
import { fmtDate, qs, usePlatform, type PlatformPage, type PlatformUserRow } from '../../../lib/platform';

type Filter = 'all' | 'staff' | 'banned';

const COLUMNS: Column<PlatformUserRow>[] = [
  { key: 'name', head: 'Person', cell: (u) => <span className="flex items-center gap-2.5"><Avatar name={u.name} size="sm" round /><span className="min-w-0"><span className="block max-w-[220px] truncate">{u.name}</span><span className="block max-w-[220px] truncate text-xs font-normal text-fg-3">{u.email}</span></span></span> },
  { key: 'flags', head: 'Status', cell: (u) => <span className="flex flex-wrap gap-1">
    {u.banned && <Badge tone="bad">Banned</Badge>}
    {u.platformRole !== 'none' && <Badge tone="accent">{u.platformRole === 'superadmin' ? 'Super admin' : 'Support'}</Badge>}
    {!u.emailVerified && <Badge tone="warn">Unverified</Badge>}
    {!u.banned && u.platformRole === 'none' && u.emailVerified && <Badge tone="ok">Active</Badge>}
  </span> },
  { key: 'ws', head: 'Workspaces', hideBelow: 'sm', className: 'text-right', cell: (u) => <span className="font-mono">{u.workspaces}</span> },
  { key: 'login', head: 'Last sign-in', hideBelow: 'md', cell: (u) => <span className="whitespace-nowrap text-fg-2">{u.lastLoginAt ? fmtAgo(u.lastLoginAt) : 'Never'}</span> },
  { key: 'created', head: 'Joined', hideBelow: 'lg', cell: (u) => <span className="whitespace-nowrap text-fg-2">{fmtDate(u.createdAt)}</span> },
];

export default function UsersPage() {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState(1);
  useEffect(() => { const t = setTimeout(() => { setDebounced(q.trim()); setPage(1); }, 250); return () => clearTimeout(t); }, [q]);
  const list = usePlatform<PlatformPage<PlatformUserRow>>(`/users${qs({ q: debounced, page, pageSize: 25, banned: filter === 'banned' ? 'true' : undefined, platformRole: undefined })}`);
  const rows = filter === 'staff' ? list.data?.items.filter((u) => u.platformRole !== 'none') : list.data?.items;
  return (
    <>
      <PageHeader title="Users" subtitle="Every account across all workspaces. Open one to see their workspaces, sessions and activity." />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchBox value={q} onChange={setQ} placeholder="Name or email" label="Search users" />
        <Segmented label="Show" value={filter} onChange={(v) => { setFilter(v); setPage(1); }} options={[{ id: 'all', label: 'All' }, { id: 'staff', label: 'Staff' }, { id: 'banned', label: 'Banned' }]} />
      </div>
      <ErrorBanner error={list.error} />
      <DataTable label="Users" rows={rows} columns={COLUMNS} rowKey={(u) => u.id} href={(u) => `/admin/users/${u.id}`} loading={list.isLoading} empty={debounced ? `Nobody matches “${debounced}”.` : 'No users.'} />
      {list.data && filter !== 'staff' && <Pager page={page} pageSize={25} total={list.data.total} onPage={setPage} />}
    </>
  );
}
