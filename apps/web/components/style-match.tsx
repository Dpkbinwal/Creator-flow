'use client';
// docs/27 phase E: how close the latest render is to the project's style references (advisory: it never blocks
// publishing), with the differences found and a "Closer to the references" action that remakes the picture scenes with
// the judge's guidance.
import type { StyleScoreView } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { api, type Run } from '../lib/api';
import { regenerateState, useStepCommand } from '../lib/content';
import { Icon } from './icons';
import { Badge, Button, ErrorBanner, Textarea } from './ui';

interface State { score: StyleScoreView | null; lookActive: boolean }

const tone = (n: number | null) => (n === null ? 'neutral' : n >= 75 ? 'ok' : n >= 50 ? 'warn' : 'bad') as 'neutral' | 'ok' | 'warn' | 'bad';
const bar = (n: number) => (n >= 75 ? 'bg-ok' : n >= 50 ? 'bg-warn' : 'bg-bad');

export function StyleMatchCard({ videoId, projectId, run }: { videoId: string; projectId: string; run: Run | undefined }) {
  const qc = useQueryClient();
  const key = ['style-score', videoId];
  const q = useQuery({
    queryKey: key,
    queryFn: async () => (await api<State>(`/videos/${videoId}/style-score`)).data,
    refetchInterval: (x) => (x.state.data?.score && ['queued', 'running'].includes(x.state.data.score.status) ? 2500 : 15_000),
  });
  const rescore = useMutation({ mutationFn: () => api(`/videos/${videoId}/style-score`, { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: key }) });
  const cmd = useStepCommand(projectId);
  const [guidance, setGuidance] = useState<string | null>(null);
  const s = q.data?.score ?? null;
  if (!q.data || (!s && !q.data.lookActive)) return null; // no project look: nothing to compare with

  const working = !!s && ['queued', 'running'].includes(s.status);
  const regen = regenerateState(run, 'image');
  const text = guidance ?? s?.guidance ?? '';

  return (
    <div className="space-y-3 rounded-ctl border border-line p-3" role="group" aria-label="Style match">
      <div className="flex flex-wrap items-center gap-2">
        <Icon name="eye" className="h-4 w-4 text-accent" />
        <b className="text-sm font-medium text-fg">Style match</b>
        {s?.status === 'ready' && s.score !== null && <Badge tone={tone(s.score)}>{s.score}/100</Badge>}
        {working && <Badge tone="info"><span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />Comparing with the references…</span></Badge>}
        {s?.status === 'failed' && <Badge tone="bad">Not scored</Badge>}
        {s?.source === 'measured' && s.status === 'ready' && <Badge tone="neutral">Measured only</Badge>}
        {s?.source === 'ai' && <Badge tone="accent">Compared by AI{s.providerId ? ` · ${s.providerId}` : ''}</Badge>}
        <span className="ml-auto text-xs text-fg-3">Advisory: it never blocks publishing</span>
      </div>

      {!s && <p className="text-sm text-fg-3">The next render is compared with your <Link href={`/projects/${projectId}/style`} className="text-accent hover:underline">style references</Link>.</p>}
      {s?.status === 'failed' && s.error && <p className="rounded-ctl bg-bad-soft px-3 py-2 text-sm text-bad">{s.error}</p>}

      {s?.status === 'ready' && (
        <>
          <div className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
            {s.parts.map((p) => (
              <div key={p.key} className="text-sm" title={p.detail}>
                <div className="flex justify-between text-xs"><span className="text-fg-2">{p.label}</span><span className="tabular-nums text-fg-3">{p.score === null ? '—' : p.score}</span></div>
                <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-surface-3">{p.score !== null && <div className={`h-full ${bar(p.score)}`} style={{ width: `${p.score}%` }} />}</div>
              </div>
            ))}
          </div>
          {s.notes.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-sm text-fg-2">{s.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          {run && (
            <div className="space-y-2 border-t border-line pt-3">
              <label className="block text-sm">
                <span className="text-fg-3">Closer to the references: what to change in the pictures</span>
                <Textarea rows={2} value={text} maxLength={1000} placeholder="e.g. warmer rim light, rounder shapes, more saturated colours" onChange={(e) => setGuidance(e.target.value)} className="mt-1 text-sm" />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" disabled={!regen.ok || cmd.isPending || !text.trim()} title={regen.ok ? 'Remakes the picture scenes and their clips with this guidance, then renders again (AI calls)' : regen.reason}
                  onClick={() => cmd.mutate({ runId: run.id, node: 'image', command: 'regenerate', guidance: text, withClips: true })}>
                  <Icon name="spark" className="h-4 w-4" />{cmd.isPending ? 'Starting…' : 'Closer to the references'}
                </Button>
                <Button variant="ghost" disabled={rescore.isPending} onClick={() => rescore.mutate()}>Check again</Button>
                {cmd.isSuccess && <span className="text-xs text-ok">Remaking the pictures; a new render and score follow.</span>}
                {!regen.ok && <span className="text-xs text-fg-3">{regen.reason}</span>}
              </div>
              <ErrorBanner error={cmd.error ?? rescore.error} />
            </div>
          )}
        </>
      )}
      <ErrorBanner error={q.error} />
    </div>
  );
}
