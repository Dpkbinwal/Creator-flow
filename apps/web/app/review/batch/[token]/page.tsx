'use client';
// Project review page (docs/23 P5, ADR-013): one private link per project for the client. Every video waiting for a
// decision and every late video, phone first, no login (`Authorization: Review <token>`). Per video: watch, Approve /
// Request changes; for a late one, Post late / Skip. The reviewer's name is asked once and remembered on this device.
import type { BatchPortalItem, BatchPortalView } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Icon } from '../../../../components/icons';
import { cx, fmtWhen } from '../../../../components/review-ui';
import { Button, Input, PLATFORM_LABEL, Textarea } from '../../../../components/ui';
import { ApiError } from '../../../../lib/api';
import { getBatch, postBatchDecision, postBatchLate, readReviewerName, saveReviewerName } from '../../../../lib/review';

const errStatus = (e: unknown) => (e instanceof ApiError ? e.status : 0);

function useSystemTheme() {
  useEffect(() => {
    const root = document.documentElement;
    const prev = root.getAttribute('data-theme');
    root.removeAttribute('data-theme');
    return () => { if (prev) root.setAttribute('data-theme', prev); };
  }, []);
}

export default function BatchReviewPage() {
  const { token } = useParams<{ token: string }>();
  useSystemTheme();
  const q = useQuery({
    queryKey: ['review-batch', token],
    queryFn: () => getBatch(token),
    retry: (n, e) => n < 2 && ![401, 403, 404, 429].includes(errStatus(e)),
    refetchInterval: (query) => (query.state.error ? false : 30_000),
    refetchOnWindowFocus: true,
  });
  useEffect(() => { if (q.data) document.title = `Review · ${q.data.projectTitle}`; }, [q.data]);

  if (q.isLoading) return <Shell><div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="h-40 animate-pulse rounded-card bg-surface-2" />)}</div></Shell>;
  if (!q.data) {
    const s = errStatus(q.error);
    return (
      <Shell>
        <div className="mx-auto max-w-md rounded-card border border-line bg-surface p-8 text-center">
          <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-fg-2"><Icon name={s === 429 ? 'clock' : 'lock'} className="h-5 w-5" /></span>
          <h1 className="mt-3 text-lg font-semibold">{s === 429 ? 'Too many requests' : [401, 403, 404].includes(s) ? 'This link is no longer valid' : 'Could not load the review'}</h1>
          <p className="mt-1 text-sm text-fg-2">{s === 429 ? 'Wait a minute, then try again.' : [401, 403, 404].includes(s) ? 'It may have expired or been replaced. Ask the team for a new link.' : 'Check your connection and try again.'}</p>
          {![401, 403, 404].includes(s) && <Button className="mt-4" onClick={() => q.refetch()}>Try again</Button>}
        </div>
      </Shell>
    );
  }
  return <Batch token={token} v={q.data} />;
}

function Shell({ children, brand }: { children: React.ReactNode; brand?: string | null }) {
  return (
    <main className="min-h-dvh bg-bg px-4 pb-16 pt-6 sm:px-6" style={brand ? ({ ['--brand' as string]: brand } as React.CSSProperties) : undefined}>
      <div className="mx-auto max-w-3xl">{children}</div>
    </main>
  );
}

function Batch({ token, v }: { token: string; v: BatchPortalView }) {
  const [name, setName] = useState('');
  useEffect(() => setName(readReviewerName()), []);
  const open = v.items.filter((x) => x.approval?.status === 'pending' || (x.videoStatus === 'late' && !x.lateDecision));
  const rest = v.items.filter((x) => !open.includes(x));
  return (
    <Shell brand={v.brandColor}>
      <header className="mb-5">
        <p className="text-sm text-fg-3">{v.workspaceName} · for {v.clientName}</p>
        <h1 className="mt-1 text-[24px] font-semibold leading-[30px] tracking-[-0.025em]">{v.projectTitle}</h1>
        <p className="mt-1 text-sm text-fg-2">
          {v.counts.toReview} to review{v.counts.late ? ` · ${v.counts.late} late` : ''}{v.counts.done ? ` · ${v.counts.done} done this week` : ''} · link valid until {fmtWhen(v.expiresAt)}
        </p>
        {v.message && <p className="mt-3 whitespace-pre-line rounded-card border border-line bg-surface px-4 py-3 text-base">{v.message}</p>}
        <label className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-fg-2">Your name</span>
          <Input className="!h-9 !w-56" value={name} maxLength={80} placeholder="So the team knows who decided" onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && saveReviewerName(name.trim())} />
        </label>
      </header>
      {open.length === 0 && (
        <div className="rounded-card border border-line bg-surface px-6 py-10 text-center">
          <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-ok/15 text-ok"><Icon name="check" className="h-5 w-5" /></span>
          <p className="mt-3 font-medium">Nothing waiting for you</p>
          <p className="mt-1 text-sm text-fg-2">New videos appear here when the team finishes them. This page refreshes by itself.</p>
        </div>
      )}
      <ul className="space-y-4" aria-label="Videos to review">
        {open.map((x) => <li key={x.videoId}><Item token={token} x={x} name={name.trim()} /></li>)}
      </ul>
      {rest.length > 0 && (
        <section className="mt-8" aria-labelledby="done-h">
          <h2 id="done-h" className="mb-2 text-sm font-medium text-fg-2">Done</h2>
          <ul className="divide-y divide-line rounded-card border border-line bg-surface">
            {rest.map((x) => (
              <li key={x.videoId} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-sm">
                <span className="font-mono text-xs text-fg-3">#{x.seq}</span><span className="min-w-0 flex-1 truncate">{x.title}</span>
                <span className="text-fg-2">{x.lateDecision === 'skip' || x.videoStatus === 'skipped' ? 'Skipped' : x.approval?.status === 'approved' || ['approved', 'scheduled', 'published'].includes(x.videoStatus) ? 'Approved' : x.approval?.status === 'changes_requested' ? 'Changes requested' : x.videoStatus.replace('_', ' ')}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Shell>
  );
}

function Item({ token, x, name }: { token: string; x: BatchPortalItem; name: string }) {
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const done = (d: BatchPortalView) => qc.setQueryData(['review-batch', token], d);
  const decide = useMutation({ mutationFn: (b: { decision: 'approve' | 'request_changes'; comment?: string }) => postBatchDecision(token, x.approval!.id, { ...b, authorName: name }), onSuccess: done });
  const late = useMutation({ mutationFn: (decision: 'post_late' | 'skip') => postBatchLate(token, x.videoId, { decision, authorName: name }), onSuccess: done });
  const isLate = x.videoStatus === 'late' && !x.lateDecision;
  const needName = !name;
  return (
    <article className={cx('overflow-hidden rounded-card border bg-surface', isLate ? 'border-bad/40' : 'border-line')} aria-labelledby={`v-${x.videoId}`}>
      <div className="grid gap-4 p-4 sm:grid-cols-[200px_minmax(0,1fr)]">
        <div className="mx-auto w-full max-w-[220px] overflow-hidden rounded-[10px] bg-black sm:max-w-none">
          {x.approval ? (
            // eslint-disable-next-line jsx-a11y/media-has-caption
            <video src={x.approval.videoUrl} poster={x.approval.posterUrl ?? undefined} controls playsInline preload="metadata" className="aspect-[9/16] w-full object-contain" aria-label={`Video #${x.seq}`} />
          ) : (
            <div className="grid aspect-[9/16] place-items-center text-sm text-white/70">Still being made</div>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-fg-3">#{x.seq}</span>
            <h2 id={`v-${x.videoId}`} className="min-w-0 flex-1 text-md font-semibold">{x.title}</h2>
            {x.approval && <span className="font-mono text-xs text-fg-3">v{x.approval.version}</span>}
          </div>
          {x.topic && <p className="text-sm text-fg-2">{x.topic}</p>}
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-2">
            <span className="inline-flex items-center gap-1"><Icon name="calendar" className="h-3.5 w-3.5" />{x.slotAt ? fmtWhen(x.slotAt) : 'No posting time'}</span>
            {x.platforms.length > 0 && <span>{x.platforms.map((p) => PLATFORM_LABEL[p] ?? p).join(', ')}</span>}
          </p>
          {isLate && (
            <div role="alert" className="mt-1 rounded-ctl bg-bad/10 px-3 py-2 text-sm">
              <p className="font-medium text-bad">This video missed its posting time.</p>
              <p className="text-fg-2">Post it as soon as it is approved, or skip it.</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button variant="secondary" disabled={late.isPending || needName} onClick={() => late.mutate('skip')}>Skip</Button>
                <Button disabled={late.isPending || needName} onClick={() => late.mutate('post_late')}>Post late</Button>
              </div>
            </div>
          )}
          {x.approval?.status === 'pending' && (
            <div className="mt-auto space-y-2 pt-1">
              {asking && (
                <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (note.trim()) decide.mutate({ decision: 'request_changes', comment: note.trim() }); }}>
                  <Textarea aria-label={`What should change in video #${x.seq}`} rows={3} value={note} maxLength={2000} placeholder="What should change?" onChange={(e) => setNote(e.target.value)} />
                  <div className="flex gap-2"><Button type="submit" variant="secondary" disabled={!note.trim() || decide.isPending || needName}>Send changes</Button><Button type="button" variant="ghost" onClick={() => setAsking(false)}>Cancel</Button></div>
                </form>
              )}
              {!asking && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" disabled={decide.isPending || needName} onClick={() => setAsking(true)}>Request changes</Button>
                  <Button disabled={decide.isPending || needName} onClick={() => decide.mutate({ decision: 'approve' })}><Icon name="check" className="h-3.5 w-3.5" />Approve</Button>
                </div>
              )}
            </div>
          )}
          {needName && (x.approval?.status === 'pending' || isLate) && <p className="text-xs text-fg-3">Enter your name above to decide.</p>}
          {[decide.error, late.error].filter(Boolean).map((e, i) => <p key={i} role="alert" className="rounded-ctl bg-bad/10 px-3 py-2 text-sm text-bad">{e instanceof Error ? e.message : 'Something went wrong.'}</p>)}
        </div>
      </div>
    </article>
  );
}
