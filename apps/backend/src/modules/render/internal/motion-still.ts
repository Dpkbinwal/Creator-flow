// Motion from a still (FR-VID-02): Ken Burns moves and a "cinematic" premium stand-in. The camera window is driven
// per frame through FFmpeg's `perspective` filter (sub-pixel, bicubic), which avoids zoompan's integer-crop jitter.
// Exactly N = round(durationMs × fps / 1000) frames are written, so every clip is its duration ±1 frame.
import { prng } from './util';

export const MOVEMENTS = ['static', 'slow push-in', 'pull-out', 'pan left', 'pan right', 'tilt up', 'handheld'] as const;

interface Camera {
  /** zoom (≥ 1) as an expression of e (eased progress 0..1) and p (linear progress) */
  zoom: string;
  /** window centre offset as a fraction of W/H (expressions of e, p, on) */
  dx: string;
  dy: string;
  /** rotation in radians */
  rot: string;
  /** keystone: the top edge of the window is narrowed by this fraction (pseudo-3D dolly) */
  key: string;
}

const f = (x: number) => x.toFixed(5);

function cameraFor(movement: string, seed: string): Camera {
  const r = prng(`kb|${seed}|${movement}`);
  const between = (a: number, b: number) => a + (b - a) * r();
  const m = movement.trim().toLowerCase();
  const driftX = f(between(-0.02, 0.02));
  const driftY = f(between(-0.02, 0.02));
  // Max centre offset that keeps the window inside the frame for zoom z: (1 - 1/z) / 2.
  const room = (z: number) => (1 - 1 / z) / 2;
  switch (m) {
    case 'static':
      // A calm hold that still breathes: a slow 5 % push. (An imperceptible one read as a frozen picture on screen.)
      return { zoom: '(1.01+0.05*e)', dx: `(${driftX}*0.5*e)`, dy: `(${driftY}*0.5*e)`, rot: '0', key: '0' };
    case 'pull-out':
    case 'pull out':
      return { zoom: '(1.16-0.16*e)', dx: `(${driftX}*(1-e))`, dy: `(${driftY}*(1-e))`, rot: '0', key: '0' };
    case 'pan left':
    case 'pan right': {
      const z = 1.14;
      const a = room(z) * 0.85;
      const dir = m === 'pan left' ? -1 : 1;
      return { zoom: f(z), dx: `(${f(-dir * a)}+${f(2 * dir * a)}*e)`, dy: `(${driftY}*0.5)`, rot: '0', key: '0' };
    }
    case 'tilt up': {
      const z = 1.14;
      const a = room(z) * 0.85;
      return { zoom: f(z), dx: `(${driftX}*0.5)`, dy: `(${f(a)}-${f(2 * a)}*e)`, rot: '0', key: '0' };
    }
    case 'handheld': {
      const ph = [between(0, 6.28), between(0, 6.28), between(0, 6.28)].map(f);
      const fr = [between(0.25, 0.45), between(0.35, 0.6), between(0.15, 0.3)].map(f);
      return {
        zoom: '1.07',
        dx: `(0.006*sin(6.28318*${fr[0]}*t+${ph[0]})+0.003*sin(6.28318*${fr[1]}*1.7*t+${ph[1]}))`,
        dy: `(0.005*sin(6.28318*${fr[1]}*t+${ph[2]})+0.0025*sin(6.28318*${fr[0]}*2.3*t+${ph[0]}))`,
        rot: `(0.004*sin(6.28318*${fr[2]}*t+${ph[1]}))`,
        key: '0',
      };
    }
    case 'slow push-in':
    case 'push-in':
    case 'push in':
    default:
      return { zoom: '(1+0.15*e)', dx: `(${driftX}*e)`, dy: `(${driftY}*e)`, rot: '0', key: '0' };
  }
}

/** A premium-looking move: a dolly with a slight keystone (pseudo-3D), slow rotation and a gentle drift. */
function cinematicCamera(seed: string): Camera {
  const r = prng(`cine|${seed}`);
  const between = (a: number, b: number) => a + (b - a) * r();
  const kind = Math.floor(r() * 3);
  const sx = r() < 0.5 ? -1 : 1;
  if (kind === 0)
    // dolly in, straightening a slight tilt
    return { zoom: '(1.06+0.16*e)', dx: `(${f(sx * between(0.005, 0.02))}*e)`, dy: `(${f(-between(0.005, 0.02))}*e)`, rot: `(${f(sx * 0.012)}*(1-e))`, key: `(0.05*(1-e))` };
  if (kind === 1)
    // lateral truck with parallax-like keystone shift
    return { zoom: '1.16', dx: `(${f(-sx * 0.045)}+${f(sx * 0.09)}*e)`, dy: '0', rot: `(${f(sx * 0.006)}*(2*e-1))`, key: `(0.035+0.02*sin(3.14159*e))` };
  // crane up and settle
  return { zoom: '(1.2-0.08*e)', dx: '0', dy: `(0.045-0.09*e)`, rot: '0', key: `(0.06-0.05*e)` };
}

/**
 * The perspective filter maps 4 source points to the output corners. The window is (W/z × H/z) around the centre
 * (W/2 + dx·W, H/2 + dy·H), rotated by rot, with its top edge narrowed by `key`.
 */
function perspectiveFilter(cam: Camera, frames: number, interpolation: 'cubic' | 'linear' = 'cubic'): string {
  const last = Math.max(1, frames - 1);
  // Variables available per frame: W, H, on (output frame index). p = linear progress, e = eased progress: mostly
  // linear with a soft sine ease, so the camera never stops dead at a scene's start or end (a full ease-in-out made
  // every short scene open and close on a near-frozen second, which read as stutter across cuts).
  const p = `(on/${last})`;
  const e = `(0.6*${p}+0.4*(1-cos(3.14159265*${p}))/2)`;
  const sub = (s: string) => s.replace(/\be\b/g, e).replace(/\bp\b/g, p);
  const z = sub(cam.zoom);
  const cx = `(W/2+${sub(cam.dx)}*W)`;
  const cy = `(H/2+${sub(cam.dy)}*H)`;
  const hw = `(W/2/${z})`;
  const hh = `(H/2/${z})`;
  const k = sub(cam.key);
  const th = sub(cam.rot);
  // corner (sx, sy) ∈ {±1}: local (u, v) = (sx·hw·(1 - k·[sy<0]), sy·hh), then rotate by th.
  const corner = (sx: number, sy: number) => {
    const u = sy < 0 ? `(${sx}*${hw}*(1-${k}))` : `(${sx}*${hw})`;
    const v = `(${sy}*${hh})`;
    return [`${cx}+${u}*cos(${th})-${v}*sin(${th})`, `${cy}+${u}*sin(${th})+${v}*cos(${th})`];
  };
  const [x0, y0] = corner(-1, -1);
  const [x1, y1] = corner(1, -1);
  const [x2, y2] = corner(-1, 1);
  const [x3, y3] = corner(1, 1);
  const q = (s: string) => `'${s}'`;
  return `perspective=x0=${q(x0)}:y0=${q(y0)}:x1=${q(x1)}:y1=${q(y1)}:x2=${q(x2)}:y2=${q(y2)}:x3=${q(x3)}:y3=${q(y3)}:interpolation=${interpolation}:sense=source:eval=frame`;
}

/** Replaces the `t` (seconds) variable — perspective has no `t`, only `on`. */
const withSeconds = (filter: string, fps: number) => filter.replace(/\*t\+/g, `*(on/${fps})+`);

export function frameCount(durationMs: number, fps: number): number {
  return Math.max(1, Math.round((durationMs * fps) / 1000));
}

/**
 * The camera moves over a picture this much larger than the output, then the frame is scaled down: a slow sub-pixel
 * move sampled at output size shimmers in a few-frame rhythm (measured as an uneven 0.14 / 0.19 / 0.25 step pattern),
 * which looks like a low frame rate.
 */
export const KB_SUPERSAMPLE = 1.5;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Filter chain for a Ken Burns clip from a still of any size. */
export function kenBurnsFilter(o: { width: number; height: number; fps: number; frames: number; movement: string; seed: string }): string {
  const cam = cameraFor(o.movement, o.seed);
  const sw = even(o.width * KB_SUPERSAMPLE);
  const sh = even(o.height * KB_SUPERSAMPLE);
  return [
    `scale=${sw}:${sh}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${sw}:${sh}`,
    'setsar=1',
    'format=yuv444p',
    // Linear is enough on the larger picture (as smooth as cubic, measured) and ~25 % faster.
    withSeconds(perspectiveFilter(cam, o.frames, 'linear'), o.fps),
    `scale=${o.width}:${o.height}:flags=area`,
    'format=yuv420p',
  ].join(',');
}

/** Filter chain for the premium stand-in: cinematic camera + grade (contrast, warmth, vignette, fine grain). */
export function cinematicFilter(o: { width: number; height: number; fps: number; frames: number; seed: string }): string {
  const cam = cinematicCamera(o.seed);
  return [
    `scale=${o.width}:${o.height}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${o.width}:${o.height}`,
    'setsar=1',
    'format=yuv444p',
    withSeconds(perspectiveFilter(cam, o.frames), o.fps),
    'eq=contrast=1.07:saturation=1.12:gamma=0.98',
    'colorbalance=rs=0.03:bs=-0.03:rh=0.02:bh=-0.02',
    'vignette=angle=0.55:eval=init',
    'format=yuv420p',
    'noise=alls=4:allf=t',
  ].join(',');
}
