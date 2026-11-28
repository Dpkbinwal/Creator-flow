'use client';
// Admin Panel → Email templates → editor (docs/25). Block editor on the left, live sandboxed preview on the right (rendered
// in the browser with the same @cf/shared renderer the backend sends with). Save draft → test → publish; history restores.
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_EMAIL_LAYOUT, validateEmailContent, emailTemplateDef,
  type EmailBlock, type EmailBlockType, type EmailContent, type EmailLayout, type EmailTemplateDetail,
} from '@cf/shared';
import { confirmDialog } from '../../../../components/confirm';
import { EmailPreviewFrame } from '../../../../components/email-preview';
import { Icon } from '../../../../components/icons';
import { fmtAgo, Segmented } from '../../../../components/list-kit';
import { Badge, Button, Card, ErrorBanner, Field, Input, PageHeader, Select, Skeleton, Textarea } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { useRenderedEmail } from '../../../../lib/email-render';
import { usePlatform, usePlatformAction } from '../../../../lib/platform';
import { useMe } from '../../../../lib/session';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

const BLOCK_LABEL: Record<EmailBlockType, string> = {
  heading: 'Heading', paragraph: 'Paragraph', button: 'Button', callout: 'Callout box', keyValue: 'Details table', steps: 'Numbered steps', image: 'Image', divider: 'Divider', small: 'Small print',
};
const NEW_BLOCK: Record<EmailBlockType, EmailBlock> = {
  heading: { type: 'heading', text: 'New heading' },
  paragraph: { type: 'paragraph', text: 'Write your message here. Use **bold**, *italic* and [links](https://example.com).' },
  button: { type: 'button', label: 'Open CreatorFlow', url: 'https://' },
  callout: { type: 'callout', tone: 'info', text: 'Something worth highlighting.' },
  keyValue: { type: 'keyValue', rows: [{ label: 'Label', value: 'Value' }] },
  steps: { type: 'steps', items: ['First step', 'Second step'] },
  image: { type: 'image', src: 'https://', alt: '' },
  divider: { type: 'divider' },
  small: { type: 'small', text: 'Small print.' },
};

/** Remembers the last focused text field so a variable chip inserts at its cursor. */
type Target = { el: HTMLInputElement | HTMLTextAreaElement; set: (v: string) => void } | null;

export default function EmailTemplateEditor() {
  const { key: rawKey } = useParams<{ key: string }>();
  const key = decodeURIComponent(rawKey);
  const def = emailTemplateDef(key);
  const { data: me } = useMe();
  const superadmin = me?.platformRole === 'superadmin';
  const d = usePlatform<EmailTemplateDetail>(`/email-templates/${encodeURIComponent(key)}`);
  const layoutQ = usePlatform<{ layout: EmailLayout }>('/email-layout');
  const layout = layoutQ.data?.layout ?? DEFAULT_EMAIL_LAYOUT;

  const [content, setContent] = useState<EmailContent | null>(null);
  const [saved, setSaved] = useState<string>('');
  const [vars, setVars] = useState<Record<string, string>>({});
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [view, setView] = useState<'html' | 'text'>('html');
  const [selected, setSelected] = useState<number | null>(0);
  const [showHistory, setShowHistory] = useState(false);
  const [note, setNote] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const target = useRef<Target>(null);

  const load = (x: EmailTemplateDetail) => {
    const c = x.draft ?? x.published ?? x.defaults;
    setContent(c); setSaved(JSON.stringify(x.draft ?? x.published ?? x.defaults));
  };
  useEffect(() => { if (d.data && !content) { load(d.data); setVars(Object.fromEntries(d.data.vars.map((v) => [v.name, v.sample]))); } }, [d.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = content !== null && JSON.stringify(content) !== saved;
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const { rendered, error: previewError } = useRenderedEmail(content, vars, layout);
  const problems = useMemo(() => (content && def ? validateEmailContent(def, content) : []), [content, def]);

  const path = `/platform/email-templates/${encodeURIComponent(key)}`;
  const saveDraft = usePlatformAction<EmailContent, EmailTemplateDetail>('PATCH', `${path}/draft`);
  const discard = usePlatformAction<void, EmailTemplateDetail>('DELETE', `${path}/draft`);
  const publish = usePlatformAction<{ note?: string }, EmailTemplateDetail>('POST', `${path}/publish`);
  const restore = usePlatformAction<number, EmailTemplateDetail>('POST', (v) => `${path}/restore/${v}`, () => ({}));
  const reset = usePlatformAction<void, EmailTemplateDetail>('POST', `${path}/reset`, () => ({}));
  const [testing, setTesting] = useState(false);
  const [testErr, setTestErr] = useState<unknown>(null);
  const err = saveDraft.error ?? discard.error ?? publish.error ?? restore.error ?? reset.error ?? testErr;

  const say = (m: string) => { setFlash(m); setTimeout(() => setFlash(null), 4000); };
  const afterChange = (x: EmailTemplateDetail, msg: string) => { load(x); setSelected(0); say(msg); };

  if (!def) return <PageHeader title="Unknown template" crumbs={[{ label: 'Email templates', href: '/admin/emails' }]} />;
  if (d.isLoading || !d.data || !content) return <div className="space-y-3"><Skeleton className="h-10 w-1/3" /><Skeleton className="h-[600px] w-full" /></div>;
  const t = d.data;

  const update = (c: Partial<EmailContent>) => setContent({ ...content, ...c });
  const setBlock = (i: number, b: EmailBlock) => update({ blocks: content.blocks.map((x, j) => (j === i ? b : x)) });
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= content.blocks.length) return;
    const blocks = [...content.blocks];
    [blocks[i], blocks[j]] = [blocks[j]!, blocks[i]!];
    update({ blocks }); setSelected(j);
  };
  const remove = (i: number) => { update({ blocks: content.blocks.filter((_, j) => j !== i) }); setSelected(null); };
  const duplicate = (i: number) => { const blocks = [...content.blocks]; blocks.splice(i + 1, 0, structuredClone(content.blocks[i]!)); update({ blocks }); setSelected(i + 1); };
  const add = (type: EmailBlockType) => {
    const at = selected === null ? content.blocks.length : selected + 1;
    const blocks = [...content.blocks];
    blocks.splice(at, 0, structuredClone(NEW_BLOCK[type]));
    update({ blocks }); setSelected(at);
  };

  const insertVar = (name: string) => {
    const tg = target.current;
    const token = `{{${name}}}`;
    if (!tg || !document.body.contains(tg.el)) { void navigator.clipboard?.writeText(token); say(`Copied ${token}. Click into a field first to insert it.`); return; }
    const { el } = tg;
    const s = el.selectionStart ?? el.value.length;
    const e = el.selectionEnd ?? s;
    tg.set(el.value.slice(0, s) + token + el.value.slice(e));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + token.length, s + token.length); });
  };
  /** Props that make a field a variable-insertion target. */
  const tf = (value: string, set: (v: string) => void) => ({
    value, disabled: !superadmin,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(e.target.value),
    onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { target.current = { el: e.target, set }; },
  });

  const doTest = async () => {
    setTesting(true); setTestErr(null);
    try {
      const r = (await api<{ to: string; status: string; error: string | null }>(`${path}/test`, { method: 'POST', body: { content, vars } })).data;
      say(r.status === 'sent' ? `Test email sent to ${r.to}.` : r.status === 'simulated' ? `Email sending is simulated here; the test is in Admin → Ops messages (${r.to}).` : `Test failed: ${r.error ?? 'unknown error'}`);
    } catch (e) { setTestErr(e); } finally { setTesting(false); }
  };
  const doSave = async () => { const x = await saveDraft.mutateAsync(content); load(x); say('Draft saved. It is not live until you publish.'); };
  const doPublish = async () => {
    if (dirty) await saveDraft.mutateAsync(content);
    const x = await publish.mutateAsync({ note: note.trim() || undefined });
    setPublishing(false); setNote(''); afterChange(x, `Published v${x.version}. New emails use it from now on.`);
  };
  const doReset = async () => {
    if (!(await confirmDialog({ title: 'Reset to the default template?', body: 'The built-in CreatorFlow version goes live again and your draft is discarded. Published versions stay in history.', confirmLabel: 'Reset', tone: 'warn' }))) return;
    afterChange(await reset.mutateAsync(), 'Reset to the default template.');
  };
  const doDiscard = async () => {
    if (!(await confirmDialog({ title: 'Discard the draft?', body: 'Unpublished changes are lost.', confirmLabel: 'Discard', tone: 'danger' }))) return;
    afterChange(await discard.mutateAsync(), 'Draft discarded.');
  };
  const doRestore = async (v: number) => {
    if (!(await confirmDialog({ title: `Make v${v} live again?`, body: 'New emails use this version immediately.', confirmLabel: `Restore v${v}` }))) return;
    afterChange(await restore.mutateAsync(v), `v${v} is live again.`);
  };
  const live = t.status === 'custom' ? `Customised · v${t.version}` : 'Default';
  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Email templates', href: '/admin/emails' }, { label: t.name }]}
        title={t.name}
        subtitle={<span className="flex flex-wrap items-center gap-2"><span>{t.trigger}</span><Badge tone={t.status === 'custom' ? 'accent' : 'neutral'}>Live: {live}</Badge>{t.draft && <Badge tone="warn">Unpublished draft</Badge>}{dirty && <Badge tone="info">Unsaved changes</Badge>}{!t.enabled && <Badge tone="bad">Switched off</Badge>}</span>}
        actions={superadmin ? (
          <>
            <Button variant="ghost" onClick={() => setShowHistory((s) => !s)}><Icon name="history" />History ({t.versions.length})</Button>
            <Button variant="secondary" disabled={testing || problems.length > 0} onClick={doTest}><Icon name="mail" />{testing ? 'Sending…' : 'Send test to me'}</Button>
            <Button variant="secondary" disabled={!dirty || saveDraft.isPending} onClick={() => void doSave().catch(() => {})}>{saveDraft.isPending ? 'Saving…' : 'Save draft'}</Button>
            <Button disabled={problems.length > 0 || (!dirty && !t.draft)} onClick={() => setPublishing(true)} data-testid="email-publish">Publish</Button>
          </>
        ) : undefined}
      />

      {flash && <div role="status" className="mb-4 rounded-ctl border border-line bg-ok-soft px-3 py-2 text-base text-ok">{flash}</div>}
      <div className="mb-4 space-y-2"><ErrorBanner error={err} /></div>

      {publishing && (
        <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
          <div className="min-w-[240px] grow"><Field label="What changed? (shown in history)"><Input autoFocus value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. New welcome copy for the launch" /></Field></div>
          <Button variant="secondary" onClick={() => setPublishing(false)}>Cancel</Button>
          <Button disabled={publish.isPending || saveDraft.isPending} onClick={() => void doPublish().catch(() => {})}>{publish.isPending ? 'Publishing…' : 'Publish now'}</Button>
        </Card>
      )}

      {showHistory && (
        <Card className="mb-4 p-0">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <h2 className="text-sm font-semibold">Version history</h2>
            {superadmin && <span className="flex gap-2">{t.draft && <Button variant="ghost" onClick={() => void doDiscard().catch(() => {})}>Discard draft</Button>}{t.status === 'custom' && <Button variant="danger" onClick={() => void doReset().catch(() => {})}>Reset to default</Button>}</span>}
          </div>
          {!t.versions.length ? <p className="px-4 py-3 text-sm text-fg-2">Never published: the built-in default is live.</p> : (
            <ul className="divide-y divide-line">
              {t.versions.map((v) => (
                <li key={v.version} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="font-mono text-fg-3">v{v.version}</span>
                  <span className="min-w-0 grow truncate"><b className="font-medium">{v.note || v.subject}</b><span className="text-fg-3"> · {v.createdBy ?? 'unknown'} · {fmtAgo(v.createdAt)}</span></span>
                  {v.version === t.version ? <Badge tone="ok">Live</Badge> : superadmin && <Button variant="secondary" onClick={() => void doRestore(v.version).catch(() => {})}>Restore</Button>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        {/* ── editor ── */}
        <div className="space-y-4">
          <Card className="space-y-3 p-4">
            <Field label="Subject"><Input {...tf(content.subject, (v) => update({ subject: v }))} maxLength={250} /></Field>
            <Field label="Preview text" hint="Shown after the subject in most inboxes."><Input {...tf(content.preheader ?? '', (v) => update({ preheader: v }))} maxLength={250} /></Field>
            <div>
              <span className="mb-1.5 block text-sm font-medium text-fg-2">Variables <span className="font-normal text-fg-3">(click to insert at the cursor)</span></span>
              <div className="flex flex-wrap gap-1.5">
                {t.vars.map((v) => (
                  <button key={v.name} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insertVar(v.name)} disabled={!superadmin} title={v.description}
                    className={cx('rounded-full border px-2 py-0.5 font-mono text-xs hover:bg-surface-2', v.required ? 'border-accent text-accent' : 'border-line-2 text-fg-2')}>
                    {`{{${v.name}}}`}{v.required && ' *'}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-fg-3">Also: <code>{'{{n|plural:video}}'}</code> → “1 video / 3 videos”, <code>{'{{#name}}…{{/name}}'}</code> shows text only when the value is set. * = required.</p>
            </div>
          </Card>

          {problems.length > 0 && (
            <div role="alert" className="rounded-ctl border border-line bg-warn-soft px-3 py-2 text-sm text-warn">
              <b className="font-medium">Fix before publishing:</b>
              <ul className="ml-4 list-disc">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}

          <Card className="p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
              <h2 className="text-sm font-semibold">Content blocks</h2>
              {superadmin && (
                <Select aria-label="Add block" className="h-8 w-auto text-sm" value="" onChange={(e) => { if (e.target.value) add(e.target.value as EmailBlockType); }}>
                  <option value="">+ Add block…</option>
                  {(Object.keys(BLOCK_LABEL) as EmailBlockType[]).map((b) => <option key={b} value={b}>{BLOCK_LABEL[b]}</option>)}
                </Select>
              )}
            </div>
            <ol className="divide-y divide-line">
              {content.blocks.map((b, i) => (
                <li key={i} className={cx(selected === i && 'bg-surface-2')}>
                  <div className="flex items-center gap-2 px-3 py-2">
                    <button type="button" className="flex min-w-0 grow items-center gap-2 text-left" onClick={() => setSelected(selected === i ? null : i)} aria-expanded={selected === i}>
                      <Icon name="chevron" className={cx('h-3.5 w-3.5 shrink-0 text-fg-3 transition-transform', selected === i && 'rotate-90')} />
                      <span className="shrink-0 text-xs font-medium uppercase tracking-wide text-fg-3">{BLOCK_LABEL[b.type]}</span>
                      <span className="truncate text-sm text-fg-2">{summary(b)}</span>
                      {b.if && <Badge tone="info">if {b.if}</Badge>}
                    </button>
                    {superadmin && (
                      <span className="flex shrink-0 gap-0.5">
                        <IconBtn label="Move up" icon="up" onClick={() => move(i, -1)} disabled={i === 0} />
                        <IconBtn label="Move down" icon="down" onClick={() => move(i, 1)} disabled={i === content.blocks.length - 1} />
                        <IconBtn label="Duplicate" icon="copy" onClick={() => duplicate(i)} />
                        <IconBtn label="Delete" icon="trash" onClick={() => remove(i)} disabled={content.blocks.length === 1} />
                      </span>
                    )}
                  </div>
                  {selected === i && <div className="space-y-3 px-4 pb-4 pt-1"><BlockForm b={b} set={(x) => setBlock(i, x)} tf={tf} vars={t.vars.map((v) => v.name)} disabled={!superadmin} /></div>}
                </li>
              ))}
            </ol>
          </Card>
        </div>

        {/* ── preview ── */}
        <div className="space-y-3 xl:sticky xl:top-4 xl:self-start">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented label="Format" value={view} onChange={setView} options={[{ id: 'html', label: 'HTML' }, { id: 'text', label: 'Plain text' }]} />
            {view === 'html' && <Segmented label="Device" value={device} onChange={setDevice} options={[{ id: 'desktop', label: 'Desktop' }, { id: 'mobile', label: 'Mobile' }]} />}
          </div>
          {previewError && <ErrorBanner error={new Error(`Preview failed: ${previewError}`)} />}
          {!rendered ? <Skeleton className="h-[680px] w-full" /> : <>
          <Card className="p-3">
            <p className="truncate text-sm"><span className="text-fg-3">Subject: </span><b className="font-medium">{rendered.subject}</b></p>
            {rendered.preheader && <p className="truncate text-sm text-fg-3">{rendered.preheader}</p>}
          </Card>
          {view === 'html'
            ? <EmailPreviewFrame title="Email preview" html={rendered.html} width={device === 'mobile' ? 380 : '100%'} height={680} />
            : <pre className="max-h-[680px] overflow-auto whitespace-pre-wrap rounded-ctl border border-line bg-surface p-4 font-mono text-sm">{rendered.text}</pre>}
          </>}
          <details className="rounded-ctl border border-line bg-surface">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Sample data used in the preview</summary>
            <div className="grid gap-2 p-3 sm:grid-cols-2">
              {t.vars.map((v) => (
                <Field key={v.name} label={v.name} hint={v.description}><Input value={vars[v.name] ?? ''} onChange={(e) => setVars((x) => ({ ...x, [v.name]: e.target.value }))} /></Field>
              ))}
              <Button variant="ghost" className="sm:col-span-2" onClick={() => setVars(Object.fromEntries(t.vars.map((v) => [v.name, v.sample])))}>Reset sample data</Button>
            </div>
          </details>
        </div>
      </div>
    </>
  );
}

function IconBtn({ label, icon, onClick, disabled }: { label: string; icon: 'up' | 'down' | 'copy' | 'trash'; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}
      className="inline-flex h-7 w-7 items-center justify-center rounded-ctl text-fg-3 hover:bg-surface-3 hover:text-fg disabled:opacity-30">
      <Icon name={icon} className="h-3.5 w-3.5" />
    </button>
  );
}

function summary(b: EmailBlock): string {
  switch (b.type) {
    case 'heading': case 'paragraph': case 'callout': case 'small': return b.text;
    case 'button': return `${b.label} → ${b.url}`;
    case 'keyValue': return b.rows.map((r) => r.label).join(', ');
    case 'steps': return `${b.items.length} steps`;
    case 'image': return b.alt || b.src;
    case 'divider': return '';
  }
}

type TF = (value: string, set: (v: string) => void) => Record<string, unknown>;

function BlockForm({ b, set, tf, vars, disabled }: { b: EmailBlock; set: (b: EmailBlock) => void; tf: TF; vars: string[]; disabled: boolean }) {
  const cond = (
    <Field label="Show only when this variable has a value" hint="Optional. Hides the block when the value is empty.">
      <Select value={b.if ?? ''} disabled={disabled} onChange={(e) => set({ ...b, if: e.target.value || undefined } as EmailBlock)}>
        <option value="">Always show</option>
        {vars.map((v) => <option key={v} value={v}>{v}</option>)}
      </Select>
    </Field>
  );
  switch (b.type) {
    case 'heading':
      return <><Field label="Heading"><Input {...tf(b.text, (text) => set({ ...b, text }))} maxLength={300} /></Field>{cond}</>;
    case 'paragraph': case 'small':
      return <><Field label="Text" hint="**bold**, *italic*, [link text](https://…). Line breaks are kept."><Textarea rows={4} {...tf(b.text, (text) => set({ ...b, text }))} maxLength={4000} /></Field>{cond}</>;
    case 'callout':
      return (
        <>
          <Field label="Style">
            <Select value={b.tone} disabled={disabled} onChange={(e) => set({ ...b, tone: e.target.value as typeof b.tone })}>
              <option value="info">Info (blue)</option><option value="success">Success (green)</option><option value="warning">Warning (amber)</option><option value="danger">Danger (red)</option>
            </Select>
          </Field>
          <Field label="Text"><Textarea rows={3} {...tf(b.text, (text) => set({ ...b, text }))} maxLength={2000} /></Field>
          {cond}
        </>
      );
    case 'button':
      return (
        <>
          <Field label="Button label"><Input {...tf(b.label, (label) => set({ ...b, label }))} maxLength={80} /></Field>
          <Field label="Link" hint="A variable like {{link}} or a full https:// address."><Input {...tf(b.url, (url) => set({ ...b, url }))} maxLength={500} className="font-mono" /></Field>
          {cond}
        </>
      );
    case 'image':
      return (
        <>
          <Field label="Image URL (https)"><Input {...tf(b.src, (src) => set({ ...b, src }))} maxLength={500} /></Field>
          <Field label="Alt text"><Input {...tf(b.alt, (alt) => set({ ...b, alt }))} maxLength={200} /></Field>
          <Field label="Width in px (max 560)"><Input type="number" min={40} max={560} value={b.width ?? ''} disabled={disabled} onChange={(e) => set({ ...b, width: e.target.value ? Math.min(560, Math.max(40, Number(e.target.value))) : undefined })} /></Field>
          {cond}
        </>
      );
    case 'steps':
      return (
        <>
          {b.items.map((it, i) => (
            <div key={i} className="flex items-end gap-2">
              <div className="grow"><Field label={`Step ${i + 1}`}><Input {...tf(it, (v) => set({ ...b, items: b.items.map((x, j) => (j === i ? v : x)) }))} maxLength={300} /></Field></div>
              {!disabled && <Button variant="ghost" aria-label={`Remove step ${i + 1}`} onClick={() => set({ ...b, items: b.items.filter((_, j) => j !== i) })}><Icon name="x" /></Button>}
            </div>
          ))}
          {!disabled && b.items.length < 10 && <Button variant="secondary" onClick={() => set({ ...b, items: [...b.items, 'New step'] })}><Icon name="plus" />Add step</Button>}
          {cond}
        </>
      );
    case 'keyValue':
      return (
        <>
          {b.rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 sm:grid-cols-[1fr_1fr_140px_auto]">
              <Field label="Label"><Input {...tf(r.label, (label) => set({ ...b, rows: b.rows.map((x, j) => (j === i ? { ...x, label } : x)) }))} maxLength={120} /></Field>
              <Field label="Value"><Input {...tf(r.value, (value) => set({ ...b, rows: b.rows.map((x, j) => (j === i ? { ...x, value } : x)) }))} maxLength={300} /></Field>
              <div className="hidden sm:block">
                <Field label="Only if">
                  <Select value={r.if ?? ''} disabled={disabled} onChange={(e) => set({ ...b, rows: b.rows.map((x, j) => (j === i ? { ...x, if: e.target.value || undefined } : x)) })}>
                    <option value="">Always</option>{vars.map((v) => <option key={v} value={v}>{v}</option>)}
                  </Select>
                </Field>
              </div>
              {!disabled && <Button variant="ghost" aria-label={`Remove row ${i + 1}`} onClick={() => set({ ...b, rows: b.rows.filter((_, j) => j !== i) })}><Icon name="x" /></Button>}
            </div>
          ))}
          {!disabled && b.rows.length < 20 && <Button variant="secondary" onClick={() => set({ ...b, rows: [...b.rows, { label: 'Label', value: 'Value' }] })}><Icon name="plus" />Add row</Button>}
          {cond}
        </>
      );
    case 'divider':
      return cond;
  }
}
