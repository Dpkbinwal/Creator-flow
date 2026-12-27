'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect } from 'react';
import { VOICES, type EpisodeSummary } from '@cf/shared';
import { EpisodeStateBadge, FORMAT_ICON, fmtSec, formatLabel, hostColor } from '../../../components/episode';
import { Icon } from '../../../components/icons';
import { EmptyHero, fmtAgo, StatTile } from '../../../components/list-kit';
import { Button, Card, ErrorBanner, PageHeader, Skeleton } from '../../../components/ui';
import { api } from '../../../lib/api';
import { useLive } from '../../../lib/live';

/** docs/39 Audio Mode: podcast-style episodes. */
export default function EpisodesPage() {
  return <Suspense fallback={<Skeleton className="h-40" />}><Episodes /></Suspense>;
}

function Episodes() {
  const router = useRouter();
  const params = useSearchParams();
  const list = useQuery({ queryKey: ['episodes'], queryFn: async () => (await api<{ items: EpisodeSummary[] }>('/episodes')).data.items });
  useLive('workspace', [['episodes']]);
  const items = list.data ?? [];
  // An audio project opened from the dashboard or the Projects page lands on its episode.
  const project = params.get('project');
  const target = project ? items.find((e) => e.projectId === project) : undefined;
  useEffect(() => { if (target) router.replace(`/episodes/${target.id}`); }, [target, router]);

  const made = items.filter((e) => e.durationMs);
  const minutes = Math.round(made.reduce((t, e) => t + (e.durationMs ?? 0), 0) / 60_000);
  const review = items.filter((e) => e.state === 'in_review').length;
  return (
    <div>
      <PageHeader
        title="Episodes"
        subtitle="Podcast-style episodes: hosts in their own voices, a music bed, mastered to −16 LUFS with chapters, plus a waveform video for YouTube."
        actions={<Link href="/episodes/new"><Button><Icon name="plus" className="h-4 w-4" />New episode</Button></Link>}
      />
      <ErrorBanner error={list.error} />
      {list.isLoading || target ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((k) => <Skeleton key={k} className="h-44" />)}</div>
      ) : !items.length ? (
        <EmptyHero
          icon="wave"
          title="Make your first episode"
          body="Give a topic and pick the hosts. CreatorFlow writes the episode in segments (cold open, intro, main segments, outro); you edit every line, then one run speaks it in each host's voice, mixes the music, masters it and makes the waveform video."
          action={<Link href="/episodes/new"><Button><Icon name="spark" className="h-4 w-4" />Start an episode</Button></Link>}
        />
      ) : (
        <>
          <div className="mb-5 grid gap-3 sm:grid-cols-3">
            <StatTile label="Episodes" value={items.length} hint={`${made.length} produced`} icon="wave" />
            <StatTile label="Minutes produced" value={minutes} icon="clock" />
            <StatTile label="Waiting for approval" value={review} icon="check" tone={review ? 'warn' : undefined} />
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {items.map((e) => (
              <Link key={e.id} href={`/episodes/${e.id}`} className="group block min-w-0">
                <Card className="flex h-full flex-col p-4 transition-colors group-hover:border-line-2">
                  <div className="mb-3 flex items-center gap-3">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[12px] bg-gradient-to-br from-ok/80 to-ok/30 text-white"><Icon name={FORMAT_ICON[e.format]} className="h-5 w-5" /></span>
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate text-md font-semibold leading-snug" title={e.title}>{e.title}</h2>
                      <p className="text-xs text-fg-3">{formatLabel(e.format)} · {e.language.toUpperCase()} · {e.durationMs ? fmtSec(e.durationMs / 1000) : `~${e.minutes} min`}</p>
                    </div>
                    <EpisodeStateBadge state={e.state} />
                  </div>
                  <p className="line-clamp-2 text-base text-fg-2">{e.summary}</p>
                  <div className="mt-auto flex items-center justify-between pt-4">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="flex shrink-0 -space-x-1.5">
                        {e.hosts.map((h, k) => <span key={k} className="grid h-6 w-6 place-items-center rounded-full text-[10px] font-semibold text-white ring-2 ring-surface" style={{ background: hostColor(`h${k + 1}`) }} title={`${h.name} · ${VOICES.find((v) => v.id === h.voice)?.label ?? h.voice}`}>{h.name.slice(0, 1)}</span>)}
                      </span>
                      <span className="truncate text-xs text-fg-3">{e.hosts.map((h) => h.name).join(', ')}</span>
                    </div>
                    <span className="text-xs text-fg-3">{fmtAgo(e.updatedAt)}</span>
                  </div>
                </Card>
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
