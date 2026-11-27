// The ONLY importable surface of the approval module (docs/06 §4 boundary rules).
export { ApprovalModule } from '../approval.module';
export { ApprovalService } from '../internal/approval.service';
export { BatchReviewService } from '../internal/batch.service';
export type { ApprovalDecisionEvent, ApprovalDecisionHandler } from '../internal/approval.service';
export { ApprovalProcessor } from '../internal/processor.service';
