import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { BatchCommentBody, BatchDecisionBody, BatchLateBody, CreateBatchLinkBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth, Public } from '../../auth/public';
import { BatchReviewService } from './batch.service';

/** Team side of the project review link (docs/23 P5): create (shown once, optionally e-mailed), list, revoke. */
@Controller()
export class BatchLinksController {
  constructor(private readonly batch: BatchReviewService) {}

  @Get('projects/:id/review-links')
  list(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.batch.list(a, id);
  }

  @Post('projects/:id/review-links')
  create(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.batch.create(a, id, a.workspaceId, parse(CreateBatchLinkBody, body ?? {}));
  }

  @Delete('project-review-links/:id')
  revoke(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.batch.revoke(a, id);
  }
}

/**
 * Client side of the project review link (docs/23 P5). No session, no CSRF: `Authorization: Review <token>` names one
 * project; every approval or video id in a request must belong to that project.
 */
@Public()
@Controller('review/batch')
export class BatchReviewController {
  constructor(private readonly batch: BatchReviewService) {}

  @Get()
  portal(@Headers('authorization') auth: string | undefined, @Req() req: Request) {
    return this.batch.portal(auth, req.ip ?? null);
  }

  @Post('approvals/:approvalId/decision')
  @HttpCode(200)
  decide(@Headers('authorization') auth: string | undefined, @Param('approvalId', ParseUUIDPipe) approvalId: string, @Body() body: unknown, @Req() req: Request) {
    return this.batch.decide(auth, approvalId, parse(BatchDecisionBody, body), req.ip ?? null);
  }

  /** docs/35 G13: a time-pinned comment on one video of the project. */
  @Post('approvals/:approvalId/comments')
  @HttpCode(201)
  comment(@Headers('authorization') auth: string | undefined, @Param('approvalId', ParseUUIDPipe) approvalId: string, @Body() body: unknown, @Req() req: Request) {
    return this.batch.comment(auth, approvalId, parse(BatchCommentBody, body), req.ip ?? null);
  }

  @Post('videos/:videoId/late-decision')
  @HttpCode(200)
  late(@Headers('authorization') auth: string | undefined, @Param('videoId', ParseUUIDPipe) videoId: string, @Body() body: unknown, @Req() req: Request) {
    return this.batch.late(auth, videoId, parse(BatchLateBody, body), req.ip ?? null);
  }
}
