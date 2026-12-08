'use client';
// docs/29 §7 V10: the Motion template studio. A template is a named, versioned set of brand tokens (colours, type,
// motion feel) plus the presets the Motion writer may use. Edit it on the left, watch a live preset preview on the
// right (rendered by the same tested builders the pipeline uses, in a sandboxed frame), save a new version, and pick
// it on a project's settings. Unset tokens fall back to the client's brand kit and approved look.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ALWAYS_FITS, ASPECT_RATIOS, MOTION_PRESET_IDS, TOKEN_LABEL,
  type AspectRatio, type BrandTokens, type MotionPresetId, type MotionPresetInfo, type MotionPreview, type MotionTemplateView,
} from '@cf/shared';
import { confirmDialog } from '../../../components/confirm';
import { Icon } from '../../../components/icons';
import { cx } from '../../../components/list-kit';
import { Badge, Button, Card, ErrorBanner, Field, Input, PageHeader, Select, Skeleton, Textarea } from '../../../components/ui';
import { api, ApiError, atLeast, type Client, type Page } from '../../../lib/api';
import { fmtWhen } from '../../../lib/content';
import { useMe } from '../../../lib/session';

type Draft = { key: string | null; name: string; description: string; tokens: BrandTokens; presets: MotionPresetId[] };
const BLANK: Draft = { key: null, name: '', description: '', tokens: {}, presets: ['hook', 'kinetic', 'list_item', 'stat'] };
const COLOURS = ['bg', 'fg', 'accent'] as const;
const CHOICES = {
  weight: ['regular', 'bold', 'black'],
  case: ['upper', 'sentence', 'mixed'],
  fontClass: ['condensed', 'geometric', 'serif', 'rounded', 'handwritten'],
  easing: ['smooth', 'snappy', 'bouncy'],
  energy: ['calm', 'medium', 'punchy'],
} as const;
const ASPECT_LABEL: Record<AspectRatio, string> = { '9x16': 'Vertical 9:16', '1x1': 'Square 1:1', '16x9': 'Wide 16:9' };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const toDraft = (t: MotionTemplateView): Draft => ({ key: t.key, name: t.name, description: t.description ?? '', tokens: t.tokens, presets: t.presets });

export default function MotionTemplates() {
  const qc = useQueryClient();
  const me = useMe();
  const canEdit = atLeast(me.data?.role, 'editor');
  const data = useQuery({ queryKey: ['motion-templates'], queryFn: async () => (await api<{ presets: MotionPresetInfo[]; templates: MotionTemplateView[] }>('/motion-templates')).data });
  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  const [selected, setSelected] = useState<string | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [dirty, setDirty] = useState(false);
  const templates = data.data?.templates ?? [];
  const presets = data.data?.presets ?? [];
  const current = templates.find((t) => t.key === selected) ?? null;

  // Open the first template (or a blank one) once the list arrives.
  useEffect(() => {
    if (selected !== null || !data.data) return;
    const first = data.data.templates[0];
    if (first) { setSelected(first.key); setDraft(toDraft(first)); } else { setSelected('new'); setDraft(BLANK); }
  }, [data.data, selected]);

  const open = async (key: string | 'new') => {
    if (dirty && !(await confirmDialog({ title: 'Discard your changes?', body: 'The template has unsaved edits.', confirmLabel: 'Discard', tone: 'warn' }))) return;
    const t = templates.find((x) => x.key === key);
    setSelected(key);
    setDraft(t ? toDraft(t) : BLANK);
    setDirty(false);
  };
  const edit = (patch: Partial<Draft>) => { setDraft((d) => ({ ...d, ...patch })); setDirty(true); };
  const setToken = <K extends keyof BrandTokens>(k: K, v: BrandTokens[K] | undefined) => {
    const tokens = { ...draft.tokens };
    if (v === undefined || v === '') delete tokens[k]; else tokens[k] = v;
    edit({ tokens });
  };
  const togglePreset = (p: MotionPresetId) => edit({ presets: draft.presets.includes(p) ? draft.presets.filter((x) => x !== p) : MOTION_PRESET_IDS.filter((x) => x === p || draft.presets.includes(x)) });
  const coverageOk = draft.presets.some((p) => ALWAYS_FITS.includes(p));

  const save = useMutation({
    mutationFn: async () => {
      const body = { name: draft.name, description: draft.description.trim() || null, tokens: draft.tokens, presets: draft.presets };
      return draft.key
        ? (await api<MotionTemplateView>(`/motion-templates/${draft.key}`, { method: 'PUT', body })).data
        : (await api<MotionTemplateView>('/motion-templates', { method: 'POST', body })).data;
    },
    onSuccess: (t) => {
      setSelected(t.key); setDraft(toDraft(t)); setDirty(false);
      void qc.invalidateQueries({ queryKey: ['motion-templates'] });
      void qc.invalidateQueries({ queryKey: ['motion-template-versions', t.key] });
    },
  });
  const archive = useMutation({
    mutationFn: (key: string) => api(`/motion-templates/${key}`, { method: 'DELETE' }),
    onSuccess: () => { setSelected(null); setDirty(false); void qc.invalidateQueries({ queryKey: ['motion-templates'] }); },
  });
  const fieldErr = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const askArchive = async (t: MotionTemplateView) => {
    const ok = await confirmDialog({
      title: `Archive “${t.name}”?`,
      body: t.projects ? `${t.projects} project${t.projects === 1 ? '' : 's'} use it; they go back to the brand kit and approved look. Videos already made keep their look.` : 'No project uses it. Saved versions stay in the audit log.',
      confirmLabel: 'Archive', tone: 'danger',
    });
    if (ok) archive.mutate(t.key);
  };

  return (
    <div>
      <PageHeader
        title="Motion templates"
        subtitle="Brand tokens and the animated layouts the Motion writer may use. Pick a template on a project and every Motion scene follows it."
        actions={canEdit ? <Button onClick={() => void open('new')} data-testid="new-template"><Icon name="plus" className="h-4 w-4" />New template</Button> : undefined}
      />
      <ErrorBanner error={data.error ?? archive.error} />
      {data.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-[240px_1fr_minmax(300px,380px)]">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-80" />)}</div>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[240px_1fr_minmax(300px,380px)]">
          {/* ───────── list ───────── */}
          <Card className="overflow-hidden" data-testid="template-list">
            <p className="border-b border-line px-4 py-2.5 text-xs font-medium uppercase tracking-wide text-fg-3">Templates</p>
            {!templates.length && selected !== 'new' ? (
              <p className="px-4 py-6 text-sm text-fg-2">No templates yet.</p>
            ) : (
              <ul className="divide-y divide-line">
                {selected === 'new' && (
                  <li><span className="flex items-center gap-2 bg-accent-soft px-4 py-3 text-sm font-medium text-accent"><Icon name="plus" className="h-4 w-4" />{draft.name || 'New template'}</span></li>
                )}
                {templates.map((t) => (
                  <li key={t.key}>
                    <button onClick={() => void open(t.key)} className={cx('flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2', selected === t.key && 'bg-surface-2')} aria-current={selected === t.key ? 'true' : undefined}>
                      <Swatch tokens={t.tokens} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{t.name}</span>
                        <span className="block truncate text-xs text-fg-3">v{t.version} · {t.projects} project{t.projects === 1 ? '' : 's'}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {/* ───────── editor ───────── */}
          <Card className="overflow-hidden" data-testid="template-editor">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
              <div className="flex items-center gap-2">
                <h2 className="font-semibold tracking-tight">{current ? current.name : 'New template'}</h2>
                {current && <Badge tone="neutral">v{current.version}</Badge>}
                {dirty && <Badge tone="warn">Unsaved</Badge>}
              </div>
              {canEdit && (
                <div className="flex gap-2">
                  {current && <Button variant="ghost" className="h-8 text-sm" onClick={() => void askArchive(current)} disabled={archive.isPending}><Icon name="trash" className="h-4 w-4" />Archive</Button>}
                  <Button className="h-8 text-sm" onClick={() => save.mutate()} disabled={save.isPending || !dirty || !coverageOk || draft.name.trim().length < 2} data-testid="save-template">
                    <Icon name="check" className="h-4 w-4" />{save.isPending ? 'Saving…' : current ? `Save as v${current.version + 1}` : 'Create'}
                  </Button>
                </div>
              )}
            </div>
            <ErrorBanner error={save.error} />
            <fieldset disabled={!canEdit} className="space-y-5 p-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Name" error={fieldErr.name}><Input value={draft.name} maxLength={60} onChange={(e) => edit({ name: e.target.value })} placeholder="e.g. Bold launch" /></Field>
                <Field label="Key" hint={current ? 'Projects point at this key and always use its latest version.' : 'Made from the name when you create it.'}>
                  <Input value={draft.key ?? ''} readOnly placeholder="bold-launch" className="font-mono text-sm" />
                </Field>
              </div>
              <Field label="Description" error={fieldErr.description}><Textarea rows={2} maxLength={300} value={draft.description} onChange={(e) => edit({ description: e.target.value })} placeholder="When to use it" /></Field>

              <section aria-labelledby="tok-h">
                <h3 id="tok-h" className="mb-1 text-sm font-semibold">Brand tokens</h3>
                <p className="mb-3 text-xs text-fg-3">Leave any token on “From brand kit” and the client’s brand kit or approved look decides it.</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  {COLOURS.map((k) => (
                    <Field key={k} label={TOKEN_LABEL[k]} group>
                      <div className="flex items-center gap-2">
                        <input type="color" aria-label={`${TOKEN_LABEL[k]} colour`} value={draft.tokens[k] ?? '#808080'} onChange={(e) => setToken(k, e.target.value.toUpperCase())} className={cx('h-9 w-10 shrink-0 cursor-pointer rounded-ctl border border-line-2 bg-surface p-0.5', !draft.tokens[k] && 'opacity-40')} />
                        <Input aria-label={`${TOKEN_LABEL[k]} hex`} value={draft.tokens[k] ?? ''} placeholder="From brand kit" onChange={(e) => setToken(k, e.target.value.trim() || undefined)} className="font-mono text-sm" />
                        {draft.tokens[k] && <button type="button" aria-label={`Clear ${TOKEN_LABEL[k]}`} onClick={() => setToken(k, undefined)} className="text-fg-3 hover:text-fg"><Icon name="x" className="h-4 w-4" /></button>}
                      </div>
                    </Field>
                  ))}
                  {(Object.keys(CHOICES) as (keyof typeof CHOICES)[]).map((k) => (
                    <Field key={k} label={TOKEN_LABEL[k]}>
                      <Select value={(draft.tokens[k] as string | undefined) ?? ''} onChange={(e) => setToken(k, (e.target.value || undefined) as never)}>
                        <option value="">From brand kit</option>
                        {CHOICES[k].map((v) => <option key={v} value={v}>{cap(v)}</option>)}
                      </Select>
                    </Field>
                  ))}
                </div>
                {Object.keys(fieldErr).some((k) => k.startsWith('tokens')) && <p className="mt-2 text-sm text-bad">{Object.entries(fieldErr).filter(([k]) => k.startsWith('tokens')).map(([, v]) => v).join(' ')}</p>}
              </section>

              <section aria-labelledby="pre-h">
                <h3 id="pre-h" className="mb-1 text-sm font-semibold">Layouts the writer may use</h3>
                <p className="mb-3 text-xs text-fg-3">Keep at least one of Hook, Kinetic text or Sketch explainer: they can draw any scene from its caption.</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {presets.map((p) => {
                    const on = draft.presets.includes(p.id);
                    return (
                      <label key={p.id} className={cx('flex cursor-pointer gap-3 rounded-ctl border p-3', on ? 'border-accent bg-accent-soft/40' : 'border-line hover:border-line-2')} data-testid={`preset-${p.id}`}>
                        <input type="checkbox" checked={on} onChange={() => togglePreset(p.id)} className="mt-0.5 accent-[var(--accent)]" />
                        <span className="min-w-0">
                          <span className="flex items-center gap-1.5 text-sm font-medium">{p.label}{ALWAYS_FITS.includes(p.id) && <Badge tone="info">Fits any scene</Badge>}</span>
                          <span className="block text-xs text-fg-2">{p.use}</span>
                          <span className="mt-0.5 block truncate font-mono text-[11px] text-fg-3" title={p.slots}>{p.slots}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                {!coverageOk && <p className="mt-2 text-sm text-bad" role="alert">Tick Hook, Kinetic text or Sketch explainer so every scene can be drawn.</p>}
                {fieldErr.presets && <p className="mt-2 text-sm text-bad">{fieldErr.presets}</p>}
              </section>
              {current && <Versions templateKey={current.key} onRestore={(v) => { setDraft({ ...toDraft(v), key: current.key }); setDirty(true); }} canEdit={canEdit} />}
            </fieldset>
          </Card>

          {/* ───────── preview ───────── */}
          <PreviewPanel presets={presets} allowed={draft.presets} tokens={draft.tokens} clients={clients.data?.items ?? []} />
        </div>
      )}
    </div>
  );
}

function Swatch({ tokens }: { tokens: BrandTokens }) {
  return (
    <span className="relative grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-ctl border border-line" style={{ background: tokens.bg ?? 'var(--surface-2)' }} aria-hidden>
      <span className="text-[13px] font-black" style={{ color: tokens.fg ?? 'var(--fg-2)' }}>Aa</span>
      <span className="absolute inset-x-0 bottom-0 h-1" style={{ background: tokens.accent ?? 'var(--line-2)' }} />
    </span>
  );
}

function Versions({ templateKey, onRestore, canEdit }: { templateKey: string; onRestore: (v: MotionTemplateView) => void; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['motion-template-versions', templateKey],
    queryFn: async () => (await api<{ items: MotionTemplateView[] }>(`/motion-templates/${templateKey}/versions`)).data.items,
    enabled: open,
  });
  return (
    <section className="rounded-ctl border border-line">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium">
        <span className="flex items-center gap-2"><Icon name="history" className="h-4 w-4 text-fg-3" />Version history</span>
        <Icon name="chevron" className={cx('h-4 w-4 text-fg-3 transition-transform', open && 'rotate-90')} />
      </button>
      {open && (
        <ul className="divide-y divide-line border-t border-line text-sm">
          {q.isLoading && <li className="p-3"><Skeleton className="h-6" /></li>}
          {(q.data ?? []).map((v, i) => (
            <li key={v.id} className="flex items-center gap-3 px-3 py-2">
              <Swatch tokens={v.tokens} />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">v{v.version}{i === 0 && <span className="ml-1.5 text-xs font-normal text-fg-3">latest</span>}</span>
                <span className="block text-xs text-fg-3">{fmtWhen(v.createdAt)} · {v.presets.length} layouts</span>
              </span>
              {i > 0 && canEdit && <Button type="button" variant="ghost" className="h-7 text-xs" onClick={() => onRestore(v)}>Restore</Button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PreviewPanel({ presets, allowed, tokens, clients }: { presets: MotionPresetInfo[]; allowed: MotionPresetId[]; tokens: BrandTokens; clients: Client[] }) {
  const [preset, setPreset] = useState<MotionPresetId>('hook');
  const [clientId, setClientId] = useState('');
  const [aspect, setAspect] = useState<AspectRatio>('9x16');
  const [nonce, setNonce] = useState(0);
  const usable = allowed.length ? allowed : (['hook'] as MotionPresetId[]);
  const active = usable.includes(preset) ? preset : usable[0];
  // Debounce token edits so dragging a colour picker does not fire a request per pixel.
  const body = useMemo(() => JSON.stringify({ preset: active, tokens, aspectRatio: aspect, ...(clientId ? { clientId } : {}) }), [active, tokens, aspect, clientId]);
  const [debounced, setDebounced] = useState(body);
  useEffect(() => { const t = setTimeout(() => setDebounced(body), 350); return () => clearTimeout(t); }, [body]);
  const preview = useQuery({
    queryKey: ['motion-preview', debounced],
    queryFn: async () => (await api<MotionPreview>('/motion-templates/preview', { method: 'POST', body: JSON.parse(debounced) })).data,
    placeholderData: (prev) => prev,
    staleTime: 5 * 60_000,
  });
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);
  const p = preview.data;
  useEffect(() => {
    const el = box.current;
    if (!el || !p) return;
    const fit = () => setScale(Math.min(el.clientWidth / p.width, 520 / p.height));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [p]);

  return (
    <Card className="overflow-hidden lg:sticky lg:top-4" data-testid="template-preview">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <p className="text-xs font-medium uppercase tracking-wide text-fg-3">Live preview</p>
        <button type="button" onClick={() => setNonce((n) => n + 1)} className="flex items-center gap-1 text-xs text-fg-2 hover:text-fg" aria-label="Replay preview"><Icon name="retry" className="h-3.5 w-3.5" />Replay</button>
      </div>
      <div className="space-y-3 p-4">
        <div className="grid grid-cols-2 gap-2">
          <Field label="Layout">
            <Select value={active} onChange={(e) => setPreset(e.target.value as MotionPresetId)}>
              {presets.filter((x) => usable.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </Select>
          </Field>
          <Field label="Format">
            <Select value={aspect} onChange={(e) => setAspect(e.target.value as AspectRatio)}>
              {ASPECT_RATIOS.map((a) => <option key={a} value={a}>{ASPECT_LABEL[a]}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Brand kit for unset tokens">
          <Select value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">Neutral (no client)</option>
            {clients.filter((c) => !c.archivedAt).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <div ref={box} className="relative grid min-h-[200px] place-items-center overflow-hidden rounded-ctl border border-line bg-surface-2">
          {p ? (
            <div style={{ width: p.width * scale, height: p.height * scale }} className="relative">
              <iframe
                key={`${debounced}:${nonce}`}
                title="Motion template preview"
                sandbox="allow-scripts"
                srcDoc={p.html}
                style={{ width: p.width, height: p.height, transform: `scale(${scale})`, transformOrigin: 'top left' }}
                className="absolute left-0 top-0 border-0"
              />
            </div>
          ) : preview.isLoading ? <Skeleton className="h-[420px] w-full" /> : null}
          {preview.isFetching && p && <span className="absolute right-2 top-2 rounded-full bg-surface/90 px-2 py-0.5 text-[11px] text-fg-2">Updating…</span>}
        </div>
        <ErrorBanner error={preview.error} />
        {p && !p.ok && <p className="text-sm text-warn" role="status">This layout has a problem: {p.problems.join(' ')}</p>}
        <p className="text-xs text-fg-3">Sample words; real scenes fill the layout from the script. Projects always use the template’s latest version.</p>
      </div>
    </Card>
  );
}
