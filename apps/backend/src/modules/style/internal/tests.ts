// docs/27 phase C: test shots. For a sample sentence, a draft Style Pack is turned into 3 image prompts (plus a
// character sheet when the pack has an original character, and a short clip from the first shot), so the team can
// compare the look against the references before approving. No extra AI call writes these prompts: they are built
// from the pack, so what the team sees is exactly what the pack will send during generation.
import type { StylePack } from '@cf/shared';
import { sha } from './billing';
import { clipMotion, styleSuffix } from './look';

export const STYLE_TEST_VERSION = 'style-test@1';

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const sentence = (s: string) => { const t = clean(s).replace(/[.\s]+$/, ''); return t ? `${t}.` : ''; };
const clamp = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/[\s,;]+\S*$/, '')}…`);

/** The pack's content that changes what test shots look like (the shots are outdated when this changes). */
export const packHash = (p: StylePack) => sha(JSON.stringify([p.stylePrompt, p.negativePrompt, p.characterBrief, p.visual, p.medium, p.pace.energy]));

/** A sample sentence when the team gives none: the project topic or the first sentence of its brief. */
export function defaultSample(project: { title: string; topic: string | null; brief: string | null }): string {
  const fromBrief = clean(project.brief).split(/(?<=[.!?])\s/)[0] ?? '';
  const pick = [clean(project.topic), fromBrief, clean(project.title)].find((x) => x.length >= 8);
  return clamp(pick ? `A scene about ${pick.replace(/[.!?]+$/, '')}` : 'A person discovers a simple trick that saves time every morning', 200);
}

/** The pack's look appended to any scene prompt: the same suffix generation uses (look.ts). */
export { styleSuffix };

export interface ShotPlan { label: string; prompt: string; useCharacter: boolean }

/** Three framings of the sample: an opening wide, the character (or a detail), and a composition with room for text. */
export function shotPlans(p: StylePack, sample: string, hasCharacter: boolean): ShotPlan[] {
  const s = sentence(sample);
  const cam = clean(p.visual.camera);
  const where = clean(p.visual.environments);
  const brief = clean(p.characterBrief);
  const shots: ShotPlan[] = [
    { label: 'Opening shot', useCharacter: false, prompt: `${s} Wide establishing shot that sets the scene${where ? ` in ${where.replace(/\.$/, '')}` : ''}${cam ? `; camera: ${cam.replace(/\.$/, '')}` : ''}.` },
    hasCharacter && brief
      ? { label: 'Character', useCharacter: true, prompt: `${s} Medium shot of our character, ${brief.replace(/\.$/, '')}, in an expressive pose that fits the moment.` }
      : { label: 'Detail', useCharacter: false, prompt: `${s} Close-up on the key object or detail of this moment, shallow depth of field.` },
    { label: 'Text space', useCharacter: false, prompt: `${s} Bold, simple composition with a clear empty area in the top third for on-screen captions.` },
  ];
  return shots.map((x) => ({ ...x, prompt: clamp(`${x.prompt} ${styleSuffix(p)}`, 1500) }));
}

/** The original character, drawn once as a turnaround sheet and reused as the character reference image. */
export function characterSheetPrompt(p: StylePack): string {
  return clamp(
    `Character turnaround sheet of an original character: ${sentence(p.characterBrief ?? '')} Front, three-quarter and side views of the same character, full figure, consistent proportions, plain neutral background, even light. ${styleSuffix(p)}`,
    1500,
  );
}

/** The image-to-video prompt for the test clip: the scene plus the pack's camera and pace. */
export function clipPrompt(p: StylePack, sample: string): string {
  return clamp(`${sentence(sample)} ${clipMotion(p)} ${sentence(p.stylePrompt)}`, 800);
}
