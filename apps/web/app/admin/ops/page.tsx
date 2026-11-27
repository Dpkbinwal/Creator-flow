'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Section, SeverityBadge } from '../../../components/admin';
import { Icon } from '../../../components/icons';
import { cx, fmtAgo } from '../../../components/list-kit';
import { Badge, Button, ErrorBanner, PageHeader, Skeleton } from '../../../components/ui';
import { api, type BackupView, type MessageView, type RestoreDrillView } from '../../../lib/api';
import { fmtDateTime, usePlatform, type PlatformOverview } from '../../../lib/platform';
import { useMe } from '../../../lib/session';

interface SysAlert { id: string; kind: string; severity: string; title: string; message: string; count: number; firstAt: string; lastAt: string; resolvedAt: string | null }
const mb = (b: number | null) => (b === null ? '—' : b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${(b / 1e6).toFixed(1)} MB`);

/** Platform operations: installation-wide alerts, queues, backups and restore drills, platform e-mails (ADR-010). */
export default function PlatformOpsPage() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const superadmin = me?.platformRole === 'superadmin';
  const alerts = usePlatform<{ items: SysAlert[] }>('/alerts', { refetchInterval: 30_000 });
  const overview = usePlatform<PlatformOverview>('/overview');
  const msgs = usePlatform<{ items: MessageView[] }>('/messages?limit=30');
  const backups = useQuery({ queryKey: ['platform', 'backups'], queryFn: async () => (await api<{ items: BackupView[] }>('/ops/backups')).data });
  const drills = useQuery({ queryKey: ['platform', 'drills'], queryFn: async () => (await api<{ items: RestoreDrillView[] }>('/ops/restore-drills')).data });
  const runBackup = useMutation({ mutationFn: () => api('/ops/backups', { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['platform'] }) });
  const runDrill = useMutation({ mutationFn: () => api('/ops/restore-drills', { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['platform'] }) });
  const open = alerts.data?.items.filter((a) => !a.resolvedAt) ?? [];
  const closed = alerts.data?.items.filter((a) => a.resolvedAt) ?? [];

  return (
    <>
      <PageHeader title="Ops & alerts" subtitle="The whole installation: system alerts, job queues, backups and platform e-mails."
        actions={superadmin && <a href="/api/v1/admin/queues" target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium hover:bg-surface-2"><Icon name="layers" className="h-4 w-4" />Open Bull Board<Icon name="external" className="h-3.5 w-3.5" /></a>} />
      <ErrorBanner error={alerts.error ?? runBackup.error ?? runDrill.error} />
      <div className="grid gap-4 xl:grid-cols-2">
        <Section title="System alerts" subtitle={`${open.length} open · disk, backups, queues and other installation-wide problems`}>
          {!alerts.data ? <Skeleton className="h-32 w-full" /> : open.length === 0 ? (
            <p className="flex items-center gap-2 py-2 text-sm text-fg-2"><Icon name="check" className="h-4 w-4 text-ok" />No open system alerts.</p>
          ) : (
            <ul className="divide-y divide-line">{open.map((a) => (
              <li key={a.id} className="flex items-start gap-2 py-2.5">
                <SeverityBadge severity={a.severity} />
                <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{a.title}</span><span className="block text-xs text-fg-3">{a.message}</span></span>
                <span className="shrink-0 text-right text-xs text-fg-3">{a.count > 1 ? `${a.count}× · ` : ''}{fmtAgo(a.lastAt)}</span>
              </li>
            ))}</ul>
          )}
          {closed.length > 0 && <details className="mt-3 text-sm"><summary className="cursor-pointer text-fg-3">{closed.length} resolved</summary>
            <ul className="mt-2 space-y-1">{closed.slice(0, 20).map((a) => <li key={a.id} className="flex gap-2 text-fg-3"><span className="min-w-0 flex-1 truncate">{a.title}</span><span>{fmtAgo(a.resolvedAt)}</span></li>)}</ul>
          </details>}
        </Section>
        <Section title="Job queues" subtitle="Shared by every customer">
          {!overview.data ? <Skeleton className="h-24 w-full" /> : overview.data.queues.length === 0 ? <p className="text-sm text-fg-3">Queue stats unavailable (Redis down?).</p> : (
            <div className="grid gap-3 sm:grid-cols-2">{overview.data.queues.map((q) => (
              <div key={q.name} className="rounded-ctl border border-line p-3">
                <p className="font-mono text-sm font-medium">{q.name}</p>
                <dl className="mt-2 grid grid-cols-4 gap-1 text-center text-xs">
                  {([['Waiting', q.waiting], ['Active', q.active], ['Delayed', q.delayed], ['Failed', q.failed]] as const).map(([k, v]) => (
                    <div key={k}><dd className={cx('font-mono text-lg', k === 'Failed' && v > 0 && 'text-bad')}>{v}</dd><dt className="text-fg-3">{k}</dt></div>
                  ))}
                </dl>
              </div>
            ))}</div>
          )}
        </Section>
        <Section title="Backups" subtitle="Encrypted database backups" actions={superadmin && <Button variant="secondary" className="h-8 px-2.5 text-sm" disabled={runBackup.isPending} onClick={() => runBackup.mutate()}>{runBackup.isPending ? 'Backing up…' : 'Back up now'}</Button>}>
          {!backups.data ? <Skeleton className="h-24 w-full" /> : backups.data.items.length === 0 ? <p className="text-sm text-fg-3">No backups yet.</p> : (
            <ul className="divide-y divide-line text-sm">{backups.data.items.slice(0, 8).map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-2 py-2">
                <Badge tone={b.status === 'succeeded' ? 'ok' : b.status === 'failed' ? 'bad' : 'info'}><span className="capitalize">{b.status}</span></Badge>
                <span className="min-w-0 flex-1">{fmtDateTime(b.startedAt)} <span className="text-fg-3">· {b.trigger}</span></span>
                <span className="font-mono text-xs text-fg-3">{b.error ?? mb(b.sizeBytes)}</span>
              </li>
            ))}</ul>
          )}
        </Section>
        <Section title="Restore drills" subtitle="Proof that backups restore" actions={superadmin && <Button variant="secondary" className="h-8 px-2.5 text-sm" disabled={runDrill.isPending} onClick={() => runDrill.mutate()}>{runDrill.isPending ? 'Restoring…' : 'Run a drill'}</Button>}>
          {!drills.data ? <Skeleton className="h-24 w-full" /> : drills.data.items.length === 0 ? <p className="text-sm text-fg-3">No restore drill yet: run one monthly.</p> : (
            <ul className="divide-y divide-line text-sm">{drills.data.items.slice(0, 6).map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2 py-2">
                <Badge tone={d.status === 'passed' ? 'ok' : d.status === 'failed' ? 'bad' : 'info'}><span className="capitalize">{d.status}</span></Badge>
                <span className="min-w-0 flex-1">{fmtDateTime(d.startedAt)}</span>
                <span className="text-xs text-fg-3">{d.error ?? `${d.checks.filter((c) => c.ok).length}/${d.checks.length} tables match`}</span>
              </li>
            ))}</ul>
          )}
        </Section>
        <Section title="Platform e-mails" subtitle="Sign-up verification and password resets (links are redacted)" className="xl:col-span-2">
          {!msgs.data ? <Skeleton className="h-24 w-full" /> : msgs.data.items.length === 0 ? <p className="text-sm text-fg-3">None sent yet.</p> : (
            <ul className="divide-y divide-line text-sm">{msgs.data.items.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2 py-2">
                <Badge tone={m.status === 'sent' ? 'ok' : m.status === 'failed' ? 'bad' : 'neutral'}>{m.status}</Badge>
                <span className="min-w-0 flex-1 truncate">{m.subject} <span className="text-fg-3">→ {m.to}</span></span>
                <span className="text-xs text-fg-3">{fmtAgo(m.createdAt)}</span>
              </li>
            ))}</ul>
          )}
        </Section>
      </div>
    </>
  );
}
