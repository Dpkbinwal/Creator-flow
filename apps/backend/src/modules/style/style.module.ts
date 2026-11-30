import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/public';
import { AuditModule } from '../audit/public';
import { MediaModule } from '../media/public';
import { RenderModule } from '../render/public';
import { StylePackController } from './internal/pack.controller';
import { StylePackService } from './internal/pack.service';
import { StyleTestService } from './internal/test.service';
import { StyleLookService } from './internal/look.service';
import { StyleScoreController } from './internal/score.controller';
import { StyleScoreService } from './internal/score.service';
import { StyleController } from './internal/style.controller';
import { StyleService } from './internal/style.service';

/** docs/27: project style references (phase A: upload, measure, contact sheets; phase B: Style Packs; phase C: test shots + approval; phase D: the active look generation follows; phase E: style-match scores). */
@Module({
  imports: [AuditModule, MediaModule, RenderModule, AiGatewayModule],
  controllers: [StyleController, StylePackController, StyleScoreController],
  providers: [StyleService, StylePackService, StyleTestService, StyleLookService, StyleScoreService],
  exports: [StyleService, StylePackService, StyleTestService, StyleLookService, StyleScoreService],
})
export class StyleModule {}
