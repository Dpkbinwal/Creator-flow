'use client';
// docs/34 Phase 4: the credit wallet (Billing → Credits) and the top-up dialog that opens wherever a run start answers
// 402 CREDITS_NEEDED. Plan credits renew each period; purchased packs last 12 months and are spent after plan credits.
import { QUALITY_TIER_LABEL, type CreditLedgerKind, type CreditPackDef } from '@cf/shared';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { atLeast } from '../lib/api';
import { useMe } from '../lib/session';
import { creditsUsd, fmtCredits, useBuyPack, useCreditsLive, useLedger, usePacks, useWallet } from '../lib/credits';
import { Dialog } from './dialog';
import { Icon } from './icons';
import { cx, fmtAgo } from './list-kit';
import { Badge, Button, Card, ErrorBanner, Skeleton } from './ui';

const KIND: Record<CreditLedgerKind, { label: string; tone: 'ok' | 'info' | 'neutral' | 'warn' | 'bad' | 'accent' }> = {
  grant: { label: 'Plan credits', tone: 'ok' }, purchase: { label: 'Pack bought', tone: 'ok' }, refund: { label: 'Refund', tone: 'ok' },
  hold: { label: 'Set aside', tone: 'info' }, release: { label: 'Returned', tone: 'neutral' }, spend: { label: 'Spent', tone: 'accent' },
  expire: { label: 'Expired', tone: 'warn' }, adjust: { label: 'Adjusted', tone: 'neutral' },
};

function PackCard({ p, best, busy, canBuy, onBuy }: { p: CreditPackDef; best?: boolean; busy: boolean; canBuy: boolean; onBuy: () => void }) {
  const per = (p.priceUsd / p.credits) * 1000;
  return (
    <div className={cx('relative flex flex-col rounded-card border p-4', best ? 'border-accent bg-accent-soft/40' : 'border-line')}>
      {best && <span className="absolute -top-2.5 right-3"><Badge tone="accent">Lowest price per credit</Badge></span>}
      <p className="font-mono text-xl font-semibold">{fmtCredits(p.credits)}</p>
      <p className="text-sm text-fg-2">credits · valid 12 months</p>
      <p className="mt-3 text-lg font-semibold">${p.priceUsd} <span className="text-sm font-normal text-fg-3">/ ₹{p.priceInr.toLocaleString('en-IN')}</span></p>
      <p className="text-xs text-fg-3">${per.toFixed(2)} per 1,000 credits</p>
      <Button className="mt-3" variant={best ? 'primary' : 'secondary'} disabled={!canBuy || busy} onClick={onBuy} title={canBuy ? undefined : 'Only owners and admins can buy credits'}>
        {busy ? 'Opening checkout…' : 'Buy'}
      </Button>
    </div>
  );
}

/** Billing → Credits: balances, packs and the history. */
export function CreditsPanel() {
  useCreditsLive();
  const wallet = useWallet();
  const ledger = useLedger();
  const packs = usePacks();
  const buy = useBuyPack();
  const { data: me } = useMe();
  const canBuy = atLeast(me?.role, 'admin');
  if (wallet.isLoading) return <Skeleton className="h-[320px] rounded-card" />;
  if (wallet.error) return <ErrorBanner error={wallet.error} />;
  const w = wallet.data!;
  const planPct = w.planGrant ? Math.round((w.planBalance / w.planGrant) * 100) : 0;
  return (
    <Card id="credits" className="scroll-mt-24 overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-3.5">
        <div>
          <h2 className="font-semibold tracking-tight">Credits</h2>
          <p className="text-sm text-fg-3">Credits pay for Pro and Ultra video styles (AI stills and AI motion). Standard videos use your plan’s videos instead. 1 credit = $0.01.</p>
        </div>
        <Link href="/projects" className="text-sm text-fg-2 hover:text-fg">Pick a style for a video →</Link>
      </div>
      <div className="grid gap-px bg-line sm:grid-cols-4">
        <Stat label="Available now" value={fmtCredits(w.available)} hint={creditsUsd(Math.max(0, w.available))} strong />
        <Stat label="Plan credits" value={`${fmtCredits(w.planBalance)} / ${fmtCredits(w.planGrant)}`} hint={w.planPeriodEnd ? `Renew ${new Date(w.planPeriodEnd).toLocaleDateString(undefined, { dateStyle: 'medium' })}` : 'This period'} bar={planPct} />
        <Stat label="Purchased" value={fmtCredits(w.packBalance)} hint={w.packBalance < 0 ? 'A run spent past its estimate; the next pack pays it back' : 'Spent after plan credits'} />
        <Stat label="Set aside" value={fmtCredits(w.held)} hint="For videos being made now; unspent credits come back" />
      </div>
      <div className="px-5 py-4">
        <h3 className="text-sm font-semibold">Top up</h3>
        {packs.isLoading ? <Skeleton className="mt-2 h-[150px]" /> : (
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            {(packs.data ?? []).map((p, _i, all) => <PackCard key={p.id} p={p} best={all.length > 1 && p.priceUsd / p.credits === Math.min(...all.map((x) => x.priceUsd / x.credits))} canBuy={canBuy} busy={buy.isPending && buy.variables === p.id} onBuy={() => buy.mutate(p.id)} />)}
          </div>
        )}
        {buy.error && <div className="mt-3"><ErrorBanner error={buy.error} /></div>}
        <p className="mt-2 text-xs text-fg-3">Indian buyers pay in rupees with GST; every purchase gets a tax invoice under Invoices. Quality tiers on your plan: {w.tiers.map((t) => QUALITY_TIER_LABEL[t]).join(', ')}.</p>
      </div>
      <div className="border-t border-line">
        <h3 className="px-5 pt-4 text-sm font-semibold">History</h3>
        {ledger.isLoading ? <Skeleton className="m-5 h-24" /> : ledger.data?.entries.length ? (
          <ul className="divide-y divide-line">
            {ledger.data.entries.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-3 px-5 py-2.5 text-sm">
                <Badge tone={KIND[e.kind].tone}>{KIND[e.kind].label}</Badge>
                <span className="min-w-0 flex-1 truncate text-fg-2" title={e.reason}>{e.reason}{e.runId && <> · <Link href={`/runs/${e.runId}`} className="underline-offset-2 hover:underline">run</Link></>}</span>
                <span className={cx('font-mono', e.kind === 'hold' || e.kind === 'release' ? 'text-fg-3' : e.credits < 0 ? 'text-fg' : 'text-ok')}>{e.credits > 0 && e.kind !== 'hold' ? '+' : ''}{fmtCredits(e.credits)}</span>
                <span className="w-20 text-right text-xs text-fg-3">{fmtAgo(e.createdAt)}</span>
              </li>
            ))}
          </ul>
        ) : <p className="px-5 py-6 text-sm text-fg-3">Nothing yet. Plan credits appear here each period.</p>}
      </div>
    </Card>
  );
}

function Stat({ label, value, hint, strong, bar }: { label: string; value: string; hint?: string; strong?: boolean; bar?: number }) {
  return (
    <div className="bg-surface px-5 py-3.5">
      <p className="text-xs text-fg-3">{label}</p>
      <p className={cx('mt-1 font-mono', strong ? 'text-2xl font-semibold' : 'text-lg')}>{value}</p>
      {bar !== undefined && <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-accent" style={{ width: `${bar}%` }} /></div>}
      {hint && <p className="mt-1 text-xs text-fg-3">{hint}</p>}
    </div>
  );
}

interface NeededDetails { needed?: number; available?: number; packs?: CreditPackDef[] }

/** Opens on any 402 CREDITS_NEEDED (dispatched by the query client as `cf:credits-needed`). */
export function CreditsNeededHost() {
  const [hit, setHit] = useState<{ message: string; details: NeededDetails } | null>(null);
  const buy = useBuyPack();
  useEffect(() => {
    const on = (e: Event) => setHit((e as CustomEvent<{ message: string; details: NeededDetails }>).detail);
    window.addEventListener('cf:credits-needed', on);
    return () => window.removeEventListener('cf:credits-needed', on);
  }, []);
  const d = hit?.details ?? {};
  const short = Math.max(0, (d.needed ?? 0) - (d.available ?? 0));
  const fit = (d.packs ?? []).find((p) => p.credits >= short) ?? d.packs?.[d.packs.length - 1];
  return (
    <Dialog open={!!hit} onClose={() => setHit(null)} title="More credits needed"
      footer={<>
        <Button variant="secondary" onClick={() => setHit(null)}>Not now</Button>
        <Link href="/billing#credits" onClick={() => setHit(null)} className="inline-flex h-9 items-center rounded-ctl border border-line px-3.5 text-base font-medium hover:bg-surface-2">All packs</Link>
        {fit && <Button disabled={buy.isPending} onClick={() => buy.mutate(fit.id)}><Icon name="wallet" className="h-4 w-4" />Buy {fit.label} · ${fit.priceUsd}</Button>}
      </>}>
      <p className="text-base text-fg-2">{hit?.message}</p>
      <div className="mt-4 grid grid-cols-3 gap-3 text-center">
        <div className="rounded-ctl border border-line p-2"><p className="text-xs text-fg-3">Needed</p><p className="font-mono text-lg">{fmtCredits(d.needed ?? 0)}</p></div>
        <div className="rounded-ctl border border-line p-2"><p className="text-xs text-fg-3">Available</p><p className="font-mono text-lg">{fmtCredits(d.available ?? 0)}</p></div>
        <div className="rounded-ctl border border-bad/40 bg-bad/5 p-2"><p className="text-xs text-fg-3">Short by</p><p className="font-mono text-lg text-bad">{fmtCredits(short)}</p></div>
      </div>
      <p className="mt-4 text-sm text-fg-3">Or switch the video to the Standard tier: it uses your plan’s videos and no credits. Nothing was started or charged.</p>
      {buy.error && <div className="mt-3"><ErrorBanner error={buy.error} /></div>}
    </Dialog>
  );
}
