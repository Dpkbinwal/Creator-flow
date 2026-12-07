import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/public';
import { LearningController } from './internal/learning.controller';
import { LearningService } from './internal/learning.service';

/** docs/29 §9: the performance learning loop (frozen outcomes, client playbooks, next-video suggestions). */
@Module({ imports: [AuditModule], controllers: [LearningController], providers: [LearningService], exports: [LearningService] })
export class LearningModule {}
