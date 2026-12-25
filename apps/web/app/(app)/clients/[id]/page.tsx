'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { confirmDialog } from '../../../../components/confirm';
import { Dialog } from '../../../../components/dialog';
import { Icon } from '../../../../components/icons';
import { Avatar, cx, fmtAgo, StatTile, UnsavedBar } from '../../../../components/list-kit';
import { PlatformMark } from '../../../../components/publishing';
import { RunStatusBadge } from '../../../../components/run';
import { Badge, Breadcrumbs, Button, Card, ErrorBanner, Field, Input, MODE_LABEL, PLATFORM_LABEL, PlatformPicker, Select, Skeleton, Textarea } from '../../../../components/ui';
import { BrandLogoField } from '../../../../components/brand-logo';
import { ClientExportCard, ClientOffboardingCard } from '../../../../components/client-offboarding';
import { ClientResultsCard } from '../../../../components/client-results';
import { ClientReportBuilder } from '../../../../components/client-report-builder';
import { PlaybookCard } from '../../../../components/playbook-card';
import { IntelCard } from '../../../../components/intel-card';
import { SceneLibraryCard } from '../../../../components/scene-library';
import { api, ApiError, atLeast, type BrandKit, type Client, type Page, type Project, type RunStats, type RunSummary } from '../../../../lib/api';
import { useNicheLock } from '../../../../lib/niche-lock';
import { useMe } from '../../../../lib/session';
import { fmtUsd, useUnsavedGuard } from '../../../../lib/content';
import { BRAND_FONTS, CAPTION_STYLES, opportunityDefaults, SCRIPT_LANGUAGES, type CaptionStyle, type Platform } from '@cf/shared';
import { CaptionSample } from '../../../../components/caption-style-picker';

const HEX = /^#[0-9a-f]{6}$/i;
const LIVE = ['running', 'paused', 'waiting'];
type KitForm = { primary: string; accent: string; background: string; tone: string; bannedWords: string; defaultVoice: string; musicStyle: string; captionStyle: string; logoAssetId: string; introOutro: boolean; font: string };
type DetailsForm = { name: string; contactEmail: string; language: string; timezone: string; defaultPlatforms: string[] };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export default function ClientDetail() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const router = useRouter();
  const { data: me } = useMe();
  const isAdmin = atLeast(me?.role, 'admin');
  const client = useQuery({ queryKey: ['client', id], queryFn: () => api<Client>(`/clients/${id}`) });
  const kit = useQuery({
    queryKey: ['brand-kit', id],
    queryFn: async () => {
      try { return await api<BrandKit>(`/clients/${id}/brand-kit`); }
      catch (e) { if (e instanceof ApiError && e.status === 404) return null; throw e; }
    },
  });
  const projects = useQuery({ queryKey: ['projects', id], queryFn: async () => (await api<Page<Project>>(`/projects?limit=100&clientId=${id}`)).data });
  // docs/35 G24: this client's runs (filtered on the server) and its totals summed over every run.
  const runs = useQuery({ queryKey: ['runs', 'client', id], queryFn: async () => (await api<{ items: RunSummary[] }>(`/runs?clientId=${id}&limit=200`)).data.items });
  const stats = useQuery({ queryKey: ['runs', 'stats', 'client', id], queryFn: async () => (await api<RunStats>(`/runs/stats?clientId=${id}`)).data });

  const [form, setForm] = useState<DetailsForm>({ name: '', contactEmail: '', language: 'en', timezone: 'UTC', defaultPlatforms: [] });
  const [kitForm, setKitForm] = useState<KitForm>({ primary: '', accent: '', background: '', tone: '', bannedWords: '', defaultVoice: '', musicStyle: '', captionStyle: '', logoAssetId: '', introOutro: false, font: '' });
  const [newOpen, setNewOpen] = useState(false);
  // docs/35 G38: from an opportunity, length, platforms and a brief (angle, hooks, sources) are filled in and stay editable.
  const [np, setNp] = useState<{ title: string; videoMode: string; topic?: string; opportunityId?: string; targetSeconds?: number; platforms?: Platform[]; brief?: string }>({ title: '', videoMode: '' });

  const c0 = client.data?.data;
  const baseForm: DetailsForm | null = c0 ? { name: c0.name, contactEmail: c0.contactEmail ?? '', language: c0.language, timezone: c0.timezone, defaultPlatforms: c0.defaultPlatforms } : null;
  const k0 = kit.data?.data;
  const baseKit: KitForm = { primary: k0?.colors.primary ?? '', accent: k0?.colors.accent ?? '', background: k0?.colors.background ?? '', tone: k0?.tone ?? '', bannedWords: k0?.bannedWords.join(', ') ?? '', defaultVoice: k0?.defaultVoice ?? '', musicStyle: k0?.musicStyle ?? '', captionStyle: k0?.captionStyle ?? '', logoAssetId: k0?.logoAssetId ?? '', introOutro: k0?.introOutro ?? false, font: k0?.fonts.heading ?? '' };
  useEffect(() => { if (baseForm) setForm(baseForm); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [client.data]);
  useEffect(() => { if (kit.data !== undefined) setKitForm(baseKit); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [kit.data]);

  const detailsDirty = !!baseForm && !same(form, baseForm);
  const kitDirty = kit.data !== undefined && !same(kitForm, baseKit);
  useUnsavedGuard(detailsDirty || kitDirty);

  const save = useMutation({
    mutationFn: () => api<Client>(`/clients/${id}`, { method: 'PATCH', ifMatch: client.data?.etag, body: { ...form, contactEmail: form.contactEmail || null } }),
    onSuccess: (r) => { qc.setQueryData(['client', id], r); qc.invalidateQueries({ queryKey: ['clients'] }); },
  });
  const archive = useMutation({
    mutationFn: (archived: boolean) => api<Client>(`/clients/${id}`, { method: 'PATCH', ifMatch: client.data?.etag, body: { archived } }),
    onSuccess: (r) => { qc.setQueryData(['client', id], r); qc.invalidateQueries({ queryKey: ['clients'] }); },
  });
  const saveKit = useMutation({
    mutationFn: () => {
      const colors = Object.fromEntries(Object.entries({ primary: kitForm.primary, accent: kitForm.accent, background: kitForm.background }).filter(([, v]) => v));
      return api<BrandKit>(`/clients/${id}/brand-kit`, {
        method: 'PUT',
        ifMatch: kit.data?.etag,
        body: { colors, tone: kitForm.tone || null, bannedWords: kitForm.bannedWords.split(',').map((w) => w.trim()).filter(Boolean), defaultVoice: kitForm.defaultVoice || null, musicStyle: kitForm.musicStyle || null, captionStyle: (kitForm.captionStyle || null) as CaptionStyle | null, logoAssetId: kitForm.logoAssetId || null, introOutro: !!kitForm.logoAssetId && kitForm.introOutro,
          // FR-WS-02: the brand font is fonts.heading; any other font fields are kept as they were.
          fonts: Object.fromEntries(Object.entries({ ...(k0?.fonts ?? {}), heading: kitForm.font || undefined }).filter(([, v]) => v)) },
      });
    },
    onSuccess: (r) => qc.setQueryData(['brand-kit', id], r),
  });
  const createProject = useMutation({
    mutationFn: () => api<Project>('/projects', { method: 'POST', body: {
      clientId: id, title: np.title.trim(), ...(np.videoMode ? { videoMode: np.videoMode } : {}), ...(np.topic ? { topic: np.topic } : {}),
      // The server marks the opportunity used and remembers it, so research reads its sources first.
      ...(np.opportunityId ? { opportunityId: np.opportunityId } : {}), ...(np.targetSeconds ? { targetSeconds: np.targetSeconds } : {}),
      ...(np.platforms?.length ? { platforms: np.platforms } : {}), ...(np.brief?.trim() ? { brief: np.brief.trim() } : {}),
    } }),
    onSuccess: async (r) => {
      if (np.opportunityId) void qc.invalidateQueries({ queryKey: ['intel-ops', id] });
      qc.invalidateQueries({ queryKey: ['projects'] });
      router.push(`/projects/${r.data.id}`);
    },
  });

  const list = projects.data?.items ?? [];
  const ids = useMemo(() => new Set(list.map((p) => p.id)), [list]);
  const clientRuns = useMemo(() => (runs.data ?? []).filter((r) => ids.has(r.projectId)), [runs.data, ids]);
  const latest = useMemo(() => {
    const m = new Map<string, RunSummary>();
    for (const r of clientRuns) if (!m.has(r.projectId) || +new Date(r.startedAt) > +new Date(m.get(r.projectId)!.startedAt)) m.set(r.projectId, r);
    return m;
  }, [clientRuns]);

  if (client.isLoading) {
    return <div className="space-y-6"><Skeleton className="h-4 w-48" /><Skeleton className="h-[150px] rounded-card" /><div className="grid gap-3 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[76px] rounded-card" />)}</div><Skeleton className="h-[320px] rounded-card" /></div>;
  }
  if (client.error) return <ErrorBanner error={client.error} />;
  const c = client.data!.data;
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const kfe = saveKit.error instanceof ApiError ? saveKit.error.fieldErrors() : {};
  const npfe = createProject.error instanceof ApiError ? createProject.error.fieldErrors() : {};
  const liveRuns = stats.data?.live ?? clientRuns.filter((r) => LIVE.includes(r.status)).length;
  const done = stats.data?.completed ?? clientRuns.filter((r) => r.status === 'completed').length;
  const spend = stats.data?.spendUsd ?? clientRuns.reduce((t, r) => t + (r.costActual ?? 0), 0);
  const langLabel = SCRIPT_LANGUAGES.find((l) => l.id === c.language)?.label ?? c.language;

  const toggleArchive = async () => {
    if (!c.archivedAt && !(await confirmDialog({ title: `Archive ${c.name}?`, body: 'It is hidden from lists and can’t get new projects. Existing projects, videos and posts are kept. You can restore it any time.', confirmLabel: 'Archive client', tone: 'danger', icon: 'folder' }))) return;
    archive.mutate(!c.archivedAt);
  };
  const closeNew = () => { setNewOpen(false); createProject.reset(); };

  return (
    <>
      <Breadcrumbs items={[{ label: 'Clients', href: '/clients' }, { label: c.name }]} className="mb-4" />

      {/* Hero */}
      <Card className="relative mb-6 overflow-hidden">
        <div aria-hidden className="absolute inset-0 opacity-60" style={{ background: `radial-gradient(600px 160px at 0% 0%, ${HEX.test(kitForm.primary) ? kitForm.primary : 'var(--accent)'}33, transparent), radial-gradient(500px 160px at 100% 0%, ${HEX.test(kitForm.accent) ? kitForm.accent : 'var(--accent)'}22, transparent)` }} />
        <div className="relative flex flex-wrap items-center gap-5 p-6">
          <Avatar name={c.name} size="xl" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-[24px] font-semibold leading-[30px] tracking-[-0.025em]">{c.name}</h1>
              {c.archivedAt ? <Badge tone="warn">Archived</Badge> : <Badge tone="ok">Active</Badge>}
            </div>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-fg-2">
              <span className="inline-flex items-center gap-1.5"><Icon name="mail" className="h-3.5 w-3.5" />{c.contactEmail ?? 'No contact email'}</span>
              <span className="inline-flex items-center gap-1.5"><Icon name="message" className="h-3.5 w-3.5" />{langLabel}</span>
              <span className="inline-flex items-center gap-1.5"><Icon name="clock" className="h-3.5 w-3.5" />{c.timezone}</span>
              <span className="inline-flex items-center gap-1.5"><Icon name="calendar" className="h-3.5 w-3.5" />Client since {new Date(c.createdAt).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}</span>
            </p>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {c.defaultPlatforms.length ? c.defaultPlatforms.map((p) => (
                <span key={p} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/70 py-0.5 pl-0.5 pr-2 text-xs text-fg-2"><PlatformMark platform={p as never} size="xs" />{PLATFORM_LABEL[p]}</span>
              )) : <span className="text-xs text-fg-3">No default platforms</span>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href={`/social?clientId=${c.id}`}><Button variant="secondary"><Icon name="share" className="h-4 w-4" />Social accounts</Button></Link>
            <Button onClick={() => { setNp({ title: '', videoMode: '' }); setNewOpen(true); }} disabled={!!c.archivedAt}><Icon name="plus" className="h-4 w-4" />New project</Button>
          </div>
        </div>
      </Card>

      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile icon="folder" label="Projects" value={list.length} hint={`${list.filter((p) => p.status === 'active').length} active`} />
        <StatTile icon="flow" label="Runs in progress" value={liveRuns} hint={`${stats.data?.runs ?? clientRuns.length} runs in total`} tone="accent" />
        <StatTile icon="check" label="Completed runs" value={done} hint="Finished videos" tone="ok" />
        <StatTile icon="wallet" label="AI spend" value={fmtUsd(spend)} hint="All runs for this client" tone="warn" />
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0 space-y-6">
          {/* Projects */}
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
              <div><h2 className="font-semibold tracking-tight">Projects</h2><p className="text-sm text-fg-3">Newest activity first</p></div>
              {list.length > 0 && <Link href={`/projects?clientId=${c.id}`} className="text-sm text-fg-2 hover:text-fg">View all →</Link>}
            </div>
            {projects.isLoading ? <div className="space-y-2 p-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div> : list.length === 0 ? (
              <div className="px-5 py-10 text-center">
                <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-fg-3"><Icon name="folder" className="h-5 w-5" /></span>
                <p className="mt-3 font-medium">No projects yet</p>
                <p className="mt-1 text-sm text-fg-2">A project is one video for {c.name}.</p>
                {!c.archivedAt && <Button className="mt-4" onClick={() => setNewOpen(true)}><Icon name="plus" className="h-4 w-4" />New project</Button>}
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {[...list].sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt)).slice(0, 8).map((p) => {
                  const r = latest.get(p.id);
                  return (
                    <li key={p.id}>
                      <Link href={`/projects/${p.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 hover:bg-surface-2">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[9px] bg-surface-2 text-fg-2"><Icon name="video" className="h-4 w-4" /></span>
                        <span className="min-w-[160px] flex-1"><span className="block truncate font-medium">{p.title}</span><span className="block text-xs text-fg-3">{MODE_LABEL[p.videoMode]} · updated {fmtAgo(p.updatedAt)}</span></span>
                        {r ? <span className="flex items-center gap-2"><RunStatusBadge status={r.status} gateReason={r.gateReason} /><span className="font-mono text-xs text-fg-3">{r.progress.done}/{r.progress.total}</span></span> : <span className="text-xs text-fg-3">No runs</span>}
                        <Badge tone={p.status === 'active' ? 'ok' : p.status === 'archived' ? 'warn' : 'neutral'}><span className="capitalize">{p.status}</span></Badge>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <IntelCard clientId={c.id} onUse={(o) => { const d = opportunityDefaults(o); setNp({ title: o.title.slice(0, 120), videoMode: '', topic: d.topic, opportunityId: o.id, targetSeconds: d.targetSeconds, platforms: d.platforms ?? c.defaultPlatforms, brief: d.brief }); setNewOpen(true); }} />

          <PlaybookCard clientId={c.id} clientName={c.name} />

          {/* docs/38 §3.9: the client report builder (admins: report links, sections, branding, PDF, Send now). */}
          {isAdmin && <ClientReportBuilder clientId={c.id} clientName={c.name} hasEmail={!!c.contactEmail} />}

          <SceneLibraryCard clientId={c.id} clientName={c.name} readOnly={!!c.archivedAt} />

          {/* Brand kit */}
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
              <div><h2 className="font-semibold tracking-tight">Brand kit</h2><p className="text-sm text-fg-3">Used by scripts, Motion scenes, captions and quality checks.</p></div>
              {!kit.isLoading && !kit.data && <Badge tone="warn">Not set up</Badge>}
            </div>
            {kit.isLoading ? <div className="p-5"><Skeleton className="h-[260px]" /></div> : (
              <form className="grid gap-6 p-5 lg:grid-cols-[minmax(0,1fr)_200px]" onSubmit={(e) => { e.preventDefault(); saveKit.mutate(); }}>
                <div className="grid min-w-0 gap-4">
                  <div className="grid gap-3 sm:grid-cols-3">
                    {(['primary', 'accent', 'background'] as const).map((k) => (
                      <Field key={k} label={`${k[0]!.toUpperCase()}${k.slice(1)}`} error={kfe[`colors.${k}`]}>
                        <div className="flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface pl-1 pr-2 focus-within:border-accent">
                          <input type="color" aria-label={`${k} colour picker`} value={HEX.test(kitForm[k]) ? kitForm[k] : '#888888'} onChange={(e) => setKitForm({ ...kitForm, [k]: e.target.value })}
                            className="h-7 w-7 shrink-0 cursor-pointer rounded-[6px] border-0 bg-transparent p-0 [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-[6px] [&::-webkit-color-swatch]:border-line-2" />
                          <input value={kitForm[k]} onChange={(e) => setKitForm({ ...kitForm, [k]: e.target.value })} placeholder="#RRGGBB" aria-label={`${k} colour hex`} className="min-w-0 flex-1 bg-transparent font-mono text-sm uppercase focus:outline-none" />
                        </div>
                      </Field>
                    ))}
                  </div>
                  <Field group label="Logo" hint="Shown on the logo intro and outro. PNG with a transparent background works best.">
                    <BrandLogoField assetId={kitForm.logoAssetId} onChange={(logoAssetId) => setKitForm({ ...kitForm, logoAssetId })} introOutro={kitForm.introOutro}
                      onIntroOutro={(introOutro) => setKitForm((k) => ({ ...k, introOutro }))} background={kitForm.background} error={kfe.logoAssetId} />
                  </Field>
                  <Field label="Brand font" hint="Used for burned-in captions and Motion scenes. Bundled with CreatorFlow, so renders never fetch fonts." error={kfe['fonts.heading']}>
                    <Select value={kitForm.font} onChange={(e) => setKitForm({ ...kitForm, font: e.target.value })}>
                      <option value="">Default (Arial)</option>
                      {BRAND_FONTS.map((x) => <option key={x.family} value={x.family}>{x.label} · {x.kind}</option>)}
                    </Select>
                  </Field>
                  <Field label="Tone of voice" error={kfe.tone}><Textarea rows={2} value={kitForm.tone} onChange={(e) => setKitForm({ ...kitForm, tone: e.target.value })} placeholder="Friendly, confident, no jargon" /></Field>
                  <Field label="Banned words" hint="Comma-separated. Quality control flags any script that uses them." error={kfe.bannedWords}><Input value={kitForm.bannedWords} onChange={(e) => setKitForm({ ...kitForm, bannedWords: e.target.value })} placeholder="cheap, guaranteed, best ever" /></Field>
                  {kitForm.bannedWords.trim() && (
                    <div className="-mt-2 flex flex-wrap gap-1.5">{kitForm.bannedWords.split(',').map((w) => w.trim()).filter(Boolean).map((w) => <span key={w} className="rounded-full bg-bad-soft px-2 py-0.5 text-xs text-bad line-through decoration-bad/50">{w}</span>)}</div>
                  )}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Default voice"><Input value={kitForm.defaultVoice} onChange={(e) => setKitForm({ ...kitForm, defaultVoice: e.target.value })} placeholder="af_heart" /></Field>
                    <Field label="Music style" hint="Picks the track: calm, upbeat, cinematic, lo-fi or none. Each video can swap it in AI Video Studio."><Input value={kitForm.musicStyle} onChange={(e) => setKitForm({ ...kitForm, musicStyle: e.target.value })} placeholder="Upbeat" /></Field>
                  </div>
                  <Field label="Caption style" hint="The animated caption look for this client’s videos. Each video can change it in AI Video Studio.">
                    <div className="flex flex-wrap items-center gap-2">
                      <Select aria-label="Caption style" className="w-auto" value={kitForm.captionStyle} onChange={(e) => setKitForm({ ...kitForm, captionStyle: e.target.value })}>
                        <option value="">Karaoke (default)</option>
                        {CAPTION_STYLES.filter((x) => x.id !== "karaoke").map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                      </Select>
                      <CaptionSample style={(kitForm.captionStyle || "karaoke") as CaptionStyle} />
                      <span className="text-xs text-fg-3">{CAPTION_STYLES.find((x) => x.id === (kitForm.captionStyle || "karaoke"))?.hint}</span>
                    </div>
                  </Field>
                  {!Object.keys(kfe).length && <ErrorBanner error={saveKit.error} />}
                  <div className="flex flex-wrap items-center gap-3">
                    <Button type="submit" disabled={saveKit.isPending || (!kitDirty && !!kit.data)}>{saveKit.isPending ? 'Saving…' : kit.data ? 'Save brand kit' : 'Create brand kit'}</Button>
                    {kitDirty && <Button type="button" variant="ghost" onClick={() => setKitForm(baseKit)}>Reset</Button>}
                    <SaveState dirty={kitDirty} saved={saveKit.isSuccess} />
                  </div>
                </div>
                <BrandPreview kit={kitForm} name={c.name} />
              </form>
            )}
          </Card>
        </div>

        {/* Right column */}
        <div className="space-y-6 xl:sticky xl:top-20 xl:self-start">
          <Card className="overflow-hidden">
            <div className="border-b border-line px-5 py-3.5"><h2 className="font-semibold tracking-tight">Details</h2><p className="text-sm text-fg-3">Defaults for this client’s new projects.</p></div>
            <form className="grid gap-4 p-5" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
              <Field label="Name" error={fe.name}><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Contact email" error={fe.contactEmail} hint="Where review links go by default"><Input type="email" value={form.contactEmail} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} /></Field>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
                <Field label="Language" error={fe.language}><Select value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })}>{SCRIPT_LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}{!SCRIPT_LANGUAGES.some((l) => l.id === form.language) && <option value={form.language}>{form.language}</option>}</Select></Field>
                <Field label="Timezone" error={fe.timezone} hint="e.g. Asia/Kolkata"><Input value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} /></Field>
              </div>
              <Field group label="Default platforms"><PlatformPicker value={form.defaultPlatforms} onChange={(v) => setForm({ ...form, defaultPlatforms: v })} /></Field>
              {!Object.keys(fe).length && <ErrorBanner error={save.error} />}
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" disabled={!detailsDirty || save.isPending}>{save.isPending ? 'Saving…' : 'Save details'}</Button>
                {detailsDirty && baseForm && <Button type="button" variant="ghost" onClick={() => setForm(baseForm)}>Reset</Button>}
                <SaveState dirty={detailsDirty} saved={save.isSuccess} />
              </div>
            </form>
          </Card>

          <ClientResultsCard clientId={c.id} clientName={c.name} isAdmin={isAdmin} hasEmail={!!c.contactEmail} />

          <NicheLockCard clientId={c.id} />

          <Card className={cx('p-5', !c.archivedAt && 'border-bad/30')}>
            <h2 className="font-semibold tracking-tight">{c.archivedAt ? 'Archived' : 'Archive client'}</h2>
            <p className="mt-1 text-sm text-fg-2">{c.archivedAt ? `Archived ${fmtAgo(c.archivedAt)}. Restore it to add new projects again.` : 'Hide this client from lists. Projects, videos and posts are kept.'}</p>
            <ErrorBanner error={archive.error} />
            <Button variant={c.archivedAt ? 'secondary' : 'danger'} className="mt-3" onClick={toggleArchive} disabled={archive.isPending}>{c.archivedAt ? 'Restore client' : 'Archive client'}</Button>
          </Card>
          {isAdmin && <ClientExportCard clientId={c.id} />}
          {isAdmin && <ClientOffboardingCard clientId={c.id} clientName={c.name} hasLiveRuns={liveRuns > 0} />}
        </div>
      </div>

      <UnsavedBar show={detailsDirty || kitDirty} saving={save.isPending || saveKit.isPending}
        label={detailsDirty && kitDirty ? 'Details and brand kit changed' : detailsDirty ? 'Client details changed' : 'Brand kit changed'}
        onSave={() => { if (detailsDirty) save.mutate(); if (kitDirty) saveKit.mutate(); }}
        onReset={() => { if (baseForm) setForm(baseForm); setKitForm(baseKit); }} />
      <Dialog open={newOpen} onClose={closeNew} title={`New project for ${c.name}`}
        footer={<><Button variant="secondary" onClick={closeNew}>Cancel</Button><Button type="submit" form="client-new-project" disabled={createProject.isPending || !np.title.trim()}>{createProject.isPending ? 'Creating…' : 'Create project'}</Button></>}>
        <form id="client-new-project" className="grid gap-4" onSubmit={(e) => { e.preventDefault(); createProject.mutate(); }}>
          {np.opportunityId && <p className="flex gap-2 rounded-ctl border border-line bg-surface-2 px-3 py-2 text-sm text-fg-2"><Icon name="compass" className="mt-0.5 h-4 w-4 shrink-0 text-accent" />From an idea in this client’s sources. Research reads the sources it was found in first, and the idea is marked used.</p>}
          <Field label="Title" error={npfe.title} hint="Usually the video's working title"><Input autoFocus value={np.title} onChange={(e) => setNp({ ...np, title: e.target.value })} placeholder="e.g. 5 AI tools for café owners" required /></Field>
          <Field label="Video mode"><Select value={np.videoMode} onChange={(e) => setNp({ ...np, videoMode: e.target.value })}><option value="">Workspace default</option>{Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          {np.opportunityId && (
            <>
              <div className="grid gap-4 sm:grid-cols-[140px_minmax(0,1fr)]">
                <Field label="Length (seconds)" error={npfe.targetSeconds}><Input type="number" min={15} max={180} value={np.targetSeconds ?? 60} onChange={(e) => setNp({ ...np, targetSeconds: Number(e.target.value) || undefined })} data-testid="np-length" /></Field>
                <Field label="Platforms" group><PlatformPicker value={np.platforms ?? []} onChange={(v) => setNp({ ...np, platforms: v as Platform[] })} /></Field>
              </div>
              <Field label="Brief" error={npfe.brief} hint="The angle, hooks and sources from the idea. Every video in the project is written for it."><Textarea rows={6} maxLength={4000} value={np.brief ?? ''} onChange={(e) => setNp({ ...np, brief: e.target.value })} data-testid="np-brief" /></Field>
            </>
          )}
          {!Object.keys(npfe).length && <ErrorBanner error={createProject.error} />}
        </form>
      </Dialog>
    </>
  );
}

function SaveState({ dirty, saved }: { dirty: boolean; saved: boolean }) {
  if (dirty) return <span className="inline-flex items-center gap-1.5 text-sm text-warn"><span className="h-1.5 w-1.5 rounded-full bg-warn" />Unsaved changes</span>;
  if (saved) return <span role="status" className="inline-flex items-center gap-1.5 text-sm text-ok animate-fade-in"><Icon name="check" className="h-4 w-4" />Saved</span>;
  return null;
}

/** A 9:16 frame showing how the kit's colours and tone land on a video. */
function BrandPreview({ kit, name }: { kit: KitForm; name: string }) {
  const bg = HEX.test(kit.background) ? kit.background : '#111114';
  const primary = HEX.test(kit.primary) ? kit.primary : '#ffffff';
  const accent = HEX.test(kit.accent) ? kit.accent : '#7c6cf2';
  const font = BRAND_FONTS.find((x) => x.family === kit.font);
  return (
    <figure className="mx-auto w-full max-w-[200px]">
      {font && <style>{`@font-face{font-family:"cf-brand-${font.file}";src:url(/api/v1/brand-fonts/${font.file}) format("truetype");font-display:swap}`}</style>}
      <div className="relative aspect-[9/16] overflow-hidden rounded-[18px] border-[5px] border-[#1d1d21] shadow-xl" style={{ background: bg }}>
        <div className="absolute inset-x-0 top-0 h-1/2 opacity-40" style={{ background: `radial-gradient(circle at 30% 30%, ${accent}, transparent 70%)` }} />
        <div className="absolute left-3 top-3 flex items-center gap-1.5">
          {kit.logoAssetId
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={`/api/v1/media/${kit.logoAssetId}/file`} alt="" className="h-5 max-w-12 object-contain" />
            : <span className="grid h-5 w-5 place-items-center rounded-full text-[8px] font-bold" style={{ background: accent, color: bg }}>{name.slice(0, 1).toUpperCase()}</span>}
          <span className="text-[9px] font-semibold" style={{ color: primary }}>{name}</span>
        </div>
        <div className="absolute inset-x-3 bottom-14 space-y-1.5">
          <p className="text-[13px] font-bold leading-tight" style={{ color: primary, ...(font ? { fontFamily: `"cf-brand-${font.file}", Arial, sans-serif`, fontWeight: 400 } : {}) }}>3 ways to save 10 hours a week</p>
          <p className="line-clamp-3 text-[8.5px] leading-snug opacity-80" style={{ color: primary }}>{kit.tone.trim() || 'Your tone of voice shows up in every script.'}</p>
        </div>
        <span className="absolute bottom-5 left-3 rounded-full px-2.5 py-1 text-[9px] font-semibold" style={{ background: accent, color: bg }}>Follow for more</span>
        <span className="absolute bottom-2 left-1/2 h-0.5 w-10 -translate-x-1/2 rounded-full opacity-40" style={{ background: primary }} />
      </div>
      <figcaption className="mt-2 text-center text-xs text-fg-3">Live preview</figcaption>
    </figure>
  );
}

/** FR-NIC-02: the client's locked niche (set from Niche Discovery). While locked, runs skip Niche Discovery. */
function NicheLockCard({ clientId }: { clientId: string }) {
  const { lock, set } = useNicheLock(clientId);
  return (
    <Card className="p-5" data-testid="niche-lock">
      <h2 className="flex items-center gap-2 font-semibold tracking-tight"><Icon name="lock" className="h-4 w-4 text-fg-3" />Niche</h2>
      {lock ? (
        <>
          <p className="mt-1 text-sm text-fg-2">Locked to <b className="font-medium text-fg">{lock.title}</b>{lock.audience ? <> · for {lock.audience}</> : null}. New runs skip Niche Discovery and write for this niche.</p>
          <ErrorBanner error={set.error} />
          <Button variant="secondary" className="mt-3" onClick={() => set.mutate(null)} disabled={set.isPending}>{set.isPending ? 'Unlocking…' : 'Unlock niche'}</Button>
        </>
      ) : (
        <p className="mt-1 text-sm text-fg-2">Not locked: every run starts with Niche Discovery. To keep this client on one niche, open a project’s Niche Discovery and choose <b className="font-medium text-fg">Lock</b> on a niche.</p>
      )}
    </Card>
  );
}
