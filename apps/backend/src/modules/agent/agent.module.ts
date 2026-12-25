import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { ContentModule } from '../content/public';
import { MediaModule } from '../media/public';
import { OrchestrationModule } from '../orchestration/public';
import { WorkspaceModule } from '../workspace/public';
import { AgentController } from './internal/agent.controller';
import { AgentService } from './internal/agent.service';

/** docs/38 §3.1 Create chat: prompt → plan → video + run → edits by chat, through the existing services. */
@Module({
  imports: [AuditModule, AiGatewayModule, ContentModule, MediaModule, OrchestrationModule, WorkspaceModule],
  controllers: [AgentController],
  providers: [AgentService],
  exports: [AgentService],
})
export class AgentModule {}
