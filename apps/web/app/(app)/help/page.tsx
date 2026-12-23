'use client';
// Help centre (docs/35 G30): the how-to library the assistant answers from, as a page. Editors see only what they can
// do; admin-only articles show to admins and owners. The engineering guide (/guide) is for platform staff.
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useDeferredValue, useMemo, useState } from 'react';
import { Markdown } from '../../../components/assistant';
import { Icon } from '../../../components/icons';
import { Badge, Card, Empty, ErrorBanner, Input, PageHeader, Skeleton } from '../../../components/ui';
import { api } from '../../../lib/api';
import { openAssistant } from '../../../lib/assistant';
import { useIsStaff } from '../../../lib/session';

interface HelpItem { id: string; title: string; body: string; href: string; topic: string; adminOnly: boolean }
const ORDER = ['Making videos', 'Clients & approval', 'Publishing', 'AI & spend', 'Workspace & account', 'More'];

export default function HelpPage() {
  const isStaff = useIsStaff();
  const [q, setQ] = useState('');
  const term = useDeferredValue(q.trim());
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['help', term],
    queryFn: async () => (await api<{ items: HelpItem[] }>(`/assistant/help${term ? `?q=${encodeURIComponent(term)}` : ''}`)).data.items,
    staleTime: 5 * 60_000,
    placeholderData: (prev) => prev,
  });
  const groups = useMemo(() => {
    const by = new Map<string, HelpItem[]>();
    for (const a of list.data ?? []) by.set(a.topic, [...(by.get(a.topic) ?? []), a]);
    return ORDER.filter((t) => by.has(t)).map((t) => ({ topic: t, items: by.get(t)! }));
  }, [list.data]);

  return (
    <>
      <PageHeader title="Help" subtitle="Step-by-step answers for the things people do most in CreatorFlow." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-6">
          <div className="relative">
            <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-3" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search help: “schedule a post”, “invite”, “failed step”…" className="pl-9" aria-label="Search help" data-testid="help-search" maxLength={200} />
          </div>
          <ErrorBanner error={list.error} />
          {list.isLoading ? <Skeleton className="h-48 w-full" /> : !groups.length ? (
            <Empty title="No article matches" body="Try other words, or ask CreatorFlow: it can also look at your runs." />
          ) : groups.map((g) => (
            <section key={g.topic} aria-labelledby={`help-${g.topic}`}>
              <h2 id={`help-${g.topic}`} className="mb-2 text-sm font-semibold text-fg-2">{g.topic}</h2>
              <Card className="divide-y divide-line">
                {g.items.map((a) => {
                  const isOpen = open === a.id || (!!term && g.items.length === 1 && groups.length === 1);
                  return (
                    <article key={a.id} data-testid="help-article" data-id={a.id}>
                      <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : a.id)}
                        className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-surface-2">
                        <span className="min-w-0 flex-1 font-medium">{a.title}</span>
                        {a.adminOnly && <Badge tone="info">admins</Badge>}
                        <Icon name="chevron" className={`h-4 w-4 shrink-0 text-fg-3 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                      </button>
                      {isOpen && (
                        <div className="space-y-3 px-4 pb-4 text-sm text-fg-2 animate-fade-in">
                          <Markdown text={a.body} links={false} />
                          <Link href={a.href} className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline">Take me there<Icon name="chevron" className="h-3.5 w-3.5" /></Link>
                        </div>
                      )}
                    </article>
                  );
                })}
              </Card>
            </section>
          ))}
        </div>
        <aside className="space-y-4">
          <Card className="space-y-2 p-4">
            <h2 className="text-sm font-semibold">Still stuck?</h2>
            <p className="text-xs text-fg-2">Ask CreatorFlow. It reads your runs and errors, explains what happened, and can hand the question to support.</p>
            <button type="button" onClick={() => openAssistant({ question: q.trim() || undefined })} data-testid="help-ask"
              className="inline-flex h-9 items-center gap-2 rounded-ctl bg-ink px-3 text-sm font-medium text-ink-fg hover:opacity-90">
              <Icon name="spark" className="h-4 w-4" />Ask CreatorFlow
            </button>
          </Card>
          <Card className="space-y-1.5 p-4 text-sm">
            <h2 className="text-sm font-semibold">More</h2>
            <Link href="/settings#help" className="block text-accent hover:underline">System status and links</Link>
            <Link href="/privacy" className="block text-accent hover:underline">Privacy policy</Link>
            <Link href="/terms" className="block text-accent hover:underline">Terms</Link>
            {isStaff && <Link href="/guide" className="block text-accent hover:underline" data-testid="help-guide">Platform guide (staff)</Link>}
          </Card>
        </aside>
      </div>
    </>
  );
}
