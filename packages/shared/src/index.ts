// Shared contracts used by backend and web.

export const ROLES = ['api', 'worker', 'all'] as const;
export type ProcessRole = (typeof ROLES)[number];

export const VIDEO_MODES = ['cheap', 'motion', 'premium'] as const;
export type VideoMode = (typeof VIDEO_MODES)[number];

export * from './api';
export * from './pipeline';
export * from './errors';
export * from './ai';
export * from './content';
export * from './media';
export * from './approval';
export * from './publishing';
export * from './analytics';
export * from './ops';
export * from './billing';
export * from './launch';
export * from './lifecycle';
export * from './platform';
export * from './assistant';
export * from './video';
export * from './email';
export * from './style';
export * from './learning';
export * from './intel';
export * from './templates';
export * from './video-styles';
export * from './credits';
export * from './contracts';
export * from './clips';
export * from './ads';
export * from './agent';
export * from './dub';
export * from './autopilot';
export * from './radar';
export * from './hooks';
export * from './engagement';
export * from './story';
export * from './voice-lines';
export * from './quality-loop';
export * from './mobile';
export * from './audio';
