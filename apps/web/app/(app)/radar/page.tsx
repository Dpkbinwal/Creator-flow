'use client';
// docs/38 §3.6 Trend and competitor radar: per client, what is rising in its niche this week (the intel opportunities
// with the fastest-growing mentions) and what its competitors posted that beat their own usual views, with why it
// worked. "Make our take" adds an idea (ours, never a copy) to the client's project backlog.
import {
  COMPETITOR_PLATFORM_LABELS, COMPETITOR_PLATFORMS, MAX_COMPETITORS_PER_CLIENT, WHY_TAG_LABELS,
  type CompetitorPlatform, type CompetitorPostView, type CompetitorView, type RadarTopic, type RadarView,
} from '@cf/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { confirmDialog } from '../../../components/confirm';
import { Dialog } from '../../../components/dialog';
import { Icon } from '../../../components/icons';
import { cx, fmtAgo } from '../../../components/list-kit';
import { Badge, Button, Card, ErrorBanner, Field, Input, PageHeader, Select, Skeleton } from '../../../components/ui';
import { api, ApiError, atLeast, type Client, type Page } from '../../../lib/api';
import { fmtLift, fmtUp, fmtViews, sparkPoints, useRadar, useRadarActions } from '../../../lib/radar';

type Actions = ReturnType<typeof useRadarActions>;
import { useMe } from '../../../lib/session';

const TAB_LIMIT = 6;
/** Soft, theme-aware fills for the 9:16 cover placeholders (no competitor thumbnails are copied). */
const COVERS = ['bg-accent-soft', 'bg-info-soft', 'bg-warn-soft', 'bg-ok-soft', 'bg-bad-soft'];
const coverOf = (id: string) => COVERS[[...id].reduce((s, ch) => s + ch.charCodeAt(0), 0) % COVERS.length]!;
const HANDLE_HINT: Record<CompetitorPlatform, string> = {
  youtube: 'A channel address (youtube.com/@name or /channel/UC…) or an @handle.',
  instagram: 'A profile address (instagram.com/name) or an @handle.',
  facebook: 'A page address (facebook.com/name).',
  threads: 'A profile address (threads.net/@name) or an @handle.',
};

function errText(e: unknown, field?: string): string | null {
  if (!e) return null;
  if (e instanceof ApiError) return (field && e.fieldErrors()[field]) || Object.values(e.fieldErrors())[0] || e.message;
  return e instanceof Error ? e.message : 'Something went wrong.';
}

export default function RadarPage() {
  return <Suspense fallback={null}><Radar /></Suspense>;
}

function Radar() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const me = useMe();
  const canEdit = atLeast(me.data?.role, 'editor');
  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  const active = (clients.data?.items ?? []).filter((c) => !c.archivedAt);
  const wanted = params.get('clientId');
  const clientId = active.find((c) => c.id === wanted)?.id ?? active[0]?.id ?? null;
  const pick = (id: string) => router.replace(`${pathname}?clientId=${id}`, { scroll: false });
  const radar = useRadar(clientId);
  const [adding, setAdding] = useState(false);

  const label = (c: Client) => c.lockedNiche?.title ? `${c.name} · ${c.lockedNiche.title}` : c.name;

  return (
    <div className="mx-auto max-w-[1360px]">
      <PageHeader
        title="Trend and competitor radar"
        subtitle="What is rising in each client's niche this week, and what their competitors posted that beat their own usual views."
        actions={active.length > 1 && active.length <= TAB_LIMIT ? (
          <div role="group" aria-label="Client" className="flex flex-wrap gap-2">
            {active.map((c) => (
              <button
                key={c.id} type="button" aria-pressed={c.id === clientId} onClick={() => pick(c.id)}
                className={cx('min-h-10 rounded-full border px-4 text-sm font-medium transition-colors',
                  c.id === clientId ? 'border-fg bg-fg text-bg' : 'border-line-2 text-fg-2 hover:bg-surface-2 hover:text-fg')}
              >{label(c)}</button>
            ))}
          </div>
        ) : active.length > TAB_LIMIT ? (
          <label className="flex items-center gap-2 text-sm text-fg-2">
            <span>Client</span>
            <Select value={clientId ?? ''} onChange={(e) => pick(e.target.value)} className="h-10 min-w-[200px]">
              {active.map((c) => <option key={c.id} value={c.id}>{label(c)}</option>)}
            </Select>
          </label>
        ) : undefined}
      />

      {clients.isLoading ? <Skeleton className="h-64" />
        : clients.error ? <ErrorBanner error={clients.error} />
        : !active.length ? (
          <Card className="px-6 py-12 text-center">
            <p className="text-md font-medium">Add a client first</p>
            <p className="mt-1 text-base text-fg-2">The radar watches one client's niche and competitors at a time.</p>
            <Link href="/clients" className="mt-4 inline-flex text-accent hover:underline">Clients →</Link>
          </Card>
        ) : radar.error ? <ErrorBanner error={radar.error} />
        : !radar.data ? (
          <div className="flex flex-wrap gap-6"><Skeleton className="h-96 min-w-0 flex-[1_1_520px]" /><Skeleton className="h-96 min-w-0 flex-[999_1_560px]" /></div>
        ) : (
          <RadarBody v={radar.data} canEdit={canEdit} onAdd={() => setAdding(true)} />
        )}

      {clientId && <AddCompetitor clientId={clientId} open={adding} onClose={() => setAdding(false)} full={(radar.data?.competitors.length ?? 0) >= MAX_COMPETITORS_PER_CLIENT} />}
    </div>
  );
}

function RadarBody({ v, canEdit, onAdd }: { v: RadarView; canEdit: boolean; onAdd: () => void }) {
  const actions = useRadarActions(v.clientId);
  const takeErr = errText(actions.take.error) ?? errText(actions.refresh.error) ?? errText(actions.remove.error);
  const noProject = !v.projectId;
  return (
    <div className="flex flex-col gap-4">
      {v.simulated && (
        <div role="note" className="flex flex-wrap items-center gap-2 rounded-ctl border border-line bg-warn-soft px-3 py-2 text-sm text-fg">
          <Badge tone="warn">Sample data</Badge>
          <span>Competitor posts marked "Sample data" are generated (simulation, or no YouTube API key set). Their numbers are not real.</span>
        </div>
      )}
      {noProject && (
        <div role="note" className="rounded-ctl border border-line bg-surface-2 px-3 py-2 text-sm text-fg-2">
          Ideas live in a project's backlog. <Link href={`/clients/${v.clientId}`} className="text-accent hover:underline">Create a project for this client</Link> to use "Make our take".
        </div>
      )}
      {takeErr && <p role="alert" className="text-sm text-bad">{takeErr}</p>}

      <div className="flex flex-wrap items-start gap-6">
        <Card className="flex min-w-0 flex-[1_1_520px] flex-col p-5" aria-labelledby="topics-h">
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <h2 id="topics-h" className="text-md font-semibold">Rising topics <span className="font-normal text-fg-3">· last 7 days</span></h2>
            <Link href={`/clients/${v.clientId}`} className="text-sm text-accent hover:underline">Sources</Link>
          </div>
          {!v.topics.length ? (
            <div className="border-t border-line py-8 text-center">
              <p className="font-medium">No rising topics yet</p>
              <p className="mx-auto mt-1 max-w-sm text-sm text-fg-2">Topics come from the client's sources (feeds, sites, YouTube channels). Add a few on the client page; new ones are scored every few hours.</p>
            </div>
          ) : (
            <ul className="flex flex-col">
              {v.topics.map((t) => <TopicRow key={t.id} t={t} v={v} actions={actions} canEdit={canEdit && !noProject} />)}
            </ul>
          )}
        </Card>

        <Card className="flex min-w-0 flex-[999_1_560px] flex-col gap-3 p-5" aria-labelledby="rivals-h">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="rivals-h" className="text-md font-semibold">Competitor watch</h2>
            {canEdit && (
              <Button variant="secondary" className="min-h-10" onClick={onAdd} disabled={v.competitors.length >= MAX_COMPETITORS_PER_CLIENT}>
                <Icon name="plus" />Add a competitor
              </Button>
            )}
          </div>
          {!v.competitors.length ? (
            <div className="rounded-card border border-dashed border-line-2 px-4 py-8 text-center">
              <p className="font-medium">No competitors yet</p>
              <p className="mx-auto mt-1 max-w-sm text-sm text-fg-2">Add two or three accounts in this niche. We read their public posts every {v.pollEveryHours} hours and flag the ones that beat their usual views.</p>
            </div>
          ) : v.competitors.map((c) => <CompetitorCard key={c.id} c={c} v={v} actions={actions} canEdit={canEdit} noProject={noProject} />)}
          <p className="text-xs leading-relaxed text-fg-3">
            Public posts only, read through the official APIs, every {v.pollEveryHours} hours. Ideas, never copies: "our take" goes through the existing originality and IP checks.
          </p>
        </Card>
      </div>
    </div>
  );
}

function TakeButton({ taken, v, onTake, pending, canEdit, label = 'Make our take' }: { taken: string | null; v: RadarView; onTake: () => void; pending: boolean; canEdit: boolean; label?: string }) {
  if (taken && v.projectId) {
    return (
      <Link href={`/projects/${v.projectId}`} className="inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-ctl border border-ok bg-ok-soft px-3.5 text-sm font-medium text-ok" title={`In the ideas of ${v.projectTitle ?? 'the project'}`}>
        <Icon name="check" className="h-4 w-4" />Added to ideas
      </Link>
    );
  }
  if (taken) return <span className="inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap px-1 text-sm font-medium text-ok"><Icon name="check" className="h-4 w-4" />Added to ideas</span>;
  return (
    <Button variant="secondary" className="min-h-10 whitespace-nowrap" onClick={onTake} disabled={!canEdit || pending} aria-busy={pending}>
      <Icon name="spark" />{pending ? 'Adding…' : label}
    </Button>
  );
}

function TopicRow({ t, v, actions, canEdit }: { t: RadarTopic; v: RadarView; actions: Actions; canEdit: boolean }) {
  const { take } = actions;
  const pending = take.isPending && take.variables?.opportunityId === t.id;
  const up = fmtUp(t.upPct);
  return (
    <li className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-line py-3">
      <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-0.5">
        <strong className="break-words text-base font-semibold leading-snug">{t.title}</strong>
        <span className="truncate text-sm text-fg-3">
          {t.sourcesLabel} · {t.mentions} mention{t.mentions === 1 ? '' : 's'}
          {t.url && <> · <a href={t.url} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">source<span className="sr-only"> (opens in a new tab)</span></a></>}
        </span>
      </div>
      <div className="ml-auto flex items-center gap-3">
        <svg width="84" height="28" viewBox="0 0 84 28" role="img" aria-label={`${t.title}: mentions over the last 7 days, ${t.upPct === null ? 'all new this week' : `up ${t.upPct}%`}`} className="shrink-0 text-accent">
          <polyline points={sparkPoints(t.points)} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
        <strong className="w-14 text-right font-mono text-sm text-ok">{up}</strong>
        <TakeButton taken={t.takenIdeaId} v={v} pending={pending} canEdit={canEdit} onTake={() => take.mutate({ opportunityId: t.id, ...(v.projectId ? { projectId: v.projectId } : {}) })} />
      </div>
    </li>
  );
}

function PostLine({ p, c }: { p: CompetitorPostView; c: CompetitorView }) {
  const title = <span className="break-words text-base font-semibold leading-snug">{p.title}</span>;
  return p.url && !c.simulated
    ? <a href={p.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{title}<span className="sr-only"> (opens in a new tab)</span></a>
    : title;
}

function CompetitorCard({ c, v, actions, canEdit, noProject }: { c: CompetitorView; v: RadarView; actions: Actions; canEdit: boolean; noProject: boolean }) {
  const { take, refresh, remove } = actions;
  const best = c.best;
  const others = c.outliers.slice(1);
  const pendingFor = (id: string) => take.isPending && take.variables?.competitorPostId === id;
  const refreshing = refresh.isPending && refresh.variables === c.id;
  const onRemove = async () => {
    if (await confirmDialog({ title: `Stop watching ${c.name}?`, body: 'Its stored posts are removed. Ideas already taken from it stay in the backlog.', confirmLabel: 'Remove', tone: 'danger' })) remove.mutate(c.id);
  };
  return (
    <article className="flex flex-col gap-3 rounded-card border border-line p-4" aria-label={`${c.name} on ${COMPETITOR_PLATFORM_LABELS[c.platform]}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <strong className="truncate text-base">{c.url ? <a href={c.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{c.name}<span className="sr-only"> (opens in a new tab)</span></a> : c.name}</strong>
          <span className="text-sm text-fg-3">· {COMPETITOR_PLATFORM_LABELS[c.platform]}</span>
          {c.simulated && <Badge tone="warn">Sample data</Badge>}
          {c.status === 'manual' && <Badge>Not tracked yet</Badge>}
          {c.status === 'error' && <Badge tone="bad">Could not read</Badge>}
        </div>
        <span className="text-sm text-fg-2">{c.status === 'manual' ? '' : `${c.postsThisWeek} post${c.postsThisWeek === 1 ? '' : 's'} this week`}</span>
      </div>

      {c.error && <p role="alert" className="text-sm text-bad">{c.error}</p>}
      {c.status === 'manual' ? (
        <p className="text-sm text-fg-2">{COMPETITOR_PLATFORM_LABELS[c.platform]} has no public API for another account's posts and views yet, so this competitor is kept for your notes but not tracked. YouTube channels are tracked.</p>
      ) : best ? (
        <div className="flex items-start gap-3.5">
          <div className={cx('aspect-[9/16] w-[54px] flex-none rounded-ctl', coverOf(best.id))} aria-hidden="true" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <PostLine p={best} c={c} />
            <span className="text-sm">
              <strong className="font-mono text-ok">{fmtLift(best.ratio)}</strong> <span className="text-fg-2">their usual views</span>
              <span className="text-fg-3"> · {fmtViews(best.views)} views · {fmtAgo(best.publishedAt)}</span>
            </span>
            {best.why && (
              <>
                <p className="text-sm leading-relaxed text-fg-2"><strong className="text-fg">Why it worked:</strong> {best.why.text}</p>
                {best.why.tags.length > 0 && <div className="flex flex-wrap gap-1.5">{best.why.tags.map((tag) => <Badge key={tag} tone="accent">{WHY_TAG_LABELS[tag]}</Badge>)}</div>}
              </>
            )}
          </div>
        </div>
      ) : (
        <p className="text-sm text-fg-2">
          {c.medianViews === null ? 'Not enough posts yet to know their usual views.' : `No post beat their usual views (${fmtViews(c.medianViews)} median) in the last 30 days.`}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {best && <TakeButton taken={best.takenIdeaId} v={v} pending={pendingFor(best.id)} canEdit={canEdit && !noProject} onTake={() => take.mutate({ competitorPostId: best.id, ...(v.projectId ? { projectId: v.projectId } : {}) })} />}
        {best && v.projectId && (
          <Link href={`/projects/${v.projectId}/style`} className="inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-ctl border border-line-2 bg-surface px-3.5 text-sm font-medium text-fg hover:bg-surface-2" title="Upload a clip you have the rights to as a style reference">
            <Icon name="palette" className="h-4 w-4" />Use as a style reference
          </Link>
        )}
        {canEdit && (
          <span className="ml-auto flex items-center gap-1">
            {c.status !== 'manual' && (
              <Button variant="ghost" className="min-h-10" onClick={() => refresh.mutate(c.id)} disabled={refreshing} aria-label={`Refresh ${c.name}`} title={c.lastPolledAt ? `Read ${fmtAgo(c.lastPolledAt)}` : undefined}>
                <Icon name="retry" className={cx('h-4 w-4', refreshing && 'animate-spin')} /><span className="hidden sm:inline">{refreshing ? 'Reading…' : 'Refresh'}</span>
              </Button>
            )}
            <Button variant="ghost" className="min-h-10" onClick={onRemove} aria-label={`Remove ${c.name}`}><Icon name="trash" className="h-4 w-4" /></Button>
          </span>
        )}
      </div>

      {others.length > 0 && (
        <details className="group border-t border-line pt-2">
          <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-fg-2 hover:text-fg">
            <Icon name="chevron" className="h-4 w-4 transition-transform group-open:rotate-90" />{others.length} more outlier{others.length === 1 ? '' : 's'}
          </summary>
          <ul className="mt-1 flex flex-col">
            {others.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line py-2.5 first:border-t-0">
                <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-0.5">
                  <PostLine p={o} c={c} />
                  <span className="text-sm"><strong className="font-mono text-ok">{fmtLift(o.ratio)}</strong> <span className="text-fg-3">· {fmtViews(o.views)} views · {fmtAgo(o.publishedAt)}</span></span>
                  {o.why && <span className="break-words text-sm text-fg-2">{o.why.text}</span>}
                </div>
                <div className="ml-auto"><TakeButton taken={o.takenIdeaId} v={v} pending={pendingFor(o.id)} canEdit={canEdit && !noProject} onTake={() => take.mutate({ competitorPostId: o.id, ...(v.projectId ? { projectId: v.projectId } : {}) })} /></div>
              </li>
            ))}
          </ul>
        </details>
      )}
      {c.lastPolledAt && <p className="text-xs text-fg-3">Read {fmtAgo(c.lastPolledAt)}{c.medianViews !== null ? ` · usual views ${fmtViews(c.medianViews)} (median of the latest ${Math.min(c.posts, 30)} posts)` : ''}</p>}
    </article>
  );
}

function AddCompetitor({ clientId, open, onClose, full }: { clientId: string; open: boolean; onClose: () => void; full: boolean }) {
  const { add } = useRadarActions(clientId);
  const [platform, setPlatform] = useState<CompetitorPlatform>('youtube');
  const [handle, setHandle] = useState('');
  const [name, setName] = useState('');
  useEffect(() => { if (open) { setHandle(''); setName(''); add.reset(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!handle.trim()) return;
    add.mutate({ platform, handle: handle.trim(), ...(name.trim() ? { name: name.trim() } : {}) }, { onSuccess: onClose });
  };
  const handleErr = errText(add.error, 'handle');
  return (
    <Dialog
      open={open} onClose={onClose} title="Add a competitor"
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="submit" form="add-competitor" disabled={full || !handle.trim() || add.isPending} aria-busy={add.isPending}>{add.isPending ? 'Reading their posts…' : 'Add competitor'}</Button>
      </>}
    >
      <form id="add-competitor" onSubmit={submit} className="flex flex-col gap-4">
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">Platform</legend>
          <div className="flex flex-wrap gap-2">
            {COMPETITOR_PLATFORMS.map((p) => (
              <label key={p} className={cx('inline-flex min-h-10 cursor-pointer items-center rounded-full border px-4 text-sm font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent', platform === p ? 'border-fg bg-fg text-bg' : 'border-line-2 text-fg-2 hover:bg-surface-2')}>
                <input type="radio" name="platform" value={p} checked={platform === p} onChange={() => setPlatform(p)} className="sr-only" />
                {COMPETITOR_PLATFORM_LABELS[p]}
              </label>
            ))}
          </div>
        </fieldset>
        <Field label="Profile or channel" error={handleErr ?? undefined} hint={handleErr ? undefined : HANDLE_HINT[platform]}>
          <Input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder={platform === 'youtube' ? 'youtube.com/@channel' : '@handle'} autoComplete="off" required className="h-11" />
        </Field>
        <Field label="Name (optional)" hint="How it shows on the radar. YouTube channels default to their own name.">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className="h-11" />
        </Field>
        {platform !== 'youtube' && <p className="text-sm text-fg-2">{COMPETITOR_PLATFORM_LABELS[platform]} has no public API for another account's views, so outside sample mode it is stored but not tracked yet.</p>}
        {full && <p className="text-sm text-bad">This client already watches {MAX_COMPETITORS_PER_CLIENT} competitors. Remove one first.</p>}
        {add.error && !handleErr ? <p role="alert" className="text-sm text-bad">{errText(add.error)}</p> : null}
      </form>
    </Dialog>
  );
}
