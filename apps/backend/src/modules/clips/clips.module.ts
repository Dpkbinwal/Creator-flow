import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { ApprovalModule } from '../approval/public';
import { AuditModule } from '../audit/public';
import { EntitlementsModule } from '../billing/public/entitlements';
import { MediaModule } from '../media/public';
import { RenderModule } from '../render/public';
import { WorkspaceModule } from '../workspace/public';
import { ClipsController } from './internal/clips.controller';
import { ClipsService } from './internal/clips.service';

/** docs/38 §3.2 Clip finder: long video → transcript → ranked moments → 9:16 captioned shorts, each a video in a project. */
@Module({
  imports: [AuditModule, AiGatewayModule, ApprovalModule, EntitlementsModule, MediaModule, RenderModule, WorkspaceModule],
  controllers: [ClipsController],
  providers: [ClipsService],
  exports: [ClipsService],
})
export class ClipsModule {}
