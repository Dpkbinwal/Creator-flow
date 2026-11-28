import { Module } from '@nestjs/common';
import { MessagesService } from './internal/messages.service';
import { EmailTemplatesService } from './internal/templates.service';

/** Outbound email / Telegram (docs/15 §5) and email templates (docs/25). No domain imports: anything may depend on it. */
@Module({ providers: [MessagesService, EmailTemplatesService], exports: [MessagesService, EmailTemplatesService] })
export class NotificationsModule {}
