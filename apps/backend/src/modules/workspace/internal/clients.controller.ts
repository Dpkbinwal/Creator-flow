import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Prisma } from '@prisma/client';
import { BrandKitBody, CreateClientBody, DeleteClientDataBody, ListQuery, UpdateClientBody } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { page, parse, requireIfMatch, setEtag } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { ApiKeyAllowed, AuthContext, CurrentAuth, Roles } from '../../auth/public';
import { OffboardingService } from './offboarding.service';
import { EntitlementsService } from '../../billing/public/entitlements';

const LOGO_MIMES = ['image/png', 'image/jpeg', 'image/webp'];

/** Clients and brand kits (docs/09 §2.2). EDT+; every query is scoped to the caller's workspace. */
@Controller('clients')
export class ClientsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
    private readonly offboard: OffboardingService,
  ) {}

  private async find(workspaceId: string, id: string) {
    const c = await this.prisma.client.findFirst({ where: { id, workspaceId } });
    if (!c) throw Errors.notFound('Client'); // also for other workspaces' clients
    return c;
  }

  @ApiKeyAllowed('read')
  @Get()
  async list(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    const { cursor, limit } = parse(ListQuery, q);
    const rows = await this.prisma.client.findMany({
      where: { workspaceId: a.workspaceId, ...(cursor ? { id: { lt: cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: limit + 1,
      include: { _count: { select: { projects: true } } },
    });
    return page(rows, limit);
  }

  @Post()
  async create(@CurrentAuth() a: AuthContext, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const input = parse(CreateClientBody, body);
    const c = await this.prisma.$transaction(async (tx) => {
      await this.entitlements.assert(a.workspaceId, 'client', {}, tx); // Phase C: 402 at 100%; serialised (docs/29 B6)
      const created = await tx.client.create({ data: { ...input, workspaceId: a.workspaceId } });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client.create', targetType: 'client', targetId: created.id, after: created, ip: a.ip }, tx);
      return created;
    });
    res.status(201);
    setEtag(res, c.version);
    return c;
  }

  @ApiKeyAllowed('read')
  @Get(':id')
  async get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const c = await this.find(a.workspaceId, id);
    setEtag(res, c.version);
    return c;
  }

  @Patch(':id')
  async update(
    @CurrentAuth() a: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { archived, lockedNiche, ...input } = parse(UpdateClientBody, body);
    const version = requireIfMatch(ifMatch);
    const before = await this.find(a.workspaceId, id);
    const data = {
      ...input,
      ...(archived === undefined ? {} : { archivedAt: archived ? new Date() : null }),
      // FR-NIC-02: lock (an object) or unlock (null) the client's niche.
      ...(lockedNiche === undefined ? {} : { lockedNiche: lockedNiche === null ? Prisma.DbNull : lockedNiche }),
    };
    const updated = await this.prisma.$transaction(async (tx) => {
      const r = await tx.client.updateMany({ where: { id, workspaceId: a.workspaceId, version }, data: { ...data, version: { increment: 1 } } });
      if (r.count === 0) throw Errors.precondition('This client was changed by someone else. Reload and try again.', { currentVersion: before.version });
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'client.update', targetType: 'client', targetId: id, before, after: { ...data, ...(lockedNiche === undefined ? {} : { lockedNiche }) }, ip: a.ip }, tx);
      return tx.client.findUniqueOrThrow({ where: { id } });
    });
    setEtag(res, updated.version);
    return updated;
  }

  @Get(':id/brand-kit')
  async getBrandKit(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    await this.find(a.workspaceId, id);
    const kit = await this.prisma.brandKit.findUnique({ where: { clientId: id } });
    if (!kit) throw Errors.notFound('Brand kit');
    setEtag(res, kit.version);
    return kit;
  }

  /** Creates the kit if missing; replacing an existing kit requires If-Match. */
  @Put(':id/brand-kit')
  async putBrandKit(
    @CurrentAuth() a: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const input = parse(BrandKitBody, body);
    await this.find(a.workspaceId, id);
    if (input.logoAssetId) {
      // FR-WS-02: the logo must be an image in this workspace (another workspace's asset looks like a missing one).
      const logo = await this.prisma.mediaAsset.findFirst({ where: { id: input.logoAssetId, workspaceId: a.workspaceId }, select: { mime: true } });
      if (!logo) throw Errors.validation([{ path: 'logoAssetId', message: 'Pick a logo from this workspace’s Media Library.' }]);
      if (!LOGO_MIMES.includes(logo.mime)) throw Errors.validation([{ path: 'logoAssetId', message: 'The logo must be a PNG, JPEG or WebP image.' }]);
    }
    const kit = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.brandKit.findUnique({ where: { clientId: id } });
      let result;
      if (!existing) {
        result = await tx.brandKit.create({ data: { ...input, clientId: id, workspaceId: a.workspaceId } });
      } else {
        const version = requireIfMatch(ifMatch);
        const r = await tx.brandKit.updateMany({ where: { clientId: id, version }, data: { ...input, version: { increment: 1 } } });
        if (r.count === 0) throw Errors.precondition('The brand kit was changed by someone else. Reload and try again.', { currentVersion: existing.version });
        result = await tx.brandKit.findUniqueOrThrow({ where: { clientId: id } });
      }
      await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: existing ? 'brand_kit.update' : 'brand_kit.create', targetType: 'client', targetId: id, before: existing, after: input, ip: a.ip }, tx);
      return result;
    });
    setEtag(res, kit.version);
    return kit;
  }

  // ───────────────────────── offboarding (G5, NFR-PRV-04) ─────────────────────────

  /** The client's latest offboarding (or null): status, due date, export download. */
  @Get(':id/offboarding')
  @Roles('admin')
  async offboarding(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.find(a.workspaceId, id);
    return { offboarding: await this.offboard.latest(a, id) };
  }

  /** Start: export everything (records + files) as one zip; delete afterwards, within 30 days. */
  @Post(':id/offboarding')
  @Roles('admin')
  @HttpCode(202)
  async startOffboarding(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.offboard.request(a, id);
  }

  /** Delete all of the client's data. Needs a ready export and the client's name typed back. */
  @Post(':id/offboarding/delete')
  @Roles('admin')
  @HttpCode(200)
  async deleteClientData(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { confirmName } = parse(DeleteClientDataBody, body);
    return this.offboard.deleteData(a, id, confirmName);
  }

  @Delete(':id/offboarding')
  @Roles('admin')
  async cancelOffboarding(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.offboard.cancel(a, id);
  }
}
