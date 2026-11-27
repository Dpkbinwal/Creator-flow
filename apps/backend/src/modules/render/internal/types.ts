// Public data types of the render engine (re-exported from public/index.ts).

export interface Palette {
  bg: string;
  fg: string;
  accent: string;
} // CSS colours

/** One spoken word: w = text, s/e = start/end in seconds (same shape as the ai-gateway voice timings). */
export interface WordTiming {
  w: string;
  s: number;
  e: number;
}

export interface MotionCheck {
  ok: boolean;
  /** Human-readable reasons, e.g. "No window.__cf", "Blank frame at 50%", "Network request blocked: https://…". */
  problems: string[];
  networkAttempts: string[];
  duration: number | null;
  fps: number | null;
  /** JPEGs at 0 %, 50 %, 100 % (for the repair prompt and thumbnails). */
  probeFrames: Buffer[];
}

export interface Probe {
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string | null;
  audioCodec: string | null;
  audioSampleRate: number | null;
  sizeBytes: number;
}

export interface Analysis {
  lufs: number | null;
  truePeak: number | null;
  blackSegments: { start: number; end: number }[];
  silences: { start: number; end: number }[];
  frozenSegments: { start: number; end: number }[];
}
