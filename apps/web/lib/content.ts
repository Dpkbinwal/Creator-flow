'use client';
// Data layer for the project content area (Phase 4: niche, research, script, storyboard, voice).
// Every page reads the same cached queries, so the tab dots, the pages and the Automation Studio agree.
import { isScriptLanguage, REGEN_DOWNSTREAM, resolveEnabledNodes, VIDEO_MODES, type NodeId, type ScriptLanguage, type TemplateKey, type VideoMode } from '@cf/shared';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { confirmDialog } from '../components/confirm';
import {
  api, getOrNull,
  type AiRoutesView, type ApiResult, type IdeasView, type NichesView, type Project, type Run, type RunEstimate, type RunStep, type RunSummary, type ScriptsView, type ScriptView,
  type StoryboardView, type VideoView, type VoiceView,
} from './api';
import { useLive } from './live';
import { useScope } from './video-scope';

export const CONTENT_NODES = ['niche', 'research', 'script', 'story', 'voice', 'video'] as const;
export type ContentNode = (typeof CONTENT_NODES)[number];
/** FR-SCR-02: any script language (packages/shared SCRIPT_LANGUAGES). */
export type ScriptLang = ScriptLanguage;

const ACTIVE = ['running', 'paused', 'waiting'];
export const BUSY_STEP = ['running', 'queued', 'failed_retryable'];

// ───────── query keys ─────────
// `p` is the scope id (lib/video-scope sidOf): the project id on project routes, `v:<videoId>` on video routes;
// niches stay per project. ck.all(scope) refreshes everything of one scope.
export const ck = {
  all: (p: string) => ['content', p],
  niches: (p: string, v?: number | null) => ['content', p, 'niches', v ?? 'latest'],
  ideas: (p: string) => ['content', p, 'ideas'],
  scripts: (p: string, lang: string) => ['content', p, 'scripts', lang],
  scriptVersion: (p: string, lang: string, v: number) => ['content', p, 'script-version', lang, v],
  storyboard: (p: string) => ['content', p, 'storyboard'],
  voice: (p: string) => ['content', p, 'voice'],
  video: (p: string) => ['content', p, 'video'],
};

// ───────── queries ─────────
export const useProject = (id: string) => useQuery({ queryKey: ['project', id], queryFn: () => api<Project>(`/projects/${id}`) });

export const scriptLangOf = (p?: Project | null): ScriptLang => {
  const l = p?.language?.toLowerCase() ?? 'en';
  return isScriptLanguage(l) ? l : l.startsWith('hi') ? 'hi' : 'en';
};

export function useNiches(projectId: string, version?: number | null) {
  return useQuery({
    queryKey: ck.niches(projectId, version),
    queryFn: () => getOrNull<NichesView>(`/projects/${projectId}/niches${version ? `?version=${version}` : ''}`),
    placeholderData: (prev) => prev, // switching versions keeps the old set on screen until the new one arrives
  });
}
export const useIdeas = (projectId: string) => {
  const s = useScope(projectId);
  return useQuery({ queryKey: ck.ideas(s.sid), queryFn: () => getOrNull<IdeasView>(`${s.api}/ideas`) });
};

const EMPTY_SCRIPTS: ScriptsView = { current: null, versions: [] };
export const useScripts = (projectId: string, lang: string) => {
  const s = useScope(projectId);
  return useQuery({
    queryKey: ck.scripts(s.sid, lang),
    queryFn: async () => (await getOrNull<ScriptsView>(`${s.api}/scripts?language=${lang}`)) ?? EMPTY_SCRIPTS,
  });
};
/** A saved script version never changes, so it is cached for good. */
export const useScriptVersion = (projectId: string, lang: string, version: number | null) => {
  const s = useScope(projectId);
  return useQuery({
    queryKey: ck.scriptVersion(s.sid, lang, version ?? 0),
    enabled: !!version,
    staleTime: Infinity,
    queryFn: async () => (await api<ScriptView>(`${s.api}/scripts/${version}?language=${lang}`)).data,
  });
};
export const useStoryboard = (projectId: string) => {
  const s = useScope(projectId);
  return useQuery({ queryKey: ck.storyboard(s.sid), queryFn: () => getOrNull<StoryboardView>(`${s.api}/storyboard`) });
};
export const useVoiceTrack = (projectId: string) => {
  const s = useScope(projectId);
  return useQuery({ queryKey: ck.voice(s.sid), queryFn: () => getOrNull<VoiceView>(`${s.api}/voice`) });
};
/**
 * The Video Studio view (scenes, Motion versions, final render, QC). Live events refresh it through ck.all;
 * while its run is active it also polls, so a missed event cannot leave it stale.
 */
export const useVideo = (projectId: string) => {
  const s = useScope(projectId);
  return useQuery({
    queryKey: ck.video(s.sid),
    queryFn: () => getOrNull<VideoView>(s.videoId ? `${s.api}/studio` : `${s.api}/video`),
    refetchInterval: (q) => (q.state.data?.runStatus && ['running', 'waiting'].includes(q.state.data.runStatus) ? 15_000 : false),
  });
};

/** The Video Studio view of a run's own video (docs/23); the same cache entry as that video's Video Studio. */
export const useRunVideo = (run: Pick<Run, 'projectId' | 'videoId'>) =>
  useQuery({
    queryKey: ck.video(run.videoId ? `v:${run.videoId}` : run.projectId),
    queryFn: () => getOrNull<VideoView>(run.videoId ? `/videos/${run.videoId}/studio` : `/projects/${run.projectId}/video`),
  });

/** Same key and shape as the project page, so both share one cache entry. On a video route: that video's runs. */
export const useProjectRuns = (projectId: string) => {
  const s = useScope(projectId);
  return useQuery({
    queryKey: ['runs', 'project', s.sid],
    queryFn: async () =>
      (await api<{ items: RunSummary[] }>(`${s.api}/runs`)).data.items
        .slice()
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
  });
};

/** Same key and shape as the Automation Studio. */
export const useRun = (runId: string | null | undefined) =>
  useQuery({
    queryKey: ['run', runId],
    enabled: !!runId,
    queryFn: async () => (await api<Run>(`/runs/${runId}`)).data,
    refetchInterval: (q) => (q.state.data && ['running', 'waiting'].includes(q.state.data.status) ? 15_000 : false),
  });

/** Same key as the AI models page. Text is simulated until real models are wired in. */
export function useSimulation() {
  const q = useQuery({ queryKey: ['ai-routes'], queryFn: async () => (await api<AiRoutesView>('/ai/routes')).data, staleTime: 60_000 });
  return q.data?.simulation ?? false;
}

const FIXED_TEMPLATES = ['full', 'scriptvoice', 'topic'];
/** Whether a run's template includes a step (custom runs may include anything). */
export const runIncludes = (r: RunSummary, node: ContentNode) =>
  !FIXED_TEMPLATES.includes(r.templateKey) || resolveEnabledNodes(r.templateKey as TemplateKey).includes(node);

/**
 * The run a content step belongs to: the one the view names (niches and ideas carry a runId),
 * otherwise the newest run whose template includes the step.
 */
export function useRunFor(projectId: string, node: ContentNode, viewRunId?: string | null) {
  const runs = useProjectRuns(projectId);
  const id = viewRunId ?? runs.data?.find((r) => runIncludes(r, node))?.id ?? null;
  const run = useRun(id);
  return { runs, run: run.data, runId: id, loading: runs.isLoading || (!!id && run.isLoading) };
}

/** Whether the run's regenerate command is available for a step right now, and if not, why. */
export function regenerateState(run: Run | undefined, node: ContentNode | 'image' | 'video' | 'edit' | 'qc'): { ok: boolean; reason?: string } {
  if (!run) return { ok: false, reason: 'No run has produced this step yet. Start a run first.' };
  const s = run.steps.find((x) => x.node === node);
  if (!s || s.status === 'disabled') return { ok: false, reason: 'The run that made this does not include the step.' };
  if (run.status === 'paused') return { ok: false, reason: 'The run is paused. Resume it in the Automation Studio first.' };
  // docs/35 G21: a stopped run cannot be changed; Restart (on the run page) continues it with the finished steps kept.
  if (run.status === 'cancelled') return { ok: false, reason: 'This run was stopped. Restart it on the run page to continue (finished steps are kept), or start a new run.' };
  const busy = run.steps.find((x) => BUSY_STEP.includes(x.status));
  if (busy) return { ok: false, reason: busy.node === node ? `${s.label} is running now.` : `${busy.label} is running. Try again when it finishes.` };
  const limit = run.regenLimit ?? 0;
  if (limit && (s.regenerations ?? 0) >= limit) return { ok: false, reason: `${s.label} was regenerated ${s.regenerations} times in this run, the workspace limit. An admin can raise it in Settings, or start a new run.` };
  if (s.status === 'succeeded' || (s.status === 'waiting_gate' && node === 'niche')) return { ok: true };
  return { ok: false, reason: `${s.label} is not finished in this run (${s.status.replace('_', ' ')}).` };
}

/** docs/35 G23: "2 of 10 regenerations used in this run" (null when the workspace sets no limit). */
export function regenUsage(run: Run | undefined, node: string): string | null {
  const limit = run?.regenLimit ?? 0;
  if (!run || !limit) return null;
  const used = run.steps.find((s) => s.node === node)?.regenerations ?? 0;
  return `${used} of ${limit} regeneration${limit === 1 ? '' : 's'} used in this run`;
}

/** docs/35 G1: the run's later steps that regenerating `node` reruns (labels), and whether the client's review is reopened. */
export function rerunsAfter(run: Run | undefined, node: string): { labels: string[]; approval: boolean } {
  const later = REGEN_DOWNSTREAM[node as NodeId] ?? [];
  const steps = (run?.steps ?? []).filter((s) => later.includes(s.node as NodeId) && !['disabled', 'skipped'].includes(s.status));
  return { labels: steps.map((s) => s.label), approval: steps.some((s) => s.node === 'approval') };
}

/** POST /runs/:id/steps/:node/commands { command: 'regenerate', guidance }. */
export function useRegenerate(projectId: string, run: Run | undefined, node: ContentNode) {
  const qc = useQueryClient();
  const { sid } = useScope(projectId);
  return useMutation({
    mutationFn: async (guidance: string) =>
      (await api<Run>(`/runs/${run!.id}/steps/${node}/commands`, { method: 'POST', body: { command: 'regenerate', ...(guidance.trim() ? { guidance: guidance.trim() } : {}) } })).data,
    onSuccess: (r) => {
      qc.setQueryData(['run', r.id], r);
      qc.invalidateQueries({ queryKey: ['runs'] });
      qc.invalidateQueries({ queryKey: ck.all(sid) });
    },
  });
}

// ───────── visuals (Phase 5) ─────────
export type VisualNode = 'image' | 'video' | 'edit' | 'qc';
export interface StepCommand { runId: string; node: VisualNode; command: 'retry' | 'regenerate'; sceneNo?: number; /** docs/35 G2: several scenes at once */ sceneNos?: number[]; guidance?: string; /** docs/27: images + their clips */ withClips?: boolean }

/** POST /runs/:id/steps/:node/commands for one scene (or the whole step): retry a failed scene, regenerate one, re-render, re-check. */
export function useStepCommand(projectId: string) {
  const qc = useQueryClient();
  const { sid } = useScope(projectId);
  return useMutation({
    mutationFn: async (c: StepCommand) =>
      (await api<Run>(`/runs/${c.runId}/steps/${c.node}/commands`, {
        method: 'POST',
        body: { command: c.command, ...(c.sceneNo ? { sceneNo: c.sceneNo } : {}), ...(c.sceneNos?.length ? { sceneNos: c.sceneNos } : {}), ...(c.guidance?.trim() ? { guidance: c.guidance.trim() } : {}), ...(c.withClips ? { withClips: true } : {}) },
      })).data,
    onSuccess: (r) => {
      qc.setQueryData(['run', r.id], r);
      qc.invalidateQueries({ queryKey: ['runs'] });
      qc.invalidateQueries({ queryKey: ck.all(sid) });
    },
  });
}

/** PUT /projects/:id/video-mode (on a video route: that video's own mode, PUT /videos/:videoId/video-mode). Optimistic, so the mode picker and the estimate switch instantly. */
export function useSetVideoMode(projectId: string) {
  const qc = useQueryClient();
  const s = useScope(projectId);
  return useMutation({
    mutationFn: async (videoMode: VideoMode) => (await api<{ videoMode: VideoMode }>(`${s.api}/video-mode`, { method: 'PUT', body: { videoMode } })).data,
    onMutate: async (videoMode) => {
      // Show the new mode in the same tick as the click (no await before the cache write), then stop stale refetches.
      // On a video route only that video changes, so the project's default is left alone.
      const prev = s.videoId ? undefined : qc.getQueryData<ApiResult<Project>>(['project', projectId]);
      if (prev) qc.setQueryData<ApiResult<Project>>(['project', projectId], { ...prev, data: { ...prev.data, videoMode } });
      const prevVideo = qc.getQueryData<VideoView | null>(ck.video(s.sid));
      if (prevVideo) qc.setQueryData<VideoView>(ck.video(s.sid), { ...prevVideo, videoMode });
      await Promise.all([qc.cancelQueries({ queryKey: ['project', projectId] }, { revert: false }), qc.cancelQueries({ queryKey: ck.video(s.sid) }, { revert: false })]);
      return { prev, prevVideo };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(['project', projectId], ctx.prev);
      if (ctx?.prevVideo) qc.setQueryData(ck.video(s.sid), ctx.prevVideo);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['project', projectId] });
      qc.invalidateQueries({ queryKey: ['projects'] });
      qc.invalidateQueries({ queryKey: ['videos', projectId] });
      qc.invalidateQueries({ queryKey: ck.video(s.sid) });
    },
  });
}

/**
 * Cost estimate for each video mode (GET /runs/estimate?videoMode=…), all three fetched up front so switching
 * the mode updates the number instantly (FR-VID-01/04).
 */
export function useModeEstimates(opts: { projectId: string; templateKey: string; nodes?: string[]; enabled?: boolean; /** docs/35 G22: the length a new storyboard will have (Start run); omitted = the video's storyboard or length */ targetSeconds?: number }) {
  const nodes = opts.templateKey === 'custom' ? (opts.nodes ?? []).join(',') : '';
  const { sid } = useScope(opts.projectId);
  const results = useQueries({
    queries: VIDEO_MODES.map((m) => ({
      queryKey: ['estimate', 'mode', sid, opts.templateKey, nodes, m, opts.targetSeconds ?? null],
      enabled: opts.enabled !== false && (opts.templateKey !== 'custom' || !!nodes),
      staleTime: 60_000,
      queryFn: async () =>
        (await api<RunEstimate>(`/runs/estimate?templateKey=${opts.templateKey}${nodes ? `&nodes=${nodes}` : ''}&projectId=${opts.projectId}${sid.startsWith('v:') ? `&videoId=${sid.slice(2)}` : ''}&videoMode=${m}${opts.targetSeconds ? `&targetSeconds=${opts.targetSeconds}` : ''}`)).data,
    })),
  });
  const out = {} as Record<VideoMode, RunEstimate | undefined>;
  VIDEO_MODES.forEach((m, i) => { out[m] = results[i].data; });
  return { data: out, isLoading: results.some((r) => r.isLoading), error: results.find((r) => r.error)?.error ?? null };
}

/** Video Studio tab dot: what exists for the video, and whether a run is working on it or waiting for you. */
function videoStatus(q: { isLoading: boolean; error: unknown; data?: VideoView | null }, run: Run | undefined): NodeStatus {
  if (q.isLoading) return { state: 'loading', note: 'Loading' };
  if (q.error) return { state: 'error', note: 'Could not load' };
  const v = q.data;
  const active = !!run && ACTIVE.includes(run.status) && run.id === v?.runId;
  if (active) {
    const qcStep = run!.steps.find((s) => s.node === 'qc');
    if (qcStep?.status === 'waiting_gate' && qcStep.gateReason === 'qc_review') return { state: 'gate', note: 'Quality check needs review' };
    const busy = run!.steps.find((s) => ['image', 'video', 'edit', 'qc'].includes(s.node) && BUSY_STEP.includes(s.status));
    if (busy) return { state: 'running', note: busy.node === 'edit' ? 'Rendering now' : busy.node === 'qc' ? 'Checking now' : 'Generating scenes' };
  }
  if (!v || (!v.scenes.length && !v.final)) return { state: 'none', note: 'Not generated yet' };
  if (v.qc?.overall === 'fail' && !v.qc.override) return { state: 'gate', note: 'Quality check failed' };
  const failed = v.scenes.filter((s) => s.image.stage === 'failed' || s.clip.stage === 'failed').length;
  if (failed) return { state: 'error', note: `${failed} scene${failed > 1 ? 's' : ''} failed` };
  if (v.final) return { state: 'ready', note: `Rendered · v${v.final.version}` };
  const clips = v.scenes.filter((s) => s.clip.stage === 'done').length;
  return { state: 'none', note: clips ? `${clips} / ${v.scenes.length} clips · not rendered` : 'Not generated yet' };
}

/**
 * Live updates for the content area. While a run is active we join its room, so a step finishing
 * refreshes the content; otherwise we only watch for a new run starting (run.status reaches the workspace room).
 */
export function useContentLive(projectId: string) {
  const { sid } = useScope(projectId);
  const runs = useProjectRuns(projectId);
  const latest = runs.data?.[0];
  const active = !!latest && ACTIVE.includes(latest.status);
  const keys: unknown[][] = active
    ? [ck.all(sid), ['runs', 'project', sid], ['run', latest!.id], ['videos', projectId]]
    : [['runs', 'project', sid], ['videos', projectId]];
  const connected = useLive(active ? `run:${latest!.id}` : `project:${projectId}`, keys);
  return { connected, active, latest };
}

// ───────── tab status ─────────
export type ContentState = 'ready' | 'none' | 'stale' | 'running' | 'gate' | 'error' | 'loading';
export interface NodeStatus { state: ContentState; note: string }

export function useContentStatus(projectId: string): Record<ContentNode, NodeStatus> {
  const project = useProject(projectId);
  const lang = scriptLangOf(project.data?.data);
  const niches = useNiches(projectId);
  const ideas = useIdeas(projectId);
  const scripts = useScripts(projectId, lang);
  const story = useStoryboard(projectId);
  const voice = useVoiceTrack(projectId);
  const video = useVideo(projectId);
  const runs = useProjectRuns(projectId);
  const latest = useRun(runs.data?.[0]?.id);

  const base = (q: { isLoading: boolean; error: unknown }, has: boolean, stale = false, version?: number): NodeStatus =>
    q.isLoading ? { state: 'loading', note: 'Loading' }
      : q.error ? { state: 'error', note: 'Could not load' }
      : !has ? { state: 'none', note: 'Not generated yet' }
      : stale ? { state: 'stale', note: 'Out of date: the script changed' }
      : { state: 'ready', note: version ? `Generated · v${version}` : 'Generated' };

  const out: Record<ContentNode, NodeStatus> = {
    niche: base(niches, !!niches.data, false, niches.data?.version),
    research: base(ideas, !!ideas.data?.items.length, false, ideas.data?.setVersion),
    script: base(scripts, !!scripts.data?.current, false, scripts.data?.current?.version),
    story: base(story, !!story.data, !!story.data?.stale, story.data?.version),
    voice: base(voice, !!voice.data, !!voice.data?.stale, voice.data?.version),
    video: videoStatus(video, latest.data),
  };
  // A step running (or waiting for you) in the newest run wins over what is stored.
  const run = latest.data;
  if (run && ACTIVE.includes(run.status)) {
    for (const node of CONTENT_NODES) {
      if (node === 'video') continue; // videoStatus already looks at image, video, render and QC
      const s = run.steps.find((x) => x.node === node);
      if (s && BUSY_STEP.includes(s.status)) out[node] = { state: 'running', note: 'Generating now' };
      else if (s && s.status === 'waiting_gate') out[node] = { state: 'gate', note: node === 'niche' ? 'Waiting for you to pick' : 'Waiting' };
    }
  }
  return out;
}

// ───────── unsaved changes ─────────
/**
 * Warns before leaving with unsaved edits, using the app's own dialog wherever the browser allows it:
 * - in-app links: a capture-phase click listener cancels Next's <Link>, asks, then navigates;
 * - F5 / Ctrl+R / ⌘R: the key is intercepted, asked, then the page reloads.
 * The browser's reload button and closing the tab can only show the browser's own "Leave site?" prompt
 * (no page may draw its own UI there), so beforeunload stays as the last safety net.
 */
export function useUnsavedGuard(dirty: boolean, message = 'You have unsaved changes. Leave without saving?') {
  const router = useRouter();
  const ref = useRef(dirty);
  ref.current = dirty;
  useEffect(() => {
    let bypass = false;
    const ask = (title: string, confirmLabel: string) =>
      confirmDialog({ title, body: message, confirmLabel, cancelLabel: 'Keep editing', tone: 'warn' });
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!ref.current || bypass) return;
      e.preventDefault();
      e.returnValue = '';
    };
    const onClick = (e: MouseEvent) => {
      if (!ref.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.search === window.location.search)) return;
      e.preventDefault();
      e.stopPropagation();
      void ask('Leave without saving?', 'Discard and leave').then((ok) => {
        if (!ok) return;
        bypass = true;
        router.push(url.pathname + url.search + url.hash);
      });
    };
    const onKey = (e: KeyboardEvent) => {
      const reload = e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r');
      if (!reload || !ref.current) return;
      e.preventDefault();
      void ask('Reload and lose your changes?', 'Discard and reload').then((ok) => {
        if (!ok) return;
        bypass = true;
        window.location.reload();
      });
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [message, router]);
}

// ───────── formatting ─────────
/** 58 400 ms → "0:58". */
export const fmtClock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
/** 4 500 ms → "4.5 s". */
export const fmtSec = (ms: number) => `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : 1)} s`;
export const fmtWhen = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
export const countWords = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
/** 4 404 019 → "4.2 MB". */
export const fmtBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`;
/** Dollars; sub-cent amounts keep enough digits to not read as zero. */
export const fmtUsd = (n: number) => (n === 0 ? '$0.00' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

/**
 * docs/35 G25: how far a running step has got and roughly how long is left. Uses the stored encode progress when there is
 * some (the final render), else how long the step usually takes here (median of its recent runs). null = no basis yet.
 */
export function stepEta(s: Pick<RunStep, 'status' | 'startedAt' | 'progress' | 'expectedMs'>, now = Date.now()): { fraction: number | null; leftMs: number | null } {
  if (s.status !== 'running' || !s.startedAt) return { fraction: null, leftMs: null };
  const spent = Math.max(0, now - Date.parse(s.startedAt));
  if (s.progress != null && s.progress >= 0.03) return { fraction: Math.min(1, s.progress), leftMs: Math.max(0, spent / s.progress - spent) };
  if (s.expectedMs) return { fraction: Math.min(0.95, spent / s.expectedMs), leftMs: Math.max(0, s.expectedMs - spent) };
  return { fraction: null, leftMs: null };
}
/** 95 000 → "about 2 min left". */
export const fmtLeft = (ms: number) => (ms < 45_000 ? 'less than a minute left' : `about ${Math.max(1, Math.round(ms / 60_000))} min left`);
