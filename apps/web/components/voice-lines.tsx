'use client';
// FR-VO-03: the voice-over line by line (one line per script scene), each with "Regenerate line": only that line is
// spoken again and joined back into the track (a new voice version); the rest of the take is kept. The video uses it
// after the next Edit & render.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { VOICES } from '@cf/shared';
import { api, type VoiceView } from '../lib/api';
import { ck } from '../lib/content';
import { useScope } from '../lib/video-scope';
import { Icon } from './icons';
import { cx } from './list-kit';
import { Button, ErrorBanner } from './ui';

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`;

export function VoiceLines({ projectId, track, disabled }: { projectId: string; track: VoiceView; disabled?: boolean }) {
  const s = useScope(projectId);
  const qc = useQueryClient();
  const [done, setDone] = useState<number | null>(null);
  const regen = useMutation({
    mutationFn: async (lineNo: number) => (await api<VoiceView>(`${s.api}/voice/lines/${lineNo}/regenerate`, { method: 'POST' })).data,
    onSuccess: (v, lineNo) => {
      qc.setQueryData(ck.voice(s.sid), v);
      void qc.invalidateQueries({ queryKey: ck.all(s.sid) });
      setDone(lineNo);
    },
  });
  if (!track.lines?.length) return null;
  // docs/37 phase B: a story chapter can have several voices; then each line shows whose voice speaks it.
  const multi = new Set(track.lines.map((l) => l.voice ?? track.voice)).size > 1;
  const voiceLabel = (v: string) => VOICES.find((x) => x.id === v)?.label ?? v;
  return (
    <section className="mt-5" aria-label="Voice-over lines">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">Lines</h3>
        <p className="text-xs text-fg-3">Not happy with one line? Speak just that line again; the rest of the take stays.</p>
      </div>
      {done !== null && !regen.isPending && !regen.error && (
        <p role="status" className="mb-2 rounded-ctl border border-ok/30 bg-ok-soft px-3 py-2 text-sm">
          Line {done} was spoken again (voice v{track.version}). Re-render the video (AI Video Studio → Re-render) to use it.
        </p>
      )}
      <ErrorBanner error={regen.error} />
      <ol className="divide-y divide-line rounded-ctl border border-line">
        {track.lines.map((l) => {
          const busy = regen.isPending && regen.variables === l.lineNo;
          return (
            <li key={l.lineNo} className="flex flex-wrap items-start gap-x-3 gap-y-2 px-3 py-2.5">
              <span className="mt-0.5 w-6 shrink-0 font-mono text-xs text-fg-3">{l.lineNo}</span>
              <span className="min-w-[200px] flex-1 text-sm">{l.text}</span>
              {multi && <span className={cx('mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-xs', (l.voice ?? track.voice) === track.voice ? 'bg-surface-2 text-fg-2' : 'bg-accent-soft text-accent')} title="The voice that speaks this line">{voiceLabel(l.voice ?? track.voice)}</span>}
              <span className="mt-0.5 shrink-0 font-mono text-xs text-fg-3">{clock(l.startMs)}–{clock(l.endMs)}</span>
              <Button variant="ghost" className="h-7 shrink-0 px-2 text-xs" disabled={disabled || regen.isPending} onClick={() => regen.mutate(l.lineNo)} aria-label={`Regenerate line ${l.lineNo}`}>
                <Icon name="retry" className="h-3.5 w-3.5" />{busy ? 'Speaking…' : 'Regenerate line'}
              </Button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
