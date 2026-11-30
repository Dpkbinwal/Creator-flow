// The ONLY importable surface of the style module (docs/06 §4 boundary rules).
export { StyleModule } from '../style.module';
export { StyleService } from '../internal/style.service';
export { StylePackService } from '../internal/pack.service';
export { StyleTestService } from '../internal/test.service';
export { StyleLookService } from '../internal/look.service';
export { captionStyleFor, clipMotion, graphicScenes, lookRef, motionLook, musicFor, storyboardLookLines, storyboardStyle, styleSuffix, type ActiveLook, type MotionLook } from '../internal/look';
export { StyleScoreService, type ScoreRequest } from '../internal/score.service';
