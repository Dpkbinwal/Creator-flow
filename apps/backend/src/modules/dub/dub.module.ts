import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { ContentModule } from '../content/public';
import { MediaModule } from '../media/public';
import { OrchestrationModule } from '../orchestration/public';
import { WorkspaceModule } from '../workspace/public';
import { DubAi } from './internal/ai';
import { DubController } from './internal/dub.controller';
import { DubService } from './internal/dub.service';

/**
 * docs/38 §3.4 Dub studio: translate an approved video's script (fit + back-translation check) and derive a video per
 * language from it (copied storyboard and scene clips, a run from the voice). Its own module because it sits on top of
 * content, workspace and orchestration (content cannot import orchestration).
 */
@Module({
  imports: [AuditModule, AiGatewayModule, MediaModule, ContentModule, WorkspaceModule, OrchestrationModule],
  controllers: [DubController],
  providers: [DubService, DubAi],
  exports: [DubService],
})
export class DubModule {}
