'use client';
// docs/38 §3.2 Clip finder (prototype screen "Clip finder"): one long video in → ranked moments → 9:16 captioned shorts,
// each a video in a project (so Client Approval, the calendar and analytics treat it like any rendered video).
// The source is processed in the background; this page polls it while it is busy.
import {
  CAPTION_STYLES, clipMakeEstimate, isPlatformPageUrl, PLATFORM_URL_MESSAGE, REFRAME_HINT, REFRAME_LABEL, REFRAME_MODES,
  type CaptionStyle, type ClipCandidateView, type ClipSourceDetail, type ClipSourceStatus, type ReframeMode,
} from '@cf/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type Page, type Project } from '../lib/api';
import { clipBusy, fmtLength, fmtTime, uploadVideo, useClipSelection, useClipSource, useClipSources, useCreateClipSource, useDeleteClipSource, useMakeClips, useRetryClipSource } from '../lib/clips';
import { confirmDialog } from './confirm';
import { Icon } from './icons';
import { Badge, Button, Card, ErrorBanner, Input, PageHeader, Select, Skeleton } from './ui';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

const STEPS: { status: ClipSourceStatus; label: string }[] = [
  { status: 'fetching', label: 'Fetching the file' },
  { status: 'transcribing', label: 'Transcribing' },
  { status: 'ranking', label: 'Ranking moments' },
];

/** Score → bar colour and words (≥ 85 strong, ≥ 70 good, else weaker). */
const scoreTone = (n: number) => (n >= 85 ? { bar: 'bg-ok', label: 'Strong' } : n >= 70 ? { bar: 'bg-info', label: 'Good' } : { bar: 'bg-warn', label: 'Weaker' });

/** Segmented choice button (aria-pressed), as in the prototype. */
function Seg({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button type="button" aria-pressed={on} title={title} onClick={onClick}
      className={cx('min-h-[40px] rounded-ctl border px-3 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        on ? 'border-ink bg-ink text-ink-fg' : 'border-line-2 bg-surface text-fg hover:bg-surface-2')}>
      {children}
    </button>
  );
}

export function ClipFinder({ sourceId }: { sourceId?: string }) {
  const router = useRouter();
  const sources = useClipSources();
  const source = useClipSource(sourceId);
  const create = useCreateClipSource();
  const del = useDeleteClipSource();

  const [url, setUrl] = useState('');
  const [upload, setUpload] = useState<{ name: string; progress: number } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const platformUrl = url.trim().length > 3 && isPlatformPageUrl(url);

  async function findFromUrl(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim() || platformUrl) return;
    const s = await create.mutateAsync({ url: url.trim() }).catch(() => null);
    if (s) { setUrl(''); router.push(`/clips/${s.id}`); }
  }

  async function onFile(f: File | undefined) {
    if (!f) return;
    setUploadError(null);
    if (!/^video\/(mp4|quicktime)$/.test(f.type) && !/\.(mp4|mov)$/i.test(f.name)) { setUploadError('Choose an MP4 or MOV video file.'); return; }
    if (f.size > 500 * 1024 * 1024) { setUploadError('Files can be up to 500 MB. Trim or compress the video first.'); return; }
    abort.current = new AbortController();
    setUpload({ name: f.name, progress: 0 });
    try {
      const assetId = await uploadVideo(f, (p) => setUpload({ name: f.name, progress: p }), abort.current.signal);
      const s = await create.mutateAsync({ assetId });
      router.push(`/clips/${s.id}`);
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : 'The upload failed.');
    } finally {
      setUpload(null);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function remove(s: ClipSourceDetail) {
    if (!(await confirmDialog({ title: `Delete “${s.title}”?`, body: 'Its moments are removed. Shorts already made stay in their project, and the uploaded file stays in the Media Library.', confirmLabel: 'Delete', tone: 'danger', icon: 'trash' }))) return;
    await del.mutateAsync(s.id);
    router.push('/clips');
  }

  const s = source.data;
  const recent = (sources.data?.items ?? []).slice(0, 8);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Clip finder"
        subtitle="One long video in, ready-to-post shorts out. We transcribe it, rank the moments that work on their own, and cut the ones you pick to 9:16 with captions."
        crumbs={sourceId ? [{ label: 'Clip finder', href: '/clips' }, { label: s?.title ?? 'Video' }] : undefined}
      />

      <Card className="flex flex-col gap-4 p-5">
        <form onSubmit={findFromUrl} className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-[1_1_320px]">
            <label htmlFor="clip-src" className="mb-1.5 block text-sm font-semibold">Long video</label>
            <Input id="clip-src" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Paste a direct link to an .mp4 file, or upload the video"
              className="h-11" aria-describedby="clip-src-note" autoComplete="off" inputMode="url" />
          </div>
          <Button type="submit" className="h-11 px-5" disabled={!url.trim() || platformUrl || create.isPending}>{create.isPending && !upload ? 'Starting…' : 'Find clips'}</Button>
          <Button type="button" variant="secondary" className="h-11" onClick={() => fileInput.current?.click()} disabled={!!upload}>
            <Icon name="upload" className="h-4 w-4" />Upload a video
          </Button>
          <input ref={fileInput} type="file" accept="video/mp4,video/quicktime,.mp4,.mov" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => onFile(e.target.files?.[0])} />
        </form>
        <p id="clip-src-note" className={cx('text-sm', platformUrl ? 'text-warn' : 'text-fg-3')} role={platformUrl ? 'alert' : undefined}>
          {platformUrl ? PLATFORM_URL_MESSAGE : 'Podcasts, interviews, talks and webinars work best. MP4 or MOV, up to 500 MB and 2 hours.'}
        </p>
        {upload && (
          <div className="flex flex-col gap-1.5" role="status" aria-live="polite">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0 truncate">Uploading {upload.name}</span>
              <span className="flex shrink-0 items-center gap-3"><span className="font-mono text-fg-2">{Math.round(upload.progress * 100)}%</span>
                <button type="button" className="text-fg-2 underline hover:text-fg" onClick={() => abort.current?.abort()}>Cancel</button></span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-3"><div className="h-full bg-accent transition-[width]" style={{ width: `${Math.round(upload.progress * 100)}%` }} /></div>
          </div>
        )}
        {uploadError && <ErrorBanner error={new Error(uploadError)} />}
        {create.error && !upload && <ErrorBanner error={create.error} />}
        {s && <SourceSummary s={s} onDelete={() => remove(s)} deleting={del.isPending} />}
        {recent.length > 0 && (
          <nav aria-label="Recent videos" className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <span className="mr-1 text-sm text-fg-3">Recent</span>
            {recent.map((r) => (
              <Link key={r.id} href={`/clips/${r.id}`} aria-current={r.id === sourceId ? 'page' : undefined}
                className={cx('inline-flex max-w-[260px] items-center gap-2 rounded-full border px-3 py-1 text-sm transition-colors',
                  r.id === sourceId ? 'border-ink bg-ink text-ink-fg' : 'border-line-2 text-fg-2 hover:bg-surface-2 hover:text-fg')}>
                <span className="truncate">{r.title}</span>
                {r.status === 'failed' ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-bad" aria-label="failed" /> : r.status !== 'ready' ? <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-info" aria-label="working" /> : null}
              </Link>
            ))}
          </nav>
        )}
      </Card>

      {!sourceId && <Intro />}
      {sourceId && source.isLoading && <MomentsSkeleton />}
      {sourceId && source.error && <ErrorBanner error={source.error} />}
      {s && <SourceBody s={s} />}
    </div>
  );
}

function Intro() {
  const items = [
    { icon: 'upload' as const, title: 'Bring one long video', body: 'Upload the file, or paste a direct .mp4 link. YouTube links are not downloaded: upload your own copy.' },
    { icon: 'spark' as const, title: 'Get ranked moments', body: 'We transcribe it, then rank stretches that hook fast, stand on their own and end cleanly.' },
    { icon: 'video' as const, title: 'Make shorts in one go', body: 'Each short is cut to 9:16 with captions and lands in a project, ready for client approval.' },
  ];
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {items.map((x) => (
        <Card key={x.title} className="flex gap-3 p-5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-ctl bg-accent-soft text-accent"><Icon name={x.icon} className="h-4 w-4" /></span>
          <div className="min-w-0"><p className="font-semibold">{x.title}</p><p className="mt-1 text-sm text-fg-2">{x.body}</p></div>
        </Card>
      ))}
    </div>
  );
}

function SourceSummary({ s, onDelete, deleting }: { s: ClipSourceDetail; onDelete: () => void; deleting: boolean }) {
  const strong = s.candidates.filter((c) => c.score >= 70).length;
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line pt-3 text-sm text-fg-2">
      <strong className="min-w-0 max-w-full truncate text-fg">{s.title}</strong>
      {s.durationMs != null && <span>{fmtLength(s.durationMs)}</span>}
      {s.wordCount > 0 && <span>{s.wordCount.toLocaleString()} words</span>}
      {s.status === 'ready' && <span>Transcript ready</span>}
      {s.status === 'ready' && <span className="font-semibold text-ok">{strong || s.candidates.length} {strong ? 'strong ' : ''}moment{(strong || s.candidates.length) === 1 ? '' : 's'} found</span>}
      {s.simulated && <Badge tone="info">Simulated AI</Badge>}
      {s.origin === 'url' && s.sourceUrl && <span className="min-w-0 max-w-full truncate font-mono text-xs text-fg-3" title={s.sourceUrl}>{new URL(s.sourceUrl).hostname}</span>}
      <Button variant="ghost" className="ml-auto h-8 px-2 text-sm" onClick={onDelete} disabled={deleting || clipBusy(s)} title={clipBusy(s) ? 'Wait until it finishes' : undefined}>
        <Icon name="trash" className="h-4 w-4" />Delete
      </Button>
    </div>
  );
}

function MomentsSkeleton() {
  return (
    <div className="flex flex-col gap-2.5" aria-hidden>
      {Array.from({ length: 4 }, (_, k) => <Skeleton key={k} className="h-[76px] w-full rounded-card" />)}
    </div>
  );
}

function Progress({ s }: { s: ClipSourceDetail }) {
  const steps = STEPS.filter((x) => x.status !== 'fetching' || s.origin === 'url');
  const at = steps.findIndex((x) => x.status === s.status);
  return (
    <Card className="flex flex-col gap-4 p-5" role="status" aria-live="polite">
      <p className="font-semibold">Finding the best moments…</p>
      <ol className="flex flex-wrap gap-x-6 gap-y-2">
        {steps.map((x, k) => {
          const done = at > k;
          const now = at === k || (at < 0 && k === 0);
          return (
            <li key={x.status} className={cx('flex items-center gap-2 text-sm', done ? 'text-ok' : now ? 'text-fg' : 'text-fg-3')}>
              <span className={cx('grid h-5 w-5 place-items-center rounded-full border text-[11px]', done ? 'border-ok bg-ok-soft' : now ? 'border-accent' : 'border-line-2')}>
                {done ? <Icon name="check" className="h-3 w-3" /> : now ? <span className="h-2 w-2 animate-pulse rounded-full bg-accent" /> : k + 1}
              </span>
              {x.label}
            </li>
          );
        })}
      </ol>
      <p className="text-sm text-fg-3">{s.durationMs && s.durationMs > 10 * 60_000 ? 'Long videos take a few minutes. You can leave this page; it keeps going.' : 'This usually takes under a minute. You can leave this page; it keeps going.'}</p>
      <MomentsSkeleton />
    </Card>
  );
}

function SourceBody({ s }: { s: ClipSourceDetail }) {
  const retry = useRetryClipSource(s.id);
  if (s.status === 'failed') {
    return (
      <Card className="flex flex-col gap-3 p-5">
        <ErrorBanner error={new Error(s.error ?? 'This video could not be processed.')} />
        <div><Button onClick={() => retry.mutate()} disabled={retry.isPending}><Icon name="retry" className="h-4 w-4" />Try again</Button></div>
        {retry.error && <ErrorBanner error={retry.error} />}
      </Card>
    );
  }
  if (s.status !== 'ready') return <Progress s={s} />;
  if (!s.candidates.length) return <Card className="p-5 text-fg-2">No moments were found in this video.</Card>;
  return <Moments key={s.id} s={s} />;
}

function Moments({ s }: { s: ClipSourceDetail }) {
  const selection = useClipSelection(s.id);
  const make = useMakeClips(s.id);
  const [sel, setSel] = useState<Set<string>>(() => new Set(s.candidates.filter((c) => c.selected).map((c) => c.id)));
  const [focus, setFocus] = useState<string>(s.candidates[0]!.id);
  const [frame, setFrame] = useState<ReframeMode>('track');
  const [caption, setCaption] = useState<CaptionStyle | 'none'>('word_pop');
  const projects = useQuery({ queryKey: ['projects', 'clips'], queryFn: async () => (await api<Page<Project>>('/projects?limit=100')).data });
  const active = (projects.data?.items ?? []).filter((p) => p.status !== 'archived');
  const [projectId, setProjectId] = useState<string>(s.projectId ?? '');
  useEffect(() => { if (!projectId && active.length) setProjectId(active[0]!.id); }, [active, projectId]);

  // A new source (or a reload after a make) brings its saved selection.
  const ids = s.candidates.map((c) => c.id).join(',');
  useEffect(() => { setSel(new Set(s.candidates.filter((c) => c.selected).map((c) => c.id))); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [s.id, ids]);

  const toggle = (id: string) => {
    const next = new Set(sel);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSel(next);
    selection.mutate([...next]);
  };
  const todo = s.candidates.filter((c) => sel.has(c.id) && !(c.makeStatus === 'made' && c.video) && c.makeStatus !== 'queued' && c.makeStatus !== 'making');
  const totalMs = todo.reduce((n, c) => n + (c.endMs - c.startMs), 0);
  const est = clipMakeEstimate(todo.length, totalMs);
  const focused = s.candidates.find((c) => c.id === focus) ?? s.candidates[0]!;
  const made = s.candidates.filter((c) => c.makeStatus === 'made' && c.video);
  const working = s.candidates.filter((c) => c.makeStatus === 'queued' || c.makeStatus === 'making').length;

  return (
    <div className="flex flex-wrap items-start gap-6">
      <section aria-labelledby="moments-h" className="flex min-w-0 flex-[999_1_560px] flex-col gap-2.5">
        <div className="flex items-center justify-between gap-3">
          <h2 id="moments-h" className="text-md font-semibold">Moments, best first</h2>
          <span className="text-sm text-fg-2" aria-live="polite">{sel.size} selected</span>
        </div>
        {s.candidates.map((c) => <MomentRow key={c.id} c={c} on={sel.has(c.id)} focused={c.id === focused.id} onToggle={() => toggle(c.id)} onPreview={() => setFocus(c.id)} />)}
        {selection.error && <ErrorBanner error={selection.error} />}
      </section>

      <aside aria-label="Preview and make" className="flex min-w-0 flex-[1_1_340px] flex-col gap-5 rounded-card border border-line bg-surface p-5 lg:sticky lg:top-4">
        <h2 className="text-md font-semibold">Preview</h2>
        <PreviewFrame s={s} c={focused} frame={frame} caption={caption} />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-semibold">Reframe to 9:16</legend>
          <div className="flex flex-wrap gap-2">
            {REFRAME_MODES.map((m) => <Seg key={m} on={frame === m} onClick={() => setFrame(m)} title={REFRAME_HINT[m]}>{REFRAME_LABEL[m]}</Seg>)}
          </div>
          <p className="text-xs text-fg-3">{REFRAME_HINT[frame]}</p>
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-semibold">Captions</legend>
          <div className="flex flex-wrap gap-2">
            {CAPTION_STYLES.map((k) => <Seg key={k.id} on={caption === k.id} onClick={() => setCaption(k.id)} title={k.hint}>{k.label}</Seg>)}
            <Seg on={caption === 'none'} onClick={() => setCaption('none')}>No captions</Seg>
          </div>
          <p className="text-xs text-fg-3">{caption === 'none' ? 'No burned-in captions.' : CAPTION_STYLES.find((k) => k.id === caption)?.hint}. The words are the moment’s own transcript.</p>
        </fieldset>
        <div>
          <label htmlFor="clip-project" className="mb-1.5 block text-sm font-semibold">Add the shorts to</label>
          {projects.isLoading ? <Skeleton className="h-9 w-full" /> : active.length ? (
            <Select id="clip-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {active.map((p) => <option key={p.id} value={p.id}>{p.title}{p.client?.name ? ` · ${p.client.name}` : ''}</option>)}
            </Select>
          ) : <p className="text-sm text-fg-2">You need a project first. <Link href="/projects" className="text-accent underline">Create one</Link>.</p>}
        </div>
        <div className="flex flex-col gap-2.5 border-t border-line pt-4">
          <div className="flex items-baseline justify-between gap-3 text-base">
            <span>{todo.length} short{todo.length === 1 ? '' : 's'}</span>
            <strong>{todo.length ? `≈ ${est.minutes} min · no AI cost` : '—'}</strong>
          </div>
          <Button className="h-11 w-full" disabled={!todo.length || !projectId || make.isPending}
            onClick={() => make.mutate({ candidateIds: todo.map((c) => c.id), projectId, reframe: frame, captionStyle: caption })}>
            {make.isPending ? 'Starting…' : `Make ${todo.length || ''} short${todo.length === 1 ? '' : 's'}`.replace('  ', ' ')}
          </Button>
          {make.error && <ErrorBanner error={make.error} />}
          {working > 0 && <p className="text-sm text-info" role="status">Making {working} short{working === 1 ? '' : 's'}… they appear in the project as they finish.</p>}
          {made.length > 0 && <p className="text-sm text-fg-2">{made.length} made and waiting in <Link href="/approvals" className="text-accent underline">Client Approval</Link>.</p>}
          <p className="text-xs leading-5 text-fg-3">Each short becomes a video in the project (it counts toward your plan’s videos), so approvals, scheduling and analytics work unchanged.</p>
        </div>
      </aside>
    </div>
  );
}

function MomentRow({ c, on, focused, onToggle, onPreview }: { c: ClipCandidateView; on: boolean; focused: boolean; onToggle: () => void; onPreview: () => void }) {
  const tone = scoreTone(c.score);
  const id = `clip-${c.id}`;
  const busy = c.makeStatus === 'queued' || c.makeStatus === 'making';
  return (
    <div className={cx('flex items-start gap-3.5 rounded-card border bg-surface px-4 py-3.5 transition-colors hover:border-accent/40', focused ? 'border-accent ring-1 ring-accent' : 'border-line')}>
      <input type="checkbox" id={id} checked={on} onChange={onToggle} disabled={busy} className="mt-0.5 h-5 w-5 shrink-0 accent-accent" aria-describedby={`${id}-why`} />
      {c.thumbUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={c.thumbUrl} alt="" loading="lazy" className="hidden h-[52px] w-[92px] shrink-0 rounded-ctl bg-surface-3 object-cover sm:block" />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor={id} className="cursor-pointer text-[15px] font-semibold leading-snug [overflow-wrap:anywhere]">{c.title}</label>
          <span id={`${id}-why`} className="text-sm text-fg-2 [overflow-wrap:anywhere]">{c.reason}</span>
          {c.makeStatus === 'made' && c.video && (
            <span className="flex flex-wrap items-center gap-2 text-sm"><Badge tone="ok">Made</Badge>
              <Link href={`/projects/${c.video.projectId}/videos/${c.video.id}`} className="text-accent underline">Open video</Link></span>
          )}
          {busy && <span className="flex items-center gap-2 text-sm text-info" role="status"><Badge tone="info">{c.makeStatus === 'queued' ? 'Queued' : 'Making…'}</Badge></span>}
          {c.makeStatus === 'failed' && <span className="text-sm text-bad"><Badge tone="bad">Failed</Badge> {c.makeError}</span>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 sm:w-[132px] sm:flex-col sm:items-end">
          <span className="font-mono text-xs text-fg-3">{fmtTime(c.startMs)} · {Math.round((c.endMs - c.startMs) / 1000)} s</span>
          <span className="flex items-center gap-2" title={`${tone.label} moment`}>
            <span className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-3" aria-hidden><span className={cx('block h-full', tone.bar)} style={{ width: `${c.score}%` }} /></span>
            <strong className="font-mono text-sm" aria-label={`Score ${c.score} of 100`}>{c.score}</strong>
          </span>
          <Button variant="secondary" className="h-9" onClick={onPreview} aria-pressed={focused} aria-label={`Preview ${c.title}`}>Preview</Button>
        </div>
      </div>
    </div>
  );
}

/** Caption look in the preview (CSS approximation of the burned-in style). */
const CAP_CLASS: Record<CaptionStyle, string> = {
  karaoke: 'text-white [text-shadow:0_1px_3px_rgba(0,0,0,.9)] [&>b]:text-[#ffd84d]',
  word_pop: 'uppercase text-white [text-shadow:0_2px_3px_rgba(0,0,0,.9)] [&>b]:text-[#ffd84d] [&>b]:text-[1.15em]',
  highlight: 'text-white [text-shadow:0_1px_3px_rgba(0,0,0,.8)] [&>b]:rounded [&>b]:bg-[#5a46d4] [&>b]:px-1',
  bounce: 'text-white [text-shadow:0_2px_3px_rgba(0,0,0,.9)]',
  typewriter: 'font-mono text-white [text-shadow:0_1px_3px_rgba(0,0,0,.9)]',
  clean: 'rounded bg-black/60 px-1.5 py-0.5 font-semibold text-white',
};

function PreviewFrame({ s, c, frame, caption }: { s: ClipSourceDetail; c: ClipCandidateView; frame: ReframeMode; caption: CaptionStyle | 'none' }) {
  const refs = [useRef<HTMLVideoElement>(null), useRef<HTMLVideoElement>(null)];
  const [playing, setPlaying] = useState(false);
  const madeVideo = c.makeStatus === 'made' && c.video;
  const src = s.fileUrl ? `${s.fileUrl}#t=${(c.startMs / 1000).toFixed(1)},${(c.endMs / 1000).toFixed(1)}` : null;
  const words = useMemo(() => c.hook.split(/\s+/).slice(0, 5), [c.hook]);
  useEffect(() => { setPlaying(false); refs.forEach((r) => r.current?.pause()); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [c.id, frame]);

  const toggle = () => {
    const vids = refs.map((r) => r.current).filter((v): v is HTMLVideoElement => !!v);
    if (!vids.length) return;
    if (playing) { vids.forEach((v) => v.pause()); setPlaying(false); return; }
    vids.forEach((v, k) => {
      if (v.currentTime < c.startMs / 1000 || v.currentTime >= c.endMs / 1000 - 0.2) v.currentTime = c.startMs / 1000;
      v.muted = k > 0; // one sound track
      void v.play().catch(() => setPlaying(false));
    });
    setPlaying(true);
  };
  const onTime = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    if (e.currentTarget.currentTime >= c.endMs / 1000) { refs.forEach((r) => r.current?.pause()); setPlaying(false); }
  };
  const video = (k: number, pos: string, cls: string) => src && (
    <video key={`${c.id}-${k}`} ref={refs[k]} src={src} poster={c.thumbUrl ?? undefined} preload="metadata" playsInline onTimeUpdate={onTime} onEnded={() => setPlaying(false)}
      className={cx('absolute inset-x-0 w-full object-cover', cls)} style={{ objectPosition: pos }} aria-hidden />
  );

  return (
    <div className="flex flex-wrap items-start gap-4">
      <div className="relative aspect-[9/16] w-[150px] shrink-0 overflow-hidden rounded-xl bg-[#1c1c22] sm:w-[168px]">
        {frame === 'split' ? (<>{video(0, 'left center', 'top-0 h-1/2')}{video(1, 'right center', 'top-1/2 h-1/2')}</>) : video(0, 'center', 'inset-y-0 h-full')}
        {!src && c.thumbUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={c.thumbUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
        )}
        {caption !== 'none' && (
          <span className={cx('pointer-events-none absolute inset-x-2.5 bottom-9 text-center text-[13px] font-extrabold leading-tight', CAP_CLASS[caption])}>
            {words.map((w, k) => (k === 1 ? <b key={k}>{w} </b> : <span key={k}>{w} </span>))}
          </span>
        )}
        {src && (
          <button type="button" onClick={toggle} aria-label={playing ? 'Pause the preview' : `Play the preview of ${c.title}`}
            className="absolute inset-0 grid place-items-center bg-black/0 text-white transition-colors hover:bg-black/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-white">
            {!playing && <span className="grid h-11 w-11 place-items-center rounded-full bg-black/55"><Icon name="play" className="h-5 w-5" /></span>}
          </button>
        )}
      </div>
      <div className="flex min-w-[160px] flex-1 flex-col gap-2">
        <strong className="text-base leading-snug [overflow-wrap:anywhere]">{c.title}</strong>
        <span className="font-mono text-xs text-fg-3">{fmtTime(c.startMs)}–{fmtTime(c.endMs)} · {Math.round((c.endMs - c.startMs) / 1000)} s</span>
        {c.excerpt && <p className="line-clamp-5 text-sm leading-relaxed text-fg-2 [overflow-wrap:anywhere]">“{c.excerpt}”</p>}
        <p className="text-xs leading-5 text-fg-3">Cut on sentence ends. {frame === 'track' ? 'The final cut follows whoever is moving or talking.' : frame === 'split' ? 'Left half on top, right half below.' : 'A fixed crop from the middle.'}</p>
        {madeVideo && <Link href={`/projects/${c.video!.projectId}/videos/${c.video!.id}`} className="text-sm text-accent underline">Open the made short</Link>}
      </div>
    </div>
  );
}
