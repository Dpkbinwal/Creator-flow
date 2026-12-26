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
  /** docs/35 G2: the scene changed in the storyboard after its picture or clip was made; regenerate it to use the edit. */
  outdated?: boolean;
}
/** `scenes`: the scene numbers a per-scene check blames (docs/29 §7 V7). */
export interface QcCheck { id: string; label: string; result: 'pass' | 'warn' | 'fail'; detail: string; scenes?: number[] }
export interface QcReportView {
  id: string; overall: 'pass' | 'warn' | 'fail'; checks: QcCheck[]; createdAt: string;
  /** docs/34 Phase 5: what this QC run did not check (always-unchecked items plus checks that could not run). */
  unchecked: string[];
  override: { by: string; reason: string; at: string } | null;
}
export interface MediaVersionView {
  id: string; version: number; format: string; url: string; downloadUrl: string; thumbUrl: string | null; sha256: string;
  durationMs: number; width: number; height: number; fps: number; sizeBytes: number; runId: string | null; createdAt: string;
  qcStatus: 'pending' | 'pass' | 'warn' | 'fail' | 'overridden';
  /** FR-REN-04: reframed copies made from this master (download only; review and publishing use the master). */
  extraFormats?: { id: string; format: string; width: number; height: number; sizeBytes: number; url: string; downloadUrl: string }[];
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
  /** docs/35 G33 */
  archivedAt?: string | null;
}
/** PATCH /media/:id (docs/35 G33): rename and archive. */
export const MediaPatchBody = z.object({ name: z.string().trim().min(1).max(200).optional(), archived: z.boolean().optional() })
  .strict().refine((v) => v.name !== undefined || v.archived !== undefined, { message: 'Change the name or the archive state.' });
/** Where a file is still used (DELETE /media/:id answers 409 with this list). */
export interface MediaUse { what: string; count: number }
export const MediaQuery = z.object({
  kind: z.enum(MEDIA_KINDS).optional(),
  projectId: z.string().uuid().optional(),
  clientId: z.string().uuid().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
  /** docs/35 G33: archived files are hidden unless asked for. */
  archived: z.enum(['no', 'yes', 'all']).default('no'),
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

// ---------- music library (FR-REN-02) ----------
/** Generated music beds the final render can use, plus "none". */
export const MUSIC_TRACKS = [
  { id: 'calm', label: 'Calm ambient', hint: 'Soft pad, no drums' },
  { id: 'upbeat', label: 'Upbeat pop', hint: '120 bpm, plucks and a light kick' },
  { id: 'cinematic', label: 'Cinematic', hint: 'Slow minor swells, low drone' },
  { id: 'lofi', label: 'Lo-fi chill', hint: '80 bpm, warm sevenths, soft drums' },
  { id: 'suspense', label: 'Suspense', hint: 'Low minor drone, slow heartbeat pulse' },
  { id: 'none', label: 'No music', hint: 'Voice only' },
] as const;
export type MusicTrack = (typeof MUSIC_TRACKS)[number]['id'];
export const MUSIC_TRACK_IDS = MUSIC_TRACKS.map((t) => t.id) as [MusicTrack, ...MusicTrack[]];

// ---------- caption styles (docs/26) ----------
/** Animated burned-in caption looks, after the word-by-word styles leading Reels and Shorts in 2026. */
export const CAPTION_STYLES = [
  { id: 'karaoke', label: 'Karaoke', hint: 'Short phrase; each word fills with the brand colour as it is spoken' },
  { id: 'word_pop', label: 'Word pop', hint: 'One to three big words at a time; the spoken word pops in the brand colour' },
  { id: 'highlight', label: 'Highlight', hint: 'Short phrase; a brand-colour marker sits behind the spoken word' },
  { id: 'bounce', label: 'Bounce in', hint: 'Words bounce in one by one as they are spoken' },
  { id: 'typewriter', label: 'Typewriter', hint: 'Words appear one by one, no motion' },
  { id: 'clean', label: 'Clean', hint: 'Calm subtitle on a soft dark box; good for LinkedIn and corporate' },
] as const;
export type CaptionStyle = (typeof CAPTION_STYLES)[number]['id'];
export const CAPTION_STYLE_IDS = CAPTION_STYLES.map((t) => t.id) as [CaptionStyle, ...CaptionStyle[]];
export const DEFAULT_CAPTION_STYLE: CaptionStyle = 'karaoke';

/** The brand kit's free-text music style → a library track (default: calm). */
export function musicTrackFor(style: string | null | undefined): MusicTrack {
  const s = (style ?? '').toLowerCase();
  if (!s.trim()) return 'calm';
  if (/\b(none|no music|silent|voice only)\b/.test(s)) return 'none';
  if (/lo-?fi|chill|jazz|study|hip.?hop/.test(s)) return 'lofi';
  if (/suspense|thriller|tense|horror|creepy|eerie/.test(s)) return 'suspense';
  if (/cinematic|epic|dramatic|orchestral|trailer|dark|moody/.test(s)) return 'cinematic';
  if (/upbeat|energetic|pop|happy|dance|fun|bright|edm|fast/.test(s)) return 'upbeat';
  return 'calm';
}
