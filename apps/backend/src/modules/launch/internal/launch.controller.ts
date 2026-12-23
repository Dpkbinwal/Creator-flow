import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { GoLiveBody, LaunchItemBody, UatFeedbackBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { AllowNoWorkspace, AuthContext, CurrentAuth } from '../../auth/public';
import { LaunchService } from './launch.service';

/** Go-live readiness (platform staff, installation-wide: docs/35 G28; checked in the service) and UAT feedback per video (any workspace member). */
@Controller()
export class LaunchController {
  constructor(private readonly launch: LaunchService) {}

  @Get('launch')
  @AllowNoWorkspace()
  view(@CurrentAuth() a: AuthContext) {
    return this.launch.view(a);
  }

  @Put('launch/items/:key')
  @AllowNoWorkspace()
  sign(@CurrentAuth() a: AuthContext, @Param('key') key: string, @Body() body: unknown) {
    return this.launch.sign(a, key, parse(LaunchItemBody, body));
  }

  @Post('launch/decision')
  @AllowNoWorkspace()
  @HttpCode(200)
  decide(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.launch.decide(a, parse(GoLiveBody, body));
  }

  @Delete('launch/decision')
  @AllowNoWorkspace()
  withdraw(@CurrentAuth() a: AuthContext) {
    return this.launch.withdraw(a);
  }

  @Get('projects/:id/uat-feedback')
  feedback(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.launch.feedback(a, id);
  }

  @Put('projects/:id/uat-feedback')
  saveFeedback(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.launch.saveFeedback(a, id, parse(UatFeedbackBody, body));
  }
}
