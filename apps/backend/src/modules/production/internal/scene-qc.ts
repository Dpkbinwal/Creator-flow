// docs/29 §7 V7: scene-attributed QC. One frame from the middle of every scene of the final render goes to a vision
// judge with the scene's caption and the storyboard's character, and each scene gets its own verdict: garbled AI text,
// captions colliding with on-screen text, a character that does not match the others, NSFW content, watermarks. A
// failing scene is named, so V8 can regenerate only that scene instead of sending the whole video to a person.
import { z } from 'zod';
import type { QcCheck } from '@cf/shared';

export const SCENE_QC_VERSION = 'scene-qc@2'; // @2: any frame shape (docs/29 V9)
/** Automatic regenerations per scene before a person decides (docs/29 §7 V8). */
export const SCENE_QC_MAX_AUTO = 2;

export const SCENE_ISSUES = ['garbled_text', 'caption_collision', 'character_mismatch', 'nsfw', 'watermark'] as const;
export type SceneIssue = (typeof SCENE_ISSUES)[number];
/** Issues that fail a scene; the rest only warn. */
const FAILING: ReadonlySet<SceneIssue> = new Set(['garbled_text', 'character_mismatch', 'nsfw', 'watermark']);
export const ISSUE_LABEL: Record<SceneIssue, string> = {
  garbled_text: 'garbled text in the picture', caption_collision: 'captions cover on-screen text', character_mismatch: 'the character does not match the other scenes',
  nsfw: 'unsafe content', watermark: 'a watermark or logo that is not ours',
};

export const SceneJudgement = z.object({
  scenes: z.array(z.object({
    sceneNo: z.number().int().min(1),
    issues: z.array(z.enum(SCENE_ISSUES)).max(5),
    note: z.string().max(300).default(''),
  })).max(60),
});
export type SceneJudgement = z.infer<typeof SceneJudgement>;

export interface SceneQcInput { scenes: { sceneNo: number; caption: string; hasCharacter: boolean }[]; character: string | null }

export const sceneJudgeSystem = [
  'You check the frames of a short video, one frame from the middle of each scene, in order.',
  'For each scene report only clear problems:',
  '- garbled_text: letters or words in the picture that are malformed, misspelled or nonsense (AI-made text);',
  '- caption_collision: the burned-in caption covers other text or a face;',
  '- character_mismatch: the scene should show the main character but the person or mascot looks clearly different from the other scenes and the description;',
  '- nsfw: nudity, gore or other unsafe content;',
  '- watermark: a stock-photo watermark or a third-party logo.',
  'No problem: an empty list. Do not report style preferences.',
  'Answer with a single JSON object only: {"scenes":[{"sceneNo", "issues":[...], "note" (≤ 300 chars)}]}.',
].join('\n');

export const sceneJudgeUser = (i: SceneQcInput) => [
  i.character ? `Main character: ${i.character.slice(0, 600)}` : 'No recurring character.',
  'Frames, in order:',
  ...i.scenes.map((s) => `Scene ${s.sceneNo}${s.hasCharacter ? ' (shows the main character)' : ''}: caption "${s.caption.slice(0, 120)}"`),
].join('\n');

/** The judge's answer as QC checks: one "Scene content" check naming each failing or warning scene. */
export function sceneChecks(j: SceneJudgement): { check: QcCheck; failing: number[]; notes: Map<number, string> } {
  const failing: number[] = [];
  const warning: number[] = [];
  const notes = new Map<number, string>();
  const parts: string[] = [];
  for (const s of [...j.scenes].sort((a, b) => a.sceneNo - b.sceneNo)) {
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
export function simulateJudgement(i: SceneQcInput, fail: number[]): SceneJudgement {
  return {
    scenes: i.scenes.map((s) => (fail.includes(s.sceneNo)
      ? { sceneNo: s.sceneNo, issues: ['garbled_text' as const], note: 'Simulated: the sign in the background reads as nonsense letters.' }
      : { sceneNo: s.sceneNo, issues: [], note: '' })),
  };
}
