// Email templates (docs/25): the registry of every email CreatorFlow sends, the block content model, and a pure
// renderer (blocks -> email-safe HTML + plain text). Shared so the Admin editor previews exactly what is sent.
import { z } from 'zod';

// ───────────────────────── content model ─────────────────────────
const str = (max: number) => z.string().max(max);
const cond = z.string().max(60).optional(); // render the block only when this variable is non-empty

export const EmailBlock = z.discriminatedUnion('type', [
  z.object({ type: z.literal('heading'), text: str(300), if: cond }),
  z.object({ type: z.literal('paragraph'), text: str(4000), if: cond }),
  z.object({ type: z.literal('button'), label: str(80), url: str(500), if: cond }),
  z.object({ type: z.literal('callout'), tone: z.enum(['info', 'warning', 'danger', 'success']), text: str(2000), if: cond }),
  z.object({ type: z.literal('keyValue'), rows: z.array(z.object({ label: str(120), value: str(300), if: cond })).max(20), if: cond }),
  z.object({ type: z.literal('steps'), items: z.array(str(300)).max(10), if: cond }),
  z.object({ type: z.literal('image'), src: str(500), alt: str(200), width: z.number().int().min(40).max(560).optional(), if: cond }),
  z.object({ type: z.literal('divider'), if: cond }),
  z.object({ type: z.literal('small'), text: str(1000), if: cond }),
]);
export type EmailBlock = z.infer<typeof EmailBlock>;
export type EmailBlockType = EmailBlock['type'];

export const EmailContent = z.object({
  subject: z.string().trim().min(1).max(250),
  preheader: z.string().max(250).default(''),
  blocks: z.array(EmailBlock).min(1).max(40),
}).strict();
export type EmailContent = z.infer<typeof EmailContent>;

export const EmailLayout = z.object({
  brandName: z.string().trim().min(1).max(80),
  logoUrl: z.string().max(500).default(''),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  backgroundColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  footerText: z.string().max(600),
  address: z.string().max(300).default(''),
  supportEmail: z.string().max(200).default(''),
}).strict();
export type EmailLayout = z.infer<typeof EmailLayout>;

export const DEFAULT_EMAIL_LAYOUT: EmailLayout = {
  brandName: 'CreatorFlow',
  logoUrl: '',
  accentColor: '#5B4BEA',
  backgroundColor: '#F4F4F6',
  footerText: 'You received this email because of your CreatorFlow account.',
  address: '',
  supportEmail: '',
};

// ───────────────────────── registry ─────────────────────────
export const EMAIL_CATEGORIES = ['Account', 'Team', 'Approvals', 'Lifecycle', 'Alerts'] as const;
export type EmailCategory = (typeof EMAIL_CATEGORIES)[number];

export interface EmailVarDef { name: string; description: string; required?: boolean; sample: string; secret?: boolean }
export interface EmailTemplateDef {
  key: string; name: string; category: EmailCategory; trigger: string;
  /** Account emails (sign-in links) can never be switched off. */
  canDisable: boolean;
  vars: EmailVarDef[];
  defaults: EmailContent;
}

const v = (name: string, description: string, sample: string, extra: Partial<EmailVarDef> = {}): EmailVarDef => ({ name, description, sample, ...extra });
const firstName = v('firstName', 'Recipient first name', 'Priya');
const workspace = v('workspaceName', 'Workspace name', 'Northwind Studio');
const appUrl = v('appUrl', 'Link to the CreatorFlow app', 'https://app.creatorflow.ai');
const LIFE_FOOT: EmailBlock = { type: 'small', text: 'You get these emails as an owner or admin of {{workspaceName}}.' };

export const EMAIL_TEMPLATES: EmailTemplateDef[] = [
  {
    key: 'auth.verify_email', name: 'Confirm email', category: 'Account', trigger: 'A new user signs up or asks for a new confirmation link', canDisable: false,
    vars: [firstName, v('link', 'One-time confirmation link (48 h)', 'https://app.creatorflow.ai/verify-email?token=…', { required: true, secret: true })],
    defaults: {
      subject: 'Confirm your CreatorFlow email', preheader: 'One click and you can start creating videos.',
      blocks: [
        { type: 'heading', text: 'Confirm your email' },
        { type: 'paragraph', text: 'Hi {{firstName}}, confirm your email address to start creating videos with CreatorFlow.' },
        { type: 'button', label: 'Confirm email', url: '{{link}}' },
        { type: 'small', text: 'The link works for 48 hours. If you did not sign up, you can ignore this email.' },
      ],
    },
  },
  {
    key: 'auth.reset_password', name: 'Reset password', category: 'Account', trigger: 'Forgot password, or an admin sends a reset link', canDisable: false,
    vars: [firstName, v('link', 'One-time reset link (1 h)', 'https://app.creatorflow.ai/reset-password?token=…', { required: true, secret: true })],
    defaults: {
      subject: 'Reset your CreatorFlow password', preheader: 'This link is valid for 1 hour.',
      blocks: [
        { type: 'heading', text: 'Reset your password' },
        { type: 'paragraph', text: 'Hi {{firstName}}, we got a request to reset your CreatorFlow password.' },
        { type: 'button', label: 'Choose a new password', url: '{{link}}' },
        { type: 'small', text: 'The link is valid for 1 hour. If you did not ask for this, ignore this email; your password stays the same.' },
      ],
    },
  },
  {
    key: 'auth.change_email', name: 'Confirm new email', category: 'Account', trigger: 'A user changes their sign-in email in Settings → Security', canDisable: false,
    vars: [firstName, v('newEmail', 'The new address', 'priya@northwind.studio'), v('link', 'One-time confirmation link (24 h)', 'https://app.creatorflow.ai/verify-email?token=…', { required: true, secret: true })],
    defaults: {
      subject: 'Confirm your new CreatorFlow email', preheader: 'Your sign-in email changes once you confirm.',
      blocks: [
        { type: 'heading', text: 'Confirm your new email' },
        { type: 'paragraph', text: 'Hi {{firstName}}, confirm that you want to sign in to CreatorFlow with {{newEmail}}.' },
        { type: 'button', label: 'Confirm new email', url: '{{link}}' },
        { type: 'small', text: 'The link works for 24 hours. Until you confirm, your old email keeps working. If you did not ask for this, ignore this email.' },
      ],
    },
  },
  {
    key: 'auth.email_changed', name: 'Email changed notice', category: 'Account', trigger: 'Sent to the old address after a sign-in email change is confirmed', canDisable: false,
    vars: [firstName, v('newEmail', 'The new address', 'priya@northwind.studio'), appUrl],
    defaults: {
      subject: 'Your CreatorFlow email was changed', preheader: 'You now sign in with a different address.',
      blocks: [
        { type: 'heading', text: 'Your sign-in email changed' },
        { type: 'paragraph', text: 'Hi {{firstName}}, your CreatorFlow account now signs in with {{newEmail}}. This address no longer works for sign-in.' },
        { type: 'small', text: 'If you did not make this change, reset your password from the sign-in page and contact support right away.' },
      ],
    },
  },
  {
    key: 'auth.password_changed', name: 'Password changed notice', category: 'Account', trigger: 'A user changes their password in Settings → Security', canDisable: false,
    vars: [firstName, appUrl],
    defaults: {
      subject: 'Your CreatorFlow password was changed', preheader: 'Other devices were signed out.',
      blocks: [
        { type: 'heading', text: 'Your password changed' },
        { type: 'paragraph', text: 'Hi {{firstName}}, the password for your CreatorFlow account was just changed. Every other device was signed out.' },
        { type: 'button', label: 'Open CreatorFlow', url: '{{appUrl}}' },
        { type: 'small', text: 'If you did not make this change, reset your password from the sign-in page and contact support right away.' },
      ],
    },
  },
  {
    key: 'support.reply', name: 'Support reply', category: 'Account', trigger: 'CreatorFlow support answers a request sent from Ask CreatorFlow', canDisable: false,
    vars: [firstName, v('ticket', 'Request number and subject', '#42 Render stuck at 80%'), v('reply', 'The reply (first 600 characters)', 'We restarted the render worker; try Retry render now.'), appUrl],
    defaults: {
      subject: 'CreatorFlow support replied: {{ticket}}', preheader: 'Open Ask CreatorFlow to read it and answer.',
      blocks: [
        { type: 'heading', text: 'Support replied' },
        { type: 'paragraph', text: 'Hi {{firstName}}, the CreatorFlow team answered your request {{ticket}}:' },
        { type: 'paragraph', text: '{{reply}}' },
        { type: 'button', label: 'Open CreatorFlow', url: '{{appUrl}}' },
        { type: 'small', text: 'Reply from Ask CreatorFlow → Your requests. Answering by email is not supported yet.' },
      ],
    },
  },
  {
    key: 'social.connect_request', name: 'Connect social accounts', category: 'Team', trigger: 'The team sends a client their connect link, or asks them to reconnect an account', canDisable: false,
    vars: [v('clientName', 'Client name', 'Brewline Coffee'), workspace, v('senderName', 'Who sent it', 'Arjun Mehta'),
      v('reason', 'Why they are asked', 'Connect your social accounts so we can publish the videos you approve.'),
      v('link', 'Connect link (7 days)', 'https://app.creatorflow.ai/connect/…', { required: true, secret: true }), v('expiresAt', 'When the link stops working', 'Wed, 31 Dec 2026')],
    defaults: {
      subject: '{{workspaceName}}: please connect your social accounts', preheader: 'A private link, no account needed.',
      blocks: [
        { type: 'heading', text: 'Connect your social accounts' },
        { type: 'paragraph', text: 'Hi {{clientName}}, {{senderName}} at {{workspaceName}} sent you this. {{reason}}' },
        { type: 'button', label: 'Connect accounts', url: '{{link}}' },
        { type: 'small', text: 'You sign in on each platform yourself; we never see your password. The link works until {{expiresAt}} and only for your accounts.' },
      ],
    },
  },
  {
    key: 'client.report', name: 'Client results report', category: 'Team', trigger: 'A report link with "email it monthly" is due (start of each month)', canDisable: true,
    vars: [v('clientName', 'Client name', 'Brewline Coffee'), workspace, v('period', 'The period covered', 'the last 30 days'),
      v('views', 'Views in the period', '48,210'), v('posts', 'Posts in the period', '12'),
      v('link', 'Report link', 'https://app.creatorflow.ai/report/…', { required: true, secret: true }), v('expiresAt', 'When the link stops working', 'Wed, 31 Dec 2027'),
      // docs/38 §3.9: the report's one-line summary of the month (empty when the summary section is off).
      v('summary', 'The month in one line', 'Views grew 38% on the 30 days before, and Instagram brought the most views.')],
    defaults: {
      subject: '{{workspaceName}}: your results for {{period}}', preheader: '{{views}} views across {{posts}} posts.',
      blocks: [
        { type: 'heading', text: 'Your results' },
        { type: 'paragraph', text: 'Hi {{clientName}}, here is how your videos did over {{period}}: {{views}} views across {{posts}} posts.' },
        { type: 'callout', tone: 'info', text: '{{summary}}', if: 'summary' },
        { type: 'button', label: 'Open the report', url: '{{link}}' },
        { type: 'small', text: 'A private link from {{workspaceName}}, no account needed. It works until {{expiresAt}}.' },
      ],
    },
  },
  {
    // docs/38 §3.8 Engagement inbox: a comment the team marked as a sales lead, forwarded to the client.
    key: 'client.lead', name: 'New lead from a comment', category: 'Team', trigger: 'The team sends a comment from the Inbox to the client as a lead', canDisable: true,
    vars: [v('clientName', 'Client name', 'Brewline Coffee'), workspace, v('senderName', 'Who sent it', 'Arjun Mehta'),
      v('platform', 'Where it was posted', 'Instagram'), v('authorName', 'Who wrote the comment', 'R. K.'), v('authorHandle', 'Their handle (optional)', '@rk_eats'),
      v('comment', 'The comment', 'Do you do this setup for restaurants too? We have 3 outlets in Pune.'),
      v('videoTitle', 'The video it is on', '3 AI tools for cafés'), v('reason', 'Why it looks like a lead', 'Asks about a service and names a business size.'),
      v('link', 'Link to the comment or post (optional)', 'https://www.instagram.com/p/…')],
    defaults: {
      subject: 'New lead on {{platform}}: {{authorName}}', preheader: '{{comment}}',
      blocks: [
        { type: 'heading', text: 'A possible customer commented' },
        { type: 'paragraph', text: 'Hi {{clientName}}, {{senderName}} at {{workspaceName}} spotted this comment on your video **{{videoTitle}}** and thinks it is worth a reply from you.' },
        { type: 'callout', tone: 'info', text: '“{{comment}}”' },
        { type: 'keyValue', rows: [
          { label: 'From', value: '{{authorName}}' }, { label: 'Handle', value: '{{authorHandle}}', if: 'authorHandle' },
          { label: 'Platform', value: '{{platform}}' }, { label: 'Why it looks like a lead', value: '{{reason}}', if: 'reason' },
        ] },
        { type: 'button', label: 'Open the comment', url: '{{link}}', if: 'link' },
        { type: 'small', text: 'Reply to them directly on {{platform}}. Sent by {{workspaceName}} from the CreatorFlow inbox.' },
      ],
    },
  },
  {
    key: 'team.invite', name: 'Team invite', category: 'Team', trigger: 'A workspace owner or admin invites a member', canDisable: false,
    vars: [workspace, v('inviterName', 'Who sent the invite', 'Arjun Mehta'), v('role', 'Role in the workspace', 'editor'),
      v('link', 'Invite link (72 h)', 'https://app.creatorflow.ai/invite/…', { required: true, secret: true })],
    defaults: {
      subject: "You're invited to {{workspaceName}} on CreatorFlow", preheader: '{{inviterName}} invited you to join as {{role}}.',
      blocks: [
        { type: 'heading', text: 'Join {{workspaceName}}' },
        { type: 'paragraph', text: '**{{inviterName}}** invited you to join **{{workspaceName}}** on CreatorFlow as **{{role}}**.' },
        { type: 'button', label: 'Accept invite', url: '{{link}}' },
        { type: 'small', text: 'The invite is valid for 72 hours.' },
      ],
    },
  },
  {
    key: 'approval.review_link', name: 'Video ready for review', category: 'Approvals', trigger: 'The team sends a video version to the client', canDisable: false,
    vars: [workspace, v('videoTitle', 'Video title', 'Spring launch teaser'), v('version', 'Version number', '2'), v('message', "Team's note (optional)", 'Here is the updated cut with the new intro.'),
      v('dueDate', 'Review due date (optional)', 'Fri, 04 Dec 2026'), v('link', 'Review link (no login)', 'https://app.creatorflow.ai/review/…', { required: true })],
    defaults: {
      subject: '{{workspaceName}} sent "{{videoTitle}}" (v{{version}}) for your review', preheader: 'Watch, comment and approve. No login needed.',
      blocks: [
        { type: 'heading', text: '"{{videoTitle}}" is ready for your review' },
        { type: 'paragraph', text: '**{{workspaceName}}** shared version {{version}} with you.' },
        { type: 'callout', tone: 'info', text: '{{message}}', if: 'message' },
        { type: 'keyValue', rows: [{ label: 'Version', value: 'v{{version}}' }, { label: 'Please review by', value: '{{dueDate}}', if: 'dueDate' }] },
        { type: 'button', label: 'Watch and review', url: '{{link}}' },
        { type: 'small', text: 'This link only works for this version. Please do not forward it.' },
      ],
    },
  },
  {
    key: 'approval.reminder', name: 'Review reminder', category: 'Approvals', trigger: 'A review is due within 24 h or overdue (once a day)', canDisable: true,
    vars: [workspace, v('videoTitle', 'Video title', 'Spring launch teaser'), v('version', 'Version number', '2'), v('message', "Team's note (optional)", ''),
      v('dueDate', 'Review due date', 'Fri, 04 Dec 2026'), v('link', 'Review link (no login)', 'https://app.creatorflow.ai/review/…', { required: true })],
    defaults: {
      subject: 'Reminder: {{workspaceName}} sent "{{videoTitle}}" (v{{version}}) for your review', preheader: 'Your review is due {{dueDate}}.',
      blocks: [
        { type: 'heading', text: 'A friendly reminder' },
        { type: 'paragraph', text: '"{{videoTitle}}" (v{{version}}) from **{{workspaceName}}** is still waiting for your review.' },
        { type: 'callout', tone: 'warning', text: 'Please review by {{dueDate}}.', if: 'dueDate' },
        { type: 'callout', tone: 'info', text: '{{message}}', if: 'message' },
        { type: 'button', label: 'Review now', url: '{{link}}' },
        { type: 'small', text: 'This link only works for this version. Please do not forward it.' },
      ],
    },
  },
  {
    key: 'approval.review_batch', name: 'Project videos to review', category: 'Approvals', trigger: 'The team sends a project review link with several videos', canDisable: false,
    vars: [workspace, v('projectTitle', 'Project title', 'Spring campaign'), v('pending', 'Videos waiting for review', '4'), v('late', 'Late videos (optional)', '1'),
      v('message', "Team's note (optional)", ''), v('expiresAt', 'Link expiry', 'Sat, 12 Dec 2026'), v('link', 'Review link (no login)', 'https://app.creatorflow.ai/review/batch/…', { required: true })],
    defaults: {
      subject: '{{workspaceName}}: {{pending|plural:video}} of "{{projectTitle}}" to review{{#late}}, {{late}} late{{/late}}', preheader: 'Watch, approve or request changes. No login needed.',
      blocks: [
        { type: 'heading', text: 'Videos ready for your review' },
        { type: 'paragraph', text: '**{{workspaceName}}** has videos from **{{projectTitle}}** waiting for you.' },
        { type: 'callout', tone: 'info', text: '{{message}}', if: 'message' },
        { type: 'keyValue', rows: [{ label: 'Waiting for review', value: '{{pending}}' }, { label: 'Late', value: '{{late}}', if: 'late' }, { label: 'Link works until', value: '{{expiresAt}}' }] },
        { type: 'button', label: 'Open the review page', url: '{{link}}' },
        { type: 'small', text: 'Please do not forward this link.' },
      ],
    },
  },
  {
    key: 'approval.digest', name: 'Pending review digest', category: 'Approvals', trigger: 'Scheduled digest of videos still waiting for the client', canDisable: true,
    vars: [workspace, v('projectTitle', 'Project title', 'Spring campaign'), v('pending', 'Videos waiting for review', '4'), v('late', 'Late videos (optional)', ''),
      v('message', 'Note (optional)', ''), v('expiresAt', 'Link expiry', 'Sat, 12 Dec 2026'), v('link', 'Review link (no login)', 'https://app.creatorflow.ai/review/batch/…', { required: true })],
    defaults: {
      subject: '{{workspaceName}}: {{pending|plural:video}} of "{{projectTitle}}" to review{{#late}}, {{late}} late{{/late}}', preheader: 'A quick summary of what is waiting for you.',
      blocks: [
        { type: 'heading', text: 'Still waiting for your review' },
        { type: 'paragraph', text: '{{pending|plural:video}} from **{{projectTitle}}** waiting for your decision.' },
        { type: 'callout', tone: 'warning', text: '{{late}} of them are late.', if: 'late' },
        { type: 'button', label: 'Review now', url: '{{link}}' },
        { type: 'small', text: 'The link works until {{expiresAt}}. Please do not forward it.' },
      ],
    },
  },
  {
    key: 'lifecycle.welcome', name: 'Welcome', category: 'Lifecycle', trigger: 'A new workspace is created', canDisable: true,
    vars: [firstName, workspace, v('trialDays', 'Trial length in days', '14'), appUrl],
    defaults: {
      subject: 'Welcome to CreatorFlow: {{workspaceName}} is ready', preheader: 'Your {{trialDays}}-day Agency trial has started.',
      blocks: [
        { type: 'heading', text: 'Welcome, {{firstName}}!' },
        { type: 'paragraph', text: 'Your workspace **{{workspaceName}}** is ready, with a {{trialDays}}-day trial of the Agency plan.' },
        { type: 'paragraph', text: 'The quickest way to your first video:' },
        { type: 'steps', items: ['Add a client and its brand kit', 'Connect a social account', 'Start an automation: research, script, voice, visuals and edit run on their own', 'Send the finished video to your client for approval, then publish'] },
        { type: 'button', label: 'Open your dashboard', url: '{{appUrl}}/' },
        LIFE_FOOT,
      ],
    },
  },
  {
    key: 'lifecycle.first_run_nudge', name: 'First video nudge', category: 'Lifecycle', trigger: 'A workspace has no run some days after sign-up', canDisable: true,
    vars: [firstName, workspace, appUrl],
    defaults: {
      subject: 'Your first video is one click away', preheader: 'Pick a project and press "New automation".',
      blocks: [
        { type: 'heading', text: 'Your first video is one click away' },
        { type: 'paragraph', text: 'Hi {{firstName}}, "{{workspaceName}}" has no videos yet. Pick a project and press **New automation**: CreatorFlow researches, writes, voices, renders and checks it, and you approve before anything is published.' },
        { type: 'button', label: 'Start your first video', url: '{{appUrl}}/projects' },
        LIFE_FOOT,
      ],
    },
  },
  {
    key: 'lifecycle.trial_ending', name: 'Trial ending', category: 'Lifecycle', trigger: 'A few days before the trial ends', canDisable: true,
    vars: [firstName, workspace, v('planName', 'Plan name', 'Agency'), v('daysLeft', 'Days left', '3'), v('endDate', 'Trial end date', 'Dec 1, 2026'), appUrl],
    defaults: {
      subject: 'Your {{planName}} trial ends in {{daysLeft|plural:day}}', preheader: 'Add a card to keep everything running.',
      blocks: [
        { type: 'heading', text: 'Your trial ends on {{endDate}}' },
        { type: 'paragraph', text: 'Hi {{firstName}}, the {{planName}} trial for "{{workspaceName}}" ends on **{{endDate}}**. Add a card to keep everything running; your videos, clients and settings stay as they are either way.' },
        { type: 'button', label: 'Choose a plan', url: '{{appUrl}}/billing' },
        LIFE_FOOT,
      ],
    },
  },
  {
    key: 'lifecycle.payment_reminder', name: 'Payment reminder', category: 'Lifecycle', trigger: 'An invoice is unpaid (day 0 and follow-ups)', canDisable: true,
    vars: [firstName, workspace, v('headline', 'Short headline (changes by situation)', 'Payment failed for your CreatorFlow plan'),
      v('reason', 'Why payment is needed', 'We could not charge the card for "Northwind Studio" (declined). Invoice INV-0042 for $149.00 is unpaid'),
      v('daysLeft', 'Days before new videos pause', '5'), v('actionLabel', 'Button label', 'Update the card'), appUrl],
    defaults: {
      subject: '{{headline}}', preheader: '{{daysLeft|plural:day}} before new videos pause.',
      blocks: [
        { type: 'heading', text: '{{headline}}' },
        { type: 'paragraph', text: 'Hi {{firstName}}, {{reason}}.' },
        { type: 'callout', tone: 'warning', text: 'Everything keeps working for now. In {{daysLeft|plural:day}} new videos pause until it is paid; nothing already running is affected.' },
        { type: 'button', label: '{{actionLabel}}', url: '{{appUrl}}/billing' },
        LIFE_FOOT,
      ],
    },
  },
  {
    key: 'lifecycle.weekly_digest', name: 'Weekly digest', category: 'Lifecycle', trigger: 'Every week for workspaces that keep it switched on', canDisable: true,
    vars: [firstName, workspace, v('period', 'Week covered', 'Nov 21, 2026 – Nov 28, 2026'), v('videos', 'Videos finished', '6'), v('runsCompleted', 'Runs completed', '9'),
      v('runsFailed', 'Runs failed (optional)', '1'), v('published', 'Posts published', '5'), v('views', 'New views', '12,480'), v('aiSpend', 'AI spend', '$18.40'),
      v('planUsage', 'Plan usage', 'Agency, 14 of 60 videos used'), v('awaitingApproval', 'Videos waiting for approval (optional)', '2'), appUrl],
    defaults: {
      subject: 'Your week in CreatorFlow: {{videos|plural:video}}, {{published|plural:post}}', preheader: 'Here is how {{workspaceName}} did this week.',
      blocks: [
        { type: 'heading', text: 'Your week in {{workspaceName}}' },
        { type: 'paragraph', text: 'Hi {{firstName}}, here is the week for "{{workspaceName}}" ({{period}}).' },
        { type: 'keyValue', rows: [
          { label: 'Videos finished', value: '{{videos}}' }, { label: 'Runs completed', value: '{{runsCompleted}}' }, { label: 'Runs failed', value: '{{runsFailed}}', if: 'runsFailed' },
          { label: 'Posts published', value: '{{published}}' }, { label: 'New views', value: '{{views}}' }, { label: 'AI spend', value: '{{aiSpend}}' }, { label: 'Plan', value: '{{planUsage}}' },
        ] },
        { type: 'callout', tone: 'info', text: '{{awaitingApproval|plural:video}} waiting for client approval: [open approvals]({{appUrl}}/approvals)', if: 'awaitingApproval' },
        { type: 'button', label: 'Open your dashboard', url: '{{appUrl}}/' },
        { type: 'small', text: 'Turn this email off: [notification settings]({{appUrl}}/settings#notifications)' },
      ],
    },
  },
  {
    key: 'alert', name: 'Ops alert', category: 'Alerts', trigger: 'An alert is raised (also sent to Telegram as text)', canDisable: false,
    vars: [v('severity', 'Severity', 'high'), v('title', 'Alert title', 'Render queue is backing up'), v('message', 'What happened', '14 renders have waited more than 10 minutes.'),
      v('runbook', 'Runbook step', 'Check the worker health on Ops and scale the render worker.'), v('link', 'Link to the alert (optional)', 'https://app.creatorflow.ai/ops'),
      v('firstSeen', 'First seen', '2026-11-28 09:14 UTC'), v('count', 'Times seen (optional)', '3')],
    defaults: {
      subject: '[CreatorFlow · {{severity}}] {{title}}', preheader: '{{message}}',
      blocks: [
        { type: 'callout', tone: 'danger', text: '**{{severity}}** alert: {{title}}' },
        { type: 'paragraph', text: '{{message}}' },
        { type: 'keyValue', rows: [{ label: 'Runbook', value: '{{runbook}}' }, { label: 'First seen', value: '{{firstSeen}}' }, { label: 'Times seen', value: '{{count}}', if: 'count' }] },
        { type: 'button', label: 'Open in CreatorFlow', url: '{{link}}', if: 'link' },
      ],
    },
  },
  {
    key: 'template.test', name: 'Template test (internal)', category: 'Alerts', trigger: 'Internal', canDisable: false, vars: [],
    defaults: { subject: 'Test', preheader: '', blocks: [{ type: 'paragraph', text: 'Test' }] },
  },
];
export const EMAIL_TEMPLATE_KEYS = EMAIL_TEMPLATES.filter((t) => t.key !== 'template.test').map((t) => t.key);
export const emailTemplateDef = (key: string) => EMAIL_TEMPLATES.find((t) => t.key === key);
export const sampleVars = (def: EmailTemplateDef) => Object.fromEntries(def.vars.map((x) => [x.name, x.sample]));

// ───────────────────────── validation ─────────────────────────
/** Problems that block publishing: unknown variables, and required variables (sign-in links) that are not used. */
export function validateEmailContent(def: EmailTemplateDef, c: EmailContent): string[] {
  const known = new Set(def.vars.map((x) => x.name));
  const text = JSON.stringify(c);
  const used = new Set([...text.matchAll(/\{\{\s*[#/]?\s*([a-zA-Z0-9_]+)\s*(?:\|[^}]*)?\}\}/g)].map((m) => m[1]!));
  for (const b of c.blocks) if (b.if) used.add(b.if);
  const errs: string[] = [];
  for (const u of used) if (!known.has(u)) errs.push(`Unknown variable {{${u}}}.`);
  for (const r of def.vars.filter((x) => x.required)) {
    const inButton = c.blocks.some((b) => b.type === 'button' && !b.if && b.url.includes(`{{${r.name}}}`));
    if (!inButton) errs.push(`{{${r.name}}} must be used in an always-visible button, otherwise the recipient cannot act on this email.`);
  }
  return errs;
}

// ───────────────────────── renderer ─────────────────────────
export type EmailVars = Record<string, string | number | null | undefined>;
export interface RenderedEmail { subject: string; preheader: string; html: string; text: string }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const val = (vars: EmailVars, k: string) => { const x = vars[k]; return x === null || x === undefined ? '' : String(x); };
const present = (vars: EmailVars, k?: string) => !k || val(vars, k).trim() !== '';
/**
 * Template language: {{name}}, {{count|plural:video}} -> "1 video" / "3 videos", and {{#name}}…{{/name}} (kept only when
 * name is non-empty). Values are substituted before escaping, so they can never inject markup.
 */
const fill = (s: string, vars: EmailVars) => s
  .replace(/\{\{#\s*([a-zA-Z0-9_]+)\s*\}\}([\s\S]*?)\{\{\/\s*\1\s*\}\}/g, (_, k: string, inner: string) => (present(vars, k) ? inner : ''))
  .replace(/\{\{\s*([a-zA-Z0-9_]+)\s*(?:\|\s*plural:([a-zA-Z-]+)\s*)?\}\}/g, (_, k: string, word?: string) => {
    const x = val(vars, k);
    return word ? `${x} ${Number(x.replace(/,/g, '')) === 1 ? word : `${word}s`}` : x;
  });
/** Variables substituted, then escaped, then **bold** / *italic* / [text](url) and line breaks. */
function inline(s: string, vars: EmailVars, accent: string) {
  return esc(fill(s, vars))
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+?)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, `<a href="$2" style="color:${accent};text-decoration:underline">$1</a>`)
    .replace(/\n/g, '<br>');
}
const plain = (s: string, vars: EmailVars) => fill(s, vars).replace(/\*\*(.+?)\*\*/g, '$1').replace(/(^|[^*])\*([^*]+?)\*/g, '$1$2').replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 ($2)');
const safeUrl = (u: string) => (/^(https?:\/\/|mailto:)/i.test(u.trim()) ? u.trim() : '#');

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const TONES = { info: ['#EEF2FF', '#3B4BC8'], warning: ['#FFF7E6', '#9A5B00'], danger: ['#FDECEC', '#B42318'], success: ['#E8F7EE', '#18794E'] } as const;

export interface BuiltEmail { subject: string; preheader: string; mjml: string; text: string }
/** Compiles MJML to HTML: `mjml` on the server, `mjml-browser` in the Admin preview. */
export type MjmlCompiler = (mjml: string) => string | Promise<string>;

/** Template + values + layout -> MJML markup and the plain-text part (synchronous, no MJML dependency here). */
export function buildEmail(content: EmailContent, vars: EmailVars, layout: EmailLayout = DEFAULT_EMAIL_LAYOUT): BuiltEmail {
  const a = layout.accentColor;
  const blocks = content.blocks.filter((b) => present(vars, b.if));
  const out: string[] = [];
  const text: string[] = [];
  for (const b of blocks) {
    switch (b.type) {
      case 'heading':
        out.push(`<mj-text font-size="22px" line-height="30px" font-weight="700" color="#111118" padding-bottom="16px">${inline(b.text, vars, a)}</mj-text>`);
        text.push(plain(b.text, vars).toUpperCase(), ''); break;
      case 'paragraph':
        out.push(`<mj-text>${inline(b.text, vars, a)}</mj-text>`);
        text.push(plain(b.text, vars), ''); break;
      case 'small':
        out.push(`<mj-text font-size="13px" line-height="20px" color="#6B6B76">${inline(b.text, vars, a)}</mj-text>`);
        text.push(plain(b.text, vars), ''); break;
      case 'button': {
        const url = safeUrl(fill(b.url, vars));
        out.push(`<mj-button href="${esc(url)}" background-color="${a}" align="left" padding-top="8px" padding-bottom="24px">${esc(fill(b.label, vars))}</mj-button>`);
        text.push(`${fill(b.label, vars)}: ${url}`, ''); break;
      }
      case 'callout': {
        const [bg, fg] = TONES[b.tone];
        out.push(`<mj-text><div style="background:${bg};border-left:4px solid ${fg};border-radius:6px;padding:14px 16px;font-size:14px;line-height:22px;color:${fg}">${inline(b.text, vars, a)}</div></mj-text>`);
        text.push(`> ${plain(b.text, vars)}`, ''); break;
      }
      case 'keyValue': {
        const rows = b.rows.filter((r) => present(vars, r.if));
        if (!rows.length) break;
        out.push(`<mj-table font-size="14px" padding-bottom="20px" css-class="cf-kv" border="1px solid #E6E6EB" cellpadding="0">`
          + rows.map((r, i) => `<tr><td style="padding:10px 14px;color:#6B6B76;${i ? 'border-top:1px solid #E6E6EB;' : ''}">${inline(r.label, vars, a)}</td><td align="right" style="padding:10px 14px;font-weight:600;color:#111118;${i ? 'border-top:1px solid #E6E6EB;' : ''}">${inline(r.value, vars, a)}</td></tr>`).join('')
          + '</mj-table>');
        text.push(...rows.map((r) => `• ${plain(r.label, vars)}: ${plain(r.value, vars)}`), ''); break;
      }
      case 'steps':
        out.push(`<mj-table padding-bottom="20px" width="auto">`
          + b.items.map((it, i) => `<tr><td valign="top" style="padding:0 12px 10px 0"><div style="width:24px;height:24px;border-radius:12px;background:${a};color:#ffffff;font-size:12px;font-weight:700;line-height:24px;text-align:center">${i + 1}</div></td><td style="padding:2px 0 10px;font-size:15px;line-height:22px;color:#33333D">${inline(it, vars, a)}</td></tr>`).join('')
          + '</mj-table>');
        text.push(...b.items.map((it, i) => `${i + 1}. ${plain(it, vars)}`), ''); break;
      case 'image':
        out.push(`<mj-image src="${esc(safeUrl(fill(b.src, vars)))}" alt="${esc(fill(b.alt, vars))}" width="${b.width ?? 520}px" align="left" border-radius="8px" padding-bottom="20px" />`); break;
      case 'divider':
        out.push('<mj-divider border-width="1px" border-color="#E6E6EB" padding="24px 0" />'); text.push('—', ''); break;
    }
  }
  const subject = fill(content.subject, vars).replace(/\s+/g, ' ').trim();
  const preheader = fill(content.preheader ?? '', vars).trim();
  const brand = layout.logoUrl
    ? `<mj-image src="${esc(safeUrl(layout.logoUrl))}" alt="${esc(layout.brandName)}" height="32px" width="160px" align="left" padding="0 4px 18px" />`
    : `<mj-text padding="0 4px 18px" font-size="18px" font-weight="700" color="#111118"><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${a};margin-right:8px"></span>${esc(layout.brandName)}</mj-text>`;
  const footer = [layout.footerText, layout.address, layout.supportEmail ? `Questions? ${layout.supportEmail}` : ''].filter(Boolean);
  const mjml = `<mjml lang="en">
<mj-head>
<mj-title>${esc(subject)}</mj-title>
${preheader ? `<mj-preview>${esc(preheader)}</mj-preview>` : ''}
<mj-attributes>
<mj-all font-family="${FONT}" />
<mj-text font-size="15px" line-height="24px" color="#33333D" padding="0 0 16px" />
<mj-button font-size="15px" font-weight="600" color="#ffffff" border-radius="8px" inner-padding="13px 26px" padding="0" />
<mj-table padding="0" />
<mj-image padding="0" />
</mj-attributes>
<mj-style>a { color: ${a}; } .cf-kv table { border-collapse: separate !important; border-radius: 8px; }</mj-style>
</mj-head>
<mj-body background-color="${layout.backgroundColor}" width="600px">
<mj-section padding="32px 16px 0"><mj-column>${brand}</mj-column></mj-section>
<mj-wrapper padding="0 16px"><mj-section background-color="#ffffff" border="1px solid #E6E6EB" border-radius="14px" padding="36px 40px 20px"><mj-column>
${out.join('\n')}
</mj-column></mj-section></mj-wrapper>
<mj-section padding="20px 24px 32px"><mj-column><mj-text align="center" font-size="12px" line-height="18px" color="#8A8A94" padding="0">${footer.map((f) => esc(f)).join('<br>')}<br>© ${new Date().getUTCFullYear()} ${esc(layout.brandName)}</mj-text></mj-column></mj-section>
</mj-body>
</mjml>`;
  const txt = [...text, '—', layout.brandName, ...footer].join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { subject, preheader, mjml, text: txt };
}

/** Build + compile. The compiler is injected so this package stays dependency-free and runs in Node and the browser. */
export async function renderEmail(content: EmailContent, vars: EmailVars, layout: EmailLayout, compile: MjmlCompiler): Promise<RenderedEmail> {
  const b = buildEmail(content, vars, layout);
  return { subject: b.subject, preheader: b.preheader, text: b.text, html: await compile(b.mjml) };
}

// ───────────────────────── admin API views / bodies ─────────────────────────
export type EmailTemplateStatus = 'default' | 'custom';
export interface EmailTemplateRow {
  key: string; name: string; category: EmailCategory; trigger: string; canDisable: boolean;
  enabled: boolean; status: EmailTemplateStatus; version: number | null; hasDraft: boolean;
  updatedAt: string | null; updatedBy: string | null; sent30d: number; failed30d: number;
}
export interface EmailTemplateVersionView { version: number; subject: string; note: string | null; createdAt: string; createdBy: string | null }
export interface EmailTemplateDetail extends EmailTemplateRow {
  vars: EmailVarDef[]; defaults: EmailContent; published: EmailContent | null; draft: EmailContent | null; versions: EmailTemplateVersionView[];
}
export const SaveEmailDraftBody = EmailContent;
export const PublishEmailTemplateBody = z.object({ note: z.string().trim().max(300).optional() }).strict();
export const PreviewEmailBody = z.object({ content: EmailContent, vars: z.record(z.string().max(2000)).optional(), layout: EmailLayout.optional() }).strict();
export const TestEmailBody = z.object({ content: EmailContent, vars: z.record(z.string().max(2000)).optional() }).strict();
export const EmailEnabledBody = z.object({ enabled: z.boolean() }).strict();
