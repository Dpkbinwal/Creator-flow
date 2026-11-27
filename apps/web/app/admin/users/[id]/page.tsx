'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { AuditTable } from '../../../../components/admin-audit';
import { CopyField } from '../../../../components/admin-copy';
import { KV, Section, WsStatusBadge } from '../../../../components/admin';
import { confirmDialog } from '../../../../components/confirm';
import { Icon } from '../../../../components/icons';
import { Avatar, fmtAgo } from '../../../../components/list-kit';
import { Badge, Button, ErrorBanner, PageHeader, Select, Skeleton } from '../../../../components/ui';
import { fmtDate, fmtDateTime, usePlatform, usePlatformAction, type PlatformUserDetail } from '../../../../lib/platform';
import { useMe } from '../../../../lib/session';

export default function UserDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data: me } = useMe();
  const d = usePlatform<PlatformUserDetail>(`/users/${id}`);
  const superadmin = me?.platformRole === 'superadmin';
  const self = me?.id === id;
  const ban = usePlatformAction('POST', `/platform/users/${id}/ban`);
  const unban = usePlatformAction('POST', `/platform/users/${id}/unban`);
  const revoke = usePlatformAction('POST', `/platform/users/${id}/revoke-sessions`);
  const reset = usePlatformAction<void, { sent: boolean; devLink?: string }>('POST', `/platform/users/${id}/send-reset`);
  const resetTotp = usePlatformAction('POST', `/platform/users/${id}/reset-totp`);
  const role = usePlatformAction<string>('PATCH', `/platform/users/${id}`, (r) => ({ platformRole: r }));
  const [done, setDone] = useState<string | null>(null);

  if (d.isLoading) return <div className="space-y-4"><Skeleton className="h-16 w-1/2" /><Skeleton className="h-[360px] w-full rounded-card" /></div>;
  if (!d.data) return <ErrorBanner error={d.error ?? new Error('User not found.')} />;
  const u = d.data.user;
  const err = ban.error ?? unban.error ?? revoke.error ?? reset.error ?? resetTotp.error ?? role.error;
  const ok = (msg: string) => () => setDone(msg);

  return (
    <>
      <PageHeader crumbs={[{ label: 'Users', href: '/admin/users' }, { label: u.name }]} title={u.name}
        subtitle={<span className="flex flex-wrap items-center gap-2"><span>{u.email}</span>{u.banned && <Badge tone="bad">Banned</Badge>}{u.platformRole !== 'none' && <Badge tone="accent">{u.platformRole === 'superadmin' ? 'Super admin' : 'Support'}</Badge>}{!u.emailVerified && <Badge tone="warn">Email unverified</Badge>}</span>}
        actions={superadmin && !self && <>
          <Button variant="secondary" disabled={reset.isPending} onClick={() => reset.mutate(undefined, { onSuccess: ok('Password reset link sent.') })}><Icon name="key" className="h-4 w-4" />Send reset link</Button>
          <Button variant="secondary" disabled={revoke.isPending} onClick={async () => { if (await confirmDialog({ title: `Sign ${u.name} out everywhere?`, body: 'Every session on every device ends now. They can sign in again.', confirmLabel: 'Sign out everywhere', icon: 'logout' })) revoke.mutate(undefined, { onSuccess: ok('All sessions ended.') }); }}><Icon name="logout" className="h-4 w-4" />Sign out everywhere</Button>
          {u.banned
            ? <Button variant="ok" disabled={unban.isPending} onClick={() => unban.mutate(undefined, { onSuccess: ok('Ban lifted.') })}>Lift ban</Button>
            : <Button variant="danger" disabled={ban.isPending} onClick={async () => { if (await confirmDialog({ title: `Ban ${u.name}?`, body: 'They are signed out and cannot sign in to any workspace until the ban is lifted. Their work stays.', confirmLabel: 'Ban user', tone: 'danger', icon: 'lock' })) ban.mutate(undefined, { onSuccess: ok('User banned.') }); }}>Ban</Button>}
        </>}
      />
      <ErrorBanner error={err} />
      {done && <p className="mb-4 flex items-center gap-2 rounded-ctl bg-ok-soft px-3 py-2 text-sm text-ok"><Icon name="check" className="h-4 w-4" />{done}</p>}
      {reset.data?.devLink && <div className="mb-4"><CopyField label="Reset link (dev only: email is simulated)" value={reset.data.devLink} /></div>}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <div className="min-w-0 space-y-4">
          <Section title="Account">
            <div className="mb-4 flex items-center gap-3"><Avatar name={u.name} size="lg" round /><div className="min-w-0"><p className="truncate font-medium">{u.name}</p><p className="truncate text-sm text-fg-3">{u.email}</p></div></div>
            <KV items={[
              ['Joined', fmtDate(u.createdAt)],
              ['Last sign-in', u.lastLoginAt ? `${fmtDateTime(u.lastLoginAt)} (${fmtAgo(u.lastLoginAt)})` : 'Never'],
              ['Failed sign-ins', u.lockedUntil ? `${u.failedLoginCount} · locked until ${fmtDateTime(u.lockedUntil)}` : String(u.failedLoginCount)],
              ['Two-factor', u.platformRole === 'none' ? 'Not needed (no platform role)' : u.totpEnabled ? 'On' : 'Not set up'],
            ]} />
          </Section>
          {superadmin && !self && (
            <Section title="Platform role" subtitle="Staff access to this Admin Panel. Customers never need one.">
              <div className="flex flex-wrap items-center gap-2">
                <Select aria-label="Platform role" defaultValue={u.platformRole} className="w-48" onChange={async (e) => {
                  const next = e.target.value;
                  if (await confirmDialog({ title: next === 'none' ? `Remove ${u.name}'s staff access?` : `Make ${u.name} ${next === 'superadmin' ? 'a super admin' : 'support staff'}?`, body: next === 'superadmin' ? 'Super admins can change every customer, ban people and grant staff roles.' : next === 'support' ? 'Support can read every customer and open read-only support views.' : 'They keep their own workspaces.', confirmLabel: 'Change role', icon: 'shield' })) role.mutate(next, { onSuccess: ok('Platform role changed.') });
                  else e.target.value = u.platformRole;
                }}>
                  <option value="none">No staff access</option><option value="support">Support (read-only)</option><option value="superadmin">Super admin</option>
                </Select>
                {u.totpEnabled && <Button variant="ghost" disabled={resetTotp.isPending} onClick={async () => { if (await confirmDialog({ title: 'Reset two-factor?', body: 'For a lost phone: they set up a new authenticator at their next Admin Panel visit.', confirmLabel: 'Reset', icon: 'lock' })) resetTotp.mutate(undefined, { onSuccess: ok('Two-factor reset.') }); }}>Reset two-factor</Button>}
              </div>
            </Section>
          )}
          <Section title="Active sessions" subtitle={`${d.data.sessions.length} signed-in device${d.data.sessions.length === 1 ? '' : 's'}`}>
            {d.data.sessions.length === 0 ? <p className="text-sm text-fg-3">Not signed in anywhere.</p> : (
              <ul className="divide-y divide-line text-sm">{d.data.sessions.map((s) => (
                <li key={s.id} className="py-2">
                  <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{s.workspaceName ?? 'No workspace'}</span>{s.support && <Badge tone="warn">Support view</Badge>}</p>
                  <p className="truncate text-xs text-fg-3" title={s.userAgent ?? undefined}>since {fmtDateTime(s.createdAt)} · {s.ip ?? 'unknown IP'} · {s.userAgent?.slice(0, 60) ?? ''}</p>
                </li>
              ))}</ul>
            )}
          </Section>
        </div>
        <div className="min-w-0 space-y-4">
          <Section title="Workspaces" subtitle="Where this person works and their role there">
            {d.data.memberships.length === 0 ? <p className="text-sm text-fg-3">Not a member of any workspace.</p> : (
              <ul className="divide-y divide-line">{d.data.memberships.map((m) => (
                <li key={m.workspaceId}>
                  <Link href={`/admin/workspaces/${m.workspaceId}`} className="flex flex-wrap items-center gap-2 py-2.5 hover:bg-surface-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{m.workspaceName}</span>
                    <Badge tone={m.role === 'owner' ? 'accent' : 'neutral'}><span className="capitalize">{m.role}</span></Badge>
                    {m.deactivated && <Badge tone="bad">Removed</Badge>}
                    {m.workspaceStatus !== 'active' && <WsStatusBadge status={m.workspaceStatus} />}
                    <span className="w-24 text-right text-xs text-fg-3">{m.lastActiveAt ? fmtAgo(m.lastActiveAt) : '—'}</span>
                  </Link>
                </li>
              ))}</ul>
            )}
          </Section>
          <Section title="Activity" subtitle="Recent audit entries by or about this person, in every workspace"><AuditTable rows={d.data.activity} /></Section>
        </div>
      </div>
    </>
  );
}
