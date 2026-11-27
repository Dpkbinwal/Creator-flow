// The ONLY importable surface of the media module (docs/06 §4 boundary rules).
export { MediaModule } from '../media.module';
export { MediaService, MEDIA_KINDS } from '../internal/media.service';
export type { MediaKind, PutMediaInput, PutMediaResult } from '../internal/media.service';
