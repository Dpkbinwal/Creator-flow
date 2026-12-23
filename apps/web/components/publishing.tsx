'use client';
// Publishing building blocks (Phase 7: FR-PUB-01..09, FR-CAL-02; prototype VIEWS.social / pubPreview / postOpen):
// platform marks, account and post status chips, the Queued → Uploading → Processing → Published stage strip, a post row
// with its live status and actions, the phone-frame preview with each platform's caption truncation, the daily-limit
// meter, the post dialog (details, attempt history, reschedule / publish now / retry / cancel) and the run page's
// publish-step output.
import { confirmDialog } from './confirm';
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { ApiError, atLeast, PLATFORM_CAN_DELETE, PLATFORM_RULES, type AccountStatus, type PostStatus, type PostView, type SocialAccountView, type SocialPlatform, type Visibility } from '../lib/api';
import {
  canCancel, canPublishNow, canReschedule, canRetry, dayKey, fmtTimeTz, fmtTz, fromZoned, IN_FLIGHT, platformName, POST_LABEL, POST_TONE, postWhen,
  timeKey, useAttempts, usePost, usePostAction, usePostsById, zoneAbbr, zoneLabel,
} from '../lib/publishing';
import { useProject } from '../lib/content';
import { videoRoot } from '../lib/video-scope';
import { useMe } from '../lib/session';
import { Dialog } from './dialog';
import { PostAnalyticsBlock } from './post-analytics';
import { Icon } from './icons';
import { Badge, Button, ErrorBanner, Field, Input } from './ui';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ───────────────────────── marks and chips ─────────────────────────

const MARK: Record<SocialPlatform, [string, string]> = {
  youtube: ['YT', 'var(--s1)'], instagram: ['IG', 'var(--s2)'], facebook: ['FB', 'var(--s3)'], threads: ['TH', 'var(--s4)'],
};

/** The prototype's coloured platform square. Decorative: the platform's name is always written next to it. */
export function PlatformMark({ platform, size = 'md' }: { platform: SocialPlatform; size?: 'xs' | 'sm' | 'md' | 'lg' }) {
  const [short, bg] = MARK[platform] ?? ['?', 'var(--fg-3)'];
  const s = { xs: 'h-4 w-4 rounded-[4px] text-[8px]', sm: 'h-5 w-5 rounded-[5px] text-[9px]', md: 'h-6 w-6 rounded-[6px] text-[10px]', lg: 'h-9 w-9 rounded-[9px] text-[12px]' }[size];
  return <span aria-hidden className={cx('inline-grid shrink-0 place-items-center font-bold leading-none text-white', s)} style={{ background: `color-mix(in srgb, ${bg} 60%, #000)` }}>{short}</span>; // darkened: white text stays ≥ 4.5:1 on every platform colour
}

const ACCOUNT_LABEL: Record<AccountStatus, string> = { connected: 'Connected', expiring: 'Expiring', needs_reconnect: 'Needs reconnect', disconnected: 'Not connected' };
const ACCOUNT_TONE: Record<AccountStatus, 'ok' | 'warn' | 'bad' | 'neutral'> = { connected: 'ok', expiring: 'warn', needs_reconnect: 'bad', disconnected: 'neutral' };
const ACCOUNT_DOT: Record<AccountStatus, string> = { connected: 'bg-ok', expiring: 'bg-warn', needs_reconnect: 'bg-bad', disconnected: 'border-[1.5px] border-fg-3 bg-transparent' };

export function AccountStatusBadge({ status }: { status: AccountStatus | 'none' }) {
  const s: AccountStatus = status === 'none' ? 'disconnected' : status;
  return (
    <span data-testid="account-status" data-status={status === 'none' ? 'disconnected' : status} className="contents">
      <Badge tone={ACCOUNT_TONE[s]}><span aria-hidden className={cx('mr-1.5 inline-block h-1.5 w-1.5 rounded-full', ACCOUNT_DOT[s])} />{ACCOUNT_LABEL[s]}</Badge>
    </span>
  );
}

export const POST_DOT: Record<PostStatus, string> = {
  scheduled: 'bg-info', queued: 'border-[1.5px] border-accent bg-transparent', uploading: 'bg-accent', processing: 'bg-accent', published: 'bg-ok',
  failed: 'bg-bad', held: 'bg-warn', needs_decision: 'bg-warn', cancelled: 'border-[1.5px] border-fg-3 bg-transparent',
  removed: 'bg-fg-3',
};

export function PostDot({ status, className }: { status: PostStatus; className?: string }) {
  return (
    <span aria-hidden className={cx('relative inline-flex h-2 w-2 shrink-0', className)}>
      {(status === 'uploading' || status === 'processing') && <span className="absolute inset-0 animate-ping rounded-full bg-accent opacity-50 motion-reduce:hidden" />}
      <span className={cx('relative inline-block h-full w-full rounded-full', POST_DOT[status])} />
    </span>
  );
}

export function PostStatusBadge({ status }: { status: PostStatus }) {
  return (
    <span data-testid="post-status" data-status={status} className="contents">
      <Badge tone={POST_TONE[status]}><PostDot status={status} className="mr-1.5 !h-1.5 !w-1.5" />{POST_LABEL[status]}</Badge>
    </span>
  );
}

// ───────────────────────── stages ─────────────────────────

const STAGES = ['Queued', 'Uploading', 'Processing', 'Published'] as const;
const STAGE_OF: Partial<Record<PostStatus, number>> = { queued: 0, uploading: 1, processing: 2, published: 3 };

/** FR-PUB-05: Queued → Uploading → Processing → Published (only once the platform returned the live post id). */
export function PostStages({ post }: { post: PostView }) {
  const failedAt = post.status === 'failed' ? ({ initiated: 0, uploading: 1, processing: 2, published: 3, failed: 1 } as const)[post.attempt?.state ?? 'failed'] : null;
  const at = STAGE_OF[post.status] ?? failedAt;
  if (at === undefined || at === null) return null;
  return (
    <ol className="mt-2 grid grid-cols-4 gap-1" aria-label="Publishing stages">
      {STAGES.map((s, i) => {
        const done = i < at || (post.status === 'published' && i === at);
        const current = i === at && post.status !== 'published';
        const bad = current && post.status === 'failed';
        return (
          <li key={s} className="min-w-0" aria-current={current ? 'step' : undefined}>
            <span className={cx('block h-1 rounded-full', bad ? 'bg-bad' : done ? 'bg-ok' : current ? 'bg-accent motion-safe:animate-pulse' : 'bg-surface-3')} />
            <span className={cx('mt-1 block truncate text-[11px]', bad ? 'text-bad' : current ? 'font-medium text-fg' : done ? 'text-fg-2' : 'text-fg-3')}>
              {s}{bad ? ' ✕' : done ? ' ✓' : ''}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** One line saying where a post stands, in the client's timezone. */
export function postStatusLine(p: PostView): string {
  const tz = p.clientTimezone;
  const name = platformName(p.platform);
  switch (p.status) {
    case 'scheduled': return p.publishAt ? `Scheduled for ${fmtTz(p.publishAt, tz)}` : 'Scheduled';
    case 'queued': return p.publishAt && new Date(p.publishAt).getTime() > Date.now() ? `Queued for ${fmtTz(p.publishAt, tz)}` : 'Queued: waiting for a publishing worker';
    case 'uploading': return `Uploading the video to ${name}${p.attempt && p.attempt.attempts > 1 ? ` (attempt ${p.attempt.attempts})` : ''}`;
    case 'processing': return `${name} is processing the video`;
    case 'published': return `Published${p.publishedAt ? ` ${fmtTz(p.publishedAt, tz)}` : ''} · confirmed live by ${name}`;
    case 'failed': return p.error ?? 'Publishing failed.';
    case 'held': return `${p.holdReason ?? 'Held'}${p.nextTryAt ? ` · next try ${fmtTz(p.nextTryAt, tz)}` : ''}`;
    case 'needs_decision': return `The slot${p.publishAt ? ` (${fmtTz(p.publishAt, tz)})` : ''} was missed while publishing was off. Publish now or reschedule.`;
    case 'cancelled': return 'Cancelled before it started.';
    case 'removed': return `Was live${p.publishedAt ? ` from ${fmtTz(p.publishedAt, tz)}` : ''} · taken down from ${name}`;
  }
}

// ───────────────────────── post row ─────────────────────────

export function PermalinkLink({ post, className }: { post: PostView; className?: string }) {
  if (!post.permalink) return null;
  return (
    <a
      href={post.permalink}
      target="_blank"
      rel="noopener noreferrer"
      data-permalink
      aria-label={`View the ${platformName(post.platform)} post (opens in a new tab)`}
      className={cx('inline-flex h-8 items-center gap-1.5 rounded-ctl border border-line-2 bg-surface px-2.5 text-sm font-medium hover:bg-surface-2', className)}
    >
      <Icon name="external" className="h-3.5 w-3.5" />View post
    </a>
  );
}

/** A post with its live status, stage strip, reason and the actions its state allows. */
export function PostRow({ post: p, onOpen, showProject }: { post: PostView; onOpen?: (p: PostView) => void; showProject?: boolean }) {
  const act = usePostAction();
  const name = platformName(p.platform);
  const busy = act.isPending;
  return (
    <li
      data-post={p.id}
      data-platform={p.platform}
      data-status={p.status}
      data-post-title={p.title ?? ''}
      className="px-4 py-3.5 sm:px-5"
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <PlatformMark platform={p.platform} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium">{name}</span>
            <span className="min-w-0 truncate text-sm text-fg-3">{p.accountName}{showProject ? ` · ${p.projectTitle} v${p.version}` : ''}</span>
          </p>
          <p className={cx('mt-0.5 text-sm', p.status === 'failed' ? 'text-bad' : p.status === 'held' || p.status === 'needs_decision' ? 'text-warn' : 'text-fg-2')}>{postStatusLine(p)}</p>
          {p.externalPostId && <p className="mt-0.5 font-mono text-xs text-fg-3">Post id {p.externalPostId}</p>}
          <PostStages post={p} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PostStatusBadge status={p.status} />
          <PermalinkLink post={p} />
          {canRetry(p) && (
            <Button variant="secondary" className="!h-8 !px-2.5 !text-sm" disabled={busy} onClick={() => act.mutate({ id: p.id, action: 'retry' })} title="Safe: the retry reuses the same idempotency key, so it can never post twice">
              <Icon name="retry" className="h-3.5 w-3.5" />Retry
            </Button>
          )}
          {canPublishNow(p) && p.status !== 'held' && (
            <Button variant="secondary" className="!h-8 !px-2.5 !text-sm" disabled={busy} onClick={() => act.mutate({ id: p.id, action: 'publish-now' })}>
              <Icon name="share" className="h-3.5 w-3.5" />Publish now
            </Button>
          )}
          {onOpen && (
            <Button variant="ghost" className="!h-8 !px-2.5 !text-sm" onClick={() => onOpen(p)} aria-label={`Details of the ${name} post`}>Details</Button>
          )}
        </div>
      </div>
      <ErrorBanner error={act.error} />
    </li>
  );
}

// ───────────────────────── daily limit ─────────────────────────

/** FR-PUB-07: today's posts against the platform's daily cap. */
export function LimitMeter({ limit, tz }: { limit: SocialAccountView['limit']; tz: string }) {
  if (!limit) return null;
  if (limit.max === null) return <span className="text-xs text-fg-3">{limit.used} posted today · no daily cap</span>;
  const ratio = limit.max ? limit.used / limit.max : 0;
  return (
    <span className="flex min-w-[160px] max-w-[220px] flex-col gap-1">
      <span className="flex justify-between gap-2 text-xs text-fg-3">
        <span>Daily limit</span>
        <span className="font-mono text-fg-2">{limit.used} / {limit.max}</span>
      </span>
      <span
        role="meter"
        aria-label="Posts today against the daily limit"
        aria-valuemin={0}
        aria-valuemax={limit.max}
        aria-valuenow={limit.used}
        aria-valuetext={`${limit.used} of ${limit.max} posts today${limit.resetsAt ? `, resets ${fmtTz(limit.resetsAt, tz)}` : ''}`}
        className="block h-1.5 overflow-hidden rounded-full bg-surface-3"
      >
        <span className={cx('block h-full rounded-full', ratio >= 1 ? 'bg-bad' : ratio >= 0.8 ? 'bg-warn' : 'bg-accent')} style={{ width: `${Math.min(100, Math.round(ratio * 100))}%` }} />
      </span>
      {limit.resetsAt && <span className="text-[11px] text-fg-3">Resets {fmtTimeTz(limit.resetsAt, tz)} {zoneAbbr(tz, limit.resetsAt)}</span>}
    </span>
  );
}

// ───────────────────────── phone preview ─────────────────────────

/** FR-PUB-09: how the post looks in the platform's feed, with the caption cut where the platform cuts it. */
export function PhonePreview({ platform, handle, title, caption, hashtags, thumbUrl, visibility, durationMs }: {
  platform: SocialPlatform; handle: string; title: string; caption: string; hashtags: string[]; thumbUrl: string | null; visibility: Visibility; durationMs?: number;
}) {
  const rules = PLATFORM_RULES[platform];
  const [more, setMore] = useState(false);
  const id = useId();
  useEffect(() => setMore(false), [platform]);
  const tags = hashtags.join(' ');
  // YouTube Shorts shows the title over the video; the others show the caption with the hashtags at the end.
  const text = (platform === 'youtube' ? title : [caption.trim(), tags].filter(Boolean).join(' ')).trim();
  const cut = text.length > rules.previewChars;
  const shown = cut && !more ? text.slice(0, rules.previewChars).trimEnd() : text;
  const secs = durationMs ? Math.round(durationMs / 1000) : null;
  return (
    <figure aria-labelledby={id} className="flex flex-col items-center gap-3">
      <div className="relative aspect-[9/18.5] w-[240px] max-w-full overflow-hidden rounded-[30px] border-[6px] border-surface-3 bg-black text-white shadow-sm">
        {thumbUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumbUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <div className="absolute inset-0 grid place-items-center bg-gradient-to-b from-neutral-700 to-neutral-900 text-white/60"><Icon name="video" className="h-8 w-8" /></div>
        )}
        <div aria-hidden className="absolute inset-0 bg-gradient-to-b from-black/30 via-transparent to-black/75" />
        <div aria-hidden className="absolute left-1/2 top-1.5 h-4 w-16 -translate-x-1/2 rounded-full bg-black" />
        <span className="absolute left-3 top-7 rounded-full bg-black/50 px-2 py-0.5 text-[10.5px] font-medium">{rules.name} · {rules.format}</span>
        {secs !== null && <span className="absolute right-3 top-7 rounded-full bg-black/50 px-2 py-0.5 font-mono text-[10.5px]">0:{String(secs).padStart(2, '0')}</span>}
        <div aria-hidden className="absolute bottom-24 right-2.5 flex flex-col items-center gap-3.5 text-white/90">
          {(['eye', 'message', 'share'] as const).map((n) => <span key={n} className="grid h-8 w-8 place-items-center rounded-full bg-black/30"><Icon name={n} className="h-4 w-4" /></span>)}
        </div>
        <div className="absolute inset-x-0 bottom-0 flex flex-col gap-1.5 p-3.5 pr-12 text-[12px] leading-[1.4]">
          <span className="flex items-center gap-1.5 font-semibold">
            <span aria-hidden className="grid h-5 w-5 place-items-center rounded-full bg-white/25 text-[9px]">{(handle.replace(/^@/, '')[0] ?? '?').toUpperCase()}</span>
            <span className="truncate">{handle}</span>
          </span>
          <p data-testid="preview-text" tabIndex={more ? 0 : undefined} className={cx('break-words', more && 'max-h-40 overflow-auto')}>
            {shown || <span className="italic opacity-70">{platform === 'youtube' ? 'No title yet' : 'No caption yet'}</span>}
            {cut && !more && <>… <button type="button" onClick={() => setMore(true)} className="font-semibold opacity-80 underline-offset-2 hover:underline">more</button></>}
            {cut && more && <> <button type="button" onClick={() => setMore(false)} className="font-semibold opacity-80 underline-offset-2 hover:underline">less</button></>}
          </p>
          {platform === 'youtube' && visibility !== 'public' && <span className="self-start rounded bg-white/20 px-1.5 text-[10.5px] capitalize">{visibility}</span>}
        </div>
      </div>
      <figcaption id={id} className="max-w-[260px] text-center text-xs text-fg-3">
        {rules.name} preview. {platform === 'youtube' ? 'Shorts show the title over the video' : 'The feed shows the caption'}
        {` and cuts it after ${rules.previewChars} characters`}{cut ? ' (tap “more” to see the rest).' : '.'}
      </figcaption>
    </figure>
  );
}

// ───────────────────────── post dialog ─────────────────────────

/**
 * A post in detail (prototype postOpen): platform, account, client, project, version, status, times in the client's
 * timezone, caption, permalink, the attempt history, and the actions its state allows. Published posts are locked.
 */
export function PostDialog({ post: initial, onClose }: { post: PostView | null; onClose: () => void }) {
  const q = usePost(initial?.id);
  const p = q.data ?? initial;
  const attempts = useAttempts(initial?.id);
  const act = usePostAction();
  const tz = p?.clientTimezone ?? 'UTC';
  const [day, setDay] = useState('');
  const [time, setTime] = useState('');
  const [touched, setTouched] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const isAdmin = atLeast(useMe().data?.role, 'admin');

  useEffect(() => {
    if (!initial) return;
    const w = initial.publishAt ?? postWhen(initial);
    setDay(dayKey(w, initial.clientTimezone));
    setTime(timeKey(w, initial.clientTimezone));
    setTouched(false);
    setDone(null);
    act.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial?.id]);

  if (!p) return null;
  const name = platformName(p.platform);
  const locked = p.status === 'published';
  const resched = canReschedule(p);
  const target = day && time ? fromZoned(day, time, tz) : null;
  const pastError = target && target.getTime() <= Date.now() ? 'Pick a time in the future.' : undefined;
  const conflict = act.error instanceof ApiError && (act.error.status === 409);
  const run = (a: Parameters<typeof act.mutate>[0], msg: string) => act.mutate(a, { onSuccess: () => setDone(msg) });
  // docs/35 G18: take a live post down. Instagram's API cannot delete, so there it is "deleted it in the app → mark it".
  const canDelete = PLATFORM_CAN_DELETE[p.platform];
  const canMark = !canDelete || (act.error instanceof ApiError && !!(act.error.details as { canMark?: boolean } | undefined)?.canMark);
  const takeDown = async (mode: 'delete' | 'mark') => {
    const ok = await confirmDialog(mode === 'delete'
      ? { title: `Delete this post from ${name}?`, body: `${name} removes it for everyone. Views and likes so far stay in your reports. This cannot be undone.`, confirmLabel: `Delete from ${name}`, cancelLabel: 'Keep it', tone: 'danger' }
      : { title: `Mark this post as deleted?`, body: `Do this after you deleted it in the ${name} app. CreatorFlow stops tracking it as live.`, confirmLabel: 'Mark as deleted', cancelLabel: 'Not yet' });
    if (ok) run({ id: p.id, action: 'unpublish', mode }, mode === 'delete' ? `Deleted from ${name}.` : 'Marked as deleted.');
  };

  return (
    <Dialog
      open={!!initial}
      onClose={onClose}
      wide
      title={p.title || `${name} post`}
      footer={locked ? (
        <>
          {isAdmin && canDelete && <Button variant="danger" data-testid="post-unpublish" disabled={act.isPending} onClick={() => takeDown('delete')}><Icon name="trash" className="h-4 w-4" />Delete from {name}</Button>}
          {isAdmin && canMark && <Button variant="secondary" data-testid="post-mark-removed" disabled={act.isPending} onClick={() => takeDown('mark')}>I deleted it on {name}</Button>}
          <span className="flex-1" />
          <Button variant="secondary" onClick={onClose}>Close</Button>
        </>
      ) : p.status === 'cancelled' || p.status === 'removed' ? (
        <Button variant="secondary" onClick={onClose}>Close</Button>
      ) : (
        <>
          {canCancel(p) && (
            <Button
              variant="danger"
              disabled={act.isPending}
              onClick={async () => { if (await confirmDialog({ title: `Cancel this ${name} post?`, body: 'It will not be published.', confirmLabel: 'Cancel post', cancelLabel: 'Keep it', tone: 'danger' })) run({ id: p.id, action: 'cancel' }, 'Cancelled. It will not be published.'); }}
            >
              Cancel post
            </Button>
          )}
          <span className="flex-1" />
          {canRetry(p) && <Button variant="secondary" disabled={act.isPending} onClick={() => run({ id: p.id, action: 'retry' }, 'Queued again with the same idempotency key.')}><Icon name="retry" className="h-4 w-4" />Retry</Button>}
          {canPublishNow(p) && <Button variant="secondary" disabled={act.isPending} onClick={() => run({ id: p.id, action: 'publish-now' }, 'Queued to publish now.')}><Icon name="share" className="h-4 w-4" />Publish now</Button>}
          {resched && <Button type="submit" form="reschedule-form" disabled={act.isPending}><Icon name="calendar" className="h-4 w-4" />{act.isPending ? 'Saving…' : 'Reschedule'}</Button>}
        </>
      )}
    >
      <div className="space-y-4" data-testid="post-dialog" data-status={p.status}>
        <div className="flex flex-wrap items-center gap-2">
          <PlatformMark platform={p.platform} />
          <span className="text-base">{name} · {p.accountName}</span>
          <PostStatusBadge status={p.status} />
        </div>
        <p className={cx('text-sm', p.status === 'failed' ? 'text-bad' : 'text-fg-2')} aria-live="polite">{postStatusLine(p)}</p>
        <PostStages post={p} />

        {locked ? (
          <div role="note" className="flex gap-2.5 rounded-card border border-line bg-surface-2 px-3.5 py-2.5 text-sm text-fg-2">
            <Icon name="lock" className="mt-0.5 h-4 w-4 shrink-0" />
            <span>Published and confirmed by {name}. It is locked: it can no longer be rescheduled or edited here.{isAdmin ? (canDelete ? ` To take it down, delete it from ${name} below.` : ` ${name} does not let apps delete posts: delete it in the ${name} app, then mark it as deleted here.`) : ' An owner or admin can take it down.'}</span>
          </div>
        ) : p.status === 'removed' ? (
          <div role="note" data-testid="post-removed" className="flex gap-2.5 rounded-card border border-line bg-surface-2 px-3.5 py-2.5 text-sm text-fg-2">
            <Icon name="trash" className="mt-0.5 h-4 w-4 shrink-0" />
            <span>This post was live on {name} and has been taken down. Its numbers up to then stay in your reports.</span>
          </div>
        ) : !resched && p.status !== 'cancelled' && IN_FLIGHT.includes(p.status) ? (
          <div role="note" className="flex gap-2.5 rounded-card border border-line bg-surface-2 px-3.5 py-2.5 text-sm text-fg-2">
            <Icon name="clock" className="mt-0.5 h-4 w-4 shrink-0" />
            <span>Publishing has started, so the time can no longer change.</span>
          </div>
        ) : null}

        <div className="flex flex-wrap gap-2"><PermalinkLink post={p} /></div>

        {p.status === 'published' && <PostAnalyticsBlock postId={p.id} platform={p.platform} />}

        <dl className="grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-2.5 text-sm sm:grid-cols-2">
          <DT k="Client" v={p.clientName} />
          <DT k="Project" v={<Link href={`${videoRoot(p.projectId, p.videoId)}/publish?version=${p.mediaVersionId}`} className="underline-offset-2 hover:underline">{p.projectTitle} · v{p.version}</Link>} />
          <DT k={p.status === 'published' ? 'Published' : 'Planned for'} v={p.publishedAt ? fmtTz(p.publishedAt, tz) : p.publishAt ? fmtTz(p.publishAt, tz) : 'As soon as possible'} />
          <DT k="Timezone" v={zoneLabel(tz)} />
          <DT k="Visibility" v={<span className="capitalize">{p.visibility}</span>} />
          <DT k="AI label" v={p.aiDisclosure ? `On · “${PLATFORM_RULES[p.platform].aiLabel}”` : 'Off'} />
          {p.runId && <DT k="Run" v={<Link href={`/runs/${p.runId}`} className="underline-offset-2 hover:underline">Open the run</Link>} />}
        </dl>

        {(p.caption || p.hashtags.length > 0) && (
          <div>
            <h3 className="mb-1 text-sm font-medium text-fg-2">Caption</h3>
            <p className="whitespace-pre-wrap break-words rounded-ctl bg-surface-2 px-3 py-2 text-base">{p.caption}{p.hashtags.length ? <span className="text-fg-2">{p.caption ? '\n' : ''}{p.hashtags.join(' ')}</span> : null}</p>
          </div>
        )}
        {p.firstComment && <p className="text-sm text-fg-2"><span className="text-fg-3">First comment · </span>{p.firstComment}</p>}

        {resched && (
          <form id="reschedule-form" noValidate className="space-y-2 rounded-card border border-line p-3.5" onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (!target || pastError) return;
            run({ id: p.id, action: 'update', body: { publishAt: target.toISOString() } }, `Rescheduled to ${fmtTz(target.toISOString(), tz)}.`);
          }}>
            <h3 className="text-sm font-medium">Reschedule</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Date"><Input type="date" value={day} min={dayKey(Date.now(), tz)} onChange={(e) => setDay(e.target.value)} required /></Field>
              <Field label={`Time (${zoneAbbr(tz, target ?? Date.now())})`} error={touched ? pastError : undefined} hint={zoneLabel(tz)}>
                <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} required aria-invalid={(touched && !!pastError) || undefined} />
              </Field>
            </div>
          </form>
        )}

        <p role="status" className="min-h-5 text-sm text-ok">{done}</p>
        {conflict ? (
          <div role="alert" className="rounded-ctl border border-line bg-warn-soft px-3 py-2 text-base text-fg-2">
            <b className="font-medium text-fg">That is not possible any more.</b> {(act.error as ApiError).message}
          </div>
        ) : <ErrorBanner error={act.error} />}

        <AttemptHistory loading={attempts.isLoading} error={attempts.error} items={attempts.data ?? []} tz={tz} />
      </div>
    </Dialog>
  );
}

function DT({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-fg-3">{k}</dt><dd className="mt-0.5 break-words">{v}</dd></div>;
}

function AttemptHistory({ items, loading, error, tz }: { items: NonNullable<ReturnType<typeof useAttempts>['data']>; loading: boolean; error: unknown; tz: string }) {
  return (
    <section aria-label="Publish attempts">
      <h3 className="mb-1.5 text-sm font-medium text-fg-2">History</h3>
      {loading ? <p className="text-sm text-fg-3">Loading…</p> : error ? <ErrorBanner error={error} /> : !items.length ? (
        <p className="text-sm text-fg-3">No publish attempt yet.</p>
      ) : (
        <ol className="space-y-3">
          {items.map((a, i) => (
            <li key={a.id} className="rounded-ctl border border-line px-3 py-2.5">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <span className="font-medium">Attempt {items.length - i}</span>
                <Badge tone={a.state === 'published' ? 'ok' : a.state === 'failed' ? 'bad' : 'accent'}>{a.state}</Badge>
                {a.attempts > 1 && <span className="text-xs text-fg-3">{a.attempts} tries</span>}
                <span className="font-mono text-[11px] text-fg-3" title="The same key is reused on every retry, so the platform can never get the post twice">key {a.idempotencyKey}</span>
              </p>
              {a.error && <p className="mt-1 text-sm text-bad">{a.error}{a.errorClass && <span className="ml-1.5 font-mono text-xs text-fg-3">{a.errorClass}</span>}</p>}
              {a.events.length > 0 && (
                <ol className="mt-2 space-y-1 border-l border-line pl-3">
                  {a.events.map((e, j) => (
                    <li key={j} className="text-sm text-fg-2">
                      <time dateTime={e.at} className="mr-2 font-mono text-xs text-fg-3">{fmtTimeTz(e.at, tz)}</time>{e.message}
                    </li>
                  ))}
                </ol>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

// ───────────────────────── run page: publish step ─────────────────────────

/** The run's publish step output `{ postIds, skipped }`: the posts it created with their live status, or why nothing was published. */
export function PublishStepOutput({ output, projectId, videoId }: { output: Record<string, unknown> | null; projectId: string; videoId?: string }) {
  const project = useProject(projectId);
  const clientId = project.data?.data.clientId ?? null;
  const ids = Array.isArray(output?.postIds) ? (output!.postIds as string[]) : [];
  const skipped = typeof output?.skipped === 'string' ? (output.skipped as string) : null;
  const posts = usePostsById(ids);
  const [open, setOpen] = useState<PostView | null>(null);
  const loaded = posts.map((q) => q.data).filter((x): x is PostView => !!x);
  const version = loaded[0]?.mediaVersionId;
  if (!output) return <p className="text-sm text-fg-3">No output yet.</p>;
  return (
    <div className="space-y-3" data-testid="publish-output">
      {skipped && (
        <div role="note" className="flex gap-2.5 rounded-card border border-info/30 bg-info-soft px-3.5 py-2.5 text-sm text-fg-2">
          <Icon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-info" />
          <span>
            {skipped}{' '}
            <Link href={clientId ? `/social?clientId=${clientId}` : '/social'} className="font-medium text-fg underline underline-offset-2">Open Social Accounts</Link>
          </span>
        </div>
      )}
      {ids.length > 0 && (
        <ul aria-label="Posts created by this run" aria-live="polite" className="divide-y divide-line rounded-card border border-line">
          {posts.map((q, i) => q.data ? (
            <PostRow key={ids[i]} post={q.data} onOpen={setOpen} />
          ) : (
            <li key={ids[i]} className="px-4 py-3 text-sm text-fg-3">{q.error ? <ErrorBanner error={q.error} /> : 'Loading the post…'}</li>
          ))}
        </ul>
      )}
      {!skipped && !ids.length && <p className="text-sm text-fg-3">No posts were created.</p>}
      <Link
        href={`${videoRoot(projectId, videoId)}/publish${version ? `?version=${version}` : ''}`}
        className="inline-flex items-center gap-1 text-sm text-fg-2 underline-offset-2 hover:text-fg hover:underline"
      >
        Open the Publish page<Icon name="chevron" className="h-3.5 w-3.5" />
      </Link>
      <PostDialog post={open} onClose={() => setOpen(null)} />
    </div>
  );
}
