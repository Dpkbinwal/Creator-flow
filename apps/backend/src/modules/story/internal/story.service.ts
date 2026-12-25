import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type Story, type Video } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import {
  chapterSpeechMs, defaultVoice, estimateSpeechMs, StartRunBody, StepError, StoryBible, StoryChapter, storyChapterCount, StoryDraft, storyProblems,
  voicesFor, type CreateStoryBody, type NodeId, type StoryChapterState, type StoryChapterView, type StoryGenre, type StoryStyle, type StorySummary,
  type StoryView, type UpdateStoryBody, storyDescription, YT_MIN_CHAPTER_MS, YT_MIN_CHAPTERS, type StoryFullCut, type StoryFullCutCheck,
  chapterMusic, formatSize, STORY_KIND_MODE, storyRefPrompt, type StoryCharacterRef, type StoryEstimate, type StoryEstimateBody, type StoryEstimateLine,
  type StoryRewrite, type StoryRewriteBody,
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
import { ApprovalService } from '../../approval/public';
import { MediaService } from '../../media/public';
import { RunsService } from '../../orchestration/public';
import { RenderService } from '../../render/public';
import { rewritePrompt, storyPrompt, type RewriteInput, type StoryInput } from './story-prompt';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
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
/** docs/37 phase D: which look a reference picture was drawn from. */
const lookSha = (look: string) => sha(look.trim());
const REF_PALETTE = { bg: '#14141a', fg: '#f5f3ee', accent: '#7c6cf0' };
const NODE_WORDS: Record<string, string> = { story: 'Storyboard', voice: 'Voice', image: 'Pictures', video: 'Hero clips and motion scenes', edit: 'Edit', qc: 'Quality check' };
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

/** docs/37 phase C: what `stories.full_cut` holds. */
interface SavedCut {
  videoId: string; versionId: string; chapterVersionIds: string[]; chapters: StoryFullCut['chapters']; description: string;
  qc: StoryFullCut['qc']; lufs: number | null; mode: 'copy' | 'encode'; joinedAt: string;
}

/**
 * docs/37 phase C full-story QC: the length is the chapters' total, YouTube will show the chapters (3+, each 10 s+),
 * the loudness is near the -14 LUFS streaming target, and the frame is horizontal. Warnings don't block publishing.
 */
export function fullCutQc(x: { durationMs: number; sumMs: number; marks: { startMs: number }[]; lufs: number | null; width: number; height: number }): StoryFullCut['qc'] {
  const lengths = x.marks.map((m, i) => (x.marks[i + 1]?.startMs ?? x.durationMs) - m.startMs);
  const short = lengths.filter((l) => l < YT_MIN_CHAPTER_MS).length;
  const checks: StoryFullCutCheck[] = [
    { key: 'length', label: 'Length', ok: Math.abs(x.durationMs - x.sumMs) <= 1000, detail: `${Math.round(x.durationMs / 1000)} s; the chapters add up to ${Math.round(x.sumMs / 1000)} s.` },
    {
      key: 'chapters', label: 'YouTube chapters', ok: x.marks.length >= YT_MIN_CHAPTERS && !short,
      detail: x.marks.length < YT_MIN_CHAPTERS ? `YouTube shows chapters only with ${YT_MIN_CHAPTERS} or more; this story has ${x.marks.length}.`
        : short ? `${short} chapter${short === 1 ? ' is' : 's are'} under 10 s, so YouTube will not show chapters.` : `${x.marks.length} chapters, each 10 s or longer.`,
    },
    { key: 'loudness', label: 'Loudness', ok: x.lufs !== null && x.lufs >= -16 && x.lufs <= -12, detail: x.lufs === null ? 'Could not be measured.' : `${x.lufs.toFixed(1)} LUFS (streaming target -14).` },
    { key: 'format', label: 'Format', ok: x.width > x.height, detail: `${x.width}×${x.height}${x.width > x.height ? '' : ': not a horizontal video'}.` },
  ];
  return { status: checks.every((c) => c.ok) ? 'pass' : 'warn', checks };
}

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
    private readonly approvals: ApprovalService,
    private readonly media: MediaService,
    private readonly render: RenderService,
  ) {}

  onModuleInit() {
    this.jobs.register<{ a: AuthContext; body: CreateStoryBody }>('story.create', (d) => this.createNow(d.a, d.body));
    this.jobs.register<{ a: AuthContext; id: string }>('story.join', (d) => this.joinNow(d.a, d.id));
    this.jobs.register<{ a: AuthContext; id: string; characterId: string; redraw: boolean }>('story.ref', (d) => this.drawRefNow(d.a, d.id, d.characterId, d.redraw));
    this.jobs.register<{ a: AuthContext; id: string; body: StoryRewriteBody }>('story.rewrite', (d) => this.rewriteNow(d.a, d.id, d.body));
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
          topic: d.logline, brief: body.idea, aspectRatio: '16x9', voice: narratorVoice, targetSeconds: 90, kind: 'story',
        },
      });
      for (const [k, ch] of d.chapters.entries()) {
        const s = chapterScript(ch, d.chapters[k + 1], body.language, d.bible);
        const video = await tx.video.create({
          data: {
            workspaceId: a.workspaceId, projectId: project.id, clientId: client.id, seq: ch.chapterNo, title: `${ch.chapterNo}. ${ch.title}`.slice(0, 200),
            targetSeconds: Math.min(180, Math.max(15, Math.round(s.estDurationMs / 1000))), storyChapterNo: ch.chapterNo, createdBy: a.userId,
            music: chapterMusic(ch, body.genre), // docs/37 phase D: the chapter's beat picks its bed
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
      throw this.callError(e);
    }
    await this.bill(a, call, `story:${input.seed}:${attempt}`);
    return call;
  }

  /** A gateway failure outside a run, as an HTTP error (a gate becomes 409 with its reason). */
  private callError(e: unknown): unknown {
    if (e instanceof GateRequired) return new AppError(409, 'CONFLICT', e.message, { gate: e.reason });
    if (e instanceof StepError) return new AppError(e.errorClass === 'TransientError' ? 503 : 422, e.errorClass === 'TransientError' ? 'DEPENDENCY_UNAVAILABLE' : 'VALIDATION_FAILED', e.message);
    return e;
  }

  /** Records and settles one AI call made outside any run (story writer, rewrite, reference picture). */
  private async bill(a: AuthContext, call: CallResult<unknown>, key: string) {
    const alerts: RealtimeEvent[] = [];
    await this.prisma.$transaction(async (tx) => {
      const u = await tx.aiUsage.createMany({
        data: [{ workspaceId: a.workspaceId, runId: null, providerId: call.providerId, model: call.model, units: call.units as Prisma.InputJsonValue, cost: call.costUsd, latencyMs: call.latencyMs, idempotencyKey: sha(`${key}:${call.holdId ?? randomUUID()}`) }],
        skipDuplicates: true,
      });
      if (call.holdId) await this.budget.settle(tx, (e) => alerts.push(e), call.holdId, call.costUsd, u.count > 0);
    });
    alerts.forEach((e) => this.realtime.workspace(a.workspaceId, e));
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
    const vids = rows.length ? await db.video.findMany({ where: { projectId: { in: rows.map((r) => r.projectId) }, storyChapterNo: { gt: 0 } }, select: { projectId: true, status: true } }) : [];
    return {
      items: rows.map((r) => {
        const mine = vids.filter((v) => v.projectId === r.projectId);
        return {
          id: r.id, projectId: r.projectId, title: r.title, logline: r.logline, genre: r.genre as StoryGenre, style: r.style as StoryStyle, language: r.language, minutes: r.minutes,
          chapters: chaptersOf(r).length, approvedChapters: mine.filter((v) => APPROVED.has(v.status)).length,
          producingChapters: mine.filter((v) => v.status === 'producing' || v.status === 'in_review').length, joined: r.fullCut !== null, updatedAt: r.updatedAt.toISOString(),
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
    const videos = await db.video.findMany({ where: { projectId: s.projectId, storyChapterNo: { gt: 0 } } });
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
      ...(await this.cutView(a, s, chapters)),
      refs: await this.refsOf(a, s),
    };
  }

  /** docs/37 phase D: each character's newest reference picture, and whether it was drawn from their current look. */
  private async refsOf(a: AuthContext, s: StoryRow): Promise<StoryCharacterRef[]> {
    const rows = await this.prisma.tenant(a.workspaceId).storyCharacterRef.findMany({ where: { storyId: s.id }, orderBy: { createdAt: 'desc' } });
    return bibleOf(s).characters.flatMap((c) => {
      const mine = rows.filter((r) => r.characterId === c.id);
      const row = mine.find((r) => r.lookSha === lookSha(c.look)) ?? mine[0];
      return row ? [{ characterId: c.id, url: this.media.fileUrl(row.assetId), current: row.lookSha === lookSha(c.look), createdAt: row.createdAt.toISOString() }] : [];
    });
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
        // docs/37 phase D: a changed music choice (or beat) goes to the chapter video; it applies at the next edit render.
        if (chapterMusic(ch, s.genre) !== chapterMusic(before, s.genre) || (ch.music ?? null) !== (before.music ?? null)) {
          await tx.video.updateMany({ where: { projectId: s.projectId, storyChapterNo: ch.chapterNo }, data: { music: chapterMusic(ch, s.genre) } });
        }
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
    if (!video || chapterNo < 1) throw Errors.notFound('Chapter');
    if (APPROVED.has(video.status)) throw Errors.conflict('This chapter is already approved.');
    // docs/37 phase D: the chapter's own music choice always applies; an automatic one only when the video has none
    // (so a track picked on the video page is kept). Stories written before phase D get their bed here.
    const ch = chaptersOf(s).find((c) => c.chapterNo === chapterNo);
    if (ch && (ch.music || !video.music) && video.music !== chapterMusic(ch, s.genre)) {
      await this.prisma.tenant(a.workspaceId).video.update({ where: { id: video.id }, data: { music: chapterMusic(ch, s.genre) } });
    }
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

  // ───────────── phase D: references, estimate, rewrite ─────────────

  /** Draws (or redraws) a character's reference picture from their saved look, ahead of producing. */
  drawRef(a: AuthContext, id: string, characterId: string, redraw: boolean): Promise<StoryView> {
    Policy.assert(a, 'project.update');
    return this.jobs.run<StoryView>('story.ref', { a, id, characterId, redraw }, 150_000);
  }

  async drawRefNow(a: AuthContext, id: string, characterId: string, redraw: boolean): Promise<StoryView> {
    Policy.assert(a, 'project.update');
    const s = await this.find(a, id);
    const ch = bibleOf(s).characters.find((c) => c.id === characterId);
    if (!ch) throw Errors.notFound('Character');
    const db = this.prisma.tenant(a.workspaceId);
    const look = lookSha(ch.look);
    const where = { storyId: s.id, characterId, lookSha: look };
    const have = await db.storyCharacterRef.findFirst({ where });
    if (have && !redraw) return this.view(a, s);
    const take = redraw ? randomUUID() : null;
    const { width, height } = formatSize('16x9', 1080, 1920);
    let call: CallResult<Buffer>;
    try {
      call = await this.gateway.call<Buffer>({ workspaceId: a.workspaceId, projectId: s.projectId, runId: null, node: 'image', attempt: 1, label: `Character reference: ${ch.name}` }, 'image', {
        kind: 'image', prompt: storyRefPrompt(ch, s.style), caption: '', palette: REF_PALETTE, sceneNo: 0, seed: `${s.id}:${ch.id}:${look}${take ? `:${take}` : ''}`, width, height,
      }, AbortSignal.timeout(140_000));
    } catch (e) {
      throw this.callError(e);
    }
    await this.bill(a, call, `story-ref:${s.id}:${ch.id}:${look}:${take ?? 1}`);
    const asset = await this.media.put({
      workspaceId: a.workspaceId, projectId: s.projectId, videoId: null, runId: null, kind: 'image', body: call.data, mime: call.data[0] === 0xff && call.data[1] === 0xd8 ? 'image/jpeg' : 'image/png',
      providerId: call.providerId, idempotencyKey: `story-ref:${s.id}:${ch.id}:${look}${take ? `:${take}` : ''}`,
    });
    await db.$transaction(async (tx) => {
      if (redraw) await tx.storyCharacterRef.deleteMany({ where });
      await tx.storyCharacterRef.createMany({ data: [{ id: randomUUID(), workspaceId: a.workspaceId, ...where, assetId: asset.id }], skipDuplicates: true });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'story.reference', targetType: 'project', targetId: s.projectId, after: { storyId: s.id, characterId, redraw }, ip: a.ip }, plainTx(tx));
    });
    return this.view(a, await this.find(a, id));
  }

  /**
   * docs/37 phase D: what producing would cost with the workspace's current routes and prices. Each chapter is priced
   * on its own lines (unsaved edits when sent): every line is one scene in its kind's mode (hero = AI clip), the voice
   * and edit by length. Missing character references are added once. Approved chapters are not in `remainingUsd`.
   */
  async estimate(a: AuthContext, id: string, body: StoryEstimateBody): Promise<StoryEstimate> {
    Policy.assert(a, 'project.read');
    const s = await this.find(a, id);
    const saved = chaptersOf(s);
    const db = this.prisma.tenant(a.workspaceId);
    const vids = await db.video.findMany({ where: { projectId: s.projectId, storyChapterNo: { gt: 0 } }, select: { storyChapterNo: true, status: true } });
    const warnings = new Set<string>();
    let simulated = false;
    const chapters = [];
    for (const ch of saved) {
      const lines = body.chapters?.find((c) => c.chapterNo === ch.chapterNo)?.lines ?? ch.lines;
      const scenes = lines.map((l) => ({ durationMs: Math.max(1000, estimateSpeechMs(l.text || '…', s.language)), videoModeOverride: STORY_KIND_MODE[l.kind], assetId: null }));
      const seconds = scenes.reduce((t, x) => t + x.durationMs, 0) / 1000;
      const e = await this.gateway.estimate(a.workspaceId, STORY_CHAPTER_NODES, s.projectId, undefined, { targetSeconds: seconds, scenes });
      simulated ||= e.simulated;
      for (const l of e.lines) if (!l.providerId) warnings.add(`${NODE_WORDS[l.node] ?? l.node}: ${l.reason ?? 'no provider can run this step'}. Those scenes would wait for a person.`);
      const v = vids.find((x) => x.storyChapterNo === ch.chapterNo);
      chapters.push({
        chapterNo: ch.chapterNo, seconds: Math.round(seconds), scenes: scenes.length, hero: lines.filter((l) => l.kind === 'hero').length, motion: lines.filter((l) => l.kind === 'motion').length,
        costUsd: round4(e.lines.reduce((t, l) => t + l.costUsd, 0)), lines: e.lines as StoryEstimateLine[], toProduce: !v || !APPROVED.has(v.status),
      });
    }
    // Character references: one picture per character in the picture somewhere, per look, unless already drawn.
    const bible = bibleOf(s);
    const castIds = new Set(saved.flatMap((c) => c.lines.flatMap((l) => l.cast)));
    const refs = await db.storyCharacterRef.findMany({ where: { storyId: s.id }, select: { characterId: true, lookSha: true } });
    const missing = bible.characters.filter((c) => castIds.has(c.id) && !refs.some((r) => r.characterId === c.id && r.lookSha === lookSha(c.look))).length;
    const one = missing ? await this.gateway.estimate(a.workspaceId, ['image'], s.projectId, 'cheap', { targetSeconds: 5, scenes: [{ durationMs: 5000, videoModeOverride: 'cheap', assetId: null }] }) : null;
    const refCost = round4((one?.lines.reduce((t, l) => t + l.costUsd, 0) ?? 0) * missing);
    const sum = (xs: { costUsd: number }[]) => xs.reduce((t, x) => t + x.costUsd, 0);
    return {
      chapters, references: { missing, costUsd: refCost },
      remainingUsd: round4(sum(chapters.filter((c) => c.toProduce)) + refCost), totalUsd: round4(sum(chapters) + refCost),
      simulated,
      note: 'Estimated with the workspace\'s current AI routes and prices; actual cost depends on retries and edits.',
      warnings: [...warnings].slice(0, 6),
    };
  }

  /** Rewrites one line with the story writer (interactive lane). The answer is returned, not saved. */
  rewrite(a: AuthContext, id: string, body: StoryRewriteBody): Promise<StoryRewrite> {
    Policy.assert(a, 'project.update');
    return this.jobs.run<StoryRewrite>('story.rewrite', { a, id, body }, 90_000);
  }

  async rewriteNow(a: AuthContext, id: string, body: StoryRewriteBody): Promise<StoryRewrite> {
    Policy.assert(a, 'project.update');
    const s = await this.find(a, id);
    const ch = chaptersOf(s).find((c) => c.chapterNo === body.chapterNo);
    const line = ch?.lines[body.line];
    if (!ch || (!line && !body.text)) throw Errors.notFound('Line');
    const who = line && line.speaker !== 'narrator' ? bibleOf(s).characters.find((c) => c.id === line.speaker) : undefined;
    const input: RewriteInput = {
      title: s.title, logline: s.logline, chapterTitle: ch.title, language: s.language, speaker: who ? `${who.name} (${who.role})` : 'Narrator',
      text: body.text ?? line!.text, prev: ch.lines[body.line - 1]?.text ?? null, next: ch.lines[body.line + 1]?.text ?? null, instruction: body.instruction || null,
      seed: `${s.id}:${body.chapterNo}:${body.line}`,
    };
    const Answer = z.object({ text: z.string().trim().min(1).max(600), caption: z.string().trim().min(1).max(120) });
    let call: CallResult<string>;
    try {
      call = await this.gateway.call<string>({ workspaceId: a.workspaceId, projectId: s.projectId, runId: null, node: 'script', attempt: 1, label: 'Story line rewrite' }, 'text', {
        kind: 'text', promptId: rewritePrompt.id, promptVersion: rewritePrompt.version, system: rewritePrompt.system, user: rewritePrompt.render(input),
        maxOutTokens: rewritePrompt.maxOutTokens, simulate: () => JSON.stringify(rewritePrompt.simulate(input)),
      }, AbortSignal.timeout(80_000));
    } catch (e) {
      throw this.callError(e);
    }
    await this.bill(a, call, `story-rewrite:${input.seed}:${sha(input.text + (input.instruction ?? ''))}`);
    let parsed;
    try { parsed = Answer.safeParse(JSON.parse(call.data.slice(call.data.indexOf('{'), call.data.lastIndexOf('}') + 1))); } catch { parsed = null; }
    if (!parsed?.success) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', 'The rewrite could not be read. Try again.');
    return { text: parsed.data.text, caption: parsed.data.caption.slice(0, 60), simulated: call.simulated };
  }

  // ───────────── join (phase C) ─────────────

  /**
   * Each chapter's newest render and whether its live approval is approved (and still bound to that file). A chapter
   * is joinable only then; the blockers say, per chapter, what is missing.
   */
  private async approvedRenders(a: AuthContext, s: StoryRow) {
    const db = this.prisma.tenant(a.workspaceId);
    const chapters = chaptersOf(s);
    const videos = await db.video.findMany({ where: { projectId: s.projectId, storyChapterNo: { gt: 0 } } });
    const versions = videos.length ? await db.mediaVersion.findMany({ where: { videoId: { in: videos.map((v) => v.id) }, master: true }, orderBy: { version: 'desc' } }) : [];
    const newest = new Map<string, (typeof versions)[number]>();
    for (const v of versions) if (!newest.has(v.videoId)) newest.set(v.videoId, v);
    const live = newest.size ? await db.approval.findMany({ where: { mediaVersionId: { in: [...newest.values()].map((v) => v.id) }, status: { not: 'void' } } }) : [];
    const blockers: string[] = [];
    const parts = chapters.map((ch) => {
      const video = videos.find((v) => v.storyChapterNo === ch.chapterNo);
      const mv = video ? newest.get(video.id) : undefined;
      const ap = mv ? live.find((x) => x.mediaVersionId === mv.id) : undefined;
      const ok = !!mv && ap?.status === 'approved' && ap.sha256 === mv.sha256;
      if (!ok) blockers.push(`Chapter ${ch.chapterNo} (${ch.title}): ${!mv ? 'not produced yet' : ap?.status === 'changes_requested' ? 'changes requested' : 'waiting for approval'}`);
      return { chapter: ch, version: mv ?? null, ok };
    });
    return { parts, blockers };
  }

  private async cutView(a: AuthContext, s: StoryRow, chapters: StoryChapterView[]): Promise<Pick<StoryView, 'fullCut' | 'join'>> {
    const { parts, blockers } = await this.approvedRenders(a, s);
    const join = { ready: !blockers.length, approved: parts.filter((x) => x.ok).length, total: chapters.length, blockers };
    const saved = s.fullCut as unknown as SavedCut | null;
    if (!saved) return { fullCut: null, join };
    const mv = await this.prisma.tenant(a.workspaceId).mediaVersion.findFirst({ where: { id: saved.versionId } });
    if (!mv) return { fullCut: null, join };
    const ap = await this.approvals.liveFor(mv.id);
    const current = parts.map((x) => x.version?.id ?? '').join(',');
    return {
      join,
      fullCut: {
        videoId: saved.videoId, versionId: mv.id, version: mv.version, durationMs: mv.durationMs, url: this.media.fileUrl(mv.assetId), thumbUrl: mv.thumbAssetId ? this.media.fileUrl(mv.thumbAssetId) : null,
        approval: ap && ap.status !== 'void' ? (ap.status as 'pending' | 'approved' | 'changes_requested') : null,
        chapters: saved.chapters, description: saved.description, qc: saved.qc, lufs: saved.lufs, mode: saved.mode,
        outdated: current !== saved.chapterVersionIds.join(','), joinedAt: saved.joinedAt,
      },
    };
  }

  /** Joins the approved chapters into the full story (a long FFmpeg job, on the interactive lane). */
  join(a: AuthContext, id: string) { return this.jobs.run<StoryView>('story.join', { a, id }, 600_000); }

  /**
   * docs/37 phase C. Every chapter's newest render must be approved. The chapters are joined in order (stream copy when
   * they share a format), the sound gets one loudness pass, and chapter marks go into the file and into a YouTube
   * description. The result is a new version of the project's "full story" video (made on the first join), with its
   * own pending approval: publishing needs it approved, like any video. Joining the same approved renders again
   * returns the cut already made.
   */
  async joinNow(a: AuthContext, id: string): Promise<StoryView> {
    Policy.assert(a, 'project.update');
    const s = await this.find(a, id);
    const { parts, blockers } = await this.approvedRenders(a, s);
    if (blockers.length) throw Errors.conflict(`Approve every chapter before joining. ${blockers.join('; ')}.`, { blockers });
    const versions = parts.map((x) => x.version!);
    const sourceKey = `story-join:${s.id}:${sha(versions.map((v) => v.id).join(','))}`;
    const saved = s.fullCut as unknown as SavedCut | null;
    if (saved && (await this.prisma.mediaVersion.findUnique({ where: { sourceKey } }))) return this.view(a, s);

    const titles = parts.map((x) => `${x.chapter.chapterNo}. ${x.chapter.title}`);
    const signal = AbortSignal.timeout(570_000);
    const db = this.prisma.tenant(a.workspaceId);
    // The full story video: made on the first join, then a new version each time.
    let full = await db.video.findFirst({ where: { projectId: s.projectId, storyChapterNo: 0 } });
    if (!full) {
      const seq = ((await db.video.aggregate({ where: { projectId: s.projectId }, _max: { seq: true } }))._max.seq ?? 0) + 1;
      full = await db.video.create({ data: { workspaceId: a.workspaceId, projectId: s.projectId, clientId: s.clientId, seq, title: `${s.title}: the full story`.slice(0, 200), storyChapterNo: 0, status: 'in_review', createdBy: a.userId } });
    }
    const meta = { workspaceId: a.workspaceId, projectId: s.projectId, videoId: full.id, runId: null };
    const made = await this.render.withWorkDir(async (dir) => {
      const files = versions.map((_, i) => `${dir}/chapter-${String(i + 1).padStart(2, '0')}.mp4`);
      for (const [i, v] of versions.entries()) await this.media.downloadToFile(v.assetId, files[i]!);
      const out = `${dir}/full.mp4`;
      const joined = await this.render.joinFiles(files, out, { titles }, signal);
      const analysis = await this.render.analyzePath(out, signal);
      const probe = await this.render.probePath(out);
      const asset = await this.media.putFile({ ...meta, kind: 'render', file: out, mime: 'video/mp4', durationMs: joined.durationMs, providerId: 'ffmpeg-concat', idempotencyKey: `${sourceKey}:render` });
      const jpg = await this.render.thumbnailPath(out, { atMs: Math.min(1500, joined.durationMs / 3), maxWidth: 360 });
      const thumb = await this.media.put({ ...meta, kind: 'thumbnail', body: jpg, mime: 'image/jpeg', idempotencyKey: `${sourceKey}:thumb` });
      return { joined, analysis, probe, asset, thumb };
    });
    const { joined, analysis, probe, asset, thumb } = made;
    const marks = parts.map((x, i) => ({ chapterNo: x.chapter.chapterNo, title: x.chapter.title, startMs: joined.startsMs[i]! }));
    const qc = fullCutQc({ durationMs: joined.durationMs, sumMs: versions.reduce((t, v) => t + v.durationMs, 0), marks, lufs: analysis.lufs, width: probe.width, height: probe.height });
    const cut: SavedCut = {
      videoId: full.id, versionId: randomUUID(), chapterVersionIds: versions.map((v) => v.id), chapters: marks, description: storyDescription(s.logline, marks),
      qc, lufs: analysis.lufs === null ? null : Math.round(analysis.lufs * 10) / 10, mode: joined.mode, joinedAt: new Date().toISOString(),
    };
    const videoId = full.id;
    const updated = await db.$transaction(async (tx) => {
      const n = ((await tx.mediaVersion.aggregate({ where: { videoId, master: true }, _max: { version: true } }))._max.version ?? 0) + 1;
      await this.approvals.voidForNewVersion(plainTx(tx), videoId, cut.versionId);
      const mv = await tx.mediaVersion.create({
        data: { id: cut.versionId, workspaceId: a.workspaceId, projectId: s.projectId, videoId, runId: null, version: n, format: '16x9', master: true, assetId: asset.id, thumbAssetId: thumb.id, sha256: asset.sha256, durationMs: joined.durationMs, width: probe.width, height: probe.height, fps: Math.round(probe.fps), sizeBytes: probe.sizeBytes, qcStatus: qc.status, sourceKey },
      });
      await this.approvals.ensureLive(plainTx(tx), mv, a.userId);
      await tx.video.update({ where: { id: videoId }, data: { status: 'in_review', targetSeconds: Math.round(joined.durationMs / 1000), version: { increment: 1 } } });
      await tx.story.update({ where: { id: s.id }, data: { fullCut: json(cut) } });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'story.join', targetType: 'project', targetId: s.projectId, after: { storyId: s.id, videoId, version: n, chapters: marks.length, durationMs: joined.durationMs, qc: qc.status, mode: joined.mode }, ip: a.ip }, plainTx(tx));
      return tx.story.findFirstOrThrow({ where: { id: s.id } });
    });
    this.realtime.workspace(a.workspaceId, { type: 'approval.updated', payload: { versionId: cut.versionId, status: 'pending', at: new Date().toISOString() } } as RealtimeEvent);
    return this.view(a, updated);
  }

}

