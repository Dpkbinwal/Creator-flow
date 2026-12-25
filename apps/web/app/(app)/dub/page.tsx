'use client';
// docs/38 §3.4 Dub studio overview: every dub of the workspace, grouped by the video it was dubbed from, with its check
// and progress. Dubs are started from a video's Dub tab (the approved render is what gets dubbed).
import Link from 'next/link';
import { useMemo, useState } from 'react';
import type { DubListItem, DubView } from '@cf/shared';
import { CheckChip, FitReportDialog, Rows } from '../../../components/dub-studio';
import { Icon } from '../../../components/icons';
import { fmtAgo } from '../../../components/list-kit';
import { Badge, Button, Card, Empty, ErrorBanner, PageHeader, Skeleton } from '../../../components/ui';
import { dubError, dubStage, preparing, useAllDubs, useRetryDub } from '../../../lib/dub';
import { videoRoot } from '../../../lib/video-scope';

export default function DubOverviewPage() {
  const q = useAllDubs();
  const retry = useRetryDub();
  const [report, setReport] = useState<DubView | null>(null);
  const items = useMemo(() => q.data ?? [], [q.data]);
  const groups = useMemo(() => {
    const m = new Map<string, DubListItem[]>();
    for (const d of items) m.set(d.sourceVideoId, [...(m.get(d.sourceVideoId) ?? []), d]);
    return [...m.values()];
  }, [items]);
  const openReport = report ? items.find((d) => d.id === report.id) ?? report : null;
  const toRead = items.reduce((n, d) => n + d.flagged, 0);
  const working = items.filter((d) => preparing(d) || (d.status === 'producing' && d.run && ['running', 'waiting', 'paused'].includes(d.run.status))).length;

  return (
    <div className="mx-auto max-w-[1360px]">
      <PageHeader
        title="Dub studio"
        subtitle="One approved video, every language your client's audience speaks. Each dub is its own video: translated, re-voiced, re-captioned and reviewed on its own."
        actions={<Link href="/approvals" className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-base font-medium hover:bg-surface-2"><Icon name="check" />Approved videos</Link>}
      />
      {q.isLoading ? <Skeleton className="h-64" /> : q.error ? <ErrorBanner error={q.error} /> : !items.length ? (
        <Empty
          title="No dubs yet"
          body="Open a video the client approved and use its Dub tab: pick languages, and each one becomes its own video in that language."
          action={<Link href="/projects" className="inline-flex h-9 items-center gap-2 rounded-ctl bg-ink px-3.5 text-base font-medium text-ink-fg hover:opacity-90"><Icon name="folder" />Go to projects</Link>}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2 text-sm">
            <Badge tone="neutral">{items.length} dub{items.length === 1 ? '' : 's'}</Badge>
            <Badge tone={working ? 'info' : 'neutral'}>{working} in progress</Badge>
            <Badge tone={toRead ? 'warn' : 'ok'}>{toRead ? `${toRead} line${toRead === 1 ? '' : 's'} to read` : 'All lines fit'}</Badge>
          </div>
          {retry.error ? <p role="alert" className="text-sm text-bad">{dubError(retry.error)}</p> : null}
          {groups.map((g) => {
            const first = g[0]!;
            return (
              <Card key={first.sourceVideoId} className="flex flex-col gap-3 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate font-semibold">{first.sourceTitle}</h2>
                    <p className="text-sm text-fg-2">{first.clientName} · {g.length} language{g.length === 1 ? '' : 's'} · last asked {fmtAgo(g.reduce((m, d) => (d.createdAt > m ? d.createdAt : m), first.createdAt))}</p>
                  </div>
                  <Link href={`${videoRoot(first.projectId, first.sourceVideoId)}/dub`} className="inline-flex h-9 items-center gap-2 rounded-ctl border border-line-2 bg-surface px-3.5 text-sm font-medium hover:bg-surface-2">
                    <Icon name="plus" />Add languages
                  </Link>
                </div>
                <Rows
                  head={['Language', 'Check', 'Status', 'Cost', '']}
                  rows={g.map((d) => {
                    const st = dubStage(d);
                    const canRetry = d.status === 'failed' || (d.status === 'producing' && d.run?.status === 'failed');
                    return {
                      key: d.id,
                      cells: [
                        <span key="l" className="flex flex-col"><strong>{d.languageLabel}</strong><span lang={d.language} className="text-xs text-fg-3">{d.nativeName} · {d.voiceMode === 'same' ? 'same voice' : 'native voice'}</span></span>,
                        <CheckChip key="k" d={d} onOpen={setReport} />,
                        <span key="s" className="flex flex-col items-start gap-1"><Badge tone={st.tone}>{st.label}</Badge>{d.error && <span className="text-xs text-bad">{d.error}</span>}</span>,
                        <span key="$" className="font-mono">{d.costCredits} cr</span>,
                        <span key="a" className="flex flex-wrap justify-end gap-1.5">
                          {d.target && <Link href={videoRoot(d.projectId, d.target.videoId)} className="inline-flex h-9 items-center gap-1.5 rounded-ctl border border-line-2 bg-surface px-3 text-sm font-medium hover:bg-surface-2" aria-label={`Open the ${d.languageLabel} video of ${first.sourceTitle}`}><Icon name="external" className="h-3.5 w-3.5" />Open</Link>}
                          {canRetry && <Button variant="secondary" onClick={() => retry.mutate(d.id)} disabled={retry.isPending} aria-label={`Retry the ${d.languageLabel} dub`}><Icon name="retry" />Retry</Button>}
                        </span>,
                      ],
                    };
                  })}
                />
              </Card>
            );
          })}
        </div>
      )}
      <FitReportDialog d={openReport} onClose={() => setReport(null)} />
    </div>
  );
}
