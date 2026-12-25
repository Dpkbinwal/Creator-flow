import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { LearningModule } from '../learning/public';
import { IntelController } from './internal/intel.controller';
import { IntelService } from './internal/intel.service';
import { RadarController } from './internal/radar.controller';
import { RadarService } from './internal/radar.service';

/**
 * docs/29 §8: content intelligence (sources → items → chunks → ranked, cited opportunities).
 * docs/38 §3.6: the trend and competitor radar (rising topics, competitor outliers, "Make our take").
 */
@Module({ imports: [AuditModule, LearningModule, AiGatewayModule], controllers: [IntelController, RadarController], providers: [IntelService, RadarService], exports: [IntelService] })
export class IntelModule {}
