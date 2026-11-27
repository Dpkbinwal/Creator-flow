'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { Dialog } from '../../../components/dialog';
import { Icon } from '../../../components/icons';
import { Avatar, cx, EmptyHero, fmtAgo, NoMatches, SearchBox, Segmented, StatTile, useView, ViewToggle } from '../../../components/list-kit';
import { PlatformMark } from '../../../components/publishing';
import { Badge, Button, Card, ErrorBanner, Field, Input, PageHeader, PLATFORM_LABEL, PlatformPicker, Skeleton } from '../../../components/ui';
import { api, ApiError, type Client, type Page } from '../../../lib/api';

type Filter = 'active' | 'archived' | 'all';

export default function ClientsPage() {
  const qc = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('active');
  const [view, setView] = useView('clients');
  const [form, setForm] = useState({ name: '', contactEmail: '', defaultPlatforms: [] as string[] });
  const list = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  // After a client offboarding (the client page sends ?removed=<name>): say what happened, once.
  const [removed, setRemoved] = useState<string | null>(null);
  useEffect(() => {
    const name = new URLSearchParams(window.location.search).get('removed');
    if (!name) return;
    setRemoved(name);
    router.replace('/clients', { scroll: false });
  }, [router]);
  const create = useMutation({
    mutationFn: () => api<Client>('/clients', { method: 'POST', body: { ...form, name: form.name.trim(), contactEmail: form.contactEmail || null } }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['clients'] });
      setForm({ name: '', contactEmail: '', defaultPlatforms: [] });
      setOpen(false);
      router.push(`/clients/${r.data.id}`);
    },
  });
  const fe = create.error instanceof ApiError ? create.error.fieldErrors() : {};

  const all = list.data?.items ?? [];
  const active = all.filter((c) => !c.archivedAt);
  const archived = all.length - active.length;
  const projects = active.reduce((n, c) => n + (c._count?.projects ?? 0), 0);
  const platforms = new Set(active.flatMap((c) => c.defaultPlatforms)).size;
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return all
      .filter((c) => (filter === 'all' ? true : filter === 'active' ? !c.archivedAt : !!c.archivedAt))
      .filter((c) => !t || c.name.toLowerCase().includes(t) || c.contactEmail?.toLowerCase().includes(t))
      .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  }, [all, q, filter]);
  const closeDialog = () => { setOpen(false); create.reset(); };

  return (
    <>
      <PageHeader
        title="Clients"
        subtitle="The brands you produce videos for. Each client has its own brand kit, projects and social accounts."
        actions={<Button onClick={() => setOpen(true)}><Icon name="plus" className="h-4 w-4" />New client</Button>}
      />
      {removed && (
        <div role="status" className="mb-6 flex items-center gap-2 rounded-card border border-ok/30 bg-ok-soft px-4 py-3 text-sm">
          <Icon name="check" className="h-4 w-4 text-ok" />
          <span className="min-w-0 flex-1">{removed} and all of its data were deleted. The deletion is recorded in the audit log.</span>
          <button type="button" onClick={() => setRemoved(null)} aria-label="Dismiss" className="text-fg-3 hover:text-fg"><Icon name="x" className="h-4 w-4" /></button>
        </div>
      )}

      {list.isLoading ? (
        <>
          <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[76px] rounded-card" />)}</div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[190px] rounded-card" />)}</div>
        </>
      ) : <ErrorBanner error={list.error} />}

      {list.data && (all.length === 0 ? (
        <EmptyHero icon="building" title="Add your first client" body="A client is a brand you make videos for. Give it a brand kit once and every video follows it."
          action={<Button onClick={() => setOpen(true)}><Icon name="plus" className="h-4 w-4" />New client</Button>} />
      ) : (
        <>
          <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile icon="building" label="Active clients" value={active.length} hint={archived ? `${archived} archived` : 'None archived'} />
            <StatTile icon="folder" label="Projects" value={projects} hint="Across active clients" tone="ok" />
            <StatTile icon="share" label="Platforms in use" value={platforms} hint="Default publishing targets" tone="warn" />
            <StatTile icon="clock" label="Newest client" value={<span className="font-sans text-base">{fmtAgo(active[0] ? [...active].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))[0]!.createdAt : null)}</span>} hint={[...active].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))[0]?.name} />
          </div>

          <div className="mb-4 flex flex-wrap items-center gap-2">
            <SearchBox value={q} onChange={setQ} placeholder="Search by name or email" label="Search clients" />
            <Segmented label="Show" value={filter} onChange={setFilter} options={[
              { id: 'active', label: 'Active', count: active.length }, { id: 'archived', label: 'Archived', count: archived }, { id: 'all', label: 'All', count: all.length },
            ]} />
            <div className="ml-auto"><ViewToggle view={view} onChange={setView} /></div>
          </div>

          {shown.length === 0 ? <NoMatches query={q.trim()} onClear={() => { setQ(''); setFilter('all'); }} /> : view === 'grid' ? (
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {shown.map((c) => <li key={c.id}><ClientCard c={c} /></li>)}
            </ul>
          ) : (
            <Card className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-base">
                <thead className="border-b border-line text-xs uppercase tracking-[0.04em] text-fg-3">
                  <tr><th className="px-5 py-2.5 font-medium">Client</th><th className="px-3 py-2.5 font-medium">Platforms</th><th className="px-3 py-2.5 text-right font-medium">Projects</th><th className="px-3 py-2.5 font-medium">Added</th><th className="px-5 py-2.5" /></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {shown.map((c) => (
                    <tr key={c.id} className="group cursor-pointer hover:bg-surface-2" onClick={() => router.push(`/clients/${c.id}`)}>
                      <td className="px-5 py-3">
                        <Link href={`/clients/${c.id}`} className="flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
                          <Avatar name={c.name} size="sm" />
                          <span className="min-w-0"><span className="block truncate font-medium">{c.name}</span><span className="block truncate text-xs text-fg-3">{c.contactEmail ?? 'No contact email'}</span></span>
                          {c.archivedAt && <Badge tone="warn">Archived</Badge>}
                        </Link>
                      </td>
                      <td className="px-3 py-3"><Platforms list={c.defaultPlatforms} /></td>
                      <td className="px-3 py-3 text-right font-mono">{c._count?.projects ?? 0}</td>
                      <td className="px-3 py-3 text-sm text-fg-2">{fmtAgo(c.createdAt)}</td>
                      <td className="px-5 py-3 text-right">
                        <Link href={`/projects?clientId=${c.id}`} onClick={(e) => e.stopPropagation()} className="text-sm text-fg-2 hover:text-fg">Projects →</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </>
      ))}

      <Dialog open={open} onClose={closeDialog} title="New client"
        footer={<><Button variant="secondary" onClick={closeDialog}>Cancel</Button><Button type="submit" form="new-client" disabled={create.isPending || !form.name.trim()}>{create.isPending ? 'Creating…' : 'Create client'}</Button></>}>
        <form id="new-client" className="grid gap-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <div className="flex items-center gap-3 rounded-ctl border border-line bg-surface-2 p-3">
            <Avatar name={form.name.trim() || '?'} size="lg" />
            <div className="min-w-0 text-sm"><p className="truncate font-medium">{form.name.trim() || 'Client name'}</p><p className="text-fg-3">You can add a brand kit (colours, tone, voice) next.</p></div>
          </div>
          <Field label="Name" error={fe.name}><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Brewed Awakening Café" required autoFocus /></Field>
          <Field label="Contact email" error={fe.contactEmail} hint="Where review links go by default"><Input type="email" value={form.contactEmail} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} placeholder="marketing@brand.com" /></Field>
          <Field group label="Default platforms"><PlatformPicker value={form.defaultPlatforms} onChange={(v) => setForm({ ...form, defaultPlatforms: v })} /></Field>
          {!Object.keys(fe).length && <ErrorBanner error={create.error} />}
        </form>
      </Dialog>
    </>
  );
}

function Platforms({ list }: { list: string[] }) {
  if (!list.length) return <span className="text-sm text-fg-3">None</span>;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {list.map((p) => <span key={p} title={PLATFORM_LABEL[p]} className="inline-flex items-center gap-1 text-xs text-fg-2"><PlatformMark platform={p as never} size="xs" /><span className="sr-only">{PLATFORM_LABEL[p]}</span></span>)}
    </span>
  );
}

function ClientCard({ c }: { c: Client }) {
  const n = c._count?.projects ?? 0;
  return (
    <Card className={cx('group relative flex h-full flex-col overflow-hidden transition-all hover:-translate-y-0.5 hover:border-line-2 hover:shadow-lg', c.archivedAt && 'opacity-70')}>
      <div className="flex items-start gap-3 p-5 pb-4">
        <Avatar name={c.name} size="lg" />
        <div className="min-w-0 flex-1">
          <Link href={`/clients/${c.id}`} className="block truncate font-semibold tracking-tight after:absolute after:inset-0">{c.name}</Link>
          <p className="truncate text-sm text-fg-3">{c.contactEmail ?? 'No contact email'}</p>
        </div>
        {c.archivedAt ? <Badge tone="warn">Archived</Badge> : <Icon name="chevron" className="h-4 w-4 text-fg-3 opacity-0 transition-opacity group-hover:opacity-100" />}
      </div>
      <dl className="grid grid-cols-3 gap-2 border-y border-line bg-surface-2/40 px-5 py-3 text-sm">
        <div><dt className="text-xs text-fg-3">Projects</dt><dd className="font-mono font-semibold">{n}</dd></div>
        <div><dt className="text-xs text-fg-3">Language</dt><dd className="uppercase">{c.language}</dd></div>
        <div className="min-w-0"><dt className="text-xs text-fg-3">Timezone</dt><dd className="truncate" title={c.timezone}>{c.timezone.split('/').pop()?.replace('_', ' ')}</dd></div>
      </dl>
      <div className="mt-auto flex items-center justify-between gap-2 px-5 py-3">
        <Platforms list={c.defaultPlatforms} />
        <span className="relative z-10 flex items-center gap-1">
          <Link href={`/projects?clientId=${c.id}`} className="rounded-ctl px-2 py-1 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">Projects</Link>
          <Link href={`/social?clientId=${c.id}`} className="rounded-ctl px-2 py-1 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">Accounts</Link>
        </span>
      </div>
    </Card>
  );
}
