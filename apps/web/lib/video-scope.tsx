'use client';
// Multi-video projects (docs/23): the content pages (script, storyboard, voice, video, publish …) serve both
// /projects/:id/<page> (the project's newest video) and /projects/:id/videos/:videoId/<page> (one video).
// The video routes wrap the pages in <VideoScope>; the data hooks and links read it from here.
import { createContext, useContext, useMemo, type ReactNode } from 'react';

const Ctx = createContext<string | null>(null);

export function VideoScope({ videoId, children }: { videoId: string; children: ReactNode }) {
  return <Ctx.Provider value={videoId}>{children}</Ctx.Provider>;
}

/** The video the page is about, or null on the project routes (= the project's newest video). */
export const useVideoId = () => useContext(Ctx);

/** Cache-key scope: the project id on project routes, `v:<videoId>` on video routes. */
export const sidOf = (projectId: string, videoId: string | null) => (videoId ? `v:${videoId}` : projectId);

export interface Scope {
  videoId: string | null;
  /** Query-key scope (see sidOf). */
  sid: string;
  /** API prefix for per-video resources: /videos/:videoId or /projects/:id. */
  api: string;
  /** In-app link to a content page of this scope, e.g. href('script'). */
  href: (slug?: string) => string;
}

export function scopeOf(projectId: string, videoId: string | null): Scope {
  const root = videoId ? `/projects/${projectId}/videos/${videoId}` : `/projects/${projectId}`;
  return {
    videoId,
    sid: sidOf(projectId, videoId),
    api: videoId ? `/videos/${videoId}` : `/projects/${projectId}`,
    href: (slug = '') => (slug ? `${root}/${slug.replace(/^\//, '')}` : root),
  };
}

export function useScope(projectId: string): Scope {
  const videoId = useVideoId();
  return useMemo(() => scopeOf(projectId, videoId), [projectId, videoId]);
}

/** Where a run's (or post's) content lives: its own video's pages when known, else the project's. */
export const videoRoot = (projectId: string, videoId?: string | null) => (videoId ? `/projects/${projectId}/videos/${videoId}` : `/projects/${projectId}`);
