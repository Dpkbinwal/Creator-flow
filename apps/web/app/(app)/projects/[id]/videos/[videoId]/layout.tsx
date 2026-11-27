'use client';
// docs/23: every page under /projects/:id/videos/:videoId works on that one video (lib/video-scope).
import { useParams } from 'next/navigation';
import { VideoScope } from '../../../../../../lib/video-scope';

export default function VideoLayout({ children }: { children: React.ReactNode }) {
  const { videoId } = useParams<{ videoId: string }>();
  return <VideoScope videoId={videoId}>{children}</VideoScope>;
}
