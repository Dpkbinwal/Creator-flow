import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/public';
import { LaunchController } from './internal/launch.controller';
import { LaunchService } from './internal/launch.service';

/** GA: go-live checklist, sign-offs, the go-live decision and UAT feedback (docs/15 §8, test strategy §6 + §8). */
@Module({
  imports: [AuditModule],
  controllers: [LaunchController],
  providers: [LaunchService],
  exports: [LaunchService],
})
export class LaunchModule {}
