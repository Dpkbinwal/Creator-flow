'use client';
// FR-MED-03: use a Media Library picture or clip for one storyboard scene instead of generating its visual.
// Choosing saves a new storyboard version (like any scene edit); the Image and Video steps then reuse the asset.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type StoryboardView } from '../lib/api';
import type { MediaItemView } from '@cf/shared';
import { Icon } from './icons';
import { Button, ErrorBanner } from './ui';

type Page<T> = { items: T[]; nextCursor: string | null };
const USABLE = (m: MediaItemView) => /^(image|video)\//.test(m.mime) && !['thumbnail', 'preview', 'render'].includes(m.kind);
const KIND_LABEL: Record<string, string> = { upload: 'Upload', image: 'AI image', clip: 'Scene clip' };

export function SceneAssetPicker({ sceneId, sceneNo, currentId, onSaved, onClose }: {
  sceneId: string; sceneNo: number; currentId: string | null; onSaved: (v: StoryboardView) => void; onClose: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(currentId);
  const items = useQuery({
    queryKey: ['media', 'scene-picker'],
    queryFn: async () => (await api<Page<MediaItemView>>('/media?limit=100')).data.items.filter(USABLE)
      .sort((a, b) => Number(b.kind === 'upload') - Number(a.kind === 'upload') || b.createdAt.localeCompare(a.createdAt)),
  });
  const save = useMutation({
    mutationFn: async (assetId: string | null) => (await api<StoryboardView>(`/scenes/${sceneId}`, { method: 'PATCH', body: { assetId } })).data,
    onSuccess: (v) => { onSaved(v); onClose(); },
  });

  return (
    <div role="group" aria-label={`Media Library for scene ${sceneNo}`} className="space-y-2 rounded-ctl border border-line-2 p-3">
      <p className="text-sm font-medium text-fg-2">Use a picture or clip from the Media Library</p>
      <p className="text-xs text-fg-3">The scene uses it instead of generating an image or clip. A clip is fitted to the scene&apos;s length.</p>
      {items.isLoading && <p className="text-sm text-fg-3">Loading the library…</p>}
      <ErrorBanner error={items.error ?? save.error} />
      {items.data && items.data.length === 0 && <p className="text-sm text-fg-3">Nothing usable yet. Upload pictures or clips in the Media Library first.</p>}
      {!!items.data?.length && (
        <ul className="grid max-h-64 grid-cols-3 gap-2 overflow-y-auto pr-1" aria-label="Library items">
          {items.data.map((m) => {
            const on = picked === m.id;
            const label = `${m.name ?? KIND_LABEL[m.kind] ?? m.kind}${m.projectTitle ? `, ${m.projectTitle}` : ''}`;
            return (
              <li key={m.id}>
                <button type="button" aria-pressed={on} aria-label={label} onClick={() => setPicked(m.id)}
                  className={`relative block aspect-[9/16] w-full overflow-hidden rounded-[6px] border-2 bg-surface-3 ${on ? 'border-accent' : 'border-transparent hover:border-line-2'}`}>
                  {m.thumbUrl || m.mime.startsWith('image/')
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={m.thumbUrl ?? m.url} alt="" loading="lazy" className="h-full w-full object-cover" />
                    : <span className="grid h-full place-items-center text-fg-3"><Icon name="video" /></span>}
                  <span className="absolute inset-x-0 bottom-0 truncate bg-black/60 px-1 py-0.5 text-left text-[11px] text-white">
                    {m.mime.startsWith('video/') ? '▶ ' : ''}{KIND_LABEL[m.kind] ?? m.kind}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="h-8 text-sm" disabled={!picked || picked === currentId || save.isPending} onClick={() => save.mutate(picked)}>
          {save.isPending ? 'Saving…' : 'Use for this scene'}
        </Button>
        <Button type="button" variant="ghost" className="h-8 text-sm" onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}

/** Sets the scene back to generating its own visual. */
export function useClearSceneAsset(sceneId: string, onSaved: (v: StoryboardView) => void) {
  return useMutation({
    mutationFn: async () => (await api<StoryboardView>(`/scenes/${sceneId}`, { method: 'PATCH', body: { assetId: null } })).data,
    onSuccess: onSaved,
  });
}
