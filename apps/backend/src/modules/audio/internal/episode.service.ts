import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type Episode, type Video } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import {
  defaultVoice, EPISODE_DEFAULT_MUSIC, EPISODE_FORMAT_LABELS, EPISODE_RUN_NODES, EpisodeSegment, episodeChecks, episodePlan, episodeProblems, episodeScenes,
  episodeSpeechMs, segmentSpeechMs, StartRunBody, StepError, voicesFor, type CreateEpisodeBody, type EpisodeFormat, type EpisodeHost, type EpisodeMaster,
  type EpisodeState, type EpisodeSummary, type EpisodeView, type MusicTrack, type UpdateEpisodeBody,
} from '@cf/shared';
import { z } from 'zod';
import { AppError, Errors } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import { plainTx } from '../../../platform/tenant';
import { AiBudget, AiGateway, GateRequired, type CallResult, type CallScope } from '../../ai-gateway/public';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';
import { RunsService } from '../../orchestration/public';
import { episodePrompt, type EpisodeInput, type EpisodeWritten } from './episode-prompt';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const json = (v: unknown) => v as Prisma.InputJsonValue;
const APPROVED = new Set<Video['status']>(['approved', 'scheduled', 'published']);
const ACTIVE_RUN = new Set(['running', 'paused', 'waiting']);

const hostsOf = (e: Episode) => e.hosts as unknown as EpisodeHost[];
const segmentsOf = (e: Episode) => e.segments as unknown as EpisodeSegment[];
/** What the master JSON holds (the edit step writes it; URLs and approval are added when viewed). */
type StoredMaster = Omit<EpisodeMaster, 'mp3Url' | 'videoUrl' | 'qcStatus' | 'approval'> & { scriptVersion: number };

const Written = z.object({ title: z.string().trim().min(3).max(120), summary: z.string().trim().min(10).max(600), segments: z.array(EpisodeSegment).min(2).max(10) });

/** The script of an episode (one scene per line), as the voice step reads it. */
function episodeScript(title: string, hosts: EpisodeHost[], segments: EpisodeSegment[], language: string) {
  const scenes = episodeScenes({ hosts, segments });
  const all = scenes.map((s) => s.text);
  return { title: title.slice(0, 200), hook: all[0] ?? title, body: all.join('\n'), cta: all[all.length - 1] ?? '', scenes, estDurationMs: episodeSpeechMs(segments, language) };
}

/** Who speaks which line in which voice: the part of the episode that changes the sound (a new script version). */
const scriptKey = (hosts: EpisodeHost[], segments: EpisodeSegment[]) => sha(JSON.stringify(episodeScenes({ hosts, segments }).map((s) => [s.text, s.voice, s.speaker, s.segmentNo])));

/**
 * Default hosts for a format when the person gives none: alternating voices of the language (local first),
 * so two hosts never share a voice.
 */
function defaultHosts(format: EpisodeFormat, language: string): EpisodeHost[] {
  const voices = voicesFor(language);
  const local = voices.filter((v) => v.language !== 'multi');
  const female = [...local, ...voices].filter((v) => v.gender === 'female');
  const male = [...local, ...voices].filter((v) => v.gender === 'male');
  const lead = female[0]?.id ?? defaultVoice(language);
  const other = male[0]?.id ?? voices.find((v) => v.id !== lead)?.id ?? lead;
  switch (format) {
    case 'solo': return [{ id: 'h1', name: 'Maya', role: 'Host', voice: lead }];
    case 'interview': return [{ id: 'h1', name: 'Maya', role: 'Host', voice: lead }, { id: 'h2', name: 'Dev', role: 'Guest expert', voice: other }];
    case 'narrative': return [{ id: 'h1', name: 'Narrator', role: 'Narrator', voice: other }, { id: 'h2', name: 'Maya', role: 'Voice of the people in the story', voice: lead }];
    default: return [{ id: 'h1', name: 'Maya', role: 'Co-host', voice: lead }, { id: 'h2', name: 'Dev', role: 'Co-host', voice: other }];
  }
}

/**
 * docs/39 Audio Mode. An episode is an audio project with one video; the episode writer (one AI call, interactive
 * lane, billed like other editor actions) writes the segments, which become that video's script. Producing is a normal
 * run (voice → edit → QC → approval); the production edit step mixes, masters and renders it for audio projects.
 */
@Injectable()
export class EpisodeService implements OnModuleInit {
  @Inject(InteractiveJobs) private readonly jobs!: InteractiveJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly audit: AuditService,
    private readonly realtime: RealtimePublisher,
    private readonly runs: RunsService,
    private readonly media: MediaService,
  ) {}

  onModuleInit() {
    this.jobs.register<{ a: AuthContext; body: CreateEpisodeBody }>('episode.create', (d) => this.createNow(d.a, d.body));
  }

  // ───────────── create ─────────────

  create(a: AuthContext, body: CreateEpisodeBody): Promise<EpisodeView> {
    Policy.assert(a, 'project.create');
    Policy.assert(a, 'run.start');
    return this.jobs.run<EpisodeView>('episode.create', { a, body }, 240_000);
  }

  async createNow(a: AuthContext, body: CreateEpisodeBody): Promise<EpisodeView> {
    Policy.assert(a, 'project.create');
    Policy.assert(a, 'run.start');
    const db = this.prisma.tenant(a.workspaceId);
    const client = await db.client.findFirst({ where: { id: body.clientId } });
    if (!client) throw Errors.notFound('Client');
    if (client.archivedAt) throw Errors.conflict('This client is archived.');
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } });

    const [min, max] = EPISODE_FORMAT_LABELS[body.format].hosts;
    const hosts: EpisodeHost[] = body.hosts?.length ? body.hosts.map((h, k) => ({ id: `h${k + 1}`, ...h })) : defaultHosts(body.format, body.language);
    if (hosts.length < min || hosts.length > max) throw Errors.validation([{ path: 'hosts', message: `${EPISODE_FORMAT_LABELS[body.format].label} needs ${min === max ? min : `${min}–${max}`} host${max === 1 ? '' : 's'}.` }]);
    const usable = new Set(voicesFor(body.language).map((v) => v.id));
    for (const h of hosts) if (!usable.has(h.voice)) throw Errors.validation([{ path: 'hosts', message: `${h.name}'s voice does not speak this language.` }]);
    const music: MusicTrack | 'none' = body.music ?? EPISODE_DEFAULT_MUSIC[body.format];
    const plan = episodePlan(body.minutes);
    const input: EpisodeInput = { topic: body.topic, format: body.format, language: body.language, minutes: body.minutes, hosts, plan, seed: `${a.workspaceId}:${sha(body.topic).slice(0, 12)}` };

    // One call; an answer that fails the shape or the rules gets exactly one repair (docs/10 §6).
    let written: EpisodeWritten | null = null;
    let problems: string[] = [];
    let last: CallResult<string> | null = null;
    for (let attempt = 1; attempt <= 2 && !written; attempt++) {
      last = await this.write(a, { ...input, ...(attempt > 1 ? { problems } : {}) }, attempt);
      let parsed;
      try { parsed = Written.safeParse(JSON.parse(last.data)); } catch { parsed = { success: false as const, error: new z.ZodError([]) }; }
      if (!parsed.success) { problems = parsed.error.issues.slice(0, 10).map((i) => `${i.path.join('.')}: ${i.message}`); if (!problems.length) problems = ['The answer was not valid JSON.']; continue; }
      problems = episodeProblems({ hosts, segments: parsed.data.segments }, body.language);
      if (parsed.data.segments.length !== plan.length) problems.push(`Write exactly ${plan.length} segments (you wrote ${parsed.data.segments.length}).`);
      if (!problems.length) written = parsed.data;
    }
    if (!written) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', `The episode writer's answer was not usable (${problems.slice(0, 2).join('; ')}). Try again.`);

    const w = written;
    const episode = await db.$transaction(async (tx) => {
      const project = await tx.project.create({
        data: {
          workspaceId: a.workspaceId, clientId: client.id, title: w.title, videoMode: ws.defaultVideoMode, platforms: ['youtube'], language: body.language,
          topic: w.summary.slice(0, 300), brief: body.topic, aspectRatio: '16x9', voice: hosts[0]!.voice, targetSeconds: 180, kind: 'audio',
        },
      });
      const video = await tx.video.create({
        data: { workspaceId: a.workspaceId, projectId: project.id, clientId: client.id, seq: 1, title: w.title.slice(0, 200), targetSeconds: 180, createdBy: a.userId, music },
      });
      const s = episodeScript(w.title, hosts, w.segments, body.language);
      await tx.script.create({
        data: {
          workspaceId: a.workspaceId, projectId: project.id, videoId: video.id, version: 1, language: body.language, title: s.title, hook: s.hook, body: s.body, cta: s.cta,
          scenes: json(s.scenes), estDurationMs: s.estDurationMs, targetMs: body.minutes * 60_000, source: 'generated', bannedFound: [], promptVersion: episodePrompt.version,
          providerId: last!.providerId, createdBy: a.userId,
        },
      });
      const created = await tx.episode.create({
        data: {
          id: randomUUID(), workspaceId: a.workspaceId, clientId: client.id, projectId: project.id, videoId: video.id, title: w.title, summary: w.summary, topic: body.topic,
          format: body.format, language: body.language, minutes: body.minutes, music, hosts: json(hosts), segments: json(w.segments),
          simulated: last!.simulated, providerId: last!.providerId, promptVersion: episodePrompt.version, createdBy: a.userId,
        },
      });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'episode.create', targetType: 'project', targetId: project.id, after: { episodeId: created.id, title: w.title, format: body.format, minutes: body.minutes, hosts: hosts.length }, ip: a.ip }, plainTx(tx));
      return created;
    });
    return this.view(a, episode);
  }

  /** One episode-writer call outside any run: billed and settled like the story writer. */
  private async write(a: AuthContext, input: EpisodeInput, attempt: number): Promise<CallResult<string>> {
    const scope: CallScope = { workspaceId: a.workspaceId, runId: null, node: 'script', attempt, label: attempt > 1 ? 'Episode writer (repair)' : 'Episode writer' };
    let call: CallResult<string>;
    try {
      call = await this.gateway.call<string>(scope, 'text', {
        kind: 'text', promptId: attempt > 1 ? `${episodePrompt.id}.repair` : episodePrompt.id, promptVersion: episodePrompt.version, system: episodePrompt.system,
        user: episodePrompt.render(input), maxOutTokens: episodePrompt.maxOutTokens, simulate: () => JSON.stringify(episodePrompt.simulate(input)),
      }, AbortSignal.timeout(220_000));
    } catch (e) {
      if (e instanceof GateRequired) throw new AppError(409, 'CONFLICT', e.message, { gate: e.reason });
      if (e instanceof StepError) throw new AppError(e.errorClass === 'TransientError' ? 503 : 422, e.errorClass === 'TransientError' ? 'DEPENDENCY_UNAVAILABLE' : 'VALIDATION_FAILED', e.message);
      throw e;
    }
    const alerts: RealtimeEvent[] = [];
    await this.prisma.$transaction(async (tx) => {
      const u = await tx.aiUsage.createMany({
        data: [{ workspaceId: a.workspaceId, runId: null, providerId: call.providerId, model: call.model, units: call.units as Prisma.InputJsonValue, cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`episode:${input.seed}:${attempt}:${call.holdId ?? randomUUID()}`) }],
        skipDuplicates: true,
      });
      if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
    });
    alerts.forEach((e) => this.realtime.workspace(a.workspaceId, e));
    return call;
  }

  // ───────────── read ─────────────

  private async find(a: AuthContext, id: string): Promise<Episode> {
    const e = await this.prisma.tenant(a.workspaceId).episode.findFirst({ where: { id } });
    if (!e) throw Errors.notFound('Episode');
    return e;
  }

  async list(a: AuthContext): Promise<{ items: EpisodeSummary[] }> {
    Policy.assert(a, 'project.read');
    const db = this.prisma.tenant(a.workspaceId);
    const rows = await db.episode.findMany({ orderBy: { updatedAt: 'desc' }, take: 200 });
    const ids = rows.map((r) => r.videoId);
    const [videos, runs] = ids.length
      ? await Promise.all([
        db.video.findMany({ where: { id: { in: ids } }, select: { id: true, status: true } }),
        db.workflowRun.findMany({ where: { videoId: { in: ids } }, orderBy: { createdAt: 'desc' }, select: { videoId: true, status: true } }),
      ])
      : [[], []];
    return {
      items: rows.map((r) => {
        const v = videos.find((x) => x.id === r.videoId);
        const run = runs.find((x) => x.videoId === r.videoId) ?? null;
        const master = r.master as StoredMaster | null;
        return {
          id: r.id, projectId: r.projectId, title: r.title, summary: r.summary, format: r.format as EpisodeFormat, language: r.language, minutes: r.minutes,
          hosts: hostsOf(r).map((h) => ({ name: h.name, voice: h.voice })), state: stateOf(v?.status ?? null, run?.status ?? null), durationMs: master?.durationMs ?? null,
          updatedAt: r.updatedAt.toISOString(),
        };
      }),
    };
  }

  async get(a: AuthContext, id: string): Promise<EpisodeView> {
    Policy.assert(a, 'project.read');
    return this.view(a, await this.find(a, id));
  }

  private async view(a: AuthContext, e: Episode): Promise<EpisodeView> {
    const db = this.prisma.tenant(a.workspaceId);
    const [video, run, script] = await Promise.all([
      db.video.findFirst({ where: { id: e.videoId }, select: { status: true } }),
      db.workflowRun.findFirst({ where: { videoId: e.videoId }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true } }),
      db.script.findFirst({ where: { videoId: e.videoId, language: e.language }, orderBy: { version: 'desc' }, select: { version: true } }),
    ]);
    const hosts = hostsOf(e);
    const segments = segmentsOf(e);
    const stored = e.master as StoredMaster | null;
    let master: EpisodeMaster | null = null;
    if (stored) {
      const mv = await db.mediaVersion.findFirst({ where: { id: stored.mediaVersionId }, select: { assetId: true, qcStatus: true } });
      const ap = mv ? await db.approval.findFirst({ where: { mediaVersionId: stored.mediaVersionId, status: { not: 'void' } }, orderBy: { createdAt: 'desc' }, select: { status: true } }) : null;
      const { scriptVersion: _sv, ...rest } = stored;
      master = { ...rest, mp3Url: this.media.fileUrl(stored.mp3AssetId), videoUrl: mv ? this.media.fileUrl(mv.assetId) : null, qcStatus: mv?.qcStatus ?? null, approval: ap?.status ?? null };
    }
    return {
      id: e.id, projectId: e.projectId, videoId: e.videoId, clientId: e.clientId, title: e.title, summary: e.summary, topic: e.topic, format: e.format as EpisodeFormat,
      language: e.language, minutes: e.minutes, music: e.music as MusicTrack | 'none', hosts,
      segments: segments.map((s) => ({ ...s, estSeconds: Math.round(segmentSpeechMs(s, e.language) / 1000) })),
      estSeconds: Math.round(episodeSpeechMs(segments, e.language) / 1000), state: stateOf(video?.status ?? null, run?.status ?? null), runId: run?.id ?? null,
      runStatus: run?.status ?? null, stale: !!(stored && script && script.version > stored.scriptVersion),
      checks: episodeChecks({ hosts, segments }, { language: e.language, minutes: e.minutes, format: e.format }), master, simulated: e.simulated, version: e.version,
      createdAt: e.createdAt.toISOString(), updatedAt: e.updatedAt.toISOString(),
    };
  }

  // ───────────── edit ─────────────

  /**
   * A person's edit. Changed lines, speakers or voices become a new script version of the episode video (source
   * "edited"), so the next run speaks them; a produced episode shows as stale until it is produced again.
   */
  async update(a: AuthContext, id: string, version: number, body: UpdateEpisodeBody): Promise<EpisodeView> {
    Policy.assert(a, 'project.update');
    const e = await this.find(a, id);
    if (e.version !== version) throw Errors.precondition('Someone saved a newer version of this episode. Reload and try again.');
    const hosts = body.hosts ?? hostsOf(e);
    const segments = body.segments ?? segmentsOf(e);
    const [, max] = EPISODE_FORMAT_LABELS[e.format as EpisodeFormat].hosts;
    if (hosts.length > max) throw Errors.validation([{ path: 'hosts', message: `${EPISODE_FORMAT_LABELS[e.format as EpisodeFormat].label} has at most ${max} host${max === 1 ? '' : 's'}.` }]);
    hosts.forEach((h, k) => { if (h.id !== `h${k + 1}`) throw Errors.validation([{ path: 'hosts', message: 'Host ids must be h1, h2 … in order.' }]); });
    const problems = episodeProblems({ hosts, segments }, e.language);
    if (problems.length) throw Errors.validation(problems.map((message) => ({ path: 'segments', message })));
    const title = body.title ?? e.title;
    const soundChanged = scriptKey(hosts, segments) !== scriptKey(hostsOf(e), segmentsOf(e));

    const db = this.prisma.tenant(a.workspaceId);
    const updated = await db.$transaction(async (tx) => {
      const n = await tx.episode.updateMany({
        where: { id, version },
        data: {
          title, ...(body.summary ? { summary: body.summary } : {}), ...(body.music ? { music: body.music } : {}), hosts: json(hosts), segments: json(segments), version: { increment: 1 },
        },
      });
      if (!n.count) throw Errors.precondition('Someone saved a newer version of this episode. Reload and try again.');
      if (body.title || body.hosts) await tx.project.update({ where: { id: e.projectId }, data: { title, voice: hosts[0]!.voice } });
      if (body.music || body.title) await tx.video.update({ where: { id: e.videoId }, data: { title: title.slice(0, 200), ...(body.music ? { music: body.music } : {}) } });
      if (soundChanged || body.title) {
        const sc = episodeScript(title, hosts, segments, e.language);
        const latest = await tx.script.findFirst({ where: { videoId: e.videoId, language: e.language }, orderBy: { version: 'desc' }, select: { version: true } });
        await tx.script.create({
          data: {
            workspaceId: a.workspaceId, projectId: e.projectId, videoId: e.videoId, version: (latest?.version ?? 0) + 1, language: e.language, title: sc.title, hook: sc.hook, body: sc.body,
            cta: sc.cta, scenes: json(sc.scenes), estDurationMs: sc.estDurationMs, targetMs: e.minutes * 60_000, source: 'edited', basedOnVersion: latest?.version ?? null,
            bannedFound: [], promptVersion: e.promptVersion, createdBy: a.userId,
          },
        });
        await tx.video.update({ where: { id: e.videoId }, data: { version: { increment: 1 } } });
      }
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'episode.update', targetType: 'project', targetId: e.projectId, after: { episodeId: id, fields: Object.keys(body) }, ip: a.ip }, plainTx(tx));
      return tx.episode.findFirstOrThrow({ where: { id } });
    });
    return this.view(a, updated);
  }

  // ───────────── produce ─────────────

  /** Produces the episode: voice (every host in their voice) → mix + master + waveform video → QC → approval. */
  async produce(a: AuthContext, id: string, opts: { simulate?: unknown } = {}): Promise<{ runId: string; videoId: string }> {
    Policy.assert(a, 'run.start');
    const e = await this.find(a, id);
    const db = this.prisma.tenant(a.workspaceId);
    const video = await db.video.findFirst({ where: { id: e.videoId } });
    if (!video) throw Errors.notFound('Episode video');
    const active = await db.workflowRun.findFirst({ where: { videoId: e.videoId, status: { in: [...ACTIVE_RUN] as ('running' | 'paused' | 'waiting')[] } }, select: { id: true } });
    if (active) throw Errors.conflict('This episode is already being produced.');
    if (video.music !== e.music) await db.video.update({ where: { id: video.id }, data: { music: e.music } });
    const input = StartRunBody.parse({ templateKey: 'custom', nodes: [...EPISODE_RUN_NODES], ...(opts.simulate ? { simulate: opts.simulate } : {}) });
    // Local voices run at ~1.6× real time on a free CPU; a watchdog of 5× the speech + 5 min leaves room for a busy one.
    const speechMs = episodeSpeechMs(e.segments as unknown as EpisodeSegment[], e.language);
    return this.runs.start(a, { videoId: video.id }, input, { stepTimeoutsMs: { voice: speechMs * 5 + 300_000 } });
  }
}

function stateOf(video: Video['status'] | null, run: string | null): EpisodeState {
  if (video && APPROVED.has(video)) return 'approved';
  if (video === 'in_review' || run === 'waiting') return 'in_review';
  if (video === 'failed' || run === 'failed') return 'failed';
  if ((run && ACTIVE_RUN.has(run)) || video === 'producing') return 'producing';
  return 'draft';
}
