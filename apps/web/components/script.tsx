'use client';
// Script Studio building blocks: a textarea that highlights banned words as you type, and the version compare view.
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ScriptBody, ScriptVersionSummary } from '../lib/api';
import { fmtClock, fmtWhen, useScriptVersion } from '../lib/content';
import { diffStats, diffWords, type DiffPart } from '../lib/diff';
import { cx, Dialog } from './content';
import { Badge, Button, ErrorBanner, Select } from './ui';

export type ScriptDraft = Pick<ScriptBody, 'title' | 'hook' | 'body' | 'cta' | 'scenes'>;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whole-word, case-insensitive matcher that also works for Devanagari (letters/digits by Unicode class). */
export function bannedRegex(words: string[]) {
  const list = [...new Set(words.map((w) => w.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!list.length) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}])(${list.map(esc).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
}
export function bannedIn(text: string, re: RegExp | null): string[] {
  if (!re) return [];
  return [...text.matchAll(new RegExp(re.source, re.flags))].map((m) => m[1].toLowerCase());
}

function marked(text: string, re: RegExp | null): React.ReactNode[] {
  if (!re) return [text];
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    out.push(<mark key={at} className="rounded-[3px] bg-bad/25 text-transparent">{m[0]}</mark>);
    last = at + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

/**
 * Auto-growing textarea with a backdrop that marks banned words in place. The backdrop copies the
 * textarea's box exactly (same padding, font and wrapping), so the marks sit under the words.
 */
export function HighlightArea({ value, onChange, banned, invalid, minRows = 2, className, ...rest }: {
  value: string; onChange: (v: string) => void; banned: RegExp | null; invalid?: boolean; minRows?: number; className?: string;
} & Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el.parentElement ?? el);
    return () => ro.disconnect();
  }, [value]);
  return (
    <div className={cx('relative rounded-ctl border bg-surface focus-within:border-accent', invalid ? 'border-bad' : 'border-line-2', className)}>
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-3 py-2 text-base text-transparent">
        {marked(value, banned)}{'\n'}
      </div>
      <textarea
        ref={ref}
        rows={minRows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid || undefined}
        className="relative block w-full resize-none overflow-hidden whitespace-pre-wrap break-words bg-transparent px-3 py-2 text-base text-fg placeholder:text-fg-3 focus:outline-none"
        {...rest}
      />
    </div>
  );
}

/** "54 / 60" that turns amber near the limit and red past it. */
export function Counter({ n, max, id }: { n: number; max: number; id?: string }) {
  return <span id={id} className={cx('font-mono text-xs', n > max ? 'text-bad' : n > max * 0.9 ? 'text-warn' : 'text-fg-3')}>{n} / {max}</span>;
}

// ───────── compare ─────────
function Diff({ parts }: { parts: DiffPart[] }) {
  if (!parts.length) return <span className="text-fg-3">(empty)</span>;
  return (
    <>
      {parts.map((p, i) =>
        p.type === 'eq' ? <span key={i}>{p.text}</span>
          : p.type === 'add' ? <ins key={i} className="rounded-[3px] bg-ok-soft text-ok">{p.text}</ins>
          : <del key={i} className="rounded-[3px] bg-bad-soft text-bad">{p.text}</del>,
      )}
    </>
  );
}

interface Section { key: string; label: string; parts: DiffPart[]; changed: boolean; note?: string }

function sections(a: ScriptDraft, b: ScriptDraft): Section[] {
  const s = (key: string, label: string, x: string, y: string, note?: string): Section => {
    const parts = diffWords(x, y);
    return { key, label, parts, changed: x !== y, note };
  };
  const out = [s('title', 'Title', a.title, b.title), s('hook', 'Hook', a.hook, b.hook), s('body', 'Body', a.body, b.body), s('cta', 'Call to action', a.cta, b.cta)];
  const n = Math.max(a.scenes.length, b.scenes.length);
  for (let i = 0; i < n; i++) {
    const x = a.scenes[i];
    const y = b.scenes[i];
    const note = !x ? 'Added' : !y ? 'Removed' : undefined;
    out.push(s(`scene-${i}`, `Scene ${i + 1} narration`, x?.text ?? '', y?.text ?? '', note));
    out.push(s(`caption-${i}`, `Scene ${i + 1} caption`, x?.caption ?? '', y?.caption ?? '', note));
  }
  return out;
}

export type CompareSide = number | 'draft';

/** Readable diff of any two versions (or a version and your unsaved edits). Mount it when opening, so it starts from `initial`. */
export function CompareDialog({ open, onClose, projectId, lang, versions, draft, initial, langLabel }: {
  open: boolean; onClose: () => void; projectId: string; lang: string; versions: ScriptVersionSummary[]; draft: ScriptDraft | null;
  initial: { a: CompareSide; b: CompareSide }; langLabel: string;
}) {
  const [a, setA] = useState<CompareSide>(initial.a);
  const [b, setB] = useState<CompareSide>(initial.b);
  const [onlyChanges, setOnlyChanges] = useState(true);

  const qa = useScriptVersion(projectId, lang, typeof a === 'number' ? a : null);
  const qb = useScriptVersion(projectId, lang, typeof b === 'number' ? b : null);
  const da = a === 'draft' ? draft : qa.data ?? null;
  const db = b === 'draft' ? draft : qb.data ?? null;
  const list = useMemo(() => (da && db ? sections(da, db) : []), [da, db]);
  const stats = useMemo(() => list.reduce((s, x) => { const d = diffStats(x.parts); return { added: s.added + d.added, removed: s.removed + d.removed }; }, { added: 0, removed: 0 }), [list]);
  const changed = list.filter((x) => x.changed);
  const shown = onlyChanges ? changed : list;
  const meta = (side: CompareSide) => (side === 'draft' ? null : versions.find((v) => v.version === side));

  const options = (
    <>
      {draft && <option value="draft">Unsaved edits</option>}
      {versions.map((v) => <option key={v.version} value={v.version}>v{v.version} · {v.source}{v.version === versions[0]?.version ? ' (current)' : ''}</option>)}
    </>
  );
  const parse = (s: string): CompareSide => (s === 'draft' ? 'draft' : Number(s));

  return (
    <Dialog open={open} onClose={onClose} title={`Compare script versions · ${langLabel}`} wide footer={<Button onClick={onClose}>Close</Button>}>
      <div className="flex flex-wrap items-end gap-3">
        <label className="block min-w-[150px] flex-1"><span className="mb-1 block text-sm font-medium text-fg-2">From</span><Select value={String(a)} onChange={(e) => setA(parse(e.target.value))}>{options}</Select></label>
        <span className="pb-2 text-fg-3" aria-hidden>→</span>
        <label className="block min-w-[150px] flex-1"><span className="mb-1 block text-sm font-medium text-fg-2">To</span><Select value={String(b)} onChange={(e) => setB(parse(e.target.value))}>{options}</Select></label>
        <label className="flex items-center gap-2 pb-2 text-sm text-fg-2"><input type="checkbox" checked={onlyChanges} onChange={(e) => setOnlyChanges(e.target.checked)} />Only changed sections</label>
      </div>

      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-fg-3">
        {[a, b].map((side, i) => { const m = meta(side); return <span key={i}>{i ? 'To' : 'From'}: {m ? `v${m.version} · ${m.source} · ${fmtWhen(m.createdAt)} · ~${fmtClock(m.estDurationMs)}` : 'your unsaved edits'}</span>; })}
      </div>

      <ErrorBanner error={qa.error ?? qb.error} />
      {(qa.isLoading || qb.isLoading) && <p className="py-6 text-center text-base text-fg-3">Loading versions…</p>}
      {da && db && (
        <>
          <p className="mt-3 text-base" role="status">
            {a === b ? 'Same version on both sides.' : changed.length === 0 ? 'No differences.' : (
              <>{changed.length} section{changed.length === 1 ? '' : 's'} changed · <span className="text-ok">+{stats.added} words</span> · <span className="text-bad">−{stats.removed} words</span></>
            )}
          </p>
          <div className="mt-3 space-y-3" aria-label="Differences">
            {shown.map((x) => (
              <section key={x.key} className={cx('rounded-ctl border px-3.5 py-3', x.changed ? 'border-line-2' : 'border-line')}>
                <h3 className="mb-1 flex items-center gap-2 text-sm font-medium text-fg-2">
                  {x.label}{x.changed ? <Badge tone="accent">{x.note ?? 'Changed'}</Badge> : <span className="text-xs font-normal text-fg-3">unchanged</span>}
                </h3>
                <p className="whitespace-pre-wrap break-words text-base leading-6"><Diff parts={x.parts} /></p>
              </section>
            ))}
          </div>
          <p className="mt-3 text-xs text-fg-3"><ins className="rounded-[3px] bg-ok-soft px-1 text-ok">Added text</ins> · <del className="rounded-[3px] bg-bad-soft px-1 text-bad">Removed text</del></p>
        </>
      )}
    </Dialog>
  );
}
