'use client';
// Project content area (Phase 4): /projects/:id/{niche,research,script,storyboard,voice} share this frame
// (and /projects/:id/videos/:videoId/{…} for one video of the project, docs/23):
// breadcrumb, live indicator, link to the run, and the tab strip with status dots.
import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { CONTENT_PAGES, ContentTabs, cx } from '../../../../../components/content';
import { Breadcrumbs } from '../../../../../components/ui';
import { RunStatusBadge } from '../../../../../components/run';
import { useContentLive, useProject } from '../../../../../lib/content';
import { useScope } from '../../../../../lib/video-scope';
import { useVideoDetail } from '../../../../../lib/videos';
import { VideoStatusBadge } from '../../../../../components/videos';

export default function ContentLayout({ children }: { children: React.ReactNode }) {
  const { id } = useParams<{ id: string }>();
  const project = useProject(id);
  const scope = useScope(id);
  const video = useVideoDetail(scope.videoId).data?.data;
  const { connected, active, latest } = useContentLive(id);
  const p = project.data?.data;
  const slug = usePathname().split('/').pop();
  const section = CONTENT_PAGES.find((c) => c.slug === slug)?.title ?? (slug === 'publish' ? 'Publish' : slug === 'dub' ? 'Dub studio' : slug === 'hooks' ? 'Hook lab' : 'Content');

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Breadcrumbs items={[
          { label: 'Projects', href: '/projects' },
          ...(p?.client?.name ? [{ label: p.client.name, href: `/projects?clientId=${p.clientId}` }] : []),
          { label: p?.title ?? 'Project', href: `/projects/${id}` },
          ...(scope.videoId ? [{ label: video ? `#${video.seq} ${video.title}` : 'Video', href: scope.href() }] : []),
          { label: section },
        ]} />
        <div className="flex items-center gap-3 text-sm">
          {video && <VideoStatusBadge status={video.status} />}
          {latest && (
            <Link href={`/runs/${latest.id}`} className="flex items-center gap-2 text-fg-2 hover:text-fg">
              <span className="hidden sm:inline">Latest run</span>
              <RunStatusBadge status={latest.status} gateReason={latest.gateReason} />
            </Link>
          )}
          {active && (
            <span className="flex items-center gap-1.5 text-xs text-fg-3" title={connected ? 'Receiving live updates from the run' : 'Reconnecting; the page also refreshes every 15 s'}>
              <span className={cx('h-1.5 w-1.5 rounded-full', connected ? 'bg-ok' : 'bg-warn')} />{connected ? 'Live' : 'Reconnecting…'}
            </span>
          )}
        </div>
      </div>
      <ContentTabs projectId={id} />
      <div className="mt-6">{children}</div>
    </>
  );
}
