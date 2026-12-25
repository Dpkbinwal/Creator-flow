import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { AddCompetitorBody, RadarTakeBody } from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { RadarService } from './radar.service';

/** docs/38 §3.6 Trend and competitor radar: rising topics, the competitor watch, and "Make our take". */
@Controller()
export class RadarController {
  constructor(private readonly radar: RadarService) {}

  @Act('radar.read')
  @Get('clients/:id/radar')
  view(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.radar.radar(a, id);
  }

  @Act('radar.manage')
  @Post('clients/:id/competitors')
  add(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.radar.add(a, id, parse(AddCompetitorBody, body));
  }

  @Act('radar.manage')
  @Post('competitors/:id/refresh')
  @HttpCode(200)
  refresh(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.radar.refresh(a, id);
  }

  @Act('radar.manage')
  @Delete('competitors/:id')
  @HttpCode(204)
  async remove(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.radar.remove(a, id);
  }

  @Act('radar.take')
  @Post('radar/take')
  take(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.radar.take(a, parse(RadarTakeBody, body));
  }
}
