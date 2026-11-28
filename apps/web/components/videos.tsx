'use client';
// Videos inside a project (docs/23, ADR-013): the project page's video list, the "New video" dialog and a video's
// own settings (each one either the video's own value or "Same as project").
import { SCRIPT_LANGUAGES, type VideoDetail, type VideoStatus, type VideoSummary } from '@cf/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { ApiError, type Project } from '../lib/api';
import { fmtUsd } from '../lib/content';
import { useCreateVideo, useUpdateVideo, useVideos, useWithdrawVideo, VIDEO_STATUS } from '../lib/videos';
import { confirmDialog } from './confirm';
import { Dialog } from './dialog';
import { Icon } from './icons';
import { cx, fmtAgo } from './list-kit';
import { PlatformMark } from './publishing';
import { ClientReviewLinkButton } from './review-link';
import { Badge, Button, Card, ErrorBanner, Field, Input, MODE_LABEL, PLATFORM_LABEL, PlatformPicker, Select, Skeleton, Textarea } from './ui';

const toLocal = (iso: string | null | undefined) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);
const fmtSlot = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function VideoStatusBadge({ status }: { status: VideoStatus }) {
  const s = VIDEO_STATUS[status];
  return <Badge tone={s.tone === 'accent' ? 'accent' : s.tone}>{s.label}</Badge>;
}

const FILTERS: { id: 'all' | 'open' | VideoStatus; label: string; match: (s: VideoStatus) => boolean }[] = [
  { id: 'all', label: 'All', match: () => true },
  { id: 'open', label: 'In progress', match: (s) => ['planned', 'producing', 'in_review', 'late', 'approved'].includes(s) },
  { id: 'scheduled', label: 'Scheduled', match: (s) => s === 'scheduled' },
  { id: 'published', label: 'Published', match: (s) => s === 'published' },
  { id: 'failed', label: 'Needs attention', match: (s) => s === 'failed' || s === 'late' },
];

/** The project page's Videos section: every video in the project, newest slot first, with a "New video" button. */
export function ProjectVideos({ project }: { project: Project }) {
  const videos = useVideos(project.id);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('all');
  const [creating, setCreating] = useState(false);
  const items = videos.data?.items ?? [];
  const shown = items.filter((v) => FILTERS.find((f) => f.id === filter)!.match(v.status)).sort((a, b) => b.seq - a.seq);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.id, items.filter((v) => f.match(v.status)).length])), [items]);

  return (
    <section aria-labelledby="videos-h">
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <div>
            <h2 id="videos-h" className="font-semibold tracking-tight">Videos <span className="font-mono text-sm font-normal text-fg-3">{items.length || ''}</span></h2>
            <p className="text-sm text-fg-3">Each video has its own script, voice, render, approval and posts. New videos use the project settings unless you change them.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <ClientReviewLinkButton project={project} />
            <Button onClick={() => setCreating(true)}><Icon name="plus" className="h-3.5 w-3.5" />New video</Button>
          </div>
        </div>
        {items.length > 1 && (
          <div role="tablist" aria-label="Filter videos" className="flex gap-1 overflow-x-auto border-b border-line px-4 py-2 [scrollbar-width:none]">
            {FILTERS.map((f) => (
              <button key={f.id} role="tab" type="button" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}
                className={cx('flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-sm', filter === f.id ? 'bg-fg text-bg' : 'text-fg-2 hover:bg-surface-2 hover:text-fg')}>
                {f.label}<span className={cx('font-mono text-xs', filter === f.id ? 'opacity-70' : 'text-fg-3')}>{counts[f.id]}</span>
              </button>
            ))}
          </div>
        )}
        {videos.isLoading ? (
          <div className="grid gap-3 p-4 sm:grid-cols-2 2xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[92px] rounded-card" />)}</div>
        ) : videos.error ? (
          <div className="p-4"><ErrorBanner error={videos.error} /></div>
        ) : shown.length ? (
          <ul className="grid gap-3 p-4 sm:grid-cols-2 2xl:grid-cols-3" aria-label="Videos">
            {shown.map((v) => <li key={v.id}><VideoCard projectId={project.id} v={v} /></li>)}
          </ul>
        ) : (
          <p className="px-5 py-8 text-center text-sm text-fg-2">No videos match this filter.</p>
        )}
      </Card>
      <NewVideoDialog project={project} open={creating} onClose={() => setCreating(false)} />
    </section>
  );
}

function VideoCard({ projectId, v }: { projectId: string; v: VideoSummary }) {
  const st = VIDEO_STATUS[v.status];
  return (
    <Link href={`/projects/${projectId}/videos/${v.id}`} aria-label={`Video #${v.seq}: ${v.title}, ${st.label}`}
      className={cx('group flex h-full gap-3 rounded-card border bg-surface p-2.5 transition-colors hover:bg-surface-2', v.status === 'late' || v.status === 'failed' ? 'border-bad/40' : 'border-line')}>
      <span className="relative grid h-[72px] w-[42px] shrink-0 place-items-center overflow-hidden rounded-[6px] bg-surface-3 text-fg-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {v.thumbUrl ? <img src={v.thumbUrl} alt="" className="h-full w-full object-cover" /> : <Icon name="video" className="h-4 w-4" />}
        {v.latestVersion && <span className="absolute bottom-0.5 right-0.5 rounded bg-black/60 px-1 font-mono text-[9px] text-white">v{v.latestVersion}</span>}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-center gap-2">
          <span className="font-mono text-xs text-fg-3">#{v.seq}</span>
          <span className="min-w-0 flex-1 truncate text-sm font-medium" title={v.title}>{v.title}</span>
        </span>
        <span className="flex flex-wrap items-center gap-1.5"><VideoStatusBadge status={v.status} />{v.origin === 'schedule' && <span className="text-xs text-fg-3">Scheduled stream</span>}</span>
        <span className="mt-auto flex items-center gap-2 text-xs text-fg-3">
          <Icon name="calendar" className="h-3 w-3" /><span className="truncate">{v.slotAt ? fmtSlot(v.slotAt) : 'No posting time'}</span>
          <span className="ml-auto flex items-center gap-0.5">{v.platforms.map((p) => <PlatformMark key={p} platform={p} size="xs" />)}</span>
        </span>
      </span>
    </Link>
  );
}

/** "New video": everything optional; empty fields follow the project. Opens the new video when created. */
export function NewVideoDialog({ project, open, onClose }: { project: Project; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const create = useCreateVideo(project.id);
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const [slot, setSlot] = useState('');
  const [length, setLength] = useState('');
  const [platforms, setPlatforms] = useState<string[] | null>(null);
  useEffect(() => { if (open) { setTitle(''); setTopic(''); setSlot(''); setLength(''); setPlatforms(null); create.reset(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const fe = create.error instanceof ApiError ? create.error.fieldErrors() : {};
  const submit = () =>
    create.mutate(
      {
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(topic.trim() ? { topic: topic.trim() } : {}),
        ...(slot ? { slotAt: fromLocal(slot) } : {}),
        ...(length ? { targetSeconds: Number(length) } : {}),
        ...(platforms ? { platforms: platforms as VideoSummary['platforms'] } : {}),
      },
      { onSuccess: (v) => { onClose(); router.push(`/projects/${project.id}/videos/${v.id}`); } },
    );
  return (
    <Dialog open={open} onClose={onClose} title="New video" footer={
      <>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={submit} disabled={create.isPending}>{create.isPending ? 'Creating…' : 'Create video'}</Button>
      </>
    }>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <p className="text-sm text-fg-2">A new video in <b className="font-medium text-fg">{project.title}</b>. Leave a field empty to use the project&apos;s setting.</p>
        <Field label="Topic" error={fe.topic} hint={project.topic ? `Project topic: ${project.topic}` : 'What this video is about. Empty = an idea from the project research.'}>
          <Textarea rows={2} maxLength={300} value={topic} placeholder="e.g. Diwali offer: 20% off all mixers this week" onChange={(e) => setTopic(e.target.value)} />
        </Field>
        <Field label="Title (optional)" error={fe.title} hint={`Empty = "${project.title} #n"`}><Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Posting time" error={fe.slotAt} hint="When it should go out"><Input type="datetime-local" value={slot} onChange={(e) => setSlot(e.target.value)} /></Field>
          <Field label="Length (seconds)" error={fe.targetSeconds} hint={`Project: ${project.targetSeconds ?? 60} s`}><Input type="number" min="15" max="180" value={length} placeholder={String(project.targetSeconds ?? 60)} onChange={(e) => setLength(e.target.value)} /></Field>
        </div>
        <Field group label="Platforms" hint={platforms ? undefined : `Same as project: ${project.platforms.map((p) => PLATFORM_LABEL[p]).join(', ') || 'none'}`}>
          <div className="space-y-2">
            <PlatformPicker value={platforms ?? project.platforms} onChange={(v) => setPlatforms(v)} />
            {platforms && <button type="button" className="text-xs text-fg-2 underline-offset-2 hover:underline" onClick={() => setPlatforms(null)}>Use the project&apos;s platforms</button>}
          </div>
        </Field>
        {!Object.keys(fe).length && <ErrorBanner error={create.error} />}
      </form>
    </Dialog>
  );
}

// ───────── a video's own settings ─────────

type Own = { title: string; topic: string; targetSeconds: string; videoMode: string; language: string; platforms: string[]; slotAt: string };
const ownOf = (v: VideoDetail): Own => {
  const has = (k: string) => v.overrides.includes(k);
  return {
    title: has('title') ? v.title : '', topic: has('topic') ? v.topic ?? '' : '', targetSeconds: has('targetSeconds') ? String(v.targetSeconds) : '',
    videoMode: has('videoMode') ? v.settings.videoMode : '', language: has('language') ? v.settings.language : '', platforms: has('platforms') ? v.platforms : [],
    slotAt: has('slotAt') ? toLocal(v.slotAt) : '',
  };
};

/**
 * A video's settings. Every field shows "Same as project" until set; clearing a field gives it back to the project.
 * Saved with If-Match (412 → reload).
 */
export function VideoSettingsCard({ v, project, etag, onReload }: { v: VideoDetail; project: Project; etag: string | null; onReload: () => void }) {
  const update = useUpdateVideo(v.id, project.id);
  const cancel = useWithdrawVideo(v.id, project.id);
  const [f, setF] = useState<Own>(() => ownOf(v));
  useEffect(() => setF(ownOf(v)), [v]);
  const base = ownOf(v);
  const dirty = JSON.stringify(f) !== JSON.stringify(base);
  const locked = ['published', 'cancelled', 'skipped'].includes(v.status);
  const fe = update.error instanceof ApiError ? update.error.fieldErrors() : {};
  const stale = update.error instanceof ApiError && update.error.status === 412;
  const version = Number(/(\d+)/.exec(etag ?? '')?.[1] ?? v.version);
  const set = (p: Partial<Own>) => { setF({ ...f, ...p }); if (update.isSuccess) update.reset(); };
  const save = () => {
    const changed = <K extends keyof Own>(k: K) => JSON.stringify(f[k]) !== JSON.stringify(base[k]);
    update.mutate({
      version,
      body: {
        ...(changed('title') ? { title: f.title.trim() || null } : {}),
        ...(changed('topic') ? { topic: f.topic.trim() || null } : {}),
        ...(changed('targetSeconds') ? { targetSeconds: f.targetSeconds ? Number(f.targetSeconds) : null } : {}),
        ...(changed('videoMode') ? { videoMode: (f.videoMode || null) as never } : {}),
        ...(changed('language') ? { language: (f.language || null) as never } : {}),
        ...(changed('platforms') ? { platforms: f.platforms as VideoSummary['platforms'] } : {}),
        ...(changed('slotAt') ? { slotAt: fromLocal(f.slotAt) } : {}),
      },
    });
  };
  const same = (text: string) => <span className="text-fg-3">Same as project · {text}</span>;

  return (
    <Card className="overflow-hidden xl:sticky xl:top-20 xl:self-start">
      <div className="border-b border-line px-5 py-3.5">
        <h2 className="font-semibold tracking-tight">Video settings</h2>
        <p className="text-sm text-fg-3">Empty fields follow the <Link href={`/projects/${project.id}`} className="underline-offset-2 hover:underline">project settings</Link>. Used by this video&apos;s next run.</p>
      </div>
      <form className="space-y-4 px-5 py-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <fieldset disabled={locked} className="space-y-4">
          <Field label="Title" error={fe.title} hint={f.title ? undefined : `Shown as "${v.title}"`}><Input value={f.title} maxLength={200} placeholder={v.title} onChange={(e) => set({ title: e.target.value })} /></Field>
          <Field label="Topic" error={fe.topic} hint={f.topic ? undefined : project.topic ? `Same as project: ${project.topic}` : 'Empty = the idea chosen in Research'}><Textarea rows={2} maxLength={300} value={f.topic} onChange={(e) => set({ topic: e.target.value })} /></Field>
          <Field label="Posting time" error={fe.slotAt} hint={f.slotAt ? undefined : v.settings.publishAt ? `Same as project: ${fmtSlot(v.settings.publishAt)}` : 'Not set'}><Input type="datetime-local" value={f.slotAt} onChange={(e) => set({ slotAt: e.target.value })} /></Field>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
            <Field label="Length (seconds)" error={fe.targetSeconds}><Input type="number" min="15" max="180" value={f.targetSeconds} placeholder={`${project.targetSeconds ?? 60} (project)`} onChange={(e) => set({ targetSeconds: e.target.value })} /></Field>
            <Field label="Video mode" error={fe.videoMode}>
              <Select value={f.videoMode} onChange={(e) => set({ videoMode: e.target.value })}>
                <option value="">Same as project ({MODE_LABEL[project.videoMode]})</option>
                {(['cheap', 'motion', 'premium'] as const).map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Language" error={fe.language}>
            <Select value={f.language} onChange={(e) => set({ language: e.target.value })}>
              <option value="">Same as project ({SCRIPT_LANGUAGES.find((l) => l.id === project.language)?.label ?? project.language})</option>
              {SCRIPT_LANGUAGES.filter((l) => l.id === 'en' || l.id === 'hi').map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
            </Select>
          </Field>
          <Field group label="Platforms" hint={f.platforms.length ? undefined : undefined}>
            <div className="space-y-2">
              {!f.platforms.length && <p className="text-sm">{same(project.platforms.map((p) => PLATFORM_LABEL[p]).join(', ') || 'none')}</p>}
              <PlatformPicker value={f.platforms.length ? f.platforms : project.platforms} onChange={(x) => set({ platforms: x })} />
              {!!f.platforms.length && <button type="button" className="text-xs text-fg-2 underline-offset-2 hover:underline" onClick={() => set({ platforms: [] })}>Use the project&apos;s platforms</button>}
            </div>
          </Field>
        </fieldset>
        {locked && <p className="rounded-ctl bg-surface-2 px-3 py-2 text-sm text-fg-2">This video is {VIDEO_STATUS[v.status].label.toLowerCase()}; its settings can no longer change.</p>}
        {stale ? (
          <div role="alert" className="rounded-ctl bg-warn-soft px-3 py-2 text-sm text-warn">
            Someone else changed this video. <button type="button" className="underline" onClick={() => { update.reset(); onReload(); }}>Reload the latest version</button>
          </div>
        ) : !Object.keys(fe).length && <ErrorBanner error={update.error} />}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={!dirty || update.isPending || locked}>{update.isPending ? 'Saving…' : 'Save video'}</Button>
          {dirty && <Button type="button" variant="ghost" onClick={() => setF(base)}>Reset</Button>}
          {dirty ? <span className="ml-auto inline-flex items-center gap-1.5 text-sm text-warn"><span className="h-1.5 w-1.5 rounded-full bg-warn" />Unsaved</span>
            : update.isSuccess && <span role="status" className="ml-auto inline-flex items-center gap-1.5 text-sm text-ok"><Icon name="check" className="h-4 w-4" />Saved</span>}
        </div>
      </form>
      {!locked && (
        <div className="border-t border-line px-5 py-3.5">
          <ErrorBanner error={cancel.error} />
          <button type="button" className="text-sm text-bad underline-offset-2 hover:underline disabled:opacity-50" disabled={cancel.isPending}
            onClick={async () => { if (await confirmDialog({ title: `Cancel video #${v.seq}?`, body: 'Its run stops, any client review link stops working, and its scheduled posts are cancelled. It will not be made or posted. Its script and renders stay in the project.', confirmLabel: 'Cancel video', cancelLabel: 'Keep it', tone: 'danger' })) cancel.mutate(); }}>
            Cancel this video
          </button>
          <p className="mt-1 text-xs text-fg-3">Not possible once a post has started going out. Updated {fmtAgo(v.updatedAt)} · AI spend {fmtUsd(v.costActual)}</p>
        </div>
      )}
    </Card>
  );
}
