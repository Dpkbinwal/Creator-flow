'use client';
// docs/29 §7 V6: the scene asset library. On the client page: the client's recurring characters, settings and props
// (a description, an optional reference picture from the Media Library, a licence note; one character can be the main
// character). On each storyboard scene: which of them the scene shows. New storyboards tag scenes by name; the image
// step puts each one's description and reference picture into the scene's image, so they look the same every time.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { SCENE_ENTITY_KINDS, SCENE_ENTITY_LABEL, type MediaItemView, type SceneEntityKind, type SceneEntityView, type StoryboardView } from '@cf/shared';
import { api, ApiError } from '../lib/api';
import { confirmDialog } from './confirm';
import { Dialog } from './dialog';
import { Icon, type IconName } from './icons';
import { cx } from './list-kit';
import { Badge, Button, Card, ErrorBanner, Field, Input, Skeleton, Textarea } from './ui';

const KIND_ICON: Record<SceneEntityKind, IconName> = { character: 'user', setting: 'building', prop: 'layers' };
const KIND_HINT: Record<SceneEntityKind, string> = {
  character: 'A person or mascot who appears again and again (a presenter, a founder, a cartoon chef).',
  setting: 'A place scenes return to (the shop floor, a kitchen, the studio).',
  prop: 'An object that must look right (the product, the packaging, a logo mug).',
};
const PLURAL: Record<SceneEntityKind, string> = { character: 'Characters', setting: 'Settings', prop: 'Props' };
const libraryKey = (clientId: string) => ['scene-library', clientId] as const;

export function useSceneLibrary(clientId: string | null | undefined) {
  return useQuery({
    queryKey: libraryKey(clientId ?? ''),
    queryFn: async () => (await api<{ items: SceneEntityView[] }>(`/clients/${clientId}/library`)).data.items,
    enabled: !!clientId,
  });
}

// ───────────────────────── client page ─────────────────────────

export function SceneLibraryCard({ clientId, clientName, readOnly }: { clientId: string; clientName: string; readOnly?: boolean }) {
  const qc = useQueryClient();
  const library = useSceneLibrary(clientId);
  const [editing, setEditing] = useState<SceneEntityView | 'new' | null>(null);
  const archive = useMutation({
    mutationFn: (id: string) => api(`/library/${id}`, { method: 'DELETE' }),
    onSettled: () => void qc.invalidateQueries({ queryKey: libraryKey(clientId) }),
  });
  const items = library.data ?? [];
  const groups = SCENE_ENTITY_KINDS.map((k) => ({ kind: k, items: items.filter((e) => e.kind === k) })).filter((g) => g.items.length);

  return (
    <Card id="scene-library" className="scroll-mt-6 overflow-hidden" data-testid="scene-library">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div>
          <h2 className="font-semibold tracking-tight">Scene library</h2>
          <p className="text-sm text-fg-3">Characters, places and products that should look the same in every {clientName} video.</p>
        </div>
        {!readOnly && <Button className="h-8 text-sm" onClick={() => setEditing('new')}><Icon name="plus" className="h-4 w-4" />Add</Button>}
      </div>
      <ErrorBanner error={library.error ?? archive.error} />
      {library.isLoading ? (
        <div className="space-y-2 p-5">{[0, 1].map((i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : !items.length ? (
        <div className="px-5 py-8 text-center">
          <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-fg-3"><Icon name="users" className="h-5 w-5" /></span>
          <p className="mt-3 font-medium">Nothing in the library yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-fg-2">
            Add the presenter, the shop or the product once. Storyboards pick them up by name, and every scene that shows them uses the same description and reference picture.
          </p>
          {!readOnly && <Button className="mt-4" onClick={() => setEditing('new')}><Icon name="plus" className="h-4 w-4" />Add the first one</Button>}
        </div>
      ) : (
        <div className="divide-y divide-line">
          {groups.map((g) => (
            <section key={g.kind} aria-label={PLURAL[g.kind]} className="px-5 py-3">
              <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-fg-3"><Icon name={KIND_ICON[g.kind]} className="h-3.5 w-3.5" />{PLURAL[g.kind]}</h3>
              <ul className="grid gap-2 sm:grid-cols-2">
                {g.items.map((e) => (
                  <li key={e.id} className="flex gap-3 rounded-ctl border border-line p-2.5" data-testid="library-item">
                    <Thumb entity={e} />
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-medium">{e.name}</span>
                        {e.isDefault && <Badge tone="ok">Main character</Badge>}
                      </p>
                      <p className="line-clamp-2 text-sm text-fg-2">{e.description}</p>
                      <p className="mt-1 text-xs text-fg-3">
                        {e.sceneCount ? `In ${e.sceneCount} scene${e.sceneCount === 1 ? '' : 's'}` : 'Not used yet'}
                        {e.aliases.length ? ` · also “${e.aliases.join('”, “')}”` : ''}
                        {e.licence ? ` · ${e.licence}` : ''}
                      </p>
                    </div>
                    {!readOnly && (
                      <div className="flex shrink-0 flex-col gap-1">
                        <Button variant="ghost" className="h-7 px-2 text-xs" aria-label={`Edit ${e.name}`} onClick={() => setEditing(e)}><Icon name="pen" className="h-3.5 w-3.5" /></Button>
                        <Button
                          variant="ghost" className="h-7 px-2 text-xs" aria-label={`Archive ${e.name}`} disabled={archive.isPending}
                          onClick={async () => {
                            if (await confirmDialog({ title: `Archive ${e.name}?`, body: 'New storyboards stop using it. Storyboards that already use it keep it.', confirmLabel: 'Archive', tone: 'warn' })) archive.mutate(e.id);
                          }}
                        ><Icon name="trash" className="h-3.5 w-3.5" /></Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {editing && <EntityDialog clientId={clientId} entity={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function Thumb({ entity, small }: { entity: { kind: SceneEntityKind; referenceUrl: string | null; name: string }; small?: boolean }) {
  const size = small ? 'h-6 w-6' : 'h-14 w-14';
  return entity.referenceUrl
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={entity.referenceUrl} alt="" className={cx(size, 'shrink-0 rounded-[8px] object-cover')} />
    : <span className={cx(size, 'grid shrink-0 place-items-center rounded-[8px] bg-surface-2 text-fg-3')}><Icon name={KIND_ICON[entity.kind]} className={small ? 'h-3.5 w-3.5' : 'h-5 w-5'} /></span>;
}

interface Form { kind: SceneEntityKind; name: string; aliases: string; description: string; referenceAssetId: string | null; licence: string; isDefault: boolean }

function EntityDialog({ clientId, entity, onClose }: { clientId: string; entity: SceneEntityView | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<Form>(() => ({
    kind: entity?.kind ?? 'character', name: entity?.name ?? '', aliases: entity?.aliases.join(', ') ?? '', description: entity?.description ?? '',
    referenceAssetId: entity?.referenceAssetId ?? null, licence: entity?.licence ?? '', isDefault: entity?.isDefault ?? false,
  }));
  const [picking, setPicking] = useState(false);
  const aliases = f.aliases.split(',').map((x) => x.trim()).filter(Boolean);
  const save = useMutation({
    mutationFn: async () => {
      const body = { name: f.name.trim(), aliases, description: f.description.trim(), referenceAssetId: f.referenceAssetId, licence: f.licence.trim() || null, isDefault: f.kind === 'character' ? f.isDefault : false };
      return entity
        ? (await api<SceneEntityView>(`/library/${entity.id}`, { method: 'PATCH', body })).data
        : (await api<SceneEntityView>(`/clients/${clientId}/library`, { method: 'POST', body: { kind: f.kind, ...body } })).data;
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: libraryKey(clientId) }); onClose(); },
  });
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const media = useQuery({
    queryKey: ['media', 'library-reference'],
    queryFn: async () => (await api<{ items: MediaItemView[] }>('/media?limit=100')).data.items.filter((m) => m.mime.startsWith('image/') && !['thumbnail', 'preview'].includes(m.kind)),
    enabled: picking || !!f.referenceAssetId,
  });
  const current = media.data?.find((m) => m.id === f.referenceAssetId) ?? null;

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={entity ? `Edit ${entity.name}` : 'Add to the scene library'}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={save.isPending || !f.name.trim() || f.description.trim().length < 10} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : entity ? 'Save' : 'Add'}</Button>
        </>
      )}
    >
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {!entity && (
          <div role="radiogroup" aria-label="What is it?" className="grid gap-2 sm:grid-cols-3">
            {SCENE_ENTITY_KINDS.map((k) => (
              <button
                key={k} type="button" role="radio" aria-checked={f.kind === k} onClick={() => setF({ ...f, kind: k, isDefault: k === 'character' && f.isDefault })}
                className={cx('rounded-ctl border p-3 text-left transition-colors', f.kind === k ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2')}
              >
                <span className="flex items-center gap-2 font-medium"><Icon name={KIND_ICON[k]} />{SCENE_ENTITY_LABEL[k]}</span>
                <span className="mt-1 block text-xs text-fg-3">{KIND_HINT[k]}</span>
              </button>
            ))}
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" error={errors.name}>
            <Input value={f.name} maxLength={60} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={f.kind === 'character' ? 'e.g. Maya' : f.kind === 'setting' ? 'e.g. The bakery' : 'e.g. Cold brew bottle'} />
          </Field>
          <Field label="Also called (optional)" hint="Comma separated. Scenes that use any of these words get it too." error={errors.aliases}>
            <Input value={f.aliases} onChange={(e) => setF({ ...f, aliases: e.target.value })} placeholder={f.kind === 'setting' ? 'shop, café' : 'presenter, host'} />
          </Field>
        </div>
        <Field label="What it looks like" hint="This is added to the image prompt of every scene that shows it. Be specific about what must stay the same." error={errors.description}>
          <Textarea rows={3} maxLength={600} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })}
            placeholder={f.kind === 'character' ? 'Early 30s, short curly black hair, round glasses, mustard cardigan over a white tee, warm smile.' : f.kind === 'setting' ? 'Small bakery, white subway tiles, wooden counter, chalkboard menu, warm morning light.' : 'Matte black 500 ml glass bottle, kraft paper label with a hand-drawn bean.'} />
        </Field>
        <div>
          <p className="mb-1 text-sm font-medium text-fg-2">Reference picture (optional)</p>
          <div className="flex flex-wrap items-center gap-3">
            {f.referenceAssetId ? (
              // eslint-disable-next-line @next/next/no-img-element
              current ? <img src={current.thumbUrl ?? current.url} alt="Reference" className="h-16 w-16 rounded-[8px] object-cover" /> : <span className="grid h-16 w-16 place-items-center rounded-[8px] bg-surface-2 text-fg-3"><Icon name="image" /></span>
            ) : <span className="text-sm text-fg-3">None. {f.kind === 'character' ? 'The first video that needs one draws a character sheet and keeps it here.' : 'The description is used on its own.'}</span>}
            <Button type="button" variant="ghost" className="h-8 text-sm" onClick={() => setPicking((x) => !x)}>{picking ? 'Close' : f.referenceAssetId ? 'Change' : 'Choose from the Media Library'}</Button>
            {f.referenceAssetId && <Button type="button" variant="ghost" className="h-8 text-sm" onClick={() => setF({ ...f, referenceAssetId: null })}>Remove</Button>}
          </div>
          {errors.referenceAssetId && <p className="mt-1 text-sm text-bad">{errors.referenceAssetId}</p>}
          {picking && (
            <div className="mt-2 rounded-ctl border border-line-2 p-2">
              {media.isLoading && <p className="text-sm text-fg-3">Loading pictures…</p>}
              {media.data && !media.data.length && <p className="text-sm text-fg-3">No pictures yet. Upload one in the Media Library first.</p>}
              <ul className="grid max-h-56 grid-cols-4 gap-2 overflow-y-auto sm:grid-cols-6" aria-label="Pictures">
                {media.data?.map((m) => (
                  <li key={m.id}>
                    <button type="button" aria-pressed={f.referenceAssetId === m.id} aria-label={m.name ?? 'Picture'} onClick={() => { setF({ ...f, referenceAssetId: m.id }); setPicking(false); }}
                      className={cx('block aspect-square w-full overflow-hidden rounded-[6px] border-2', f.referenceAssetId === m.id ? 'border-accent' : 'border-transparent hover:border-line-2')}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={m.thumbUrl ?? m.url} alt="" loading="lazy" className="h-full w-full object-cover" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Licence or source (optional)" hint="Who owns the look: “Client’s own photo”, “Model release on file”." error={errors.licence}>
            <Input value={f.licence} maxLength={200} onChange={(e) => setF({ ...f, licence: e.target.value })} />
          </Field>
          {f.kind === 'character' && (
            <label className="flex items-start gap-2 self-end pb-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={f.isDefault} onChange={(e) => setF({ ...f, isDefault: e.target.checked })} />
              <span><span className="font-medium">Main character.</span> <span className="text-fg-3">Every scene with a character shows this one, instead of a new face per video.</span></span>
            </label>
          )}
        </div>
        <ErrorBanner error={save.error && !Object.keys(errors).length ? save.error : null} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

// ───────────────────────── storyboard scene ─────────────────────────

/** The scene's library entities as chips, and a checklist to change them (saves a new storyboard version). */
export function SceneEntities({ sceneId, sceneNo, clientId, entities, onSaved, readOnly }: {
  sceneId: string; sceneNo: number; clientId: string | null | undefined; entities: StoryboardView['scenes'][number]['entities'];
  onSaved: (v: StoryboardView) => void; readOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const library = useSceneLibrary(open ? clientId : null);
  const [picked, setPicked] = useState<string[]>(() => entities.map((e) => e.id));
  const save = useMutation({
    mutationFn: async () => (await api<StoryboardView>(`/scenes/${sceneId}`, { method: 'PATCH', body: { entityIds: picked } })).data,
    onSuccess: (v) => { onSaved(v); setOpen(false); },
  });
  const same = useMemo(() => picked.length === entities.length && picked.every((id) => entities.some((e) => e.id === id)), [picked, entities]);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id].slice(0, 8)));

  return (
    <div data-testid={`scene-${sceneNo}-entities`}>
      <p className="mb-1 flex items-center justify-between text-xs text-fg-3">
        In this scene
        {!readOnly && clientId && <button type="button" className="hover:text-fg" onClick={() => { setPicked(entities.map((e) => e.id)); setOpen((x) => !x); save.reset(); }}>{open ? 'Close' : 'Change'}</button>}
      </p>
      {entities.length ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={`Scene ${sceneNo} library items`}>
          {entities.map((e) => (
            <li key={e.id} className={cx('flex items-center gap-1.5 rounded-full border border-line py-0.5 pl-0.5 pr-2.5 text-sm', e.archived && 'opacity-60')}>
              <Thumb entity={e} small />
              <span>{e.name}</span>
              {e.archived && <span className="text-xs text-fg-3">(archived)</span>}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-fg-3">No library items. {readOnly || !clientId ? '' : 'Use “Change” to add a character, place or product from the client’s library.'}</p>}
      {open && (
        <div className="mt-2 space-y-2 rounded-ctl border border-line-2 p-3" role="group" aria-label={`Library items for scene ${sceneNo}`}>
          {library.isLoading && <p className="text-sm text-fg-3">Loading the library…</p>}
          {library.data && !library.data.length && <p className="text-sm text-fg-3">This client’s scene library is empty. Add characters, places and products on the client page.</p>}
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {library.data?.map((e) => (
              <li key={e.id}>
                <label className={cx('flex cursor-pointer items-center gap-2 rounded-ctl border p-2', picked.includes(e.id) ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2')}>
                  <input type="checkbox" checked={picked.includes(e.id)} onChange={() => toggle(e.id)} />
                  <Thumb entity={e} small />
                  <span className="min-w-0"><span className="block truncate text-sm font-medium">{e.name}</span><span className="block text-xs text-fg-3">{SCENE_ENTITY_LABEL[e.kind]}</span></span>
                </label>
              </li>
            ))}
          </ul>
          <ErrorBanner error={library.error ?? save.error} />
          <div className="flex gap-2">
            <Button type="button" className="h-8 text-sm" disabled={same || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save'}</Button>
            <Button type="button" variant="ghost" className="h-8 text-sm" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}
