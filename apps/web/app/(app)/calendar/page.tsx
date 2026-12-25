'use client';
// Content Calendar (FR-CAL-01/02; prototype VIEWS.calendar): month and week views of planned and published posts, filtered
// by client, platform and status, each post coloured by its status and placed on its day in its client's timezone. Drag a
// post to another day to reschedule it (same time; published posts and past days are refused), or open it (keyboard
// alternative) for the details, the attempt history and Reschedule / Publish now / Retry / Cancel. Published posts are locked.
// Wide screens add a side panel: the chosen day, what is coming up next, and posts that need a person.
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { AutopilotView, CalendarTabs } from '../../../components/autopilot';
import { Icon } from '../../../components/icons';
import { StatTile } from '../../../components/list-kit';
import { cx, PlatformMark, PostDialog, PostDot } from '../../../components/publishing';
import { Card, ErrorBanner, Select, Skeleton } from '../../../components/ui';
import { VIDEO_STATUS } from '../../../lib/videos';
import type { VideoBrief } from '@cf/shared';
import { api, POST_STATUSES, SOCIAL_PLATFORMS, type Client, type Page, type PostStatus, type PostView, type SocialPlatform } from '../../../lib/api';
import {
  addDays, ATTENTION, canReschedule, dayKey, fmtTimeTz, fmtTz, fromZoned, IN_FLIGHT, platformName, POST_LABEL, postWhen, timeKey, usePostAction, usePosts,
  usePublishingLive, weekdayMon, zoneLabel,
} from '../../../lib/publishing';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const UUID = /^[0-9a-f-]{36}$/i;
type View = 'month' | 'week';
type StatusFilter = 'active' | PostStatus;

/** The legend's groups (FR-CAL-01): what a colour means. */
const LEGEND: { label: string; statuses: PostStatus[] }[] = [
  { label: 'Published', statuses: ['published'] },
  { label: 'Scheduled', statuses: ['scheduled'] },
  { label: 'Publishing now', statuses: ['queued', 'uploading', 'processing'] },
  { label: 'Held / needs a decision', statuses: ['held', 'needs_decision'] },
  { label: 'Failed', statuses: ['failed'] },
];

const browserTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const monthTitle = (day: string) => { const [y, m] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString([], { month: 'long', year: 'numeric', timeZone: 'UTC' }); };
const dayTitle = (day: string, opts: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric' }) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString([], { ...opts, timeZone: 'UTC' });
};

export default function CalendarPage() {
  return <Suspense fallback={<Skeleton className="h-[640px] rounded-card" />}><CalendarOrAutopilot /></Suspense>;
}

/** docs/38 §3.5: /calendar?view=autopilot shows the Autopilot series (two-week drafts view) instead of the posts calendar. */
function CalendarOrAutopilot() {
  const params = useSearchParams();
  return params.get('view') === 'autopilot' ? <AutopilotView /> : <Calendar />;
}

function Calendar() {
  const params = useSearchParams();
  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  const [clientId, setClientId] = useState(() => { const c = params.get('clientId'); return c && UUID.test(c) ? c : ''; });
  const [platform, setPlatform] = useState<'' | SocialPlatform>('');
  const [status, setStatus] = useState<StatusFilter>('active');
  const [view, setView] = useState<View>('month');
  const client = clients.data?.items.find((c) => c.id === clientId);
  // A client chosen → its timezone; otherwise the browser's (each post still sits on its own client's day).
  const tz = client?.timezone ?? browserTz();
  const today = dayKey(Date.now(), tz);
  const [cursor, setCursor] = useState(today);
  const [selected, setSelected] = useState<string | null>(null); // the day open in the agenda
  const [open, setOpen] = useState<PostView | null>(null);
  const [note, setNote] = useState<{ tone: 'ok' | 'warn' | 'bad'; text: string } | null>(null);
  const [drag, setDrag] = useState<PostView | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const live = usePublishingLive();
  const move = usePostAction();

  // The visible days: 6 weeks from the Monday before the 1st, or the week around the cursor.
  const days = useMemo(() => {
    if (view === 'week') { const start = addDays(cursor, -weekdayMon(cursor)); return Array.from({ length: 7 }, (_, i) => addDays(start, i)); }
    const first = `${cursor.slice(0, 7)}-01`;
    const start = addDays(first, -weekdayMon(first));
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [view, cursor]);
  // Fetch a day more on each side: posts of clients in other zones may land on the edge days.
  const range = useMemo(() => ({
    from: fromZoned(addDays(days[0], -1), '00:00', tz).toISOString(),
    to: fromZoned(addDays(days[days.length - 1], 2), '00:00', tz).toISOString(),
  }), [days, tz]);
  const posts = usePosts({ ...range, ...(clientId ? { clientId } : {}), ...(platform ? { platform } : {}), ...(status !== 'active' ? { status } : {}) });
  const items = useMemo(() => (posts.data ?? []).filter((p) => (status === 'active' ? p.status !== 'cancelled' : p.status === status)), [posts.data, status]);
  // docs/23 P5: scheduled videos that have no posts yet (still being made, in review, late) sit on their slot, dashed.
  const planned = useQuery({
    queryKey: ['videos', 'planned', range.from, range.to, clientId],
    enabled: status === 'active' && !platform,
    queryFn: async () => (await api<{ items: VideoBrief[] }>(`/videos?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}${clientId ? `&clientId=${clientId}` : ''}`)).data.items,
  });
  const vByDay = useMemo(() => {
    const m = new Map<string, VideoBrief[]>();
    for (const v of planned.data ?? []) {
      if (!v.slotAt || !['planned', 'producing', 'in_review', 'late', 'approved'].includes(v.status)) continue;
      // docs/35 G40: on its client's day (as posts are), not the viewer's.
      const k = dayKey(v.slotAt, v.clientTimezone ?? tz);
      m.set(k, [...(m.get(k) ?? []), v]);
    }
    return m;
  }, [planned.data, tz]);
  const byDay = useMemo(() => {
    const m = new Map<string, PostView[]>();
    for (const p of items) {
      const k = dayKey(postWhen(p), p.clientTimezone);
      m.set(k, [...(m.get(k) ?? []), p]);
    }
    for (const list of m.values()) list.sort((a, b) => postWhen(a).localeCompare(postWhen(b)));
    return m;
  }, [items]);
  const zones = new Set(items.map((p) => p.clientTimezone));
  const inRange = items.filter((p) => days.includes(dayKey(postWhen(p), p.clientTimezone)));
  const period = view === 'month' ? inRange.filter((p) => dayKey(postWhen(p), p.clientTimezone).slice(0, 7) === cursor.slice(0, 7)) : inRange;
  const nowIso = new Date().toISOString();
  const upcoming = items.filter((p) => (p.status === 'scheduled' || IN_FLIGHT.includes(p.status)) && postWhen(p) >= nowIso).sort((a, b) => postWhen(a).localeCompare(postWhen(b)));
  const attention = items.filter((p) => ATTENTION.includes(p.status));

  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(null), 6000); return () => clearTimeout(t); }, [note]);
  // docs/35 G16: alerts link to /calendar?post=<id>: jump to that post's day (in its client's timezone) and open it.
  const linked = params.get('post');
  const deepPost = useQuery({
    queryKey: ['post', linked],
    enabled: !!linked && UUID.test(linked),
    retry: false,
    queryFn: async () => (await api<PostView>(`/posts/${linked}`)).data,
  });
  const [deepDone, setDeepDone] = useState<string | null>(null);
  useEffect(() => {
    const p = deepPost.data;
    if (!p || deepDone === p.id) return;
    setDeepDone(p.id);
    const day = dayKey(postWhen(p), p.clientTimezone);
    setCursor(day);
    setSelected(day);
    setOpen(p);
  }, [deepPost.data, deepDone]);
  useEffect(() => { if (deepPost.error) setNote({ tone: 'warn', text: 'That post could not be found. It may have been cancelled or deleted.' }); }, [deepPost.error]);
  // Keep the open dialog's post fresh when the list refetches (live updates).
  useEffect(() => { if (open) { const fresh = posts.data?.find((p) => p.id === open.id); if (fresh && fresh !== open) setOpen(fresh); } }, [posts.data, open]);

  const shift = (n: number) => {
    if (view === 'week') { setCursor((c) => addDays(c, 7 * n)); return; }
    setCursor((c) => { const [y, m] = c.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + n, 1)); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-01`; });
  };
  const periodLabel = view === 'month' ? monthTitle(cursor) : `${dayTitle(days[0], { month: 'short', day: 'numeric' })} – ${dayTitle(days[6], { month: 'short', day: 'numeric', year: 'numeric' })}`;

  /** Drag-and-drop reschedule: same time on the new day, in the post's client timezone. */
  const dropOn = (p: PostView, day: string) => {
    const ptz = p.clientTimezone;
    const from = dayKey(postWhen(p), ptz);
    if (day === from) return;
    if (p.status === 'published') { setNote({ tone: 'warn', text: 'Published posts are locked and cannot be moved.' }); return; }
    if (!canReschedule(p)) { setNote({ tone: 'warn', text: `This post is ${POST_LABEL[p.status].toLowerCase()}, so its time can no longer change.` }); return; }
    if (day < dayKey(Date.now(), ptz)) { setNote({ tone: 'warn', text: 'Pick today or a later day.' }); return; }
    const at = fromZoned(day, timeKey(p.publishAt ?? postWhen(p), ptz), ptz);
    if (at.getTime() <= Date.now()) { setNote({ tone: 'warn', text: 'That time has already passed today. Open the post to pick a later time.' }); return; }
    const label = p.title || `${platformName(p.platform)} post`;
    move.mutate(
      { id: p.id, action: 'update', body: { publishAt: at.toISOString() } },
      {
        onSuccess: () => setNote({ tone: 'ok', text: `“${label}” moved to ${fmtTz(at.toISOString(), ptz)}.` }),
        onError: (e) => setNote({ tone: 'bad', text: `Could not move “${label}”: ${(e as Error).message}` }),
      },
    );
  };

  const agendaDay = selected && days.includes(selected) ? selected : days.includes(today) ? today : days.find((d) => byDay.has(d)) ?? days[0];
  const agenda = byDay.get(agendaDay) ?? [];
  const tzNote = client ? `Times in ${client.name}'s timezone: ${zoneLabel(tz)}.` : zones.size > 1 ? `Each post shows its client's local time. Today is marked in ${zoneLabel(tz)}.` : zones.size === 1 ? `Times in the client's timezone: ${zoneLabel([...zones][0])}.` : 'Times in each client\'s timezone.';
  const filtered = !!clientId || !!platform || status !== 'active';

  return (
    <>
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="mb-1 text-xs text-fg-3">Deliver</p>
          <h1 className="text-[24px] font-semibold leading-[30px] tracking-[-0.025em]">Content Calendar</h1>
          <p className="mt-1 max-w-[760px] text-base text-fg-2">Every planned and published post, on its client&apos;s local day. Drag a post to another day to reschedule it, or open it to change the time. Published posts are locked.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
        <CalendarTabs current="calendar" />
        <span className={cx('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs', live ? 'border-ok/30 text-ok' : 'border-warn/30 text-warn')} title={live ? 'Receiving live updates' : 'Reconnecting'}>
          <span className="relative flex h-1.5 w-1.5">{live && <span className="absolute inset-0 animate-ping rounded-full bg-ok opacity-60" />}<span className={cx('relative h-1.5 w-1.5 rounded-full', live ? 'bg-ok' : 'bg-warn')} /></span>
          {live ? 'Live' : 'Reconnecting…'}
        </span>
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatTile icon="calendar" tone="accent" label={`Scheduled · ${view === 'month' ? 'this month' : 'this week'}`} value={period.filter((p) => p.status === 'scheduled').length} hint={upcoming[0] ? `Next ${fmtTz(postWhen(upcoming[0]), upcoming[0].clientTimezone)}` : 'Nothing queued'} />
        <StatTile icon="check" tone="ok" label="Published" value={period.filter((p) => p.status === 'published').length} hint={view === 'month' ? `in ${monthTitle(cursor)}` : 'this week'} />
        <StatTile icon="upload" tone="accent" label="Publishing now" value={items.filter((p) => IN_FLIGHT.includes(p.status)).length} hint="Queued, uploading or processing" />
        <StatTile icon="alert" tone={attention.length ? 'warn' : 'ok'} label="Needs attention" value={attention.length} hint={attention.length ? 'Held, needs a decision or failed' : 'All clear'} />
      </div>

      {/* Toolbar */}
      <Card className="mb-4 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => shift(-1)} aria-label={view === 'month' ? 'Previous month' : 'Previous week'} className="grid h-9 w-9 place-items-center rounded-ctl border border-line-2 bg-surface text-fg-2 hover:bg-surface-2 hover:text-fg">
              <Icon name="chevron" className="h-4 w-4 rotate-180" />
            </button>
            <h2 aria-live="polite" className="min-w-[150px] px-1 text-center text-md font-semibold tracking-tight sm:min-w-[200px]">{periodLabel}</h2>
            <button type="button" onClick={() => shift(1)} aria-label={view === 'month' ? 'Next month' : 'Next week'} className="grid h-9 w-9 place-items-center rounded-ctl border border-line-2 bg-surface text-fg-2 hover:bg-surface-2 hover:text-fg">
              <Icon name="chevron" className="h-4 w-4" />
            </button>
          </div>
          <button type="button" onClick={() => { setCursor(today); setSelected(today); }} className="h-9 rounded-ctl border border-line-2 bg-surface px-3 text-sm font-medium hover:bg-surface-2">Today</button>
          <div role="radiogroup" aria-label="View" className="inline-flex h-9 items-center gap-0.5 rounded-ctl border border-line bg-surface-2 p-0.5">
            {(['month', 'week'] as const).map((v) => (
              <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)}
                className={cx('h-full rounded-[6px] px-3 text-sm capitalize transition-colors', view === v ? 'bg-surface font-medium text-fg shadow-sm' : 'text-fg-2 hover:text-fg')}>
                {v}
              </button>
            ))}
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Select aria-label="Filter by client" className="!h-9 !w-auto max-w-[220px] !text-sm" value={clientId} onChange={(e) => setClientId(e.target.value)}>
              <option value="">All clients</option>
              {clients.data?.items.filter((c) => !c.archivedAt).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            <Select aria-label="Filter by platform" className="!h-9 !w-auto !text-sm" value={platform} onChange={(e) => setPlatform(e.target.value as '' | SocialPlatform)}>
              <option value="">All platforms</option>
              {SOCIAL_PLATFORMS.map((p) => <option key={p} value={p}>{platformName(p)}</option>)}
            </Select>
            <Select aria-label="Filter by status" className="!h-9 !w-auto !text-sm" value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
              <option value="active">All but cancelled</option>
              {POST_STATUSES.map((s) => <option key={s} value={s}>{POST_LABEL[s]}</option>)}
            </Select>
            {filtered && <button type="button" onClick={() => { setClientId(''); setPlatform(''); setStatus('active'); }} className="h-9 rounded-ctl px-2 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">Clear</button>}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line pt-3">
          <ul aria-label="Legend" className="flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-fg-2">
            {LEGEND.map((l) => <li key={l.label} className="flex items-center gap-1.5"><PostDot status={l.statuses[0]} />{l.label}</li>)}
            <li className="flex items-center gap-1.5"><Icon name="lock" className="h-3 w-3" />Locked</li>
          </ul>
          <p className="flex items-center gap-1.5 text-xs text-fg-3"><Icon name="clock" className="h-3.5 w-3.5" />{tzNote}<span className="hidden md:inline"> Keyboard: open a post and use Reschedule.</span></p>
        </div>
      </Card>

      <div aria-live="polite" className="min-h-0">
        {note && (
          <p role={note.tone === 'bad' ? 'alert' : 'status'} data-testid="calendar-note" className={cx('mb-3 flex items-center gap-2 rounded-ctl border px-3 py-2 text-sm animate-pop-in', note.tone === 'ok' ? 'border-ok/30 bg-ok-soft text-fg' : note.tone === 'warn' ? 'border-warn/40 bg-warn-soft text-fg' : 'border-bad/30 bg-bad-soft text-fg')}>
            <Icon name={note.tone === 'ok' ? 'check' : 'alert'} className={cx('h-4 w-4 shrink-0', note.tone === 'ok' ? 'text-ok' : note.tone === 'warn' ? 'text-warn' : 'text-bad')} />{note.text}
          </p>
        )}
      </div>
      {posts.error && !posts.data && <ErrorBanner error={posts.error} />}

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Card className={cx('min-w-0 overflow-hidden', posts.isFetching && !posts.isLoading && 'opacity-90')}>
          <div aria-hidden className="grid grid-cols-7 border-b border-line bg-surface-2/50">
            {WEEKDAYS.map((d, i) => {
              const isToday = view === 'week' && days[i] === today;
              return (
                <div key={d} className={cx('px-1.5 py-2.5 text-center text-[11px] font-medium uppercase tracking-[0.06em] md:px-3 md:text-left', i >= 5 ? 'text-fg-3' : 'text-fg-2', isToday && 'text-accent')}>
                  {view === 'week' ? <>{d} <span className="font-mono normal-case">{Number(days[i].slice(8))}</span></> : d}
                </div>
              );
            })}
          </div>
          <ol aria-label={view === 'month' ? `Posts in ${periodLabel}` : `Posts in the week of ${periodLabel}`} className="grid grid-cols-7">
            {days.map((day, i) => {
              const ps = byDay.get(day) ?? [];
              const out = view === 'month' && day.slice(0, 7) !== cursor.slice(0, 7);
              const isToday = day === today;
              const past = day < today;
              const weekend = i % 7 >= 5;
              const isOver = over === day && !!drag;
              const isSel = agendaDay === day;
              const label = `${dayTitle(day)}${isToday ? ' (today)' : ''}: ${ps.length ? `${ps.length} post${ps.length > 1 ? 's' : ''}` : 'no posts'}`;
              return (
                <li
                  key={day}
                  data-date={day}
                  data-today={isToday || undefined}
                  onDragOver={(e) => { if (!drag) return; e.preventDefault(); e.dataTransfer.dropEffect = past ? 'none' : 'move'; if (over !== day) setOver(day); }}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === day ? null : o)); }}
                  onDrop={(e) => { e.preventDefault(); setOver(null); const p = drag; setDrag(null); if (p) dropOn(p, day); }}
                  className={cx(
                    'relative flex min-w-0 flex-col gap-1 border-line p-1 transition-colors md:p-1.5',
                    (i + 1) % 7 !== 0 && 'border-r',
                    i < days.length - 7 && 'border-b',
                    view === 'month' ? 'min-h-[64px] md:min-h-[124px]' : 'min-h-[96px] md:min-h-[360px]',
                    // One background per cell, so the classes never compete.
                    isOver ? (past ? 'bg-bad-soft outline-dashed outline-1 -outline-offset-2 outline-bad' : 'bg-accent-soft outline-dashed outline-1 -outline-offset-2 outline-accent')
                      : isToday ? 'bg-accent-soft' : out ? 'bg-surface-2/70' : weekend ? 'bg-surface-2/30' : '',
                    isSel && !isOver && 'md:shadow-[inset_0_0_0_2px_var(--line-2)]',
                  )}
                >
                  {/* Phone: the day is a button with dots; its posts open in the agenda below. */}
                  <button
                    type="button"
                    onClick={() => setSelected(day)}
                    aria-pressed={isSel}
                    aria-label={label}
                    className={cx('flex flex-1 flex-col items-center gap-1 rounded-[6px] py-0.5 md:hidden', isSel && 'bg-surface-3')}
                  >
                    <DayNumber day={day} today={isToday} out={out} />
                    <span className="flex flex-wrap justify-center gap-0.5">{ps.slice(0, 4).map((p) => <PostDot key={p.id} status={p.status} className="!h-1.5 !w-1.5" />)}</span>
                    {ps.length > 4 && <span className="text-[10px] leading-none text-fg-3">+{ps.length - 4}</span>}
                  </button>
                  {/* Tablet and up: the day number picks the day for the side panel; the posts are draggable. */}
                  <span className="hidden items-center justify-between gap-1 md:flex">
                    <button type="button" onClick={() => setSelected(day)} aria-pressed={isSel} aria-label={label} className="rounded-[6px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                      <DayNumber day={day} today={isToday} out={out} />
                    </button>
                    {ps.length > 0 && <span aria-hidden className="font-mono text-[10px] text-fg-3">{ps.length}</span>}
                  </span>
                  <ul className="hidden min-w-0 flex-col gap-1 md:flex">
                    {ps.map((p) => (
                      <li key={p.id} className="min-w-0">
                        <PostChip
                          post={p}
                          big={view === 'week'}
                          dragging={drag?.id === p.id}
                          onOpen={() => setOpen(p)}
                          onDragStart={() => setDrag(p)}
                          onDragEnd={() => { setDrag(null); setOver(null); }}
                        />
                      </li>
                    ))}
                    {(vByDay.get(day) ?? []).map((v) => (
                      <li key={v.id} className="min-w-0">
                        <Link href={`/projects/${v.projectId}/videos/${v.id}`} title={`Video #${v.seq} · ${v.title} · ${VIDEO_STATUS[v.status].label}`}
                          className={cx('flex min-w-0 items-center gap-1.5 rounded-[6px] border border-dashed px-1.5 py-0.5 text-[11px] hover:bg-surface-2', v.status === 'late' ? 'border-bad/60 text-bad' : 'border-line-2 text-fg-2')}>
                          <span className="font-mono">{v.slotAt ? fmtTimeTz(v.slotAt, tz) : ''}</span>
                          <span className="min-w-0 flex-1 truncate">#{v.seq} {v.title}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ol>
          {posts.isLoading && <p className="border-t border-line px-4 py-3 text-sm text-fg-3">Loading posts…</p>}
          {/* The API returns at most 500 posts for a date range (docs/29 §4.3); say so instead of silently hiding the rest. */}
          {(posts.data?.length ?? 0) >= 500 && (
            <p role="status" className="border-t border-line bg-warn-soft px-4 py-2 text-sm text-fg">
              Showing the first 500 posts in this period. Pick a client, platform or status above, or switch to the week view, to see the rest.
            </p>
          )}
          {!posts.isLoading && !inRange.length && (
            <div className="flex flex-col items-center border-t border-line px-4 py-8 text-center">
              <span className="grid h-11 w-11 place-items-center rounded-[12px] border border-line bg-surface-2 text-accent"><Icon name="calendar" className="h-5 w-5" /></span>
              <p className="mt-3 text-base font-medium">No posts {view === 'month' ? `in ${periodLabel}` : 'this week'}</p>
              <p className="mt-1 max-w-md text-sm text-fg-2">Publish or schedule an approved video from its project&apos;s Publish tab, or let a run with Publish post it for you.</p>
              <Link href="/projects" className="mt-3 inline-flex h-8 items-center rounded-ctl border border-line-2 px-3 text-sm hover:bg-surface-2">Open projects</Link>
            </div>
          )}
        </Card>

        {/* Wide screens: the chosen day, what's next and what needs a person. */}
        <aside className="hidden min-w-0 space-y-4 xl:sticky xl:top-20 xl:block" aria-label="Calendar side panel">
          <Card className="overflow-hidden">
            <div className="flex items-baseline justify-between gap-2 border-b border-line px-4 py-3">
              <h2 className="truncate font-semibold tracking-tight">{dayTitle(agendaDay)}</h2>
              <span className="shrink-0 text-xs text-fg-3">{agendaDay === today ? 'Today · ' : ''}{agenda.length} post{agenda.length === 1 ? '' : 's'}{(vByDay.get(agendaDay) ?? []).length ? ` · ${(vByDay.get(agendaDay) ?? []).length} planned` : ''}</span>
            </div>
            {(vByDay.get(agendaDay) ?? []).length > 0 && (
              <ul className="space-y-1 border-b border-line p-3" aria-label="Planned videos on this day">
                {(vByDay.get(agendaDay) ?? []).map((v) => (
                  <li key={v.id}>
                    <Link href={`/projects/${v.projectId}/videos/${v.id}`} className="flex items-center gap-2 rounded-ctl border border-dashed border-line-2 px-2.5 py-1.5 text-sm hover:bg-surface-2">
                      <span className="font-mono text-xs text-fg-3">{v.slotAt ? fmtTimeTz(v.slotAt, tz) : ''}</span>
                      <span className="min-w-0 flex-1 truncate">#{v.seq} {v.title}<span className="block truncate text-xs text-fg-3">{v.clientName} · {v.projectTitle}</span></span>
                      <span className={cx('shrink-0 text-xs', v.status === 'late' ? 'text-bad' : 'text-fg-3')}>{VIDEO_STATUS[v.status].label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {agenda.length ? (
              <ul className="max-h-[300px] space-y-1.5 overflow-auto p-3">{agenda.map((p) => <li key={p.id}><PostChip post={p} big onOpen={() => setOpen(p)} /></li>)}</ul>
            ) : <p className="px-4 py-6 text-center text-sm text-fg-3">No posts on this day. Click a day number to look at another.</p>}
          </Card>

          <Card className="overflow-hidden">
            <div className="flex items-baseline justify-between gap-2 border-b border-line px-4 py-3">
              <h2 className="font-semibold tracking-tight">Coming up</h2>
              <span className="text-xs text-fg-3">{upcoming.length} in view</span>
            </div>
            {upcoming.length ? (
              <ol className="divide-y divide-line">
                {upcoming.slice(0, 6).map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => setOpen(p)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-2/60">
                      <span className="w-11 shrink-0 text-center">
                        <span className="block text-[10px] uppercase tracking-[0.06em] text-fg-3">{new Date(postWhen(p)).toLocaleDateString([], { month: 'short', timeZone: p.clientTimezone })}</span>
                        <span className="block font-mono text-md font-semibold leading-5">{new Date(postWhen(p)).toLocaleDateString([], { day: 'numeric', timeZone: p.clientTimezone })}</span>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{p.title || p.projectTitle}</span>
                        <span className="flex items-center gap-1.5 truncate text-xs text-fg-3"><PlatformMark platform={p.platform} size="xs" />{fmtTimeTz(postWhen(p), p.clientTimezone)} · {p.clientName}</span>
                      </span>
                      <PostDot status={p.status} />
                    </button>
                  </li>
                ))}
              </ol>
            ) : <p className="px-4 py-6 text-center text-sm text-fg-3">Nothing scheduled in this {view}.</p>}
          </Card>

          {attention.length > 0 && (
            <Card className="overflow-hidden border-warn/40">
              <div className="flex items-baseline justify-between gap-2 border-b border-line bg-warn-soft px-4 py-3">
                <h2 className="flex items-center gap-1.5 font-semibold tracking-tight"><Icon name="alert" className="h-4 w-4 text-warn" />Needs attention</h2>
                <span className="text-xs text-fg-3">{attention.length}</span>
              </div>
              <ul className="divide-y divide-line">
                {attention.slice(0, 6).map((p) => (
                  <li key={p.id}>
                    <button type="button" onClick={() => setOpen(p)} className="flex w-full items-start gap-3 px-4 py-2.5 text-left hover:bg-surface-2/60">
                      <PlatformMark platform={p.platform} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{p.title || p.projectTitle}</span>
                        <span className={cx('block truncate text-xs', p.status === 'failed' ? 'text-bad' : 'text-warn')}>{POST_LABEL[p.status]}{p.error ? ` · ${p.error}` : p.holdReason ? ` · ${p.holdReason}` : ''}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </aside>
      </div>

      {/* Phone agenda for the chosen day. */}
      <section aria-label="Posts on the chosen day" className="mt-4 md:hidden">
        <h3 className="mb-2 text-sm font-medium text-fg-2">{dayTitle(agendaDay)}{agendaDay === today ? ' · today' : ''}</h3>
        {agenda.length ? (
          <ul className="space-y-2">
            {agenda.map((p) => <li key={p.id}><PostChip post={p} big onOpen={() => setOpen(p)} /></li>)}
          </ul>
        ) : <p className="text-sm text-fg-3">No posts on this day.</p>}
      </section>

      <PostDialog post={open} onClose={() => setOpen(null)} />
    </>
  );
}

function DayNumber({ day, today, out }: { day: string; today: boolean; out: boolean }) {
  return (
    <span className={cx(
      'grid h-6 min-w-[24px] place-items-center rounded-full px-1 font-mono text-xs tabular-nums',
      today ? 'bg-accent font-semibold text-white shadow-sm' : out ? 'text-fg-3' : 'text-fg-2',
    )}>
      {Number(day.slice(8))}
    </span>
  );
}

const CHIP_BAR: Partial<Record<PostStatus, string>> = {
  published: 'before:bg-ok', scheduled: 'before:bg-info', queued: 'before:bg-accent', uploading: 'before:bg-accent', processing: 'before:bg-accent',
  held: 'before:bg-warn', needs_decision: 'before:bg-warn', failed: 'before:bg-bad', cancelled: 'before:bg-line-2',
};

function PostChip({ post: p, big, dragging, onOpen, onDragStart, onDragEnd }: {
  post: PostView; big?: boolean; dragging?: boolean; onOpen: () => void; onDragStart?: () => void; onDragEnd?: () => void;
}) {
  const tz = p.clientTimezone;
  const when = postWhen(p);
  const locked = p.status === 'published';
  const draggable = !!onDragStart && canReschedule(p);
  const name = platformName(p.platform);
  const title = p.title || p.projectTitle;
  const attention = ATTENTION.includes(p.status);
  return (
    <button
      type="button"
      draggable={draggable}
      onDragStart={(e) => {
        if (!draggable) { e.preventDefault(); return; }
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', p.id); } catch { /* some browsers refuse */ }
        onDragStart?.();
      }}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      data-post={p.id}
      data-platform={p.platform}
      data-status={p.status}
      data-locked={locked || undefined}
      aria-label={`${fmtTimeTz(when, tz)} · ${name} · ${title} · ${p.clientName} · ${POST_LABEL[p.status]}${locked ? ', locked' : ''}. Open details`}
      title={`${title}\n${name} · ${p.accountName} · ${p.clientName}\n${fmtTz(when, tz)} · ${POST_LABEL[p.status]}${p.holdReason ? `\n${p.holdReason}` : ''}${p.error ? `\n${p.error}` : ''}`}
      className={cx(
        'relative flex w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-[7px] border text-left transition-[background-color,box-shadow] before:absolute before:inset-y-0 before:left-0 before:w-[3px] hover:shadow-sm',
        CHIP_BAR[p.status],
        big ? 'py-1.5 pl-2.5 pr-2 text-sm' : 'py-[3px] pl-1.5 pr-1.5 text-[11.5px]',
        draggable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
        dragging && 'opacity-40',
        locked ? 'border-line bg-surface text-fg-2'
          : p.status === 'failed' ? 'border-bad/40 bg-bad-soft text-fg'
          : attention ? 'border-warn/50 bg-warn-soft text-fg'
          : IN_FLIGHT.includes(p.status) ? 'border-accent/40 bg-accent-soft text-fg'
          : p.status === 'cancelled' ? 'border-dashed border-line text-fg-3 line-through'
          : 'border-line bg-surface text-fg hover:bg-surface-2',
      )}
    >
      <PlatformMark platform={p.platform} size={big ? 'sm' : 'xs'} />
      <span className="shrink-0 font-mono tabular-nums text-fg-2">{fmtTimeTz(when, tz).replace(/\s?(AM|PM)$/i, (m) => m.trim().toLowerCase()[0])}</span>
      <span className="min-w-0 flex-1 truncate">{title}{big && <span className="block truncate text-xs text-fg-3">{p.accountName} · {p.clientName}</span>}</span>
      {locked ? <Icon name="lock" className="h-3 w-3 shrink-0 text-fg-3" /> : <PostDot status={p.status} className="!h-1.5 !w-1.5" />}
    </button>
  );
}
