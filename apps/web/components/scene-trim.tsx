'use client';
// FR-REN-02 trim: cut the start and/or end of each scene's clip. Saved on the video (versioned), then only the final
// assembly re-renders (Edit & render "regenerate"): scenes, voice and captions are not made again. The voice keeps its
// timing; later scenes move up, and the last picture holds if the scenes end before the voice.
import { useEffect, useState } from 'react';
import type { SceneTrim } from '@cf/shared';
import { useUpdateVideo, useVideoDetail } from '../lib/videos';
import { Dialog } from './dialog';
import { Icon } from './icons';
import { Button, ErrorBanner } from './ui';

type Row = { sceneNo: number; durationMs: number; start: string; end: string };
const MIN_KEEP_MS = 500;
const toS = (ms: number) => (ms ? (ms / 1000).toFixed(1) : '');
const toMs = (s: string) => Math.max(0, Math.round((Number(s) || 0) * 1000));

export function SceneTrimButton({ videoId, projectId, scenes, disabled, onSaved }: {
  videoId: string; projectId: string; scenes: { sceneNo: number; durationMs: number }[]; disabled?: boolean;
  /** Called after the trims are saved: the caller re-renders the final assembly. */
  onSaved: () => void;
}) {
  const video = useVideoDetail(videoId);
  const update = useUpdateVideo(videoId, projectId);
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const saved = video.data?.data.sceneTrims ?? [];
  const trimmed = saved.filter((t) => t.startMs || t.endMs).length;

  useEffect(() => {
    if (!open) return;
    setRows(scenes.map((s) => {
      const t = saved.find((x) => x.sceneNo === s.sceneNo);
      return { sceneNo: s.sceneNo, durationMs: s.durationMs, start: toS(t?.startMs ?? 0), end: toS(t?.endMs ?? 0) };
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const problems = rows.map((r) => (toMs(r.start) + toMs(r.end) > r.durationMs - MIN_KEEP_MS ? `Scene ${r.sceneNo}: keep at least ${MIN_KEEP_MS / 1000} s` : null));
  const bad = problems.some(Boolean);
  const save = async () => {
    if (bad) return;
    // A render moves the video's status (and so its version) on: always save against the current one.
    const v = (await video.refetch()).data?.data;
    if (!v) return;
    const sceneTrims: SceneTrim[] = rows.map((r) => ({ sceneNo: r.sceneNo, startMs: toMs(r.start), endMs: toMs(r.end) })).filter((t) => t.startMs || t.endMs);
    update.mutate({ body: { sceneTrims }, version: v.version }, { onSuccess: () => { setOpen(false); onSaved(); } });
  };

  return (
    <>
      <Button variant="secondary" disabled={disabled || !video.data} onClick={() => { update.reset(); setOpen(true); }}>
        <Icon name="sliders" className="h-4 w-4" />Trim scenes{trimmed ? ` (${trimmed})` : ''}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Trim scenes" wide
        footer={<><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button disabled={bad || update.isPending} onClick={() => void save()}>{update.isPending ? 'Saving…' : 'Save and re-render'}</Button></>}>
        <p className="mb-3 text-sm text-fg-2">Cut seconds from the start or end of a scene’s clip. Only the final video is rendered again; the voice keeps its timing and later scenes move up.</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-fg-3"><th className="py-1 pr-3 font-normal">Scene</th><th className="py-1 pr-3 font-normal">Length</th><th className="py-1 pr-3 font-normal">Cut from start (s)</th><th className="py-1 pr-3 font-normal">Cut from end (s)</th><th className="py-1 font-normal">Kept</th></tr></thead>
            <tbody>
              {rows.map((r, i) => {
                const kept = r.durationMs - toMs(r.start) - toMs(r.end);
                const set = (p: Partial<Row>) => setRows((xs) => xs.map((x, k) => (k === i ? { ...x, ...p } : x)));
                return (
                  <tr key={r.sceneNo} className="border-t border-line">
                    <td className="py-1.5 pr-3 font-medium">S{r.sceneNo}</td>
                    <td className="py-1.5 pr-3 font-mono text-xs text-fg-2">{(r.durationMs / 1000).toFixed(1)} s</td>
                    <td className="py-1.5 pr-3"><input type="number" min="0" step="0.1" inputMode="decimal" value={r.start} onChange={(e) => set({ start: e.target.value })} aria-label={`Scene ${r.sceneNo}: cut from start, seconds`} className="h-8 w-20 rounded-ctl border border-line-2 bg-surface px-2" /></td>
                    <td className="py-1.5 pr-3"><input type="number" min="0" step="0.1" inputMode="decimal" value={r.end} onChange={(e) => set({ end: e.target.value })} aria-label={`Scene ${r.sceneNo}: cut from end, seconds`} className="h-8 w-20 rounded-ctl border border-line-2 bg-surface px-2" /></td>
                    <td className={`py-1.5 font-mono text-xs ${problems[i] ? 'text-bad' : 'text-fg-2'}`}>{(Math.max(0, kept) / 1000).toFixed(1)} s</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {problems.filter(Boolean).map((p) => <p key={p} role="alert" className="mt-2 text-sm text-bad">{p}</p>)}
        <ErrorBanner error={update.error} />
      </Dialog>
    </>
  );
}
