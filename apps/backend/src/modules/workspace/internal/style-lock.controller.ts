import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { StyleLockBody, type StyleLockView } from '@cf/shared';
import { parse } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth } from '../../auth/public';
import { StyleLockService } from './style-lock.service';

/** docs/34 Phase 5: a project's style lock, taken from a finished pilot video. HTTP only: rules live in StyleLockService. */
@Controller('projects/:id/style-lock')
export class StyleLockController {
  constructor(private readonly locks: StyleLockService) {}

  @Act('project.read')
  @Get()
  async get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<{ lock: StyleLockView | null }> {
    return { lock: await this.locks.get(a, id) };
  }

  @Act('project.update')
  @Post()
  @HttpCode(200)
  async lock(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<{ lock: StyleLockView }> {
    return { lock: await this.locks.lock(a, id, parse(StyleLockBody, body).videoId) };
  }

  @Act('project.update')
  @Delete()
  @HttpCode(204)
  async unlock(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.locks.unlock(a, id);
  }
}
