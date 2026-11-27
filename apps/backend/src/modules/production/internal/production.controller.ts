import { Body, Controller, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ProjectModeBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth } from '../../auth/public';
import { ProductionService } from './production.service';

/** Video Studio and final versions (docs/09 §2.5). Any workspace member. */
@Controller()
export class ProductionController {
  constructor(private readonly production: ProductionService) {}

  @Get('projects/:id/video')
  video(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.production.video(a, id);
  }

  @Put('projects/:id/video-mode')
  setMode(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.production.setMode(a, id, parse(ProjectModeBody, body).videoMode);
  }

  @Get('projects/:id/versions')
  versions(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.production.versions(a, id);
  }

  @Get('versions/:id/qc')
  qc(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.production.qc(a, id);
  }
}
