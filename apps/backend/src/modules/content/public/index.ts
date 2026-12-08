// The ONLY importable surface of the content module (docs/06 §4 boundary rules).
export { ContentModule } from '../content.module';
export { ContentProcessor, CONTENT_NODES } from '../internal/processor.service';
export { SKILL_PINS, skillByVersion } from '../internal/skills';
/** docs/29 §5.2: script, storyboard and idea commands (edits, versions, choices) for any entry point. */
export { ContentService } from '../internal/content.service';
