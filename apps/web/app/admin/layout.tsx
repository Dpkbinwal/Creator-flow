'use client';
// Admin Panel shell (ADR-010): the platform operator's console, separate from any workspace. Its own sidebar and a dark
// "Admin" header band make it obvious you are acting across ALL customers. Guarded by platform role, then by TOTP.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Icon, type IconName } from '../../components/icons';
import { cx } from '../../components/list-kit';
import { MfaGate } from '../../components/admin-mfa';
import { AppLoader, Badge } from '../../components/ui';
import { api, setCsrf } from '../../lib/api';
import type { PlatformMfaStatus } from '../../lib/platform';
import { useMe } from '../../lib/session';

const NAV: { label: string; href: string; icon: IconName }[] = [
  { label: 'Overview', href: '/admin', icon: 'dashboard' },
  { label: 'Workspaces', href: '/admin/workspaces', icon: 'building' },
  { label: 'Users', href: '/admin/users', icon: 'users' },
  { label: 'Runs', href: '/admin/runs', icon: 'flow' },
  { label: 'Usage & cost', href: '/admin/usage', icon: 'wallet' },
  { label: 'Billing', href: '/admin/billing', icon: 'card' },
  { label: 'Revenue', href: '/admin/revenue', icon: 'chart' },
  { label: 'Plans & pricing', href: '/admin/plans', icon: 'sliders' },
  { label: 'Coupons', href: '/admin/coupons', icon: 'zap' },
  { label: 'Ops & alerts', href: '/admin/ops', icon: 'pulse' },
  { label: 'Support', href: '/admin/support', icon: 'message' },
  { label: 'Email templates', href: '/admin/emails', icon: 'mail' },
  { label: 'Audit log', href: '/admin/audit', icon: 'history' },
];

export default function AdminShell({ children }: { children: React.ReactNode }) {
  const { data: me, isLoading } = useMe();
  const router = useRouter();
  const path = usePathname();
  const qc = useQueryClient();
  const [navOpen, setNavOpen] = useState(false);
  const isPlatform = !!me && me.platformRole !== 'none' && !me.impersonation;
  const mfa = useQuery({ queryKey: ['platform-mfa'], queryFn: async () => (await api<PlatformMfaStatus>('/platform/mfa')).data, enabled: isPlatform });

  useEffect(() => {
    if (isLoading) return;
    if (me === null) router.replace('/login');
    else if (me && me.platformRole === 'none') router.replace('/');
  }, [isLoading, me, router]);
  useEffect(() => setNavOpen(false), [path]);

  if (isLoading || !me || me.platformRole === 'none') return <AppLoader label="Opening the Admin Panel" />;
  if (me.impersonation) {
    return (
      <main className="grid min-h-screen place-items-center px-4">
        <div className="max-w-[420px] text-center">
          <p className="text-base text-fg-2">You are in a support view of <b className="text-fg">{me.workspace?.name}</b>. End it to use the Admin Panel.</p>
          <Link href="/" className="mt-4 inline-flex h-9 items-center rounded-ctl bg-ink px-3.5 text-base font-medium text-ink-fg">Back to the support view</Link>
        </div>
      </main>
    );
  }
  if (mfa.isLoading) return <AppLoader label="Checking two-factor" />;
  const m = mfa.data;
  const needsCode = !!m && (m.required || m.enabled) && !m.verified;

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    setCsrf(null);
    qc.clear();
    router.replace('/login');
  }

  if (needsCode) return <MfaGate status={m!} email={me.email} onDone={() => qc.invalidateQueries({ queryKey: ['platform-mfa'] })} onLogout={logout} />;

  const isActive = (href: string) => (href === '/admin' ? path === '/admin' : path.startsWith(href));
  return (
    <div className="min-h-screen md:grid md:grid-cols-[232px_minmax(0,1fr)]">
      {navOpen && <button aria-label="Close navigation" className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={() => setNavOpen(false)} />}
      <aside aria-label="Admin navigation" className={cx('fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col border-r border-line bg-bg px-2.5 pb-3.5 pt-3.5 transition-transform duration-200 md:sticky md:top-0 md:h-screen md:w-auto md:translate-x-0', navOpen ? 'translate-x-0 shadow-xl' : '-translate-x-[102%]')}>
        <Link href="/admin" className="mb-4 flex items-center gap-2.5 rounded-[10px] bg-ink px-2.5 py-2.5 text-ink-fg">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] bg-accent text-white"><Icon name="shield" className="h-4 w-4" /></span>
          <span className="min-w-0 leading-tight">
            <span className="block font-semibold tracking-tight">Admin Panel</span>
            <span className="block text-xs opacity-70">All customers · {me.platformRole === 'superadmin' ? 'Super admin' : 'Support (read-only)'}</span>
          </span>
        </Link>
        <nav className="flex flex-1 flex-col gap-px overflow-y-auto">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} aria-current={isActive(n.href) ? 'page' : undefined}
              className={cx('flex items-center gap-2.5 rounded-ctl px-2.5 py-1.5 text-base', isActive(n.href) ? 'bg-surface-3 font-medium text-fg' : 'text-fg-2 hover:bg-surface-2 hover:text-fg')}>
              <Icon name={n.icon} className="h-4 w-4 shrink-0" />{n.label}
            </Link>
          ))}
        </nav>
        <div className="space-y-2 border-t border-line pt-3">
          {!m?.enabled && <Link href="/admin/security" className="flex items-center gap-2 rounded-ctl bg-warn-soft px-2.5 py-2 text-xs text-warn"><Icon name="lock" className="h-3.5 w-3.5 shrink-0" />Two-factor is off. Turn it on.</Link>}
          {me.workspaces.length > 0 && (
            <Link href="/" className="flex items-center gap-2.5 rounded-ctl px-2.5 py-1.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg"><Icon name="columns" className="h-4 w-4" />Back to my workspace</Link>
          )}
          <div className="flex items-center gap-2 rounded-[10px] border border-line p-2">
            <span className="min-w-0 flex-1 leading-tight"><span className="block truncate text-sm font-medium">{me.name}</span><span className="block truncate text-xs text-fg-3">{me.email}</span></span>
            <button onClick={logout} title="Sign out" className="grid h-8 w-8 place-items-center rounded-ctl text-fg-2 hover:bg-surface-2 hover:text-fg"><span className="sr-only">Sign out</span><Icon name="logout" className="h-4 w-4" /></button>
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-20 flex h-12 items-center gap-2.5 border-b border-line bg-bg/90 px-3 backdrop-blur md:px-8">
          <button aria-label="Menu" aria-expanded={navOpen} onClick={() => setNavOpen((o) => !o)} className="grid h-9 w-9 place-items-center rounded-ctl text-fg-2 hover:bg-surface-2 md:hidden"><Icon name="menu" className="h-5 w-5" /></button>
          <Badge tone="accent">Platform</Badge>
          <span className="truncate text-sm text-fg-3">Changes here affect customers directly. Every action is audited.</span>
        </header>
        <main className="w-full min-w-0 max-w-[1600px] px-4 pb-16 pt-7 md:px-8">{children}</main>
      </div>
    </div>
  );
}
