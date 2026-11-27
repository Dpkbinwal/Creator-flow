// Visuals, render, QC and media (Phase 5; docs/03 FR-VID, FR-MOT, FR-REN, FR-QC, FR-MED; docs/07 §8–9).
import { z } from 'zod';
import type { VideoMode } from './index';

export const FORMAT = { width: 1080, height: 1920, fps: 30 } as const;

/** A scene's effective video mode: its own override, else the project's. */
export const effectiveMode = (override: string | null | undefined, projectMode: VideoMode): VideoMode =>
  override === 'cheap' || override === 'motion' || override === 'premium' ? override : projectMode;
export const MODE_LABEL: Record<VideoMode, string> = { cheap: 'Cheap · image + Ken Burns', motion: 'Motion · animated HTML', premium: 'Premium · AI video' };

// ───────────────────────── Video Studio ─────────────────────────

export type SceneStage = 'pending' | 'running' | 'done' | 'failed' | 'waiting';
export interface MotionInfo {
  versionId: string; version: number; status: 'valid' | 'repaired' | 'failed'; problems: string[]; writerProviderId: string;
  htmlUrl: string; previewUrl: string; createdAt: string;
}
export interface VideoSceneView {
  sceneNo: number; durationMs: number; caption: string; narration: string; prompt: string; mode: VideoMode; modeOverridden: boolean;
  image: { stage: SceneStage; url: string | null; thumbUrl: string | null; providerId: string | null; error: string | null; attempt: number };
  clip: { stage: SceneStage; url: string | null; thumbUrl: string | null; providerId: string | null; error: string | null; attempt: number; costUsd: number; mode: VideoMode | null /* the mode this clip was actually made with */ };
  motion: MotionInfo | null;
}
export interface QcCheck { id: string; label: string; result: 'pass' | 'warn' | 'fail'; detail: string }
export interface QcReportView {
  id: string; overall: 'pass' | 'warn' | 'fail'; checks: QcCheck[]; createdAt: string;
  override: { by: string; reason: string; at: string } | null;
}
export interface MediaVersionView {
  id: string; version: number; format: string; url: string; downloadUrl: string; thumbUrl: string | null; sha256: string;
  durationMs: number; width: number; height: number; fps: number; sizeBytes: number; runId: string | null; createdAt: string;
  qcStatus: 'pending' | 'pass' | 'warn' | 'fail' | 'overridden';
}
export interface VideoView {
  projectId: string; /** docs/23: the video this studio view is for. */ videoId?: string; runId: string | null; runStatus: string | null; videoMode: VideoMode; storyboardVersion: number | null;
  scenes: VideoSceneView[]; final: MediaVersionView | null; versions: MediaVersionView[]; qc: QcReportView | null;
  estimateUsd: number; actualUsd: number;
}

// ───────────────────────── Media Library ─────────────────────────

export const MEDIA_KINDS = ['image', 'clip', 'audio', 'motion_html', 'render', 'upload', 'timings', 'preview', 'thumbnail', 'export'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];
export interface MediaItemView {
  id: string; kind: string; mime: string; bytes: number; durationMs: number | null; projectId: string | null; projectTitle: string | null;
  clientName: string | null; providerId: string | null; createdAt: string; url: string; thumbUrl: string | null; name: string | null;
}
export const MediaQuery = z.object({
  kind: z.enum(MEDIA_KINDS).optional(),
  projectId: z.string().uuid().optional(),
  clientId: z.string().uuid().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
});
export const UPLOAD_MAX_BYTES = 500 * 1024 * 1024;
export const UPLOAD_MIME = ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/quicktime', 'audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/mp4'] as const;
/**
 * Upload = POST /media/uploads?filename=…&projectId=… with the raw file as the body (Content-Type = its mime,
 * Content-Length required). Streamed through the API to storage and hashed on the way: same-origin, no bucket CORS.
 */
export const UploadQuery = z.object({ filename: z.string().trim().min(1).max(200), projectId: z.string().uuid().optional() }).strict();

// ───────────────────────── request bodies ─────────────────────────

export const QcOverrideBody = z.object({ reason: z.string().trim().min(10).max(1000) }).strict();
export const ProjectModeBody = z.object({ videoMode: z.enum(['cheap', 'motion', 'premium']) }).strict();
export const MotionRegenerateBody = z.object({ instructions: z.string().trim().max(1000).optional() }).strict();
