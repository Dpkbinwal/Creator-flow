import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../platform/platform.module';
import { currentVia } from '../../../platform/request-context';

export interface AuditEvent {
  workspaceId: string | null;
  actorKind: 'user' | 'system' | 'anonymous' | 'client' | 'platform'; // platform = CreatorFlow staff (Admin Panel, support view)
  actorId?: string | null;
  action: string; // e.g. client.create, auth.login_failed
  targetType?: string;
  targetId?: string;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  /** How it was done (docs/29 §5.1). Defaults to the current request's key or app, if any. */
  via?: string | null;
}

const json = (v: unknown) => (v === undefined || v === null ? Prisma.DbNull : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue));

/** Append-only audit trail (docs/08 §3.8). Pass `tx` to record inside the same transaction as the change. */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(e: AuditEvent, tx?: Prisma.TransactionClient) {
    await (tx ?? this.prisma).auditLog.create({
      data: {
        workspaceId: e.workspaceId,
        actorKind: e.actorKind,
        actorId: e.actorId ?? null,
        action: e.action,
        targetType: e.targetType ?? null,
        targetId: e.targetId ?? null,
        before: json(e.before),
        after: json(e.after),
        ip: e.ip ?? null,
        via: e.via !== undefined ? e.via : currentVia(),
      },
    });
  }
}
