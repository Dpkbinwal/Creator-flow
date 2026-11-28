// The ONLY importable surface of the notifications module (docs/06 §4 boundary rules).
export { NotificationsModule } from '../notifications.module';
export { MessagesService } from '../internal/messages.service';
export { EmailTemplatesService } from '../internal/templates.service';
export type { OutgoingMessage, SendStatus } from '../internal/messages.service';
export type { ResolvedEmail } from '../internal/templates.service';
export { compileMjml } from '../internal/mjml';
