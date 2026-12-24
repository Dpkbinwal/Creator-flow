'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import type { StorySummary } from '@cf/shared';
import { Icon } from '../../../components/icons';
import { EmptyHero, fmtAgo, StatTile } from '../../../components/list-kit';
import { genreLabel, STYLE_INFO, Swatch } from '../../../components/story';
import { Badge, Button, Card, ErrorBanner, PageHeader, Skeleton } from '../../../components/ui';
import { api } from '../../../lib/api';
import { useLive } from '../../../lib/live';

/** docs/37 Story Mode: long 16:9 narrated stories, made chapter by chapter. */
export default function StoriesPage() {
  const list = useQuery({ queryKey: ['stories'], queryFn: async () => (await api<{ items: StorySummary[] }>('/stories')).data.items });
  useLive('workspace', [['stories']]);
  const items = list.data ?? [];
  const chapters = items.reduce((t, s) => t + s.chapters, 0);
  const approved = items.reduce((t, s) => t + s.approvedChapters, 0);
  const minutes = items.reduce((t, s) => t + s.minutes, 0);

  return (
    <div>
      <PageHeader
        title="Story Mode"
        subtitle="Long YouTube stories (3–12 minutes, 16:9) with a story bible, chapters, and approval chapter by chapter."
        actions={<Link href="/stories/new"><Button><Icon name="plus" className="h-4 w-4" />New story</Button></Link>}
      />
      <ErrorBanner error={list.error} />
      {list.isLoading ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((k) => <Skeleton key={k} className="h-40" />)}</div>
      ) : !items.length ? (
        <EmptyHero
          icon="film"
          title="Tell your first long story"
          body="Describe an idea. CreatorFlow writes a story bible (characters and places that stay the same in every scene) and 2–8 chapters of about 90 seconds. You review and edit the lines, then produce and approve each chapter."
          action={<Link href="/stories/new"><Button><Icon name="spark" className="h-4 w-4" />Write a story</Button></Link>}
        />
      ) : (
        <>
          <div className="mb-5 grid gap-3 sm:grid-cols-3">
            <StatTile label="Stories" value={items.length} icon="film" />
            <StatTile label="Planned length" value={`${minutes} min`} icon="clock" />
            <StatTile label="Chapters approved" value={`${approved} / ${chapters}`} icon="check" tone={approved && approved === chapters ? 'ok' : undefined} />
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {items.map((s) => (
              <Link key={s.id} href={`/stories/${s.id}`} className="group">
                <Card className="flex h-full flex-col p-4 transition-colors group-hover:border-line-2">
                  <Swatch style={s.style} className="mb-3 h-2 w-full" />
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-md font-semibold leading-snug">{s.title}</h2>
                    <Badge>{s.minutes} min</Badge>
                  </div>
                  <p className="mt-1 line-clamp-2 text-base text-fg-2">{s.logline}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <Badge tone="info">{genreLabel(s.genre)}</Badge>
                    <Badge>{STYLE_INFO[s.style]?.label ?? s.style}</Badge>
                    <Badge>{s.language.toUpperCase()}</Badge>
                    {s.joined && <Badge tone="ok">Full story joined</Badge>}
                  </div>
                  <div className="mt-auto pt-4">
                    <div className="mb-1 flex justify-between text-xs text-fg-3">
                      <span>{s.approvedChapters} of {s.chapters} chapters approved{s.producingChapters ? ` · ${s.producingChapters} in production` : ''}</span>
                      <span>{fmtAgo(s.updatedAt)}</span>
                    </div>
                    <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full">
                      {Array.from({ length: s.chapters }, (_, k) => (
                        <span key={k} className={`flex-1 ${k < s.approvedChapters ? 'bg-ok' : k < s.approvedChapters + s.producingChapters ? 'bg-info' : 'bg-surface-3'}`} />
                      ))}
                    </div>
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
