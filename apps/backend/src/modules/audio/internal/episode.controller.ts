import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CreateEpisodeBody, StartRunBody, UpdateEpisodeBody } from '@cf/shared';
import { z } from 'zod';
import { parse, requireIfMatch, setEtag } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth, RequireVerifiedEmail } from '../../auth/public';
import { EpisodeService } from './episode.service';

/** Test rehearsals only (fake media, injected faults); dropped by the run service when AI is live (docs/35 G8). */
const ProduceBody = z.object({ simulate: StartRunBody.innerType().shape.simulate }).strict();

/** docs/39 Audio Mode: podcast-style episodes. */
@Controller('episodes')
export class EpisodeController {
  constructor(private readonly episodes: EpisodeService) {}

  @Act('project.read')
  @Get()
  list(@CurrentAuth() a: AuthContext) {
    return this.episodes.list(a);
  }

  @Act('project.create')
  @Post()
  @RequireVerifiedEmail()
  async create(@CurrentAuth() a: AuthContext, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const v = await this.episodes.create(a, parse(CreateEpisodeBody, body));
    setEtag(res, v.version);
    return v;
  }

  @Act('project.read')
  @Get(':id')
  async get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const v = await this.episodes.get(a, id);
    setEtag(res, v.version);
    return v;
  }

  @Act('project.update')
  @Patch(':id')
  async update(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Headers('if-match') ifMatch: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const v = await this.episodes.update(a, id, requireIfMatch(ifMatch), parse(UpdateEpisodeBody, body));
    setEtag(res, v.version);
    return v;
  }

  @Act('run.start')
  @Post(':id/runs')
  @HttpCode(201)
  @RequireVerifiedEmail()
  produce(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.episodes.produce(a, id, parse(ProduceBody, body ?? {}));
  }
}
