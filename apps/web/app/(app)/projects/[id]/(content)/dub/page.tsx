'use client';
// Dub studio tab (docs/38 §3.4): on /projects/:id/dub it dubs the project's newest video; on
// /projects/:id/videos/:videoId/dub (VideoScope) that one video.
import { useParams } from 'next/navigation';
import { DubStudio } from '../../../../../../components/dub-studio';
import { ErrorBanner, Skeleton } from '../../../../../../components/ui';
import { useScope } from '../../../../../../lib/video-scope';
import { useVideos } from '../../../../../../lib/videos';

export default function DubPage() {
  const { id } = useParams<{ id: string }>();
  const scope = useScope(id);
  const videos = useVideos(id, { enabled: !scope.videoId });
  const newest = videos.data?.items.reduce<{ id: string; seq: number } | null>((m, v) => (!m || v.seq > m.seq ? v : m), null);
  const videoId = scope.videoId ?? newest?.id ?? null;
  if (!videoId) return videos.error ? <ErrorBanner error={videos.error} /> : <Skeleton className="h-72" />;
  return <DubStudio videoId={videoId} projectId={id} />;
}
