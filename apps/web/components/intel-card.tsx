'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { HOOK_TYPE_LABELS, MAX_SOURCES_PER_CLIENT, SOURCE_KIND_LABELS, UPLOAD_MAX_CHARS, type OpportunityView, type SourceView } from '@cf/shared';
import { api, ApiError } from '../lib/api';
import { confirmDialog } from './confirm';
import { Icon } from './icons';
import { cx, fmtAgo } from './list-kit';
import { SourceLink, sourceHost as host } from './source-link';
import { Badge, Button, Card, ErrorBanner, Field, Input, PLATFORM_LABEL, Skeleton, Textarea } from './ui';

const KIND_ICON = { rss: 'wave', web: 'link', youtube: 'play', upload: 'folder' } as const;
const ACCEPT = '.txt,.md,.markdown,.html,.htm,.csv,text/plain,text/markdown,text/html,text/csv';
const FACTORS: { key: keyof OpportunityView['factors']; label: string; hint: string }[] = [
  { key: 'relevance', label: 'Fit', hint: 'How close it is to this client’s niche and recent projects' },
  { key: 'velocity', label: 'Momentum', hint: 'Mentions in the last 3 days, across sources' },
  { key: 'novelty', label: 'New', hint: 'How different it is from this client’s past videos' },
  { key: 'prior', label: 'Track record', hint: 'Close to topics that did well for this client before' },
];

/**
 * docs/29 §8: content intelligence on the client page. The team adds the client's sources (RSS/Atom feeds or web
 * pages); workers fetch them safely on a schedule; related articles are grouped into ranked opportunities, each with
 * hooks and citations to the fetched articles. "Use" starts a project from it; "Dismiss" hides it (with Undo, and a
 * Dismissed filter to restore it later: docs/35 G39).
 */
type IdeaFilter = 'new' | 'used' | 'dismissed';
const FILTERS: { id: IdeaFilter; label: string }[] = [{ id: 'new', label: 'New' }, { id: 'used', label: 'Used' }, { id: 'dismissed', label: 'Dismissed' }];

export function IntelCard({ clientId, onUse }: { clientId: string; onUse: (o: OpportunityView) => void }) {
  const qc = useQueryClient();
  const sources = useQuery({ queryKey: ['intel-sources', clientId], queryFn: () => api<{ items: SourceView[] }>(`/clients/${clientId}/sources`).then((r) => r.data.items) });
  const [filter, setFilter] = useState<IdeaFilter>('new');
  const ops = useQuery({ queryKey: ['intel-ops', clientId, filter], queryFn: () => api<{ items: OpportunityView[] }>(`/clients/${clientId}/opportunities?status=${filter}&limit=30`).then((r) => r.data.items) });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['intel-sources', clientId] }); void qc.invalidateQueries({ queryKey: ['intel-ops', clientId] }); };
  const [url, setUrl] = useState('');
  const add = useMutation({
    mutationFn: () => api<SourceView & { added: number }>(`/clients/${clientId}/sources`, { method: 'POST', body: { url: url.trim() } }),
    onSuccess: () => { setUrl(''); refresh(); },
  });
  const act = useMutation({
    mutationFn: ({ id, op }: { id: string; op: 'fetch' | 'pause' | 'resume' | 'delete' }) =>
      op === 'fetch' ? api(`/intel/sources/${id}/fetch`, { method: 'POST' })
        : op === 'delete' ? api(`/intel/sources/${id}`, { method: 'DELETE' })
          : api(`/intel/sources/${id}`, { method: 'PATCH', body: { paused: op === 'pause' } }),
    onSettled: refresh,
  });
  const [doc, setDoc] = useState<{ title: string; text: string; format: 'text' | 'html' } | null>(null);
  const upload = useMutation({
    mutationFn: () => api<SourceView & { added: number }>(`/clients/${clientId}/sources/upload`, { method: 'POST', body: { title: doc!.title.trim(), text: doc!.text, format: doc!.format } }),
    onSuccess: () => { setDoc(null); refresh(); },
  });
  const uploadErrors = upload.error instanceof ApiError ? upload.error.fieldErrors() : {};
  const readFile = async (file: File) => {
    if (file.size > UPLOAD_MAX_CHARS * 4) { setDoc({ title: file.name, text: '', format: 'text' }); return; }
    const text = await file.text();
    setDoc({ title: file.name.replace(/\.[^.]+$/, '').slice(0, 120), text: text.slice(0, UPLOAD_MAX_CHARS), format: /\.html?$/i.test(file.name) ? 'html' : 'text' });
  };
  const setStatus = useMutation({
    mutationFn: ({ o, status }: { o: OpportunityView; status: 'new' | 'dismissed' }) => api(`/intel/opportunities/${o.id}`, { method: 'PATCH', body: { status } }),
    onSuccess: (_r, v) => setUndo(v.status === 'dismissed' ? v.o : null),
    onSettled: refresh,
  });
  // docs/35 G39: a dismissed idea can be brought back straight away (Undo) or later (Dismissed → Restore).
  const [undo, setUndo] = useState<OpportunityView | null>(null);
  useEffect(() => { if (!undo) return; const t = setTimeout(() => setUndo(null), 10_000); return () => clearTimeout(t); }, [undo]);
  const urlError = add.error instanceof ApiError ? add.error.fieldErrors().url : undefined;
  const list = sources.data ?? [];

  return (
    <Card id="intel" className="overflow-hidden scroll-mt-6" data-testid="intel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-semibold tracking-tight"><Icon name="compass" className="h-4 w-4 text-accent" />Ideas from sources</h2>
          <p className="text-sm text-fg-3">Feeds, pages, YouTube channels and documents this client follows, turned into ranked video ideas. Scripts are fact-checked against them.</p>
        </div>
        {list.length > 0 && <Badge tone="neutral">{list.length} / {MAX_SOURCES_PER_CLIENT} sources</Badge>}
      </div>

      <div className="space-y-5 p-5">
        {/* Opportunities */}
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Show ideas" className="inline-flex rounded-ctl border border-line p-0.5">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => { setFilter(f.id); setUndo(null); }} data-testid={`ideas-${f.id}`}
                className={cx('rounded-[7px] px-2.5 py-1 text-sm', filter === f.id ? 'bg-surface-2 font-medium text-fg' : 'text-fg-2 hover:text-fg')}>{f.label}</button>
            ))}
          </div>
          {undo && (
            <p role="status" data-testid="idea-undo" className="flex items-center gap-2 text-sm text-fg-2">
              Idea dismissed.
              <button type="button" className="font-medium text-accent hover:underline" disabled={setStatus.isPending} onClick={() => { const o = undo; setUndo(null); setStatus.mutate({ o, status: 'new' }); }}>Undo</button>
            </p>
          )}
        </div>
        <div className="empty:hidden"><ErrorBanner error={setStatus.error} /></div>
        {ops.isLoading ? <div className="space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-24" />)}</div> : !ops.data?.length ? (
          <div className="rounded-ctl border border-dashed border-line-2 px-4 py-6 text-center">
            <span className="mx-auto grid h-10 w-10 place-items-center rounded-full bg-surface-2 text-fg-3"><Icon name="compass" className="h-5 w-5" /></span>
            <p className="mt-2 text-sm font-medium">{filter === 'used' ? 'No ideas used yet' : filter === 'dismissed' ? 'Nothing dismissed' : list.length ? 'No ideas yet' : 'Add a source to get ideas'}</p>
            <p className="mt-1 text-sm text-fg-2">{filter === 'used' ? 'Ideas you start a project from show up here.' : filter === 'dismissed' ? 'Dismissed ideas show up here, so you can restore them.' : list.length ? 'Ideas appear when the sources publish something new.' : 'A news feed, a competitor’s blog or an industry page. They are checked every few hours.'}</p>
          </div>
        ) : (
          <ul className="space-y-3" aria-label="Ideas">
            {ops.data.map((o) => <Opportunity key={o.id} o={o} onUse={() => onUse(o)} onDismiss={() => setStatus.mutate({ o, status: 'dismissed' })} onRestore={() => setStatus.mutate({ o, status: 'new' })} busy={setStatus.isPending} />)}
          </ul>
        )}

        {/* Sources */}
        <div>
          <h3 className="text-sm font-semibold">Sources</h3>
          <form className="mt-2 flex flex-wrap items-start gap-2" onSubmit={(e) => { e.preventDefault(); if (url.trim()) add.mutate(); }}>
            <div className="min-w-[220px] flex-1">
              <Input type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="A feed, a page, or a YouTube channel (youtube.com/@name)" aria-label="Source URL" aria-invalid={!!urlError} />
              {urlError && <p className="mt-1 text-xs text-bad" role="alert">{urlError}</p>}
            </div>
            <Button type="submit" disabled={!url.trim() || add.isPending || list.length >= MAX_SOURCES_PER_CLIENT}>{add.isPending ? 'Checking…' : <><Icon name="plus" className="h-4 w-4" />Add</>}</Button>
          </form>
          {!urlError && <div className="mt-2 empty:hidden"><ErrorBanner error={add.error} /></div>}
          {add.isSuccess && <p className="mt-2 text-xs text-ok" role="status">Added {add.data.data.title}: {add.data.data.added} article{add.data.data.added === 1 ? '' : 's'} read.</p>}
          {/* docs/29 §8: the client's own documents (briefs, reports, product facts) */}
          {doc === null ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-fg-3">or</span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-ctl border border-line-2 px-2.5 py-1.5 font-medium hover:bg-surface-2 focus-within:ring-2 focus-within:ring-accent">
                <Icon name="upload" className="h-4 w-4" />Upload a document
                <input type="file" accept={ACCEPT} className="sr-only" aria-label="Upload a document" onChange={(e) => { const file = e.target.files?.[0]; if (file) void readFile(file); e.target.value = ''; }} />
              </label>
              <button type="button" className="text-fg-2 underline-offset-2 hover:text-fg hover:underline" onClick={() => setDoc({ title: '', text: '', format: 'text' })}>paste text</button>
              {upload.isSuccess && <span className="text-xs text-ok" role="status">Uploaded {upload.data.data.title}.</span>}
            </div>
          ) : (
            <form className="mt-3 space-y-2 rounded-ctl border border-line p-3" aria-label="Upload a document" onSubmit={(e) => { e.preventDefault(); upload.mutate(); }}>
              <Field label="Document name" error={uploadErrors.title}>
                <Input value={doc.title} maxLength={120} onChange={(e) => setDoc({ ...doc, title: e.target.value })} placeholder="e.g. 2026 product facts" />
              </Field>
              <Field label="Text" error={uploadErrors.text} hint={`Text, Markdown or HTML · ${doc.text.length.toLocaleString('en')} / ${UPLOAD_MAX_CHARS.toLocaleString('en')} characters. Kept until you remove it.`}>
                <Textarea rows={6} value={doc.text} onChange={(e) => setDoc({ ...doc, text: e.target.value.slice(0, UPLOAD_MAX_CHARS) })} placeholder="Paste a brief, a report or the client’s product facts" />
              </Field>
              {!uploadErrors.text && !uploadErrors.title && <div className="empty:hidden"><ErrorBanner error={upload.error} /></div>}
              <div className="flex gap-2">
                <Button type="submit" disabled={upload.isPending || !doc.title.trim() || doc.text.trim().length < 200 || list.length >= MAX_SOURCES_PER_CLIENT}>{upload.isPending ? 'Reading…' : 'Add document'}</Button>
                <Button type="button" variant="ghost" onClick={() => { setDoc(null); upload.reset(); }}>Cancel</Button>
              </div>
            </form>
          )}
          {sources.isLoading ? <Skeleton className="mt-3 h-12" /> : list.length > 0 && (
            <ul className="mt-3 divide-y divide-line rounded-ctl border border-line">
              {list.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
                  <Icon name={KIND_ICON[s.kind] ?? 'link'} className="h-4 w-4 shrink-0 text-fg-3" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" title={s.url}>{s.title}</span>
                    <span className="block truncate text-xs text-fg-3">{s.kind === 'upload' ? `${SOURCE_KIND_LABELS.upload} · added ${fmtAgo(s.createdAt)}` : `${s.kind === 'youtube' ? `${SOURCE_KIND_LABELS.youtube} · ` : ''}${host(s.url)} · ${s.items} ${s.kind === 'youtube' ? 'video' : 'article'}${s.items === 1 ? '' : 's'} · ${s.lastFetchedAt ? `checked ${fmtAgo(s.lastFetchedAt)}` : 'not checked yet'}`}</span>
                    {s.lastError && <span className="block text-xs text-bad">{s.lastError}</span>}
                  </span>
                  {s.kind === 'upload' ? <Badge tone="neutral">Kept</Badge> : <Badge tone={s.status === 'active' ? 'ok' : s.status === 'error' ? 'bad' : 'neutral'}>{s.status === 'active' ? 'Active' : s.status === 'error' ? 'Stopped' : 'Paused'}</Badge>}
                  <span className="flex items-center gap-1">
                    {s.kind !== 'upload' && <>
                    <Button variant="ghost" className="h-8 px-2" title="Check now" aria-label={`Check ${s.title} now`} disabled={act.isPending} onClick={() => act.mutate({ id: s.id, op: 'fetch' })}><Icon name="retry" className="h-4 w-4" /></Button>
                    <Button variant="ghost" className="h-8 px-2" title={s.status === 'active' ? 'Pause' : 'Resume'} aria-label={`${s.status === 'active' ? 'Pause' : 'Resume'} ${s.title}`} disabled={act.isPending} onClick={() => act.mutate({ id: s.id, op: s.status === 'active' ? 'pause' : 'resume' })}><Icon name={s.status === 'active' ? 'pause' : 'play'} className="h-4 w-4" /></Button>
                    </>}
                    <Button variant="ghost" className="h-8 px-2 text-bad" title="Remove" aria-label={`Remove ${s.title}`} disabled={act.isPending}
                      onClick={async () => { if (await confirmDialog({ title: `Remove ${s.title}?`, body: 'Its articles and the ideas built only from them are removed too.', confirmLabel: 'Remove', tone: 'danger' })) act.mutate({ id: s.id, op: 'delete' }); }}>
                      <Icon name="trash" className="h-4 w-4" />
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 empty:hidden"><ErrorBanner error={act.error} /></div>
        </div>
      </div>
    </Card>
  );
}

function Opportunity({ o, onUse, onDismiss, onRestore, busy }: { o: OpportunityView; onUse: () => void; onDismiss: () => void; onRestore: () => void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-ctl border border-line p-4">
      <div className="flex gap-3">
        <span className={cx('grid h-11 w-11 shrink-0 place-items-center rounded-full font-mono text-sm font-semibold', o.score >= 60 ? 'bg-ok-soft text-ok' : o.score >= 35 ? 'bg-warn-soft text-warn' : 'bg-surface-2 text-fg-2')} title="Score out of 100">{o.score}</span>
        <div className="min-w-0 flex-1">
          <p className="font-medium leading-snug">{o.title}{o.status === 'used' && <span className="ml-2 align-middle"><Badge tone="ok">Used</Badge></span>}</p>
          <p className="mt-0.5 text-sm text-fg-2">{o.angle}</p>
          <p className="mt-1 text-xs text-fg-3">{o.format} · about {o.lengthSeconds} s{o.platform ? ` · ${PLATFORM_LABEL[o.platform] ?? o.platform}` : ''}</p>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-4">
        {FACTORS.map((f) => {
          const v = f.key === 'prior' ? (o.factors.prior - 0.85) / 0.3 : o.factors[f.key];
          return (
            <span key={f.key} className="text-xs" title={f.hint}>
              <span className="flex justify-between text-fg-3"><span>{f.label}</span><span className="font-mono">{Math.round(Math.max(0, Math.min(1, v)) * 100)}</span></span>
              <span className="mt-0.5 block h-1.5 overflow-hidden rounded-full bg-surface-2"><span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(4, Math.min(100, v * 100))}%` }} /></span>
            </span>
          );
        })}
      </div>
      {open && (
        <div className="mt-3 space-y-3">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-fg-3">Hooks</p>
            <ul className="mt-1 space-y-1">{o.hooks.map((h) => <li key={h.type} className="text-sm"><Badge tone="neutral">{HOOK_TYPE_LABELS[h.type]?.replace(/ hooks$/, '') ?? h.type}</Badge> <span className="ml-1">{h.text}</span></li>)}</ul>
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-fg-3">Sources</p>
            <ul className="mt-1 space-y-2">
              {o.citations.map((c) => (
                <li key={c.itemId} className="text-sm">
                  <SourceLink url={c.url} title={c.title} className="font-medium text-accent" />
                  <span className="ml-1 text-xs text-fg-3">{host(c.url)}{c.publishedAt ? ` · ${fmtAgo(c.publishedAt)}` : ''}</span>
                  {c.quote && <blockquote className="mt-1 border-l-2 border-line-2 pl-2 text-xs text-fg-2">{c.quote}</blockquote>}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" onClick={onUse}><Icon name="plus" className="h-4 w-4" />Use for a project</Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide details' : `Hooks and ${o.citations.length} source${o.citations.length === 1 ? '' : 's'}`}</Button>
        {o.status === 'dismissed'
          ? <Button type="button" variant="ghost" className="ml-auto" disabled={busy} onClick={onRestore}>Restore</Button>
          : o.status === 'new' && <Button type="button" variant="ghost" className="ml-auto" disabled={busy} onClick={onDismiss}>Dismiss</Button>}
      </div>
    </li>
  );
}
