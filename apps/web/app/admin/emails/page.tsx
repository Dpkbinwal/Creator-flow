'use client';
// Admin Panel → Email templates (docs/25): every email CreatorFlow sends, grouped by category, plus the brand layout.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  DEFAULT_EMAIL_LAYOUT, EMAIL_CATEGORIES, emailTemplateDef, sampleVars,
  type EmailLayout, type EmailTemplateRow,
} from '@cf/shared';
import { EmailPreviewFrame } from '../../../components/email-preview';
import { Icon } from '../../../components/icons';
import { fmtAgo, Segmented } from '../../../components/list-kit';
import { Badge, Button, Card, ErrorBanner, Field, Input, PageHeader, Skeleton, Textarea } from '../../../components/ui';
import { useRenderedEmail } from '../../../lib/email-render';
import { fmtNum, usePlatform, usePlatformAction } from '../../../lib/platform';
import { useMe } from '../../../lib/session';

type Tab = 'templates' | 'layout';

function StatusBadge({ r }: { r: EmailTemplateRow }) {
  return (
    <span className="flex flex-wrap gap-1">
      {r.status === 'custom' ? <Badge tone="accent">Customised · v{r.version}</Badge> : <Badge>Default</Badge>}
      {r.hasDraft && <Badge tone="warn">Draft</Badge>}
      {!r.enabled && <Badge tone="bad">Off</Badge>}
    </span>
  );
}

function TemplatesTab({ superadmin }: { superadmin: boolean }) {
  const list = usePlatform<EmailTemplateRow[]>('/email-templates');
  const toggle = usePlatformAction<{ key: string; enabled: boolean }>('PATCH', (v) => `/platform/email-templates/${v.key}`, (v) => ({ enabled: v.enabled }));
  const [q, setQ] = useState('');
  const rows = (list.data ?? []).filter((r) => !q || `${r.name} ${r.key} ${r.trigger}`.toLowerCase().includes(q.toLowerCase()));
  if (list.isLoading) return <Card className="space-y-2 p-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}</Card>;
  return (
    <div className="space-y-5">
      <ErrorBanner error={list.error ?? toggle.error} />
      <div className="max-w-sm"><Input placeholder="Search templates…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search templates" /></div>
      {EMAIL_CATEGORIES.map((cat) => {
        const items = rows.filter((r) => r.category === cat);
        if (!items.length) return null;
        return (
          <section key={cat}>
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-fg-3">{cat}</h2>
            <Card className="overflow-hidden p-0">
              <div className="hidden grid-cols-[minmax(0,3fr)_minmax(0,1.4fr)_90px_90px_minmax(0,1.3fr)_70px] gap-3 border-b border-line bg-surface-2 px-4 py-2 text-xs font-medium text-fg-3 md:grid">
                <span>Email</span><span>Status</span><span className="text-right">Sent 30d</span><span className="text-right">Failed</span><span>Last edited</span><span className="text-right">On</span>
              </div>
              <ul className="divide-y divide-line">
                {items.map((r) => (
                  <li key={r.key} className="grid grid-cols-1 gap-2 px-4 py-3 hover:bg-surface-2 md:grid-cols-[minmax(0,3fr)_minmax(0,1.4fr)_90px_90px_minmax(0,1.3fr)_70px] md:items-center md:gap-3" data-testid="email-template-row">
                    <Link href={`/admin/emails/${encodeURIComponent(r.key)}`} className="min-w-0">
                      <span className="flex items-center gap-2 text-base font-medium hover:underline"><Icon name="mail" className="h-4 w-4 shrink-0 text-fg-3" />{r.name}</span>
                      <span className="mt-0.5 block truncate text-sm text-fg-2">{r.trigger}</span>
                    </Link>
                    <StatusBadge r={r} />
                    <span className="text-sm tabular-nums md:text-right"><span className="text-fg-3 md:hidden">Sent: </span>{fmtNum(r.sent30d)}</span>
                    <span className={`text-sm tabular-nums md:text-right ${r.failed30d ? 'text-bad' : 'text-fg-3'}`}><span className="md:hidden">Failed: </span>{fmtNum(r.failed30d)}</span>
                    <span className="truncate text-sm text-fg-2">{r.updatedAt ? `${fmtAgo(r.updatedAt)}${r.updatedBy ? ` · ${r.updatedBy}` : ''}` : '—'}</span>
                    <span className="md:text-right">
                      <input type="checkbox" role="switch" aria-label={`Send “${r.name}”`} className="h-4 w-4 accent-[var(--accent,#5B4BEA)]"
                        checked={r.enabled} disabled={!superadmin || !r.canDisable || toggle.isPending}
                        title={r.canDisable ? undefined : 'Always on: people need this email to sign in or act'}
                        onChange={(e) => toggle.mutate({ key: r.key, enabled: e.target.checked })} />
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          </section>
        );
      })}
    </div>
  );
}

function LayoutTab({ superadmin }: { superadmin: boolean }) {
  const q = usePlatform<{ layout: EmailLayout; defaults: EmailLayout }>('/email-layout');
  const save = usePlatformAction<EmailLayout>('PATCH', '/platform/email-layout');
  const [f, setF] = useState<EmailLayout>(DEFAULT_EMAIL_LAYOUT);
  useEffect(() => { if (q.data) setF(q.data.layout); }, [q.data]);
  const def = emailTemplateDef('lifecycle.welcome')!;
  const { rendered } = useRenderedEmail(def.defaults, sampleVars(def), f);
  const html = rendered?.html ?? '';
  const set = <K extends keyof EmailLayout>(k: K, v: EmailLayout[K]) => setF((x) => ({ ...x, [k]: v }));
  const dirty = q.data && JSON.stringify(q.data.layout) !== JSON.stringify(f);
  if (q.isLoading) return <Skeleton className="h-96 w-full" />;
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Card className="space-y-4 p-5">
        <p className="text-sm text-fg-2">Wrapped around every email: logo, colours and footer. Changes apply to all templates.</p>
        <Field label="Brand name"><Input value={f.brandName} onChange={(e) => set('brandName', e.target.value)} disabled={!superadmin} maxLength={80} /></Field>
        <Field label="Logo URL" hint="HTTPS image, about 64 px tall. Empty shows the brand name."><Input value={f.logoUrl} onChange={(e) => set('logoUrl', e.target.value)} disabled={!superadmin} placeholder="https://…/logo.png" /></Field>
        <div className="grid grid-cols-2 gap-3">
          {(['accentColor', 'backgroundColor'] as const).map((k) => (
            <Field key={k} label={k === 'accentColor' ? 'Button & accent colour' : 'Background colour'} group>
              <span className="flex items-center gap-2">
                <input type="color" value={f[k]} onChange={(e) => set(k, e.target.value)} disabled={!superadmin} className="h-9 w-10 cursor-pointer rounded-ctl border border-line-2 bg-surface" aria-label={k} />
                <Input value={f[k]} onChange={(e) => set(k, e.target.value)} disabled={!superadmin} maxLength={7} className="font-mono" />
              </span>
            </Field>
          ))}
        </div>
        <Field label="Footer text"><Textarea rows={2} value={f.footerText} onChange={(e) => set('footerText', e.target.value)} disabled={!superadmin} maxLength={600} /></Field>
        <Field label="Company address (optional)"><Input value={f.address} onChange={(e) => set('address', e.target.value)} disabled={!superadmin} maxLength={300} /></Field>
        <Field label="Support email (optional)"><Input value={f.supportEmail} onChange={(e) => set('supportEmail', e.target.value)} disabled={!superadmin} maxLength={200} /></Field>
        <ErrorBanner error={save.error} />
        {superadmin && (
          <div className="flex flex-wrap justify-between gap-2">
            <Button variant="ghost" onClick={() => setF(q.data!.defaults)}>Use defaults</Button>
            <span className="flex gap-2">
              {dirty && <Button variant="secondary" onClick={() => setF(q.data!.layout)}>Discard</Button>}
              <Button disabled={!dirty || save.isPending} onClick={() => save.mutate(f)}>{save.isPending ? 'Saving…' : 'Save layout'}</Button>
            </span>
          </div>
        )}
      </Card>
      <div><p className="mb-2 text-sm text-fg-3">Preview (Welcome email with sample data)</p><EmailPreviewFrame title="Layout preview" html={html} /></div>
    </div>
  );
}

export default function EmailTemplatesPage() {
  const { data: me } = useMe();
  const superadmin = me?.platformRole === 'superadmin';
  const [tab, setTab] = useState<Tab>('templates');
  return (
    <>
      <PageHeader title="Email templates" subtitle="Every email CreatorFlow sends. Edit the wording and layout, preview with sample data, and publish without a deploy." />
      <div className="mb-5"><Segmented label="Section" value={tab} onChange={setTab} options={[{ id: 'templates', label: 'Templates' }, { id: 'layout', label: 'Brand & layout' }]} /></div>
      {!superadmin && <p className="mb-4 text-sm text-fg-3">Read-only: only superadmins can change templates.</p>}
      {tab === 'templates' ? <TemplatesTab superadmin={superadmin} /> : <LayoutTab superadmin={superadmin} />}
    </>
  );
}
