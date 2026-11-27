// Onboarding checklist + lifecycle emails (next phase after SaaS A–E). New customers get a guided first run, and owners
// get the emails a subscription product owes them: welcome, a nudge when nothing has been made yet, trial ending,
// payment reminders before the past-due block, and a weekly digest.

export const ONBOARDING_STEPS = ['verify_email', 'client', 'brand_kit', 'social_account', 'first_run', 'first_video', 'invite', 'plan'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export interface OnboardingStepView {
  key: OnboardingStep;
  title: string;
  body: string;
  /** Where to do it; null = handled elsewhere (e.g. the verification banner). */
  href: string | null;
  cta: string;
  done: boolean;
  /** Optional steps do not hold back "complete". */
  optional: boolean;
}
export interface OnboardingView {
  steps: OnboardingStepView[];
  done: number;
  total: number;
  /** Every required step done. */
  complete: boolean;
  dismissed: boolean;
}

export const LIFECYCLE_KINDS = ['welcome', 'first_run_nudge', 'trial_ending', 'payment_reminder', 'weekly_digest'] as const;
export type LifecycleKind = (typeof LIFECYCLE_KINDS)[number];
/** Days after a workspace is created without any run before the nudge. */
export const FIRST_RUN_NUDGE_DAYS = 3;
/** Days before the trial ends to warn (when no card is on file). */
export const TRIAL_ENDING_DAYS = 3;
/** Payment reminders on these days after the first unpaid invoice (the block starts on day PAST_DUE_GRACE_DAYS). */
export const PAYMENT_REMINDER_DAYS = [0, 3, 6] as const;

export interface DigestView {
  workspaceName: string;
  from: string;
  to: string;
  videos: number;
  runsCompleted: number;
  runsFailed: number;
  published: number;
  views: number;
  aiSpendUsd: number;
  awaitingApproval: number;
  plan: { name: string; videosUsed: number; videosLimit: number | null };
  subject: string;
  body: string;
}
