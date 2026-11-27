import { Body, Controller, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ProjectModeBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth } from '../../auth/public';
import { ProductionService } from './production.service';

/**
 * Video Studio and final versions (docs/09 §2.5). Any workspace member.
 * `projects/:id/...` = the project's newest video; `videos/:videoId/...` = that video (docs/23).
 */
@Controller()
export class ProductionController {
  constructor(private readonly production: ProductionService) {}

  @Get('projects/:id/video')
  video(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.production.video(a, { projectId: id }); }
  @Get('videos/:videoId/studio')
  videoStudio(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string) { return this.production.video(a, { videoId }); }

  /** Project route = the project default mode; video route = that video's own mode. */
  @Put('projects/:id/video-mode')
  setMode(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.production.setMode(a, { projectId: id }, parse(ProjectModeBody, body).videoMode);
  }
  @Put('videos/:videoId/video-mode')
  videoSetMode(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string, @Body() body: unknown) {
    return this.production.setMode(a, { videoId }, parse(ProjectModeBody, body).videoMode);
  }

  @Get('projects/:id/versions')
  versions(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) { return this.production.versions(a, { projectId: id }); }
  @Get('videos/:videoId/versions')
  videoVersions(@CurrentAuth() a: AuthContext, @Param('videoId', ParseUUIDPipe) videoId: string) { return this.production.versions(a, { videoId }); }

  @Get('versions/:id/qc')
  qc(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.production.qc(a, id);
  }
}
