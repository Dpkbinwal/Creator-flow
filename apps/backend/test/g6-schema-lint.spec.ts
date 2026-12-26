/**
 * NFR-SCL-04 / BRL-07 (docs/22 G6): every business table carries `workspace_id`, so tenant scoping is possible on
 * every query and the 30-day purge (FR-PLAT-06) finds every row of a workspace. Checked against the REAL migrated
 * database (what ships), not the Prisma schema file. A table without the column must be on the allowlist below with a
 * reason; a new table that forgets it fails this test.
 */
import { PrismaClient } from '@prisma/client';

/** Tables that are deliberately not per workspace, and why. */
const NOT_PER_WORKSPACE: Record<string, string> = {
  users: 'a person can belong to several workspaces (memberships carry workspace_id)',
  workspaces: 'the tenant itself',
  auth_tokens: 'email verification / password reset happen before a workspace is chosen',
  outbox_events: 'internal delivery queue; each payload names its workspace',
  sim_platform_posts: 'the simulated platforms\' own records (like a real platform\'s database)',
  backups: 'machine-wide database backups (platform admins only)',
  restore_drills: 'machine-wide restore drills (platform admins only)',
  data_deletion_requests: 'Meta deletion callbacks identify a person across workspaces',
  email_templates: 'platform-wide email templates edited in Admin → Email templates (docs/25)',
  email_template_versions: 'published history of the platform-wide email templates (docs/25)',
  email_layout: 'one platform-wide brand layout around every email (docs/25)',
  plan_catalog: 'the platform-wide plan catalog edited in Admin → Plans & pricing',
  billing_settings: 'platform-wide trial, GST and seller settings (Admin → Plans & pricing)',
  coupons: 'platform-wide discount codes created by CreatorFlow staff (Admin → Coupons); redemptions are per workspace',
  oauth_clients: 'MCP apps registered once for the whole platform (CIMD / dynamic registration, docs/29 §6.2); consent is per workspace in oauth_grants',
  oauth_codes: 'child of oauth_grants (which carries workspace_id); deleted with it (ON DELETE CASCADE)',
  oauth_tokens: 'child of oauth_grants (which carries workspace_id); deleted with it (ON DELETE CASCADE)',
  claim_evidence: 'child of claims (which carries workspace_id); deleted with it (ON DELETE CASCADE, docs/29 §8.3)',
  support_ticket_messages: 'child of support_tickets (which carries workspace_id); deleted with it (ON DELETE CASCADE, docs/35 G32)',
  _prisma_migrations: 'Prisma\'s own bookkeeping (test database only)',
};

describe('NFR-SCL-04: every business table has workspace_id', () => {
  const prisma = new PrismaClient();
  afterAll(() => prisma.$disconnect());

  it('no table lacks workspace_id unless it is allowlisted with a reason; the allowlist has no stale entries', async () => {
    const tables = await prisma.$queryRaw<{ table_name: string; has_ws: boolean }[]>`
      SELECT t.table_name,
             EXISTS (SELECT 1 FROM information_schema.columns c
                     WHERE c.table_schema = t.table_schema AND c.table_name = t.table_name AND c.column_name = 'workspace_id') AS has_ws
      FROM information_schema.tables t
      WHERE t.table_schema = current_schema() AND t.table_type = 'BASE TABLE'
      ORDER BY t.table_name`;
    expect(tables.length).toBeGreaterThan(40);
    const missing = tables.filter((t) => !t.has_ws && !(t.table_name in NOT_PER_WORKSPACE)).map((t) => t.table_name);
    expect(missing).toEqual([]);
    // An allowlisted table that gained workspace_id (or was dropped) should leave the list.
    const names = new Set(tables.map((t) => t.table_name));
    const stale = Object.keys(NOT_PER_WORKSPACE).filter((n) => n !== '_prisma_migrations' && (!names.has(n) || tables.find((t) => t.table_name === n)!.has_ws));
    expect(stale).toEqual([]);
  });

  it('workspace_id is NOT NULL wherever it exists, except where a row may predate a workspace', async () => {
    const nullable = await prisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND column_name = 'workspace_id' AND is_nullable = 'YES'
      ORDER BY table_name`;
    // Reviewed: audit_logs (a failed login happens before a workspace is known), alerts (system alerts are
    // machine-wide), outbound_messages (verify/reset emails belong to no tenant), sessions (a signed-in person with no
    // workspace yet, or one whose workspaces are all suspended). Anything new must be added here consciously.
    const allowedNullable = new Set(['audit_logs', 'alerts', 'outbound_messages', 'sessions']);
    expect(nullable.map((n) => n.table_name).filter((n) => !allowedNullable.has(n))).toEqual([]);
  });
});
