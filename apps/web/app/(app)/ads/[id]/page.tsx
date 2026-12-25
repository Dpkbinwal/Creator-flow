'use client';
// docs/38 §3.3 Product to ad, one product: the product card (real photo, price, brand kit, editable claims), angle and
// length choices, the variant grid (9:16 cover, angle, hook, style, Keep / Remake, the script per scene) and
// "Make N videos" into one of the client's projects.
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { AD_ANGLE_LABELS, AD_ANGLES, AD_LENGTHS, AD_SCENES, formatPrice, MAX_BRIEF_CLAIMS, type AdAngle, type AdLength, type BriefView, type MakeAdsResult } from '@cf/shared';
import { Chip, VariantCard, VariantSkeleton } from '../../../../components/ads';
import { confirmDialog } from '../../../../components/confirm';
import { Icon } from '../../../../components/icons';
import { cx } from '../../../../components/list-kit';
import { Badge, Button, Card, ErrorBanner, PageHeader, Select, Skeleton, Spinner, Textarea } from '../../../../components/ui';
import { errorText, useBrief, useBriefActions } from '../../../../lib/ads';
import { api, atLeast, type Page, type Project } from '../../../../lib/api';
import { useMe } from '../../../../lib/session';

const DEFAULT_ANGLES: AdAngle[] = ['problem', 'story', 'unboxing', 'compare'];

export default function ProductBriefPage() {
  const { id } = useParams<{ id: string }>();
  const brief = useBrief(id);
  const b = brief.data;
  if (brief.isLoading) return <div className="mx-auto max-w-[1360px]"><Skeleton className="mb-6 h-12 w-72" /><Skeleton className="h-96" /></div>;
  if (!b) return <div className="mx-auto max-w-[1360px]"><PageHeader title="Product to ad" crumbs={[{ label: 'Product ads', href: '/ads' }, { label: 'Not found' }]} /><ErrorBanner error={brief.error ?? new Error('This product brief does not exist.')} /></div>;
  return <Brief b={b} />;
}

function Brief({ b }: { b: BriefView }) {
  const router = useRouter();
  const me = useMe();
  const canEdit = atLeast(me.data?.role, 'editor');
  const act = useBriefActions(b.id);
  const projects = useQuery({ queryKey: ['projects', b.clientId], queryFn: async () => (await api<Page<Project>>(`/projects?limit=100&clientId=${b.clientId}`)).data });
  const usable = (projects.data?.items ?? []).filter((p) => p.status !== 'archived' && p.clientId === b.clientId);

  // Claims: a local draft, reset when the server's list changes and nothing is being edited.
  const [claims, setClaims] = useState<string[]>(b.claims);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (!dirty) setClaims(b.claims); }, [b.claims, dirty]);
  const editClaim = (k: number, v: string) => { setClaims((c) => c.map((x, i) => (i === k ? v : x))); setDirty(true); };
  const saveClaims = () => act.saveClaims.mutate(claims.map((c) => c.trim()).filter(Boolean), { onSuccess: () => setDirty(false) });

  const firstLen = (b.variants[0]?.lengthSec ?? 15) as AdLength;
  const [angles, setAngles] = useState<AdAngle[]>(DEFAULT_ANGLES);
  const [len, setLen] = useState<AdLength>(firstLen);
  const [review, setReview] = useState('');
  const [projectId, setProjectId] = useState('');
  const [made, setMade] = useState<MakeAdsResult['results'] | null>(null);
  useEffect(() => { if (!projectId && usable.length) setProjectId(usable[0]!.id); }, [usable, projectId]);

  const toggle = (a: AdAngle) => setAngles((xs) => (xs.includes(a) ? xs.filter((x) => x !== a) : AD_ANGLES.filter((x) => x === a || xs.includes(x))));
  const kept = b.variants.filter((v) => v.kept && !v.videoId);
  const madeCount = b.variants.filter((v) => v.videoId).length;
  const ready = b.status === 'ready';
  const reading = b.status === 'queued' || b.status === 'reading';
  const reviewTooShort = angles.includes('story') && review.trim().length > 0 && review.trim().length < 10;
  const expected = useMemo(() => angles.reduce((n, a) => n + (a === 'problem' ? 2 : 1), 0), [angles]);
  const price = formatPrice(b.price, b.currency);
  const photo = b.images[0];

  const write = () => act.write.mutate({ angles, lengthSec: len, ...(angles.includes('story') && review.trim() ? { reviewText: review.trim() } : {}) });
  const make = () => projectId && act.makeKept.mutate(projectId, { onSuccess: (r) => setMade(r.results) });
  const remove = async () => {
    if (!(await confirmDialog({ title: 'Delete this product?', body: 'Its variants go too. Videos already made and the photos in the media library stay.', confirmLabel: 'Delete', tone: 'danger' }))) return;
    act.remove.mutate(undefined, { onSuccess: () => router.push('/ads') });
  };

  return (
    <div className="mx-auto max-w-[1360px]">
      <PageHeader
        title={b.title ?? 'Product to ad'}
        crumbs={[{ label: 'Product ads', href: '/ads' }, { label: b.title ?? 'Reading page' }]}
        subtitle={<>For <Link href={`/clients/${b.clientId}`} className="text-accent hover:underline">{b.clientName}</Link> · <a href={b.finalUrl ?? b.url} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-full items-center gap-1 break-all text-fg-2 hover:text-fg">{(b.finalUrl ?? b.url).replace(/^https?:\/\//, '')}<Icon name="external" className="h-3 w-3 shrink-0" /></a></>}
        actions={canEdit ? <Button variant="ghost" onClick={remove} disabled={act.remove.isPending}><Icon name="trash" />Delete</Button> : undefined}
      />
      <div className="flex flex-wrap items-start gap-6">
        <aside className="flex min-w-0 flex-[1_1_340px] flex-col gap-4">
          {/* Product */}
          <Card className="flex flex-col gap-3.5 p-5" aria-busy={reading}>
            {reading && <div role="status" aria-live="polite"><Spinner label="Reading the product page" className="py-6" /></div>}
            {b.status === 'failed' && (
              <div className="flex flex-col gap-3">
                <ErrorBanner error={new Error(b.error ?? 'The page could not be read.')} />
                {canEdit && <Button variant="secondary" onClick={() => act.reread.mutate()} disabled={act.reread.isPending}><Icon name="retry" />Read again</Button>}
                <p className="text-sm text-fg-3">Check the address opens one product&apos;s page in a browser. Pages behind a login cannot be read.</p>
              </div>
            )}
            {ready && (
              <>
                <div className="flex gap-3">
                  <span className="relative h-[72px] w-[72px] shrink-0 overflow-hidden rounded-[12px] bg-surface-2">
                    {photo
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={photo.url} alt={`${b.title ?? 'Product'} photo`} className="absolute inset-0 h-full w-full object-cover" />
                      : <span className="absolute inset-0 grid place-items-center text-fg-3"><Icon name="image" className="h-5 w-5" /></span>}
                  </span>
                  <div className="flex min-w-0 flex-col gap-1">
                    <strong className="break-words text-md font-semibold leading-snug">{b.title}</strong>
                    <span className="text-sm text-fg-2">
                      {b.images.length} photo{b.images.length === 1 ? '' : 's'}{b.imagesFound > b.images.length ? ` of ${b.imagesFound}` : ''} · {price ? `price ${price}` : 'no price on the page'}{b.brand ? ` · ${b.brand}` : ''}
                    </span>
                    {b.brandKit
                      ? <span className="flex items-center gap-1.5 text-xs font-semibold text-ok">{b.brandKit.accent && <span aria-hidden className="h-2.5 w-2.5 rounded-full border border-line" style={{ background: b.brandKit.accent }} />}Brand kit: {b.clientName}{b.brandKit.tone ? ` · ${b.brandKit.tone}` : ''}</span>
                      : <Link href={`/clients/${b.clientId}`} className="text-xs font-semibold text-warn hover:underline">No brand kit yet: set tone and banned words →</Link>}
                  </div>
                </div>
                {b.images.length > 1 && (
                  <ul className="flex gap-2 overflow-x-auto pb-1" aria-label="Product photos">
                    {b.images.map((img, k) => (
                      <li key={img.assetId} className="relative h-16 w-12 shrink-0 overflow-hidden rounded-[6px] bg-surface-2">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={img.url} alt={`Photo ${k + 1}`} className="absolute inset-0 h-full w-full object-cover" loading="lazy" />
                      </li>
                    ))}
                  </ul>
                )}
                {b.brandKit && b.brandKit.bannedWords.length > 0 && (
                  <p className="text-xs text-fg-3">Never used in variants: {b.brandKit.bannedWords.join(', ')}</p>
                )}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold">Claims we found <span className="font-normal text-fg-3">(edit before use)</span></h2>
                    {b.claimsEdited && !dirty && <Badge tone="ok">Checked</Badge>}
                  </div>
                  {claims.length === 0 && <p className="text-sm text-fg-3">The page states no clear facts. Add the ones the ads may use.</p>}
                  <ul className="flex flex-col gap-1.5">
                    {claims.map((c, k) => (
                      <li key={k} className="flex items-center gap-1.5">
                        <label className="sr-only" htmlFor={`claim-${k}`}>Claim {k + 1}</label>
                        <input
                          id={`claim-${k}`} value={c} onChange={(e) => editClaim(k, e.target.value)} disabled={!canEdit} maxLength={200}
                          className="h-9 min-w-0 flex-1 rounded-ctl border border-line-2 bg-surface px-2.5 text-sm text-fg focus:border-accent focus:outline-none"
                        />
                        {canEdit && (
                          <button type="button" aria-label={`Remove claim ${k + 1}`} onClick={() => { setClaims((xs) => xs.filter((_, i) => i !== k)); setDirty(true); }} className="grid h-9 w-9 shrink-0 place-items-center rounded-ctl text-fg-3 hover:bg-surface-2 hover:text-bad">
                            <Icon name="x" className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                  {canEdit && (
                    <div className="flex flex-wrap items-center gap-2">
                      {claims.length < MAX_BRIEF_CLAIMS && <Button variant="ghost" onClick={() => { setClaims((xs) => [...xs, '']); setDirty(true); }}><Icon name="plus" />Add claim</Button>}
                      {dirty && <Button variant="secondary" onClick={saveClaims} disabled={act.saveClaims.isPending}>{act.saveClaims.isPending ? 'Saving…' : 'Save claims'}</Button>}
                      {dirty && <Button variant="ghost" onClick={() => { setClaims(b.claims); setDirty(false); }}>Undo</Button>}
                    </div>
                  )}
                  {act.saveClaims.error ? <p role="alert" className="text-sm text-bad">{errorText(act.saveClaims.error)}</p> : null}
                </div>
              </>
            )}
          </Card>

          {/* Angles + length */}
          <Card className="flex flex-col gap-3 p-5">
            <h2 id="angles-h" className="text-sm font-semibold">Angles</h2>
            <div className="flex flex-wrap gap-2" role="group" aria-labelledby="angles-h">
              {AD_ANGLES.map((a) => <Chip key={a} on={angles.includes(a)} onClick={() => toggle(a)}>{AD_ANGLE_LABELS[a]}</Chip>)}
            </div>
            {angles.includes('story') && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="review" className="text-sm font-medium text-fg-2">A real customer review <span className="font-normal text-fg-3">(optional)</span></label>
                <Textarea id="review" rows={3} value={review} onChange={(e) => setReview(e.target.value)} maxLength={1000} placeholder="Paste it word for word, e.g. from the product page or an email." aria-describedby="review-note" />
                <span id="review-note" className={cx('text-xs', reviewTooShort ? 'text-bad' : 'text-fg-3')}>{reviewTooShort ? 'Paste the whole review (at least 10 characters).' : review.trim() ? 'The customer story quotes this review.' : 'Without a review, the customer story is labelled a dramatisation.'}</span>
              </div>
            )}
            <h2 id="len-h" className="mt-1.5 text-sm font-semibold">Length</h2>
            <div className="flex flex-wrap gap-2" role="group" aria-labelledby="len-h">
              {AD_LENGTHS.map((l) => <Chip key={l} on={len === l} onClick={() => setLen(l)} label={`${l} seconds`}>{l} s</Chip>)}
            </div>
            <Button onClick={write} disabled={!canEdit || !ready || !angles.length || reviewTooShort || act.write.isPending || dirty} className="mt-1 h-11">
              <Icon name="spark" />{act.write.isPending ? 'Writing variants…' : `Write ${expected} variant${expected === 1 ? '' : 's'}`}
            </Button>
            {dirty && ready && <p className="text-xs text-warn">Save or undo your claim edits first: variants use the saved claims.</p>}
            {act.write.error ? <p role="alert" className="text-sm text-bad">{errorText(act.write.error)}</p> : null}
            <p className="text-xs leading-relaxed text-fg-3">
              {AD_SCENES[len]} scenes per variant; product scenes use the real photos. Variants you keep stay when you write a new set. No made-up reviews: customer stories use reviews you paste, or are labelled as a dramatisation. The AI label goes on every post.
            </p>
          </Card>
        </aside>

        {/* Variants */}
        <section aria-label="Variants" className="flex min-w-0 flex-[999_1_560px] flex-col gap-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-md font-semibold">{b.variants.length} variant{b.variants.length === 1 ? '' : 's'}{b.variants.length ? ` · ${b.variants[0]!.lengthSec} s` : ''}</h2>
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <span className="text-sm text-fg-2" aria-live="polite">{kept.length} kept{madeCount ? ` · ${madeCount} made` : ''}</span>
              {usable.length > 0 ? (
                <>
                  <label htmlFor="project" className="sr-only">Project for the videos</label>
                  <Select id="project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="h-11 w-auto max-w-[220px]">
                    {usable.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                  </Select>
                </>
              ) : projects.data ? (
                <Link href={`/projects?clientId=${b.clientId}`} className="text-sm text-accent hover:underline">Create a project for {b.clientName} →</Link>
              ) : null}
              <Button onClick={make} disabled={!canEdit || !kept.length || !projectId || act.makeKept.isPending} className="h-11">
                <Icon name="video" />{act.makeKept.isPending ? 'Making…' : `Make ${kept.length} video${kept.length === 1 ? '' : 's'}`}
              </Button>
            </div>
          </div>
          {act.makeKept.error ? <ErrorBanner error={new Error(errorText(act.makeKept.error) ?? '')} /> : null}
          {made && (
            <div role="status" className="flex flex-col gap-1.5 rounded-card border border-ok bg-ok-soft px-4 py-3 text-sm">
              <strong className="text-ok">{made.filter((m) => m.videoId).length} video{made.filter((m) => m.videoId).length === 1 ? '' : 's'} made. Each runs to client review.</strong>
              <ul className="flex flex-col gap-1">
                {made.map((m) => {
                  const v = b.variants.find((x) => x.id === m.variantId);
                  return (
                    <li key={m.variantId} className="flex flex-wrap gap-x-2 text-fg-2">
                      <span className="min-w-0 break-words">{v ? AD_ANGLE_LABELS[v.angle] : 'Variant'}:</span>
                      {m.videoId && <Link className="text-accent hover:underline" href={`/projects/${projectId}/videos/${m.videoId}`}>Open video</Link>}
                      {m.runId && <Link className="text-accent hover:underline" href={`/runs/${m.runId}`}>Watch the run</Link>}
                      {m.error && <span className="text-bad">{m.error}</span>}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-3.5">
            {act.write.isPending && Array.from({ length: expected }, (_, i) => <VariantSkeleton key={`s${i}`} />)}
            {b.variants.map((v) => (
              <VariantCard
                key={v.id} v={v} images={b.images} canEdit={canEdit} projectId={projectId || null}
                busy={act.remake.isPending && act.remake.variables === v.id}
                onKeep={(k) => act.keep.mutate({ variantId: v.id, kept: k })}
                onRemake={() => act.remake.mutate(v.id)}
              />
            ))}
          </div>
          {act.remake.error ? <p role="alert" className="text-sm text-bad">{errorText(act.remake.error)}</p> : null}
          {!b.variants.length && !act.write.isPending && (
            <Card className="flex flex-col items-center gap-2 px-6 py-14 text-center">
              <span className="grid h-11 w-11 place-items-center rounded-full bg-accent-soft text-accent"><Icon name="spark" className="h-5 w-5" /></span>
              <p className="text-md font-medium">{ready ? 'Pick angles and write variants' : reading ? 'Reading the page…' : 'The page could not be read'}</p>
              <p className="max-w-sm text-base text-fg-2">{ready ? 'Each angle gets its own hook and script. Keep the ones you like, then make them into videos.' : reading ? 'The product card fills in on its own in a few seconds.' : 'Fix the address or read it again on the left.'}</p>
            </Card>
          )}
        </section>
      </div>
    </div>
  );
}
