'use client';
// Media Library (FR-MED-01/02; prototype VIEWS.media): every generated and uploaded asset, filterable by type,
// client, project and date (filters combine), lazy thumbnails, cursor paging with infinite scroll, a preview
// dialog (image, video, audio; HTML opens in a new tab), downloads and drag-drop uploads.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { confirmDialog } from '../../../components/confirm';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cx, Dialog, Facts } from '../../../components/content';
import { Icon } from '../../../components/icons';
import { KIND_LABEL, KIND_PLURAL, mediaIcon, Uploader } from '../../../components/media';
import { Button, Card, Empty, ErrorBanner, Field, Input, PageHeader, Select } from '../../../components/ui';
import { api, type Client, type MediaItemView, type Page, type Project } from '../../../lib/api';
import { fmtBytes, fmtClock, fmtWhen } from '../../../lib/content';

const KIND_CHIPS = ['image', 'clip', 'render', 'audio', 'motion_html', 'upload', 'thumbnail', 'preview', 'timings'] as const;
const withDownload = (url: string) => `${url}${url.includes('?') ? '&' : '?'}download=1`;
const titleOf = (m: MediaItemView) => m.name ?? `${KIND_LABEL[m.kind] ?? m.kind}${m.projectTitle ? ` · ${m.projectTitle}` : ''}`;

type Filters = { kind: string; clientId: string; projectId: string; from: string; to: string; archived: 'no' | 'yes' };
const NO_FILTERS: Filters = { kind: '', clientId: '', projectId: '', from: '', to: '', archived: 'no' };

export default function MediaLibrary() {
  const qc = useQueryClient();
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [open, setOpen] = useState<MediaItemView | null>(null);
  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  const projects = useQuery({ queryKey: ['projects', 'media-filter'], queryFn: async () => (await api<Page<Project>>('/projects?limit=100')).data });
  const projectOptions = (projects.data?.items ?? []).filter((p) => !f.clientId || p.clientId === f.clientId);

  const rangeError = f.from && f.to && f.from > f.to ? '“From” is after “To”.' : undefined;
  const qs = useMemo(() => {
    const p = new URLSearchParams({ limit: '40' });
    if (f.kind) p.set('kind', f.kind);
    if (f.clientId) p.set('clientId', f.clientId);
    if (f.projectId) p.set('projectId', f.projectId);
    if (f.from) p.set('from', new Date(`${f.from}T00:00:00`).toISOString());
    if (f.to) p.set('to', new Date(`${f.to}T23:59:59.999`).toISOString());
    if (f.archived === 'yes') p.set('archived', 'yes');
    return p.toString();
  }, [f]);
  const list = useInfiniteQuery({
    queryKey: ['media', qs],
    enabled: !rangeError,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => (await api<Page<MediaItemView>>(`/media?${qs}${pageParam ? `&cursor=${pageParam}` : ''}`)).data,
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: (prev) => prev, // keep the grid while a new filter loads
  });
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const filtered = JSON.stringify(f) !== JSON.stringify(NO_FILTERS);

  // Infinite scroll: load the next page when the sentinel comes into view (the button stays as a fallback).
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage || isFetchingNextPage) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) fetchNextPage(); }, { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const set = (p: Partial<Filters>) => setF((x) => ({ ...x, ...p }));

  return (
    <>
      <PageHeader title="Media Library" subtitle="Every generated and uploaded asset, linked to its project and client. Links to files are private and short-lived." />

      <section aria-label="Upload" className="mb-6">
        <Uploader projects={(projects.data?.items ?? []).map((p) => ({ id: p.id, title: p.title }))} onUploaded={() => qc.invalidateQueries({ queryKey: ['media'] })} />
      </section>

      <Card className="mb-4 p-4">
        <div role="radiogroup" aria-label="Type" className="flex flex-wrap gap-1.5">
          {[['', 'All'] as const, ...KIND_CHIPS.map((k) => [k, KIND_PLURAL[k]] as const)].map(([k, label]) => (
            <button
              key={k || 'all'}
              type="button"
              role="radio"
              aria-checked={f.kind === k}
              onClick={() => set({ kind: k })}
              className={cx('h-8 rounded-full border px-3 text-sm', f.kind === k ? 'border-accent bg-accent-soft font-medium text-fg' : 'border-line-2 text-fg-2 hover:bg-surface-2', ['thumbnail', 'preview', 'timings'].includes(k) && f.kind !== k && 'border-dashed text-fg-3')}
            >
              {label}
            </button>
          ))}
          <button type="button" role="switch" aria-checked={f.archived === 'yes'} onClick={() => set({ archived: f.archived === 'yes' ? 'no' : 'yes' })} data-testid="media-archived"
            className={cx('ml-auto inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm', f.archived === 'yes' ? 'border-accent bg-accent-soft font-medium text-fg' : 'border-line-2 text-fg-2 hover:bg-surface-2')}>
            <Icon name="folder" className="h-3.5 w-3.5" />Archived
          </button>
        </div>
        <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_160px_160px_auto]">
          <Field label="Client">
            <Select aria-label="Client" value={f.clientId} onChange={(e) => set({ clientId: e.target.value, projectId: '' })}>
              <option value="">All clients</option>
              {clients.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Project">
            <Select aria-label="Project" value={f.projectId} onChange={(e) => set({ projectId: e.target.value })}>
              <option value="">All projects</option>
              {projectOptions.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </Select>
          </Field>
          <Field label="From" error={rangeError}>
            <Input type="date" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} aria-invalid={!!rangeError || undefined} />
          </Field>
          <Field label="To">
            <Input type="date" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} />
          </Field>
          <div className="flex items-end">
            <Button variant="ghost" disabled={!filtered} onClick={() => setF(NO_FILTERS)}>Clear filters</Button>
          </div>
        </div>
      </Card>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm text-fg-3" aria-live="polite">
        <span>
          {list.isLoading ? 'Loading…' : `${items.length}${list.hasNextPage ? '+' : ''} asset${items.length === 1 ? '' : 's'}${filtered ? ' match' : ''}`}
          {list.isFetching && !list.isLoading && !list.isFetchingNextPage && ' · updating…'}
        </span>
        {!f.kind && <span>Internal files (thumbnails, previews, timings) are hidden unless you pick their type.</span>}
      </div>

      <ErrorBanner error={list.error} />
      {list.isLoading ? (
        <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" aria-busy="true" aria-label="Loading">
          {Array.from({ length: 10 }, (_, i) => <div key={i} className="aspect-[4/5] animate-pulse rounded-card border border-line bg-surface-2" />)}
        </div>
      ) : !items.length && !list.error ? (
        filtered ? (
          <Empty title="No assets match these filters" body="Try another type, a wider date range, or clear the filters." action={<Button variant="secondary" onClick={() => setF(NO_FILTERS)}>Clear filters</Button>} />
        ) : (
          <Empty title="The library is empty" body="Images, clips, voice-overs, Motion HTML and final renders appear here as runs make them. Drop your own files above to add them." />
        )
      ) : (
        <ul aria-label="Assets" className={cx('grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5', list.isPlaceholderData && 'opacity-60')}>
          {items.map((m) => <AssetCard key={m.id} m={m} onOpen={() => setOpen(m)} />)}
        </ul>
      )}

      {list.hasNextPage && (
        <div ref={sentinel} className="mt-6 flex justify-center">
          <Button variant="secondary" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>{list.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button>
        </div>
      )}

      <PreviewDialog m={open} onClose={() => setOpen(null)} onChanged={(m) => { void qc.invalidateQueries({ queryKey: ['media'] }); setOpen(m); }} />
    </>
  );
}

function AssetCard({ m, onOpen }: { m: MediaItemView; onOpen: () => void }) {
  const title = titleOf(m);
  const [broken, setBroken] = useState(false);
  return (
    <li>
      <button type="button" onClick={onOpen} aria-label={`Open ${title}`} className="group flex w-full flex-col overflow-hidden rounded-card border border-line bg-surface text-left hover:border-line-2 hover:bg-surface-2">
        <span className="relative block aspect-[4/5] w-full overflow-hidden bg-surface-3">
          {m.thumbUrl && !broken ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={m.thumbUrl} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
          ) : (
            <span className="grid h-full w-full place-items-center text-fg-3"><Icon name={mediaIcon(m.kind, m.mime)} className="h-8 w-8" /></span>
          )}
          <span className="absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white">{KIND_LABEL[m.kind] ?? m.kind}</span>
          {m.durationMs ? <span className="absolute bottom-2 right-2 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[11px] text-white">{fmtClock(m.durationMs)}</span> : null}
        </span>
        <span className="block min-w-0 px-3 py-2">
          <span className="block truncate text-sm font-medium" title={title}>{title}</span>
          <span className="block truncate text-xs text-fg-3">{fmtBytes(m.bytes)} · {new Date(m.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}{m.clientName ? ` · ${m.clientName}` : ''}</span>
        </span>
      </button>
    </li>
  );
}

function PreviewDialog({ m, onClose, onChanged }: { m: MediaItemView | null; onClose: () => void; onChanged: (m: MediaItemView | null) => void }) {
  if (!m) return null;
  return <Preview key={m.id} m={m} onClose={onClose} onChanged={onChanged} />;
}

/** docs/35 G33: rename, archive / restore and delete (refused with the reason while the file is still used). */
function Preview({ m, onClose, onChanged }: { m: MediaItemView; onClose: () => void; onChanged: (m: MediaItemView | null) => void }) {
  const title = titleOf(m);
  const html = m.mime === 'text/html';
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(m.name ?? '');
  const patch = useMutation({
    mutationFn: (body: { name?: string; archived?: boolean }) => api<{ name: string | null; archivedAt: string | null }>(`/media/${m.id}`, { method: 'PATCH', body }),
    onSuccess: (r) => { setRenaming(false); onChanged({ ...m, name: r.data.name, archivedAt: r.data.archivedAt }); },
  });
  const del = useMutation({ mutationFn: () => api(`/media/${m.id}`, { method: 'DELETE' }), onSuccess: () => onChanged(null) });
  const askDelete = async () => {
    if (await confirmDialog({ title: `Delete ${title}?`, body: 'The file is removed from storage. This cannot be undone. Files still used by a scene, render, voice-over or post cannot be deleted: archive them instead.', confirmLabel: 'Delete file', tone: 'danger', icon: 'trash' })) del.mutate();
  };
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={title}
      footer={(
        <>
          <span className="mr-auto flex flex-wrap gap-1">
            <Button variant="ghost" onClick={() => patch.mutate({ archived: !m.archivedAt })} disabled={patch.isPending} data-testid="media-archive">
              <Icon name="folder" className="h-4 w-4" />{m.archivedAt ? 'Restore' : 'Archive'}
            </Button>
            <Button variant="danger" onClick={askDelete} disabled={del.isPending} data-testid="media-delete"><Icon name="trash" className="h-4 w-4" />Delete</Button>
          </span>
          {m.projectId && <Link href={`/projects/${m.projectId}/video`} className=" inline-flex h-9 items-center gap-1 text-sm text-fg-2 hover:text-fg">Open the project’s Video Studio<Icon name="chevron" className="h-3.5 w-3.5" /></Link>}
          <a href={m.url} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center gap-2 rounded-ctl px-3.5 text-base font-medium text-fg-2 hover:bg-surface-2 hover:text-fg"><Icon name="external" className="h-4 w-4" />Open in new tab</a>
          <a href={withDownload(m.url)} className="inline-flex h-9 items-center gap-2 rounded-ctl bg-ink px-3.5 text-base font-medium text-ink-fg hover:opacity-90"><Icon name="download" className="h-4 w-4" />Download</a>
        </>
      )}
    >
      {renaming ? (
        <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) patch.mutate({ name: name.trim() }); }}>
          <Field label="File name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} data-testid="media-name" /></Field>
          <Button type="submit" disabled={!name.trim() || patch.isPending}>Save</Button>
          <Button type="button" variant="ghost" onClick={() => { setRenaming(false); setName(m.name ?? ''); }}>Cancel</Button>
        </form>
      ) : (
        <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-fg-2">
          {m.archivedAt && <span className="rounded-full bg-surface-3 px-2 py-0.5 text-xs">Archived {fmtWhen(m.archivedAt)}</span>}
          <button type="button" className="text-accent hover:underline" onClick={() => setRenaming(true)} data-testid="media-rename">Rename</button>
        </p>
      )}
      <div className="mb-3 empty:hidden"><ErrorBanner error={patch.error ?? del.error} /></div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 md:grid-cols-[minmax(0,1fr)_260px]">
        <div className="grid min-h-[200px] place-items-center rounded-ctl bg-surface-2 p-2">
          {m.mime.startsWith('image/') ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={m.url} alt={title} className="max-h-[60vh] max-w-full rounded object-contain" />
          ) : m.mime.startsWith('video/') ? (
            <video src={m.url} poster={m.thumbUrl ?? undefined} controls autoPlay playsInline className="max-h-[60vh] max-w-full rounded bg-black" aria-label={title} />
          ) : m.mime.startsWith('audio/') ? (
            <audio src={m.url} controls className="w-full" aria-label={title} />
          ) : html ? (
            <div className="p-6 text-center">
              <Icon name="code" className="mx-auto h-8 w-8 text-fg-3" />
              <p className="mt-2 text-base text-fg-2">Animated HTML opens in a new tab, on the storage origin, away from this app.</p>
              <a href={m.url} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium hover:bg-surface-3"><Icon name="external" className="h-4 w-4" />Open HTML</a>
            </div>
          ) : (
            <p className="p-6 text-center text-base text-fg-2">No preview for {m.mime}. Download it to look inside.</p>
          )}
        </div>
        <Facts items={[
          ['Type', `${KIND_LABEL[m.kind] ?? m.kind} · ${m.mime}`],
          ['Size', fmtBytes(m.bytes)],
          ...(m.durationMs ? [['Length', fmtClock(m.durationMs)] as [string, string]] : []),
          ['Project', m.projectTitle ?? 'None'],
          ['Client', m.clientName ?? '—'],
          ['Made by', m.providerId ? <span key="p" className="font-mono">{m.providerId}</span> : m.kind === 'upload' ? 'Uploaded' : '—'],
          ['Added', fmtWhen(m.createdAt)],
          ['ID', <code key="i" className="break-all font-mono text-xs">{m.id}</code>],
        ]} />
      </div>
    </Dialog>
  );
}
