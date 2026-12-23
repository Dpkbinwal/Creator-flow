'use client';
// Client approval on the team side (Phase 6: FR-APR-01, 04..06): the "Send for review" dialog (the link is shown
// once, Copy link is the main action), the version's review links with Revoke, the decision summary, and the cards
// the run page shows while it waits for the client or after the client asked for changes.
import { confirmDialog } from './confirm';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { REVIEW_TTL_DAYS_DEFAULT } from '@cf/shared';
import { api, ApiError, type ApprovalView, type Client, type Project, type ReviewLinkView, type Run, type RunStep, type SendForReviewResult } from '../lib/api';
import { activeLinks, lastSent, lastViewed, useApproval, useApprovals, useRevokeLink, useSendForReview } from '../lib/approvals';
import { regenerateState, useRunVideo } from '../lib/content';
import { videoRoot } from '../lib/video-scope';
import { useWithdrawVideo } from '../lib/videos';
import { Dialog } from './dialog';
import { Icon } from './icons';
import { ApprovalBadge, cx, fmtAgo, fmtClock, fmtWhen } from './review-ui';
import { Badge, Button, Card, ErrorBanner, Field, Input, Select, Textarea } from './ui';

const LIFETIMES = [1, 3, 7, 14, 30, 60];
const pad = (n: number) => String(n).padStart(2, '0');
/** ISO → the value a datetime-local input wants (local time, minutes). */
const toLocalInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

export const linkCls = (variant: 'primary' | 'secondary' | 'ghost' = 'secondary', size: 'sm' | 'md' = 'md') => cx(
  'inline-flex items-center justify-center gap-2 rounded-ctl font-medium transition-colors',
  size === 'sm' ? 'h-8 px-2.5 text-sm' : 'h-9 px-3.5 text-base',
  variant === 'primary' && 'bg-ink text-ink-fg hover:opacity-90',
  variant === 'secondary' && 'border border-line-2 bg-surface text-fg hover:bg-surface-2',
  variant === 'ghost' && 'text-fg-2 hover:bg-surface-2 hover:text-fg',
);

// ───────────────────────── send for review ─────────────────────────

/** Copies text; falls back to selecting an input when the Clipboard API is not available (http, old browsers). */
async function copyText(text: string, fallback?: HTMLInputElement | null) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (!fallback) return false;
    fallback.focus();
    fallback.select();
    try { return document.execCommand('copy'); } catch { return false; }
  }
}

/**
 * FR-APR-01: create a review link for one exact version, with an optional due date, message, client email and link
 * lifetime. On success the full URL is shown once with a Copy link button; email delivery is not wired yet, so the
 * server's note says so and copying is the main action.
 */
export function SendForReviewDialog({ open, onClose, versionId, version, title, defaults, onSent, projectId }: {
  open: boolean; onClose: () => void; versionId: string; version: number; title?: string;
  /** docs/35 G19: prefill the client's contact email from the project's client. */
  projectId?: string;
  defaults?: Partial<Pick<ApprovalView, 'dueAt' | 'message' | 'clientEmail'>>; onSent?: (r: SendForReviewResult) => void;
}) {
  const send = useSendForReview();
  const [due, setDue] = useState('');
  const [message, setMessage] = useState('');
  const [email, setEmail] = useState('');
  const [days, setDays] = useState(String(REVIEW_TTL_DAYS_DEFAULT));
  const [touched, setTouched] = useState(false);
  const [result, setResult] = useState<SendForReviewResult | null>(null);
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');
  const urlBox = useRef<HTMLInputElement>(null);
  const copyBtn = useRef<HTMLButtonElement>(null);
  const [emailEdited, setEmailEdited] = useState(false);
  // docs/35 G19: the client's contact email is the default recipient (the server emails the link to it).
  const project = useQuery({ queryKey: ['project', projectId], enabled: open && !!projectId, queryFn: () => api<Project>(`/projects/${projectId}`) });
  const clientId = project.data?.data.clientId;
  const client = useQuery({ queryKey: ['client', clientId], enabled: open && !!clientId, queryFn: () => api<Client>(`/clients/${clientId}`) });
  const contactEmail = client.data?.data.contactEmail ?? '';
  useEffect(() => {
    if (open && !emailEdited && !defaults?.clientEmail && contactEmail) setEmail(contactEmail);
  }, [open, emailEdited, defaults?.clientEmail, contactEmail]);

  // A fresh form every time the dialog opens, prefilled from the approval when there is one.
  useEffect(() => {
    if (!open) return;
    setDue(defaults?.dueAt ? toLocalInput(new Date(defaults.dueAt)) : '');
    setMessage(defaults?.message ?? '');
    setEmail(defaults?.clientEmail ?? '');
    setEmailEdited(false);
    setDays(String(REVIEW_TTL_DAYS_DEFAULT));
    setTouched(false);
    setResult(null);
    setCopied('idle');
    send.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => { if (result) copyBtn.current?.focus(); }, [result]);

  const dueDate = due ? new Date(due) : null;
  const dueError = dueDate && !Number.isNaN(dueDate.getTime()) && dueDate.getTime() < Date.now() ? 'Pick a time in the future.' : undefined;
  const emailError = email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? 'Enter a valid email address, or leave it empty.' : undefined;
  const server = send.error instanceof ApiError ? send.error.fieldErrors() : {};
  const conflict = send.error instanceof ApiError && send.error.code === 'INVALID_TRANSITION';

  const submit = () => {
    setTouched(true);
    if (dueError || emailError || send.isPending) return;
    send.mutate(
      {
        versionId,
        body: {
          ...(dueDate ? { dueAt: dueDate.toISOString() } : {}),
          ...(message.trim() ? { message: message.trim() } : {}),
          ...(email.trim() ? { clientEmail: email.trim() } : {}),
          expiresInDays: Number(days),
        },
      },
      { onSuccess: (r) => { setResult(r); onSent?.(r); } },
    );
  };
  const copy = async () => setCopied((await copyText(result!.link.url, urlBox.current)) ? 'ok' : 'fail');

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={result ? 'Review link ready' : `Send v${version} for review`}
      footer={result ? (
        <Button variant="secondary" onClick={onClose}>Done</Button>
      ) : (
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="send-review-form" disabled={send.isPending}>{send.isPending ? 'Creating link…' : 'Create review link'}</Button>
        </>
      )}
    >
      {result ? (
        <div className="space-y-4">
          <p role="status" className="flex gap-2 text-base text-fg-2">
            <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-ok" />
            <span>Link created for <b className="font-medium text-fg">v{result.approval.version}</b>{title ? ` of “${title}”` : ''}. {result.emailed ? 'It was emailed to the client; you can also copy it here (it is shown only now).' : 'It is shown only now, so copy it and send it to the client.'}</span>
          </p>
          <div>
            <label htmlFor="review-url" className="mb-1.5 block text-sm font-medium text-fg-2">Review link</label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input id="review-url" ref={urlBox} readOnly value={result.link.url} data-testid="review-url" onFocus={(e) => e.currentTarget.select()} className="font-mono text-sm" />
              <Button ref={copyBtn} onClick={copy} className="shrink-0"><Icon name={copied === 'ok' ? 'check' : 'copy'} className="h-4 w-4" />{copied === 'ok' ? 'Copied' : 'Copy link'}</Button>
            </div>
            <p className="mt-1.5 min-h-5 text-sm" aria-live="polite">
              {copied === 'ok' ? <span className="text-ok">Copied to the clipboard.</span>
                : copied === 'fail' ? <span className="text-warn">Copy is blocked here. The link is selected: press Ctrl C (⌘C on Mac).</span>
                : <span className="text-fg-3">Works until {fmtWhen(result.link.expiresAt)}. Anyone with the link can review this one version; no login needed.</span>}
            </p>
          </div>
          <div data-testid="email-note" className={cx('flex gap-2.5 rounded-card border px-3.5 py-2.5 text-sm', result.emailed ? 'border-ok/30 bg-ok-soft' : 'border-info/30 bg-info-soft')}>
            <Icon name="mail" className={cx('mt-0.5 h-4 w-4 shrink-0', result.emailed ? 'text-ok' : 'text-info')} />
            <span className="text-fg-2">{result.emailNote}</span>
          </div>
          <a href={result.link.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1.5 text-sm text-fg-2 underline-offset-2 hover:text-fg hover:underline">
            <Icon name="external" className="h-3.5 w-3.5" />Open the review page as the client sees it
          </a>
        </div>
      ) : (
        <form id="send-review-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <p className="text-sm text-fg-2">
            The client gets a private page with the video, comments pinned to timestamps and <b className="font-medium text-fg">Approve</b> / <b className="font-medium text-fg">Request changes</b>.
            The approval is bound to this exact render (v{version}); a later render needs a new approval.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Due by (optional)" error={(touched && dueError) || server.dueAt}>
              <Input type="datetime-local" value={due} min={toLocalInput(new Date())} onChange={(e) => setDue(e.target.value)} aria-invalid={(touched && !!dueError) || undefined} />
            </Field>
            <Field label="Link works for" hint="After that the link stops working.">
              <Select value={days} onChange={(e) => setDays(e.target.value)}>
                {LIFETIMES.map((d) => <option key={d} value={d}>{d === 1 ? '1 day' : `${d} days`}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Message to the client (optional)" error={server.message} hint="Shown at the top of the review page.">
            <Textarea rows={3} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. Here is the first cut. Please check the prices in scene 3." />
          </Field>
          <Field label="Client email (optional)" error={(touched && emailError) || server.clientEmail} hint={email.trim() ? 'We email the review link (and reminders before the due date) to this address.' : 'Leave empty to copy and send the link yourself.'}>
            <Input type="email" autoComplete="off" value={email} onChange={(e) => { setEmail(e.target.value); setEmailEdited(true); }} aria-invalid={(touched && !!emailError) || undefined} data-testid="review-client-email" />
          </Field>
          {conflict ? (
            <div role="alert" className="rounded-ctl border border-line bg-warn-soft px-3 py-2 text-base text-fg-2">
              <b className="font-medium text-fg">A newer render replaced v{version}.</b> Send the newest version for review instead.
            </div>
          ) : <ErrorBanner error={send.error} />}
        </form>
      )}
    </Dialog>
  );
}

/** A button that opens the Send for review dialog. */
export function SendForReviewButton({ versionId, version, title, approval, label, variant = 'primary', className, onSent, projectId }: {
  versionId: string; version: number; title?: string; approval?: ApprovalView | null; label?: string; variant?: 'primary' | 'secondary' | 'ghost'; projectId?: string;
  className?: string; onSent?: (r: SendForReviewResult) => void;
}) {
  const [open, setOpen] = useState(false);
  const again = !!approval && approval.links.length > 0;
  return (
    <>
      <Button variant={variant} className={className} onClick={() => setOpen(true)}>
        <Icon name={again ? 'link' : 'share'} className="h-4 w-4" />{label ?? (again ? 'Send a new link' : 'Send for review')}
      </Button>
      <SendForReviewDialog open={open} onClose={() => setOpen(false)} versionId={versionId} version={version} title={title} defaults={approval ?? undefined} onSent={onSent} projectId={projectId ?? approval?.projectId} />
    </>
  );
}

// ───────────────────────── links ─────────────────────────

const LINK_TONE = { active: 'ok', expired: 'neutral', revoked: 'bad' } as const;
const LINK_LABEL = { active: 'Active', expired: 'Expired', revoked: 'Revoked' } as const;

/** The version's review links. A link's URL is only shown when it is created, so here they can only be revoked. */
export function ReviewLinks({ links }: { links: ReviewLinkView[] }) {
  const revoke = useRevokeLink();
  const sorted = [...links].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!links.length) return <p className="text-sm text-fg-3">No link yet. Send this version for review to create one.</p>;
  return (
    <div className="space-y-2">
      <ul aria-label="Review links" className="divide-y divide-line rounded-ctl border border-line">
        {sorted.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
            <Badge tone={LINK_TONE[l.status]}>{LINK_LABEL[l.status]}</Badge>
            <span className="min-w-0 flex-1 text-sm">
              <span className="block text-fg-2">Created {fmtWhen(l.createdAt)}{l.createdByName ? ` by ${l.createdByName}` : ''}</span>
              <span className="block text-xs text-fg-3">
                {l.status === 'revoked' && l.revokedAt ? `Revoked ${fmtAgo(l.revokedAt)}` : l.status === 'expired' ? `Expired ${fmtWhen(l.expiresAt)}` : `Expires ${fmtWhen(l.expiresAt)}`}
                {' · '}{l.lastUsedAt ? <>Last opened <time dateTime={l.lastUsedAt} title={fmtWhen(l.lastUsedAt)}>{fmtAgo(l.lastUsedAt)}</time></> : 'Not opened yet'}
              </span>
            </span>
            {l.status === 'active' && (
              <Button
                variant="danger"
                className="!h-8 !px-2.5 !text-sm"
                disabled={revoke.isPending && revoke.variables === l.id}
                aria-label={`Revoke the link created ${fmtWhen(l.createdAt)}`}
                onClick={async () => { if (await confirmDialog({ title: 'Revoke this link?', body: 'The client can no longer open it. You can send a new link at any time.', confirmLabel: 'Revoke link', tone: 'danger', icon: 'link' })) revoke.mutate(l.id); }}
              >
                {revoke.isPending && revoke.variables === l.id ? 'Revoking…' : 'Revoke'}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-fg-3"><Icon name="lock" className="mr-1 inline h-3 w-3 align-[-2px]" />Links are shown once, when they are created. To share again, send a new link.</p>
      <ErrorBanner error={revoke.error} />
    </div>
  );
}

// ───────────────────────── decision summary ─────────────────────────

/** What the client decided (or that we are still waiting), as one note. */
export function DecisionNote({ a, onSeek }: { a: ApprovalView; onSeek?: (ms: number) => void }) {
  const decision = a.comments?.find((c) => c.isDecision);
  if (a.status === 'approved') {
    return (
      <div role="note" aria-label="Decision" className="flex gap-2.5 rounded-card border border-ok/30 bg-ok-soft px-4 py-3 text-base">
        <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-ok" />
        <p className="min-w-0 text-fg-2"><b className="font-medium text-fg">Approved{a.decidedByName ? ` by ${a.decidedByName}` : ''}</b>{a.decidedAt ? ` · ${fmtWhen(a.decidedAt)}` : ''}. This exact version (v{a.version}) can be scheduled and published.</p>
      </div>
    );
  }
  if (a.status === 'changes_requested') {
    return (
      <div role="note" aria-label="Decision" className="flex gap-2.5 rounded-card border border-info/30 bg-info-soft px-4 py-3 text-base">
        <Icon name="pen" className="mt-0.5 h-4 w-4 shrink-0 text-info" />
        <div className="min-w-0 text-fg-2">
          <p><b className="font-medium text-fg">Changes requested{a.decidedByName ? ` by ${a.decidedByName}` : ''}</b>{a.decidedAt ? ` · ${fmtWhen(a.decidedAt)}` : ''}
            {decision && decision.atMs > 0 && <> · at {onSeek ? <button type="button" className="font-mono text-accent underline-offset-2 hover:underline" onClick={() => onSeek(decision.atMs)}>{fmtClock(decision.atMs)}</button> : <span className="font-mono">{fmtClock(decision.atMs)}</span>}</>}
          </p>
          {a.decisionComment && <p className="mt-1 whitespace-pre-wrap break-words text-fg">“{a.decisionComment}”</p>}
          <p className="mt-1 text-sm">Regenerate the affected scenes or re-render: the new version gets its own approval to send.</p>
        </div>
      </div>
    );
  }
  if (a.status === 'void') {
    return (
      <div role="note" aria-label="Decision" className="flex gap-2.5 rounded-card border border-line bg-surface-2 px-4 py-3 text-base">
        <Icon name="history" className="mt-0.5 h-4 w-4 shrink-0 text-fg-2" />
        {a.newerVersion ? (
          <p className="min-w-0 text-fg-2"><b className="font-medium text-fg">Replaced by v{a.newerVersion}.</b> A newer render exists, so this approval no longer counts and its links show the client a “replaced” page.</p>
        ) : (
          <p className="min-w-0 text-fg-2"><b className="font-medium text-fg">Withdrawn.</b> The team took this video out of review, so its review links no longer open.</p>
        )}
      </div>
    );
  }
  const viewed = lastViewed(a);
  const sent = lastSent(a);
  return (
    <div role="note" aria-label="Decision" className="flex gap-2.5 rounded-card border border-warn/40 bg-warn-soft px-4 py-3 text-base">
      <Icon name="clock" className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
      <p className="min-w-0 text-fg-2">
        <b className="font-medium text-fg">{sent ? 'Waiting for the client.' : 'Not sent yet.'}</b>{' '}
        {sent ? <>Sent {fmtAgo(sent)}{viewed ? `, last opened ${fmtAgo(viewed)}` : ', not opened yet'}.</> : 'Create a review link and send it to the client.'}
        {a.dueAt && <> Due <span className={cx(a.overdue && 'font-medium text-bad')}>{fmtWhen(a.dueAt)}{a.overdue ? ' (overdue)' : ''}</span>.</>}
      </p>
    </div>
  );
}

/** Drop a video the client is reviewing: stops its run, revokes the review links, cancels it (everything made stays). */
export function WithdrawVideoButton({ videoId, projectId, seq }: { videoId: string; projectId: string; seq?: number | null }) {
  const withdraw = useWithdrawVideo(videoId, projectId);
  const name = seq ? `video #${seq}` : 'this video';
  return (
    <>
      <Button variant="ghost" className="text-bad" disabled={withdraw.isPending || withdraw.isSuccess}
        onClick={async () => {
          if (await confirmDialog({ title: `Withdraw ${name} from review?`, body: 'The run stops, the client’s review link stops working, and the video is cancelled, so it will not be posted. Its script and renders stay in the project.', confirmLabel: 'Withdraw and cancel', cancelLabel: 'Keep it', tone: 'danger' })) withdraw.mutate();
        }}>
        {withdraw.isPending ? 'Withdrawing…' : withdraw.isSuccess ? 'Withdrawn' : 'Withdraw & cancel video'}
      </Button>
      <ErrorBanner error={withdraw.error} />
    </>
  );
}

// ───────────────────────── run page cards ─────────────────────────

/** The approval behind an approval step: from its output, else the newest one for the version on screen. */
function useStepApproval(step: RunStep, run: Run) {
  const out = (step.output ?? {}) as { approvalId?: string; mediaVersionId?: string };
  const video = useRunVideo(run);
  const versionId = out.mediaVersionId ?? video.data?.final?.id ?? null;
  // Older step outputs may lack the approval id: find it in the project's approvals by version.
  const list = useApprovals('all', run.projectId, { enabled: !out.approvalId });
  const fallback = list.data?.find((a) => a.mediaVersionId === versionId) ?? null;
  const detail = useApproval(out.approvalId ?? fallback?.id);
  const approval = detail.data ?? fallback;
  const version = approval?.version ?? video.data?.versions.find((v) => v.id === versionId)?.version ?? video.data?.final?.version ?? null;
  return { approval, versionId, version, loading: detail.isLoading || video.isLoading || (!out.approvalId && list.isLoading) };
}

/** Run gate `client_approval`: send the version for review, see where it stands; admins keep the internal approve. */
export function ClientApprovalGate({ step, run, isAdmin, busy, onInternalApprove, approveError }: {
  step: RunStep; run: Run; isAdmin: boolean; busy: boolean; onInternalApprove: () => void; approveError?: unknown;
}) {
  const { approval, versionId, version, loading } = useStepApproval(step, run);
  const sent = approval ? lastSent(approval) : null;
  const viewed = approval ? lastViewed(approval) : null;
  const live = approval ? activeLinks(approval).length : 0;
  return (
    <Card className="mb-6 border-warn/50 p-5" role="region" aria-label="Client approval">
      <div className="flex items-start gap-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-warn-soft text-warn"><Icon name="check" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">Waiting for client approval</p>
            {approval && <ApprovalBadge status={approval.status} newerVersion={approval.newerVersion} />}
          </div>
          <p className="mt-0.5 text-base text-fg-2">
            Nothing is published until the client approves this exact version{version ? ` (v${version})` : ''}.{' '}
            {loading ? 'Loading the approval…'
              : sent ? <>Sent {fmtAgo(sent)}{viewed ? `, opened ${fmtAgo(viewed)}` : ', not opened yet'}{live ? '' : ' · no active link'}.</>
              : 'Send it for review: you get a private link to copy to the client.'}
            {approval?.dueAt && <> Due <span className={cx(approval.overdue && 'font-medium text-bad')}>{fmtWhen(approval.dueAt)}{approval.overdue ? ' (overdue)' : ''}</span>.</>}
          </p>
          {approval && approval.openCommentCount > 0 && (
            <p className="mt-1 text-sm text-fg-2"><Icon name="message" className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />{approval.openCommentCount} open comment{approval.openCommentCount > 1 ? 's' : ''} from the client</p>
          )}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {versionId && version ? (
          <SendForReviewButton versionId={versionId} version={version} title={run.projectTitle} approval={approval} projectId={run.projectId} label={approval?.links.length ? 'Copy a new link' : 'Send for review'} />
        ) : !loading && <span className="text-sm text-fg-3">No final render found for this run.</span>}
        {approval && <Link href={`/approvals?id=${approval.id}`} className={linkCls('secondary')}>Open in Client Approval<Icon name="chevron" className="h-3.5 w-3.5" /></Link>}
        {isAdmin && (
          <Button variant="ghost" disabled={busy} onClick={onInternalApprove} title="Records an internal approval instead of the client's">
            Approve on the client's behalf (internal)
          </Button>
        )}
        {run.videoId && <WithdrawVideoButton videoId={run.videoId} projectId={run.projectId} seq={run.videoSeq} />}
      </div>
      <ErrorBanner error={approveError} />
    </Card>
  );
}

/** docs/35 G11: " on scenes 2 and 5" for comments that map to scenes. */
function sceneList(comments: { sceneNo?: number | null }[]) {
  const ns = [...new Set(comments.map((c) => c.sceneNo).filter((n): n is number => !!n))].sort((a, b) => a - b);
  if (!ns.length) return '';
  return ` (on scene${ns.length > 1 ? 's' : ''} ${ns.length > 1 ? `${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}` : ns[0]})`;
}

/** Run gate `changes_requested`: what the client asked for, and how to make the next version. */
export function ChangesRequestedGate({ step, run, busy, onRerender }: { step: RunStep; run: Run; busy: boolean; onRerender: () => void }) {
  const { approval, version, loading } = useStepApproval(step, run);
  const decision = approval?.comments?.find((c) => c.isDecision);
  const others = (approval?.comments ?? []).filter((c) => !c.isDecision && !c.parentId && !c.resolvedAt && c.authorKind === 'client');
  const regen = regenerateState(run, 'edit');
  return (
    <Card className="mb-6 border-info/50 p-5" role="region" aria-label="Changes requested">
      <div className="flex items-start gap-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-info-soft text-info"><Icon name="pen" /></span>
        <div className="min-w-0 flex-1">
          <p className="font-medium">The client asked for changes{version ? ` to v${version}` : ''}</p>
          <p className="mt-0.5 text-base text-fg-2">The run waits here. Nothing is published.</p>
        </div>
      </div>
      {loading ? <p className="mt-3 text-sm text-fg-3">Loading the request…</p> : approval && (
        <blockquote className="mt-3 rounded-ctl border border-line bg-surface-2 px-4 py-3">
          <p className="whitespace-pre-wrap break-words text-base text-fg">“{approval.decisionComment ?? decision?.body ?? 'No comment.'}”</p>
          <footer className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-3">
            <span>{approval.decidedByName ?? decision?.authorName ?? 'Client'}</span>
            {approval.decidedAt && <span>· <time dateTime={approval.decidedAt}>{fmtWhen(approval.decidedAt)}</time></span>}
            {decision && decision.atMs > 0 && <span>· at <span className="font-mono text-fg-2">{fmtClock(decision.atMs)}</span> in the video</span>}
          </footer>
          {others.length > 0 && <p className="mt-2 text-sm text-fg-2">Plus {others.length} other open comment{others.length > 1 ? 's' : ''} pinned to the video{sceneList(others)}.</p>}
        </blockquote>
      )}
      <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-fg-2">
        <li>Regenerate the affected scenes in the Video Studio (with guidance), or change the script or voice.</li>
        <li>Re-render. Every render is a new version with its own checksum.</li>
        <li>The run comes back to client approval with a new approval: send the new version for review.</li>
      </ol>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button disabled={busy || !regen.ok} title={regen.ok ? 'Render the final video again; it is checked again automatically' : regen.reason} onClick={onRerender}>
          <Icon name="film" className="h-4 w-4" />Re-render
        </Button>
        <Link href={`${videoRoot(run.projectId, run.videoId)}/video#scenes`} className={linkCls('secondary')}>Open Video Studio<Icon name="chevron" className="h-3.5 w-3.5" /></Link>
        {approval && <Link href={`/approvals?id=${approval.id}`} className={linkCls('ghost')}>See all comments</Link>}
      </div>
    </Card>
  );
}
