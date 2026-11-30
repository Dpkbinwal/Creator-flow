/**
 * docs/26 caption styles: every animated look produces ASS that libass (ffmpeg) renders, karaoke stays the default and
 * unchanged, and each style's timing rule holds (word pop beats, typewriter/bounce reveal on cue, highlight marker).
 */
import { spawnSync } from 'child_process';
import { promises as fsp } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CAPTION_STYLE_IDS, CreateVideoBody } from '@cf/shared';
import { captionsAss } from '../src/modules/render/internal/captions';
import { FFMPEG_PATH } from '../src/modules/render/internal/ffmpeg';

const sentence = 'Most people quit right before it starts working. Here is the one habit that changes everything.';
const words = sentence.split(' ').map((w, i) => ({ w, s: 0.2 + i * 0.32, e: 0.2 + i * 0.32 + 0.28 }));
const base = { words, width: 1080, height: 1920, durationMs: 6000, primary: '#FFFFFF', outline: '#000000', highlight: '#FF3D6E' };
const dialogues = (ass: string) => ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
const textOf = (d: string) => d.split(',').slice(9).join(',');
const plain = (t: string) => t.replace(/\{[^}]*\}/g, '').replace(/\\N/g, ' ');

describe('docs/26: caption styles', () => {
  it('karaoke is the default and its output is unchanged by the style option', () => {
    expect(captionsAss({ ...base, style: 'karaoke' })).toBe(captionsAss(base));
    expect(captionsAss(base)).toContain('\\kf');
  });

  it.each(CAPTION_STYLE_IDS.filter((s) => s !== 'karaoke'))('%s keeps every spoken word, in order, inside the video', (style) => {
    const ass = captionsAss({ ...base, style });
    expect(ass).toContain(`; Caption style: ${style}`);
    const shown = dialogues(ass).filter((d) => d.startsWith('Dialogue: 0,')).map((d) => plain(textOf(d))).join(' ');
    expect(shown.toLowerCase().split(/\s+/)).toEqual(sentence.toLowerCase().split(/\s+/));
    for (const d of dialogues(ass)) {
      const end = d.split(',')[2]!.split(':').reduce((a, x) => a * 60 + Number(x), 0);
      expect(end).toBeLessThanOrEqual(6);
    }
  });

  it('word pop shows at most three upper-case words per beat and pops each one in the accent colour', () => {
    const ds = dialogues(captionsAss({ ...base, style: 'word_pop' }));
    for (const d of ds) {
      const t = plain(textOf(d));
      expect(t.split(' ').length).toBeLessThanOrEqual(3);
      expect(t).toBe(t.toUpperCase());
      expect(textOf(d)).toContain('\\1c&H6E3DFF&'); // #FF3D6E as BGR
    }
  });

  it('word pop falls back to a readable yellow when the brand colour would vanish on the outline', () => {
    const ass = captionsAss({ ...base, highlight: '#111122', style: 'word_pop' });
    expect(ass).toContain('\\1c&H00D4FF&');
    expect(ass).not.toContain('&H221111&');
  });

  it('typewriter and bounce hide each word until it is spoken', () => {
    for (const style of ['typewriter', 'bounce'] as const) {
      const first = textOf(dialogues(captionsAss({ ...base, style }))[0]!);
      // "Most" (s=0.2, phrase start) appears at 0 ms, "people" (s=0.52) at 320 ms.
      expect(first).toMatch(/\\alpha&HFF&[^}]*\\t\(0,1,\\alpha&H00&\)[^}]*\}Most/);
      expect(first).toMatch(/\\alpha&HFF&[^}]*\\t\(320,321,\\alpha&H00&\)[^}]*\}people/);
    }
  });

  it('highlight draws an accent box on a second layer that moves from word to word', () => {
    const ass = captionsAss({ ...base, style: 'highlight' });
    const marker = ass.split('\n').find((l) => l.startsWith('Style: Marker,'))!.split(',');
    expect(marker[15]).toBe('3'); // BorderStyle 3 = opaque box
    expect(marker[5]).toBe('&H006E3DFF'); // box colour = brand highlight
    expect(marker[3]).toBe('&H00000000'); // black text reads best on that pink
    const layer1 = dialogues(ass).filter((d) => d.startsWith('Dialogue: 1,'));
    expect(layer1.length).toBe(dialogues(ass).length / 2);
    expect(textOf(layer1[0]!)).toMatch(/\{\\alpha&HFF&\\t\(320,321,\\alpha&H00&\)\\t\(640,641,\\alpha&HFF&\)\}people/);
  });

  it('clean is a calm boxed subtitle with a fade and no per-word animation', () => {
    const ass = captionsAss({ ...base, style: 'clean' });
    expect(ass.split('\n').find((l) => l.startsWith('Style: Caption,'))!.split(',')[15]).toBe('3');
    for (const d of dialogues(ass)) {
      expect(textOf(d)).toMatch(/^\{\\fad\(120,120\)\}[^{]*$/);
    }
  });

  it('the video API accepts a caption style or null, and rejects unknown ones', () => {
    expect(CreateVideoBody.safeParse({ captionStyle: 'word_pop' }).success).toBe(true);
    expect(CreateVideoBody.safeParse({ captionStyle: null }).success).toBe(true);
    expect(CreateVideoBody.safeParse({ captionStyle: 'sparkles' }).success).toBe(false);
  });

  it('libass renders every style without errors', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cf-captions-'));
    try {
      for (const style of CAPTION_STYLE_IDS) {
        const file = path.join(dir, `${style}.ass`);
        await fsp.writeFile(file, captionsAss({ ...base, style }), 'utf8');
        const arg = file.replace(/\\/g, '/').replace(/:/g, '\\:');
        const r = spawnSync(FFMPEG_PATH, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=270x480:d=2:r=10', '-vf', `ass='${arg}'`, '-f', 'null', '-'], { encoding: 'utf8' });
        expect({ style, status: r.status, err: r.stderr.trim() }).toEqual({ style, status: 0, err: '' });
      }
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
