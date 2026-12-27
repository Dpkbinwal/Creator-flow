'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, type IconName } from '../../components/icons';
import { AssistantPanel } from '../../components/assistant';
import type { ProjectKind } from '@cf/shared';
import { inHomeMode, KindMark, MODE, TONE, useHomeMode, type HomeMode } from '../../components/home-mode';
import { AlertToasts, NotificationBell } from '../../components/ops';
import { NewAutomationDialog, openNewAutomation, ProjectSwitcher, SidebarResizer, useSidebar, WorkspaceMenu } from '../../components/shell';
import { ImpersonationBanner, NoWorkspaceScreen, SuspendedScreen, VerifyEmailBanner } from '../../components/tenancy';
import { DeletionBanner } from '../../components/workspace-data';
import { AppLoader } from '../../components/ui';
import { api, setCsrf, type Client, type Me, type Page, type Project, type ThemePref, atLeast } from '../../lib/api';
import { useApprovalCounts, useApprovalsLive } from '../../lib/approvals';
import { useAccounts, usePublishingLive } from '../../lib/publishing';
import { useInboxCount } from '../../lib/engagement';
import { useMe } from '../../lib/session';
import { applyTheme, watchSystemTheme } from '../../lib/theme';

// admin: workspace admins and owners. staff: platform staff only (docs/35 G28/G30: operator pages).
// modes: the home modes that show the item (components/home-mode; none = every mode).
// kind: the one kind of video the item makes; in All mode it shows that kind's mark, so Shorts-only tools read as such.
type NavItem = { label: string; icon: IconName; href?: string; tab?: string; admin?: boolean; staff?: boolean; soon?: string; count?: 'approvals' | 'reconnect' | 'inbox'; modes?: HomeMode[]; kind?: ProjectKind };
const navVisible = (n: NavItem, isAdmin: boolean, isStaff: boolean, mode: HomeMode) => (!n.admin || isAdmin) && (!n.staff || isStaff) && (!n.modes || n.modes.includes(mode));
const SHORTS: HomeMode[] = ['all', 'shorts'];
const VIDEO: HomeMode[] = ['all', 'shorts', 'story'];
type NavGroup = { title: string; items: NavItem[] };

/**
 * The prototype's navigation (docs/18 §3). Create items open the current project's studio; Deliver arrives in later phases.
 * Create follows the home mode: Shorts keeps the idea-to-video studios, Story drops niche and research (chapters skip them)
 * and leads with its stories, Audio shows its planned tools as Soon. Workspace, Deliver and Admin are shared by every mode.
 */
const NAV: NavGroup[] = [
  { title: 'Workspace', items: [
    { label: 'Dashboard', icon: 'dashboard', href: '/' },
    { label: 'Automation Studio', icon: 'flow', href: '/runs' },
    { label: 'Projects', icon: 'folder', href: '/projects' },
    { label: 'Clients', icon: 'building', href: '/clients' },
  ] },
  { title: 'Create', items: [
    { label: 'Create', icon: 'spark', href: '/create', modes: SHORTS, kind: 'shorts' }, // docs/38 §3.1 Create chat (9:16 only)
    { label: 'Clip finder', icon: 'film', href: '/clips', modes: SHORTS, kind: 'shorts' }, // docs/38 §3.2 Clip finder
    { label: 'Product ads', icon: 'layers', href: '/ads', modes: SHORTS, kind: 'shorts' }, // docs/38 §3.3 Product to ad
    { label: 'Dub studio', icon: 'volume', href: '/dub', modes: VIDEO }, // docs/38 §3.4 Dub studio
    { label: 'Trend radar', icon: 'wave', href: '/radar', modes: SHORTS, kind: 'shorts' }, // docs/38 §3.6 Trend and competitor radar
    { label: 'Stories', icon: 'film', href: '/stories', modes: ['story'] },
    { label: 'New story', icon: 'plus', href: '/stories/new', modes: ['story'] },
    { label: 'Niche Discovery', icon: 'compass', tab: 'niche', modes: SHORTS },
    { label: 'Content Research', icon: 'search', tab: 'research', modes: SHORTS },
    { label: 'Script Studio', icon: 'pen', tab: 'script', modes: VIDEO },
    { label: 'Storyboard Studio', icon: 'board', tab: 'storyboard', modes: VIDEO },
    { label: 'Voice Studio', icon: 'mic', tab: 'voice', modes: VIDEO },
    { label: 'AI Video Studio', icon: 'video', tab: 'video', modes: VIDEO },
    { label: 'Story Mode', icon: 'film', href: '/stories', modes: ['all'], kind: 'story' },
    { label: 'Media Library', icon: 'image', href: '/media', modes: VIDEO },
    { label: 'Motion templates', icon: 'palette', href: '/templates', modes: VIDEO },
    { label: 'Episodes', icon: 'wave', href: '/episodes', modes: ['audio'] },
    { label: 'New episode', icon: 'plus', href: '/episodes/new', modes: ['audio'] },
    { label: 'Audio Mode', icon: 'wave', href: '/episodes', modes: ['all'], kind: 'audio' },
    { label: 'Music beds', icon: 'volume', soon: 'Audio phase C', modes: ['audio'] },
  ] },
  { title: 'Deliver', items: [
    { label: 'Client Approval', icon: 'check', href: '/approvals', count: 'approvals' },
    { label: 'Content Calendar', icon: 'calendar', href: '/calendar' },
    { label: 'Social Accounts', icon: 'share', href: '/social', count: 'reconnect' },
    { label: 'Inbox', icon: 'message', href: '/inbox', count: 'inbox' }, // docs/38 §3.8 Engagement inbox
    { label: 'Analytics', icon: 'chart', href: '/analytics' },
  ] },
  { title: 'Admin', items: [
    { label: 'AI Model Settings', icon: 'cpu', href: '/ai' },
    { label: 'Team Management', icon: 'users', href: '/team', admin: true },
    { label: 'Ops', icon: 'pulse', href: '/ops', admin: true },
    { label: 'Audit log', icon: 'history', href: '/audit', admin: true },
    { label: 'Billing', icon: 'card', href: '/billing', admin: true },
    { label: 'Settings', icon: 'gear', href: '/settings' },
    { label: 'Help', icon: 'info', href: '/help' },
    { label: 'Launch', icon: 'zap', href: '/launch', staff: true },
    { label: 'Platform guide', icon: 'board', href: '/guide', staff: true },
  ] },
];

const LAST_PROJECT = 'cf:lastProject';
const writeLast = (id: string) => { try { localStorage.setItem(LAST_PROJECT, id); } catch { /* private mode */ } };
const readLast = () => { try { return localStorage.getItem(LAST_PROJECT); } catch { return null; } };
const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
// Header quick toggle cycles Light → Dark → System (Settings → Appearance has every option).
const THEME_NEXT: Record<ThemePref, ThemePref> = { light: 'dark', dark: 'system', system: 'light' };
const THEME_ICON: Record<ThemePref, IconName> = { light: 'sun', dark: 'moon', system: 'monitor' };

export default function AppShell({ children }: { children: React.ReactNode }) {
  const { data: me, isLoading } = useMe();
  const router = useRouter();
  const path = usePathname();
  const qc = useQueryClient();
  const [navOpen, setNavOpen] = useState(false);
  // docs/35 G35 (WCAG 2.2 AA): on phones the closed menu is inert (out of the Tab order and the accessibility tree);
  // opening moves focus into it, Escape closes it, and focus goes back to the Menu button.
  const [phone, setPhone] = useState(false);
  const asideRef = useRef<HTMLElement>(null);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  useEffect(() => {
    if (navOpen) {
      wasOpen.current = true;
      asideRef.current?.querySelector<HTMLElement>('a[href], button:not([disabled])')?.focus();
      const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false); };
      window.addEventListener('keydown', esc);
      return () => window.removeEventListener('keydown', esc);
    }
    if (wasOpen.current) { wasOpen.current = false; menuBtn.current?.focus(); }
  }, [navOpen]);
  const [lastProject, setLastProject] = useState<string | null>(null);
  const sb = useSidebar(!!me?.appearance?.sidebarPinned);
  useEffect(() => watchSystemTheme(), []);
  const rail = sb.collapsed; // md+ only: the mobile drawer always shows labels

  const projects = useQuery({ queryKey: ['projects'], queryFn: async () => (await api<Page<Project>>('/projects?limit=100')).data, enabled: !!me });
  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data, enabled: !!me });
  // Open approvals (awaiting review + changes requested) for the sidebar count; a client's decision updates it live.
  const approvalCounts = useApprovalCounts({ enabled: !!me });
  useApprovalsLive();
  const overdue = approvalCounts.data?.overdue ?? 0;
  // Accounts whose publishing is paused until someone reconnects them (FR-PUB-08): a red count on Social Accounts.
  const accounts = useAccounts(null, { enabled: !!me });
  usePublishingLive();
  const reconnect = accounts.data?.filter((a) => a.status === 'needs_reconnect').length;
  // docs/38 §3.8: comments still waiting for a person (0 while the inbox is off).
  const inboxCount = useInboxCount({ enabled: !!me });
  const counts: Record<NonNullable<NavItem['count']>, number | undefined> = { approvals: approvalCounts.data?.open, reconnect, inbox: inboxCount.data };

  // The project the Create studios open: the one on screen, else the last one opened, else the newest.
  const pathProject = path.match(/^\/projects\/([0-9a-f-]{36})/)?.[1] ?? null;
  useEffect(() => {
    if (pathProject) { writeLast(pathProject); setLastProject(pathProject); }
    else setLastProject(readLast());
  }, [pathProject]);
  const items = projects.data?.items ?? [];
  const [mode, setMode] = useHomeMode();
  // The studios open a project of the current mode: the one on screen, else the last one opened if it fits, else the newest.
  const modeItems = items.filter((p) => inHomeMode(mode, p.kind));
  const current = pathProject ?? (lastProject && modeItems.some((p) => p.id === lastProject) ? lastProject : modeItems[0]?.id ?? null);
  // The switcher lists the mode's projects, plus the one on screen when it is of another kind (so it can still be named).
  const onScreen = pathProject && !modeItems.some((p) => p.id === pathProject) ? items.find((p) => p.id === pathProject) : undefined;
  const switcherItems = onScreen ? [onScreen, ...modeItems] : modeItems;

  useEffect(() => {
    // Signed out: the bare site address shows the public homepage (platform reviews need one); other pages ask to sign in.
    if (!isLoading && me === null) router.replace(path === '/' ? '/welcome' : '/login');
  }, [isLoading, me, router, path]);
  useEffect(() => setNavOpen(false), [path]);

  if (isLoading || !me) return <AppLoader />;
  // Multi-tenant states (ADR-010): every page below can rely on an active current workspace.
  if (!me.workspace) return <NoWorkspaceScreen me={me} onLogout={logout} />;
  if (me.workspace.status !== 'active' && !me.impersonation) return <SuspendedScreen me={me} onLogout={logout} />;
  const ws = me.workspace;

  // Switching the Create project keeps you in the same studio when you are in one.
  const pickProject = (id: string) => {
    writeLast(id);
    setLastProject(id);
    const tab = pathProject ? path.split('/')[3] : undefined;
    if (tab && tab !== 'automation') router.push(`/projects/${id}/${tab}`);
    else if (pathProject) router.push(`/projects/${id}`);
  };

  async function setTheme(themePref: ThemePref) {
    applyTheme(themePref);
    qc.setQueryData(['me'], (m: Me | null | undefined) => (m ? { ...m, themePref } : m));
    try {
      const { data } = await api<Me>('/me', { method: 'PATCH', body: { themePref } });
      qc.setQueryData(['me'], data);
    } catch { applyTheme(me!.themePref); qc.setQueryData(['me'], me); }
  }
  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    setCsrf(null);
    qc.clear();
    router.replace('/login');
  }

  const hrefOf = (n: NavItem) => (n.tab ? (current ? `/projects/${current}/${n.tab}` : '/projects') : n.href!);
  const isActive = (n: NavItem) => {
    if (n.tab) return !!pathProject && path === `/projects/${pathProject}/${n.tab}`;
    if (n.href === '/') return path === '/';
    if (n.href === '/projects') return path === '/projects' || (!!pathProject && !path.endsWith('/automation') && !NAV[1].items.some((x) => x.tab && path.endsWith(`/${x.tab}`)));
    if (n.href === '/runs') return path.startsWith('/runs') || path.endsWith('/automation');
    if (n.href === '/stories' && n.modes?.includes('story')) return path.startsWith('/stories') && !path.startsWith('/stories/new');
    return path.startsWith(n.href!);
  };
  const clientCount = clients.data?.items.filter((c) => !c.archivedAt).length;
  const wide = 'max-w-[1760px]'; // fills a 1920 px screen; only ultra-wide monitors get a margin

  return (
    <div
      className={cx('min-h-screen md:grid md:grid-cols-[var(--sb-w)_minmax(0,1fr)]', !sb.dragging && 'md:transition-[grid-template-columns] md:duration-200')}
      style={{ '--sb-w': `${sb.width}px` } as React.CSSProperties}
    >
      {navOpen && <button aria-label="Close navigation" className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={() => setNavOpen(false)} />}
      <aside
        ref={asideRef}
        id="main-nav"
        inert={phone && !navOpen}
        aria-label="Main navigation"
        className={`${rail ? 'md:px-2 ' : ''}${navOpen ? 'translate-x-0 shadow-xl' : '-translate-x-[102%]'} fixed inset-y-0 left-0 z-40 flex w-[272px] flex-col overflow-hidden border-r border-line bg-bg px-2.5 pb-3.5 pt-3.5 transition-transform duration-200 md:sticky md:top-0 md:h-screen md:w-auto md:translate-x-0 md:shadow-none`}
      >
        {/* Brand + workspace switcher stay pinned; only the nav groups below scroll. */}
        <div className="relative z-10 shrink-0">
        <Link href="/" title="CreatorFlow AI" className={cx('flex items-center gap-2.5 px-2 pb-4 pt-1', rail && 'md:justify-center md:px-0')}>
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] bg-ink text-ink-fg"><Icon name="zap" className="h-4 w-4" /></span>
          <span className={cx('min-w-0 whitespace-nowrap leading-tight', rail && 'md:hidden')}>
            <span className="block font-semibold tracking-tight">CreatorFlow AI</span>
            <span className="block text-xs text-fg-3">Content OS</span>
          </span>
        </Link>
        <div className={cx(rail && 'md:hidden')}><WorkspaceMenu me={me} clientCount={clientCount} projectCount={items.length} /></div>
        {rail && (
          <Link href="/settings#workspace" title={`${ws.name} · workspace settings`} className="mx-auto mb-2 hidden h-9 w-9 shrink-0 place-items-center rounded-[9px] border border-line bg-gradient-to-br from-accent/30 to-accent/5 text-[11px] font-semibold hover:border-line-2 md:grid">
            {initials(ws.name)}
          </Link>
        )}
        </div>

        <nav className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden cf-sidebar-scroll">
          {NAV.map((g) => (
            <div key={g.title} className="flex flex-col gap-px">
              {g.title === 'Create' && mode !== 'all' ? (
                // The mode badge: which mode Create follows; × goes back to All.
                <div className={cx('flex items-center gap-2 px-2.5 pb-1.5 pt-4', rail && 'md:hidden')} data-testid="nav-mode">
                  <p className="whitespace-nowrap text-[10.5px] font-medium uppercase tracking-[0.06em] text-fg-3">{g.title}</p>
                  <span className={cx('inline-flex min-w-0 items-center gap-1 rounded-full py-px pl-1.5 pr-0.5 text-[11px] font-medium', TONE[MODE[mode].tone].soft, TONE[MODE[mode].tone].text)}>
                    <KindMark kind={mode} title={false} className="scale-90" /><span className="truncate">{MODE[mode].label}</span>
                    <button type="button" onClick={() => setMode('all')} aria-label={`Leave ${MODE[mode].label} mode and show everything`} title="Show everything (All)" className="grid h-4 w-4 place-items-center rounded-full hover:bg-surface/70">
                      <Icon name="x" className="h-2.5 w-2.5" />
                    </button>
                  </span>
                </div>
              ) : (
                <p className={cx('whitespace-nowrap px-2.5 pb-1.5 pt-4 text-[10.5px] font-medium uppercase tracking-[0.06em] text-fg-3', rail && 'md:hidden')}>{g.title}</p>
              )}
              {rail && <span aria-hidden className="mx-2 my-2.5 hidden h-px bg-line md:block" />}
              {g.title === 'Create' && !MODE[mode].soon && (
                <div className={cx(rail && 'md:hidden')}>
                  {/* While projects load, a placeholder: never "create one" before we know there are none. */}
                  {projects.isLoading ? <div aria-hidden className="mx-0.5 mb-1 h-[42px] animate-pulse rounded-ctl bg-surface-2" /> : <ProjectSwitcher projects={switcherItems} currentId={current} onPick={pickProject}
                    empty={mode === 'story' ? { text: 'Write a story to use the studios', href: '/stories/new' } : mode === 'shorts' ? { text: 'Create a shorts project to use the studios', href: '/projects' } : undefined} />}
                </div>
              )}
              {g.items.filter((n) => navVisible(n, atLeast(me.role, 'admin'), me.platformRole !== 'none', mode)).map((n) =>
                n.soon ? (
                  <span key={n.label} aria-disabled="true" title={`${n.label}: coming in ${n.soon}`} className={cx('flex cursor-default items-center gap-2.5 rounded-ctl px-2.5 py-1.5 text-base text-fg-3', rail && 'md:justify-center md:px-0')}>
                    <Icon name={n.icon} className="h-4 w-4 shrink-0 opacity-70" />
                    <span className={cx('truncate whitespace-nowrap', rail && 'md:sr-only')}>{n.label}</span>
                    <span className={cx('ml-auto rounded-full border border-line-2 px-1.5 text-[10.5px] leading-[16px]', rail && 'md:hidden')}>Soon</span>
                  </span>
                ) : (
                  <Link
                    key={n.label}
                    href={hrefOf(n)}
                    aria-current={isActive(n) ? 'page' : undefined}
                    title={n.tab && !current ? 'Create a project first' : rail ? n.label : undefined}
                    className={cx('relative flex items-center gap-2.5 rounded-ctl px-2.5 py-1.5 text-base', rail && 'md:justify-center md:px-0 md:py-2', isActive(n) ? 'bg-surface-3 font-medium text-fg' : 'text-fg-2 hover:bg-surface-2 hover:text-fg')}
                  >
                    <Icon name={n.icon} className="h-4 w-4 shrink-0" />
                    <span className={cx('truncate whitespace-nowrap', rail && 'md:sr-only')}>{n.label}</span>
                    {n.kind && mode === 'all' && <KindMark kind={n.kind} title={`Makes ${MODE[n.kind].label.toLowerCase()}`} className={cx('ml-auto scale-90 opacity-80', rail && 'md:hidden')} />}
                    {n.count === 'reconnect' && !!counts.reconnect && (
                      <span data-testid="reconnect-count" title={`${counts.reconnect} account${counts.reconnect > 1 ? 's' : ''} need${counts.reconnect > 1 ? '' : 's'} a reconnect`} className={cx('ml-auto rounded-full bg-bad px-1.5 font-mono text-[11px] font-semibold leading-[18px] text-bg', rail && 'md:absolute md:-right-0.5 md:-top-0.5 md:px-1 md:text-[9.5px] md:leading-[14px]')}>
                        <span aria-hidden>{counts.reconnect}</span>
                        <span className="sr-only">, {counts.reconnect} need{counts.reconnect > 1 ? '' : 's'} a reconnect</span>
                      </span>
                    )}
                    {n.count === 'approvals' && !!counts[n.count] && (
                      <span
                        data-testid="approvals-count"
                        className={cx('ml-auto rounded-full px-1.5 font-mono text-[11px] leading-[18px]', rail && 'md:absolute md:-right-0.5 md:-top-0.5 md:bg-surface md:px-1 md:text-[9.5px] md:leading-[14px]', isActive(n) ? 'bg-ink text-ink-fg' : overdue ? 'bg-bad-soft text-bad' : 'border border-line-2 text-fg-2')}
                        title={overdue ? `${overdue} overdue` : undefined}
                      >
                        <span aria-hidden>{counts[n.count]}</span>
                        <span className="sr-only">, {counts[n.count]} open{overdue ? `, ${overdue} overdue` : ''}</span>
                      </span>
                    )}
                    {n.count === 'inbox' && !!counts.inbox && (
                      <span
                        data-testid="inbox-count"
                        className={cx('ml-auto rounded-full px-1.5 font-mono text-[11px] leading-[18px]', rail && 'md:absolute md:-right-0.5 md:-top-0.5 md:bg-surface md:px-1 md:text-[9.5px] md:leading-[14px]', isActive(n) ? 'bg-ink text-ink-fg' : 'border border-line-2 text-fg-2')}
                      >
                        <span aria-hidden>{counts.inbox > 99 ? '99+' : counts.inbox}</span>
                        <span className="sr-only">, {counts.inbox} comment{counts.inbox === 1 ? '' : 's'} need{counts.inbox === 1 ? 's' : ''} a reply</span>
                      </span>
                    )}
                  </Link>
                ),
              )}
            </div>
          ))}
        </nav>

        <div className="shrink-0 pt-3">
          <div className={cx('flex items-center gap-2.5 rounded-[10px] border border-line p-2', rail && 'md:flex-col md:gap-1.5 md:border-0 md:p-0')}>
            <Link href="/settings" title={rail ? `${me.name} · your profile` : 'Your profile'} className={cx('flex min-w-0 flex-1 items-center gap-2.5 rounded-ctl hover:opacity-80', rail && 'md:flex-none')}>
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-gradient-to-br from-accent/40 to-accent/10 text-xs font-semibold text-fg">{initials(me.name)}</span>
              <span className={cx('min-w-0 flex-1 whitespace-nowrap leading-tight', rail && 'md:hidden')}>
                <span className="block truncate text-sm font-medium">{me.name}</span>
                <span className="block truncate text-xs text-fg-3">{me.email}</span>
              </span>
            </Link>
            <button onClick={logout} className="grid h-8 shrink-0 place-items-center rounded-ctl px-2 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg" title="Sign out">
              <span className="sr-only">Sign out</span>
              <Icon name="logout" className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2.5 border-b border-line px-3 backdrop-blur-md md:px-5" style={{ background: 'color-mix(in srgb, var(--bg) 86%, transparent)' }}>
          <button ref={menuBtn} aria-label="Menu" aria-controls="main-nav" aria-expanded={navOpen} onClick={() => setNavOpen((o) => !o)} className="grid h-9 w-9 place-items-center rounded-ctl text-fg-2 hover:bg-surface-2 md:hidden">
            <Icon name="menu" className="h-5 w-5" />
          </button>
          {!sb.pinned && <button
            type="button"
            onClick={sb.toggle}
            aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-pressed={!rail}
            title={`${rail ? 'Expand' : 'Collapse'} sidebar (Ctrl+B)`}
            className="hidden h-8 w-8 shrink-0 place-items-center rounded-ctl text-fg-3 hover:bg-surface-2 hover:text-fg md:grid"
          >
            <Icon name="columns" className="h-4 w-4" />
          </button>}
          <QuickFind projects={items} clients={clients.data?.items ?? []} isAdmin={atLeast(me.role, 'admin')} isStaff={me.platformRole !== 'none'} />
          <div className="flex-1" />
          <button
            type="button"
            onClick={openNewAutomation}
            className="inline-flex h-8 items-center gap-1.5 rounded-ctl bg-ink px-3 text-sm font-medium text-ink-fg hover:opacity-90"
            aria-label="New automation"
            title="Choose what to make: full automation, clips, product ad, story or dub"
          >
            <Icon name="plus" className="h-4 w-4" /><span className="hidden sm:inline">New automation</span>
          </button>
          <NotificationBell isAdmin={atLeast(me.role, 'admin')} />
          <button
            onClick={() => setTheme(THEME_NEXT[me.themePref])}
            className="inline-flex h-8 items-center gap-1.5 rounded-ctl border border-line px-2.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg"
            aria-label={`Theme: ${me.themePref}. Switch to ${THEME_NEXT[me.themePref]}`}
            title="Theme"
          >
            <Icon name={THEME_ICON[me.themePref]} className="h-4 w-4" /><span className="hidden capitalize lg:inline">{me.themePref}</span>
          </button>
          <Link href="/settings" title={`${me.name} · ${me.role}`} className="grid h-8 w-8 place-items-center rounded-full bg-surface-3 text-[11px] font-semibold text-fg-2 hover:ring-2 hover:ring-line-2">
            <span className="sr-only">Your account</span><span aria-hidden>{initials(me.name)}</span>
          </Link>
        </header>
        {/* Content sits next to the sidebar (no centring gap on wide screens) and grows up to a comfortable width. */}
        <ImpersonationBanner me={me} />
        <VerifyEmailBanner me={me} />
        <DeletionBanner me={me} />
        <main className={`w-full min-w-0 px-4 pb-16 pt-8 md:px-8 xl:px-10 ${wide}`}>{children}</main>
      </div>
      <SidebarResizer sb={sb} />
      <AlertToasts />
      <AssistantPanel />
      <NewAutomationDialog projects={items} clients={clients.data?.items ?? []} defaultProjectId={current} />
    </div>
  );
}

/** Ctrl K / ⌘K quick find over projects, clients and pages. */
function QuickFind({ projects, clients, isAdmin, isStaff }: { projects: Project[]; clients: Client[]; isAdmin: boolean; isStaff: boolean }) {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); setOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const results = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [];
    // Quick find searches every page, whatever the home mode.
    const pages = NAV.flatMap((g) => g.items).filter((n) => n.href && navVisible(n, isAdmin, isStaff, 'all') && n.label.toLowerCase().includes(t)).map((n) => ({ kind: 'Page', label: n.label, href: n.href! }));
    const ps = projects.filter((p) => p.title.toLowerCase().includes(t)).map((p) => ({ kind: 'Project', label: p.title, href: `/projects/${p.id}` }));
    const cs = clients.filter((c) => c.name.toLowerCase().includes(t)).map((c) => ({ kind: 'Client', label: c.name, href: `/clients/${c.id}` }));
    return [...ps, ...cs, ...pages].slice(0, 8);
  }, [q, projects, clients, isAdmin, isStaff]);

  const go = (href: string) => { setOpen(false); setQ(''); input.current?.blur(); router.push(href); };

  return (
    <div className="relative min-w-0 flex-1 sm:max-w-[420px]">
      <label className="flex h-[34px] items-center gap-2 rounded-[9px] bg-surface-2 px-2.5 text-fg-3 focus-within:ring-2 focus-within:ring-accent/40">
        <Icon name="search" className="h-4 w-4 shrink-0" />
        <input
          ref={input}
          value={q}
          onChange={(e) => { setQ(e.target.value); setSel(0); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
            else if (e.key === 'Enter' && results[sel]) { e.preventDefault(); go(results[sel].href); }
            else if (e.key === 'Escape') { setOpen(false); input.current?.blur(); }
          }}
          placeholder="Search projects, clients, pages"
          aria-label="Search"
          role="combobox"
          aria-expanded={open && results.length > 0}
          aria-controls="quickfind-list"
          aria-autocomplete="list"
          className="min-w-0 flex-1 bg-transparent text-base text-fg placeholder:text-fg-3 focus:outline-none"
        />
        <kbd className="hidden rounded-[5px] border border-line-2 px-1.5 font-mono text-[10.5px] text-fg-3 sm:inline">Ctrl K</kbd>
      </label>
      {open && q.trim() && (
        <ul id="quickfind-list" role="listbox" className="absolute left-0 right-0 top-[40px] z-30 overflow-hidden rounded-[10px] border border-line bg-surface-solid py-1 shadow-lg">
          {results.length === 0 && <li className="px-3 py-2 text-sm text-fg-3">No matches for “{q.trim()}”</li>}
          {results.map((r, i) => (
            <li key={`${r.kind}-${r.href}`} role="option" aria-selected={i === sel}>
              <button
                type="button"
                onMouseDown={(e) => { e.preventDefault(); go(r.href); }}
                onMouseEnter={() => setSel(i)}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left text-base ${i === sel ? 'bg-surface-2' : ''}`}
              >
                <span className="w-14 shrink-0 text-xs text-fg-3">{r.kind}</span>
                <span className="truncate">{r.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
