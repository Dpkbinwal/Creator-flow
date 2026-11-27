import { Body, Controller, Get, Put } from '@nestjs/common';
import { z } from 'zod';
import { parse } from '../../../platform/http';
import { AuthContext, CurrentAuth, Roles } from '../../auth/public';
import { LifecycleService } from './lifecycle.service';

const DismissBody = z.object({ dismissed: z.boolean() }).strict();

/** Onboarding checklist (every member reads it; admins hide or restore it) and the weekly digest preview (admins). */
@Controller()
export class LifecycleController {
  constructor(private readonly lifecycle: LifecycleService) {}

  @Get('onboarding')
  onboarding(@CurrentAuth() a: AuthContext) {
    return this.lifecycle.onboarding(a);
  }

  @Put('onboarding/dismissed')
  @Roles('admin')
  dismiss(@CurrentAuth() a: AuthContext, @Body() body: unknown) {
    return this.lifecycle.setDismissed(a, parse(DismissBody, body).dismissed);
  }

  @Get('lifecycle/digest-preview')
  @Roles('admin')
  preview(@CurrentAuth() a: AuthContext) {
    return this.lifecycle.digest(a.workspaceId);
  }
}
