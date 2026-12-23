import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/public';
import { MediaModule } from '../media/public';
import { NotificationsModule } from '../notifications/public';
import { OpsModule } from '../ops/public';
import { ApprovalController, ReviewController } from './internal/approval.controller';
import { ApprovalService } from './internal/approval.service';
import { BatchLinksController, BatchReviewController } from './internal/batch.controller';
import { BatchReviewService } from './internal/batch.service';
import { ApprovalProcessor } from './internal/processor.service';

/** Phase 6: client approval bound to one media version (docs/03 FR-APR). Does not import orchestration. */
@Module({
  imports: [AuditModule, MediaModule, NotificationsModule, OpsModule],
  controllers: [ApprovalController, BatchReviewController, ReviewController, BatchLinksController],
  providers: [ApprovalService, ApprovalProcessor, BatchReviewService],
  exports: [ApprovalService, ApprovalProcessor, BatchReviewService],
})
export class ApprovalModule {}
