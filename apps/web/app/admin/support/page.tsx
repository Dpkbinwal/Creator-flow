'use client';
// Admin Panel → Support (Phase F5): requests users sent from "Ask CreatorFlow", with the conversation that led to them.
// The note written here is what the user sees under "Your requests" in their assistant panel.
import { useEffect, useState } from 'react';
import type { SupportTicketView } from '@cf/shared';
import { Markdown } from '../../../components/assistant';
import { Segmented } from '../../../components/list-kit';
import { Badge, Button, Card, Empty, ErrorBanner, PageHeader, Skeleton, Textarea } from '../../../components/ui';
import { usePlatform, usePlatformAction } from '../../../lib/platform';

type Show = 'open' | 'resolved' | 'all';
const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const when = (iso: string) => new Date(iso).toLocaleString();

function Detail({ id }: { id: string }) {
  const t = usePlatform<SupportTicketView>(`/support-tickets/${id}`);
  const update = usePlatformAction<{ status: 'open' | 'resolved'; adminNote?: string }>('PATCH', `/platform/support-tickets/${id}`);
  // docs/35 G32: replies go into the thread; the user gets an email and an unread badge in the assistant.
  const reply = usePlatformAction<{ body: string; resolve?: boolean }>('POST', `/platform/support-tickets/${id}/replies`);
  const [note, setNote] = useState('');
  useEffect(() => { setNote(''); }, [t.data?.id]);
  if (t.isLoading || !t.data) return <Card className="space-y-2 p-5"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-24 w-full" /></Card>;
  const d = t.data;
  return (
    <Card className="space-y-4 p-5" data-testid="ticket-detail">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm text-fg-3">#{d.number}</span>
          <h2 className="min-w-0 grow font-semibold tracking-tight">{d.subject}</h2>
          <Badge tone={d.status === 'resolved' ? 'ok' : 'info'}>{d.status === 'resolved' ? 'Resolved' : 'Open'}</Badge>
        </div>
        <p className="mt-1 text-sm text-fg-2">{d.user?.name ?? d.user?.email} · {d.user?.email} · workspace <b className="font-medium text-fg">{d.workspace?.name}</b> · {when(d.createdAt)}</p>
      </div>
      <pre className="whitespace-pre-wrap rounded-ctl bg-surface-2 px-3 py-2.5 font-sans text-sm">{d.summary}</pre>
      <div>
        <h3 className="mb-2 text-sm font-semibold">Conversation</h3>
        <ol className="max-h-[420px] space-y-2 overflow-y-auto rounded-ctl border border-line p-3 text-sm">
          {(d.transcript ?? []).map((m, i) => (
            <li key={i} className={cx('rounded-ctl px-3 py-2', m.role === 'user' ? 'ml-8 bg-surface-2' : 'mr-8 border border-line')}>
              <span className="mb-0.5 block text-xs text-fg-3">{m.role === 'user' ? 'User' : 'Assistant'} · {when(m.at)}</span>
              {m.role === 'user' ? <span className="whitespace-pre-wrap">{m.text}</span> : <Markdown text={m.text} links={false} />}
            </li>
          ))}
          {!d.transcript?.length && <li className="text-fg-3">The conversation was deleted.</li>}
        </ol>
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold">Replies</h3>
        <ol className="space-y-2 text-sm" data-testid="ticket-thread">
          {d.adminNote && !(d.thread ?? []).length && <li className="mr-8 rounded-ctl border border-line px-3 py-2"><span className="mb-0.5 block text-xs text-fg-3">Note (before threads)</span>{d.adminNote}</li>}
          {(d.thread ?? []).map((m) => (
            <li key={m.id} className={cx('rounded-ctl px-3 py-2', m.author === 'user' ? 'ml-8 bg-surface-2' : 'mr-8 border border-line')}>
              <span className="mb-0.5 block text-xs text-fg-3">{m.author === 'user' ? (m.authorName ?? 'User') : 'CreatorFlow team'} · {when(m.at)}</span>
              <span className="whitespace-pre-wrap">{m.body}</span>
            </li>
          ))}
          {!d.adminNote && !(d.thread ?? []).length && <li className="text-fg-3">No replies yet.</li>}
        </ol>
      </div>
      <label className="block">
        <span className="mb-1 block text-sm font-medium">Reply to the user</span>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={4000} placeholder="They get an email, and see it under “Your requests” in the assistant." data-testid="ticket-reply" />
      </label>
      <ErrorBanner error={update.error ?? reply.error} />
      <div className="flex flex-wrap justify-end gap-2">
        {d.status === 'resolved' && <Button variant="ghost" disabled={update.isPending} onClick={() => update.mutate({ status: 'open' })}>Reopen</Button>}
        <Button variant="secondary" disabled={reply.isPending || !note.trim()} onClick={() => reply.mutate({ body: note.trim() }, { onSuccess: () => setNote('') })}>Send reply</Button>
        {d.status === 'open' && (note.trim()
          ? <Button data-testid="ticket-resolve" disabled={reply.isPending} onClick={() => reply.mutate({ body: note.trim(), resolve: true }, { onSuccess: () => setNote('') })}>Send and resolve</Button>
          : <Button data-testid="ticket-resolve" disabled={update.isPending} onClick={() => update.mutate({ status: 'resolved' })}>{update.isPending ? 'Saving…' : 'Resolve'}</Button>)}
      </div>
    </Card>
  );
}

export default function SupportPage() {
  const [show, setShow] = useState<Show>('open');
  const [selected, setSelected] = useState<string | null>(null);
  const list = usePlatform<SupportTicketView[]>(`/support-tickets${show === 'all' ? '' : `?status=${show}`}`, { refetchInterval: 60_000 });
  const rows = list.data ?? [];
  useEffect(() => { if (!selected && rows[0]) setSelected(rows[0].id); }, [rows, selected]);
  return (
    <>
      <PageHeader title="Support" subtitle="Requests sent from “Ask CreatorFlow” when the assistant could not solve a problem." />
      <div className="mb-4"><Segmented label="Show" value={show} onChange={(v) => { setShow(v); setSelected(null); }} options={[{ id: 'open', label: 'Open' }, { id: 'resolved', label: 'Resolved' }, { id: 'all', label: 'All' }]} /></div>
      <ErrorBanner error={list.error} />
      {list.isLoading ? <Card className="space-y-2 p-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}</Card>
        : !rows.length && !selected ? <Empty title={show === 'open' ? 'No open requests' : 'No requests'} body="When a user sends a problem to support from the assistant, it appears here with the conversation." />
        : (
          // The selected request stays open even when it leaves the filtered list (e.g. resolving the last open one).
          <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <Card className="overflow-hidden p-0">
              {!rows.length && <p className="p-4 text-sm text-fg-2">{show === 'open' ? 'No open requests left.' : 'No requests.'}</p>}
              <ul className="divide-y divide-line" aria-label="Support requests">
                {rows.map((t) => (
                  <li key={t.id}>
                    <button type="button" onClick={() => setSelected(t.id)} aria-current={selected === t.id ? 'true' : undefined} data-testid="ticket-row"
                      className={cx('w-full px-4 py-3 text-left hover:bg-surface-2', selected === t.id && 'bg-surface-2')}>
                      <span className="flex items-center gap-2">
                        <span className="font-mono text-xs text-fg-3">#{t.number}</span>
                        <span className="min-w-0 grow truncate text-base font-medium">{t.subject}</span>
                        <Badge tone={t.status === 'resolved' ? 'ok' : 'info'}>{t.status === 'resolved' ? 'Resolved' : 'Open'}</Badge>
                      </span>
                      <span className="mt-0.5 block truncate text-sm text-fg-2">{t.workspace?.name} · {t.user?.email} · {when(t.createdAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
            {selected && <Detail id={selected} />}
          </div>
        )}
    </>
  );
}
