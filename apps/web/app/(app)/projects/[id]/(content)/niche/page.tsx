'use client';
// Niche Discovery (FR-NIC-01..03, prototype VIEWS.niches): 10 scored niches, which one was picked,
// sort/filter, version history and "Regenerate with guidance". Picking happens here too while the run waits at the gate.
// FR-NIC-02: any niche can be locked for the client; new runs then skip Niche Discovery and use it.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { cx, Facts, Note, NotGenerated, RegenerateButton, ScoreRing, Segmented, SimulatedHint, Skeleton } from '../../../../../../components/content';
import { Icon } from '../../../../../../components/icons';
import { Badge, Button, Card, ErrorBanner, Input, PageHeader, Select } from '../../../../../../components/ui';
import { api, type NicheItem, type Run } from '../../../../../../lib/api';
import { ck, fmtWhen, useNiches, useProject, useRunFor, useSimulation } from '../../../../../../lib/content';
import { useNicheLock } from '../../../../../../lib/niche-lock';
import { useScope } from '../../../../../../lib/video-scope';

type Sort = 'score' | 'competition' | 'az';
const SORTS = [{ id: 'score', label: 'Score' }, { id: 'competition', label: 'Lowest competition' }, { id: 'az', label: 'A–Z' }] as const;
const COMP_ORDER = { low: 0, medium: 1, high: 2 } as const;
const COMP_TONE = { low: 'ok', medium: 'warn', high: 'bad' } as const;
const COMPS = [{ id: 'all', label: 'All' }, { id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] as const;

export default function NicheDiscovery() {
  const { id } = useParams<{ id: string }>();
  const scope = useScope(id);
  const qc = useQueryClient();
  const [version, setVersion] = useState<number | null>(null);
  const niches = useNiches(id, version);
  const v = niches.data;
  const { run } = useRunFor(id, 'niche', v?.runId);
  const simulation = useSimulation();
  const project = useProject(id);
  const clientId = project.data?.data.clientId;
  const { client, lock, set: setLock } = useNicheLock(clientId);
  const clientName = client.data?.data.name ?? 'this client';

  const [sort, setSort] = useState<Sort>('score');
  const [comp, setComp] = useState<(typeof COMPS)[number]['id']>('all');
  const [format, setFormat] = useState('');
  const [q, setQ] = useState('');

  const isLatest = !version || version === v?.versions;
  const gate = isLatest ? run?.steps.find((s) => s.node === 'niche' && s.status === 'waiting_gate' && (!s.gateReason || s.gateReason === 'pick_niche')) : undefined;
  const pick = useMutation({
    mutationFn: async (nicheIndex: number) => (await api<Run>(`/runs/${run!.id}/gates/niche`, { method: 'POST', body: { nicheIndex } })).data,
    onSuccess: (r) => {
      qc.setQueryData(['run', r.id], r);
      qc.invalidateQueries({ queryKey: ck.all(id) });
      qc.invalidateQueries({ queryKey: ['runs'] });
    },
  });

  // Rank is by score in the stored order, so "#1" means the same thing whatever the sort.
  const ranked = useMemo(() => {
    const items = (v?.items ?? []).map((n, index) => ({ n, index }));
    const byScore = [...items].sort((a, b) => b.n.score - a.n.score);
    return items.map((x) => ({ ...x, rank: byScore.indexOf(x) + 1 }));
  }, [v]);
  const formats = useMemo(() => [...new Set((v?.items ?? []).flatMap((n) => n.formats))].sort(), [v]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = ranked.filter(({ n }) =>
      (comp === 'all' || n.competition === comp) &&
      (!format || n.formats.includes(format)) &&
      (!needle || `${n.title} ${n.audience} ${n.why} ${n.monetisation}`.toLowerCase().includes(needle)));
    const cmp: Record<Sort, (a: (typeof list)[number], b: (typeof list)[number]) => number> = {
      score: (a, b) => b.n.score - a.n.score,
      competition: (a, b) => COMP_ORDER[a.n.competition] - COMP_ORDER[b.n.competition] || b.n.score - a.n.score,
      az: (a, b) => a.n.title.localeCompare(b.n.title),
    };
    return list.sort(cmp[sort]);
  }, [ranked, comp, format, q, sort]);

  const header = (
    <PageHeader
      title="Niche Discovery"
      subtitle="Ten niches for this client, scored out of 100 on audience demand, competition and monetisation. The one you pick drives research and the script."
      actions={v ? <RegenerateButton projectId={id} node="niche" run={run} label="Regenerate with guidance" what="the niche set" examples="e.g. Focus on B2B niches; avoid finance and health topics." /> : undefined}
    />
  );

  if (niches.isLoading) return <>{header}<Skeleton count={6} className="h-56" /></>;
  if (niches.error && !v) return <>{header}<ErrorBanner error={niches.error} /></>;
  if (!v) {
    return (
      <>
        {header}
        <NotGenerated
          projectId={id}
          node="niche"
          title="No niches yet"
          body="Niche Discovery is the first AI step of a run. It scores ten niches for this client, you pick one, and the rest of the run continues from it. Runs started with “Bring your own topic” skip it."
        />
      </>
    );
  }

  const selected = v.selectedIndex !== null ? v.items[v.selectedIndex] : null;
  const filtered = comp !== 'all' || !!format || !!q.trim();

  return (
    <>
      {header}
      <div className="space-y-3">
        {!isLatest && (
          <Note tone="info" icon="history" action={<Button variant="secondary" onClick={() => setVersion(null)}>Back to latest</Button>}>
            You are looking at version {v.version}. Runs use the latest version (v{v.versions}).
          </Note>
        )}
        {selected ? (
          <Note tone="ok" icon="check" label="Picked niche" action={<Link href={scope.href('research')}><Button variant="secondary">See ideas<Icon name="chevron" className="h-3.5 w-3.5" /></Button></Link>}>
            Picked: <b className="font-medium text-fg">{selected.title}</b>. Content Research generates ideas for this niche.
          </Note>
        ) : gate ? (
          <Note tone="warn" icon="clock" label="Waiting for a niche">
            The run is waiting for you to pick a niche. Choose one below with <b className="font-medium text-fg">Use this niche</b>, and the run continues on its own.
          </Note>
        ) : null}
        {lock && (
          <Note tone="info" icon="lock" label="Niche locked" action={<Button variant="secondary" disabled={setLock.isPending} onClick={() => setLock.mutate(null)}>Unlock</Button>}>
            {clientName}’s niche is locked to <b className="font-medium text-fg">{lock.title}</b>. New runs skip Niche Discovery and write for this niche.
          </Note>
        )}
        {v.guidance && <Note tone="neutral" icon="spark">Made with guidance: “{v.guidance}”</Note>}
        <ErrorBanner error={pick.error ?? setLock.error} />
      </div>

      <Card className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
        <label className="flex items-center gap-2 text-sm text-fg-2">
          Version
          <Select className="h-8 w-auto py-0 text-sm" value={version ?? v.versions} onChange={(e) => setVersion(Number(e.target.value) === v.versions ? null : Number(e.target.value))}>
            {Array.from({ length: v.versions }, (_, i) => v.versions - i).map((n) => <option key={n} value={n}>v{n}{n === v.versions ? ' (latest)' : ''}</option>)}
          </Select>
        </label>
        <span className="flex flex-wrap items-center gap-2 text-sm text-fg-3">
          Generated {fmtWhen(v.createdAt)}{v.providerId && <> · <span className="font-mono">{v.providerId}</span></>}
          {simulation && <SimulatedHint />}
          {niches.isFetching && <span aria-live="polite">Updating…</span>}
        </span>
      </Card>

      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3">
        <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-fg-3">Sort by</span><Segmented label="Sort niches by" options={SORTS} value={sort} onChange={setSort} /></div>
        <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-fg-3">Competition</span><Segmented label="Filter by competition" options={COMPS} value={comp} onChange={setComp} /></div>
        <Select aria-label="Filter by format" className="h-8 w-auto py-0 text-sm" value={format} onChange={(e) => setFormat(e.target.value)}>
          <option value="">All formats</option>
          {formats.map((f) => <option key={f} value={f}>{f}</option>)}
        </Select>
        <Input aria-label="Search niches" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} className="h-8 sm:w-48" />
      </div>

      {shown.length === 0 ? (
        <Card className="mt-4 px-5 py-8 text-center text-base text-fg-2">
          No niches match these filters. <button type="button" className="underline underline-offset-2" onClick={() => { setComp('all'); setFormat(''); setQ(''); }}>Clear filters</button>
        </Card>
      ) : (
        <ul className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Niches">
          {shown.map(({ n, index, rank }) => (
            <NicheCard
              key={index}
              n={n}
              rank={rank}
              picked={v.selectedIndex === index}
              canPick={!!gate}
              busy={pick.isPending}
              onPick={() => pick.mutate(index)}
              researchHref={scope.href('research')}
              locked={!!lock && lock.title === n.title}
              lockLabel={`Lock for ${clientName}`}
              onLock={clientId && !setLock.isPending ? () => setLock.mutate({ title: n.title, audience: n.audience }) : undefined}
            />
          ))}
        </ul>
      )}
      {filtered && shown.length > 0 && <p className="mt-3 text-sm text-fg-3">Showing {shown.length} of {v.items.length} niches.</p>}
    </>
  );
}

function NicheCard({ n, rank, picked, canPick, busy, onPick, researchHref, locked, lockLabel, onLock }: {
  n: NicheItem; rank: number; picked: boolean; canPick: boolean; busy: boolean; onPick: () => void; researchHref: string;
  locked: boolean; lockLabel: string; onLock?: () => void;
}) {
  return (
    <li className={cx('flex flex-col gap-3 rounded-card border bg-surface p-4', picked ? 'border-ok/60 ring-1 ring-ok/30' : 'border-line')}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="font-mono text-xs text-fg-3">#{rank} by score</span>
          <h3 className="mt-0.5 text-md font-semibold leading-snug tracking-tight">{n.title}</h3>
        </div>
        <ScoreRing value={n.score} label="Opportunity score" />
      </div>
      <p className="text-base text-fg-2">{n.why}</p>
      <Facts
        items={[
          ['Audience', n.audience],
          ['Monetisation', n.monetisation],
          ['Competition', <Badge key="c" tone={COMP_TONE[n.competition]}>{n.competition[0].toUpperCase() + n.competition.slice(1)}</Badge>],
        ]}
      />
      <div className="flex flex-wrap gap-1.5" aria-label="Formats">
        {n.formats.map((f) => <span key={f} className="rounded-full border border-line-2 px-2 py-0.5 text-xs text-fg-2">{f}</span>)}
      </div>
      <div className="mt-auto flex items-center gap-2 pt-1">
        {picked ? (
          <>
            <Badge tone="ok">Picked</Badge>
            <Link href={researchHref} className="whitespace-nowrap text-sm text-fg-2 hover:text-fg">Generate ideas →</Link>
          </>
        ) : canPick ? (
          <Button variant="secondary" className="h-8 text-sm" disabled={busy} onClick={onPick}>Use this niche</Button>
        ) : null}
        {locked ? (
          <span className="ml-auto"><Badge tone="info"><span className="inline-flex items-center gap-1"><Icon name="lock" className="h-3 w-3" />Locked</span></Badge></span>
        ) : (
          <button type="button" onClick={onLock} disabled={!onLock} title={`${lockLabel}: new runs skip Niche Discovery`} aria-label={lockLabel}
            className="ml-auto inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-ctl px-2 text-xs text-fg-3 hover:bg-surface-2 hover:text-fg disabled:opacity-50">
            <Icon name="lock" className="h-3.5 w-3.5" />Lock niche
          </button>
        )}
      </div>
    </li>
  );
}
