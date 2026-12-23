'use client';
// "Get started" checklist on the dashboard for owners and admins of a new workspace. Every step is computed from the
// workspace's real data (GET /onboarding), so it ticks itself off as the team works; it can be hidden once, and it
// disappears when every required step is done and the team has seen it.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { api, atLeast, type OnboardingView } from '../lib/api';
import { useMe } from '../lib/session';
import { Icon } from './icons';
import { Button, Card } from './ui';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const KEY = ['onboarding'];

/** Settings → Help: bring the Get started checklist back to the dashboard (docs/35 G34). Admins and owners. */
export function ShowChecklistButton() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: async () => (await api<OnboardingView>('/onboarding')).data });
  const show = useMutation({
    mutationFn: async () => (await api<OnboardingView>('/onboarding/dismissed', { method: 'PUT', body: { dismissed: false } })).data,
    onSuccess: (d) => qc.setQueryData(KEY, d),
  });
  if (!q.data?.dismissed) return null;
  return (
    <button type="button" onClick={() => show.mutate()} disabled={show.isPending} data-testid="checklist-restore"
      className="mt-2 flex items-center gap-2 text-sm text-accent underline-offset-2 hover:underline disabled:opacity-60">
      <Icon name="spark" className="h-4 w-4" />{show.isSuccess ? 'The setup checklist is back on the dashboard' : 'Show the setup checklist on the dashboard again'}
    </button>
  );
}

export function GetStartedCard() {
  const { data: me } = useMe();
  const isAdmin = atLeast(me?.role, 'admin');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: async () => (await api<OnboardingView>('/onboarding')).data, enabled: isAdmin && !me?.impersonation });
  const hide = useMutation({
    mutationFn: async (dismissed: boolean) => (await api<OnboardingView>('/onboarding/dismissed', { method: 'PUT', body: { dismissed } })).data,
    onSuccess: (d) => qc.setQueryData(KEY, d),
  });
  const resend = useMutation({ mutationFn: async () => (await api<{ sent: boolean }>('/auth/verify-email/resend', { method: 'POST' })).data });

  const v = q.data;
  if (!isAdmin || !v) return null;
  // docs/35 G34: a hidden checklist with steps left leaves a one-line way back.
  if (v.dismissed) {
    if (v.complete) return null;
    return (
      <p className="flex items-center gap-2 text-sm text-fg-2" data-testid="get-started-hidden">
        <Icon name="spark" className="h-4 w-4 text-accent" />
        Setup checklist hidden ({v.done} of {v.total} done).
        <button type="button" className="font-medium text-accent hover:underline disabled:opacity-60" onClick={() => hide.mutate(false)} disabled={hide.isPending} data-testid="get-started-show">Show it</button>
      </p>
    );
  }
  const required = v.steps.filter((s) => !s.optional);
  const reqDone = required.filter((s) => s.done).length;
  const next = v.steps.find((s) => !s.done && !s.optional) ?? v.steps.find((s) => !s.done);
  const pct = Math.round((v.done / v.total) * 100);

  return (
    <Card data-testid="get-started" data-complete={v.complete ? 'yes' : 'no'} className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-md font-semibold tracking-tight">
            <Icon name={v.complete ? 'check' : 'spark'} className={cx('h-4 w-4', v.complete ? 'text-ok' : 'text-accent')} />
            {v.complete ? 'You are all set' : 'Get started'}
          </h2>
          <p className="mt-0.5 text-sm text-fg-2">
            {v.complete ? 'Every step is done. The optional ones below help your team grow.' : `${reqDone} of ${required.length} steps to your first published video.`}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="hidden w-40 sm:block" role="meter" aria-label={`${v.done} of ${v.total} steps done`} aria-valuemin={0} aria-valuemax={v.total} aria-valuenow={v.done}>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-accent transition-[width] duration-700" style={{ width: `${pct}%` }} /></div>
            <p className="mt-1 text-right text-xs tabular-nums text-fg-3">{v.done}/{v.total}</p>
          </div>
          <Button variant="ghost" className="h-8 px-2.5 text-sm" onClick={() => hide.mutate(true)} disabled={hide.isPending}>Hide</Button>
        </div>
      </div>
      <ol className="grid grid-cols-1 divide-y divide-line sm:grid-cols-2 sm:divide-y-0">
        {v.steps.map((s, i) => {
          const isNext = next?.key === s.key;
          return (
            <li key={s.key} data-step={s.key} data-done={s.done ? 'yes' : 'no'}
              className={cx('flex gap-3 px-5 py-3.5 sm:border-b sm:border-line', i % 2 === 0 && 'sm:border-r', isNext && 'bg-accent-soft/60')}>
              <span aria-hidden className={cx('mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border text-xs font-semibold',
                s.done ? 'border-ok bg-ok text-bg' : isNext ? 'border-accent text-accent' : 'border-line-2 text-fg-3')}>
                {s.done ? <Icon name="check" className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className={cx('text-sm font-medium', s.done && 'text-fg-2 line-through decoration-fg-3/60')}>
                  {s.title}{s.optional && <span className="ml-1.5 text-xs font-normal text-fg-3">optional</span>}
                  <span className="sr-only">{s.done ? ' (done)' : ' (to do)'}</span>
                </p>
                {!s.done && <p className="mt-0.5 text-sm text-fg-2">{s.body}</p>}
                {!s.done && (s.href ? (
                  <Link href={s.href} className={cx('mt-2 inline-flex h-8 items-center gap-1.5 rounded-ctl px-3 text-sm font-medium', isNext ? 'bg-ink text-ink-fg hover:opacity-90' : 'border border-line-2 bg-surface hover:bg-surface-2')}>
                    {s.cta}<Icon name="chevron" className="h-3.5 w-3.5" />
                  </Link>
                ) : s.key === 'verify_email' ? (
                  <span className="mt-2 flex flex-wrap items-center gap-2">
                    <Button variant={isNext ? 'primary' : 'secondary'} className="h-8 px-3 text-sm" disabled={resend.isPending || resend.isSuccess} onClick={() => resend.mutate()}>
                      {resend.isSuccess ? 'Link sent' : resend.isPending ? 'Sending…' : s.cta}
                    </Button>
                    {resend.isSuccess && <span role="status" className="text-xs text-fg-3">Check your inbox.</span>}
                  </span>
                ) : null)}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
