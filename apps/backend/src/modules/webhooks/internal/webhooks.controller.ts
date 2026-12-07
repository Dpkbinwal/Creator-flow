import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { CurrentAuth, Roles, type AuthContext } from '../../auth/public';
import { WebhooksService } from './webhooks.service';

/**
 * Settings → Developers → Webhooks (docs/29 §6.4). Admin only, and closed to API keys (no @ApiKeyAllowed): a leaked
 * key must not be able to point the workspace's events at a new address.
 */
@Controller('webhooks')
@Roles('admin')
export class WebhooksController {
  constructor(private readonly hooks: WebhooksService) {}

  @Get()
  list(@CurrentAuth() a: AuthContext) {
    return this.hooks.list(a);
  }

  @Post()
  create(@CurrentAuth() a: AuthContext, @Body() body: { url?: unknown; events?: unknown }) {
    return this.hooks.create(a, body ?? {});
  }

  @Patch(':id')
  update(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: { enabled?: unknown; events?: unknown }) {
    return this.hooks.update(a, id, body ?? {});
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.hooks.remove(a, id);
  }

  @Post(':id/test')
  test(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.hooks.test(a, id);
  }

  @Get(':id/deliveries')
  deliveries(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.hooks.deliveries(a, id);
  }
}
