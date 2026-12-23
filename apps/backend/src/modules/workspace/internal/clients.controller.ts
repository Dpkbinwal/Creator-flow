import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { BrandKitBody, CreateClientBody, DeleteClientDataBody, ListQuery, UpdateClientBody } from '@cf/shared';
import { parse, requireIfMatch, setEtag } from '../../../platform/http';
import { Act, AuthContext, CurrentAuth, Roles } from '../../auth/public';
import { ClientsService } from './clients.service';
import { OffboardingService } from './offboarding.service';

/** Clients and brand kits (docs/09 §2.2). HTTP only: the rules live in ClientsService (docs/29 §5.2). */
@Controller('clients')
export class ClientsController {
  constructor(
    private readonly clients: ClientsService,
    private readonly offboard: OffboardingService,
  ) {}

  @Act('client.read')
  @Get()
  list(@CurrentAuth() a: AuthContext, @Query() q: unknown) {
    return this.clients.list(a, parse(ListQuery, q));
  }

  @Post()
  async create(@CurrentAuth() a: AuthContext, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const c = await this.clients.create(a, parse(CreateClientBody, body));
    res.status(201);
    setEtag(res, c.version);
    return c;
  }

  @Act('client.read')
  @Get(':id')
  async get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const c = await this.clients.get(a, id);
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
    const input = parse(UpdateClientBody, body);
    const c = await this.clients.update(a, id, requireIfMatch(ifMatch), input);
    setEtag(res, c.version);
    return c;
  }

  @Get(':id/brand-kit')
  async getBrandKit(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const kit = await this.clients.brandKit(a, id);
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
    const kit = await this.clients.putBrandKit(a, id, parse(BrandKitBody, body), () => requireIfMatch(ifMatch));
    setEtag(res, kit.version);
    return kit;
  }

  // ───────────────────────── offboarding (G5, NFR-PRV-04) ─────────────────────────

  /** The client's latest offboarding (or null): status, due date, export download. */
  @Get(':id/offboarding')
  @Roles('admin')
  async offboarding(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.clients.find(a.workspaceId, id);
    return { offboarding: await this.offboard.latest(a, id) };
  }

  /** docs/35 G36: "Export data" for a client you keep (same zip, no deletion clock). */
  @Get(':id/export')
  @Roles('admin')
  async latestExport(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.clients.find(a.workspaceId, id);
    return { export: await this.offboard.latestExport(a, id) };
  }

  @Post(':id/export')
  @Roles('admin')
  @HttpCode(202)
  async startExport(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.offboard.request(a, id, true);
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
