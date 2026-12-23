'use client';
// "Ask CreatorFlow" (Phase F5): a help button on every page that opens a side panel. It checks the workspace, explains
// errors, answers how-to questions, offers one-click fixes (each needs a Confirm) and hands off to support.
// Opened from anywhere with openAssistant({ context, question }), e.g. the "Ask why" links on error banners.
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { ASSISTANT_SUGGESTIONS, type AssistantAction, type AssistantContext, type AssistantMessageView, type SupportTicketView } from '@cf/shared';
import { ApiError, atLeast, type Role } from '../lib/api';
import { fetchConversation, openAssistant, runAction, useAsk, useAssistantStatus, useConversations, useCreateTicket, useMyTickets, useTicket, useTicketReply, type OpenAssistant } from '../lib/assistant';
import { useMe } from '../lib/session';
import { Icon } from './icons';
import { Badge, Button, Spinner, Textarea } from './ui';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const CONV_KEY = 'cf:assistant:conversation';
const readConv = () => { try { return sessionStorage.getItem(CONV_KEY); } catch { return null; } };
const writeConv = (id: string | null) => { try { if (id) sessionStorage.setItem(CONV_KEY, id); else sessionStorage.removeItem(CONV_KEY); } catch { /* private mode */ } };

const CONTEXT_LABEL: Record<AssistantContext['kind'], string> = { general: '', run: 'this run', billing: 'billing', limit: 'the plan limit', post: 'this post', account: 'this social account' };

/** An "Ask why" link for error banners: opens the panel about this problem and asks straight away. */
export function AskWhy({ context, question = 'Why did this happen, and how do I fix it?', className, label = 'Ask why', onAsk }: { context: AssistantContext; question?: string; className?: string; label?: string; onAsk?: () => void }) {
  return (
    <button type="button" data-testid="ask-why" onClick={() => { onAsk?.(); openAssistant({ context, question }); }}
      className={cx('inline-flex h-9 items-center gap-1.5 rounded-ctl px-2.5 text-base font-medium text-fg-2 hover:bg-surface-2 hover:text-fg', className)}>
      <Icon name="spark" className="h-4 w-4" />{label}
    </button>
  );
}

// ───────────────────────── light markdown ─────────────────────────

/** **bold**, _italic_ and [label](/in-app) links. Anything else stays plain text (nothing is rendered as HTML). */
function Inline({ text, onNavigate, links = true }: { text: string; onNavigate: () => void; links?: boolean }) {
  const parts: React.ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|_([^_]+)_|\[([^\]]+)\]\((\/(?!\/)[^)\s]*)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[1]) parts.push(<b key={i++} className="font-medium">{m[1]}</b>);
    else if (m[2]) parts.push(<em key={i++} className="text-fg-3">{m[2]}</em>);
    else if (!links) parts.push(<span key={i++} className="font-medium" title={m[4]}>{m[3]}</span>);
    else parts.push(<Link key={i++} href={m[4]!} onClick={onNavigate} className="font-medium text-accent underline-offset-2 hover:underline">{m[3]}</Link>);
    last = re.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/** The assistant's light markdown. links=false shows link labels as text (Admin Panel: the paths belong to the customer). */
export function Markdown({ text, onNavigate = () => {}, links = true }: { text: string; onNavigate?: () => void; links?: boolean }) {
  const blocks = text.split(/\n{2,}/);
  return (
    <div className="space-y-2.5">
      {blocks.map((b, bi) => {
        const lines = b.split('\n');
        const bullets = lines.every((l) => /^(- |\d+\. )/.test(l));
        if (bullets) {
          const ordered = /^\d+\. /.test(lines[0]!);
          const Tag = ordered ? 'ol' : 'ul';
          return (
            <Tag key={bi} className={cx('space-y-1 pl-5', ordered ? 'list-decimal' : 'list-disc')}>
              {lines.map((l, li) => <li key={li}><Inline text={l.replace(/^(- |\d+\. )/, '')} onNavigate={onNavigate} links={links} /></li>)}
            </Tag>
          );
        }
        return <p key={bi}>{lines.map((l, li) => <Fragment key={li}>{li > 0 && <br />}<Inline text={l} onNavigate={onNavigate} links={links} /></Fragment>)}</p>;
      })}
    </div>
  );
}

// ───────────────────────── actions ─────────────────────────

function ActionButtons({ actions, role, conversationId, onNavigate, onTicket }: { actions: AssistantAction[]; role: Role | null; conversationId: string | null; onNavigate: (href: string) => void; onTicket: (t: SupportTicketView) => void }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [ticketFor, setTicketFor] = useState<Extract<AssistantAction, { kind: 'support_ticket' }> | null>(null);
  const visible = actions.filter((a) => atLeast(role, a.minRole));
  if (!visible.length) return null;

  const run = async (a: AssistantAction) => {
    setBusy(true);
    setResult(null);
    try {
      const r = await runAction(a);
      if ('goTo' in r) {
        if (r.goTo.startsWith('/')) onNavigate(r.goTo);
        else window.location.assign(r.goTo); // the payment provider's page
      } else {
        setResult({ ok: true, text: r.done });
        if ('runId' in a) { void qc.invalidateQueries({ queryKey: ['run', a.runId] }); void qc.invalidateQueries({ queryKey: ['runs'] }); }
      }
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiError || e instanceof Error ? e.message : 'That did not work.' });
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  };

  return (
    <div className="mt-2.5 space-y-2">
      <div className="flex flex-wrap gap-2">
        {visible.map((a, i) => (
          <Button key={i} variant={a.kind === 'open' ? 'secondary' : 'primary'} className="h-8 px-3 text-sm" disabled={busy || confirming !== null || !!ticketFor}
            data-testid={`assistant-action-${a.kind}`}
            onClick={() => {
              if (a.kind === 'open') onNavigate(a.href);
              else if (a.kind === 'support_ticket') { if (conversationId) setTicketFor(a); }
              else setConfirming(i);
            }}>
            <Icon name={a.kind === 'open' ? 'external' : a.kind === 'retry_step' ? 'retry' : a.kind === 'resume_run' ? 'play' : a.kind === 'pay_invoice' ? 'card' : 'message'} className="h-3.5 w-3.5" />
            {a.label}
          </Button>
        ))}
      </div>
      {confirming !== null && visible[confirming] && (
        <div role="group" aria-label="Confirm action" className="flex flex-wrap items-center gap-2 rounded-ctl border border-line-2 bg-surface-2 px-3 py-2 text-sm">
          <span className="grow">{visible[confirming]!.kind === 'pay_invoice' ? 'Open the secure payment page now?' : `${visible[confirming]!.label} now?`}</span>
          <Button className="h-8 px-3 text-sm" data-testid="assistant-confirm" disabled={busy} onClick={() => void run(visible[confirming]!)}>{busy ? 'Working…' : 'Confirm'}</Button>
          <Button variant="ghost" className="h-8 px-3 text-sm" disabled={busy} onClick={() => setConfirming(null)}>Cancel</Button>
        </div>
      )}
      {ticketFor && conversationId && <TicketForm subject={ticketFor.subject} conversationId={conversationId} onDone={(t) => { setTicketFor(null); setResult({ ok: true, text: `Sent as request #${t.number}. The CreatorFlow team will reply under "Your requests".` }); onTicket(t); }} onCancel={() => setTicketFor(null)} />}
      {result && <p role="status" className={cx('text-sm', result.ok ? 'text-ok' : 'text-bad')}>{result.text}</p>}
    </div>
  );
}

function TicketForm({ subject: initial, conversationId, onDone, onCancel }: { subject: string; conversationId: string; onDone: (t: SupportTicketView) => void; onCancel: () => void }) {
  const create = useCreateTicket();
  const [subject, setSubject] = useState(initial);
  const [note, setNote] = useState('');
  return (
    <form className="space-y-2 rounded-ctl border border-line-2 bg-surface-2 p-3 text-sm" onSubmit={(e) => { e.preventDefault(); create.mutate({ conversationId, subject: subject.trim(), note: note.trim() || undefined }, { onSuccess: onDone }); }}>
      <label className="block">
        <span className="mb-1 block font-medium">Subject</span>
        <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={140} required minLength={3}
          className="h-8 w-full rounded-ctl border border-line-2 bg-surface px-2.5 text-sm text-fg focus:border-accent focus:outline-none" />
      </label>
      <label className="block">
        <span className="mb-1 block font-medium">Anything to add? <span className="font-normal text-fg-3">(optional)</span></span>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} placeholder="What you expected, what happened, when it started" />
      </label>
      <p className="text-fg-3">The team sees this conversation, your workspace name and your email.</p>
      {create.error && <p role="alert" className="text-bad">{(create.error as Error).message}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" className="h-8 px-3 text-sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" className="h-8 px-3 text-sm" data-testid="assistant-send-ticket" disabled={create.isPending || subject.trim().length < 3}>{create.isPending ? 'Sending…' : 'Send to support'}</Button>
      </div>
    </form>
  );
}

function Requests() {
  const tickets = useMyTickets(true);
  const [openId, setOpenId] = useState<string | null>(null);
  if (tickets.isLoading) return <div className="p-5"><Spinner label="Loading your requests" /></div>;
  const rows = tickets.data ?? [];
  if (!rows.length) return <p className="p-5 text-sm text-fg-2">No support requests yet. If I can't solve something, I'll offer to send it to the CreatorFlow team.</p>;
  return (
    <ul className="divide-y divide-line" data-testid="assistant-requests">
      {rows.map((t) => (
        <li key={t.id} className="text-sm">
          <button type="button" aria-expanded={openId === t.id} onClick={() => setOpenId(openId === t.id ? null : t.id)} className="w-full space-y-1 px-5 py-3.5 text-left hover:bg-surface-2">
            <span className="flex items-center gap-2">
              <span className="font-mono text-fg-3">#{t.number}</span>
              <span className="min-w-0 grow truncate font-medium">{t.subject}</span>
              {!!t.unread && <Badge tone="accent">{t.unread} new</Badge>}
              <Badge tone={t.status === 'resolved' ? 'ok' : 'info'}>{t.status === 'resolved' ? 'Resolved' : 'Open'}</Badge>
            </span>
            <span className="block text-fg-3">Sent {new Date(t.createdAt).toLocaleString()}{t.replies ? ` · ${t.replies} message${t.replies === 1 ? '' : 's'}` : ''}</span>
          </button>
          {openId === t.id && <TicketThread id={t.id} legacyNote={t.adminNote} />}
        </li>
      ))}
    </ul>
  );
}

/** docs/35 G32: the conversation with the CreatorFlow team about one request. */
function TicketThread({ id, legacyNote }: { id: string; legacyNote: string | null }) {
  const t = useTicket(id);
  const reply = useTicketReply(id);
  const [draft, setDraft] = useState('');
  if (t.isLoading || !t.data) return <div className="px-5 pb-4"><Spinner label="Loading the conversation" /></div>;
  const thread = t.data.thread ?? [];
  return (
    <div className="space-y-2 px-5 pb-4" data-testid="ticket-thread">
      {legacyNote && !thread.length && <p className="rounded-ctl bg-surface-2 px-3 py-2"><b className="font-medium">CreatorFlow team:</b> {legacyNote}</p>}
      {thread.map((m) => (
        <div key={m.id} className={cx('rounded-ctl px-3 py-2', m.author === 'staff' ? 'mr-6 border border-line' : 'ml-6 bg-surface-2')}>
          <span className="mb-0.5 block text-xs text-fg-3">{m.author === 'staff' ? 'CreatorFlow team' : 'You'} · {new Date(m.at).toLocaleString()}</span>
          <span className="whitespace-pre-wrap">{m.body}</span>
        </div>
      ))}
      <form className="flex items-end gap-2 pt-1" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) reply.mutate(draft.trim(), { onSuccess: () => setDraft('') }); }}>
        <label htmlFor={`ticket-reply-${id}`} className="sr-only">Reply to the CreatorFlow team</label>
        <textarea id={`ticket-reply-${id}`} value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} maxLength={4000} data-testid="ticket-reply"
          placeholder={t.data.status === 'resolved' ? 'Still a problem? Reply to open it again' : 'Reply to the CreatorFlow team'}
          className="min-h-9 w-full resize-none rounded-ctl border border-line-2 bg-surface px-3 py-2 text-sm text-fg placeholder:text-fg-3 focus:border-accent focus:outline-none" />
        <Button type="submit" disabled={!draft.trim() || reply.isPending} className="shrink-0">{reply.isPending ? 'Sending…' : 'Send'}</Button>
      </form>
      {reply.error && <p role="alert" className="text-sm text-bad">{(reply.error as Error).message}</p>}
    </div>
  );
}

/** docs/35 G32: earlier conversations, so a new tab or device can pick one up again. */
function History({ onPick }: { onPick: (id: string) => void }) {
  const list = useConversations(true);
  if (list.isLoading) return <div className="p-5"><Spinner label="Loading your conversations" /></div>;
  const rows = list.data ?? [];
  if (!rows.length) return <p className="p-5 text-sm text-fg-2">No conversations yet.</p>;
  return (
    <ul className="divide-y divide-line" data-testid="assistant-history">
      {rows.map((c) => (
        <li key={c.id}>
          <button type="button" onClick={() => onPick(c.id)} className="w-full px-5 py-3 text-left text-sm hover:bg-surface-2">
            <span className="block truncate font-medium">{c.title}</span>
            <span className="block text-xs text-fg-3">{new Date(c.updatedAt).toLocaleString()}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ───────────────────────── panel ─────────────────────────

export function AssistantPanel() {
  const me = useMe();
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'chat' | 'requests' | 'history'>('chat');
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AssistantMessageView[]>([]);
  const [context, setContext] = useState<AssistantContext | undefined>(undefined);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  const ask = useAsk();
  // Always on (one light call): the launcher shows a dot when the team has replied (docs/35 G32).
  const status = useAssistantStatus(!!me.data?.workspace);
  const unread = status.data?.unreadReplies ?? 0;
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const role = me.data?.role ?? null;
  const firstName = me.data?.name?.split(/\s+/)[0];

  const send = useCallback((text: string, ctx?: AssistantContext, conv?: string | null) => {
    const message = text.trim();
    if (!message || ask.isPending) return;
    setError(null);
    const optimistic: AssistantMessageView = { id: `local-${Date.now()}`, role: 'user', text: message, actions: [], engine: null, at: new Date().toISOString() };
    setMessages((m) => [...m, optimistic]);
    setDraft('');
    const convId = conv === undefined ? conversationId : conv;
    ask.mutate(
      { message, ...(convId ? { conversationId: convId } : {}), ...(ctx ? { context: ctx } : { context: { kind: 'general', page: pathname || '/' } }) },
      {
        onSuccess: (r) => { setConversationId(r.conversationId); writeConv(r.conversationId); setMessages((m) => [...m, r.message]); setRemaining(r.remainingToday); },
        onError: (e) => {
          setMessages((m) => m.filter((x) => x.id !== optimistic.id));
          setDraft(message);
          setError(e instanceof ApiError && e.code === 'RATE_LIMITED' ? e.message : e instanceof ApiError && e.status === 404 ? 'That conversation is no longer available. Start a new chat.' : (e as Error).message);
          if (e instanceof ApiError && e.status === 404) { setConversationId(null); writeConv(null); }
        },
      },
    );
  }, [ask, conversationId, pathname]);

  // Opened by the floating button or an "Ask why" link.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<OpenAssistant>).detail ?? {};
      opener.current = document.activeElement as HTMLElement | null;
      setOpen(true);
      setView('chat');
      if (d.context && d.context.kind !== 'general') {
        // A new problem starts a new conversation about it.
        setConversationId(null); writeConv(null); setMessages([]); setContext(d.context);
        if (d.question) send(d.question, { ...d.context, page: d.context.page ?? (pathname || '/') }, null);
      } else if (d.question) {
        send(d.question);
      }
    };
    window.addEventListener('cf:assistant', on);
    return () => window.removeEventListener('cf:assistant', on);
  }, [send, pathname]);

  // Restore this tab's conversation the first time the panel opens.
  useEffect(() => {
    if (!open || conversationId || messages.length) return;
    const saved = readConv();
    if (!saved) return;
    fetchConversation(saved).then((c) => { setConversationId(c.id); setMessages(c.messages); setContext(c.context ?? undefined); }).catch(() => writeConv(null));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (open && view === 'chat') input.current?.focus(); }, [open, view]);
  // On wide screens the page reflows beside the panel instead of hiding under it.
  useEffect(() => {
    if (!open) return;
    const wide = window.matchMedia('(min-width: 1280px)');
    const apply = () => { document.body.style.paddingRight = wide.matches ? '420px' : ''; };
    apply();
    wide.addEventListener('change', apply);
    return () => { wide.removeEventListener('change', apply); document.body.style.paddingRight = ''; };
  }, [open]);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [messages, ask.isPending]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => setOpen(false);
  // Give focus back to whatever opened the panel once it is gone (the button is hidden, not unmounted, while open).
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) { wasOpen.current = true; return; }
    if (wasOpen.current) { wasOpen.current = false; opener.current?.focus?.(); }
  }, [open]);
  const navigate = (href: string) => { router.push(href); if (window.matchMedia('(max-width: 639px)').matches) setOpen(false); };
  const pick = (id: string) => {
    setError(null);
    fetchConversation(id).then((c) => { setConversationId(c.id); writeConv(c.id); setMessages(c.messages); setContext(c.context ?? undefined); setView('chat'); })
      .catch((e: Error) => setError(e.message));
  };
  const newChat = () => { setConversationId(null); writeConv(null); setMessages([]); setContext(undefined); setError(null); setView('chat'); input.current?.focus(); };

  if (!me.data?.workspace) return null;

  return (
    <>
      <button type="button" data-testid="assistant-open" onClick={() => openAssistant()} aria-label="Ask CreatorFlow" hidden={open}
        className={cx('fixed bottom-4 right-4 z-40 h-11 items-center gap-2 rounded-full bg-ink px-4 text-base font-medium text-ink-fg hover:opacity-90', open ? 'hidden' : 'inline-flex')}>
        <Icon name="spark" className="h-4 w-4" /><span className="hidden sm:inline">Ask CreatorFlow</span>
        {unread > 0 && <span className="ml-1 grid h-5 min-w-5 place-items-center rounded-full bg-accent px-1 text-xs text-white" data-testid="assistant-unread" aria-label={`${unread} new support repl${unread === 1 ? 'y' : 'ies'}`}>{unread}</span>}
      </button>
      {open && (
        <section role="dialog" aria-modal="false" aria-labelledby="assistant-title" data-testid="assistant-panel"
          className="fixed inset-0 z-50 flex flex-col border-line bg-surface sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[420px] sm:border-l">
          <header className="flex items-center gap-2 border-b border-line px-4 py-3">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent-soft text-accent"><Icon name="spark" className="h-4 w-4" /></span>
            <div className="min-w-0 grow">
              <h2 id="assistant-title" className="font-semibold tracking-tight">Ask CreatorFlow</h2>
              <p className="truncate text-xs text-fg-3">{status.data ? (status.data.engine === 'claude' ? 'AI assistant · checks your workspace' : 'Built-in troubleshooter · checks your workspace') : 'Checks your workspace'}</p>
            </div>
            <button type="button" onClick={() => setView(view === 'history' ? 'chat' : 'history')} aria-pressed={view === 'history'} data-testid="assistant-history-toggle"
              className={cx('rounded-ctl p-2 text-fg-2 hover:bg-surface-2 hover:text-fg', view === 'history' && 'bg-surface-2 text-fg')} aria-label="Earlier conversations" title="Earlier conversations">
              <Icon name="history" className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => setView(view === 'requests' ? 'chat' : 'requests')} aria-pressed={view === 'requests'} data-testid="assistant-requests-toggle"
              className={cx('relative rounded-ctl p-2 text-fg-2 hover:bg-surface-2 hover:text-fg', view === 'requests' && 'bg-surface-2 text-fg')} aria-label={unread ? `Your support requests, ${unread} new repl${unread === 1 ? 'y' : 'ies'}` : 'Your support requests'} title="Your requests">
              <Icon name="message" className="h-4 w-4" />
              {(unread > 0 || !!status.data?.openTickets) && <span className={cx('absolute right-1 top-1 h-2 w-2 rounded-full', unread > 0 ? 'bg-bad' : 'bg-accent')} aria-hidden="true" />}
            </button>
            <button type="button" onClick={newChat} className="rounded-ctl p-2 text-fg-2 hover:bg-surface-2 hover:text-fg" aria-label="New chat" title="New chat"><Icon name="plus" className="h-4 w-4" /></button>
            <button type="button" onClick={close} className="rounded-ctl p-2 text-fg-2 hover:bg-surface-2 hover:text-fg" aria-label="Close assistant"><Icon name="x" className="h-4 w-4" /></button>
          </header>

          {view === 'requests' ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <h3 className="px-5 pt-4 text-sm font-semibold">Your requests</h3>
              <Requests />
            </div>
          ) : view === 'history' ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <h3 className="px-5 pt-4 text-sm font-semibold">Earlier conversations</h3>
              {error && <p role="alert" className="px-5 pt-2 text-sm text-bad">{error}</p>}
              <History onPick={pick} />
            </div>
          ) : (
            <>
              <div ref={list} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4" aria-live="polite">
                {context && context.kind !== 'general' && (
                  <p className="inline-flex items-center gap-1.5 rounded-full border border-line-2 px-2.5 py-1 text-xs text-fg-2"><Icon name="link" className="h-3 w-3" />About {CONTEXT_LABEL[context.kind]}</p>
                )}
                {!messages.length && !ask.isPending && (
                  <div className="space-y-3">
                    <p className="text-base">Hi{firstName ? ` ${firstName}` : ''}. I can check what's wrong in your workspace, explain errors in plain words, show you how to do things, and pass a problem to the CreatorFlow team.</p>
                    <div className="flex flex-wrap gap-2">
                      {ASSISTANT_SUGGESTIONS.map((q) => (
                        <button key={q} type="button" onClick={() => send(q)} className="rounded-full border border-line-2 px-3 py-1.5 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">{q}</button>
                      ))}
                    </div>
                  </div>
                )}
                {messages.map((m) => m.role === 'user' ? (
                  <div key={m.id} className="ml-10 rounded-card bg-surface-2 px-3.5 py-2.5 text-base" data-testid="assistant-user-msg">{m.text}</div>
                ) : (
                  <div key={m.id} className="text-base" data-testid="assistant-answer">
                    <Markdown text={m.text} onNavigate={() => { if (window.matchMedia('(max-width: 639px)').matches) setOpen(false); }} />
                    <ActionButtons actions={m.actions} role={role} conversationId={conversationId} onNavigate={navigate} onTicket={() => void status.refetch()} />
                  </div>
                ))}
                {ask.isPending && <p className="flex items-center gap-2 text-sm text-fg-2" role="status"><Spinner label="" className="h-4 w-4" />Checking your workspace…</p>}
              </div>
              <form className="border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); send(draft); }}>
                {error && <p role="alert" className="mb-2 text-sm text-bad">{error}</p>}
                <div className="flex items-end gap-2">
                  <label htmlFor="assistant-input" className="sr-only">Ask a question</label>
                  <textarea id="assistant-input" ref={input} value={draft} onChange={(e) => setDraft(e.target.value)} rows={1} maxLength={2000}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(draft); } }}
                    placeholder="Ask about a problem or how to do something"
                    className="max-h-32 min-h-9 w-full resize-none rounded-ctl border border-line-2 bg-surface px-3 py-2 text-base text-fg placeholder:text-fg-3 focus:border-accent focus:outline-none" />
                  <Button type="submit" aria-label="Send" disabled={!draft.trim() || ask.isPending} className="shrink-0 px-3"><Icon name="up" className="h-4 w-4" /></Button>
                </div>
                <p className="mt-1.5 text-xs text-fg-3">
                  {remaining !== null && remaining <= 5 ? `${remaining} question${remaining === 1 ? '' : 's'} left today for this workspace. ` : ''}
                  Actions only run when you press Confirm.
                </p>
              </form>
            </>
          )}
        </section>
      )}
    </>
  );
}
