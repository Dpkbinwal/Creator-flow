import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { PlaybookPatch } from '@cf/shared';
import { parse } from '../../../platform/http';
import { ApiKeyAllowed, AuthContext, CurrentAuth } from '../../auth/public';
import { LearningService } from './learning.service';

/** A client's playbook (docs/29 §9.3): what has worked for its videos. Any workspace member reads and edits it. */
@Controller('clients/:id/playbook')
export class LearningController {
  constructor(private readonly learning: LearningService) {}

  @ApiKeyAllowed('read')
  @Get()
  get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.learning.view(a, id);
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.learning.refresh(a, id);
  }

  @Patch()
  patch(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.learning.patch(a, id, parse(PlaybookPatch, body));
  }
}
