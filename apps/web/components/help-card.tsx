'use client';
// FR-SET-03: Settings → Help. Where to read how CreatorFlow works, where to look when something is stuck, and (for
// admins) a live system status summary from the Ops data, with a link to the full Ops page.
import Link from 'next/link';
import { useOpsSummary } from '../lib/ops';
import { useIsStaff } from '../lib/session';
import { ShowChecklistButton } from './onboarding';
import { docsUrl } from '../lib/public-config';
import { Icon, type IconName } from './icons';
import { Badge, Card } from './ui';

const LINKS: { href: string; label: string; hint: string; icon: IconName; admin?: boolean }[] = [
  { href: '/runs', label: 'Runs', hint: 'Every automation run, its steps and what it is waiting for', icon: 'play' },
  { href: '/ai', label: 'AI models', hint: 'Which provider each step uses, keys, budgets and spend', icon: 'spark', admin: true },
  { href: '/social', label: 'Social accounts', hint: 'Connections, and the "Reconnect" fix when publishing pauses', icon: 'share' },
  { href: '/ops', label: 'Ops & alerts', hint: 'Queues, failures, backups and every open alert', icon: 'shield', admin: true },
  { href: '/privacy', label: 'Privacy policy', hint: 'What we store and why', icon: 'compass' },
  { href: '/terms', label: 'Terms', hint: 'The service terms', icon: 'check' },
];

const ago = (s: number) => (s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86_400)} days`);

export function HelpCard({ isAdmin }: { isAdmin: boolean }) {
  const ops = useOpsSummary({ enabled: isAdmin });
  const isStaff = useIsStaff();
  const s = ops.data;
  const health = s?.health;
  const down = health ? (['db', 'redis', 'storage'] as const).filter((k) => health[k] !== 'up') : [];
  return (
    <div className="space-y-4">
      <Card className="p-4 sm:p-5">
        <h3 className="font-medium">Guides and links</h3>
        <Link href="/help" className="mt-2 flex items-center gap-2 text-sm text-accent underline-offset-2 hover:underline">
          <Icon name="info" className="h-4 w-4" />Help centre: step-by-step answers for runs, approvals, publishing and your account
        </Link>
        {isAdmin && <ShowChecklistButton />}
        {isStaff && (
          <Link href="/guide" className="mt-2 flex items-center gap-2 text-sm text-accent underline-offset-2 hover:underline">
            <Icon name="board" className="h-4 w-4" />Platform guide (staff): the pipeline, AI models, skills and connectors
          </Link>
        )}
        {docsUrl ? (
          <a href={docsUrl} target="_blank" rel="noreferrer" className="mt-2 flex items-center gap-2 text-sm text-accent underline-offset-2 hover:underline">
            <Icon name="board" className="h-4 w-4" />Documentation: how the pipeline, approvals and publishing work
          </a>
        ) : (
          <p className="mt-1 text-sm text-fg-3">Your administrator can link the documentation here (NEXT_PUBLIC_DOCS_URL).</p>
        )}
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {LINKS.filter((l) => !l.admin || isAdmin).map((l) => (
            <li key={l.href}>
              <Link href={l.href} className="flex items-start gap-3 rounded-ctl border border-line p-3 hover:bg-surface-2">
                <Icon name={l.icon} className="mt-0.5 h-4 w-4 shrink-0 text-fg-3" />
                <span><span className="block text-sm font-medium">{l.label}</span><span className="block text-xs text-fg-3">{l.hint}</span></span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      <Card className="p-4 sm:p-5" aria-live="polite">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">System status</h3>
          {isAdmin && <Link href="/ops" className="text-sm text-accent underline-offset-2 hover:underline">Open Ops</Link>}
        </div>
        {!isAdmin ? (
          <p className="mt-1 text-sm text-fg-2">If a run is stuck or publishing paused, the run page says why and what to do next. Your workspace admins see the full system status.</p>
        ) : ops.isLoading ? (
          <p className="mt-1 text-sm text-fg-3">Checking…</p>
        ) : !s ? (
          <p className="mt-1 text-sm text-bad">The status could not be loaded. Try again in a moment.</p>
        ) : (
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
            {health && <div><dt className="text-xs text-fg-3">Services</dt><dd>{down.length ? <Badge tone="bad">{down.join(', ')} down</Badge> : <Badge tone="ok">All up</Badge>}</dd></div>}
            <div><dt className="text-xs text-fg-3">Open alerts</dt><dd>{s.alerts.open ? <Badge tone={s.alerts.bySeverity.critical ? 'bad' : 'warn'}>{s.alerts.open}</Badge> : <Badge tone="ok">None</Badge>}</dd></div>
            <div><dt className="text-xs text-fg-3">Runs now / failed (24 h)</dt><dd className="font-mono">{s.runs.active} / {s.runs.failed24h}</dd></div>
            <div><dt className="text-xs text-fg-3">Waiting for a person</dt><dd className="font-mono">{s.runs.waitingGate}</dd></div>
            <div><dt className="text-xs text-fg-3">Version</dt><dd className="font-mono">{s.version}</dd></div>
            {s.backups && s.disk && (
              <>
                <div><dt className="text-xs text-fg-3">Up for</dt><dd>{ago(s.uptimeS)}</dd></div>
                <div><dt className="text-xs text-fg-3">Last backup</dt><dd>{s.backups.lastSuccessAt ? new Date(s.backups.lastSuccessAt).toLocaleString() : <span className="text-warn">None yet</span>}</dd></div>
                <div><dt className="text-xs text-fg-3">Disk free</dt><dd className={s.disk.rendersPaused ? 'text-bad' : undefined}>{s.disk.freePct}%{s.disk.rendersPaused ? ' (renders paused)' : ''}</dd></div>
              </>
            )}
          </dl>
        )}
      </Card>
    </div>
  );
}
