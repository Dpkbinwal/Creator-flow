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
  // ── writes ──
  'project.create': { minRole: 'editor', effect: 'write', keys: true, label: 'create projects' },
  'project.update': { minRole: 'editor', effect: 'write', keys: false, label: 'edit project settings' },
  'review.request': { minRole: 'editor', effect: 'write', keys: true, label: 'send a version for client review' },
  'source.manage': { minRole: 'editor', effect: 'write', keys: false, label: 'manage intel sources' },
  'playbook.edit': { minRole: 'editor', effect: 'write', keys: false, label: 'edit client playbooks' },
  'library.manage': { minRole: 'editor', effect: 'write', keys: false, label: 'manage the scene library' },
  'motion_template.manage': { minRole: 'editor', effect: 'write', keys: false, label: 'manage Motion templates' },
  'client.create': { minRole: 'editor', effect: 'write', keys: false, label: 'add clients' },
  'client.update': { minRole: 'editor', effect: 'write', keys: false, label: 'edit clients' },
  'brand_kit.edit': { minRole: 'editor', effect: 'write', keys: false, label: 'edit brand kits' },
  'video.create': { minRole: 'editor', effect: 'write', keys: false, label: 'add videos to a project' },
  'video.update': { minRole: 'editor', effect: 'write', keys: false, label: 'edit or cancel videos' },
  'ai.manage': { minRole: 'admin', effect: 'write', keys: false, label: 'manage AI keys, prices and routes' },
  'budget.manage': { minRole: 'admin', effect: 'write', keys: false, label: 'see and set AI budgets and usage' },
  // docs/11 RBAC: connecting and disconnecting a client's social accounts is an admin power (docs/35 G5).
  'account.connect': { minRole: 'admin', effect: 'write', keys: false, label: 'connect client social accounts and manage connect links' },
  'account.disconnect': { minRole: 'admin', effect: 'write', keys: false, label: 'disconnect client social accounts' },
  // ── spend (costs AI budget) ──
  'run.start': { minRole: 'editor', effect: 'spend', keys: true, label: 'start pipeline runs' },
  'run.control': { minRole: 'editor', effect: 'spend', keys: false, label: 'pause, resume, retry or regenerate steps' },
  'scene.regenerate': { minRole: 'editor', effect: 'spend', keys: true, label: 'regenerate a scene' },
  'niche.choose': { minRole: 'editor', effect: 'spend', keys: true, label: 'choose a niche for a waiting run' },
  // ── publish ──
  'post.schedule': { minRole: 'editor', effect: 'publish', keys: true, label: 'schedule approved videos' },
  'post.cancel': { minRole: 'editor', effect: 'publish', keys: true, label: 'cancel scheduled posts' },
  'post.unpublish': { minRole: 'admin', effect: 'publish', keys: false, label: 'take down published posts' },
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
