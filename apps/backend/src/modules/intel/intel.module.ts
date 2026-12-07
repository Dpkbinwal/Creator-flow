import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/public';
import { LearningModule } from '../learning/public';
import { IntelController } from './internal/intel.controller';
import { IntelService } from './internal/intel.service';

/** docs/29 §8: content intelligence (sources → items → chunks → ranked, cited opportunities). */
@Module({ imports: [AuditModule, LearningModule], controllers: [IntelController], providers: [IntelService], exports: [IntelService] })
export class IntelModule {}
