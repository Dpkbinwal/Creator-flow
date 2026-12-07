import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/public';
import { WebhooksController } from './internal/webhooks.controller';
import { WebhooksService } from './internal/webhooks.service';

/** docs/29 §6.4: signed outbound webhooks (a Postgres delivery queue drained by workers). */
@Module({ imports: [AuditModule], controllers: [WebhooksController], providers: [WebhooksService], exports: [WebhooksService] })
export class WebhooksModule {}
