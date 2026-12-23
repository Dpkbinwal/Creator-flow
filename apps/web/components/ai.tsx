'use client';
// Building blocks for AI model settings (docs/10, FR-AI-01..07, FR-BUD-01..04).
// Every status is shown as words next to its colour, so nothing depends on colour alone.
import { tierAllowed } from '@cf/shared';
import type { AiProviderView, Capability, HealthStatus, Mode, Preset, Price, SimFault, Tier } from '../lib/api';
import type { IconName } from './icons';
import { Badge } from './ui';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/** Short names for chips and headings (CAPABILITY_LABEL is the long form). */
export const CAP_SHORT: Record<Capability, string> = {
  text: 'Text', image: 'Images', speech: 'Voice-over', transcribe: 'Captions', video: 'Scene video', motion_html: 'Motion HTML', stock: 'Stock footage',
};
export const CAP_ICON: Record<Capability, IconName> = {
  text: 'pen', image: 'image', speech: 'mic', transcribe: 'film', video: 'video', motion_html: 'spark', stock: 'search',
};

export const TIER_LABEL: Record<Tier, string> = { local: 'Local', cloud_free: 'Cloud free', cloud_paid: 'Cloud paid' };
export const MODE_HELP: Record<Mode, string> = {
  local: 'Local engines only. Nothing leaves this machine and nothing is billed.',
  cloud_free: 'Local engines and free cloud tiers. Paid providers are skipped.',
  cloud_paid: 'Everything in the list, paid providers included. Spend counts against the budget.',
};

export const PRESET_INFO: Record<Preset, { label: string; body: string }> = {
  all_local: { label: 'All Local', body: 'Every job runs on local engines. Free and private: nothing leaves the installation.' },
  hybrid: { label: 'Hybrid', body: 'Free cloud tiers and local voice first; paid only where quality matters. Recommended.' },
  all_cloud: { label: 'All Cloud', body: 'Cloud providers for every job. Fastest without a GPU; paid fallbacks allowed.' },
};

export const FAULT_LABEL: Record<SimFault, string> = {
  none: 'None (healthy)', down: 'Down (server errors)', rate_limited: 'Rate limited (429)', auth: 'Bad key (401)', slow: 'Slow (timeouts)',
};

/** Error classes (docs/07 §6) in plain words, for key tests and step errors. */
export const ERROR_WORDS: Record<string, string> = {
  AuthError: 'The key was rejected. Check it was copied in full and is still active.',
  QuotaError: 'Rate limited or out of quota. Try again later or raise the plan limit.',
  TransientError: 'The provider did not answer in time or is down. Try again shortly.',
  ResourceError: 'The engine is out of resources (memory or GPU).',
  BadOutputError: 'The provider answered, but the reply was unusable.',
  PermanentError: 'The request cannot succeed as sent.',
};

// ───────── money ─────────
/** Spend: always two decimals; tiny non-zero amounts read as "<$0.01" rather than "$0.00". */
export const money = (n: number) => (n > 0 && n < 0.005 ? '<$0.01' : `$${n.toFixed(2)}`);
/** Unit prices keep their precision: $0.003, $0.10, $2. */
export const unitUsd = (n: number) => (n >= 1 && Number.isInteger(n) ? `$${n}` : n >= 0.01 ? `$${n.toFixed(2)}` : `$${+n.toFixed(4)}`);
const int = (n: number) => n.toLocaleString('en-US');

export function priceText(price: Price, tier: Tier, rpd?: number): string {
  switch (price.kind) {
    case 'free': return tier === 'local' ? 'Free · runs on this machine' : rpd ? `Free tier · ${int(rpd)} requests/day` : 'Free tier';
    case 'tokens': return `${unitUsd(price.inPerM)} / ${unitUsd(price.outPerM)} per 1M tokens (in / out)`;
    case 'per_image': return `${unitUsd(price.usd)} per image`;
    case 'per_1k_chars': return `${unitUsd(price.usd)} per 1,000 characters`;
    case 'per_second': return `${unitUsd(price.usd)} per second of video`;
    case 'per_minute': return `${unitUsd(price.usd)} per minute of audio`;
  }
}

// ───────── health ─────────
export const HEALTH: Record<HealthStatus, { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral'; dot: string }> = {
  up: { label: 'Up', tone: 'ok', dot: 'bg-ok' },
  degraded: { label: 'Degraded', tone: 'warn', dot: 'bg-warn' },
  down: { label: 'Down', tone: 'bad', dot: 'bg-bad' },
  circuit_open: { label: 'Circuit open', tone: 'bad', dot: 'bg-bad' },
  unavailable: { label: 'Unavailable', tone: 'neutral', dot: 'bg-fg-3' },
  not_configured: { label: 'No key', tone: 'neutral', dot: 'border-2 border-fg-3 bg-transparent' },
};
export const BREAKER_LABEL = { closed: 'Closed', open: 'Open: calls skipped for now', half_open: 'Half-open: trying one call' } as const;

export function HealthDot({ status, size = 8 }: { status: HealthStatus; size?: number }) {
  return <span aria-hidden className={cx('inline-block shrink-0 rounded-full', HEALTH[status].dot)} style={{ width: size, height: size }} />;
}
export function HealthLabel({ status }: { status: HealthStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <HealthDot status={status} />
      <span className={cx('font-medium', { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad', neutral: 'text-fg-2' }[HEALTH[status].tone])}>{HEALTH[status].label}</span>
    </span>
  );
}

export function TierBadge({ tier }: { tier: Tier }) {
  return <Badge tone={tier === 'cloud_paid' ? 'accent' : tier === 'cloud_free' ? 'info' : 'neutral'}>{TIER_LABEL[tier]}</Badge>;
}

export const quotaLeft = (p: AiProviderView) => (p.quota.limit === null ? Infinity : p.quota.limit - p.quota.used);

/**
 * Why the router would pass over this provider for a capability in `mode`, or null if it is eligible.
 * A best-effort mirror of the server router (FR-AI-03) for display only; the server decides.
 */
export function skipReason(p: AiProviderView | undefined, mode: Mode): string | null {
  if (!p) return 'Unknown provider';
  if (!tierAllowed(p.tier, mode)) return 'Skipped: not allowed in this mode';
  switch (p.health.status) {
    case 'down': return 'Skipped while down';
    case 'circuit_open': return 'Skipped: circuit open';
    case 'unavailable': return p.health.reason ? `Unavailable: ${p.health.reason.replace(/^unavailable:\s*/i, '')}` : 'Unavailable';
    case 'not_configured': return 'Skipped: no key';
  }
  if (quotaLeft(p) <= 0) return 'Skipped: daily quota used up';
  return null;
}

/** A labelled meter: value text first, the bar only reinforces it. */
export function Meter({ value, max, tone = 'accent', label, className }: { value: number; max: number; tone?: 'accent' | 'ok' | 'warn' | 'bad' | 'fg'; label: string; className?: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : value > 0 ? 100 : 0;
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className={cx('h-1.5 overflow-hidden rounded-full bg-surface-3', className)}>
      <div className={cx('h-full rounded-full transition-[width] duration-500', { accent: 'bg-accent', ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', fg: 'bg-fg-3' }[tone])} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Small square icon button with an accessible name. */
export function IconButton({ label, icon, className, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...p}
      className={cx('grid h-7 w-7 place-items-center rounded-ctl text-fg-3 transition-colors hover:bg-surface-3 hover:text-fg disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent', className)}
    >
      {icon}
    </button>
  );
}

/** Segmented single-choice control (radiogroup). */
export function Segmented<T extends string>({ label, value, options, onChange, disabled, size = 'md' }: {
  label: string; value: T; options: { value: T; label: string; disabled?: boolean; title?: string }[]; onChange: (v: T) => void; disabled?: boolean; size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cx('inline-flex flex-wrap rounded-ctl border border-line-2 bg-surface p-0.5', size === 'sm' ? 'text-xs' : 'text-sm')}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={disabled || o.disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cx(
            'rounded-[6px] px-2.5 transition-colors disabled:cursor-not-allowed',
            size === 'sm' ? 'py-1' : 'py-1.5',
            value === o.value ? 'bg-surface-3 font-medium text-fg' : 'text-fg-3 hover:text-fg disabled:hover:text-fg-3',
            (disabled || o.disabled) && value !== o.value && 'opacity-50',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const clockTime = (iso: string | number) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export const shortDate = (iso: string) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' });
export const shortDateTime = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
