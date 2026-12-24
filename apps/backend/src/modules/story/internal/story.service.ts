import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type Story, type Video } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import {
  chapterSpeechMs, defaultVoice, estimateSpeechMs, StartRunBody, StepError, StoryBible, StoryChapter, storyChapterCount, StoryDraft, storyProblems,
  voicesFor, type CreateStoryBody, type NodeId, type StoryChapterState, type StoryChapterView, type StoryGenre, type StoryStyle, type StorySummary,
  type StoryView, type UpdateStoryBody,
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
import { RunsService } from '../../orchestration/public';
import { storyPrompt, type StoryInput } from './story-prompt';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const json = (v: unknown) => v as Prisma.InputJsonValue;

/**
 * Steps a chapter run takes. The chapter's lines are its script (written when the story is created or edited), so
 * niche, research and script are off; publish and analytics wait for the joined story (docs/37 phase C).
 */
export const STORY_CHAPTER_NODES: NodeId[] = ['start', 'story', 'voice', 'image', 'video', 'edit', 'qc', 'approval'];

const APPROVED = new Set<Video['status']>(['approved', 'scheduled', 'published']);
const ACTIVE_RUN = new Set(['running', 'paused', 'waiting']);

type StoryRow = Story;
const bibleOf = (s: StoryRow) => s.bible as unknown as StoryBible;
const chaptersOf = (s: StoryRow) => s.chapters as unknown as StoryChapter[];

/** docs/37 phase B: each character's own voice (characters without one are read by the narrator). */
const castVoices = (bible: StoryBible) => new Map(bible.characters.filter((c) => c.voice).map((c) => [c.id, c.voice!] as const));

/**
 * A chapter's lines as the script the storyboard and voice steps read (one script scene per line). A character line
 * carries its character's voice (phase B), so the voice step speaks it in that voice; narrator lines use the video's voice.
 */
function chapterScript(ch: StoryChapter, next: StoryChapter | undefined, language: string, bible: StoryBible) {
  const cast = castVoices(bible);
  const scenes = ch.lines.map((l, k) => {
    const voice = l.speaker === 'narrator' ? undefined : cast.get(l.speaker);
    return { sceneNo: k + 1, text: l.text, caption: l.caption, speaker: l.speaker, ...(voice ? { voice } : {}) };
  });
  const narration = scenes.map((s) => s.text).join(' ');
  return {
    title: ch.title,
    hook: ch.lines[0].text.slice(0, 300),
    body: narration.slice(0, 4000),
    cta: next ? `Next: ${next.title}`.slice(0, 200) : 'The end.',
    scenes,
    estDurationMs: estimateSpeechMs(narration, language),
  };
}

/**
 * What a chapter's voice-over depends on: its lines and the voice that speaks each one. Two versions with different
 * keys need a new script version (a changed character or narrator voice makes the chapter's track stale too).
 */
const scriptKey = (ch: StoryChapter, bible: StoryBible, narrator: string) => {
  const cast = castVoices(bible);
  return JSON.stringify(ch.lines.map((l) => [l.speaker, l.text, l.caption, l.speaker === 'narrator' ? narrator : cast.get(l.speaker) ?? narrator]));
};

/**
 * docs/37 Story Mode. A story is a 16:9 project whose videos are its chapters. The story writer (one AI call, on the
 * interactive lane, billed like other editor actions) writes the bible and the chapter lines; each chapter's lines
 * become that chapter video's script, so a chapter run starts at the storyboard and ends at the client's approval.
 */
@Injectable()
export class StoryService implements OnModuleInit {
  @Inject(InteractiveJobs) private readonly jobs!: InteractiveJobs;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: AiGateway,
    private readonly budget: AiBudget,
    private readonly audit: AuditService,
    private readonly realtime: RealtimePublisher,
    private readonly runs: RunsService,
  ) {}

  onModuleInit() {
    this.jobs.register<{ a: AuthContext; body: CreateStoryBody }>('story.create', (d) => this.createNow(d.a, d.body));
  }

  // ───────────── create ─────────────

  create(a: AuthContext, body: CreateStoryBody): Promise<StoryView> {
    Policy.assert(a, 'project.create');
    Policy.assert(a, 'run.start');
    return this.jobs.run<StoryView>('story.create', { a, body }, 240_000);
  }

  async createNow(a: AuthContext, body: CreateStoryBody): Promise<StoryView> {
    Policy.assert(a, 'project.create');
    Policy.assert(a, 'run.start');
    const db = this.prisma.tenant(a.workspaceId);
    const client = await db.client.findFirst({ where: { id: body.clientId } });
    if (!client) throw Errors.notFound('Client');
    if (client.archivedAt) throw Errors.conflict('This client is archived.');
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } });
    const narratorVoice = body.narratorVoice && voicesFor(body.language).some((v) => v.id === body.narratorVoice) ? body.narratorVoice : defaultVoice(body.language);
    const input: StoryInput = {
      idea: body.idea, genre: body.genre, style: body.style, language: body.language, minutes: body.minutes, narratorVoice,
      voices: voicesFor(body.language).map((v) => ({ id: v.id, label: v.label, gender: v.gender })), seed: `${a.workspaceId}:${sha(body.idea).slice(0, 12)}`,
    };

    // One call; an answer that fails the shape or the bible rules gets exactly one repair (docs/10 §6).
    let draft: StoryDraft | null = null;
    let problems: string[] = [];
    let last: CallResult<string> | null = null;
    for (let attempt = 1; attempt <= 2 && !draft; attempt++) {
      last = await this.write(a, { ...input, ...(attempt > 1 ? { problems } : {}) }, attempt);
      let parsed;
      try { parsed = StoryDraft.safeParse(JSON.parse(last.data)); } catch { parsed = { success: false as const, error: new z.ZodError([]) }; }
      if (!parsed.success) { problems = parsed.error.issues.slice(0, 10).map((i) => `${i.path.join('.')}: ${i.message}`); if (!problems.length) problems = ['The answer was not valid JSON.']; continue; }
      const wanted = storyChapterCount(body.minutes);
      problems = storyProblems(parsed.data, body.language);
      if (parsed.data.chapters.length !== wanted) problems.push(`Write exactly ${wanted} chapters (you wrote ${parsed.data.chapters.length}).`);
      if (!problems.length) draft = parsed.data;
    }
    if (!draft) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', `The story writer's answer was not usable (${problems.slice(0, 2).join('; ')}). Try again.`);
    // Voices the language cannot speak fall back to the narrator.
    const usable = new Set(voicesFor(body.language).map((v) => v.id));
    draft.bible.characters = draft.bible.characters.map((c) => ({ ...c, voice: c.voice && usable.has(c.voice) ? c.voice : null }));

    const d = draft;
    const story = await db.$transaction(async (tx) => {
      const project = await tx.project.create({
        data: {
          workspaceId: a.workspaceId, clientId: client.id, title: d.title, videoMode: ws.defaultVideoMode, platforms: ['youtube'], language: body.language,
          topic: d.logline, brief: body.idea, aspectRatio: '16x9', voice: narratorVoice, targetSeconds: 90,
        },
      });
      for (const [k, ch] of d.chapters.entries()) {
        const s = chapterScript(ch, d.chapters[k + 1], body.language, d.bible);
        const video = await tx.video.create({
          data: {
            workspaceId: a.workspaceId, projectId: project.id, clientId: client.id, seq: ch.chapterNo, title: `${ch.chapterNo}. ${ch.title}`.slice(0, 200),
            targetSeconds: Math.min(180, Math.max(15, Math.round(s.estDurationMs / 1000))), storyChapterNo: ch.chapterNo, createdBy: a.userId,
          },
        });
        await tx.script.create({
          data: {
            workspaceId: a.workspaceId, projectId: project.id, videoId: video.id, version: 1, language: body.language, title: s.title, hook: s.hook, body: s.body, cta: s.cta,
            scenes: json(s.scenes), estDurationMs: s.estDurationMs, targetMs: s.estDurationMs, source: 'generated', bannedFound: [], promptVersion: storyPrompt.version,
            providerId: last!.providerId, createdBy: a.userId,
          },
        });
      }
      const created = await tx.story.create({
        data: {
          id: randomUUID(), workspaceId: a.workspaceId, clientId: client.id, projectId: project.id, title: d.title, logline: d.logline, idea: body.idea, genre: body.genre,
          style: body.style, language: body.language, minutes: body.minutes, narratorVoice, bible: json(d.bible), chapters: json(d.chapters),
          simulated: last!.simulated, providerId: last!.providerId, promptVersion: storyPrompt.version, createdBy: a.userId,
        },
      });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'story.create', targetType: 'project', targetId: project.id, after: { storyId: created.id, title: d.title, chapters: d.chapters.length, minutes: body.minutes, genre: body.genre }, ip: a.ip }, plainTx(tx));
      return created;
    });
    return this.view(a, story);
  }

  /** One story-writer call outside any run: billed and settled like the playbook summary (docs/29 §9.3). */
  private async write(a: AuthContext, input: StoryInput, attempt: number): Promise<CallResult<string>> {
    const scope: CallScope = { workspaceId: a.workspaceId, runId: null, node: 'script', attempt, label: attempt > 1 ? 'Story writer (repair)' : 'Story writer' };
    let call: CallResult<string>;
    try {
      call = await this.gateway.call<string>(scope, 'text', {
        kind: 'text', promptId: attempt > 1 ? `${storyPrompt.id}.repair` : storyPrompt.id, promptVersion: storyPrompt.version, system: storyPrompt.system,
        user: storyPrompt.render(input), maxOutTokens: storyPrompt.maxOutTokens, simulate: () => JSON.stringify(storyPrompt.simulate(input)),
      }, AbortSignal.timeout(220_000));
    } catch (e) {
      if (e instanceof GateRequired) throw new AppError(409, 'CONFLICT', e.message, { gate: e.reason });
      if (e instanceof StepError) throw new AppError(e.errorClass === 'TransientError' ? 503 : 422, e.errorClass === 'TransientError' ? 'DEPENDENCY_UNAVAILABLE' : 'VALIDATION_FAILED', e.message);
      throw e;
    }
    const alerts: RealtimeEvent[] = [];
    await this.prisma.$transaction(async (tx) => {
      const u = await tx.aiUsage.createMany({
        data: [{ workspaceId: a.workspaceId, runId: null, providerId: call.providerId, model: call.model, units: call.units as Prisma.InputJsonValue, cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`story:${input.seed}:${attempt}:${call.holdId ?? randomUUID()}`) }],
        skipDuplicates: true,
      });
      if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
    });
    alerts.forEach((e) => this.realtime.workspace(a.workspaceId, e));
    return call;
  }

  // ───────────── read ─────────────

  private async find(a: AuthContext, id: string): Promise<StoryRow> {
    const s = await this.prisma.tenant(a.workspaceId).story.findFirst({ where: { id } });
    if (!s) throw Errors.notFound('Story');
    return s;
  }

  async list(a: AuthContext): Promise<{ items: StorySummary[] }> {
    Policy.assert(a, 'project.read');
    const db = this.prisma.tenant(a.workspaceId);
    const rows = await db.story.findMany({ orderBy: { updatedAt: 'desc' }, take: 200 });
    const vids = rows.length ? await db.video.findMany({ where: { projectId: { in: rows.map((r) => r.projectId) }, storyChapterNo: { not: null } }, select: { projectId: true, status: true } }) : [];
    return {
      items: rows.map((r) => {
        const mine = vids.filter((v) => v.projectId === r.projectId);
        return {
          id: r.id, projectId: r.projectId, title: r.title, logline: r.logline, genre: r.genre as StoryGenre, style: r.style as StoryStyle, language: r.language, minutes: r.minutes,
          chapters: chaptersOf(r).length, approvedChapters: mine.filter((v) => APPROVED.has(v.status)).length,
          producingChapters: mine.filter((v) => v.status === 'producing' || v.status === 'in_review').length, updatedAt: r.updatedAt.toISOString(),
        };
      }),
    };
  }

  async get(a: AuthContext, id: string): Promise<StoryView> {
    Policy.assert(a, 'project.read');
    return this.view(a, await this.find(a, id));
  }

  private async view(a: AuthContext, s: StoryRow): Promise<StoryView> {
    const db = this.prisma.tenant(a.workspaceId);
    const videos = await db.video.findMany({ where: { projectId: s.projectId, storyChapterNo: { not: null } } });
    const ids = videos.map((v) => v.id);
    const [runs, scripts, boards] = ids.length
      ? await Promise.all([
        db.workflowRun.findMany({ where: { videoId: { in: ids } }, orderBy: { createdAt: 'desc' }, select: { id: true, videoId: true, status: true } }),
        db.script.findMany({ where: { videoId: { in: ids }, language: s.language }, orderBy: { version: 'desc' }, select: { id: true, videoId: true } }),
        db.storyboard.findMany({ where: { videoId: { in: ids } }, orderBy: { version: 'desc' }, select: { videoId: true, scriptId: true } }),
      ])
      : [[], [], []];
    const firstBy = <T extends { videoId: string }>(xs: T[], vid: string) => xs.find((x) => x.videoId === vid) ?? null;
    const chapters: StoryChapterView[] = chaptersOf(s).map((ch) => {
      const v = videos.find((x) => x.storyChapterNo === ch.chapterNo) ?? null;
      const run = v ? firstBy(runs, v.id) : null;
      const script = v ? firstBy(scripts, v.id) : null;
      const board = v ? firstBy(boards, v.id) : null;
      const state: StoryChapterState = !v ? 'draft'
        : APPROVED.has(v.status) ? 'approved'
          : v.status === 'in_review' || run?.status === 'waiting' ? 'in_review'
            : v.status === 'failed' || run?.status === 'failed' ? 'failed'
              : run && ACTIVE_RUN.has(run.status) ? 'producing'
                : v.status === 'producing' ? 'producing' : 'draft';
      return {
        ...ch, videoId: v?.id ?? null, estSeconds: Math.round(chapterSpeechMs(ch, s.language) / 1000), state, runId: run?.id ?? null, runStatus: run?.status ?? null,
        stale: !!(board && script && board.scriptId !== script.id),
      };
    });
    return {
      id: s.id, projectId: s.projectId, clientId: s.clientId, title: s.title, logline: s.logline, idea: s.idea, genre: s.genre as StoryGenre, style: s.style as StoryStyle,
      language: s.language, minutes: s.minutes, narratorVoice: s.narratorVoice, bible: bibleOf(s), chapters,
      estSeconds: chapters.reduce((t, c) => t + c.estSeconds, 0), approvedChapters: chapters.filter((c) => c.state === 'approved').length,
      simulated: s.simulated, version: s.version, createdAt: s.createdAt.toISOString(), updatedAt: s.updatedAt.toISOString(),
    };
  }

  // ───────────── edit ─────────────

  /**
   * A person's edit. Changed chapter lines become a new script version of that chapter's video (source "edited"), so
   * the next run of the chapter uses them; a chapter already storyboarded shows as stale until it runs again.
   */
  async update(a: AuthContext, id: string, version: number, body: UpdateStoryBody): Promise<StoryView> {
    Policy.assert(a, 'project.update');
    const s = await this.find(a, id);
    if (s.version !== version) throw Errors.precondition('Someone saved a newer version of this story. Reload and try again.');
    const bible = body.bible ?? bibleOf(s);
    const old = chaptersOf(s);
    const chapters = body.chapters ?? old;
    if (chapters.length !== old.length) throw Errors.validation([{ path: 'chapters', message: `This story has ${old.length} chapters; edit them, don't add or remove any.` }]);
    const problems = storyProblems({ bible, chapters }, s.language);
    if (problems.length) throw Errors.validation(problems.map((message) => ({ path: 'chapters', message })));
    if (body.narratorVoice && !voicesFor(s.language).some((v) => v.id === body.narratorVoice)) throw Errors.validation([{ path: 'narratorVoice', message: 'That voice does not speak this story\'s language.' }]);
    const usable = new Set(voicesFor(s.language).map((v) => v.id));
    for (const c of bible.characters) if (c.voice && !usable.has(c.voice)) throw Errors.validation([{ path: 'bible.characters', message: `${c.name}'s voice does not speak this story's language.` }]);

    const db = this.prisma.tenant(a.workspaceId);
    const updated = await db.$transaction(async (tx) => {
      const n = await tx.story.updateMany({
        where: { id, version },
        data: {
          ...(body.title ? { title: body.title } : {}), ...(body.logline ? { logline: body.logline } : {}), ...(body.narratorVoice ? { narratorVoice: body.narratorVoice } : {}),
          bible: json(bible), chapters: json(chapters), version: { increment: 1 },
        },
      });
      if (!n.count) throw Errors.precondition('Someone saved a newer version of this story. Reload and try again.');
      if (body.narratorVoice) await tx.project.update({ where: { id: s.projectId }, data: { voice: body.narratorVoice } });
      if (body.title) await tx.project.update({ where: { id: s.projectId }, data: { title: body.title } });
      for (const [k, ch] of chapters.entries()) {
        const before = old[k];
        const linesChanged = scriptKey(ch, bible, body.narratorVoice ?? s.narratorVoice) !== scriptKey(before, bibleOf(s), s.narratorVoice);
        const nextChanged = (chapters[k + 1]?.title ?? null) !== (old[k + 1]?.title ?? null);
        if (!linesChanged && ch.title === before.title && !nextChanged) continue;
        const video = await tx.video.findFirst({ where: { projectId: s.projectId, storyChapterNo: ch.chapterNo } });
        if (!video) continue;
        const sc = chapterScript(ch, chapters[k + 1], s.language, bible);
        await tx.video.update({ where: { id: video.id }, data: { title: `${ch.chapterNo}. ${ch.title}`.slice(0, 200), targetSeconds: Math.min(180, Math.max(15, Math.round(sc.estDurationMs / 1000))), version: { increment: 1 } } });
        const latest = await tx.script.findFirst({ where: { videoId: video.id, language: s.language }, orderBy: { version: 'desc' }, select: { version: true } });
        await tx.script.create({
          data: {
            workspaceId: a.workspaceId, projectId: s.projectId, videoId: video.id, version: (latest?.version ?? 0) + 1, language: s.language, title: sc.title, hook: sc.hook, body: sc.body,
            cta: sc.cta, scenes: json(sc.scenes), estDurationMs: sc.estDurationMs, targetMs: sc.estDurationMs, source: 'edited', basedOnVersion: latest?.version ?? null,
            bannedFound: [], promptVersion: s.promptVersion, createdBy: a.userId,
          },
        });
      }
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'story.update', targetType: 'project', targetId: s.projectId, after: { storyId: id, fields: Object.keys(body) }, ip: a.ip }, plainTx(tx));
      return tx.story.findFirstOrThrow({ where: { id } });
    });
    return this.view(a, updated);
  }

  // ───────────── produce ─────────────

  /** Starts the run of one chapter: storyboard → voice → pictures → clips → edit → QC → the client's approval. */
  async runChapter(a: AuthContext, id: string, chapterNo: number, opts: { simulate?: unknown } = {}): Promise<{ runId: string; videoId: string }> {
    Policy.assert(a, 'run.start');
    const s = await this.find(a, id);
    const video = await this.prisma.tenant(a.workspaceId).video.findFirst({ where: { projectId: s.projectId, storyChapterNo: chapterNo } });
    if (!video) throw Errors.notFound('Chapter');
    if (APPROVED.has(video.status)) throw Errors.conflict('This chapter is already approved.');
    const input = StartRunBody.parse({ templateKey: 'custom', nodes: STORY_CHAPTER_NODES, ...(opts.simulate ? { simulate: opts.simulate } : {}) });
    return this.runs.start(a, { videoId: video.id }, input);
  }

  /** Starts every chapter that is not approved and has no active run. Chapters that cannot start say why. */
  async runAll(a: AuthContext, id: string, opts: { simulate?: unknown } = {}) {
    Policy.assert(a, 'run.start');
    const view = await this.view(a, await this.find(a, id));
    const started: { chapterNo: number; runId: string }[] = [];
    const skipped: { chapterNo: number; reason: string }[] = [];
    for (const ch of view.chapters) {
      if (ch.state === 'approved') { skipped.push({ chapterNo: ch.chapterNo, reason: 'already approved' }); continue; }
      if (ch.runStatus && ACTIVE_RUN.has(ch.runStatus)) { skipped.push({ chapterNo: ch.chapterNo, reason: 'already running' }); continue; }
      try {
        const r = await this.runChapter(a, id, ch.chapterNo, opts);
        started.push({ chapterNo: ch.chapterNo, runId: r.runId });
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        skipped.push({ chapterNo: ch.chapterNo, reason: e.message });
        if (e.status === 402) break; // plan limit: the rest would fail the same way
      }
    }
    return { started, skipped };
  }
}

