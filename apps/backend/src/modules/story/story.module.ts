import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { ApprovalModule } from '../approval/public';
import { AuditModule } from '../audit/public';
import { MediaModule } from '../media/public';
import { OrchestrationModule } from '../orchestration/public';
import { RenderModule } from '../render/public';
import { StoryController } from './internal/story.controller';
import { StoryService } from './internal/story.service';

/** docs/37 Story Mode: a story bible and chapter outline over a 16:9 project whose videos are the chapters. */
@Module({
  imports: [AuditModule, AiGatewayModule, OrchestrationModule, ApprovalModule, MediaModule, RenderModule],
  controllers: [StoryController],
  providers: [StoryService],
  exports: [StoryService],
})
export class StoryModule {}
