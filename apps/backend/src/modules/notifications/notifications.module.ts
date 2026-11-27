import { Module } from '@nestjs/common';
import { MessagesService } from './internal/messages.service';

/** Outbound email / Telegram (docs/15 §5). No domain imports: anything may depend on it. */
@Module({ providers: [MessagesService], exports: [MessagesService] })
export class NotificationsModule {}
