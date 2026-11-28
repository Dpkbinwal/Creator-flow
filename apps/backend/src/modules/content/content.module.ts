import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { MediaModule } from '../media/public';
import { RenderModule } from '../render/public';
import { ContentController } from './internal/content.controller';
import { ContentService } from './internal/content.service';
import { ContentProcessor } from './internal/processor.service';

/** Phase 4: content steps (niche, research, script, storyboard, voice) and the project's content documents. */
@Module({
  imports: [AuditModule, AiGatewayModule, MediaModule, RenderModule],
  controllers: [ContentController],
  providers: [ContentProcessor, ContentService],
  exports: [ContentProcessor],
})
export class ContentModule {}
