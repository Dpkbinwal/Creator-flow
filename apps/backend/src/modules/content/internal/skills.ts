// docs/29 §5.4 Skill Registry, first step (a strangler with no behaviour change): today's versioned prompts become
// skills. A skill is the prompt plus what the platform needs to run it safely: the step it serves, the capabilities and
// context it needs, its effect and cost class, and evals (golden inputs + deterministic graders) that must pass before a
// version can be the default. Each skill is also exported as an open Agent Skills folder (skills/<name>/SKILL.md, the
// instructions being the prompt's system text) so it can be read by Claude or other agents unchanged.
//
// Permissions are never taken from a skill's own description: the engine and the policy layer enforce them.
import { createHash } from 'crypto';
import type { NodeId } from '@cf/shared';
import {
  factCheckPrompt, insightSummaryPrompt, inventedNumbers, nichePrompt, researchPrompt, scenePrompt, scriptPrompt, storyboardPrompt,
  type FactCheckInput, type InsightSummaryBody, type InsightSummaryInput, type NicheInput, type Prompt, type ResearchInput, type SceneInput, type ScriptInput, type StoryboardInput,
} from './prompts';

/** What a skill reads besides its direct input (replaces the hand-built Ctx over time). */
export type ContextProvider = 'brand_kit' | 'brief' | 'style_look' | 'prior_outputs' | 'playbook' | 'sources';

export interface SkillEval<I> {
  name: string;
  input: I;
  /** Extra deterministic checks on the simulated output; return a list of problems (empty = pass). */
  check?: (out: unknown) => string[];
}

export interface SkillDef<I = unknown, O = unknown> {
  /** Folder name and routing key, e.g. "script-writer". */
  name: string;
  /** name@major, equal to the prompt version (part of the run's pin and the step's input hash). */
  version: string;
  /** The routing contract (Agent Skills `description`): what it does and when to use it. */
  description: string;
  /** The pipeline step it serves, when it is a step's main skill. */
  node: NodeId | null;
  prompt: Prompt<I, O>;
  requiredCapabilities: ('text')[];
  contextProviders: ContextProvider[];
  /** What running it costs: every skill here calls a model, so it spends budget. */
  effect: 'spend';
  costClass: 'low' | 'medium' | 'high';
  evals: SkillEval<I>[];
}

const def = <I, O>(s: SkillDef<I, O>): SkillDef => s as unknown as SkillDef;
const words = (s: unknown) => String(s ?? '').trim().split(/\s+/).filter(Boolean).length;

const niche: NicheInput = { client: 'Bean & Co', tone: 'friendly, expert', project: 'Cold brew at home', language: 'en', guidance: null, seed: 'eval-niche-1', brief: 'Teach home baristas to make cafe-quality cold brew.', topic: null };
const research: ResearchInput = { niche: 'Cold brew coffee', audience: 'home baristas', language: 'en', guidance: null, seed: 'eval-research-1', brief: null, avoid: [], signals: [{ kind: 'youtube', title: 'Cold brew in 5 minutes', snippet: 'Fast cold brew methods', url: 'https://www.youtube.com/results?search_query=cold+brew' }] };
const script: ScriptInput = { topic: 'Three cold brew mistakes', angle: 'myth-busting with one surprising fact', niche: 'Cold brew coffee', targetMs: 30_000, language: 'en', tone: 'friendly', bannedWords: ['cheap'], guidance: null, seed: 'eval-script-1', brief: null, playbook: null };
const storyboard: StoryboardInput = {
  title: 'Three cold brew mistakes', niche: 'Cold brew coffee', tone: 'friendly', totalMs: 30_000, seed: 'eval-story-1', guidance: null, look: null,
  scenes: [
    { sceneNo: 1, text: 'Most people ruin cold brew in the first minute.', caption: 'Ruined in a minute', estMs: 6000 },
    { sceneNo: 2, text: 'Use a coarse grind, never fine.', caption: 'Coarse grind', estMs: 8000 },
    { sceneNo: 3, text: 'Steep it overnight in the fridge.', caption: 'Overnight steep', estMs: 8000 },
    { sceneNo: 4, text: 'Follow for more coffee tips.', caption: 'Follow for more', estMs: 8000 },
  ],
};
const scene: SceneInput = { style: 'Warm cinematic realism, soft morning light', guidance: 'closer on the hands', seed: 'eval-scene-1', scene: storyboard.scenes[1]! };
const fact: FactCheckInput = {
  seed: 'eval-fact-1',
  evidence: [{ ref: 1, title: 'Coffee survey', url: 'https://example.com/survey', text: 'Cold brew sales grew 25% last summer according to the national coffee survey. Baristas recommend a coarse grind.' }],
  sentences: [{ n: 1, text: 'Cold brew sales grew 40% last summer, says the coffee survey.' }, { n: 2, text: 'Grab your mug.' }],
};

const summary: InsightSummaryInput = {
  client: 'Bean & Co', goal: 'reach', sampleSize: 24, seed: 'eval-summary-1', notes: null, suggestion: 'question hook',
  insights: ['Question hooks: +0.4σ (n=9)', '45–60 s: −0.3σ (n=7)', 'Posting at 18:00–21:00: +0.2σ on Instagram (n=11)'],
};

/** Every skill, one per prompt version. The step processors look these up by node. */
export const SKILLS: SkillDef[] = [
  def({
    name: 'niche-finder', version: nichePrompt.version, node: 'niche', prompt: nichePrompt,
    description: 'Suggests and scores content niches for a client project, each with its audience and why it can win. Use at the start of a project when no niche is locked.',
    requiredCapabilities: ['text'], contextProviders: ['brand_kit', 'brief'], effect: 'spend', costClass: 'low',
    evals: [
      { name: 'brief-led', input: niche, check: (o) => ((o as { niches: unknown[] }).niches.length >= 3 ? [] : ['fewer than 3 niches']) },
      { name: 'topic-led', input: { ...niche, seed: 'eval-niche-2', topic: 'Iced lattes' } },
    ],
  }),
  def({
    name: 'idea-researcher', version: researchPrompt.version, node: 'research', prompt: researchPrompt,
    description: 'Turns a niche and live signals (the client’s own sources, YouTube, Google Trends) into ranked video ideas with hooks and cited sources. Use after the niche is known.',
    requiredCapabilities: ['text'], contextProviders: ['brief', 'sources', 'prior_outputs'], effect: 'spend', costClass: 'medium',
    evals: [
      { name: 'with-signal', input: research, check: (o) => ((o as { ideas: unknown[] }).ideas.length ? [] : ['no ideas']) },
      { name: 'no-signals', input: { ...research, seed: 'eval-research-2', signals: [] } },
    ],
  }),
  def({
    name: 'script-writer', version: scriptPrompt.version, node: 'script', prompt: scriptPrompt,
    description: 'Writes a short-video script (hook, scenes with narration and captions, call to action) to a target length, in the project’s language and the brand’s tone, avoiding banned words.',
    requiredCapabilities: ['text'], contextProviders: ['brand_kit', 'brief', 'prior_outputs', 'playbook'], effect: 'spend', costClass: 'medium',
    evals: [
      {
        name: 'english-30s', input: script,
        check: (o) => {
          const s = o as { hook: string; scenes: { text: string }[] };
          return [...(s.scenes.length >= 2 ? [] : ['fewer than 2 scenes']), ...(words(s.hook) <= 14 ? [] : ['hook too long']), ...(/\bcheap\b/i.test(JSON.stringify(o)) ? ['banned word used'] : [])];
        },
      },
      { name: 'hindi-15s', input: { ...script, seed: 'eval-script-2', language: 'hi', targetMs: 15_000 } },
      { name: 'playbook-hook', input: { ...script, seed: 'eval-script-3', playbook: { lines: ['Question hooks: +0.4σ (n=23)'], hookType: 'question', experiment: false } } },
    ],
  }),
  def({
    name: 'storyboard-artist', version: storyboardPrompt.version, node: 'story', prompt: storyboardPrompt,
    description: 'Turns script scenes into a shot list: one visual prompt, camera, movement and transition per scene, in one consistent style that fits the brand look.',
    requiredCapabilities: ['text'], contextProviders: ['style_look', 'prior_outputs'], effect: 'spend', costClass: 'medium',
    evals: [{ name: 'four-scenes', input: storyboard, check: (o) => ((o as { scenes: unknown[] }).scenes.length === 4 ? [] : ['scene count changed']) }],
  }),
  def({
    name: 'scene-rewriter', version: scenePrompt.version, node: null, prompt: scenePrompt,
    description: 'Rewrites one storyboard scene’s visual prompt following a short instruction, keeping the video’s style. Use when a single scene needs another take.',
    requiredCapabilities: ['text'], contextProviders: ['style_look'], effect: 'spend', costClass: 'low',
    evals: [{ name: 'closer', input: scene }],
  }),
  def({
    name: 'fact-checker', version: factCheckPrompt.version, node: null, prompt: factCheckPrompt,
    description: 'Checks a script’s factual claims against passages from the client’s own sources and quotes the passage word for word. Use after a script is written when the client has sources.',
    requiredCapabilities: ['text'], contextProviders: ['sources'], effect: 'spend', costClass: 'low',
    evals: [{ name: 'contradiction', input: fact, check: (o) => ((o as { claims: { verdict: string }[] }).claims.some((c) => c.verdict === 'contradicted') ? [] : ['missed the contradiction']) }],
  }),
  def({
    name: 'insight-summariser', version: insightSummaryPrompt.version, node: null, prompt: insightSummaryPrompt,
    description: 'Explains a client’s performance playbook to the creative team in plain language: what to do more of and what to avoid. Uses only the numbers computed from the client’s posts; never invents one.',
    requiredCapabilities: ['text'], contextProviders: ['playbook'], effect: 'spend', costClass: 'low',
    evals: [
      { name: 'no-invented-numbers', input: summary, check: (o) => inventedNumbers(summary, o as InsightSummaryBody).map((n) => `invented number ${n}`) },
      { name: 'flat-playbook', input: { ...summary, seed: 'eval-summary-2', insights: [], suggestion: null }, check: (o) => ((o as InsightSummaryBody).bullets.length ? [] : ['no bullets']) },
    ],
  }),
];

/** The main skill of each pipeline step (name@major pins stored on the run at start). */
export const SKILL_PINS: Partial<Record<NodeId, string>> = Object.fromEntries(SKILLS.filter((s) => s.node).map((s) => [s.node, s.version]));
export const skillByVersion = (version: string) => SKILLS.find((s) => s.version === version) ?? null;
export const skillNamed = (name: string) => SKILLS.find((s) => s.name === name) ?? null;

/** Stable JSON (sorted keys), so digests do not depend on key order. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
export const digest = (v: unknown) => createHash('sha256').update(stable(v)).digest('hex').slice(0, 16);

export interface EvalResult { skill: string; version: string; eval: string; ok: boolean; problems: string[]; digest: string }

/**
 * Runs a skill's evals in simulation: the output must match the schema, be deterministic (same input → same output),
 * pass the eval's own checks, and (when golden digests are given) be unchanged from the recorded golden output.
 */
export function runEvals(skill: SkillDef, golden: Record<string, string> = {}): EvalResult[] {
  return skill.evals.map((e) => {
    const problems: string[] = [];
    const a = skill.prompt.simulate(e.input);
    const b = skill.prompt.simulate(e.input);
    const parsed = skill.prompt.schema.safeParse(JSON.parse(JSON.stringify(a)));
    if (!parsed.success) problems.push(`schema: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    if (stable(a) !== stable(b)) problems.push('not deterministic');
    problems.push(...(e.check?.(a) ?? []));
    const d = digest(a);
    if (golden[e.name] && golden[e.name] !== d) problems.push(`output changed (golden ${golden[e.name]}, now ${d})`);
    if (!skill.prompt.render(e.input).trim()) problems.push('empty prompt');
    return { skill: skill.name, version: skill.version, eval: e.name, ok: problems.length === 0, problems, digest: d };
  });
}

/** The skill as an open Agent Skills SKILL.md: frontmatter (name, description) + the instructions (system text). */
export function skillMarkdown(s: SkillDef): string {
  const yaml = (v: string) => JSON.stringify(v);
  return [
    '---',
    `name: ${s.name}`,
    `description: ${yaml(s.description)}`,
    'metadata:',
    `  version: ${yaml(s.version)}`,
    `  step: ${yaml(s.node ?? 'on demand')}`,
    `  requires: ${yaml(s.requiredCapabilities.join(', '))}`,
    `  context: ${yaml(s.contextProviders.join(', '))}`,
    `  cost: ${yaml(s.costClass)}`,
    '---',
    '',
    `# ${s.name}`,
    '',
    'Answer with JSON only, in the shape the request describes.',
    '',
    s.prompt.system.trim(),
    '',
  ].join('\n');
}
