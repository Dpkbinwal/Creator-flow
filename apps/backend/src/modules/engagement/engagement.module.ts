import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { MediaModule } from '../media/public';
import { NotificationsModule } from '../notifications/public';
import { PublishingModule } from '../publishing/public';
import { EngagementController } from './internal/engagement.controller';
import { InboxService } from './internal/inbox.service';
import { InboxSyncService } from './internal/sync.service';

/** docs/38 §3.8 Engagement inbox: comments on published posts, sorted with reply drafts; reply, hide, lead → client. */
@Module({
  imports: [AuditModule, AiGatewayModule, MediaModule, NotificationsModule, PublishingModule],
  controllers: [EngagementController],
  providers: [InboxService, InboxSyncService],
  exports: [InboxService, InboxSyncService],
})
export class EngagementModule {}
