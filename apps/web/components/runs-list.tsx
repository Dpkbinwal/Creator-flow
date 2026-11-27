'use client';
import Link from 'next/link';
import type { RunSummary } from '../lib/api';
import { RunStatusBadge } from './run';

export const NODE_LABEL: Record<string, string> = {
  start: 'Start', niche: 'Niche discovery', research: 'Research', script: 'Script', story: 'Storyboard', voice: 'Voice', image: 'Images',
  video: 'Video', edit: 'Edit & render', qc: 'QC', approval: 'Client approval', publish: 'Publish', analytics: 'Analytics',
};

export function RunsList({ runs, showProject = true }: { runs: RunSummary[]; showProject?: boolean }) {
  return (
    <ul className="divide-y divide-line">
      {runs.map((r) => (
        <li key={r.id}>
          <Link href={`/runs/${r.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 hover:bg-surface-2">
            <div className="min-w-0">
              <p className="truncate font-medium">{showProject ? r.projectTitle : new Date(r.startedAt).toLocaleString()}</p>
              <p className="text-sm text-fg-3">
                {r.templateKey} · {r.progress.done}/{r.progress.total} steps
                {r.currentNode && ['running', 'waiting', 'paused', 'failed'].includes(r.status) ? ` · at ${NODE_LABEL[r.currentNode] ?? r.currentNode}` : ''}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <span className="font-mono text-sm text-fg-2">${r.costActual.toFixed(2)}</span>
              <RunStatusBadge status={r.status} gateReason={r.gateReason} />
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
