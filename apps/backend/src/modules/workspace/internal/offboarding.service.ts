// G5 (docs/22), NFR-PRV-04: client offboarding. "Export and delete all client data within 30 days of a request."
//
// 1. An admin requests it: a request row with a 30-day due date (it outlives the client as the record).
// 2. A worker tick exports: one zip with every record of the client as JSON (secret columns left out) and every
//    stored file (renders, clips, images, voice, uploads, logos), plus a README. The zip is a media asset of kind
//    "export", downloadable by signed URL.
// 3. The admin deletes, typing the client's name: refused while a run or an upload is in progress, and refused if
//    the client's data changed since the export (nothing is deleted that the client did not receive). Rows go in one
//    transaction, children first (order from the live foreign keys, like the workspace purge), then the stored files
//    no remaining asset uses. The AI usage ledger is KEPT for billing but unlinked from the deleted runs.
//
// The client is found through the link columns every table already has (client_id, project_id, video_id, run_id…),
// so a table added later is covered without changes here; the schema lint (NFR-SCL-04) keeps workspace_id everywhere.
import { Inject, Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ACTIVE_RUN_STATUSES, type ClientOffboardingView, type WorkspaceExportView } from '@cf/shared';
import { config, runsWorker } from '../../../platform/config';
import { PeriodicJobs } from '../../../platform/scheduler';
import { AppError, Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { buildZip, type ZipEntry } from '../../../platform/zip';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';

type SetName = 'clients' | 'projects' | 'videos' | 'runs' | 'steps' | 'tasks' | 'storyboards' | 'scripts' | 'approvals' | 'posts' | 'accounts' | 'versions' | 'assets';
type Sets = Record<SetName, string[]>;

/** Link column → the id set it points into. */
const LINKS: Record<string, SetName> = {
  client_id: 'clients', project_id: 'projects', video_id: 'videos', run_id: 'runs', step_id: 'steps', task_id: 'tasks',
  storyboard_id: 'storyboards', script_id: 'scripts', approval_id: 'approvals', post_id: 'posts', account_id: 'accounts',
  media_version_id: 'versions', asset_id: 'assets',
};
/** The table whose own `id` makes up each set. */
const ENTITY: Record<SetName, string> = {
  clients: 'clients', projects: 'projects', videos: 'videos', runs: 'workflow_runs', steps: 'workflow_steps', tasks: 'step_tasks',
  storyboards: 'storyboards', scripts: 'scripts', approvals: 'approvals', posts: 'posts', accounts: 'social_accounts',
  versions: 'media_versions', assets: 'media_assets',
};
/** Kept (financial ledger), only unlinked from the deleted rows. */
const UNLINK_ONLY: Record<string, string[]> = { ai_usage: ['run_id', 'step_id', 'task_id'] };
/** Not client data. The OAuth tables' client_id is the connecting app (RFC 6749), not a CreatorFlow client. */
const SKIP = new Set(['client_offboardings', 'audit_logs', 'invoices', 'subscriptions', 'oauth_clients', 'oauth_grants', 'oauth_codes', 'oauth_tokens']);
/** Columns never written into an export (encrypted tokens, hashes, keys). */
const SECRET = /(_enc|_hash|secret|password|token)$/;
const DAY = 86_400_000;

interface TableInfo { name: string; links: string[]; hasWorkspace: boolean }

@Injectable()
export class OffboardingService implements OnApplicationBootstrap, OnModuleDestroy {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private timer?: NodeJS.Timeout;
  private running = false;
  private tables: TableInfo[] | null = null;
  private order: string[] | null = null;

  constructor(private readonly prisma: PrismaService, private readonly media: MediaService, private readonly audit: AuditService) {}

  onApplicationBootstrap() {
    if (!runsWorker || config.NODE_ENV === 'test') return; // tests call processPending() directly
    this.periodic.every('offboarding.tick', config.OFFBOARDING_TICK_MS, () => this.tick());
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try { await this.processPending(); } catch (e) { logger.warn({ err: (e as Error).message }, 'offboarding tick failed'); } finally { this.running = false; }
  }

  // ───────────────────────── request, view, cancel ─────────────────────────

  /** `exportOnly` (docs/35 G36): "Export data" for a client you keep: the same zip, no deletion and no due date. */
  async request(a: AuthContext, clientId: string, exportOnly = false): Promise<ClientOffboardingView> {
    const client = await this.prisma.client.findFirst({ where: { id: clientId, workspaceId: a.workspaceId } });
    if (!client) throw Errors.notFound('Client');
    const open = await this.prisma.clientOffboarding.findFirst({ where: { clientId, exportOnly, status: exportOnly ? 'exporting' : { in: ['exporting', 'ready'] } } });
    if (open) return this.view(open);
    const now = new Date();
    const row = await this.prisma.clientOffboarding.create({
      data: { workspaceId: a.workspaceId, clientId, clientName: client.name, requestedBy: a.userId, requestedAt: now, dueAt: new Date(now.getTime() + config.OFFBOARDING_DAYS * DAY), exportOnly },
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: exportOnly ? 'client.export_requested' : 'client.offboarding_requested', targetType: 'client', targetId: clientId, after: exportOnly ? {} : { dueAt: row.dueAt.toISOString() }, ip: a.ip });
    return this.view(row);
  }

  // ───────────────────────── workspace-wide export (docs/35 G36) ─────────────────────────

  async requestWorkspaceExport(a: AuthContext): Promise<WorkspaceExportView> {
    const open = await this.prisma.workspaceExport.findFirst({ where: { workspaceId: a.workspaceId, status: 'exporting' } });
    if (open) return this.workspaceExportView(open);
    const row = await this.prisma.workspaceExport.create({ data: { workspaceId: a.workspaceId, requestedBy: a.userId } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'workspace.export_requested', targetType: 'workspace', targetId: a.workspaceId, ip: a.ip });
    return this.workspaceExportView(row);
  }

  async latestWorkspaceExport(a: AuthContext): Promise<WorkspaceExportView | null> {
    const row = await this.prisma.workspaceExport.findFirst({ where: { workspaceId: a.workspaceId }, orderBy: { requestedAt: 'desc' } });
    return row ? this.workspaceExportView(row) : null;
  }

  private async workspaceExportView(r: { id: string; status: string; requestedAt: Date; finishedAt: Date | null; assetId: string | null; bytes: number | null; counts: unknown; error: string | null }): Promise<WorkspaceExportView> {
    const asset = r.assetId && r.status === 'ready' ? await this.prisma.mediaAsset.findUnique({ where: { id: r.assetId }, select: { id: true } }) : null;
    return {
      id: r.id, status: r.status as WorkspaceExportView['status'], requestedAt: r.requestedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
      export: asset ? { url: this.media.fileUrl(asset.id), bytes: r.bytes ?? 0 } : null, counts: (r.counts as Record<string, number> | null) ?? null, error: r.error,
    };
  }

  /**
   * Every record of the workspace (each table with a workspace_id), secret columns left out, plus a list of the stored
   * files. The files themselves come with each client's export: a whole workspace of video would not fit in one zip.
   */
  async exportWorkspace(id: string) {
    const r = await this.prisma.workspaceExport.findUniqueOrThrow({ where: { id } });
    const tables = await this.prisma.$queryRaw<{ table_name: string }[]>`
      SELECT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = current_schema() AND c.column_name = 'workspace_id'
        AND NOT EXISTS (SELECT 1 FROM pg_class pc JOIN pg_namespace pn ON pn.oid = pc.relnamespace WHERE pn.nspname = c.table_schema AND pc.relname = c.table_name AND pc.relispartition)
      ORDER BY c.table_name`;
    const entries: ZipEntry[] = [];
    const counts: Record<string, number> = {};
    for (const { table_name: t } of tables) {
      if (t === '_prisma_migrations' || t === 'workspace_exports' || t === 'sessions') continue;
      const rows = (await this.prisma.$queryRawUnsafe<{ j: Record<string, unknown> }[]>(`SELECT row_to_json(x) AS j FROM "${t}" x WHERE workspace_id = $1::uuid`, r.workspaceId)).map((x) => x.j);
      if (!rows.length) continue;
      const clean = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => !SECRET.test(k))));
      entries.push({ name: `records/${t}.json`, data: Buffer.from(JSON.stringify(clean, null, 2), 'utf8'), compress: true });
      counts[t] = rows.length;
    }
    const ws = await this.prisma.workspace.findUniqueOrThrow({ where: { id: r.workspaceId }, select: { name: true } });
    entries.unshift({ name: 'README.txt', compress: true, data: Buffer.from([
      `CreatorFlow export of workspace "${ws.name}" (${r.workspaceId})`,
      `Made ${new Date().toISOString()}.`,
      '',
      'records/<table>.json  every record of the workspace, one JSON array per table.',
      '                      Encrypted tokens, hashes and keys are left out on purpose.',
      'Files (renders, clips, images, voice, uploads) are listed in records/media_assets.json. To download them,',
      'use "Export data" on each client: that zip carries the client\'s files.',
      '',
      `Rows: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}.`,
    ].join('\n'), 'utf8') });
    const zip = buildZip(entries);
    const asset = await this.media.put({ workspaceId: r.workspaceId, kind: 'export', body: zip, mime: 'application/zip', idempotencyKey: `workspace-export:${r.id}` });
    await this.prisma.workspaceExport.update({ where: { id: r.id }, data: { status: 'ready', finishedAt: new Date(), assetId: asset.id, bytes: zip.length, counts, error: null } });
    await this.audit.record({ workspaceId: r.workspaceId, actorKind: 'system', action: 'workspace.exported', targetType: 'workspace', targetId: r.workspaceId, after: { bytes: zip.length, counts } });
  }

  async latest(a: AuthContext, clientId: string): Promise<ClientOffboardingView | null> {
    const row = await this.prisma.clientOffboarding.findFirst({ where: { clientId, workspaceId: a.workspaceId, exportOnly: false }, orderBy: { requestedAt: 'desc' } });
    return row ? this.view(row) : null;
  }

  /** docs/35 G36: the client's latest "Export data" (no deletion). */
  async latestExport(a: AuthContext, clientId: string): Promise<ClientOffboardingView | null> {
    const row = await this.prisma.clientOffboarding.findFirst({ where: { clientId, workspaceId: a.workspaceId, exportOnly: true }, orderBy: { requestedAt: 'desc' } });
    return row ? this.view(row) : null;
  }

  async cancel(a: AuthContext, clientId: string): Promise<ClientOffboardingView> {
    const row = await this.prisma.clientOffboarding.findFirst({ where: { clientId, workspaceId: a.workspaceId, exportOnly: false, status: { in: ['exporting', 'ready', 'failed'] } }, orderBy: { requestedAt: 'desc' } });
    if (!row) throw Errors.notFound('Open offboarding');
    const done = await this.prisma.clientOffboarding.update({ where: { id: row.id }, data: { status: 'cancelled' } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client.offboarding_cancelled', targetType: 'client', targetId: clientId, ip: a.ip });
    return this.view(done);
  }

  private async view(r: { id: string; clientId: string; clientName: string; status: string; requestedAt: Date; dueAt: Date; exportedAt: Date | null; deletedAt: Date | null; exportAssetId: string | null; exportBytes: number | null; counts: unknown; error: string | null; exportOnly?: boolean }): Promise<ClientOffboardingView> {
    const asset = r.exportAssetId && (r.status === 'ready' || r.status === 'deleted') ? await this.prisma.mediaAsset.findUnique({ where: { id: r.exportAssetId }, select: { id: true } }) : null;
    return {
      id: r.id, clientId: r.clientId, clientName: r.clientName, status: r.status as ClientOffboardingView['status'],
      requestedAt: r.requestedAt.toISOString(), dueAt: r.dueAt.toISOString(), exportedAt: r.exportedAt?.toISOString() ?? null, deletedAt: r.deletedAt?.toISOString() ?? null,
      export: asset ? { url: this.media.fileUrl(asset.id), bytes: r.exportBytes ?? 0 } : null,
      counts: (r.counts as Record<string, number> | null) ?? null, error: r.error, exportOnly: r.exportOnly,
    };
  }

  // ───────────────────────── finding the client's rows ─────────────────────────

  /** Tables with a link column (or an entity table), learned once from the live schema. */
  private async tableInfo(): Promise<TableInfo[]> {
    if (this.tables) return this.tables;
    const cols = await this.prisma.$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT c.table_name, c.column_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = current_schema()
        -- A partitioned table's monthly children show up as BASE TABLEs too: read through the parent only.
        AND NOT EXISTS (SELECT 1 FROM pg_class pc JOIN pg_namespace pn ON pn.oid = pc.relnamespace WHERE pn.nspname = c.table_schema AND pc.relname = c.table_name AND pc.relispartition)`;
    const by = new Map<string, Set<string>>();
    for (const c of cols) (by.get(c.table_name) ?? by.set(c.table_name, new Set()).get(c.table_name)!).add(c.column_name);
    const entityTables = new Set(Object.values(ENTITY));
    this.tables = [...by.entries()]
      .filter(([name]) => !SKIP.has(name) && name !== '_prisma_migrations')
      .map(([name, set]) => ({ name, links: Object.keys(LINKS).filter((l) => set.has(l)), hasWorkspace: set.has('workspace_id') }))
      .filter((t) => t.links.length > 0 || entityTables.has(t.name));
    return this.tables;
  }

  /** Children before parents among the tables involved (from the live foreign keys). */
  private async deleteOrder(): Promise<string[]> {
    if (this.order) return this.order;
    const tables = (await this.tableInfo()).map((t) => t.name);
    const edges = await this.prisma.$queryRaw<{ child: string; parent: string }[]>`
      SELECT cl.relname AS child, pcl.relname AS parent FROM pg_constraint co
      JOIN pg_class cl ON cl.oid = co.conrelid JOIN pg_class pcl ON pcl.oid = co.confrelid
      WHERE co.contype = 'f'`;
    const remaining = new Set(tables);
    const order: string[] = [];
    while (remaining.size) {
      const pick = [...remaining].filter((t) => !edges.some((e) => e.parent === t && e.child !== t && remaining.has(e.child)));
      if (!pick.length) throw new Error(`foreign key cycle among: ${[...remaining].join(', ')}`);
      for (const t of pick) { order.push(t); remaining.delete(t); }
    }
    this.order = order;
    return order;
  }

  private async collect(ws: string, clientId: string): Promise<Sets> {
    const ids = async (sql: string, ...params: unknown[]) => (await this.prisma.$queryRawUnsafe<{ id: string }[]>(sql, ...params)).map((r) => r.id);
    const projects = await ids(`SELECT id FROM projects WHERE workspace_id = $1::uuid AND client_id = $2::uuid`, ws, clientId);
    const videos = await ids(`SELECT id FROM videos WHERE workspace_id = $1::uuid AND (client_id = $2::uuid OR project_id = ANY($3::uuid[]))`, ws, clientId, projects);
    const runs = await ids(`SELECT id FROM workflow_runs WHERE workspace_id = $1::uuid AND (project_id = ANY($2::uuid[]) OR video_id = ANY($3::uuid[]))`, ws, projects, videos);
    const byPV = (table: string) => ids(`SELECT id FROM ${table} WHERE workspace_id = $1::uuid AND (project_id = ANY($2::uuid[]) OR video_id = ANY($3::uuid[]))`, ws, projects, videos);
    const brandLogos = await ids(`SELECT logo_asset_id AS id FROM brand_kits WHERE workspace_id = $1::uuid AND client_id = $2::uuid AND logo_asset_id IS NOT NULL`, ws, clientId);
    return {
      clients: [clientId], projects, videos, runs,
      steps: await ids(`SELECT id FROM workflow_steps WHERE workspace_id = $1::uuid AND run_id = ANY($2::uuid[])`, ws, runs),
      tasks: await ids(`SELECT id FROM step_tasks WHERE workspace_id = $1::uuid AND run_id = ANY($2::uuid[])`, ws, runs),
      storyboards: await byPV('storyboards'), scripts: await byPV('scripts'), approvals: await byPV('approvals'), versions: await byPV('media_versions'),
      posts: await ids(`SELECT id FROM posts WHERE workspace_id = $1::uuid AND (client_id = $2::uuid OR project_id = ANY($3::uuid[]))`, ws, clientId, projects),
      accounts: await ids(`SELECT id FROM social_accounts WHERE workspace_id = $1::uuid AND client_id = $2::uuid`, ws, clientId),
      assets: [...new Set([
        ...(await ids(`SELECT id FROM media_assets WHERE workspace_id = $1::uuid AND (project_id = ANY($2::uuid[]) OR video_id = ANY($3::uuid[]) OR run_id = ANY($4::uuid[]))`, ws, projects, videos, runs)),
        ...brandLogos,
      ])],
    };
  }

  /** WHERE clause + params selecting a table's rows that belong to the client. */
  private where(t: TableInfo, ws: string, sets: Sets): { sql: string; params: unknown[] } {
    const params: unknown[] = [];
    const ors: string[] = [];
    for (const l of t.links) { params.push(sets[LINKS[l]!]); ors.push(`"${l}" = ANY($${params.length}::uuid[])`); }
    const own = (Object.entries(ENTITY) as [SetName, string][]).find(([, table]) => table === t.name)?.[0];
    if (own) { params.push(sets[own]); ors.push(`id = ANY($${params.length}::uuid[])`); }
    if (!ors.length) return { sql: 'false', params };
    let sql = `(${ors.join(' OR ')})`;
    if (t.hasWorkspace) { params.push(ws); sql = `workspace_id = $${params.length}::uuid AND ${sql}`; }
    return { sql, params };
  }

  private async counts(ws: string, sets: Sets): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const t of await this.tableInfo()) {
      if (UNLINK_ONLY[t.name]) continue;
      const { sql, params } = this.where(t, ws, sets);
      const [{ n }] = await this.prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${t.name}" WHERE ${sql}`, ...params);
      if (n) out[t.name] = n;
    }
    return out;
  }

  // ───────────────────────── export ─────────────────────────

  /** Exports every request waiting for one. Returns how many were exported. */
  async processPending(): Promise<number> {
    const due = await this.prisma.clientOffboarding.findMany({ where: { status: 'exporting' }, orderBy: { requestedAt: 'asc' }, take: 5 });
    let n = 0;
    for (const r of due) {
      try {
        await this.export(r.id);
        n++;
      } catch (e) {
        logger.warn({ err: (e as Error).message, offboardingId: r.id }, 'client export failed');
        await this.prisma.clientOffboarding.update({ where: { id: r.id }, data: { status: 'failed', error: (e as Error).message.slice(0, 500) } });
      }
    }
    for (const w of await this.prisma.workspaceExport.findMany({ where: { status: 'exporting' }, orderBy: { requestedAt: 'asc' }, take: 2 })) {
      try {
        await this.exportWorkspace(w.id);
        n++;
      } catch (e) {
        logger.warn({ err: (e as Error).message, workspaceExportId: w.id }, 'workspace export failed');
        await this.prisma.workspaceExport.update({ where: { id: w.id }, data: { status: 'failed', error: (e as Error).message.slice(0, 500) } });
      }
    }
    return n;
  }

  private async export(id: string) {
    const r = await this.prisma.clientOffboarding.findUniqueOrThrow({ where: { id } });
    const client = await this.prisma.client.findFirst({ where: { id: r.clientId, workspaceId: r.workspaceId } });
    if (!client) throw new Error('The client no longer exists.');
    const sets = await this.collect(r.workspaceId, r.clientId);
    const entries: ZipEntry[] = [];
    const counts: Record<string, number> = {};
    for (const t of await this.tableInfo()) {
      if (UNLINK_ONLY[t.name]) continue;
      const { sql, params } = this.where(t, r.workspaceId, sets);
      const rows = (await this.prisma.$queryRawUnsafe<{ j: Record<string, unknown> }[]>(`SELECT row_to_json(x) AS j FROM "${t.name}" x WHERE ${sql}`, ...params)).map((x) => x.j);
      if (!rows.length) continue;
      const clean = rows.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => !SECRET.test(k))));
      entries.push({ name: `records/${t.name}.json`, data: Buffer.from(JSON.stringify(clean, null, 2), 'utf8'), compress: true });
      counts[t.name] = rows.length;
    }
    const assets = await this.prisma.mediaAsset.findMany({ where: { id: { in: sets.assets }, workspaceId: r.workspaceId }, select: { id: true, kind: true, storageKey: true } });
    for (const a of assets) {
      const ext = a.storageKey.split('.').pop() ?? 'bin';
      entries.push({ name: `files/${a.kind}/${a.id}.${ext}`, data: await this.media.getBuffer(a.id) });
    }
    entries.unshift({ name: 'README.txt', compress: true, data: Buffer.from([
      `CreatorFlow export of client "${client.name}" (${client.id})`,
      `Made ${new Date().toISOString()} for the offboarding requested ${r.requestedAt.toISOString()}.`,
      '',
      'records/<table>.json  every record that belongs to this client, one JSON array per table.',
      '                      Encrypted tokens, hashes and keys are left out on purpose.',
      'files/<kind>/<id>.*   every stored file: final renders, scene clips, images, voice tracks, uploads, logos.',
      '                      <id> matches media_assets.json.',
      '',
      `Rows: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}. Files: ${assets.length}.`,
    ].join('\n'), 'utf8') });
    const zip = buildZip(entries);
    const asset = await this.media.put({ workspaceId: r.workspaceId, kind: 'export', body: zip, mime: 'application/zip', idempotencyKey: `offboarding:${r.id}` });
    await this.prisma.clientOffboarding.update({ where: { id: r.id }, data: { status: 'ready', exportedAt: new Date(), exportAssetId: asset.id, exportBytes: zip.length, counts, error: null } });
    await this.audit.record({ workspaceId: r.workspaceId, actorKind: 'system', action: 'client.exported', targetType: 'client', targetId: r.clientId, after: { bytes: zip.length, files: assets.length, counts } });
  }

  // ───────────────────────── delete ─────────────────────────

  async deleteData(a: AuthContext, clientId: string, confirmName: string): Promise<ClientOffboardingView> {
    const r = await this.prisma.clientOffboarding.findFirst({ where: { clientId, workspaceId: a.workspaceId, status: 'ready', exportOnly: false }, orderBy: { requestedAt: 'desc' } });
    if (!r) throw new AppError(409, 'CONFLICT', 'Start "Export and remove" first: deleting is only possible once that export is ready.');
    const client = await this.prisma.client.findFirst({ where: { id: clientId, workspaceId: a.workspaceId } });
    if (!client) throw Errors.notFound('Client');
    if (confirmName.trim() !== client.name.trim()) throw new AppError(400, 'VALIDATION_FAILED', 'Type the client\'s name exactly to confirm.');
    const ws = a.workspaceId;
    const sets = await this.collect(ws, clientId);
    const active = await this.prisma.workflowRun.count({ where: { id: { in: sets.runs }, status: { in: ACTIVE_RUN_STATUSES } } });
    if (active) throw new AppError(409, 'CONFLICT', `${active} run(s) of this client are still active. Stop them first.`);
    const uploading = await this.prisma.post.count({ where: { id: { in: sets.posts }, status: { in: ['uploading', 'processing'] } } });
    if (uploading) throw new AppError(409, 'CONFLICT', `${uploading} post(s) of this client are being uploaded right now. Try again in a few minutes.`);
    // Nothing is deleted that the client did not receive: the data must be what was exported.
    const now = await this.counts(ws, sets);
    const before = (r.counts as Record<string, number> | null) ?? {};
    const changed = [...new Set([...Object.keys(now), ...Object.keys(before)])].filter((k) => (now[k] ?? 0) !== (before[k] ?? 0));
    if (changed.length) {
      await this.prisma.clientOffboarding.update({ where: { id: r.id }, data: { status: 'exporting', exportedAt: null, error: null } });
      throw new AppError(409, 'CONFLICT', `The client's data changed since the export (${changed.join(', ')}). A fresh export has started; delete once it is ready.`);
    }

    const keys = (await this.prisma.mediaAsset.findMany({ where: { id: { in: sets.assets }, workspaceId: ws }, select: { storageKey: true } })).map((x) => x.storageKey);
    const order = await this.deleteOrder();
    const info = new Map((await this.tableInfo()).map((t) => [t.name, t]));
    const removed: Record<string, number> = {};
    await this.prisma.$transaction(async (tx) => {
      for (const [table, cols] of Object.entries(UNLINK_ONLY)) {
        const t = info.get(table);
        if (!t) continue;
        const { sql, params } = this.where(t, ws, sets);
        const n = await tx.$executeRawUnsafe(`UPDATE "${table}" SET ${cols.map((c) => `"${c}" = NULL`).join(', ')} WHERE ${sql}`, ...params);
        if (n) removed[`${table} (kept, unlinked)`] = n;
      }
      // Budgets are keyed by scope (the client's own, and one per run), not by a link column.
      const budgets = await tx.$executeRawUnsafe(
        `DELETE FROM "budgets" WHERE workspace_id = $1::uuid AND ((scope = 'client' AND scope_id = $2::uuid) OR (scope = 'run' AND scope_id = ANY($3::uuid[])))`,
        ws, clientId, sets.runs,
      );
      if (budgets) removed.budgets = budgets;
      for (const table of order) {
        if (UNLINK_ONLY[table]) continue;
        const { sql, params } = this.where(info.get(table)!, ws, sets);
        const n = await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE ${sql}`, ...params);
        if (n) removed[table] = n;
      }
      await tx.clientOffboarding.update({ where: { id: r.id }, data: { status: 'deleted', deletedAt: new Date(), deletedBy: a.userId, counts: removed } });
    }, { timeout: 120_000 });
    const files = await this.media.deleteUnreferencedObjects(ws, keys);
    await this.audit.record({ workspaceId: ws, actorKind: 'user', actorId: a.userId, action: 'client.offboarded', targetType: 'client', targetId: clientId, after: { clientName: client.name, rows: removed, files }, ip: a.ip });
    return this.view(await this.prisma.clientOffboarding.findUniqueOrThrow({ where: { id: r.id } }));
  }
}
