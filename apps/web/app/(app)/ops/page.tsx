'use client';
// Ops (Phase 9, admins: docs/15 §4 backups + restore drill, §5 alerts, §6 runbooks, §8 go-live). Health of the API's
// dependencies, queues, pipeline and publishing figures, provider circuits and local engines, disk space, backups and
// restore drills (run either now), recent alerts, the email / Telegram outbox and "Send test alert". Polled every 30 s.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Dialog } from '../../../components/dialog';
import { Icon, type IconName } from '../../../components/icons';
import { EmailPreviewFrame } from '../../../components/email-preview';
import { AlertItem, ChannelModeBadge, channelNote, kindLabel, MessageStatusChip, TestAlertResult } from '../../../components/ops';
import { cx } from '../../../components/publishing';
import { Badge, Button, Card, Empty, ErrorBanner, PageHeader, Spinner } from '../../../components/ui';
import { ALERT_SEVERITIES, type BackupView, type MessageView, type OpsAlertView, type OpsSummary, type RestoreDrillView, atLeast } from '../../../lib/api';
import {
  fmtAgo, fmtBytes, fmtCount, fmtDateTime, fmtDuration, fmtExact, fmtSeconds, isDetached, SEVERITY_LABEL, SEVERITY_TONE,
  useAlerts, useAlertsLive, useBackups, useDrills, useMessages, useOpsSummary, useRunBackup, useRunDrill, useTestAlert,
} from '../../../lib/ops';
import { useIsStaff, useMe } from '../../../lib/session';

const BACKLOG_S = 15 * 60; // docs/15 §5: queue backlog = oldest waiting job > 15 min

export default function OpsPage() {
  const { data: me } = useMe();
  const isAdmin = atLeast(me?.role, 'admin');
  const summary = useOpsSummary({ enabled: isAdmin });
  useAlertsLive(isAdmin);
  const test = useTestAlert();
  const [tested, setTested] = useState<OpsAlertView | null>(null);

  if (!me) return <Spinner />;
  if (!isAdmin) {
    return (
      <>
        <PageHeader title="Ops" />
        <Empty title="Only admins can open Ops" body="Ask a workspace admin. Alerts for this workspace are in the bell and on the Alerts page." action={<Link href="/alerts"><Button variant="secondary">Alerts</Button></Link>} />
      </>
    );
  }

  const s = summary.data;
  // docs/35 G4: the installation-wide parts (health, queues, engines, disk, backups) only come back for platform staff.
  const sys = s && isSystem(s) ? s : null;
  const state = summary.isLoading ? 'loading' : s ? 'ready' : 'error';
  return (
    <div data-testid="ops" data-state={state} className="flex min-w-0 flex-col gap-5">
      <PageHeader
        title="Ops"
        subtitle={me.platformRole !== 'none' ? 'Health, queues, backups and alerts for this installation. Each alert names its runbook section.' : 'Runs, publishing, AI providers and alerts for your workspace. Each alert says what to do next.'}
        actions={
          <>
            <Link href="/audit" className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium hover:bg-surface-2">
              <Icon name="history" className="h-4 w-4" />Audit log
            </Link>
            <Button
              variant="secondary"
              disabled={test.isPending}
              onClick={() => { setTested(null); test.mutate(undefined, { onSuccess: setTested }); }}
              title="Sends a test alert through every enabled channel (go-live: alert channel tested)"
            >
              <Icon name="bell" className="h-4 w-4" />{test.isPending ? 'Sending…' : 'Send test alert'}
            </Button>
          </>
        }
      />

      {test.error && <ErrorBanner error={test.error} />}
      {tested && <TestAlertResult alert={tested} onDismiss={() => setTested(null)} />}

      {summary.error && !s && <ErrorBanner error={summary.error} />}
      {summary.isLoading && <Spinner />}

      {s && (
        <>
          <HealthStrip s={s} refreshing={summary.isFetching} onRefresh={() => summary.refetch()} />

          {sys?.disk.rendersPaused && (
            <div role="alert" data-testid="renders-paused" className="flex gap-2.5 rounded-card border border-bad/30 bg-bad-soft px-3.5 py-2.5 text-sm text-fg">
              <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-bad" />
              <span><b className="font-medium">Renders are paused:</b> free disk space is {sys.disk.freePct.toFixed(1)}%. Free space (runbook §6.7 Disk space low); renders resume on their own.</span>
            </div>
          )}

          {sys ? (
            <>
              <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-2">
                <QueuesCard s={sys} />
                <PipelineCard s={s} />
              </div>

              <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-3">
                <ProvidersCard s={s} />
                <EnginesCard s={sys} />
                <DiskCard s={sys} />
              </div>

              {/* Backups cover the whole installation: platform staff only (ADR-010); they also live in the Admin Panel. */}
              <BackupsCard s={sys} />
            </>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-2">
              <PipelineCard s={s} />
              <ProvidersCard s={s} />
            </div>
          )}

          <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-2">
            <RecentAlertsCard s={s} />
            <MessagesCard s={s} />
          </div>
        </>
      )}
    </div>
  );
}

// ───────────────────────── small parts ─────────────────────────

function CardHead({ icon, title, children, id }: { icon: IconName; title: string; children?: React.ReactNode; id?: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
      <h2 id={id} className="flex items-center gap-2 font-medium"><Icon name={icon} className="h-4 w-4 text-fg-3" />{title}</h2>
      {children}
    </div>
  );
}

function Dot({ tone }: { tone: 'ok' | 'bad' | 'warn' | 'off' }) {
  return <span aria-hidden className={cx('inline-block h-2 w-2 shrink-0 rounded-full', tone === 'ok' ? 'bg-ok' : tone === 'bad' ? 'bg-bad' : tone === 'warn' ? 'bg-warn' : 'border-[1.5px] border-fg-3')} />;
}

function Stat({ label, value, tone, hint, href }: { label: string; value: React.ReactNode; tone?: 'ok' | 'bad' | 'warn'; hint?: string; href?: string }) {
  const body = (
    <>
      <p className="truncate text-xs text-fg-3">{label}</p>
      <p className={cx('mt-1 truncate text-lg font-semibold tabular-nums', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn', tone === 'ok' && 'text-ok')}>{value}</p>
      {hint && <p className="mt-0.5 truncate text-xs text-fg-3">{hint}</p>}
    </>
  );
  return href
    ? <Link href={href} className="block min-w-0 rounded-ctl border border-line px-3 py-2.5 hover:bg-surface-2">{body}</Link>
    : <div className="min-w-0 rounded-ctl border border-line px-3 py-2.5">{body}</div>;
}

const Th = ({ children, right }: { children: React.ReactNode; right?: boolean }) => (
  <th scope="col" className={cx('whitespace-nowrap px-3 py-2 text-xs font-medium text-fg-3', right ? 'text-right' : 'text-left')}>{children}</th>
);
const Td = ({ children, right, className, title }: { children: React.ReactNode; right?: boolean; className?: string; title?: string }) => (
  <td title={title} className={cx('whitespace-nowrap px-3 py-2', right && 'text-right tabular-nums', className)}>{children}</td>
);

// ───────────────────────── health ─────────────────────────

/** The summary as platform staff get it: with the installation-wide parts. */
type SystemSummary = OpsSummary & Required<Pick<OpsSummary, 'health' | 'queues' | 'engines' | 'disk' | 'backups'>>;
const isSystem = (s: OpsSummary): s is SystemSummary => !!(s.health && s.queues && s.engines && s.disk && s.backups);

function HealthStrip({ s, refreshing, onRefresh }: { s: OpsSummary; refreshing: boolean; onRefresh: () => void }) {
  const staff = useIsStaff();
  const dep = (label: string, v: 'up' | 'down') => (
    <div className="min-w-0 rounded-ctl border border-line bg-surface px-3 py-2.5" data-dep={label.toLowerCase()} data-status={v}>
      <p className="truncate text-xs text-fg-3">{label}</p>
      <p className={cx('mt-1 flex items-center gap-1.5 font-medium', v === 'down' && 'text-bad')}><Dot tone={v === 'up' ? 'ok' : 'bad'} />{v === 'up' ? 'Up' : 'Down'}</p>
    </div>
  );
  const fact = (label: string, value: string, title?: string) => (
    <div className="min-w-0 rounded-ctl border border-line bg-surface px-3 py-2.5" title={title}>
      <p className="truncate text-xs text-fg-3">{label}</p>
      <p className="mt-1 truncate font-medium">{value}</p>
    </div>
  );
  return (
    <section aria-label="Health" data-testid="ops-health" className="flex flex-col gap-2.5">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        {s.health ? (
          <>
            {dep('Database', s.health.db)}
            {dep('Redis', s.health.redis)}
            {dep('Storage', s.health.storage)}
            {fact('Version', s.version)}
            {fact('Uptime', fmtSeconds(s.uptimeS))}
            {fact('Process role', s.role)}
          </>
        ) : (
          <>
            {fact('Runs now', String(s.runs.active))}
            {fact('Waiting for a person', String(s.runs.waitingGate))}
            {fact('Posts queued', String(s.publish.queued))}
            {fact('Open alerts', String(s.alerts.open))}
            {fact('Version', s.version)}
            {fact('Service', 'Run by CreatorFlow', 'Servers, queues, storage and backups are watched by the CreatorFlow team.')}
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-fg-3">
        <span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1.5" data-testid="channel-modes">
          <ChannelModeBadge channel="email" mode={s.channels.email} />
          <ChannelModeBadge channel="telegram" mode={s.channels.telegram} />
        </span>
        <span title={fmtExact(s.generatedAt)}>Updated {fmtAgo(s.generatedAt)}</span>
        <button type="button" onClick={onRefresh} disabled={refreshing} className="inline-flex items-center gap-1 rounded-ctl px-1.5 py-0.5 text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-60">
          <Icon name="retry" className={cx('h-3.5 w-3.5', refreshing && 'animate-spin motion-reduce:animate-none')} />Refresh
        </button>
      </div>
      {(s.channels.email === 'simulated' || s.channels.telegram === 'simulated') && (
        <p className="flex gap-2 text-sm text-fg-2">
          <Icon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-info" />
          <span>
            {s.channels.email === 'simulated' && s.channels.telegram === 'simulated' ? 'Email and Telegram are' : s.channels.email === 'simulated' ? 'Email is' : 'Telegram is'} simulated:{' '}
            {channelNote('simulated').replace('Not configured yet: m', 'm')} {staff ? 'Configure SMTP / the bot token in the server environment to send for real.' : 'Real delivery is switched on by the platform team; contact support if you need it.'}{' '}
            <Link href="/settings#notifications" className="font-medium text-accent underline underline-offset-2">Notification settings</Link>
          </span>
        </p>
      )}
    </section>
  );
}

// ───────────────────────── queues and pipeline ─────────────────────────

function QueuesCard({ s }: { s: SystemSummary }) {
  const backlog = s.queues.filter((q) => (q.oldestWaitingS ?? 0) > BACKLOG_S).length;
  return (
    <Card data-testid="ops-queues" className="min-w-0">
      <CardHead icon="layers" title="Queues">
        {backlog > 0 ? <Badge tone="warn">{backlog} backlogged</Badge> : <span className="text-xs text-fg-3">Backlog alert after 15 min waiting</span>}
      </CardHead>
      {s.queues.length === 0 ? <p className="px-4 py-6 text-sm text-fg-3">No queues reported.</p> : (
        <div className="relative overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-line"><tr><Th>Queue</Th><Th right>Waiting</Th><Th right>Active</Th><Th right>Delayed</Th><Th right>Failed</Th><Th right>Oldest waiting</Th></tr></thead>
            <tbody className="divide-y divide-line">
              {s.queues.map((q) => {
                const late = (q.oldestWaitingS ?? 0) > BACKLOG_S;
                return (
                  <tr key={q.name} data-testid="queue-row" data-queue={q.name} data-backlog={late ? 'true' : 'false'} className={cx(late && 'bg-warn-soft')}>
                    <Td className="font-mono text-[13px]">{q.name}</Td>
                    <Td right>{fmtCount(q.waiting)}</Td>
                    <Td right>{fmtCount(q.active)}</Td>
                    <Td right>{fmtCount(q.delayed)}</Td>
                    <Td right className={cx(q.failed > 0 && 'text-bad')}>{fmtCount(q.failed)}</Td>
                    <Td right className={cx(late && 'font-medium text-warn')}>
                      {q.oldestWaitingS === null ? '—' : <>{late && <Icon name="alert" className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />}{fmtSeconds(q.oldestWaitingS)}{late && <span className="sr-only"> (backlog)</span>}</>}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function PipelineCard({ s }: { s: OpsSummary }) {
  const lateQueued = (s.publish.oldestQueuedS ?? 0) > BACKLOG_S;
  return (
    <Card data-testid="ops-pipeline" className="min-w-0">
      <CardHead icon="flow" title="Runs and publishing" />
      <div className="space-y-4 p-4">
        <div>
          <p className="mb-2 text-sm font-medium text-fg-2">Runs</p>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <Stat label="Active" value={fmtCount(s.runs.active)} href="/runs" />
            <Stat label="Waiting at a gate" value={fmtCount(s.runs.waitingGate)} tone={s.runs.waitingGate ? 'warn' : undefined} href="/runs" />
            <Stat label="Completed (24 h)" value={fmtCount(s.runs.completed24h)} />
            <Stat label="Failed (24 h)" value={fmtCount(s.runs.failed24h)} tone={s.runs.failed24h ? 'bad' : undefined} href="/runs" hint={s.runs.failed24h ? 'Runbook §6.1' : undefined} />
          </div>
        </div>
        <div>
          <p className="mb-2 text-sm font-medium text-fg-2">Publishing</p>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <Stat label="Queued" value={fmtCount(s.publish.queued)} tone={lateQueued ? 'warn' : undefined} hint={s.publish.oldestQueuedS !== null ? `Oldest ${fmtSeconds(s.publish.oldestQueuedS)}` : undefined} href="/calendar" />
            <Stat label="Held" value={fmtCount(s.publish.held)} tone={s.publish.held ? 'warn' : undefined} hint={s.publish.held ? 'Reconnect the account' : undefined} href="/social" />
            <Stat label="Published (24 h)" value={fmtCount(s.publish.published24h)} />
            <Stat label="Failed (24 h)" value={fmtCount(s.publish.failed24h)} tone={s.publish.failed24h ? 'bad' : undefined} href="/calendar" hint={s.publish.failed24h ? 'Runbook §6.5' : undefined} />
          </div>
        </div>
      </div>
    </Card>
  );
}

// ───────────────────────── providers, engines, disk ─────────────────────────

const CIRCUIT = { closed: { label: 'Closed', tone: 'ok' as const }, half_open: { label: 'Half-open', tone: 'warn' as const }, open: { label: 'Open', tone: 'bad' as const } };

function ProvidersCard({ s }: { s: OpsSummary }) {
  const open = s.providers.filter((p) => p.state !== 'closed').length;
  return (
    <Card data-testid="ops-providers" className="min-w-0">
      <CardHead icon="cloud" title="AI providers">{open > 0 ? <Badge tone="bad">{open} not closed</Badge> : <span className="text-xs text-fg-3">Circuit breakers</span>}</CardHead>
      {s.providers.length === 0 ? <p className="px-4 py-6 text-sm text-fg-3">No providers configured.</p> : (
        <ul className="divide-y divide-line">
          {s.providers.map((p) => (
            <li key={p.id} data-provider={p.id} data-state={p.state} className="flex min-w-0 items-center gap-2 px-4 py-2.5 text-sm">
              <span className="min-w-0 flex-1 truncate" title={p.id}>{p.name}</span>
              {p.state !== 'closed' && p.openSinceS !== null && <span className="shrink-0 text-xs text-fg-3">{fmtSeconds(p.openSinceS)}</span>}
              <Badge tone={CIRCUIT[p.state].tone}>{CIRCUIT[p.state].label}</Badge>
            </li>
          ))}
        </ul>
      )}
      {open > 0 && <p className="border-t border-line px-4 py-2.5 text-xs text-fg-3">The router falls back on its own. Runbook §6.2 · <Link href="/ai" className="text-accent underline underline-offset-2">AI Model Settings</Link></p>}
    </Card>
  );
}

const ENGINE = { ok: { label: 'OK', tone: 'ok' as const }, down: { label: 'Down', tone: 'bad' as const }, off: { label: 'Off', tone: 'neutral' as const } };

function EnginesCard({ s }: { s: SystemSummary }) {
  return (
    <Card data-testid="ops-engines" className="min-w-0">
      <CardHead icon="cpu" title="Engines" />
      {s.engines.length === 0 ? <p className="px-4 py-6 text-sm text-fg-3">No engines reported.</p> : (
        <ul className="divide-y divide-line">
          {s.engines.map((e) => (
            <li key={e.name} data-engine={e.name} data-status={e.status} className="px-4 py-2.5 text-sm">
              <div className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{e.name}</span>
                <Badge tone={ENGINE[e.status].tone}>{ENGINE[e.status].label}</Badge>
              </div>
              {e.detail && <p className="mt-0.5 break-words text-xs text-fg-3">{e.detail}</p>}
            </li>
          ))}
        </ul>
      )}
      {s.engines.some((e) => e.status === 'down') && <p className="border-t border-line px-4 py-2.5 text-xs text-fg-3">Runbook §6.3 Local engine down</p>}
    </Card>
  );
}

function DiskCard({ s }: { s: SystemSummary }) {
  const d = s.disk;
  const used = Math.max(0, Math.min(100, 100 - d.freePct));
  const tone = d.freePct < 10 ? 'bad' : d.freePct < 20 ? 'warn' : 'ok';
  return (
    <Card data-testid="ops-disk" className="min-w-0">
      <CardHead icon="folder" title="Disk">{d.rendersPaused ? <Badge tone="bad">Renders paused</Badge> : tone !== 'ok' ? <Badge tone={tone}>Low</Badge> : null}</CardHead>
      <div className="p-4">
        <p className="flex items-baseline justify-between gap-2">
          <span className={cx('text-2xl font-semibold tabular-nums', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn')}>{d.freePct.toFixed(1)}%</span>
          <span className="text-sm text-fg-3">free</span>
        </p>
        <div
          role="meter"
          aria-label="Free disk space"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(d.freePct * 10) / 10}
          aria-valuetext={`${d.freePct.toFixed(1)}% free, ${fmtBytes(d.freeBytes)} of ${fmtBytes(d.totalBytes)}`}
          className="relative mt-2 h-2.5 overflow-hidden rounded-full bg-surface-3"
        >
          <span className={cx('absolute inset-y-0 left-0 rounded-full', tone === 'bad' ? 'bg-bad' : tone === 'warn' ? 'bg-warn' : 'bg-fg-3')} style={{ width: `${used}%` }} />
          <span aria-hidden className="absolute inset-y-0 w-px bg-bad/70" style={{ left: '90%' }} title="Alert below 10% free" />
        </div>
        <p className="mt-2 text-sm text-fg-2">{fmtBytes(d.freeBytes)} free of {fmtBytes(d.totalBytes)}</p>
        <p className="mt-0.5 truncate font-mono text-xs text-fg-3" title={d.path}>{d.path}</p>
        <p className="mt-2 text-xs text-fg-3">Alert below 10% free; renders pause until space is freed (runbook §6.7).</p>
      </div>
    </Card>
  );
}

// ───────────────────────── backups ─────────────────────────

function useElapsed(active: boolean) {
  const [start, setStart] = useState<number | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active) { setStart(null); return; }
    setStart(Date.now());
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [active]);
  return start === null ? 0 : Math.floor((Date.now() - start) / 1000);
}

const BACKUP_STATUS = { running: { label: 'Running', tone: 'info' as const }, succeeded: { label: 'Succeeded', tone: 'ok' as const }, failed: { label: 'Failed', tone: 'bad' as const } };
const DRILL_STATUS = { running: { label: 'Running', tone: 'info' as const }, passed: { label: 'Passed', tone: 'ok' as const }, failed: { label: 'Failed', tone: 'bad' as const } };
const newestFirst = <T extends { startedAt: string }>(xs: T[] | undefined) => [...(xs ?? [])].sort((a, b) => b.startedAt.localeCompare(a.startedAt));

/**
 * A long admin action (10–60 s): pending state with elapsed seconds; if the request drops before the server answers,
 * the job keeps going there, so the list keeps polling until no row is running any more.
 */
function useLongJob<T>(mutate: (o: { onError: (e: unknown) => void; onSuccess: (v: T) => void }) => void, rows: { status: string }[] | undefined) {
  const [detachedAt, setDetachedAt] = useState<number | null>(null);
  const running = rows?.some((r) => r.status === 'running') ?? false;
  useEffect(() => {
    if (detachedAt && !running && Date.now() - detachedAt > 8_000) setDetachedAt(null);
  }, [detachedAt, running, rows]);
  const start = () => {
    setDetachedAt(null);
    mutate({ onError: (e) => { if (isDetached(e)) setDetachedAt(Date.now()); }, onSuccess: () => setDetachedAt(null) });
  };
  return { start, detached: detachedAt !== null, watch: detachedAt !== null || running };
}

function BackupsCard({ s }: { s: SystemSummary }) {
  const runB = useRunBackup();
  const runD = useRunDrill();
  const [watchB, setWatchB] = useState(false);
  const [watchD, setWatchD] = useState(false);
  const backupsQ = useBackups({ watch: runB.isPending || watchB });
  const drillsQ = useDrills({ watch: runD.isPending || watchD });
  const backups = newestFirst(backupsQ.data);
  const drills = newestFirst(drillsQ.data);
  const jobB = useLongJob<BackupView>((o) => runB.mutate(undefined, o), backupsQ.data);
  const jobD = useLongJob<RestoreDrillView>((o) => runD.mutate(undefined, o), drillsQ.data);
  useEffect(() => setWatchB(jobB.watch), [jobB.watch]);
  useEffect(() => setWatchD(jobD.watch), [jobD.watch]);
  const backingUp = runB.isPending || backups.some((b) => b.status === 'running');
  const drilling = runD.isPending || drills.some((d) => d.status === 'running');
  const elapsedB = useElapsed(backingUp);
  const elapsedD = useElapsed(drilling);

  const last = backups[0] ?? s.backups.last;
  const lastDrill = drills[0] ?? s.backups.lastDrill;
  const hasGood = backups.some((b) => b.status === 'succeeded') || !!s.backups.lastSuccessAt;
  const successAge = s.backups.lastSuccessAt ? (Date.now() - new Date(s.backups.lastSuccessAt).getTime()) / 3_600_000 : null;
  const [showAllB, setShowAllB] = useState(false);
  const [showAllD, setShowAllD] = useState(false);

  return (
    <Card data-testid="ops-backups" className="min-w-0">
      <CardHead icon="shield" title="Backups and restore drills">
        <div className="flex flex-wrap gap-2">
          <Button onClick={jobB.start} disabled={backingUp} aria-busy={backingUp} className="!h-8 !px-3 !text-sm">
            <Icon name={backingUp ? 'retry' : 'upload'} className={cx('h-4 w-4', backingUp && 'animate-spin motion-reduce:animate-none')} />
            {backingUp ? `Backing up… ${elapsedB} s` : 'Back up now'}
          </Button>
          <Button
            variant="secondary"
            onClick={jobD.start}
            disabled={drilling || backingUp || !hasGood}
            aria-busy={drilling}
            title={hasGood ? 'Restores the latest backup into a scratch database and compares row counts' : 'Needs a successful backup first'}
            className="!h-8 !px-3 !text-sm"
          >
            <Icon name={drilling ? 'retry' : 'history'} className={cx('h-4 w-4', drilling && 'animate-spin motion-reduce:animate-none')} />
            {drilling ? `Running drill… ${elapsedD} s` : 'Run restore drill'}
          </Button>
        </div>
      </CardHead>

      <div className="space-y-5 p-4">
        {(backingUp || drilling) && (
          <p role="status" className="flex gap-2 text-sm text-fg-2">
            <Icon name="clock" className="mt-0.5 h-4 w-4 shrink-0 text-info" />
            {backingUp ? 'The encrypted backup is running.' : 'Restoring the latest backup into a scratch database and comparing row counts.'} This can take a minute; it keeps running if you leave the page.
          </p>
        )}
        {jobB.detached && <p className="text-sm text-fg-2">The connection closed before the backup answered; it is still running on the server and this list updates when it finishes.</p>}
        {jobD.detached && <p className="text-sm text-fg-2">The connection closed before the drill answered; it is still running on the server and this list updates when it finishes.</p>}
        {runB.error && !isDetached(runB.error) && <ErrorBanner error={runB.error} />}
        {runD.error && !isDetached(runD.error) && <ErrorBanner error={runD.error} />}

        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-2">
          {/* last backup */}
          <section aria-labelledby="last-backup" data-testid="last-backup" data-status={last?.status ?? 'none'}>
            <h3 id="last-backup" className="mb-2 text-sm font-medium text-fg-2">Last backup</h3>
            {!last ? <p className="text-sm text-fg-3">No backup yet. Back up now, or wait for the nightly job.</p> : (
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
                <dt className="text-fg-3">Status</dt>
                <dd className="flex flex-wrap items-center gap-2"><Badge tone={BACKUP_STATUS[last.status].tone}>{BACKUP_STATUS[last.status].label}</Badge><span className="text-fg-3" title={fmtExact(last.finishedAt ?? last.startedAt)}>{fmtAgo(last.finishedAt ?? last.startedAt)} · {last.trigger === 'manual' ? 'manual' : 'scheduled'}</span></dd>
                <dt className="text-fg-3">Size</dt><dd>{fmtBytes(last.sizeBytes)}</dd>
                <dt className="text-fg-3">SHA-256</dt><dd className="truncate font-mono text-[13px]" title={last.sha256 ?? undefined}>{last.sha256 ? `${last.sha256.slice(0, 16)}…` : '—'}</dd>
                <dt className="text-fg-3">Encrypted</dt><dd>{last.encrypted ? <span className="inline-flex items-center gap-1"><Icon name="lock" className="h-3.5 w-3.5 text-ok" />Yes</span> : <span className="text-bad">No</span>}</dd>
                <dt className="text-fg-3">Duration</dt><dd>{fmtDuration(last.durationMs)}</dd>
                <dt className="text-fg-3">Target</dt><dd className="break-all">{s.backups.target}{last.storageKey ? <span className="block font-mono text-xs text-fg-3">{last.storageKey}</span> : null}</dd>
                {last.error && <><dt className="text-fg-3">Error</dt><dd className="break-words text-bad">{last.error}</dd></>}
              </dl>
            )}
            <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 border-t border-line pt-3 text-sm">
              <dt className="text-fg-3">Last success</dt>
              <dd data-testid="last-success" className={cx(successAge !== null && successAge > 36 && 'font-medium text-warn')} title={fmtExact(s.backups.lastSuccessAt)}>
                {s.backups.lastSuccessAt ? `${fmtDateTime(s.backups.lastSuccessAt)} (${fmtAgo(s.backups.lastSuccessAt)})` : 'Never'}
              </dd>
              <dt className="text-fg-3">Next scheduled</dt>
              <dd title={fmtExact(s.backups.nextAt)}>{s.backups.nextAt ? `${fmtDateTime(s.backups.nextAt)} (${fmtAgo(s.backups.nextAt)})` : 'Not scheduled'}</dd>
            </dl>
          </section>

          {/* last restore drill */}
          <section aria-labelledby="last-drill" data-testid="last-drill" data-status={lastDrill?.status ?? 'none'}>
            <h3 id="last-drill" className="mb-2 text-sm font-medium text-fg-2">Last restore drill</h3>
            {!lastDrill ? <p className="text-sm text-fg-3">No drill yet. The runbook asks for one every month (RTO ≤ 1 h).</p> : (
              <>
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge tone={DRILL_STATUS[lastDrill.status].tone}>{DRILL_STATUS[lastDrill.status].label}</Badge>
                  <span className="text-fg-3" title={fmtExact(lastDrill.finishedAt ?? lastDrill.startedAt)}>{fmtAgo(lastDrill.finishedAt ?? lastDrill.startedAt)} · {fmtDuration(lastDrill.durationMs)}</span>
                  {lastDrill.checks.length > 0 && <span className="text-fg-3">· {lastDrill.checks.filter((c) => c.ok).length}/{lastDrill.checks.length} tables match</span>}
                </p>
                {lastDrill.error && <p className="mt-1.5 break-words text-sm text-bad">{lastDrill.error}</p>}
                {lastDrill.checks.length > 0 && (
                  <div className="mt-2 max-h-[260px] overflow-auto rounded-ctl border border-line" tabIndex={0} role="region" aria-label="Restore drill table checks">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 border-b border-line bg-surface"><tr><Th>Table</Th><Th right>Live</Th><Th right>Restored</Th><Th right>Match</Th></tr></thead>
                      <tbody className="divide-y divide-line">
                        {lastDrill.checks.map((c) => (
                          <tr key={c.table} data-testid="drill-check" data-ok={c.ok ? 'true' : 'false'} className={cx(!c.ok && 'bg-bad-soft')}>
                            <Td className="font-mono text-[13px]">{c.table}</Td>
                            <Td right>{fmtCount(c.live)}</Td>
                            <Td right>{fmtCount(c.restored)}</Td>
                            <Td right>{c.ok ? <span className="text-ok"><Icon name="check" className="inline h-4 w-4" /><span className="sr-only">Match</span></span> : <span className="font-medium text-bad">Differs</span>}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>
        </div>

        {/* history */}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-2">
          <section aria-labelledby="backup-history" className="min-w-0">
            <h3 id="backup-history" className="mb-2 text-sm font-medium text-fg-2">Backup history</h3>
            {backupsQ.isLoading ? <Spinner /> : backupsQ.error && !backupsQ.data ? <ErrorBanner error={backupsQ.error} /> : backups.length === 0 ? <p className="text-sm text-fg-3">No backups recorded.</p> : (
              <div className="relative overflow-x-auto rounded-ctl border border-line" tabIndex={0} role="region" aria-label="Backup history">
                <table className="w-full text-sm" data-testid="backup-table">
                  <thead className="border-b border-line"><tr><Th>Started</Th><Th>Status</Th><Th>Trigger</Th><Th right>Size</Th><Th right>Duration</Th><Th>SHA-256</Th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {(showAllB ? backups : backups.slice(0, 8)).map((b) => (
                      <tr key={b.id} data-testid="backup-row" data-id={b.id} data-status={b.status} data-error={b.error ?? undefined}>
                        <Td title={fmtExact(b.startedAt)}>{fmtDateTime(b.startedAt)}</Td>
                        <Td title={b.error ?? undefined}><Badge tone={BACKUP_STATUS[b.status].tone}>{BACKUP_STATUS[b.status].label}</Badge></Td>
                        <Td className="text-fg-2">{b.trigger === 'manual' ? 'Manual' : 'Scheduled'}</Td>
                        <Td right>{fmtBytes(b.sizeBytes)}</Td>
                        <Td right>{fmtDuration(b.durationMs)}</Td>
                        <Td className="font-mono text-[12px] text-fg-2" title={b.sha256 ?? undefined}>{b.sha256 ? b.sha256.slice(0, 10) : '—'}{b.encrypted && <Icon name="lock" className="ml-1.5 inline h-3 w-3 text-fg-3" />}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {backups.length > 8 && <button type="button" onClick={() => setShowAllB((v) => !v)} className="mt-2 text-sm font-medium text-accent hover:underline">{showAllB ? 'Show fewer' : `Show all ${backups.length}`}</button>}
          </section>

          <section aria-labelledby="drill-history" className="min-w-0">
            <h3 id="drill-history" className="mb-2 text-sm font-medium text-fg-2">Restore drills</h3>
            {drillsQ.isLoading ? <Spinner /> : drillsQ.error && !drillsQ.data ? <ErrorBanner error={drillsQ.error} /> : drills.length === 0 ? <p className="text-sm text-fg-3">No drills recorded.</p> : (
              <div className="relative overflow-x-auto rounded-ctl border border-line" tabIndex={0} role="region" aria-label="Restore drill history">
                <table className="w-full text-sm" data-testid="drill-table">
                  <thead className="border-b border-line"><tr><Th>Started</Th><Th>Status</Th><Th right>Duration</Th><Th right>Tables</Th><Th>Backup</Th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {(showAllD ? drills : drills.slice(0, 8)).map((d) => (
                      <tr key={d.id} data-testid="drill-row" data-id={d.id} data-status={d.status} data-checks={d.checks.length} data-error={d.error ?? undefined}>
                        <Td title={fmtExact(d.startedAt)}>{fmtDateTime(d.startedAt)}</Td>
                        <Td title={d.error ?? undefined}><Badge tone={DRILL_STATUS[d.status].tone}>{DRILL_STATUS[d.status].label}</Badge></Td>
                        <Td right>{fmtDuration(d.durationMs)}</Td>
                        <Td right className={cx(d.checks.some((c) => !c.ok) && 'text-bad')}>{d.checks.length ? `${d.checks.filter((c) => c.ok).length}/${d.checks.length}` : '—'}</Td>
                        <Td className="font-mono text-[12px] text-fg-2" title={d.backupId}>{d.backupId.slice(0, 8)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {drills.length > 8 && <button type="button" onClick={() => setShowAllD((v) => !v)} className="mt-2 text-sm font-medium text-accent hover:underline">{showAllD ? 'Show fewer' : `Show all ${drills.length}`}</button>}
          </section>
        </div>
        <p className="text-xs text-fg-3">Nightly encrypted backup; a failed backup raises “Backup failed”. Restore procedure: runbook §4.1.</p>
      </div>
    </Card>
  );
}

// ───────────────────────── alerts and messages ─────────────────────────

function RecentAlertsCard({ s }: { s: OpsSummary }) {
  const alerts = useAlerts('open', 10);
  const items = alerts.data?.items.slice(0, 5) ?? [];
  return (
    <Card data-testid="ops-alerts" className="min-w-0">
      <CardHead icon="bell" title="Recent alerts">
        <div className="flex flex-wrap items-center gap-1.5">
          {ALERT_SEVERITIES.filter((k) => s.alerts.bySeverity[k] > 0).map((k) => <Badge key={k} tone={SEVERITY_TONE[k]}>{s.alerts.bySeverity[k]} {SEVERITY_LABEL[k].toLowerCase()}</Badge>)}
          <Link href="/alerts" className="ml-1 text-sm font-medium text-accent hover:underline">All alerts</Link>
        </div>
      </CardHead>
      {alerts.isLoading ? <Spinner /> : items.length === 0 ? (
        <p className="px-4 py-6 text-sm text-fg-3">No open alerts. {s.alerts.open === 0 ? 'Everything is quiet.' : ''}</p>
      ) : (
        <ul className="divide-y divide-line">{items.map((a) => <li key={a.id}><AlertItem alert={a} compact isAdmin /></li>)}</ul>
      )}
    </Card>
  );
}

function MessagesCard({ s }: { s: OpsSummary }) {
  const staff = useIsStaff();
  const messages = useMessages(50);
  const [open, setOpen] = useState<MessageView | null>(null);
  const items = messages.data ?? [];
  const simulated = s.channels.email === 'simulated' || s.channels.telegram === 'simulated';
  return (
    <Card data-testid="ops-messages" className="min-w-0">
      <CardHead icon="mail" title="Messages">
        <span className="text-xs text-fg-3">Email and Telegram outbox</span>
      </CardHead>
      {simulated && <p className="border-b border-line px-4 py-2.5 text-xs text-fg-2">“Simulated” messages were recorded here instead of being sent{staff ? ': no SMTP server or bot token is configured yet.' : ': real delivery is not switched on for this installation yet.'}</p>}
      {messages.isLoading ? <Spinner /> : messages.error && !messages.data ? <div className="p-4"><ErrorBanner error={messages.error} /></div> : items.length === 0 ? (
        <p className="px-4 py-6 text-sm text-fg-3">No messages yet. Send a test alert to check the channels.</p>
      ) : (
        <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">
          {items.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                data-testid="message-row"
                data-id={m.id}
                data-channel={m.channel}
                data-status={m.status}
                data-kind={m.kind}
                onClick={() => setOpen(m)}
                className="flex w-full min-w-0 items-start gap-3 px-4 py-2.5 text-left hover:bg-surface-2"
              >
                <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-2 text-fg-2"><Icon name={m.channel === 'email' ? 'mail' : 'message'} className="h-3.5 w-3.5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{m.subject || kindLabel(m.kind)}</span>
                  <span className="block truncate text-xs text-fg-3">{m.channel === 'email' ? 'Email' : 'Telegram'} to {m.to}</span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <MessageStatusChip status={m.status} />
                  <span className="text-xs text-fg-3" title={fmtExact(m.createdAt)}>{fmtAgo(m.createdAt)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!open} onClose={() => setOpen(null)} title={open?.subject || 'Message'} wide>
        {open && (
          <div data-testid="message-preview" className="space-y-3">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
              <dt className="text-fg-3">Channel</dt><dd>{open.channel === 'email' ? 'Email' : 'Telegram'}</dd>
              <dt className="text-fg-3">To</dt><dd className="break-all">{open.to}</dd>
              <dt className="text-fg-3">Status</dt><dd><MessageStatusChip status={open.status} /></dd>
              <dt className="text-fg-3">Kind</dt><dd>{kindLabel(open.kind)}</dd>
              <dt className="text-fg-3">Created</dt><dd>{fmtExact(open.createdAt)}</dd>
              {open.error && <><dt className="text-fg-3">Error</dt><dd className="break-words text-bad">{open.error}</dd></>}
              {open.templateKey && <><dt className="text-fg-3">Template</dt><dd>{open.templateKey} · {open.templateVersion ? `v${open.templateVersion}` : 'default'}</dd></>}
            </dl>
            {open.html
              ? <EmailPreviewFrame title="Email as sent" html={open.html} height={520} />
              : <pre tabIndex={0} aria-label="Message body" className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-ctl border border-line bg-surface-2 p-3 font-sans text-sm">{open.body}</pre>}
            {open.html && (
              <details className="text-sm"><summary className="cursor-pointer text-fg-2">Plain-text version</summary>
                <pre tabIndex={0} aria-label="Message body" className="mt-2 max-h-[40vh] overflow-auto whitespace-pre-wrap break-words rounded-ctl border border-line bg-surface-2 p-3 font-sans text-sm">{open.body}</pre>
              </details>
            )}
          </div>
        )}
      </Dialog>
    </Card>
  );
}
