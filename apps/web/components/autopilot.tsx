'use client';
// docs/38 §3.5 Autopilot series (prototype "Autopilot"): one posting schedule as a series that runs itself. Left: the
// series (client, platforms, on/off), days, posting times in the client's zone (kept as wall-clock time), where topics
// come from, the learning-loop best-time tip and the rules. Right: two weeks of slots with each draft's status, how
// many drafts wait, and "Approve week" — one approval for a week of drafts, never a post nobody reviewed.
import type { AutopilotDay, AutopilotSlot, AutopilotWeek, ScheduleSlot, TopicSource } from '@cf/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { atLeast, ApiError } from '../lib/api';
import {
  addDays, cellDate, fmtLift, rangeLabel, scheduleBody, slotDays, STATUS_DOT, STATUS_TONE, statusLabel, toggleDay, TOPIC_FROM_LABEL, TOPIC_SOURCE_OPTIONS, useApplyBestTime,
  useApproveWeek, useAutopilotSchedules, useAutopilotWeeks, useBestTime, useDismissBestTime, useSaveAutopilot, WEEK_ORDER,
} from '../lib/autopilot';
import { useSchedule, useScheduleSwitch } from '../lib/schedule';
import { useMe } from '../lib/session';
import { confirmDialog } from './confirm';
import { Icon } from './icons';
import { cx } from './list-kit';
import { PlatformMark } from './publishing';
import { Button, Card, ErrorBanner, Input, PLATFORM_LABEL, Select, Skeleton } from './ui';

/** Calendar / Autopilot switch shown in both page headers. */
export function CalendarTabs({ current }: { current: 'calendar' | 'autopilot' }) {
  const tabs = [{ id: 'calendar', label: 'Calendar', href: '/calendar', icon: 'calendar' as const }, { id: 'autopilot', label: 'Autopilot', href: '/calendar?view=autopilot', icon: 'zap' as const }];
  return (
    <nav aria-label="Calendar views" className="inline-flex h-9 items-center gap-0.5 rounded-ctl border border-line bg-surface-2 p-0.5">
      {tabs.map((t) => (
        <Link key={t.id} href={t.href} aria-current={current === t.id ? 'page' : undefined}
          className={cx('inline-flex h-full items-center gap-1.5 rounded-[6px] px-3 text-sm transition-colors', current === t.id ? 'bg-surface font-medium text-fg shadow-sm' : 'text-fg-2 hover:text-fg')}>
          <Icon name={t.icon} className="h-3.5 w-3.5" />{t.label}
        </Link>
      ))}
    </nav>
  );
}

export function AutopilotView() {
  const params = useSearchParams();
  const router = useRouter();
  const list = useAutopilotSchedules();
  const items = list.data ?? [];
  const wanted = params.get('schedule');
  const current = items.find((x) => x.id === wanted) ?? items[0] ?? null;
  const pick = (id: string) => router.replace(`/calendar?view=autopilot&schedule=${id}`, { scroll: false });

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="mb-1 text-xs text-fg-3">Deliver</p>
          <h1 className="text-[24px] font-semibold leading-[30px] tracking-[-0.025em]">Autopilot series</h1>
          <p className="mt-1 max-w-[760px] text-base text-fg-2">Set it once. Each draft is made ahead of its slot and waits for your approval: one click approves a whole week.</p>
        </div>
        <CalendarTabs current="autopilot" />
      </div>
      {list.isLoading ? (
        <div className="flex flex-wrap gap-6"><Skeleton className="h-[520px] min-w-0 flex-[1_1_320px] rounded-card" /><Skeleton className="h-[520px] min-w-0 flex-[999_1_620px] rounded-card" /></div>
      ) : list.error ? <ErrorBanner error={list.error} />
        : !current ? (
          <Card className="flex flex-col items-center gap-3 px-6 py-14 text-center">
            <span className="grid h-11 w-11 place-items-center rounded-full bg-accent-soft text-accent"><Icon name="zap" className="h-5 w-5" /></span>
            <h2 className="text-md font-semibold">No series yet</h2>
            <p className="max-w-[460px] text-base text-fg-2">A series is a project with a posting schedule. Open a project, set up its posting schedule, and its drafts show up here week by week.</p>
            <Link href="/projects" className="inline-flex h-9 items-center rounded-ctl bg-ink px-3.5 text-base font-medium text-ink-fg hover:opacity-90">Choose a project</Link>
          </Card>
        ) : <Series key={current.id} item={current} all={items} onPick={pick} />}
    </>
  );
}

type Item = NonNullable<ReturnType<typeof useAutopilotSchedules>['data']>[number];

function Series({ item, all, onPick }: { item: Item; all: Item[]; onPick: (id: string) => void }) {
  const me = useMe();
  const sched = useSchedule(item.projectId);
  const s = sched.data?.schedule ?? null;
  const save = useSaveAutopilot(item.projectId);
  const sw = useScheduleSwitch(item.projectId);
  const [slots, setSlots] = useState<ScheduleSlot[]>(item.slots);
  const [source, setSource] = useState<TopicSource>(item.topicSource);
  useEffect(() => { if (s) { setSlots(s.slots); setSource(s.topicSource ?? 'backlog'); } }, [s]);
  const dirty = !!s && (JSON.stringify(slots) !== JSON.stringify(s.slots) || source !== (s.topicSource ?? 'backlog'));
  const days = slotDays(slots);
  const platforms = [...new Set((s?.slots ?? item.slots).flatMap((x) => x.platforms))];
  const fallback = { time: slots[0]?.time ?? '09:00', platforms: (platforms.length ? platforms : ['youtube']) as ScheduleSlot['platforms'] };
  const canEdit = atLeast(me.data?.role, 'editor');
  const status = !s ? null : s.enabled ? 'on' : s.pausedReason ? 'paused' : 'off';
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const blockers = save.error instanceof ApiError ? (save.error.details as { blockers?: string[] } | undefined)?.blockers : undefined;

  const onSave = () => { if (s) save.mutate({ body: scheduleBody(s, { slots, topicSource: source }), version: s.version }); };

  return (
    <div className="flex flex-wrap items-start gap-6">
      <Card className="flex min-w-0 flex-[1_1_320px] flex-col gap-5 p-5">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="ap-series" className="text-sm font-medium">Series</label>
          {all.length > 1 ? (
            <Select id="ap-series" value={item.id} onChange={(e) => onPick(e.target.value)} className="!h-11">
              {all.map((x) => <option key={x.id} value={x.id}>{x.projectTitle} · {x.clientName}{x.waiting ? ` (${x.waiting} waiting)` : ''}</option>)}
            </Select>
          ) : <Input id="ap-series" readOnly value={item.projectTitle} className="!h-11" />}
          <span className="flex flex-wrap items-center gap-1.5 text-xs text-fg-3">
            Client: <span className="text-fg-2">{item.clientName}</span> ·
            {platforms.map((p) => <span key={p} className="inline-flex items-center gap-1"><PlatformMark platform={p} size="xs" />{PLATFORM_LABEL[p] ?? p}</span>)}
          </span>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium', status === 'on' ? 'bg-ok-soft text-ok' : status === 'paused' ? 'bg-warn-soft text-warn' : 'bg-surface-2 text-fg-2')}>
              <span className={cx('h-1.5 w-1.5 rounded-full', status === 'on' ? 'bg-ok' : status === 'paused' ? 'bg-warn' : 'bg-fg-3')} />
              {status === 'on' ? 'Running' : status === 'paused' ? 'Paused' : 'Off'}
            </span>
            {s && canEdit && <Button variant="ghost" className="!h-8 !px-2 text-sm" disabled={sw.isPending || dirty} title={dirty ? 'Save your changes first' : undefined} onClick={() => sw.mutate(!s.enabled)}>{s.enabled ? 'Pause' : 'Turn on'}</Button>}
            <Link href={`/projects/${item.projectId}`} className="ml-auto text-sm text-fg-2 underline-offset-2 hover:text-fg hover:underline">All settings</Link>
          </div>
          {status === 'paused' && <p className="text-xs text-warn">{s!.pausedReason}</p>}
          <ErrorBanner error={sw.error} />
        </div>

        <fieldset className="m-0 border-0 p-0" disabled={!canEdit}>
          <legend className="mb-2 text-sm font-medium">Days</legend>
          <div className="flex flex-wrap gap-1.5">
            {WEEK_ORDER.map((d) => {
              const on = days.includes(d.day);
              return (
                <button key={d.day} type="button" aria-pressed={on} aria-label={d.full} onClick={() => setSlots(toggleDay(slots, d.day, fallback))}
                  className={cx('h-11 w-12 rounded-ctl border text-sm font-semibold transition-colors disabled:opacity-60', on ? 'border-ink bg-ink text-ink-fg' : 'border-line-2 bg-surface text-fg hover:bg-surface-2')}>
                  {d.short}
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium" id="ap-time-h">Time</span>
          {slots.length === 0 ? <p className="text-sm text-fg-3">Pick at least one day to add a posting time.</p> : (
            <ul aria-labelledby="ap-time-h" className="flex flex-col gap-1.5">
              {slots.map((x, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2 text-base">
                  <Input type="time" aria-label={`Posting time ${i + 1}`} className="!h-10 !w-[120px] font-mono" value={x.time} disabled={!canEdit}
                    onChange={(e) => setSlots(slots.map((y, k) => (k === i ? { ...y, time: e.target.value } : y)))} />
                  {slots.length > 1 && <span className="text-xs text-fg-3">{WEEK_ORDER.filter((d) => x.days.includes(d.day)).map((d) => d.short).join(' ')}</span>}
                </li>
              ))}
            </ul>
          )}
          <span className="text-base"><b className="font-medium">{s?.timezone ?? item.timezone}</b>, the client&apos;s time zone</span>
          <span className="text-xs text-fg-3">Kept as wall-clock time, so it doesn&apos;t shift when a zone changes its clocks.</span>
          {fe.slots && <span className="text-sm text-bad">{fe.slots}</span>}
        </div>

        <BestTimeTip scheduleId={item.id} projectId={item.projectId} canEdit={canEdit && !dirty} />

        <div role="radiogroup" aria-labelledby="ap-src-h" className="flex flex-col gap-2">
          <span id="ap-src-h" className="text-sm font-medium">Topics when the queue is empty</span>
          <div className="grid grid-cols-3 gap-1 rounded-ctl border border-line bg-surface-2 p-0.5">
            {TOPIC_SOURCE_OPTIONS.map((o) => (
              <button key={o.id} type="button" role="radio" aria-checked={source === o.id} disabled={!canEdit} onClick={() => setSource(o.id)}
                className={cx('min-h-9 rounded-[6px] px-2 text-sm leading-tight', source === o.id ? 'bg-surface font-medium text-fg shadow-sm' : 'text-fg-2 hover:text-fg')}>{o.label}</button>
            ))}
          </div>
          <span className="text-xs text-fg-3">From {TOPIC_SOURCE_OPTIONS.find((o) => o.id === source)!.hint}.{s?.topicQueue.length ? ` ${s.topicQueue.length} queued topic${s.topicQueue.length === 1 ? '' : 's'} go first.` : ''}</span>
        </div>

        {dirty && (
          <div className="flex flex-wrap items-center gap-2 rounded-ctl border border-accent/40 bg-accent-soft px-3 py-2">
            <span className="mr-auto text-sm">Unsaved changes</span>
            <Button variant="ghost" className="!h-8" onClick={() => { if (s) { setSlots(s.slots); setSource(s.topicSource ?? 'backlog'); save.reset(); } }}>Reset</Button>
            <Button className="!h-8" disabled={save.isPending || !slots.length} onClick={onSave}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          </div>
        )}
        {blockers?.map((b) => <p key={b} role="alert" className="flex gap-2 rounded-ctl bg-bad-soft px-3 py-2 text-sm text-bad"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{b}</p>)}
        {!blockers && !Object.keys(fe).length && <ErrorBanner error={save.error} />}

        {s && (
          <ul className="flex flex-col gap-2 border-t border-line pt-4 text-sm text-fg-2">
            <li><b className="font-medium text-fg">Drafts:</b> made {s.leadHours} hours before each slot{s.dailyBudgetCap !== null ? `, within $${s.dailyBudgetCap.toFixed(2)} of AI a day` : ''}</li>
            <li><b className="font-medium text-fg">Topics:</b> {source === 'backlog' ? 'from the idea backlog' : source === 'opportunities' ? 'from intel opportunities, never the same twice in 60 days' : 'intel opportunities and the idea backlog in turn, never the same twice in 60 days'}</li>
            <li><b className="font-medium text-fg">Approves:</b> {s.approvalMode === 'client' ? 'the client, from a review link' : 'your team'}{s.autoApprove ? '; auto-approve when every quality check passes' : ''}</li>
            <li><b className="font-medium text-fg">If nobody approves:</b> {s.lateDefault === 'skip' ? 'the slot is skipped' : `it waits up to ${s.lateMaxHours} h for a post-late decision, then is skipped`}; never posted unreviewed</li>
          </ul>
        )}
      </Card>

      <WeekGrid scheduleId={item.id} projectId={item.projectId} canApprove={atLeast(me.data?.role, 'admin')} />
    </div>
  );
}

function BestTimeTip({ scheduleId, projectId, canEdit }: { scheduleId: string; projectId: string; canEdit: boolean }) {
  const q = useBestTime(scheduleId);
  const apply = useApplyBestTime(scheduleId, projectId);
  const dismiss = useDismissBestTime(scheduleId, projectId);
  const h = q.data?.hint;
  if (q.isLoading) return <Skeleton className="h-[92px] rounded-card" />;
  if (!h) {
    const st = q.data?.state;
    if (st?.status === 'applied' && apply.isSuccess) return <p role="status" className="flex items-center gap-2 rounded-card border border-ok/30 bg-ok-soft px-3.5 py-3 text-sm"><Icon name="check" className="h-4 w-4 text-ok" />Moved to {st.time}. New drafts use the new time.</p>;
    return q.data?.why ? <p className="flex gap-2 text-xs text-fg-3"><Icon name="spark" className="mt-0.5 h-3.5 w-3.5 shrink-0" />Learning loop: {q.data.why}</p> : null;
  }
  return (
    <div className="flex flex-col gap-2.5 rounded-card border border-accent/30 bg-accent-soft p-3.5">
      <p className="text-sm leading-relaxed">
        <b className="font-semibold">Learning loop:</b> this client&apos;s posts at {h.time} got <b className="font-semibold">{fmtLift(h.lift)}</b> the views of {h.fromSample ? h.fromTime : 'their other posts'} over the last {h.lookbackDays} days
        <span className="text-fg-2"> ({h.bucketSample} of {h.sample} posts).</span>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" className="!h-10" disabled={!canEdit || apply.isPending} title={!canEdit ? 'Save your changes first' : undefined} onClick={() => apply.mutate()}>
          <Icon name="clock" className="h-3.5 w-3.5" />{apply.isPending ? 'Moving…' : `Move ${h.fromTime} to ${h.time}`}
        </Button>
        <Button variant="ghost" className="!h-10" disabled={!canEdit || dismiss.isPending} onClick={() => dismiss.mutate()}>Not now</Button>
      </div>
      <ErrorBanner error={apply.error ?? dismiss.error} />
    </div>
  );
}

function WeekGrid({ scheduleId, projectId, canApprove }: { scheduleId: string; projectId: string; canApprove: boolean }) {
  const [from, setFrom] = useState<string | null>(null);
  const q = useAutopilotWeeks(scheduleId, from, 2);
  const approve = useApproveWeek(scheduleId, projectId);
  const [note, setNote] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(null), 8000); return () => clearTimeout(t); }, [note]);
  const data = q.data;
  const waiting = data ? data.weeks.reduce((n, w) => n + w.waiting, 0) : 0;
  const weeksToApprove = useMemo(() => (data?.weeks ?? []).map((w, i) => ({ w, n: i + 1 })).filter((x) => x.w.waiting > 0), [data]);

  const onApprove = async (w: AutopilotWeek, n: number) => {
    const ok = await confirmDialog({
      title: `Approve week ${n}?`,
      body: `${w.waiting} draft${w.waiting === 1 ? '' : 's'} of ${rangeLabel(w.weekStart, w.weekEnd)} will be approved and posted at their slots. Each approval is recorded under your name.`,
      confirmLabel: `Approve ${w.waiting}`, icon: 'check',
    });
    if (!ok) return;
    approve.mutate(w.weekStart, {
      onSuccess: (r) => setNote({
        tone: r.failed.length ? 'warn' : 'ok',
        text: `Week ${n}: ${r.approved} approved${r.failed.length ? `, ${r.failed.length} could not be (${r.failed[0]!.reason})` : ''}${r.late ? `, ${r.late} past ${r.late === 1 ? 'its' : 'their'} slot need a post-late decision` : ''}.`,
      }),
    });
  };

  return (
    <section aria-labelledby="ap-cal-h" className="flex min-w-0 flex-[999_1_620px] flex-col gap-4 rounded-card border border-line bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Previous two weeks" onClick={() => setFrom(addDays(data?.from ?? new Date().toISOString().slice(0, 10), -14))} className="grid h-9 w-9 place-items-center rounded-ctl border border-line-2 text-fg-2 hover:bg-surface-2 hover:text-fg">
            <Icon name="chevron" className="h-4 w-4 rotate-180" />
          </button>
          <h2 id="ap-cal-h" aria-live="polite" className="min-w-[180px] px-1 text-center text-md font-semibold tracking-tight">{data ? rangeLabel(data.from, data.to) : '…'}</h2>
          <button type="button" aria-label="Next two weeks" onClick={() => setFrom(addDays(data?.from ?? new Date().toISOString().slice(0, 10), 14))} className="grid h-9 w-9 place-items-center rounded-ctl border border-line-2 text-fg-2 hover:bg-surface-2 hover:text-fg">
            <Icon name="chevron" className="h-4 w-4" />
          </button>
          {from && <button type="button" onClick={() => setFrom(null)} className="ml-1 h-9 rounded-ctl px-2 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">This week</button>}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-fg-2" aria-live="polite">{!data ? '' : waiting ? `${waiting} draft${waiting === 1 ? '' : 's'} wait${waiting === 1 ? 's' : ''} for you` : 'Nothing waits for you'}</span>
          {weeksToApprove.map(({ w, n }) => (
            <Button key={w.weekStart} variant="ok" className="!h-11 px-4" disabled={!canApprove || approve.isPending} title={!canApprove ? 'Only an admin or owner can approve videos' : undefined} onClick={() => onApprove(w, n)}>
              <Icon name="check" className="h-4 w-4" />Approve week {n}
            </Button>
          ))}
        </div>
      </div>
      {note && <p role="status" className={cx('flex items-center gap-2 rounded-ctl border px-3 py-2 text-sm animate-pop-in', note.tone === 'ok' ? 'border-ok/30 bg-ok-soft' : 'border-warn/40 bg-warn-soft')}><Icon name={note.tone === 'ok' ? 'check' : 'alert'} className={cx('h-4 w-4 shrink-0', note.tone === 'ok' ? 'text-ok' : 'text-warn')} />{note.text}</p>}
      <ErrorBanner error={approve.error ?? (q.data ? null : q.error)} />
      {!canApprove && waiting > 0 && <p className="text-xs text-fg-3">Approving is for admins and owners; ask one to approve the week, or open a draft to review it.</p>}

      <div className="-mx-1 overflow-x-auto px-1 pb-1" tabIndex={0} aria-label="Two-week schedule, scrolls sideways on small screens">
        <div className="grid min-w-[700px] grid-cols-7 gap-2">
          {WEEK_ORDER.map((d) => <span key={d.day} aria-hidden className="px-1 text-xs font-semibold text-fg-3">{d.short}</span>)}
          {!data ? Array.from({ length: 14 }, (_, i) => <Skeleton key={i} className="h-[132px] rounded-card" />)
            : data.weeks.flatMap((w, wi) => w.days.map((day, di) => <DayCell key={day.date} day={day} week={wi} first={wi === 0 && di === 0} projectId={projectId} />))}
        </div>
      </div>
      {data && (
        <ul aria-label="Legend" className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line pt-3 text-xs text-fg-2">
          {(['topic_picked', 'draft_ready', 'scheduled', 'posted', 'skipped'] as const).map((st) => <li key={st} className="flex items-center gap-1.5"><span className={cx('h-2 w-2 rounded-full', STATUS_DOT[st])} />{statusLabel(st)}</li>)}
          <li className="flex items-center gap-1.5"><span className="h-2 w-3 rounded-[3px] border border-dashed border-fg-3" />Not made yet (topic may change)</li>
        </ul>
      )}
    </section>
  );
}

function DayCell({ day, week, first, projectId }: { day: AutopilotDay; week: number; first: boolean; projectId: string }) {
  const full = WEEK_ORDER.find((d) => d.day === day.weekday)!.full;
  return (
    <div className={cx('flex min-h-[132px] flex-col gap-1.5 rounded-card p-2', week === 0 ? 'bg-surface-2/60' : 'bg-surface-2', day.past && 'opacity-70', day.today && 'ring-2 ring-accent/60')}>
      <span className="font-mono text-xs text-fg-3"><span className="sr-only">{full} </span>{cellDate(day.date, first)}{day.today && <span className="ml-1 font-sans font-medium text-accent">Today</span>}</span>
      {day.slots.map((x) => <SlotCard key={x.at} slot={x} projectId={projectId} />)}
    </div>
  );
}

function SlotCard({ slot, projectId }: { slot: AutopilotSlot; projectId: string }) {
  const title = slot.video?.title ?? slot.topic ?? (slot.topicFrom === 'research' ? 'Topic researched on the brief' : 'No video');
  const body = (
    <>
      <span className={cx('line-clamp-3 text-xs font-semibold leading-snug', slot.predicted && 'font-medium italic text-fg-2')}>{title}</span>
      <span className="flex items-center gap-1 font-mono text-[11px] text-fg-3">{slot.time}<span className="flex gap-0.5">{slot.platforms.map((p) => <PlatformMark key={p} platform={p} size="xs" />)}</span></span>
      <span className={cx('self-start rounded-full px-2 py-0.5 text-[11px] font-semibold', STATUS_TONE[slot.status])}>{statusLabel(slot.status)}</span>
      {slot.topicFrom && <span className="text-[10px] leading-tight text-fg-3">{slot.predicted ? 'Next up · ' : ''}{TOPIC_FROM_LABEL[slot.topicFrom]}</span>}
    </>
  );
  const cls = cx('flex flex-col gap-1.5 rounded-ctl border bg-surface p-2', slot.predicted ? 'border-dashed border-line-2' : 'border-line');
  const label = `${slot.time}, ${statusLabel(slot.status)}: ${title}${slot.video?.statusReason && slot.status === 'skipped' ? `. ${slot.video.statusReason}` : ''}`;
  return slot.video
    ? <Link href={`/projects/${projectId}/videos/${slot.video.id}`} aria-label={label} title={slot.video.statusReason ?? undefined} className={cx(cls, 'transition-colors hover:border-accent/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent')}>{body}</Link>
    : <div aria-label={label} role="group" className={cls}>{body}</div>;
}
