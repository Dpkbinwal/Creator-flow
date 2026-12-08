'use client';
// docs/27 phase A: the project's style references. The team uploads 2–3 short videos or images its videos should look
// like; the worker measures each (pace, cuts, energy, colours, loudness) and cuts keyframe contact sheets. Later phases
// read them into a Style Pack that generation follows.
import { STYLE_REF_MIME, type StyleMeasurements, type StyleReferenceView, type StyleReferencesView } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { confirmDialog } from '../../../../../components/confirm';
import { Icon } from '../../../../../components/icons';
import { cx } from '../../../../../components/list-kit';
import { StylePackPanel } from '../../../../../components/style-pack';
import { VideoStyleCard } from '../../../../../components/video-style';
import { StyleLockCard } from '../../../../../components/quality-loop';
import { useMe } from '../../../../../lib/session';
import { Badge, Breadcrumbs, Button, Card, ErrorBanner, Skeleton } from '../../../../../components/ui';
import { api, ApiError, atLeast, getCsrf, type Project } from '../../../../../lib/api';

const MAX_BYTES = 200 * 1024 * 1024;
const fmtS = (s: number) => (s >= 10 ? `${Math.round(s)} s` : `${s.toFixed(1)} s`);

function pace(m: StyleMeasurements): string | null {
  if (m.shotSecondsMedian === null || m.cuts === null) return null;
  if (!m.cuts) return 'One continuous shot';
  return `A cut every ${fmtS(m.shotSecondsMedian)}`;
}

const ENERGY: Record<string, { label: string; tone: 'info' | 'warn' | 'accent' }> = {
  calm: { label: 'Calm', tone: 'info' },
  medium: { label: 'Medium energy', tone: 'warn' },
  punchy: { label: 'Punchy', tone: 'accent' },
};

function Swatches({ colors, size = 'h-6 w-6' }: { colors: string[]; size?: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {colors.map((c) => <span key={c} title={c} className={cx(size, 'rounded-md border border-line shadow-sm')} style={{ background: c }} />)}
    </span>
  );
}

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="min-w-0" title={hint}>
      <div className="text-[11px] uppercase tracking-wide text-fg-3">{label}</div>
      <div className="mt-0.5 truncate text-sm font-medium text-fg">{value}</div>
    </div>
  );
}

function RefCard({ r, projectId, onOpen }: { r: StyleReferenceView; projectId: string; onOpen: (url: string) => void }) {
  const qc = useQueryClient();
  const key = ['style-refs', projectId];
  const remove = useMutation({
    mutationFn: () => api(`/projects/${projectId}/style-references/${r.id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const retry = useMutation({
    mutationFn: () => api(`/projects/${projectId}/style-references/${r.id}/retry`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const m = r.measurements;
  const working = r.status === 'queued' || r.status === 'analysing';
  return (
    <Card className="overflow-hidden">
      <div className="flex gap-4 p-4">
        <div className="relative h-40 w-[90px] shrink-0 overflow-hidden rounded-ctl border border-line bg-black">
          {r.kind === 'video'
            ? <video src={r.fileUrl} muted loop playsInline autoPlay className="h-full w-full object-cover" aria-label={r.name ?? 'Reference video'} />
            : <img src={r.fileUrl} alt={r.name ?? 'Reference image'} className="h-full w-full object-cover" />}
          <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium uppercase text-white">{r.kind}</span>
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate font-medium text-fg">{r.name ?? 'Untitled reference'}</p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {r.status === 'ready' && <Badge tone="ok">Analysed</Badge>}
                {working && <Badge tone="info"><span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />{r.status === 'queued' ? 'Waiting to analyse' : 'Analysing…'}</span></Badge>}
                {r.status === 'failed' && <Badge tone="bad">Analysis failed</Badge>}
                {m?.energy && <Badge tone={ENERGY[m.energy]!.tone}>{ENERGY[m.energy]!.label}</Badge>}
              </div>
            </div>
            <div className="flex shrink-0 gap-1">
              {r.status === 'failed' && <Button variant="secondary" disabled={retry.isPending} onClick={() => retry.mutate()}><Icon name="retry" className="h-3.5 w-3.5" />Retry</Button>}
              <Button variant="ghost" aria-label="Remove reference" disabled={remove.isPending}
                onClick={async () => { if (await confirmDialog({ title: 'Remove this reference?', body: 'Its analysis is deleted. The file stays in the Media Library.', confirmLabel: 'Remove', tone: 'danger', icon: 'trash' })) remove.mutate(); }}>
                <Icon name="trash" className="h-4 w-4" />
              </Button>
            </div>
          </div>
          {r.status === 'failed' && r.error && <p className="rounded-ctl bg-bad-soft px-3 py-2 text-sm text-bad">{r.error}</p>}
          <ErrorBanner error={remove.error ?? retry.error} />
          {working && <div className="grid grid-cols-3 gap-3">{[0, 1, 2].map((k) => <Skeleton key={k} className="h-9" />)}</div>}
          {m && (
            <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
              <Stat label="Format" value={`${m.aspect}${m.durationS !== null ? ` · ${fmtS(m.durationS)}` : ''}`} hint={`${m.width}×${m.height}${m.fps ? ` @ ${m.fps} fps` : ''}`} />
              {pace(m) && <Stat label="Pace" value={pace(m)} hint={m.cutsPerMinute !== null ? `${m.cuts} cuts · ${m.cutsPerMinute} per minute` : undefined} />}
              {m.firstCutS !== null && <Stat label="First cut" value={`at ${fmtS(m.firstCutS)}`} hint="How fast the hook moves on" />}
              <Stat label="Look" value={`${m.base === 'dark' ? 'Dark' : 'Light'} · contrast ${Math.round(m.contrast * 100)}%`} />
              <Stat label="Colours" value={<Swatches colors={m.palette} size="h-4 w-4" />} />
              {m.hasAudio !== null && <Stat label="Sound" value={m.hasAudio ? (m.loudnessLufs !== null ? `${m.loudnessLufs} LUFS` : 'Has audio') : 'Silent'} />}
            </div>
          )}
        </div>
      </div>
      {r.sheets.length > 0 && (
        <div className="border-t border-line bg-surface-2/40 px-4 py-3">
          <p className="mb-2 text-xs text-fg-3">{r.kind === 'video' ? 'Key screens (just after each cut, and one a second)' : 'Image'}</p>
          <div className="flex gap-2 overflow-x-auto">
            {r.sheets.map((s, i) => (
              <button key={s.url} type="button" onClick={() => onOpen(s.url)} className="group shrink-0 rounded-ctl border border-line bg-black focus:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                <img src={s.url} alt={`Key screens ${i + 1}`} className="h-36 w-auto rounded-ctl transition-opacity group-hover:opacity-90" />
                {s.fromS !== null && <span className="block px-2 py-1 text-left text-[11px] text-fg-3">{fmtS(s.fromS)} – {fmtS(s.toS ?? s.fromS)}</span>}
              </button>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

/** What the analysed references have in common, in plain words. */
function Together({ items }: { items: StyleReferenceView[] }) {
  const ready = items.filter((r) => r.status === 'ready' && r.measurements).map((r) => r.measurements!);
  if (!ready.length) return null;
  const videos = ready.filter((m) => m.shotSecondsMedian !== null && m.cuts);
  const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : null; };
  const shot = median(videos.map((m) => m.shotSecondsMedian!));
  const energies = ready.map((m) => m.energy).filter(Boolean) as string[];
  const energy = energies.sort((a, b) => energies.filter((x) => x === b).length - energies.filter((x) => x === a).length)[0];
  const aspects = [...new Set(ready.map((m) => m.aspect))];
  const dark = ready.filter((m) => m.base === 'dark').length;
  const colours = [...new Set(ready.flatMap((m) => m.palette.slice(0, 3)))].slice(0, 8);
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2"><Icon name="layers" className="h-4 w-4 text-accent" /><h2 className="font-medium text-fg">Together</h2><span className="text-xs text-fg-3">from {ready.length} analysed reference{ready.length === 1 ? '' : 's'}</span></div>
      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Stat label="Pace" value={shot !== null ? `A cut every ${fmtS(shot)}` : 'Stills only'} />
        <Stat label="Energy" value={energy ? ENERGY[energy]!.label : '—'} />
        <Stat label="Format" value={aspects.join(', ')} />
        <Stat label="Look" value={dark * 2 >= ready.length ? 'Mostly dark' : 'Mostly light'} />
      </div>
      <div className="mt-3"><Swatches colors={colours} /></div>
      <p className="mt-3 text-xs text-fg-3">
        Build the Style Pack below: the AI reads these screens (art style, characters, graphics, captions) into the style new videos in this project follow. Your brand colours stay.
      </p>
    </Card>
  );
}

export default function ProjectStyle() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const key = ['style-refs', id];
  const project = useQuery({ queryKey: ['project', id], queryFn: async () => (await api<Project>(`/projects/${id}`)).data });
  const refs = useQuery({
    queryKey: key,
    queryFn: async () => (await api<StyleReferencesView>(`/projects/${id}/style-references`)).data,
    refetchInterval: (q) => (q.state.data?.items.some((r) => r.status === 'queued' || r.status === 'analysing') ? 2000 : false),
  });
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const items = refs.data?.items ?? [];
  const limit = refs.data?.limits.maxPerProject ?? 3;
  const maxS = refs.data?.limits.maxVideoSeconds ?? 90;
  const room = limit - items.length;

  const addFiles = async (files: File[]) => {
    setProblem(null);
    const picked = files.slice(0, Math.max(0, room));
    if (files.length > picked.length) setProblem(`Only ${room} more reference${room === 1 ? '' : 's'} fit (up to ${limit} per project).`);
    for (const file of picked) {
      if (!(STYLE_REF_MIME as readonly string[]).includes(file.type)) { setProblem(`${file.name}: use a video (MP4, MOV, WebM) or an image (PNG, JPEG, WebP).`); continue; }
      if (file.size > MAX_BYTES) { setProblem(`${file.name}: files can be up to 200 MB.`); continue; }
      setBusy(file.name);
      try {
        const qs = new URLSearchParams({ filename: file.name.slice(0, 200), projectId: id });
        const csrf = getCsrf();
        const r = await fetch(`/api/v1/media/uploads?${qs}`, { method: 'POST', body: file, credentials: 'include', headers: { 'Content-Type': file.type, Accept: 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) } });
        const body = (await r.json().catch(() => null)) as { id?: string; error?: { message?: string } } | null;
        if (!r.ok || !body?.id) throw new Error(body?.error?.message ?? `Upload failed (${r.status}).`);
        await api(`/projects/${id}/style-references`, { method: 'POST', body: { assetId: body.id, rightsConfirmed: true } });
        await qc.invalidateQueries({ queryKey: key });
      } catch (e) {
        setProblem(`${file.name}: ${(e as Error).message}`);
      } finally {
        setBusy(null);
      }
    }
    if (input.current) input.current.value = '';
  };

  const p = project.data;
  return (
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-6">
      <Breadcrumbs items={[{ label: 'Projects', href: '/projects' }, { label: p?.title ?? 'Project', href: `/projects/${id}` }, { label: 'Style' }]} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-fg">Style references</h1>
          <p className="mt-1 max-w-2xl text-sm text-fg-2">
            Add 2–{limit} short videos or images that show how this project&apos;s videos should look: the pace, characters, graphics and captions.
            We study the style, never copy the content.
          </p>
        </div>
        <Link href={`/projects/${id}`} className="text-sm text-fg-2 hover:text-fg">Back to project →</Link>
      </div>

      <ProjectDefaultStyle id={id} />
      <ProjectStyleLock id={id} />

      <Card className={cx('p-4', room <= 0 && 'opacity-70')}>
        <div
          className={cx('flex flex-col items-center justify-center gap-3 rounded-ctl border-2 border-dashed border-line px-4 py-8 text-center', rights && room > 0 && !busy && 'hover:border-accent')}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); if (rights && room > 0 && !busy) void addFiles([...e.dataTransfer.files]); }}
        >
          <Icon name="upload" className="h-6 w-6 text-fg-3" />
          <p className="text-sm text-fg-2">
            {room > 0 ? <>Drop videos (up to {maxS} s) or images here, or</> : <>This project has {limit} references. Remove one to add another.</>}
          </p>
          {room > 0 && (
            <>
              <input ref={input} type="file" multiple accept={STYLE_REF_MIME.join(',')} className="hidden" onChange={(e) => void addFiles([...(e.target.files ?? [])])} />
              <Button disabled={!rights || !!busy} onClick={() => input.current?.click()}><Icon name="plus" className="h-4 w-4" />{busy ? `Uploading ${busy}…` : 'Choose files'}</Button>
              <label className="flex max-w-lg items-start gap-2 text-left text-xs text-fg-2">
                <input type="checkbox" className="mt-0.5" checked={rights} onChange={(e) => setRights(e.target.checked)} />
                <span>I have the right to use these files as a style reference. They stay private to this workspace, are never used for training, and nothing from them (footage, sound, words, logos, people or characters) appears in our videos.</span>
              </label>
            </>
          )}
        </div>
        {problem && <p className="mt-3 rounded-ctl bg-bad-soft px-3 py-2 text-sm text-bad">{problem}</p>}
      </Card>

      <ErrorBanner error={refs.error} />
      {refs.isLoading ? <Skeleton className="h-48" /> : (
        <>
          <Together items={items} />
          <StylePackPanel projectId={id} readyRefs={items.filter((r) => r.status === 'ready').length} />
          <div className="space-y-4">{items.map((r) => <RefCard key={r.id} r={r} projectId={id} onOpen={setOpen} />)}</div>
          {!items.length && <p className="text-center text-sm text-fg-3">No references yet.</p>}
        </>
      )}

      {open && (
        <div role="dialog" aria-modal="true" aria-label="Key screens" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setOpen(null)}>
          <img src={open} alt="Key screens, full size" className="max-h-full max-w-full rounded-ctl" />
          <button type="button" aria-label="Close" className="absolute right-4 top-4 rounded-full bg-black/60 p-2 text-white" onClick={() => setOpen(null)}><Icon name="x" className="h-5 w-5" /></button>
        </div>
      )}
    </div>
  );
}

/** docs/34: the named style and quality tier this project's new videos use (each video can change its own). */
function ProjectDefaultStyle({ id }: { id: string }) {
  const qc = useQueryClient();
  const full = useQuery({ queryKey: ['project', id, 'with-etag'], queryFn: () => api<Project>(`/projects/${id}`) });
  const save = useMutation({
    mutationFn: (c: { style: Project['defaultStyle']; qualityTier: Project['defaultQualityTier'] }) =>
      api<Project>(`/projects/${id}`, { method: 'PATCH', ifMatch: full.data?.etag, body: { defaultStyle: c.style ?? null, defaultQualityTier: c.style ? (c.qualityTier ?? 'standard') : null } }),
    onSuccess: (r) => { qc.setQueryData(['project', id, 'with-etag'], r); void qc.invalidateQueries({ queryKey: ['project', id] }); void qc.invalidateQueries({ queryKey: ['videos'] }); },
  });
  const p = full.data?.data;
  if (!p) return <Skeleton className="h-[220px] rounded-card" />;
  return (
    <VideoStyleCard
      title="Named video style"
      subtitle="Cartoon, claymation, anime, sketch and more. New videos in this project use it; a video can pick its own. Works together with the references below."
      value={{ style: p.defaultStyle ?? null, qualityTier: p.defaultQualityTier ?? null, heroSeconds: null }}
      durationS={p.targetSeconds ?? 60}
      saving={save.isPending}
      error={save.error ? (save.error instanceof ApiError && save.error.status === 412 ? 'The project changed in another tab. Reload to see it.' : save.error.message) : null}
      onSave={(c) => save.mutate({ style: c.style, qualityTier: c.qualityTier })}
    />
  );
}

/** docs/34 Phase 5: the series lock, set from a finished video's page; released here. */
function ProjectStyleLock({ id }: { id: string }) {
  const { data: me } = useMe();
  return <StyleLockCard projectId={id} canEdit={atLeast(me?.role, 'editor')} />;
}
