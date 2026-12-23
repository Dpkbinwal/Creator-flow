'use client';
// Client review portal (FR-APR-02..04; prototype VIEWS.review; docs/18: phone first, no app chrome, single column
// below 560 px with the player first). No login: every request carries `Authorization: Review <token>`. The client
// watches the exact version, comments at timestamps (click a comment to seek), reads the caption text, the planned
// platforms and schedule and the version history, and decides: Approve this version / Request changes.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Dialog } from '../../../components/dialog';
import { Icon } from '../../../components/icons';
import {
  APPROVAL_LABEL, ApprovalBadge, Captions, CommentComposer, CommentThread, cx, fmtAgo, fmtClock, fmtWhen, initials, ratioLabel, ReviewPlayer, TimeChip, usePlayer, type PlayerApi,
} from '../../../components/review-ui';
import { Button, Field, Input, PLATFORM_LABEL, Textarea } from '../../../components/ui';
import { ApiError, type ReviewCommentView, type ReviewPortalView } from '../../../lib/api';
import { getPortal, getPortalVersion, postDecision, postReviewComment, readReviewerName, saveReviewerName } from '../../../lib/review';

type Decided = { kind: 'approved' | 'changes'; at: string; by: string } | null;

/** The portal follows the device theme (the reviewer has no profile), even on a browser where a team member forced one. */
function useSystemTheme() {
  useEffect(() => {
    const root = document.documentElement;
    const prev = root.getAttribute('data-theme');
    root.removeAttribute('data-theme');
    return () => { if (prev) root.setAttribute('data-theme', prev); };
  }, []);
}

const errCode = (e: unknown) => (e instanceof ApiError ? e.code : null);
const errStatus = (e: unknown) => (e instanceof ApiError ? e.status : 0);

export default function ReviewPortalPage() {
  const { token } = useParams<{ token: string }>();
  useSystemTheme();
  const q = useQuery({
    queryKey: ['review', token],
    queryFn: () => getPortal(token),
    // An invalid link or a rate limit will not fix itself by retrying at once.
    retry: (n, e) => n < 2 && ![401, 403, 404, 429].includes(errStatus(e)),
    // No live socket for clients: a gentle poll picks up team replies and a "replaced" version.
    refetchInterval: (query) => (query.state.error ? false : 30_000),
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    if (q.data) document.title = `Review · ${q.data.projectTitle} v${q.data.version}`;
  }, [q.data]);

  if (q.isLoading) return <PortalSkeleton />;
  if (!q.data) {
    const s = errStatus(q.error);
    if (s === 401 || s === 403 || s === 404 || errCode(q.error) === 'REVIEW_LINK_INVALID') return <InvalidLink />;
    if (s === 429) return <ErrorPage icon="clock" title="Too many requests" body="This link was opened too often in a short time. Wait a minute, then try again." onRetry={() => q.refetch()} busy={q.isFetching} />;
    return <ErrorPage icon="alert" title="Could not load the review" body={q.error instanceof Error ? q.error.message : 'Check your connection and try again.'} onRetry={() => q.refetch()} busy={q.isFetching} />;
  }
  // A link revoked or expired while the page is open: the next poll says so.
  if (q.error && errStatus(q.error) === 401) return <InvalidLink />;
  return <Portal token={token} v={q.data} />;
}

// ───────────────────────── the portal ─────────────────────────

function Portal({ token, v }: { token: string; v: ReviewPortalView }) {
  const qc = useQueryClient();
  const player = usePlayer(v.durationMs);
  const [name, setName] = useState('');
  const [nameAsk, setNameAsk] = useState<null | (() => void)>(null);
  const [dialog, setDialog] = useState<null | 'approve' | 'changes'>(null);
  const [decided, setDecided] = useState<Decided>(null);
  const [active, setActive] = useState<string | null>(null);
  const banner = useRef<HTMLDivElement>(null);
  useEffect(() => setName(readReviewerName()), []);

  const replaced = v.status === 'void';
  const canDecide = v.status === 'pending';
  const canComment = !replaced;
  const due = v.dueAt ? new Date(v.dueAt) : null;
  const overdue = !!due && due.getTime() < Date.now() && v.status === 'pending';

  const setView = (next: ReviewPortalView) => qc.setQueryData(['review', token], next);
  const addComment = (c: ReviewCommentView) =>
    qc.setQueryData(['review', token], (prev: ReviewPortalView | undefined) => prev && ({ ...prev, comments: [...prev.comments.filter((x) => x.id !== c.id), c] }));

  /** Runs `then` once the reviewer has told us their name. */
  const withName = (then: () => void) => { if (name.trim()) then(); else setNameAsk(() => then); };
  const focusComment = (id: string) => {
    setActive(id);
    document.querySelector(`[data-comment="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  const onDecided = (next: ReviewPortalView, kind: 'approved' | 'changes') => {
    setView(next);
    setDialog(null);
    setDecided({ kind, at: next.decidedAt ?? new Date().toISOString(), by: next.decidedByName ?? name });
    requestAnimationFrame(() => { banner.current?.focus(); banner.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
  };

  const brand = (
    <span
      className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-sm font-bold text-white"
      style={{ background: v.brandColor ?? 'var(--ink)', color: v.brandColor ? '#fff' : 'var(--ink-fg)' }}
      aria-hidden
    >
      {initials(v.workspaceName)}
    </span>
  );

  return (
    <div className="min-h-screen bg-bg">
      {/* Top bar: who sent this, for whom. No navigation: the client sees this one version only. */}
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-[1120px] items-center justify-between gap-3 py-3 pl-[max(16px,env(safe-area-inset-left))] pr-[max(16px,env(safe-area-inset-right))]">
          <div className="flex min-w-0 items-center gap-2.5">
            {brand}
            <div className="min-w-0 leading-tight">
              <p className="truncate font-semibold">{v.workspaceName}</p>
              <p className="truncate text-xs text-fg-3">Private review for {v.clientName}</p>
            </div>
          </div>
          <p className="hidden shrink-0 items-center gap-1.5 text-xs text-fg-3 sm:flex" title={`This link works until ${fmtWhen(v.expiresAt)}`}>
            <Icon name="lock" className="h-3.5 w-3.5" />Link valid until {new Date(v.expiresAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}
          </p>
        </div>
      </header>

      <main className={cx('mx-auto max-w-[1120px] pl-[max(16px,env(safe-area-inset-left))] pr-[max(16px,env(safe-area-inset-right))] pt-5', canDecide ? 'pb-[calc(112px+env(safe-area-inset-bottom))] lg:pb-14' : 'pb-14')}>
        {/* Intro */}
        <section aria-labelledby="rv-title" className="mb-5">
          <p className="text-sm text-fg-3">{v.clientName} · please review</p>
          <h1 id="rv-title" className="mt-0.5 text-[22px] font-semibold leading-7 tracking-[-0.02em] sm:text-[24px] sm:leading-[30px]">{v.projectTitle}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-sm text-fg-2">
            <span className="rounded-full border border-line-2 px-2 py-px font-mono text-xs">Version {v.version}</span>
            <ApprovalBadge status={v.status} newerVersion={v.newerVersion} />
            {v.durationMs ? <span className="font-mono text-xs text-fg-3">{fmtClock(v.durationMs)} · {ratioLabel(v.width, v.height)}</span> : null}
            {due && v.status === 'pending' && (
              <span className={cx('inline-flex items-center gap-1', overdue ? 'font-medium text-bad' : 'text-fg-2')}>
                <Icon name="clock" className="h-3.5 w-3.5" />{overdue ? 'Review was due' : 'Please review by'} {fmtWhen(v.dueAt!)}
              </span>
            )}
          </div>
          {v.message && (
            <figure className="mt-3 rounded-card border border-line bg-surface px-4 py-3">
              <blockquote className="whitespace-pre-wrap break-words text-base text-fg">{v.message}</blockquote>
              <figcaption className="mt-1 text-xs text-fg-3">{v.workspaceName}</figcaption>
            </figure>
          )}
        </section>

        {/* Where the review stands */}
        <div ref={banner} tabIndex={-1} className="mb-5 space-y-3 focus:outline-none" aria-live="polite">
          {replaced && (
            <StateNote tone="neutral" icon="history" title={v.newerVersion ? `This version was replaced by version ${v.newerVersion}.` : 'This version was replaced by a newer one.'}>
              The team will send you a new link. You can still watch this version and read the comments.
            </StateNote>
          )}
          {v.status === 'approved' && (
            <StateNote tone="ok" icon="check" title={decided?.kind === 'approved' ? 'Thank you, version approved.' : 'This version is approved.'}>
              Approved{v.decidedByName ? ` by ${v.decidedByName}` : ''}{v.decidedAt ? ` · ${fmtWhen(v.decidedAt)}` : ''}. The team can now schedule and publish this exact version.
            </StateNote>
          )}
          {v.status === 'changes_requested' && (
            <StateNote tone="info" icon="pen" title={decided?.kind === 'changes' ? 'Your change request was sent.' : 'Changes were requested.'}>
              {v.decidedByName ? `${v.decidedByName} asked for changes` : 'Changes were requested'}{v.decidedAt ? ` · ${fmtWhen(v.decidedAt)}` : ''}.
              {v.decisionComment && <span className="mt-1 block whitespace-pre-wrap break-words text-fg">“{v.decisionComment}”</span>}
              <span className="mt-1 block">The team will make a new version and send you a new link to review.</span>
            </StateNote>
          )}
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
          {/* Player first */}
          <section aria-label="Video" className="space-y-4 lg:sticky lg:top-4">
            <ReviewPlayer
              player={player}
              src={v.videoUrl}
              poster={v.posterUrl}
              size={v}
              label={`${v.projectTitle}, version ${v.version}`}
              comments={v.comments}
              activeId={active}
              onMarker={focusComment}
              scenes={v.scenes}
              globalKeys
            />
            <p className="hidden text-xs text-fg-3 sm:block">Keys: Space play or pause · J and L jump 5 s · arrows 1 s</p>
            {canDecide && (
              <div className="hidden rounded-card border border-line bg-surface p-4 lg:block">
                <h2 className="font-medium">Your decision</h2>
                <p className="mt-1 text-sm text-fg-2">Approving lets the team publish this exact version. If something should change, say what, and they will send a new version.</p>
                <DecisionButtons onApprove={() => withName(() => setDialog('approve'))} onChanges={() => withName(() => setDialog('changes'))} stacked />
              </div>
            )}
          </section>

          <div className="min-w-0 space-y-5">
            <section aria-labelledby="rv-comments" className="rounded-card border border-line bg-surface">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-3">
                <h2 id="rv-comments" className="font-medium">Comments <span className="font-mono text-sm text-fg-3">{v.comments.length}</span></h2>
                <span className="text-sm text-fg-3">Pinned to moments in the video</span>
              </div>
              {canComment && (
                <div className="border-b border-line px-4 py-4">
                  {name ? (
                    <>
                      <CommentComposer
                        atMs={player.t}
                        label="Your comment"
                        action="Comment"
                        onFocus={player.pause}
                        onSubmit={async (body) => addComment(await postReviewComment(token, { atMs: player.t, body, authorName: name }))}
                      />
                      <p className="mt-2 text-xs text-fg-3">
                        Commenting as <b className="font-medium text-fg-2">{name}</b> ·{' '}
                        <button type="button" className="underline underline-offset-2 hover:text-fg" onClick={() => setNameAsk(() => () => {})}>Change name</button>
                      </p>
                    </>
                  ) : <NameForm onSave={(n) => { saveReviewerName(n); setName(n); }} />}
                </div>
              )}
              <div className="px-4">
                <CommentThread
                  comments={v.comments}
                  viewer="client"
                  activeId={active}
                  empty={canComment ? 'No comments yet. Pause the video at a moment and write what should change.' : 'No comments on this version.'}
                  onSeek={(ms, id) => { player.seek(ms); setActive(id); }}
                  onReply={canComment ? async (parent, body) => {
                    if (!name.trim()) { setNameAsk(() => () => {}); throw new Error('Tell the team your name first.'); }
                    addComment(await postReviewComment(token, { atMs: parent.atMs, body, parentId: parent.id, authorName: name }));
                  } : undefined}
                />
              </div>
            </section>

            <Captions captions={v.captions} player={player} />
            <Plan v={v} />
            <History v={v} />
            <Compare token={token} v={v} />
            <p className="text-center text-xs text-fg-3">
              <Icon name="lock" className="mr-1 inline h-3 w-3 align-[-2px]" />
              Private link for this version only · works until {fmtWhen(v.expiresAt)} · shared by {v.workspaceName}
              <span className="mt-1 block"><a href="/privacy" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-fg">Privacy</a> · <a href="/terms" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-fg">Terms</a></span>
            </p>
          </div>
        </div>
      </main>

      {/* Sticky decision bar on phones and tablets. */}
      {canDecide && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 pb-[max(12px,env(safe-area-inset-bottom))] pl-[max(16px,env(safe-area-inset-left))] pr-[max(16px,env(safe-area-inset-right))] pt-3 backdrop-blur-md lg:hidden" role="region" aria-label="Decision">
          <DecisionButtons onApprove={() => withName(() => setDialog('approve'))} onChanges={() => withName(() => setDialog('changes'))} />
        </div>
      )}

      <NameDialog
        open={!!nameAsk}
        initial={name}
        onClose={() => setNameAsk(null)}
        onSave={(n) => { saveReviewerName(n); setName(n); const next = nameAsk; setNameAsk(null); next?.(); }}
      />
      <ApproveDialog open={dialog === 'approve'} onClose={() => setDialog(null)} token={token} v={v} name={name} onDone={(n) => onDecided(n, 'approved')} onStale={setView} />
      <ChangesDialog open={dialog === 'changes'} onClose={() => setDialog(null)} token={token} v={v} name={name} atMs={player.t} onDone={(n) => onDecided(n, 'changes')} onStale={setView} />
    </div>
  );
}

function DecisionButtons({ onApprove, onChanges, stacked }: { onApprove: () => void; onChanges: () => void; stacked?: boolean }) {
  return (
    <div className={cx('mx-auto grid max-w-[560px] gap-2', stacked ? 'mt-3 grid-cols-1' : 'grid-cols-2')}>
      <Button variant="secondary" className="!h-11 whitespace-nowrap !px-2 !text-[13px] sm:!text-base" onClick={onChanges}>
        <Icon name="pen" className="hidden h-4 w-4 min-[400px]:block" />Request changes
      </Button>
      <Button variant="ok" className="!h-11 whitespace-nowrap !px-2 !text-[13px] sm:!text-base" onClick={onApprove}>
        <Icon name="check" className="hidden h-4 w-4 min-[400px]:block" />Approve this version
      </Button>
    </div>
  );
}

function StateNote({ tone, icon, title, children }: { tone: 'ok' | 'info' | 'neutral'; icon: 'check' | 'pen' | 'history'; title: string; children: React.ReactNode }) {
  const t = { ok: 'border-ok/30 bg-ok-soft text-ok', info: 'border-info/30 bg-info-soft text-info', neutral: 'border-line-2 bg-surface-2 text-fg-2' }[tone];
  return (
    <div role="status" className={cx('flex gap-3 rounded-card border px-4 py-3', t)}>
      <Icon name={icon} className="mt-0.5 h-5 w-5 shrink-0" />
      <div className="min-w-0 text-base text-fg-2">
        <p className="font-medium text-fg">{title}</p>
        <div className="mt-0.5">{children}</div>
      </div>
    </div>
  );
}

// ───────────────────────── name ─────────────────────────

function NameForm({ onSave }: { onSave: (n: string) => void }) {
  const [n, setN] = useState('');
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (n.trim()) onSave(n.trim()); }}>
      <p className="text-sm text-fg-2">Before you comment, tell the team who you are.</p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <Field label="Your name" hint="Shown next to your comments. Remembered on this device.">
            <Input value={n} maxLength={80} autoComplete="name" onChange={(e) => setN(e.target.value)} placeholder="e.g. Meera Nair" />
          </Field>
        </div>
        <Button type="submit" disabled={!n.trim()} className="sm:mb-6">Continue</Button>
      </div>
    </form>
  );
}

function NameDialog({ open, initial, onClose, onSave }: { open: boolean; initial: string; onClose: () => void; onSave: (n: string) => void }) {
  const [n, setN] = useState(initial);
  useEffect(() => { if (open) setN(initial); }, [open, initial]);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="What is your name?"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" form="rv-name" disabled={!n.trim()}>Continue</Button></>}
    >
      <form id="rv-name" onSubmit={(e) => { e.preventDefault(); if (n.trim()) onSave(n.trim()); }}>
        <Field label="Your name" hint="The team sees it next to your comments and your decision. Remembered on this device.">
          <Input value={n} maxLength={80} autoComplete="name" onChange={(e) => setN(e.target.value)} placeholder="e.g. Meera Nair" />
        </Field>
      </form>
    </Dialog>
  );
}

// ───────────────────────── decisions ─────────────────────────

/** A decision error: an already decided / replaced version refreshes the page instead of failing quietly. */
function useDecisionError(token: string, onStale: (v: ReviewPortalView) => void) {
  const [error, setError] = useState('');
  const handle = async (e: unknown) => {
    if (e instanceof ApiError && e.code === 'INVALID_TRANSITION') {
      setError('This version was already decided or replaced. The page now shows where it stands.');
      try { onStale(await getPortal(token)); } catch { /* the banner says enough */ }
    } else if (e instanceof ApiError && e.status === 429) setError('Too many requests. Wait a minute, then try again.');
    else if (e instanceof ApiError && e.status === 401) setError('This review link is no longer valid. Ask the team for a new link.');
    else setError(e instanceof Error ? e.message : 'Something went wrong. Try again.');
  };
  return { error, setError, handle };
}

function ApproveDialog({ open, onClose, token, v, name, onDone, onStale }: {
  open: boolean; onClose: () => void; token: string; v: ReviewPortalView; name: string; onDone: (v: ReviewPortalView) => void; onStale: (v: ReviewPortalView) => void;
}) {
  const [busy, setBusy] = useState(false);
  const { error, setError, handle } = useDecisionError(token, onStale);
  useEffect(() => { if (open) setError(''); }, [open, setError]);
  const go = async () => {
    setBusy(true); setError('');
    try { onDone(await postDecision(token, { decision: 'approve', authorName: name })); } catch (e) { await handle(e); } finally { setBusy(false); }
  };
  const plan = v.platforms.length ? v.platforms.map((p) => PLATFORM_LABEL[p] ?? p).join(', ') : null;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Approve version ${v.version}?`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="ok" disabled={busy || !!error && error.startsWith('This version')} onClick={go}><Icon name="check" className="h-4 w-4" />{busy ? 'Approving…' : 'Approve'}</Button></>}
    >
      <div className="space-y-3 text-base text-fg-2">
        <p>You approve <b className="font-medium text-fg">this exact version</b> of “{v.projectTitle}”, as {name || 'you'}. The team can then schedule and publish it{plan ? ` on ${plan}` : ''}{v.publishAt ? `, planned for ${fmtWhen(v.publishAt)}` : ''}.</p>
        <p className="text-sm">If anything should change, cancel and choose <b className="font-medium text-fg">Request changes</b> instead.</p>
        {error && <p role="alert" className="rounded-ctl bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>}
      </div>
    </Dialog>
  );
}

function ChangesDialog({ open, onClose, token, v, name, atMs, onDone, onStale }: {
  open: boolean; onClose: () => void; token: string; v: ReviewPortalView; name: string; atMs: number; onDone: (v: ReviewPortalView) => void; onStale: (v: ReviewPortalView) => void;
}) {
  const [text, setText] = useState('');
  const [pin, setPin] = useState(true);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const { error, setError, handle } = useDecisionError(token, onStale);
  const pinAt = useRef(atMs);
  useEffect(() => { if (open) { setError(''); setTouched(false); setPin(atMs > 0); pinAt.current = atMs; } /* the moment the dialog opened */ }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const tooShort = text.trim().length < 3;
  const go = async () => {
    setTouched(true);
    if (tooShort || busy) return;
    setBusy(true); setError('');
    try {
      onDone(await postDecision(token, { decision: 'request_changes', comment: text.trim(), authorName: name, ...(pin ? { atMs: pinAt.current } : {}) }));
      setText('');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'VALIDATION_FAILED') setError(e.fieldErrors().comment ?? e.message);
      else await handle(e);
    } finally { setBusy(false); }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Request changes"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" form="rv-changes" disabled={busy}>{busy ? 'Sending…' : 'Send change request'}</Button></>}
    >
      <form id="rv-changes" className="space-y-3" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <Field label="What should change?" error={touched && tooShort ? 'Say what should change (at least a few words).' : undefined} hint="The team sees this with your name. Add more comments at exact moments any time.">
          <Textarea rows={4} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} aria-invalid={(touched && tooShort) || undefined} placeholder="e.g. Use “café owners” in the hook, and show the price in scene 3." />
        </Field>
        {pinAt.current > 0 && (
          <label className="flex items-center gap-2 text-sm text-fg-2">
            <input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} className="h-4 w-4 accent-[var(--accent)]" />
            Pin it to <span className="font-mono text-fg">{fmtClock(pinAt.current)}</span> in the video
          </label>
        )}
        {error && <p role="alert" className="rounded-ctl bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>}
      </form>
    </Dialog>
  );
}

// ───────────────────────── side sections ─────────────────────────

function Plan({ v }: { v: ReviewPortalView }) {
  return (
    <section aria-labelledby="rv-plan" className="rounded-card border border-line bg-surface px-4 py-3">
      <h2 id="rv-plan" className="font-medium">Publishing plan</h2>
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-fg-3">Platforms</dt>
        <dd className="flex flex-wrap gap-1.5">
          {v.platforms.length ? v.platforms.map((p) => <span key={p} className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-medium text-fg-2">{PLATFORM_LABEL[p] ?? p}</span>) : <span className="text-fg-2">Not chosen yet</span>}
        </dd>
        <dt className="text-fg-3">Schedule</dt>
        <dd className="text-fg">{v.publishAt ? fmtWhen(v.publishAt) : <span className="text-fg-2">Not scheduled yet</span>}</dd>
      </dl>
      <p className="mt-2 text-xs text-fg-3">Nothing is published until you approve this version.</p>
    </section>
  );
}

function History({ v }: { v: ReviewPortalView }) {
  const rows = [...v.history].sort((a, b) => b.version - a.version);
  if (!rows.length) return null;
  return (
    <section aria-labelledby="rv-history" className="rounded-card border border-line bg-surface px-4 py-3">
      <h2 id="rv-history" className="font-medium">Version history</h2>
      <ol className="mt-3" aria-label="Versions">
        {rows.map((h, i) => (
          <li key={h.version} className="relative grid grid-cols-[14px_minmax(0,1fr)] gap-3 pb-3 last:pb-0">
            {i < rows.length - 1 && <span className="absolute bottom-0 left-[6px] top-[18px] w-0.5 bg-line" aria-hidden />}
            <span
              aria-hidden
              className={cx('mt-[3px] h-3.5 w-3.5 rounded-full border-2', h.current ? 'border-accent bg-accent' : h.status === 'approved' ? 'border-ok bg-ok' : h.status === 'changes_requested' ? 'border-info' : 'border-line-2 bg-surface')}
            />
            <div className="min-w-0 text-sm">
              <p><b className="font-semibold">Version {h.version}</b>{h.current && <span className="text-accent"> · this link</span>}{h.status && <span className="text-fg-2"> · {APPROVAL_LABEL[h.status]}</span>}</p>
              <p className="text-xs text-fg-3"><time dateTime={h.createdAt} title={fmtWhen(h.createdAt)}>{fmtAgo(h.createdAt)}</time></p>
            </div>
          </li>
        ))}
      </ol>
      {rows.length > 1 && <p className="mt-2 text-xs text-fg-3">This link decides on version {v.version}. Earlier versions you reviewed can be compared below.</p>}
    </section>
  );
}

/**
 * docs/35 G12: "Compare with v1". Plays an earlier reviewed version next to this one (read-only) with the notes made on
 * it, so the client can check that what they asked for changed.
 */
function Compare({ token, v }: { token: string; v: ReviewPortalView }) {
  const earlier = v.history.filter((h) => h.viewable).map((h) => h.version).sort((a, b) => b - a);
  const [pick, setPick] = useState<number | null>(null);
  const q = useQuery({ queryKey: ['review', token, 'version', pick], queryFn: () => getPortalVersion(token, pick!), enabled: pick !== null, staleTime: 5 * 60_000, retry: false });
  if (!earlier.length) return null;
  const o = q.data;
  return (
    <section aria-labelledby="rv-compare" className="rounded-card border border-line bg-surface px-4 py-3" data-testid="review-compare">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="rv-compare" className="font-medium">Compare versions</h2>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Compare with">
          {earlier.map((n) => (
            <Button key={n} className="h-8 px-2.5 text-sm" variant={pick === n ? 'primary' : 'secondary'} aria-pressed={pick === n} data-testid={`compare-v${n}`} onClick={() => setPick(pick === n ? null : n)}>
              Compare with v{n}
            </Button>
          ))}
        </div>
      </div>
      {pick !== null && (
        <div className="mt-3">
          {q.isLoading ? <p className="text-sm text-fg-3">Loading version {pick}…</p> : q.error || !o ? (
            <p className="text-sm text-bad">Version {pick} could not be loaded.</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {[{ label: `Version ${o.version} (earlier)`, src: o.videoUrl, poster: o.posterUrl }, { label: `Version ${v.version} (this link)`, src: v.videoUrl, poster: v.posterUrl }].map((x) => (
                <figure key={x.label} className="min-w-0">
                  <video src={x.src} poster={x.poster ?? undefined} controls playsInline preload="metadata" className="aspect-[9/16] max-h-[420px] w-full rounded-ctl bg-black object-contain" aria-label={x.label} />
                  <figcaption className="mt-1 text-center text-xs text-fg-3">{x.label}</figcaption>
                </figure>
              ))}
              <div className="sm:col-span-2">
                <h3 className="text-sm font-medium">Notes on version {o.version}</h3>
                {o.comments.filter((c) => !c.parentId).length ? (
                  <ul className="mt-1.5 space-y-1.5 text-sm">
                    {o.comments.filter((c) => !c.parentId).map((c) => (
                      <li key={c.id} className="flex gap-2">
                        <span className="shrink-0 font-mono text-xs text-fg-3">{fmtClock(c.atMs)}</span>
                        <span className="min-w-0"><b className="font-medium">{c.authorName}</b> <span className="text-fg-2">{c.body}</span>{c.resolvedAt && <span className="text-xs text-ok"> · resolved</span>}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="mt-1 text-sm text-fg-3">No notes were left on it.</p>}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// ───────────────────────── full-page states ─────────────────────────

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="grid min-h-screen place-items-center bg-bg px-4 py-10">{children}</div>;
}

function InvalidLink() {
  useEffect(() => { document.title = 'Review link no longer valid'; }, []);
  return (
    <Shell>
      <main className="w-full max-w-[420px] rounded-card border border-line bg-surface px-6 py-8 text-center">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-surface-2 text-fg-2"><Icon name="lock" className="h-6 w-6" /></span>
        <h1 className="mt-4 text-[20px] font-semibold leading-7 tracking-tight">This review link is no longer valid</h1>
        <p className="mt-2 text-base text-fg-2">It may have expired, been switched off, or been replaced by a link for a newer version.</p>
        <p className="mt-2 text-base text-fg-2">Ask the team that sent it for a new link.</p>
      </main>
    </Shell>
  );
}

function ErrorPage({ icon, title, body, onRetry, busy }: { icon: 'clock' | 'alert'; title: string; body: string; onRetry: () => void; busy: boolean }) {
  return (
    <Shell>
      <main className="w-full max-w-[420px] rounded-card border border-line bg-surface px-6 py-8 text-center">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-warn-soft text-warn"><Icon name={icon} className="h-6 w-6" /></span>
        <h1 className="mt-4 text-[20px] font-semibold leading-7 tracking-tight">{title}</h1>
        <p className="mt-2 text-base text-fg-2" role="alert">{body}</p>
        <Button className="mt-5" onClick={onRetry} disabled={busy}><Icon name="retry" className="h-4 w-4" />{busy ? 'Trying…' : 'Try again'}</Button>
      </main>
    </Shell>
  );
}

function PortalSkeleton() {
  return (
    <div className="min-h-screen bg-bg" aria-busy="true">
      <div className="h-[61px] border-b border-line bg-surface" />
      <div className="mx-auto max-w-[1120px] px-4 pt-5">
        <p role="status" className="sr-only">Loading the review…</p>
        <div className="h-4 w-40 animate-pulse rounded bg-surface-3" />
        <div className="mt-2 h-7 w-72 max-w-full animate-pulse rounded bg-surface-3" />
        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
          <div className="mx-auto aspect-[9/16] w-full max-w-[min(100%,calc(70vh*9/16))] animate-pulse rounded-[14px] bg-surface-3" />
          <div className="space-y-4">
            <div className="h-40 animate-pulse rounded-card bg-surface-2" />
            <div className="h-24 animate-pulse rounded-card bg-surface-2" />
          </div>
        </div>
      </div>
    </div>
  );
}
