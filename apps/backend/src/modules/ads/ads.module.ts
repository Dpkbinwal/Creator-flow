import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { ContentModule } from '../content/public';
import { MediaModule } from '../media/public';
import { OrchestrationModule } from '../orchestration/public';
import { WorkspaceModule } from '../workspace/public';
import { AdsAi } from './internal/ai';
import { AdsController } from './internal/ads.controller';
import { AdsService } from './internal/ads.service';
import { BriefReader } from './internal/brief-reader';

/** docs/38 §3.3 Product to ad: product page → brief (facts, claims, real photos) → ad variants → videos with runs. */
@Module({
  imports: [AuditModule, AiGatewayModule, MediaModule, ContentModule, WorkspaceModule, OrchestrationModule],
  controllers: [AdsController],
  providers: [AdsService, BriefReader, AdsAi],
  exports: [AdsService],
})
export class AdsModule {}
