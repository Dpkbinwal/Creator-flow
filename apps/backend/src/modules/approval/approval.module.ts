import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/public';
import { MediaModule } from '../media/public';
import { NotificationsModule } from '../notifications/public';
import { ApprovalController, ReviewController } from './internal/approval.controller';
import { ApprovalService } from './internal/approval.service';
import { ApprovalProcessor } from './internal/processor.service';

/** Phase 6: client approval bound to one media version (docs/03 FR-APR). Does not import orchestration. */
@Module({
  imports: [AuditModule, MediaModule, NotificationsModule],
  controllers: [ApprovalController, ReviewController],
  providers: [ApprovalService, ApprovalProcessor],
  exports: [ApprovalService, ApprovalProcessor],
})
export class ApprovalModule {}
