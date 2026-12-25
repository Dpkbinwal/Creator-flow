/**
 * docs/26 phase 2, Motion presets: every preset passes the real Motion contract checks in Chromium (window.__cf, no
 * network, no page errors, no blank frame at 0 / 50 / 100 %), bad slots and ungrounded numbers come back as repair
 * problems, the writer output accepts presets and free-form files, and the simulated writer picks sensible presets.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { RenderService } from '../src/modules/render/public';
import { MotionOutput, simulateMotion, type MotionInput } from '../src/modules/production/internal/motion';
import { buildPreset, choosePreset, PRESET_IDS, syncTimes, type PresetId } from '../src/modules/production/internal/presets';

jest.setTimeout(180_000);
const W = 270, H = 480;
const WORK = path.join(os.tmpdir(), `cf-presets-${process.pid}`);
const sig = () => new AbortController().signal;
const words = (t: string) => t.split(/\s+/).map((w, k) => ({ w, s: 0.3 + k * 0.28, e: 0.3 + k * 0.28 + 0.24 }));
const input = (narration: string, over: Partial<MotionInput> = {}): MotionInput => ({
  sceneNo: 2, caption: narration.slice(0, 60), narration, durationS: 3, width: W, height: H,
  palette: { bg: '#101522', fg: '#F4F6FB', accent: '#FF3D6E' }, style: 'bold', brandName: 'Acme <Studio>',
  words: words(narration), instructions: null, seed: 'seed', font: null, ...over,
});

const SAMPLES: Record<PresetId, { slots: unknown; narration: string }> = {
  hook: { slots: { headline: 'Stop wasting your mornings', kicker: 'Do this instead' }, narration: 'Stop wasting your mornings' },
  kinetic: { slots: { lines: ['Consistency', 'beats', 'motivation'], emphasis: 'motivation' }, narration: 'Consistency beats motivation' },
  list_item: { slots: { number: 3, total: 5, title: 'Batch your content', detail: 'Film four videos in one go.' }, narration: 'Tip three. Batch your content.' },
  stat: { slots: { value: 73, suffix: '%', label: 'of viewers decide in 3 seconds' }, narration: '73% of viewers decide in 3 seconds' },
  compare: { slots: { leftLabel: 'Myth', leftText: 'You need expensive gear', rightLabel: 'Fact', rightText: 'Your phone is enough' }, narration: 'Myth: you need gear. Fact: your phone is enough.' },
  chat: { slots: { messages: [{ from: 'them', text: 'How do you post daily?' }, { from: 'me', text: 'I batch film on Sundays.' }, { from: 'them', text: 'That simple?' }] }, narration: 'How do you post daily? I batch film on Sundays.' },
  quote: { slots: { quote: 'Done is better than perfect', by: 'Every creator who ships' }, narration: 'Done is better than perfect' },
  sketch: { slots: { title: 'The 3-step plan', points: ['Pick one platform', 'Post daily', 'Double down'] }, narration: 'Pick one platform. Post daily. Double down.' },
  comic_panel: { slots: { title: 'Monday, 6 a.m.', panels: ['The alarm rings.', 'One coffee later…', 'Four videos filmed!'] }, narration: 'The alarm rings. One coffee later, four videos filmed.' },
  lowpoly_3d: { slots: { title: 'Level up your feed', subtitle: 'One clip a day', shape: 'gem' }, narration: 'Level up your feed with one clip a day' },
};

let svc: RenderService;
beforeAll(async () => {
  svc = new RenderService({ workDir: WORK, concurrency: 2, motionPages: 2 });
  await svc.onModuleInit();
});
afterAll(async () => {
  await svc.onModuleDestroy();
  await fs.promises.rm(WORK, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
});

describe('docs/26: Motion presets', () => {
  it.each(PRESET_IDS)('%s passes the Motion contract checks', async (preset) => {
    const s = SAMPLES[preset];
    const built = buildPreset(preset, s.slots, input(s.narration));
    if (!built.ok) throw new Error(built.problems.join('; '));
    expect(built.html).not.toContain('Acme <Studio>'); // slot and brand text is escaped
    const check = await svc.validateMotion(built.html, { width: W, height: H }, sig());
    expect(check.problems).toEqual([]);
    expect(check.duration).toBe(3);
    expect(check.fps).toBe(30);
  });

  it('a preset renders to video (deterministic frames)', async () => {
    const built = buildPreset('stat', SAMPLES.stat.slots, input(SAMPLES.stat.narration, { durationS: 1 }));
    if (!built.ok) throw new Error('build');
    const out = await svc.renderMotion(built.html, { width: W, height: H, fps: 30, durationS: 1, checkpointKey: 'preset-stat' }, sig());
    expect(out.frames).toBe(30);
    expect(out.mp4.length).toBeGreaterThan(1000);
  });

  it('bad slots come back as problems the writer can repair', () => {
    const r = buildPreset('list_item', { number: 0, title: '' }, input('x'));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.problems.join('\n')).toMatch(/slot number/);
      expect(r.problems.join('\n')).toMatch(/slot title/);
    }
    const extra = buildPreset('hook', { headline: 'Hi there', colour: 'red' }, input('Hi there'));
    expect(extra.ok).toBe(false);
  });

  it('a stat number must come from the scene text', () => {
    expect(buildPreset('stat', { value: 73, suffix: '%', label: 'decide fast' }, input('73% decide fast')).ok).toBe(true);
    expect(buildPreset('stat', { value: 12500, prefix: '$', label: 'saved' }, input('We saved $12,500 in a year')).ok).toBe(true);
    const made = buildPreset('stat', { value: 91, suffix: '%', label: 'decide fast' }, input('73% decide fast'));
    expect(made.ok).toBe(false);
    if (!made.ok) expect(made.problems[0]).toMatch(/does not appear/);
  });

  it('writer output: a preset choice or a free-form file', () => {
    expect(MotionOutput.safeParse({ preset: 'hook', slots: { headline: 'Hi' } }).success).toBe(true);
    expect(MotionOutput.safeParse({ html: '<html>'.padEnd(300, ' '), duration: 3 }).success).toBe(true);
    expect(MotionOutput.safeParse({ preset: 'fireworks', slots: {} }).success).toBe(false);
  });

  it('words appear in sync with the voice and the first is on screen at t = 0', () => {
    const t = syncTimes(['Consistency', 'beats', 'motivation'], words('Consistency beats motivation every time'), 3);
    expect(t[0]).toBe(-0.15);
    expect(t[1]).toBeCloseTo(0.58, 2);
    expect(t[2]).toBeCloseTo(0.86, 2);
    const unmatched = syncTimes(['a', 'b', 'c', 'd'], [], 2);
    expect(unmatched).toEqual([...unmatched].sort((x, y) => x - y));
    expect(Math.max(...unmatched)).toBeLessThanOrEqual(1.6);
  });

  it('the simulated writer picks a preset from the scene text', () => {
    const pick = (caption: string, narration: string, over: Partial<MotionInput> = {}) => choosePreset({ ...input(narration), caption, ...over }, 1);
    expect(pick('Stop scrolling', 'Stop scrolling. This changes everything.', { sceneNo: 1 }).preset).toBe('hook');
    expect(pick('73% decide in 3 seconds', '73% of viewers decide in three seconds.')).toMatchObject({ preset: 'stat', slots: { value: 73, suffix: '%' } });
    expect(pick('Tip 2: batch your filming', 'Tip 2. Batch your filming on Sundays.')).toMatchObject({ preset: 'list_item', slots: { number: 2, title: 'Batch your filming' } });
    expect(pick('Myth vs fact', 'Myth: you need a big camera. Fact: your phone is enough.')).toMatchObject({ preset: 'compare', slots: { leftLabel: 'Myth', rightLabel: 'Fact' } });
    expect(pick('Why do creators quit?', 'Why do creators quit? Because they chase views.').preset).toBe('chat');
    expect(['kinetic', 'sketch']).toContain(pick('Build the habit', 'Start small. Show up daily.').preset);
    // A look the team asks for wins when the text can fill it.
    expect(pick('Build the habit', 'Start small. Show up daily.', { instructions: 'make it a sketch explainer' }).preset).toBe('sketch');
    // Every pick builds.
    for (const [cap, nar] of [['Stop scrolling', 'Stop.'], ['73% decide', '73% decide.'], ['Myth vs fact', 'Myth: a. Fact: b is fine.']]) {
      const p = pick(cap!, nar!);
      expect(buildPreset(p.preset, p.slots, { ...input(nar!), caption: cap! }).ok).toBe(true);
    }
  });

  it('simulateMotion returns a preset, and a broken free-form file when a fault is injected', () => {
    expect(simulateMotion(input('Consistency beats motivation'))).toHaveProperty('preset');
    expect(simulateMotion(input('Consistency beats motivation'), 'network')).toHaveProperty('html');
  });
});
