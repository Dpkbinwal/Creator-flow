'use client';
// Settings → Notifications (Phase 9, admins: docs/15 §5). Where alerts go besides the in-app bell: email (recipients;
// empty = every workspace admin) and Telegram (chat id), the minimum severity sent to those channels, and alert kinds
// to mute. Shows whether each channel really sends (SMTP / bot) or is simulated, and sends a test alert.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ALERT_KINDS, ALERT_RULES, ALERT_SEVERITIES, ApiError, DEFAULT_NOTIFICATION_SETTINGS, type AlertKind, type NotificationSettings, type OpsAlertView } from '../lib/api';
import { SEVERITY_LABEL, useNotificationSettings, useSaveNotificationSettings, useTestAlert } from '../lib/ops';
import { Icon } from './icons';
import { ChannelModeBadge, channelNote, SeverityChip, TestAlertResult } from './ops';
import { cx } from './publishing';
import { Button, Card, ErrorBanner, Field, Input, Select, Spinner } from './ui';
import { Dialog } from './dialog';
import { useQuery } from '@tanstack/react-query';
import { api, type DigestView } from '../lib/api';

/** What this week's digest email would say (GET /lifecycle/digest-preview). */
function DigestPreview({ open, onClose }: { open: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: ['digest-preview'], queryFn: async () => (await api<DigestView>('/lifecycle/digest-preview')).data, enabled: open });
  return (
    <Dialog open={open} onClose={onClose} title="Weekly digest preview" wide footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      {q.isLoading && <Spinner />}
      {q.error && <ErrorBanner error={q.error} />}
      {q.data && (
        <div data-testid="digest-preview">
          <p className="text-xs text-fg-3">Subject</p>
          <p className="font-medium">{q.data.subject}</p>
          <pre tabIndex={0} className="mt-3 max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-ctl border border-line bg-surface-2 p-3 font-sans text-sm">{q.data.body}</pre>
        </div>
      )}
    </Dialog>
  );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_RECIPIENTS = 10;

function Check({ checked, onChange, children, hint }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]" />
      <span className="min-w-0">
        <span className="block text-base">{children}</span>
        {hint && <span className="block text-sm text-fg-3">{hint}</span>}
      </span>
    </label>
  );
}

export function NotificationSettingsCard() {
  const q = useNotificationSettings();
  const save = useSaveNotificationSettings();
  const test = useTestAlert();
  const [tested, setTested] = useState<OpsAlertView | null>(null);
  const [f, setF] = useState<NotificationSettings>(DEFAULT_NOTIFICATION_SETTINGS);
  const [draft, setDraft] = useState('');
  const [draftError, setDraftError] = useState<string | undefined>();
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState(false);

  useEffect(() => { if (q.data && !dirty) setF(q.data.settings); }, [q.data, dirty]);
  // /settings#notifications (linked from Ops): scroll here once the form has rendered.
  const loaded = !!q.data;
  useEffect(() => { if (loaded && window.location.hash === '#notifications') document.getElementById('notifications')?.scrollIntoView({ block: 'start' }); }, [loaded]);
  const edit = (next: NotificationSettings) => { setF(next); setDirty(true); setSaved(false); };

  const addRecipient = () => {
    const v = draft.trim().toLowerCase();
    if (!v) return;
    if (!EMAIL.test(v)) { setDraftError('Enter a valid email address.'); return; }
    if (f.email.recipients.includes(v)) { setDraftError('Already in the list.'); return; }
    if (f.email.recipients.length >= MAX_RECIPIENTS) { setDraftError(`Up to ${MAX_RECIPIENTS} recipients.`); return; }
    edit({ ...f, email: { ...f.email, recipients: [...f.email.recipients, v] } });
    setDraft('');
    setDraftError(undefined);
  };
  const toggleMuted = (k: AlertKind, on: boolean) => edit({ ...f, muted: on ? [...f.muted, k] : f.muted.filter((x) => x !== k) });

  const onSave = () => {
    const chatId = f.telegram.chatId?.trim() || null;
    save.mutate({ ...f, telegram: { ...f.telegram, chatId } }, { onSuccess: (v) => { setF(v.settings); setDirty(false); setSaved(true); } });
  };
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const modes = q.data?.channels;

  return (
    <Card className="p-5" data-testid="notification-settings">
      {/* The settings page's "Notifications" section (id="notifications") wraps this card and carries the heading. */}
      <div>
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm text-fg-2">Where alerts go besides the bell. Every alert always shows in the app; <Link href="/alerts" className="text-accent underline underline-offset-2">Alerts</Link> lists them.</p>
          </div>
          {modes && (
            <div className="flex flex-wrap gap-x-4 gap-y-1.5" data-testid="notification-channel-modes">
              <ChannelModeBadge channel="email" mode={modes.email} />
              <ChannelModeBadge channel="telegram" mode={modes.telegram} />
            </div>
          )}
        </div>

        {q.isLoading ? <Spinner /> : q.error && !q.data ? <ErrorBanner error={q.error} /> : (
          <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); onSave(); }}>
            {/* email */}
            <fieldset className="space-y-3">
              <legend className="mb-2 text-sm font-medium text-fg-2">Email</legend>
              <Check checked={f.email.enabled} onChange={(v) => edit({ ...f, email: { ...f.email, enabled: v } })}>Send alerts by email</Check>
              {modes?.email === 'simulated' && f.email.enabled && (
                <p className="flex gap-2 rounded-ctl border border-info/30 bg-info-soft px-3 py-2 text-sm text-fg-2"><Icon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-info" />Email delivery isn&apos;t switched on yet: {channelNote('simulated').replace('Not configured yet: m', 'm')}</p>
              )}
              <div className="space-y-2">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-[220px] flex-1">
                    <Field label="Email recipients" error={draftError ?? fe['email.recipients']} hint="Empty = every admin of this workspace.">
                      <Input
                        type="email"
                        value={draft}
                        disabled={!f.email.enabled}
                        onChange={(e) => { setDraft(e.target.value); setDraftError(undefined); }}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addRecipient(); } }}
                        placeholder="ops@example.com"
                        autoComplete="off"
                      />
                    </Field>
                  </div>
                  <Button type="button" variant="secondary" onClick={addRecipient} disabled={!f.email.enabled || !draft.trim()} className="mt-6">Add recipient</Button>
                </div>
                <ul className="flex flex-wrap gap-1.5" aria-label="Recipients" data-testid="recipients">
                  {f.email.recipients.length === 0 ? (
                    <li className="text-sm text-fg-3">All workspace admins</li>
                  ) : f.email.recipients.map((r) => (
                    <li key={r} data-recipient={r} className="inline-flex max-w-full items-center gap-1 rounded-full border border-line-2 bg-surface-2 py-0.5 pl-2.5 pr-0.5 text-sm">
                      <span className="min-w-0 truncate">{r}</span>
                      <button type="button" aria-label={`Remove ${r}`} disabled={!f.email.enabled} onClick={() => edit({ ...f, email: { ...f.email, recipients: f.email.recipients.filter((x) => x !== r) } })} className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-fg-3 hover:bg-surface-3 hover:text-fg">
                        <Icon name="x" className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </fieldset>

            {/* telegram */}
            <fieldset className="space-y-3">
              <legend className="mb-2 text-sm font-medium text-fg-2">Telegram</legend>
              <Check checked={f.telegram.enabled} onChange={(v) => edit({ ...f, telegram: { ...f.telegram, enabled: v } })}>Send alerts to Telegram</Check>
              {modes?.telegram === 'simulated' && f.telegram.enabled && (
                <p className="flex gap-2 rounded-ctl border border-info/30 bg-info-soft px-3 py-2 text-sm text-fg-2"><Icon name="info" className="mt-0.5 h-4 w-4 shrink-0 text-info" />No bot token is configured: {channelNote('simulated').replace('Not configured yet: m', 'm')}</p>
              )}
              <div className="max-w-sm">
                <Field label="Telegram chat ID" error={fe['telegram.chatId']} hint="The chat or group the bot posts to, e.g. -1001234567890.">
                  <Input value={f.telegram.chatId ?? ''} disabled={!f.telegram.enabled} maxLength={64} onChange={(e) => edit({ ...f, telegram: { ...f.telegram, chatId: e.target.value } })} spellCheck={false} />
                </Field>
              </div>
            </fieldset>

            {/* severity */}
            <div className="max-w-sm">
              <Field label="Minimum severity" hint="Lower-severity alerts stay in the app only.">
                <Select value={f.minSeverity} onChange={(e) => edit({ ...f, minSeverity: e.target.value as NotificationSettings['minSeverity'] })}>
                  {ALERT_SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_LABEL[s]}{s === 'info' ? ' (everything)' : ' and above'}</option>)}
                </Select>
              </Field>
            </div>

            {/* muted */}
            <fieldset>
              <legend className="text-sm font-medium text-fg-2">Muted alerts</legend>
              <p className="mb-2.5 mt-0.5 text-sm text-fg-3">Muted kinds are not sent by email or Telegram. They still show in the app.</p>
              <div className="grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-2.5 sm:grid-cols-2">
                {ALERT_KINDS.map((k) => (
                  <label key={k} data-kind={k} className="flex cursor-pointer items-center gap-2.5">
                    <input type="checkbox" checked={f.muted.includes(k)} onChange={(e) => toggleMuted(k, e.target.checked)} className="h-4 w-4 shrink-0 accent-[var(--accent)]" />
                    <span className="min-w-0 flex-1 truncate">{ALERT_RULES[k].label}</span>
                    <span aria-hidden><SeverityChip severity={ALERT_RULES[k].severity} /></span>
                  </label>
                ))}
              </div>
            </fieldset>

            {/* weekly digest (lifecycle emails) */}
            <fieldset data-testid="weekly-digest">
              <legend className="text-sm font-medium text-fg-2">Weekly digest</legend>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                <label className="flex cursor-pointer items-center gap-2.5">
                  <input type="checkbox" checked={f.weeklyDigest !== false} onChange={(e) => edit({ ...f, weeklyDigest: e.target.checked })} className="h-4 w-4 shrink-0 accent-[var(--accent)]" />
                  <span>Email owners and admins a summary every Monday</span>
                </label>
                <Button type="button" variant="ghost" className="h-8 px-2.5 text-sm" onClick={() => setPreview(true)}>Preview</Button>
              </div>
              <p className="mt-1 text-sm text-fg-3">Videos, runs, posts, views, AI spend and plan use for the last 7 days. Billing emails (trial ending, payment problems) are always sent.</p>
            </fieldset>
            <DigestPreview open={preview} onClose={() => setPreview(false)} />

            <div className="space-y-3">
              {!Object.keys(fe).length && <ErrorBanner error={save.error} />}
              {test.error && <ErrorBanner error={test.error} />}
              {tested && <TestAlertResult alert={tested} onDismiss={() => setTested(null)} />}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save notifications'}</Button>
                <Button type="button" variant="secondary" disabled={test.isPending || dirty} title={dirty ? 'Save first: the test uses the saved settings' : 'Sends a test alert through every enabled channel'} onClick={() => { setTested(null); test.mutate(undefined, { onSuccess: setTested }); }}>
                  <Icon name="bell" className="h-4 w-4" />{test.isPending ? 'Sending…' : 'Send test alert'}
                </Button>
                {saved && !dirty && <span role="status" className="text-sm text-ok">Saved.</span>}
                {dirty && <span className="text-sm text-fg-3">Unsaved changes</span>}
              </div>
            </div>
          </form>
        )}
      </div>
    </Card>
  );
}
