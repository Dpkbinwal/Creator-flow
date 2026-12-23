// What the assistant knows without looking anything up: plain-language meanings of error classes and gates, and the
// help library (how-to articles). Shared by the built-in troubleshooter and by Claude (via the search_help tool and
// the system prompt), so both give the same advice.
import type { ErrorClass, GateReason } from '@cf/shared';
import { HELP_ARTICLES } from './help-articles';

export interface HelpArticle {
  id: string;
  title: string;
  keywords: string[];
  body: string;
  href: string;
  /** Lowest role that can do it; omitted = every member. */
  minRole?: 'admin';
}

/** Why a step failed, in words a creator understands, and what to do about it. */
export const ERROR_HELP: Record<ErrorClass, { meaning: string; fix: string; retry: boolean }> = {
  TransientError: {
    meaning: 'a temporary problem: the AI service was busy, slow or briefly unreachable',
    fix: 'CreatorFlow already retried it automatically. Retrying now usually works.',
    retry: true,
  },
  ResourceError: {
    meaning: 'the computer running the job ran short of memory or disk, or a local engine was not available',
    fix: 'Retry it. If it keeps failing, free disk space or choose a cloud provider for this step in AI Model Settings.',
    retry: true,
  },
  QuotaError: {
    meaning: "the AI provider's rate limit or daily quota was reached",
    fix: 'Wait a few minutes and retry, or add a key for another provider in AI Model Settings so CreatorFlow can switch.',
    retry: true,
  },
  BadOutputError: {
    meaning: 'the AI answered, but the answer was unusable (cut off, refused, or not in the expected format)',
    fix: 'Retry it, or Regenerate with a short instruction. If one model keeps doing this, move another model first in the routing.',
    retry: true,
  },
  AuthError: {
    meaning: 'the AI provider rejected the API key (wrong, revoked or out of credit)',
    fix: 'Open AI Model Settings, use "Replace key" under "Providers & keys" and press "Test", then retry the step.',
    retry: false,
  },
  PermanentError: {
    meaning: 'the request itself was refused and repeating it unchanged will fail again',
    fix: 'Check the step\'s input (for example the script or a scene prompt), change it, then Retry or Regenerate.',
    retry: false,
  },
};

export const GATE_HELP: Record<GateReason, { meaning: string; next: string; adminOnly?: boolean }> = {
  pick_niche: { meaning: 'the run is waiting for you to pick one of the suggested niches', next: 'Open the run and choose a niche to continue.' },
  client_approval: { meaning: 'the video is waiting for client approval before it can be published', next: 'Click "Send for review" and share the link with your client. Admins can also approve on the client\'s behalf.' },
  changes_requested: { meaning: 'the client asked for changes', next: 'Read the comments in Client Approval, regenerate the scenes they mention, and send it again.' },
  no_provider: { meaning: 'no AI provider is available for this step (missing key, all providers paused or over quota)', next: 'Add or fix a key in AI Model Settings ("Add key", then "Test"), then click "Continue" on the run.' },
  budget_reached: { meaning: 'an AI budget cap was reached, so CreatorFlow paused before spending more', next: 'An admin raises the cap in AI Model Settings → "Budget & spend", then click "Continue" on the run.' },
  qc_review: { meaning: 'quality control flagged the video for a human check', next: 'Open the run and use "Re-run checks", fix it in Video Studio, or give a reason and "Override and continue".' },
  fact_review: { meaning: 'the fact check found a statement in the script that the client\'s own sources contradict', next: 'Open the run to see the statement and the source quote. Regenerate or edit the script, or give a reason and "Continue anyway".' },
};

const words = (s: string) => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const STOP = new Set(['how', 'do', 'i', 'a', 'an', 'the', 'to', 'my', 'is', 'can', 'what', 'where', 'why', 'it', 'in', 'on', 'of', 'for', 'and', 'me', 'with', 'does']);

/** Best-matching help articles for a question (keyword overlap, title words count double). */
export function searchHelp(query: string, limit = 3): HelpArticle[] {
  const q = words(query).filter((w) => !STOP.has(w));
  if (!q.length) return [];
  const scored = HELP_ARTICLES.map((a) => {
    const kw = new Set(a.keywords.flatMap(words));
    const title = new Set(words(a.title));
    let score = 0;
    for (const w of q) {
      const stem = w.replace(/(ing|ed|es|s)$/, '');
      if (kw.has(w) || [...kw].some((k) => k.startsWith(stem) && stem.length >= 4)) score += 2;
      if (title.has(w)) score += 1;
    }
    return { a, score };
  }).filter((x) => x.score >= 2);
  return scored.sort((x, y) => y.score - x.score).slice(0, limit).map((x) => x.a);
}

/** Help centre (/help, docs/35 G30): each article's topic, so the page can group them. */
const TOPIC: Record<string, string> = {
  'start-new-automation': 'Making videos', 'run-gates-continue': 'Making videos', 'retry-skip-regenerate': 'Making videos',
  'send-for-client-approval': 'Clients & approval', 'add-client-brand-kit': 'Clients & approval',
  'connect-social-account': 'Publishing', 'schedule-publish-post': 'Publishing', 'analytics-overview': 'Publishing',
  'ai-provider-keys-routing': 'AI & spend', 'ai-budgets-caps': 'AI & spend', 'plan-limit-dialog': 'AI & spend', 'simulation-mode': 'AI & spend',
  'invite-team-member': 'Workspace & account', 'billing-plan-invoice-cancel': 'Workspace & account', 'notifications-weekly-digest': 'Workspace & account',
  'switch-create-workspace': 'Workspace & account', 'account-security': 'Workspace & account', 'media-library-uploads': 'Making videos',
};
export const helpTopic = (id: string) => TOPIC[id] ?? 'More';

/** The articles this person can act on (admin-only ones hidden from editors), best matches first when searching. */
export function helpLibrary(isAdmin: boolean, q?: string) {
  const pool = q?.trim() ? searchHelp(q, HELP_ARTICLES.length) : HELP_ARTICLES;
  return pool
    .filter((a) => isAdmin || a.minRole !== 'admin')
    .map((a) => ({ id: a.id, title: a.title, body: a.body, href: a.href, topic: helpTopic(a.id), adminOnly: a.minRole === 'admin' }));
}

export { HELP_ARTICLES };
