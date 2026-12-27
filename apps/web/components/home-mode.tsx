'use client';
// The app-wide mode (All · Shorts · Story · Audio) and the small kind mark shown next to projects, like a food app's
// veg / non-veg switch and dot. The switch sits on the dashboard; the sidebar's Create group, its project switcher and the
// Projects page follow the same mode. Projects carry a kind (migration 0094); the choice is remembered per browser.
import { useRef, useSyncExternalStore, type KeyboardEvent } from 'react';
import { LIVE_PROJECT_KINDS, PROJECT_KINDS, type ProjectKind } from '@cf/shared';
import { Icon, type IconName } from './icons';
import { cx } from './list-kit';

export type HomeMode = 'all' | ProjectKind;
export const HOME_MODES: readonly HomeMode[] = ['all', ...PROJECT_KINDS];
const KEY = 'cf:homeMode';

type Tone = 'neutral' | 'accent' | 'info' | 'ok';
/** Literal class names per tone (Tailwind only keeps classes it can see written out). */
export const TONE: Record<Tone, { text: string; soft: string; border: string; ring: string; glow: string; glow2: string; fill: string }> = {
  neutral: { text: 'text-fg', soft: 'bg-surface-2', border: 'border-fg-3/50', ring: 'ring-fg-3/30', glow: 'bg-accent/10', glow2: 'bg-info/10', fill: 'bg-fg-2' },
  accent: { text: 'text-accent', soft: 'bg-accent-soft', border: 'border-accent/60', ring: 'ring-accent/30', glow: 'bg-accent/15', glow2: 'bg-accent/5', fill: 'bg-accent' },
  info: { text: 'text-info', soft: 'bg-info-soft', border: 'border-info/60', ring: 'ring-info/30', glow: 'bg-info/15', glow2: 'bg-info/5', fill: 'bg-info' },
  ok: { text: 'text-ok', soft: 'bg-ok-soft', border: 'border-ok/60', ring: 'ring-ok/30', glow: 'bg-ok/15', glow2: 'bg-ok/5', fill: 'bg-ok' },
};

export interface ModeSpec {
  label: string;
  /** Spoken / tooltip name. */
  title: string;
  tone: Tone;
  soon: boolean;
  blurb: string;
  /** Pipeline strip: [key, label, icon]. */
  pipeline: [string, string, IconName][];
  /** KPI tile labels that change with the mode. */
  nouns: { projects: string; videos: string };
}

const SHORTS_PIPELINE: [string, string, IconName][] = [
  ['niche', 'Niche', 'compass'], ['research', 'Ideas', 'search'], ['script', 'Script', 'pen'], ['voice', 'Voice', 'mic'], ['video', 'Video', 'video'],
  ['edit', 'Edit', 'film'], ['qc', 'QC', 'shield'], ['approval', 'Approval', 'check'], ['publish', 'Publish', 'share'], ['analytics', 'Track', 'chart'],
];

export const MODE: Record<HomeMode, ModeSpec> = {
  all: {
    label: 'All', title: 'Everything', tone: 'neutral', soon: false,
    blurb: 'From an empty idea to a published video in one run. CreatorFlow finds a niche, writes and voices the script, generates and edits the video, checks quality, gets client approval and publishes everywhere.',
    pipeline: SHORTS_PIPELINE,
    nouns: { projects: 'Total projects', videos: 'Videos generated' },
  },
  shorts: {
    label: 'Shorts', title: 'Shorts: vertical videos', tone: 'accent', soon: false,
    blurb: 'Vertical 9:16 videos for Reels, Shorts and TikTok. One brief in: a niche, a script, a voice, a cut, client approval and a post on every platform.',
    pipeline: SHORTS_PIPELINE,
    nouns: { projects: 'Shorts projects', videos: 'Shorts generated' },
  },
  story: {
    label: 'Story', title: 'Story: long chapter videos', tone: 'info', soon: false,
    blurb: 'Long 16:9 stories told as chapter videos. Each line in its speaker’s voice, characters drawn the same way in every scene, chapters joined into one film for YouTube.',
    pipeline: [
      ['idea', 'Idea', 'spark'], ['bible', 'Story bible', 'board'], ['chapters', 'Chapters', 'layers'], ['voice', 'Voices', 'mic'], ['image', 'Draw', 'image'],
      ['video', 'Produce', 'video'], ['join', 'Join', 'film'], ['approval', 'Approval', 'check'], ['publish', 'Publish', 'share'],
    ],
    nouns: { projects: 'Stories', videos: 'Chapter videos generated' },
  },
  audio: {
    label: 'Audio', title: 'Audio: podcast-style episodes', tone: 'ok', soon: false,
    blurb: 'Podcast-style episodes from one topic: hosts in their own voices, a music bed that ducks under speech, mastered to −16 LUFS as an MP3 with chapters, plus a waveform video for YouTube.',
    pipeline: [
      ['topic', 'Topic', 'compass'], ['script', 'Script', 'pen'], ['voice', 'Voices', 'mic'], ['music', 'Music', 'volume'], ['edit', 'Master', 'sliders'],
      ['approval', 'Approval', 'check'], ['publish', 'Publish', 'share'],
    ],
    nouns: { projects: 'Episodes', videos: 'Episode renders' },
  },
};

export const isLiveKind = (k: HomeMode) => k === 'all' || LIVE_PROJECT_KINDS.includes(k);

// One shared store, so every component that reads the mode changes together (and other tabs follow via 'storage').
const listeners = new Set<() => void>();
let memory: HomeMode | null = null; // used when localStorage is unavailable (private mode)
function read(): HomeMode {
  try {
    const saved = localStorage.getItem(KEY) as HomeMode | null;
    return saved && HOME_MODES.includes(saved) ? saved : 'all';
  } catch { return memory ?? 'all'; }
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) fn(); };
  window.addEventListener('storage', onStorage);
  return () => { listeners.delete(fn); window.removeEventListener('storage', onStorage); };
}
export function setHomeMode(m: HomeMode) {
  memory = m;
  try { localStorage.setItem(KEY, m); } catch { /* private mode */ }
  listeners.forEach((fn) => fn());
}

/** The remembered mode. All on the server and on first paint, then the browser's choice; shared app-wide. */
export function useHomeMode(): [HomeMode, (m: HomeMode) => void] {
  const mode = useSyncExternalStore(subscribe, read, () => 'all' as HomeMode);
  return [mode, setHomeMode];
}

/** Whether a project of this kind belongs in the mode (projects from before migration 0094 count as shorts). */
export const inHomeMode = (mode: HomeMode, kind: ProjectKind | undefined) => mode === 'all' || (kind ?? 'shorts') === mode;

/**
 * The kind mark, like the veg dot: a square outline in the kind's colour holding its shape (a tall bar for 9:16 shorts,
 * a wide bar for 16:9 stories, a dot for audio), so it reads without colour too.
 */
export function KindMark({ kind, className, title }: { kind: ProjectKind; className?: string; title?: string | false }) {
  const t = TONE[MODE[kind].tone];
  const label = title === false ? undefined : title ?? MODE[kind].label;
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      title={label}
      data-kind={kind}
      className={cx('inline-grid h-3.5 w-3.5 shrink-0 place-items-center rounded-[3px] border-[1.5px]', t.border, className)}
    >
      <span className={cx(t.fill, kind === 'shorts' ? 'h-[7px] w-[4px] rounded-[1px]' : kind === 'story' ? 'h-[4px] w-[7px] rounded-[1px]' : 'h-[5px] w-[5px] rounded-full')} />
    </span>
  );
}

/** The segmented switch. A radio group: arrow keys move and choose, Home/End jump, one tab stop. */
export function HomeModeSwitch({ value, onChange, className }: { value: HomeMode; onChange: (m: HomeMode) => void; className?: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const idx = HOME_MODES.indexOf(value);
  const t = TONE[MODE[value].tone];
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const n = HOME_MODES.length;
    const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (idx + 1) % n
      : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (idx - 1 + n) % n
        : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(HOME_MODES[next]!);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label="Dashboard mode"
      onKeyDown={onKey}
      data-testid="home-mode"
      className={cx('relative grid w-full grid-cols-4 rounded-full border border-line-2 bg-surface-2/70 p-1 shadow-inner sm:w-[372px]', className)}
    >
      {/* The thumb slides under the chosen segment. */}
      <span
        aria-hidden
        className={cx('absolute inset-y-1 left-1 rounded-full border bg-surface shadow-sm ring-4 transition-[transform,border-color] duration-300 ease-out motion-reduce:transition-none', t.border, t.ring)}
        style={{ width: `calc((100% - 0.5rem) / ${HOME_MODES.length})`, transform: `translateX(${idx * 100}%)` }}
      />
      {HOME_MODES.map((m, i) => {
        const spec = MODE[m];
        const on = m === value;
        return (
          <button
            key={m}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            title={spec.soon ? `${spec.title} (coming soon)` : spec.title}
            data-mode={m}
            onClick={() => onChange(m)}
            className={cx(
              'relative z-[1] inline-flex h-9 min-w-0 items-center justify-center gap-1 rounded-full px-1 text-[13px] font-medium transition-colors sm:gap-1.5 sm:px-2 sm:text-sm',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-2',
              on ? TONE[spec.tone].text : 'text-fg-3 hover:text-fg-2',
            )}
          >
            {m === 'all' ? <Icon name="layers" className="h-3.5 w-3.5 shrink-0" /> : <KindMark kind={m} title={false} className={on ? undefined : 'opacity-70'} />}
            <span className="truncate">{spec.label}</span>
            {/* A corner tag, so it never squeezes the label. */}
            {spec.soon && <span className="pointer-events-none absolute -right-0.5 -top-2.5 rounded-full border border-line-2 bg-surface px-1.5 text-[9px] font-semibold uppercase leading-[14px] tracking-[0.05em] text-fg-3 shadow-sm">Soon</span>}
          </button>
        );
      })}
    </div>
  );
}
