import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CreateDubsBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { DubService } from './dub.service';

/** docs/38 §3.4 Dub studio: one approved video → a derived video per language (translated, re-voiced, re-captioned, rendered). */
@Controller()
export class DubController {
  constructor(private readonly dubs: DubService) {}

  /** The source (its approved render, or why it cannot be dubbed) and its dubs, one per language. */
  @Act('dub.read')
  @Get('videos/:id/dubs')
  forVideo(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.dubs.forVideo(a, id);
  }

  /** Queues one dub per language; each comes back `queued` and moves on by itself (translating → starting → producing). */
  @Act('dub.make')
  @Post('videos/:id/dubs')
  @HttpCode(202)
  create(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.dubs.create(a, id, parse(CreateDubsBody, body));
  }

  /** Every dub of the workspace, newest first (the /dub overview). */
  @Act('dub.read')
  @Get('dubs')
  list(@CurrentAuth() a: AuthContext) {
    return this.dubs.list(a);
  }

  /** One dub with its fit report (each spoken line: source, translation, back-translation, flag). */
  @Act('dub.read')
  @Get('dubs/:id')
  get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.dubs.get(a, id);
  }

  @Act('dub.make')
  @Post('dubs/:id/retry')
  @HttpCode(202)
  retry(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.dubs.retry(a, id);
  }
}
