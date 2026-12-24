'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import {
  MUSIC_TRACKS, STORY_BEATS, STORY_KINDS, STORY_SHOTS, STORY_TIMES, storyChecks, storyMusicFor, storyProblems, VOICES, voicesFor,
  type MusicTrack, type StoryBible, type StoryChapter, type StoryLine, type StoryView,
} from '@cf/shared';
import { Icon } from '../../../../components/icons';
import { cx, StatTile, UnsavedBar } from '../../../../components/list-kit';
import {
  ArcStrip, ChapterPreview, ChapterState, CharacterRef, charColor, fmtDur, FullStory, genreLabel, HearVoice, money, RewriteLine, StoryChecks, StoryCost, STYLE_INFO, Swatch,
  useStoryEstimate,
} from '../../../../components/story';
import { Badge, Button, Card, ErrorBanner, Input, PageHeader, Select, Skeleton, Textarea } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { useLive } from '../../../../lib/live';

interface Draft { title: string; logline: string; narratorVoice: string; bible: StoryBible; chapters: StoryChapter[] }
const draftOf = (s: StoryView): Draft => ({
  title: s.title, logline: s.logline, narratorVoice: s.narratorVoice, bible: structuredClone(s.bible),
  chapters: s.chapters.map(({ videoId: _v, estSeconds: _e, state: _s, runId: _r, runStatus: _rs, stale: _st, ...c }) => structuredClone(c)),
});
const BEAT_LABEL: Record<(typeof STORY_BEATS)[number], string> = { hook: 'Hook', rising: 'Rising', rehook: 'Re-hook', climax: 'Climax', cliffhanger: 'Cliffhanger', resolution: 'Resolution' };
const KIND_LABEL: Record<(typeof STORY_KINDS)[number], string> = { still: 'Still + camera move', motion: 'Motion graphic', hero: 'Hero clip (AI video)' };
const trackLabel = (t: MusicTrack) => MUSIC_TRACKS.find((x) => x.id === t)?.label ?? t;
const voiceName = (id: string | null) => (id ? VOICES.find((v) => v.id === id)?.label ?? id : 'Narrator reads');
const wordsPerSecond = 2.5;

export default function StoryPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['story', id], queryFn: () => api<StoryView>(`/stories/${id}`) });
  useLive('workspace', [['story', id], ['stories']]);
  const story = q.data?.data;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [open, setOpen] = useState<number | null>(1);
  const [preview, setPreview] = useState<number | null>(null);
  const [rewriting, setRewriting] = useState<string | null>(null);
  const base = useMemo(() => (story ? draftOf(story) : null), [story]);
  const dirty = !!draft && !!base && JSON.stringify(draft) !== JSON.stringify(base);
  // Adopt the server's copy whenever there is nothing unsaved (live updates, after a save).
  useEffect(() => { if (base && !dirty) setDraft(structuredClone(base)); }, [base]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: () => {
      const d = draft!;
      return api<StoryView>(`/stories/${id}`, { method: 'PATCH', ifMatch: q.data!.etag, body: { title: d.title, logline: d.logline, narratorVoice: d.narratorVoice, bible: d.bible, chapters: d.chapters } });
    },
    onSuccess: (r) => { qc.setQueryData(['story', id], r); setDraft(draftOf(r.data)); },
  });
  const produce = useMutation({
    mutationFn: (no: number) => api<{ runId: string }>(`/stories/${id}/chapters/${no}/runs`, { method: 'POST', body: {} }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['story', id] }),
  });
  // docs/37 phase D: priced from the lines on screen, so unsaved kind changes (hero clips) show their cost at once.
  const est = useStoryEstimate(id, draft?.chapters ?? []);
  const produceAll = useMutation({
    mutationFn: () => api<{ started: { chapterNo: number }[]; skipped: { chapterNo: number; reason: string }[] }>(`/stories/${id}/runs`, { method: 'POST', body: {} }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['story', id] }),
  });

  if (q.isLoading || !story || !draft) return <div className="space-y-3"><ErrorBanner error={q.error} /><Skeleton className="h-24" /><Skeleton className="h-64" /></div>;

  const problems = storyProblems(draft, story.language);
  const chars = draft.bible.characters;
  const places = draft.bible.places;
  const voices = voicesFor(story.language);
  const view = (no: number) => story.chapters.find((c) => c.chapterNo === no)!;
  // docs/37 phase B: a sample line for each speaker's voice preview, and voices two speakers would share.
  const firstLine = (speaker: string) => draft.chapters.flatMap((c) => c.lines).find((l) => l.speaker === speaker)?.text ?? '';
  const sameVoice = (c: StoryBible['characters'][number]) =>
    !c.voice ? null : c.voice === draft.narratorVoice ? 'the narrator' : chars.find((o) => o.id !== c.id && o.voice === c.voice)?.name ?? null;
  const voiced = chars.filter((c) => c.voice);
  const estOf = (ch: StoryChapter) => Math.round(ch.lines.map((l) => l.text).join(' ').split(/\s+/).filter(Boolean).length / wordsPerSecond);
  const totalSec = draft.chapters.reduce((t, c) => t + estOf(c), 0);
  const setChapter = (no: number, f: (c: StoryChapter) => StoryChapter) => setDraft((d) => d && { ...d, chapters: d.chapters.map((c) => (c.chapterNo === no ? f(structuredClone(c)) : c)) });
  const setLine = (no: number, k: number, patch: Partial<StoryLine>) => setChapter(no, (c) => ({ ...c, lines: c.lines.map((l, j) => (j === k ? { ...l, ...patch } : l)) }));
  const setBible = (f: (b: StoryBible) => StoryBible) => setDraft((d) => d && { ...d, bible: f(structuredClone(d.bible)) });
  const anyLive = story.chapters.some((c) => c.state === 'producing');
  const toProduce = story.chapters.filter((c) => c.state === 'draft' || c.state === 'failed' || c.stale).length;
  const checks = storyChecks(draft, { language: story.language, minutes: story.minutes, style: story.style });
  const estOf2 = (no: number) => est.data?.chapters.find((c) => c.chapterNo === no);
  const savedLook = (cid: string) => story.bible.characters.find((c) => c.id === cid)?.look;
  const previewing = preview === null ? null : draft.chapters.find((c) => c.chapterNo === preview) ?? null;

  return (
    <div className="pb-20">
      <PageHeader
        crumbs={[{ label: 'Story Mode', href: '/stories' }, { label: story.title }]}
        title={story.title}
        subtitle={story.logline}
        actions={<>
          <Link href={`/projects/${story.projectId}`}><Button variant="secondary"><Icon name="folder" className="h-4 w-4" />Project</Button></Link>
          <Button onClick={() => produceAll.mutate()} disabled={dirty || produceAll.isPending || !toProduce} title={dirty ? 'Save your edits first' : est.data ? `Estimated cost: ${money(est.data.remainingUsd)}` : undefined}>
            <Icon name="play" className="h-4 w-4" />{produceAll.isPending ? 'Starting…' : `Produce ${toProduce === story.chapters.length ? 'all chapters' : `${toProduce} chapter${toProduce === 1 ? '' : 's'}`}`}
            {!produceAll.isPending && toProduce > 0 && est.data && <span className="font-mono text-xs opacity-80">· {money(est.data.remainingUsd)}</span>}
          </Button>
        </>}
      />
      <ErrorBanner error={q.error ?? save.error ?? produce.error ?? produceAll.error} />
      {produceAll.data && produceAll.data.data.skipped.some((x) => x.reason !== 'already approved' && x.reason !== 'already running') && (
        <div className="mb-4 rounded-ctl border border-line bg-warn-soft px-3 py-2 text-base text-warn">
          {produceAll.data.data.skipped.filter((x) => x.reason !== 'already approved' && x.reason !== 'already running').map((x) => `Chapter ${x.chapterNo}: ${x.reason}`).join(' · ')}
        </div>
      )}

      <div className="mb-5 grid gap-3 sm:grid-cols-4">
        <StatTile label="Length" value={fmtDur(totalSec)} hint={`target ${story.minutes} min`} icon="clock" />
        <StatTile label="Chapters approved" value={`${story.approvedChapters} / ${story.chapters.length}`} icon="check" tone={story.approvedChapters === story.chapters.length ? 'ok' : undefined} />
        <StatTile label="Cast" value={chars.length} hint={`${places.length} places`} icon="users" />
        <StatTile label="Style" value={<span className="flex items-center gap-2 font-sans text-md font-semibold"><Swatch style={story.style} className="h-4 w-10" />{STYLE_INFO[story.style]?.label}</span>} hint={`${genreLabel(story.genre)} · ${story.language.toUpperCase()}${story.simulated ? ' · simulated' : ''}`} icon="palette" />
      </div>

      <Card className="mb-5 p-4">
        <div className="mb-2 flex items-center justify-between text-sm text-fg-2">
          <span className="font-medium text-fg">Story arc</span>
          <span>{anyLive ? 'Chapters in production update live' : 'Click a chapter to edit its lines'}</span>
        </div>
        <ArcStrip active={open} onPick={(no) => { setOpen(no); document.getElementById(`ch-${no}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}
          chapters={draft.chapters.map((c) => ({ chapterNo: c.chapterNo, title: c.title, beat: c.beat, estSeconds: estOf(c), state: view(c.chapterNo).state }))} />
      </Card>

      <div className="mb-5 grid gap-4 lg:grid-cols-2">
        <StoryCost estimate={est.data} loading={est.isFetching} error={est.error} />
        <StoryChecks checks={checks} />
      </div>

      <FullStory story={story} disabled={dirty} />

      {problems.length > 0 && (
        <div role="alert" className="mb-4 rounded-ctl border border-line bg-bad-soft px-3 py-2 text-base text-bad">
          Fix before saving: {problems.slice(0, 3).join(' ')}{problems.length > 3 ? ` (+${problems.length - 3} more)` : ''}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Chapters */}
        <div className="space-y-3">
          {draft.chapters.map((ch) => {
            const v = view(ch.chapterNo);
            const isOpen = open === ch.chapterNo;
            const est = estOf(ch);
            const busy = v.state === 'producing' || v.state === 'in_review';
            return (
              <Card key={ch.chapterNo} id={`ch-${ch.chapterNo}`} className={cx('scroll-mt-20 p-0', isOpen && 'border-line-2')}>
                <div className="flex flex-wrap items-center gap-3 p-4">
                  <button type="button" onClick={() => setOpen(isOpen ? null : ch.chapterNo)} aria-expanded={isOpen} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-2 text-base font-semibold">{ch.chapterNo}</button>
                  <div className="min-w-0 flex-1">
                    <Input value={ch.title} onChange={(e) => setChapter(ch.chapterNo, (c) => ({ ...c, title: e.target.value }))} className="h-8 border-transparent px-1 text-md font-semibold hover:border-line focus:border-accent" aria-label={`Chapter ${ch.chapterNo} title`} />
                    <p className="truncate px-1 text-sm text-fg-2">{ch.summary}</p>
                  </div>
                  <Badge>{BEAT_LABEL[ch.beat]}</Badge>
                  <span className={cx('text-sm tabular-nums', est > 180 ? 'text-bad' : 'text-fg-2')}>{fmtDur(est)}</span>
                  {estOf2(ch.chapterNo)?.toProduce && <span className="font-mono text-xs text-fg-3" title="Estimated cost to produce this chapter">{money(estOf2(ch.chapterNo)!.costUsd)}</span>}
                  <ChapterState state={v.state} />
                  {v.stale && <Badge tone="warn">Edited after production</Badge>}
                  <div className="flex gap-2">
                    <Button variant="secondary" className="h-8" onClick={() => setPreview(ch.chapterNo)} title="Play this chapter with your browser's voice (free, uses unsaved edits)">
                      <Icon name="eye" className="h-3.5 w-3.5" />Preview
                    </Button>
                    {v.videoId && (v.runId || v.state !== 'draft') && <Link href={`/projects/${story.projectId}/videos/${v.videoId}`}><Button variant="secondary" className="h-8">Open video</Button></Link>}
                    {v.state !== 'approved' && !busy && (
                      <Button className="h-8" onClick={() => produce.mutate(ch.chapterNo)} disabled={dirty || produce.isPending} title={dirty ? 'Save your edits first' : undefined}>
                        <Icon name={v.state === 'failed' || v.stale ? 'retry' : 'play'} className="h-3.5 w-3.5" />{v.state === 'failed' || v.stale ? 'Produce again' : 'Produce'}
                      </Button>
                    )}
                  </div>
                </div>
                {isOpen && (
                  <div className="border-t border-line">
                    <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2/50 px-4 py-2 text-sm">
                      <Icon name="wave" className="h-3.5 w-3.5 text-fg-3" />
                      <span className="text-fg-2">Music</span>
                      <Select value={ch.music ?? ''} onChange={(e) => setChapter(ch.chapterNo, (c) => ({ ...c, music: (e.target.value || null) as MusicTrack | null }))} className="h-7 text-sm sm:!w-72" aria-label={`Chapter ${ch.chapterNo} music`}>
                        <option value="">Auto for a {BEAT_LABEL[ch.beat].toLowerCase()}: {trackLabel(storyMusicFor(ch.beat, story.genre))}</option>
                        {MUSIC_TRACKS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                      </Select>
                      <span className="text-xs text-fg-3">Plays under the voice and ducks while anyone speaks.</span>
                    </div>
                    <ol className="divide-y divide-line">
                      {ch.lines.map((l, k) => (
                        <li key={k} className="grid gap-2 p-3 sm:grid-cols-[150px_minmax(0,1fr)]">
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-1.5 text-xs text-fg-3"><span className="tabular-nums">{String(k + 1).padStart(2, '0')}</span><span className="h-2 w-2 rounded-full" style={{ background: charColor(l.speaker) }} /></div>
                            <Select value={l.speaker} onChange={(e) => setLine(ch.chapterNo, k, { speaker: e.target.value })} className="h-8 text-sm" aria-label="Speaker">
                              <option value="narrator">Narrator</option>
                              {chars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </Select>
                            <Select value={l.kind} onChange={(e) => setLine(ch.chapterNo, k, { kind: e.target.value as StoryLine['kind'] })} className="h-8 text-sm" aria-label="Picture type">
                              {STORY_KINDS.map((x) => <option key={x} value={x}>{KIND_LABEL[x]}</option>)}
                            </Select>
                          </div>
                          <div className="min-w-0 space-y-1.5">
                            <Textarea rows={2} value={l.text} maxLength={600} onChange={(e) => setLine(ch.chapterNo, k, { text: e.target.value })} aria-label={`Line ${k + 1}`} className={cx(l.speaker !== 'narrator' && 'italic')} />
                            {rewriting === `${ch.chapterNo}:${k}` && (
                              <RewriteLine storyId={story.id} chapterNo={ch.chapterNo} line={k} text={l.text} onClose={() => setRewriting(null)} onDone={(r) => setLine(ch.chapterNo, k, { text: r.text, caption: r.caption })} />
                            )}
                            <div className="grid grid-cols-2 gap-1.5 md:grid-cols-[minmax(0,1fr)_minmax(0,170px)_92px_92px]">
                              <Input value={l.caption} maxLength={60} onChange={(e) => setLine(ch.chapterNo, k, { caption: e.target.value })} className="col-span-2 h-7 text-sm md:col-span-1" aria-label="On-screen caption" placeholder="On-screen caption" />
                              <Select value={l.place ?? ''} onChange={(e) => setLine(ch.chapterNo, k, { place: e.target.value || null })} className="col-span-2 h-7 text-sm md:col-span-1" aria-label="Place">
                                <option value="">No set place</option>
                                {places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                              </Select>
                              <Select value={l.time} onChange={(e) => setLine(ch.chapterNo, k, { time: e.target.value as StoryLine['time'] })} className="h-7 text-sm" aria-label="Time of day">
                                {STORY_TIMES.map((x) => <option key={x} value={x}>{x}</option>)}
                              </Select>
                              <Select value={l.shot} onChange={(e) => setLine(ch.chapterNo, k, { shot: e.target.value as StoryLine['shot'] })} className="h-7 text-sm" aria-label="Shot">
                                {STORY_SHOTS.map((x) => <option key={x} value={x}>{x}</option>)}
                              </Select>
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="mr-1 text-xs text-fg-3">In the picture</span>
                              <span className="flex flex-wrap gap-1" aria-label="In the picture">
                                {chars.map((c) => {
                                  const on = l.cast.includes(c.id);
                                  return (
                                    <button key={c.id} type="button" aria-pressed={on} onClick={() => setLine(ch.chapterNo, k, { cast: on ? l.cast.filter((x) => x !== c.id) : [...l.cast, c.id].slice(0, 4) })}
                                      className={cx('rounded-full border px-2 py-0.5 text-xs', on ? 'border-transparent text-white' : 'border-line text-fg-3 hover:text-fg')} style={on ? { background: charColor(c.id) } : undefined}>
                                      {c.name}
                                    </button>
                                  );
                                })}
                              </span>
                              <span className="ml-auto flex gap-1">
                                <button type="button" className="rounded p-1 text-fg-3 hover:bg-surface-2 hover:text-accent" title="Rewrite this line with AI" aria-label="Rewrite line"
                                  onClick={() => setRewriting(rewriting === `${ch.chapterNo}:${k}` ? null : `${ch.chapterNo}:${k}`)}><Icon name="spark" className="h-3.5 w-3.5" /></button>
                                <button type="button" className="rounded p-1 text-fg-3 hover:bg-surface-2 hover:text-fg disabled:opacity-30" disabled={ch.lines.length >= 20} title="Add a line after this one" aria-label="Add line"
                                  onClick={() => setChapter(ch.chapterNo, (c) => ({ ...c, lines: [...c.lines.slice(0, k + 1), { ...l, speaker: 'narrator', text: '…', caption: '…' }, ...c.lines.slice(k + 1)] }))}><Icon name="plus" className="h-3.5 w-3.5" /></button>
                                <button type="button" className="rounded p-1 text-fg-3 hover:bg-surface-2 hover:text-bad disabled:opacity-30" disabled={ch.lines.length <= 3} title="Remove this line" aria-label="Remove line"
                                  onClick={() => setChapter(ch.chapterNo, (c) => ({ ...c, lines: c.lines.filter((_, j) => j !== k) }))}><Icon name="trash" className="h-3.5 w-3.5" /></button>
                              </span>
                            </div>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </Card>
            );
          })}
        </div>

        {/* Story bible */}
        <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
          <Card className="p-4">
            <p className="text-base font-semibold">Story bible</p>
            <p className="mb-3 text-sm text-fg-2">These looks are repeated in every scene, so characters and places stay the same across chapters.</p>
            <label className="mb-3 block text-sm">
              <span className="mb-1 block text-fg-2">Narrator</span>
              <span className="flex items-center gap-1.5">
                <Select value={draft.narratorVoice} onChange={(e) => setDraft({ ...draft, narratorVoice: e.target.value })} className="h-8 min-w-0 flex-1 text-sm">
                  {voices.map((v) => <option key={v.id} value={v.id}>{v.label} · {v.accent}</option>)}
                </Select>
                <HearVoice projectId={story.projectId} voice={draft.narratorVoice} text={firstLine('narrator')} label="the narrator" />
              </span>
            </label>
            <ul className="space-y-3">
              {chars.map((c, k) => (
                <li key={c.id} className="rounded-ctl border border-line p-3">
                  <CharacterRef storyId={story.id} character={c} refs={story.refs} lookUnsaved={c.look !== savedLook(c.id)} />
                  <div className="mb-1.5 flex items-center gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white" style={{ background: charColor(c.id) }}>{c.name.slice(0, 1)}</span>
                    <Input value={c.name} onChange={(e) => setBible((b) => { b.characters[k].name = e.target.value; return b; })} className="h-7 text-sm font-medium" aria-label="Character name" />
                  </div>
                  <p className="mb-1.5 text-xs text-fg-2">{c.role}</p>
                  <Textarea rows={3} value={c.look} maxLength={400} onChange={(e) => setBible((b) => { b.characters[k].look = e.target.value; return b; })} className="text-sm" aria-label={`${c.name}'s look`} />
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <Select value={c.voice ?? ''} onChange={(e) => setBible((b) => { b.characters[k].voice = e.target.value || null; return b; })} className="h-7 min-w-0 flex-1 text-sm" aria-label={`${c.name}'s voice`}>
                      <option value="">Narrator reads their lines</option>
                      {voices.map((v) => <option key={v.id} value={v.id}>{v.label} · {v.gender}</option>)}
                    </Select>
                    {c.voice && <HearVoice projectId={story.projectId} voice={c.voice} text={firstLine(c.id)} label={c.name} />}
                  </div>
                  {sameVoice(c) && <p className="mt-1 text-xs text-warn">Same voice as {sameVoice(c)}: listeners may not tell them apart.</p>}
                </li>
              ))}
            </ul>
            <p className="mb-2 mt-4 text-sm font-medium">Places</p>
            <ul className="space-y-2">
              {places.map((p, k) => (
                <li key={p.id} className="rounded-ctl border border-line p-2.5">
                  <Input value={p.name} onChange={(e) => setBible((b) => { b.places[k].name = e.target.value; return b; })} className="mb-1.5 h-7 text-sm font-medium" aria-label="Place name" />
                  <Textarea rows={2} value={p.look} maxLength={400} onChange={(e) => setBible((b) => { b.places[k].look = e.target.value; return b; })} className="text-sm" aria-label={`${p.name} look`} />
                </li>
              ))}
            </ul>
          </Card>
          <Card className="p-4 text-sm text-fg-2">
            <p className="mb-1 font-medium text-fg">How a chapter is made</p>
            <ol className="list-decimal space-y-1 pl-4">
              <li>Storyboard from the lines and the bible (16:9).</li>
              <li>Voice: {voiceName(draft.narratorVoice)} narrates{voiced.length ? <>; {voiced.map((c) => `${c.name} speaks as ${voiceName(c.voice)}`).join(', ')}</> : ''}{chars.length > voiced.length ? '. Characters without a voice are read by the narrator' : ''}. Captions change with each speaker. Changing a voice marks the chapters it speaks in for another run.</li>
              <li>Pictures: stills get a slow camera move, motion lines become animated graphics, hero lines become AI video clips. Each character keeps one reference picture, so they look the same in every chapter.</li>
              <li>The edit with each chapter&apos;s music bed (picked from its beat unless you choose one), then quality checks.</li>
              <li>The client approves the chapter. Approved chapters are joined into the full story.</li>
            </ol>
          </Card>
        </aside>
      </div>

      {previewing && (
        <ChapterPreview open onClose={() => setPreview(null)} title={previewing.title} chapterNo={previewing.chapterNo} lines={previewing.lines} bible={draft.bible} refs={story.refs} language={story.language} />
      )}

      <UnsavedBar show={dirty} saving={save.isPending} onSave={() => { if (!problems.length) save.mutate(); }} onReset={() => base && setDraft(structuredClone(base))} />
    </div>
  );
}
