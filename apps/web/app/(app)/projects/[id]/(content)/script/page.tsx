'use client';
// Script Studio (FR-SCR-01..04, prototype VIEWS.script): edit hook/body/CTA and every scene, live word count and
// estimated length against the target (±10%), hook ≤ 3 s, banned words highlighted in place, save as a new version
// (optimistic concurrency via basedOnVersion → 412), compare any two versions, restore, unsaved-changes guard.
import { confirmDialog } from '../../../../../../components/confirm';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { estimateSpeechMs, languageDef, SaveScriptBody, SCRIPT_LANGUAGES } from '@cf/shared';
import { cx, DurationMeter, Note, NotGenerated, RegenerateButton, SimulatedHint, Skeleton } from '../../../../../../components/content';
import { Icon } from '../../../../../../components/icons';
import { bannedIn, bannedRegex, CompareDialog, Counter, HighlightArea, type CompareSide, type ScriptDraft } from '../../../../../../components/script';
import { Badge, Button, Card, ErrorBanner, Input, PageHeader, Select } from '../../../../../../components/ui';
import { api, ApiError, type BrandKit, type ScriptView } from '../../../../../../lib/api';
import { FactCheckPanel } from '../../../../../../components/fact-check';
import {
  ck, countWords, fmtClock, fmtSec, fmtWhen, scriptLangOf, useProject, useRunFor, useScripts, useSimulation, useUnsavedGuard, type ScriptLang,
} from '../../../../../../lib/content';
import { useScope } from '../../../../../../lib/video-scope';

const HOOK_MAX_MS = 3000;
const toDraft = (s: ScriptView): ScriptDraft => ({
  title: s.title, hook: s.hook, body: s.body, cta: s.cta, scenes: s.scenes.map(({ sceneNo, text, caption }) => ({ sceneNo, text, caption })),
});
const same = (a: ScriptDraft, b: ScriptDraft) => JSON.stringify(a) === JSON.stringify(b);
const LANG_LABEL: Record<string, string> = Object.fromEntries(SCRIPT_LANGUAGES.map((l) => [l.id, l.label]));

/**
 * Which text the server times. It is not in the contract, so we pick the candidate that reproduces the saved
 * version's estimate, and only ever add the difference our edits make. Unedited, the number is exactly the server's.
 */
type Spoken = (d: ScriptDraft) => string;
const CANDIDATES: Spoken[] = [
  (d) => [d.hook, d.body, d.cta].join(' '),
  (d) => d.scenes.map((s) => s.text).join(' '),
  (d) => [d.hook, ...d.scenes.map((s) => s.text), d.cta].join(' '),
];

export default function ScriptStudio() {
  const { id } = useParams<{ id: string }>();
  const scope = useScope(id);
  const qc = useQueryClient();
  const project = useProject(id);
  const p = project.data?.data;
  const [langPick, setLangPick] = useState<ScriptLang | null>(null);
  const lang: ScriptLang = langPick ?? scriptLangOf(p);
  const scripts = useScripts(id, lang);
  const current = scripts.data?.current ?? null;
  const versions = useMemo(() => [...(scripts.data?.versions ?? [])].sort((a, b) => b.version - a.version), [scripts.data]);
  const { run } = useRunFor(id, 'script');
  const simulation = useSimulation();
  const kit = useQuery({
    queryKey: ['brand-kit', p?.clientId],
    enabled: !!p?.clientId,
    queryFn: async () => {
      try { return await api<BrandKit>(`/clients/${p!.clientId}/brand-kit`); }
      catch (e) { if (e instanceof ApiError && e.status === 404) return null; throw e; }
    },
  });

  // The draft is edited locally; `base` is the saved version it started from.
  const [base, setBase] = useState<ScriptView | null>(null);
  const [draft, setDraft] = useState<ScriptDraft | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [compare, setCompare] = useState<{ a: CompareSide; b: CompareSide; key: number } | null>(null);
  const dirty = !!draft && !!base && !same(draft, toDraft(base));

  useEffect(() => {
    if (!current) { if (!dirty) { setBase(null); setDraft(null); } return; }
    if (!base || base.language !== current.language || (!dirty && base.id !== current.id)) { setBase(current); setDraft(toDraft(current)); }
  }, [current?.id, current?.language]);
  useUnsavedGuard(dirty);

  const newer = dirty && current && base && current.version > base.version ? current : null;

  // ───── checks ─────
  const banned = useMemo(() => bannedRegex([...(base?.bannedFound ?? []), ...(kit.data?.data.bannedWords ?? [])]), [base, kit.data]);
  const spoken = useMemo(() => {
    if (!base) return CANDIDATES[0];
    const d = toDraft(base);
    return CANDIDATES.map((f) => ({ f, err: Math.abs(estimateSpeechMs(f(d), base.language) - base.estDurationMs) })).sort((x, y) => x.err - y.err)[0].f;
  }, [base]);
  const est = useMemo(() => {
    if (!base || !draft) return null;
    const estMs = Math.max(0, base.estDurationMs + estimateSpeechMs(spoken(draft), lang) - estimateSpeechMs(spoken(toDraft(base)), lang));
    const hookMs = draft.hook === base.hook ? base.hookMs : estimateSpeechMs(draft.hook, lang);
    const all = [draft.title, draft.hook, draft.body, draft.cta, ...draft.scenes.flatMap((s) => [s.text, s.caption])].join('\n');
    const found = [...new Set(bannedIn(all, banned))];
    return { estMs, hookMs, words: countWords(spoken(draft)), found };
  }, [base, draft, spoken, lang, banned]);

  const validation = useMemo(() => {
    if (!draft || !base) return { ok: false, errors: {} as Record<string, string> };
    const r = SaveScriptBody.safeParse({ language: lang, basedOnVersion: base.version, ...draft });
    if (r.success) return { ok: true, errors: {} as Record<string, string> };
    const errors: Record<string, string> = {};
    for (const i of r.error.issues) {
      const k = i.path.join('.');
      if (!errors[k]) errors[k] = friendly(i.path, i.message, i.code);
    }
    return { ok: false, errors };
  }, [draft, base, lang]);

  // ───── mutations ─────
  const afterWrite = (v: ScriptView, msg: string) => {
    setBase(v);
    setDraft(toDraft(v));
    setFlash(msg);
    qc.invalidateQueries({ queryKey: ck.scripts(scope.sid, lang) });
    qc.invalidateQueries({ queryKey: ck.storyboard(scope.sid) });
    qc.invalidateQueries({ queryKey: ck.voice(scope.sid) });
  };
  const save = useMutation({
    mutationFn: async () => (await api<ScriptView>(`${scope.api}/scripts`, { method: 'POST', body: { language: lang, basedOnVersion: base!.version, ...draft! } })).data,
    onSuccess: (v) => afterWrite(v, `Saved as version ${v.version}.`),
  });
  const restore = useMutation({
    mutationFn: async (version: number) => (await api<ScriptView>(`${scope.api}/scripts/${version}/restore`, { method: 'POST', body: { language: lang } })).data,
    onSuccess: (v, from) => afterWrite(v, `Restored version ${from} as version ${v.version}.`),
  });
  const conflict = save.error instanceof ApiError && save.error.status === 412;
  const canSave = dirty && validation.ok && !save.isPending;

  useEffect(() => { if (dirty) setFlash(null); }, [dirty]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (canSave) save.mutate(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canSave, save]);

  const switchLang = async (l: ScriptLang) => {
    if (l === lang) return;
    if (dirty && !(await confirmDialog({ title: 'Switch language?', body: 'You have unsaved changes in this language. Switching discards them.', confirmLabel: 'Discard and switch', cancelLabel: 'Keep editing', tone: 'warn' }))) return;
    setBase(null); setDraft(null); setFlash(null); save.reset();
    setLangPick(l);
  };
  const doRestore = async (version: number) => {
    const body = `It is copied into a new version; nothing is deleted.${dirty ? ' Your unsaved edits will be discarded.' : ''}`;
    if (await confirmDialog({ title: `Restore version ${version}?`, body, confirmLabel: 'Restore', icon: 'history', tone: dirty ? 'warn' : 'default' })) restore.mutate(version);
  };
  const reloadLatest = async () => {
    save.reset();
    const r = await scripts.refetch();
    const cur = r.data?.current;
    if (cur) { setBase(cur); setDraft(toDraft(cur)); }
  };
  const keepMine = async () => {
    save.reset();
    const r = await scripts.refetch();
    if (r.data?.current) setBase(r.data.current); // the draft stays; the next save is based on the latest version
  };

  const set = (patch: Partial<ScriptDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const setScene = (i: number, patch: Partial<ScriptDraft['scenes'][number]>) =>
    setDraft((d) => (d ? { ...d, scenes: d.scenes.map((s, j) => (j === i ? { ...s, ...patch } : s)) } : d));
  const renumber = (scenes: ScriptDraft['scenes']) => scenes.map((s, i) => ({ ...s, sceneNo: i + 1 }));

  const header = (
    <PageHeader
      title="Script Studio"
      subtitle="Edit the hook, body, call to action and every scene. Each save is a new version you can compare and restore."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Script language" value={lang} onChange={(e) => switchLang(e.target.value as ScriptLang)} className="h-9 w-auto">{SCRIPT_LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.label}{l.local ? '' : ' (cloud voice)'}</option>)}</Select>
          {current && <RegenerateButton projectId={id} node="script" run={run} label="Regenerate" what="the script" examples="e.g. Make the hook punchier; mention the free checklist in the CTA." />}
        </div>
      }
    />
  );

  // (current but no draft yet = the draft is initialised in an effect right after the first render)
  if (project.isLoading || scripts.isLoading || (current && (!draft || !base))) return <>{header}<Skeleton count={4} className="h-32" /></>;
  if (scripts.error && !current) return <>{header}<ErrorBanner error={scripts.error} /></>;
  if (!current || !draft || !base || !est) {
    const other = lang !== scriptLangOf(p);
    return (
      <>
        {header}
        {other ? (
          <Card className="px-6 py-10 text-center">
            <p className="text-md font-medium">No {LANG_LABEL[lang]} script yet</p>
            <p className="mx-auto mt-1 max-w-md text-base text-fg-2">
              The Script step writes in the project language ({LANG_LABEL[scriptLangOf(p)]}). To get a {LANG_LABEL[lang]} script, set the project language to “{lang}” and regenerate the Script step.
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <Button variant="secondary" onClick={() => switchLang(scriptLangOf(p))}>Back to {LANG_LABEL[scriptLangOf(p)]}</Button>
              <Link href={scope.href()}><Button variant="ghost">{scope.videoId ? 'Video settings' : 'Project settings'}</Button></Link>
            </div>
          </Card>
        ) : (
          <NotGenerated projectId={id} node="script" title="No script yet" body="The Script step writes a hook, body, call to action and a scene split from the chosen idea (or your topic), timed to the project's target length." />
        )}
      </>
    );
  }

  const e = validation.errors;
  const hookOk = est.hookMs <= HOOK_MAX_MS;
  const longCaptions = draft.scenes.filter((s) => s.caption.length > 60).length;
  const issues = Object.keys(e).length;

  return (
    <>
      {header}

      <div className="space-y-3">
        {conflict && (
          <Note tone="bad" icon="alert" label="Save conflict" action={<><Button onClick={keepMine}>Keep mine and save on top</Button><Button variant="secondary" onClick={reloadLatest}>Load theirs (discard mine)</Button></>}>
            <b className="font-medium text-fg">Someone else saved a newer version while you were editing.</b> Your edits are still here. Look at their version with Compare, then keep yours on top or load theirs.
          </Note>
        )}
        {newer && !conflict && (
          <Note tone="warn" icon="history" label="Newer version available" action={<Button variant="secondary" onClick={() => setCompare({ a: base.version, b: newer.version, key: Date.now() })}>Compare</Button>}>
            Version {newer.version} ({newer.source}) was saved after you started editing v{base.version}. Saving now will ask you how to resolve it.
          </Note>
        )}
        {flash && <Note tone="ok" icon="check" label="Saved">{flash} Storyboard and voice made from an older version show as out of date.</Note>}
        {est.found.length > 0 && (
          <Note tone="warn" icon="alert" label="Banned words">
            <b className="font-medium text-fg">Banned words found:</b>{' '}
            {est.found.map((w) => <mark key={w} className="mr-1 rounded-[3px] bg-bad/25 px-1 text-fg">{w}</mark>)}
            <span className="block text-sm">They are highlighted below. The client’s brand kit bans them; the storyboard step warns before it starts.</span>
          </Note>
        )}
        <ErrorBanner error={save.error && !conflict ? save.error : restore.error} />
      </div>

      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card className="space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-2 text-sm text-fg-3">
              <Badge tone={dirty ? 'warn' : 'neutral'}>{dirty ? `Editing v${base.version}: unsaved` : `v${base.version} · ${base.source}`}</Badge>
              <span>{fmtWhen(base.createdAt)}{base.createdBy ? ` · ${base.createdBy}` : ''}{base.providerId ? ` · ${base.providerId}` : ''}</span>
              {base.source === 'generated' && simulation && <SimulatedHint />}
            </div>
            <TextField id="sc-title" label="Title" value={draft.title} max={120} error={e.title} onChange={(v) => set({ title: v })} single lang={lang} />
            <TextField
              id="sc-hook" label="Hook" value={draft.hook} max={200} error={e.hook} onChange={(v) => set({ hook: v })} banned={banned} lang={lang}
              extra={<span className={cx('text-xs', hookOk ? 'text-ok' : 'text-warn')}>~{fmtSec(Math.round(est.hookMs / 100) * 100)} spoken {hookOk ? '· under 3 s' : '· over 3 s'}</span>}
            />
            <TextField id="sc-body" label="Body" value={draft.body} max={4000} error={e.body} onChange={(v) => set({ body: v })} banned={banned} rows={6} lang={lang} />
            <TextField id="sc-cta" label="Call to action" value={draft.cta} max={200} error={e.cta} onChange={(v) => set({ cta: v })} banned={banned} lang={lang} />
          </Card>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
              <div>
                <h2 className="font-medium">Scenes</h2>
                <p className="text-sm text-fg-3">Narration and on-screen caption per scene. The storyboard has one card per scene.</p>
              </div>
              <span className="font-mono text-sm text-fg-3">{draft.scenes.length} / 20</span>
            </div>
            <ol className="divide-y divide-line" aria-label="Scenes">
              {draft.scenes.map((s, i) => (
                <li key={i} className="space-y-3 px-4 py-4 sm:px-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-mono text-xs font-medium text-fg-2">SCENE {s.sceneNo}</h3>
                    <span className="flex items-center gap-1">
                      <span className="text-xs text-fg-3">~{fmtSec(Math.round(estimateSpeechMs(s.text, lang) / 100) * 100)}</span>
                      <button type="button" className="rounded-ctl p-1 text-fg-3 hover:bg-surface-2 hover:text-fg disabled:opacity-40" disabled={i === 0}
                        aria-label={`Move scene ${s.sceneNo} up`} onClick={() => set({ scenes: renumber(draft.scenes.map((x, j) => (j === i - 1 ? draft.scenes[i] : j === i ? draft.scenes[i - 1] : x))) })}><Icon name="up" className="h-3.5 w-3.5" /></button>
                      <button type="button" className="rounded-ctl p-1 text-fg-3 hover:bg-surface-2 hover:text-fg disabled:opacity-40" disabled={i === draft.scenes.length - 1}
                        aria-label={`Move scene ${s.sceneNo} down`} onClick={() => set({ scenes: renumber(draft.scenes.map((x, j) => (j === i + 1 ? draft.scenes[i] : j === i ? draft.scenes[i + 1] : x))) })}><Icon name="down" className="h-3.5 w-3.5" /></button>
                      <button type="button" className="rounded-ctl p-1 text-fg-3 hover:bg-bad-soft hover:text-bad disabled:opacity-40" disabled={draft.scenes.length <= 3}
                        aria-label={`Remove scene ${s.sceneNo}`} title={draft.scenes.length <= 3 ? 'A script needs at least 3 scenes' : undefined}
                        onClick={() => set({ scenes: renumber(draft.scenes.filter((_, j) => j !== i)) })}><Icon name="trash" className="h-3.5 w-3.5" /></button>
                    </span>
                  </div>
                  <TextField id={`sc-scene-${i}`} label={`Scene ${s.sceneNo} narration`} value={s.text} max={600} error={e[`scenes.${i}.text`]} onChange={(v) => setScene(i, { text: v })} banned={banned} lang={lang} />
                  <TextField id={`sc-caption-${i}`} label={`Scene ${s.sceneNo} caption`} value={s.caption} max={60} error={e[`scenes.${i}.caption`]} onChange={(v) => setScene(i, { caption: v })} single lang={lang} hint="On-screen text, up to 60 characters" />
                </li>
              ))}
            </ol>
            <div className="border-t border-line px-4 py-3 sm:px-5">
              <Button variant="ghost" disabled={draft.scenes.length >= 20} onClick={() => set({ scenes: renumber([...draft.scenes, { sceneNo: 0, text: '', caption: '' }]) })}>
                <Icon name="plus" className="h-3.5 w-3.5" />Add scene
              </Button>
            </div>
          </Card>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-6" aria-label="Checks and versions">
          <Card className="space-y-4 p-4">
            <h2 className="text-sm font-medium text-fg-2">Checks</h2>
            <DurationMeter estMs={est.estMs} targetMs={base.targetMs} />
            <ul className="space-y-2 text-sm">
              <Check ok label={`${est.words} words · ~${fmtClock(est.estMs)} spoken`} neutral />
              <Check ok={hookOk} label={hookOk ? `Hook ~${fmtSec(Math.round(est.hookMs / 100) * 100)}: under 3 s` : `Hook ~${fmtSec(Math.round(est.hookMs / 100) * 100)}: shorten it to under 3 s`} />
              <Check ok={!longCaptions} label={longCaptions ? `${longCaptions} caption${longCaptions === 1 ? '' : 's'} over 60 characters` : 'Captions within 60 characters'} />
              <Check ok={!est.found.length} label={est.found.length ? `${est.found.length} banned word${est.found.length === 1 ? '' : 's'}` : 'No banned words'} />
              {issues > 0 && <Check ok={false} label={`${issues} field${issues === 1 ? '' : 's'} need${issues === 1 ? 's' : ''} fixing before saving`} />}
            </ul>
            <p className="text-xs text-fg-3">Length is estimated at {languageDef(lang).wordsPerSecond} words per second. The voice step measures the real length.</p>
          </Card>

          <FactCheckPanel fc={current.factCheck} version={current.version} clientHref={project.data?.data.clientId ? `/clients/${project.data.data.clientId}#intel` : undefined} />

          <Card>
            <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
              <h2 className="text-sm font-medium text-fg-2">Versions · {LANG_LABEL[lang]}</h2>
              {versions.length > 1 && (
                <Button variant="ghost" className="h-8 px-2 text-sm" onClick={() => setCompare({ a: versions[1].version, b: versions[0].version, key: Date.now() })}>
                  <Icon name="columns" className="h-3.5 w-3.5" />Compare
                </Button>
              )}
            </div>
            <ol className="max-h-[420px] divide-y divide-line overflow-auto" aria-label="Script versions">
              {versions.map((v) => {
                const isCurrent = v.version === current.version;
                return (
                  <li key={v.id} className="px-4 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <span className="font-mono text-sm font-medium">v{v.version}</span>
                        <Badge tone={v.source === 'generated' ? 'info' : v.source === 'restored' ? 'accent' : 'neutral'}>{v.source}</Badge>
                        {isCurrent && <Badge tone="ok">current</Badge>}
                      </span>
                      <span className="font-mono text-xs text-fg-3">{fmtClock(v.estDurationMs)}</span>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-fg-3">{fmtWhen(v.createdAt)}{v.createdBy ? ` · ${v.createdBy}` : ''}</p>
                    <div className="mt-1.5 flex gap-1">
                      {!isCurrent && (
                        <>
                          <button type="button" className="rounded-ctl px-1.5 py-0.5 text-xs text-fg-2 hover:bg-surface-2 hover:text-fg" onClick={() => setCompare({ a: v.version, b: current.version, key: Date.now() })} aria-label={`Compare version ${v.version} with the current version`}>Compare</button>
                          <button type="button" className="rounded-ctl px-1.5 py-0.5 text-xs text-fg-2 hover:bg-surface-2 hover:text-fg disabled:opacity-50" disabled={restore.isPending} onClick={() => doRestore(v.version)} aria-label={`Restore version ${v.version}`}>Restore</button>
                        </>
                      )}
                      {isCurrent && dirty && <button type="button" className="rounded-ctl px-1.5 py-0.5 text-xs text-fg-2 hover:bg-surface-2 hover:text-fg" onClick={() => setCompare({ a: v.version, b: 'draft', key: Date.now() })}>Compare with my edits</button>}
                    </div>
                  </li>
                );
              })}
            </ol>
          </Card>
        </aside>
      </div>

      {/* Save bar: sticks to the bottom while there is something to save, so it is reachable on a phone. */}
      <div className={cx('sticky bottom-0 z-10 -mx-4 mt-6 border-t border-line bg-bg/95 px-4 py-3 backdrop-blur md:-mx-8 md:px-8', !dirty && !save.isPending && 'hidden')}>
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-sm text-fg-2" aria-live="polite">
            {issues ? `Fix ${issues} field${issues === 1 ? '' : 's'} to save.` : 'Unsaved changes. Saving makes a new version; nothing is overwritten.'}
          </p>
          <Button variant="ghost" onClick={async () => { if (await confirmDialog({ title: 'Discard your unsaved changes?', body: 'The script goes back to the last saved version.', confirmLabel: 'Discard', tone: 'danger' })) { setDraft(toDraft(base)); save.reset(); } }}>Discard</Button>
          <Button onClick={() => save.mutate()} disabled={!canSave} title="Ctrl+S">{save.isPending ? 'Saving…' : 'Save as new version'}</Button>
        </div>
      </div>

      {compare && (
        <CompareDialog
          key={compare.key}
          open
          onClose={() => setCompare(null)}
          projectId={id}
          lang={lang}
          langLabel={LANG_LABEL[lang]}
          versions={versions}
          draft={dirty ? draft : null}
          initial={compare}
        />
      )}
    </>
  );
}

function friendly(path: (string | number)[], message: string, code: string) {
  const field = String(path[path.length - 1]);
  if (code === 'too_big') {
    const max = /(\d+)/.exec(message)?.[1];
    return path[0] === 'scenes' && field === 'scenes' ? 'At most 20 scenes.' : `Too long${max ? `: at most ${max} characters` : ''}.`;
  }
  if (code === 'too_small') return path[0] === 'scenes' && path.length === 1 ? 'At least 3 scenes.' : 'Too short.';
  return message;
}

function Check({ ok, label, neutral }: { ok: boolean; label: string; neutral?: boolean }) {
  return (
    <li className="flex items-start gap-2">
      <span className={cx('mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full text-[10px] font-bold', neutral ? 'bg-surface-3 text-fg-2' : ok ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn')} aria-hidden>
        {neutral ? '·' : ok ? '✓' : '!'}
      </span>
      <span className={neutral || ok ? 'text-fg-2' : 'text-fg'}>{label}<span className="sr-only">{neutral ? '' : ok ? ' (passes)' : ' (needs attention)'}</span></span>
    </li>
  );
}

function TextField({ id, label, value, onChange, max, error, banned, rows = 2, single, extra, hint, lang }: {
  id: string; label: string; value: string; onChange: (v: string) => void; max: number; error?: string; banned?: RegExp | null; rows?: number;
  single?: boolean; extra?: React.ReactNode; hint?: string; lang: string;
}) {
  const help = `${id}-help`;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-sm font-medium text-fg-2">{label}</label>
        <span className="flex items-center gap-3">{extra}<Counter n={value.length} max={max} /></span>
      </div>
      {single ? (
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error || undefined} aria-describedby={help} lang={lang} className={error ? 'border-bad' : undefined} />
      ) : (
        <HighlightArea id={id} value={value} onChange={onChange} banned={banned ?? null} invalid={!!error} minRows={rows} aria-describedby={help} lang={lang} />
      )}
      <span id={help} className={cx('mt-1 block text-sm', error ? 'text-bad' : 'text-fg-3', !error && !hint && 'sr-only')}>
        {error ?? hint ?? `Up to ${max} characters`}
      </span>
    </div>
  );
}
