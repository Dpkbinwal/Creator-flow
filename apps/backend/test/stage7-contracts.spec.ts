/**
 * docs/29 Stage 7 / docs/31: extension contracts.
 *  - Semver: same major, host minor ≥ extension minor, patch ignored, prereleases exact.
 *  - Manifest: schema, contract compatibility, supported majors, non-commercial providers refused for production.
 *  - Built-in code meets the contracts: every skill is a valid skill@1 sidecar with evals; every MCP tool binds to a
 *    known policy action that keys may call (never a human-only one) and has a closed input schema; every built-in
 *    social platform implements the social connector's members.
 */
import { checkManifest, compatibleWith, HOST_CONTRACTS, SkillSidecarV1, SOCIAL_PLATFORMS, type SocialConnectorV1 } from '@cf/shared';
import { ACTIONS, type Action } from '../src/modules/auth/public';
import { SKILLS } from '../src/modules/content/internal/skills';
import { TOOLS } from '../src/modules/mcp/internal/tools';
import { SimulatedPlatform } from '../src/modules/publishing/internal/platforms';

const manifest = (over: object = {}) => ({
  id: 'acme/kling-video', name: 'Kling video', version: '0.3.1', contract: 'provider', contractVersion: '1.1.0', publisher: 'Acme Labs',
  licence: { spdx: 'proprietary', commercialUse: true }, egress: ['api.klingai.com'], secrets: ['apiKey'], ...over,
});

it('semver rules: same major, host minor at least the extension minor, patch ignored, prereleases exact', () => {
  expect(compatibleWith('1.3.0', '1.1.0').ok).toBe(true);
  expect(compatibleWith('1.3.0', '1.3.9').ok).toBe(true);
  expect(compatibleWith('1.1.0', '1.2.0')).toMatchObject({ ok: false, reason: expect.stringContaining('1.2 or newer') });
  expect(compatibleWith('2.0.0', '1.0.0')).toMatchObject({ ok: false, reason: expect.stringContaining('1.x') });
  expect(compatibleWith('1.2.0', '1.2.0-beta.1').ok).toBe(false);
  expect(compatibleWith('1.2.0-beta.1', '1.2.0-beta.1').ok).toBe(true);
  expect(compatibleWith('1.2', '1.2.0').ok).toBe(false);
});

it('manifests: schema, compatibility, supported majors, licence', () => {
  expect(checkManifest(manifest())).toMatchObject({ ok: true, manifest: { id: 'acme/kling-video' } });
  const newer = checkManifest(manifest({ contractVersion: '1.9.0' }));
  expect(newer.ok).toBe(false);
  const old = checkManifest(manifest({ contractVersion: '0.4.0' }));
  expect(old.ok).toBe(false);
  if (!old.ok) expect(old.problems.join(' ')).toMatch(/no longer supported|0\.x/);
  const nc = checkManifest(manifest({ licence: { spdx: 'flux-1-dev-non-commercial', commercialUse: false } }));
  expect(nc.ok).toBe(false);
  if (!nc.ok) expect(nc.problems.join(' ')).toContain('commercial use');
  const bad = checkManifest({ ...manifest(), id: 'Not An Id', egress: ['http://x'], extra: 1 });
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.problems.length).toBeGreaterThanOrEqual(2);
  // A non-commercial skill is fine (no weights or vendor terms in production routes).
  expect(checkManifest(manifest({ contract: 'skill', contractVersion: '1.0.0', licence: { spdx: 'CC-BY-NC-4.0', commercialUse: false } })).ok).toBe(true);
});

it('every built-in skill is a valid skill@1 sidecar with at least one eval', () => {
  expect(SKILLS.length).toBeGreaterThanOrEqual(6);
  for (const s of SKILLS) {
    const sidecar = {
      name: s.name, version: s.version, description: s.description, node: s.node, requiredCapabilities: s.requiredCapabilities,
      contextProviders: s.contextProviders, costClass: s.costClass,
      evals: s.evals.map((e) => ({ name: e.name, input: e.input as Record<string, unknown> })),
    };
    const r = SkillSidecarV1.safeParse(sidecar);
    expect([s.name, r.success ? 'ok' : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')]).toEqual([s.name, 'ok']);
  }
});

it('every MCP tool binds to a key-callable policy action and has a closed input schema', () => {
  expect(TOOLS.length).toBeGreaterThan(5);
  const names = new Set<string>();
  for (const t of TOOLS) {
    expect(names.has(t.name)).toBe(false);
    names.add(t.name);
    const def = ACTIONS[t.action as Action] as { keys: boolean; humanOnly?: boolean } | undefined;
    expect([t.name, !!def]).toEqual([t.name, true]);
    expect([t.name, def!.humanOnly ?? false]).toEqual([t.name, false]);
    expect([t.name, def!.keys]).toEqual([t.name, true]);
    expect([t.name, t.inputSchema.type, t.inputSchema.additionalProperties]).toEqual([t.name, 'object', false]);
    expect(t.description.length).toBeGreaterThan(10);
  }
});

it('built-in social platforms implement every social connector member (by name)', () => {
  // The internal adapter predates the contract (Buffers, AccountRef); the member names and flow are the same.
  const members: (keyof SocialConnectorV1)[] = ['exchangeCode', 'refresh', 'limits', 'startUpload', 'upload', 'status', 'publish', 'findByTag', 'permalink', 'metrics'];
  for (const platform of SOCIAL_PLATFORMS) {
    const adapter = new SimulatedPlatform(platform, {} as never, 'http://localhost');
    for (const m of members) expect([platform, m, typeof (adapter as unknown as Record<string, unknown>)[m]]).toEqual([platform, m, 'function']);
  }
  expect(Object.keys(HOST_CONTRACTS).sort()).toEqual(['provider', 'skill', 'social', 'source', 'tool']);
});
