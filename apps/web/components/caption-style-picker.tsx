'use client';
// docs/26 caption styles: pick this video's animated caption look (or "brand default": the brand kit decides). Saved on
// the video right away; the next render burns it in. The sample beside the menu loops a few words in that style.
import { CAPTION_STYLES, type CaptionStyle } from '@cf/shared';
import { useEffect, useState } from 'react';
import { useUpdateVideo, useVideoDetail } from '../lib/videos';
import { ErrorBanner, Select } from './ui';

const SAMPLE = ['Stop', 'scrolling', 'and', 'watch', 'this'];
const STEP_MS = 420;

/** A small looping sample of a caption style (CSS only, an approximation of the burned-in result). */
export function CaptionSample({ style }: { style: CaptionStyle }) {
  const [i, setI] = useState(0);
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const m = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    setReduced(!!m?.matches);
    if (m?.matches) return;
    const t = setInterval(() => setI((n) => (n + 1) % (SAMPLE.length + 2)), STEP_MS);
    return () => clearInterval(t);
  }, []);
  const active = reduced ? 1 : Math.min(i, SAMPLE.length - 1);
  const shown = style === 'word_pop' ? SAMPLE.slice(Math.floor(active / 2) * 2, Math.floor(active / 2) * 2 + 2) : SAMPLE;
  const base = 'font-bold text-white [text-shadow:0_0_2px_#000,0_1px_2px_#000]';
  return (
    <span aria-hidden className="inline-flex h-8 min-w-[9.5rem] items-center justify-center gap-1 overflow-hidden rounded-ctl bg-[#26324a] px-2 text-xs">
      {style === 'clean' ? (
        <span className="rounded bg-black/60 px-1.5 py-0.5 font-semibold text-white">{SAMPLE.join(' ')}</span>
      ) : (
        shown.map((w, k) => {
          const idx = style === 'word_pop' ? SAMPLE.indexOf(w) : k;
          const on = idx === active;
          const past = idx < active;
          const hidden = (style === 'typewriter' || style === 'bounce') && idx > active;
          return (
            <span key={`${w}-${k}`}
              className={[
                base, 'inline-block transition-all duration-150',
                style === 'word_pop' ? 'uppercase' : '',
                hidden ? 'opacity-0' : 'opacity-100',
                on && style === 'word_pop' ? 'scale-110 text-accent' : '',
                on && style === 'bounce' ? '-translate-y-0.5' : '',
                on && style === 'highlight' ? 'rounded-sm bg-accent px-0.5 text-black [text-shadow:none]' : '',
                (on || past) && style === 'karaoke' ? 'text-accent' : '',
              ].join(' ')}>
              {w}
            </span>
          );
        })
      )}
    </span>
  );
}

export function CaptionStylePicker({ videoId, projectId, disabled }: { videoId: string; projectId: string; disabled?: boolean }) {
  const video = useVideoDetail(videoId);
  const update = useUpdateVideo(videoId, projectId);
  const [checking, setChecking] = useState(false);
  const saving = checking || update.isPending;
  const v = video.data?.data;
  const value = v?.captionStyle ?? '';
  const look = v?.projectLook ?? null; // docs/27 phase D: the approved project look sets the default
  const lookLabel = look ? CAPTION_STYLES.find((t) => t.id === look.captionStyle)?.label ?? look.captionStyle : null;
  const hint = CAPTION_STYLES.find((t) => t.id === value)?.hint ?? (look ? `The project look (v${look.version}) decides` : 'The brand kit’s caption style decides');
  return (
    <div className="space-y-1">
      <label className="flex flex-wrap items-center gap-2 text-sm text-fg-2">
        Captions
        <Select aria-label="Caption style" className="h-8 w-auto py-0 text-sm" value={value} disabled={!v || disabled || saving}
          onChange={async (e) => {
            const captionStyle = (e.target.value || null) as CaptionStyle | null;
            // A render moves the video's status (and its version) on: save against the current one.
            setChecking(true);
            const fresh = (await video.refetch().finally(() => setChecking(false))).data?.data;
            if (fresh) update.mutate({ body: { captionStyle }, version: fresh.version });
          }}>
          <option value="">{lookLabel ? `Project look: ${lookLabel}` : 'Brand default'}</option>
          {CAPTION_STYLES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </Select>
        {(value || look) && <CaptionSample style={(value || look!.captionStyle) as CaptionStyle} />}
        <span className="text-xs text-fg-3">{saving ? 'Saving…' : `${hint}. Applies on the next render.`}</span>
      </label>
      <ErrorBanner error={update.error} />
    </div>
  );
}
