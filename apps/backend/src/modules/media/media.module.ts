import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/public';
import { FontsController } from './internal/fonts.controller';
import { MediaController } from './internal/media.controller';
import { MediaService } from './internal/media.service';

/** Media storage (S3-compatible, content-addressed) + media_assets rows + signed-URL redirects + the Media Library and uploads. */
@Module({
  imports: [AuditModule],
  controllers: [MediaController, FontsController],
  providers: [MediaService],
  exports: [MediaService],
})
export class MediaModule {}
