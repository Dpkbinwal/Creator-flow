// The ONLY importable surface of the render module (docs/06 §4 boundary rules).
export { RenderModule } from '../render.module';
export { RenderService } from '../internal/render.service';
export { contrast } from '../internal/captions';
export type { Analysis, MotionCheck, Palette, Probe, WordTiming } from '../internal/types';
export type { ReferenceResult, ReferenceSheet } from '../internal/reference';
export type { AssembleFiles } from '../internal/assemble';
export { waveBand, EPISODE_TARGET_I } from '../internal/episode';
export type { CutShortInput, ReframeMode as ShortReframeMode } from '../internal/clip';
export { motionInputHash, SEGMENT_FRAMES, type SegmentStore, type SegmentStoreFor } from '../internal/motion';
