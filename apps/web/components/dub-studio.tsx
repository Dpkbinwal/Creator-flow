'use client';
// Dub studio (docs/38 §3.4, prototype DubStudio): pick languages for one approved video; each becomes its own video in
// that language (script translated with a fit + back-translation check, voice remade, captions re-timed, rendered),
// reviewed and published as its own post. Rows become stacked cards below 768 px, so nothing scrolls sideways at 390 px.
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  DUB_FIT_RATIO, DUB_LANGUAGES, DUB_PUBLISH_AS, DUB_PUBLISH_LABELS, DUB_VOICE_LABELS, DUB_VOICE_MODES, dubCredits, dubLanguage,
  type DubFitLine, type DubPublishAs, type DubsView, type DubView, type DubVoiceMode,
} from '@cf/shared';
import { Dialog } from './dialog';
import { Icon } from './icons';
import { cx, fmtAgo } from './list-kit';
import { Badge, Button, Card, ErrorBanner, PageHeader, Skeleton } from './ui';
import { dubError, dubStage, preparing, useCreateDubs, useRetryDub, useVideoDubs } from '../lib/dub';
import { videoRoot } from '../lib/video-scope';

const fmtDur = (ms: number) => `${Math.round(ms / 1000)} s`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "All lines fit" / "N lines to read" (opens the report). */
export function CheckChip({ d, onOpen }: { d: DubView; onOpen: (d: DubView) => void }) {
  if (!d.fitReport) {
    return <span className="text-sm text-fg-3">{d.status === 'failed' ? 'Not checked' : 'Checking…'}</span>;
  }
  const ok = d.flagged === 0;
  return (
    <button
      type="button"
      onClick={() => onOpen(d)}
      className={cx('inline-flex min-h-[32px] items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent', ok ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn')}
      aria-label={`${d.languageLabel}: ${ok ? 'all lines fit' : `${plural(d.flagged, 'line')} to read`}. Open the check`}
    >
      <Icon name={ok ? 'check' : 'eye'} className="h-3.5 w-3.5" />
      {ok ? 'All lines fit' : `${plural(d.flagged, 'line')} to read`}
    </button>
  );
}

/** The fit report: flagged lines first, each with its translation and the back-translation a person compares. */
export function FitReportDialog({ d, onClose }: { d: DubView | null; onClose: () => void }) {
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [d?.id]);
  const lines = d?.fitReport ?? [];
  const shown = all || !d?.flagged ? lines : lines.filter((l) => l.flag);
  return (
    <Dialog open={!!d} onClose={onClose} wide title={d ? `${d.languageLabel} check · ${d.flagged ? `${plural(d.flagged, 'line')} to read` : 'all lines fit'}` : 'Check'}>
      {d && (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-fg-2">
            Each spoken line was translated, shortened if it ran past {DUB_FIT_RATIO}× the original length, then translated back. Read the flagged lines and
            fix them in the {d.languageLabel} script if needed{d.target ? ' before the client reviews the dub' : ''}.
          </p>
          {d.flagged > 0 && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="h-4 w-4 accent-[var(--accent)]" />
              Show all {lines.length} lines
            </label>
          )}
          <ol className="flex flex-col gap-3">
            {shown.map((l) => <FitLine key={l.n} l={l} />)}
          </ol>
          {d.target && (
            <div className="flex flex-wrap gap-2">
              <Link href={`${videoRoot(d.projectId, d.target.videoId)}/script`} className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium hover:bg-surface-2">
                <Icon name="pen" />Open the {d.languageLabel} script
              </Link>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

function FitLine({ l }: { l: DubFitLine }) {
  return (
    <li className={cx('rounded-card border p-3.5', l.flag ? 'border-warn/40 bg-warn-soft/40' : 'border-line')}>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold text-fg-2">Line {l.n}</span>
        {l.flag === 'long' && <Badge tone="warn">Still too long · {l.ratio}×</Badge>}
        {l.flag === 'drift' && <Badge tone="warn">Meaning may have drifted</Badge>}
        {!l.flag && <Badge tone="ok">Fits · {l.ratio}×</Badge>}
        {l.shortened && <Badge tone="info">Shortened to fit</Badge>}
      </div>
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-[120px_minmax(0,1fr)]">
        <dt className="text-fg-3">Original</dt><dd className="min-w-0 break-words">{l.source}</dd>
        <dt className="text-fg-3">Translation</dt><dd className="min-w-0 break-words font-medium">{l.translated}</dd>
        <dt className="text-fg-3">Back-translated</dt><dd className="min-w-0 break-words text-fg-2">{l.back || '—'}</dd>
      </dl>
    </li>
  );
}

function Seg<T extends string>({ value, options, onChange, disabled, legend, note }: { value: T; options: { id: T; label: string; disabled?: string }[]; onChange: (v: T) => void; disabled?: boolean; legend: string; note?: React.ReactNode }) {
  return (
    <fieldset className="m-0 border-0 p-0">
      <legend className="mb-2 text-sm font-semibold">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => {
          const on = value === o.id;
          return (
            <button
              key={o.id}
              type="button"
              aria-pressed={on}
              disabled={disabled || !!o.disabled}
              title={o.disabled}
              onClick={() => onChange(o.id)}
              className={cx('min-h-[40px] rounded-ctl border px-3.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50', on ? 'border-ink bg-ink text-ink-fg' : 'border-line-2 bg-surface text-fg hover:bg-surface-2')}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      {note && <div className="mt-2 text-xs leading-relaxed text-fg-3">{note}</div>}
    </fieldset>
  );
}

export function DubStudio({ videoId, projectId }: { videoId: string; projectId: string }) {
  const q = useVideoDubs(videoId);
  const create = useCreateDubs(videoId);
  const retry = useRetryDub();
  const [picked, setPicked] = useState<string[]>([]);
  const [voice, setVoice] = useState<DubVoiceMode>('native');
  const [onScreen, setOnScreen] = useState(true);
  const [publishAs, setPublishAs] = useState<DubPublishAs>('posts');
  const [report, setReport] = useState<DubView | null>(null);
  const data: DubsView | undefined = q.data;
  const src = data?.source;
  const items = data?.items ?? [];
  const taken = useMemo(() => new Set(items.filter((d) => d.target?.status !== 'cancelled').map((d) => d.language)), [items]);
  const blocked = !src || !!src.blocked;

  // Keep the open report fresh as the dub moves on.
  const openReport = report ? items.find((d) => d.id === report.id) ?? report : null;
  // Languages dubbed meanwhile (or the source's own) drop out of the selection.
  useEffect(() => {
    if (src) setPicked((p) => { const next = p.filter((l) => !taken.has(l) && l !== src.language); return next.length === p.length ? p : next; });
  }, [taken, src]);
  useEffect(() => { if (src && !src.sameVoiceAllowed && voice === 'same') setVoice('native'); }, [src, voice]);

  const header = (
    <PageHeader
      title="Dub studio"
      subtitle="One approved video, every language your client's audience speaks. Script translated, voice remade, captions re-timed."
      actions={src ? <SourceCard src={src} /> : undefined}
    />
  );
  if (q.isLoading) return <>{header}<Skeleton className="h-72" /></>;
  if (q.error || !src) return <>{header}<ErrorBanner error={q.error ?? new Error('Could not load this video.')} /></>;

  const each = dubCredits(voice);
  const planned = picked.map((id) => dubLanguage(id)!).filter(Boolean);
  const total = planned.length * each;
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const make = () => create.mutate({ languages: picked, voiceMode: voice, translateOnScreen: onScreen, publishAs }, { onSuccess: () => setPicked([]) });

  return (
    <>
      {header}
      {src.dubOf && (
        <Card className="mb-5 flex flex-wrap items-center gap-3 border-info/40 bg-info-soft/50 px-4 py-3 text-sm">
          <Icon name="volume" className="h-4 w-4 text-info" />
          <span className="min-w-0 flex-1">This video is the <strong>{dubLanguage(src.dubOf.language)?.label ?? src.dubOf.language}</strong> dub of “{src.dubOf.sourceTitle}”. New languages are dubbed from the original.</span>
          <Link href={`${videoRoot(projectId, src.dubOf.sourceVideoId)}/dub`} className="font-medium text-accent hover:underline">Open the original’s dubs →</Link>
        </Card>
      )}
      {src.blocked && !src.dubOf && (
        <Card className="mb-5 flex flex-wrap items-center gap-3 border-warn/40 bg-warn-soft/50 px-4 py-3 text-sm" role="status">
          <Icon name="lock" className="h-4 w-4 text-warn" />
          <span className="min-w-0 flex-1">{src.blocked}</span>
          <Link href={`${videoRoot(projectId, videoId)}/video`} className="font-medium text-accent hover:underline">Open the Video Studio →</Link>
        </Card>
      )}

      <div className="flex flex-wrap items-start gap-6">
        {/* ───── choices ───── */}
        <section aria-label="Languages and options" className="flex min-w-0 flex-[1_1_340px] flex-col gap-4">
          <Card className="p-5">
            <div className="mb-3 flex items-baseline justify-between gap-2">
              <h2 className="font-semibold">Languages</h2>
              <span className="text-xs text-fg-3">From {src.languageLabel}</span>
            </div>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
              {DUB_LANGUAGES.filter((l) => l.id !== src.language).map((l) => {
                const done = taken.has(l.id);
                const off = blocked || !l.available || done;
                const on = picked.includes(l.id);
                const why = done ? 'Dubbed already' : l.reason;
                return (
                  <label
                    key={l.id}
                    title={why}
                    className={cx(
                      'flex min-h-[44px] items-center gap-2.5 rounded-ctl border px-3 transition-colors',
                      on ? 'border-accent bg-accent-soft' : 'border-line-2',
                      off ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-surface-2',
                    )}
                  >
                    <input type="checkbox" checked={on || done} disabled={off} onChange={() => toggle(l.id)} className="h-[18px] w-[18px] shrink-0 accent-[var(--accent)]" aria-describedby={why ? `why-${l.id}` : undefined} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base">{l.label}</span>
                      {why && <span id={`why-${l.id}`} className="block truncate text-[11px] leading-tight text-fg-3">{why}</span>}
                    </span>
                    <span lang={l.id} dir={l.id === 'ar' ? 'rtl' : undefined} className="shrink-0 text-xs text-fg-3">{l.native}</span>
                  </label>
                );
              })}
            </div>
          </Card>

          <Card className="flex flex-col gap-4 p-5">
            <h2 className="font-semibold">How to dub</h2>
            <Seg
              legend="Voice" value={voice} onChange={setVoice} disabled={blocked}
              options={DUB_VOICE_MODES.map((id) => ({ id, label: DUB_VOICE_LABELS[id], disabled: id === 'same' && !src.sameVoiceAllowed ? 'Needs the speaker\'s recorded consent first' : undefined }))}
              note={src.sameVoiceAllowed
                ? 'The speaker\'s consent is on file. Until a voice-cloning vendor is connected, the closest cloud voice speaks the dub.'
                : 'The same voice needs the speaker\'s recorded consent, kept with the own-voice upload. Native voices are used until then.'}
            />
            <label className="flex cursor-not-allowed items-start gap-2.5 text-base text-fg-3" title="Needs a lip-sync vendor">
              <input type="checkbox" disabled className="mt-0.5 h-[18px] w-[18px] shrink-0" />
              <span>Lip-sync a presenter <span className="text-xs">(+6 credits each)</span><span className="block text-xs">Needs a vendor: not available yet.</span></span>
            </label>
            <label className={cx('flex items-start gap-2.5 text-base', blocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
              <input type="checkbox" checked={onScreen} disabled={blocked} onChange={(e) => setOnScreen(e.target.checked)} className="mt-0.5 h-[18px] w-[18px] shrink-0 accent-[var(--accent)]" />
              <span>Translate text on screen too<span className="block text-xs text-fg-3">Captions are always in the new language. This also translates scene titles; Motion scenes with text are redrawn.</span></span>
            </label>
            <Seg
              legend="Publish as" value={publishAs} onChange={setPublishAs} disabled={blocked}
              options={DUB_PUBLISH_AS.map((id) => ({ id, label: DUB_PUBLISH_LABELS[id] }))}
              note={publishAs === 'audio_tracks' ? 'Saved as your choice. Each dub is still its own video for now; adding it as an extra audio track on YouTube comes with the next publishing update.' : 'Each language is its own video, approved and scheduled on its own.'}
            />
          </Card>
        </section>

        {/* ───── new dubs + made dubs ───── */}
        <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">
          <Card className="flex flex-col gap-3.5 p-5" aria-label="New dubs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-semibold">{plural(planned.length, 'new dub')}</h2>
              <div className="flex items-center gap-3.5">
                <strong className="text-base">{total} credits</strong>
                <Button onClick={make} disabled={blocked || !planned.length || create.isPending} className="h-11 px-[18px]">
                  <Icon name="volume" />{create.isPending ? 'Starting…' : `Make ${plural(planned.length, 'dub')}`}
                </Button>
              </div>
            </div>
            {create.error ? <p role="alert" className="text-sm text-bad">{dubError(create.error)}</p> : null}
            {planned.length ? (
              <Rows
                head={['Language', 'Voice', 'Captions', 'Check', 'Cost']}
                rows={planned.map((l) => ({
                  key: l.id,
                  cells: [
                    <strong key="l">{l.label}</strong>,
                    <span key="v" className="text-fg-2">{voice === 'same' ? 'Same voice' : 'Native voice'}</span>,
                    <span key="c" className="text-fg-2">{l.captions}</span>,
                    <span key="k" className="text-sm text-fg-3">After translation</span>,
                    <span key="$" className="font-mono">{each} cr</span>,
                  ],
                }))}
              />
            ) : (
              <p className="rounded-ctl bg-surface-2 px-4 py-6 text-center text-sm text-fg-2">{blocked ? 'Dubbing opens once this video has an approved render.' : 'Pick languages on the left. Each one becomes its own video.'}</p>
            )}
            <div className="flex flex-col gap-1.5 rounded-ctl bg-surface-2 px-4 py-3.5">
              <strong className="text-sm">Why “Check” matters</strong>
              <p className="text-sm leading-relaxed text-fg-2">A translated line often runs longer than the original. CreatorFlow shortens it to fit the scene, then a back-translation check flags any line whose meaning drifted, so a person reads only those lines.</p>
            </div>
          </Card>

          {items.length > 0 && (
            <Card className="flex flex-col gap-3.5 p-5" aria-label="Dubs of this video">
              <h2 className="font-semibold">Dubs of this video</h2>
              {retry.error ? <p role="alert" className="text-sm text-bad">{dubError(retry.error)}</p> : null}
              <Rows
                head={['Language', 'Voice', 'Check', 'Status', 'Cost', '']}
                rows={items.map((d) => {
                  const st = dubStage(d);
                  const canRetry = d.status === 'failed' || (d.status === 'producing' && d.run?.status === 'failed');
                  return {
                    key: d.id,
                    cells: [
                      <span key="l" className="flex flex-col"><strong>{d.languageLabel}</strong><span lang={d.language} className="text-xs text-fg-3">{d.nativeName} · {d.captions}</span></span>,
                      <span key="v" className="text-fg-2">{d.voiceMode === 'same' ? 'Same voice' : 'Native voice'}</span>,
                      <CheckChip key="k" d={d} onOpen={setReport} />,
                      <span key="s" className="flex flex-col items-start gap-1">
                        <span className="inline-flex items-center gap-1.5"><Badge tone={st.tone}>{st.label}</Badge>{preparing(d) && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden />}</span>
                        {d.error && <span className="text-xs text-bad">{d.error}</span>}
                        {d.publishAs === 'audio_tracks' && <span className="text-[11px] text-fg-3">Audio-track publishing: saved for later</span>}
                      </span>,
                      <span key="$" className="font-mono">{d.costCredits} cr</span>,
                      <span key="a" className="flex flex-wrap justify-end gap-1.5">
                        {d.target && <Link href={videoRoot(d.projectId, d.target.videoId)} className="inline-flex h-9 items-center gap-1.5 rounded-ctl border border-line-2 bg-surface px-3 text-sm font-medium hover:bg-surface-2" aria-label={`Open the ${d.languageLabel} video`}><Icon name="external" className="h-3.5 w-3.5" />Open</Link>}
                        {canRetry && <Button variant="secondary" onClick={() => retry.mutate(d.id)} disabled={retry.isPending} aria-label={`Retry the ${d.languageLabel} dub`}><Icon name="retry" />Retry</Button>}
                      </span>,
                    ],
                  };
                })}
              />
              <p className="text-xs text-fg-3">Made {fmtAgo(items[items.length - 1]!.createdAt)}. Each dub goes to client review on its own, like any video.</p>
            </Card>
          )}
        </div>
      </div>
      <FitReportDialog d={openReport} onClose={() => setReport(null)} />
    </>
  );
}

function SourceCard({ src }: { src: DubsView['source'] }) {
  return (
    <div className="flex max-w-full items-center gap-3 rounded-card border border-line bg-surface px-3.5 py-2.5">
      {src.version?.thumbUrl
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={src.version.thumbUrl} alt="" className="h-[52px] w-[30px] shrink-0 rounded-[6px] object-cover" />
        : <span className="h-[52px] w-[30px] shrink-0 rounded-[6px] bg-surface-3" aria-hidden />}
      <span className="flex min-w-0 flex-col gap-0.5">
        <strong className="truncate text-base">{src.title}{src.version ? ` · v${src.version.version}` : ''}</strong>
        <span className="text-xs text-fg-2">
          {src.languageLabel}{src.version ? ` · ${fmtDur(src.version.durationMs)} · ${src.version.basis === 'approved' ? 'approved by client' : 'final'}` : ' · not approved yet'}
        </span>
      </span>
    </div>
  );
}

/** A table from 768 px; stacked label/value cards below, so a phone never scrolls sideways. */
export function Rows({ head, rows }: { head: string[]; rows: { key: string; cells: React.ReactNode[] }[] }) {
  return (
    <>
      <table className="hidden w-full border-collapse md:table">
        <thead>
          <tr>{head.map((h, i) => <th key={i} scope="col" className={cx('border-b border-line px-3 py-2.5 text-left text-xs font-semibold text-fg-3', h === 'Cost' && 'text-right')}>{h || <span className="sr-only">Actions</span>}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              {r.cells.map((c, i) => <td key={i} className={cx('border-b border-line px-3 py-3 align-middle text-base', head[i] === 'Cost' && 'text-right')}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="flex flex-col gap-2 md:hidden">
        {rows.map((r) => (
          <li key={r.key} className="rounded-ctl border border-line p-3">
            <dl className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-base">
              {r.cells.map((c, i) => (
                <div key={i} className="contents">
                  <dt className="text-xs text-fg-3">{head[i] || 'Actions'}</dt>
                  <dd className="min-w-0 break-words">{c}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}
