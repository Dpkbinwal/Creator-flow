'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import {
  EPISODE_SEGMENT_LABELS, episodeChecks, episodeProblems, MUSIC_TRACKS, segmentSpeechMs, voicesFor,
  type EpisodeHost, type EpisodeSegment, type EpisodeView, type MusicTrack,
} from '@cf/shared';
import { EpisodeChecks, EpisodeStateBadge, fmtSec, formatLabel, hostColor, MasterPanel, musicLabel, RunProgress, SegmentStrip } from '../../../../components/episode';
import { Icon } from '../../../../components/icons';
import { cx, StatTile, UnsavedBar } from '../../../../components/list-kit';
import { HearVoice } from '../../../../components/story';
import { Badge, Button, Card, ErrorBanner, Input, PageHeader, Select, Skeleton, Textarea } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { useLive } from '../../../../lib/live';

interface Draft { title: string; summary: string; music: MusicTrack | 'none'; hosts: EpisodeHost[]; segments: EpisodeSegment[] }
const draftOf = (e: EpisodeView): Draft => ({
  title: e.title, summary: e.summary, music: e.music, hosts: structuredClone(e.hosts), segments: e.segments.map(({ estSeconds: _e, ...s }) => structuredClone(s)),
});

export default function EpisodePage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['episode', id], queryFn: () => api<EpisodeView>(`/episodes/${id}`),
    // While producing, refresh until the master appears (the run card follows the steps itself).
    refetchInterval: (x) => (x.state.data?.data.state === 'producing' ? 4000 : false),
  });
  useLive('workspace', [['episode', id], ['episodes']]);
  const ep = q.data?.data;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [active, setActive] = useState<number | null>(1);
  const base = useMemo(() => (ep ? draftOf(ep) : null), [ep]);
  const dirty = !!draft && !!base && JSON.stringify(draft) !== JSON.stringify(base);
  useEffect(() => { if (base && !dirty) setDraft(structuredClone(base)); }, [base]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: () => {
      const d = draft!;
      return api<EpisodeView>(`/episodes/${id}`, { method: 'PATCH', ifMatch: q.data!.etag, body: { title: d.title, summary: d.summary, music: d.music, hosts: d.hosts, segments: d.segments } });
    },
    onSuccess: (r) => { qc.setQueryData(['episode', id], r); setDraft(draftOf(r.data)); },
  });
  const produce = useMutation({
    mutationFn: () => api<{ runId: string }>(`/episodes/${id}/runs`, { method: 'POST', body: {} }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['episode', id] }),
  });

  if (q.isLoading || !ep || !draft) return <div className="space-y-3"><ErrorBanner error={q.error} /><Skeleton className="h-24" /><Skeleton className="h-64" /></div>;

  const problems = episodeProblems(draft, ep.language);
  const checks = episodeChecks(draft, { language: ep.language, minutes: ep.minutes, format: ep.format });
  const voices = voicesFor(ep.language);
  const segView = draft.segments.map((s) => ({ ...s, estSeconds: Math.round(segmentSpeechMs(s, ep.language) / 1000), speakers: [...new Set(s.lines.map((l) => l.speaker))] }));
  const totalSec = segView.reduce((t, s) => t + s.estSeconds, 0);
  const seg = draft.segments.find((s) => s.segmentNo === active) ?? null;
  const setSeg = (no: number, f: (s: EpisodeSegment) => EpisodeSegment) => setDraft((d) => d && { ...d, segments: d.segments.map((s) => (s.segmentNo === no ? f(structuredClone(s)) : s)) });
  const setHost = (k: number, patch: Partial<EpisodeHost>) => setDraft((d) => d && { ...d, hosts: d.hosts.map((h, j) => (j === k ? { ...h, ...patch } : h)) });
  const firstLine = (hid: string) => draft.segments.flatMap((s) => s.lines).find((l) => l.speaker === hid)?.text ?? '';
  const busy = ep.state === 'producing';
  const canProduce = !dirty && !busy && !problems.length && !produce.isPending && ep.state !== 'approved';
  const produceLabel = produce.isPending ? 'Starting…' : busy ? 'Producing…' : ep.master ? (ep.stale ? 'Produce again (edited)' : 'Produce again') : 'Produce episode';
  const words = draft.segments.reduce((t, s) => t + s.lines.reduce((n, l) => n + l.text.split(/\s+/).filter(Boolean).length, 0), 0);

  return (
    <div className="pb-20">
      <PageHeader
        crumbs={[{ label: 'Episodes', href: '/episodes' }, { label: ep.title }]}
        title={ep.title}
        subtitle={ep.summary}
        actions={<>
          <EpisodeStateBadge state={ep.state} />
          <Button onClick={() => produce.mutate()} disabled={!canProduce} title={dirty ? 'Save your edits first' : problems.length ? problems[0] : ep.state === 'approved' ? 'This episode is approved' : undefined}>
            <Icon name={busy ? 'clock' : 'play'} className="h-4 w-4" />{produceLabel}
          </Button>
        </>}
      />
      <ErrorBanner error={q.error ?? save.error ?? produce.error} />

      <div className="mb-5 grid gap-3 sm:grid-cols-4">
        <StatTile label="Length" value={fmtSec(totalSec)} hint={`target ${ep.minutes} min · ${words} words`} icon="clock" />
        <StatTile label="Format" value={formatLabel(ep.format)} hint={`${draft.segments.length} segments · ${ep.language.toUpperCase()}`} icon="wave" />
        <StatTile label="Hosts" value={draft.hosts.length} hint={draft.hosts.map((h) => h.name).join(', ')} icon="users" />
        <StatTile label="Music" value={musicLabel(draft.music)} hint={ep.simulated ? 'Lines written in simulation' : 'Ducks under the voices'} icon="volume" />
      </div>

      {ep.runId && (busy || ep.state === 'failed' || (ep.state === 'in_review' && !ep.master)) && <div className="mb-5"><RunProgress runId={ep.runId} /></div>}
      {ep.master && <div className="mb-5"><MasterPanel master={ep.master} projectId={ep.projectId} videoId={ep.videoId} stale={ep.stale} /></div>}

      <Card className="mb-5 p-4">
        <div className="mb-2 flex items-center justify-between text-sm text-fg-2">
          <span className="font-medium text-fg">Segments</span>
          <span>Each segment is a chapter in podcast apps and on YouTube</span>
        </div>
        <SegmentStrip segments={segView} active={active} onPick={setActive} />
      </Card>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0">
          {seg ? (
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
                <Badge tone="ok">{EPISODE_SEGMENT_LABELS[seg.kind]}</Badge>
                <Input aria-label="Segment title" value={seg.title} maxLength={120} onChange={(e) => setSeg(seg.segmentNo, (s) => ({ ...s, title: e.target.value }))} className="max-w-md flex-1 font-medium" />
                <span className="ml-auto font-mono text-xs text-fg-3">{fmtSec(segView.find((s) => s.segmentNo === seg.segmentNo)!.estSeconds)}</span>
              </div>
              <ol className="divide-y divide-line">
                {seg.lines.map((l, k) => {
                  const host = draft.hosts.find((h) => h.id === l.speaker);
                  return (
                    <li key={k} className="group grid gap-3 px-5 py-3 sm:grid-cols-[150px_minmax(0,1fr)_auto]">
                      <div className="flex items-center gap-2 sm:items-start sm:pt-1.5">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: hostColor(l.speaker) }} />
                        <Select aria-label={`Line ${k + 1} speaker`} value={l.speaker} onChange={(e) => setSeg(seg.segmentNo, (s) => ({ ...s, lines: s.lines.map((x, j) => (j === k ? { ...x, speaker: e.target.value } : x)) }))} className={cx('h-8 text-sm', !host && 'border-bad')}>
                          {draft.hosts.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                          {!host && <option value={l.speaker}>Unknown ({l.speaker})</option>}
                        </Select>
                      </div>
                      <Textarea aria-label={`Line ${k + 1}`} rows={Math.min(6, Math.max(2, Math.ceil(l.text.length / 90)))} value={l.text} maxLength={600}
                        onChange={(e) => setSeg(seg.segmentNo, (s) => ({ ...s, lines: s.lines.map((x, j) => (j === k ? { ...x, text: e.target.value } : x)) }))} />
                      <div className="flex gap-1 sm:flex-col sm:opacity-60 sm:group-hover:opacity-100">
                        <button type="button" aria-label="Move up" disabled={k === 0} onClick={() => setSeg(seg.segmentNo, (s) => { const ls = [...s.lines]; [ls[k - 1], ls[k]] = [ls[k]!, ls[k - 1]!]; return { ...s, lines: ls }; })} className="grid h-7 w-7 place-items-center rounded-ctl text-fg-3 hover:bg-surface-2 hover:text-fg disabled:opacity-30"><Icon name="up" className="h-3.5 w-3.5" /></button>
                        <button type="button" aria-label="Move down" disabled={k === seg.lines.length - 1} onClick={() => setSeg(seg.segmentNo, (s) => { const ls = [...s.lines]; [ls[k + 1], ls[k]] = [ls[k]!, ls[k + 1]!]; return { ...s, lines: ls }; })} className="grid h-7 w-7 place-items-center rounded-ctl text-fg-3 hover:bg-surface-2 hover:text-fg disabled:opacity-30"><Icon name="down" className="h-3.5 w-3.5" /></button>
                        <button type="button" aria-label="Delete line" disabled={seg.lines.length === 1} onClick={() => setSeg(seg.segmentNo, (s) => ({ ...s, lines: s.lines.filter((_, j) => j !== k) }))} className="grid h-7 w-7 place-items-center rounded-ctl text-fg-3 hover:bg-bad-soft hover:text-bad disabled:opacity-30"><Icon name="trash" className="h-3.5 w-3.5" /></button>
                      </div>
                    </li>
                  );
                })}
              </ol>
              <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
                {draft.hosts.map((h) => (
                  <Button key={h.id} variant="secondary" disabled={seg.lines.length >= 60} onClick={() => setSeg(seg.segmentNo, (s) => ({ ...s, lines: [...s.lines, { speaker: h.id, text: '' }] }))}>
                    <Icon name="plus" className="h-3.5 w-3.5" /><span className="h-2 w-2 rounded-full" style={{ background: hostColor(h.id) }} />{h.name}
                  </Button>
                ))}
                <span className="ml-auto text-xs text-fg-3">Lines are spoken exactly as written. Write numbers and names the way they should sound.</span>
              </div>
            </Card>
          ) : <Card className="p-6 text-sm text-fg-3">Pick a segment above to edit its lines.</Card>}
        </div>

        <aside className="space-y-4">
          <Card className="p-5">
            <p className="mb-3 text-base font-medium">Hosts</p>
            <ul className="space-y-3">
              {draft.hosts.map((h, k) => {
                const twin = draft.hosts.find((o) => o.id !== h.id && o.voice === h.voice);
                return (
                  <li key={h.id} className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-semibold text-white" style={{ background: hostColor(h.id) }}>{h.name.slice(0, 1)}</span>
                      <Input aria-label={`${h.id} name`} value={h.name} maxLength={60} onChange={(e) => setHost(k, { name: e.target.value })} className="h-8" />
                      <HearVoice projectId={ep.projectId} voice={h.voice} text={firstLine(h.id)} label={h.name} />
                    </div>
                    <div className="grid grid-cols-2 gap-2 pl-9">
                      <Input aria-label={`${h.id} role`} value={h.role} maxLength={120} onChange={(e) => setHost(k, { role: e.target.value })} className="h-8 text-sm" />
                      <Select aria-label={`${h.id} voice`} value={h.voice} onChange={(e) => setHost(k, { voice: e.target.value })} className="h-8 text-sm">
                        {voices.map((v) => <option key={v.id} value={v.id}>{v.label} · {v.accent}</option>)}
                      </Select>
                    </div>
                    {twin && <p className="pl-9 text-xs text-warn">Same voice as {twin.name}.</p>}
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card className="p-5">
            <p className="mb-3 text-base font-medium">Checks</p>
            {problems.length > 0 && <ul className="mb-3 space-y-1 rounded-ctl border border-bad/40 bg-bad-soft p-3 text-sm text-bad">{problems.slice(0, 4).map((p) => <li key={p}>{p}</li>)}</ul>}
            <EpisodeChecks checks={checks} />
          </Card>

          <Card className="space-y-4 p-5">
            <div>
              <label className="mb-1.5 block text-sm font-medium" htmlFor="ep-music">Music bed</label>
              <Select id="ep-music" value={draft.music} onChange={(e) => setDraft((d) => d && { ...d, music: e.target.value as MusicTrack | 'none' })}>
                {MUSIC_TRACKS.map((t) => <option key={t.id} value={t.id}>{t.label} · {t.hint}</option>)}
                <option value="none">No music (voice only)</option>
              </Select>
              <p className="mt-1 text-xs text-fg-3">3 s alone before the first word, ducked under speech, back up for the outro.</p>
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium" htmlFor="ep-title">Title</label>
              <Input id="ep-title" value={draft.title} maxLength={120} onChange={(e) => setDraft((d) => d && { ...d, title: e.target.value })} />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium" htmlFor="ep-summary">Show notes summary</label>
              <Textarea id="ep-summary" rows={3} value={draft.summary} maxLength={600} onChange={(e) => setDraft((d) => d && { ...d, summary: e.target.value })} />
            </div>
          </Card>

          <Card className="p-5">
            <p className="mb-3 text-base font-medium">How it is made</p>
            <ol className="space-y-2.5 text-sm text-fg-2">
              <li className="flex gap-2"><Icon name="mic" className="mt-0.5 h-4 w-4 shrink-0 text-ok" />Each line is spoken in its host&apos;s voice; back-to-back lines of one host are one take.</li>
              <li className="flex gap-2"><Icon name="volume" className="mt-0.5 h-4 w-4 shrink-0 text-ok" />{draft.music === 'none' ? 'No music: the voices only.' : `${musicLabel(draft.music)} plays for the intro and outro and ducks under speech.`}</li>
              <li className="flex gap-2"><Icon name="sliders" className="mt-0.5 h-4 w-4 shrink-0 text-ok" />Mastered to −16 LUFS, peaks under −1 dBTP, MP3 with one chapter per segment.</li>
              <li className="flex gap-2"><Icon name="video" className="mt-0.5 h-4 w-4 shrink-0 text-ok" />A 16:9 waveform video with speaker names and captions goes to your client for approval.</li>
            </ol>
          </Card>
        </aside>
      </div>
      <UnsavedBar show={dirty} saving={save.isPending} label={problems.length ? `Fix first: ${problems[0]}` : 'You have unsaved changes'} onSave={() => { if (!problems.length) save.mutate(); }} onReset={() => base && setDraft(structuredClone(base))} />
    </div>
  );
}
