'use client';
// Plan-limit soft block (ADR-010): any API call answering 402 PLAN_LIMIT opens this dialog. Work already running is never
// stopped; only new videos / clients / accounts / seats wait for an upgrade (or a limit override from support).
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AskWhy } from './assistant';
import { Dialog } from './dialog';
import { Button } from './ui';

interface LimitDetails { resource?: string; used?: number; limit?: number; plan?: string; upgradeTo?: string | null }
const RESOURCE: Record<string, string> = { video: 'videos this period', client: 'clients', social_account: 'social accounts', seat: 'team seats', past_due: 'payment' };

export function UpgradeDialogHost() {
  const [hit, setHit] = useState<{ message: string; details: LimitDetails } | null>(null);
  useEffect(() => {
    const on = (e: Event) => setHit((e as CustomEvent<{ message: string; details: LimitDetails }>).detail);
    window.addEventListener('cf:plan-limit', on);
    return () => window.removeEventListener('cf:plan-limit', on);
  }, []);
  const d = hit?.details ?? {};
  const pct = d.limit ? Math.min(100, Math.round(((d.used ?? 0) / d.limit) * 100)) : 100;
  return (
    <Dialog
      open={!!hit}
      onClose={() => setHit(null)}
      title="Plan limit reached"
      footer={
        <>
          <AskWhy className="mr-auto" context={{ kind: 'limit', ...(d.resource ? { detail: d.resource } : {}) }} question="Which plan limit did I hit, and what are my options?" label="Ask about this" onAsk={() => setHit(null)} />
          <Button variant="secondary" onClick={() => setHit(null)}>Not now</Button>
          <Link href="/billing" onClick={() => setHit(null)} className="inline-flex h-9 items-center rounded-ctl bg-ink px-3.5 text-base font-medium text-ink-fg hover:opacity-90">
            {d.upgradeTo ? `See ${d.upgradeTo} plan` : 'Open billing'}
          </Link>
        </>
      }
    >
      <p className="text-base text-fg-2">{hit?.message}</p>
      {d.limit !== undefined && (
        <div className="mt-4">
          <div className="flex items-baseline justify-between text-sm">
            <span className="text-fg-2">{RESOURCE[d.resource ?? ''] ?? d.resource}</span>
            <span className="font-mono">{d.used ?? 0} / {d.limit}</span>
          </div>
          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-bad" style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}
      <p className="mt-4 text-sm text-fg-3">Anything already running keeps going. Owners and admins can upgrade from Billing.</p>
    </Dialog>
  );
}
