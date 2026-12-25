import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { ApprovalModule } from '../approval/public';
import { AuditModule } from '../audit/public';
import { AuthModule } from '../auth/public';
import { EntitlementsModule } from '../billing/public/entitlements';
import { MediaModule } from '../media/public';
import { NotificationsModule } from '../notifications/public';
import { AccountsService } from './internal/accounts.service';
import { ConnectRequestsService } from './internal/connect-requests.service';
import { PostKitController } from './internal/post-kit.controller';
import { PostKitService } from './internal/post-kit.service';
import { PostsService } from './internal/posts.service';
import { PublisherService } from './internal/publisher.service';
import { AccountsController, ConnectLinkController, DataDeletionController, PostsController, SimPlatformController } from './internal/publishing.controller';
import { PublishProcessor } from './internal/processor.service';

/** Phase 7: social accounts, posts, the publish worker and the simulated platforms (docs/07 §7.3). */
@Module({
  imports: [EntitlementsModule, AuditModule, MediaModule, ApprovalModule, AuthModule, NotificationsModule, AiGatewayModule],
  controllers: [AccountsController, ConnectLinkController, PostsController, SimPlatformController, DataDeletionController, PostKitController],
  providers: [AccountsService, ConnectRequestsService, PostsService, PublisherService, PublishProcessor, PostKitService],
  exports: [PublishProcessor, PublisherService, PostsService, AccountsService],
})
export class PublishingModule {}
