'use client';
// docs/27 phase C: test shots for a draft Style Pack — 3 stills and a short clip for a sample sentence (plus the
// original character sheet), shown next to the reference frames so the team can judge the look before approving.
import { STYLE_TEST_LIMITS, type RunStyleTestsBody, type StylePackView } from '@cf/shared';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Icon } from './icons';
import { Badge, Button, ErrorBanner, Input, Skeleton } from './ui';

function Frame({ url, label, sub, tall = true }: { url: string; label: string; sub?: React.ReactNode; tall?: boolean }) {
  return (
    <figure className="w-36 shrink-0 sm:w-40">
      <a href={url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-ctl border border-line bg-surface-3 transition hover:border-accent">
        <img src={url} alt={label} className={tall ? 'aspect-[9/16] w-full object-cover' : 'w-full object-contain'} loading="lazy" />
      </a>
      <figcaption className="mt-1 text-[11px] text-fg-3">{label}{sub}</figcaption>
    </figure>
  );
}

export function StyleTestShots({ projectId, pack, onChanged }: { projectId: string; pack: StylePackView; onChanged: () => void }) {
  const t = pack.tests;
  const running = t.status === 'queued' || t.status === 'running';
  const editable = pack.status === 'draft';
  const [sample, setSample] = useState(t.sample ?? '');
  const [newCharacter, setNewCharacter] = useState(false);
  useEffect(() => { if (!sample && t.sample) setSample(t.sample); }, [t.sample]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = useMutation({
    mutationFn: () => {
      const body: RunStyleTestsBody = { ...(sample.trim() ? { sample: sample.trim() } : {}), ...(newCharacter ? { newCharacter: true } : {}) };
      return api(`/projects/${projectId}/style-pack/${pack.id}/test-shots`, { method: 'POST', body });
    },
    onSuccess: () => { setNewCharacter(false); onChanged(); },
  });
  const tooShort = !!sample.trim() && sample.trim().length < STYLE_TEST_LIMITS.sampleMin;
  const hasCharacter = !!pack.pack?.characterBrief;
  const last = t.last;

  return (
    <div className="rounded-ctl border border-line">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <Icon name="flask" className="h-4 w-4 text-accent" />
        <span className="text-sm font-medium text-fg">Test shots</span>
        {last && <span className="text-xs text-fg-3">round {last.round}</span>}
        {running && <Badge tone="info"><span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />{t.status === 'queued' ? 'Waiting' : 'Making shots…'}</span></Badge>}
        {t.status === 'failed' && <Badge tone="bad">Failed</Badge>}
        {last && t.outdated && !running && <Badge tone="warn">Pack changed since</Badge>}
      </div>
      <div className="space-y-3 p-3">
        {editable && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (!running && !tooShort) run.mutate(); }}>
            <label className="min-w-[16rem] flex-1 text-sm">
              <span className="text-fg-3">Sample scene</span>
              <Input value={sample} maxLength={STYLE_TEST_LIMITS.sampleMax} placeholder="e.g. Why bees dance to tell each other where flowers are" disabled={running}
                onChange={(e) => setSample(e.target.value)} className="mt-1" />
            </label>
            {hasCharacter && last && (
              <label className="flex h-10 items-center gap-2 text-sm text-fg-2">
                <input type="checkbox" checked={newCharacter} disabled={running} onChange={(e) => setNewCharacter(e.target.checked)} className="accent-[var(--accent)]" />
                Redraw the character
              </label>
            )}
            <Button type="submit" variant={last ? 'secondary' : 'primary'} disabled={running || run.isPending || tooShort}>
              <Icon name={last ? 'retry' : 'flask'} className="h-4 w-4" />{last ? 'Make new test shots' : 'Make test shots'}
            </Button>
          </form>
        )}
        {editable && <p className="text-xs text-fg-3">3 stills and a {STYLE_TEST_LIMITS.clipSeconds}-second clip{hasCharacter ? ', plus a sheet of your original character the first time' : ''}. These use your AI providers and count towards the AI budget.</p>}
        {tooShort && <p className="text-xs text-warn">Write at least {STYLE_TEST_LIMITS.sampleMin} characters.</p>}
        <ErrorBanner error={run.error} />
        {t.status === 'failed' && t.error && <p className="rounded-ctl bg-bad-soft px-3 py-2 text-sm text-bad">{t.error}</p>}
        {last && t.outdated && !running && editable && <p className="rounded-ctl bg-warn-soft px-3 py-2 text-sm text-warn">You changed the look after these shots were made. Make new test shots to see the change.</p>}

        {running && <div className="flex gap-3 overflow-hidden">{[0, 1, 2, 3].map((k) => <Skeleton key={k} className="aspect-[9/16] w-36 shrink-0 sm:w-40" />)}</div>}

        {(last || pack.styleRefs.length > 0) && !running && (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            {pack.styleRefs.length > 0 && (
              <div>
                <p className="mb-2 text-xs font-medium uppercase tracking-wide text-fg-3">Your references</p>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {pack.styleRefs.map((r, i) => <Frame key={r.url} url={r.url} label={`Reference frame ${i + 1}`} sub={<span className="capitalize"> · {r.role}</span>} />)}
                </div>
              </div>
            )}
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-fg-3">{last ? `Made with this pack: “${last.sample}”` : 'Made with this pack'}</p>
              {!last && <p className="text-sm text-fg-3">No test shots yet. Make some to compare them with your references.</p>}
              {last && (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {last.clip && (
                    <figure className="w-36 shrink-0 sm:w-40">
                      <video src={last.clip.url} className="aspect-[9/16] w-full rounded-ctl border border-line bg-black object-cover" autoPlay muted loop playsInline controls />
                      <figcaption className="mt-1 text-[11px] text-fg-3">Clip · {last.clip.providerId}</figcaption>
                    </figure>
                  )}
                  {last.shots.map((s) => <Frame key={s.url} url={s.url} label={s.label} sub={<span> · {s.providerId}</span>} />)}
                  {pack.characterSheet && <Frame url={pack.characterSheet} label="Our character" tall={false} />}
                </div>
              )}
            </div>
          </div>
        )}

        {last && !running && (
          <>
            {last.notes.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs text-fg-3">{last.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
            <details className="text-xs text-fg-3">
              <summary className="cursor-pointer select-none hover:text-fg-2">Prompts sent to the image model</summary>
              <div className="mt-2 space-y-2">
                {last.shots.map((s) => <p key={s.url}><span className="font-medium text-fg-2">{s.label}: </span>{s.prompt}</p>)}
              </div>
            </details>
          </>
        )}
      </div>
    </div>
  );
}
