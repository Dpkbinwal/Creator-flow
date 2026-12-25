'use client';
// The project's posting schedule (docs/23 §4.1, ADR-013): posting times × weekdays × platforms, topics to use first,
// who approves, auto-approve, what happens to a late video, plus what the plan allows and the next 7 days of slots.
import { MAX_VIDEOS_PER_CLIENT_PER_DAY, slotsPerWeekday, WEEKDAYS, type PostingScheduleBody, type ScheduleSlot, type ScheduleView } from '@cf/shared';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ApiError, type Project } from '../lib/api';
import { useSaveSchedule, useSchedule, useSchedulePreview, useScheduleSwitch } from '../lib/schedule';
import { Icon } from './icons';
import { cx, fmtAgo } from './list-kit';
import { PlatformMark } from './publishing';
import { Button, Card, ErrorBanner, Field, Input, PLATFORM_LABEL, Select, Skeleton, Textarea } from './ui';
import { VideoStatusBadge } from './videos';

const DAY_LETTER = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const PLATFORMS = ['youtube', 'instagram', 'facebook', 'threads'] as const;
type Draft = Omit<PostingScheduleBody, 'topicQueue'> & { topics: string };

const toDraft = (v: ScheduleView): Draft => {
  const b = v.schedule ?? v.defaults;
  return {
    enabled: b.enabled, timezone: b.timezone, slots: b.slots, accountIds: b.accountIds, startDate: b.startDate, endDate: b.endDate, leadHours: b.leadHours,
    topicSource: b.topicSource ?? 'backlog', approvalMode: b.approvalMode, autoApprove: b.autoApprove, lateDefault: b.lateDefault, lateMaxHours: b.lateMaxHours, dailyBudgetCap: b.dailyBudgetCap,
    topics: (b.topicQueue ?? []).join('\n'),
  };
};
const toBody = (d: Draft): PostingScheduleBody => ({ ...d, topicQueue: d.topics.split('\n').map((t) => t.trim()).filter((t) => t.length >= 3) });

function useTimezones(current: string) {
  return useMemo(() => {
    let all: string[] = [];
    try { all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? []; } catch { /* old browser */ }
    return [...new Set([current, 'UTC', 'Asia/Kolkata', ...all])];
  }, [current]);
}

export function PostingScheduleCard({ project }: { project: Project }) {
  const q = useSchedule(project.id);
  const save = useSaveSchedule(project.id);
  const sw = useScheduleSwitch(project.id);
  const [d, setD] = useState<Draft | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (q.data) setD(toDraft(q.data)); }, [q.data]);
  const zones = useTimezones(d?.timezone ?? 'UTC');
  const preview = useSchedulePreview(project.id, 7, !!q.data?.schedule);

  if (q.isLoading || !d) return <Skeleton className="h-[120px] rounded-card" />;
  if (q.error) return <ErrorBanner error={q.error} />;
  const v = q.data!;
  const s = v.schedule;
  const dirty = JSON.stringify(toBody(d)) !== JSON.stringify(toBody(toDraft(v)));
  const set = (p: Partial<Draft>) => { setD({ ...d, ...p }); if (save.isSuccess || save.isError) save.reset(); };
  const setSlot = (i: number, p: Partial<ScheduleSlot>) => set({ slots: d.slots.map((x, k) => (k === i ? { ...x, ...p } : x)) });
  const perDay = slotsPerWeekday(d.slots);
  const busiest = Math.max(0, ...perDay);
  const perMonth = Math.round((perDay.reduce((x, y) => x + y, 0) * 30) / 7);
  const cap = v.capacity.perClientPerDay;
  // The server's blockers describe the SAVED schedule: show them only while the form matches it; a refused save shows its own.
  const refused = save.error instanceof ApiError ? (save.error.details as { blockers?: string[] } | undefined)?.blockers : undefined;
  const blockers = refused ?? (dirty ? [] : v.capacity.blockers);
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const state = !s ? 'none' : s.enabled ? 'on' : s.pausedReason ? 'paused' : 'off';

  return (
    <Card className="overflow-hidden" aria-labelledby="sched-h">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3.5">
        <span className={cx('grid h-9 w-9 place-items-center rounded-ctl', state === 'on' ? 'bg-ok/15 text-ok' : state === 'paused' ? 'bg-warn-soft text-warn' : 'bg-surface-2 text-fg-3')}><Icon name="calendar" className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <h2 id="sched-h" className="font-semibold tracking-tight">Posting schedule</h2>
          <p className="text-sm text-fg-3">
            {state === 'on' ? <>On · {busiest} video{busiest === 1 ? '' : 's'} on the busiest day · about {perMonth} a month{s?.lastPlannedAt ? <> · planned {fmtAgo(s.lastPlannedAt)}</> : null}</>
              : state === 'paused' ? <span className="text-warn">Paused: {s!.pausedReason}</span>
              : state === 'off' ? 'Off. Turn it on to make and post videos at these times by itself.'
              : 'Post videos at fixed times every day. CreatorFlow makes each one ahead of its slot.'}
          </p>
        </div>
        {s && <Button variant={s.enabled ? 'secondary' : 'primary'} disabled={sw.isPending || dirty} title={dirty ? 'Save your changes first' : undefined} onClick={() => sw.mutate(!s.enabled)}>{s.enabled ? 'Pause' : 'Turn on'}</Button>}
        <Button variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close' : s ? 'Edit' : 'Set up'}</Button>
      </div>
      <ErrorBanner error={sw.error} />

      {s && preview.data && !open && <NextSlots projectId={project.id} data={preview.data} />}

      {open && (
        <form className="space-y-5 px-5 py-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ body: toBody(d), version: s?.version ?? null }); }}>
          <section aria-label="Posting times" className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-medium">Posting times</h3>
              <span className={cx('text-xs', busiest > cap ? 'text-bad' : 'text-fg-3')}>Busiest day {busiest} of {cap} allowed for this client{cap < MAX_VIDEOS_PER_CLIENT_PER_DAY ? ` (max ${MAX_VIDEOS_PER_CLIENT_PER_DAY} on higher plans)` : ''}</span>
            </div>
            {d.slots.length === 0 && <p className="rounded-ctl border border-dashed border-line-2 px-3 py-4 text-center text-sm text-fg-2">No posting times yet. Add one, e.g. 09:00 every day on Instagram and YouTube.</p>}
            <ul className="space-y-2">
              {d.slots.map((x, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2 rounded-ctl border border-line-2 p-2">
                  <Input aria-label={`Time ${i + 1}`} type="time" className="!h-9 !w-[118px]" value={x.time} onChange={(e) => setSlot(i, { time: e.target.value })} />
                  <div role="group" aria-label={`Days for ${x.time}`} className="flex gap-0.5">
                    {DAY_LETTER.map((l, day) => {
                      const on = x.days.includes(day);
                      return <button key={day} type="button" aria-pressed={on} aria-label={WEEKDAYS[day]} title={WEEKDAYS[day]} onClick={() => setSlot(i, { days: on ? x.days.filter((y) => y !== day) : [...x.days, day].sort() })}
                        className={cx('h-8 w-7 rounded-[6px] text-xs font-medium', on ? 'bg-fg text-bg' : 'bg-surface-2 text-fg-3 hover:text-fg')}>{l}</button>;
                    })}
                  </div>
                  <div role="group" aria-label={`Platforms for ${x.time}`} className="flex gap-1">
                    {PLATFORMS.map((p) => {
                      const on = x.platforms.includes(p);
                      return <button key={p} type="button" aria-pressed={on} title={PLATFORM_LABEL[p]} aria-label={PLATFORM_LABEL[p]} onClick={() => setSlot(i, { platforms: on ? x.platforms.filter((y) => y !== p) : [...x.platforms, p] })}
                        className={cx('grid h-8 w-8 place-items-center rounded-[6px] border', on ? 'border-accent bg-accent-soft' : 'border-line-2 opacity-50 grayscale hover:opacity-100')}><PlatformMark platform={p} size="xs" /></button>;
                    })}
                  </div>
                  <button type="button" className="ml-auto grid h-8 w-8 place-items-center rounded-[6px] text-fg-3 hover:bg-surface-2 hover:text-bad" aria-label={`Remove ${x.time}`} onClick={() => set({ slots: d.slots.filter((_, k) => k !== i) })}><Icon name="trash" className="h-3.5 w-3.5" /></button>
                </li>
              ))}
            </ul>
            <Button type="button" variant="secondary" disabled={d.slots.length >= 6} onClick={() => set({ slots: [...d.slots, { time: d.slots.length ? nextTime(d.slots[d.slots.length - 1]!.time) : '09:00', days: EVERY_DAY, platforms: (project.platforms.length ? project.platforms : ['youtube']) as ScheduleSlot['platforms'] }] })}>
              <Icon name="plus" className="h-3.5 w-3.5" />Add a posting time
            </Button>
          </section>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Timezone" error={fe.timezone}><Select value={d.timezone} onChange={(e) => set({ timezone: e.target.value })}>{zones.map((z) => <option key={z} value={z}>{z}</option>)}</Select></Field>
            <Field label="Start" error={fe.startDate}><Input type="date" value={d.startDate} onChange={(e) => set({ startDate: e.target.value })} /></Field>
            <Field label="End (optional)" error={fe.endDate}><Input type="date" value={d.endDate ?? ''} onChange={(e) => set({ endDate: e.target.value || null })} /></Field>
          </div>

          <Field label="Topics to use first (one per line)" error={fe.topicQueue} hint="Each new video takes the next topic. When the list is empty, the topic comes from the source below.">
            <Textarea rows={3} value={d.topics} placeholder={'Diwali offer: 20% off mixers\nCustomer review: the 5-in-1 mixer'} onChange={(e) => set({ topics: e.target.value })} />
          </Field>

          <Field group label="When the list is empty, topics come from" hint={d.topicSource === 'backlog' ? 'Ideas researched on the project brief (researched by the run when none are left).' : d.topicSource === 'opportunities' ? "The client's best intel opportunities, never the same one twice in 60 days; then the idea backlog." : 'Intel opportunities and backlog ideas in turn, each filling in when the other runs out.'}>
            <Segmented value={d.topicSource} onChange={(x) => set({ topicSource: x as Draft['topicSource'] })} options={[['backlog', 'Idea backlog'], ['opportunities', 'Intel opportunities'], ['both', 'Both']]} />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field group label="Who approves">
              <Segmented value={d.approvalMode} onChange={(x) => set({ approvalMode: x as Draft['approvalMode'] })} options={[['team', 'A team member'], ['client', 'The client']]} />
            </Field>
            <Field group label="Auto-approve" hint="Approves a video when every quality check passed. A warning or failure always goes to a person.">
              <Switch on={d.autoApprove} onChange={(x) => set({ autoApprove: x })} label={d.autoApprove ? 'On' : 'Off'} />
            </Field>
            <Field group label="A video that misses its slot" hint="The client and the team can still choose Post late or Skip for each late video.">
              <Segmented value={d.lateDefault} onChange={(x) => set({ lateDefault: x as Draft['lateDefault'] })} options={[['post_late', 'Post late'], ['skip', 'Skip it']]} />
            </Field>
            <Field label="Skip a late video after (hours)" error={fe.lateMaxHours}><Input type="number" min={1} max={168} value={d.lateMaxHours} onChange={(e) => set({ lateMaxHours: Number(e.target.value) })} /></Field>
            <Field label="Start making each video (hours before its slot)" error={fe.leadHours} hint="Time for the run and for approval."><Input type="number" min={1} max={168} value={d.leadHours} onChange={(e) => set({ leadHours: Number(e.target.value) })} /></Field>
          </div>

          {(blockers.length > 0 || v.capacity.warnings.length > 0) && (
            <div className="space-y-1.5">
              {blockers.map((b) => <p key={b} role="alert" className="flex gap-2 rounded-ctl bg-bad/10 px-3 py-2 text-sm text-bad"><Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />{b}</p>)}
              {v.capacity.warnings.map((w) => <p key={w} className="flex gap-2 rounded-ctl bg-warn-soft px-3 py-2 text-sm text-warn"><Icon name="info" className="mt-0.5 h-4 w-4 shrink-0" />{w}</p>)}
            </div>
          )}
          <p className="text-sm text-fg-2">About <b className="font-medium text-fg">{perMonth}</b> videos a month · {v.capacity.monthly.limit === null ? 'unlimited plan' : `${Math.max(0, v.capacity.monthly.limit - v.capacity.monthly.used)} of ${v.capacity.monthly.limit} left this period`} · <Link href="/social-accounts" className="underline-offset-2 hover:underline">connected accounts</Link>: {v.capacity.accounts.map((a) => `${PLATFORM_LABEL[a.platform] ?? a.platform} ${a.connected}`).join(', ') || 'none'}</p>
          {!Object.keys(fe).length && !(save.error instanceof ApiError && save.error.status === 409) && <ErrorBanner error={save.error} />}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={!dirty || save.isPending}>{save.isPending ? 'Saving…' : 'Save schedule'}</Button>
            {!s && <Button type="button" variant="secondary" disabled={save.isPending || !d.slots.length} onClick={() => save.mutate({ body: { ...toBody(d), enabled: true }, version: null })}>Save and turn on</Button>}
            {dirty && <Button type="button" variant="ghost" onClick={() => setD(toDraft(v))}>Reset</Button>}
            {save.isSuccess && !dirty && <span role="status" className="ml-auto inline-flex items-center gap-1.5 text-sm text-ok"><Icon name="check" className="h-4 w-4" />Saved</span>}
          </div>
        </form>
      )}
    </Card>
  );
}

function NextSlots({ projectId, data }: { projectId: string; data: NonNullable<ReturnType<typeof useSchedulePreview>['data']> }) {
  const byDay = new Map<string, typeof data.slots>();
  for (const x of data.slots) byDay.set(x.date, [...(byDay.get(x.date) ?? []), x]);
  if (!data.slots.length) return <p className="px-5 py-4 text-sm text-fg-2">No posting times in the next 7 days.</p>;
  return (
    <div className="px-5 py-3">
      <p className="mb-2 text-xs font-medium uppercase tracking-[0.06em] text-fg-3">Next 7 days · {data.timezone}</p>
      <ol className="grid gap-x-6 gap-y-3 sm:grid-cols-2 2xl:grid-cols-3">
        {[...byDay.entries()].map(([date, slots]) => (
          <li key={date}>
            <p className="text-sm font-medium">{new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</p>
            <ul className="mt-1 space-y-1">
              {slots.map((x) => (
                <li key={x.at} className="flex items-center gap-2 text-sm">
                  <span className="w-11 font-mono text-xs text-fg-2">{x.time}</span>
                  <span className="flex gap-0.5">{x.platforms.map((p) => <PlatformMark key={p} platform={p} size="xs" />)}</span>
                  {x.video ? (
                    <Link href={`/projects/${projectId}/videos/${x.video.id}`} className="flex min-w-0 items-center gap-1.5 hover:underline"><span className="font-mono text-xs text-fg-3">#{x.video.seq}</span><VideoStatusBadge status={x.video.status} /></Link>
                  ) : x.blockedBy ? <span className="truncate text-xs text-warn" title={x.blockedBy}>Over the daily cap</span>
                    : <span className="text-xs text-fg-3">Will be created</span>}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Segmented({ value, options, onChange }: { value: string; options: [string, string][]; onChange: (v: string) => void }) {
  return (
    <div className="grid grid-flow-col gap-1 rounded-ctl border border-line bg-surface-2 p-0.5">
      {options.map(([id, label]) => (
        <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)} className={cx('h-8 rounded-[6px] px-2 text-sm', value === id ? 'bg-surface font-medium text-fg shadow-sm' : 'text-fg-2 hover:text-fg')}>{label}</button>
      ))}
    </div>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex h-9 items-center gap-2 text-sm">
      <span className={cx('flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors', on ? 'bg-accent' : 'bg-surface-3')}><span className={cx('h-4 w-4 rounded-full bg-white shadow transition-transform', on && 'translate-x-4')} /></span>{label}
    </button>
  );
}

const nextTime = (t: string) => {
  const [h, m] = t.split(':').map(Number) as [number, number];
  return `${String(Math.min(23, h + 4)).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};
