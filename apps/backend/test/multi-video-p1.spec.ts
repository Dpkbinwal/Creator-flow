/**
 * Multi-video projects, P1 (docs/23, ADR-013): the posting-schedule slot maths (timezones, DST, date range, caps)
 * and the database safety net for legacy writers (rows with project_id only) after 0026.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { expandSlots, localDate, PostingScheduleBody, zonedTimeToUtc } from '@cf/shared';

jest.setTimeout(60_000);

describe('expandSlots / zonedTimeToUtc', () => {
  const kolkata = { timezone: 'Asia/Kolkata', startDate: '2026-12-01', endDate: null, slots: [
    { time: '09:00', days: [0, 1, 2, 3, 4, 5, 6], platforms: ['instagram' as const, 'youtube' as const] },
    { time: '13:00', days: [0, 1, 2, 3, 4, 5, 6], platforms: ['instagram' as const] },
    { time: '17:00', days: [1, 2, 3, 4, 5], platforms: ['youtube' as const] },
    { time: '21:00', days: [0, 1, 2, 3, 4, 5, 6], platforms: ['facebook' as const] },
  ] };

  it('4 slots a day in IST land on the right UTC instants, in order', () => {
    const out = expandSlots(kolkata, new Date('2026-12-01T00:00:00Z'), new Date('2026-12-02T00:00:00Z'));
    // 2026-12-01 is a Tuesday. 09:00 IST = 03:30Z, 13:00 = 07:30Z, 17:00 = 11:30Z, 21:00 = 15:30Z.
    expect(out.map((x) => x.at.toISOString())).toEqual(['2026-12-01T03:30:00.000Z', '2026-12-01T07:30:00.000Z', '2026-12-01T11:30:00.000Z', '2026-12-01T15:30:00.000Z']);
    expect(out[0].platforms).toEqual(['instagram', 'youtube']);
    expect(out.every((x) => x.date === '2026-12-01')).toBe(true);
  });

  it('weekday masks: the 17:00 weekday-only slot is skipped on the weekend', () => {
    const sat = expandSlots(kolkata, new Date('2026-12-04T18:30:00Z'), new Date('2026-12-05T18:30:00Z')); // Sat 5 Dec IST
    expect(sat.map((x) => x.time)).toEqual(['09:00', '13:00', '21:00']);
  });

  it('respects start and end dates (local, inclusive) and the [from, to) window', () => {
    const s = { ...kolkata, startDate: '2026-12-02', endDate: '2026-12-03' };
    const out = expandSlots(s, new Date('2026-11-30T00:00:00Z'), new Date('2026-12-10T00:00:00Z'));
    expect(new Set(out.map((x) => x.date))).toEqual(new Set(['2026-12-02', '2026-12-03']));
    expect(out).toHaveLength(8);
    const half = expandSlots(kolkata, new Date('2026-12-01T07:30:00Z'), new Date('2026-12-01T15:30:00Z'));
    expect(half.map((x) => x.time)).toEqual(['13:00', '17:00']); // from inclusive, to exclusive
  });

  it('DST: New York 09:00 stays 09:00 local across the March change; a skipped 02:30 moves after the jump', () => {
    const ny = { timezone: 'America/New_York', startDate: '2027-03-13', endDate: '2027-03-15', slots: [{ time: '09:00', days: [0, 1, 2, 3, 4, 5, 6], platforms: ['youtube' as const] }] };
    const out = expandSlots(ny, new Date('2027-03-13T00:00:00Z'), new Date('2027-03-16T00:00:00Z'));
    expect(out.map((x) => x.at.toISOString())).toEqual(['2027-03-13T14:00:00.000Z', '2027-03-14T13:00:00.000Z', '2027-03-15T13:00:00.000Z']);
    expect(zonedTimeToUtc('America/New_York', 2027, 3, 14, 2, 30).toISOString()).toBe('2027-03-14T07:30:00.000Z'); // = 03:30 EDT
    expect(zonedTimeToUtc('America/New_York', 2027, 11, 7, 1, 30).toISOString()).toBe('2027-11-07T05:30:00.000Z'); // first 01:30 (EDT)
  });

  it('localDate counts days in the client timezone', () => {
    expect(localDate('Asia/Kolkata', new Date('2026-12-01T19:00:00Z'))).toBe('2026-12-02');
    expect(localDate('America/Los_Angeles', new Date('2026-12-01T05:00:00Z'))).toBe('2026-11-30');
  });

  it('PostingScheduleBody: defaults, per-client daily cap of 6, duplicate times, bad timezone, end before start', () => {
    const ok = PostingScheduleBody.parse({ timezone: 'Asia/Kolkata', startDate: '2026-12-01', slots: kolkata.slots });
    expect(ok).toMatchObject({ enabled: false, approvalMode: 'team', autoApprove: false, lateDefault: 'post_late', lateMaxHours: 24, leadHours: 36 });
    const seven = Array.from({ length: 7 }, (_, i) => ({ time: `${String(8 + i).padStart(2, '0')}:00`, days: [1], platforms: ['youtube'] }));
    const cap = PostingScheduleBody.safeParse({ timezone: 'Asia/Kolkata', startDate: '2026-12-01', slots: seven });
    expect(cap.success).toBe(false);
    expect(JSON.stringify(cap.error)).toContain('At most 6 videos a day per client; Monday has 7');
    expect(PostingScheduleBody.safeParse({ timezone: 'Asia/Kolkata', startDate: '2026-12-01', slots: [kolkata.slots[0], { ...kolkata.slots[0], days: [1] }] }).success).toBe(false);
    expect(PostingScheduleBody.safeParse({ timezone: 'Mars/Olympus', startDate: '2026-12-01', slots: [] }).success).toBe(false);
    expect(PostingScheduleBody.safeParse({ timezone: 'UTC', startDate: '2026-12-05', endDate: '2026-12-01', slots: [] }).success).toBe(false);
  });
});

describe('legacy writers after 0026 (cf_fill_video_id safety net)', () => {
  let prisma: PrismaClient;
  beforeAll(() => { prisma = new PrismaClient(); });
  afterAll(() => prisma.$disconnect());
  const wsName = () => `MV ${randomUUID().slice(0, 4)}`;
  /** A writer that only knows project_id (raw SQL, as before docs/23). */
  const legacyScript = (ws: string, projectId: string, version: number) =>
    prisma.$queryRaw<{ video_id: string }[]>`INSERT INTO scripts (id, workspace_id, project_id, version, language, title, hook, body, cta, scenes, est_duration_ms, target_ms, source)
      VALUES (gen_random_uuid(), ${ws}::uuid, ${projectId}::uuid, ${version}, 'en', 't', 'h', 'b', 'c', '[]'::jsonb, 1, 1, 'generated') RETURNING video_id`;

  it('a project made without the app has no video until something is written; then Video #1 is created and used', async () => {
    const ws = await prisma.workspace.create({ data: { name: wsName() } });
    const c = await prisma.client.create({ data: { workspaceId: ws.id, name: 'DPK' } });
    const p = await prisma.project.create({ data: { workspaceId: ws.id, clientId: c.id, title: 'DPK Sales & Branding', topic: 'Diwali offer', targetSeconds: 45 } });
    expect(await prisma.video.count({ where: { projectId: p.id } })).toBe(0);
    const [row] = await legacyScript(ws.id, p.id, 1);
    const v1 = await prisma.video.findFirstOrThrow({ where: { projectId: p.id } });
    expect(row!.video_id).toBe(v1.id);
    // Settings are overrides: Video #1 has none, so it follows the project.
    expect(v1).toMatchObject({ seq: 1, clientId: c.id, title: null, topic: null, targetSeconds: null, videoMode: null, status: 'planned' });
  });

  it('a legacy row attaches to the newest video; version numbers are per video', async () => {
    const ws = await prisma.workspace.create({ data: { name: wsName() } });
    const c = await prisma.client.create({ data: { workspaceId: ws.id, name: 'Devesh' } });
    const p = await prisma.project.create({ data: { workspaceId: ws.id, clientId: c.id, title: 'Stream' } });
    const v1 = await prisma.video.create({ data: { workspaceId: ws.id, projectId: p.id, clientId: c.id, seq: 1 } });
    await prisma.script.create({ data: { workspaceId: ws.id, projectId: p.id, videoId: v1.id, version: 1, language: 'en', title: 't', hook: 'h', body: 'b', cta: 'c', scenes: [], estDurationMs: 1, targetMs: 1, source: 'generated' } });
    const v2 = await prisma.video.create({ data: { workspaceId: ws.id, projectId: p.id, clientId: c.id, seq: 2, origin: 'schedule', slotAt: new Date('2026-12-01T03:30:00Z') } });
    const [row] = await legacyScript(ws.id, p.id, 1); // version 1 again: allowed, it is another video
    expect(row!.video_id).toBe(v2.id);
    await expect(legacyScript(ws.id, p.id, 1)).rejects.toThrow(); // but not twice for the same video
    // Content ideas are a project-level backlog: never auto-claimed.
    const idea = await prisma.contentIdea.create({ data: { workspaceId: ws.id, projectId: p.id, setVersion: 1, rank: 1, hook: 'h', angle: 'a', format: 'f', whyNow: 'w', score: 1, source: {}, sourceKey: randomUUID() } });
    expect(idea.videoId).toBeNull();
  });

  it('one video per slot: a second video at the same slot is refused', async () => {
    const ws = await prisma.workspace.create({ data: { name: wsName() } });
    const c = await prisma.client.create({ data: { workspaceId: ws.id, name: 'X' } });
    const p = await prisma.project.create({ data: { workspaceId: ws.id, clientId: c.id, title: 'Slots' } });
    const slotAt = new Date('2026-12-01T07:30:00Z');
    await prisma.video.create({ data: { workspaceId: ws.id, projectId: p.id, clientId: c.id, seq: 2, slotAt } });
    await expect(prisma.video.create({ data: { workspaceId: ws.id, projectId: p.id, clientId: c.id, seq: 3, slotAt } })).rejects.toMatchObject({ code: 'P2002' });
  });
});
