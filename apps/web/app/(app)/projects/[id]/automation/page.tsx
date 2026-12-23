'use client';
// New automation run (docs/18 §3): step 2 of "Choose project → Set up the run → Watch it build".
// Left: template, brief, video mode and test scenarios. Right: a live summary of what will run and what it costs.
import { useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { Icon, NODE_ICON, type IconName } from '../../../../../components/icons';
import { cx } from '../../../../../components/list-kit';
import { PHASES } from '../../../../../components/pipeline-canvas';
import { PlatformMark } from '../../../../../components/publishing';
import { RunStatusBadge } from '../../../../../components/run';
import { Breadcrumbs, Button, Card, ErrorBanner, Field, Input, PLATFORM_LABEL, Skeleton, Textarea } from '../../../../../components/ui';
import { ModePicker, unavailableByMode } from '../../../../../components/video';
import { api, type Project, type RunSummary, type Template, type VideoMode } from '../../../../../lib/api';
import { fmtUsd, useIdeas, useModeEstimates, useSetVideoMode, useSimulation } from '../../../../../lib/content';
import { useScope } from '../../../../../lib/video-scope';
import { useVideoDetail } from '../../../../../lib/videos';
import { SCRIPT_LANGUAGES } from '@cf/shared';

const ALL_NODES: [string, string][] = [
  ['niche', 'Niche discovery'], ['research', 'Content research'], ['script', 'Script generation'], ['story', 'Storyboard'],
  ['voice', 'Voice generation'], ['image', 'Image generation'], ['video', 'AI video generation'], ['edit', 'Auto edit & render'],
  ['qc', 'Quality control'], ['approval', 'Client approval'], ['publish', 'Publish everywhere'], ['analytics', 'Track performance'],
];
const LABEL = Object.fromEntries([['start', 'Start'], ...ALL_NODES]) as Record<string, string>;
const ORDER = ['start', ...ALL_NODES.map(([n]) => n)];

const TEMPLATE_INFO: Record<string, { icon: IconName; title: string; desc: string }> = {
  full: { icon: 'flow', title: 'Full pipeline', desc: 'Niche to published post. You pick the niche; the client approves before anything goes live.' },
  scriptvoice: { icon: 'mic', title: 'Script + voice-over', desc: 'A timed script and a narrated voice-over. No visuals, nothing published.' },
  topic: { icon: 'pen', title: 'Bring your own topic', desc: 'Skip niche and research. Start from your topic and go straight to the script.' },
  custom: { icon: 'sliders', title: 'Custom', desc: 'Choose exactly which steps run. Publishing always keeps client approval.' },
};
const LENGTHS = [15, 30, 45, 60, 90];

/** Start a run: the Automation Studio empty state is a template picker (docs/18 §3). */
export default function StartRun() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const project = useQuery({ queryKey: ['project', id], queryFn: () => api<Project>(`/projects/${id}`) });
  const templates = useQuery({ queryKey: ['templates'], queryFn: async () => (await api<{ items: Template[] }>('/templates')).data.items });
  // docs/23: on /projects/:id/videos/:videoId/automation the run is for that video; on the project route, the newest video.
  const scope = useScope(id);
  const video = useVideoDetail(scope.videoId).data?.data;
  const runs = useQuery({ queryKey: ['runs', 'project', scope.sid], queryFn: async () => (await api<{ items: RunSummary[] }>(`${scope.api}/runs`)).data.items });

  const [templateKey, setTemplateKey] = useState('full');
  const [custom, setCustom] = useState<string[]>(['script', 'voice']);
  const [failScene, setFailScene] = useState(false);
  const [qcFault, setQcFault] = useState(false);
  const setMode = useSetVideoMode(id);
  const [picked, setPicked] = useState<VideoMode | null>(null); // shown at once; the save follows
  const [topic, setTopic] = useState('');
  const [topicEdited, setTopicEdited] = useState(false);
  // docs/35 G3: the idea this video uses (picked with Make a video, or claimed by the schedule). The run writes from it;
  // the prefilled project topic is not sent, so it cannot win over the idea. A topic typed here still does.
  const ideas = useIdeas(id);
  // docs/35 G8: rehearsal switches only exist in simulation; the server ignores them with live AI.
  const simulation = useSimulation();
  const idea = ideas.data?.items.find((i) => i.chosen) ?? null;
  const [seconds, setSeconds] = useState('60');
  const [touched, setTouched] = useState(false);
  const p = project.data?.data;
  // Start from the video's (else the project's) saved topic and length.
  useEffect(() => {
    if (scope.videoId) { if (video) { setTopic(video.settings.topic ?? ''); setSeconds(String(video.settings.targetSeconds)); } return; }
    if (p) { setTopic(p.topic ?? ''); setSeconds(String(p.targetSeconds ?? 60)); }
  }, [p?.id, video?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const nodesFor = (key: string): string[] => {
    if (key === 'custom') {
      const on = new Set(['start', ...custom]);
      if (on.has('publish')) on.add('approval'); // mirrors the server rule (FR-ORC-02)
      return ORDER.filter((n) => on.has(n));
    }
    return templates.data?.find((t) => t.key === key)?.nodes ?? [];
  };
  const nodes = useMemo(() => nodesFor(templateKey), [templateKey, custom, templates.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // FR-VID-01/04: the estimate for the project's video mode; all three modes are fetched, so switching is instant.
  const visual = nodes.some((n) => ['image', 'video', 'edit'].includes(n));
  // docs/35 G22: a run that makes a new storyboard is priced on the chosen length; otherwise on the video's storyboard.
  const lengthSecs = Number(seconds);
  const estSeconds = nodes.includes('story') && Number.isInteger(lengthSecs) && lengthSecs >= 15 && lengthSecs <= 180 ? lengthSecs : undefined;
  const est = useModeEstimates({ projectId: id, templateKey, nodes: templateKey === 'custom' ? nodes.filter((n) => n !== 'start') : undefined, enabled: !!p && nodes.length > 0, targetSeconds: estSeconds });
  const mode: VideoMode = picked ?? (scope.videoId ? video?.settings.videoMode : undefined) ?? p?.videoMode ?? 'cheap';
  const estimate = est.data[mode];

  // Without a research step there is no idea to write from, so the topic is required (FR-ORC-02 'Bring your own topic').
  const topicRequired = !idea && nodes.length > 0 && !nodes.includes('research') && (nodes.includes('script') || templateKey === 'topic');
  const runTopic = idea && !topicEdited ? '' : topic.trim(); // what this run would send
  const topicError = runTopic.length > 300 ? 'At most 300 characters.' : runTopic && runTopic.length < 3 ? 'At least 3 characters.' : topicRequired && !runTopic ? 'A topic is required: this run has no research step.' : undefined;
  const secs = Number(seconds);
  const secondsError = !Number.isInteger(secs) || secs < 15 || secs > 180 ? 'A whole number from 15 to 180.' : undefined;

  const start = useMutation({
    mutationFn: () =>
      api<{ runId: string }>(`${scope.api}/runs`, {
        method: 'POST',
        body: {
          templateKey,
          ...(templateKey === 'custom' ? { nodes: custom } : {}),
          ...(runTopic ? { topic: runTopic } : {}),
          targetSeconds: secs,
          ...((failScene && nodes.includes('video')) || (qcFault && nodes.includes('qc'))
            ? { simulate: {
                ...(failScene && nodes.includes('video') ? { failScene: { node: 'video', sceneNo: 5, kind: 'permanent', times: 1 } } : {}),
                ...(qcFault && nodes.includes('qc') ? { qcFault: 'silence' } : {}),
              } }
            : {}),
        },
      }),
    onSuccess: (r) => router.push(`/runs/${r.data.runId}`),
  });
  const submit = () => { setTouched(true); if (!topicError && !secondsError) start.mutate(); };

  const active = runs.data?.find((r) => ['running', 'paused', 'waiting'].includes(r.status));
  if (project.isLoading || templates.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-4 w-72" /><Skeleton className="h-[132px] rounded-card" />
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]"><Skeleton className="h-[520px] rounded-card" /><Skeleton className="h-[520px] rounded-card" /></div>
      </div>
    );
  }
  if (project.error) return <ErrorBanner error={project.error} />;
  const gates = [nodes.includes('niche') && 'You pick a niche', nodes.includes('approval') && 'Client approves'].filter(Boolean) as string[];
  const langLabel = p ? SCRIPT_LANGUAGES.find((l) => l.id === p.language)?.label ?? p.language : '';
  const scenarios = simulation && (nodes.includes('video') || nodes.includes('qc'));
  let n = 0; // section numbers follow what is shown

  return (
    <>
      <Breadcrumbs className="mb-4" items={[
        { label: 'Projects', href: '/projects' },
        ...(p?.client?.name ? [{ label: p.client.name, href: `/clients/${p.clientId}` }] : []),
        { label: p?.title ?? 'Project', href: `/projects/${id}` },
        ...(video ? [{ label: `#${video.seq} ${video.title}`, href: scope.href() }] : []),
        { label: 'New run' },
      ]} />

      {/* Hero */}
      <Card className="relative mb-6 overflow-hidden">
        <div aria-hidden className="pointer-events-none absolute -left-24 -top-28 h-72 w-[560px] rounded-full bg-accent/10 blur-3xl" />
        <div className="relative flex flex-wrap items-center gap-5 p-6">
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-[14px] bg-ink text-ink-fg shadow-lg"><Icon name="play" className="h-6 w-6" /></span>
          <div className="min-w-0 flex-1">
            <h1 className="text-[24px] font-semibold leading-[30px] tracking-[-0.025em]">New automation run</h1>
            <p className="mt-1 text-sm text-fg-2">
              For <Link href={scope.href()} className="font-medium text-fg underline-offset-4 hover:underline">{video ? `#${video.seq} ${video.title}` : p?.title}</Link>
              {p?.client?.name && <> · <Link href={`/clients/${p.clientId}`} className="underline-offset-4 hover:text-fg hover:underline">{p.client.name}</Link></>}
            </p>
          </div>
          <Link href={scope.href()}><Button variant="secondary">Cancel</Button></Link>
        </div>
        <ol className="relative flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line px-6 py-3 text-sm" aria-label="Progress">
          {['Choose project', 'Set up the run', 'Watch it build'].map((s, i) => (
            <li key={s} className="flex items-center gap-3" aria-current={i === 1 ? 'step' : undefined}>
              {i > 0 && <span aria-hidden className={cx('h-px w-8', i === 1 ? 'bg-ok/60' : 'bg-line-2')} />}
              <span className={cx('grid h-6 w-6 place-items-center rounded-full text-xs font-semibold', i === 0 ? 'bg-ok text-bg' : i === 1 ? 'bg-ink text-ink-fg' : 'border border-line-2 text-fg-3')}>
                {i === 0 ? <Icon name="check" className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <span className={i === 1 ? 'font-medium' : 'text-fg-3'}>{s}</span>
            </li>
          ))}
        </ol>
      </Card>

      {active ? (
        <Card className="relative overflow-hidden p-6">
          <div aria-hidden className="absolute -right-16 -top-16 h-48 w-48 rounded-full bg-accent/10 blur-2xl" />
          <div className="relative flex flex-wrap items-center gap-4">
            <span className="relative grid h-12 w-12 place-items-center rounded-full bg-accent-soft text-accent"><Icon name="flow" className="h-5 w-5" /><span className="absolute inset-0 animate-ping rounded-full bg-accent/15" /></span>
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 font-semibold">This project already has a run in progress <RunStatusBadge status={active.status} gateReason={active.gateReason} /></p>
              <p className="mt-1 text-base text-fg-2">One run per project at a time. {active.progress.done} of {active.progress.total} steps are done. Open it, or stop it to start another.</p>
              <div className="mt-3 h-1.5 max-w-md overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-accent" style={{ width: `${active.progress.total ? (active.progress.done / active.progress.total) * 100 : 0}%` }} /></div>
            </div>
            <Link href={`/runs/${active.id}`}><Button>Open the active run<Icon name="chevron" className="h-3.5 w-3.5" /></Button></Link>
          </div>
        </Card>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0 space-y-6">
            {/* Template */}
            <Section n={++n} title="Choose a template" hint="What the pipeline does this time. You can still skip or regenerate any step while it runs.">
              <div role="radiogroup" aria-label="Template" className="grid gap-3 sm:grid-cols-2 min-[1700px]:grid-cols-4">
                {(templates.data ?? []).map((t) => {
                  const info = TEMPLATE_INFO[t.key] ?? { icon: 'flow' as IconName, title: t.label, desc: '' };
                  const tn = nodesFor(t.key);
                  const on = templateKey === t.key;
                  return (
                    <label key={t.key}
                      className={cx('relative flex cursor-pointer flex-col rounded-[12px] border p-4 transition-[border-color,box-shadow,background-color] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent',
                        on ? 'border-accent bg-accent-soft shadow-[0_0_0_3px_var(--accent-soft)]' : 'border-line-2 hover:border-fg-3/50 hover:bg-surface-2')}>
                      <input type="radio" name="template" value={t.key} checked={on} onChange={() => setTemplateKey(t.key)} className="sr-only" />
                      <span className="flex items-center justify-between gap-2">
                        <span className={cx('grid h-9 w-9 place-items-center rounded-[10px]', on ? 'bg-accent text-white' : 'bg-surface-2 text-fg-2')}><Icon name={info.icon} className="h-[18px] w-[18px]" /></span>
                        <span className={cx('grid h-5 w-5 place-items-center rounded-full border-2', on ? 'border-accent bg-accent' : 'border-line-2')}>{on && <span className="h-2 w-2 rounded-full bg-white" />}</span>
                      </span>
                      <span className="mt-3 font-semibold">{info.title}</span>
                      <span className="mt-1 flex-1 text-sm text-fg-2">{info.desc}</span>
                      <span className="mt-3 flex items-center justify-between gap-2 text-xs text-fg-3">
                        <span className="font-mono">{t.key === 'custom' && !on ? 'You choose' : `${tn.length} steps`}</span>
                        <Ribbon nodes={tn} />
                      </span>
                    </label>
                  );
                })}
              </div>

              {templateKey === 'custom' && (
                <div className="mt-4 rounded-[12px] border border-line bg-surface-2/40 p-4">
                  <p className="mb-3 text-sm font-medium text-fg-2">Steps in this run</p>
                  <div role="group" aria-label="Steps" className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
                    {PHASES.map((ph) => (
                      <div key={ph.id}>
                        <p className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.07em] text-fg-3">{ph.label}</p>
                        <div className="space-y-1.5">
                          {ph.nodes.filter((x) => x !== 'start').map((nd) => {
                            const forced = nd === 'approval' && custom.includes('publish');
                            const checked = custom.includes(nd) || forced;
                            return (
                              <label key={nd} className={cx('flex cursor-pointer items-center gap-2.5 rounded-ctl border px-2.5 py-2 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent', checked ? 'border-accent/60 bg-surface' : 'border-line bg-transparent text-fg-2 hover:bg-surface', forced && 'cursor-not-allowed')}>
                                <input type="checkbox" className="sr-only" checked={checked} disabled={forced}
                                  onChange={(e) => setCustom(e.target.checked ? [...custom, nd] : custom.filter((x) => x !== nd))} />
                                <span className={cx('grid h-4 w-4 shrink-0 place-items-center rounded-[4px] border', checked ? 'border-accent bg-accent text-white' : 'border-line-2 bg-surface')}>{checked && <Icon name="check" className="h-3 w-3" />}</span>
                                <Icon name={NODE_ICON[nd] ?? 'spark'} className="h-3.5 w-3.5 shrink-0 text-fg-3" />
                                <span className="min-w-0 flex-1 truncate">{LABEL[nd]}</span>
                                {forced && <Icon name="lock" className="h-3 w-3 text-fg-3" />}
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                  {custom.includes('publish') && <p className="mt-3 flex items-center gap-1.5 text-xs text-fg-3"><Icon name="lock" className="h-3 w-3" />Client approval stays on while Publish is in the run.</p>}
                </div>
              )}
            </Section>

            {/* Brief */}
            <Section n={++n} title="Brief" hint={idea ? 'This video already has its idea, so the run writes from it. Research still adds new ideas to the backlog.' : topicRequired ? 'This run has no research step, so it writes from your topic.' : 'Research finds the idea; a topic is only used when the run has no research step.'}>
              {idea && (
                <div data-testid="run-idea" className="mb-4 flex gap-2.5 rounded-ctl border border-accent/30 bg-accent-soft px-3.5 py-2.5 text-sm">
                  <Icon name="spark" className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                  <span className="min-w-0"><b className="font-medium">Writing from idea:</b> {idea.hook}{idea.angle ? <span className="block text-fg-2">{idea.angle}</span> : null}<span className="block text-xs text-fg-3">{idea.chosenBy === 'user' ? 'You picked this idea.' : 'Picked for this video.'} Type a topic below only to write about something else instead.</span></span>
                </div>
              )}
              <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_260px]">
                <Field label={topicRequired ? 'Topic (required)' : idea ? 'Different topic (optional)' : 'Topic (optional)'} error={touched ? topicError : undefined} hint={`${runTopic.length}/300 · What the video is about.`}>
                  <Textarea rows={3} value={idea && !topicEdited ? '' : topic} maxLength={300} onChange={(e) => { setTopicEdited(true); setTopic(e.target.value); }} onBlur={() => setTouched(true)} placeholder="e.g. 5 AI tools that save café owners 10 hours a week" aria-invalid={(touched && !!topicError) || undefined} />
                </Field>
                <div>
                  <Field label="Target length (seconds)" error={secondsError} hint="15–180 s. The script is timed to this, ±10%.">
                    <Input type="number" min={15} max={180} step={1} value={seconds} onChange={(e) => setSeconds(e.target.value)} aria-invalid={!!secondsError || undefined} />
                  </Field>
                  <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Common lengths">
                    {LENGTHS.map((l) => (
                      <button key={l} type="button" onClick={() => setSeconds(String(l))} aria-pressed={secs === l}
                        className={cx('h-7 rounded-full border px-2.5 font-mono text-xs transition-colors', secs === l ? 'border-accent bg-accent-soft text-fg' : 'border-line-2 text-fg-2 hover:bg-surface-2')}>{l}s</button>
                    ))}
                  </div>
                </div>
              </div>
            </Section>

            {/* Video mode */}
            {visual && (
              <Section n={++n} title="Video mode" hint="Saved to the project. Individual scenes can override it in the Video Studio.">
                <ModePicker value={mode} onChange={(m) => { if (m === mode) return; setPicked(m); setMode.mutate(m, { onError: () => setPicked(null) }); }} estimates={{ cheap: est.data.cheap?.costUsd, motion: est.data.motion?.costUsd, premium: est.data.premium?.costUsd }} unavailable={unavailableByMode(est.data)} legend="Video mode for this project" />
                <ErrorBanner error={setMode.error} />
              </Section>
            )}

            {/* Test scenarios */}
            {scenarios && (
              <Section n={++n} title="Test scenarios" hint="Optional. Rehearse the recovery flows before a client run." icon="flask">
                <div className="space-y-2">
                  {nodes.includes('video') && (
                    <Toggle checked={failScene} onChange={setFailScene} title="Simulate a failure on scene 5"
                      desc="Demo of the retry flow: scene 5 of the video step fails once, then you retry just that scene." />
                  )}
                  {nodes.includes('qc') && (
                    <Toggle checked={qcFault} onChange={setQcFault} title="Simulate a quality-control failure"
                      desc="Demo of the QC gate: the final render starts with 3.5 s of silence, so QC fails and waits for an override or a fix." />
                  )}
                </div>
              </Section>
            )}
          </div>

          {/* Summary */}
          <aside className="min-w-0 xl:sticky xl:top-20 xl:self-start" aria-label="Run summary">
            <Card className="overflow-hidden">
              <div className="relative border-b border-line p-5">
                <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-accent/10 to-transparent" />
                <p className="relative text-xs font-medium uppercase tracking-[0.07em] text-fg-3">Estimated cost</p>
                <p className="relative mt-1 flex items-baseline gap-2" aria-live="polite">
                  <span className="font-mono text-[30px] font-semibold leading-9 tracking-tight" data-testid="run-estimate">{estimate ? `~${fmtUsd(estimate.costUsd)}` : est.error ? 'unavailable' : '…'}</span>
                  {visual && <span className="text-sm text-fg-3">in {mode[0].toUpperCase() + mode.slice(1)} mode</span>}
                </p>
                {visual && estimate?.scenes ? <p className="relative mt-0.5 text-xs text-fg-3" data-testid="estimate-shape">{estimate.scenes} scenes · {estimate.seconds} s{estSeconds ? '' : ' (the current storyboard)'}</p> : null}
                {estimate?.note && <p className="relative mt-0.5 text-xs text-fg-3">{estimate.note}</p>}
                {p?.budgetCap != null && estimate && (
                  <div className="relative mt-3">
                    <div className="flex justify-between text-xs text-fg-3"><span>Project cap</span><span className="font-mono">{fmtUsd(p.budgetCap)}</span></div>
                    <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-3"><div className={cx('h-full rounded-full', estimate.costUsd > p.budgetCap ? 'bg-bad' : 'bg-accent')} style={{ width: `${Math.min(100, p.budgetCap ? (estimate.costUsd / p.budgetCap) * 100 : 100)}%` }} /></div>
                  </div>
                )}
              </div>

              <dl className="grid grid-cols-2 gap-px border-b border-line bg-line text-sm">
                <SummaryCell k="Steps" v={`${nodes.length}`} />
                <SummaryCell k="Length" v={secondsError ? '—' : `${secs} s`} />
                <SummaryCell k="Language" v={langLabel || '—'} />
                <SummaryCell k="Stops for you" v={gates.length ? `${gates.length}` : 'None'} />
              </dl>

              <div className="px-5 py-4">
                <p className="mb-2 text-xs font-medium uppercase tracking-[0.07em] text-fg-3">What will run</p>
                <ol className="relative space-y-0.5" aria-label="Steps that will run">
                  {ORDER.map((nd, i) => {
                    const on = nodes.includes(nd);
                    const gate = on && (nd === 'niche' || nd === 'approval');
                    return (
                      <li key={nd} className={cx('relative flex items-center gap-2.5 py-1 text-sm', !on && 'text-fg-3')}>
                        {i < ORDER.length - 1 && <span aria-hidden className={cx('absolute left-[11px] top-[22px] h-[calc(100%-10px)] w-px', on && nodes.includes(ORDER[i + 1]) ? 'bg-accent/40' : 'bg-line')} />}
                        <span className={cx('relative grid h-6 w-6 shrink-0 place-items-center rounded-full border', on ? 'border-accent/40 bg-accent-soft text-accent' : 'border-dashed border-line-2 bg-surface text-fg-3')}>
                          <Icon name={NODE_ICON[nd] ?? 'spark'} className="h-3 w-3" />
                        </span>
                        <span className={cx('min-w-0 flex-1 truncate', !on && 'line-through decoration-line-2')}>{LABEL[nd]}</span>
                        {gate && <span className="shrink-0 rounded-full bg-warn/15 px-1.5 text-[11px] font-medium leading-[18px] text-warn">{nd === 'niche' ? 'You pick' : 'Client'}</span>}
                        {on && (nd === 'image' || nd === 'video') && <span className="shrink-0 text-[11px] text-fg-3">per scene</span>}
                        {!on && <span className="sr-only">(skipped)</span>}
                      </li>
                    );
                  })}
                </ol>
                {p && p.platforms.length > 0 && nodes.includes('publish') && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-line pt-3 text-xs text-fg-2">
                    <span className="text-fg-3">Publishes to</span>
                    {p.platforms.map((x) => <span key={x} className="inline-flex items-center gap-1 rounded-full border border-line py-0.5 pl-0.5 pr-2"><PlatformMark platform={x as never} size="xs" />{PLATFORM_LABEL[x]}</span>)}
                  </div>
                )}
              </div>

              <div className="space-y-3 border-t border-line bg-surface-2/40 p-5">
                <ErrorBanner error={start.error} />
                {touched && (topicError || secondsError) && <p role="alert" className="text-sm text-bad">{topicError ?? secondsError}</p>}
                <Button type="button" onClick={submit} className="h-11 w-full text-base" disabled={start.isPending || !nodes.length}>
                  {start.isPending ? 'Starting…' : <><Icon name="play" className="h-4 w-4" />Start automation</>}
                </Button>
                {simulation && <p className="text-xs text-fg-3">Text steps run on the simulation provider for now: outputs are realistic and schema-checked, and costs are estimates. See <Link href="/ai" className="underline underline-offset-2 hover:text-fg">AI models</Link> for what is real.</p>}
              </div>
            </Card>
          </aside>
        </div>
      )}
    </>
  );
}

function Section({ n, title, hint, icon, children }: { n: number; title: string; hint?: string; icon?: IconName; children: React.ReactNode }) {
  return (
    <Card className="p-5 sm:p-6">
      <div className="mb-4 flex items-start gap-3">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ink font-mono text-xs font-semibold text-ink-fg">{icon ? <Icon name={icon} className="h-3.5 w-3.5" /> : n}</span>
        <div className="min-w-0">
          <h2 className="font-semibold tracking-tight">{title}</h2>
          {hint && <p className="text-sm text-fg-3">{hint}</p>}
        </div>
      </div>
      {children}
    </Card>
  );
}

/** 13 dots: which steps a template runs. */
function Ribbon({ nodes }: { nodes: string[] }) {
  return (
    <span aria-hidden className="flex gap-[3px]">
      {ORDER.map((nd) => <span key={nd} className={cx('h-1.5 w-1.5 rounded-full', nodes.includes(nd) ? (nd === 'niche' || nd === 'approval' ? 'bg-warn' : 'bg-accent') : 'bg-surface-3')} />)}
    </span>
  );
}

function SummaryCell({ k, v }: { k: string; v: string }) {
  return <div className="bg-surface px-5 py-3"><dt className="text-xs text-fg-3">{k}</dt><dd className="mt-0.5 truncate font-medium">{v}</dd></div>;
}

function Toggle({ checked, onChange, title, desc }: { checked: boolean; onChange: (v: boolean) => void; title: string; desc: string }) {
  return (
    <label className={cx('flex cursor-pointer items-start gap-3 rounded-[12px] border p-3.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent', checked ? 'border-warn/50 bg-warn-soft' : 'border-line-2 hover:bg-surface-2')}>
      <input type="checkbox" className="sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span aria-hidden className={cx('mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors', checked ? 'bg-warn' : 'bg-surface-3')}><span className={cx('h-4 w-4 rounded-full bg-white shadow transition-transform', checked && 'translate-x-4')} /></span>
      <span><span className="block font-medium">{title}</span><span className="block text-sm text-fg-2">{desc}</span></span>
    </label>
  );
}
