// Blank-frame detection (docs/07 §8.3 step 3). Frames are decoded and downscaled to grey by FFmpeg (off the event
// loop); a frame is blank when almost no pixel stands out from the dominant tone (a flat fill or a faint gradient).
import { ffmpeg, isPng } from './ffmpeg';

export interface FrameStats {
  stddev: number;
  /** Share of pixels whose luma differs from the median by more than CONTENT_DELTA (0..1). */
  contentShare: number;
  blank: boolean;
}

const CONTENT_DELTA = 24; // luma levels; a background gradient stays within this, text/shapes do not
const MIN_CONTENT_SHARE = 0.002; // 0.2 % of the frame
const MIN_STDDEV = 3;

/** Stats for several same-sized JPEG/PNG frames in one FFmpeg call. */
export async function frameStats(frames: Buffer[], width: number, height: number, signal: AbortSignal): Promise<FrameStats[]> {
  if (!frames.length) return [];
  const w = Math.max(2, Math.min(270, width) & ~1);
  const h = Math.max(2, Math.round((height * w) / width) & ~1);
  const r = await ffmpeg(
    ['-loglevel', 'error', '-f', 'image2pipe', '-c:v', isPng(frames[0]) ? 'png' : 'mjpeg', '-i', '-', '-vf', `scale=${w}:${h}:flags=area,format=gray`, '-f', 'rawvideo', '-'],
    { signal, stdout: true, input: Buffer.concat(frames) },
  );
  const n = w * h;
  const out: FrameStats[] = [];
  for (let f = 0; f < frames.length; f++) {
    const px = r.stdout.subarray(f * n, (f + 1) * n);
    if (px.length < n) {
      out.push({ stddev: 0, contentShare: 0, blank: true });
      continue;
    }
    const hist = new Uint32Array(256);
    let sum = 0, sq = 0;
    for (let i = 0; i < n; i++) {
      const y = px[i];
      hist[y]++;
      sum += y;
      sq += y * y;
    }
    let acc = 0, median = 0;
    for (; median < 256; median++) if ((acc += hist[median]) >= n / 2) break;
    let content = 0;
    for (let y = 0; y < 256; y++) if (Math.abs(y - median) > CONTENT_DELTA) content += hist[y];
    const mean = sum / n;
    const stddev = Math.sqrt(Math.max(0, sq / n - mean * mean));
    const contentShare = content / n;
    out.push({ stddev, contentShare, blank: contentShare < MIN_CONTENT_SHARE || stddev < MIN_STDDEV });
  }
  return out;
}
