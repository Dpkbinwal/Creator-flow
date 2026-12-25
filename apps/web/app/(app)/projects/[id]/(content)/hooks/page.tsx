'use client';
// Hook lab tab (docs/38 §3.7): on /projects/:id/hooks it works on the project's newest video; on
// /projects/:id/videos/:videoId/hooks (VideoScope) on that one video.
import { useParams } from 'next/navigation';
import { HookLab } from '../../../../../../components/hook-lab';
import { ErrorBanner, Skeleton } from '../../../../../../components/ui';
import { useScope } from '../../../../../../lib/video-scope';
import { useVideos } from '../../../../../../lib/videos';

export default function HooksPage() {
  const { id } = useParams<{ id: string }>();
  const scope = useScope(id);
  const videos = useVideos(id, { enabled: !scope.videoId });
  const newest = videos.data?.items.reduce<{ id: string; seq: number } | null>((m, v) => (!m || v.seq > m.seq ? v : m), null);
  const videoId = scope.videoId ?? newest?.id ?? null;
  if (!videoId) return videos.error ? <ErrorBanner error={videos.error} /> : <Skeleton className="h-72" />;
  return <HookLab videoId={videoId} projectId={id} />;
}
