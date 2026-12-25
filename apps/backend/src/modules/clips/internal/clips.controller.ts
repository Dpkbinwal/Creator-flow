import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ClipSelectionBody, ClipSourcesQuery, CreateClipSourceBody, MakeClipsBody, type ClipSourceDetail, type ClipSourceSummary } from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { ClipsService } from './clips.service';

/**
 * docs/38 §3.2 Clip finder. HTTP only: the rules live in ClipsService; transcription, ranking and cutting run as
 * render-lane jobs, so these routes answer at once and the page polls the source until it is ready.
 */
@Controller('clips')
export class ClipsController {
  constructor(private readonly clips: ClipsService) {}

  /** A long video from an uploaded file (assetId) or a direct MP4 link (url). YouTube and other video sites: 422 SOURCE_UNSUPPORTED. */
  @Act('clips.find')
  @Post('sources')
  @HttpCode(201)
  create(@CurrentAuth() a: AuthContext, @Body() body: unknown): Promise<ClipSourceDetail> {
    return this.clips.create(a, parse(CreateClipSourceBody, body));
  }

  @Act('clips.read')
  @Get('sources')
  list(@CurrentAuth() a: AuthContext, @Query() q: unknown): Promise<{ items: ClipSourceSummary[] }> {
    return this.clips.list(a, parse(ClipSourcesQuery, q).limit);
  }

  @Act('clips.read')
  @Get('sources/:id')
  get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<ClipSourceDetail> {
    return this.clips.get(a, id);
  }

  /** Runs a failed (or interrupted) source again. */
  @Act('clips.find')
  @Post('sources/:id/retry')
  @HttpCode(202)
  retry(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<ClipSourceDetail> {
    return this.clips.retry(a, id);
  }

  /** The ticked moments (every other moment is unticked). */
  @Act('clips.manage')
  @Put('sources/:id/selection')
  select(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ClipSourceDetail> {
    return this.clips.select(a, id, parse(ClipSelectionBody, body).candidateIds);
  }

  /** Cut the moments into 9:16 shorts, each a new video in the project (queued; the moments show their progress). */
  @Act('clips.make')
  @Post('sources/:id/make')
  @HttpCode(202)
  make(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<ClipSourceDetail> {
    const b = parse(MakeClipsBody, body);
    return this.clips.makeShorts(a, id, { candidateIds: [...new Set(b.candidateIds)], projectId: b.projectId, reframe: b.reframe, captionStyle: b.captionStyle });
  }

  @Act('clips.manage')
  @Delete('sources/:id')
  @HttpCode(204)
  async remove(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.clips.remove(a, id);
  }
}
