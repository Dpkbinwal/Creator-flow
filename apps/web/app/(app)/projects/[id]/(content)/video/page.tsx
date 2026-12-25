'use client';
// AI Video Studio (FR-VID-01..05, FR-MOT-04..08, FR-REN-01..03, FR-QC-01/02; prototype VIEWS.video):
// project video mode with live estimates, per-scene status with "retry just this scene", Motion previews in a
// sandboxed player, the edit timeline with the final video and its immutable versions, and the QC report with
// the audited override. Everything is real data from the run and refreshes live.
import { FORMAT, type VideoMode } from '@cf/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SendForReviewButton } from '../../../../../../components/approval';
import { UatFeedbackCard } from '../../../../../../components/uat-feedback';
import { MusicPicker } from '../../../../../../components/music-picker';
import { CaptionStylePicker } from '../../../../../../components/caption-style-picker';
import { StyleMatchCard } from '../../../../../../components/style-match';
import { SceneTrimButton } from '../../../../../../components/scene-trim';
import { cx, Dialog, Facts, Note, NotGenerated, Skeleton } from '../../../../../../components/content';
import { ApprovalBadge, ratioLabel } from '../../../../../../components/review-ui';
import { Icon } from '../../../../../../components/icons';
import { STATUS_LABEL, StatusDot } from '../../../../../../components/run';
import { Badge, Button, Card, ErrorBanner, PageHeader, Select, Textarea } from '../../../../../../components/ui';
import {
  Hash, MODE_INFO, ModeBadge, ModePicker, unavailableByMode, MotionPlayer, OverrideNote, QcBadge, QcChecks, qcCounts, QcOverrideForm, QcUnchecked, SceneMedia, StageBadge, Tabs, Timeline,
} from '../../../../../../components/video';
import { useApproval, useApprovals } from '../../../../../../lib/approvals';
import { api, type ApprovalView, type MediaVersionView, type ReviewCommentView, type Run, type StoryboardView, type VideoSceneView, type VideoView } from '../../../../../../lib/api';
import {
  BUSY_STEP, ck, fmtBytes, fmtClock, fmtLeft, stepEta, fmtSec, fmtUsd, fmtWhen, regenerateState, useModeEstimates, useProject, useRun, useSetVideoMode, useStepCommand,
  useStoryboard, useVideo, useVoiceTrack,
} from '../../../../../../lib/content';
import { useScope } from '../../../../../../lib/video-scope';

type Tab = 'scenes' | 'motion' | 'edit' | 'qc';
const TABS: Tab[] = ['scenes', 'motion', 'edit', 'qc'];
const VISUAL_STEPS = [
  { node: 'image', label: 'Images' }, { node: 'video', label: 'Clips' }, { node: 'edit', label: 'Render' }, { node: 'qc', label: 'Quality check' },
] as const;

const linkBtn = (variant: 'primary' | 'secondary' | 'ghost' = 'secondary', size: 'sm' | 'md' = 'md') => cx(
  'inline-flex items-center justify-center gap-2 rounded-ctl font-medium transition-colors',
  size === 'sm' ? 'h-8 px-2.5 text-sm' : 'h-9 px-3.5 text-base',
  variant === 'primary' && 'bg-ink text-ink-fg hover:opacity-90',
  variant === 'secondary' && 'border border-line-2 bg-surface text-fg hover:bg-surface-2',
  variant === 'ghost' && 'text-fg-2 hover:bg-surface-2 hover:text-fg',
);
const withDownload = (url: string) => `${url}${url.includes('?') ? '&' : '?'}download=1`;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** The selected tab lives in the URL hash (#scenes, #motion, #edit, #qc), so links can open a tab directly. */
function useHashTab(): [Tab, (t: Tab) => void] {
  const [tab, setTab] = useState<Tab>('scenes');
  useEffect(() => {
    const read = () => { const h = window.location.hash.slice(1) as Tab; if (TABS.includes(h)) setTab(h); };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  return [tab, (t) => { setTab(t); window.history.replaceState(window.history.state, '', `#${t}`); }];
}

export default function VideoStudio() {
  const { id } = useParams<{ id: string }>();
  const project = useProject(id);
  const video = useVideo(id);
  const v = video.data;
  const runQ = useRun(v?.runId);
  const run = runQ.data;
  const story = useStoryboard(id);
  const voice = useVoiceTrack(id);
  const setMode = useSetVideoMode(id);
  const [tab, setTab] = useHashTab();

  const [picked, setPicked] = useState<VideoMode | null>(null); // shown at once; the save follows
  // On a video route the picker shows that video's own mode (its override, else the project default, as the server merges it).
  const onVideo = !!useScope(id).videoId;
  const mode: VideoMode = picked ?? (onVideo ? v?.videoMode ?? project.data?.data.videoMode : project.data?.data.videoMode ?? v?.videoMode) ?? 'cheap';
  const runNodes = run?.steps.filter((s) => s.status !== 'disabled').map((s) => s.node);
  const est = useModeEstimates({ projectId: id, templateKey: run?.templateKey ?? 'full', nodes: runNodes, enabled: !!project.data });

  const header = (
    <PageHeader
      title="AI Video Studio"
      subtitle="Make every scene in the chosen mode, assemble the final video and check it before it goes to the client."
      actions={v?.runId ? <Link href={`/runs/${v.runId}`} className={linkBtn('ghost')}>Open the run<Icon name="chevron" className="h-3.5 w-3.5" /></Link> : undefined}
    />
  );
  if (project.isLoading || video.isLoading) return <>{header}<Skeleton count={4} className="h-48" /></>;
  if (project.error) return <>{header}<ErrorBanner error={project.error} /></>;

  const scenes = v?.scenes ?? [];
  const motionScenes = scenes.filter((s) => s.motion || s.mode === 'motion');
  const ready = scenes.filter((s) => s.clip.stage === 'done').length;
  const failed = scenes.filter((s) => s.clip.stage === 'failed' || s.image.stage === 'failed').length;
  const qcStep = run?.steps.find((s) => s.node === 'qc');
  const qcGate = qcStep?.status === 'waiting_gate' && qcStep.gateReason === 'qc_review';
  const qcNeedsYou = qcGate || (v?.qc?.overall === 'fail' && !v.qc.override);
  const nothing = !v || (!scenes.length && !v.final);

  return (
    <>
      {header}

      {/* ───── mode + run progress ───── */}
      <Card className="mb-6">
        <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <section aria-labelledby="mode-h" className="border-b border-line p-4 sm:p-5 lg:border-b-0 lg:border-r">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="mode-h" className="font-medium">Video mode</h2>
              <p className="text-sm text-fg-3">For every scene without its own mode · estimate per run</p>
            </div>
            <ModePicker value={mode} onChange={(m) => { if (m === mode) return; setPicked(m); setMode.mutate(m, { onError: () => setPicked(null) }); }} estimates={{ cheap: est.data.cheap?.costUsd, motion: est.data.motion?.costUsd, premium: est.data.premium?.costUsd }} unavailable={unavailableByMode(est.data)} legend="Project video mode" />
            <div className="mt-2 min-h-5 text-sm" aria-live="polite">
              {setMode.isPending ? <span className="text-fg-3">Saving…</span>
                : setMode.isSuccess ? <span className="text-ok">Saved. Scenes made from now on use {MODE_INFO[setMode.data.videoMode].name}.</span>
                : est.data[mode]?.simulated ? <span className="text-fg-3">Simulation mode: realistic prices, no real AI calls yet.</span> : null}
            </div>
            <ErrorBanner error={setMode.error} />
          </section>
          <section aria-labelledby="prog-h" className="p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="prog-h" className="font-medium">This run</h2>
              {v && (v.actualUsd > 0 || v.estimateUsd > 0) && (
                <p className="font-mono text-sm">{fmtUsd(v.actualUsd)} <span className="font-sans text-fg-3">of ~{fmtUsd(v.estimateUsd)} est.</span></p>
              )}
            </div>
            {run ? (
              <ul className="space-y-2" aria-label="Video steps">
                {VISUAL_STEPS.map(({ node, label }) => {
                  const s = run.steps.find((x) => x.node === node);
                  if (!s || s.status === 'disabled') return null;
                  const ok = s.tasks.filter((t) => t.status === 'succeeded').length;
                  const pct = s.status === 'succeeded' || s.status === 'skipped' ? 100 : s.tasks.length ? (ok / s.tasks.length) * 100 : 0;
                  return (
                    <li key={node} className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-center gap-3 text-sm">
                      <span className="flex items-center gap-2"><StatusDot status={s.status} size={8} />{label}</span>
                      <span className="h-1.5 overflow-hidden rounded-full bg-surface-3">
                        <span className={cx('block h-full transition-[width] duration-500', s.status === 'failed' ? 'bg-bad' : s.status === 'waiting_gate' ? 'bg-warn' : s.status === 'succeeded' ? 'bg-ok' : 'bg-accent')} style={{ width: `${pct}%` }} />
                      </span>
                      <span className="text-right font-mono text-xs text-fg-3">
                        {s.tasks.length && !['succeeded', 'skipped'].includes(s.status) ? `${ok}/${s.tasks.length}` : STATUS_LABEL[s.status]}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="text-sm text-fg-3">{runQ.isLoading ? 'Loading…' : 'No run has made video yet. Start one from the project; the estimate on the left is for a full run.'}</p>}
          </section>
        </div>
      </Card>

      {video.error && !v ? <ErrorBanner error={video.error} /> : nothing ? (
        <NotGenerated
          projectId={id}
          node="video"
          title="No video yet"
          body="The video steps make a clip for every storyboard scene in the chosen mode, assemble them with the voice-over and captions into a 9:16 MP4, and check it. Pick a mode above, then start a run."
        />
      ) : (
        <>
          <Tabs
            label="Video Studio sections"
            idBase="vs"
            value={tab}
            onChange={setTab}
            tabs={[
              { id: 'scenes', label: 'Scenes', icon: 'layers', extra: <TabCount ok={ready} total={scenes.length} bad={failed} /> },
              { id: 'motion', label: 'Motion', icon: 'code', extra: motionScenes.length ? <TabCount ok={motionScenes.filter((s) => s.motion && s.motion.status !== 'failed').length} total={motionScenes.length} /> : undefined },
              { id: 'edit', label: 'Edit & render', icon: 'film', extra: v!.final ? <span className="font-mono text-xs text-fg-3">v{v!.final.version}</span> : undefined },
              { id: 'qc', label: 'Quality check', icon: 'shield', extra: qcNeedsYou ? <span className="h-2 w-2 rounded-full bg-warn" aria-label="needs review" /> : v!.qc ? <span className={cx('h-2 w-2 rounded-full', v!.qc.overall === 'fail' ? 'bg-info' : v!.qc.overall === 'warn' ? 'bg-warn' : 'bg-ok')} aria-hidden /> : undefined },
            ]}
          />
          <div className="mt-5">
            {qcNeedsYou && tab !== 'qc' && (
              <div className="mb-4">
                <Note tone="warn" icon="shield" label="Quality check needs review" action={<Button variant="secondary" onClick={() => setTab('qc')}>Review QC</Button>}>
                  <b className="font-medium text-fg">The final video failed a quality check.</b> It is not sent for approval until you fix and re-render it, or override with a reason.
                </Note>
              </div>
            )}
            <div role="tabpanel" id={`vs-panel-${tab}`} aria-labelledby={`vs-tab-${tab}`} tabIndex={-1}>
              {tab === 'scenes' && <ScenesTab projectId={id} v={v!} run={run} storyboard={story.data ?? null} projectMode={mode} />}
              {tab === 'motion' && <MotionTab projectId={id} scenes={motionScenes} run={run} onUseMotion={() => setMode.mutate('motion')} modeIsMotion={mode === 'motion'} />}
              {tab === 'edit' && <EditTab projectId={id} v={v!} run={run} voice={voice.data ? { durationMs: voice.data.durationMs, words: voice.data.words, label: `${voice.data.voice} · v${voice.data.version}` } : null} />}
              {tab === 'qc' && <QcTab projectId={id} v={v!} run={run} gate={qcGate} />}
            </div>
          </div>
        </>
      )}
    </>
  );
}

function TabCount({ ok, total, bad }: { ok: number; total: number; bad?: number }) {
  return (
    <span className={cx('rounded-full px-1.5 font-mono text-xs', bad ? 'bg-bad-soft text-bad' : ok === total ? 'bg-ok-soft text-ok' : 'bg-surface-2 text-fg-3')}>
      {ok}/{total}
    </span>
  );
}

// ───────────────────────── scenes ─────────────────────────

function ScenesTab({ projectId, v, run, storyboard, projectMode }: { projectId: string; v: VideoView; run: Run | undefined; storyboard: StoryboardView | null; projectMode: VideoMode }) {
  const cmd = useStepCommand(projectId);
  const [playing, setPlaying] = useState<VideoSceneView | null>(null);
  const [regen, setRegen] = useState<VideoSceneView | null>(null);
  const spent = sum(v.scenes.map((s) => s.clip.costUsd));
  const failed = v.scenes.filter((s) => s.clip.stage === 'failed' || s.image.stage === 'failed');
  const failedSteps = (['image', 'video'] as const).filter((n) => run?.steps.find((s) => s.node === n)?.status === 'failed');
  const totalMs = sum(v.scenes.map((s) => s.durationMs));
  // docs/35 G2: scenes edited in the storyboard after their picture or clip was made.
  const outdated = v.scenes.filter((s) => s.outdated);
  const withImage = outdated.filter((s) => !!s.image.url);
  const remake = withImage.length ? 'image' : 'video'; // new pictures also remake those clips; Motion scenes only need the clip
  const remakeState = regenerateState(run, remake);
  const remakeOutdated = () => run && cmd.mutate({ runId: run.id, node: remake, command: 'regenerate', sceneNos: (remake === 'image' ? withImage : outdated).map((s) => s.sceneNo), ...(remake === 'image' ? { withClips: true } : {}) });
  // docs/35 G11: the client's open comments on the version under review, by the scene they were made on.
  const approvals = useApprovals('all', projectId, { enabled: !!v.final });
  const review = useApproval(approvals.data?.find((a) => a.mediaVersionId === v.final?.id && a.status !== 'void')?.id);
  const byScene = useMemo(() => {
    const m = new Map<number, ReviewCommentView[]>();
    for (const c of review.data?.comments ?? []) {
      if (c.authorKind !== 'client' || c.parentId || c.resolvedAt || !c.sceneNo) continue;
      m.set(c.sceneNo, [...(m.get(c.sceneNo) ?? []), c]);
    }
    return m;
  }, [review.data]);

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-fg-2">
          {v.scenes.length} scenes · {fmtClock(totalMs)} · {v.scenes.filter((s) => s.clip.stage === 'done').length} ready{failed.length ? <span className="text-bad"> · {failed.length} failed</span> : null} · <span className="font-mono">{fmtUsd(spent)}</span> spent
          {v.storyboardVersion && <span className="text-fg-3"> · storyboard v{v.storyboardVersion}</span>}
        </p>
        {run && failed.length > 1 && failedSteps.length > 0 && (
          <Button variant="secondary" disabled={cmd.isPending} onClick={() => failedSteps.forEach((n) => cmd.mutate({ runId: run.id, node: n, command: 'retry' }))}>
            <Icon name="retry" className="h-3.5 w-3.5" />Retry all failed scenes
          </Button>
        )}
      </div>
      {run && outdated.length > 0 && (
        <div role="status" data-testid="scenes-outdated" className="mb-3 flex flex-wrap items-center gap-3 rounded-card border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-sm">
          <Icon name="alert" className="h-4 w-4 shrink-0 text-warn" />
          <span className="min-w-0 flex-1">
            <b className="font-medium">{outdated.length === 1 ? 'Scene ' + outdated[0]!.sceneNo + ' changed' : outdated.length + ' scenes changed'}</b> in the storyboard after {outdated.length === 1 ? 'its media was' : 'their media were'} made. The render uses the new storyboard, so regenerate {outdated.length === 1 ? 'it' : 'them'} to match.
          </span>
          <Button variant="secondary" disabled={cmd.isPending || !remakeState.ok} title={remakeState.ok ? undefined : remakeState.reason} onClick={remakeOutdated}>
            <Icon name="spark" className="h-3.5 w-3.5" />Regenerate {outdated.length === 1 ? 'this scene' : outdated.length + ' changed scenes'}
          </Button>
        </div>
      )}
      <ErrorBanner error={cmd.error} />
      <ul aria-label="Scenes" className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2">
        {v.scenes.map((s) => (
          <SceneCard
            key={s.sceneNo}
            projectId={projectId}
            scene={s}
            run={run}
            storyScene={storyboard?.scenes.find((x) => x.sceneNo === s.sceneNo) ?? null}
            projectMode={projectMode}
            busy={cmd.isPending}
            onRetry={(node) => run && cmd.mutate({ runId: run.id, node, command: 'retry', sceneNo: s.sceneNo })}
            onPlay={() => setPlaying(s)}
            onRegenerate={() => setRegen(s)}
            comments={byScene.get(s.sceneNo)}
            reviewId={review.data?.id}
          />
        ))}
      </ul>
      <p className="mt-3 text-xs text-fg-3">Each scene is its own job: a failed scene retries on its own (up to 3 times), then waits for you. Scenes that succeeded are kept.</p>

      <Dialog open={!!playing} onClose={() => setPlaying(null)} title={playing ? `Scene ${playing.sceneNo} clip` : ''}>
        {playing && (
          <div className="space-y-4">
            <video src={playing.clip.url ?? undefined} poster={playing.clip.thumbUrl ?? undefined} controls autoPlay playsInline className="mx-auto aspect-[9/16] max-h-[60vh] rounded-ctl bg-black" aria-label={`Scene ${playing.sceneNo} clip`} />
            <Facts items={[
              ['Mode', MODE_INFO[playing.mode].name],
              ['Length', fmtSec(playing.durationMs)],
              ['Made by', <span key="p" className="font-mono">{playing.clip.providerId ?? '—'}</span>],
              ['Attempts', String(playing.clip.attempt || 1)],
              ['Cost', fmtUsd(playing.clip.costUsd)],
              ...(playing.caption ? [['Caption', playing.caption] as [string, string]] : []),
            ]} />
            {playing.clip.url && <a href={withDownload(playing.clip.url)} className={linkBtn('secondary')}><Icon name="download" className="h-4 w-4" />Download MP4</a>}
          </div>
        )}
      </Dialog>
      <RegenerateSceneDialog projectId={projectId} scene={regen} run={run} onClose={() => setRegen(null)} comments={regen ? byScene.get(regen.sceneNo) : undefined} />
    </>
  );
}

function SceneCard({ projectId, scene: s, run, storyScene, projectMode, busy, onRetry, onPlay, onRegenerate, comments, reviewId }: {
  projectId: string; scene: VideoSceneView; run: Run | undefined; storyScene: StoryboardView['scenes'][number] | null; projectMode: VideoMode; busy: boolean;
  onRetry: (node: 'image' | 'video') => void; onPlay: () => void; onRegenerate: () => void;
  /** docs/35 G11: the client's open comments on this scene. */
  comments?: ReviewCommentView[]; reviewId?: string;
}) {
  const qc = useQueryClient();
  const scope = useScope(projectId);
  const [flash, setFlash] = useState<string | null>(null);
  const override = useMutation({
    mutationFn: async (value: VideoMode | null) => (await api<StoryboardView>(`/scenes/${storyScene!.id}`, { method: 'PATCH', body: { videoModeOverride: value } })).data,
    onSuccess: (sb, value) => {
      qc.setQueryData(ck.storyboard(scope.sid), sb);
      qc.invalidateQueries({ queryKey: ck.video(scope.sid) });
      setFlash(`Scene ${s.sceneNo} set to ${value ? MODE_INFO[value].name : `the project mode (${MODE_INFO[projectMode].name})`} · storyboard v${sb.version}.`);
    },
  });

  const failedNode = s.image.stage === 'failed' ? 'image' : s.clip.stage === 'failed' ? 'video' : null;
  const failedStep = failedNode ? run?.steps.find((x) => x.node === failedNode) : undefined;
  const waitingStep = s.image.stage === 'waiting' || s.clip.stage === 'waiting' ? run?.steps.find((x) => x.node === (s.image.stage === 'waiting' ? 'image' : 'video')) : undefined;
  const runHeld = run?.status === 'paused' || run?.status === 'cancelled';
  const canRetry = !!failedStep && failedStep.status === 'failed' && !runHeld;
  const retryWhy = !failedStep ? undefined : runHeld ? `The run is ${run!.status}. ${run!.status === 'paused' ? 'Resume it first.' : ''}` : failedStep.status !== 'failed' ? 'Retry is available once the other scenes finish.' : undefined;
  const error = s.image.stage === 'failed' ? s.image.error : s.clip.error;
  const motionNoImage = s.mode === 'motion' && !s.image.url && s.image.stage === 'done';
  const overrideValue = storyScene?.videoModeOverride ?? '';

  return (
    <li id={`scene-${s.sceneNo}`} data-scene={s.sceneNo}>
      <Card className={cx('flex h-full gap-3 p-3', failedNode && 'border-bad/40')}>
        <SceneMedia scene={s} onOpen={onPlay} className="w-[88px] sm:w-[104px]" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="font-medium">Scene {s.sceneNo}</h3>
            <span className="font-mono text-xs text-fg-3">{fmtSec(s.durationMs)}</span>
            <ModeBadge mode={s.mode} overridden={s.modeOverridden} />
            {s.outdated && <span title="Edited in the storyboard after this picture or clip was made"><Badge tone="warn">Out of date</Badge></span>}
            {!!comments?.length && (
              <Link href={reviewId ? `/approvals?id=${reviewId}` : '/approvals'} data-testid="scene-comments" title={comments.map((c) => `${c.authorName}: ${c.body}`).join('\n')}
                className="inline-flex items-center gap-1 rounded-full border border-warn/40 bg-warn-soft px-2 text-xs text-fg hover:underline">
                <Icon name="pen" className="h-3 w-3 text-warn" />{comments.length} client comment{comments.length === 1 ? '' : 's'}
              </Link>
            )}
            {s.clip.mode && s.clip.mode !== s.mode && (
              <span className="text-xs text-fg-3" title="This clip was made before the mode changed. Regenerate the scene to use the new mode.">clip made in {MODE_INFO[s.clip.mode].name}</span>
            )}
            <span className="ml-auto font-mono text-xs text-fg-3" title="Image + clip cost for this scene">{fmtUsd(s.clip.costUsd)}</span>
          </div>
          {s.caption && <p className="line-clamp-2 text-sm text-fg-2">“{s.caption}”</p>}
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 text-xs">
            <dt className="text-fg-3">Image</dt>
            <dd className="flex min-w-0 items-center gap-1.5">
              {motionNoImage ? <span className="text-fg-3">Not needed (Motion)</span> : <><StageBadge stage={s.image.stage} />{s.image.providerId && <span className="truncate font-mono text-fg-3">{s.image.providerId}</span>}</>}
            </dd>
            <dt className="text-fg-3">Clip</dt>
            <dd className="flex min-w-0 items-center gap-1.5">
              <StageBadge stage={s.clip.stage} />
              {s.clip.providerId && <span className="truncate font-mono text-fg-3">{s.clip.providerId}</span>}
              {s.clip.attempt > 1 && <span className="text-fg-3">· attempt {s.clip.attempt}</span>}
            </dd>
          </dl>

          {failedNode && (
            <div className="rounded-ctl border border-bad/30 bg-bad-soft px-2.5 py-2 text-sm">
              <p className="break-words text-fg"><span className="font-medium text-bad">{failedNode === 'image' ? 'Image failed' : 'Clip failed'}:</span> {error ?? 'No reason was recorded.'}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button className="h-8 px-2.5 text-sm" disabled={!canRetry || busy} onClick={() => onRetry(failedNode)} aria-label={`Retry scene ${s.sceneNo}`}>
                  <Icon name="retry" className="h-3.5 w-3.5" />Retry
                </Button>
                {retryWhy && <span className="text-xs text-fg-3">{retryWhy}</span>}
              </div>
            </div>
          )}
          {waitingStep && (
            <p className="rounded-ctl border border-warn/30 bg-warn-soft px-2.5 py-2 text-sm text-fg-2">
              <span className="font-medium text-warn">Waiting:</span> {waitingStep.errorMessage ?? 'no AI provider or budget for this step.'}{' '}
              {run && <Link href={`/runs/${run.id}`} className="text-fg underline underline-offset-2">Open the run</Link>}
            </p>
          )}

          <div className="mt-auto flex flex-wrap items-end gap-2 pt-1">
            <label className="min-w-[150px] flex-1">
              <span className="mb-1 block text-xs text-fg-3">Mode for scene {s.sceneNo}</span>
              <Select
                className="h-8 text-sm"
                aria-label={`Mode for scene ${s.sceneNo}`}
                value={overrideValue}
                disabled={!storyScene || override.isPending}
                title={storyScene ? undefined : 'Make a storyboard first'}
                onChange={(e) => { setFlash(null); override.mutate((e.target.value || null) as VideoMode | null); }}
              >
                <option value="">Project ({MODE_INFO[projectMode].name})</option>
                {(['cheap', 'motion', 'premium'] as const).map((m) => <option key={m} value={m}>{MODE_INFO[m].name}</option>)}
              </Select>
            </label>
            {s.clip.stage === 'done' && (
              <Button variant="ghost" className="h-8 px-2.5 text-sm" onClick={onRegenerate} aria-label={`Regenerate scene ${s.sceneNo}`}>
                <Icon name="spark" className="h-3.5 w-3.5" />Regenerate
              </Button>
            )}
          </div>
          {override.isPending && <p className="text-xs text-fg-3" role="status">Saving…</p>}
          {flash && !override.isPending && <p className="text-xs text-ok" role="status">{flash}</p>}
          {override.error && <p className="text-xs text-bad" role="alert">{override.error instanceof Error ? override.error.message : 'Could not save.'}</p>}
        </div>
      </Card>
    </li>
  );
}

/** Regenerate one scene in its run (FR-VID-03; for Motion scenes FR-MOT-07: edit the text or colours, then regenerate). */
function RegenerateSceneDialog({ projectId, scene, run, onClose, comments }: { projectId: string; scene: VideoSceneView | null; run: Run | undefined; onClose: () => void; comments?: ReviewCommentView[] }) {
  const cmd = useStepCommand(projectId);
  const [guidance, setGuidance] = useState('');
  // docs/35 G11: start from what the client said about this scene (editable).
  const prefill = comments?.length ? `Client feedback on this scene:\n${comments.map((c) => `- ${c.body.replace(/\s+/g, ' ').trim()}`).join('\n')}`.slice(0, 1000) : '';
  useEffect(() => { if (scene) setGuidance(prefill); }, [scene?.sceneNo]); // eslint-disable-line react-hooks/exhaustive-deps
  const state = regenerateState(run, 'video');
  const motion = scene?.mode === 'motion';
  const close = () => { onClose(); cmd.reset(); setGuidance(''); };
  return (
    <Dialog
      open={!!scene}
      onClose={close}
      title={scene ? `${motion ? 'Edit & regenerate' : 'Regenerate'} scene ${scene.sceneNo}` : ''}
      footer={cmd.isSuccess ? <Button onClick={close}>Done</Button> : (
        <>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button disabled={!state.ok || cmd.isPending || !run} onClick={() => run && scene && cmd.mutate({ runId: run.id, node: 'video', command: 'regenerate', sceneNo: scene.sceneNo, guidance })}>
            {cmd.isPending ? 'Starting…' : 'Regenerate scene'}
          </Button>
        </>
      )}
    >
      {cmd.isSuccess ? (
        <p role="status" className="text-base text-fg-2">
          Regenerating scene {scene?.sceneNo}. {motion ? 'A new Motion version is written; the current one is kept. ' : ''}The other scenes are unchanged.
          When the new clip is ready, the final video is re-rendered and checked again automatically.
        </p>
      ) : (
        <div className="space-y-3">
          <p className="text-base text-fg-2">
            {motion
              ? 'The AI rewrites this scene’s animated HTML with your changes. A new version is created and the old one is kept.'
              : 'Makes a new clip for this scene only, in its current mode. The other scenes are kept.'}
          </p>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-fg-2">{motion ? 'What to change (text, colours, timing)' : 'Guidance (optional)'}</span>
            <Textarea
              rows={3}
              maxLength={1000}
              value={guidance}
              onChange={(e) => setGuidance(e.target.value)}
              placeholder={motion ? 'e.g. Headline “10 hours back”, brand orange background, slower fade-in' : 'e.g. Brighter, closer on the barista'}
            />
            <span className="mt-1 flex justify-between gap-2 text-xs text-fg-3">
              <span data-testid="regen-prefill">{prefill ? `Filled in from ${comments!.length} open client comment${comments!.length === 1 ? '' : 's'} on this scene.` : ''}</span>
              <span>{guidance.length} / 1000</span>
            </span>
          </label>
          {!state.ok && <Note tone="neutral" icon="info">{state.reason}</Note>}
          <ErrorBanner error={cmd.error} />
        </div>
      )}
    </Dialog>
  );
}

// ───────────────────────── Motion ─────────────────────────

const MOTION_STATUS = {
  valid: { tone: 'ok', label: 'Valid', note: 'Passed every contract check.' },
  repaired: { tone: 'warn', label: 'Repaired', note: 'Failed a check, then passed after one automatic repair.' },
  failed: { tone: 'bad', label: 'Failed', note: 'Failed the contract checks, also after the automatic repair.' },
} as const;

function MotionTab({ projectId, scenes, run, onUseMotion, modeIsMotion }: { projectId: string; scenes: VideoSceneView[]; run: Run | undefined; onUseMotion: () => void; modeIsMotion: boolean }) {
  const [regen, setRegen] = useState<VideoSceneView | null>(null);
  if (!scenes.length) {
    return (
      <Card className="flex flex-col items-center px-6 py-12 text-center">
        <span className="grid h-10 w-10 place-items-center rounded-ctl bg-surface-2 text-fg-2"><Icon name="code" className="h-5 w-5" /></span>
        <p className="mt-3 text-md font-medium">No Motion scenes</p>
        <p className="mt-1 max-w-md text-base text-fg-2">
          In Motion mode the AI writes one self-contained animated HTML page per scene (1080×1920, 30 fps), checked and rendered frame by frame.
          Set the project to Motion, or switch single scenes to Motion in the Scenes tab, then make the scenes again.
        </p>
        {!modeIsMotion && <Button className="mt-4" onClick={onUseMotion}>Use Motion for this project</Button>}
      </Card>
    );
  }
  return (
    <>
      <ul aria-label="Motion scenes" className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-2">
        {scenes.map((s) => {
          const m = s.motion;
          const st = m ? MOTION_STATUS[m.status] : null;
          return (
            <li key={s.sceneNo} id={`motion-${s.sceneNo}`}>
              <Card className="h-full p-4">
                <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[170px_minmax(0,1fr)]">
                  <div className="mx-auto w-full max-w-[220px] sm:max-w-none">
                    {m ? <MotionPlayer key={m.versionId} src={m.previewUrl} label={`Scene ${s.sceneNo} preview`} durationMs={s.durationMs} />
                      : <SceneMedia scene={s} className="w-full" />}
                  </div>
                  <div className="flex min-w-0 flex-col gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-medium">Scene {s.sceneNo}</h3>
                      {m && <span className="font-mono text-xs text-fg-3">Motion v{m.version}</span>}
                      {st && <Badge tone={st.tone}>{st.label}</Badge>}
                      {!m && <StageBadge stage={s.clip.stage} />}
                    </div>
                    {s.caption && <p className="text-sm text-fg-2">“{s.caption}”</p>}
                    {m && m.problems.length > 0 && (
                      <div className={cx('rounded-ctl border px-3 py-2 text-sm', m.status === 'failed' ? 'border-bad/30 bg-bad-soft' : 'border-warn/30 bg-warn-soft')}>
                        <p className="font-medium text-fg">{st!.note}</p>
                        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-fg-2">{m.problems.map((p, i) => <li key={i} className="break-words">{p}</li>)}</ul>
                      </div>
                    )}
                    {m ? (
                      <Facts items={[
                        ['Writer', <span key="w" className="font-mono">{m.writerProviderId}</span>],
                        ['Length', fmtSec(s.durationMs)],
                        ['Made', fmtWhen(m.createdAt)],
                        ['Clip', s.clip.url ? `Rendered · ${s.clip.providerId ?? 'Chromium'}` : stageLabelText(s)],
                      ]} />
                    ) : <p className="text-sm text-fg-3">{s.clip.stage === 'running' ? 'Writing the HTML…' : 'No HTML for this scene yet.'}</p>}
                    <div className="mt-auto flex flex-wrap gap-2">
                      {m && <a href={m.htmlUrl} download className={linkBtn('secondary', 'sm')}><Icon name="download" className="h-3.5 w-3.5" />Download HTML</a>}
                      {s.clip.url
                        ? <a href={withDownload(s.clip.url)} className={linkBtn('secondary', 'sm')}><Icon name="download" className="h-3.5 w-3.5" />Download MP4</a>
                        : <span aria-disabled="true" className={cx(linkBtn('secondary', 'sm'), 'cursor-not-allowed opacity-50')}><Icon name="download" className="h-3.5 w-3.5" />Download MP4</span>}
                      {(m || s.clip.stage === 'done' || s.clip.stage === 'failed') && (
                        <Button variant="ghost" className="h-8 px-2.5 text-sm" onClick={() => setRegen(s)} aria-label={`Edit and regenerate scene ${s.sceneNo}`}>
                          <Icon name="pen" className="h-3.5 w-3.5" />Edit & regenerate
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </Card>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-xs text-fg-3">
        Previews run in a sandbox on a separate origin: the HTML cannot read this app’s cookies or storage. The download is the exact HTML used for the render.
      </p>
      <RegenerateSceneDialog projectId={projectId} scene={regen} run={run} onClose={() => setRegen(null)} />
    </>
  );
}
const stageLabelText = (s: VideoSceneView) => ({ pending: 'Not rendered yet', running: 'Rendering…', done: 'Rendered', failed: 'Render failed', waiting: 'Waiting' })[s.clip.stage];

// ───────────────────────── edit & render ─────────────────────────

function EditTab({ projectId, v, run, voice }: { projectId: string; v: VideoView; run: Run | undefined; voice: { durationMs: number; words: { w: string; s: number; e: number }[]; label: string } | null }) {
  const cmd = useStepCommand(projectId);
  const scope = useScope(projectId);
  const [sel, setSel] = useState<string | null>(null);
  const shown: MediaVersionView | null = v.versions.find((x) => x.id === sel) ?? v.final;
  const player = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState<number | null>(null);
  const editStep = run?.steps.find((s) => s.node === 'edit');
  const rendering = !!editStep && BUSY_STEP.includes(editStep.status);
  const regen = regenerateState(run, 'edit');
  const scenesMs = sum(v.scenes.map((s) => s.durationMs));
  const totalMs = Math.max(scenesMs, shown?.durationMs ?? 0, voice?.durationMs ?? 0);
  useEffect(() => setT(null), [shown?.id]);
  // Client approval per version (Phase 6): the newest approval of each render.
  const approvals = useApprovals('all', projectId);
  const approvalOf = useMemo(() => {
    const m = new Map<string, ApprovalView>();
    for (const a of approvals.data ?? []) { const cur = m.get(a.mediaVersionId); if (!cur || a.createdAt > cur.createdAt) m.set(a.mediaVersionId, a); }
    return m;
  }, [approvals.data]);
  const shownApproval = shown ? approvalOf.get(shown.id) ?? null : null;
  const isLatest = !!shown && shown.id === v.final?.id;

  const seek = (ms: number) => {
    const el = player.current;
    setT(ms);
    if (el) { try { el.currentTime = ms / 1000; } catch { /* not loaded yet */ } }
  };

  return (
    <div className="space-y-6">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
          <div>
            <h2 className="font-medium">Timeline</h2>
            <p className="text-sm text-fg-3">Assembled automatically: scenes in order, the voice-over synced, captions burned in, music ducked under the voice, loudness normalised.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {v.videoId && run && v.final && (
              <SceneTrimButton videoId={v.videoId} projectId={projectId} scenes={v.scenes.map((s) => ({ sceneNo: s.sceneNo, durationMs: s.durationMs }))}
                disabled={!regen.ok || rendering} onSaved={() => cmd.mutate({ runId: run.id, node: 'edit', command: 'regenerate' })} />
            )}
            <Badge>{fmtClock(totalMs)} · {shown?.fps ?? FORMAT.fps} fps · {ratioLabel(shown?.width, shown?.height)}</Badge>
          </div>
        </div>
        <div className="p-4 sm:p-5">
          <Timeline scenes={v.scenes} voice={voice} totalMs={totalMs} t={t} onSeek={shown ? seek : undefined} />
          {shown && <p className="mt-2 text-xs text-fg-3">Click a scene to jump there in the final video.</p>}
        </div>
      </Card>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
            <h2 className="font-medium">Final video{shown ? ` · v${shown.version}` : ''}</h2>
            {shown && (
              <span className="flex flex-wrap items-center gap-1.5">
                <QcBadge status={shown.qcStatus} />
                {shownApproval && <ApprovalBadge status={shownApproval.status} newerVersion={shownApproval.newerVersion} />}
              </span>
            )}
          </div>
          <div className="p-4 sm:p-5">
            {rendering && (
              <div role="status" className="mb-4 space-y-1.5">
                {(() => {
                  // docs/35 G25: a real bar and a time estimate once there is a basis for one.
                  const eta = stepEta(editStep!);
                  return (
                    <>
                      <div className="flex justify-between gap-3 text-sm">
                        <span>Rendering the final video with FFmpeg…</span>
                        <span className="text-fg-3" data-testid="render-eta">{eta.leftMs !== null ? `${eta.fraction !== null ? `${Math.round(eta.fraction * 100)}% · ` : ''}${fmtLeft(eta.leftMs)}` : STATUS_LABEL[editStep!.status]}</span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-label="Render progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={eta.fraction !== null ? Math.round(eta.fraction * 100) : undefined}>
                        {eta.fraction !== null
                          ? <div className="h-full rounded-full bg-accent transition-[width] duration-700" style={{ width: `${Math.max(3, eta.fraction * 100)}%` }} />
                          : <div className="h-full w-1/3 animate-indeterminate rounded-full bg-accent" />}
                      </div>
                    </>
                  );
                })()}
              </div>
            )}
            {editStep?.status === 'failed' && (
              <div className="mb-4">
                <Note tone="bad" icon="alert" label="Render failed" action={run && <Button disabled={cmd.isPending} onClick={() => cmd.mutate({ runId: run.id, node: 'edit', command: 'retry' })}><Icon name="retry" className="h-3.5 w-3.5" />Retry render</Button>}>
                  <b className="font-medium text-fg">The render failed.</b> {editStep.errorMessage}
                </Note>
              </div>
            )}
            {shown ? (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-5 sm:grid-cols-[220px_minmax(0,1fr)]">
                <video
                  key={shown.id}
                  ref={player}
                  data-final
                  src={shown.url}
                  poster={shown.thumbUrl ?? undefined}
                  controls
                  playsInline
                  preload="metadata"
                  onTimeUpdate={(e) => setT(e.currentTarget.currentTime * 1000)}
                  aria-label={`Final video v${shown.version}`}
                  // docs/29 V9: the player takes the master's own shape (9:16, 16:9 or 1:1).
                  className={cx('mx-auto w-full rounded-ctl bg-black', shown.width > shown.height ? 'max-w-[480px]' : shown.width === shown.height ? 'max-w-[320px]' : 'max-w-[240px]')}
                  style={{ aspectRatio: `${shown.width || 9} / ${shown.height || 16}` }}
                />
                <div className="min-w-0 space-y-4">
                  <Facts items={[
                    ['Length', fmtClock(shown.durationMs)],
                    ['Size', `${shown.width}×${shown.height} · ${shown.fps} fps`],
                    ['File', `MP4 · ${fmtBytes(shown.sizeBytes)}`],
                    ['SHA-256', <Hash key="h" value={shown.sha256} />],
                    ['Rendered', fmtWhen(shown.createdAt)],
                  ]} />
                  <div className="flex flex-wrap gap-2">
                    <a href={shown.downloadUrl} className={linkBtn('primary')}><Icon name="download" className="h-4 w-4" />Download MP4</a>
                    {shown.extraFormats?.map((x) => (
                      <a key={x.id} href={x.downloadUrl} className={linkBtn('secondary')} title={`${x.width}×${x.height} · ${fmtBytes(x.sizeBytes)}`}><Icon name="download" className="h-4 w-4" />{x.format === '1x1' ? '1:1' : '16:9'} MP4</a>
                    ))}
                    {run && (
                      <Button variant="secondary" disabled={!regen.ok || cmd.isPending || rendering} title={regen.ok ? undefined : regen.reason} onClick={() => cmd.mutate({ runId: run.id, node: 'edit', command: 'regenerate' })}>
                        <Icon name="film" className="h-4 w-4" />{rendering ? 'Rendering…' : 'Re-render'}
                      </Button>
                    )}
                  </div>
                  {run && !regen.ok && !rendering && <p className="text-xs text-fg-3">{regen.reason}</p>}
                  {v.videoId && <MusicPicker videoId={v.videoId} projectId={projectId} disabled={rendering} />}
                  {v.videoId && <CaptionStylePicker videoId={v.videoId} projectId={projectId} disabled={rendering} />}
                  {v.videoId && isLatest && <StyleMatchCard videoId={v.videoId} projectId={projectId} run={run} />}
                  {isLatest && (
                    <div className="space-y-2 rounded-ctl border border-line p-3" role="group" aria-label="Client approval">
                      <p className="text-sm text-fg-2">
                        <b className="font-medium text-fg">Client approval</b>{' · '}
                        {shownApproval
                          ? shownApproval.status === 'approved' ? `Approved${shownApproval.decidedByName ? ` by ${shownApproval.decidedByName}` : ''}.`
                          : shownApproval.status === 'changes_requested' ? 'The client asked for changes. Re-render to make a new version.'
                          : shownApproval.links.length ? 'Sent. Waiting for the client.' : 'Not sent yet.'
                          : `Send v${shown.version} to the client for review.`}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {shown.qcStatus === 'fail' ? (
                          <span className="text-xs text-fg-3">The quality check failed: fix and re-render, or override QC, before sending for review.</span>
                        ) : shownApproval?.status !== 'approved' && shownApproval?.status !== 'changes_requested' && (
                          <SendForReviewButton versionId={shown.id} version={shown.version} approval={shownApproval} projectId={projectId} variant="secondary" className="!h-8 !px-2.5 !text-sm" />
                        )}
                        {shownApproval?.status === 'approved' && (
                          <Link href={scope.href(`publish?version=${shown.id}`)} className={linkBtn('primary', 'sm')}><Icon name="share" className="h-3.5 w-3.5" />Publish v{shown.version}</Link>
                        )}
                        {shownApproval && <Link href={`/approvals?id=${shownApproval.id}`} className={linkBtn('ghost', 'sm')}>Open in Client Approval<Icon name="chevron" className="h-3.5 w-3.5" /></Link>}
                      </div>
                    </div>
                  )}
                  <p className="text-xs text-fg-3">Every render is a new, immutable version with its own checksum. Earlier versions stay downloadable.</p>
                </div>
              </div>
            ) : !rendering && (
              <p className="py-6 text-center text-base text-fg-2">No final video yet. It is rendered once every scene has a clip.</p>
            )}
            <ErrorBanner error={cmd.error} />
          </div>
        </Card>

        <Card className="self-start">
          <div className="border-b border-line px-4 py-3 sm:px-5">
            <h2 className="font-medium">Versions</h2>
            <p className="text-sm text-fg-3">{v.versions.length ? `${v.versions.length} render${v.versions.length > 1 ? 's' : ''} · newest first` : 'Nothing rendered yet'}</p>
          </div>
          {v.versions.length > 0 && (
            <ul aria-label="Final versions" className="divide-y divide-line">
              {v.versions.map((x) => {
                const on = x.id === shown?.id;
                return (
                  <li key={x.id} className={cx('flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 sm:px-5', on && 'bg-surface-2')}>
                    <span className="font-mono text-sm font-medium">v{x.version}</span>
                    <QcBadge status={x.qcStatus} />
                    {approvalOf.get(x.id) && (
                      <Link href={`/approvals?id=${approvalOf.get(x.id)!.id}`} aria-label={`v${x.version} client approval: open in Client Approval`} className="rounded-full hover:opacity-80">
                        <ApprovalBadge status={approvalOf.get(x.id)!.status} newerVersion={approvalOf.get(x.id)!.newerVersion} />
                      </Link>
                    )}
                    <span className="min-w-0 flex-1 text-xs text-fg-3">{fmtClock(x.durationMs)} · {fmtBytes(x.sizeBytes)} · {fmtWhen(x.createdAt)}<span className="block"><Hash value={x.sha256} /></span></span>
                    <span className="flex gap-1">
                      {approvalOf.get(x.id)?.status === 'approved' && (
                        <Link href={scope.href(`publish?version=${x.id}`)} className={linkBtn('secondary', 'sm')} aria-label={`Publish v${x.version}`}>
                          <Icon name="share" className="h-3.5 w-3.5" />Publish
                        </Link>
                      )}
                      <Button variant="ghost" className="h-8 px-2 text-sm" aria-pressed={on} onClick={() => setSel(x.id)} aria-label={`Play v${x.version}`}><Icon name="play" className="h-3.5 w-3.5" /></Button>
                      <a href={x.downloadUrl} className={linkBtn('ghost', 'sm')} aria-label={`Download v${x.version}`}><Icon name="download" className="h-3.5 w-3.5" /></a>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
      {v.final && <UatFeedbackCard projectId={projectId} />}
    </div>
  );
}

// ───────────────────────── quality check ─────────────────────────

function QcTab({ projectId, v, run, gate }: { projectId: string; v: VideoView; run: Run | undefined; gate: boolean }) {
  const cmd = useStepCommand(projectId);
  const qcStep = run?.steps.find((s) => s.node === 'qc');
  const checking = !!qcStep && BUSY_STEP.includes(qcStep.status);
  const canRerun = !!run && !!qcStep && (gate || qcStep.status === 'failed') && run.status !== 'paused';
  const regen = regenerateState(run, 'edit');
  const r = v.qc;
  const counts = useMemo(() => (r ? qcCounts(r) : null), [r]);

  if (!v.final) {
    return (
      <Card className="flex flex-col items-center px-6 py-12 text-center">
        <span className="grid h-10 w-10 place-items-center rounded-ctl bg-surface-2 text-fg-2"><Icon name="shield" className="h-5 w-5" /></span>
        <p className="mt-3 text-md font-medium">Nothing to check yet</p>
        <p className="mt-1 max-w-md text-base text-fg-2">Quality control runs on the final render: duration, resolution, frame rate, loudness, silence gaps, black or frozen frames, caption sync, banned words, safe areas and file size.</p>
      </Card>
    );
  }
  const verdict = !r ? null : r.override ? { icon: 'shield' as const, cls: 'text-info', title: 'Overridden' }
    : r.overall === 'pass' ? { icon: 'check' as const, cls: 'text-ok', title: 'Passed' }
    : r.overall === 'warn' ? { icon: 'alert' as const, cls: 'text-warn', title: 'Passed with warnings' }
    : { icon: 'x' as const, cls: 'text-bad', title: 'Failed' };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
      <Card className="p-5">
        {r && verdict && counts ? (
          <div className="flex flex-col items-center text-center">
            <span className={cx('grid h-16 w-16 place-items-center rounded-full bg-surface-2', verdict.cls)}><Icon name={verdict.icon} className="h-8 w-8" /></span>
            <p className="mt-3 text-md font-semibold" aria-live="polite">{verdict.title}</p>
            <p className="mt-1 text-sm text-fg-2">{counts.pass} passed · {counts.warn} warning{counts.warn === 1 ? '' : 's'} · {counts.fail} failed</p>
            <p className="mt-1 text-xs text-fg-3">Checked v{v.final.version} · {fmtWhen(r.createdAt)}</p>
          </div>
        ) : (
          <p className="text-center text-base text-fg-2" role="status">{checking ? `Checking v${v.final.version}…` : `v${v.final.version} has not been checked yet.`}</p>
        )}
        <div className="mt-5 flex flex-col gap-2">
          {canRerun && (
            <Button variant="secondary" disabled={cmd.isPending || checking} onClick={() => cmd.mutate({ runId: run!.id, node: 'qc', command: 'retry' })}>
              <Icon name="retry" className="h-4 w-4" />Re-run checks
            </Button>
          )}
          {run && (
            <Button variant="secondary" disabled={!regen.ok || cmd.isPending} title={regen.ok ? 'Render the final video again; it is checked again automatically' : regen.reason} onClick={() => cmd.mutate({ runId: run.id, node: 'edit', command: 'regenerate' })}>
              <Icon name="film" className="h-4 w-4" />Re-render and check again
            </Button>
          )}
          {run && <Link href={`/runs/${run.id}`} className={linkBtn('ghost')}>Open the run<Icon name="chevron" className="h-3.5 w-3.5" /></Link>}
        </div>
        <ErrorBanner error={cmd.error} />
      </Card>

      <div className="min-w-0 space-y-4">
        {r && <OverrideNote report={r} />}
        {r && r.overall === 'fail' && !r.override && (
          <Card className="border-bad/40 p-5" role="region" aria-label="Override the quality check">
            <div className="mb-3 flex items-start gap-3">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-bad-soft text-bad"><Icon name="alert" /></span>
              <div>
                <p className="font-medium">{gate ? 'The run is waiting for you' : 'This version failed quality control'}</p>
                <p className="mt-0.5 text-base text-fg-2">
                  A failed check blocks sending for approval. Fix the cause and re-render, or, if the result is intended, override it with a reason{gate ? ' and the run continues to client approval' : ''}.
                </p>
              </div>
            </div>
            <QcOverrideForm projectId={projectId} versionId={v.final.id} version={v.final.version} />
          </Card>
        )}
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
            <h2 className="font-medium">Checks</h2>
            {r && <span className="text-sm text-fg-3">{r.checks.length} automatic checks on the {ratioLabel(v.final.width, v.final.height)} render</span>}
          </div>
          <div className="px-4 sm:px-5">
            {r ? <QcChecks checks={r.checks} label="QC checks" /> : <p className="py-6 text-center text-sm text-fg-3">{checking ? 'Running the checks…' : 'No report yet.'}</p>}
            {r && <QcUnchecked items={r.unchecked ?? []} />}
          </div>
        </Card>
      </div>
    </div>
  );
}
