import { Module } from '@nestjs/common';
import { ApprovalModule } from '../approval/public';
import { AuditModule } from '../audit/public';
import { AuthModule } from '../auth/public';
import { EntitlementsModule } from '../billing/public/entitlements';
import { MediaModule } from '../media/public';
import { AccountsService } from './internal/accounts.service';
import { PostsService } from './internal/posts.service';
import { PublisherService } from './internal/publisher.service';
import { AccountsController, ConnectLinkController, DataDeletionController, PostsController, SimPlatformController } from './internal/publishing.controller';
import { PublishProcessor } from './internal/processor.service';

/** Phase 7: social accounts, posts, the publish worker and the simulated platforms (docs/07 §7.3). */
@Module({
  imports: [EntitlementsModule, AuditModule, MediaModule, ApprovalModule, AuthModule],
  controllers: [AccountsController, ConnectLinkController, PostsController, SimPlatformController, DataDeletionController],
  providers: [AccountsService, PostsService, PublisherService, PublishProcessor],
  exports: [PublishProcessor, PublisherService, PostsService, AccountsService],
})
export class PublishingModule {}
