import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiKeysService } from './api-keys.service';
import { CurrentAuth, Roles, type AuthContext } from './context';

/**
 * Settings → Developers (docs/29 §6.1). Admins manage the workspace's API keys. These routes are closed to API keys
 * themselves (no @ApiKeyAllowed), so a leaked key cannot mint more keys.
 */
@Controller('api-keys')
@Roles('admin')
export class ApiKeysController {
  constructor(private readonly keys: ApiKeysService) {}

  @Get()
  list(@CurrentAuth() a: AuthContext) {
    return this.keys.list(a);
  }

  @Post()
  create(@CurrentAuth() a: AuthContext, @Body() body: { name?: unknown; scopes?: unknown; expiresInDays?: unknown }) {
    return this.keys.create(a, body ?? {});
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.keys.revoke(a, id);
  }
}
