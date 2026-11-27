'use client';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { DataTable, Pager } from '../../../components/admin';
import { RUN_COLUMNS_WITH_WS } from '../../../components/admin-runs';
import { Segmented } from '../../../components/list-kit';
import { ErrorBanner, PageHeader } from '../../../components/ui';
import { qs, usePlatform, type PlatformPage, type PlatformRunView } from '../../../lib/platform';

type Status = 'failed' | 'stuck' | 'active' | 'all';
const EMPTY: Record<Status, string> = { failed: 'No failed runs. 🎉', stuck: 'No run is stuck (running without progress for an hour).', active: 'Nothing is running right now.', all: 'No runs yet.' };

function Runs() {
  const workspaceId = useSearchParams().get('workspaceId') ?? undefined;
  const [status, setStatus] = useState<Status>(workspaceId ? 'all' : 'failed');
  const [page, setPage] = useState(1);
  const list = usePlatform<PlatformPage<PlatformRunView>>(`/runs${qs({ status, workspaceId, page, pageSize: 25 })}`, { refetchInterval: 30_000 });
  return (
    <>
      <PageHeader title="Runs" subtitle={workspaceId ? 'Runs of one workspace.' : 'Runs across every customer: what failed, what is stuck, what is running.'} />
      <div className="mb-4"><Segmented label="Show" value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ id: 'failed', label: 'Failed' }, { id: 'stuck', label: 'Stuck' }, { id: 'active', label: 'Active' }, { id: 'all', label: 'All' }]} /></div>
      <ErrorBanner error={list.error} />
      <DataTable label="Runs" rows={list.data?.items} columns={RUN_COLUMNS_WITH_WS} rowKey={(r) => r.id} loading={list.isLoading} empty={EMPTY[status]} />
      {list.data && <Pager page={page} pageSize={25} total={list.data.total} onPage={setPage} />}
      <p className="mt-4 text-sm text-fg-3">To look inside a run, open its workspace and use “View as support”: the run page shows every step and log.</p>
    </>
  );
}

export default function RunsPage() {
  return <Suspense><Runs /></Suspense>;
}
