import { ApprovalModule } from '../approval/public';
import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { MediaModule } from '../media/public';
import { RenderModule } from '../render/public';
import { StyleModule } from '../style/public';
import { ProductionController } from './internal/production.controller';
import { ProductionService } from './internal/production.service';
import { ProductionProcessor } from './internal/processor.service';

/** Phase 5: visuals and render — scene images and clips by video mode, Motion HTML, final assembly, QC, Video Studio. */
@Module({
  imports: [AuditModule, AiGatewayModule, MediaModule, RenderModule, ApprovalModule, StyleModule],
  controllers: [ProductionController],
  providers: [ProductionProcessor, ProductionService],
  exports: [ProductionProcessor, ProductionService],
})
export class ProductionModule {}
