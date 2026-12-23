'use client';
// Client Approval (FR-APR-01..06; prototype VIEWS.approval): the review queue sorted by due date with overdue items
// highlighted, and the selected approval in detail: a review timeline (sent → opened → comments → decision), the player
// with comment markers, threaded comments the team can answer and resolve, the decision, the version's review links
// (revoke) and "Send a new link". Live: a client's comment or decision arrives as `approval.updated` and refreshes the page.
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { DecisionNote, linkCls, ReviewLinks, SendForReviewButton } from '../../../components/approval';
import { Icon, type IconName } from '../../../components/icons';
import { Avatar, EmptyHero, SearchBox, StatTile } from '../../../components/list-kit';
import {
  ApprovalBadge, CommentComposer, CommentThread, cx, fmtAgo, fmtClock, fmtDay, fmtWhen, ratioLabel, ReviewPlayer, usePlayer,
} from '../../../components/review-ui';
import { Breadcrumbs, Card, Empty, ErrorBanner, Skeleton } from '../../../components/ui';
import { ApiError, type ApprovalView } from '../../../lib/api';
import { videoRoot } from '../../../lib/video-scope';
import { isOpenStatus, lastSent, lastViewed, useApproval, useApprovalCounts, useApprovalQueue, useApprovalsLive, useResolveComment, useTeamComment } from '../../../lib/approvals';

type Chip = 'open' | 'approved' | 'changes_requested' | 'all';
const CHIPS: { id: Chip; label: string; match: (a: ApprovalView) => boolean }[] = [
  { id: 'open', label: 'Open', match: (a) => isOpenStatus(a.status) },
  { id: 'changes_requested', label: 'Changes requested', match: (a) => a.status === 'changes_requested' },
  { id: 'approved', label: 'Approved', match: (a) => a.status === 'approved' },
  { id: 'all', label: 'All', match: () => true },
];
const DAY = 86_400_000;
const fmtSpan = (ms: number) => (ms < 3_600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : ms < 2 * DAY ? `${Math.round(ms / 3_600_000)} h` : `${(ms / DAY).toFixed(1)} days`);

export default function ApprovalsPage() {
  return <Suspense fallback={<PageSkeleton />}><Approvals /></Suspense>;
}

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-16 w-96" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[76px] rounded-card" />)}</div>
      <div className="grid gap-6 xl:grid-cols-[380px_minmax(0,1fr)]"><Skeleton className="h-[520px] rounded-card" /><Skeleton className="h-[520px] rounded-card" /></div>
    </div>
  );
}

function Approvals() {
  const params = useSearchParams();
  const router = useRouter();
  const selId = params.get('id');
  const [chip, setChip] = useState<Chip>('open');
  const [q, setQ] = useState('');
  // FR-APR-06: the server filters, searches and pages (30 at a time, by due date); the counts cover the whole filter.
  const [term, setTerm] = useState('');
  useEffect(() => { const t = setTimeout(() => setTerm(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const queue = useApprovalQueue(chip, term);
  const totals = useApprovalCounts(); // the stat row: the whole workspace, whatever the search
  const live = useApprovalsLive();
  const shown = useMemo(() => queue.data?.pages.flatMap((p) => p.items) ?? [], [queue.data]);
  const chipCounts = queue.data?.pages[0]?.counts;
  const match = CHIPS.find((c) => c.id === chip)!.match;
  const detail = useRef<HTMLDivElement>(null);

  // Opened with ?id= for an item the current chip hides (an approved one, say): show everything.
  const jumped = useRef(false);
  const target = useApproval(selId);
  useEffect(() => {
    if (jumped.current || !selId || !target.data) return;
    jumped.current = true;
    if (!match(target.data)) setChip('all');
  }, [selId, target.data, match]);

  const selected = selId ?? shown[0]?.id ?? null;
  const select = (id: string) => {
    router.replace(`/approvals?id=${id}`, { scroll: false });
    // Stacked layout (below 1280 px): bring the detail into view.
    if (typeof window !== 'undefined' && window.innerWidth < 1280) requestAnimationFrame(() => detail.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  // Numbers for the stat row (server-side counts: right however many pages are loaded).
  const c = totals.data;
  const pending = c?.pending ?? 0;
  const overdue = c?.overdue ?? 0;
  const changes = c?.changes_requested ?? 0;
  const approved = c?.approved ?? 0;
  const avgTurn = c?.avgTurnaroundMs ?? null;
  const unopened = c?.unopened ?? 0;
  const loading = (queue.isLoading && !queue.data) || (totals.isLoading && !totals.data);
  const failed = (queue.error && !queue.data) || (totals.error && !totals.data);

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="mb-1 text-xs text-fg-3">Deliver</p>
          <h1 className="text-[24px] font-semibold leading-[30px] tracking-[-0.025em]">Client Approval</h1>
          <p className="mt-1 max-w-[760px] text-base text-fg-2">Clients review on a private link, comment at exact moments and approve. Nothing is published until the exact version is approved.</p>
        </div>
        <span className={cx('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs', live ? 'border-ok/30 text-ok' : 'border-warn/30 text-warn')} title={live ? 'Receiving live updates' : 'Reconnecting'}>
          <span className="relative flex h-1.5 w-1.5">{live && <span className="absolute inset-0 animate-ping rounded-full bg-ok opacity-60" />}<span className={cx('relative h-1.5 w-1.5 rounded-full', live ? 'bg-ok' : 'bg-warn')} /></span>
          {live ? 'Live' : 'Reconnecting…'}
        </span>
      </div>

      {loading ? <PageSkeleton /> : failed ? <ErrorBanner error={queue.error ?? totals.error} /> : !c?.all ? (
        <EmptyHero icon="check" title="Nothing waiting for review"
          body="When a run reaches client approval, send the final video for review from the run page or the Video Studio. It shows up here, sorted by due date."
          action={<Link href="/runs" className={linkCls('secondary')}>Open Automation Studio</Link>} />
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <StatTile icon="clock" tone="accent" label="With the client" value={pending} hint={pending ? `${unopened} not opened yet` : 'Nothing waiting'} />
            <StatTile icon="alert" tone={overdue ? 'bad' : 'ok'} label="Overdue" value={overdue} hint={overdue ? 'Past the due date' : 'Everything on time'} />
            <StatTile icon="message" tone={changes ? 'warn' : 'ok'} label="Changes requested" value={changes} hint={changes ? 'Re-render and send again' : 'No changes asked'} />
            <StatTile icon="check" tone="ok" label="Approved" value={approved} hint={avgTurn ? `Avg. turnaround ${fmtSpan(avgTurn)}` : 'Ready to publish'} />
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
            <Card className="overflow-hidden xl:sticky xl:top-20">
              <div className="space-y-3 border-b border-line p-4">
                <div className="flex items-baseline justify-between gap-3">
                  <h2 className="font-semibold tracking-tight">Review queue</h2>
                  <span className="text-xs text-fg-3">{chipCounts ? chipCounts[chip] : shown.length} item{(chipCounts ? chipCounts[chip] : shown.length) === 1 ? '' : 's'} · by due date</span>
                </div>
                <SearchBox value={q} onChange={setQ} placeholder="Search project or client" label="Search the review queue" />
                <div role="radiogroup" aria-label="Filter the review queue" className="flex flex-wrap gap-1.5">
                  {CHIPS.map((c) => {
                    const n = chipCounts?.[c.id];
                    const on = chip === c.id;
                    return (
                      <button key={c.id} type="button" role="radio" aria-checked={on} onClick={() => setChip(c.id)}
                        className={cx('inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs', on ? 'border-transparent bg-ink font-medium text-ink-fg' : 'border-line-2 bg-surface text-fg-2 hover:bg-surface-2 hover:text-fg')}>
                        {c.label}
                        <span className={cx('rounded-full px-1.5 font-mono text-[10.5px] leading-4', on ? 'bg-white/20' : 'bg-surface-3 text-fg-3')}>{n ?? '…'}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              {shown.length === 0 ? (
                <div className="flex flex-col items-center px-6 py-10 text-center">
                  <span className="grid h-11 w-11 place-items-center rounded-full bg-ok-soft text-ok"><Icon name="check" className="h-5 w-5" /></span>
                  <p className="mt-3 text-sm font-medium">{term ? `Nothing matches “${q}”` : chip === 'open' ? 'All caught up' : 'Nothing here'}</p>
                  <p className="mt-1 text-xs text-fg-3">{chip === 'open' && !term ? 'No video is waiting for a client decision.' : 'Try another filter.'}</p>
                </div>
              ) : (
                <div className="max-h-none xl:max-h-[calc(100vh-19rem)] xl:overflow-auto">
                  <ul aria-label="Review queue" className="divide-y divide-line">
                    {shown.map((a) => <QueueRow key={a.id} a={a} on={a.id === selected} onSelect={() => select(a.id)} />)}
                  </ul>
                  {queue.hasNextPage && (
                    <div className="border-t border-line p-3 text-center">
                      <button type="button" onClick={() => void queue.fetchNextPage()} disabled={queue.isFetchingNextPage}
                        className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line-2 bg-surface px-3 text-xs text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-60">
                        {queue.isFetchingNextPage ? 'Loading…' : `Show more (${shown.length} of ${chipCounts?.[chip] ?? '…'})`}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </Card>
            <div ref={detail} className="min-w-0 scroll-mt-20">
              {selected ? <ApprovalDetail key={selected} id={selected} /> : (
                <Card className="flex flex-col items-center px-6 py-16 text-center">
                  <span className="grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-fg-3"><Icon name="video" className="h-5 w-5" /></span>
                  <p className="mt-3 font-medium">Select a video in the queue</p>
                </Card>
              )}
            </div>
          </div>
        </>
      )}
    </>
  );
}

function QueueRow({ a, on, onSelect }: { a: ApprovalView; on: boolean; onSelect: () => void }) {
  const sent = lastSent(a);
  const viewed = lastViewed(a);
  const late = a.overdue && isOpenStatus(a.status);
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={on ? 'true' : undefined}
        data-approval={a.id}
        className={cx(
          'relative flex w-full gap-3 px-4 py-3.5 text-left transition-colors',
          on ? 'bg-accent-soft' : 'hover:bg-surface-2/60',
        )}
      >
        <span aria-hidden className={cx('absolute inset-y-0 left-0 w-[3px]', late ? 'bg-bad' : on ? 'bg-accent' : 'bg-transparent')} />
        <span className="relative h-[72px] w-[41px] shrink-0 overflow-hidden rounded-[7px] bg-surface-3 shadow-sm ring-1 ring-line">
          {a.thumbUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={a.thumbUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
          ) : <span className="grid h-full w-full place-items-center text-fg-3"><Icon name="video" className="h-4 w-4" /></span>}
          <span className="absolute bottom-0.5 left-0.5 rounded-[4px] bg-black/60 px-1 font-mono text-[9.5px] leading-[13px] text-white">v{a.version}</span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-start gap-2">
            <span className="min-w-0 flex-1 truncate text-base font-medium">{a.projectTitle}</span>
            {a.openCommentCount > 0 && <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warn/15 px-1.5 text-[11px] font-medium leading-[18px] text-warn" title={`${a.openCommentCount} open comments`}><Icon name="message" className="h-3 w-3" />{a.openCommentCount}<span className="sr-only"> open comments</span></span>}
          </span>
          <span className="block truncate text-xs text-fg-3">{a.clientName}{a.durationMs ? ` · ${fmtClock(a.durationMs)}` : ''}</span>
          <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <ApprovalBadge status={a.status} newerVersion={a.newerVersion} />
            <DueText a={a} />
          </span>
          <span className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-fg-3">
            <Step done={!!sent} label="Sent" />
            <span aria-hidden className="h-px w-2.5 bg-line-2" />
            <Step done={!!viewed} label={viewed ? `Opened ${fmtAgo(viewed)}` : 'Not opened'} />
            {a.commentCount > 0 && <><span aria-hidden className="h-px w-2.5 bg-line-2" /><span className="inline-flex items-center gap-1"><Icon name="message" className="h-3 w-3" />{a.commentCount}<span className="sr-only"> comments</span></span></>}
          </span>
        </span>
      </button>
    </li>
  );
}

function Step({ done, label }: { done: boolean; label: string }) {
  return <span className={cx('inline-flex items-center gap-1', done ? 'text-fg-2' : 'text-fg-3')}><span className={cx('h-1.5 w-1.5 rounded-full', done ? 'bg-ok' : 'bg-line-2')} />{label}</span>;
}

function DueText({ a }: { a: ApprovalView }) {
  if (a.status === 'approved' && a.decidedAt) return <span className="text-xs text-fg-3">Approved {fmtDay(a.decidedAt)}</span>;
  if (a.status === 'changes_requested' && a.decidedAt) return <span className="text-xs text-fg-3">Sent back {fmtDay(a.decidedAt)}</span>;
  if (!a.dueAt) return a.status === 'void' ? null : <span className="text-xs text-fg-3">No due date</span>;
  return a.overdue && isOpenStatus(a.status)
    ? <span className="inline-flex items-center gap-1 text-xs font-medium text-bad"><Icon name="alert" className="h-3 w-3" />Overdue · due {fmtDay(a.dueAt)}</span>
    : <span className="text-xs text-fg-3" title={fmtWhen(a.dueAt)}>Due {fmtDay(a.dueAt)}</span>;
}

// ───────────────────────── detail ─────────────────────────

const BAND: Record<string, string> = { pending: 'from-accent/10', changes_requested: 'from-warn/15', approved: 'from-ok/15', void: 'from-surface-3' };

function ApprovalDetail({ id }: { id: string }) {
  const q = useApproval(id);
  const a = q.data;
  const player = usePlayer(a?.durationMs);
  const comment = useTeamComment(id);
  const resolve = useResolveComment(id);
  const [active, setActive] = useState<string | null>(null);

  const focusComment = (cid: string) => {
    setActive(cid);
    document.querySelector(`[data-comment="${cid}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  if (q.isLoading) return <div className="space-y-5"><Skeleton className="h-[210px] rounded-card" /><Skeleton className="h-[480px] rounded-card" /></div>;
  if (!a) {
    const gone = q.error instanceof ApiError && q.error.status === 404;
    return gone ? <Empty title="Approval not found" body="It may have been removed, or the link points to another workspace." /> : <ErrorBanner error={q.error} />;
  }
  const comments = a.comments ?? [];
  const openCount = comments.filter((c) => !c.parentId && !c.resolvedAt).length;
  const late = a.overdue && isOpenStatus(a.status);
  const sent = lastSent(a);
  const viewed = lastViewed(a);
  const firstComment = comments.filter((c) => c.authorKind === 'client').map((c) => c.createdAt).sort()[0] ?? null;
  const timeline: { label: string; at: string | null; icon: IconName; tone: 'ok' | 'warn' | 'bad' | 'accent' | 'idle' }[] = [
    { label: 'Sent for review', at: sent, icon: 'mail', tone: sent ? 'ok' : 'idle' },
    { label: 'Opened by client', at: viewed, icon: 'eye', tone: viewed ? 'ok' : 'idle' },
    { label: firstComment ? 'Client commented' : 'No comments yet', at: firstComment, icon: 'message', tone: firstComment ? 'ok' : 'idle' },
    a.status === 'approved' ? { label: 'Approved', at: a.decidedAt, icon: 'check', tone: 'ok' }
      : a.status === 'changes_requested' ? { label: 'Changes requested', at: a.decidedAt, icon: 'retry', tone: 'warn' }
        : a.status === 'void' ? { label: a.newerVersion ? `Replaced by v${a.newerVersion}` : 'Voided', at: null, icon: 'x', tone: 'idle' }
          : { label: late ? 'Decision overdue' : 'Waiting for a decision', at: a.dueAt, icon: 'clock', tone: late ? 'bad' : 'accent' },
  ];
  const DOT = { ok: 'bg-ok text-bg', warn: 'bg-warn text-bg', bad: 'bg-bad text-white', accent: 'bg-accent text-white', idle: 'border border-dashed border-line-2 bg-surface text-fg-3' };

  return (
    <div className="space-y-5" aria-label={`Approval: ${a.projectTitle} v${a.version}`} role="region">
      <Breadcrumbs items={[{ label: 'Projects', href: '/projects' }, { label: a.clientName, href: `/clients/${a.clientId}` }, { label: a.projectTitle, href: `/projects/${a.projectId}` }, { label: `v${a.version} review` }]} />
      <Card className="relative overflow-hidden">
        <div aria-hidden className={cx('pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b to-transparent', BAND[a.status] ?? 'from-surface-2')} />
        <div className="relative flex flex-wrap items-start gap-4 px-5 py-5">
          <Avatar name={a.clientName} size="lg" />
          <div className="min-w-0 flex-1 basis-[240px]">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 truncate text-lg font-semibold tracking-tight">{a.projectTitle}</h2>
              <ApprovalBadge status={a.status} newerVersion={a.newerVersion} />
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-2">
              <span>{a.clientName}</span>
              {a.clientEmail && <span className="inline-flex items-center gap-1 text-fg-3"><Icon name="mail" className="h-3.5 w-3.5" />{a.clientEmail}</span>}
              {a.dueAt && <span className={cx('inline-flex items-center gap-1', late ? 'font-medium text-bad' : 'text-fg-3')}><Icon name="calendar" className="h-3.5 w-3.5" />Due {fmtWhen(a.dueAt)}{late ? ' · overdue' : ''}</span>}
            </p>
            <p className="mt-1.5 font-mono text-xs text-fg-3">v{a.version} · {ratioLabel(a.width, a.height)}{a.durationMs ? ` · ${fmtClock(a.durationMs)}` : ''} · <span title={`SHA-256 ${a.sha256}`}>sha {a.sha256.slice(0, 10)}…</span></p>
          </div>
          <div className="flex flex-wrap gap-2">
            {a.status === 'approved' && (
              <Link href={`${videoRoot(a.projectId, a.videoId)}/publish?version=${a.mediaVersionId}`} className={linkCls('primary')}>
                <Icon name="share" className="h-4 w-4" />Publish v{a.version}
              </Link>
            )}
            {a.status !== 'void' && (
              <SendForReviewButton versionId={a.mediaVersionId} version={a.version} title={a.projectTitle} approval={a} variant={a.links.length ? 'secondary' : 'primary'} />
            )}
            {a.runId && <Link href={`/runs/${a.runId}`} className={linkCls('ghost')}>Open the run</Link>}
            <Link href={`${videoRoot(a.projectId, a.videoId)}/video#edit`} className={linkCls('ghost')}>Video Studio</Link>
          </div>
        </div>

        {/* Review timeline */}
        <ol aria-label="Review timeline" className="relative grid grid-cols-2 gap-y-3 border-t border-line px-5 py-4 sm:grid-cols-4">
          {timeline.map((s, i) => (
            <li key={s.label} className="relative flex min-w-0 items-start gap-2.5 pr-3">
              {i < timeline.length - 1 && <span aria-hidden className={cx('absolute left-[30px] right-1 top-[11px] hidden h-px sm:block', s.tone === 'ok' ? 'bg-ok/50' : 'bg-line-2')} />}
              <span className={cx('relative z-[1] grid h-6 w-6 shrink-0 place-items-center rounded-full ring-4 ring-surface', DOT[s.tone])}><Icon name={s.icon} className="h-3 w-3" /></span>
              <span className="relative z-[1] min-w-0 bg-surface pr-1">
                <span className={cx('block truncate text-sm', s.tone === 'idle' ? 'text-fg-3' : s.tone === 'bad' ? 'font-medium text-bad' : 'font-medium')}>{s.label}</span>
                <span className="block truncate text-xs text-fg-3">{s.at ? (i === 3 && isOpenStatus(a.status) && a.status === 'pending' ? `due ${fmtDay(s.at)}` : fmtAgo(s.at)) : '—'}</span>
              </span>
            </li>
          ))}
        </ol>

        {(a.decidedAt || a.message || a.status === 'void') && (
          <div className="relative space-y-3 border-t border-line px-5 py-4">
            <DecisionNote a={a} onSeek={(ms) => player.seek(ms)} />
            {a.message && (
              <p className="flex gap-2 text-sm text-fg-2"><Icon name="mail" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-3" /><span><span className="text-fg-3">Message sent with the link · </span><span className="whitespace-pre-wrap break-words">{a.message}</span></span></p>
            )}
          </div>
        )}
      </Card>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 md:grid-cols-[minmax(240px,320px)_minmax(0,1fr)] 2xl:grid-cols-[360px_minmax(0,1fr)]">
        <Card className="p-4 md:sticky md:top-20">
          <ReviewPlayer
            player={player}
            src={a.videoUrl}
            poster={a.thumbUrl}
            size={a}
            label={`${a.projectTitle} v${a.version}`}
            comments={comments}
            activeId={active}
            onMarker={focusComment}
            scenes={a.scenes}
          />
        </Card>
        <div className="min-w-0 space-y-5">
          <Card>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-5 py-3.5">
              <h3 className="font-semibold tracking-tight">Comments <span className="font-mono text-sm font-normal text-fg-3">{comments.length}</span></h3>
              <span className="text-sm text-fg-3">{openCount ? <span className="text-warn">{openCount} open · </span> : ''}pinned to timestamps</span>
            </div>
            <div className="px-5">
              <CommentThread
                comments={comments}
                viewer="team"
                activeId={active}
                empty="No comments yet. The client's comments appear here as they are made."
                onSeek={(ms, cid) => { player.seek(ms); setActive(cid); }}
                onReply={a.status === 'void' ? undefined : (parent, body) => comment.mutateAsync({ atMs: parent.atMs, body, parentId: parent.id })}
                onResolve={(c) => resolve.mutateAsync(c.id)}
              />
            </div>
            {a.status !== 'void' && (
              <div className="border-t border-line bg-surface-2/40 px-5 py-4">
                <CommentComposer
                  atMs={player.t}
                  label="Add a team note"
                  action="Note"
                  placeholder="Visible to the client on the review page."
                  onFocus={player.pause}
                  onSubmit={(body) => comment.mutateAsync({ atMs: player.t, body })}
                />
              </div>
            )}
          </Card>

          <Card>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-5 py-3.5">
              <h3 className="font-semibold tracking-tight">Review links</h3>
              <span className="text-sm text-fg-3">For v{a.version} only{a.links.length ? ` · ${a.links.filter((l) => l.status === 'active').length} active` : ''}</span>
            </div>
            <div className="p-5"><ReviewLinks links={a.links} /></div>
          </Card>
        </div>
      </div>
    </div>
  );
}
