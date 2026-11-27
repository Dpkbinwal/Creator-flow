import { Module } from '@nestjs/common';
import { RenderService } from './internal/render.service';

/** Phase 5: render engine — Motion HTML validation/render (Chromium), stills, Ken Burns, captions, assembly, QC (FFmpeg). */
@Module({
  providers: [RenderService],
  exports: [RenderService],
})
export class RenderModule {}
