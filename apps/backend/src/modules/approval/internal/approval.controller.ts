import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApprovalQuery, ReviewCommentBody, ReviewDecisionBody, SendForReviewBody, TeamCommentBody, TeamDecisionBody } from '@cf/shared';
import { PrismaService } from '../../../platform/platform.module';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth, Public } from '../../auth/public';
import { ApprovalService } from './approval.service';

/** Team side of client review (docs/09 §2.6). Any workspace member (editors send for review). */
@Controller()
export class ApprovalController {
  constructor(private readonly approvals: ApprovalService, private readonly prisma: PrismaService) {}

  /** docs/23, ADR-013: a team member approves this version (or asks for changes) without the client portal. */
  @Post('approvals/:id/decision')
  @HttpCode(200)
  async decide(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const me = await this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } });
    return this.approvals.teamDecide({ workspaceId: a.workspaceId, userId: a.userId, name: me?.name ?? 'A teammate', via: 'team', ip: a.ip }, id, parse(TeamDecisionBody, body));
  }

  @Get('approvals')
  list(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.approvals.list(a, parse(ApprovalQuery, q));
  }

  @Get('approvals/:id')
  get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.approvals.get(a, id);
  }

  @Post('versions/:id/approvals')
  send(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.approvals.send(a, id, parse(SendForReviewBody, body ?? {}));
  }

  @Delete('review-links/:id')
  revoke(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.approvals.revoke(a, id);
  }

  @Post('approvals/:id/comments')
  comment(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.approvals.teamComment(a, id, parse(TeamCommentBody, body));
  }

  @Post('approvals/:id/comments/:cid/resolve')
  @HttpCode(200)
  resolve(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('cid', ParseUUIDPipe) cid: string) {
    return this.approvals.resolveComment(a, id, cid);
  }
}

/**
 * The client review portal API (FR-APR-02..04). No session and no CSRF: the only credential is the review token in
 * `Authorization: Review <token>`, scoped to one approval of one media version (docs/11 §3.2).
 */
@Public()
@Controller('review')
export class ReviewController {
  constructor(private readonly approvals: ApprovalService) {}

  @Get()
  portal(@Headers('authorization') auth: string | undefined, @Req() req: Request) {
    return this.approvals.portal(auth, req.ip ?? null);
  }

  /** TC-APR-04: a token reads only its own version; any other version number is 404. */
  @Get('versions/:version')
  version(@Headers('authorization') auth: string | undefined, @Param('version', ParseIntPipe) version: number, @Req() req: Request) {
    return this.approvals.portalVersion(auth, version, req.ip ?? null);
  }

  @Post('comments')
  comment(@Headers('authorization') auth: string | undefined, @Body() body: unknown, @Req() req: Request) {
    return this.approvals.clientComment(auth, parse(ReviewCommentBody, body), req.ip ?? null);
  }

  @Post('decision')
  @HttpCode(200)
  decide(@Headers('authorization') auth: string | undefined, @Body() body: unknown, @Req() req: Request) {
    return this.approvals.decide(auth, parse(ReviewDecisionBody, body), req.ip ?? null);
  }
}
