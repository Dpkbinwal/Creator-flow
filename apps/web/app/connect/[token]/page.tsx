'use client';
// Client connect page: the client opens the link their agency sent, signs in to each platform with their own account
// and approves access. No CreatorFlow login; the token in the URL is the only key. Phone first, single column.
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Icon } from '../../../components/icons';
import { PlatformMark } from '../../../components/publishing';
import { ApiError, PLATFORM_RULES, type SocialPlatform } from '../../../lib/api';

type Mode = 'live' | 'simulated' | 'unavailable';
interface Portal {
  clientName: string; agencyName: string; expiresAt: string;
  platforms: { platform: SocialPlatform; mode: Mode; account: { displayName: string; handle: string | null; status: string; simulated: boolean } | null }[];
}
type Flash = { tone: 'ok' | 'bad'; text: string } | null;

const WHAT: Record<SocialPlatform, string> = { youtube: 'Your YouTube channel', instagram: 'Your Instagram professional account', facebook: 'Your Facebook Page', threads: 'Your Threads profile' };
const SIGN_IN: Record<SocialPlatform, string> = { youtube: 'Opens Google sign-in.', instagram: 'Opens Facebook sign-in: pick the Page your Instagram account is linked to.', facebook: 'Opens Facebook sign-in: pick the Page to connect.', threads: 'Opens Threads sign-in.' };

async function getPortal(token: string): Promise<Portal> {
  const res = await fetch(`/api/v1/public/connect-links/${encodeURIComponent(token)}`, { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' } });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, json?.error?.code ?? 'INTERNAL', json?.error?.message ?? `Request failed (${res.status})`);
  return json as Portal;
}

/** Follows the device theme: the client has no profile. */
function useSystemTheme() {
  useEffect(() => {
    const root = document.documentElement;
    const prev = root.getAttribute('data-theme');
    root.removeAttribute('data-theme');
    return () => { if (prev) root.setAttribute('data-theme', prev); };
  }, []);
}

export default function ConnectPage() {
  const { token } = useParams<{ token: string }>();
  useSystemTheme();
  const q = useQuery({ queryKey: ['connect-portal', token], queryFn: () => getPortal(token), retry: (n, e) => n < 2 && !(e instanceof ApiError && [404, 429].includes(e.status)) });
  const [flash, setFlash] = useState<Flash>(null);

  // Back from a platform: ?connected=<platform> or ?error=…&message=…. Say so, then clean the URL (keeps the token out of history entries with codes).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const connected = p.get('connected');
    const error = p.get('error');
    if (!connected && !error) return;
    if (connected) setFlash({ tone: 'ok', text: `${PLATFORM_RULES[connected as SocialPlatform]?.name ?? connected} is connected. Thank you!` });
    else setFlash({ tone: 'bad', text: p.get('message') || (error === 'access_denied' ? 'You cancelled the sign-in. Nothing was connected.' : 'The connection did not go through. Please try again.') });
    window.history.replaceState(null, '', window.location.pathname);
  }, []);

  return (
    <main className="min-h-screen bg-bg px-4 py-8 text-fg sm:py-14">
      <div className="mx-auto w-full max-w-[560px]">
        {q.isLoading ? (
          <div className="space-y-3">{[0, 1, 2, 3].map((i) => <div key={i} className="h-20 animate-pulse rounded-card bg-surface-2" />)}</div>
        ) : q.error ? (
          <div className="rounded-card border border-line bg-surface p-6 text-center">
            <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-surface-2 text-fg-3"><Icon name="lock" className="h-5 w-5" /></span>
            <h1 className="mt-4 text-lg font-semibold">This link doesn&apos;t work anymore</h1>
            <p className="mt-1 text-sm text-fg-2">{q.error instanceof ApiError && q.error.status === 404 ? 'It has expired or was replaced. Ask the person who sent it for a new one.' : (q.error as Error).message}</p>
          </div>
        ) : q.data && <Portal data={q.data} token={token} flash={flash} onDismiss={() => setFlash(null)} />}
        <p className="mt-8 text-center text-xs text-fg-3">Powered by CreatorFlow</p>
      </div>
    </main>
  );
}

function Portal({ data, token, flash, onDismiss }: { data: Portal; token: string; flash: Flash; onDismiss: () => void }) {
  const done = data.platforms.filter((p) => p.account && p.account.status !== 'disconnected').length;
  const available = data.platforms.filter((p) => p.mode !== 'unavailable' || p.account);
  return (
    <>
      <p className="text-sm text-fg-3">{data.agencyName}</p>
      <h1 className="mt-1 text-[26px] font-semibold leading-tight tracking-[-0.02em]">Connect {data.clientName}&apos;s social accounts</h1>
      <p className="mt-2 text-base text-fg-2">
        {data.agencyName} will publish your videos to the accounts you connect here. Each button opens the platform&apos;s own sign-in page: you choose the account and approve access there. Your password is never shared with anyone.
      </p>

      {flash && (
        <div role={flash.tone === 'bad' ? 'alert' : 'status'} className={`mt-5 flex items-start gap-2.5 rounded-card border px-4 py-3 ${flash.tone === 'ok' ? 'border-ok/30 bg-ok-soft' : 'border-bad/30 bg-bad-soft'}`}>
          <Icon name={flash.tone === 'ok' ? 'check' : 'alert'} className={`mt-0.5 h-4 w-4 shrink-0 ${flash.tone === 'ok' ? 'text-ok' : 'text-bad'}`} />
          <p className="min-w-0 flex-1 text-sm text-fg-2">{flash.text}</p>
          <button type="button" onClick={onDismiss} aria-label="Dismiss" className="rounded-ctl p-0.5 text-fg-3 hover:text-fg"><Icon name="x" className="h-4 w-4" /></button>
        </div>
      )}

      <ul className="mt-6 divide-y divide-line overflow-hidden rounded-card border border-line bg-surface" aria-label="Platforms">
        {data.platforms.map(({ platform, mode, account }) => {
          const name = PLATFORM_RULES[platform].name;
          const ok = account && account.status === 'connected';
          const needs = account && account.status !== 'connected';
          return (
            <li key={platform} className="flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
              <PlatformMark platform={platform} size="lg" />
              <div className="min-w-0 flex-1 basis-[180px]">
                <p className="font-semibold">{name}</p>
                <p className="text-sm text-fg-3">
                  {account ? <>{account.displayName}{account.handle ? ` (${account.handle})` : ''}{account.simulated ? ' · test account' : ''}</> : WHAT[platform]}
                </p>
                {!account && mode !== 'unavailable' && <p className="mt-0.5 text-xs text-fg-3">{mode === 'simulated' ? 'Test mode: creates a stand-in account, not your real one.' : SIGN_IN[platform]}</p>}
              </div>
              {ok ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-ok-soft px-2.5 py-1 text-sm font-medium text-ok"><Icon name="check" className="h-3.5 w-3.5" />Connected</span>
              ) : mode === 'unavailable' ? (
                <span className="text-sm text-fg-3">Not available yet</span>
              ) : (
                <a href={`/api/v1/public/connect-links/${encodeURIComponent(token)}/connect/${platform}`} referrerPolicy="no-referrer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-ctl bg-ink px-3.5 text-sm font-medium text-ink-fg hover:opacity-90">
                  <Icon name="link" className="h-3.5 w-3.5" />{needs ? `Reconnect ${name}` : `Connect ${name}`}
                </a>
              )}
            </li>
          );
        })}
      </ul>

      <p className="mt-3 text-sm text-fg-2">{done} of {available.length} connected. You can close this page when you&apos;re done; you don&apos;t have to connect every platform.</p>
      <p className="mt-6 flex items-start gap-2 text-xs text-fg-3">
        <Icon name="shield" className="mt-px h-3.5 w-3.5 shrink-0" />
        Access is limited to publishing and reading post stats. You can remove it any time from the platform&apos;s own settings. This link works until {new Date(data.expiresAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}.
      </p>
    </>
  );
}
