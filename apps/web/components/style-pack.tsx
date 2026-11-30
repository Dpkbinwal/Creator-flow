'use client';
// docs/27 phase B: the project's Style Pack — what the AI read from the style references (visual style, an original
// character, screen design, mix, presets, music, prompts), the reference frames it picked, and the team's edits.
// Phase C: test shots next to the references, then approval (the active pack is what new videos follow).
import { CAPTION_STYLES, MOTION_PRESET_IDS, STYLE_OVERLAYS, type CaptionStyle, type StylePack, type StylePackView, type UpdateStylePackBody } from '@cf/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { CaptionSample } from './caption-style-picker';
import { StyleTestShots } from './style-tests';
import { Icon } from './icons';
import { cx } from './list-kit';
import { Badge, Button, Card, ErrorBanner, Select, Skeleton, Textarea } from './ui';

interface PackState { latest: StylePackView | null; active: StylePackView | null }

const PRESET_LABEL: Record<string, string> = { hook: 'Hook', kinetic: 'Kinetic text', list_item: 'List item', stat: 'Stat', compare: 'Compare', chat: 'Chat', quote: 'Quote', sketch: 'Sketch explainer' };
const OVERLAY_LABEL: Record<string, string> = { emoji: 'Emoji', arrows: 'Arrows', progress_bar: 'Progress bar', ui_cards: 'UI cards', stickers: 'Stickers', highlights: 'Highlights', icons: 'Icons', lower_thirds: 'Lower thirds', subscribe_prompt: 'Subscribe prompt' };
const MOODS = ['calm', 'upbeat', 'cinematic', 'lofi', 'none'] as const;
const MOOD_LABEL: Record<string, string> = { calm: 'Calm', upbeat: 'Upbeat', cinematic: 'Cinematic', lofi: 'Lo-fi', none: 'No music' };
const human = (s: string) => s.replace(/_/g, ' ');

function Section({ title, icon, children, className }: { title: string; icon: Parameters<typeof Icon>[0]['name']; children: React.ReactNode; className?: string }) {
  return (
    <div className={cx('rounded-ctl border border-line p-3', className)}>
      <div className="mb-2 flex items-center gap-2 text-sm font-medium text-fg"><Icon name={icon} className="h-4 w-4 text-accent" />{title}</div>
      {children}
    </div>
  );
}
function Row({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null;
  return <div className="text-sm"><span className="text-fg-3">{label}: </span><span className="text-fg-2">{value}</span></div>;
}
function Chips({ items, label = (x: string) => human(x) }: { items: string[]; label?: (x: string) => string }) {
  if (!items.length) return <span className="text-sm text-fg-3">None</span>;
  return <div className="flex flex-wrap gap-1.5">{items.map((x) => <span key={x} className="rounded-full border border-line bg-surface px-2 py-0.5 text-xs text-fg-2">{label(x)}</span>)}</div>;
}

type Form = { summary: string; stylePrompt: string; negativePrompt: string; characterBrief: string; captionStyle: CaptionStyle; musicMood: (typeof MOODS)[number]; overlays: string[]; presets: Record<string, number> };
const formOf = (p: StylePack): Form => ({
  summary: p.summary, stylePrompt: p.stylePrompt, negativePrompt: p.negativePrompt, characterBrief: p.characterBrief ?? '',
  captionStyle: p.graphics.captionStyle, musicMood: p.music.mood, overlays: [...p.graphics.overlays],
  presets: Object.fromEntries(MOTION_PRESET_IDS.map((id) => [id, Math.round((p.presets[id] ?? 0) * 100)])),
});

export function StylePackPanel({ projectId, readyRefs }: { projectId: string; readyRefs: number }) {
  const qc = useQueryClient();
  const key = ['style-pack', projectId];
  const state = useQuery({
    queryKey: key,
    queryFn: async () => (await api<PackState>(`/projects/${projectId}/style-pack`)).data,
    refetchInterval: (q) => {
      const l = q.state.data?.latest;
      return l && (['queued', 'building'].includes(l.status) || ['queued', 'running'].includes(l.tests.status)) ? 2000 : false;
    },
  });
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const build = useMutation({ mutationFn: () => api(`/projects/${projectId}/style-pack`, { method: 'POST' }), onSuccess: refresh });
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'approve' | 'retire' | 'copy' }) => api(`/projects/${projectId}/style-pack/${id}/${action}`, { method: 'POST' }),
    onSuccess: refresh,
  });
  const active = state.data?.active ?? null;
  const latest = state.data?.latest ?? null;
  const pack = latest?.pack ?? null;
  const [form, setForm] = useState<Form | null>(null);
  useEffect(() => { setForm(pack ? formOf(pack) : null); }, [latest?.id, latest?.editedAt, latest?.status, !!pack]); // eslint-disable-line react-hooks/exhaustive-deps -- status: a queued pack has no content until its build finishes
  const base = useMemo(() => (pack ? formOf(pack) : null), [pack]);
  const dirty = !!form && !!base && JSON.stringify(form) !== JSON.stringify(base);
  const save = useMutation({
    mutationFn: () => {
      const b: UpdateStylePackBody = {};
      if (!form || !base) return Promise.resolve(null);
      if (form.summary !== base.summary) b.summary = form.summary;
      if (form.stylePrompt !== base.stylePrompt) b.stylePrompt = form.stylePrompt;
      if (form.negativePrompt !== base.negativePrompt) b.negativePrompt = form.negativePrompt;
      if (form.characterBrief !== base.characterBrief) b.characterBrief = form.characterBrief.trim() || null;
      if (form.captionStyle !== base.captionStyle) b.captionStyle = form.captionStyle;
      if (form.musicMood !== base.musicMood) b.musicMood = form.musicMood;
      if (JSON.stringify(form.overlays) !== JSON.stringify(base.overlays)) b.overlays = form.overlays as UpdateStylePackBody['overlays'];
      if (JSON.stringify(form.presets) !== JSON.stringify(base.presets)) b.presets = form.presets as UpdateStylePackBody['presets'];
      return api(`/projects/${projectId}/style-pack/${latest!.id}`, { method: 'PATCH', body: b });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  const working = !!latest && ['queued', 'building'].includes(latest.status);
  const editable = latest?.status === 'draft' && !!form;
  const presetTotal = form ? Object.values(form.presets).reduce((a, b) => a + b, 0) : 0;

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line p-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Icon name="spark" className="h-4 w-4 text-accent" />
            <h2 className="font-medium text-fg">Style Pack</h2>
            {latest && <span className="text-xs text-fg-3">v{latest.version}</span>}
            {latest?.status === 'draft' && <Badge tone="warn">Draft</Badge>}
            {working && <Badge tone="info"><span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />{latest!.status === 'queued' ? 'Waiting' : 'Reading the references…'}</span></Badge>}
            {latest?.status === 'failed' && <Badge tone="bad">Failed</Badge>}
            {latest?.status === 'active' && <Badge tone="ok"><span className="inline-flex items-center gap-1"><Icon name="check" className="h-3 w-3" />In use</span></Badge>}
            {latest?.status === 'archived' && <Badge tone="neutral">Off</Badge>}
            {pack && (pack.source === 'ai' ? <Badge tone="accent">Read by AI{latest?.providerId ? ` · ${latest.providerId}` : ''}</Badge> : <Badge tone="neutral">From measurements only</Badge>)}
          </div>
          <p className="mt-1 max-w-2xl text-sm text-fg-2">
            The AI studies your references (art style, characters, graphics, captions, pace) and writes the style new videos will follow. Edit it, make test shots to compare, then approve it.
          </p>
          {latest?.status === 'active' && latest.approvedAt && <p className="mt-1 text-xs text-fg-3">Approved {new Date(latest.approvedAt).toLocaleString()}. New videos in this project follow this look.</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {latest?.status === 'draft' && pack && (
            <Button disabled={dirty || act.isPending} title={dirty ? 'Save your changes first' : undefined}
              onClick={() => {
                const untested = !latest.tests.last ? 'No test shots have been made for this pack yet.' : latest.tests.outdated ? 'The pack changed after its last test shots.' : null;
                const replaces = active && active.id !== latest.id ? ` It replaces version ${active.version}, which is in use now.` : '';
                if ((untested || replaces) && !window.confirm(`${untested ?? ''}${replaces} Approve version ${latest.version}?`.trim())) return;
                act.mutate({ id: latest.id, action: 'approve' });
              }}>
              <Icon name="check" className="h-4 w-4" />Approve this look
            </Button>
          )}
          {latest && ['active', 'archived'].includes(latest.status) && (
            <Button variant="secondary" disabled={act.isPending} title="A new draft with the same content, to change it" onClick={() => act.mutate({ id: latest.id, action: 'copy' })}>
              <Icon name="copy" className="h-4 w-4" />{latest.status === 'active' ? 'Copy to change' : 'Copy to a draft'}
            </Button>
          )}
          {latest?.status === 'active' && (
            <Button variant="ghost" disabled={act.isPending}
              onClick={() => { if (window.confirm('Turn this look off? New videos go back to the brand kit and defaults. Videos already made are not changed.')) act.mutate({ id: latest.id, action: 'retire' }); }}>
              Turn off
            </Button>
          )}
          <Button variant={latest ? 'ghost' : 'primary'} disabled={!readyRefs || working || build.isPending} title={readyRefs ? 'Read the references again (an AI call)' : 'Add a reference and wait for its analysis first'} onClick={() => build.mutate()}>
            <Icon name={latest ? 'retry' : 'spark'} className="h-4 w-4" />{latest ? 'Rebuild' : 'Build Style Pack'}
          </Button>
        </div>
      </div>
      <div className="space-y-4 p-4">
        <ErrorBanner error={state.error ?? build.error ?? act.error} />
        {active && latest && active.id !== latest.id && (
          <p className="rounded-ctl bg-info-soft px-3 py-2 text-sm text-info">Version {active.version} is in use. This draft (version {latest.version}) takes over only when you approve it.</p>
        )}
        {state.isLoading && <Skeleton className="h-40" />}
        {!state.isLoading && !latest && <p className="text-sm text-fg-3">{readyRefs ? 'Ready to build from your analysed references.' : 'Add at least one reference above; the Style Pack is built from them.'}</p>}
        {latest?.status === 'failed' && latest.error && <p className="rounded-ctl bg-bad-soft px-3 py-2 text-sm text-bad">{latest.error}</p>}
        {working && <div className="grid gap-3 sm:grid-cols-3">{[0, 1, 2].map((k) => <Skeleton key={k} className="h-24" />)}</div>}
        {latest?.stale && pack && <p className="rounded-ctl bg-warn-soft px-3 py-2 text-sm text-warn">Your references changed since this pack was built. Rebuild to include them.</p>}

        {pack && form && (
          <>
            <Textarea aria-label="Summary" rows={2} value={form.summary} disabled={!editable} onChange={(e) => setForm({ ...form, summary: e.target.value })} className="text-sm" />

            <StyleTestShots projectId={projectId} pack={latest!} onChanged={refresh} />
            {latest!.styleRefs.length > 0 && <p className="-mt-2 text-xs text-fg-3">Reference frames are a style signal only, never content to copy.</p>}

            <div className="grid gap-3 md:grid-cols-2">
              <Section title="Visual style" icon="image">
                <div className="space-y-1">
                  <Row label="Medium" value={pack.medium} />
                  <Row label="Rendering" value={pack.visual.rendering} />
                  <Row label="Lighting" value={pack.visual.lighting} />
                  <Row label="Colour grade" value={pack.visual.colourGrade} />
                  <Row label="Camera" value={pack.visual.camera} />
                  <Row label="Settings" value={pack.visual.environments} />
                  <Row label="Texture" value={pack.visual.texture} />
                </div>
              </Section>
              <Section title="Characters" icon="user">
                {pack.characters.present ? <Row label="Design language" value={pack.characters.designLanguage} /> : <p className="text-sm text-fg-3">No characters in the references.</p>}
                <label className="mt-2 block text-xs text-fg-3">Our original character (never a copy of one in the references)</label>
                <Textarea rows={2} value={form.characterBrief} disabled={!editable} placeholder="None" onChange={(e) => setForm({ ...form, characterBrief: e.target.value })} className="mt-1 text-sm" />
              </Section>
              <Section title="Screen design" icon="columns">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-fg-3">Captions</span>
                    <Select aria-label="Caption style" className="h-8 w-auto py-0 text-sm" value={form.captionStyle} disabled={!editable} onChange={(e) => setForm({ ...form, captionStyle: e.target.value as CaptionStyle })}>
                      {CAPTION_STYLES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                    </Select>
                    <CaptionSample style={form.captionStyle} />
                  </div>
                  <Row label="Text" value={`${pack.graphics.typography.weight} · ${pack.graphics.typography.case} case · ${pack.graphics.typography.fontClass}${pack.graphics.textPlacement ? ` · ${pack.graphics.textPlacement}` : ''}`} />
                  <div className="text-sm"><span className="text-fg-3">Overlays: </span></div>
                  <div className="flex flex-wrap gap-1.5">
                    {STYLE_OVERLAYS.map((o) => {
                      const on = form.overlays.includes(o);
                      return (
                        <button key={o} type="button" disabled={!editable} aria-pressed={on}
                          onClick={() => setForm({ ...form, overlays: on ? form.overlays.filter((x) => x !== o) : [...form.overlays, o] })}
                          className={cx('rounded-full border px-2 py-0.5 text-xs', on ? 'border-accent bg-accent-soft text-fg' : 'border-line text-fg-3', editable && 'hover:border-accent')}>
                          {OVERLAY_LABEL[o]}
                        </button>
                      );
                    })}
                  </div>
                  <div className="text-sm"><span className="text-fg-3">Transitions: </span></div>
                  <Chips items={pack.graphics.transitions} />
                  <Row label="Motion" value={pack.graphics.motionEasing} />
                </div>
              </Section>
              <Section title="Mix and pace" icon="pulse">
                <div className="space-y-2 text-sm">
                  {pack.source !== 'ai' ? (
                    // A measurements-only pack has no real read of the mix, and generation ignores it (look.ts graphicScenes).
                    <p className="text-xs text-fg-3">Picture / graphic mix: not read (needs a vision-capable AI provider). Videos keep the project&apos;s video mode.</p>
                  ) : (
                  <div>
                    <div className="mb-1 flex justify-between text-xs text-fg-3"><span>Picture scenes {Math.round(pack.mix.visualShare * 100)}%</span><span>Graphic scenes {100 - Math.round(pack.mix.visualShare * 100)}%</span></div>
                    <div className="h-2 overflow-hidden rounded-full bg-surface-3"><div className="h-full bg-accent" style={{ width: `${Math.round(pack.mix.visualShare * 100)}%` }} /></div>
                  </div>
                  )}
                  <Row label="Pace" value={pack.pace.shotSecondsMedian ? `a cut every ${pack.pace.shotSecondsMedian} s${pack.pace.energy ? ` · ${pack.pace.energy}` : ''}` : pack.pace.energy} />
                  <Row label="Hook" value={human(pack.hook.kind)} />
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-fg-3">Music</span>
                    <Select aria-label="Music mood" className="h-8 w-auto py-0 text-sm" value={form.musicMood} disabled={!editable} onChange={(e) => setForm({ ...form, musicMood: e.target.value as Form['musicMood'] })}>
                      {MOODS.map((m) => <option key={m} value={m}>{MOOD_LABEL[m]}</option>)}
                    </Select>
                    <span className="text-xs text-fg-3">energy {Math.round(pack.music.energy * 100)}%</span>
                  </div>
                </div>
              </Section>
              <Section title="Graphic scenes" icon="layers" className="md:col-span-2">
                <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                  {MOTION_PRESET_IDS.map((id) => {
                    const v = form.presets[id] ?? 0;
                    const share = presetTotal ? Math.round((v / presetTotal) * 100) : 0;
                    return (
                      <label key={id} className="flex items-center gap-3 text-sm">
                        <span className="w-32 shrink-0 text-fg-2">{PRESET_LABEL[id]}</span>
                        <input type="range" min={0} max={100} step={5} value={v} disabled={!editable} aria-label={`${PRESET_LABEL[id]} weight`}
                          onChange={(e) => setForm({ ...form, presets: { ...form.presets, [id]: Number(e.target.value) } })} className="flex-1 accent-[var(--accent)]" />
                        <span className="w-10 text-right tabular-nums text-fg-3">{share}%</span>
                      </label>
                    );
                  })}
                </div>
              </Section>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <label className="block text-sm"><span className="text-fg-3">Image style prompt</span>
                <Textarea rows={4} value={form.stylePrompt} disabled={!editable} onChange={(e) => setForm({ ...form, stylePrompt: e.target.value })} className="mt-1 text-sm" /></label>
              <label className="block text-sm"><span className="text-fg-3">Avoid</span>
                <Textarea rows={4} value={form.negativePrompt} disabled={!editable} onChange={(e) => setForm({ ...form, negativePrompt: e.target.value })} className="mt-1 text-sm" /></label>
            </div>

            {(pack.gaps.length > 0 || pack.conflicts.length > 0) && (
              <div className="grid gap-3 md:grid-cols-2">
                {pack.gaps.length > 0 && <Section title="What we cannot reproduce" icon="alert"><ul className="list-disc space-y-1 pl-5 text-sm text-fg-2">{pack.gaps.map((g) => <li key={g}>{g}</li>)}</ul></Section>}
                {pack.conflicts.length > 0 && <Section title="Where the references differ" icon="info"><ul className="list-disc space-y-1 pl-5 text-sm text-fg-2">{pack.conflicts.map((g) => <li key={g}>{g}</li>)}</ul></Section>}
              </div>
            )}

            {editable && (
              <div className="flex flex-wrap items-center gap-3">
                <Button disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save changes'}</Button>
                {dirty && <Button variant="ghost" onClick={() => setForm(base)}>Reset</Button>}
                {latest?.editedAt && !dirty && <span className="text-xs text-fg-3">Edited {new Date(latest.editedAt).toLocaleString()}</span>}
                <ErrorBanner error={save.error} />
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
