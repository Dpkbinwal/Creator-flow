// docs/35 Phase 6 (mobile app): sign-in tokens and the lighter Studio view. Shared by the API and apps/mobile.
import { z } from 'zod';

/** POST /auth/token: the app signs in with email + password and gets bearer tokens (no cookie, no CSRF). */
export const MobileLoginBody = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  password: z.string().min(1).max(200),
  deviceName: z.string().trim().min(1).max(80).optional(),
}).strict();
export type MobileLoginBody = z.infer<typeof MobileLoginBody>;

/** POST /auth/token/refresh: swap the refresh token for a new pair (the old refresh token stops working). */
export const MobileRefreshBody = z.object({ refreshToken: z.string().regex(/^cfr_[\w-]{20,200}$/) }).strict();
export type MobileRefreshBody = z.infer<typeof MobileRefreshBody>;

export interface MobileTokensView {
  /** `Authorization: Bearer <accessToken>` on every call; valid until `expiresAt`. */
  accessToken: string;
  /** Kept in the device's secure store; used once, then replaced. */
  refreshToken: string;
  expiresAt: string;
  refreshExpiresAt: string;
  sessionId: string;
}
/** `profile` is the same body as GET /me (its csrfToken is empty: bearer calls do not use one). */
export interface MobileAuthView<Profile = unknown> { tokens: MobileTokensView; profile: Profile }

/** GET /videos/:id/studio?lite=1: no Motion previews, only the newest render, for phones on mobile data (docs/35 B5). */
export const StudioQuery = z.object({ lite: z.enum(['0', '1', 'true', 'false']).optional() }).strict();
export const isLite = (q: { lite?: string }) => q.lite === '1' || q.lite === 'true';
