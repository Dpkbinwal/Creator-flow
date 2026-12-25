'use client';
// Operations building blocks (Phase 9: docs/15 §4–5): severity chips, the alert row shared by the top-bar bell and the
// Alerts page, delivery chips, the bell itself (prototype shell(): `.iconbtn` with `bell` + dot) and the live toasts for
// high and critical alerts. Real data only.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { ALERT_RULES, type AlertKind, type AlertSeverity, type ChannelModes, type MessageView, type OpsAlertView } from '../lib/api';
import { useLiveEvent } from '../lib/live';
import {
  CHANNEL_LABEL, fmtAgo, fmtExact, SEVERITY_LABEL, SEVERITY_RANK, SEVERITY_TONE, useAckAlert, useAlerts, useAlertsLive, useResolveAlert,
} from '../lib/ops';
import { Icon } from './icons';
import { cx } from './publishing';
import { Badge, ErrorBanner } from './ui';

// ───────────────────────── chips ─────────────────────────

const SEV_DOT: Record<AlertSeverity, string> = { info: 'bg-info', medium: 'bg-warn', high: 'bg-bad', critical: 'bg-bad' };

/** Severity as a chip: colour plus the written word (never colour alone). Critical is solid red. */
export function SeverityChip({ severity }: { severity: AlertSeverity }) {
  if (severity === 'critical') {
    return (
      <span data-severity={severity} className="inline-flex items-center gap-1.5 rounded-full bg-bad px-2 py-0.5 text-xs font-semibold text-bg">
        <Icon name="alert" className="h-3 w-3" />{SEVERITY_LABEL[severity]}
      </span>
    );
  }
  return (
    <span data-severity={severity} className="contents">
      <Badge tone={SEVERITY_TONE[severity]}><span aria-hidden className={cx('mr-1.5 inline-block h-1.5 w-1.5 rounded-full', SEV_DOT[severity])} />{SEVERITY_LABEL[severity]}</Badge>
    </span>
  );
}

const DELIVERY_TONE = { sent: 'ok', simulated: 'info', failed: 'bad', skipped: 'neutral' } as const;
const DELIVERY_LABEL = { sent: 'Sent', simulated: 'Simulated', failed: 'Failed', skipped: 'Skipped' } as const;

/** Where an alert went: one chip per channel (Email · Simulated). The detail (why skipped / failed) is the tooltip. */
export function Deliveries({ deliveries }: { deliveries: OpsAlertView['deliveries'] }) {
  if (!deliveries.length) return <span className="text-xs text-fg-3">No deliveries yet</span>;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Deliveries">
      {deliveries.map((d, i) => (
        <li key={`${d.channel}-${i}`} data-channel={d.channel} data-status={d.status} title={[d.detail, fmtExact(d.at)].filter(Boolean).join(' · ')}>
          <Badge tone={DELIVERY_TONE[d.status]}>{CHANNEL_LABEL[d.channel] ?? d.channel} · {DELIVERY_LABEL[d.status]}</Badge>
        </li>
      ))}
    </ul>
  );
}

const MESSAGE_TONE = { sent: 'ok', simulated: 'info', failed: 'bad', skipped: 'neutral' } as const;
const MESSAGE_LABEL = { sent: 'Sent', simulated: 'Simulated', failed: 'Failed', skipped: 'Skipped' } as const;
export function MessageStatusChip({ status }: { status: MessageView['status'] }) {
  return <span data-testid="message-status" data-status={status} className="contents"><Badge tone={MESSAGE_TONE[status]}>{MESSAGE_LABEL[status]}</Badge></span>;
}

const MODE_INFO: Record<string, { label: string; tone: 'ok' | 'info' | 'neutral'; note: string }> = {
  smtp: { label: 'SMTP', tone: 'ok', note: 'Emails are sent through the configured SMTP server.' },
  bot: { label: 'Bot', tone: 'ok', note: 'Messages are sent by the configured Telegram bot.' },
  simulated: { label: 'Simulated', tone: 'info', note: 'Not configured yet: messages are recorded in Ops → Messages instead of being sent.' },
  off: { label: 'Off', tone: 'neutral', note: 'Turned off in Settings → Notifications.' },
};
/** How a channel delivers right now: SMTP / Bot (real), Simulated (recorded only) or Off. */
export function ChannelModeBadge({ channel, mode }: { channel: keyof ChannelModes; mode: string }) {
  const m = MODE_INFO[mode] ?? { label: mode, tone: 'neutral' as const, note: '' };
  return (
    <span data-testid={`channel-${channel}`} data-mode={mode} title={m.note} className="inline-flex items-center gap-1.5 text-sm">
      <span className="text-fg-2">{channel === 'email' ? 'Email' : 'Telegram'}</span><Badge tone={m.tone}>{m.label}</Badge>
    </span>
  );
}
export const channelNote = (mode: string) => MODE_INFO[mode]?.note ?? '';

// ───────────────────────── alert row ─────────────────────────

export const kindLabel = (k: AlertKind | string) => ALERT_RULES[k as AlertKind]?.label ?? k;

function AlertLink({ href, className, onClick, children }: { href: string; className?: string; onClick?: () => void; children: React.ReactNode }) {
  return href.startsWith('/')
    ? <Link href={href} className={className} onClick={onClick}>{children}</Link>
    : <a href={href} target="_blank" rel="noreferrer" className={className} onClick={onClick}>{children}</a>;
}

/**
 * One alert: severity, kind, title and message, when it was first / last seen and how often, where it was delivered,
 * the runbook section, a link to the thing it is about, and Acknowledge (anyone) / Resolve (admins).
 * `compact` is the bell's version (no deliveries, no first-seen).
 */
export function AlertItem({ alert: a, compact, isAdmin, onNavigate }: { alert: OpsAlertView; compact?: boolean; isAdmin?: boolean; onNavigate?: () => void }) {
  const ack = useAckAlert();
  const resolve = useResolveAlert();
  const acked = !!a.acknowledgedAt;
  const resolved = !!a.resolvedAt;
  const err = ack.error ?? resolve.error;
  return (
    <article
      data-testid="alert-item"
      data-alert-id={a.id}
      data-kind={a.kind}
      data-acked={acked ? 'true' : 'false'}
      data-resolved={resolved ? 'true' : 'false'}
      aria-label={`${SEVERITY_LABEL[a.severity]}: ${a.title}`}
      className={cx('flex min-w-0 gap-3', compact ? 'px-4 py-3' : 'p-4', acked && !resolved && 'bg-surface-2/40')}
    >
      {!compact && <span aria-hidden className={cx('mt-1.5 h-2 w-2 shrink-0 rounded-full', resolved ? 'bg-fg-3' : SEV_DOT[a.severity])} />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <SeverityChip severity={a.severity} />
          <span className="text-xs text-fg-3">{kindLabel(a.kind)}</span>
          {a.count > 1 && <span className="rounded-full border border-line-2 px-1.5 font-mono text-[11px] leading-[16px] text-fg-2" title={`Happened ${a.count} times`}>×{a.count}</span>}
          <span className="ml-auto shrink-0 text-xs text-fg-3" title={`Last seen ${fmtExact(a.lastAt)}`}>{fmtAgo(a.lastAt)}</span>
        </div>
        <p className={cx('mt-1.5 break-words font-medium', resolved && 'text-fg-2')}>{a.title}</p>
        {a.message && <p className={cx('mt-0.5 whitespace-pre-line break-words text-sm text-fg-2', compact && 'line-clamp-3')}>{a.message}</p>}

        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-3">
          {!compact && (
            <span title={fmtExact(a.firstAt)}>First seen {fmtAgo(a.firstAt)}{a.count > 1 ? ` · last ${fmtAgo(a.lastAt)}` : ''}</span>
          )}
          {a.runbook && <span className="inline-flex items-center gap-1"><Icon name="info" className="h-3 w-3" />Runbook {a.runbook}</span>}
          {a.link && (
            <AlertLink href={a.link} onClick={onNavigate} className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
              Open<Icon name={a.link.startsWith('/') ? 'chevron' : 'external'} className="h-3 w-3" />
            </AlertLink>
          )}
        </div>

        {!compact && <div className="mt-2.5"><Deliveries deliveries={a.deliveries} /></div>}

        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {resolved ? (
            <span className="text-xs text-fg-3" title={fmtExact(a.resolvedAt)}>Resolved {fmtAgo(a.resolvedAt)}</span>
          ) : acked ? (
            <span className="inline-flex items-center gap-1 text-xs text-fg-3" title={fmtExact(a.acknowledgedAt)}>
              <Icon name="check" className="h-3.5 w-3.5 text-ok" />Acknowledged{a.acknowledgedByName ? ` by ${a.acknowledgedByName}` : ''} · {fmtAgo(a.acknowledgedAt)}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => ack.mutate(a.id)}
              disabled={ack.isPending}
              className="inline-flex h-7 items-center gap-1.5 rounded-ctl border border-line-2 bg-surface px-2.5 text-sm font-medium hover:bg-surface-2 disabled:opacity-50"
            >
              <Icon name="check" className="h-3.5 w-3.5" />{ack.isPending ? 'Acknowledging…' : 'Acknowledge'}
            </button>
          )}
          {isAdmin && !resolved && (
            <button
              type="button"
              onClick={() => resolve.mutate(a.id)}
              disabled={resolve.isPending}
              className="inline-flex h-7 items-center gap-1.5 rounded-ctl px-2.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-50"
            >
              {resolve.isPending ? 'Resolving…' : 'Resolve'}
            </button>
          )}
        </div>
        {err && <div className="mt-2"><ErrorBanner error={err} /></div>}
      </div>
    </article>
  );
}

// ───────────────────────── top-bar bell ─────────────────────────

/**
 * The top-bar bell (all members): a count of unacknowledged alerts on the icon, and a popover with the latest open
 * alerts. Accessible: a button with aria-expanded; Escape closes and returns focus to the bell; clicking outside closes.
 */
export function NotificationBell({ isAdmin }: { isAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const path = usePathname();
  const alerts = useAlerts('open', 10);
  useAlertsLive();
  const n = alerts.data?.unacknowledged ?? 0;
  const items = alerts.data?.items ?? [];
  const top = items.filter((a) => !a.acknowledgedAt).reduce<AlertSeverity | null>((m, a) => (!m || SEVERITY_RANK[a.severity] > SEVERITY_RANK[m] ? a.severity : m), null);
  const urgent = top === 'high' || top === 'critical';

  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btn.current?.focus(); }
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !btn.current?.contains(t)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown); };
  }, [open]);

  return (
    <div className="relative">
      <button
        ref={btn}
        type="button"
        data-testid="bell"
        data-count={n}
        aria-label={`Notifications${n ? `, ${n} unacknowledged alert${n === 1 ? '' : 's'}` : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title="Alerts"
        onClick={() => setOpen((o) => !o)}
        className={cx('relative grid h-[34px] w-[34px] place-items-center rounded-[9px] text-fg-2 hover:bg-surface-2 hover:text-fg', open && 'bg-surface-2 text-fg')}
      >
        <Icon name="bell" className="h-[18px] w-[18px]" />
        {n > 0 && (
          <span
            aria-hidden
            data-testid="bell-count"
            className={cx('absolute -right-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full border-2 border-bg px-1 font-mono text-[10px] font-semibold leading-none text-bg', urgent ? 'bg-bad' : 'bg-accent')}
          >
            {n > 9 ? '9+' : n}
          </span>
        )}
      </button>
      {open && (
        <div
          ref={panel}
          id={id}
          role="dialog"
          aria-label="Alerts"
          tabIndex={-1}
          className="fixed inset-x-2 top-14 z-40 flex max-h-[min(560px,calc(100vh-72px))] flex-col overflow-hidden rounded-card border border-line bg-surface-solid shadow-lg focus:outline-none sm:absolute sm:inset-x-auto sm:right-0 sm:top-[42px] sm:w-[400px]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <h2 className="font-semibold tracking-tight">Alerts</h2>
            <span className="text-xs text-fg-3">{n ? `${n} unacknowledged` : 'All caught up'}</span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto" data-testid="bell-list">
            {alerts.isLoading ? (
              <p className="px-4 py-8 text-center text-sm text-fg-3">Loading…</p>
            ) : alerts.error && !alerts.data ? (
              <div className="p-4"><ErrorBanner error={alerts.error} /></div>
            ) : items.length === 0 ? (
              <div className="flex flex-col items-center px-6 py-10 text-center">
                <span className="grid h-9 w-9 place-items-center rounded-full bg-ok-soft text-ok"><Icon name="check" className="h-5 w-5" /></span>
                <p className="mt-2.5 font-medium">No open alerts</p>
                <p className="mt-0.5 text-sm text-fg-2">Failed runs, publishing problems, budgets, backups and disk space show up here.</p>
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {items.map((a) => <li key={a.id}><AlertItem alert={a} compact isAdmin={isAdmin} onNavigate={() => setOpen(false)} /></li>)}
              </ul>
            )}
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2.5">
            <Link href="/alerts" onClick={() => setOpen(false)} className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline">
              All alerts<Icon name="chevron" className="h-3.5 w-3.5" />
            </Link>
            {isAdmin && <Link href="/ops" onClick={() => setOpen(false)} className="text-sm text-fg-2 hover:text-fg">Ops</Link>}
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── live toasts ─────────────────────────

interface Toast { key: string; alertId: string; severity: AlertSeverity; title: string; kind: string }

/** High and critical alerts also pop up as a toast (the bell and lists update from the same event). */
export function AlertToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const dismiss = (key: string) => {
    setToasts((t) => t.filter((x) => x.key !== key));
    const tm = timers.current.get(key);
    if (tm) { clearTimeout(tm); timers.current.delete(key); }
  };
  useLiveEvent<{ alertId: string; kind: string; severity: AlertSeverity; title: string }>('alert.raised', (p) => {
    if (!p || (p.severity !== 'high' && p.severity !== 'critical')) return;
    const key = `${p.alertId}-${Date.now()}`;
    setToasts((t) => [...t.filter((x) => x.alertId !== p.alertId), { key, ...p }].slice(-3));
    timers.current.set(key, setTimeout(() => dismiss(key), p.severity === 'critical' ? 20_000 : 10_000));
  });
  useEffect(() => () => { timers.current.forEach(clearTimeout); }, []);

  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-3 bottom-[4.5rem] z-50 flex flex-col items-stretch gap-2 sm:inset-x-auto sm:right-4 sm:w-[360px]">
      {toasts.map((t) => (
        <div key={t.key} data-testid="alert-toast" role="status" className="pointer-events-auto flex items-start gap-3 rounded-card border border-line bg-surface-solid p-3.5 shadow-lg">
          <span className={cx('mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full', t.severity === 'critical' ? 'bg-bad text-bg' : 'bg-bad-soft text-bad')}><Icon name="alert" className="h-4 w-4" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-fg-3">{SEVERITY_LABEL[t.severity]} · {kindLabel(t.kind)}</p>
            <p className="mt-0.5 break-words text-sm font-medium">{t.title}</p>
            <Link href="/alerts" onClick={() => dismiss(t.key)} className="mt-1 inline-block text-sm font-medium text-accent hover:underline">View alerts</Link>
          </div>
          <button type="button" onClick={() => dismiss(t.key)} aria-label="Dismiss" className="rounded-ctl p-1 text-fg-3 hover:bg-surface-2 hover:text-fg"><Icon name="x" className="h-3.5 w-3.5" /></button>
        </div>
      ))}
    </div>
  );
}

// ───────────────────────── test alert result ─────────────────────────

/** What a test alert did per channel ("In-app · Sent, Email · Simulated, Telegram · Skipped"). */
export function TestAlertResult({ alert, onDismiss }: { alert: OpsAlertView; onDismiss: () => void }) {
  return (
    <div role="status" data-testid="test-alert-result" data-alert-id={alert.id} className="flex items-start gap-2.5 rounded-card border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-sm text-fg">
      <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-ok" />
      <div className="min-w-0 flex-1">
        <p>Test alert sent{alert.count > 1 ? ` (×${alert.count})` : ''}. It is in the bell; deliveries:</p>
        <div className="mt-1.5"><Deliveries deliveries={alert.deliveries} /></div>
        {alert.deliveries.some((d) => d.status === 'simulated') && (
          <p className="mt-1.5 text-fg-2">Simulated messages are recorded in Ops → Messages instead of being sent (no SMTP server or bot token configured yet).</p>
        )}
      </div>
      <button type="button" onClick={onDismiss} aria-label="Dismiss" className="rounded-ctl p-1 text-fg-3 hover:bg-surface-2 hover:text-fg"><Icon name="x" className="h-3.5 w-3.5" /></button>
    </div>
  );
}
