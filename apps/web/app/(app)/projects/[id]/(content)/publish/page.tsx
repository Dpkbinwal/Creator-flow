'use client';
// Publish (FR-PUB-02..05, 09; prototype VIEWS.social "Publish"): one approved version → one post per platform.
// Per-platform tabs with the fields each platform allows (limits from PLATFORM_RULES), the account to post with, Publish
// now or a time in the client's timezone, and a phone-frame preview with the platform's caption cut. Publishing is
// locked until this exact version is approved (FR-PUB-03): the form stays editable, the button stays disabled and says
// why. After submitting, each post's status updates live: Queued → Uploading → Processing → Published, or Held / Failed.
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../../../../../components/icons';
import { cx, PhonePreview, PlatformMark, PostDialog, PostRow } from '../../../../../../components/publishing';
import { Button, Card, Empty, ErrorBanner, Field, Input, PageHeader, Select, Spinner, Textarea } from '../../../../../../components/ui';
import { useApprovals } from '../../../../../../lib/approvals';
import {
  ApiError, PLATFORM_RULES,
  type PostTarget, type PostView, type PublishSetupView, type SocialAccountView, type SocialPlatform, type Visibility,
} from '../../../../../../lib/api';
import { useProject, useVideo } from '../../../../../../lib/content';
import { scopeOf, useScope, useVideoId } from '../../../../../../lib/video-scope';
import {
  connectUrl, dayKey, fmtTz, fromZoned, isApprovalRequired, isLive, timeKey, useCreatePosts, usePublishingLive, usePublishSetup, usable, zoneAbbr, zoneLabel,
} from '../../../../../../lib/publishing';

const HASHTAG = /^#?[\p{L}\p{N}_]{1,60}$/u;
const normTag = (t: string) => `#${t.trim().replace(/^#+/, '')}`;
const linkCls = (variant: 'primary' | 'secondary' | 'ghost', size: 'sm' | 'md' = 'md') => cx(
  'inline-flex items-center justify-center gap-1.5 rounded-ctl font-medium transition-colors',
  size === 'sm' ? 'h-8 px-2.5 text-sm' : 'h-9 px-3.5 text-base',
  variant === 'primary' && 'bg-ink text-ink-fg hover:opacity-90',
  variant === 'secondary' && 'border border-line-2 bg-surface text-fg hover:bg-surface-2',
  variant === 'ghost' && 'text-fg-2 hover:bg-surface-2 hover:text-fg',
);

interface Draft {
  include: boolean; accountId: string; title: string; caption: string; hashtags: string[]; visibility: Visibility; firstComment: string; aiDisclosure: boolean;
  when: 'now' | 'schedule'; day: string; time: string;
}
type Errors = Partial<Record<'account' | 'title' | 'caption' | 'hashtags' | 'firstComment' | 'when' | 'form', string>>;

export default function PublishPage() {
  return <Suspense fallback={<Spinner />}><Publish /></Suspense>;
}

function Publish() {
  const { id: projectId } = useParams<{ id: string }>();
  const scope = useScope(projectId);
  const params = useSearchParams();
  const router = useRouter();
  const project = useProject(projectId);
  const video = useVideo(projectId);
  const versionId = params.get('version') ?? video.data?.final?.id ?? null;
  const setup = usePublishSetup(versionId);
  const live = usePublishingLive();
  const p = project.data?.data;
  const [flash, setFlash] = useState<{ ok: boolean; text: string } | null>(null);

  // Back from connecting an account (the OAuth callback returns here): say so and clean the URL.
  useEffect(() => {
    const href = window.location.href;
    const get = (k: string) => { const m = href.match(new RegExp(`[?&]${k}=([^&#]*)`)); return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : null; };
    const connected = get('connected');
    const error = get('error');
    if (!connected && !error) return;
    setFlash(connected ? { ok: true, text: `${PLATFORM_RULES[connected as SocialPlatform]?.name ?? connected} connected. Choose it on its tab.` } : { ok: false, text: get('message') || `The connection failed (${error}).` });
    const version = get('version')?.match(/[0-9a-f-]{36}/i)?.[0];
    router.replace(scope.href(`publish${version ? `?version=${version}` : ''}`), { scroll: false });
  }, [router, projectId]);

  if (video.isLoading || (versionId && setup.isLoading)) return <Spinner />;
  if (!versionId) {
    return (
      <>
        <PageHeader title="Publish" subtitle="Post the approved video to each platform, now or at a set time." />
        <Empty
          title="No final video yet"
          body="Publishing starts from a rendered, approved version. Render the final video in the Video Studio and send it to the client for approval."
          action={<Link href={scope.href('video#edit')} className={linkCls('primary')}>Open Video Studio</Link>}
        />
      </>
    );
  }
  if (!setup.data) {
    const gone = setup.error instanceof ApiError && setup.error.status === 404;
    return (
      <>
        <PageHeader title="Publish" />
        {gone ? <Empty title="Version not found" body="It may belong to another project. Open the project's latest version instead." action={<Link href={scope.href('publish')} className={linkCls('secondary')}>Latest version</Link>} /> : <ErrorBanner error={setup.error} />}
      </>
    );
  }
  const s = setup.data;
  const versions = video.data?.versions ?? [];
  return (
    <>
      <PageHeader
        title="Publish"
        subtitle={`Platform-specific copy, previews and scheduling for ${p?.title ?? 'this project'} · v${s.version}.`}
        actions={
          <>
            <span className="flex items-center gap-1.5 self-center text-xs text-fg-3" title={live ? 'Receiving live updates' : 'Reconnecting'}>
              <span className={cx('h-1.5 w-1.5 rounded-full', live ? 'bg-ok' : 'bg-warn')} />{live ? 'Live' : 'Reconnecting…'}
            </span>
            {versions.length > 1 && (
              <label className="flex items-center gap-2 text-sm text-fg-2">
                <span>Version</span>
                <Select className="!h-9 !w-auto" value={s.mediaVersionId} onChange={(e) => router.replace(scope.href(`publish?version=${e.target.value}`), { scroll: false })}>
                  {versions.map((v) => <option key={v.id} value={v.id}>v{v.version}{v.id === video.data?.final?.id ? ' (latest)' : ''}</option>)}
                </Select>
              </label>
            )}
          </>
        }
      />
      {flash && (
        <p role={flash.ok ? 'status' : 'alert'} className={cx('mb-4 flex items-start gap-2 rounded-card border px-4 py-3 text-base text-fg-2', flash.ok ? 'border-ok/30 bg-ok-soft' : 'border-bad/30 bg-bad-soft')}>
          <Icon name={flash.ok ? 'check' : 'alert'} className={cx('mt-0.5 h-4 w-4 shrink-0', flash.ok ? 'text-ok' : 'text-bad')} />
          <span className="min-w-0 flex-1">{flash.text}</span>
          <button type="button" onClick={() => setFlash(null)} aria-label="Dismiss" className="rounded-ctl p-0.5 text-fg-3 hover:bg-surface-2 hover:text-fg"><Icon name="x" className="h-4 w-4" /></button>
        </p>
      )}
      <PublishForm key={s.mediaVersionId} s={s} projectId={projectId} />
    </>
  );
}

// ───────────────────────── approval ─────────────────────────

function ApprovalNote({ s, projectId }: { s: PublishSetupView; projectId: string }) {
  const approvals = useApprovals('all', projectId);
  const approval = approvals.data?.filter((a) => a.mediaVersionId === s.mediaVersionId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const href = approval ? `/approvals?id=${approval.id}` : '/approvals';
  if (s.approved) {
    return (
      <div role="note" data-testid="approval-ready" className="flex gap-2.5 rounded-card border border-ok/30 bg-ok-soft px-4 py-3 text-base">
        <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-ok" />
        <p className="text-fg-2"><b className="font-medium text-fg">v{s.version} approved{s.approvedBy ? ` by ${s.approvedBy}` : ''}.</b> Ready to publish.</p>
      </div>
    );
  }
  const why = s.approvalStatus === 'changes_requested' ? 'The client asked for changes to'
    : s.approvalStatus === 'pending' ? 'The client has not approved'
    : s.approvalStatus === 'void' ? 'A newer render replaced'
    : 'Nobody has approved';
  return (
    <div role="note" data-testid="approval-lock" className="flex flex-wrap items-start gap-2.5 rounded-card border border-warn/40 bg-warn-soft px-4 py-3 text-base">
      <Icon name="lock" className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
      <p id="publish-lock" className="min-w-0 flex-1 text-fg-2">
        <b className="font-medium text-fg">Publishing is locked.</b> {why} v{s.version} yet. You can still prepare the posts here;
        Publish unlocks when the client approves this exact version.
      </p>
      <Link href={href} className={linkCls('secondary', 'sm')}>Go to Client Approval<Icon name="chevron" className="h-3.5 w-3.5" /></Link>
    </div>
  );
}

// ───────────────────────── form ─────────────────────────

function defaultSlot(s: PublishSetupView) {
  const tz = s.clientTimezone;
  let t = s.publishAt && new Date(s.publishAt).getTime() > Date.now() + 5 * 60_000 ? new Date(s.publishAt).getTime() : Date.now() + 60 * 60_000;
  t = Math.ceil(t / (15 * 60_000)) * 15 * 60_000; // next quarter hour
  return { day: dayKey(t, tz), time: timeKey(t, tz) };
}

function initialDrafts(s: PublishSetupView, platforms: SocialPlatform[]): Record<string, Draft> {
  const slot = defaultSlot(s);
  const out: Record<string, Draft> = {};
  for (const pf of platforms) {
    const rules = PLATFORM_RULES[pf];
    const accs = s.accounts.filter((a) => a.platform === pf && usable(a));
    const free = accs.find((a) => !s.existing.some((x) => x.accountId === a.id && isLive(x)));
    const acc = free ?? accs[0];
    out[pf] = {
      include: !!free,
      accountId: acc?.id ?? '',
      title: rules.titleMax ? s.defaults.title.slice(0, rules.titleMax) : '',
      caption: s.defaults.caption.slice(0, rules.captionMax),
      hashtags: s.defaults.hashtags.map(normTag).filter((t) => HASHTAG.test(t)).slice(0, rules.hashtagsMax),
      visibility: rules.visibilities[0] ?? 'public',
      firstComment: '',
      aiDisclosure: true,
      when: s.publishAt && new Date(s.publishAt).getTime() > Date.now() + 5 * 60_000 ? 'schedule' : 'now',
      day: slot.day,
      time: slot.time,
    };
  }
  return out;
}

function validate(pf: SocialPlatform, d: Draft, tz: string, accounts: SocialAccountView[]): Errors {
  if (!d.include) return {};
  const r = PLATFORM_RULES[pf];
  const e: Errors = {};
  if (!d.accountId) e.account = accounts.some((a) => a.platform === pf) ? `Choose a connected ${r.name} account.` : `Connect a ${r.name} account first.`;
  if (pf === 'youtube' && !d.title.trim()) e.title = 'YouTube needs a title.';
  else if (r.titleMax && d.title.length > r.titleMax) e.title = `At most ${r.titleMax} characters (${d.title.length} now).`;
  if (d.caption.length > r.captionMax) e.caption = `${r.name} allows ${r.captionMax.toLocaleString()} characters (${d.caption.length.toLocaleString()} now).`;
  if (d.hashtags.length > r.hashtagsMax) e.hashtags = `${r.name} allows ${r.hashtagsMax} hashtag${r.hashtagsMax === 1 ? '' : 's'} (${d.hashtags.length} now).`;
  if (d.firstComment.length > 2200) e.firstComment = 'At most 2,200 characters.';
  if (d.when === 'schedule') {
    if (!d.day || !d.time) e.when = 'Pick a date and a time.';
    else if (fromZoned(d.day, d.time, tz).getTime() <= Date.now() + 60_000) e.when = 'Pick a time in the future.';
  }
  return e;
}

function PublishForm({ s, projectId }: { s: PublishSetupView; projectId: string }) {
  const tz = s.clientTimezone;
  // The project's platforms; without any, the platforms the client has accounts for.
  const platforms = useMemo<SocialPlatform[]>(() => {
    const own = s.projectPlatforms.filter((x) => x in PLATFORM_RULES);
    return own.length ? own : [...new Set(s.accounts.filter((a) => a.status !== 'disconnected').map((a) => a.platform))];
  }, [s.projectPlatforms, s.accounts]);
  const [rawDrafts, setDrafts] = useState<Record<string, Draft>>(() => initialDrafts(s, platforms));
  // A platform that appears later (accounts connected meanwhile) starts from the defaults.
  const missing = platforms.filter((pf) => !rawDrafts[pf]);
  const drafts: Record<string, Draft> = missing.length ? { ...initialDrafts(s, missing), ...rawDrafts } : rawDrafts;
  const [tab, setTab] = useState<SocialPlatform | null>(platforms[0] ?? null);
  const [touched, setTouched] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, Errors>>({});
  const [created, setCreated] = useState<number | null>(null);
  const [open, setOpen] = useState<PostView | null>(null);
  const create = useCreatePosts(s.mediaVersionId);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const returnTo = scopeOf(projectId, useVideoId()).href(`publish?version=${s.mediaVersionId}`);

  // Accounts connected later (back from OAuth, another tab) fill an empty account choice.
  useEffect(() => {
    setDrafts((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const pf of platforms) {
        const d = next[pf];
        if (!d) { next[pf] = initialDrafts(s, [pf])[pf]; changed = true; continue; }
        if (!d.accountId || !s.accounts.some((a) => a.id === d.accountId && usable(a))) {
          const acc = s.accounts.find((a) => a.platform === pf && usable(a));
          if ((acc?.id ?? '') !== d.accountId) { next[pf] = { ...d, accountId: acc?.id ?? '' }; changed = true; }
        }
      }
      return changed ? next : prev;
    });
  }, [s, platforms]);

  const set = (pf: SocialPlatform, patch: Partial<Draft>) => {
    setDrafts((d) => ({ ...d, [pf]: { ...(d[pf] ?? drafts[pf]), ...patch } }));
    setServerErrors((e) => ({ ...e, [pf]: {} }));
    setCreated(null);
  };
  const errors = Object.fromEntries(platforms.map((pf) => [pf, { ...validate(pf, drafts[pf], tz, s.accounts), ...(serverErrors[pf] ?? {}) }])) as Record<string, Errors>;
  const included = platforms.filter((pf) => drafts[pf]?.include);
  const hasErrors = included.some((pf) => Object.keys(errors[pf]).length > 0);
  const locked = !s.approved || (create.error && isApprovalRequired(create.error));
  const disabledWhy = locked ? `Publishing is locked until the client approves v${s.version}.` : !included.length ? 'Include at least one platform.' : touched && hasErrors ? 'Fix the fields marked in red first.' : null;

  const names = included.map((pf) => PLATFORM_RULES[pf].name);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '';
  const allNow = included.every((pf) => drafts[pf].when === 'now');
  const allLater = included.length > 0 && included.every((pf) => drafts[pf].when === 'schedule');
  const label = !included.length ? 'Publish' : allNow ? `Publish now to ${list}` : allLater ? `Schedule for ${list}` : `Publish to ${list}`;

  const submit = () => {
    setTouched(true);
    setCreated(null);
    if (locked || !included.length) return;
    const firstBad = included.find((pf) => Object.keys(validate(pf, drafts[pf], tz, s.accounts)).length);
    if (firstBad) { setTab(firstBad); return; }
    const order = [...included];
    const targets: PostTarget[] = order.map((pf) => {
      const d = drafts[pf];
      const r = PLATFORM_RULES[pf];
      return {
        accountId: d.accountId,
        ...(r.titleMax && d.title.trim() ? { title: d.title.trim() } : {}),
        caption: d.caption,
        hashtags: d.hashtags,
        visibility: d.visibility,
        ...(r.firstComment && d.firstComment.trim() ? { firstComment: d.firstComment.trim() } : {}),
        aiDisclosure: d.aiDisclosure,
        ...(d.when === 'schedule' ? { publishAt: fromZoned(d.day, d.time, tz).toISOString() } : {}),
      };
    });
    create.mutate(targets, {
      onSuccess: (posts) => {
        setCreated(posts.length);
        setServerErrors({});
        setDrafts((prev) => { const n = { ...prev }; for (const pf of order) n[pf] = { ...(n[pf] ?? drafts[pf]), include: false }; return n; });
      },
      onError: (e) => {
        if (!(e instanceof ApiError) || e.code !== 'VALIDATION_FAILED') return;
        // targets.0.caption → the platform at index 0, field caption.
        const out: Record<string, Errors> = {};
        let first: SocialPlatform | null = null;
        for (const [path, msg] of Object.entries(e.fieldErrors())) {
          const m = path.match(/^targets\.(\d+)\.(\w+)/);
          const pf = m ? order[Number(m[1])] : undefined;
          if (!pf) continue;
          const field = ({ accountId: 'account', publishAt: 'when', title: 'title', caption: 'caption', hashtags: 'hashtags', firstComment: 'firstComment' } as Record<string, keyof Errors>)[m![2]] ?? 'form';
          (out[pf] ??= {})[field] = msg;
          first ??= pf;
        }
        setServerErrors(out);
        if (first) setTab(first);
      },
    });
  };

  const existing = [...s.existing].sort((a, b) => a.platform.localeCompare(b.platform) || b.createdAt.localeCompare(a.createdAt));
  const d = tab ? drafts[tab] : null;
  // Before the first submit, only what is objectively wrong shows (too long, too many tags); "required" waits for a submit.
  const e: Errors = !tab ? {} : touched ? errors[tab]
    : Object.fromEntries(Object.entries(errors[tab]).filter(([k, v]) => k !== 'account' && k !== 'when' && v !== 'YouTube needs a title.'));
  const acc = d ? s.accounts.find((a) => a.id === d.accountId) : undefined;

  return (
    <div className="space-y-5">
      <ApprovalNote s={s} projectId={projectId} />

      {!platforms.length ? (
        <Empty
          title="No platforms chosen"
          body="This project has no target platforms and the client has no connected accounts. Choose platforms on the project, or connect accounts for the client."
          action={<Link href={`/social?clientId=${s.clientId}`} className={linkCls('primary')}>Open Social Accounts</Link>}
        />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 space-y-5">
            <Card>
              <div role="tablist" aria-label="Platforms" className="flex gap-1 overflow-x-auto border-b border-line px-2 [scrollbar-width:none]">
                {platforms.map((pf, i) => {
                  const on = pf === tab;
                  const bad = (touched || Object.keys(serverErrors[pf] ?? {}).length > 0) && Object.keys(errors[pf]).length > 0 && drafts[pf].include;
                  return (
                    <button
                      key={pf}
                      ref={(el) => { tabRefs.current[pf] = el; }}
                      type="button"
                      role="tab"
                      id={`tab-${pf}`}
                      aria-selected={on}
                      aria-controls={`panel-${pf}`}
                      tabIndex={on ? 0 : -1}
                      onClick={() => setTab(pf)}
                      onKeyDown={(ev) => {
                        const k = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
                        if (!k) return;
                        ev.preventDefault();
                        const next = platforms[(i + k + platforms.length) % platforms.length];
                        setTab(next);
                        tabRefs.current[next]?.focus();
                      }}
                      className={cx('-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-base', on ? 'border-fg font-medium text-fg' : 'border-transparent text-fg-2 hover:text-fg')}
                    >
                      <PlatformMark platform={pf} size="sm" />
                      {PLATFORM_RULES[pf].name}
                      {bad ? <span className="h-1.5 w-1.5 rounded-full bg-bad" aria-label="has errors" /> : drafts[pf].include ? <Icon name="check" className="h-3.5 w-3.5 text-ok" /> : <span className="text-xs text-fg-3">off</span>}
                    </button>
                  );
                })}
              </div>
              {tab && d && (
                <PlatformPanel
                  key={tab}
                  pf={tab}
                  d={d}
                  e={e}
                  s={s}
                  existing={s.existing.filter((x) => x.platform === tab && isLive(x))}
                  connectHref={connectUrl(tab, s.clientId, returnTo)}
                  onChange={(patch) => set(tab, patch)}
                />
              )}
            </Card>

            <Card className="p-4 sm:p-5">
              <h2 className="font-medium">Publish to</h2>
              <ul className="mt-2 space-y-1 text-sm" aria-label="What will be published">
                {platforms.map((pf) => {
                  const x = drafts[pf];
                  const a = s.accounts.find((y) => y.id === x.accountId);
                  return (
                    <li key={pf} className={cx('flex flex-wrap items-center gap-2', !x.include && 'text-fg-3')}>
                      <PlatformMark platform={pf} size="xs" />
                      <span className="font-medium">{PLATFORM_RULES[pf].name}</span>
                      <span>{x.include ? `· ${a ? a.handle ?? a.displayName : 'no account'} · ${x.when === 'now' ? 'now' : x.day && x.time ? fmtTz(fromZoned(x.day, x.time, tz).toISOString(), tz) : 'pick a time'}` : '· not included'}</span>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <span title={disabledWhy ?? undefined}>
                  <Button
                    data-testid="publish-submit"
                    onClick={submit}
                    disabled={!!locked || !included.length || create.isPending}
                    aria-describedby={disabledWhy ? 'publish-why' : undefined}
                  >
                    <Icon name={allLater ? 'calendar' : 'share'} className="h-4 w-4" />{create.isPending ? 'Publishing…' : label}
                  </Button>
                </span>
                {disabledWhy && <span id="publish-why" className="text-sm text-fg-3">{disabledWhy}</span>}
              </div>
              <p role="status" className="mt-2 min-h-5 text-sm text-ok">{created ? `${created} post${created > 1 ? 's' : ''} created. Their status updates live below.` : ''}</p>
              {create.error && isApprovalRequired(create.error) ? (
                <div role="alert" className="mt-1 rounded-ctl border border-warn/40 bg-warn-soft px-3 py-2 text-base text-fg-2">
                  <b className="font-medium text-fg">Approval required.</b> The server refused: v{s.version} is not approved. Get the client&apos;s approval first.
                </div>
              ) : create.error instanceof ApiError && create.error.code === 'CONFLICT' ? (
                <div role="alert" className="mt-1 rounded-ctl border border-warn/40 bg-warn-soft px-3 py-2 text-base text-fg-2">
                  <b className="font-medium text-fg">Already posted.</b> {create.error.message} Each account gets this version once; see the posts below.
                </div>
              ) : create.error instanceof ApiError && create.error.code === 'VALIDATION_FAILED' ? (
                <p role="alert" className="mt-1 text-sm text-bad">Some fields were refused by the server. They are marked on the platform tabs.</p>
              ) : <ErrorBanner error={create.error} />}
            </Card>
          </div>

          <Card className="p-4 lg:sticky lg:top-20">
            <h2 className="mb-3 font-medium">Preview{tab ? ` · ${PLATFORM_RULES[tab].name}` : ''}</h2>
            {tab && d && (
              <PhonePreview
                platform={tab}
                handle={acc?.handle ?? acc?.displayName ?? '@yourhandle'}
                title={d.title}
                caption={d.caption}
                hashtags={d.hashtags}
                thumbUrl={s.thumbUrl}
                visibility={d.visibility}
                durationMs={s.durationMs}
              />
            )}
          </Card>
        </div>
      )}

      <Card>
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
          <h2 className="font-medium">Posts for v{s.version}</h2>
          <span className="text-sm text-fg-3">Published only after the platform confirms the live post · times in {zoneLabel(tz)}</span>
        </div>
        {existing.length ? (
          <ul aria-label="Posts for this version" aria-live="polite" className="divide-y divide-line">
            {existing.map((x) => <PostRow key={x.id} post={x} onOpen={setOpen} />)}
          </ul>
        ) : (
          <p className="px-4 py-6 text-center text-base text-fg-3 sm:px-5">Nothing published or scheduled for this version yet.</p>
        )}
      </Card>
      <PostDialog post={open} onClose={() => setOpen(null)} />
    </div>
  );
}

// ───────────────────────── one platform ─────────────────────────

function PlatformPanel({ pf, d, e, s, existing, connectHref, onChange }: {
  pf: SocialPlatform; d: Draft; e: Errors; s: PublishSetupView; existing: PostView[]; connectHref: string; onChange: (p: Partial<Draft>) => void;
}) {
  const r = PLATFORM_RULES[pf];
  const tz = s.clientTimezone;
  const accounts = s.accounts.filter((a) => a.platform === pf && a.status !== 'disconnected');
  const onAccount = existing.find((x) => x.accountId === d.accountId);
  const [tagInput, setTagInput] = useState('');
  const [tagError, setTagError] = useState<string | null>(null);
  const addTags = (raw: string) => {
    const parts = raw.split(/[\s,]+/).map((t) => t.trim()).filter(Boolean);
    if (!parts.length) return;
    const bad = parts.find((t) => !HASHTAG.test(t));
    if (bad) { setTagError(`“${bad}” is not a hashtag: use letters, numbers and _ only.`); return; }
    const next = [...d.hashtags];
    for (const t of parts.map(normTag)) if (!next.some((x) => x.toLowerCase() === t.toLowerCase())) next.push(t);
    onChange({ hashtags: next });
    setTagInput('');
    setTagError(null);
  };
  const capLeft = r.captionMax - d.caption.length;

  return (
    <div role="tabpanel" id={`panel-${pf}`} aria-labelledby={`tab-${pf}`} className="space-y-4 p-4 sm:p-5">
      <label className="flex items-center gap-2.5 text-base">
        <input type="checkbox" checked={d.include} onChange={(ev) => onChange({ include: ev.target.checked })} className="h-4 w-4 accent-[var(--accent)]" />
        <span>Publish to {r.name}</span>
        <span className="text-sm text-fg-3">· {r.format}</span>
      </label>

      {!accounts.length ? (
        <div role="note" className="flex flex-wrap items-center gap-2.5 rounded-card border border-warn/40 bg-warn-soft px-3.5 py-2.5 text-sm text-fg-2">
          <Icon name="link" className="h-4 w-4 shrink-0 text-warn" />
          <span className="min-w-0 flex-1">{r.name} is not connected for {s.clientName}. Connect it to publish here.</span>
          <a href={connectHref} className={linkCls('primary', 'sm')}>Connect {r.name}</a>
        </div>
      ) : (
        <Field label="Account" error={e.account} hint={accounts.some((a) => !usable(a)) ? 'Accounts that need a reconnect cannot publish.' : undefined}>
          <Select value={d.accountId} onChange={(ev) => onChange({ accountId: ev.target.value })} aria-invalid={!!e.account || undefined}>
            {!d.accountId && <option value="">Choose…</option>}
            {accounts.map((a) => (
              <option key={a.id} value={a.id} disabled={!usable(a)}>
                {a.displayName}{a.handle ? ` (${a.handle})` : ''}{a.status === 'needs_reconnect' ? ' · needs reconnect' : a.status === 'expiring' ? ' · expiring' : ''}{a.simulated ? ' · simulated' : ''}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {onAccount && (
        <p role="note" className="flex gap-2 text-sm text-fg-2">
          <Icon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-info" />
          This version is already {onAccount.status === 'published' ? 'published' : onAccount.status === 'scheduled' ? 'scheduled' : 'on its way'} on this account. Each account gets a version once (no double posts).
        </p>
      )}
      {(() => {
        const a = accounts.find((x) => x.id === d.accountId);
        return a?.limit && a.limit.max !== null && a.limit.used >= a.limit.max ? (
          <p role="note" className="text-sm text-warn">Today&apos;s {r.name} limit is reached ({a.limit.used}/{a.limit.max}). A post now is held and goes out after the reset{a.limit.resetsAt ? ` (${fmtTz(a.limit.resetsAt, tz)})` : ''}.</p>
        ) : null;
      })()}

      <fieldset disabled={!d.include} className="space-y-4 disabled:opacity-60">
        {r.titleMax !== null && (
          <Field label="Title" error={e.title} hint={`${d.title.length} / ${r.titleMax}`}>
            <Input value={d.title} onChange={(ev) => onChange({ title: ev.target.value })} aria-invalid={!!e.title || undefined} />
          </Field>
        )}
        <Field
          label={pf === 'youtube' ? 'Description' : pf === 'threads' ? 'Post text' : 'Caption'}
          error={e.caption}
          hint={`${d.caption.length.toLocaleString()} / ${r.captionMax.toLocaleString()}${capLeft < 0 ? '' : capLeft < 50 ? ` · ${capLeft} left` : ''} · the feed shows the first ${r.previewChars}`}
        >
          <Textarea rows={4} value={d.caption} onChange={(ev) => onChange({ caption: ev.target.value })} aria-invalid={!!e.caption || undefined} />
        </Field>

        <div>
          <label htmlFor={`tags-${pf}`} className="mb-1.5 block text-sm font-medium text-fg-2">Hashtags</label>
          {d.hashtags.length > 0 && (
            <ul aria-label="Hashtags" className="mb-2 flex flex-wrap gap-1.5">
              {d.hashtags.map((t) => (
                <li key={t} className="inline-flex items-center gap-1 rounded-full border border-line-2 bg-surface-2 py-0.5 pl-2.5 pr-1 text-sm">
                  {t}
                  <button type="button" onClick={() => onChange({ hashtags: d.hashtags.filter((x) => x !== t) })} aria-label={`Remove ${t}`} className="rounded-full p-0.5 text-fg-3 hover:bg-surface-3 hover:text-fg">
                    <Icon name="x" className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Input
            id={`tags-${pf}`}
            value={tagInput}
            placeholder={d.hashtags.length >= r.hashtagsMax ? 'Limit reached' : 'Type a tag and press Enter'}
            onChange={(ev) => { setTagInput(ev.target.value); setTagError(null); }}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter' || ev.key === ',') { ev.preventDefault(); addTags(tagInput); }
              else if (ev.key === 'Backspace' && !tagInput && d.hashtags.length) onChange({ hashtags: d.hashtags.slice(0, -1) });
            }}
            onBlur={() => tagInput.trim() && addTags(tagInput)}
            aria-invalid={!!(tagError || e.hashtags) || undefined}
            aria-describedby={`tags-${pf}-note`}
          />
          <span id={`tags-${pf}-note`} className={cx('mt-1 block text-sm', tagError || e.hashtags ? 'text-bad' : 'text-fg-3')}>
            {tagError ?? e.hashtags ?? `${d.hashtags.length} / ${r.hashtagsMax} · added at the end of the ${pf === 'youtube' ? 'description' : 'caption'}`}
          </span>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {r.visibilities.length > 1 ? (
            <Field label="Visibility">
              <Select value={d.visibility} onChange={(ev) => onChange({ visibility: ev.target.value as Visibility })}>
                {r.visibilities.map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}
              </Select>
            </Field>
          ) : (
            <div>
              <p className="mb-1.5 text-sm font-medium text-fg-2">Visibility</p>
              <p className="flex h-9 items-center text-base text-fg-2">Public <span className="ml-1.5 text-sm text-fg-3">(the only option on {r.name})</span></p>
            </div>
          )}
          {r.firstComment && (
            <Field label="First comment (optional)" error={e.firstComment} hint="Posted right after the video goes live.">
              <Input value={d.firstComment} onChange={(ev) => onChange({ firstComment: ev.target.value })} />
            </Field>
          )}
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 rounded-ctl border border-line px-3 py-2.5" data-testid={`ai-disclosure-${pf}`}>
          <input type="checkbox" checked={d.aiDisclosure} onChange={(ev) => onChange({ aiDisclosure: ev.target.checked })} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
          <span className="text-sm">
            <span className="font-medium">Label as AI-generated</span> <span className="text-fg-3">· {r.name} shows “{r.aiLabel}”</span>
            <span className="mt-0.5 block text-fg-2">{d.aiDisclosure ? 'Recommended: AI voices and generated scenes count as realistic synthetic content under the platform rules.' : 'Only turn this off when nothing in the video is AI-generated or altered to look real.'}</span>
          </span>
        </label>

        <div role="radiogroup" aria-label={`When to publish on ${r.name}`} className="space-y-3">
          <p className="text-sm font-medium text-fg-2">When</p>
          <div className="flex flex-wrap gap-2">
            {(['now', 'schedule'] as const).map((w) => (
              <label key={w} className={cx('inline-flex h-9 cursor-pointer items-center gap-2 rounded-ctl border px-3 text-base', d.when === w ? 'border-accent bg-accent-soft text-fg' : 'border-line-2 text-fg-2 hover:bg-surface-2')}>
                <input type="radio" name={`when-${pf}`} value={w} checked={d.when === w} onChange={() => onChange({ when: w })} className="accent-[var(--accent)]" />
                {w === 'now' ? 'Publish now' : 'Schedule'}
              </label>
            ))}
          </div>
          {d.when === 'schedule' && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Date" error={e.when}>
                <Input type="date" value={d.day} min={dayKey(Date.now(), tz)} onChange={(ev) => onChange({ day: ev.target.value })} aria-invalid={!!e.when || undefined} />
              </Field>
              <Field label={`Time (${zoneAbbr(tz, d.day && d.time ? fromZoned(d.day, d.time, tz) : Date.now())})`} hint={`The client's timezone: ${zoneLabel(tz)}`}>
                <Input type="time" value={d.time} onChange={(ev) => onChange({ time: ev.target.value })} />
              </Field>
            </div>
          )}
        </div>
      </fieldset>
      {e.form && <p role="alert" className="text-sm text-bad">{e.form}</p>}
    </div>
  );
}
