'use client';
// Social Accounts (FR-PUB-01, 07, 08; prototype VIEWS.social "Connected accounts"): per client, one row per platform with
// the account, its status (Connected / Expiring / Needs reconnect / Not connected), scopes, who connected it and when,
// today's posts against the daily limit, and Connect / Reconnect (the platform's OAuth consent page), Check connection
// and Disconnect. A paused account gets a banner until it is reconnected. Live: `account.updated` refreshes the page.
import { useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { Dialog } from '../../../components/dialog';
import { ClientConnectLinkButton } from '../../../components/connect-link';
import { Icon } from '../../../components/icons';
import { AccountStatusBadge, cx, LimitMeter, PlatformMark } from '../../../components/publishing';
import { fmtAgo } from '../../../components/review-ui';
import { Badge, Button, Card, Empty, ErrorBanner, Field, PageHeader, Select, Spinner } from '../../../components/ui';
import { api, atLeast, PLATFORM_RULES, SOCIAL_PLATFORMS, type Client, type Page, type SocialAccountView, type SocialPlatform } from '../../../lib/api';
import { useIsStaff, useMe } from '../../../lib/session';
import { connectUrl, fmtTz, platformName, useAccounts, useCheckConnection, useDisconnect, usePublishingLive } from '../../../lib/publishing';

const UNSET_KEYS: Record<SocialPlatform, string> = { youtube: 'YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET', instagram: 'META_APP_ID / META_APP_SECRET', facebook: 'META_APP_ID / META_APP_SECRET', threads: 'THREADS_APP_ID / THREADS_APP_SECRET' };
const UUID =/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const linkCls = (variant: 'primary' | 'secondary' | 'ghost') => cx(
  'inline-flex h-8 items-center justify-center gap-1.5 rounded-ctl px-2.5 text-sm font-medium transition-colors',
  variant === 'primary' && 'bg-ink text-ink-fg hover:opacity-90',
  variant === 'secondary' && 'border border-line-2 bg-surface text-fg hover:bg-surface-2',
  variant === 'ghost' && 'text-fg-2 hover:bg-surface-2 hover:text-fg',
);

export default function SocialPage() {
  return <Suspense fallback={<Spinner />}><Social /></Suspense>;
}

type Flash = { tone: 'ok' | 'bad'; text: string };
type Mode = 'live' | 'simulated' | 'unavailable';

/** How Connect works per platform on this server: the real service (credentials set up) or the simulator. */
function useModes() {
  const q = useQuery({ queryKey: ['social-modes'], queryFn: async () => (await api<{ items: { platform: SocialPlatform; mode: Mode }[] }>('/social-accounts/modes')).data.items, staleTime: 300_000 });
  return (p: SocialPlatform): Mode => q.data?.find((m) => m.platform === p)?.mode ?? 'simulated';
}

function Social() {
  const params = useSearchParams();
  const router = useRouter();
  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  const active = useMemo(() => clients.data?.items.filter((c) => !c.archivedAt) ?? [], [clients.data]);
  // The callback may append its own query to returnTo, so read the client id defensively.
  const wanted = params.get('clientId')?.match(UUID)?.[0] ?? null;
  const clientId = (wanted && active.some((c) => c.id === wanted) ? wanted : null) ?? active[0]?.id ?? null;
  const client = active.find((c) => c.id === clientId);
  const accounts = useAccounts(clientId, { enabled: !!clientId });
  const live = usePublishingLive();
  const [flash, setFlash] = useState<Flash | null>(null);
  const [disconnecting, setDisconnecting] = useState<SocialAccountView | null>(null);
  // docs/11 RBAC (docs/35 G5): editors see accounts and can check them; only admins connect, disconnect and share links.
  const { data: me } = useMe();
  const canManage = atLeast(me?.role, 'admin');
  const modeOf = useModes();
  const simulatedPlatforms = SOCIAL_PLATFORMS.filter((p) => modeOf(p) === 'simulated');
  const livePlatforms = SOCIAL_PLATFORMS.filter((p) => modeOf(p) === 'live');

  // Back from the OAuth callback: ?connected=<platform>&account=<id> or ?error=<code>&message=<text>. Say so, clean the URL.
  useEffect(() => {
    const href = window.location.href;
    const get = (k: string) => { const m = href.match(new RegExp(`[?&]${k}=([^&#]*)`)); return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : null; };
    const connected = get('connected');
    const error = get('error');
    if (!connected && !error) return;
    if (connected) setFlash({ tone: 'ok', text: `${platformName(connected)} connected. Posts for this client can now be published there.` });
    else setFlash({ tone: 'bad', text: get('message') || (error === 'access_denied' ? 'The connection was cancelled on the consent page. Nothing was connected.' : `The connection failed (${error}).`) });
    router.replace(wanted ? `/social?clientId=${wanted}` : '/social', { scroll: false });
  }, [router, wanted]);

  const items = accounts.data ?? [];
  const paused = items.filter((a) => a.status === 'needs_reconnect');
  const returnTo = clientId ? `/social?clientId=${clientId}` : '/social';

  return (
    <>
      <PageHeader
        title="Social Accounts"
        subtitle="Connect YouTube, Instagram, Facebook and Threads per client. Posts publish to the accounts connected here."
        actions={
          <>
            <span className="flex items-center gap-1.5 self-center text-xs text-fg-3" title={live ? 'Receiving live updates' : 'Reconnecting'}>
              <span className={cx('h-1.5 w-1.5 rounded-full', live ? 'bg-ok' : 'bg-warn')} />{live ? 'Live' : 'Reconnecting…'}
            </span>
            <Link href={clientId ? `/calendar?clientId=${clientId}` : '/calendar'} className={cx(linkCls('secondary'), '!h-9 !px-3.5 !text-base')}><Icon name="calendar" className="h-4 w-4" />Content Calendar</Link>
          </>
        }
      />

      {flash && (
        <div role={flash.tone === 'bad' ? 'alert' : 'status'} data-testid="connect-result" data-tone={flash.tone} className={cx('mb-4 flex items-start gap-2.5 rounded-card border px-4 py-3 text-base', flash.tone === 'ok' ? 'border-ok/30 bg-ok-soft' : 'border-bad/30 bg-bad-soft')}>
          <Icon name={flash.tone === 'ok' ? 'check' : 'alert'} className={cx('mt-0.5 h-4 w-4 shrink-0', flash.tone === 'ok' ? 'text-ok' : 'text-bad')} />
          <p className="min-w-0 flex-1 text-fg-2">{flash.text}</p>
          <button type="button" onClick={() => setFlash(null)} aria-label="Dismiss" className="rounded-ctl p-0.5 text-fg-3 hover:bg-surface-2 hover:text-fg"><Icon name="x" className="h-4 w-4" /></button>
        </div>
      )}

      {clients.isLoading ? <Spinner /> : !active.length ? (
        <Empty title="Add a client first" body="Social accounts belong to a client: each brand connects its own channels." action={<Link href="/clients" className={linkCls('primary')}>Go to clients</Link>} />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
            <div className="w-full max-w-xs">
              <Field label="Client">
                <Select value={clientId ?? ''} onChange={(e) => router.replace(`/social?clientId=${e.target.value}`, { scroll: false })}>
                  {active.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
            </div>
            {client && <p className="pb-2 text-sm text-fg-3">Times in {client.timezone}</p>}
            {client && canManage && <div className="ml-auto pb-0.5"><ClientConnectLinkButton clientId={client.id} clientName={client.name} /></div>}
          </div>

          {simulatedPlatforms.length > 0 && (
            <div role="note" data-testid="simulation-banner" className="flex items-start gap-2.5 rounded-card border border-warn/40 bg-warn-soft px-4 py-3 text-base">
              <Icon name="flask" className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-fg">Simulation mode for {simulatedPlatforms.map(platformName).join(', ')}</p>
                <p className="mt-0.5 text-sm text-fg-2">
                  Connecting these creates a stand-in account named after the client. It is <b>not anyone&apos;s real account</b>, and nothing is posted publicly; posts go to a test page.
                  {livePlatforms.length ? ` ${livePlatforms.map(platformName).join(', ')} connect${livePlatforms.length === 1 ? 's' : ''} for real: you choose the account on the platform's own sign-in page.` : ' Real connections need the platform app credentials on the server.'}
                </p>
              </div>
            </div>
          )}

          {paused.map((a) => (
            <div key={a.id} role="alert" data-testid="reconnect-banner" className="flex flex-wrap items-start gap-3 rounded-card border border-bad/40 bg-bad-soft px-4 py-3">
              <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-bad" />
              <div className="min-w-0 flex-1 text-base">
                <p><b className="font-medium text-fg">Publishing to {platformName(a.platform)} ({a.handle ?? a.displayName}) is paused until you reconnect.</b></p>
                <p className="mt-0.5 text-sm text-fg-2">{a.statusReason ?? 'The platform no longer accepts the saved sign-in.'} Posts for this account wait; other accounts keep publishing.</p>
              </div>
              {canManage ? <span className="flex flex-wrap gap-2"><a href={connectUrl(a.platform, a.clientId, returnTo)} className={linkCls('primary')}><Icon name="link" className="h-3.5 w-3.5" />Reconnect {platformName(a.platform)}</a><AskClientReconnect accountId={a.id} /></span> : <span className="text-sm text-fg-2">Ask a workspace admin to reconnect it.</span>}
            </div>
          ))}

          <Card>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
              <h2 className="font-medium">Accounts{client ? ` · ${client.name}` : ''}</h2>
              <span className="text-sm text-fg-3">{accounts.data ? `${items.filter((a) => a.status !== 'disconnected').length} connected` : ''}</span>
            </div>
            {accounts.isLoading ? <Spinner /> : accounts.error && !accounts.data ? <div className="p-4"><ErrorBanner error={accounts.error} /></div> : (
              <ul aria-label="Social accounts" className="divide-y divide-line">
                {SOCIAL_PLATFORMS.map((p) => {
                  const mine = items.filter((a) => a.platform === p);
                  const on = mine.filter((a) => a.status !== 'disconnected');
                  return on.length ? on.map((a) => (
                    <AccountRow key={a.id} a={a} tz={client?.timezone ?? 'UTC'} returnTo={returnTo} canManage={canManage} onDisconnect={() => setDisconnecting(a)} />
                  )) : (
                    <NotConnectedRow key={p} platform={p} clientId={clientId!} returnTo={returnTo} last={mine[0] ?? null} mode={modeOf(p)} canManage={canManage} />
                  );
                })}
              </ul>
            )}
          </Card>

          <div role="note" className="flex gap-2.5 rounded-card border border-line bg-surface-2 px-4 py-3 text-sm text-fg-2">
            <Icon name="lock" className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Accounts connect through each platform&apos;s official sign-in (OAuth). Access tokens are encrypted on the server and never sent to the browser.{canManage ? '' : ' Only workspace admins can connect or disconnect accounts.'}
              {client ? ` These accounts belong to ${client.name}; pick another client above to see theirs.` : ''}
            </span>
          </div>
        </div>
      )}

      <DisconnectDialog account={disconnecting} onClose={() => setDisconnecting(null)} onDone={(a) => setFlash({ tone: 'ok', text: `${platformName(a.platform)} (${a.handle ?? a.displayName}) disconnected. Its tokens were deleted.` })} />
    </>
  );
}

/** docs/35 G17: the client signs in again from a link emailed to their contact address. */
function AskClientReconnect({ accountId }: { accountId: string }) {
  const ask = useMutation({ mutationFn: async () => (await api<{ sentTo: string }>(`/social-accounts/${accountId}/reconnect-request`, { method: 'POST', body: {} })).data });
  return (
    <span className="inline-flex flex-col items-start">
      <Button variant="secondary" className="!h-8 !px-2.5 !text-sm" disabled={ask.isPending || ask.isSuccess} onClick={() => ask.mutate()} data-testid="ask-client-reconnect"
        title={ask.error ? (ask.error as Error).message : 'Email the client a link to sign in to this account again'}>
        <Icon name="mail" className="h-3.5 w-3.5" />{ask.isSuccess ? `Sent to ${ask.data.sentTo}` : ask.isPending ? 'Sending…' : 'Ask client to reconnect'}
      </Button>
      {ask.error && <span role="alert" className="mt-1 max-w-[260px] text-xs text-bad">{(ask.error as Error).message}</span>}
    </span>
  );
}

function AccountRow({ a, tz, returnTo, canManage, onDisconnect }: { a: SocialAccountView; tz: string; returnTo: string; canManage: boolean; onDisconnect: () => void }) {
  const check = useCheckConnection();
  const [checked, setChecked] = useState<string | null>(null);
  const name = platformName(a.platform);
  const reconnect = a.status === 'needs_reconnect' || a.status === 'expiring';
  return (
    <li data-platform={a.platform} data-account={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
      <PlatformMark platform={a.platform} size="lg" />
      <div className="min-w-0 flex-1 basis-[220px]">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold">{name}</span>
          <AccountStatusBadge status={a.status} />
          {a.simulated
            ? <span data-testid="simulated-badge" title="Simulation mode: no real platform is called"><Badge tone="warn">Simulated: not a real account</Badge></span>
            : <span data-testid="live-badge" title={`Connected to the real ${name}`}><Badge tone="ok">Real account</Badge></span>}
        </p>
        <p className="mt-0.5 truncate text-base">{a.displayName}{a.handle && <span className="text-fg-3"> · {a.handle}</span>}</p>
        <p className="mt-0.5 text-xs text-fg-3">
          Connected <time dateTime={a.connectedAt} title={fmtTz(a.connectedAt, tz)}>{fmtAgo(a.connectedAt)}</time>{a.connectedByName ? ` by ${a.connectedByName}` : ''}
          {a.status === 'expiring' && a.expiresAt ? <> · <span className="text-warn">access expires {fmtTz(a.expiresAt, tz)}</span></> : null}
        </p>
        {a.scopes.length > 0 && <p className="mt-0.5 break-words text-xs text-fg-3">Scopes: <span className="font-mono">{a.scopes.join(', ')}</span></p>}
        {a.statusReason && a.status !== 'connected' && <p className="mt-1 text-sm text-bad">{a.statusReason}</p>}
      </div>
      <LimitMeter limit={a.limit} tz={tz} />
      <div className="flex flex-wrap items-center gap-2">
        {reconnect && canManage && <a href={connectUrl(a.platform, a.clientId, returnTo)} className={linkCls(a.status === 'needs_reconnect' ? 'primary' : 'secondary')}><Icon name="link" className="h-3.5 w-3.5" />Reconnect</a>}
        {reconnect && canManage && <AskClientReconnect accountId={a.id} />}
        <Button
          variant="secondary"
          className="!h-8 !px-2.5 !text-sm"
          disabled={check.isPending}
          onClick={() => { setChecked(null); check.mutate(a.id, { onSuccess: (r) => setChecked(r.status === 'connected' || r.status === 'expiring' ? 'Connection works.' : r.statusReason ?? 'Needs reconnect.') }); }}
          aria-label={`Check the ${name} connection`}
        >
          <Icon name="pulse" className="h-3.5 w-3.5" />{check.isPending ? 'Checking…' : 'Check connection'}
        </Button>
        {canManage && <Button variant="ghost" className="!h-8 !px-2.5 !text-sm" onClick={onDisconnect} aria-label={`Disconnect ${name}`}>Disconnect</Button>}
      </div>
      {(checked || check.error) && (
        <p role="status" className={cx('w-full text-sm', check.error ? 'text-bad' : checked === 'Connection works.' ? 'text-ok' : 'text-bad')}>
          {check.error ? (check.error as Error).message : checked}
        </p>
      )}
    </li>
  );
}

function NotConnectedRow({ platform, clientId, returnTo, last, mode, canManage }: { platform: SocialPlatform; clientId: string; returnTo: string; last: SocialAccountView | null; mode: Mode; canManage: boolean }) {
  const rules = PLATFORM_RULES[platform];
  const what = { youtube: 'a YouTube channel', instagram: 'an Instagram professional account', facebook: 'a Facebook Page', threads: 'a Threads profile' }[platform];
  const staff = useIsStaff();
  return (
    <li data-platform={platform} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
      <PlatformMark platform={platform} size="lg" />
      <div className="min-w-0 flex-1 basis-[220px]">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="font-semibold">{rules.name}</span><AccountStatusBadge status="none" />{mode === 'simulated' && <Badge tone="warn">Simulator</Badge>}</p>
        <p className="mt-0.5 text-sm text-fg-3">
          {last ? `${last.displayName}${last.handle ? ` (${last.handle})` : ''} was disconnected. ` : ''}Connect {what} to publish {rules.format}{rules.dailyLimit ? ` · up to ${rules.dailyLimit} posts a day` : ''}.
        </p>
        <p className="mt-0.5 text-xs text-fg-3">
          {mode === 'live' ? (platform === 'instagram'
            ? 'Opens Facebook sign-in: pick the Facebook Page your Instagram professional account is linked to.'
            : `Opens ${platform === 'youtube' ? 'Google' : rules.name} sign-in: you pick which ${platform === 'facebook' ? 'Page' : 'account or channel'} to connect.`) : mode === 'simulated' ? 'Creates a stand-in test account, not a real one.' : 'Not available: this platform is not set up on the server yet.'}
        </p>
      </div>
      {!canManage ? (
        <span className="text-sm text-fg-3">An admin connects accounts</span>
      ) : mode === 'unavailable' ? (
        <span className="group relative">
          <span tabIndex={0} className={cx(linkCls('secondary'), 'cursor-help opacity-60')} aria-disabled="true" aria-describedby={`unset-${platform}`}><Icon name="info" className="h-3.5 w-3.5" />Not set up</span>
          <span id={`unset-${platform}`} role="tooltip" className="pointer-events-none invisible absolute right-0 top-full z-20 mt-1.5 w-72 rounded-ctl border border-line bg-surface-solid p-3 text-left text-xs leading-relaxed text-fg-2 opacity-0 shadow-lg transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100">
            {staff ? (<>
              <b className="block font-medium text-fg">Connect is off: {rules.name} isn&apos;t set up on the server.</b>
              Add the {UNSET_KEYS[platform]} keys to the server&apos;s <code>.env</code> for real sign-in, or set <code>PUBLISH_SIMULATE=true</code> to try it with test accounts. Then restart the backend.
            </>) : (<>
              {/* docs/35 G29: customers get a plain status, not server setup steps. */}
              <b className="block font-medium text-fg">{rules.name} isn&apos;t available yet</b>
              Connecting {rules.name} accounts isn&apos;t switched on for your workspace yet. Contact support to turn it on.
            </>)}
          </span>
        </span>
      ) : (
        <a href={connectUrl(platform, clientId, returnTo)} className={linkCls('primary')} aria-label={`Connect ${rules.name}`}>
          <Icon name="link" className="h-3.5 w-3.5" />{mode === 'simulated' ? `Connect test ${rules.name}` : `Connect ${rules.name}`}
        </a>
      )}
    </li>
  );
}

function DisconnectDialog({ account: a, onClose, onDone }: { account: SocialAccountView | null; onClose: () => void; onDone: (a: SocialAccountView) => void }) {
  const disconnect = useDisconnect();
  // A fresh state for each account.
  useEffect(() => {
    if (a) disconnect.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a?.id]);
  if (!a) return null;
  const name = platformName(a.platform);
  return (
    <Dialog
      open={!!a}
      onClose={onClose}
      title={`Disconnect ${name}?`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={disconnect.isPending} onClick={() => disconnect.mutate(a.id, { onSuccess: () => { onDone(a); onClose(); } })}>
            {disconnect.isPending ? 'Disconnecting…' : `Disconnect ${name}`}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-base text-fg-2">
        <p>
          <b className="font-medium text-fg">{a.displayName}{a.handle ? ` (${a.handle})` : ''}</b> for {a.clientName}. CreatorFlow deletes the stored tokens and stops
          publishing to this account. Posts already live stay on {name}.
        </p>
        <p className="text-sm">You can connect it again at any time.</p>
        <ErrorBanner error={disconnect.error} />
      </div>
    </Dialog>
  );
}
