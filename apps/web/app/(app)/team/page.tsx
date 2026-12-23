'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { confirmDialog } from '../../../components/confirm';
import { Dialog } from '../../../components/dialog';
import { Icon, type IconName } from '../../../components/icons';
import { Avatar, cx, fmtAgo, fmtIn, NoMatches, SearchBox, Segmented, StatTile } from '../../../components/list-kit';
import { Badge, Button, Card, ErrorBanner, Field, Input, PageHeader, Skeleton } from '../../../components/ui';
import { api, ApiError, atLeast, type InviteCreated, type InviteView, type Member, type Me, type Role } from '../../../lib/api';
import { useLimits } from '../../../lib/billing';
import { useMe } from '../../../lib/session';

type Filter = 'all' | 'admin' | 'editor' | 'deactivated';
type Assignable = Exclude<Role, 'owner'>;

/** Member cards fill the width: 3 across on wide screens, fewer as space shrinks. */
const GRID = 'grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,272px),1fr))]';

const ROLES: { id: Role; label: string; icon: IconName; summary: string; can: string[] }[] = [
  { id: 'owner', label: 'Owner', icon: 'key', summary: 'Owns the workspace', can: ['Everything an admin can do', 'Transfer ownership', 'Cannot be removed by admins'] },
  { id: 'admin', label: 'Admin', icon: 'shield', summary: 'Runs the workspace', can: ['Everything an editor can do', 'Team, billing and workspace settings', 'AI keys and model routing', 'Social account connections, ops and audit log'] },
  { id: 'editor', label: 'Editor', icon: 'pen', summary: 'Produces videos', can: ['Create clients and projects', 'Start, pause and retry runs', 'Edit scripts, voice and scenes', 'Send videos for client approval and publish'] },
];
const ASSIGNABLE = ROLES.filter((r) => r.id !== 'owner') as (typeof ROLES[number] & { id: Assignable })[];
const RANK: Record<Role, number> = { owner: 0, admin: 1, editor: 2 };

function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked */ } };
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium text-fg-2">{label}</p>
      <div className="flex items-center gap-2 rounded-ctl border border-line-2 bg-surface-2 p-1.5 pl-3">
        <code className="min-w-0 flex-1 select-all truncate font-mono text-sm">{value}</code>
        <Button variant="secondary" className="h-8" onClick={copy}><Icon name={copied ? 'check' : 'copy'} className="h-3.5 w-3.5" />{copied ? 'Copied' : 'Copy'}</Button>
      </div>
    </div>
  );
}

export default function TeamPage() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [form, setForm] = useState<{ email: string; name: string; role: Assignable }>({ email: '', name: '', role: 'editor' });
  const [issued, setIssued] = useState<InviteCreated | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const isAdmin = atLeast(me?.role, 'admin');
  const team = useQuery({ queryKey: ['team'], queryFn: async () => (await api<{ items: Member[]; invites: InviteView[] }>('/team')).data, enabled: isAdmin });
  const refresh = () => qc.invalidateQueries({ queryKey: ['team'] });
  // docs/35 G31: seats used against the plan, next to who holds them.
  const limits = useLimits(isAdmin).data;
  const seatCap = limits?.limits.seats ?? null;
  const seatsUsed = limits?.usage.seat ?? 0;

  const invite = useMutation({
    mutationFn: async () => (await api<InviteCreated>('/team/invites', { method: 'POST', body: { email: form.email, role: form.role, ...(form.name.trim() ? { name: form.name.trim() } : {}) } })).data,
    onSuccess: (r) => { setIssued(r); setForm({ email: '', name: '', role: 'editor' }); refresh(); },
  });
  const resend = useMutation({
    mutationFn: async (id: string) => (await api<InviteCreated>(`/team/invites/${id}/resend`, { method: 'POST' })).data,
    onSuccess: (r) => { setIssued(r); setOpen(true); refresh(); },
  });
  const revoke = useMutation({ mutationFn: (id: string) => api(`/team/invites/${id}`, { method: 'DELETE' }), onSuccess: refresh });
  const update = useMutation({
    mutationFn: ({ userId, body }: { userId: string; body: object }) => api(`/team/${userId}`, { method: 'PATCH', body }),
    onSuccess: refresh,
  });
  const fe = invite.error instanceof ApiError ? invite.error.fieldErrors() : {};

  const all = team.data?.items ?? [];
  const invites = team.data?.invites ?? [];
  const active = all.filter((m) => !m.deactivated);
  const n = {
    all: all.length,
    admin: active.filter((m) => m.role !== 'editor').length,
    editor: active.filter((m) => m.role === 'editor').length,
    deactivated: all.filter((m) => m.deactivated).length,
  };
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return all
      .filter((m) => filter === 'all' || (filter === 'deactivated' ? m.deactivated : (filter === 'admin' ? m.role !== 'editor' : m.role === filter) && !m.deactivated))
      .filter((m) => !t || m.name.toLowerCase().includes(t) || m.email.toLowerCase().includes(t))
      .sort((a, b) => Number(a.deactivated) - Number(b.deactivated) || RANK[a.role] - RANK[b.role] || a.name.localeCompare(b.name));
  }, [all, q, filter]);

  if (!me || !isAdmin) return <ErrorBanner error={new Error('Only admins can manage the team.')} />;
  const isOwner = me.role === 'owner';

  const closeDialog = () => { setOpen(false); setIssued(null); invite.reset(); };
  const toggleActive = async (m: Member) => {
    if (!m.deactivated && !(await confirmDialog({ title: `Remove ${m.name} from this workspace?`, body: 'They are signed out of this workspace and can no longer open it. Their other workspaces are not affected, and their work here stays. You can reactivate them at any time.', confirmLabel: 'Deactivate', tone: 'danger', icon: 'lock' }))) return;
    update.mutate({ userId: m.userId, body: { deactivated: !m.deactivated } });
  };
  const changeRole = async (m: Member, role: Assignable) => {
    if (role === m.role) return;
    if (role === 'admin' && !(await confirmDialog({ title: `Make ${m.name} an admin?`, body: 'Admins can change workspace settings, AI keys, social connections and the team.', confirmLabel: 'Make admin', icon: 'shield' }))) return;
    update.mutate({ userId: m.userId, body: { role } });
  };

  return (
    <>
      <PageHeader title="Team" subtitle="Who can work in this workspace, and what each person is allowed to do."
        actions={<>
          {isOwner && active.length > 1 && <Button variant="secondary" onClick={() => setTransferOpen(true)}><Icon name="key" className="h-4 w-4" />Transfer ownership</Button>}
          <Button onClick={() => setOpen(true)} disabled={!me.emailVerified} title={me.emailVerified ? undefined : 'Verify your email first'}><Icon name="plus" className="h-4 w-4" />Invite member</Button>
        </>} />

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {team.isLoading ? Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[76px] rounded-card" />) : <>
          <StatTile icon="users" label="Members" value={active.length} hint={n.deactivated ? `${n.deactivated} deactivated` : 'All active'} />
          <div data-testid="team-seats">
            <StatTile icon="card" label="Seats" value={seatCap === null ? `${seatsUsed}` : `${seatsUsed} / ${seatCap}`}
              hint={seatCap === null ? 'No seat limit on your plan' : seatsUsed >= seatCap ? 'All used: upgrade in Billing' : `${seatCap - seatsUsed} free`}
              tone={seatCap !== null && seatsUsed >= seatCap ? 'bad' : 'accent'} />
          </div>
          <StatTile icon="shield" label="Owners & admins" value={n.admin} hint="Full access" tone="warn" />
          <StatTile icon="pen" label="Editors" value={n.editor} hint="Produce videos" tone="ok" />
          <StatTile icon="mail" label="Pending invites" value={invites.filter((i) => i.status === 'pending').length} hint={invites.some((i) => i.status === 'expired') ? 'Some expired: resend' : 'Links valid 72 h'} tone={invites.some((i) => i.status === 'expired') ? 'bad' : 'accent'} />
        </>}
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          {invites.length > 0 && (
            <section aria-label="Pending invites" className="mb-6">
              <h2 className="mb-2 text-sm font-medium text-fg-2">Pending invites</h2>
              <ul className="divide-y divide-line rounded-card border border-line bg-surface">
                {invites.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-dashed border-line-2 text-fg-3"><Icon name="mail" className="h-4 w-4" /></span>
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium"><span className="truncate">{i.name ?? i.email}</span><Badge><span className="capitalize">{i.role}</span></Badge>{i.status === 'expired' && <Badge tone="bad">Expired</Badge>}</p>
                      <p className="truncate text-xs text-fg-3">{i.name ? `${i.email} · ` : ''}invited {fmtAgo(i.createdAt)}{i.status === 'pending' ? ` · expires ${fmtIn(i.expiresAt)}` : ''}</p>
                    </div>
                    <div className="flex gap-1.5">
                      <Button variant="secondary" className="h-8 px-2.5 text-sm" disabled={resend.isPending} onClick={() => resend.mutate(i.id)}>Resend</Button>
                      <Button variant="ghost" className="h-8 px-2.5 text-sm hover:text-bad" disabled={revoke.isPending} onClick={async () => { if (await confirmDialog({ title: `Revoke the invite for ${i.email}?`, body: 'The link stops working straight away.', confirmLabel: 'Revoke', tone: 'danger', icon: 'x' })) revoke.mutate(i.id); }}>Revoke</Button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="mb-4 flex flex-wrap items-center gap-2">
            <SearchBox value={q} onChange={setQ} placeholder="Search by name or email" label="Search members" />
            <Segmented label="Show" value={filter} onChange={setFilter} options={[
              { id: 'all', label: 'All', count: n.all }, { id: 'admin', label: 'Admins', count: n.admin }, { id: 'editor', label: 'Editors', count: n.editor }, { id: 'deactivated', label: 'Deactivated', count: n.deactivated },
            ]} />
          </div>
          <ErrorBanner error={team.error ?? update.error ?? resend.error ?? revoke.error} />
          {team.isLoading ? <div className={GRID}>{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[148px] rounded-card" />)}</div>
            : shown.length === 0 ? <NoMatches query={q.trim()} onClear={() => { setQ(''); setFilter('all'); }} /> : (
              <ul data-testid="team-grid" className={GRID}>
                {shown.map((m) => <MemberCard key={m.userId} m={m} me={me} busy={update.isPending} onRole={changeRole} onToggle={toggleActive} />)}
              </ul>
          )}
        </div>

        <aside className="space-y-3">
          <h2 className="text-sm font-medium text-fg-2">Roles</h2>
          {ROLES.map((r) => (
            <Card key={r.id} className="p-4">
              <div className="flex items-center gap-3">
                <span className={cx('grid h-9 w-9 place-items-center rounded-[9px]', r.id === 'owner' ? 'bg-accent-soft text-accent' : r.id === 'admin' ? 'bg-warn-soft text-warn' : 'bg-ok-soft text-ok')}><Icon name={r.icon} className="h-4 w-4" /></span>
                <div><p className="font-medium">{r.label}</p><p className="text-xs text-fg-3">{r.summary}</p></div>
              </div>
              <ul className="mt-3 space-y-1.5 text-sm text-fg-2">
                {r.can.map((c) => <li key={c} className="flex gap-2"><Icon name="check" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" />{c}</li>)}
              </ul>
            </Card>
          ))}
        </aside>
      </div>

      <Dialog open={open} onClose={closeDialog} title={issued ? 'Invite ready' : 'Invite a team member'}
        footer={issued
          ? <><Button variant="secondary" onClick={() => setIssued(null)}>Invite another</Button><Button onClick={closeDialog}>Done</Button></>
          : <><Button variant="secondary" onClick={closeDialog}>Cancel</Button><Button type="submit" form="add-member" disabled={invite.isPending || !form.email}>{invite.isPending ? 'Sending…' : 'Send invite'}</Button></>}>
        {issued ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-ctl bg-ok-soft px-3 py-2.5 text-ok">
              <Icon name="check" className="h-5 w-5" />
              <span className="text-base">{issued.delivery === 'sent' ? <>Invite emailed to <b className="font-medium">{issued.email}</b>.</> : <>Invite created for <b className="font-medium">{issued.email}</b>.</>}</span>
            </div>
            <CopyField label="Invite link" value={issued.link} />
            <p className="flex gap-1.5 text-sm text-fg-3">
              <Icon name="info" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {issued.delivery === 'sent' ? 'You can also share the link yourself.' : 'Email is not configured yet, so share this link privately.'} It works once and expires in 72 hours. If they already have a CreatorFlow account, they join with their existing password.
            </p>
          </div>
        ) : (
          <form id="add-member" className="grid gap-4" onSubmit={(e) => { e.preventDefault(); invite.mutate(); }}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Email" error={fe.email}><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="priya@agency.com" required autoFocus /></Field>
              <Field label="Name (optional)" error={fe.name}><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Priya Sharma" /></Field>
            </div>
            <Field group label="Role">
              <div className="grid gap-2 sm:grid-cols-2">
                {ASSIGNABLE.map((r) => (
                  <button key={r.id} type="button" aria-pressed={form.role === r.id} onClick={() => setForm({ ...form, role: r.id })}
                    className={cx('flex items-start gap-3 rounded-ctl border p-3 text-left transition-colors', form.role === r.id ? 'border-accent bg-accent-soft' : 'border-line-2 hover:bg-surface-2')}>
                    <Icon name={r.icon} className="mt-0.5 h-4 w-4 shrink-0" />
                    <span><span className="block text-sm font-medium">{r.label}</span><span className="block text-xs text-fg-3">{r.summary}</span></span>
                  </button>
                ))}
              </div>
            </Field>
            {!Object.keys(fe).length && <ErrorBanner error={invite.error} />}
          </form>
        )}
      </Dialog>

      <TransferDialog open={transferOpen} onClose={() => setTransferOpen(false)} candidates={active.filter((m) => m.userId !== me.id)} />
    </>
  );
}

function MemberCard({ m, me, busy, onRole, onToggle }: { m: Member; me: Me; busy: boolean; onRole: (m: Member, r: Assignable) => void; onToggle: (m: Member) => void }) {
  const you = m.userId === me.id;
  const owner = m.role === 'owner';
  const locked = you || m.deactivated || owner; // owners change only by transfer
  const canToggle = !you && (!owner || me.role === 'owner');
  return (
    <li className={cx('flex flex-col rounded-card border border-line bg-surface p-4 transition-colors hover:border-line-2', m.deactivated && 'border-dashed bg-surface-2')}>
      <div className="flex items-start gap-3">
        <span className="relative shrink-0">
          <Avatar name={m.name} round />
          <span title={m.deactivated ? 'Deactivated' : m.lastLoginAt ? 'Active' : 'Never signed in'}
            className={cx('absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-surface', m.deactivated ? 'bg-fg-3' : m.lastLoginAt ? 'bg-ok' : 'bg-warn')} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-1.5 font-medium"><span className="truncate">{m.name}</span>{you && <Badge tone="accent">You</Badge>}{owner && <Badge tone="accent">Owner</Badge>}{m.deactivated && <Badge tone="bad">Deactivated</Badge>}</p>
          <p className="truncate text-sm text-fg-3" title={m.email}>{m.email}</p>
        </div>
      </div>
      <p className="mb-3 mt-3 text-sm">
        <span className="text-fg-3">Last active </span>
        <span className={m.lastActiveAt || m.lastLoginAt ? 'text-fg-2' : 'text-warn'}>{m.lastActiveAt ? fmtAgo(m.lastActiveAt) : m.lastLoginAt ? fmtAgo(m.lastLoginAt) : 'Never'}</span>
      </p>
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-line pt-3">
        {owner ? (
          <span className="inline-flex h-8 items-center gap-1.5 rounded-ctl bg-accent-soft px-2.5 text-xs font-medium text-accent"><Icon name="key" className="h-3 w-3" />Owner</span>
        ) : (
          <div role="radiogroup" aria-label={`Role for ${m.name}`} aria-disabled={locked || undefined} className={cx('inline-flex h-8 items-center gap-0.5 rounded-ctl border border-line bg-surface-2 p-0.5', locked && 'pointer-events-none opacity-60')}>
            {ASSIGNABLE.map((r) => (
              <button key={r.id} type="button" role="radio" aria-checked={m.role === r.id} disabled={locked || busy} onClick={() => onRole(m, r.id)}
                className={cx('inline-flex h-full items-center gap-1 rounded-[6px] px-2 text-xs', m.role === r.id ? 'bg-surface font-medium text-fg shadow-sm' : 'text-fg-3 hover:text-fg')}>
                <Icon name={r.icon} className="h-3 w-3" />{r.label}
              </button>
            ))}
          </div>
        )}
        {canToggle && (
          <Button variant={m.deactivated ? 'secondary' : 'ghost'} className={cx('h-8 px-2.5 text-sm', !m.deactivated && 'hover:text-bad')} disabled={busy} onClick={() => onToggle(m)}>
            {m.deactivated ? 'Reactivate' : 'Deactivate'}
          </Button>
        )}
      </div>
    </li>
  );
}

function TransferDialog({ open, onClose, candidates }: { open: boolean; onClose: () => void; candidates: Member[] }) {
  const qc = useQueryClient();
  const [to, setTo] = useState<string>('');
  const transfer = useMutation({
    mutationFn: () => api('/team/transfer-ownership', { method: 'POST', body: { userId: to } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['team'] }); qc.invalidateQueries({ queryKey: ['me'] }); onClose(); },
  });
  const target = candidates.find((c) => c.userId === to);
  return (
    <Dialog open={open} onClose={onClose} title="Transfer ownership"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" disabled={!to || transfer.isPending} onClick={() => transfer.mutate()}>{transfer.isPending ? 'Transferring…' : target ? `Make ${target.name} owner` : 'Transfer'}</Button></>}>
      <p className="text-sm text-fg-2">The new owner gets full control, including billing and the ability to transfer ownership again. You stay in the workspace as an admin.</p>
      <ul className="mt-4 max-h-[300px] divide-y divide-line overflow-y-auto rounded-ctl border border-line">
        {candidates.map((c) => (
          <li key={c.userId}>
            <label className={cx('flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-surface-2', to === c.userId && 'bg-accent-soft')}>
              <input type="radio" name="new-owner" value={c.userId} checked={to === c.userId} onChange={() => setTo(c.userId)} className="accent-[var(--accent)]" />
              <Avatar name={c.name} round />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{c.name}</span><span className="block truncate text-xs text-fg-3">{c.email}</span></span>
              <span className="text-xs capitalize text-fg-3">{c.role}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-3"><ErrorBanner error={transfer.error} /></div>
    </Dialog>
  );
}
