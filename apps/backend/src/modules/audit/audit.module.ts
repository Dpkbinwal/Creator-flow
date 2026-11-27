import { Module } from '@nestjs/common';
import { AuditService } from './internal/audit.service';

@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
