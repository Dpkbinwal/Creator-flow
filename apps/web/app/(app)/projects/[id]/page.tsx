'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CostPerformanceCard } from '../../../../components/analytics';
import { ContentOverview } from '../../../../components/content';
import { Icon, type IconName } from '../../../../components/icons';
import { Avatar, cx, fmtAgo, UnsavedBar } from '../../../../components/list-kit';
import { PlatformMark } from '../../../../components/publishing';
import { RunStatusBadge } from '../../../../components/run';
import { RunsList } from '../../../../components/runs-list';
import { ProjectVideos } from '../../../../components/videos';
import { PostingScheduleCard } from '../../../../components/schedule';
import { ProjectIdeas } from '../../../../components/ideas';
import { Badge, Breadcrumbs, Button, Card, ErrorBanner, Field, Input, MODE_LABEL, PLATFORM_LABEL, PlatformPicker, Select, Skeleton, Textarea } from '../../../../components/ui';
import { api, ApiError, type Project } from '../../../../lib/api';
import { fmtUsd, useProjectRuns, useUnsavedGuard } from '../../../../lib/content';
import { ASPECT_LABEL, ASPECT_RATIOS, PROVIDERS, SCRIPT_LANGUAGES, type AspectRatio, type MotionTemplateView } from '@cf/shared';

/** FR-MOT-02: models that can write Motion HTML (the AI models page sets the workspace default). */
const MOTION_WRITERS = PROVIDERS.filter((d) => d.capabilities.includes('motion_html'));

const toLocalInput = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
const LIVE = ['running', 'paused', 'waiting'];
const STATUS_TONE = { active: 'ok', draft: 'neutral', archived: 'warn' } as const;
const MODES: { id: string; label: string; cost: string; icon: IconName }[] = [
  { id: 'cheap', label: 'Cheap', cost: '≈ $0', icon: 'image' },
  { id: 'motion', label: 'Motion', cost: '≈ $0.02–0.05', icon: 'code' },
  { id: 'premium', label: 'Premium', cost: '≈ $1–4', icon: 'video' },
];
type Form = { title: string; videoMode: string; platforms: string[]; language: string; publishAt: string; status: string; noFreeTiers: boolean; budgetCap: string; topic: string; brief: string; targetSeconds: string; motionWriter: string; stockFootage: boolean; extraFormats: string[]; aspectRatio: AspectRatio; motionTemplateKey: string };
const toForm = (p: Project): Form => ({ title: p.title, videoMode: p.videoMode, platforms: p.platforms, language: p.language, publishAt: toLocalInput(p.publishAt), status: p.status, noFreeTiers: p.noFreeTiers, budgetCap: p.budgetCap?.toString() ?? '', topic: p.topic ?? '', brief: p.brief ?? '', targetSeconds: String(p.targetSeconds ?? 60), motionWriter: p.motionWriter ?? '', stockFootage: p.stockFootage ?? false, extraFormats: p.extraFormats ?? [], aspectRatio: p.aspectRatio ?? '9x16', motionTemplateKey: p.motionTemplateKey ?? '' });

export default function ProjectDetail() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const project = useQuery({ queryKey: ['project', id], queryFn: () => api<Project>(`/projects/${id}`) });
  const runs = useProjectRuns(id);
  // docs/29 V10: the workspace's Motion templates for the picker.
  const templates = useQuery({ queryKey: ['motion-templates'], queryFn: async () => (await api<{ templates: MotionTemplateView[] }>('/motion-templates')).data });
  const [form, setForm] = useState<Form | null>(null);

  const p0 = project.data?.data;
  useEffect(() => { if (p0) setForm(toForm(p0)); }, [p0]);
  const dirty = !!p0 && !!form && JSON.stringify(form) !== JSON.stringify(toForm(p0));
  useUnsavedGuard(dirty);

  const save = useMutation({
    mutationFn: () => {
      const f = form!;
      return api<Project>(`/projects/${id}`, {
        method: 'PATCH',
        ifMatch: project.data?.etag,
        body: {
          title: f.title, videoMode: f.videoMode, platforms: f.platforms, language: f.language, status: f.status, noFreeTiers: f.noFreeTiers,
          publishAt: f.publishAt ? new Date(f.publishAt).toISOString() : null,
          budgetCap: f.budgetCap ? Number(f.budgetCap) : null,
          topic: f.topic.trim() || null,
          brief: f.brief.trim() || null,
          motionWriter: f.motionWriter || null,
          ...(f.motionTemplateKey !== (p0?.motionTemplateKey ?? '') ? { motionTemplateKey: f.motionTemplateKey || null } : {}),
          ...(f.stockFootage !== (p0?.stockFootage ?? false) ? { stockFootage: f.stockFootage } : {}),
          ...([...f.extraFormats].sort().join() !== [...(p0?.extraFormats ?? [])].sort().join() ? { extraFormats: f.extraFormats } : {}),
          ...(f.aspectRatio !== (p0?.aspectRatio ?? '9x16') ? { aspectRatio: f.aspectRatio } : {}),
          ...(f.targetSeconds && Number.isInteger(Number(f.targetSeconds)) ? { targetSeconds: Number(f.targetSeconds) } : {}),
        },
      });
    },
    onSuccess: (r) => { qc.setQueryData(['project', id], r); qc.invalidateQueries({ queryKey: ['projects'] }); },
  });

  if (project.isLoading || (p0 && !form)) {
    return <div className="space-y-6"><Skeleton className="h-4 w-64" /><Skeleton className="h-[150px] rounded-card" /><div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]"><Skeleton className="h-[420px] rounded-card" /><Skeleton className="h-[420px] rounded-card" /></div></div>;
  }
  if (project.error) return <ErrorBanner error={project.error} />;
  const p = p0!;
  const f = form!;
  const set = (patch: Partial<Form>) => { setForm({ ...f, ...patch }); if (save.isSuccess) save.reset(); };
  const fe = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const stale = save.error instanceof ApiError && save.error.status === 412;
  const all = [...(runs.data ?? [])].sort((a, b) => +new Date(b.startedAt) - +new Date(a.startedAt));
  const latest = all[0];
  const active = all.find((r) => LIVE.includes(r.status));
  const spend = all.reduce((t, r) => t + (r.costActual ?? 0), 0);
  const langLabel = SCRIPT_LANGUAGES.find((l) => l.id === p.language)?.label ?? p.language;

  return (
    <>
      <Breadcrumbs className="mb-4" items={[
        { label: 'Projects', href: '/projects' },
        ...(p.client?.name ? [{ label: p.client.name, href: `/clients/${p.clientId}` }] : []),
        { label: p.title },
      ]} />

      {/* Hero */}
      <Card className="relative mb-6 overflow-hidden">
        <div aria-hidden className="absolute -left-20 -top-24 h-64 w-[520px] rounded-full bg-accent/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start gap-5 p-6">
          <Avatar name={p.client?.name ?? p.title} size="xl" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="min-w-0 truncate text-[24px] font-semibold leading-[30px] tracking-[-0.025em]">{p.title}</h1>
              <Badge tone={STATUS_TONE[p.status]}><span className="capitalize">{p.status}</span></Badge>
            </div>
            <p className="mt-1 text-sm text-fg-2">
              For <Link href={`/clients/${p.clientId}`} className="font-medium text-fg underline-offset-4 hover:underline">{p.client?.name}</Link> · updated {fmtAgo(p.updatedAt)}
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Chip icon={MODES.find((m) => m.id === p.videoMode)?.icon ?? 'video'}>{MODE_LABEL[p.videoMode]} mode</Chip>
              <Chip icon="message">{langLabel}</Chip>
              <Chip icon="clock">{p.targetSeconds ?? 60} s</Chip>
              <Chip icon="calendar">{p.publishAt ? `Publishes ${new Date(p.publishAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'No publish date'}</Chip>
              {p.noFreeTiers && <Chip icon="lock">Confidential</Chip>}
              {p.platforms.map((x) => <span key={x} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/70 py-0.5 pl-0.5 pr-2 text-xs text-fg-2"><PlatformMark platform={x as never} size="xs" />{PLATFORM_LABEL[x]}</span>)}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {latest && <Link href={`/runs/${latest.id}`}><Button variant="secondary"><Icon name="flow" className="h-4 w-4" />Latest run</Button></Link>}
            <Link href={`/projects/${p.id}/style`}><Button variant="secondary"><Icon name="layers" className="h-4 w-4" />Style</Button></Link>
            <Link href={`/projects/${p.id}/automation`}><Button><Icon name="play" className="h-3.5 w-3.5" />New run</Button></Link>
          </div>
        </div>

        {/* Run strip */}
        <div className="relative grid border-t border-line sm:grid-cols-4">
          <Metric label="Latest run" value={latest ? <RunStatusBadge status={latest.status} gateReason={latest.gateReason} /> : <span className="text-fg-3">None yet</span>} />
          <Metric label="Progress" value={latest ? (
            <span className="flex items-center gap-2">
              <span className="h-1.5 w-24 overflow-hidden rounded-full bg-surface-3"><span className={cx('block h-full rounded-full', latest.status === 'completed' ? 'bg-ok' : latest.status === 'failed' ? 'bg-bad' : 'bg-accent')} style={{ width: `${latest.progress.total ? (latest.progress.done / latest.progress.total) * 100 : 0}%` }} /></span>
              <span className="font-mono text-sm">{latest.progress.done}/{latest.progress.total}</span>
            </span>
          ) : '—'} />
          <Metric label="Runs" value={<span className="font-mono">{all.length}</span>} />
          <Metric label="AI spend" value={<span className="font-mono">{fmtUsd(spend)}</span>} hint={p.budgetCap != null ? `cap ${fmtUsd(p.budgetCap)}` : undefined} />
        </div>
      </Card>

      {active && (
        <Link href={`/runs/${active.id}`} className="mb-6 flex flex-wrap items-center gap-3 rounded-card border border-accent/40 bg-accent-soft px-4 py-3 hover:border-accent">
          <span className="relative grid h-8 w-8 place-items-center rounded-full bg-accent/20 text-accent"><Icon name="flow" className="h-4 w-4" /><span className="absolute inset-0 animate-ping rounded-full bg-accent/20" /></span>
          <span className="min-w-0 flex-1"><span className="block font-medium">A run is in progress</span><span className="block text-sm text-fg-2">Started {fmtAgo(active.startedAt)} · {active.progress.done} of {active.progress.total} steps done</span></span>
          <RunStatusBadge status={active.status} gateReason={active.gateReason} />
          <span className="text-sm text-fg-2">Open run →</span>
        </Link>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0 space-y-6">
          {/* docs/23: a project holds many videos. */}
          <ProjectVideos project={p} />
          <PostingScheduleCard project={p} />
          <ProjectIdeas project={p} />

          <section aria-labelledby="content-h">
            <div className="mb-2 flex items-end justify-between gap-3">
              <div><h2 id="content-h" className="font-semibold tracking-tight">Content of the newest video</h2><p className="text-sm text-fg-3">Each step of the project&apos;s newest video. Open a video above to work on another one.</p></div>
            </div>
            <ContentOverview projectId={p.id} />
          </section>

          {/* FR-ANL-03: cost per video next to its performance. Renders nothing when the backend has no analytics for it. */}
          <div className="empty:hidden"><CostPerformanceCard projectId={p.id} /></div>

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
              <div><h2 className="font-semibold tracking-tight">Automation runs</h2><p className="text-sm text-fg-3">Every run for the newest video. Each video&apos;s page lists its own runs.</p></div>
              <Link href={`/projects/${p.id}/automation`} className="text-sm text-fg-2 hover:text-fg">New run →</Link>
            </div>
            {runs.isLoading ? <div className="space-y-2 p-5">{[0, 1].map((i) => <Skeleton key={i} className="h-12" />)}</div> : all.length ? <RunsList runs={all} showProject={false} /> : (
              <div className="px-5 py-10 text-center">
                <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-fg-3"><Icon name="flow" className="h-5 w-5" /></span>
                <p className="mt-3 font-medium">No runs yet</p>
                <p className="mt-1 text-sm text-fg-2">Start an automation to research, script, voice and render this video.</p>
                <Link href={`/projects/${p.id}/automation`}><Button className="mt-4"><Icon name="play" className="h-3.5 w-3.5" />Start a run</Button></Link>
              </div>
            )}
          </Card>
        </div>

        {/* Settings */}
        <Card className="overflow-hidden xl:sticky xl:top-20 xl:self-start">
          <div className="border-b border-line px-5 py-3.5"><h2 className="font-semibold tracking-tight">Project settings</h2><p className="text-sm text-fg-3">Defaults for every video in this project. A video can change its own.</p></div>
          <form className="xl:max-h-[calc(100vh-190px)] xl:overflow-y-auto" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <Group title="Basics">
              <Field label="Title" error={fe.title}><Input value={f.title} onChange={(e) => set({ title: e.target.value })} /></Field>
              <Field group label="Status">
                <div className="grid grid-cols-3 gap-1 rounded-ctl border border-line bg-surface-2 p-0.5">
                  {(['draft', 'active', 'archived'] as const).map((s) => (
                    <button key={s} type="button" aria-pressed={f.status === s} onClick={() => set({ status: s })} className={cx('h-8 rounded-[6px] text-sm capitalize', f.status === s ? 'bg-surface font-medium text-fg shadow-sm' : 'text-fg-2 hover:text-fg')}>{s}</button>
                  ))}
                </div>
              </Field>
              <Field label="Language" error={fe.language} hint="Script, voice and captions are written in this language"><Select value={f.language} onChange={(e) => set({ language: e.target.value })}>{SCRIPT_LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}{!SCRIPT_LANGUAGES.some((l) => l.id === f.language) && <option value={f.language}>{f.language}</option>}</Select></Field>
            </Group>
            <Group title="Video">
              <Field group label="Video mode">
                <div className="grid gap-1.5">
                  {MODES.map((m) => (
                    <button key={m.id} type="button" aria-pressed={f.videoMode === m.id} onClick={() => set({ videoMode: m.id })}
                      className={cx('flex items-center gap-3 rounded-ctl border px-3 py-2 text-left transition-colors', f.videoMode === m.id ? 'border-accent bg-accent-soft' : 'border-line-2 hover:bg-surface-2')}>
                      <Icon name={m.icon} className="h-4 w-4 text-fg-2" />
                      <span className="flex-1 text-sm font-medium">{m.label}</span>
                      <span className="font-mono text-xs text-fg-3">{m.cost}/video</span>
                    </button>
                  ))}
                </div>
              </Field>
              <Field label="Motion HTML writer" hint="Writes the animated scenes in Motion mode. If this model is unavailable, the workspace route is used.">
                <Select value={f.motionWriter} onChange={(e) => set({ motionWriter: e.target.value })}>
                  <option value="">Workspace default (AI models)</option>
                  {MOTION_WRITERS.map((d) => <option key={d.id} value={d.id}>{d.label}{d.tier === 'local' ? ' (local)' : d.tier === 'cloud_free' ? ' (free tier)' : ''}</option>)}
                </Select>
              </Field>
              <Field label="Motion template" error={fe.motionTemplateKey} hint="Brand colours, type and the animated layouts Motion scenes may use. Unset tokens come from the brand kit and approved look; the latest saved version is used.">
                <div className="flex gap-2">
                  <Select value={f.motionTemplateKey} onChange={(e) => set({ motionTemplateKey: e.target.value })} data-testid="motion-template-picker">
                    <option value="">None: brand kit and approved look</option>
                    {(templates.data?.templates ?? []).map((t) => <option key={t.key} value={t.key}>{t.name} (v{t.version}, {t.presets.length} layouts)</option>)}
                    {f.motionTemplateKey && !templates.data?.templates.some((t) => t.key === f.motionTemplateKey) && templates.data && <option value={f.motionTemplateKey}>{f.motionTemplateKey} (archived)</option>}
                  </Select>
                  <Link href="/templates" className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-ctl border border-line-2 px-3 text-sm text-fg-2 hover:bg-surface-2" title="Open the Motion template studio"><Icon name="palette" className="h-4 w-4" />Studio</Link>
                </div>
              </Field>
              <button type="button" role="switch" aria-checked={f.stockFootage} onClick={() => set({ stockFootage: !f.stockFootage })} className="flex w-full items-start gap-3 rounded-ctl border border-line-2 p-3 text-left hover:bg-surface-2">
                <span className={cx('mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors', f.stockFootage ? 'bg-accent' : 'bg-surface-3')}><span className={cx('h-4 w-4 rounded-full bg-white shadow transition-transform', f.stockFootage && 'translate-x-4')} /></span>
                <span><span className="block text-sm font-medium">Use stock footage in Cheap mode</span><span className="block text-xs text-fg-2">Each scene first looks for a matching free clip (Pexels, Pixabay). No good match: the AI image with a camera move is used. The source and licence are kept with each clip.</span></span>
              </button>
              <Field group label="Video shape" hint="Scenes, Motion layouts, captions and checks are all made in this shape. It applies to the next render.">
                <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Video shape">
                  {ASPECT_RATIOS.map((id) => {
                    const on = f.aspectRatio === id;
                    const [w, h] = id === '16x9' ? [34, 19] : id === '1x1' ? [24, 24] : [17, 30];
                    return (
                      <button key={id} type="button" role="radio" aria-checked={on} onClick={() => set({ aspectRatio: id, extraFormats: f.extraFormats.filter((x) => x !== id) })}
                        className={cx('flex flex-col items-center gap-2 rounded-ctl border px-2 py-3 text-center text-sm', on ? 'border-accent bg-accent-soft text-accent' : 'border-line-2 text-fg-2 hover:bg-surface-2')}>
                        <span className="grid h-8 place-items-center"><span className={cx('block rounded-[3px] border-2', on ? 'border-accent' : 'border-fg-3')} style={{ width: w, height: h }} /></span>
                        <span className="font-medium">{ASPECT_LABEL[id]}</span>
                        <span className="text-xs text-fg-3">{id === '9x16' ? 'Reels, Shorts, TikTok' : id === '16x9' ? 'YouTube, websites' : 'Feeds, ads'}</span>
                      </button>
                    );
                  })}
                </div>
              </Field>
              <Field group label="Extra formats" hint={`Also make copies in these shapes (the whole video on a blurred fill, so nothing is cropped). Downloads only: review and publishing use the ${ASPECT_LABEL[f.aspectRatio].toLowerCase()} master.`}>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Extra formats">
                  {ASPECT_RATIOS.filter((x) => x !== f.aspectRatio).map((id) => [id, ASPECT_LABEL[id]] as const).map(([id, label]) => {
                    const on = f.extraFormats.includes(id);
                    return (
                      <button key={id} type="button" aria-pressed={on} onClick={() => set({ extraFormats: on ? f.extraFormats.filter((x) => x !== id) : [...f.extraFormats, id] })}
                        className={cx('inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm', on ? 'border-accent bg-accent-soft text-accent' : 'border-line-2 text-fg-2 hover:bg-surface-2')}>
                        {on && <Icon name="check" className="h-3.5 w-3.5" />}{label}
                      </button>
                    );
                  })}
                </div>
              </Field>
              <Field label="Target length (seconds)" error={fe.targetSeconds} hint="15–180 s. The script is timed to this, ±10%."><Input type="number" min="15" max="180" step="1" value={f.targetSeconds} onChange={(e) => set({ targetSeconds: e.target.value })} /></Field>
              <Field label="Topic" error={fe.topic} hint="Used when a run has no research step"><Input value={f.topic} maxLength={300} placeholder="e.g. 5 AI tools that save café owners 10 hours a week" onChange={(e) => set({ topic: e.target.value })} /></Field>
              <Field label="Project brief" error={fe.brief} hint="Brand, product, offer and audience. Every video and idea in this project is made for this brief."><Textarea rows={3} maxLength={4000} value={f.brief} placeholder="e.g. DPK sells kitchen appliances in Jaipur. Promote the Diwali sale to young families; friendly, practical tone." onChange={(e) => set({ brief: e.target.value })} /></Field>
            </Group>
            <Group title="Publishing">
              <Field group label="Platforms"><PlatformPicker value={f.platforms} onChange={(v) => set({ platforms: v })} /></Field>
              <Field label="Publish at" error={fe.publishAt}><Input type="datetime-local" value={f.publishAt} onChange={(e) => set({ publishAt: e.target.value })} /></Field>
            </Group>
            <Group title="Budget & privacy">
              <Field label="Budget cap (USD)" error={fe.budgetCap} hint="Optional hard cap for this project"><Input type="number" min="0" step="0.01" value={f.budgetCap} placeholder="No cap" onChange={(e) => set({ budgetCap: e.target.value })} /></Field>
              <button type="button" role="switch" aria-checked={f.noFreeTiers} onClick={() => set({ noFreeTiers: !f.noFreeTiers })} className="flex w-full items-start gap-3 rounded-ctl border border-line-2 p-3 text-left hover:bg-surface-2">
                <span className={cx('mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors', f.noFreeTiers ? 'bg-accent' : 'bg-surface-3')}><span className={cx('h-4 w-4 rounded-full bg-white shadow transition-transform', f.noFreeTiers && 'translate-x-4')} /></span>
                <span><span className="block text-sm font-medium">Confidential: no free AI tiers</span><span className="block text-xs text-fg-2">Free tiers may log prompts. When on, only paid or local providers are used.</span></span>
              </button>
            </Group>
            <div className={cx('sticky bottom-0 space-y-3 border-t border-line bg-surface px-5 py-3.5', dirty && 'bg-surface-2/90 backdrop-blur')}>
              {stale ? (
                <div role="alert" className="rounded-ctl bg-warn-soft px-3 py-2 text-sm text-warn">
                  Someone else changed this project. <button type="button" className="underline" onClick={() => { save.reset(); project.refetch(); }}>Reload the latest version</button>
                </div>
              ) : !Object.keys(fe).length && <ErrorBanner error={save.error} />}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" disabled={!dirty || save.isPending}>{save.isPending ? 'Saving…' : 'Save project'}</Button>
                {dirty && <Button type="button" variant="ghost" onClick={() => setForm(toForm(p))}>Reset</Button>}
                {dirty ? <span className="ml-auto inline-flex items-center gap-1.5 text-sm text-warn"><span className="h-1.5 w-1.5 rounded-full bg-warn" />Unsaved</span>
                  : save.isSuccess && <span role="status" className="ml-auto inline-flex items-center gap-1.5 text-sm text-ok"><Icon name="check" className="h-4 w-4" />Saved</span>}
              </div>
            </div>
          </form>
        </Card>
      </div>
      <UnsavedBar show={dirty} saving={save.isPending} onSave={() => save.mutate()} onReset={() => setForm(toForm(p))} label="Project settings changed" />
    </>
  );
}

function Chip({ icon, children }: { icon: IconName; children: React.ReactNode }) {
  return <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/70 px-2 py-0.5 text-xs text-fg-2"><Icon name={icon} className="h-3 w-3" />{children}</span>;
}

function Metric({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="border-line px-6 py-3.5 [&:not(:first-child)]:border-t sm:[&:not(:first-child)]:border-l sm:[&:not(:first-child)]:border-t-0">
      <p className="text-xs text-fg-3">{label}</p>
      <div className="mt-1 flex min-h-[22px] items-center gap-2 text-base">{value}{hint && <span className="text-xs text-fg-3">{hint}</span>}</div>
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-4 border-b border-line px-5 py-4 last-of-type:border-b-0">
      <legend className="float-left mb-1 w-full text-[10.5px] font-medium uppercase tracking-[0.06em] text-fg-3">{title}</legend>
      {children}
    </fieldset>
  );
}
