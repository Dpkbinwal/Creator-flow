import { Injectable } from '@nestjs/common';
import { Prisma, type BrandKit, type Client } from '@prisma/client';
import type { BrandKitBody, CreateClientBody, ListQuery, UpdateClientBody } from '@cf/shared';
import type { z } from 'zod';
import { Errors } from '../../../platform/errors';
import { page } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { plainTx } from '../../../platform/tenant';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { EntitlementsService } from '../../billing/public/entitlements';

const LOGO_MIMES = ['image/png', 'image/jpeg', 'image/webp'];

/**
 * docs/29 §5.2 application service for clients and brand kits (docs/09 §2.2): the one place their rules live (plan
 * limits on create, optimistic versions, niche lock, the logo must be one of the workspace's images, audit).
 * Controllers, MCP tools and agent tools call it; each method asserts the policy and reads through the tenant guard,
 * so another workspace's client looks like a missing one.
 */
@Injectable()
export class ClientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** The client, or 404 (also for other workspaces' clients). */
  async find(workspaceId: string, id: string): Promise<Client> {
    const c = await this.prisma.tenant(workspaceId).client.findFirst({ where: { id } });
    if (!c) throw Errors.notFound('Client');
    return c;
  }

  async list(a: AuthContext, q: z.infer<typeof ListQuery>) {
    Policy.assert(a, 'client.read');
    const rows = await this.prisma.tenant(a.workspaceId).client.findMany({
      where: q.cursor ? { id: { lt: q.cursor } } : {},
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      include: { _count: { select: { projects: true } } },
    });
    return page(rows, q.limit);
  }

  async get(a: AuthContext, id: string): Promise<Client> {
    Policy.assert(a, 'client.read');
    return this.find(a.workspaceId, id);
  }

  async create(a: AuthContext, input: z.infer<typeof CreateClientBody>): Promise<Client> {
    Policy.assert(a, 'client.create');
    return this.prisma.tenant(a.workspaceId).$transaction(async (tx) => {
      await this.entitlements.assert(a.workspaceId, 'client', {}, plainTx(tx)); // Phase C: 402 at 100%; serialised (docs/29 B6)
      const created = await tx.client.create({ data: { ...input, workspaceId: a.workspaceId } });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client.create', targetType: 'client', targetId: created.id, after: created, ip: a.ip }, plainTx(tx));
      return created;
    });
  }

  /** Optimistic update: `version` is the caller's If-Match; a stale version is a 412. */
  async update(a: AuthContext, id: string, version: number, body: z.infer<typeof UpdateClientBody>): Promise<Client> {
    Policy.assert(a, 'client.update');
    const { archived, lockedNiche, ...input } = body;
    const before = await this.find(a.workspaceId, id);
    const data = {
      ...input,
      ...(archived === undefined ? {} : { archivedAt: archived ? new Date() : null }),
      // FR-NIC-02: lock (an object) or unlock (null) the client's niche.
      ...(lockedNiche === undefined ? {} : { lockedNiche: lockedNiche === null ? Prisma.DbNull : lockedNiche }),
    };
    return this.prisma.tenant(a.workspaceId).$transaction(async (tx) => {
      const r = await tx.client.updateMany({ where: { id, version }, data: { ...data, version: { increment: 1 } } });
      if (r.count === 0) throw Errors.precondition('This client was changed by someone else. Reload and try again.', { currentVersion: before.version });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client.update', targetType: 'client', targetId: id, before, after: { ...data, ...(lockedNiche === undefined ? {} : { lockedNiche }) }, ip: a.ip }, plainTx(tx));
      return tx.client.findUniqueOrThrow({ where: { id } });
    });
  }

  async brandKit(a: AuthContext, clientId: string): Promise<BrandKit> {
    Policy.assert(a, 'client.read');
    await this.find(a.workspaceId, clientId);
    const kit = await this.prisma.tenant(a.workspaceId).brandKit.findFirst({ where: { clientId } });
    if (!kit) throw Errors.notFound('Brand kit');
    return kit;
  }

  /**
   * Creates the kit if missing; replacing an existing kit needs the caller's version (If-Match). `version` is a
   * function so a create never asks for a header it does not need.
   */
  async putBrandKit(a: AuthContext, clientId: string, input: z.infer<typeof BrandKitBody>, version: () => number): Promise<BrandKit> {
    Policy.assert(a, 'brand_kit.edit');
    await this.find(a.workspaceId, clientId);
    const db = this.prisma.tenant(a.workspaceId);
    if (input.logoAssetId) {
      // FR-WS-02: the logo must be an image in this workspace (another workspace's asset looks like a missing one).
      const logo = await db.mediaAsset.findFirst({ where: { id: input.logoAssetId }, select: { mime: true } });
      if (!logo) throw Errors.validation([{ path: 'logoAssetId', message: 'Pick a logo from this workspace’s Media Library.' }]);
      if (!LOGO_MIMES.includes(logo.mime)) throw Errors.validation([{ path: 'logoAssetId', message: 'The logo must be a PNG, JPEG or WebP image.' }]);
    }
    return db.$transaction(async (tx) => {
      const existing = await tx.brandKit.findFirst({ where: { clientId } });
      let result: BrandKit;
      if (!existing) {
        result = await tx.brandKit.create({ data: { ...input, clientId, workspaceId: a.workspaceId } });
      } else {
        const r = await tx.brandKit.updateMany({ where: { clientId, version: version() }, data: { ...input, version: { increment: 1 } } });
        if (r.count === 0) throw Errors.precondition('The brand kit was changed by someone else. Reload and try again.', { currentVersion: existing.version });
        result = await tx.brandKit.findFirstOrThrow({ where: { clientId } });
      }
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: existing ? 'brand_kit.update' : 'brand_kit.create', targetType: 'client', targetId: clientId, before: existing, after: input, ip: a.ip }, plainTx(tx));
      return result;
    });
  }
}
