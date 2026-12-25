'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  defaultVoice, SCRIPT_LANGUAGES, STORY_GENRE_LABELS, STORY_GENRES, STORY_MAX_MINUTES, STORY_MIN_MINUTES, STORY_STYLES, storyChapterCount, voicesFor,
  type ScriptLanguage, type StoryGenre, type StoryStyle, type StoryView,
} from '@cf/shared';
import { Icon } from '../../../../components/icons';
import { cx } from '../../../../components/list-kit';
import { STYLE_INFO, Swatch } from '../../../../components/story';
import { Button, Card, ErrorBanner, Field, PageHeader, Select, Spinner, Textarea } from '../../../../components/ui';
import { api, type Client, type Page } from '../../../../lib/api';

const IDEAS: { genre: StoryGenre; text: string }[] = [
  { genre: 'folk', text: 'A lamp-maker\'s daughter discovers the lamps of her village can hold memories, and a greedy official wants them.' },
  { genre: 'mythology', text: 'A young archer must cross three enchanted rivers to return a stolen bow to the gods before the monsoon fails.' },
  { genre: 'kids', text: 'A shy elephant calf who is afraid of water has to lead the herd to the river during a heatwave.' },
  { genre: 'mystery', text: 'In a hill station hotel, the clocks all stop at 3:17 every night, and a retired postman decides to find out why.' },
];

const STAGES = ['Reading your idea', 'Casting characters and places', 'Writing the chapters', 'Checking every line against the bible', 'Setting up the chapter videos'];

export default function NewStoryPage() {
  const router = useRouter();
  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  const [form, setForm] = useState({ clientId: '', idea: '', genre: 'folk' as StoryGenre, style: 'storybook' as StoryStyle, language: 'en' as ScriptLanguage, minutes: 8, narratorVoice: '' });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const live = (clients.data?.items ?? []).filter((c) => !c.archivedAt);
  useEffect(() => { if (!form.clientId && live.length) set('clientId', live[0].id); }, [live.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const voices = voicesFor(form.language);
  const voice = voices.some((v) => v.id === form.narratorVoice) ? form.narratorVoice : defaultVoice(form.language);
  const chapters = storyChapterCount(form.minutes);

  const create = useMutation({
    mutationFn: () => api<StoryView>('/stories', { method: 'POST', body: { ...form, idea: form.idea.trim(), narratorVoice: voice } }),
    onSuccess: (r) => router.push(`/stories/${r.data.id}`),
  });
  // While the writer works (up to a couple of minutes), show which part it is on.
  const [stage, setStage] = useState(0);
  useEffect(() => {
    if (!create.isPending) { setStage(0); return; }
    const t = setInterval(() => setStage((s) => Math.min(STAGES.length - 1, s + 1)), 9000);
    return () => clearInterval(t);
  }, [create.isPending]);

  const ideaOk = form.idea.trim().length >= 10;
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="New story" subtitle="Describe the story. You'll review the bible and every line before anything is produced." crumbs={[{ label: 'Story Mode', href: '/stories' }, { label: 'New story' }]} />
      {create.isPending ? (
        <Card className="flex flex-col items-center px-6 py-14 text-center">
          <Spinner label="" />
          <p className="mt-4 text-md font-medium">Writing a {form.minutes}-minute story in {chapters} chapters</p>
          <ol className="mt-4 space-y-1.5 text-left text-base">
            {STAGES.map((s, k) => (
              <li key={s} className={cx('flex items-center gap-2', k < stage ? 'text-fg-2' : k === stage ? 'text-fg' : 'text-fg-3')}>
                <Icon name={k < stage ? 'check' : k === stage ? 'spark' : 'clock'} className="h-4 w-4" />{s}
              </li>
            ))}
          </ol>
          <p className="mt-4 text-sm text-fg-3">This usually takes under two minutes.</p>
        </Card>
      ) : (
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); if (ideaOk && form.clientId) create.mutate(); }}>
          <ErrorBanner error={create.error} />
          <Card className="space-y-4 p-5">
            <Field label="Story idea" hint="A sentence or a paragraph: who it's about, what they want, what stands in the way.">
              <Textarea rows={4} value={form.idea} maxLength={2000} onChange={(e) => set('idea', e.target.value)} placeholder="A lamp-maker's daughter discovers…" />
            </Field>
            <div className="flex flex-wrap gap-2">
              {IDEAS.map((i) => (
                <button key={i.text} type="button" onClick={() => setForm((f) => ({ ...f, idea: i.text, genre: i.genre }))} className="rounded-full border border-line px-3 py-1 text-sm text-fg-2 hover:border-line-2 hover:text-fg">
                  <Icon name="spark" className="mr-1 inline h-3.5 w-3.5" />{STORY_GENRE_LABELS[i.genre]}: {i.text.slice(0, 48)}…
                </button>
              ))}
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Client">
                <Select value={form.clientId} onChange={(e) => set('clientId', e.target.value)}>
                  {!live.length && <option value="">No clients yet</option>}
                  {live.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
              <Field label="Genre">
                <Select value={form.genre} onChange={(e) => set('genre', e.target.value as StoryGenre)}>
                  {STORY_GENRES.map((g) => <option key={g} value={g}>{STORY_GENRE_LABELS[g]}</option>)}
                </Select>
              </Field>
              <Field label="Language">
                <Select value={form.language} onChange={(e) => set('language', e.target.value as ScriptLanguage)}>
                  {SCRIPT_LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                </Select>
              </Field>
            </div>
          </Card>

          <Card className="p-5">
            <p className="mb-3 text-base font-medium">Picture style</p>
            <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Picture style">
              {STORY_STYLES.map((s) => (
                <button
                  key={s} type="button" role="radio" aria-checked={form.style === s} onClick={() => set('style', s)}
                  className={cx('rounded-card border p-3 text-left transition-colors', form.style === s ? 'border-fg bg-surface-2' : 'border-line hover:border-line-2')}
                >
                  <Swatch style={s} className="mb-2 h-8 w-full" />
                  <span className="block text-base font-medium">{STYLE_INFO[s].label}</span>
                  <span className="block text-sm text-fg-2">{STYLE_INFO[s].blurb}</span>
                </button>
              ))}
            </div>
          </Card>

          <Card className="grid gap-5 p-5 sm:grid-cols-2">
            <Field label={`Length: about ${form.minutes} minutes`} hint={`${chapters} chapters of about ${Math.round((form.minutes * 60) / chapters)} seconds. Each chapter is produced and approved on its own.`}>
              <input type="range" min={STORY_MIN_MINUTES} max={STORY_MAX_MINUTES} value={form.minutes} onChange={(e) => set('minutes', Number(e.target.value))} className="w-full accent-[var(--accent)]" aria-label="Length in minutes" />
            </Field>
            <Field label="Narrator voice" hint="Characters get their own voices in the bible; you can change them before producing.">
              <Select value={voice} onChange={(e) => set('narratorVoice', e.target.value)}>
                {voices.map((v) => <option key={v.id} value={v.id}>{v.label} · {v.accent} · {v.gender}</option>)}
              </Select>
            </Field>
          </Card>

          <div className="flex items-center justify-end gap-3">
            <span className="text-sm text-fg-3">Writing the story is one AI call; nothing is rendered until you produce a chapter.</span>
            <Button type="submit" disabled={!ideaOk || !form.clientId}><Icon name="spark" className="h-4 w-4" />Write the story</Button>
          </div>
        </form>
      )}
    </div>
  );
}
