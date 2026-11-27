// Simulated outputs and usage per node. Realistic shapes so later phases (and the UI) work on believable data.
import type { NodeId } from '@cf/shared';
import type { NodeRequest } from './types';

/** Base duration (s) per node, from the POC-1 prototype. A provider's `speed` scales it. */
export const BASE_SECONDS: Record<NodeId, number> = {
  start: 0.3, niche: 4, research: 4, script: 5, story: 4, voice: 4, image: 1.2, video: 2.5, edit: 5, qc: 3, approval: 0, publish: 4, analytics: 1.5,
};

/** Units one call consumes; priced with the provider's price (docs/10 §4). */
export const USAGE: Partial<Record<NodeId, Record<string, number>>> = {
  niche: { tokensIn: 1200, tokensOut: 900 },
  research: { tokensIn: 1800, tokensOut: 2200 },
  script: { tokensIn: 1500, tokensOut: 700 },
  story: { tokensIn: 2000, tokensOut: 1600 },
  voice: { chars: 900 },
  image: { images: 1 }, // per scene
  video: { seconds: 5 }, // per scene
  edit: { minutes: 1 }, // captions for a 60 s video
};

const NICHES = [
  'Morning routines that stick', 'Budget meal prep', 'Desk stretches for coders', 'Five-minute home workouts',
  'Coffee myths debunked', 'Sleep science in 60 seconds', 'Tiny habits for focus', 'Weekend travel hacks',
  'Plant care for beginners', 'Money rules for your 20s',
];

export function simulatedOutput(req: NodeRequest, providerLabel: string): Record<string, unknown> {
  const v = req.regen ? ` (take ${req.regen + 1})` : '';
  switch (req.node) {
    case 'niche':
      return { niches: NICHES.map((title, i) => ({ title: title + v, score: 92 - i * 3, why: `Strong search interest and low competition (${i + 1}/10).` })) };
    case 'research':
      return { ideas: Array.from({ length: 10 }, (_, i) => ({ hook: `Idea ${i + 1}: the one change nobody talks about${v}`, angle: i % 2 ? 'myth-busting' : 'how-to', score: 90 - i * 2 })) };
    case 'script':
      return {
        language: 'en',
        hook: `Most people think a great morning starts with an alarm clock${v}.`,
        body: 'Waking up at the same time every day matters far more than waking up early. Sunlight in the first hour tells your brain the day has begun.',
        cta: 'Follow for more simple habits that actually stick.',
        estDurationMs: 58_000,
      };
    case 'story':
      return { scenes: Array.from({ length: 8 }, (_, i) => ({ sceneNo: i + 1, durationMs: 7_000, prompt: `Scene ${i + 1}: warm morning light, minimal set${v}` })) };
    case 'voice':
      return { voice: 'af_heart', durationMs: 58_400, provider: providerLabel };
    case 'image':
    case 'video':
      return { sceneNo: req.sceneNo, storageKey: `sim/${req.runId}/${req.node}-${req.sceneNo}-r${req.regen}.${req.node === 'image' ? 'png' : 'mp4'}`, provider: providerLabel };
    case 'edit':
      return { formats: ['9x16'], durationMs: 58_400, captions: { words: 142, provider: providerLabel }, storageKey: `sim/${req.runId}/final-r${req.regen}.mp4` };
    case 'qc':
      return { overall: 'pass', checks: ['duration', 'resolution', 'audio levels', 'caption sync', 'safe area', 'banned words', 'black frames', 'loudness'].map((c) => ({ check: c, result: 'pass' })) };
    case 'publish':
      return { note: 'Simulated. Real publishing arrives in Phase 7.', platforms: req.context?.platforms ?? [] };
    case 'analytics':
      return { schedule: 'daily for 30 days', note: 'Simulated until Phase 8.' };
    default:
      return {};
  }
}
