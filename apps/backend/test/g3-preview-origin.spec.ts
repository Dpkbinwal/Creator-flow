/**
 * G3 (docs/22), FR-MOT-04: Motion previews (AI-written HTML) must load from a hostname of their own. Production refuses
 * to start otherwise (productionChecks → assertProductionReady), and the Launch page lists it.
 */
import { previewOriginCheck, productionChecks } from '../src/platform/production';

describe('FR-MOT-04: Motion preview origin', () => {
  const app = ['https://app.example.com', 'https://app.example.com'];
  it('accepts its own https hostname', () => {
    expect(previewOriginCheck('https://preview.example.com', app).ok).toBe(true);
    expect(previewOriginCheck('https://media.r2.dev', app).ok).toBe(true);
  });
  it("refuses the app's hostname, even on another port (cookies ignore ports)", () => {
    expect(previewOriginCheck('https://app.example.com', app).ok).toBe(false);
    expect(previewOriginCheck('https://app.example.com:9000', app).ok).toBe(false);
    expect(previewOriginCheck('http://localhost:9000', ['http://localhost:3000']).ok).toBe(false);
  });
  it('refuses plain http and nonsense', () => {
    expect(previewOriginCheck('http://preview.example.com', app).ok).toBe(false);
    expect(previewOriginCheck('not a url', app).ok).toBe(false);
  });
  it('is one of the production start-up checks, with a fix in its detail', () => {
    const c = productionChecks().find((x) => x.key === 'preview_origin')!;
    expect(c.ok).toBe(false); // tests run storage on localhost, like the app
    expect(c.detail).toMatch(/MOTION_PREVIEW_ORIGIN/);
  });
});
