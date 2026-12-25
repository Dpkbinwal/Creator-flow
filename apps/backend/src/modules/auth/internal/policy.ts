// docs/29 §5.1 policy layer: who may do what, in one table that every entry point consults (web routes through the
// guard, API keys and OAuth apps, MCP tools, the in-app assistant, jobs). Behaviour for the web app is unchanged: the
// table only restates the roles the routes already required, and adds the rules that must hold for every caller.
//
// Invariant (borrowed from Pendpost): an agent can never approve or wave through its own work. Actions marked
// `humanOnly` are refused for API keys, OAuth apps (MCP), agents and system jobs, whatever role or scopes they hold.
import { applyDecorators, SetMetadata } from '@nestjs/common';
import type { MemberRole } from '@cf/shared';
import { AppError, Errors } from '../../../platform/errors';
import { API_KEY_SCOPE_KEY, type ApiScope, type AuthContext, ROLE_RANK, ROLES_KEY } from './context';

/** What an action does, which also decides the API-key scope it needs and the MCP hints it carries (§5.5). */
export type Effect = 'read' | 'write' | 'spend' | 'publish' | 'destructive';
export type ActorKind = 'user' | 'api_key' | 'oauth' | 'agent' | 'system';

export interface ActionDef {
  /** Lowest workspace role that may do it. */
  minRole: MemberRole;
  effect: Effect;
  /** API keys and OAuth apps may call it (with the scope matching its effect). Never true for humanOnly actions. */
  keys: boolean;
  /** Only a signed-in person may do it, never a key, app, agent or job. */
  humanOnly?: boolean;
  /** Plain words for refusals and audits. */
  label: string;
}

const r = (label: string, keys = true): ActionDef => ({ minRole: 'editor', effect: 'read', keys, label });

/** The closed list of actions (docs/29 §5.1). Add an action here before any new entry point uses it. */
export const ACTIONS = {
  // ── reads ──
  'client.read': r('see clients'),
  'project.read': r('see projects'),
  'video.read': r('see videos'),
  'run.read': r('see pipeline runs'),
  'template.read': r('see run templates'),
  'analytics.read': r('see analytics'),
  'post.read': r('see posts'),
  'account.read': r('see social accounts'),
  'approval.read': r('see review status'),
  'intel.read': r('see sources and ideas'),
  'playbook.read': r('see client playbooks'),
  'library.read': r('see the scene library'),
  'motion_template.read': r('see Motion templates'),
  'billing.read': r('see billing', false),
  'ai.read': r('see AI providers and routes', false),
  'help.read': r('search help', false),
  'mcp.connect': r('connect over MCP'),
  'clips.read': r('see Clip finder sources and moments', false),
  'ads.read': r('see product ad briefs', false),
  // docs/38 §3.5 Autopilot: the series list, the two-week view and the best-time tip.
  'schedule.read': r('see posting schedules and their week view'),
  'dub.read': r('see Dub studio dubs', false),
  // docs/38 §3.6 Trend radar: rising topics and the competitor watch (read-scoped API keys may read it).
  'radar.read': r('see the trend and competitor radar'),
  // docs/38 §3.8 Engagement inbox: comments on published posts, their sorting and reply drafts.
  'inbox.read': r('see the engagement inbox', false),
  // docs/38 §3.7 Hook lab: a video's openings, their predicted scores and the live test (read-scoped API keys may read it).
  'hooks.read': r('see Hook lab openings and tests'),
  // ── writes ──
  'project.create': { minRole: 'editor', effect: 'write', keys: true, label: 'create projects' },
  'project.update': { minRole: 'editor', effect: 'write', keys: false, label: 'edit project settings' },
  'review.request': { minRole: 'editor', effect: 'write', keys: true, label: 'send a version for client review' },
  'source.manage': { minRole: 'editor', effect: 'write', keys: false, label: 'manage intel sources' },
  'playbook.edit': { minRole: 'editor', effect: 'write', keys: false, label: 'edit client playbooks' },
  'library.manage': { minRole: 'editor', effect: 'write', keys: false, label: 'manage the scene library' },
  'motion_template.manage': { minRole: 'editor', effect: 'write', keys: false, label: 'manage Motion templates' },
  'ads.manage': { minRole: 'editor', effect: 'write', keys: false, label: 'read product pages and edit ad briefs' },
  // docs/38 §3.5 Autopilot: apply or dismiss the learning-loop best-time tip (moves a posting time; audited).
  'schedule.tune': { minRole: 'editor', effect: 'write', keys: false, label: 'move a posting time to the suggested best time' },
  'client.create': { minRole: 'editor', effect: 'write', keys: false, label: 'add clients' },
  'client.update': { minRole: 'editor', effect: 'write', keys: false, label: 'edit clients' },
  'brand_kit.edit': { minRole: 'editor', effect: 'write', keys: false, label: 'edit brand kits' },
  'video.create': { minRole: 'editor', effect: 'write', keys: false, label: 'add videos to a project' },
  'video.update': { minRole: 'editor', effect: 'write', keys: false, label: 'edit or cancel videos' },
  'clips.manage': { minRole: 'editor', effect: 'write', keys: false, label: 'pick or delete Clip finder moments and sources' },
  // docs/38 §3.6 Trend radar: add, refresh or remove competitors; "Make our take" adds an idea to a project's backlog.
  'radar.manage': { minRole: 'editor', effect: 'write', keys: false, label: 'add, refresh or remove competitors' },
  'radar.take': { minRole: 'editor', effect: 'write', keys: false, label: 'turn a rising topic or competitor post into an idea' },
  // docs/38 §3.8 Engagement inbox: edit reply drafts, read comments again now, mark done, forward a lead, switch it on.
  'inbox.manage': { minRole: 'editor', effect: 'write', keys: false, label: 'edit reply drafts and refresh the inbox' },
  'inbox.lead': { minRole: 'editor', effect: 'write', keys: false, label: 'send a comment to the client as a lead' },
  'inbox.settings': { minRole: 'admin', effect: 'write', keys: false, label: 'turn the engagement inbox on or off' },
  // docs/38 §3.7 Hook lab: edit an opening, start or tune a live test; picking the winner rewrites the script's opening line.
  'hooks.test': { minRole: 'editor', effect: 'write', keys: false, label: 'edit Hook lab openings and run their tests' },
  'hooks.decide': { minRole: 'editor', effect: 'write', keys: false, label: 'pick the winning opening and apply it to the script' },
  'ai.manage': { minRole: 'admin', effect: 'write', keys: false, label: 'manage AI keys, prices and routes' },
  'budget.manage': { minRole: 'admin', effect: 'write', keys: false, label: 'see and set AI budgets and usage' },
  // docs/11 RBAC: connecting and disconnecting a client's social accounts is an admin power (docs/35 G5).
  'account.connect': { minRole: 'admin', effect: 'write', keys: false, label: 'connect client social accounts and manage connect links' },
  'account.disconnect': { minRole: 'admin', effect: 'write', keys: false, label: 'disconnect client social accounts' },
  // docs/38 §3.9 Client report v2: report links stay an admin power (docs/35 G14); preview + PDF, settings, sending.
  'client_report.read': { minRole: 'admin', effect: 'read', keys: false, label: 'preview client reports and download them as PDF' },
  'client_report.manage': { minRole: 'admin', effect: 'write', keys: false, label: 'change client report settings, branding and narrative' },
  'client_report.send': { minRole: 'admin', effect: 'write', keys: false, label: 'email a client their results report' },
  // ── spend (costs AI budget) ──
  'run.start': { minRole: 'editor', effect: 'spend', keys: true, label: 'start pipeline runs' },
  'run.control': { minRole: 'editor', effect: 'spend', keys: false, label: 'pause, resume, retry or regenerate steps' },
  'scene.regenerate': { minRole: 'editor', effect: 'spend', keys: true, label: 'regenerate a scene' },
  'niche.choose': { minRole: 'editor', effect: 'spend', keys: true, label: 'choose a niche for a waiting run' },
  // docs/38 §3.2 Clip finder: finding moments (transcript + ranking) and making shorts cost like starting a run.
  'clips.find': { minRole: 'editor', effect: 'spend', keys: false, label: 'find clips in a long video' },
  'clips.make': { minRole: 'editor', effect: 'spend', keys: false, label: 'make shorts from a long video' },
  // docs/38 §3.3 Product to ad: writing variants spends AI budget; "make" starts a run (same role as run.start).
  'ads.generate': { minRole: 'editor', effect: 'spend', keys: false, label: 'write ad variants' },
  'ads.make': { minRole: 'editor', effect: 'spend', keys: false, label: 'make videos from ad variants' },
  // docs/38 §3.4 Dub studio: a dub translates (AI) and starts a run, so the same role as run.start.
  'dub.make': { minRole: 'editor', effect: 'spend', keys: false, label: 'make dubbed videos in other languages' },
  // docs/38 §3.7 Hook lab: writing three openings spends AI budget, so the same role as run.start.
  'hooks.generate': { minRole: 'editor', effect: 'spend', keys: false, label: 'write Hook lab openings' },
  // docs/38 §3.1 Create chat: same role as starting a run. Make and confirm also assert the target routes' own actions.
  'agent.read': { minRole: 'editor', effect: 'read', keys: false, label: 'see Create chat conversations' },
  'agent.chat': { minRole: 'editor', effect: 'spend', keys: false, label: 'plan and edit videos in Create chat' },
  'agent.make': { minRole: 'editor', effect: 'spend', keys: false, label: 'make a video from a Create chat plan' },
  'agent.confirm': { minRole: 'editor', effect: 'spend', keys: false, label: 'confirm a Create chat change' },
  // ── publish ──
  'post.schedule': { minRole: 'editor', effect: 'publish', keys: true, label: 'schedule approved videos' },
  'post.cancel': { minRole: 'editor', effect: 'publish', keys: true, label: 'cancel scheduled posts' },
  'post.unpublish': { minRole: 'admin', effect: 'publish', keys: false, label: 'take down published posts' },
  // docs/38 §3.8: a public reply or a hidden comment on the client's account. A person sends it (never an agent or key).
  'inbox.reply': { minRole: 'editor', effect: 'publish', keys: false, humanOnly: true, label: 'reply to a comment on a client account' },
  'inbox.hide': { minRole: 'editor', effect: 'publish', keys: false, humanOnly: true, label: 'hide a comment on a client account' },
  // ── human gates: never a key, app, agent or job ──
  'approval.decide': { minRole: 'admin', effect: 'publish', keys: false, humanOnly: true, label: 'approve a video for the client' },
  'qc.override': { minRole: 'editor', effect: 'write', keys: false, humanOnly: true, label: 'override a failed quality check' },
  'facts.override': { minRole: 'editor', effect: 'write', keys: false, humanOnly: true, label: 'continue past a contradicted fact' },
} as const satisfies Record<string, ActionDef>;

export type Action = keyof typeof ACTIONS;
export const ACTION_NAMES = Object.keys(ACTIONS) as Action[];

/** The API-key scope an action needs, or null when keys and apps can never call it. */
export function scopeFor(action: Action): ApiScope | null {
  const d: ActionDef = ACTIONS[action];
  if (!d.keys || d.humanOnly || d.effect === 'destructive') return null;
  return d.effect;
}

/** MCP tool annotations derived from the effect (§5.5: hints for clients; safety comes from this policy). */
export function annotationsFor(action: Action) {
  const e: Effect = ACTIONS[action].effect;
  return { readOnlyHint: e === 'read', destructiveHint: e === 'destructive', idempotentHint: e === 'read', openWorldHint: e === 'publish' };
}

/** The caller as the policy sees it. Absent actorKind = a signed-in person (the web app). */
export type ActorContext = Pick<AuthContext, 'role'> & { actorKind?: ActorKind; scopes?: ApiScope[] };

/** Why an actor may not do an action, or null when it may. */
export function denial(actor: ActorContext, action: Action): AppError | null {
  const d: ActionDef = ACTIONS[action];
  const kind: ActorKind = actor.actorKind ?? 'user';
  if (d.humanOnly && kind !== 'user') return Errors.forbidden(`Only a person signed in to CreatorFlow can ${d.label}. Agents, apps and API keys never can.`);
  if (kind === 'api_key' || kind === 'oauth') {
    const need = scopeFor(action);
    if (!need) return Errors.forbidden(`This ${kind === 'oauth' ? 'connected app' : 'API key'} cannot ${d.label}.`);
    if (!actor.scopes?.includes(need)) return new AppError(403, 'INSUFFICIENT_SCOPE', `This ${kind === 'oauth' ? 'connection' : 'API key'} needs the "${need}" scope to ${d.label}.`, { required: [need], granted: actor.scopes ?? [] });
  }
  if (kind !== 'system' && ROLE_RANK[actor.role] < ROLE_RANK[d.minRole]) return Errors.forbidden();
  return null;
}

export const Policy = {
  allows: (actor: ActorContext, action: Action) => !denial(actor, action),
  /** Throws the refusal (403) when the actor may not do the action. */
  assert(actor: ActorContext, action: Action): void {
    const e = denial(actor, action);
    if (e) throw e;
  },
};

export const ACTION_KEY = 'cf:action';

/**
 * Marks a route with its policy action. It sets the API-key scope (only for actions keys may use) and the minimum
 * role from the table, and the guard asserts the policy for every caller, so a route cannot drift from the table.
 */
export function Act(action: Action) {
  const scope = scopeFor(action);
  const min: MemberRole = ACTIONS[action].minRole;
  return applyDecorators(
    SetMetadata(ACTION_KEY, action),
    ...(scope ? [SetMetadata(API_KEY_SCOPE_KEY, scope)] : []),
    ...(min !== 'editor' ? [SetMetadata(ROLES_KEY, [min])] : []),
  );
}
