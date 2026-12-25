'use client';
// App-shell pieces: the workspace menu, the Create-section project switcher and the "New automation" dialog.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api, ApiError, type Client, type Me, type Project, atLeast } from '../lib/api';
import { useCreateWorkspace, useSwitchWorkspace } from '../lib/workspaces';
import { Dialog } from './dialog';
import { Icon, type IconName } from './icons';
import { KindMark } from './home-mode';
import { Badge, Button, ErrorBanner, Field, Input, MODE_LABEL, Select } from './ui';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** Open/close state for a popover: closes on outside click and Escape, returns focus to the trigger. */
function usePopover() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return { open, setOpen, root, trigger };
}

// ───────── create-workspace dialog (switcher footer, no-workspace screen) ─────────
export function CreateWorkspaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const create = useCreateWorkspace();
  useEffect(() => { if (open) { setName(''); create.reset(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Create a workspace"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => create.mutate(name.trim(), { onSuccess: onClose })} disabled={!name.trim() || create.isPending}>{create.isPending ? 'Creating…' : 'Create and open'}</Button>
        </>
      }
    >
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(name.trim(), { onSuccess: onClose }); }} className="space-y-4">
        <p className="text-sm text-fg-2">A workspace has its own clients, projects, team, budgets and billing. You will be its owner; your other workspaces stay one click away in this menu.</p>
        <ErrorBanner error={create.error} />
        <Field label="Workspace name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Northwind Media" maxLength={200} autoFocus /></Field>
      </form>
    </Dialog>
  );
}

const PLAN_NAME: Record<string, string> = { free: 'Free', starter: 'Starter', creator: 'Creator', agency: 'Agency', enterprise: 'Enterprise' };

// ───────── workspace menu (the agency card at the top of the sidebar) + switcher ─────────
export function WorkspaceMenu({ me, clientCount, projectCount }: { me: Me; clientCount?: number; projectCount?: number }) {
  const { open, setOpen, root, trigger } = usePopover();
  const [creating, setCreating] = useState(false);
  const switcher = useSwitchWorkspace();
  const admin = atLeast(me.role, 'admin');
  const ws = me.workspace!;
  const others = me.workspaces.filter((w) => w.id !== ws.id);
  const items: { label: string; href: string; icon: IconName; hint?: string; admin?: boolean }[] = [
    { label: 'Workspace settings', href: '/settings#workspace', icon: 'gear' },
    { label: 'Clients', href: '/clients', icon: 'building', hint: clientCount !== undefined ? `${clientCount} active` : undefined },
    { label: 'Team members', href: '/team', icon: 'users', admin: true },
    { label: 'Social accounts', href: '/social', icon: 'share' },
    { label: 'AI model settings', href: '/ai', icon: 'cpu' },
  ];
  return (
    <div ref={root} className="relative mx-0.5 mb-3">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cx('flex w-full items-center gap-2 rounded-[10px] border p-2 text-left transition-colors', open ? 'border-line-2 bg-surface-2' : 'border-line hover:border-line-2 hover:bg-surface-2')}
        title="Workspace menu"
      >
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[8px] bg-gradient-to-br from-accent/30 to-accent/5 text-xs font-semibold text-fg">{initials(ws.name)}</span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-sm font-semibold">{ws.name}</span>
          <span className="block truncate text-xs text-fg-3">
            {clientCount === undefined ? 'Workspace' : `${clientCount} client${clientCount === 1 ? '' : 's'}`} · <span className="capitalize">{me.role}</span>
          </span>
        </span>
        <span aria-hidden className="flex flex-col text-fg-3"><Icon name="up" className="-mb-1 h-3 w-3" /><Icon name="down" className="h-3 w-3" /></span>
      </button>
      {open && (
        <div role="menu" aria-label="Workspace" className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 overflow-hidden rounded-[12px] border border-line bg-surface-solid shadow-xl animate-menu-in">
          <div className="border-b border-line bg-surface-2/60 px-3 py-3">
            <p className="text-xs font-medium uppercase tracking-[0.06em] text-fg-3">Workspace</p>
            <p className="mt-1 truncate font-semibold">{ws.name}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Badge tone="accent"><span className="capitalize">{me.role}</span></Badge>
              {clientCount !== undefined && <Badge>{clientCount} client{clientCount === 1 ? '' : 's'}</Badge>}
              {projectCount !== undefined && <Badge>{projectCount} project{projectCount === 1 ? '' : 's'}</Badge>}
            </div>
          </div>
          <div className="py-1">
            {items.filter((i) => !i.admin || admin).map((i) => (
              <Link key={i.href} role="menuitem" href={i.href} onClick={() => setOpen(false)} className="flex items-center gap-2.5 px-3 py-2 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">
                <Icon name={i.icon} className="h-4 w-4 shrink-0" />
                <span className="flex-1">{i.label}</span>
                {i.hint && <span className="shrink-0 text-xs text-fg-3">{i.hint}</span>}
              </Link>
            ))}
          </div>
          <div className="border-t border-line py-1" role="group" aria-label="Switch workspace">
            <p className="px-3 pb-1 pt-1.5 text-[10.5px] font-medium uppercase tracking-[0.06em] text-fg-3">{others.length ? 'Switch workspace' : 'Workspaces'}</p>
            {others.map((w) => (
              <button
                key={w.id}
                type="button"
                role="menuitem"
                disabled={switcher.isPending}
                onClick={() => switcher.mutate(w.id)}
                className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-60"
              >
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-[6px] bg-surface-3 text-[10px] font-semibold text-fg">{initials(w.name)}</span>
                <span className="min-w-0 flex-1 truncate">{w.name}</span>
                {w.status !== 'active' ? <Badge tone="bad">Suspended</Badge> : <span className="shrink-0 text-xs capitalize text-fg-3">{w.role}{w.plan ? ` · ${PLAN_NAME[w.plan] ?? w.plan}` : ''}</span>}
              </button>
            ))}
            <button
              type="button"
              role="menuitem"
              onClick={() => { setOpen(false); setCreating(true); }}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm text-fg-2 hover:bg-surface-2 hover:text-fg"
            >
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-[6px] border border-dashed border-line-2"><Icon name="plus" className="h-3.5 w-3.5" /></span>
              <span className="flex-1">Create workspace</span>
            </button>
            {switcher.error && <p role="alert" className="px-3 pb-1.5 text-xs text-bad">{(switcher.error as Error).message}</p>}
          </div>
          {me.platformRole !== 'none' && (
            <Link role="menuitem" href="/admin" onClick={() => setOpen(false)} className="flex items-center gap-2.5 border-t border-line px-3 py-2 text-sm font-medium text-accent hover:bg-surface-2">
              <Icon name="shield" className="h-4 w-4 shrink-0" />
              <span className="flex-1">Admin Panel</span>
              <span className="text-xs text-fg-3">platform</span>
            </Link>
          )}
        </div>
      )}
      <CreateWorkspaceDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

// ───────── project switcher (the "Project:" line in the Create section) ─────────
export function ProjectSwitcher({ projects, currentId, onPick, empty }: { projects: Project[]; currentId: string | null; onPick: (id: string) => void; empty?: { text: string; href: string } }) {
  const { open, setOpen, root, trigger } = usePopover();
  const [q, setQ] = useState('');
  const current = projects.find((p) => p.id === currentId);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return projects.filter((p) => p.status !== 'archived' && (!t || p.title.toLowerCase().includes(t) || p.client?.name.toLowerCase().includes(t))).slice(0, 30);
  }, [projects, q]);
  useEffect(() => { if (!open) setQ(''); }, [open]);

  if (!projects.length) {
    return <Link href={empty?.href ?? '/projects'} className="mx-0.5 mb-1 block rounded-ctl border border-dashed border-line-2 px-2.5 py-2 text-xs text-fg-3 hover:text-fg">{empty?.text ?? 'Create a project to use the studios'}</Link>;
  }
  return (
    <div ref={root} className="relative mx-0.5 mb-1">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title="Switch the project the studios open"
        className={cx('flex w-full items-center gap-2 rounded-ctl border px-2.5 py-1.5 text-left transition-colors', open ? 'border-line-2 bg-surface-2' : 'border-line hover:border-line-2 hover:bg-surface-2')}
      >
        {current ? <KindMark kind={current.kind ?? 'shorts'} /> : <Icon name="folder" className="h-3.5 w-3.5 shrink-0 text-fg-3" />}
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-sm text-fg">{current?.title ?? 'Choose a project'}</span>
          {current?.client?.name && <span className="block truncate text-[11px] text-fg-3">{current.client.name}</span>}
        </span>
        <span className="shrink-0 text-[11px] text-fg-3">Switch</span>
      </button>
      {open && (
        <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 overflow-hidden rounded-[12px] border border-line bg-surface-solid shadow-xl animate-menu-in">
          <label className="flex items-center gap-2 border-b border-line px-3 py-2">
            <Icon name="search" className="h-4 w-4 text-fg-3" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a project or client" aria-label="Find a project" className="min-w-0 flex-1 bg-transparent text-sm focus:outline-none" />
          </label>
          <ul role="listbox" aria-label="Projects" className="max-h-[320px] overflow-y-auto py-1">
            {list.length === 0 && <li className="px-3 py-3 text-sm text-fg-3">No matching projects</li>}
            {list.map((p) => (
              <li key={p.id} role="option" aria-selected={p.id === currentId}>
                <button type="button" onClick={() => { onPick(p.id); setOpen(false); }} className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-surface-2">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] bg-surface-3 text-[10.5px] font-semibold text-fg-2">{initials(p.client?.name ?? p.title)}</span>
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="flex items-center gap-1.5"><KindMark kind={p.kind ?? 'shorts'} /><span className="truncate text-sm">{p.title}</span></span>
                    <span className="block truncate text-xs text-fg-3">{p.client?.name}</span>
                  </span>
                  {p.id === currentId && <Icon name="check" className="h-4 w-4 text-accent" />}
                </button>
              </li>
            ))}
          </ul>
          <div className="flex border-t border-line text-sm">
            <Link href="/projects" onClick={() => setOpen(false)} className="flex-1 px-3 py-2 text-fg-2 hover:bg-surface-2 hover:text-fg">All projects</Link>
            <button type="button" onClick={() => { setOpen(false); openNewAutomation(); }} className="flex items-center gap-1.5 border-l border-line px-3 py-2 text-fg-2 hover:bg-surface-2 hover:text-fg"><Icon name="plus" className="h-3.5 w-3.5" />New</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ───────── "New automation" dialog ─────────
// A module-level store so any button (header, Automation Studio, empty states) can open it.
let naOpen = false;
const naSubs = new Set<() => void>();
const setNa = (v: boolean) => { naOpen = v; naSubs.forEach((f) => f()); };
export const openNewAutomation = () => setNa(true);
const useNaOpen = () => useSyncExternalStore((f) => { naSubs.add(f); return () => naSubs.delete(f); }, () => naOpen, () => false);

/**
 * Step 1 of starting a run: pick which project (= which client's video) the run is for, or create one.
 * Step 2 is the run setup page (/projects/:id/automation): template, topic, video mode.
 */
export function NewAutomationDialog({ projects, clients, defaultProjectId }: { projects: Project[]; clients: Client[]; defaultProjectId: string | null }) {
  const open = useNaOpen();
  const router = useRouter();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'existing' | 'new'>('existing');
  const [q, setQ] = useState('');
  const [clientFilter, setClientFilter] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [form, setForm] = useState({ clientId: '', title: '', videoMode: '' });
  const activeClients = clients.filter((c) => !c.archivedAt);
  const activeProjects = projects.filter((p) => p.status !== 'archived');

  useEffect(() => {
    if (!open) return;
    setTab(activeProjects.length ? 'existing' : 'new');
    setQ(''); setClientFilter('');
    setSel(defaultProjectId && activeProjects.some((p) => p.id === defaultProjectId) ? defaultProjectId : activeProjects[0]?.id ?? null);
    setForm({ clientId: activeClients.length === 1 ? activeClients[0]!.id : '', title: '', videoMode: '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return activeProjects
      .filter((p) => (!clientFilter || p.clientId === clientFilter) && (!t || p.title.toLowerCase().includes(t) || p.client?.name.toLowerCase().includes(t)))
      .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
  }, [activeProjects, q, clientFilter]);

  const close = () => { setNa(false); create.reset(); };
  const go = (id: string) => { close(); router.push(`/projects/${id}/automation`); };

  const create = useMutation({
    mutationFn: () => api<Project>('/projects', { method: 'POST', body: { clientId: form.clientId, title: form.title.trim(), ...(form.videoMode ? { videoMode: form.videoMode } : {}) } }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['projects'] }); go(r.data.id); },
  });
  const fe = create.error instanceof ApiError ? create.error.fieldErrors() : {};

  const footer = tab === 'existing' ? (
    <>
      <Button variant="secondary" onClick={close}>Cancel</Button>
      <Button onClick={() => sel && go(sel)} disabled={!sel}>Continue<Icon name="chevron" className="h-3.5 w-3.5" /></Button>
    </>
  ) : (
    <>
      <Button variant="secondary" onClick={close}>Cancel</Button>
      <Button type="submit" form="na-create" disabled={create.isPending || !form.clientId || !form.title.trim()}>{create.isPending ? 'Creating…' : 'Create and continue'}<Icon name="chevron" className="h-3.5 w-3.5" /></Button>
    </>
  );

  return (
    <Dialog open={open} onClose={close} title="Start a new automation" footer={footer}>
      <ol className="mb-4 flex items-center gap-2 text-xs text-fg-3" aria-label="Steps">
        <li className="flex items-center gap-1.5 font-medium text-fg"><span className="grid h-5 w-5 place-items-center rounded-full bg-ink text-[11px] text-ink-fg">1</span>Choose project</li>
        <li aria-hidden className="h-px w-6 bg-line-2" />
        <li className="flex items-center gap-1.5"><span className="grid h-5 w-5 place-items-center rounded-full border border-line-2 text-[11px]">2</span>Set up the run</li>
        <li aria-hidden className="h-px w-6 bg-line-2" />
        <li className="flex items-center gap-1.5"><span className="grid h-5 w-5 place-items-center rounded-full border border-line-2 text-[11px]">3</span>Watch it build</li>
      </ol>
      <p className="mb-4 text-sm text-fg-2">Every video belongs to a <b className="font-medium text-fg">project</b>, and every project to a <b className="font-medium text-fg">client</b>. Pick the one this video is for.</p>

      <div role="tablist" aria-label="Project" className="mb-4 grid grid-cols-2 gap-1 rounded-ctl bg-surface-2 p-1">
        {(['existing', 'new'] as const).map((t) => (
          <button key={t} role="tab" type="button" aria-selected={tab === t} onClick={() => setTab(t)} disabled={t === 'existing' && !activeProjects.length}
            className={cx('h-8 rounded-[6px] text-sm font-medium transition-colors disabled:opacity-40', tab === t ? 'bg-surface text-fg shadow-sm' : 'text-fg-2 hover:text-fg')}>
            {t === 'existing' ? `Existing project${activeProjects.length ? ` (${activeProjects.length})` : ''}` : 'New project'}
          </button>
        ))}
      </div>

      {tab === 'existing' ? (
        <div>
          <div className="mb-2 flex gap-2">
            <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-2.5 focus-within:border-accent">
              <Icon name="search" className="h-4 w-4 text-fg-3" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search projects" aria-label="Search projects" className="min-w-0 flex-1 bg-transparent text-base focus:outline-none" />
            </label>
            {activeClients.length > 1 && (
              <select aria-label="Filter by client" value={clientFilter} onChange={(e) => setClientFilter(e.target.value)} className="h-9 max-w-[160px] rounded-ctl border border-line-2 bg-surface px-2 text-sm">
                <option value="">All clients</option>
                {activeClients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </div>
          <ul role="listbox" aria-label="Projects" className="max-h-[300px] space-y-1 overflow-y-auto">
            {list.length === 0 && <li className="rounded-ctl border border-dashed border-line-2 px-3 py-6 text-center text-sm text-fg-3">No projects match. <button type="button" className="text-fg underline" onClick={() => setTab('new')}>Create one</button></li>}
            {list.map((p) => (
              <li key={p.id} role="option" aria-selected={sel === p.id}>
                <button type="button" onClick={() => setSel(p.id)} onDoubleClick={() => go(p.id)}
                  className={cx('flex w-full items-center gap-3 rounded-ctl border px-3 py-2.5 text-left transition-colors', sel === p.id ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-2 hover:bg-surface-2')}>
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[8px] bg-surface-3 text-[11px] font-semibold text-fg-2">{initials(p.client?.name ?? p.title)}</span>
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate font-medium">{p.title}</span>
                    <span className="block truncate text-xs text-fg-3">{p.client?.name} · {MODE_LABEL[p.videoMode]} mode</span>
                  </span>
                  <span className={cx('grid h-4 w-4 shrink-0 place-items-center rounded-full border', sel === p.id ? 'border-accent bg-accent' : 'border-line-2')}>{sel === p.id && <span className="h-1.5 w-1.5 rounded-full bg-bg" />}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : !activeClients.length ? (
        <div className="rounded-ctl border border-dashed border-line-2 px-4 py-6 text-center">
          <p className="font-medium">Add a client first</p>
          <p className="mt-1 text-sm text-fg-2">Projects belong to a client (the brand the video is for).</p>
          <Link href="/clients" onClick={close} className="mt-3 inline-flex h-9 items-center rounded-ctl bg-ink px-3.5 text-sm font-medium text-ink-fg">Go to clients</Link>
        </div>
      ) : (
        <form id="na-create" className="grid gap-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <Field label="Client" error={fe.clientId}>
            <Select value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} required>
              <option value="">Choose a client…</option>
              {activeClients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Project title" error={fe.title} hint="Usually the video's working title"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. 5 AI tools for café owners" required /></Field>
          <Field label="Video mode" hint="You can change this on the next step">
            <Select value={form.videoMode} onChange={(e) => setForm({ ...form, videoMode: e.target.value })}>
              <option value="">Workspace default</option>
              {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          {!Object.keys(fe).length && <ErrorBanner error={create.error} />}
        </form>
      )}
    </Dialog>
  );
}

// ───────── resizable sidebar (drag the edge like VS Code / Outlook) ─────────
const SB_KEY = 'cf:sidebar';
export const SB_DEFAULT = 248;
const SB_MIN = 200;
const SB_MAX = 420;
export const SB_RAIL = 64;
const SB_SNAP = 150; // dragged narrower than this → collapse to the icon rail

/**
 * Sidebar width and collapsed state, remembered in this browser. Ctrl+B / ⌘B toggles collapse.
 * `pinned` (Settings → Appearance → Don't collapse the sidebar) keeps it open: toggles and drag-to-rail do nothing.
 */
export function useSidebar(pinned = false) {
  const [width, setWidth] = useState(SB_DEFAULT);
  const [collapsed, setCollapsed] = useState(false);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem(SB_KEY) ?? 'null') as { width?: number; collapsed?: boolean } | null;
      if (s?.width) setWidth(Math.min(SB_MAX, Math.max(SB_MIN, s.width)));
      if (s?.collapsed) setCollapsed(true);
    } catch { /* private mode */ }
  }, []);
  const save = (w: number, c: boolean) => { try { localStorage.setItem(SB_KEY, JSON.stringify({ width: w, collapsed: c })); } catch { /* private mode */ } };
  const state = useRef({ width, collapsed });
  state.current = { width, collapsed };
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;

  const toggle = () => { if (pinnedRef.current) return; const c = !state.current.collapsed; setCollapsed(c); save(state.current.width, c); };
  const reset = () => { setWidth(SB_DEFAULT); setCollapsed(false); save(SB_DEFAULT, false); };
  const nudge = (d: number) => {
    if (state.current.collapsed && !pinnedRef.current) { if (d > 0) toggle(); return; }
    const w = state.current.width + d;
    if (w < SB_MIN && pinnedRef.current) { setWidth(SB_MIN); save(SB_MIN, false); return; }
    if (w < SB_MIN) { setCollapsed(true); save(state.current.width, true); return; }
    const nw = Math.min(SB_MAX, w); setWidth(nw); save(nw, false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'b' || e.shiftKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    setDragging(true);
    const body = document.body.style;
    const prev = { cursor: body.cursor, select: body.userSelect };
    body.cursor = 'col-resize';
    body.userSelect = 'none';
    const start = state.current.width; // collapsing by drag keeps the width to come back to
    let w = start;
    let c = state.current.collapsed;
    const move = (ev: PointerEvent) => {
      const x = ev.clientX;
      if (x < SB_SNAP && !pinnedRef.current) { c = true; w = start; setCollapsed(true); setWidth(start); return; }
      c = false;
      w = Math.min(SB_MAX, Math.max(SB_MIN, x));
      setCollapsed(false);
      setWidth(w);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      body.cursor = prev.cursor;
      body.userSelect = prev.select;
      setDragging(false);
      save(w, c);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const isRail = collapsed && !pinned;
  return { width: isRail ? SB_RAIL : width, collapsed: isRail, pinned, dragging, toggle, reset, nudge, startDrag };
}

export function SidebarResizer({ sb }: { sb: ReturnType<typeof useSidebar> }) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={sb.width}
      aria-valuemin={SB_RAIL}
      aria-valuemax={SB_MAX}
      tabIndex={0}
      title="Drag to resize · Double-click to reset · Ctrl+B to collapse"
      onPointerDown={sb.startDrag}
      onDoubleClick={sb.reset}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') { e.preventDefault(); sb.nudge(-16); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); sb.nudge(16); }
        else if (e.key === 'Enter') { e.preventDefault(); sb.toggle(); }
      }}
      className="group fixed inset-y-0 z-40 hidden w-[12px] cursor-col-resize touch-none focus:outline-none md:block"
      style={{ left: "calc(var(--sb-w) - 4px)" }}
    >
      <span className={cx('absolute inset-y-0 left-[3px] w-[2px] transition-colors duration-150',
        sb.dragging ? 'bg-accent' : 'bg-transparent group-hover:bg-accent/70 group-focus-visible:bg-accent')} />
    </div>
  );
}
