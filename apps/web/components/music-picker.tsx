'use client';
// FR-REN-02 music swap: pick this video's track from the generated library (or "brand default": the brand kit's music
// style decides). Saved on the video right away; the next render uses it.
import { MUSIC_TRACKS, type MusicTrack } from '@cf/shared';
import { useState } from 'react';
import { useUpdateVideo, useVideoDetail } from '../lib/videos';
import { ErrorBanner, Select } from './ui';

export function MusicPicker({ videoId, projectId, disabled }: { videoId: string; projectId: string; disabled?: boolean }) {
  const video = useVideoDetail(videoId);
  const update = useUpdateVideo(videoId, projectId);
  const [checking, setChecking] = useState(false);
  const saving = checking || update.isPending;
  const v = video.data?.data;
  const value = v?.music ?? '';
  const look = v?.projectLook ?? null; // docs/27 phase D: the approved project look sets the default
  const lookLabel = look ? MUSIC_TRACKS.find((t) => t.id === look.music)?.label ?? look.music : null;
  const hint = MUSIC_TRACKS.find((t) => t.id === value)?.hint ?? (look ? `The project look (v${look.version}) decides` : 'The brand kit’s music style decides');
  return (
    <div className="space-y-1">
      <label className="flex flex-wrap items-center gap-2 text-sm text-fg-2">
        Music
        <Select aria-label="Music track" className="h-8 w-auto py-0 text-sm" value={value} disabled={!v || disabled || saving}
          onChange={async (e) => {
            const music = (e.target.value || null) as MusicTrack | null;
            // A render moves the video's status (and its version) on: save against the current one.
            setChecking(true);
            const fresh = (await video.refetch().finally(() => setChecking(false))).data?.data;
            if (fresh) update.mutate({ body: { music }, version: fresh.version });
          }}>
          <option value="">{lookLabel ? `Project look: ${lookLabel}` : 'Brand default'}</option>
          {MUSIC_TRACKS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </Select>
        <span className="text-xs text-fg-3">{saving ? 'Saving…' : `${hint}. Applies on the next render.`}</span>
      </label>
      <ErrorBanner error={update.error} />
    </div>
  );
}
