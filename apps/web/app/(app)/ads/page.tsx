'use client';
// docs/38 §3.3 Product to ad: paste a product page, pick the client; the page is read on a worker (facts, claims, real
// photos) and the brief opens. Below: this workspace's recent briefs.
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import type { BriefSummary } from '@cf/shared';
import { Icon } from '../../../components/icons';
import { cx, fmtAgo } from '../../../components/list-kit';
import { Badge, Button, Card, Field, Input, PageHeader, Select, Skeleton } from '../../../components/ui';
import { errorText, useBriefs, useCreateBrief } from '../../../lib/ads';
import { api, atLeast, type Client, type Page } from '../../../lib/api';
import { useMe } from '../../../lib/session';

const STATUS: Record<BriefSummary['status'], { label: string; tone: 'neutral' | 'info' | 'ok' | 'bad' }> = {
  queued: { label: 'Queued', tone: 'neutral' }, reading: { label: 'Reading page', tone: 'info' }, ready: { label: 'Ready', tone: 'ok' }, failed: { label: 'Could not read', tone: 'bad' },
};

export default function ProductAdsPage() {
  return <Suspense fallback={null}><ProductAds /></Suspense>;
}

function ProductAds() {
  const router = useRouter();
  const params = useSearchParams();
  const me = useMe();
  const canEdit = atLeast(me.data?.role, 'editor');
  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  const active = (clients.data?.items ?? []).filter((c) => !c.archivedAt);
  const [clientId, setClientId] = useState(params.get('clientId') ?? '');
  const [url, setUrl] = useState('');
  const create = useCreateBrief();
  const briefs = useBriefs();

  useEffect(() => { if (!clientId && active.length === 1) setClientId(active[0]!.id); }, [active, clientId]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientId || !url.trim()) return;
    create.mutate({ url: url.trim(), clientId }, { onSuccess: (b) => router.push(`/ads/${b.id}`) });
  };
  const urlError = errorText(create.error, 'url');

  return (
    <div className="mx-auto max-w-[1360px]">
      <PageHeader title="Product to ad" subtitle="A product page in, ad variants out, each with a different hook. Uses the client's brand kit and the real product photos." />
      <div className="flex flex-wrap items-start gap-6">
        <aside className="flex min-w-0 flex-[1_1_340px] flex-col gap-4">
          <Card className="p-5">
            <form onSubmit={submit} className="flex flex-col gap-3.5" aria-label="Read a product page">
              <Field label="Client">
                <Select value={clientId} onChange={(e) => setClientId(e.target.value)} required disabled={!canEdit}>
                  <option value="">Choose a client…</option>
                  {active.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
              <Field label="Product page" error={urlError ?? undefined} hint={urlError ? undefined : 'The address of one product, e.g. shop.example.com/cold-brew-1l'}>
                <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://shop.example.com/product" inputMode="url" autoComplete="url" required disabled={!canEdit} className="h-11" />
              </Field>
              {create.error && !urlError ? <p role="alert" className="text-sm text-bad">{errorText(create.error)}</p> : null}
              <Button type="submit" disabled={!canEdit || !clientId || !url.trim() || create.isPending} className="h-11">
                <Icon name="search" />{create.isPending ? 'Starting…' : 'Read page'}
              </Button>
              {!canEdit && <p className="text-sm text-fg-3">Editors and above can read product pages.</p>}
              {clients.data && !active.length && <p className="text-sm text-fg-2">Add a client first. <Link href="/clients" className="text-accent hover:underline">Clients →</Link></p>}
            </form>
          </Card>
          <Card className="p-5">
            <h2 className="text-sm font-semibold">How it works</h2>
            <ol className="mt-3 flex flex-col gap-3 text-sm text-fg-2">
              {[
                ['search', 'We read the page: name, price, brand, photos and the claims it makes (JSON-LD or Open Graph).'],
                ['pen', 'You check the claims, pick angles and a length. Each variant gets its own hook.'],
                ['video', 'Keep the ones you like and make them: each becomes a video whose scenes use the real product photos, ready for client review.'],
              ].map(([icon, text], i) => (
                <li key={i} className="flex gap-3">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent-soft text-accent"><Icon name={icon as 'search'} className="h-3.5 w-3.5" /></span>
                  <span>{text}</span>
                </li>
              ))}
            </ol>
            <p className="mt-3 text-xs leading-relaxed text-fg-3">No made-up reviews: customer stories use reviews you paste, or are labelled as a dramatisation. The AI label goes on every post.</p>
          </Card>
        </aside>

        <section aria-label="Recent product briefs" className="flex min-w-0 flex-[999_1_560px] flex-col gap-3.5">
          <h2 className="text-md font-semibold">Recent products</h2>
          {briefs.isLoading ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(270px,100%),1fr))] gap-3.5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28" />)}</div>
          ) : !briefs.data?.length ? (
            <Card className="flex flex-col items-center gap-2 px-6 py-14 text-center">
              <span className="grid h-11 w-11 place-items-center rounded-full bg-accent-soft text-accent"><Icon name="layers" className="h-5 w-5" /></span>
              <p className="text-md font-medium">No products yet</p>
              <p className="max-w-sm text-base text-fg-2">Paste a product page on the left. In a few seconds you get the product card, its claims and photos, ready for ad variants.</p>
            </Card>
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(270px,100%),1fr))] gap-3.5">
              {briefs.data.map((b) => (
                <li key={b.id}>
                  <Link href={`/ads/${b.id}`} className="flex min-w-0 gap-3 rounded-card border border-line bg-surface p-3.5 transition-colors hover:border-line-2 hover:bg-surface-2">
                    <span className="relative h-[72px] w-[72px] shrink-0 overflow-hidden rounded-[10px] bg-surface-2">
                      {b.imageUrl
                        // eslint-disable-next-line @next/next/no-img-element
                        ? <img src={b.imageUrl} alt="" className="absolute inset-0 h-full w-full object-cover" loading="lazy" />
                        : <span className="absolute inset-0 grid place-items-center text-fg-3"><Icon name="image" className="h-5 w-5" /></span>}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <strong className="truncate text-base font-semibold">{b.title ?? new URL(b.url).hostname}</strong>
                      <span className="truncate text-sm text-fg-3">{b.clientName} · {fmtAgo(b.createdAt)}</span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={STATUS[b.status].tone}>{STATUS[b.status].label}</Badge>
                        {b.variants > 0 && <span className={cx('text-xs text-fg-2')}>{b.variants} variants · {b.kept} kept{b.made ? ` · ${b.made} made` : ''}</span>}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
