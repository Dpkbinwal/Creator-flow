import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { MediaModule } from '../media/public';
import { OrchestrationModule } from '../orchestration/public';
import { EpisodeController } from './internal/episode.controller';
import { EpisodeService } from './internal/episode.service';

/** docs/39 Audio Mode: podcast-style episodes over an audio project; produced by a normal run (voice → edit → QC → approval). */
@Module({
  imports: [AuditModule, AiGatewayModule, OrchestrationModule, MediaModule],
  controllers: [EpisodeController],
  providers: [EpisodeService],
  exports: [EpisodeService],
})
export class AudioModule {}
