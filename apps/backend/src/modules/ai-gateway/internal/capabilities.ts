// docs/29 §5.3 Capability Registry, router side: a call is matched on what it needs, not only on its capability.
// One place decides whether a provider can serve a request (hard requirements: skipped with a reason) and how well
// (soft preferences: providers that use more of the request go first, and anything a provider must ignore is said in
// the run log instead of being dropped silently).
import { languageDef, type ProviderDef } from '@cf/shared';
import type { CallRequest } from './types';

export type Fit = { ok: false; reason: string } | { ok: true; note: string | null; score: number };

/** Can this provider serve this request, and with what caveat? */
export function fit(def: ProviderDef, request: CallRequest): Fit {
  // Licence: weights that forbid commercial use never make client work (e.g. FLUX.1 [dev]).
  if (!def.licence.commercial) return { ok: false, reason: `its licence (${def.licence.name}) does not allow commercial use` };
  // FR-SCR-02: a voice / alignment engine that does not speak the language is skipped, never mispronounces.
  const lang = request.kind === 'speech' || request.kind === 'transcribe' ? request.language : request.kind === 'asr' ? request.language ?? null : null;
  if (lang && def.languages && !def.languages.includes(lang)) return { ok: false, reason: `does not speak ${languageDef(lang).label}` };
  // docs/27: a call with images needs a model that can see them.
  if (request.kind === 'text' && request.images?.length && !def.vision) return { ok: false, reason: 'cannot read images' };
  // FR-SB-03: a character reference is preferred, not required; a provider that cannot take one still draws the
  // scene, and the log says the reference was not used.
  if (request.kind === 'image' && request.reference) {
    const refs = def.features?.references ?? 0;
    return refs > 0 ? { ok: true, note: null, score: 1 } : { ok: true, note: `${def.label} cannot take the character reference, so this scene follows the prompt only`, score: 0 };
  }
  return { ok: true, note: null, score: 0 };
}

/** The route order with providers that use more of the request first (stable: the admin's order breaks ties). */
export function rank(order: string[], score: (id: string) => number): string[] {
  return order.map((id, i) => ({ id, i, s: score(id) })).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.id);
}

/**
 * docs/29 §7 V13: when this process's local voice threads have more than `max` voice-overs waiting, try the route's
 * other speech providers (e.g. Gemini TTS) first. The local engine stays in the order as the last resort, so a
 * workspace with no cloud voice (or All Local mode, which skips cloud tiers) still gets its voice-over.
 */
export function deferBusyLocalVoice(
  order: string[],
  capability: string,
  isLocal: (id: string) => boolean,
  backlog: { waiting: number },
  max: number,
): { order: string[]; note: string | null } {
  if (capability !== 'speech' || max <= 0 || backlog.waiting <= max) return { order, note: null };
  const local = order.filter(isLocal);
  if (!local.length || local.length === order.length) return { order, note: null };
  return { order: [...order.filter((id) => !isLocal(id)), ...local], note: `local voice queue backed up (${backlog.waiting} waiting), cloud voice tried first` };
}
