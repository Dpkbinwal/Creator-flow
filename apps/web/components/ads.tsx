'use client';
// Product to ad (docs/38 §3.3) building blocks: toggle chips, the 9:16 variant preview, a variant card and the intake form.
import Link from 'next/link';
import { useState } from 'react';
import { AD_ANGLE_LABELS, type AdAngle, type AdVariantView, type BriefImage } from '@cf/shared';
import { Icon } from './icons';
import { cx } from './list-kit';
import { Badge } from './ui';

/** A pill toggle (angles, length). aria-pressed carries the state for screen readers. */
export function Chip({ on, onClick, children, disabled, label }: { on: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button" aria-pressed={on} aria-label={label} disabled={disabled} onClick={onClick}
      className={cx(
        'inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        on ? 'border-ink bg-ink text-ink-fg' : 'border-line-2 bg-surface text-fg hover:bg-surface-2',
      )}
    >
      {on && <Icon name="check" className="h-3.5 w-3.5" />}
      {children}
    </button>
  );
}

/** Each angle's preview tint (theme tokens, so it reads in light and dark). */
export const ANGLE_TINT: Record<AdAngle, string> = {
  problem: 'bg-warn-soft', story: 'bg-accent-soft', unboxing: 'bg-ok-soft', compare: 'bg-info-soft', offer: 'bg-bad-soft',
};

/** The 9:16 cover: the product photo of the first photo scene over the angle's tint, with the cover text. */
export function AdPreview({ v, images, className }: { v: AdVariantView; images: BriefImage[]; className?: string }) {
  const first = v.lines.find((l) => l.imageIndex !== null);
  const img = first && first.imageIndex !== null ? images[first.imageIndex] : undefined;
  return (
    <div className={cx('relative aspect-[9/16] shrink-0 overflow-hidden rounded-[10px]', ANGLE_TINT[v.angle], className)} aria-hidden>
      {img ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={img.url} alt="" className="absolute inset-0 h-full w-full object-cover" loading="lazy" />
      ) : (
        <span className="absolute inset-0 grid place-items-center text-fg-3"><Icon name="image" className="h-6 w-6" /></span>
      )}
      <span className="absolute inset-x-0 top-0 h-1/3 bg-gradient-to-b from-black/35 to-transparent" />
      <span className="absolute left-1.5 top-1.5 rounded bg-black/55 px-1 font-mono text-[9px] font-semibold text-white">{v.lengthSec}s</span>
      <span className="absolute inset-x-1.5 bottom-2.5 rounded bg-white px-1 py-0.5 text-[10px] font-extrabold uppercase leading-tight text-[#111113]">{v.cover}</span>
    </div>
  );
}

export function VariantCard({ v, images, canEdit, busy, onKeep, onRemake, projectId }: {
  v: AdVariantView; images: BriefImage[]; canEdit: boolean; busy: boolean; projectId: string | null;
  onKeep: (kept: boolean) => void; onRemake: () => void;
}) {
  const [open, setOpen] = useState(false);
  const made = !!v.videoId;
  return (
    <article
      aria-label={`${AD_ANGLE_LABELS[v.angle]} variant: ${v.hook}`}
      className={cx('flex min-w-0 flex-col gap-3 rounded-card border bg-surface p-3.5 transition-colors', v.kept || made ? 'border-ok' : 'border-line')}
    >
      <div className="flex min-w-0 gap-3.5">
        <AdPreview v={v} images={images} className="w-24" />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="font-mono text-[11px] uppercase tracking-[0.04em] text-accent">{AD_ANGLE_LABELS[v.angle]}</span>
          <strong className="break-words text-base font-semibold leading-snug">{v.hook}</strong>
          <span className="text-sm text-fg-3">{v.style}</span>
          <div className="flex flex-wrap gap-1.5">
            {v.angle === 'story' && (v.dramatised ? <Badge tone="warn">Dramatisation</Badge> : <Badge tone="ok">Real review</Badge>)}
            {made && <Badge tone="ok">Video made</Badge>}
          </div>
          <div className="mt-auto flex flex-wrap gap-2 pt-1">
            {made ? (
              <>
                <Link href={projectId ? `/projects/${projectId}/videos/${v.videoId}` : `/runs/${v.runId ?? ''}`} className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line-2 px-3.5 text-sm font-medium hover:bg-surface-2">
                  Open video <Icon name="chevron" className="h-3.5 w-3.5" />
                </Link>
                {v.runId && <Link href={`/runs/${v.runId}`} className="inline-flex min-h-10 items-center rounded-full px-2 text-sm text-fg-2 hover:text-fg">Run</Link>}
              </>
            ) : (
              <>
                <Chip on={v.kept} disabled={!canEdit} onClick={() => onKeep(!v.kept)} label={v.kept ? `Kept: ${v.hook}` : `Keep: ${v.hook}`}>{v.kept ? 'Kept' : 'Keep'}</Chip>
                <button
                  type="button" disabled={!canEdit || busy} onClick={onRemake}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line-2 bg-surface px-3.5 text-sm font-medium hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Icon name="retry" className={cx('h-3.5 w-3.5', busy && 'animate-spin')} />{busy ? 'Remaking' : 'Remake'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
      <button type="button" aria-expanded={open} onClick={() => setOpen((x) => !x)} className="flex items-center gap-1.5 self-start rounded-ctl px-1 text-sm text-fg-2 hover:text-fg">
        <Icon name="chevron" className={cx('h-3.5 w-3.5 transition-transform', open && 'rotate-90')} />Script · {v.lines.length} scenes
      </button>
      {open && (
        <ol className="flex flex-col gap-2 border-t border-line pt-2.5">
          {v.lines.map((l, k) => {
            const img = l.imageIndex !== null ? images[l.imageIndex] : undefined;
            return (
              <li key={k} className="flex gap-2.5 text-sm">
                <span className={cx('relative grid h-12 w-[27px] shrink-0 place-items-center overflow-hidden rounded-[5px]', ANGLE_TINT[v.angle])}>
                  {img ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={img.url} alt="" className="absolute inset-0 h-full w-full object-cover" loading="lazy" />
                  ) : <Icon name="spark" className="h-3 w-3 text-fg-3" />}
                </span>
                <span className="min-w-0">
                  <span className="block break-words text-fg">{l.text}</span>
                  <span className="block text-xs text-fg-3">{img ? `Product photo ${l.imageIndex! + 1}` : 'Drawn by the pipeline'} · “{l.caption}”</span>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </article>
  );
}

/** A placeholder card while variants are written. */
export function VariantSkeleton() {
  return (
    <div className="flex gap-3.5 rounded-card border border-line bg-surface p-3.5" aria-hidden>
      <span className="aspect-[9/16] w-24 animate-pulse rounded-[10px] bg-surface-2" />
      <span className="flex flex-1 flex-col gap-2 pt-1">
        <span className="h-3 w-20 animate-pulse rounded bg-surface-2" />
        <span className="h-4 w-full animate-pulse rounded bg-surface-2" />
        <span className="h-4 w-3/4 animate-pulse rounded bg-surface-2" />
        <span className="h-3 w-24 animate-pulse rounded bg-surface-2" />
      </span>
    </div>
  );
}
