'use client';
// Hook lab (docs/38 §3.7, prototype HookLab): three openings and covers for one video. "Before posting" scores them with
// the learning loop (each score shows what it is made of); "Live test" shows the split test (simulated until the
// platforms give API access, and labelled so) and makes the winner the video's opening line. Cards stack and the table
// scrolls inside its own box, so nothing scrolls sideways at 390 px.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  HOOK_AUTO_PICK_HOURS, HOOK_AUTO_PICK_VIEWS, HOOK_COVER_MAX_WORDS, HOOK_TYPE_SHORT,
  type HookLabel, type HookLabView, type HookMetricsRow, type HookVariantView, type PickHookWinnerResult,
} from '@cf/shared';
import { Dialog } from './dialog';
import { Icon } from './icons';
import { cx } from './list-kit';
import { Badge, Button, Card, ErrorBanner, Input, PageHeader, Skeleton, Textarea } from './ui';
import { hookError, hoursLabel, num, pct, useAutoPick, useEditHook, useGenerateHooks, useHookLab, usePickWinner, useStartHookTest } from '../lib/hooks-lab';
import { videoRoot } from '../lib/video-scope';

type Stage = 'before' | 'live';

/** Fallback frame colours (no render yet) and the three cover text treatments of the prototype. */
const FRAME: Record<HookLabel, string> = { A: 'linear-gradient(160deg,#2b2140,#463463)', B: 'linear-gradient(160deg,#3b2a1e,#6b4a2e)', C: 'linear-gradient(160deg,#1f3330,#2f5a52)' };
const CAPTION: Record<HookLabel, string> = {
  A: 'text-white [text-shadow:0_1px_2px_rgba(0,0,0,.7)]',
  B: 'self-start rounded bg-[#ffd84d] px-1.5 py-0.5 text-[#111113]',
  C: 'text-white [text-shadow:0_1px_3px_rgba(0,0,0,.9)]',
};
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0');

/** 9:16 cover preview: the video's real still (when it has one) with the cover text over it. */
function CoverPreview({ v, thumbUrl }: { v: HookVariantView; thumbUrl: string | null }) {
  const src = v.coverUrl ?? thumbUrl;
  return (
    <div className="relative aspect-[9/16] w-24 flex-none overflow-hidden rounded-xl sm:w-[120px]" style={{ background: FRAME[v.label] }} aria-hidden>
      {src && <img src={src} alt="" className="absolute inset-0 h-full w-full object-cover" loading="lazy" />}
      {!v.coverUrl && <div className="absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-black/55 to-transparent" />}
      {!v.coverUrl && (
        <div className="absolute inset-x-2 top-3 flex flex-col">
          <span className={cx('text-[11px] font-extrabold uppercase leading-tight tracking-wide sm:text-xs', CAPTION[v.label])}>{v.coverText}</span>
        </div>
      )}
      <span className="absolute bottom-1.5 right-1.5 rounded bg-black/55 px-1 text-[10px] font-semibold text-white">9:16</span>
    </div>
  );
}

function ScoreBar({ score }: { score: number }) {
  return (
    <div className="mt-1 flex items-center gap-2.5">
      <div role="meter" aria-label="Predicted score" aria-valuemin={0} aria-valuemax={100} aria-valuenow={score} className="h-2 flex-1 overflow-hidden rounded-full bg-surface-3">
        <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${score}%` }} />
      </div>
      <strong className="font-mono text-base tabular-nums">{score}</strong>
    </div>
  );
}

function Breakdown({ v }: { v: HookVariantView }) {
  return (
    <details className="group text-sm">
      <summary className="inline-flex min-h-[32px] cursor-pointer list-none items-center gap-1 rounded text-fg-2 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
        <Icon name="chevron" className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
        How this score adds up
      </summary>
      <ul className="mt-1.5 flex flex-col gap-1 rounded-ctl bg-surface-2 px-3 py-2">
        {v.factors.map((f) => (
          <li key={f.key} className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 text-fg-2">{f.label}</span>
            <span className={cx('font-mono tabular-nums', f.key === 'base' ? 'text-fg' : f.points > 0 ? 'text-ok' : f.points < 0 ? 'text-bad' : 'text-fg-3')}>{f.key === 'base' ? f.points : signed(f.points)}</span>
          </li>
        ))}
        <li className="flex justify-between gap-3 border-t border-line pt-1 font-medium"><span>Predicted</span><span className="font-mono tabular-nums">{v.score}</span></li>
      </ul>
    </details>
  );
}

function VariantCard({ v, view, stage, row, onEdit, onUse, busy }: {
  v: HookVariantView; view: HookLabView; stage: Stage; row: HookMetricsRow | undefined; onEdit: () => void; onUse: () => void; busy: boolean;
}) {
  const t = view.test;
  const winner = stage === 'live' && t?.status === 'decided' && t.winnerLabel === v.label;
  const leading = stage === 'live' && t?.status === 'running' && t.leader === v.label;
  const locked = t?.status === 'running';
  return (
    <article
      aria-label={`Variant ${v.label}${winner ? ', winner' : ''}`}
      className={cx('flex gap-4 rounded-card border bg-surface p-4 sm:p-5', winner ? 'border-ok shadow-[0_0_0_1px_var(--ok)]' : 'border-line')}
    >
      <CoverPreview v={v} thumbUrl={view.thumbUrl} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <strong className="text-[16px]">Variant {v.label}</strong>
            <Badge>{HOOK_TYPE_SHORT[v.hookType]}</Badge>
          </div>
          {winner && <Badge tone="ok">Winner</Badge>}
          {leading && <Badge tone="accent">Leading</Badge>}
        </div>
        <p className="break-words text-base leading-snug">“{v.hookText}”</p>
        {stage === 'before' ? (
          <>
            <ScoreBar score={v.score} />
            <p className="text-sm leading-relaxed text-fg-2">{v.why}</p>
            <Breakdown v={v} />
            <div className="mt-auto flex flex-wrap gap-1">
              <Button variant="ghost" className="h-8 px-2 text-sm" onClick={onEdit} disabled={locked || busy} aria-label={`Edit variant ${v.label}`}>
                <Icon name="pen" className="h-3.5 w-3.5" />Edit
              </Button>
              <Button variant="ghost" className="h-8 px-2 text-sm" onClick={onUse} disabled={locked || busy || view.currentHook === v.hookText} aria-label={`Use variant ${v.label} without testing`}>
                <Icon name="check" className="h-3.5 w-3.5" />{view.currentHook === v.hookText ? 'In the script' : 'Use without testing'}
              </Button>
            </div>
          </>
        ) : row ? (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm text-fg-2">
            <dt>Held past 3 s</dt><dd className="text-right font-mono font-semibold tabular-nums text-fg">{pct(row.hold3s)}</dd>
            <dt>Average watched</dt><dd className="text-right font-mono font-semibold tabular-nums text-fg">{pct(row.avgWatched)}</dd>
            <dt>Predicted</dt><dd className="text-right font-mono tabular-nums">{v.score}</dd>
          </dl>
        ) : (
          <p className="text-sm text-fg-3">Predicted score {v.score}. Start a live test to see real numbers.</p>
        )}
      </div>
    </article>
  );
}

function EditDialog({ v, onClose, onSave, pending, error }: { v: HookVariantView | null; onClose: () => void; onSave: (hookText: string, coverText: string) => void; pending: boolean; error: string | null }) {
  const [hook, setHook] = useState('');
  const [cover, setCover] = useState('');
  useEffect(() => { if (v) { setHook(v.hookText); setCover(v.coverText); } }, [v]);
  const cw = words(cover);
  return (
    <Dialog
      open={!!v}
      onClose={onClose}
      title={v ? `Edit variant ${v.label}` : 'Edit'}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => onSave(hook.trim(), cover.trim())} disabled={pending || hook.trim().length < 3 || !cover.trim()}>{pending ? 'Saving…' : 'Save and score again'}</Button>
        </>
      )}
    >
      <div className="flex flex-col gap-4">
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Opening line (spoken in the first seconds)
          <Textarea value={hook} onChange={(e) => setHook(e.target.value)} maxLength={200} rows={3} />
          <span className="font-normal text-fg-3">Land the point in the first 7 words. {words(hook)} words now.</span>
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Cover text
          <Input value={cover} onChange={(e) => setCover(e.target.value)} maxLength={60} />
          <span className={cx('font-normal', cw > HOOK_COVER_MAX_WORDS ? 'text-warn' : 'text-fg-3')}>{cw} word{cw === 1 ? '' : 's'}; {HOOK_COVER_MAX_WORDS} or fewer reads at a glance.</span>
        </label>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      </div>
    </Dialog>
  );
}

function WinnerDialog({ label, view, onClose, onConfirm, pending, error }: { label: HookLabel | null; view: HookLabView; onClose: () => void; onConfirm: (rerender: boolean) => void; pending: boolean; error: string | null }) {
  const [rerender, setRerender] = useState(false);
  useEffect(() => setRerender(false), [label]);
  const v = view.variants.find((x) => x.label === label);
  return (
    <Dialog
      open={!!label}
      onClose={onClose}
      title={label ? `Make ${label} the main post?` : 'Pick the winner'}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => onConfirm(rerender)} disabled={pending}>{pending ? 'Applying…' : `Make ${label} the main post`}</Button>
        </>
      )}
    >
      {v && (
        <div className="flex flex-col gap-4 text-sm">
          <p className="text-fg-2">“{v.hookText}” becomes the first line of the script (saved as version {(view.scriptVersion ?? 0) + 1}; earlier versions stay in Script history). The result feeds this client’s playbook.</p>
          <label className="flex items-start gap-2.5">
            <input type="checkbox" checked={rerender} onChange={(e) => setRerender(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
            <span>Also remake the voice and re-render the video now <span className="text-fg-3">(uses AI budget and counts toward the regeneration limit)</span></span>
          </label>
          {error && <p role="alert" className="text-bad">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}

function GenerateDialog({ open, onClose, onGo, pending, error, replacing }: { open: boolean; onClose: () => void; onGo: (g: string | undefined) => void; pending: boolean; error: string | null; replacing: boolean }) {
  const [g, setG] = useState('');
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={replacing ? 'Write new openings' : 'Write three openings'}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => onGo(g.trim() || undefined)} disabled={pending}>{pending ? 'Writing…' : 'Write openings'}</Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-fg-2">Three rewrites of the script’s first line, each a different kind of hook (a number, a question, a curiosity gap), with cover text.{replacing ? ' They replace the current three.' : ''}</p>
        <label className="flex flex-col gap-1.5 font-medium">
          Guidance (optional)
          <Input value={g} onChange={(e) => setG(e.target.value)} maxLength={200} placeholder="e.g. mention the morning rush" />
        </label>
        {error && <p role="alert" className="text-bad">{error}</p>}
      </div>
    </Dialog>
  );
}

export function HookLab({ videoId, projectId }: { videoId: string; projectId: string }) {
  const q = useHookLab(videoId);
  const gen = useGenerateHooks(videoId);
  const edit = useEditHook(videoId);
  const start = useStartHookTest(videoId);
  const auto = useAutoPick(videoId);
  const win = usePickWinner(videoId);
  const [stage, setStage] = useState<Stage | null>(null);
  const [editing, setEditing] = useState<HookVariantView | null>(null);
  const [picking, setPicking] = useState<HookLabel | null>(null);
  const [genOpen, setGenOpen] = useState(false);
  const [choice, setChoice] = useState<HookLabel | null>(null);
  const [result, setResult] = useState<PickHookWinnerResult | null>(null);
  const view = q.data;

  const header = <PageHeader title="Hook lab" subtitle="Three openings and covers for one video. Score them before posting, then let real viewers pick." />;
  if (q.isLoading) return <>{header}<Skeleton className="h-72" /></>;
  if (q.error || !view) return <>{header}<ErrorBanner error={q.error ?? new Error('Could not load this video.')} /></>;

  const t = view.test;
  const current: Stage = stage ?? (t ? 'live' : 'before');
  const rows = new Map((t?.metrics ?? []).map((m) => [m.label, m]));
  const pickLabel = choice ?? t?.leader ?? view.variants[0]?.label ?? 'A';
  const busy = gen.isPending || start.isPending || win.isPending || edit.isPending;
  const script = `${videoRoot(projectId, videoId)}/script`;
  const basis = view.variants[0]?.basis;
  const clientN = Math.max(0, ...view.variants.filter((v) => v.basis.source === 'client').map((v) => v.basis.n));

  const tabs = (
    <div role="group" aria-label="Stage" className="flex flex-wrap gap-2">
      {([['before', 'Before posting'], ['live', 'Live test']] as const).map(([k, label]) => (
        <button
          key={k}
          type="button"
          aria-pressed={current === k}
          onClick={() => setStage(k)}
          className={cx('inline-flex min-h-[40px] items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
            current === k ? 'border-ink bg-ink text-ink-fg' : 'border-line-2 text-fg-2 hover:bg-surface-2 hover:text-fg')}
        >
          {label}
          {k === 'live' && t?.status === 'running' && <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden />}
        </button>
      ))}
    </div>
  );

  const doStart = () => { setResult(null); start.mutate(true, { onSuccess: () => setStage('live') }); };
  const doWin = (rerender: boolean) => win.mutate({ label: picking!, rerender }, { onSuccess: (r) => { setResult(r); setPicking(null); setChoice(null); setStage('live'); } });

  return (
    <>
      <PageHeader
        title="Hook lab"
        subtitle="Three openings and covers for one video. Score them before posting, then let real viewers pick."
        actions={view.variants.length ? tabs : undefined}
      />

      {view.blocked ? (
        <Card className="flex flex-wrap items-center gap-3 border-warn/40 bg-warn-soft/50 px-4 py-3 text-sm" role="status">
          <Icon name="lock" className="h-4 w-4 text-warn" />
          <span className="min-w-0 flex-1">{view.blocked}</span>
          <Link href={script} className="font-medium text-accent hover:underline">Open Script Studio →</Link>
        </Card>
      ) : !view.variants.length ? (
        <Card className="flex flex-col items-start gap-4 p-6">
          <div className="flex flex-col gap-1.5">
            <strong className="text-[16px]">No openings yet</strong>
            <p className="max-w-[640px] text-sm leading-relaxed text-fg-2">
              The first two seconds decide whether people keep watching. Write three versions of this video’s first line{view.currentHook ? <> (now: <em>“{view.currentHook}”</em>)</> : null}, each a different kind of hook, scored by what has held viewers for this client before.
            </p>
          </div>
          <Button onClick={() => setGenOpen(true)} disabled={busy}><Icon name="spark" className="h-4 w-4" />Write three openings</Button>
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {result && (
            <Card role="status" className="flex flex-wrap items-center gap-3 border-ok/40 bg-ok-soft/50 px-4 py-3 text-sm">
              <Icon name="check" className="h-4 w-4 text-ok" />
              <span className="min-w-0 flex-1">
                {result.applied.scriptVersion !== null && !result.applied.note ? <>Script version {result.applied.scriptVersion} now opens with the winner. </> : null}
                {result.applied.note ? <>{result.applied.note} </> : null}
                {result.rerender ? result.rerender.message : null}
              </span>
              {result.applied.scriptVersion !== null && <Link href={script} className="font-medium text-accent hover:underline">Open the script →</Link>}
            </Card>
          )}

          <section aria-label="Variants" className="grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] gap-4">
            {view.variants.map((v) => (
              <VariantCard key={v.label} v={v} view={view} stage={current} row={rows.get(v.label)} busy={busy} onEdit={() => { edit.reset(); setEditing(v); }} onUse={() => { win.reset(); setPicking(v.label); }} />
            ))}
          </section>

          {current === 'before' ? (
            <Card className="flex flex-wrap items-center justify-between gap-5 p-5">
              <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-1.5">
                <strong className="text-[15px]">How the score is made</strong>
                <p className="text-sm leading-relaxed text-fg-2">
                  The learning loop’s model, trained on this workspace’s own posts: what held viewers for this client before{clientN ? ` (${clientN} of its posts or tests for the best-known hook type)` : basis?.source === 'workspace' ? ' (this client has no results yet, so the workspace’s are used)' : ' (no results yet, so it starts from a neutral prior)'}, words before the turn, a number up front and cover text short enough to read at a glance. It ranks; real viewers decide.
                </p>
                {(gen.error || start.error) && <p role="alert" className="text-sm text-bad">{hookError(gen.error ?? start.error)}</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => { gen.reset(); setGenOpen(true); }} disabled={busy || t?.status === 'running'}>Write new openings</Button>
                {t?.status === 'running'
                  ? <Button onClick={() => setStage('live')}>See the live test</Button>
                  : <Button onClick={doStart} disabled={busy}>{start.isPending ? 'Starting…' : t ? 'Start another live test' : 'Start a live test'}</Button>}
              </div>
            </Card>
          ) : !t ? (
            <Card className="flex flex-col items-start gap-3 p-6">
              <strong className="text-[15px]">No live test yet</strong>
              <p className="max-w-[640px] text-sm text-fg-2">A live test shows each opening to a slice of viewers and keeps the one that holds them longest. It picks the winner on its own after {HOOK_AUTO_PICK_HOURS} h or {num(HOOK_AUTO_PICK_VIEWS)} views, or you pick it.</p>
              <Button onClick={doStart} disabled={busy}>{start.isPending ? 'Starting…' : 'Start a live test'}</Button>
              {start.error && <p role="alert" className="text-sm text-bad">{hookError(start.error)}</p>}
            </Card>
          ) : (
            <Card className="flex flex-col gap-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[15px] font-semibold">
                    {t.status === 'decided'
                      ? (t.decidedBy === 'auto' ? `Decided on its own · ${t.winnerLabel} won` : `Decided · ${t.winnerLabel} is the main post`)
                      : `Live test · ${hoursLabel(t.hoursIn)}`}
                  </h2>
                  {t.simulated && <Badge tone="warn">Simulated until platform access</Badge>}
                </div>
                <label className={cx('flex min-h-[40px] items-center gap-2.5 text-sm', t.status === 'running' ? 'cursor-pointer' : 'text-fg-3')}>
                  <input
                    type="checkbox"
                    checked={t.autoPick}
                    disabled={t.status !== 'running' || auto.isPending}
                    onChange={(e) => auto.mutate(e.target.checked)}
                    className="h-[18px] w-[18px] accent-[var(--accent)]"
                  />
                  Pick the winner on its own after {HOOK_AUTO_PICK_HOURS} h or {num(HOOK_AUTO_PICK_VIEWS)} views
                </label>
              </div>

              {t.simulated && (
                <p className="rounded-ctl bg-warn-soft/50 px-3 py-2 text-sm text-fg-2">
                  These numbers are generated to show how the test will work: Instagram trial reels and YouTube Test &amp; Compare can only be run by hand until CreatorFlow gets API access. A real minute counts as an hour here. Nothing was posted.
                </p>
              )}

              <div className="overflow-x-auto rounded-ctl border border-line" tabIndex={0} role="region" aria-label="Live test numbers">
                <table className="w-full min-w-[620px] border-collapse text-base">
                  <caption className="sr-only">Views and watch numbers per opening</caption>
                  <thead>
                    <tr className="text-left text-xs font-semibold text-fg-3">
                      <th scope="col" className="border-b border-line px-3 py-2.5">Variant</th>
                      <th scope="col" className="border-b border-line px-3 py-2.5">Shown as</th>
                      <th scope="col" className="border-b border-line px-3 py-2.5 text-right">Views</th>
                      <th scope="col" className="border-b border-line px-3 py-2.5 text-right">Held past 3 s</th>
                      <th scope="col" className="border-b border-line px-3 py-2.5 text-right">Avg watched</th>
                      <th scope="col" className="border-b border-line px-3 py-2.5 text-right">Shares</th>
                    </tr>
                  </thead>
                  <tbody>
                    {t.metrics.length ? t.metrics.map((m) => {
                      const top = (t.status === 'decided' ? t.winnerLabel : t.leader) === m.label;
                      return (
                        <tr key={m.label} className={cx(top && 'bg-ok-soft/40')}>
                          <th scope="row" className="border-b border-line px-3 py-3 text-left font-semibold">{m.label}{top && <span className="sr-only">{t.status === 'decided' ? ' (winner)' : ' (leading)'}</span>}</th>
                          <td className="border-b border-line px-3 py-3 text-fg-2">{m.shownAs}</td>
                          <td className="border-b border-line px-3 py-3 text-right font-mono tabular-nums">{num(m.views)}</td>
                          <td className="border-b border-line px-3 py-3 text-right font-mono tabular-nums">{pct(m.hold3s)}</td>
                          <td className="border-b border-line px-3 py-3 text-right font-mono tabular-nums">{pct(m.avgWatched)}</td>
                          <td className="border-b border-line px-3 py-3 text-right font-mono tabular-nums">{num(m.shares)}</td>
                        </tr>
                      );
                    }) : (
                      <tr><td colSpan={6} className="px-3 py-4 text-sm text-fg-3">Picked without a test: there are no viewer numbers, so the learning loop has nothing to learn from this one.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="min-w-0 flex-[1_1_380px] text-sm leading-relaxed text-fg-2">
                  Instagram trial reels show each opening to non-followers first. On YouTube, covers and titles go through Test &amp; Compare. The winner’s numbers feed the learning loop.
                  {t.status === 'running' && t.autoPickAt ? ` Decides on its own by ${new Date(t.autoPickAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} at the latest.` : ''}
                </p>
                {t.status === 'running' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="sr-only" htmlFor="hook-winner">Opening to make the main post</label>
                    <select
                      id="hook-winner"
                      value={pickLabel}
                      onChange={(e) => setChoice(e.target.value as HookLabel)}
                      className="h-11 rounded-ctl border border-line-2 bg-surface px-3 text-base"
                    >
                      {t.metrics.map((m) => <option key={m.label} value={m.label}>Variant {m.label}{m.label === t.leader ? ' (leading)' : ''}</option>)}
                    </select>
                    <Button className="h-11 px-[18px]" onClick={() => { win.reset(); setPicking(pickLabel); }} disabled={busy}>Make {pickLabel} the main post</Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button className="h-11 px-[18px]" variant="ok" disabled aria-disabled>{t.winnerLabel} is now the main post</Button>
                    {t.appliedScriptVersion !== null && <Link href={script} className="text-sm font-medium text-accent hover:underline">Script v{t.appliedScriptVersion} →</Link>}
                    <Button variant="secondary" className="h-11" onClick={() => { gen.reset(); setGenOpen(true); }} disabled={busy}>Write new openings</Button>
                  </div>
                )}
              </div>
            </Card>
          )}
        </div>
      )}

      <EditDialog
        v={editing}
        onClose={() => setEditing(null)}
        pending={edit.isPending}
        error={hookError(edit.error)}
        onSave={(hookText, coverText) => editing && edit.mutate({ label: editing.label, body: { hookText, coverText } }, { onSuccess: () => setEditing(null) })}
      />
      <WinnerDialog label={picking} view={view} onClose={() => setPicking(null)} onConfirm={doWin} pending={win.isPending} error={hookError(win.error)} />
      <GenerateDialog
        open={genOpen}
        replacing={view.variants.length > 0}
        onClose={() => setGenOpen(false)}
        pending={gen.isPending}
        error={hookError(gen.error)}
        onGo={(g) => gen.mutate(g, { onSuccess: () => { setGenOpen(false); setStage('before'); setResult(null); } })}
      />
    </>
  );
}
