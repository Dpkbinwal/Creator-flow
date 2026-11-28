'use client';
// Voice Studio (FR-VO-01..02, prototype VIEWS.voice): pick a voice and speed, save it as the project voice,
// preview a sentence (real local Kokoro TTS, or simulated), and play the current voice-over with a waveform,
// keyboard-seekable timeline and word-by-word highlighting from the stored word timings.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { defaultVoice, LOCAL_VOICE_LANGUAGES, SCRIPT_LANGUAGES, VOICES } from '@cf/shared';
import { cx, Facts, Note, NotGenerated, RegenerateButton, Skeleton } from '../../../../../../components/content';
import { Icon } from '../../../../../../components/icons';
import { TrackPlayer } from '../../../../../../components/voice';
import { Badge, Button, Card, ErrorBanner, PageHeader, Textarea } from '../../../../../../components/ui';
import { api, type VoiceDef, type VoicePreview } from '../../../../../../lib/api';
import { VoiceLines } from '../../../../../../components/voice-lines';
import { fmtSec, fmtWhen, scriptLangOf, useProject, useRunFor, useScripts, useUnsavedGuard, useVoiceTrack } from '../../../../../../lib/content';
import { useScope } from '../../../../../../lib/video-scope';

const LANG_NAME: Record<string, string> = Object.fromEntries(SCRIPT_LANGUAGES.map((l) => [l.id, l.label]));
const SAMPLE = 'Hi! This is how the narration for your next video will sound.';

export default function VoiceStudio() {
  const { id } = useParams<{ id: string }>();
  const scope = useScope(id);
  const qc = useQueryClient();
  const project = useProject(id);
  const p = project.data?.data;
  const lang = scriptLangOf(p);
  const track = useVoiceTrack(id);
  const tr = track.data;
  const scripts = useScripts(id, lang);
  const { run } = useRunFor(id, 'voice');
  const voices = useQuery({
    queryKey: ['voices'],
    staleTime: Infinity,
    queryFn: async () => (await api<{ items: VoiceDef[] }>('/voices')).data.items,
  });
  const list = voices.data ?? VOICES;

  const savedVoice = p?.voice ?? defaultVoice(lang);
  const savedSpeed = p?.voiceSpeed ?? 1;
  const [voice, setVoice] = useState<string | null>(null);
  const [speed, setSpeed] = useState<number | null>(null);
  const v = voice ?? savedVoice;
  const sp = speed ?? savedSpeed;
  const dirty = !!p && (v !== savedVoice || Math.abs(sp - savedSpeed) > 0.001);
  useUnsavedGuard(dirty, 'The voice you picked is not saved as the project voice. Leave anyway?');
  const def = list.find((x) => x.id === v);

  // Group by language + accent: the project language's own voices first, then the cloud voices (first when the
  // language has no local voice, FR-SCR-02), then the rest.
  const groups = useMemo(() => {
    const m = new Map<string, VoiceDef[]>();
    const localLang = LOCAL_VOICE_LANGUAGES.includes(lang);
    const rank = (x: VoiceDef) => (x.language === lang ? 0 : x.language === 'multi' ? (localLang ? 1 : 0) : 2);
    for (const x of [...list].sort((a, b) => rank(a) - rank(b))) {
      const k = x.language === 'multi' ? 'Cloud voices · any language' : x.language === 'hi' ? 'Hindi' : `${LANG_NAME[x.language] ?? x.language} · ${x.accent}`;
      m.set(k, [...(m.get(k) ?? []), x]);
    }
    return [...m.entries()];
  }, [list, lang]);

  const save = useMutation({
    mutationFn: async () => (await api<{ voice: string; speed: number }>(`${scope.api}/voice`, { method: 'PUT', body: { voice: v, speed: sp } })).data,
    // Keep the picked values on screen until the refetched project shows them as saved (no flicker back).
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['project', id] }); setVoice(null); setSpeed(null); },
  });

  const hook = scripts.data?.current?.hook;
  const header = (
    <PageHeader
      title="Voice Studio"
      subtitle="Pick the narrator and speed for this project, preview a sentence, and check the voice-over word by word."
      actions={tr ? <RegenerateButton projectId={id} node="voice" run={run} label="Regenerate voice-over" what="the voice-over with the project voice" examples="Guidance is optional for voice; the saved voice and speed are used." /> : undefined}
    />
  );

  if (project.isLoading) return <>{header}<Skeleton count={2} className="h-64" /></>;
  if (project.error) return <>{header}<ErrorBanner error={project.error} /></>;

  const voiceName = (vid: string) => list.find((x) => x.id === vid)?.label ?? vid;

  return (
    <>
      {header}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[340px_minmax(0,1fr)]">
        {/* ───── settings ───── */}
        <Card className="order-2 lg:order-none">
          <div className="border-b border-line px-4 py-3">
            <h2 className="font-medium">Project voice</h2>
            <p className="text-sm text-fg-3">Saved: {voiceName(savedVoice)} · {savedSpeed.toFixed(2)}×{p?.voice ? '' : ' (default)'}</p>
          </div>
          <div className="space-y-5 p-4">
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-fg-2">Voice</legend>
              <div className="space-y-3">
                {groups.map(([g, xs]) => (
                  <div key={g}>
                    <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-fg-3">{g}</p>
                    <div className="grid grid-cols-2 gap-1.5">
                      {xs.map((x) => (
                        <label
                          key={x.id}
                          className={cx(
                            'relative flex cursor-pointer items-center gap-2 rounded-ctl border px-2.5 py-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent',
                            v === x.id ? 'border-accent bg-accent-soft' : 'border-line-2 hover:bg-surface-2',
                          )}
                        >
                          <input type="radio" name="voice" value={x.id} checked={v === x.id} onChange={() => setVoice(x.id)} className="sr-only" />
                          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-3 text-xs font-semibold" aria-hidden>{x.label[0]}</span>
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium">{x.label}</span>
                            <span className="block truncate text-xs text-fg-3">{x.gender === 'female' ? 'Female' : 'Male'}{x.id === savedVoice ? ' · saved' : ''}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              {def && def.language !== lang && def.language !== 'multi' && <p className="mt-2 text-sm text-warn">{def.label} is a {LANG_NAME[def.language] ?? def.language} voice, but this project is in {LANG_NAME[lang] ?? lang}. Choose one of its voices or a cloud voice.</p>}
              {!LOCAL_VOICE_LANGUAGES.includes(lang) && <p className="mt-2 text-sm text-fg-3">{LANG_NAME[lang] ?? lang} is voiced in the cloud (Gemini TTS). The local engine speaks English and Hindi only.</p>}
            </fieldset>

            <label className="block">
              <span className="mb-1.5 flex justify-between text-sm font-medium text-fg-2">Speed <output className="font-mono text-fg">{sp.toFixed(2)}×</output></span>
              <input type="range" min={0.5} max={2} step={0.05} value={sp} onChange={(e) => setSpeed(Number(e.target.value))} className="w-full accent-[var(--accent)]" aria-valuetext={`${sp.toFixed(2)} times`} />
              <span className="mt-0.5 flex justify-between text-xs text-fg-3"><span>0.5×</span><button type="button" className="hover:text-fg" onClick={() => setSpeed(1)}>Reset to 1×</button><span>2×</span></span>
            </label>

            <ErrorBanner error={save.error} />
            {save.isSuccess && !dirty && <p role="status" className="text-sm text-ok">Saved. The next voice-over uses {voiceName(save.data.voice)} at {save.data.speed.toFixed(2)}×.</p>}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>{save.isPending ? 'Saving…' : 'Save as project voice'}</Button>
              {dirty && <Button variant="ghost" onClick={() => { setVoice(null); setSpeed(null); }}>Reset</Button>}
            </div>

            <Preview projectId={id} voice={v} speed={sp} initialText={(hook ?? SAMPLE).slice(0, 240)} voiceLabel={def?.label ?? v} />
          </div>
        </Card>

        {/* ───── current track ───── */}
        <div className="order-1 min-w-0 space-y-4 lg:order-none">
          {track.isLoading ? (
            <Skeleton count={1} className="h-80 sm:col-span-2" />
          ) : track.error && !tr ? (
            <ErrorBanner error={track.error} />
          ) : !tr ? (
            <NotGenerated
              projectId={id}
              node="voice"
              title="No voice-over yet"
              body="The Voice step reads the latest script with the project voice and stores word-level timings for captions. Pick and save a voice first; it is used on the next run."
            />
          ) : (
            <>
              {tr.stale && (
                <Note tone="warn" icon="alert" label="Voice-over out of date" action={<RegenerateButton projectId={id} node="voice" run={run} label="Regenerate voice-over" what="the voice-over from the latest script" />}>
                  <b className="font-medium text-fg">The script changed after this voice-over was made.</b> It reads script v{tr.scriptVersion}.
                </Note>
              )}
              {!tr.stale && (tr.voice !== savedVoice || Math.abs(tr.speed - savedSpeed) > 0.001) && (
                <Note tone="info" icon="info" action={<RegenerateButton projectId={id} node="voice" run={run} label="Regenerate voice-over" what="the voice-over with the saved project voice" />}>
                  This take uses {voiceName(tr.voice)} at {tr.speed.toFixed(2)}×; the project voice is now {voiceName(savedVoice)} at {savedSpeed.toFixed(2)}×.
                </Note>
              )}
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
                  <div>
                    <h2 className="font-medium">Voice-over · v{tr.version}</h2>
                    <p className="text-sm text-fg-3">{voiceName(tr.voice)} · {tr.speed.toFixed(2)}× · {fmtSec(Math.round(tr.durationMs / 100) * 100)} · {fmtWhen(tr.createdAt)}</p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {tr.simulated ? <Badge tone="info">Simulated voice</Badge> : <Badge tone="ok">Real TTS</Badge>}
                    {tr.stale && <Badge tone="warn">Out of date</Badge>}
                  </div>
                </div>
                <div className="p-4 sm:p-5">
                  <TrackPlayer key={tr.id} src={tr.audioUrl} durationMs={tr.durationMs} words={tr.words} lang={tr.language} />
                  <Facts
                    className="mt-5 sm:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]"
                    items={[
                      ['Voice engine', <span key="p" className="font-mono">{tr.providerId}</span>],
                      ['Word aligner', <span key="a" className="font-mono">{tr.alignerId}</span>],
                      ['Language', LANG_NAME[tr.language] ?? tr.language],
                      ['From script', `v${tr.scriptVersion}`],
                    ]}
                  />
                  <VoiceLines projectId={id} track={tr} disabled={tr.stale} />
                  {tr.simulated && <p className="mt-3 text-xs text-fg-3">Simulated voice: the audio and timings come from the simulation provider, not a real TTS engine. Word timings are still in the stored format.</p>}
                </div>
              </Card>
            </>
          )}
        </div>
      </div>
    </>
  );
}

/** Preview one sentence with the picked voice and speed. Results are cached per voice/speed/text for instant replay. */
const previewCache = new Map<string, VoicePreview>();
function Preview({ projectId, voice, speed, initialText, voiceLabel }: { projectId: string; voice: string; speed: number; initialText: string; voiceLabel: string }) {
  const [typed, setText] = useState<string | null>(null);
  const scope = useScope(projectId);
  const text = typed ?? initialText; // follows the script hook until you type your own sentence
  const [result, setResult] = useState<VoicePreview | null>(null);
  const player = useRef<HTMLAudioElement>(null);
  const key = `${voice}|${speed}|${text.trim()}`;
  const preview = useMutation({
    mutationFn: async () => {
      const hit = previewCache.get(key);
      if (hit) return hit;
      const r = (await api<VoicePreview>(`${scope.api}/voice/preview`, { method: 'POST', body: { voice, speed, text: text.trim() } })).data;
      previewCache.set(key, r);
      return r;
    },
    onSuccess: (r) => setResult(r),
  });
  useEffect(() => {
    if (!result || !player.current) return;
    player.current.load();
    player.current.play().catch(() => { /* autoplay blocked: the controls are there */ });
  }, [result]);
  useEffect(() => { setResult(previewCache.get(key) ?? null); }, [key]);

  const len = text.trim().length;
  return (
    <div className="space-y-2 border-t border-line pt-4">
      <label className="block">
        <span className="mb-1.5 flex justify-between text-sm font-medium text-fg-2">Preview sentence <span className={cx('font-mono text-xs', len > 240 ? 'text-bad' : 'text-fg-3')}>{len} / 240</span></span>
        <Textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <Button variant="secondary" onClick={() => preview.mutate()} disabled={preview.isPending || len < 1 || len > 240}>
        <Icon name="play" className="h-3.5 w-3.5" />{preview.isPending ? 'Generating…' : `Preview ${voiceLabel}`}
      </Button>
      {preview.isPending && (
        <div role="status" className="space-y-1.5">
          <div className="h-1 overflow-hidden rounded-full bg-surface-3"><div className="h-full w-1/3 animate-indeterminate rounded-full bg-accent" /></div>
          <p className="text-xs text-fg-3">Generating with the local voice engine. This can take a few seconds on a CPU.</p>
        </div>
      )}
      <ErrorBanner error={preview.error} />
      {result && !preview.isPending && (
        <div className="space-y-1.5">
          <audio ref={player} src={result.audioUrl} controls className="h-9 w-full" aria-label={`Preview of ${voiceLabel}`} />
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-fg-3">
            {fmtSec(Math.round(result.durationMs / 100) * 100)} · <span className="font-mono">{result.providerId}</span>
            {result.simulated && <Badge tone="info">Simulated</Badge>}
          </p>
        </div>
      )}
    </div>
  );
}

