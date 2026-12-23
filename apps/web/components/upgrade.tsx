'use client';
// Plan-limit soft block (ADR-010): any API call answering 402 PLAN_LIMIT opens this dialog. Work already running is never
// stopped; only new videos / clients / accounts / seats wait for an upgrade (or a limit override from support).
import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, atLeast } from '../lib/api';
import { useMe } from '../lib/session';
import { AskWhy } from './assistant';
import { Dialog } from './dialog';
import { Button } from './ui';

interface LimitDetails { resource?: string; used?: number; limit?: number; plan?: string; upgradeTo?: string | null }
const RESOURCE: Record<string, string> = { video: 'videos this period', client: 'clients', social_account: 'social accounts', seat: 'team seats', past_due: 'payment' };

export function UpgradeDialogHost() {
  const [hit, setHit] = useState<{ message: string; details: LimitDetails } | null>(null);
  // docs/35 G31: only owners and admins can open Billing; everyone else asks them from here.
  const isAdmin = atLeast(useMe().data?.role, 'admin');
  const ask = useMutation({ mutationFn: (d: LimitDetails) => api('/alerts/limit-request', { method: 'POST', body: { resource: d.resource ?? 'video', ...(d.used !== undefined ? { used: d.used } : {}), ...(d.limit !== undefined ? { limit: d.limit } : {}) } }) });
  useEffect(() => {
    const on = (e: Event) => { ask.reset(); setHit((e as CustomEvent<{ message: string; details: LimitDetails }>).detail); };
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
          {isAdmin ? (
            <Link href="/billing" onClick={() => setHit(null)} className="inline-flex h-9 items-center rounded-ctl bg-ink px-3.5 text-base font-medium text-ink-fg hover:opacity-90">
              {d.upgradeTo ? `See ${d.upgradeTo} plan` : 'Open billing'}
            </Link>
          ) : (
            <Button onClick={() => ask.mutate(d)} disabled={ask.isPending || ask.isSuccess} data-testid="limit-tell-admin">
              {ask.isSuccess ? 'Admins told' : ask.isPending ? 'Sending…' : 'Tell an admin'}
            </Button>
          )}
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
      <p className="mt-4 text-sm text-fg-3">
        Anything already running keeps going. {isAdmin ? 'Upgrade from Billing, or ask support for a higher limit.' : 'Only owners and admins can change the plan: "Tell an admin" notifies them.'}
      </p>
      {ask.isSuccess && <p role="status" className="mt-2 text-sm text-ok">Your owners and admins got a notice with a link to Billing.</p>}
      {ask.error && <p role="alert" className="mt-2 text-sm text-bad">{(ask.error as Error).message}</p>}
    </Dialog>
  );
}
