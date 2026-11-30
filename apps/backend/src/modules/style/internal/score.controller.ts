// docs/27 phase E: a video's style-match score (advisory; never blocks publishing).
import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { StepError, type StyleScoreView } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { AuthContext, CurrentAuth } from '../../auth/public';
import { StyleScoreService } from './score.service';

export interface VideoStyleScore {
  /** The latest render's score (null = no render made while a Style Pack was active). */
  score: StyleScoreView | null;
  /** The project has an approved Style Pack now. */
  lookActive: boolean;
}

@Controller('videos/:id/style-score')
export class StyleScoreController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scores: StyleScoreService,
    private readonly audit: AuditService,
  ) {}

  private async video(a: AuthContext, id: string) {
    const v = await this.prisma.video.findFirst({ where: { id, workspaceId: a.workspaceId }, select: { id: true, projectId: true } });
    if (!v) throw Errors.notFound('Video');
    return v;
  }

  @Get()
  async get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<VideoStyleScore> {
    const v = await this.video(a, id);
    const s = await this.prisma.styleScore.findFirst({ where: { videoId: v.id }, orderBy: { createdAt: 'desc' } });
    const lookActive = !!(await this.prisma.stylePack.findFirst({ where: { projectId: v.projectId, status: 'active' }, select: { id: true } }));
    return { score: s ? this.scores.view(s) : null, lookActive };
  }

  /** Scores the latest render again. */
  @Post()
  @HttpCode(202)
  async rescore(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<StyleScoreView> {
    const v = await this.video(a, id);
    const s = await this.prisma.styleScore.findFirst({ where: { videoId: v.id }, orderBy: { createdAt: 'desc' } });
    if (!s) throw Errors.conflict('This video has no render made with a Style Pack yet.');
    let next;
    try {
      next = await this.scores.rescore(s);
    } catch (e) {
      if (e instanceof StepError) throw Errors.conflict(e.message);
      throw e;
    }
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'style_score.rescore', targetType: 'video', targetId: v.id, after: { styleScoreId: s.id }, ip: a.ip });
    return this.scores.view(next);
  }
}
