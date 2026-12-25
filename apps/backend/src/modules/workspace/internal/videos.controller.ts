import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CreateVideoBody, OwnVoiceBody, UpdateVideoBody, VideosQuery, WorkspaceVideosQuery, type VideoAttentionView, type VideoBrief, type VideoDetail, type VideosView } from '@cf/shared';
import { parse, requireIfMatch, setEtag } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { VideosService } from './videos.service';

/**
 * Videos inside a project (docs/23 §5, ADR-013). A project holds many videos; each one runs the pipeline on its own.
 * Per-video content routes live with their modules (videos/:videoId/scripts, /storyboard, /voice, /studio, /runs …).
 * HTTP only: the rules live in VideosService (docs/29 §5.2).
 */
@Controller()
export class VideosController {
  constructor(private readonly videos: VideosService) {}

  /** Planned videos of the workspace with a slot in [from, to): the Content Calendar shows them next to posts. */
  @Act('video.read')
  @Get('videos')
  planned(@CurrentAuth() a: AuthContext, @Query() q: unknown): Promise<{ items: VideoBrief[] }> {
    return this.videos.planned(a, parse(WorkspaceVideosQuery, q));
  }

  /** Dashboard "Needs you": late videos without an answer, videos due within 6 hours and not approved, paused schedules. */
  @Get('videos/attention')
  attention(@CurrentAuth() a: AuthContext): Promise<VideoAttentionView> {
    return this.videos.attention(a);
  }

  @Act('video.read')
  @Get('projects/:id/videos')
  list(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() q: unknown): Promise<VideosView> {
    return this.videos.list(a, id, parse(VideosQuery, q).status);
  }

  @Post('projects/:id/videos')
  async create(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<VideoDetail> {
    const v = await this.videos.create(a, id, parse(CreateVideoBody, body));
    res.status(201);
    setEtag(res, v.version);
    return v;
  }

  @Act('video.read')
  @Get('videos/:videoId')
  async get(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Res({ passthrough: true }) res: Response): Promise<VideoDetail> {
    const v = await this.videos.get(a, videoId);
    setEtag(res, v.version);
    return v;
  }

  @Patch('videos/:videoId')
  async update(
    @CurrentAuth() a: AuthContext,
    @Param('videoId', ParseUUIDPipe) videoId: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VideoDetail> {
    const input = parse(UpdateVideoBody, body);
    const v = await this.videos.update(a, videoId, requireIfMatch(ifMatch), input);
    setEtag(res, v.version);
    return v;
  }

  /** docs/34 Phase 5: use the creator's own recording (an uploaded audio asset) instead of the synthetic voice. */
  @Put('videos/:videoId/own-voice')
  async ownVoice(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<VideoDetail> {
    const v = await this.videos.setOwnVoice(a, videoId, parse(OwnVoiceBody, body).assetId);
    setEtag(res, v.version);
    return v;
  }

  /** Cancel a video that has not gone out. Stop its run and cancel its scheduled posts first. */
  @Post('videos/:videoId/cancel')
  @HttpCode(200)
  cancel(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string): Promise<VideoDetail> {
    return this.videos.cancel(a, videoId);
  }
}
