'use client';
// docs/35 G14: what a client's videos achieved, on the client page. The private report link the client opens (expiry,
// revoke, monthly email) moved to the report builder (docs/38 §3.9, client-report-builder.tsx), linked from here.
// The report shows results only: never AI spend.
import Link from 'next/link';
import { fmtCompact, fmtRate, useAnalyticsSummary } from '../lib/analytics';
import { Icon } from './icons';
import { Card } from './ui';

const KEYS = ['views', 'engagementRate', 'posts'] as const;

export function ClientResultsCard({ clientId, clientName, isAdmin, hasEmail }: { clientId: string; clientName: string; isAdmin: boolean; hasEmail: boolean }) {
  const s = useAnalyticsSummary({ range: 30, clientId }).data;
  const kpis = KEYS.map((k) => s?.kpis.find((x) => x.key === k)).filter(Boolean);
  return (
    <Card className="overflow-hidden" data-testid="client-results">
      <div className="flex items-baseline justify-between gap-2 border-b border-line px-5 py-3.5">
        <div><h2 className="font-semibold tracking-tight">Results</h2><p className="text-sm text-fg-3">Last 30 days, all platforms.</p></div>
        <Link href={`/analytics?clientId=${clientId}`} className="text-sm text-accent hover:underline">Analytics</Link>
      </div>
      <div className="grid grid-cols-3 divide-x divide-line">
        {kpis.length ? kpis.map((k) => (
          <div key={k!.key} className="px-4 py-3">
            <p className="text-xs text-fg-3">{k!.key === 'views' ? 'Views' : k!.key === 'posts' ? 'Posts' : 'Engagement'}</p>
            <p className="font-mono text-lg font-semibold">{k!.key === 'engagementRate' ? fmtRate(k!.value) : fmtCompact(k!.value)}</p>
          </div>
        )) : <p className="col-span-3 px-5 py-3 text-sm text-fg-3">{s ? 'Nothing published in the last 30 days.' : 'Loading…'}</p>}
      </div>
      {s?.top[0] && (
        <p className="border-t border-line px-5 py-2.5 text-sm text-fg-2">Best: <b className="font-medium text-fg">{s.top[0].title || s.top[0].projectTitle}</b> · {fmtCompact(s.top[0].totals.views)} views</p>
      )}
      {isAdmin && (
        <a href="#client-report" className="flex items-center gap-2 border-t border-line px-5 py-3 text-sm text-accent hover:bg-surface-2" data-testid="report-builder-link">
          <Icon name="share" className="h-3.5 w-3.5" />Share a monthly report with {clientName}{hasEmail ? '' : ' (add a contact email to send it)'}
        </a>
      )}
    </Card>
  );
}
