'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { DataTable, Pager, PlanBadge, WsStatusBadge, type Column } from '../../../components/admin';
import { Dialog } from '../../../components/dialog';
import { Icon } from '../../../components/icons';
import { fmtAgo, SearchBox, Segmented } from '../../../components/list-kit';
import { Button, ErrorBanner, Field, Input, PageHeader, Select } from '../../../components/ui';
import { ApiError, PLAN_IDS } from '../../../lib/api';
import { fmtDate, fmtUsd, PLAN_NAME, qs, usePlatform, usePlatformAction, type PlatformPage, type PlatformWorkspaceRow } from '../../../lib/platform';
import { useMe } from '../../../lib/session';
import { CopyField } from '../../../components/admin-copy';

type Status = 'active' | 'suspended' | 'deleted';
type Sort = 'created' | 'name' | 'activity' | 'spend';

const COLUMNS: Column<PlatformWorkspaceRow>[] = [
  { key: 'name', head: 'Workspace', cell: (w) => <span className="block max-w-[260px] truncate">{w.name}</span> },
  { key: 'owner', head: 'Owner', hideBelow: 'md', cell: (w) => w.owner ? <span className="block max-w-[220px]"><span className="block truncate">{w.owner.name}</span><span className="block truncate text-xs text-fg-3">{w.owner.email}</span></span> : <span className="text-fg-3">No owner yet</span> },
  { key: 'plan', head: 'Plan', cell: (w) => <span className="flex flex-wrap items-center gap-1"><PlanBadge planId={w.planId} status={w.subscriptionStatus} />{w.staffTags.map((t) => <span key={t} className="rounded-full bg-surface-3 px-2 py-0.5 text-[11px] text-fg-2">{t}</span>)}</span> },
  { key: 'status', head: 'Status', hideBelow: 'sm', cell: (w) => <WsStatusBadge status={w.status} /> },
  { key: 'videos', head: 'Videos (period)', hideBelow: 'lg', className: 'text-right', cell: (w) => <span className="font-mono">{w.videosThisPeriod}<span className="text-fg-3">/{w.videoLimit ?? '∞'}</span></span> },
  { key: 'spend', head: 'AI this month', hideBelow: 'md', className: 'text-right', cell: (w) => <span className="font-mono">{fmtUsd(w.aiSpendMonthUsd)}</span> },
  { key: 'members', head: 'Members', hideBelow: 'xl', className: 'text-right', cell: (w) => <span className="font-mono">{w.members}</span> },
  { key: 'runs', head: 'Runs 30 d', hideBelow: 'xl', className: 'text-right', cell: (w) => <span className="font-mono">{w.runsLast30d}</span> },
  { key: 'active', head: 'Last active', hideBelow: 'lg', cell: (w) => <span className="whitespace-nowrap text-fg-2">{w.lastActiveAt ? fmtAgo(w.lastActiveAt) : 'Never'}</span> },
  { key: 'created', head: 'Created', hideBelow: 'xl', cell: (w) => <span className="whitespace-nowrap text-fg-2" title={w.createdVia}>{fmtDate(w.createdAt)}</span> },
];

export default function WorkspacesPage() {
  const { data: me } = useMe();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [status, setStatus] = useState<Status>('active');
  const [plan, setPlan] = useState('');
  const [tag, setTag] = useState('');
  const [sort, setSort] = useState<Sort>('created');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  useEffect(() => { const t = setTimeout(() => { setDebounced(q.trim()); setPage(1); }, 250); return () => clearTimeout(t); }, [q]);
  const list = usePlatform<PlatformPage<PlatformWorkspaceRow>>(`/workspaces${qs({ q: debounced, status, plan, tag: tag.trim().toLowerCase(), sort, page, pageSize: 25 })}`);

  return (
    <>
      <PageHeader title="Workspaces" subtitle="Every customer. Click one to see its members, runs, spend and billing, or to act on it."
        actions={me?.platformRole === 'superadmin' && <Button onClick={() => setCreating(true)}><Icon name="plus" className="h-4 w-4" />New workspace</Button>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchBox value={q} onChange={setQ} placeholder="Name, owner or member email, or id" label="Search workspaces" />
        <Segmented label="Status" value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ id: 'active', label: 'Active' }, { id: 'suspended', label: 'Suspended' }, { id: 'deleted', label: 'Deleted' }]} />
        <Input aria-label="Tag" placeholder="Tag" value={tag} onChange={(e) => { setTag(e.target.value); setPage(1); }} className="h-9 w-32" />
        <Select aria-label="Plan" value={plan} onChange={(e) => { setPlan(e.target.value); setPage(1); }} className="h-9 w-auto">
          <option value="">All plans</option>
          {PLAN_IDS.map((p) => <option key={p} value={p}>{PLAN_NAME[p]}</option>)}
        </Select>
        <Select aria-label="Sort" value={sort} onChange={(e) => { setSort(e.target.value as Sort); setPage(1); }} className="h-9 w-auto">
          <option value="created">Newest first</option><option value="activity">Recently active</option><option value="spend">Highest AI spend</option><option value="name">Name A–Z</option>
        </Select>
      </div>
      <ErrorBanner error={list.error} />
      <DataTable label="Workspaces" rows={list.data?.items} columns={COLUMNS} rowKey={(w) => w.id} href={(w) => `/admin/workspaces/${w.id}`} loading={list.isLoading}
        empty={debounced ? `No workspace matches “${debounced}”.` : `No ${status} workspaces.`} />
      {list.data && <Pager page={page} pageSize={25} total={list.data.total} onPage={setPage} />}
      <NewWorkspaceDialog open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

function NewWorkspaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [form, setForm] = useState({ name: '', ownerEmail: '', ownerName: '', planId: 'agency', trialDays: 14 });
  const create = usePlatformAction<typeof form, { workspaceId: string; invite: { link: string; delivery: string; email: string } }>('POST', '/platform/workspaces', (f) => ({ ...f, ownerName: f.ownerName.trim() || undefined }));
  useEffect(() => { if (open) { setForm({ name: '', ownerEmail: '', ownerName: '', planId: 'agency', trialDays: 14 }); create.reset(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const fe = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  const done = create.data;
  return (
    <Dialog open={open} onClose={onClose} title={done ? 'Workspace created' : 'New customer workspace'}
      footer={done
        ? <><Button variant="secondary" onClick={onClose}>Close</Button><Button onClick={() => router.push(`/admin/workspaces/${done.workspaceId}`)}>Open workspace</Button></>
        : <><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="new-ws" disabled={create.isPending || !form.name.trim() || !form.ownerEmail}>{create.isPending ? 'Creating…' : 'Create and invite owner'}</Button></>}>
      {done ? (
        <div className="space-y-4">
          <p className="flex items-center gap-2 rounded-ctl bg-ok-soft px-3 py-2.5 text-ok"><Icon name="check" className="h-5 w-5" />{done.invite.delivery === 'sent' ? `Owner invite emailed to ${done.invite.email}.` : `Owner invite created for ${done.invite.email}.`}</p>
          <CopyField label="Owner invite link (72 h, single use)" value={done.invite.link} />
          <p className="text-sm text-fg-3">{done.invite.delivery === 'sent' ? 'You can also send the link yourself.' : 'Email is not configured, so send this link to the owner privately.'} They join with an existing CreatorFlow account or create one.</p>
        </div>
      ) : (
        <form id="new-ws" className="grid gap-4" onSubmit={(e) => { e.preventDefault(); create.mutate(form); }}>
          {!Object.keys(fe).length && <ErrorBanner error={create.error} />}
          <Field label="Workspace name" error={fe.name}><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Acme Media" autoFocus /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Owner email" error={fe.ownerEmail}><Input type="email" value={form.ownerEmail} onChange={(e) => setForm({ ...form, ownerEmail: e.target.value })} placeholder="owner@acme.com" /></Field>
            <Field label="Owner name (optional)"><Input value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} /></Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Plan"><Select value={form.planId} onChange={(e) => setForm({ ...form, planId: e.target.value })}>{PLAN_IDS.map((p) => <option key={p} value={p}>{PLAN_NAME[p]}</option>)}</Select></Field>
            <Field label="Trial days" hint="0 = start as paid (no trial)" error={fe.trialDays}><Input type="number" min={0} max={90} value={form.trialDays} onChange={(e) => setForm({ ...form, trialDays: Number(e.target.value) })} /></Field>
          </div>
        </form>
      )}
    </Dialog>
  );
}
