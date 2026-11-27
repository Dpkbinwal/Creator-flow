import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { GoLiveBody, LaunchItemBody, UatFeedbackBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth, Roles } from '../../auth/public';
import { LaunchService } from './launch.service';

/** Go-live readiness (admins) and UAT feedback per video (any workspace member). */
@Controller()
export class LaunchController {
  constructor(private readonly launch: LaunchService) {}

  @Get('launch')
  @Roles('admin')
  view(@CurrentAuth() a: AuthContext) {
    return this.launch.view(a);
  }

  @Put('launch/items/:key')
  @Roles('admin')
  sign(@CurrentAuth() a: AuthContext, @Param('key') key: string, @Body() body: unknown) {
    return this.launch.sign(a, key, parse(LaunchItemBody, body));
  }

  @Post('launch/decision')
  @Roles('admin')
  @HttpCode(200)
  decide(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.launch.decide(a, parse(GoLiveBody, body));
  }

  @Delete('launch/decision')
  @Roles('admin')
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
