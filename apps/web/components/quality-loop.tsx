'use client';
// docs/34 Phase 5 on the video page: the creator's own voice, the post kit of the newest render, and the style lock
// (make one pilot, then lock its look for the rest of the series).
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { OWN_VOICE_MIME, VIDEO_STYLES, type PostKitView, type StyleLockView, type VideoDetail } from '@cf/shared';
import { api, getCsrf } from '../lib/api';
import { vk } from '../lib/videos';
import { Icon } from './icons';
import { Badge, Button, Card } from './ui';

const styleLabel = (id: string | null) => (id ? VIDEO_STYLES.find((s) => s.id === id)?.label ?? id : 'No named style');
const VOICE_MAX = 50 * 1024 * 1024;

/** The creator's own recording replaces the synthetic voice-over on the next run (aligned for captions, no credits). */
export function OwnVoiceCard({ v, projectId, locked }: { v: VideoDetail; projectId: string; locked: boolean }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save(assetId: string | null) {
    const r = await api<VideoDetail>(`/videos/${v.id}/own-voice`, { method: 'PUT', body: { assetId } });
    qc.setQueryData(vk.one(v.id), r);
  }
  async function upload(file: File) {
    setProblem(null);
    if (!(OWN_VOICE_MIME as readonly string[]).includes(file.type)) return setProblem('Use an MP3, WAV or M4A recording.');
    if (file.size > VOICE_MAX) return setProblem('The recording is larger than 50 MB.');
    setBusy(true);
    try {
      const qs = new URLSearchParams({ filename: file.name.slice(0, 200), projectId });
      const csrf = getCsrf();
      const r = await fetch(`/api/v1/media/uploads?${qs}`, {
        method: 'POST', body: file, credentials: 'include',
        headers: { 'Content-Type': file.type, Accept: 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) },
      });
      const body = await r.json().catch(() => null) as { id?: string; error?: { message?: string } } | null;
      if (!r.ok || !body?.id) throw new Error(body?.error?.message ?? `Upload failed (${r.status}).`);
      await save(body.id);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }
  async function clear() {
    setBusy(true);
    setProblem(null);
    try { await save(null); } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <Card className="p-5" data-testid="own-voice">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-semibold tracking-tight"><Icon name="mic" className="h-4 w-4" />Your own voice</h2>
          <p className="mt-0.5 text-sm text-fg-3">Record the script on your phone and upload it. The next run uses it instead of the AI voice and times the captions to it. No credits.</p>
        </div>
        <span className="shrink-0 whitespace-nowrap">{v.ownVoice ? <Badge tone="ok">In use</Badge> : <Badge>AI voice</Badge>}</span>
      </div>
      {v.ownVoice && (
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <audio controls src={v.ownVoice.url} className="mt-3 w-full" aria-label="Your recording" />
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <input ref={input} type="file" accept={OWN_VOICE_MIME.join(',')} className="sr-only" aria-label="Upload your recording" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
        <Button type="button" variant="secondary" disabled={busy || locked} onClick={() => input.current?.click()}>
          <Icon name="upload" className="h-4 w-4" />{busy ? 'Working…' : v.ownVoice ? 'Replace recording' : 'Upload recording'}
        </Button>
        {v.ownVoice && <Button type="button" variant="ghost" disabled={busy || locked} onClick={() => void clear()}>Use the AI voice</Button>}
      </div>
      {problem && <p role="alert" className="mt-2 text-sm text-bad">{problem}</p>}
    </Card>
  );
}

/** Caption, 3–5 hashtags, a cover line and the cover frame for the newest render; the Publish form starts from it. */
export function PostKitCard({ videoId, hasRender }: { videoId: string; hasRender: boolean }) {
  const qc = useQueryClient();
  const key = ['post-kit', videoId] as const;
  const kit = useQuery({ queryKey: key, enabled: hasRender, queryFn: async () => (await api<{ kit: PostKitView | null }>(`/videos/${videoId}/post-kit`)).data.kit });
  const make = useMutation({
    mutationFn: async () => (await api<{ kit: PostKitView }>(`/videos/${videoId}/post-kit`, { method: 'POST' })).data.kit,
    onSuccess: (k) => qc.setQueryData(key, k),
  });
  const [copied, setCopied] = useState(false);
  const k = kit.data ?? null;
  const copy = async () => {
    if (!k) return;
    await navigator.clipboard?.writeText(`${k.caption}\n\n${k.hashtags.join(' ')}`).catch(() => null);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <Card className="p-5" data-testid="post-kit">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-semibold tracking-tight"><Icon name="share" className="h-4 w-4" />Post kit</h2>
          <p className="mt-0.5 text-sm text-fg-3">{hasRender ? 'What to post with this video. Publishing starts from it.' : 'Render the video first.'}</p>
        </div>
        {k && <span className="shrink-0 whitespace-nowrap"><Badge tone="info">v{k.version}</Badge></span>}
      </div>
      {k && (
        <div className="mt-3 grid gap-3 sm:grid-cols-[96px_minmax(0,1fr)]">
          {k.coverUrl ? (
            <div className="relative aspect-[9/16] w-24 overflow-hidden rounded-ctl border border-line bg-surface-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={k.coverUrl} alt="Cover frame" className="h-full w-full object-cover" />
              <span className="absolute inset-x-1 top-[38%] rounded bg-black/60 px-1 py-0.5 text-center text-[10px] font-bold leading-tight text-white">{k.coverLine}</span>
            </div>
          ) : <span />}
          <div className="min-w-0 space-y-2">
            <p className="whitespace-pre-line break-words text-sm">{k.caption}</p>
            <p className="flex flex-wrap gap-1">{k.hashtags.map((h) => <span key={h} className="rounded-full bg-surface-2 px-2 py-0.5 text-xs text-fg-2">{h}</span>)}</p>
            <p className="text-xs text-fg-3">Cover line: <span className="font-medium text-fg-2">{k.coverLine}</span>{k.simulated ? ' · simulated' : ''}</p>
          </div>
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant={k ? 'secondary' : 'primary'} disabled={!hasRender || make.isPending} onClick={() => make.mutate()}>
          <Icon name="spark" className="h-4 w-4" />{make.isPending ? 'Writing…' : k ? 'Write again' : 'Write the post kit'}
        </Button>
        {k && <Button type="button" variant="ghost" onClick={() => void copy()}><Icon name="copy" className="h-4 w-4" />{copied ? 'Copied' : 'Copy caption'}</Button>}
      </div>
      {make.error && <p role="alert" className="mt-2 text-sm text-bad">{(make.error as Error).message}</p>}
    </Card>
  );
}

export const useStyleLock = (projectId: string) =>
  useQuery({ queryKey: ['style-lock', projectId], queryFn: async () => (await api<{ lock: StyleLockView | null }>(`/projects/${projectId}/style-lock`)).data.lock });

/** Pilot → series: lock the project's look to this finished video (or show the lock and let an admin release it). */
export function StyleLockCard({ projectId, videoId, hasRender, canEdit }: { projectId: string; videoId?: string; hasRender?: boolean; canEdit: boolean }) {
  const qc = useQueryClient();
  const lock = useStyleLock(projectId);
  const done = (l: StyleLockView | null) => {
    qc.setQueryData(['style-lock', projectId], l);
    qc.invalidateQueries({ queryKey: ['video'] });
  };
  const set = useMutation({ mutationFn: async () => (await api<{ lock: StyleLockView }>(`/projects/${projectId}/style-lock`, { method: 'POST', body: { videoId } })).data.lock, onSuccess: done });
  const unset = useMutation({ mutationFn: async () => { await api(`/projects/${projectId}/style-lock`, { method: 'DELETE' }); return null; }, onSuccess: done });
  const l = lock.data ?? null;
  const isPilot = !!l && l.pilotVideoId === videoId;
  return (
    <Card className="p-5" data-testid="style-lock">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-semibold tracking-tight"><Icon name="lock" className="h-4 w-4" />Series look</h2>
          <p className="mt-0.5 text-sm text-fg-3">
            {l ? `Locked to “${l.pilotTitle}”${l.pilotVersion ? ` v${l.pilotVersion}` : ''}. New videos in this project reuse its style, character and captions unless they pick their own style.`
              : 'Make one video first. When you like it, lock its look so every other video in the project matches.'}
          </p>
        </div>
        <span className="shrink-0 whitespace-nowrap">{l ? <Badge tone="ok">Locked</Badge> : <Badge>Not locked</Badge>}</span>
      </div>
      {l && (
        <div className="mt-3 flex items-center gap-3">
          {l.characterRefUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={l.characterRefUrl} alt="Locked character" className="h-16 w-12 shrink-0 rounded-ctl border border-line object-cover" />
          )}
          <dl className="grid min-w-0 flex-1 gap-0.5 text-sm">
            <div className="flex gap-2"><dt className="text-fg-3">Style</dt><dd className="font-medium">{styleLabel(l.style)}{l.qualityTier ? ` · ${l.qualityTier}` : ''}</dd></div>
            {l.captionStyle && <div className="flex gap-2"><dt className="text-fg-3">Captions</dt><dd>{l.captionStyle.replace('_', ' ')}</dd></div>}
            {l.character && <div className="flex min-w-0 gap-2"><dt className="shrink-0 text-fg-3">Character</dt><dd className="min-w-0 truncate" title={l.character}>{l.character}</dd></div>}
          </dl>
        </div>
      )}
      {canEdit && (
        <div className="mt-3 flex flex-wrap gap-2">
          {videoId && !isPilot && (
            <Button type="button" variant={l ? 'secondary' : 'primary'} disabled={!hasRender || set.isPending} onClick={() => set.mutate()} title={hasRender ? undefined : 'Render this video first'}>
              <Icon name="lock" className="h-4 w-4" />{set.isPending ? 'Locking…' : l ? 'Lock to this video instead' : 'Lock this look for the series'}
            </Button>
          )}
          {l && <Button type="button" variant="ghost" disabled={unset.isPending} onClick={() => unset.mutate()}>Unlock</Button>}
        </div>
      )}
      {(set.error || unset.error) && <p role="alert" className="mt-2 text-sm text-bad">{((set.error ?? unset.error) as Error).message}</p>}
    </Card>
  );
}
