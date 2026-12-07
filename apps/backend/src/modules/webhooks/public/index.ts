// The ONLY importable surface of the webhooks module (docs/06 §4 boundary rules).
export { WebhooksModule } from '../webhooks.module';
export { WebhooksService, WEBHOOK_EVENTS, signature } from '../internal/webhooks.service';
export type { WebhookEvent } from '../internal/webhooks.service';
export { isPublicAddress, resolveTarget } from '../../../platform/ssrf';
