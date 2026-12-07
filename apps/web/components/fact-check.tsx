'use client';
// docs/29 §8.3 fact check: what the script claims, checked against the client's own sources. The panel shows each
// claim with its verdict and the exact source quote; the gate (run page) holds a run whose script a source
// contradicts until someone regenerates the script or continues with a written reason.
import { useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import type { ClaimView, FactCheckView, ScriptsView } from '@cf/shared';
import { api, getOrNull, type Run, type RunStep } from '../lib/api';
import { videoRoot } from '../lib/video-scope';
import { Icon } from './icons';
import { Badge, Button, Card, ErrorBanner, Field, Textarea } from './ui';

const VERDICT: Record<ClaimView['verdict'], { label: string; tone: 'ok' | 'bad' | 'warn'; dot: string }> = {
  contradicted: { label: 'Contradicted', tone: 'bad', dot: 'bg-bad' },
  unsupported: { label: 'No source', tone: 'warn', dot: 'bg-warn' },
  supported: { label: 'Supported', tone: 'ok', dot: 'bg-ok' },
};
const ORDER: ClaimView['verdict'][] = ['contradicted', 'unsupported', 'supported'];
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

function ClaimRow({ c }: { c: ClaimView }) {
  const v = VERDICT[c.verdict];
  return (
    <li className="py-2.5">
      <div className="flex items-start gap-2">
        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${v.dot}`} aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-fg">{c.text}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge tone={v.tone}>{v.label}</Badge>
            {c.overriddenAt && <Badge tone="neutral">Continued anyway</Badge>}
          </div>
          {c.evidence.map((e, k) => (
            <figure key={k} className={`mt-2 border-l-2 pl-2.5 ${e.stance === 'contradicts' ? 'border-bad/60' : 'border-ok/60'}`}>
              <blockquote className="text-sm text-fg-2">“{e.quote}”</blockquote>
              <figcaption className="mt-0.5 text-xs text-fg-3">
                <a href={e.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 underline-offset-2 hover:text-fg hover:underline">
                  {e.title || host(e.url)} · {host(e.url)}<Icon name="external" className="h-3 w-3" />
                </a>
              </figcaption>
            </figure>
          ))}
          {c.overrideReason && <p className="mt-1.5 text-xs text-fg-3">Reason: {c.overrideReason}</p>}
        </div>
      </div>
    </li>
  );
}

/** Every checked claim, worst first, with its source quotes. `compact` hides supported claims behind a toggle. */
export function FactCheckList({ fc, compact = false }: { fc: FactCheckView; compact?: boolean }) {
  const [all, setAll] = useState(!compact);
  const sorted = [...fc.claims].sort((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict) || a.seq - b.seq);
  const shown = all ? sorted : sorted.filter((c) => c.verdict !== 'supported');
  return (
    <>
      <ul className="divide-y divide-line">{shown.map((c) => <ClaimRow key={c.id} c={c} />)}</ul>
      {!all && fc.supported > 0 && (
        <button type="button" onClick={() => setAll(true)} className="mt-1 text-xs text-fg-2 underline-offset-2 hover:text-fg hover:underline">
          Show {fc.supported} supported claim{fc.supported === 1 ? '' : 's'}
        </button>
      )}
    </>
  );
}

/** Script page side panel: the newest fact check, or a note that there is nothing to check against. */
export function FactCheckPanel({ fc, version, clientHref }: { fc: FactCheckView | null | undefined; version: number; clientHref?: string }) {
  if (!fc) {
    return (
      <Card className="p-4">
        <h2 className="text-sm font-medium text-fg-2">Fact check</h2>
        <p className="mt-2 text-sm text-fg-3">
          Not checked. Add the client’s own sources (news feeds, reports, their website) and new scripts are checked against them.
          {clientHref && <> <Link href={clientHref} className="text-fg-2 underline underline-offset-2 hover:text-fg">Add sources</Link></>}
        </p>
      </Card>
    );
  }
  const stale = fc.scriptVersion !== version;
  const total = fc.claims.length;
  return (
    <Card className="p-4" role="region" aria-label="Fact check">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-fg-2">Fact check</h2>
        <span className="text-xs text-fg-3">v{fc.scriptVersion}</span>
      </div>
      {total === 0 ? (
        <p className="mt-2 text-sm text-fg-3">No checkable facts (numbers, dates, findings) in this script.</p>
      ) : (
        <>
          <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
            {ORDER.map((v) => { const n = fc[v]; return n ? <span key={v} className={VERDICT[v].dot} style={{ width: `${(n / total) * 100}%` }} /> : null; })}
          </div>
          <p className="mt-1.5 text-xs text-fg-2">
            {fc.supported} supported · {fc.unsupported} without a source · <span className={fc.contradicted ? 'font-medium text-bad' : ''}>{fc.contradicted} contradicted</span>
          </p>
          <div className="mt-2"><FactCheckList fc={fc} compact /></div>
        </>
      )}
      {stale && <p className="mt-2 text-xs text-fg-3">Checked on version {fc.scriptVersion}. Edits since then are checked when the script is regenerated.</p>}
    </Card>
  );
}

/** Run page gate: the script says something the client’s own sources contradict. */
export function FactGate({ step, run, busy, onDone, onRegenerate }: { step: RunStep; run: Run; busy: boolean; onDone: (r: Run) => void; onRegenerate: () => void }) {
  const [reason, setReason] = useState('');
  const scripts = useQuery({
    queryKey: ['content', run.videoId, 'scripts', 'factgate', step.outputVersions],
    queryFn: () => getOrNull<ScriptsView>(`/videos/${run.videoId}/scripts`),
  });
  const go = useMutation({
    mutationFn: async () => (await api<Run>(`/runs/${run.id}/gates/facts`, { method: 'POST', body: { reason: reason.trim() } })).data,
    onSuccess: onDone,
  });
  const fc = scripts.data?.current?.factCheck ?? null;
  const bad = fc?.claims.filter((c) => c.verdict === 'contradicted' && !c.overriddenAt) ?? [];
  const short = reason.trim().length < 5;
  return (
    <Card className="mb-6 border-bad/40 p-5 shadow-[0_0_0_4px_var(--bad-soft)]" role="region" aria-label="Fact check needs review">
      <div className="flex items-start gap-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-bad-soft text-bad"><Icon name="shield" /></span>
        <div className="min-w-0">
          <p className="font-medium">The script says something the client’s sources contradict</p>
          <p className="mt-0.5 text-base text-fg-2">
            The run is paused here so nothing more is spent on a wrong fact. Regenerate or edit the script, or continue with a reason (it is recorded).
          </p>
        </div>
      </div>
      {scripts.isLoading ? (
        <p className="mt-3 text-sm text-fg-3">Loading the fact check…</p>
      ) : bad.length ? (
        <div className="mt-3 rounded-ctl border border-line px-3"><ul className="divide-y divide-line">{bad.map((c) => <ClaimRow key={c.id} c={c} />)}</ul></div>
      ) : step.errorMessage ? (
        <p className="mt-3 rounded-ctl border border-bad/30 bg-bad-soft px-3 py-2 text-sm text-fg">{step.errorMessage}</p>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={onRegenerate}><Icon name="retry" className="h-3.5 w-3.5" />Regenerate script</Button>
        <Link href={`${videoRoot(run.projectId, run.videoId)}/script`}><Button variant="secondary">Edit script<Icon name="chevron" className="h-3.5 w-3.5" /></Button></Link>
      </div>
      <form className="mt-4 max-w-xl border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); if (!short) go.mutate(); }}>
        <Field label="Continue anyway" hint="Say why the script is right (for example, the source is out of date). At least 5 characters.">
          <Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="The client confirmed the new figure on today’s call." />
        </Field>
        <ErrorBanner error={go.error} />
        <Button type="submit" variant="ghost" className="mt-2" disabled={short || go.isPending}>Continue anyway</Button>
      </form>
    </Card>
  );
}
