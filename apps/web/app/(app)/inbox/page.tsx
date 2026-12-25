'use client';
// docs/38 §3.8 Engagement inbox: every comment on every published video, across platforms, sorted by what it needs
// (lead, question, praise, needs care, spam) with a one-line reason. Replies are drafted in the brand's voice; a person
// edits and sends them. A comment can be hidden, marked done, or sent to the client as a lead by email.
import {
  COMMENT_INTENT_LABELS, COMMENT_INTENT_TABS, COMMENT_INTENTS, REPLY_MAX,
  type CommentIntent, type CommentView, type InboxSettingsView, type InboxView,
} from '@cf/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Dialog } from '../../../components/dialog';
import { Icon } from '../../../components/icons';
import { cx, EmptyHero, fmtAgo } from '../../../components/list-kit';
import { Badge, Button, Card, ErrorBanner, PageHeader, PLATFORM_LABEL, Select, Skeleton } from '../../../components/ui';
import { api, ApiError, atLeast, type Client, type Page } from '../../../lib/api';
import { bannedInText, initials, INTENT_TONE, shortAgo, useInbox, useInboxActions, useInboxSettings, type InboxFilter } from '../../../lib/engagement';
import { useMe } from '../../../lib/session';

type Tab = CommentIntent | 'all' | 'hidden';
const TABS: Tab[] = ['all', ...COMMENT_INTENTS];

function errText(e: unknown, field?: string): string | null {
  if (!e) return null;
  if (e instanceof ApiError) return (field && e.fieldErrors()[field]) || Object.values(e.fieldErrors())[0] || e.message;
  return e instanceof Error ? e.message : 'Something went wrong.';
}

export default function InboxPage() {
  return <Suspense fallback={null}><Inbox /></Suspense>;
}

function Inbox() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const me = useMe();
  const isAdmin = atLeast(me.data?.role, 'admin');
  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  const active = (clients.data?.items ?? []).filter((c) => !c.archivedAt);
  const clientId = active.find((c) => c.id === params.get('clientId'))?.id ?? null;
  const tabParam = params.get('tab') as Tab | null;
  const tab: Tab = tabParam && (TABS.includes(tabParam) || tabParam === 'hidden') ? tabParam : 'all';
  const setParam = (k: string, v: string | null) => {
    const p = new URLSearchParams(params.toString());
    if (v) p.set(k, v); else p.delete(k);
    router.replace(`${pathname}${p.size ? `?${p}` : ''}`, { scroll: false });
  };
  const filter: InboxFilter = { clientId, intent: tab === 'all' || tab === 'hidden' ? null : tab, status: tab === 'hidden' ? 'hidden' : null };
  const inbox = useInbox(filter);
  const actions = useInboxActions();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const first = inbox.data?.pages[0];
  const items = useMemo(() => inbox.data?.pages.flatMap((p) => p.items) ?? [], [inbox.data]);
  const brands = useMemo(() => Object.assign({}, ...(inbox.data?.pages.map((p) => p.brands) ?? [])) as InboxView['brands'], [inbox.data]);

  const [selId, setSelId] = useState<string | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);
  // Keep a selection that is still listed; otherwise the newest comment that needs a person, else the newest.
  const sel = items.find((c) => c.id === selId) ?? items.find((c) => c.status === 'new' && c.intent !== 'spam') ?? items[0] ?? null;
  const open = (id: string) => { setSelId(id); setMobileDetail(true); };

  const refreshErr = errText(actions.refresh.error) ?? errText(actions.setEnabled.error);
  const turnOn = async () => {
    await actions.setEnabled.mutateAsync(true);
    actions.refresh.mutate(clientId);
  };

  return (
    <div className="mx-auto max-w-[1360px]">
      <PageHeader
        title="Inbox"
        subtitle="Every comment on every published video, sorted by what it needs. Replies are drafted in the brand's voice; a person sends them."
        actions={first?.enabled ? (
          <div className="flex flex-wrap items-center gap-2">
            {active.length > 1 && (
              <label className="flex items-center gap-2 text-sm text-fg-2">
                <span className="sr-only sm:not-sr-only">Client</span>
                <Select value={clientId ?? ''} onChange={(e) => setParam('clientId', e.target.value || null)} className="h-10 min-w-[160px]">
                  <option value="">All clients</option>
                  {active.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </label>
            )}
            <Button variant="secondary" className="min-h-10" onClick={() => actions.refresh.mutate(clientId)} disabled={actions.refresh.isPending} aria-busy={actions.refresh.isPending}>
              <Icon name="retry" className={cx('h-4 w-4', actions.refresh.isPending && 'animate-spin')} />{actions.refresh.isPending ? 'Reading…' : 'Refresh'}
            </Button>
            {isAdmin && <Button variant="ghost" className="min-h-10" onClick={() => setSettingsOpen(true)} aria-label="Inbox settings"><Icon name="gear" className="h-4 w-4" /><span className="hidden sm:inline">Settings</span></Button>}
          </div>
        ) : undefined}
      />

      {refreshErr && <p role="alert" className="mb-3 text-sm text-bad">{refreshErr}</p>}
      {actions.refresh.data && !actions.refresh.isPending && (
        <p role="status" className="mb-3 text-sm text-fg-2">
          Read {actions.refresh.data.posts} post{actions.refresh.data.posts === 1 ? '' : 's'}: {actions.refresh.data.added} new comment{actions.refresh.data.added === 1 ? '' : 's'}
          {actions.refresh.data.skipped ? `; ${actions.refresh.data.skipped} could not be read yet (comment permission or reconnect needed)` : ''}.
        </p>
      )}

      {inbox.isLoading || clients.isLoading ? (
        <div className="flex flex-col gap-4"><Skeleton className="h-10 w-full max-w-xl" /><div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]"><Skeleton className="h-[480px]" /><Skeleton className="hidden h-[480px] xl:block" /></div></div>
      ) : inbox.error ? <ErrorBanner error={inbox.error} />
        : !first?.enabled ? (
          <EmptyHero
            icon="message"
            title="Turn on the inbox"
            body={'Comments on every published video, in one place, sorted into leads, questions, praise, complaints and spam, each with a reply draft in the brand\'s voice. Reading real comments needs one more permission on each platform; until then, sample comments show how it works.'}
            action={isAdmin
              ? <Button onClick={turnOn} disabled={actions.setEnabled.isPending || actions.refresh.isPending} aria-busy={actions.setEnabled.isPending}>{actions.setEnabled.isPending ? 'Turning on…' : 'Turn on the inbox'}</Button>
              : <p className="text-sm text-fg-2">Ask a workspace admin to turn it on.</p>}
          />
        ) : (
          <div className="flex flex-col gap-4">
            <TabBar tab={tab} counts={first.counts} onPick={(t) => { setParam('tab', t === 'all' ? null : t); setMobileDetail(false); }} />
            {first.simulated && (
              <div role="note" className="flex flex-wrap items-center gap-2 rounded-ctl border border-line bg-warn-soft px-3 py-2 text-sm text-fg">
                <Badge tone="warn">Sample data</Badge>
                <span>These comments are generated to show how the inbox works (simulation). Replies to them are not posted anywhere.</span>
              </div>
            )}
            <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
              <section aria-label="Comments" className={cx('min-w-0 overflow-hidden rounded-card border border-line bg-surface', mobileDetail && 'hidden xl:block')}>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3 text-sm text-fg-2">
                  <span>
                    <strong className="font-semibold text-fg">{first.needReply}</strong> need{first.needReply === 1 ? 's' : ''} a reply
                    {first.waiting.length > 0 && <> · <WaitingNote waiting={first.waiting} /></>}
                  </span>
                  {first.lastFetchedAt && <span className="text-xs text-fg-3">Read {fmtAgo(first.lastFetchedAt)}</span>}
                </div>
                {!items.length ? (
                  <div className="border-t border-line px-6 py-12 text-center">
                    <p className="font-medium">{tab === 'all' ? 'No comments yet' : tab === 'hidden' ? 'Nothing hidden' : `No ${COMMENT_INTENT_TABS[tab as CommentIntent].toLowerCase()} right now`}</p>
                    <p className="mx-auto mt-1 max-w-sm text-sm text-fg-2">Comments on posts published in the last 30 days arrive here, read every 15 minutes or when you press Refresh.</p>
                  </div>
                ) : (
                  <ul>
                    {items.map((c) => <Row key={c.id} c={c} selected={sel?.id === c.id} showClient={!clientId && active.length > 1} onOpen={() => open(c.id)} />)}
                  </ul>
                )}
                {inbox.hasNextPage && (
                  <div className="border-t border-line p-3 text-center">
                    <Button variant="ghost" onClick={() => inbox.fetchNextPage()} disabled={inbox.isFetchingNextPage}>{inbox.isFetchingNextPage ? 'Loading…' : 'Show older comments'}</Button>
                  </div>
                )}
              </section>

              <section aria-label="Reply" className={cx('min-w-0 xl:sticky xl:top-4', !mobileDetail && 'hidden xl:block')}>
                {sel ? <Detail key={sel.id} c={sel} brand={brands[sel.clientId]} onBack={() => setMobileDetail(false)} />
                  : <Card className="px-6 py-16 text-center text-sm text-fg-2">Pick a comment to read and answer it.</Card>}
              </section>
            </div>
          </div>
        )}

      {isAdmin && <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}

function TabBar({ tab, counts, onPick }: { tab: Tab; counts: InboxView['counts']; onPick: (t: Tab) => void }) {
  const tabs: Tab[] = counts.hidden ? [...TABS, 'hidden'] : TABS;
  return (
    <div role="group" aria-label="Filter comments" className="flex flex-wrap gap-2">
      {tabs.map((t) => {
        const label = t === 'all' ? 'All' : t === 'hidden' ? 'Hidden' : COMMENT_INTENT_TABS[t];
        const n = counts[t];
        const on = tab === t;
        return (
          <button
            key={t} type="button" aria-pressed={on} onClick={() => onPick(t)}
            className={cx('inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors',
              on ? 'border-fg bg-fg text-bg' : 'border-line-2 text-fg-2 hover:bg-surface-2 hover:text-fg')}
          >
            {label}
            <span className={cx('font-mono text-xs', on ? 'opacity-80' : 'text-fg-3')}><span className="sr-only">, </span>{n}<span className="sr-only"> comments</span></span>
          </button>
        );
      })}
    </div>
  );
}

function WaitingNote({ waiting }: { waiting: InboxView['waiting'] }) {
  const names = waiting.map((w) => PLATFORM_LABEL[w.platform]).join(', ');
  return (
    <Link href="/social" className="text-accent hover:underline" title={`${names}: reconnect after the platform grants comment access`}>
      {waiting.length} platform{waiting.length === 1 ? '' : 's'} waiting for comment permission
    </Link>
  );
}

function Chip({ c }: { c: CommentView }) {
  const tone = c.status === 'replied' ? 'bg-ok-soft text-ok' : c.status === 'hidden' || c.status === 'dismissed' ? 'bg-surface-3 text-fg-3' : c.intent ? INTENT_TONE[c.intent] : 'bg-surface-3 text-fg-3';
  const label = c.status === 'replied' ? 'Replied' : c.status === 'hidden' ? 'Hidden' : c.status === 'dismissed' ? 'Done' : c.intent ? COMMENT_INTENT_LABELS[c.intent] : 'Sorting…';
  return <span className={cx('shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold', tone)}>{label}</span>;
}

function Row({ c, selected, showClient, onOpen }: { c: CommentView; selected: boolean; showClient: boolean; onOpen: () => void }) {
  return (
    <li className="border-t border-line">
      <button
        type="button" onClick={onOpen} aria-pressed={selected}
        className={cx('flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
          selected ? 'bg-accent-soft' : 'hover:bg-surface-2', c.status !== 'new' && !selected && 'opacity-80')}
      >
        <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface-3 text-xs font-bold text-fg-2">{initials(c.authorName)}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs text-fg-3">
            <strong className="truncate text-sm font-semibold text-fg">{c.authorName}</strong>
            <span>{PLATFORM_LABEL[c.platform]} · {shortAgo(c.publishedAt)}{showClient ? ` · ${c.clientName}` : ''}</span>
          </span>
          <span className="line-clamp-3 break-words text-base leading-snug">{c.text}</span>
          {c.leadSentAt && <span className="inline-flex items-center gap-1 text-xs text-accent"><Icon name="mail" className="h-3.5 w-3.5" />Sent to client</span>}
        </span>
        <Chip c={c} />
      </button>
    </li>
  );
}

function Detail({ c, brand, onBack }: { c: CommentView; brand?: { tone: string | null; bannedWords: string[] }; onBack: () => void }) {
  const actions = useInboxActions();
  const [draft, setDraft] = useState(c.replyDraft);
  const saved = useRef(c.replyDraft);
  const replied = c.status === 'replied';
  const hidden = c.status === 'hidden';
  const banned = bannedInText(draft, brand?.bannedWords ?? []);
  const name = PLATFORM_LABEL[c.platform];

  // Save the edited draft when the person leaves the box (and when they switch comments).
  const save = () => {
    if (replied || draft === saved.current) return;
    saved.current = draft;
    actions.saveDraft.mutate({ id: c.id, replyDraft: draft });
  };
  const latest = useRef(draft);
  latest.current = draft;
  const saveDraft = actions.saveDraft.mutate;
  useEffect(() => () => { if (!replied && latest.current !== saved.current) saveDraft({ id: c.id, replyDraft: latest.current }); }, [c.id, replied, saveDraft]);

  const sendErr = errText(actions.reply.error, 'text');
  const otherErr = errText(actions.lead.error) ?? errText(actions.hide.error) ?? errText(actions.dismiss.error);
  const busy = actions.reply.isPending || actions.hide.isPending || actions.lead.isPending || actions.dismiss.isPending;

  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-5">
      <button type="button" onClick={onBack} className="-ml-1 inline-flex min-h-10 items-center gap-1.5 self-start rounded-ctl px-1 text-sm text-fg-2 hover:text-fg xl:hidden">
        <Icon name="chevron" className="h-4 w-4 rotate-180" />All comments
      </button>

      <div className="flex items-center gap-3.5 rounded-card bg-surface-2 p-3">
        {c.thumbUrl
          ? <img src={c.thumbUrl} alt="" className="h-14 w-8 shrink-0 rounded-md object-cover" />
          : <span aria-hidden className="h-14 w-8 shrink-0 rounded-md bg-accent-soft" />}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-xs text-fg-3">On the video{c.clientName ? ` · ${c.clientName}` : ''}</span>
          <strong className="truncate text-base font-semibold">{c.videoTitle}</strong>
        </div>
        {c.link && (
          <a href={c.link} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-ctl px-2 text-sm text-accent hover:underline">
            <span className="hidden sm:inline">Open on {name}</span><span className="sm:hidden">Open</span><Icon name="external" className="h-3.5 w-3.5" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-sm text-fg-3">
          <span className="font-medium text-fg-2">{c.authorName}</span>{c.authorHandle && c.authorHandle !== `@${c.authorName}` ? ` ${c.authorHandle}` : ''} · {name} · <time dateTime={c.publishedAt} title={new Date(c.publishedAt).toLocaleString()}>{fmtAgo(c.publishedAt)}</time>
        </span>
        <p className="whitespace-pre-wrap break-words text-md leading-relaxed">{c.text}</p>
        {c.intent && (
          <p className="text-sm text-fg-2">
            <strong className="font-semibold text-fg">Sorted as {COMMENT_INTENT_LABELS[c.intent].toLowerCase()}:</strong> {c.reason}
            {c.sortedBy === 'rules' && <span className="text-fg-3"> (keyword rules)</span>}
          </p>
        )}
        {c.simulated && <span><Badge tone="warn">Sample data</Badge></span>}
      </div>

      {replied ? (
        <div className="flex flex-col gap-1.5 rounded-card border border-ok/40 bg-ok-soft p-3">
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-ok"><Icon name="check" className="h-4 w-4" />Reply sent{c.repliedByName ? ` by ${c.repliedByName}` : ''}{c.repliedAt ? ` · ${fmtAgo(c.repliedAt)}` : ''}</span>
          <p className="whitespace-pre-wrap break-words text-base">{c.replyText}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor={`reply-${c.id}`} className="text-sm font-semibold">Reply draft</label>
            <span className={cx('font-mono text-xs', draft.length > REPLY_MAX ? 'text-bad' : 'text-fg-3')} aria-live="polite">{draft.length}/{REPLY_MAX}</span>
          </div>
          <textarea
            id={`reply-${c.id}`} rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save} disabled={hidden}
            placeholder={c.intent === 'spam' ? 'No reply drafted for spam. Hide it instead.' : 'Write a reply…'}
            aria-describedby={`reply-note-${c.id}`} aria-invalid={banned.length > 0 || !!sendErr}
            className="w-full resize-y rounded-ctl border border-line-2 bg-surface px-3.5 py-3 text-base leading-relaxed text-fg placeholder:text-fg-3 focus:border-accent focus:outline-none disabled:opacity-60"
          />
          <span id={`reply-note-${c.id}`} className="text-xs leading-relaxed text-fg-3">
            Uses the brand kit's tone notes{brand?.tone ? ` (“${brand.tone}”)` : ''}. It never promises prices or dates; check any fact before you send.
          </span>
          {banned.length > 0 && <p role="alert" className="text-sm text-bad">The brand kit bans {banned.map((b) => `“${b}”`).join(', ')}. Reword before sending.</p>}
          {sendErr && <p role="alert" className="text-sm text-bad">{sendErr}</p>}
        </div>
      )}

      {otherErr && <p role="alert" className="text-sm text-bad">{otherErr}</p>}
      <div className="flex flex-wrap items-center gap-2.5">
        {!replied && (
          <Button className="min-h-11 px-4" onClick={() => actions.reply.mutate({ id: c.id, text: draft.trim() })} disabled={busy || hidden || !draft.trim() || banned.length > 0 || draft.length > REPLY_MAX} aria-busy={actions.reply.isPending}>
            <Icon name="message" className="h-4 w-4" />{actions.reply.isPending ? 'Sending…' : c.simulated ? 'Send reply (sample)' : `Reply on ${name}`}
          </Button>
        )}
        {c.leadSentAt ? (
          <span className="inline-flex min-h-11 items-center gap-1.5 px-1 text-sm font-medium text-accent"><Icon name="check" className="h-4 w-4" />Sent to client · {fmtAgo(c.leadSentAt)}</span>
        ) : c.clientHasContact ? (
          <Button variant="secondary" className="min-h-11 px-4" onClick={() => actions.lead.mutate(c.id)} disabled={busy} aria-busy={actions.lead.isPending}>
            <Icon name="mail" className="h-4 w-4" />{actions.lead.isPending ? 'Sending…' : 'Send to client as a lead'}
          </Button>
        ) : (
          <Link href={`/clients/${c.clientId}`} className="inline-flex min-h-11 items-center px-1 text-sm text-fg-2 hover:text-fg" title="Leads are emailed to the client's contact">
            Add {c.clientName || 'the client'}'s contact email to send leads →
          </Link>
        )}
        {!hidden && (
          <Button variant="ghost" className="min-h-11" onClick={() => actions.hide.mutate(c.id)} disabled={busy} aria-busy={actions.hide.isPending}>
            <Icon name="eye" className="h-4 w-4" />{actions.hide.isPending ? 'Hiding…' : 'Hide comment'}
          </Button>
        )}
        {c.status === 'new' && (
          <Button variant="ghost" className="min-h-11" onClick={() => actions.dismiss.mutate(c.id)} disabled={busy}>
            <Icon name="check" className="h-4 w-4" />Mark done
          </Button>
        )}
      </div>
      {hidden && <p className="text-sm text-fg-3">Hidden on {name}{c.simulated ? ' (sample)' : ''}. People no longer see it there.</p>}
    </Card>
  );
}

function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = useInboxSettings(open);
  const actions = useInboxActions();
  const v: InboxSettingsView | undefined = s.data;
  const err = errText(actions.setEnabled.error) ?? errText(actions.setClient.error);
  return (
    <Dialog open={open} onClose={onClose} title="Inbox settings">
      {!v ? <Skeleton className="h-40" /> : (
        <div className="flex flex-col gap-5 text-sm">
          <label className="flex items-start justify-between gap-4">
            <span className="flex flex-col gap-0.5">
              <span className="font-medium text-fg">Inbox on</span>
              <span className="text-fg-2">Comments are read every {v.fetchEveryMinutes} minutes. New connections also ask each platform for permission to read and answer comments.</span>
            </span>
            <input type="checkbox" role="switch" className="mt-1 h-5 w-5 shrink-0 accent-accent" checked={v.enabled} onChange={(e) => actions.setEnabled.mutate(e.target.checked)} disabled={actions.setEnabled.isPending} />
          </label>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-medium text-fg">Clients in the inbox</legend>
            {!v.clients.length && <p className="text-fg-2">No clients yet.</p>}
            {v.clients.map((c) => (
              <label key={c.clientId} className="flex min-h-10 items-center justify-between gap-3 rounded-ctl border border-line px-3">
                <span className="min-w-0">
                  <span className="block truncate text-fg">{c.name}</span>
                  {!c.hasContact && <span className="block text-xs text-fg-3">No contact email: leads cannot be sent</span>}
                </span>
                <input type="checkbox" className="h-4 w-4 shrink-0" checked={c.enabled} disabled={!v.enabled || actions.setClient.isPending} onChange={(e) => actions.setClient.mutate({ clientId: c.clientId, enabled: e.target.checked })} aria-label={`Include ${c.name}`} />
              </label>
            ))}
          </fieldset>

          <div className="flex flex-col gap-2">
            <p className="font-medium text-fg">Comment permission per platform</p>
            <ul className="flex flex-col gap-1.5">
              {v.platforms.filter((p) => p.accounts > 0).map((p) => (
                <li key={p.platform} className="flex items-center justify-between gap-3">
                  <span>{PLATFORM_LABEL[p.platform]}</span>
                  <span className="text-fg-2">{p.simulated === p.accounts ? 'Sample comments (simulated accounts)' : `${p.withPermission} of ${p.accounts} account${p.accounts === 1 ? '' : 's'} can be read`}</span>
                </li>
              ))}
              {!v.platforms.some((p) => p.accounts > 0) && <li className="text-fg-2">No connected accounts yet. <Link href="/social" className="text-accent hover:underline">Social accounts</Link></li>}
            </ul>
            {v.needsPlatformReview && (
              <p className="text-xs leading-relaxed text-fg-3">Reading and answering real comments needs each platform's app review (YouTube comment access, Instagram and Facebook comment management, Threads replies). Accounts connected before the inbox was on must be reconnected once.</p>
            )}
          </div>
          {err && <p role="alert" className="text-bad">{err}</p>}
        </div>
      )}
    </Dialog>
  );
}
