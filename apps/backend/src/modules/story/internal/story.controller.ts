import { Body, Controller, Get, Headers, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CreateStoryBody, StartRunBody, UpdateStoryBody } from '@cf/shared';
import { z } from 'zod';
import { parse, requireIfMatch, setEtag } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth, RequireVerifiedEmail } from '../../auth/public';
import { StoryService } from './story.service';

/** Test rehearsals only (fake media, injected faults); dropped by the run service when AI is live (docs/35 G8). */
const RunStoryBody = z.object({ simulate: StartRunBody.innerType().shape.simulate }).strict();

/** docs/37 Story Mode: long 16:9 stories made chapter by chapter. */
@Controller('stories')
export class StoryController {
  constructor(private readonly stories: StoryService) {}

  @Act('project.read')
  @Get()
  list(@CurrentAuth() a: AuthContext) {
    return this.stories.list(a);
  }

  @Act('project.create')
  @Post()
  @RequireVerifiedEmail()
  async create(@CurrentAuth() a: AuthContext, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const v = await this.stories.create(a, parse(CreateStoryBody, body));
    setEtag(res, v.version);
    return v;
  }

  @Act('project.read')
  @Get(':id')
  async get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const v = await this.stories.get(a, id);
    setEtag(res, v.version);
    return v;
  }

  @Act('project.update')
  @Patch(':id')
  async update(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const v = await this.stories.update(a, id, requireIfMatch(ifMatch), parse(UpdateStoryBody, body));
    setEtag(res, v.version);
    return v;
  }

  @Act('run.start')
  @Post(':id/chapters/:no/runs')
  @RequireVerifiedEmail()
  runChapter(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('no', ParseIntPipe) no: number, @Body() body: unknown) {
    return this.stories.runChapter(a, id, no, parse(RunStoryBody, body ?? {}));
  }

  @Act('run.start')
  @Post(':id/runs')
  @HttpCode(200)
  @RequireVerifiedEmail()
  runAll(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.stories.runAll(a, id, parse(RunStoryBody, body ?? {}));
  }
}
