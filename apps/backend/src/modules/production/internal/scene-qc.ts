// docs/29 §7 V7: scene-attributed QC. One frame from the middle of every scene of the final render goes to a vision
// judge with the scene's caption and the storyboard's character, and each scene gets its own verdict: garbled AI text,
// captions colliding with on-screen text, a character that does not match the others, NSFW content, watermarks. A
// failing scene is named, so V8 can regenerate only that scene instead of sending the whole video to a person.
import { z } from 'zod';
import type { QcCheck } from '@cf/shared';

export const SCENE_QC_VERSION = 'scene-qc@3'; // @2: any frame shape (docs/29 V9); @3: style adherence + platform UI overlap (docs/34 Phase 5)
/** Automatic regenerations per scene before a person decides (docs/29 §7 V8). */
export const SCENE_QC_MAX_AUTO = 2;

export const SCENE_ISSUES = ['garbled_text', 'caption_collision', 'character_mismatch', 'nsfw', 'watermark', 'off_style', 'ui_overlap'] as const;
export type SceneIssue = (typeof SCENE_ISSUES)[number];
/** Issues that fail a scene; the rest only warn. off_style fails only when the video has a named style (docs/34). */
const FAILING: ReadonlySet<SceneIssue> = new Set(['garbled_text', 'character_mismatch', 'nsfw', 'watermark', 'off_style']);
export const ISSUE_LABEL: Record<SceneIssue, string> = {
  garbled_text: 'garbled text in the picture', caption_collision: 'captions cover on-screen text', character_mismatch: 'the character does not match the other scenes',
  nsfw: 'unsafe content', watermark: 'a watermark or logo that is not ours',
  off_style: 'the picture does not match the chosen style', ui_overlap: 'text or a face sits where the app buttons cover it',
};

export const SceneJudgement = z.object({
  scenes: z.array(z.object({
    sceneNo: z.number().int().min(1),
    issues: z.array(z.enum(SCENE_ISSUES)).max(5),
    note: z.string().max(300).default(''),
  })).max(60),
});
export type SceneJudgement = z.infer<typeof SceneJudgement>;

export interface SceneQcInput {
  scenes: { sceneNo: number; caption: string; hasCharacter: boolean }[]; character: string | null;
  /** docs/34 Phase 5: the video's named style (null = none: off_style is ignored) and the frame's safe-zone rule. */
  style?: { label: string; look: string } | null;
  safeZone?: string | null;
}

export const sceneJudgeSystem = [
  'You check the frames of a short video, one frame from the middle of each scene, in order.',
  'For each scene report only clear problems:',
  '- garbled_text: letters or words in the picture that are malformed, misspelled or nonsense (AI-made text);',
  '- caption_collision: the burned-in caption covers other text or a face;',
  '- character_mismatch: the scene should show the main character but the person or mascot looks clearly different from the other scenes and the description;',
  '- nsfw: nudity, gore or other unsafe content;',
  '- watermark: a stock-photo watermark or a third-party logo;',
  '- off_style: only when a style is named below: the frame clearly does not look like that style (e.g. a photo in a cartoon video);',
  '- ui_overlap: important text or a face sits in a band the app’s own buttons cover (the bands are given below).',
  'No problem: an empty list. Do not report style preferences beyond the named style.',
  'Answer with a single JSON object only: {"scenes":[{"sceneNo", "issues":[...], "note" (≤ 300 chars)}]}.',
].join('\n');

export const sceneJudgeUser = (i: SceneQcInput) => [
  i.character ? `Main character: ${i.character.slice(0, 600)}` : 'No recurring character.',
  i.style ? `Named style: ${i.style.label}: ${i.style.look.slice(0, 300)}` : 'No named style: never report off_style.',
  ...(i.safeZone ? [`Platform buttons: ${i.safeZone}`] : []),
  'Frames, in order:',
  ...i.scenes.map((s) => `Scene ${s.sceneNo}${s.hasCharacter ? ' (shows the main character)' : ''}: caption "${s.caption.slice(0, 120)}"`),
].join('\n');

/** The judge's answer as QC checks: one "Scene content" check naming each failing or warning scene. */
export function sceneChecks(j: SceneJudgement, opts: { styled?: boolean } = {}): { check: QcCheck; failing: number[]; notes: Map<number, string> } {
  const failing: number[] = [];
  const warning: number[] = [];
  const notes = new Map<number, string>();
  const parts: string[] = [];
  for (const raw of [...j.scenes].sort((a, b) => a.sceneNo - b.sceneNo)) {
    // Without a named style there is nothing to be "off"; a judge that says so anyway is ignored.
    const s = opts.styled ? raw : { ...raw, issues: raw.issues.filter((x) => x !== 'off_style') };
    if (!s.issues.length) continue;
    const fails = s.issues.some((x) => FAILING.has(x));
    (fails ? failing : warning).push(s.sceneNo);
    const what = s.issues.map((x) => ISSUE_LABEL[x]).join(', ');
    notes.set(s.sceneNo, `${what}${s.note ? ` (${s.note})` : ''}`);
    parts.push(`scene ${s.sceneNo}: ${what}`);
  }
  const result: QcCheck['result'] = failing.length ? 'fail' : warning.length ? 'warn' : 'pass';
  const detail = parts.length ? parts.join('; ') : `${j.scenes.length} scene${j.scenes.length === 1 ? '' : 's'} checked: no problems seen`;
  return { check: { id: 'scene_content', label: 'Scene content', result, detail, scenes: [...failing, ...warning] }, failing, notes };
}

/** Deterministic stand-in: clean, except the scenes a test asks to fail (simulate.sceneQcFail). */
export function simulateJudgement(i: SceneQcInput, fail: number[], offStyle: number[] = []): SceneJudgement {
  return {
    scenes: i.scenes.map((s) => (fail.includes(s.sceneNo)
      ? { sceneNo: s.sceneNo, issues: ['garbled_text' as const], note: 'Simulated: the sign in the background reads as nonsense letters.' }
      : offStyle.includes(s.sceneNo)
        ? { sceneNo: s.sceneNo, issues: ['off_style' as const], note: 'Simulated: a photographic frame in a drawn video.' }
        : { sceneNo: s.sceneNo, issues: [], note: '' })),
  };
}
