'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import {
  EPISODE_DEFAULT_MUSIC, EPISODE_FORMAT_LABELS, EPISODE_FORMATS, EPISODE_MAX_MINUTES, EPISODE_MIN_MINUTES, EPISODE_SEGMENT_LABELS, episodePlan, MUSIC_TRACKS,
  SCRIPT_LANGUAGES, voicesFor, type EpisodeFormat, type EpisodeView, type MusicTrack, type ScriptLanguage,
} from '@cf/shared';
import { FORMAT_ICON, hostColor } from '../../../../components/episode';
import { Icon } from '../../../../components/icons';
import { cx } from '../../../../components/list-kit';
import { Button, Card, ErrorBanner, Field, Input, PageHeader, Select, Spinner, Textarea } from '../../../../components/ui';
import { api, type Client, type Page } from '../../../../lib/api';

const TOPICS: { format: EpisodeFormat; text: string }[] = [
  { format: 'cohost', text: 'Why most people quit learning a language after a month, and the three habits of those who don\'t.' },
  { format: 'interview', text: 'A founder explains how they got their first 100 paying customers without ads.' },
  { format: 'solo', text: 'Five money mistakes people make in their first job, and what to do instead.' },
  { format: 'narrative', text: 'The true story of how the humble shipping container changed world trade.' },
];
const STAGES = ['Reading your topic', 'Planning the segments', 'Writing every line for your hosts', 'Checking speakers and length', 'Setting up the episode'];
const DEFAULT_NAMES = [['Maya', 'Host'], ['Dev', 'Co-host'], ['Asha', 'Co-host'], ['Ravi', 'Guest']] as const;
type Host = { name: string; role: string; voice: string };

/** Hosts a format starts with: alternating voices of the language (local first), so two hosts never share one. */
function hostsFor(format: EpisodeFormat, language: string): Host[] {
  const voices = voicesFor(language);
  const ordered = [...voices.filter((v) => v.language !== 'multi'), ...voices.filter((v) => v.language === 'multi')];
  const f = ordered.filter((v) => v.gender === 'female'), m = ordered.filter((v) => v.gender === 'male');
  const pickVoice = (k: number) => (k % 2 === 0 ? f[Math.floor(k / 2)] ?? m[0] : m[Math.floor(k / 2)] ?? f[0])?.id ?? ordered[0]!.id;
  const [min] = EPISODE_FORMAT_LABELS[format].hosts;
  const roles = format === 'interview' ? ['Host', 'Guest expert'] : format === 'narrative' ? ['Narrator'] : format === 'solo' ? ['Host'] : ['Co-host', 'Co-host'];
  return Array.from({ length: min }, (_, k) => ({ name: format === 'narrative' && k === 0 ? 'Narrator' : DEFAULT_NAMES[k]![0], role: roles[k] ?? DEFAULT_NAMES[k]![1], voice: pickVoice(k) }));
}

export default function NewEpisodePage() {
  const router = useRouter();
  const clients = useQuery({ queryKey: ['clients'], queryFn: async () => (await api<Page<Client>>('/clients?limit=100')).data });
  const [form, setForm] = useState({ clientId: '', topic: '', format: 'cohost' as EpisodeFormat, language: 'en' as ScriptLanguage, minutes: 8, music: '' as MusicTrack | 'none' | '' });
  const [hosts, setHosts] = useState<Host[]>(() => hostsFor('cohost', 'en'));
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const live = (clients.data?.items ?? []).filter((c) => !c.archivedAt);
  useEffect(() => { if (!form.clientId && live.length) set('clientId', live[0].id); }, [live.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new format or language resets the hosts to that format's defaults (names typed so far are kept).
  useEffect(() => { setHosts((old) => hostsFor(form.format, form.language).map((h, k) => ({ ...h, name: old[k]?.name && old[k]!.name !== DEFAULT_NAMES[k]?.[0] ? old[k]!.name : h.name }))); }, [form.format, form.language]);
  const voices = voicesFor(form.language);
  const [min, max] = EPISODE_FORMAT_LABELS[form.format].hosts;
  const music = (form.music || EPISODE_DEFAULT_MUSIC[form.format]) as MusicTrack | 'none';
  const plan = useMemo(() => episodePlan(form.minutes), [form.minutes]);
  const shared = new Set(hosts.map((h) => h.voice)).size < hosts.length;

  const create = useMutation({
    mutationFn: () => api<EpisodeView>('/episodes', { method: 'POST', body: { clientId: form.clientId, topic: form.topic.trim(), format: form.format, language: form.language, minutes: form.minutes, music, hosts } }),
    onSuccess: (r) => router.push(`/episodes/${r.data.id}`),
  });
  const [stage, setStage] = useState(0);
  useEffect(() => {
    if (!create.isPending) { setStage(0); return; }
    const t = setInterval(() => setStage((s) => Math.min(STAGES.length - 1, s + 1)), 8000);
    return () => clearInterval(t);
  }, [create.isPending]);

  const topicOk = form.topic.trim().length >= 10;
  const hostsOk = hosts.length >= min && hosts.length <= max && hosts.every((h) => h.name.trim() && h.role.trim());
  const clientName = live.find((c) => c.id === form.clientId)?.name;
  const segSec = Math.round((form.minutes * 60) / plan.length);
  return (
    <div>
      <PageHeader title="New episode" subtitle="Give a topic and pick your hosts. You'll review every line before anything is recorded." crumbs={[{ label: 'Episodes', href: '/episodes' }, { label: 'New episode' }]} />
      {create.isPending ? (
        <Card className="mx-auto flex max-w-2xl flex-col items-center px-6 py-14 text-center">
          <Spinner label="" />
          <p className="mt-4 text-md font-medium">Writing a {form.minutes}-minute {EPISODE_FORMAT_LABELS[form.format].label.toLowerCase()} episode in {plan.length} segments</p>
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
        <form className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]" onSubmit={(e) => { e.preventDefault(); if (topicOk && hostsOk && form.clientId) create.mutate(); }}>
          <div className="min-w-0 space-y-5">
            <ErrorBanner error={create.error} />
            <Card className="space-y-4 p-5">
              <Field label="Topic" hint="What the episode is about and what the listener should walk away with.">
                <Textarea rows={3} value={form.topic} maxLength={2000} onChange={(e) => set('topic', e.target.value)} placeholder="Why most people quit learning a language after a month…" />
              </Field>
              <div className="flex flex-wrap gap-2">
                {TOPICS.map((t) => (
                  <button key={t.text} type="button" onClick={() => setForm((f) => ({ ...f, topic: t.text, format: t.format }))} className="rounded-full border border-line px-3 py-1 text-sm text-fg-2 hover:border-line-2 hover:text-fg">
                    <Icon name="spark" className="mr-1 inline h-3.5 w-3.5" />{EPISODE_FORMAT_LABELS[t.format].label}: {t.text.slice(0, 46)}…
                  </button>
                ))}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Client">
                  <Select value={form.clientId} onChange={(e) => set('clientId', e.target.value)}>
                    {!live.length && <option value="">No clients yet</option>}
                    {live.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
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
              <p className="mb-3 text-base font-medium">Format</p>
              <div className="grid gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Format">
                {EPISODE_FORMATS.map((f) => (
                  <button key={f} type="button" role="radio" aria-checked={form.format === f} onClick={() => set('format', f)}
                    className={cx('rounded-card border p-3 text-left transition-colors', form.format === f ? 'border-ok bg-ok-soft' : 'border-line hover:border-line-2')}>
                    <span className={cx('mb-2 grid h-8 w-8 place-items-center rounded-[10px]', form.format === f ? 'bg-ok text-white' : 'bg-surface-3 text-fg-2')}><Icon name={FORMAT_ICON[f]} className="h-4 w-4" /></span>
                    <span className="block text-base font-medium">{EPISODE_FORMAT_LABELS[f].label}</span>
                    <span className="block text-sm text-fg-2">{EPISODE_FORMAT_LABELS[f].hint}</span>
                  </button>
                ))}
              </div>
            </Card>

            <Card className="p-5">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-base font-medium">Hosts <span className="text-sm font-normal text-fg-3">({min === max ? min : `${min}–${max}`})</span></p>
                {hosts.length < max && <Button type="button" variant="secondary" onClick={() => setHosts((h) => [...h, { name: DEFAULT_NAMES[h.length]![0], role: form.format === 'interview' ? 'Guest' : form.format === 'narrative' ? 'Voice in the story' : 'Co-host', voice: voices.find((v) => !h.some((x) => x.voice === v.id))?.id ?? voices[0]!.id }])}><Icon name="plus" className="h-4 w-4" />Add</Button>}
              </div>
              <ul className="space-y-2">
                {hosts.map((h, k) => (
                  <li key={k} className="grid items-center gap-2 sm:grid-cols-[28px_1fr_1fr_1.3fr_32px]">
                    <span className="grid h-7 w-7 place-items-center rounded-full text-xs font-semibold text-white" style={{ background: hostColor(`h${k + 1}`) }}>{h.name.slice(0, 1) || k + 1}</span>
                    <Input aria-label={`Host ${k + 1} name`} value={h.name} maxLength={60} onChange={(e) => setHosts((all) => all.map((x, j) => (j === k ? { ...x, name: e.target.value } : x)))} />
                    <Input aria-label={`Host ${k + 1} role`} value={h.role} maxLength={120} onChange={(e) => setHosts((all) => all.map((x, j) => (j === k ? { ...x, role: e.target.value } : x)))} />
                    <Select aria-label={`Host ${k + 1} voice`} value={h.voice} onChange={(e) => setHosts((all) => all.map((x, j) => (j === k ? { ...x, voice: e.target.value } : x)))}>
                      {voices.map((v) => <option key={v.id} value={v.id}>{v.label} · {v.accent} · {v.gender}</option>)}
                    </Select>
                    {hosts.length > min ? <button type="button" aria-label={`Remove ${h.name}`} onClick={() => setHosts((all) => all.filter((_, j) => j !== k))} className="grid h-8 w-8 place-items-center rounded-ctl text-fg-3 hover:bg-surface-2 hover:text-fg"><Icon name="x" className="h-4 w-4" /></button> : <span />}
                  </li>
                ))}
              </ul>
              <p className={cx('mt-2 text-sm', shared ? 'text-warn' : 'text-fg-3')}>{shared ? 'Two hosts share a voice: listeners will not tell them apart.' : 'Kokoro voices run on this machine for free. You can hear each voice on the episode page.'}</p>
            </Card>

            <Card className="grid gap-5 p-5 sm:grid-cols-2">
              <Field label={`Length: about ${form.minutes} minutes`} hint={`${plan.length} segments of about ${segSec} seconds; each becomes a chapter in podcast apps.`}>
                <input type="range" min={EPISODE_MIN_MINUTES} max={EPISODE_MAX_MINUTES} value={form.minutes} onChange={(e) => set('minutes', Number(e.target.value))} className="w-full accent-[var(--ok)]" aria-label="Length in minutes" />
              </Field>
              <Field label="Music bed" hint="Plays alone for the intro and outro, and ducks under the voices.">
                <Select value={music} onChange={(e) => set('music', e.target.value as MusicTrack | 'none')}>
                  {MUSIC_TRACKS.map((t) => <option key={t.id} value={t.id}>{t.label} · {t.hint}</option>)}
                  <option value="none">No music (voice only)</option>
                </Select>
              </Field>
            </Card>
          </div>

          <aside className="space-y-4 xl:sticky xl:top-4" aria-label="Your episode">
            <Card className="overflow-hidden">
              <div className="relative h-28 overflow-hidden bg-gradient-to-br from-ok/80 via-ok/40 to-surface-2">
                <svg aria-hidden viewBox="0 0 360 112" className="absolute inset-x-0 bottom-0 h-16 w-full text-white/70" preserveAspectRatio="none">
                  {Array.from({ length: 60 }, (_, k) => { const h = 8 + Math.abs(Math.sin(k * 0.7) * Math.cos(k * 0.23)) * 70; return <rect key={k} x={k * 6 + 1} y={(112 - h) / 2} width="3" height={h} rx="1.5" fill="currentColor" />; })}
                </svg>
                <span className="absolute left-4 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/25 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-white"><Icon name="wave" className="h-3 w-3" />Podcast{clientName ? ` · ${clientName}` : ''}</span>
              </div>
              <div className="space-y-4 p-5">
                <div>
                  <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-fg-3">Your episode</p>
                  <p className={cx('mt-1 line-clamp-3 text-base leading-[1.45]', form.topic.trim() ? 'text-fg' : 'text-fg-3')}>{form.topic.trim() || 'Write a topic, or pick one of the examples.'}</p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {hosts.map((h, k) => <span key={k} className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-sm"><span className="h-2 w-2 rounded-full" style={{ background: hostColor(`h${k + 1}`) }} />{h.name || `Host ${k + 1}`}</span>)}
                </div>
                <div>
                  <div className="mb-1.5 flex items-baseline justify-between text-sm">
                    <span className="font-medium">{plan.length} segments</span>
                    <span className="font-mono text-xs text-fg-3">~{form.minutes} min · MP3 + 16:9</span>
                  </div>
                  <ol className="space-y-1">
                    {plan.map((k, n) => (
                      <li key={n} className="flex items-center gap-2 text-sm">
                        <span className={cx('h-2 w-2 rounded-full', k === 'cold_open' ? 'bg-warn' : k === 'segment' ? 'bg-ok' : 'bg-ok/50')} />
                        <span className="text-fg-2">{EPISODE_SEGMENT_LABELS[k]}{k === 'segment' ? ` ${plan.slice(0, n + 1).filter((x) => x === 'segment').length}` : ''}</span>
                      </li>
                    ))}
                  </ol>
                </div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  <div><dt className="text-fg-3">Music</dt><dd className="font-medium">{music === 'none' ? 'None' : MUSIC_TRACKS.find((t) => t.id === music)?.label}</dd></div>
                  <div><dt className="text-fg-3">Loudness</dt><dd className="font-medium">−16 LUFS</dd></div>
                </dl>
              </div>
            </Card>

            <Card className="p-5">
              <p className="mb-3 text-base font-medium">What happens next</p>
              <ol className="space-y-3 text-sm">
                {([
                  ['pen', 'Every segment is written for your hosts. You edit each line, the speakers and voices before anything is recorded.'],
                  ['mic', 'One run speaks each line in its host\'s voice, mixes the music under it and masters it for podcast apps.'],
                  ['video', 'You get an MP3 with chapters and a waveform video for YouTube, sent to your client for approval.'],
                ] as const).map(([icon, text], k) => (
                  <li key={k} className="flex gap-3">
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-3 text-fg-2"><Icon name={icon} className="h-3.5 w-3.5" /></span>
                    <span className="pt-1 text-fg-2">{text}</span>
                  </li>
                ))}
              </ol>
            </Card>

            <div className="space-y-2">
              <Button type="submit" className="w-full justify-center" disabled={!topicOk || !hostsOk || !form.clientId}><Icon name="spark" className="h-4 w-4" />Write the episode</Button>
              <p className="text-center text-xs text-fg-3">{!topicOk ? 'Write at least a sentence to start.' : !hostsOk ? 'Every host needs a name and a role.' : !form.clientId ? 'Pick a client first.' : 'Writing is one AI call; nothing is recorded until you produce.'}</p>
            </div>
          </aside>
        </form>
      )}
    </div>
  );
}
