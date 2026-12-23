import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/public';
import { EntitlementsModule } from '../billing/public/entitlements';
import { NotificationsModule } from '../notifications/public';
import { AssistantController, SupportTicketsController } from './internal/assistant.controller';
import { AssistantService } from './internal/assistant.service';
import { AssistantTools } from './internal/tools';

/** In-app AI assistant "Ask CreatorFlow" (Phase F5): troubleshooting, how-to help, confirmed actions, support hand-off. */
@Module({
  imports: [AuditModule, EntitlementsModule, NotificationsModule],
  controllers: [AssistantController, SupportTicketsController],
  providers: [AssistantService, AssistantTools],
  exports: [AssistantService],
})
export class AssistantModule {}
