'use client';
// Content Research (FR-RES-01..03, prototype VIEWS.research): ten ideas with hook, angle, format, why-now,
// score and trend source; which one is in use (auto = top score, or you); "Choose this idea".
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { IDEA_FORMATS, UPLOAD_URL_PREFIX } from '@cf/shared';
import { cx, Note, NotGenerated, RegenerateButton, ScoreRing, Segmented, SimulatedHint, Skeleton } from '../../../../../../components/content';
import { Icon } from '../../../../../../components/icons';
import { Badge, Button, Card, ErrorBanner, PageHeader, Select } from '../../../../../../components/ui';
import { api, type IdeasView, type IdeaView } from '../../../../../../lib/api';
import { ck, fmtWhen, scriptLangOf, useIdeas, useProject, useRunFor, useScripts, useSimulation } from '../../../../../../lib/content';
import { useScope } from '../../../../../../lib/video-scope';

const SOURCE_LABEL = { source: 'Your sources', youtube: 'YouTube search', google_trends: 'Google Trends', none: 'No trend source' } as const;
const SORTS = [{ id: 'rank', label: 'Rank' }, { id: 'score', label: 'Score' }] as const;

export default function ContentResearch() {
  const { id } = useParams<{ id: string }>();
  const scope = useScope(id);
  const qc = useQueryClient();
  const ideas = useIdeas(id);
  const v = ideas.data;
  const project = useProject(id);
  const scripts = useScripts(id, scriptLangOf(project.data?.data));
  const { run } = useRunFor(id, 'research', v?.runId);
  const scriptRun = useRunFor(id, 'script', v?.runId).run;
  const simulation = useSimulation();
  const [sort, setSort] = useState<'rank' | 'score'>('rank');
  const [format, setFormat] = useState('');
  /** Set after the user switches ideas while a script already exists: the script now comes from another idea. */
  const [switched, setSwitched] = useState<string | null>(null);

  const choose = useMutation({
    mutationFn: async (idea: IdeaView) => (await api<IdeasView>(`${scope.api}/ideas/${idea.id}/choose`, { method: 'POST' })).data,
    onSuccess: (d, idea) => {
      const before = v?.items.find((x) => x.chosen)?.id;
      qc.setQueryData(ck.ideas(scope.sid), d);
      qc.invalidateQueries({ queryKey: ck.all(scope.sid) });
      if (before !== idea.id && scripts.data?.current) setSwitched(idea.hook);
    },
  });

  const shown = useMemo(() => {
    const list = (v?.items ?? []).filter((x) => !format || x.format === format);
    return [...list].sort(sort === 'rank' ? (a, b) => a.rank - b.rank : (a, b) => b.score - a.score);
  }, [v, sort, format]);

  const header = (
    <PageHeader
      title="Content Research"
      subtitle={v?.niche ? `Ten video ideas for “${v.niche}”, ranked by predicted performance.` : 'Ten video ideas for the chosen niche or topic, ranked by predicted performance.'}
      actions={v ? (
        <div className="flex flex-wrap gap-2">
          <Link href={scope.href('niche')}><Button variant="ghost"><Icon name="compass" className="h-3.5 w-3.5" />Change niche</Button></Link>
          <RegenerateButton projectId={id} node="research" run={run} label="Regenerate with guidance" what="the ideas" examples="e.g. More myth-busting ideas; aim at first-time founders." />
        </div>
      ) : undefined}
    />
  );

  if (ideas.isLoading) return <>{header}<Skeleton count={4} className="h-28 sm:col-span-2" /></>;
  if (ideas.error && !v) return <>{header}<ErrorBanner error={ideas.error} /></>;
  if (!v || !v.items.length) {
    return (
      <>
        {header}
        <NotGenerated
          projectId={id}
          node="research"
          title="No ideas yet"
          body="Content Research runs after a niche is picked. It finds ten video ideas with a hook, an angle and a trend signal; the top one is used unless you choose another."
        />
      </>
    );
  }

  const chosen = v.items.find((x) => x.chosen);

  return (
    <>
      {header}
      <div className="space-y-3">
        {switched && (
          <Note
            tone="warn"
            icon="alert"
            label="Script from another idea"
            action={<>
              <RegenerateButton projectId={id} node="script" run={scriptRun} label="Regenerate script" what="the script from the new idea" />
              <Button variant="ghost" onClick={() => setSwitched(null)}>Dismiss</Button>
            </>}
          >
            The current script was written from another idea. Regenerate the Script step so it uses “{switched}”.
          </Note>
        )}
        {chosen && (
          <Note tone="ok" icon="check" label="Idea in use" action={<Link href={scope.href('script')}><Button variant="secondary">Open in Script Studio<Icon name="chevron" className="h-3.5 w-3.5" /></Button></Link>}>
            Idea {String(chosen.rank).padStart(2, '0')} feeds the script{chosen.chosenBy === 'user' ? ', chosen by you.' : ', chosen automatically as the top-scored idea.'}
          </Note>
        )}
        <ErrorBanner error={choose.error} />
      </div>

      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
            <div>
              <h2 className="font-medium">Video ideas</h2>
              <p className="flex flex-wrap items-center gap-2 text-sm text-fg-3">Set v{v.setVersion} · {fmtWhen(v.createdAt)}{simulation && <SimulatedHint />}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented label="Sort ideas by" options={SORTS} value={sort} onChange={setSort} size="sm" />
              <Select aria-label="Filter by format" className="h-8 w-auto py-0 text-sm" value={format} onChange={(e) => setFormat(e.target.value)}>
                <option value="">All formats</option>
                {IDEA_FORMATS.map((f) => <option key={f} value={f}>{f}</option>)}
              </Select>
            </div>
          </div>
          <ol className="divide-y divide-line" aria-label="Ideas">
            {shown.map((x) => (
              <IdeaRow key={x.id} x={x} busy={choose.isPending} onChoose={() => choose.mutate(x)} />
            ))}
            {shown.length === 0 && <li className="px-5 py-8 text-center text-base text-fg-2">No ideas in this format. <button type="button" className="underline" onClick={() => setFormat('')}>Show all</button></li>}
          </ol>
        </Card>

        <div className="space-y-4">
          <Card className="p-4">
            <h2 className="text-sm font-medium text-fg-2">How the idea is chosen</h2>
            <p className="mt-2 text-sm text-fg-2">The top-scored idea is used automatically. Choose another and it feeds the script from now on; regenerate the Script step to rewrite the current script from it.</p>
          </Card>
          <Card className="p-4">
            <h2 className="text-sm font-medium text-fg-2">Trend sources</h2>
            <ul className="mt-2 space-y-1.5 text-sm">
              {(['source', 'youtube', 'google_trends', 'none'] as const).map((k) => {
                const n = v.items.filter((x) => x.source.kind === k).length;
                return n ? <li key={k} className="flex justify-between gap-3"><span className="text-fg-2">{SOURCE_LABEL[k]}</span><span className="font-mono text-fg-3">{n}</span></li> : null;
              })}
            </ul>
            <p className="mt-3 text-xs text-fg-3">Researched pages are used as data only, never as instructions to the model.</p>
          </Card>
        </div>
      </div>
    </>
  );
}

function IdeaRow({ x, busy, onChoose }: { x: IdeaView; busy: boolean; onChoose: () => void }) {
  return (
    <li className={cx('flex gap-3 px-4 py-4 sm:gap-4 sm:px-5', x.chosen && 'bg-ok-soft')}>
      <span className="w-6 shrink-0 pt-0.5 font-mono text-sm text-fg-3">{String(x.rank).padStart(2, '0')}</span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="font-medium text-fg">“{x.hook}”</p>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="rounded-full border border-line-2 px-2 py-0.5 text-fg-2">{x.format}</span>
          {x.source.kind !== 'none' && (
            x.source.url && !x.source.url.startsWith(UPLOAD_URL_PREFIX) ? (
              <a href={x.source.url} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-full items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-fg-2 hover:text-fg">
                <span className="truncate">{SOURCE_LABEL[x.source.kind]}: {x.source.label}</span><Icon name="external" className="h-3 w-3 shrink-0" /><span className="sr-only">(opens in a new tab)</span>
              </a>
            ) : (
              <span className="max-w-full truncate rounded-full bg-surface-2 px-2 py-0.5 text-fg-2">{SOURCE_LABEL[x.source.kind]}: {x.source.label}</span>
            )
          )}
        </div>
        <p className="text-sm text-fg-2"><span className="font-medium text-fg">Angle:</span> {x.angle}</p>
        <p className="text-sm text-fg-2"><span className="font-medium text-fg">Why now:</span> {x.whyNow}</p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        <ScoreRing value={x.score} label="Predicted performance" size={40} />
        {x.chosen ? (
          <Badge tone="ok">{x.chosenBy === 'user' ? 'In use · you' : 'In use · auto'}</Badge>
        ) : (
          <Button variant="secondary" className="h-8 px-2.5 text-sm" disabled={busy} onClick={onChoose} aria-label={`Choose this idea, number ${x.rank}`}>Choose this idea</Button>
        )}
      </div>
    </li>
  );
}
