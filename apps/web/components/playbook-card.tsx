'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { HOOK_TYPE_LABELS, PLAYBOOK_MIN_POSTS, type ContentGoal, type PlaybookInsight, type PlaybookView } from '@cf/shared';
import { api } from '../lib/api';
import { Icon } from './icons';
import { cx, fmtAgo } from './list-kit';
import { Badge, Button, Card, ErrorBanner, PLATFORM_LABEL, Select, Skeleton, Textarea } from './ui';

const GOALS: { id: ContentGoal; label: string; hint: string }[] = [
  { id: 'reach', label: 'Reach', hint: 'Shares, views and watch time count most.' },
  { id: 'community', label: 'Community', hint: 'Comments and likes per view count most.' },
  { id: 'conversion', label: 'Conversion', hint: 'Watch time per view counts most.' },
];
/** The bars run from −SCALE σ to +SCALE σ; anything bigger is drawn full width. */
const SCALE = 1.5;
const sigma = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}σ`;

/**
 * docs/29 §9.3: what has worked for this client's videos. The numbers are measured against each account's own recent
 * posts (so a small account is not compared with a big one), small groups are shrunk toward "no difference", and
 * nothing shows until enough posts have results. The team adds notes and can pin a version; both steer the writer.
 */
export function PlaybookCard({ clientId, clientName }: { clientId: string; clientName: string }) {
  const qc = useQueryClient();
  const key = ['playbook', clientId];
  const pb = useQuery({ queryKey: key, queryFn: () => api<PlaybookView>(`/clients/${clientId}/playbook`).then((r) => r.data) });
  const [notes, setNotes] = useState('');
  useEffect(() => { if (pb.data) setNotes(pb.data.notes ?? ''); }, [pb.data?.notes, pb.data?.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (r: { data: PlaybookView }) => qc.setQueryData(key, r.data);
  const patch = useMutation({ mutationFn: (body: { notes?: string | null; pinned?: boolean; goal?: ContentGoal }) => api<PlaybookView>(`/clients/${clientId}/playbook`, { method: 'PATCH', body }), onSuccess: set });
  const refresh = useMutation({ mutationFn: () => api<PlaybookView>(`/clients/${clientId}/playbook/refresh`, { method: 'POST' }), onSuccess: set });
  const summarise = useMutation({ mutationFn: () => api<PlaybookView>(`/clients/${clientId}/playbook/summary`, { method: 'POST' }), onSuccess: set });
  const v = pb.data;
  const notesDirty = !!v && notes.trim() !== (v.notes ?? '');
  const ready = v?.status === 'ready';

  return (
    <Card className="overflow-hidden" data-testid="playbook">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-semibold tracking-tight"><Icon name="spark" className="h-4 w-4 text-accent" />What works for {clientName}</h2>
          <p className="text-sm text-fg-3">Learned from published posts, each scored against the same account’s recent posts.</p>
        </div>
        <div className="flex items-center gap-2">
          {v?.pinned && <Badge tone="info"><Icon name="lock" className="mr-1 h-3 w-3" />Pinned</Badge>}
          {v && <Badge tone={ready ? 'ok' : 'neutral'}>{ready ? `${v.sampleSize} posts` : 'Learning'}</Badge>}
          <Button variant="ghost" className="h-8 px-2" title="Recalculate now" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
            <Icon name="retry" className={cx('h-4 w-4', refresh.isPending && 'animate-spin')} /><span className="sr-only">Recalculate</span>
          </Button>
        </div>
      </div>

      {pb.isLoading ? <div className="space-y-2 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-8" />)}</div> : !v ? (
        <div className="p-5"><ErrorBanner error={pb.error} /></div>
      ) : (
        <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1fr)_260px]">
          <div className="min-w-0 space-y-4">
            {ready && v.suggestion && (
              <div className={cx('rounded-ctl border px-4 py-3', v.suggestion.experiment ? 'border-info/30 bg-info-soft' : 'border-ok/30 bg-ok-soft')}>
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  <Icon name={v.suggestion.experiment ? 'flask' : 'zap'} className="h-4 w-4" />
                  Next video: open with {HOOK_TYPE_LABELS[v.suggestion.hookType].toLowerCase().replace(/s$/, '')}
                  {v.suggestion.experiment && <Badge tone="info">experiment</Badge>}
                </p>
                <p className="mt-1 text-sm text-fg-2">{v.suggestion.reason} The script writer gets this as advice; brand rules and banned words always win.</p>
              </div>
            )}

            {ready && <SummaryPanel view={v} pending={summarise.isPending} error={summarise.error} onWrite={() => summarise.mutate()} />}

            {!ready ? (
              <NotEnough sample={v.sampleSize} pending={v.pending} />
            ) : v.insights.length === 0 ? (
              <p className="rounded-ctl border border-dashed border-line-2 px-4 py-6 text-center text-sm text-fg-2">No clear differences yet: every style has done about the same for this client so far.</p>
            ) : (
              <InsightBars items={v.insights} />
            )}
            {ready && (
              <p className="text-xs text-fg-3">
                σ = standard deviations from the account’s usual post. Groups under 3 posts are left out and small groups are pulled toward zero, so a lucky post cannot lead the list.
              </p>
            )}
          </div>

          <div className="space-y-4">
            <label className="block">
              <span className="text-sm font-medium">Goal</span>
              <Select className="mt-1" value={v.goal} disabled={patch.isPending} onChange={(e) => patch.mutate({ goal: e.target.value as ContentGoal })}>
                {GOALS.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
              </Select>
              <span className="mt-1 block text-xs text-fg-3">{GOALS.find((g) => g.id === v.goal)?.hint} Changing it re-scores past posts.</span>
            </label>
            <label className="block">
              <span className="text-sm font-medium">Team notes</span>
              <Textarea className="mt-1" rows={4} maxLength={2000} value={notes} placeholder="e.g. Show the product in the first scene. Avoid prices." onChange={(e) => setNotes(e.target.value)} />
              <span className="mt-1 block text-xs text-fg-3">The writer reads these next to the numbers.</span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" disabled={!notesDirty || patch.isPending} onClick={() => patch.mutate({ notes: notes.trim() || null })}>Save notes</Button>
              <Button type="button" variant="secondary" disabled={patch.isPending || v.version === 0} onClick={() => patch.mutate({ pinned: !v.pinned })}
                title={v.pinned ? 'Let the nightly job update it again' : 'Keep this version: the nightly job will not replace it'}>
                <Icon name="lock" className="h-4 w-4" />{v.pinned ? 'Unpin' : 'Pin'}
              </Button>
            </div>
            <ErrorBanner error={patch.error ?? refresh.error} />
            <p className="text-xs text-fg-3">
              {v.version ? <>Version {v.version} · updated {fmtAgo(v.generatedAt)}{v.editedAt ? <> · notes edited {fmtAgo(v.editedAt)}</> : null}</> : 'Not calculated yet'}
            </p>
          </div>
        </div>
      )}
    </Card>
  );
}

function NotEnough({ sample, pending }: { sample: number; pending: number }) {
  const pct = Math.min(100, Math.round((sample / PLAYBOOK_MIN_POSTS) * 100));
  return (
    <div className="rounded-ctl border border-line bg-surface-2 px-4 py-4">
      <p className="text-sm font-medium">Not enough data yet</p>
      <p className="mt-1 text-sm text-fg-2">
        The playbook needs results from {PLAYBOOK_MIN_POSTS} posts that can be compared with earlier posts on the same account. It has {sample}.
        {pending > 0 && <> {pending} more post{pending === 1 ? ' is' : 's are'} waiting for their first 72-hour numbers.</>}
      </p>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface" role="progressbar" aria-valuemin={0} aria-valuemax={PLAYBOOK_MIN_POSTS} aria-valuenow={sample} aria-label="Posts with results">
        <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** A diverging bar per insight: right and green = better than usual, left and red = worse. */
function InsightBars({ items }: { items: PlaybookInsight[] }) {
  return (
    <ul className="space-y-2.5" aria-label="What has worked">
      {items.map((i) => {
        const w = Math.min(1, Math.abs(i.effect) / SCALE) * 50;
        const good = i.effect > 0;
        return (
          <li key={`${i.platform}|${i.feature}|${i.value}`} className="grid grid-cols-[minmax(0,1fr)_minmax(120px,45%)] items-center gap-3 text-sm">
            <span className="min-w-0">
              <span className="block truncate font-medium" title={i.text}>{i.label}</span>
              <span className="block text-xs text-fg-3">{i.platform === 'all' ? 'All platforms' : PLATFORM_LABEL[i.platform] ?? i.platform} · {i.n} posts</span>
            </span>
            <span className="flex items-center gap-2">
              <span className="relative h-2.5 flex-1 rounded-full bg-surface-2" aria-hidden>
                <span className="absolute inset-y-0 left-1/2 w-px bg-line-2" />
                <span className={cx('absolute inset-y-0 rounded-full', good ? 'bg-ok' : 'bg-bad')} style={good ? { left: '50%', width: `${w}%` } : { right: '50%', width: `${w}%` }} />
              </span>
              <span className={cx('w-12 shrink-0 text-right font-mono text-xs', good ? 'text-ok' : 'text-bad')}>{sigma(i.effect)}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * docs/29 §9.3: the insight-summariser's plain-language reading of the numbers below it. The numbers come from the
 * posts (SQL); the skill only explains them, and a summary that used any other number is never saved.
 */
function SummaryPanel({ view, pending, error, onWrite }: { view: PlaybookView; pending: boolean; error: unknown; onWrite: () => void }) {
  const s = view.summary;
  const stale = !!s && s.forVersion !== view.version;
  return (
    <section data-testid="playbook-summary" aria-labelledby="pb-summary" className="rounded-ctl border border-line bg-surface-2/50 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="pb-summary" className="flex items-center gap-1.5 text-sm font-medium"><Icon name="pen" className="h-4 w-4 text-fg-3" />In plain words</h3>
        <Button type="button" variant="secondary" className="h-8" disabled={pending} onClick={onWrite}>
          {pending ? <><Icon name="retry" className="mr-1 h-3.5 w-3.5 animate-spin" />Writing…</> : s ? 'Rewrite' : 'Write summary'}
        </Button>
      </div>
      {error ? <div className="mt-2"><ErrorBanner error={error} /></div> : null}
      {s ? (
        <>
          {stale && <p className="mt-2 rounded-[6px] bg-warn-soft px-2 py-1 text-xs text-fg-2">Written for version {s.forVersion}; the numbers have changed since. Rewrite to match version {view.version}.</p>}
          <p className="mt-2 text-sm text-fg">{s.text}</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-fg-2">{s.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>
          <p className="mt-2 text-[11px] text-fg-3">
            Written by {s.skill}{s.simulated ? ' (simulated model)' : ` with ${s.providerId}`} · {fmtAgo(s.generatedAt)}. Every number is from the list below.
          </p>
        </>
      ) : (
        !pending && <p className="mt-1 text-sm text-fg-3">Get a short summary for the creative team: what to do more of and what to avoid. It uses only the numbers below.</p>
      )}
    </section>
  );
}
