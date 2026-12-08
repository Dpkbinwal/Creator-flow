'use client';
// One video of a project (docs/23): its status, settings (own or the project's), content steps and runs.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ContentOverview } from '../../../../../../components/content';
import { Icon } from '../../../../../../components/icons';
import { cx, fmtAgo } from '../../../../../../components/list-kit';
import { PlatformMark } from '../../../../../../components/publishing';
import { RunStatusBadge } from '../../../../../../components/run';
import { RunsList } from '../../../../../../components/runs-list';
import { Breadcrumbs, Button, Card, ErrorBanner, MODE_LABEL, PLATFORM_LABEL, Skeleton } from '../../../../../../components/ui';
import { VideoSettingsCard, VideoStatusBadge } from '../../../../../../components/videos';
import { fmtUsd, useContentLive, useProject, useProjectRuns, useVideo } from '../../../../../../lib/content';
import { TEMPLATE_NAME } from '../../../../../../components/run-kit';
import { useScope } from '../../../../../../lib/video-scope';
import { useVideoDetail, useVideos, VIDEO_STATUS } from '../../../../../../lib/videos';
import { VideoDecisions } from '../../../../../../components/video-decisions';
import { VideoStyleCard } from '../../../../../../components/video-style';
import { OwnVoiceCard, PostKitCard, StyleLockCard } from '../../../../../../components/quality-loop';
import { atLeast } from '../../../../../../lib/api';
import { useMe } from '../../../../../../lib/session';
import { ApiError, type Project } from '../../../../../../lib/api';
import { useUpdateVideo } from '../../../../../../lib/videos';
import type { VideoDetail } from '@cf/shared';

const LIVE = ['running', 'paused', 'waiting'];

export default function VideoPage() {
  const { id, videoId } = useParams<{ id: string; videoId: string }>();
  const scope = useScope(id);
  const project = useProject(id);
  const detail = useVideoDetail(videoId);
  const siblings = useVideos(id);
  const runs = useProjectRuns(id); // VideoScope: this video's runs
  const studio = useVideo(id); // this video's Studio view: holds the final render
  useContentLive(id);
  const { data: me } = useMe();

  if (detail.isLoading || project.isLoading) {
    return <div className="space-y-6"><Skeleton className="h-4 w-72" /><Skeleton className="h-[150px] rounded-card" /><div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]"><Skeleton className="h-[360px] rounded-card" /><Skeleton className="h-[480px] rounded-card" /></div></div>;
  }
  if (detail.error || project.error) return <ErrorBanner error={detail.error ?? project.error} />;
  const v = detail.data!.data;
  const p = project.data!.data;
  if (v.projectId !== p.id) return <ErrorBanner error={new Error('This video belongs to another project.')} />;
  const all = [...(runs.data ?? [])];
  const latest = all[0];
  const active = all.find((r) => LIVE.includes(r.status));
  const ordered = [...(siblings.data?.items ?? [])].sort((a, b) => a.seq - b.seq);
  const at = ordered.findIndex((x) => x.id === v.id);
  const prev = at > 0 ? ordered[at - 1] : null;
  const next = at >= 0 && at < ordered.length - 1 ? ordered[at + 1] : null;
  const own = (k: string) => v.overrides.includes(k);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Breadcrumbs items={[
          { label: 'Projects', href: '/projects' },
          ...(p.client?.name ? [{ label: p.client.name, href: `/clients/${p.clientId}` }] : []),
          { label: p.title, href: `/projects/${p.id}` },
          { label: `Video #${v.seq}` },
        ]} />
        {ordered.length > 1 && (
          <nav aria-label="Other videos in this project" className="flex items-center gap-1 text-sm">
            {prev ? <Link href={`/projects/${p.id}/videos/${prev.id}`} className="rounded-ctl px-2 py-1 text-fg-2 hover:bg-surface-2 hover:text-fg">← #{prev.seq}</Link> : <span className="px-2 py-1 text-fg-3">← </span>}
            <span className="font-mono text-xs text-fg-3">{at + 1} / {ordered.length}</span>
            {next ? <Link href={`/projects/${p.id}/videos/${next.id}`} className="rounded-ctl px-2 py-1 text-fg-2 hover:bg-surface-2 hover:text-fg">#{next.seq} →</Link> : <span className="px-2 py-1 text-fg-3"> →</span>}
          </nav>
        )}
      </div>

      {/* Hero */}
      <Card className="relative mb-6 overflow-hidden">
        <div aria-hidden className="absolute -left-20 -top-24 h-64 w-[520px] rounded-full bg-accent/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start gap-5 p-6">
          <span className="relative grid h-[86px] w-[50px] shrink-0 place-items-center overflow-hidden rounded-[8px] bg-surface-3 text-fg-3 shadow-sm">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {v.thumbUrl ? <img src={v.thumbUrl} alt="" className="h-full w-full object-cover" /> : <Icon name="video" className="h-5 w-5" />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm text-fg-3">#{v.seq}</span>
              <h1 className="min-w-0 truncate text-[24px] font-semibold leading-[30px] tracking-[-0.025em]">{v.title}</h1>
              <VideoStatusBadge status={v.status} />
            </div>
            <p className="mt-1 text-sm text-fg-2">
              In <Link href={`/projects/${p.id}`} className="font-medium text-fg underline-offset-4 hover:underline">{p.title}</Link> · {VIDEO_STATUS[v.status].note} · updated {fmtAgo(v.updatedAt)}
            </p>
            {v.settings.topic && <p className="mt-2 line-clamp-2 max-w-3xl text-base text-fg">{v.settings.topic}{!own('topic') && <span className="ml-2 text-xs text-fg-3">(project topic)</span>}</p>}
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Chip icon="video" own={own('videoMode')}>{MODE_LABEL[v.settings.videoMode]} mode</Chip>
              <Chip icon="clock" own={own('targetSeconds')}>{v.settings.targetSeconds} s</Chip>
              <Chip icon="calendar" own={own('slotAt')}>{v.settings.publishAt ? `Posts ${new Date(v.settings.publishAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'No posting time'}</Chip>
              {v.platforms.map((x) => <span key={x} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/70 py-0.5 pl-0.5 pr-2 text-xs text-fg-2"><PlatformMark platform={x} size="xs" />{PLATFORM_LABEL[x]}</span>)}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {latest && <Link href={`/runs/${latest.id}`}><Button variant="secondary"><Icon name="flow" className="h-4 w-4" />Latest run</Button></Link>}
            {!['published', 'cancelled', 'skipped'].includes(v.status) && <Link href={scope.href('automation')}><Button><Icon name="play" className="h-3.5 w-3.5" />{latest ? 'New run' : 'Make this video'}</Button></Link>}
          </div>
        </div>
        <div className="relative grid border-t border-line sm:grid-cols-4">
          <Metric label="Latest run" value={latest ? <RunStatusBadge status={latest.status} gateReason={latest.gateReason} /> : <span className="text-fg-3">None yet</span>} />
          <Metric label="Progress" value={latest ? (
            <span className="flex items-center gap-2">
              <span className="h-1.5 w-24 overflow-hidden rounded-full bg-surface-3"><span className={cx('block h-full rounded-full', latest.status === 'completed' ? 'bg-ok' : latest.status === 'failed' ? 'bg-bad' : 'bg-accent')} style={{ width: `${latest.progress.total ? (latest.progress.done / latest.progress.total) * 100 : 0}%` }} /></span>
              <span className="font-mono text-sm">{latest.progress.done}/{latest.progress.total}</span>
            </span>
          ) : '—'} />
          <Metric label="Latest render" value={v.latestVersion ? <span className="font-mono">v{v.latestVersion}</span> : <span className="text-fg-3">—</span>} />
          <Metric label="AI spend" value={<span className="font-mono">{fmtUsd(all.reduce((t, r) => t + (r.costActual ?? 0), 0))}</span>} />
        </div>
      </Card>

      <VideoDecisions video={v} projectId={p.id} />

      {active && (
        <Link href={`/runs/${active.id}`} className="mb-6 flex flex-wrap items-center gap-3 rounded-card border border-accent/40 bg-accent-soft px-4 py-3 hover:border-accent">
          <span className="relative grid h-8 w-8 place-items-center rounded-full bg-accent/20 text-accent"><Icon name="flow" className="h-4 w-4" /><span className="absolute inset-0 animate-ping rounded-full bg-accent/20" /></span>
          <span className="min-w-0 flex-1"><span className="block font-medium">A run is making this video</span><span className="block text-sm text-fg-2">Started {fmtAgo(active.startedAt)} · {active.progress.done} of {active.progress.total} steps done</span></span>
          <RunStatusBadge status={active.status} gateReason={active.gateReason} />
          <span className="text-sm text-fg-2">Open run →</span>
        </Link>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0 space-y-6">
          <FinalVideo final={studio.data?.final ?? null} loading={studio.isLoading} latestTemplate={latest?.templateKey} studioHref={scope.href('video')} newRunHref={scope.href('automation')} canRun={!['published', 'cancelled', 'skipped'].includes(v.status)} />
          <section aria-labelledby="vcontent-h">
            <div className="mb-2"><h2 id="vcontent-h" className="font-semibold tracking-tight">Content</h2><p className="text-sm text-fg-3">Each step of this video. Open one to review or edit it.</p></div>
            <ContentOverview projectId={p.id} />
          </section>
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
              <div><h2 className="font-semibold tracking-tight">Runs for this video</h2><p className="text-sm text-fg-3">Every time the pipeline ran for video #{v.seq}.</p></div>
              {!['published', 'cancelled', 'skipped'].includes(v.status) && <Link href={scope.href('automation')} className="text-sm text-fg-2 hover:text-fg">New run →</Link>}
            </div>
            {runs.isLoading ? <div className="space-y-2 p-5">{[0, 1].map((i) => <Skeleton key={i} className="h-12" />)}</div> : all.length ? <RunsList runs={all} showProject={false} /> : (
              <div className="px-5 py-10 text-center">
                <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-surface-2 text-fg-3"><Icon name="flow" className="h-5 w-5" /></span>
                <p className="mt-3 font-medium">Not made yet</p>
                <p className="mt-1 text-sm text-fg-2">Start a run to research, script, voice and render this video.</p>
                {!['cancelled', 'skipped'].includes(v.status) && <Link href={scope.href('automation')}><Button className="mt-4"><Icon name="play" className="h-3.5 w-3.5" />Make this video</Button></Link>}
              </div>
            )}
          </Card>
        </div>
        <div className="min-w-0 space-y-6 xl:self-start">
          <VideoStylePanel v={v} project={p} etag={detail.data!.etag} />
          {/* docs/34 Phase 5: pilot → series lock, the post kit, the creator's own voice. */}
          <StyleLockCard projectId={p.id} videoId={v.id} hasRender={!!studio.data?.final} canEdit={atLeast(me?.role, 'editor')} />
          <PostKitCard videoId={v.id} hasRender={!!studio.data?.final} />
          <OwnVoiceCard v={v} projectId={p.id} locked={['published', 'cancelled', 'skipped'].includes(v.status)} />
          <VideoSettingsCard v={v} project={p} etag={detail.data!.etag} onReload={() => detail.refetch()} />
        </div>
      </div>
    </>
  );
}

function Chip({ icon, own, children }: { icon: 'video' | 'clock' | 'calendar'; own: boolean; children: React.ReactNode }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs', own ? 'border-accent/50 bg-accent-soft text-fg' : 'border-line bg-surface/70 text-fg-2')}
      title={own ? 'Set for this video' : 'Same as the project'}>
      <Icon name={icon} className="h-3 w-3" />{children}
    </span>
  );
}

type Final = NonNullable<NonNullable<ReturnType<typeof useVideo>['data']>['final']>;

/** The finished video, playable right here; or why there is none yet. */
function FinalVideo({ final, loading, latestTemplate, studioHref, newRunHref, canRun }: { final: Final | null; loading: boolean; latestTemplate?: string; studioHref: string; newRunHref: string; canRun: boolean }) {
  if (loading) return <Skeleton className="h-[200px] rounded-card" />;
  if (final) {
    return (
      <Card className="overflow-hidden">
        <div className="grid gap-5 p-5 sm:grid-cols-[200px_minmax(0,1fr)]">
          <video key={final.id} src={final.url} poster={final.thumbUrl ?? undefined} controls playsInline preload="metadata" aria-label={`Final video v${final.version}`} className="mx-auto aspect-[9/16] w-full max-w-[200px] rounded-ctl bg-black" />
          <div className="min-w-0">
            <h2 className="font-semibold tracking-tight">Final video <span className="font-mono text-sm text-fg-3">v{final.version}</span></h2>
            <p className="mt-1 text-sm text-fg-2">{Math.round(final.durationMs / 1000)} s · {final.width}×{final.height} · rendered {fmtAgo(final.createdAt)}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <a href={final.url} download><Button variant="secondary">Download MP4</Button></a>
              <Link href={studioHref}><Button variant="secondary"><Icon name="video" className="h-4 w-4" />Open Video Studio</Button></Link>
            </div>
          </div>
        </div>
      </Card>
    );
  }
  const partial = !!latestTemplate && latestTemplate !== 'full';
  return (
    <Card className="flex flex-wrap items-center gap-4 p-5">
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-surface-2 text-fg-3"><Icon name="video" className="h-5 w-5" /></span>
      <div className="min-w-0 flex-1">
        <p className="font-medium">No final video yet</p>
        <p className="text-sm text-fg-2">{partial
          ? `The last run was "${TEMPLATE_NAME[latestTemplate!] ?? latestTemplate}", which skips the render. Start a Full pipeline run to make the video.`
          : 'It appears here once a run renders it.'}</p>
      </div>
      {canRun && <Link href={newRunHref}><Button><Icon name="play" className="h-3.5 w-3.5" />New run</Button></Link>}
    </Card>
  );
}

function Metric({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="border-line px-6 py-3.5 [&:not(:first-child)]:border-t sm:[&:not(:first-child)]:border-l sm:[&:not(:first-child)]:border-t-0">
      <p className="text-xs text-fg-3">{label}</p>
      <div className="mt-1 flex min-h-[22px] items-center gap-2 text-base">{value}</div>
    </div>
  );
}

/** docs/34: this video's named style and quality tier (empty = the project's default). */
function VideoStylePanel({ v, project, etag }: { v: VideoDetail; project: Project; etag: string | null }) {
  const update = useUpdateVideo(v.id, project.id);
  const own = v.videoStyle.own;
  const version = Number(/(\d+)/.exec(etag ?? '')?.[1] ?? v.version);
  return (
    <VideoStyleCard
      title="Video style"
      subtitle={own.style ? 'Set for this video.' : v.styleLock?.applies ? 'Follows the series lock. Pick one to change just this video.' : 'Follows the project. Pick one to change just this video.'}
      value={{ style: own.style, qualityTier: own.qualityTier, heroSeconds: own.heroSeconds }}
      inherited={v.styleLock?.applies && v.styleLock.style ? { style: v.styleLock.style, qualityTier: v.styleLock.qualityTier ?? 'standard' } : { style: project.defaultStyle ?? null, qualityTier: project.defaultQualityTier ?? 'standard' }}
      durationS={v.settings.targetSeconds}
      locked={['published', 'cancelled', 'skipped'].includes(v.status)}
      saving={update.isPending}
      error={update.error ? (update.error instanceof ApiError && update.error.status === 412 ? 'This video changed in another tab. Reload to see it.' : update.error.message) : null}
      onSave={(c) => update.mutate({ version, body: { style: c.style, qualityTier: c.qualityTier, heroSeconds: c.heroSeconds } })}
    />
  );
}
