'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Icon, type IconName } from '../../../components/icons';
import { ApiKeysCard } from '../../../components/api-keys-card';
import { WebhooksCard } from '../../../components/webhooks-card';
import { ConnectedAppsCard } from '../../../components/connected-apps-card';
import { AppearanceSettings } from '../../../components/appearance-settings';
import { HelpCard } from '../../../components/help-card';
import { WorkspaceDataCard } from '../../../components/workspace-data';
import { SecurityCard } from '../../../components/security-card';
import { NotificationSettingsCard } from '../../../components/notification-settings';
import { AgencyBrandingCard } from '../../../components/agency-branding';
import { initials } from '../../../components/shell';
import { Badge, Button, Card, ErrorBanner, Field, Input, MODE_LABEL, PageHeader, Select, Skeleton } from '../../../components/ui';
import { api, ApiError, type AiRoutesView, type Me, type ThemePref, type Workspace, atLeast } from '../../../lib/api';
import { useUnsavedGuard } from '../../../lib/content';
import { useMe } from '../../../lib/session';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

const SECTIONS: { id: string; label: string; icon: IconName; admin?: boolean }[] = [
  { id: 'profile', label: 'Profile', icon: 'user' },
  // docs/35 G27: email, password, sessions, leave workspace.
  { id: 'security', label: 'Security', icon: 'lock' },
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'workspace', label: 'Workspace', icon: 'building' },
  { id: 'notifications', label: 'Notifications', icon: 'bell', admin: true },
  // docs/38 §3.9: the agency name and logo on client reports.
  { id: 'reports', label: 'Client reports', icon: 'chart', admin: true },
  // docs/35 G37: everyone sees (and can revoke) the AI apps they connected; admins see the workspace's.
  { id: 'apps', label: 'Connected apps', icon: 'link' },
  { id: 'developers', label: 'Developers', icon: 'code', admin: true },
  // docs/35 G36: workspace export and owner "Delete workspace".
  { id: 'data', label: 'Your data', icon: 'download', admin: true },
  { id: 'help', label: 'Help', icon: 'compass' },
];

export default function SettingsPage() {
  const { data: me } = useMe();
  // docs/35 G29: "All local" is offered only where local engines can run.
  const localEngines = useQuery({ queryKey: ['ai-routes'], queryFn: async () => (await api<AiRoutesView>('/ai/routes')).data, staleTime: 60_000 }).data?.machine.gpu ?? false;
  const qc = useQueryClient();
  const isAdmin = atLeast(me?.role, 'admin');
  const ws = useQuery({ queryKey: ['workspace'], queryFn: () => api<Workspace>('/workspace') });
  const [w, setW] = useState({ name: '', timezone: 'UTC', defaultVideoMode: 'cheap', defaultRunMode: 'hybrid', publishGraceMin: 60, maxRegenerations: 10 });
  const [profileName, setProfileName] = useState('');
  const [active, setActive] = useState('profile');

  const wsBase = ws.data?.data;
  useEffect(() => {
    if (wsBase) setW({ name: wsBase.name, timezone: wsBase.timezone, defaultVideoMode: wsBase.defaultVideoMode, defaultRunMode: wsBase.defaultRunMode, publishGraceMin: wsBase.publishGraceMin, maxRegenerations: wsBase.maxRegenerations });
  }, [wsBase]);
  useEffect(() => { if (me) setProfileName(me.name); }, [me]);

  // Highlight the section in view.
  useEffect(() => {
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver((es) => {
      const top = es.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (top) setActive(top.target.id);
    }, { rootMargin: '-80px 0px -60% 0px' });
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [wsBase, isAdmin]);

  const saveWs = useMutation({
    mutationFn: () => api<Workspace>('/workspace', { method: 'PATCH', ifMatch: ws.data?.etag, body: { ...w, publishGraceMin: Number(w.publishGraceMin), maxRegenerations: Number(w.maxRegenerations) } }),
    onSuccess: (r) => { qc.setQueryData(['workspace'], r); qc.invalidateQueries({ queryKey: ['me'] }); },
  });
  const saveProfile = useMutation({
    mutationFn: () => api<Me>('/me', { method: 'PATCH', body: { name: profileName.trim() } }),
    onSuccess: (r) => qc.setQueryData(['me'], r.data),
  });

  const profileDirty = !!me && profileName.trim() !== me.name;
  const wsDirty = !!wsBase && isAdmin && (w.name !== wsBase.name || w.timezone !== wsBase.timezone || w.defaultVideoMode !== wsBase.defaultVideoMode || w.defaultRunMode !== wsBase.defaultRunMode || Number(w.publishGraceMin) !== wsBase.publishGraceMin || Number(w.maxRegenerations) !== wsBase.maxRegenerations);
  useUnsavedGuard(profileDirty || wsDirty);
  const fe = saveWs.error instanceof ApiError ? saveWs.error.fieldErrors() : {};

  if (!me) return null;

  return (
    <>
      <PageHeader title="Settings" subtitle="Your profile, how the app looks, and how this workspace works." />

      {/* Profile hero */}
      <Card className="relative mb-8 overflow-hidden">
        <div aria-hidden className="absolute inset-x-0 top-0 h-[68px] bg-gradient-to-r from-accent/25 via-accent/10 to-transparent" />
        <div aria-hidden className="absolute -right-16 -top-20 h-56 w-56 rounded-full bg-accent/10 blur-3xl" />
        <div className="relative flex flex-wrap items-end gap-5 px-6 pb-5 pt-12">
          <span className="grid h-20 w-20 shrink-0 place-items-center rounded-full border-4 border-surface bg-gradient-to-br from-accent to-accent/50 text-2xl font-semibold text-white shadow-lg">{initials(me.name)}</span>
          <div className="min-w-0 flex-1 pb-1">
            <h2 className="truncate text-lg font-semibold tracking-tight">{me.name}</h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-2">
              <span className="inline-flex items-center gap-1.5"><Icon name="mail" className="h-3.5 w-3.5" />{me.email}</span>
              <span className="inline-flex items-center gap-1.5"><Icon name="building" className="h-3.5 w-3.5" />{me.workspace?.name}</span>
            </p>
          </div>
          <div className="flex gap-2 pb-1">
            <Badge tone="accent"><span className="capitalize">{me.role}</span></Badge>
            {isAdmin && <Link href="/team" className="text-sm text-fg-2 hover:text-fg">Manage team →</Link>}
          </div>
        </div>
      </Card>

      <div className="grid gap-8 lg:grid-cols-[200px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="hidden lg:block">
          <ul className="sticky top-20 space-y-0.5">
            {SECTIONS.filter((s) => !s.admin || isAdmin).map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} onClick={() => setActive(s.id)} aria-current={active === s.id ? 'true' : undefined}
                  className={cx('flex items-center gap-2.5 rounded-ctl px-2.5 py-1.5 text-sm transition-colors', active === s.id ? 'bg-surface-3 font-medium text-fg' : 'text-fg-2 hover:bg-surface-2 hover:text-fg')}>
                  <Icon name={s.icon} className="h-4 w-4" />{s.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 space-y-10">
          <Section id="profile" title="Profile" desc="How teammates and clients see you in comments, approvals and the audit log.">
            <Card className="p-5">
              <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); saveProfile.mutate(); }}>
                <Field label="Full name"><Input value={profileName} onChange={(e) => { setProfileName(e.target.value); saveProfile.reset(); }} maxLength={120} /></Field>
                <Field label="Email" hint="Change it under Security below"><Input value={me.email} disabled className="opacity-70" /></Field>
                <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                  <Button type="submit" disabled={!profileDirty || !profileName.trim() || saveProfile.isPending}>{saveProfile.isPending ? 'Saving…' : 'Save profile'}</Button>
                  {profileDirty && <Button type="button" variant="ghost" onClick={() => setProfileName(me.name)}>Reset</Button>}
                  <SaveState dirty={profileDirty} saved={saveProfile.isSuccess} />
                </div>
                <div className="sm:col-span-2 empty:hidden"><ErrorBanner error={saveProfile.error} /></div>
              </form>
            </Card>
          </Section>

          <Section id="security" title="Security" desc="Your sign-in email and password, the devices you're signed in on, and leaving this workspace.">
            {me.impersonation
              ? <Card className="p-5 text-sm text-fg-2">Account security is not available in support mode.</Card>
              : <SecurityCard me={me} />}
          </Section>

          <Section id="appearance" title="Appearance" desc="Theme, palettes, glass, font and size. Saved to your account, so it follows you to any device.">
            <AppearanceSettings me={me} />
          </Section>

          <Section id="workspace" title="Workspace" desc={isAdmin ? 'Defaults for new projects and runs across every client.' : 'Only admins can change these.'}
            aside={!isAdmin && <Badge><Icon name="lock" className="mr-1 h-3 w-3" />Read only</Badge>}>
            <Card className="p-5">
              {ws.isLoading ? (
                <div className="grid gap-4 sm:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <div key={i}><Skeleton className="mb-2 h-3.5 w-24" /><Skeleton className="h-9 w-full" /></div>)}</div>
              ) : (
                <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); saveWs.mutate(); }}>
                  <fieldset disabled={!isAdmin} className="contents">
                    <Field label="Workspace name" error={fe.name}><Input value={w.name} onChange={(e) => setW({ ...w, name: e.target.value })} /></Field>
                    <Field label="Timezone" error={fe.timezone} hint="e.g. Asia/Kolkata. Used for schedules and reports."><Input value={w.timezone} onChange={(e) => setW({ ...w, timezone: e.target.value })} /></Field>
                    <Field label="Default video mode" hint="Cheap ≈ $0 · Motion ≈ $0.02–0.05 · Premium ≈ $1–4 per video">
                      <Select value={w.defaultVideoMode} onChange={(e) => setW({ ...w, defaultVideoMode: e.target.value })}>
                        {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </Select>
                    </Field>
                    <Field label="Default AI run mode" hint="Hybrid: free cloud tiers + local voice">
                      <Select value={w.defaultRunMode} onChange={(e) => setW({ ...w, defaultRunMode: e.target.value })}>
                        <option value="hybrid">Hybrid</option><option value="all_cloud">All cloud</option>{(localEngines || w.defaultRunMode === 'all_local') && <option value="all_local">All local</option>}
                      </Select>
                    </Field>
                    <Field label="Missed publish grace (minutes)" error={fe.publishGraceMin} hint="How late a scheduled post may still go out">
                      <Input type="number" min={0} max={1440} value={w.publishGraceMin} onChange={(e) => setW({ ...w, publishGraceMin: Number(e.target.value) })} />
                    </Field>
                    <Field label="Regenerations per step" error={fe.maxRegenerations} hint="How many times one step of a run may be regenerated (0 = no limit). Stops costly loops.">
                      <Input type="number" min={0} max={100} value={w.maxRegenerations} onChange={(e) => setW({ ...w, maxRegenerations: Number(e.target.value) })} data-testid="max-regenerations" />
                    </Field>
                    {isAdmin && (
                      <div className="space-y-3 sm:col-span-2">
                        {!Object.keys(fe).length && <ErrorBanner error={saveWs.error} />}
                        <div className="flex flex-wrap items-center gap-3">
                          <Button type="submit" disabled={!wsDirty || saveWs.isPending}>{saveWs.isPending ? 'Saving…' : 'Save workspace'}</Button>
                          {wsDirty && wsBase && <Button type="button" variant="ghost" onClick={() => setW({ name: wsBase.name, timezone: wsBase.timezone, defaultVideoMode: wsBase.defaultVideoMode, defaultRunMode: wsBase.defaultRunMode, publishGraceMin: wsBase.publishGraceMin, maxRegenerations: wsBase.maxRegenerations })}>Reset</Button>}
                          <SaveState dirty={wsDirty} saved={saveWs.isSuccess} />
                        </div>
                      </div>
                    )}
                  </fieldset>
                </form>
              )}
            </Card>
          </Section>

          {isAdmin && (
            <Section id="notifications" title="Notifications" desc="Who hears about failed runs, approvals and publishing problems.">
              <NotificationSettingsCard />
            </Section>
          )}

          {isAdmin && (
            <Section id="reports" title="Client reports" desc="Your agency's name and logo at the top of every results report you share with clients.">
              <AgencyBrandingCard />
            </Section>
          )}

          <Section id="apps" title="Connected apps" desc={isAdmin ? 'AI apps (Claude, Claude Code…) people in this workspace connected. Each acts as that person, within the scopes they allowed.' : 'AI apps (Claude, Claude Code…) you connected. Each acts as you, within the scopes you allowed. Disconnect one to stop it at once.'}>
            <ConnectedAppsCard />
          </Section>

          {isAdmin && (
            <Section id="developers" title="Developers" desc="API keys and webhooks for automation tools (n8n, Zapier, your own systems). Each key acts as you, only within its scopes.">
              <div className="space-y-6">
              <ApiKeysCard />
              <WebhooksCard />
              </div>
            </Section>
          )}

          {isAdmin && me && (
            <Section id="data" title="Your data" desc="Take a copy of everything, or close the workspace.">
              <WorkspaceDataCard me={me} />
            </Section>
          )}

          <Section id="help" title="Help" desc="Guides, where to look when something is stuck, and the system status.">
            <HelpCard isAdmin={isAdmin} />
          </Section>
        </div>
      </div>
    </>
  );
}

function Section({ id, title, desc, aside, children }: { id: string; title: string; desc: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    // Wide screens: the heading sits in its own column beside the card (no empty band on the right).
    <section id={id} aria-labelledby={`${id}-h`} className="scroll-mt-20 xl:grid xl:grid-cols-[260px_minmax(0,1fr)] xl:gap-10 xl:border-t xl:border-line xl:pt-8 xl:first:border-t-0 xl:first:pt-0">
      <div className="mb-3 flex items-end justify-between gap-3 xl:mb-0 xl:flex-col xl:items-start xl:justify-start">
        <div>
          <h2 id={`${id}-h`} className="text-md font-semibold tracking-tight">{title}</h2>
          <p className="mt-0.5 text-sm text-fg-2">{desc}</p>
        </div>
        {aside}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

function SaveState({ dirty, saved }: { dirty: boolean; saved: boolean }) {
  if (dirty) return <span className="inline-flex items-center gap-1.5 text-sm text-warn"><span className="h-1.5 w-1.5 rounded-full bg-warn" />Unsaved changes</span>;
  if (saved) return <span role="status" className="inline-flex items-center gap-1.5 text-sm text-ok animate-fade-in"><Icon name="check" className="h-4 w-4" />Saved</span>;
  return null;
}
