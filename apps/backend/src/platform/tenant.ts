// docs/29 §4.3 tenant isolation: a Prisma client extension that scopes every query on a tenant model (a model with a
// `workspaceId` column) to one workspace. Reads, counts, updates and deletes get `workspaceId` added to their filter;
// creates get it set; a filter or row naming a different workspace is refused outright (a bug, never data). Use
// `prisma.tenant(workspaceId)` wherever a request acts for one workspace, so a forgotten filter cannot leak rows.
// Not covered: raw SQL and nested relation writes (connect/create inside another model's data); keep those explicit.
import { Prisma } from '@prisma/client';

/** Prisma model names that carry a workspaceId column (from the generated schema, so new tables are included). */
export const TENANT_MODELS: ReadonlySet<string> = new Set(
  Prisma.dmmf.datamodel.models.filter((m) => m.fields.some((f) => f.name === 'workspaceId')).map((m) => m.name),
);

/** Operations whose `where` takes a unique selector: the workspace is added beside it (Prisma ≥ 5). */
const UNIQUE_WHERE = new Set(['findUnique', 'findUniqueOrThrow', 'update', 'delete', 'upsert']);
/** Operations with an ordinary filter: the workspace is AND-ed onto it. */
const FILTER_WHERE = new Set(['findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy', 'updateMany', 'updateManyAndReturn', 'deleteMany']);
const CREATES = new Set(['create', 'createMany', 'createManyAndReturn']);

export class TenantViolation extends Error {
  constructor(model: string, operation: string, detail: string) {
    super(`Tenant guard: ${model}.${operation} ${detail}`);
    this.name = 'TenantViolation';
  }
}

type Row = Record<string, unknown>;

export function tenantExtension(workspaceId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(workspaceId)) throw new TenantViolation('*', 'tenant', `needs a workspace id, got "${workspaceId}"`);
  return Prisma.defineExtension({
    name: 'tenant',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model)) return query(args);
          const a = { ...((args ?? {}) as Row) };
          const own = (data: Row, where: string): Row => {
            const rel = (data.workspace as { connect?: { id?: string } } | undefined)?.connect?.id;
            if (rel !== undefined) {
              if (rel !== workspaceId) throw new TenantViolation(model, operation, `${where} connects workspace ${rel}`);
              return data;
            }
            if (data.workspaceId !== undefined && data.workspaceId !== workspaceId) throw new TenantViolation(model, operation, `${where} names workspace ${String(data.workspaceId)}`);
            return { ...data, workspaceId };
          };
          const checkMove = (data: unknown) => {
            if (data && typeof data === 'object' && 'workspaceId' in data && (data as Row).workspaceId !== workspaceId) {
              throw new TenantViolation(model, operation, 'would move a row to another workspace');
            }
          };
          const where = (a.where ?? {}) as Row;
          if (UNIQUE_WHERE.has(operation)) {
            if (where.workspaceId !== undefined && where.workspaceId !== workspaceId) throw new TenantViolation(model, operation, 'filters on another workspace');
            a.where = { ...where, workspaceId };
          } else if (FILTER_WHERE.has(operation)) {
            a.where = Object.keys(where).length ? { AND: [where, { workspaceId }] } : { workspaceId };
          }
          if (CREATES.has(operation)) a.data = Array.isArray(a.data) ? (a.data as Row[]).map((d) => own(d, 'data')) : own(a.data as Row, 'data');
          if (operation === 'upsert') { a.create = own(a.create as Row, 'create'); checkMove(a.update); }
          if (operation === 'update' || operation === 'updateMany' || operation === 'updateManyAndReturn') checkMove(a.data);
          return query(a as typeof args);
        },
      },
    },
  });
}

/** A tenant-scoped transaction passed to code that takes a plain transaction (audit): same API, extension kept. */
export const plainTx = (tx: unknown) => tx as Prisma.TransactionClient;
