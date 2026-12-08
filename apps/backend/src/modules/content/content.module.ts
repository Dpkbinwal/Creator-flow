import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { IntelModule } from '../intel/public';
import { LearningModule } from '../learning/public';
import { MediaModule } from '../media/public';
import { RenderModule } from '../render/public';
import { StyleModule } from '../style/public';
import { ContentController } from './internal/content.controller';
import { ContentService } from './internal/content.service';
import { PlaybookSummaryController } from './internal/playbook-summary.controller';
import { PlaybookSummaryService } from './internal/playbook-summary.service';
import { ContentProcessor } from './internal/processor.service';
import { SceneLibraryController } from './internal/scene-library.controller';
import { SceneLibraryService } from './internal/scene-library.service';

/** Phase 4: content steps (niche, research, script, storyboard, voice) and the project's content documents. */
@Module({
  imports: [AuditModule, AiGatewayModule, MediaModule, RenderModule, StyleModule, LearningModule, IntelModule],
  controllers: [ContentController, PlaybookSummaryController, SceneLibraryController],
  providers: [ContentProcessor, ContentService, PlaybookSummaryService, SceneLibraryService],
  exports: [ContentProcessor, ContentService, SceneLibraryService],
})
export class ContentModule {}
