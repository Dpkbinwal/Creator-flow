'use client';
// Alerts (Phase 9: docs/15 §5). Every operational alert this member can see: editors their workspace's, admins also the
// system-wide ones. Open / Resolved / All; each row has its severity, kind, message, first / last seen, how often it
// happened, where it was delivered and its runbook section. Anyone can acknowledge; admins resolve.
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Icon } from '../../../components/icons';
import { AlertItem } from '../../../components/ops';
import { cx } from '../../../components/publishing';
import { Card, ErrorBanner, PageHeader, Spinner } from '../../../components/ui';
import { ALERT_SEVERITIES, atLeast } from '../../../lib/api';
import { SEVERITY_LABEL, useAlerts, useAlertsLive, type AlertStatus } from '../../../lib/ops';
import { useMe } from '../../../lib/session';

const TABS: { key: AlertStatus; label: string }[] = [{ key: 'open', label: 'Open' }, { key: 'resolved', label: 'Resolved' }, { key: 'all', label: 'All' }];

export default function AlertsPage() {
  return <Suspense fallback={<Spinner />}><Alerts /></Suspense>;
}

function Alerts() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const { data: me } = useMe();
  const isAdmin = atLeast(me?.role, 'admin');
  const [status, setStatus] = useState<AlertStatus>(() => (TABS.some((t) => t.key === params.get('status')) ? (params.get('status') as AlertStatus) : 'open'));
  useEffect(() => {
    const next = status === 'open' ? '' : `status=${status}`;
    if (next !== params.toString()) router.replace(`${path}${next ? `?${next}` : ''}`, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const alerts = useAlerts(status, 100);
  const live = useAlertsLive();
  const items = alerts.data?.items ?? [];
  const bySeverity = ALERT_SEVERITIES.map((s) => ({ s, n: items.filter((a) => a.severity === s && !a.resolvedAt).length })).filter((x) => x.n > 0);

  const onKeyTabs = (e: React.KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.key === status);
    const next = e.key === 'ArrowRight' ? (i + 1) % TABS.length : e.key === 'ArrowLeft' ? (i - 1 + TABS.length) % TABS.length : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    setStatus(TABS[next].key);
    (e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next])?.focus();
  };

  return (
    <div data-testid="alerts-page" data-status={status} data-state={alerts.isLoading ? 'loading' : alerts.data ? 'ready' : 'error'} className="flex min-w-0 flex-col gap-5">
      <PageHeader
        title="Alerts"
        subtitle={me && me.platformRole !== 'none' ? 'Operational alerts for this workspace and the whole installation. Each one names the runbook section to follow.' : 'Operational alerts for your workspace. Each one says what to do next.'}
        actions={isAdmin ? (
          <Link href="/ops" className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium hover:bg-surface-2">
            <Icon name="pulse" className="h-4 w-4" />Ops
          </Link>
        ) : undefined}
      />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div role="tablist" aria-label="Alert status" onKeyDown={onKeyTabs} className="flex rounded-ctl border border-line-2 p-0.5">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`alerts-tab-${t.key}`}
              aria-selected={status === t.key}
              aria-controls="alerts-panel"
              tabIndex={status === t.key ? 0 : -1}
              onClick={() => setStatus(t.key)}
              className={cx('h-8 rounded-[6px] px-3 text-sm', status === t.key ? 'bg-ink font-medium text-ink-fg' : 'text-fg-2 hover:text-fg')}
            >
              {t.label}
            </button>
          ))}
        </div>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-3" aria-live="polite">
          {alerts.data && (
            <span>
              {items.length} alert{items.length === 1 ? '' : 's'}
              {alerts.data.unacknowledged ? ` · ${alerts.data.unacknowledged} unacknowledged` : ''}
              {status !== 'resolved' && bySeverity.length > 0 && ` · ${bySeverity.map((x) => `${x.n} ${SEVERITY_LABEL[x.s].toLowerCase()}`).join(', ')}`}
            </span>
          )}
          <span className="flex items-center gap-1.5 text-xs" title={live ? 'Receiving live updates' : 'Reconnecting'}>
            <span className={cx('h-1.5 w-1.5 rounded-full', live ? 'bg-ok' : 'bg-warn')} />{live ? 'Live' : 'Reconnecting…'}
          </span>
        </p>
      </div>

      <div id="alerts-panel" role="tabpanel" aria-labelledby={`alerts-tab-${status}`} className={cx('min-w-0 transition-opacity', alerts.isPlaceholderData && 'opacity-60')}>
        {alerts.isLoading ? <Spinner /> : alerts.error && !alerts.data ? <ErrorBanner error={alerts.error} /> : items.length === 0 ? (
          <Card className="flex flex-col items-center px-6 py-12 text-center" data-testid="alerts-empty">
            <span className="grid h-10 w-10 place-items-center rounded-full bg-ok-soft text-ok"><Icon name="check" className="h-5 w-5" /></span>
            <p className="mt-3 text-md font-medium">{status === 'open' ? 'No open alerts' : status === 'resolved' ? 'No resolved alerts yet' : 'No alerts yet'}</p>
            <p className="mt-1 max-w-md text-sm text-fg-2">
              {me && me.platformRole !== 'none' ? 'Failed runs, budgets, provider outages, queue backlogs, publishing problems, low disk space and failed backups raise an alert here, in the bell and on the configured channels.' : 'Failed runs, budgets, provider outages and publishing problems raise an alert here, in the bell and on the configured channels.'}
            </p>
          </Card>
        ) : (
          <Card>
            <ul className="divide-y divide-line">
              {items.map((a) => <li key={a.id}><AlertItem alert={a} isAdmin={isAdmin} /></li>)}
            </ul>
          </Card>
        )}
      </div>
    </div>
  );
}
