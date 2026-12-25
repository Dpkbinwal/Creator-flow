// The ONLY importable surface of the publishing module (docs/06 §4 boundary rules).
export { PublishingModule } from '../publishing.module';
export { PublishProcessor } from '../internal/processor.service';
export { PublisherService } from '../internal/publisher.service';
export { PostsService } from '../internal/posts.service';
export { AccountsService } from '../internal/accounts.service';
// docs/38 §3.8 Engagement inbox: the optional comment permissions and the comment shape adapters return.
export { ENGAGEMENT_SCOPES, hasEngagementScope, isEngagementScope } from '../internal/platforms';
export type { RemoteComment } from '../internal/platforms';
