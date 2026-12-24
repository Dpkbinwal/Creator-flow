import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { CAPABILITIES, PutBudgetsBody, PutClaudeCodeBody, PutProviderOverrideBody, PutRoutesBody, SetKeyBody, SimFaultBody, UsageQuery } from '@cf/shared';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth, Roles } from '../../auth/public';
import { AiSettingsService } from './ai-settings.service';

/**
 * AI gateway, budgets and usage (docs/09 §2.8). Keys are write-only: no response ever contains one.
 * HTTP only: the rules live in AiSettingsService (docs/29 §5.2).
 */
@Controller()
export class AiController {
  constructor(private readonly ai: AiSettingsService) {}

  // ───────────────────────── providers & keys ─────────────────────────

  @Get('ai/providers')
  providers(@CurrentAuth() a: AuthContext) {
    return this.ai.providers(a);
  }

  @Put('ai/providers/:id/key')
  @Roles('admin')
  setKey(@CurrentAuth() a: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    const { key } = parse(SetKeyBody, body);
    return this.ai.setKey(a, id, key);
  }

  @Delete('ai/providers/:id/key')
  @Roles('admin')
  @HttpCode(204)
  async removeKey(@CurrentAuth() a: AuthContext, @Param('id') id: string) {
    await this.ai.removeKey(a, id);
  }

  /** FR-AI-07: the workspace's own price and/or daily limit. Applies to the next estimate and call. */
  @Put('ai/providers/:id/override')
  @Roles('admin')
  setOverride(@CurrentAuth() a: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    return this.ai.setOverride(a, id, parse(PutProviderOverrideBody, body));
  }

  @Delete('ai/providers/:id/override')
  @Roles('admin')
  @HttpCode(204)
  async removeOverride(@CurrentAuth() a: AuthContext, @Param('id') id: string) {
    await this.ai.removeOverride(a, id);
  }

  @Post('ai/providers/:id/test')
  @Roles('admin')
  @HttpCode(200)
  test(@CurrentAuth() a: AuthContext, @Param('id') id: string) {
    return this.ai.test(a, id);
  }

  @Put('ai/providers/:id/simulation')
  @Roles('admin')
  simulate(@CurrentAuth() a: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    return this.ai.simulate(a, id, parse(SimFaultBody, body).fault);
  }

  // ───────────────────────── routes ─────────────────────────

  @Get('ai/routes')
  routesGet(@CurrentAuth() a: AuthContext) {
    return this.ai.getRoutes(a);
  }

  @Put('ai/routes')
  @Roles('admin')
  routesPut(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.ai.putRoutes(a, parse(PutRoutesBody, body));
  }

  /** AI models → Claude Code: `{ model: 'sonnet' | 'haiku' | 'opus' }` turns it on, `{ model: null }` off. */
  @Put('ai/claude-code')
  @Roles('admin')
  claudeCode(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.ai.putClaudeCode(a, parse(PutClaudeCodeBody, body).model);
  }

  // ───────────────────────── budgets & usage ─────────────────────────

  @Get('budgets')
  @Roles('admin')
  budgets(@CurrentAuth() a: AuthContext) {
    return this.ai.budgets(a);
  }

  @Put('budgets')
  @Roles('admin')
  budgetsPut(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.ai.putBudgets(a, parse(PutBudgetsBody, body));
  }

  @Get('usage')
  @Roles('admin')
  usage(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.ai.usage(a, parse(UsageQuery, q));
  }

  @Get('ai/capabilities')
  capabilities() {
    return { items: CAPABILITIES };
  }
}
