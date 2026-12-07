import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuditModule } from '../audit/public';
import { EntitlementsModule } from '../billing/public/entitlements';
import { NotificationsModule } from '../notifications/public';
import { ApiKeysController } from './internal/api-keys.controller';
import { ApiKeysService } from './internal/api-keys.service';
import { AuthController } from './internal/auth.controller';
import { AuthService } from './internal/auth.service';
import { SessionGuard } from './internal/guards';
import { InvitesService } from './internal/invites.service';
import { SessionsService } from './internal/sessions.service';
import { InviteAcceptController, TeamController } from './internal/team.controller';

@Module({
  imports: [EntitlementsModule, AuditModule, NotificationsModule],
  controllers: [AuthController, TeamController, InviteAcceptController, ApiKeysController],
  providers: [AuthService, SessionsService, InvitesService, ApiKeysService, { provide: APP_GUARD, useClass: SessionGuard }],
  exports: [SessionsService, AuthService, InvitesService],
})
export class AuthModule {}
