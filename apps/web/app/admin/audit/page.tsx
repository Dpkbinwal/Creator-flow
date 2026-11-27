'use client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AuditTable } from '../../../components/admin-audit';
import { Section } from '../../../components/admin';
import { SearchBox, Segmented } from '../../../components/list-kit';
import { Button, ErrorBanner, PageHeader, Skeleton } from '../../../components/ui';
import { api } from '../../../lib/api';
import { qs, type PlatformAuditEntry } from '../../../lib/platform';

type Scope = 'all' | 'platform' | 'system';
const HINT: Record<Scope, string> = {
  all: 'Every audited action in every workspace.',
  platform: 'What CreatorFlow staff did: support views, plan changes, suspensions, bans, role grants.',
  system: 'Events outside any workspace: failed sign-ins for unknown emails, platform roles, two-factor.',
};

export default function PlatformAuditPage() {
  const [scope, setScope] = useState<Scope>('platform');
  const [action, setAction] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => { const t = setTimeout(() => setDebounced(action.trim()), 300); return () => clearTimeout(t); }, [action]);
  const params = { scope, action: debounced, limit: 50 };
  const q = useInfiniteQuery({
    queryKey: ['platform', 'audit', params],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => (await api<{ items: PlatformAuditEntry[]; nextCursor: string | null }>(`/platform/audit${qs({ ...params, cursor: pageParam })}`)).data,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <PageHeader title="Audit log" subtitle="Append-only; entries cannot be edited or deleted."
        actions={<a href={`/api/v1/platform/audit/export.csv${qs({ scope, action: debounced })}`} className="inline-flex h-9 items-center rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium hover:bg-surface-2">Export CSV</a>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented label="Scope" value={scope} onChange={setScope} options={[{ id: 'platform', label: 'Staff actions' }, { id: 'system', label: 'Outside workspaces' }, { id: 'all', label: 'Everything' }]} />
        <SearchBox value={action} onChange={setAction} placeholder="Action contains… (e.g. login_failed)" label="Filter by action" />
      </div>
      <ErrorBanner error={q.error} />
      <Section title={HINT[scope]}>
        {q.isLoading ? <Skeleton className="h-64 w-full" /> : <AuditTable rows={rows} />}
        {q.hasNextPage && <div className="mt-3 text-center"><Button variant="secondary" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button></div>}
      </Section>
    </>
  );
}
