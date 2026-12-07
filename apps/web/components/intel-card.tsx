'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { HOOK_TYPE_LABELS, MAX_SOURCES_PER_CLIENT, type OpportunityView, type SourceView } from '@cf/shared';
import { api, ApiError } from '../lib/api';
import { confirmDialog } from './confirm';
import { Icon } from './icons';
import { cx, fmtAgo } from './list-kit';
import { Badge, Button, Card, ErrorBanner, Input, PLATFORM_LABEL, Skeleton } from './ui';

const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const FACTORS: { key: keyof OpportunityView['factors']; label: string; hint: string }[] = [
  { key: 'relevance', label: 'Fit', hint: 'How close it is to this client’s niche and recent projects' },
  { key: 'velocity', label: 'Momentum', hint: 'Mentions in the last 3 days, across sources' },
  { key: 'novelty', label: 'New', hint: 'How different it is from this client’s past videos' },
  { key: 'prior', label: 'Track record', hint: 'Close to topics that did well for this client before' },
];

/**
 * docs/29 §8: content intelligence on the client page. The team adds the client's sources (RSS/Atom feeds or web
 * pages); workers fetch them safely on a schedule; related articles are grouped into ranked opportunities, each with
 * hooks and citations to the fetched articles. "Use" starts a project from it; "Dismiss" hides it.
 */
export function IntelCard({ clientId, onUse }: { clientId: string; onUse: (o: OpportunityView) => void }) {
  const qc = useQueryClient();
  const sources = useQuery({ queryKey: ['intel-sources', clientId], queryFn: () => api<{ items: SourceView[] }>(`/clients/${clientId}/sources`).then((r) => r.data.items) });
  const ops = useQuery({ queryKey: ['intel-ops', clientId], queryFn: () => api<{ items: OpportunityView[] }>(`/clients/${clientId}/opportunities?limit=12`).then((r) => r.data.items) });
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
  const dismiss = useMutation({ mutationFn: (id: string) => api(`/intel/opportunities/${id}`, { method: 'PATCH', body: { status: 'dismissed' } }), onSettled: refresh });
  const urlError = add.error instanceof ApiError ? add.error.fieldErrors().url : undefined;
  const list = sources.data ?? [];

  return (
    <Card id="intel" className="overflow-hidden scroll-mt-6" data-testid="intel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-semibold tracking-tight"><Icon name="compass" className="h-4 w-4 text-accent" />Ideas from sources</h2>
          <p className="text-sm text-fg-3">Feeds and pages this client follows, turned into ranked video ideas with their sources.</p>
        </div>
        {list.length > 0 && <Badge tone="neutral">{list.length} / {MAX_SOURCES_PER_CLIENT} sources</Badge>}
      </div>

      <div className="space-y-5 p-5">
        {/* Opportunities */}
        {ops.isLoading ? <div className="space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-24" />)}</div> : !ops.data?.length ? (
          <div className="rounded-ctl border border-dashed border-line-2 px-4 py-6 text-center">
            <span className="mx-auto grid h-10 w-10 place-items-center rounded-full bg-surface-2 text-fg-3"><Icon name="compass" className="h-5 w-5" /></span>
            <p className="mt-2 text-sm font-medium">{list.length ? 'No ideas yet' : 'Add a source to get ideas'}</p>
            <p className="mt-1 text-sm text-fg-2">{list.length ? 'Ideas appear when the sources publish something new.' : 'A news feed, a competitor’s blog or an industry page. They are checked every few hours.'}</p>
          </div>
        ) : (
          <ul className="space-y-3" aria-label="Ideas">
            {ops.data.map((o) => <Opportunity key={o.id} o={o} onUse={() => onUse(o)} onDismiss={() => dismiss.mutate(o.id)} busy={dismiss.isPending} />)}
          </ul>
        )}

        {/* Sources */}
        <div>
          <h3 className="text-sm font-semibold">Sources</h3>
          <form className="mt-2 flex flex-wrap items-start gap-2" onSubmit={(e) => { e.preventDefault(); if (url.trim()) add.mutate(); }}>
            <div className="min-w-[220px] flex-1">
              <Input type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/feed.xml or a page URL" aria-label="Source URL" aria-invalid={!!urlError} />
              {urlError && <p className="mt-1 text-xs text-bad" role="alert">{urlError}</p>}
            </div>
            <Button type="submit" disabled={!url.trim() || add.isPending || list.length >= MAX_SOURCES_PER_CLIENT}>{add.isPending ? 'Checking…' : <><Icon name="plus" className="h-4 w-4" />Add</>}</Button>
          </form>
          {!urlError && <div className="mt-2 empty:hidden"><ErrorBanner error={add.error} /></div>}
          {add.isSuccess && <p className="mt-2 text-xs text-ok" role="status">Added {add.data.data.title}: {add.data.data.added} article{add.data.data.added === 1 ? '' : 's'} read.</p>}
          {sources.isLoading ? <Skeleton className="mt-3 h-12" /> : list.length > 0 && (
            <ul className="mt-3 divide-y divide-line rounded-ctl border border-line">
              {list.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
                  <Icon name={s.kind === 'rss' ? 'wave' : 'link'} className="h-4 w-4 shrink-0 text-fg-3" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium" title={s.url}>{s.title}</span>
                    <span className="block truncate text-xs text-fg-3">{host(s.url)} · {s.items} article{s.items === 1 ? '' : 's'} · {s.lastFetchedAt ? `checked ${fmtAgo(s.lastFetchedAt)}` : 'not checked yet'}</span>
                    {s.lastError && <span className="block text-xs text-bad">{s.lastError}</span>}
                  </span>
                  <Badge tone={s.status === 'active' ? 'ok' : s.status === 'error' ? 'bad' : 'neutral'}>{s.status === 'active' ? 'Active' : s.status === 'error' ? 'Stopped' : 'Paused'}</Badge>
                  <span className="flex items-center gap-1">
                    <Button variant="ghost" className="h-8 px-2" title="Check now" aria-label={`Check ${s.title} now`} disabled={act.isPending} onClick={() => act.mutate({ id: s.id, op: 'fetch' })}><Icon name="retry" className="h-4 w-4" /></Button>
                    <Button variant="ghost" className="h-8 px-2" title={s.status === 'active' ? 'Pause' : 'Resume'} aria-label={`${s.status === 'active' ? 'Pause' : 'Resume'} ${s.title}`} disabled={act.isPending} onClick={() => act.mutate({ id: s.id, op: s.status === 'active' ? 'pause' : 'resume' })}><Icon name={s.status === 'active' ? 'pause' : 'play'} className="h-4 w-4" /></Button>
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

function Opportunity({ o, onUse, onDismiss, busy }: { o: OpportunityView; onUse: () => void; onDismiss: () => void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-ctl border border-line p-4">
      <div className="flex gap-3">
        <span className={cx('grid h-11 w-11 shrink-0 place-items-center rounded-full font-mono text-sm font-semibold', o.score >= 60 ? 'bg-ok-soft text-ok' : o.score >= 35 ? 'bg-warn-soft text-warn' : 'bg-surface-2 text-fg-2')} title="Score out of 100">{o.score}</span>
        <div className="min-w-0 flex-1">
          <p className="font-medium leading-snug">{o.title}</p>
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
                  <a href={c.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 font-medium text-accent hover:underline">{c.title}<Icon name="external" className="h-3 w-3" /></a>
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
        <Button type="button" variant="ghost" className="ml-auto" disabled={busy} onClick={onDismiss}>Dismiss</Button>
      </div>
    </li>
  );
}
