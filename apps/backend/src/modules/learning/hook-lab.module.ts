import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { ContentModule } from '../content/public';
import { MediaModule } from '../media/public';
import { OrchestrationModule } from '../orchestration/public';
import { HookLabController } from './internal/hook-lab.controller';
import { HookLabService } from './internal/hook-lab.service';
import { LearningModule } from './learning.module';

/**
 * docs/38 §3.7 Hook lab, part of the learning loop: openings scored by the hook-type arms, tested, and fed back. A Nest
 * module of its own (exported from public/hook-lab.ts, not public/index.ts) because it sits on top of content and
 * orchestration, which themselves import LearningModule: keeping it apart avoids an import cycle.
 */
@Module({
  imports: [AuditModule, AiGatewayModule, MediaModule, ContentModule, OrchestrationModule, LearningModule],
  controllers: [HookLabController],
  providers: [HookLabService],
  exports: [HookLabService],
})
export class HookLabModule {}
