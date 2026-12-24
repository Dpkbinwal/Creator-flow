'use client';
// docs/37 Story Mode: pieces shared by the story pages.
import { STORY_GENRE_LABELS, type StoryChapterState, type StoryGenre, type StoryStyle } from '@cf/shared';
import { cx } from './list-kit';
import { Badge } from './ui';

export const STYLE_INFO: Record<StoryStyle, { label: string; blurb: string; swatch: [string, string, string] }> = {
  storybook: { label: 'Storybook', blurb: 'Hand-painted, warm, for folk tales and kids', swatch: ['#e9b872', '#9a5b3c', '#3d5a40'] },
  cinematic: { label: 'Cinematic', blurb: 'Film stills with real light, for drama and history', swatch: ['#1f2933', '#c08552', '#5b7083'] },
  anime: { label: 'Anime', blurb: 'Painterly skies and clean lines', swatch: ['#7fb7e6', '#f4c6d7', '#2e4a7d'] },
  clay: { label: 'Clay', blurb: 'Tactile miniature sets', swatch: ['#d9a68a', '#7a9e7e', '#f2e3c6'] },
  ink: { label: 'Ink & wash', blurb: 'Brush strokes in an earthy palette', swatch: ['#2b2b2b', '#a39171', '#efe7d6'] },
  watercolor: { label: 'Watercolour', blurb: 'Soft, loose and gentle', swatch: ['#9ec5d6', '#e6b8a2', '#c6d8a9'] },
};

export const genreLabel = (g: string) => STORY_GENRE_LABELS[g as StoryGenre] ?? g;

export function Swatch({ style, className }: { style: StoryStyle; className?: string }) {
  const [a, b, c] = STYLE_INFO[style]?.swatch ?? ['#888', '#aaa', '#ccc'];
  return (
    <span aria-hidden className={cx('inline-flex overflow-hidden rounded-ctl border border-line', className)}>
      <span className="flex-1" style={{ background: a }} /><span className="flex-1" style={{ background: b }} /><span className="flex-1" style={{ background: c }} />
    </span>
  );
}

const STATE: Record<StoryChapterState, { label: string; tone: 'neutral' | 'info' | 'accent' | 'ok' | 'bad' }> = {
  draft: { label: 'Not produced', tone: 'neutral' },
  producing: { label: 'Producing', tone: 'info' },
  in_review: { label: 'Waiting for approval', tone: 'accent' },
  approved: { label: 'Approved', tone: 'ok' },
  failed: { label: 'Needs attention', tone: 'bad' },
};
export const stateLabel = (s: StoryChapterState) => STATE[s].label;
export function ChapterState({ state }: { state: StoryChapterState }) {
  return <Badge tone={STATE[state].tone}>{STATE[state].label}</Badge>;
}
const STATE_BAR: Record<StoryChapterState, string> = { draft: 'bg-surface-3', producing: 'bg-info', in_review: 'bg-accent', approved: 'bg-ok', failed: 'bg-bad' };

/** The story's arc: one segment per chapter, as wide as it is long, coloured by where it is in production. */
export function ArcStrip({ chapters, onPick, active }: { chapters: { chapterNo: number; title: string; estSeconds: number; state: StoryChapterState; beat: string }[]; onPick?: (no: number) => void; active?: number | null }) {
  const total = chapters.reduce((t, c) => t + c.estSeconds, 0) || 1;
  return (
    <div className="flex h-9 w-full gap-1" role="list" aria-label="Chapters">
      {chapters.map((c) => (
        <button
          key={c.chapterNo} type="button" role="listitem" onClick={() => onPick?.(c.chapterNo)}
          title={`${c.chapterNo}. ${c.title} · ${fmtDur(c.estSeconds)} · ${stateLabel(c.state)}`}
          className={cx('group relative min-w-[28px] overflow-hidden rounded-[6px] border text-left transition-colors', active === c.chapterNo ? 'border-fg' : 'border-line hover:border-line-2')}
          style={{ flexGrow: c.estSeconds / total, flexBasis: 0 }}
        >
          <span className={cx('absolute inset-x-0 bottom-0 h-1', STATE_BAR[c.state])} />
          <span className="block truncate px-2 pt-1.5 text-xs text-fg-2"><span className="font-medium text-fg">{c.chapterNo}</span> {c.title}</span>
        </button>
      ))}
    </div>
  );
}

export const fmtDur = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/** A stable colour per character id (c1, c2 …) for avatars and speaker chips. */
const CHAR_COLORS = ['#c2410c', '#0f766e', '#7c3aed', '#b45309', '#be123c', '#1d4ed8', '#4d7c0f', '#a21caf'];
export const charColor = (id: string) => (id === 'narrator' ? 'var(--fg-3, #888)' : CHAR_COLORS[(Number(id.slice(1)) - 1) % CHAR_COLORS.length] ?? '#888');
