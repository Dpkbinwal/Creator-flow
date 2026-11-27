'use client';
// The project's idea backlog (docs/23 P5): every idea its research produced on the project brief, which video used it,
// and "Make a video" for an unused one (a new video that uses the idea). The planner takes unused ideas by itself too.
import type { BacklogIdea } from '@cf/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, type Project } from '../lib/api';
import { useCreateVideo } from '../lib/videos';
import { Icon } from './icons';
import { cx } from './list-kit';
import { Button, Card, ErrorBanner, Skeleton } from './ui';
import { VideoStatusBadge } from './videos';

export function ProjectIdeas({ project }: { project: Project }) {
  const router = useRouter();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['idea-backlog', project.id], queryFn: async () => (await api<{ items: BacklogIdea[] }>(`/projects/${project.id}/idea-backlog`)).data.items });
  const create = useCreateVideo(project.id);
  const [show, setShow] = useState<'unused' | 'all'>('unused');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const items = q.data ?? [];
  const unused = items.filter((i) => !i.usedBy);
  const shown = show === 'unused' ? unused : items;

  const make = async (idea: BacklogIdea) => {
    setBusy(idea.id); setErr(null);
    try {
      const v = await create.mutateAsync({ title: idea.hook.slice(0, 200) });
      await api(`/videos/${v.id}/ideas/${idea.id}/choose`, { method: 'POST' });
      qc.invalidateQueries({ queryKey: ['idea-backlog', project.id] });
      router.push(`/projects/${project.id}/videos/${v.id}`);
    } catch (e) { setErr(e); } finally { setBusy(null); }
  };

  return (
    <Card className="overflow-hidden" aria-labelledby="ideas-h">
      <div className="flex flex-wrap items-center gap-3 px-5 py-3.5">
        <span className="grid h-9 w-9 place-items-center rounded-ctl bg-surface-2 text-fg-2"><Icon name="spark" className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <h2 id="ideas-h" className="font-semibold tracking-tight">Ideas <span className="font-mono text-sm font-normal text-fg-3">{q.data ? `${unused.length} unused of ${items.length}` : ''}</span></h2>
          <p className="text-sm text-fg-3">Researched on the project brief. Each idea is used by one video; the schedule takes unused ones by itself.</p>
        </div>
        <Button variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Show ideas'}</Button>
      </div>
      {open && (
        <div className="border-t border-line">
          {q.isLoading ? <div className="space-y-2 p-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>
            : q.error ? <div className="p-4"><ErrorBanner error={q.error} /></div>
            : !items.length ? (
              <p className="px-5 py-6 text-center text-sm text-fg-2">No ideas yet. A run with the Research step (or the schedule, when its topic list is empty) researches them on the project brief.</p>
            ) : (
              <>
                <div role="tablist" aria-label="Which ideas" className="flex gap-1 px-4 pt-3">
                  {(['unused', 'all'] as const).map((k) => (
                    <button key={k} role="tab" type="button" aria-selected={show === k} onClick={() => setShow(k)} className={cx('rounded-full px-3 py-1 text-sm', show === k ? 'bg-fg text-bg' : 'text-fg-2 hover:bg-surface-2')}>
                      {k === 'unused' ? `Unused ${unused.length}` : `All ${items.length}`}
                    </button>
                  ))}
                </div>
                <ErrorBanner error={err} />
                <ul className="divide-y divide-line" aria-label="Ideas">
                  {shown.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface-2 font-mono text-xs">{i.score}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{i.hook}</span>
                        <span className="block truncate text-xs text-fg-3">{i.format} · {i.angle}{i.niche ? ` · ${i.niche}` : ''} · set {i.setVersion}</span>
                      </span>
                      {i.usedBy ? (
                        <Link href={`/projects/${project.id}/videos/${i.usedBy.videoId}`} className="flex items-center gap-2 text-sm hover:underline"><span className="font-mono text-xs text-fg-3">#{i.usedBy.seq}</span><VideoStatusBadge status={i.usedBy.status} /></Link>
                      ) : (
                        <Button variant="secondary" disabled={!!busy} onClick={() => make(i)}>{busy === i.id ? 'Creating…' : 'Make a video'}</Button>
                      )}
                    </li>
                  ))}
                  {!shown.length && <li className="px-5 py-6 text-center text-sm text-fg-2">Every idea is in use. Run research again for more.</li>}
                </ul>
              </>
            )}
        </div>
      )}
    </Card>
  );
}
