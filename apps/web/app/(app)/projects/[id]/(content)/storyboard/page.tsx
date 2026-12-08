'use client';
// Storyboard Studio (FR-SB-01..03, prototype VIEWS.storyboard): one card per scene with duration, prompt, camera,
// movement, transition, character flag and video-mode override; total vs script length (±0.5 s); stale warning;
// edit one scene inline (PATCH) or regenerate one scene with guidance. Either makes a new storyboard version.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { CAMERAS, MOVEMENTS, PatchSceneBody, TRANSITIONS, VIDEO_MODE_OVERRIDES } from '@cf/shared';
import { cx, Facts, Note, NotGenerated, RegenerateButton, SimulatedHint, Skeleton } from '../../../../../../components/content';
import { Icon } from '../../../../../../components/icons';
import { SceneAssetPicker, useClearSceneAsset } from '../../../../../../components/scene-asset';
import { SceneEntities } from '../../../../../../components/scene-library';
import { Counter } from '../../../../../../components/script';
import { Badge, Button, Card, ErrorBanner, Input, MODE_LABEL, PageHeader, Select, Textarea } from '../../../../../../components/ui';
import { api, type SceneView, type StoryboardView } from '../../../../../../lib/api';
import { ck, fmtClock, fmtSec, fmtWhen, useProject, useRunFor, useSimulation, useStoryboard, useUnsavedGuard } from '../../../../../../lib/content';
import { useScope } from '../../../../../../lib/video-scope';

const TOLERANCE_MS = 500;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
/** 4500 → "0:04.5" for scene ranges. */
const stamp = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}${ms % 1000 ? `.${Math.round((ms % 1000) / 100)}` : ''}`;

export default function StoryboardStudio() {
  const { id } = useParams<{ id: string }>();
  const story = useStoryboard(id);
  const sb = story.data;
  const project = useProject(id);
  const { run } = useRunFor(id, 'story');
  const simulation = useSimulation();
  const [editing, setEditing] = useState<Set<number>>(new Set());
  useUnsavedGuard(editing.size > 0, 'You are editing a scene. Leave without saving it?');

  const header = (
    <PageHeader
      title="Storyboard Studio"
      subtitle="The script split into scenes with prompts, camera direction and transitions. Edit or regenerate any scene on its own; the other scenes stay as they are."
      actions={sb ? <RegenerateButton projectId={id} node="story" run={run} label="Regenerate storyboard" what="the whole storyboard" examples="e.g. More close-ups; warmer, documentary style." /> : undefined}
    />
  );

  if (story.isLoading) return <>{header}<Skeleton count={4} className="h-72" /></>;
  if (story.error && !sb) return <>{header}<ErrorBanner error={story.error} /></>;
  if (!sb) {
    return (
      <>
        {header}
        <NotGenerated
          projectId={id}
          node="story"
          title="No storyboard yet"
          body="The Storyboard step turns each script scene into a shot: duration, image/video prompt, camera, movement and transition. “Script + voiceover only” runs skip it; use the full pipeline or “Bring your own topic”."
        />
      </>
    );
  }

  const offMs = sb.totalMs - sb.scriptMs;
  const lengthOk = Math.abs(offMs) <= TOLERANCE_MS;
  const starts = sb.scenes.reduce<number[]>((acc, s, i) => [...acc, i ? acc[i - 1] + sb.scenes[i - 1].durationMs : 0], []);
  const charScenes = sb.scenes.filter((s) => s.hasCharacter).map((s) => s.sceneNo);
  const setEdit = (n: number, on: boolean) => setEditing((prev) => { const next = new Set(prev); if (on) next.add(n); else next.delete(n); return next; });

  return (
    <>
      {header}
      <div className="space-y-3">
        {sb.stale && (
          <Note tone="warn" icon="alert" label="Storyboard out of date" action={<RegenerateButton projectId={id} node="story" run={run} label="Regenerate storyboard" what="the storyboard from the latest script" />}>
            <b className="font-medium text-fg">The script changed after this storyboard was made.</b> It was built from script v{sb.scriptVersion}. Regenerate it so the scenes match the current script.
          </Note>
        )}
      </div>

      <Card className="mt-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
          <Stat label="Scenes" value={String(sb.scenes.length)} />
          <Stat label="Total" value={fmtClock(sb.totalMs)} hint={`script ${fmtClock(sb.scriptMs)}`} />
          <div className="min-w-[200px] flex-1">
            <p className="text-xs text-fg-3">Length check</p>
            <p className={cx('text-base', lengthOk ? 'text-ok' : 'text-warn')}>
              {lengthOk ? 'Scenes add up to the script length (±0.5 s)' : `Scenes are ${fmtSec(Math.abs(offMs))} ${offMs > 0 ? 'longer' : 'shorter'} than the script; adjust durations to within ±0.5 s`}
            </p>
          </div>
          <Stat label="Version" value={`v${sb.version}`} hint={`${sb.versions} in total`} />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-3">
          <span>Style: <span className="text-fg-2">{sb.style}</span></span>
          <span>· From script v{sb.scriptVersion}</span>
          <span>· {fmtWhen(sb.createdAt)}</span>
          {simulation && <SimulatedHint />}
        </div>
        {/* Timeline: each scene's share of the video. Click to jump to its card. */}
        <ol className="mt-4 flex h-9 w-full overflow-hidden rounded-ctl border border-line" aria-label="Scene timeline">
          {sb.scenes.map((s, i) => (
            <li key={s.sceneNo} style={{ flexGrow: s.durationMs, flexBasis: 0 }} className="min-w-0">
              <a
                href={`#scene-${s.sceneNo}`}
                title={`Scene ${s.sceneNo}: ${stamp(starts[i])}–${stamp(starts[i] + s.durationMs)}`}
                className={cx('flex h-full items-center justify-center border-r border-line px-1 font-mono text-xs text-fg-2 hover:bg-accent-soft hover:text-fg', i % 2 ? 'bg-surface-2' : 'bg-surface-3', s.hasCharacter && 'border-b-2 border-b-accent')}
              >
                <span className="truncate">{s.sceneNo}</span>
                <span className="sr-only">Scene {s.sceneNo}, {fmtSec(s.durationMs)}</span>
              </a>
            </li>
          ))}
        </ol>
        {charScenes.length > 0 && <p className="mt-1.5 text-xs text-fg-3"><span className="mr-1 inline-block h-0.5 w-3 bg-accent align-middle" />Underlined scenes show the character.</p>}
      </Card>

      {sb.character && (
        <Card className="mt-4 flex gap-4 p-4 sm:p-5">
          {sb.characterRef
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={sb.characterRef.url} alt="Character reference image" className="h-20 w-[45px] shrink-0 rounded-card object-cover" />
            : <span className="grid h-12 w-12 shrink-0 place-items-center rounded-card bg-accent-soft text-accent" aria-hidden><Icon name="user" className="h-6 w-6" /></span>}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">Consistent character</h2>
              <Badge tone="ok">Reused across scenes</Badge>
              {charScenes.length > 0 && <span className="text-sm text-fg-3">Scenes {charScenes.join(', ')}</span>}
            </div>
            <p className="mt-1 text-base text-fg-2">{sb.character.description}</p>
            <p className="mt-1 text-xs text-fg-3">
              {sb.characterRef
                ? 'This description and its reference image are attached to every scene flagged as a character scene.'
                : 'This description is attached to every character scene. The reference image is made by the first Image step that needs it.'}
            </p>
          </div>
        </Card>
      )}

      <ul className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2" aria-label="Scenes">
        {sb.scenes.map((s, i) => (
          <SceneCard
            key={s.sceneNo}
            projectId={id}
            scene={s}
            start={starts[i]}
            projectMode={project.data?.data.videoMode}
            clientId={project.data?.data.clientId}
            editing={editing.has(s.sceneNo)}
            onEditing={(on) => setEdit(s.sceneNo, on)}
          />
        ))}
      </ul>
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <p className="text-xs text-fg-3">{label}</p>
      <p className="font-mono text-md">{value}{hint && <span className="ml-1.5 font-sans text-xs text-fg-3">{hint}</span>}</p>
    </div>
  );
}

type Form = { prompt: string; seconds: string; camera: string; movement: string; transition: string; hasCharacter: boolean; videoModeOverride: string };
const toForm = (s: SceneView): Form => ({
  prompt: s.prompt, seconds: String(s.durationMs / 1000), camera: s.camera, movement: s.movement, transition: s.transition,
  hasCharacter: s.hasCharacter, videoModeOverride: s.videoModeOverride ?? '',
});

function SceneCard({ projectId, scene: s, start, projectMode, clientId, editing, onEditing }: {
  projectId: string; scene: SceneView; start: number; projectMode?: string; clientId?: string; editing: boolean; onEditing: (on: boolean) => void;
}) {
  const qc = useQueryClient();
  const scope = useScope(projectId);
  const [form, setForm] = useState<Form>(() => toForm(s));
  const [regenOpen, setRegenOpen] = useState(false);
  const [guidance, setGuidance] = useState('');
  const [flash, setFlash] = useState<string | null>(null);
  const [libOpen, setLibOpen] = useState(false);

  const done = (v: StoryboardView, msg: string) => {
    qc.setQueryData(ck.storyboard(scope.sid), v);
    setFlash(`${msg} Storyboard v${v.version}.`);
  };
  const clearAsset = useClearSceneAsset(s.id, (v) => done(v, `Scene ${s.sceneNo} generates its own visual again.`));
  const patch = useMutation({
    mutationFn: async (body: Record<string, unknown>) => (await api<StoryboardView>(`/scenes/${s.id}`, { method: 'PATCH', body })).data,
    onSuccess: (v) => { done(v, `Scene ${s.sceneNo} saved.`); onEditing(false); },
  });
  const regen = useMutation({
    mutationFn: async () => (await api<StoryboardView>(`/scenes/${s.id}/regenerate`, { method: 'POST', body: guidance.trim() ? { guidance: guidance.trim() } : {} })).data,
    onSuccess: (v) => { done(v, `Scene ${s.sceneNo} regenerated; the other scenes are unchanged.`); setRegenOpen(false); setGuidance(''); },
  });

  // Only the fields that changed are sent.
  const seconds = Number(form.seconds);
  const changes: Record<string, unknown> = {};
  if (form.prompt !== s.prompt) changes.prompt = form.prompt;
  if (Number.isFinite(seconds) && Math.round(seconds * 1000) !== s.durationMs) changes.durationMs = Math.round(seconds * 1000);
  if (form.camera !== s.camera) changes.camera = form.camera;
  if (form.movement !== s.movement) changes.movement = form.movement;
  if (form.transition !== s.transition) changes.transition = form.transition;
  if (form.hasCharacter !== s.hasCharacter) changes.hasCharacter = form.hasCharacter;
  if ((form.videoModeOverride || null) !== s.videoModeOverride) changes.videoModeOverride = form.videoModeOverride || null;
  const check = PatchSceneBody.safeParse(changes);
  const errors: Record<string, string> = {};
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 30) errors.durationMs = 'Between 1 and 30 seconds.';
  if (!check.success) for (const i of check.error.issues) if (i.path[0] && !errors[String(i.path[0])]) errors[String(i.path[0])] = i.path[0] === 'prompt' ? 'Between 10 and 800 characters.' : i.message;
  const nothing = Object.keys(changes).length === 0;
  const busy = patch.isPending || regen.isPending || clearAsset.isPending;
  const formId = `scene-${s.sceneNo}-form`;

  const startEdit = () => { setForm(toForm(s)); setFlash(null); patch.reset(); onEditing(true); };

  return (
    <li id={`scene-${s.sceneNo}`} className={cx('relative flex scroll-mt-6 flex-col overflow-hidden rounded-card border bg-surface', editing ? 'border-accent' : 'border-line')}>
      {/* Frame placeholder: caption as it will sit on screen. Images arrive with the image step. */}
      <div className="relative flex h-28 flex-col justify-between overflow-hidden bg-surface-3 px-3 py-2.5">
        {s.asset && (s.asset.kind === 'image'
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={s.asset.url} alt="" className="absolute inset-0 h-full w-full object-cover opacity-80" />
          : <video src={s.asset.url} muted playsInline preload="metadata" className="absolute inset-0 h-full w-full object-cover opacity-80" />)}
        <div className="relative flex items-center justify-between gap-2 font-mono text-xs text-fg-2">
          <span className="font-medium text-fg">SCENE {s.sceneNo}</span>
          <span>{stamp(start)}–{stamp(start + s.durationMs)}</span>
        </div>
        <p className="relative self-center rounded-[6px] bg-black/60 px-2 py-0.5 text-center text-sm font-medium text-white">{s.caption}</p>
      </div>
      {busy && <div className="absolute inset-0 z-10 grid place-items-center bg-surface/70 text-sm text-fg-2" role="status">{regen.isPending ? 'Rewriting this scene…' : 'Saving…'}</div>}

      <div className="flex flex-1 flex-col gap-3 p-4">
        {editing ? (
          <form
            id={formId}
            aria-label={`Edit scene ${s.sceneNo}`}
            className="space-y-3"
            onSubmit={(e) => { e.preventDefault(); if (!nothing && !Object.keys(errors).length) patch.mutate(changes); }}
          >
            <label className="block">
              <span className="mb-1 flex justify-between text-sm font-medium text-fg-2">Image / video prompt<Counter n={form.prompt.length} max={800} /></span>
              <Textarea rows={4} value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} aria-invalid={!!errors.prompt || undefined} className={errors.prompt ? 'border-bad' : undefined} />
              {errors.prompt && <span className="mt-1 block text-sm text-bad">{errors.prompt}</span>}
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1 block text-sm font-medium text-fg-2">Duration (seconds)</span>
                <Input type="number" min={1} max={30} step={0.1} inputMode="decimal" value={form.seconds} onChange={(e) => setForm({ ...form, seconds: e.target.value })} aria-invalid={!!errors.durationMs || undefined} className={errors.durationMs ? 'border-bad' : undefined} />
                {errors.durationMs && <span className="mt-1 block text-sm text-bad">{errors.durationMs}</span>}
              </label>
              <SelectField label="Camera" value={form.camera} options={CAMERAS} onChange={(v) => setForm({ ...form, camera: v })} />
              <SelectField label="Movement" value={form.movement} options={MOVEMENTS} onChange={(v) => setForm({ ...form, movement: v })} />
              <SelectField label="Transition" value={form.transition} options={TRANSITIONS} onChange={(v) => setForm({ ...form, transition: v })} />
              <label className="col-span-2 block sm:col-span-1">
                <span className="mb-1 block text-sm font-medium text-fg-2">Video mode for this scene</span>
                <Select value={form.videoModeOverride} onChange={(e) => setForm({ ...form, videoModeOverride: e.target.value })}>
                  <option value="">Project default{projectMode ? ` (${MODE_LABEL[projectMode] ?? projectMode})` : ''}</option>
                  {VIDEO_MODE_OVERRIDES.map((m) => <option key={m} value={m}>{MODE_LABEL[m] ?? m}</option>)}
                </Select>
              </label>
              <label className="col-span-2 flex items-center gap-2 self-end pb-2 text-base sm:col-span-1">
                <input type="checkbox" checked={form.hasCharacter} onChange={(e) => setForm({ ...form, hasCharacter: e.target.checked })} />
                Character appears
              </label>
            </div>
            <ErrorBanner error={patch.error} />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={nothing || !!Object.keys(errors).length || busy}>{patch.isPending ? 'Saving…' : 'Save scene'}</Button>
              <Button type="button" variant="ghost" onClick={() => { onEditing(false); patch.reset(); }}>Cancel</Button>
              {nothing && <span className="self-center text-sm text-fg-3">No changes yet</span>}
            </div>
          </form>
        ) : (
          <>
            <Facts
              className="sm:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]"
              items={[
                ['Duration', <span key="d" className="font-mono">{fmtSec(s.durationMs)}</span>],
                ['Camera', cap(s.camera)],
                ['Movement', cap(s.movement)],
                ['Transition', cap(s.transition)],
                ['Character', s.hasCharacter ? 'Yes · uses the reference' : 'None'],
                ['Video mode', s.videoModeOverride ? `${MODE_LABEL[s.videoModeOverride] ?? s.videoModeOverride} (override)` : 'Project default'],
                ['Visual', s.asset ? `From the Media Library (${s.asset.kind === 'video' ? 'clip' : 'picture'})` : 'Generated'],
              ]}
            />
            <SceneEntities sceneId={s.id} sceneNo={s.sceneNo} clientId={clientId} entities={s.entities ?? []} onSaved={(v) => done(v, `Scene ${s.sceneNo}: library items saved.`)} />
            {libOpen && <SceneAssetPicker sceneId={s.id} sceneNo={s.sceneNo} currentId={s.asset?.id ?? null} onClose={() => setLibOpen(false)} onSaved={(v) => done(v, `Scene ${s.sceneNo} now uses the library item.`)} />}
            <ErrorBanner error={clearAsset.error} />
            <div>
              <p className="mb-1 flex items-center justify-between text-xs text-fg-3">
                Narration
                <Link href={scope.href('script')} className="hover:text-fg">Edit in Script Studio</Link>
              </p>
              <p className="text-base text-fg-2">{s.narration}</p>
            </div>
            <div>
              <p className="mb-1 text-xs text-fg-3">Image / video prompt</p>
              <p className="whitespace-pre-wrap rounded-ctl bg-surface-2 px-3 py-2 text-sm text-fg">{s.prompt}</p>
            </div>
            {regenOpen && (
              <form className="space-y-2 rounded-ctl border border-line-2 p-3" aria-label={`Regenerate scene ${s.sceneNo}`} onSubmit={(e) => { e.preventDefault(); regen.mutate(); }}>
                <label className="block">
                  <span className="mb-1 block text-sm font-medium text-fg-2">Guidance (optional)</span>
                  <Input value={guidance} maxLength={500} onChange={(e) => setGuidance(e.target.value)} placeholder="e.g. Show the product close up" />
                </label>
                <ErrorBanner error={regen.error} />
                <div className="flex gap-2">
                  <Button type="submit" disabled={busy}><Icon name="spark" className="h-3.5 w-3.5" />Regenerate scene</Button>
                  <Button type="button" variant="ghost" onClick={() => { setRegenOpen(false); regen.reset(); }}>Cancel</Button>
                </div>
              </form>
            )}
            {flash && <p role="status" className="text-sm text-ok">{flash}</p>}
            <div className="mt-auto flex flex-wrap gap-2 pt-1">
              <Button variant="secondary" className="h-8 text-sm" onClick={startEdit} disabled={busy} aria-label={`Edit scene ${s.sceneNo}`}><Icon name="pen" className="h-3.5 w-3.5" />Edit</Button>
              {!regenOpen && (
                <Button variant="ghost" className="h-8 text-sm" onClick={() => { setRegenOpen(true); setFlash(null); }} disabled={busy} aria-label={`Regenerate scene ${s.sceneNo}`}>
                  <Icon name="spark" className="h-3.5 w-3.5" />Regenerate
                </Button>
              )}
              {!libOpen && (
                <Button variant="ghost" className="h-8 text-sm" onClick={() => { setLibOpen(true); setFlash(null); }} disabled={busy} aria-label={`Use a library item for scene ${s.sceneNo}`}>
                  <Icon name="image" className="h-3.5 w-3.5" />{s.asset ? 'Change library item' : 'Use from library'}
                </Button>
              )}
              {s.asset && (
                <Button variant="ghost" className="h-8 text-sm text-fg-3" onClick={() => clearAsset.mutate()} disabled={busy} aria-label={`Generate scene ${s.sceneNo} again`}>
                  Back to generated
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </li>
  );
}

function SelectField({ label, value, options, onChange }: { label: string; value: string; options: readonly string[]; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-fg-2">{label}</span>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>{options.map((o) => <option key={o} value={o}>{cap(o)}</option>)}</Select>
    </label>
  );
}
