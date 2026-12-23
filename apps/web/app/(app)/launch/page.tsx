'use client';
// Launch readiness (GA: docs/15 §8 go-live checklist, test strategy §6 exit criteria + §8 UAT, M6 sign-off).
// Automatic items are measured from the running system on every load; manual items are signed off with a note (a
// waiver needs a reason); the Business Owner records the go-live decision once nothing required is blocking.
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Dialog } from '../../../components/dialog';
import { Icon, type IconName } from '../../../components/icons';
import { Badge, Button, Card, Empty, ErrorBanner, PageHeader, Skeleton, Spinner, Textarea } from '../../../components/ui';
import {
  LAUNCH_GROUP_LABEL, LAUNCH_GROUPS, UAT_MIN_CLIENTS, UAT_MIN_VIDEOS_PER_CLIENT,
  type LaunchGroup, type LaunchItemView, type LaunchView, type UatSummary } from '../../../lib/api';
import { useDecide, useLaunch, useSignItem, useWithdraw } from '../../../lib/launch';
import { useMe } from '../../../lib/session';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const STATUS: Record<LaunchItemView['status'], { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral'; icon: IconName }> = {
  pass: { label: 'Pass', tone: 'ok', icon: 'check' }, done: { label: 'Done', tone: 'ok', icon: 'check' },
  waived: { label: 'Waived', tone: 'neutral', icon: 'skip' }, simulated: { label: 'Simulated', tone: 'info', icon: 'flask' },
  fail: { label: 'Failing', tone: 'bad', icon: 'alert' }, open: { label: 'To do', tone: 'warn', icon: 'clock' },
};
const GROUP_ICON: Record<LaunchGroup, IconName> = { compliance: 'shield', security: 'lock', providers: 'cloud', recovery: 'history', quality: 'check', beta: 'users' };
const fmt = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function LaunchPage() {
  const { data: me } = useMe();
  // docs/35 G28: the go-live checklist is about the installation (backups, BitLocker, keys), so only platform staff see it.
  const isStaff = !!me && me.platformRole !== 'none';
  const q = useLaunch(isStaff);
  const [filter, setFilter] = useState<'all' | 'blocking'>('all');

  if (!me) return <Spinner />;
  if (!isStaff) {
    return (
      <>
        <PageHeader title="Launch readiness" crumbs={[{ label: 'Admin' }, { label: 'Launch' }]} />
        <Empty title="The launch checklist is for the platform team" body="UAT feedback is on each video's page (AI Video Studio → the final video)." />
      </>
    );
  }
  const v = q.data;
  return (
    <div data-testid="launch" data-state={q.isLoading ? 'loading' : v ? 'ready' : 'error'} className="flex min-w-0 flex-col gap-5">
      <PageHeader
        title="Launch readiness"
        crumbs={[{ label: 'Admin' }, { label: 'Launch' }]}
        subtitle="Everything that must be true before this installation goes live: measured from the system, or signed off by the person responsible. Shared by the whole platform team."
        actions={v && <span className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line px-3 text-sm text-fg-2" title={`Started ${fmt(v.build.startedAt)}`}><Icon name="code" className="h-4 w-4 text-fg-3" />v{v.build.version}{v.build.commit ? ` · ${v.build.commit.slice(0, 7)}` : ''} · {v.build.environment}</span>}
      />
      {q.error && !v && <ErrorBanner error={q.error} />}
      {!v && q.isLoading && <div className="space-y-4"><Skeleton className="h-36" /><Skeleton className="h-64" /></div>}
      {v && (
        <>
          <Decision v={v} />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="radiogroup" aria-label="Show" className="inline-flex rounded-ctl border border-line bg-surface-2 p-0.5">
              {(['all', 'blocking'] as const).map((f) => (
                <label key={f} className={cx('cursor-pointer rounded-[6px] px-3 py-1 text-sm', filter === f ? 'bg-surface font-medium text-fg shadow-sm' : 'text-fg-2')}>
                  <input type="radio" name="launch-filter" className="sr-only" checked={filter === f} onChange={() => setFilter(f)} />
                  {f === 'all' ? `All (${v.summary.total})` : `Blocking (${v.summary.blocking})`}
                </label>
              ))}
            </div>
            <Button variant="ghost" onClick={() => q.refetch()} disabled={q.isFetching}><Icon name="retry" className="h-4 w-4" />{q.isFetching ? 'Checking…' : 'Check again'}</Button>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-2">
            {LAUNCH_GROUPS.map((g) => {
              const items = v.items.filter((i) => i.group === g && (filter === 'all' || i.blocking));
              if (!items.length) return null;
              return <GroupCard key={g} group={g} items={items} />;
            })}
          </div>
          {filter === 'blocking' && v.summary.blocking === 0 && <p className="text-center text-sm text-fg-3">Nothing is blocking.</p>}
          <UatCard uat={v.uat} />
        </>
      )}
    </div>
  );
}

// ───────────────────────── decision ─────────────────────────

function Decision({ v }: { v: LaunchView }) {
  const decide = useDecide();
  const withdraw = useWithdraw();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const s = v.summary;
  const share = s.total ? s.ready / s.total : 0;
  const R = 34;
  const C = 2 * Math.PI * R;
  return (
    <Card className="p-5" data-testid="launch-decision" data-decided={v.decision ? 'yes' : 'no'}>
      <div className="flex flex-wrap items-center gap-5">
        <svg viewBox="0 0 80 80" className="h-20 w-20 shrink-0 -rotate-90" role="img" aria-label={`${s.ready} of ${s.total} items ready`}>
          <circle cx="40" cy="40" r={R} fill="none" stroke="var(--surface-3)" strokeWidth="8" />
          <circle cx="40" cy="40" r={R} fill="none" stroke={v.decision ? 'var(--ok)' : s.blocking ? 'var(--accent)' : 'var(--ok)'} strokeWidth="8" strokeLinecap="round" strokeDasharray={`${share * C} ${C}`} className="transition-[stroke-dasharray] duration-700" />
        </svg>
        <div className="min-w-0 flex-1">
          {v.decision ? (
            <>
              <p className="flex items-center gap-2 text-lg font-semibold"><Icon name="check" className="h-5 w-5 text-ok" />Go-live approved</p>
              <p className="mt-1 text-sm text-fg-2">By <b className="font-medium text-fg">{v.decision.decidedBy}</b> on {fmt(v.decision.decidedAt)}: “{v.decision.note}”</p>
            </>
          ) : (
            <>
              <p className="text-lg font-semibold">{s.ready} of {s.total} ready</p>
              <p className="mt-1 text-sm text-fg-2">
                {s.blocking ? <><b className="font-medium text-fg">{s.blocking} required item{s.blocking === 1 ? '' : 's'}</b> still block the go-live decision.</> : 'Nothing required is blocking: the Business Owner can record the go-live decision.'}
                {s.simulated > 0 && <> {s.simulated} run{s.simulated === 1 ? 's' : ''} on simulated providers until real keys are added.</>}
              </p>
            </>
          )}
        </div>
        {v.decision ? (
          <Button variant="secondary" onClick={() => withdraw.mutate()} disabled={withdraw.isPending}>Withdraw decision</Button>
        ) : (
          <Button onClick={() => setOpen(true)} disabled={s.blocking > 0} title={s.blocking ? 'Every required item must pass, be done or be waived first' : undefined}>
            <Icon name="zap" className="h-4 w-4" />Record go-live decision
          </Button>
        )}
      </div>
      {(withdraw.error || decide.error) && <div className="mt-3"><ErrorBanner error={withdraw.error ?? decide.error} /></div>}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Record the go-live decision"
        footer={<>
          <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button disabled={note.trim().length < 10 || decide.isPending} onClick={() => decide.mutate(note.trim(), { onSuccess: () => setOpen(false) })}>{decide.isPending ? 'Saving…' : 'Approve go-live'}</Button>
        </>}
      >
        <p className="text-base text-fg-2">This is the Business Owner's sign-off (milestone M6). It is recorded with your name, the time and the running version, and written to the audit log.</p>
        <label htmlFor="go-live-note" className="mb-1.5 mt-4 block text-sm font-medium text-fg-2">Decision</label>
        <Textarea id="go-live-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Go live on 2 Dec with Brewline and Kosmo; YouTube stays private until the audit passes." />
      </Dialog>
    </Card>
  );
}

// ───────────────────────── checklist ─────────────────────────

function GroupCard({ group, items }: { group: LaunchGroup; items: LaunchItemView[] }) {
  const ready = items.filter((i) => ['pass', 'done', 'waived'].includes(i.status)).length;
  return (
    <Card className="min-w-0 self-start" data-group={group}>
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <h2 className="flex items-center gap-2 font-medium"><Icon name={GROUP_ICON[group]} className="h-4 w-4 text-fg-3" />{LAUNCH_GROUP_LABEL[group]}</h2>
        <span className="text-sm tabular-nums text-fg-3">{ready}/{items.length}</span>
      </div>
      <ul className="divide-y divide-line">{items.map((i) => <ItemRow key={i.key} i={i} />)}</ul>
    </Card>
  );
}

function ItemRow({ i }: { i: LaunchItemView }) {
  const st = STATUS[i.status];
  const sign = useSignItem();
  const [mode, setMode] = useState<null | 'done' | 'waived'>(null);
  const [note, setNote] = useState('');
  const min = mode === 'waived' ? 10 : 3;
  return (
    <li className="px-4 py-3" data-item={i.key} data-status={i.status}>
      <div className="flex items-start gap-3">
        <span aria-hidden className={cx('mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full', { ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn', bad: 'bg-bad-soft text-bad', info: 'bg-info-soft text-info', neutral: 'bg-surface-2 text-fg-2' }[st.tone])}>
          <Icon name={st.icon} className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{i.label}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge tone={st.tone}>{st.label}</Badge>
            {!i.required && <Badge>Optional</Badge>}
            <span className="text-xs text-fg-3">{i.kind === 'auto' ? 'Checked automatically' : 'Signed off by a person'} · {i.ref}</span>
          </div>
          {i.detail && <p className={cx('mt-1.5 text-sm', i.status === 'fail' ? 'text-bad' : 'text-fg-2')}>{i.kind === 'manual' && i.signedBy ? <>“{i.detail}” · {i.signedBy}, {fmt(i.signedAt!)}</> : i.detail}</p>}
          {(i.status !== 'pass' && i.status !== 'done') && <p className="mt-1 text-xs text-fg-3">{i.help}</p>}
          {mode && (
            <form className="mt-2.5 space-y-2" onSubmit={(e) => { e.preventDefault(); sign.mutate({ key: i.key, status: mode, note: note.trim() }, { onSuccess: () => { setMode(null); setNote(''); } }); }}>
              <label htmlFor={`note-${i.key}`} className="block text-sm font-medium text-fg-2">{mode === 'waived' ? 'Why is it acceptable to go live without this?' : 'What was checked? (or a link to the evidence)'}</label>
              <Textarea id={`note-${i.key}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
              <div className="flex gap-2">
                <Button type="submit" className="h-8 text-sm" disabled={note.trim().length < min || sign.isPending}>{sign.isPending ? 'Saving…' : mode === 'waived' ? 'Waive' : 'Mark done'}</Button>
                <Button type="button" variant="ghost" className="h-8 text-sm" onClick={() => { setMode(null); sign.reset(); }}>Cancel</Button>
              </div>
              {sign.error && <ErrorBanner error={sign.error} />}
            </form>
          )}
        </div>
        {i.kind === 'manual' && !mode && (
          <div className="flex shrink-0 flex-col gap-1 sm:flex-row">
            {i.status === 'open' ? (
              <>
                <Button variant="secondary" className="h-8 px-2.5 text-sm" onClick={() => setMode('done')} aria-label={`Mark done: ${i.label}`}>Done</Button>
                {i.required && <Button variant="ghost" className="h-8 px-2.5 text-sm" onClick={() => setMode('waived')} aria-label={`Waive: ${i.label}`}>Waive</Button>}
              </>
            ) : (
              <Button variant="ghost" className="h-8 px-2.5 text-sm" disabled={sign.isPending} onClick={() => sign.mutate({ key: i.key, status: 'open' })} aria-label={`Reopen: ${i.label}`}>Reopen</Button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

// ───────────────────────── UAT ─────────────────────────

function UatCard({ uat }: { uat: UatSummary }) {
  const stats: [string, string][] = useMemo(() => [
    ['Videos with feedback', String(uat.videos)],
    ['Usable without edits', uat.usablePct === null ? '—' : `${uat.usablePct}%`],
    ['Average time', uat.avgMinutes === null ? '—' : `${uat.avgMinutes} min`],
    ['Approval was clear', uat.approvalClearPct === null ? '—' : `${uat.approvalClearPct}%`],
    ['Reported errors', uat.errorPct === null ? '—' : `${uat.errorPct}%`],
  ], [uat]);
  return (
    <Card data-testid="uat-summary">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3">
        <div>
          <h2 className="flex items-center gap-2 font-medium"><Icon name="users" className="h-4 w-4 text-fg-3" />UAT feedback</h2>
          <p className="text-sm text-fg-3">Target: {UAT_MIN_VIDEOS_PER_CLIENT} videos from each of {UAT_MIN_CLIENTS} pilot clients. Editors and pilots answer on each video's page.</p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3 px-4 py-4 sm:grid-cols-3 lg:grid-cols-5">
        {stats.map(([k, val]) => (
          <div key={k} className="rounded-ctl border border-line px-3 py-2.5"><dt className="text-xs text-fg-3">{k}</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{val}</dd></div>
        ))}
      </dl>
      {uat.perClient.length > 0 && (
        <div className="overflow-x-auto border-t border-line" tabIndex={0} role="region" aria-label="UAT feedback per client">
          <table className="w-full min-w-[520px] text-sm">
            <caption className="sr-only">UAT feedback per client</caption>
            <thead><tr className="border-b border-line text-xs text-fg-3">
              <th scope="col" className="px-4 py-2 text-left font-medium">Client</th>
              <th scope="col" className="w-[40%] px-2 py-2 text-left font-medium">Videos (target {UAT_MIN_VIDEOS_PER_CLIENT})</th>
              <th scope="col" className="px-2 py-2 text-right font-medium">Usable</th>
              <th scope="col" className="px-4 py-2 text-right font-medium">Avg time</th>
            </tr></thead>
            <tbody>
              {uat.perClient.map((c) => (
                <tr key={c.clientId} className="border-b border-line last:border-0">
                  <td className="px-4 py-2.5"><Link href={`/clients/${c.clientId}`} className="underline-offset-2 hover:underline">{c.name}</Link></td>
                  <td className="px-2 py-2.5">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3" role="meter" aria-label={`${c.name}: ${c.videos} of ${UAT_MIN_VIDEOS_PER_CLIENT} videos`} aria-valuemin={0} aria-valuemax={UAT_MIN_VIDEOS_PER_CLIENT} aria-valuenow={Math.min(c.videos, UAT_MIN_VIDEOS_PER_CLIENT)}>
                        <div className={cx('h-full', c.videos >= UAT_MIN_VIDEOS_PER_CLIENT ? 'bg-ok' : 'bg-accent')} style={{ width: `${Math.min(100, (c.videos / UAT_MIN_VIDEOS_PER_CLIENT) * 100)}%` }} />
                      </div>
                      <span className="w-12 text-right text-xs tabular-nums">{c.videos}/{UAT_MIN_VIDEOS_PER_CLIENT}</span>
                    </div>
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{c.usablePct === null ? '—' : `${c.usablePct}%`}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{c.avgMinutes === null ? '—' : `${c.avgMinutes} min`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {uat.recentErrors.length > 0 && (
        <div className="border-t border-line px-4 py-3">
          <h3 className="mb-2 text-sm font-medium">Reported errors</h3>
          <ul className="space-y-2 text-sm">
            {uat.recentErrors.map((e, k) => (
              <li key={k} className="rounded-ctl bg-bad-soft px-3 py-2">
                <Link href={`/projects/${e.projectId}/video#edit`} className="font-medium underline underline-offset-2">{e.projectTitle}</Link>
                <span className="text-fg-2"> · {e.clientName} · {e.by} · {fmt(e.at)}</span>
                <p className="mt-0.5">{e.errors}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {uat.entries === 0 && <p className="border-t border-line px-4 py-8 text-center text-sm text-fg-3">No feedback yet. It starts with the Beta pilots: open a finished video and answer the four questions.</p>}
    </Card>
  );
}
