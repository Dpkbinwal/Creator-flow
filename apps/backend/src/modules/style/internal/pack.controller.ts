// docs/27 phases B–C: a project's Style Pack (what the AI read from its style references), its test shots and approval.
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import type { StylePack as StylePackRow } from '@prisma/client';
import { RunStyleTestsBody, StepError, UpdateStylePackBody, type StylePackView } from '@cf/shared';
import { Errors } from '../../../platform/errors';
import { parse } from '../../../platform/http';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import { AuthContext, CurrentAuth } from '../../auth/public';
import { refsKey, StylePackService } from './pack.service';
import { StyleTestService } from './test.service';

export interface StylePackState { latest: StylePackView | null; active: StylePackView | null }

/** A StepError from the services is a state conflict for the client (409 with its message). */
async function conflicts<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof StepError) throw Errors.conflict(e.message);
    throw e;
  }
}

@Controller('projects/:id/style-pack')
export class StylePackController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly packs: StylePackService,
    private readonly tests: StyleTestService,
    private readonly audit: AuditService,
  ) {}

  private async project(a: AuthContext, id: string) {
    const p = await this.prisma.project.findFirst({ where: { id, workspaceId: a.workspaceId }, select: { id: true, status: true } });
    if (!p) throw Errors.notFound('Project');
    return p;
  }

  private async pack(a: AuthContext, id: string, packId: string): Promise<StylePackRow> {
    await this.project(a, id);
    const row = await this.prisma.stylePack.findFirst({ where: { id: packId, projectId: id } });
    if (!row) throw Errors.notFound('Style Pack');
    return row;
  }

  private record(a: AuthContext, projectId: string, action: string, after: Record<string, unknown>) {
    return this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action, targetType: 'project', targetId: projectId, after, ip: a.ip });
  }

  /** The newest pack (being built, draft, failed, or the last one when all are archived) and the approved one, if any. */
  @Get()
  async get(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<StylePackState> {
    await this.project(a, id);
    const key = refsKey(await this.packs.readyRefs(id));
    const latest = (await this.prisma.stylePack.findFirst({ where: { projectId: id, status: { not: 'archived' } }, orderBy: { version: 'desc' } }))
      ?? (await this.prisma.stylePack.findFirst({ where: { projectId: id }, orderBy: { version: 'desc' } }));
    const active = await this.prisma.stylePack.findFirst({ where: { projectId: id, status: 'active' }, orderBy: { version: 'desc' } });
    return { latest: latest ? await this.packs.view(latest, key) : null, active: active ? await this.packs.view(active, key) : null };
  }

  /** Builds a new version from the analysed references (in the background). */
  @Post()
  @HttpCode(202)
  async build(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<StylePackView> {
    const p = await this.project(a, id);
    if (p.status === 'archived') throw Errors.conflict('This project is archived.');
    const row = await conflicts(() => this.packs.queue(a.workspaceId, id, a.userId));
    await this.record(a, id, 'style_pack.build', { stylePackId: row.id, version: row.version });
    return this.packs.view(row);
  }

  /** Edits a draft pack's prompts and settings. */
  @Patch(':packId')
  async update(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('packId', ParseUUIDPipe) packId: string, @Body() body: unknown): Promise<StylePackView> {
    const input = parse(UpdateStylePackBody, body);
    const row = await this.pack(a, id, packId);
    if (row.status !== 'draft' || !row.pack) throw Errors.conflict('Only a draft Style Pack can be edited.');
    const next = await this.packs.edit(row, a.userId, input);
    await this.record(a, id, 'style_pack.edit', { stylePackId: row.id, fields: Object.keys(input) });
    return this.packs.view(next);
  }

  /** docs/27 phase C: makes 3 test stills + a short clip (and the character sheet) for a sample sentence. */
  @Post(':packId/test-shots')
  @HttpCode(202)
  async testShots(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('packId', ParseUUIDPipe) packId: string, @Body() body: unknown): Promise<StylePackView> {
    const input = parse(RunStyleTestsBody, body ?? {});
    const row = await this.pack(a, id, packId);
    const next = await conflicts(() => this.tests.queue(row, input));
    await this.record(a, id, 'style_pack.test_shots', { stylePackId: row.id, round: (next.testRequest as { round?: number } | null)?.round ?? null, newCharacter: !!input.newCharacter });
    return this.packs.view(next);
  }

  /** docs/27 phase C: the draft becomes the project's active look (the previous one is archived). */
  @Post(':packId/approve')
  async approve(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('packId', ParseUUIDPipe) packId: string): Promise<StylePackView> {
    const row = await this.pack(a, id, packId);
    const next = await conflicts(() => this.packs.approve(row, a.userId));
    await this.record(a, id, 'style_pack.approve', { stylePackId: row.id, version: row.version, testedRound: (row.tests as { round?: number } | null)?.round ?? null });
    return this.packs.view(next);
  }

  /** Turns the active pack off: new videos use the brand kit and defaults again. */
  @Post(':packId/retire')
  async retire(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('packId', ParseUUIDPipe) packId: string): Promise<StylePackView> {
    const row = await this.pack(a, id, packId);
    const next = await conflicts(() => this.packs.retire(row));
    await this.record(a, id, 'style_pack.retire', { stylePackId: row.id, version: row.version });
    return this.packs.view(next);
  }

  /** A new draft with the same content as an approved or older pack (no AI call). */
  @Post(':packId/copy')
  async copy(@CurrentAuth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('packId', ParseUUIDPipe) packId: string): Promise<StylePackView> {
    const row = await this.pack(a, id, packId);
    const next = await conflicts(() => this.packs.copyToDraft(row, a.userId));
    await this.record(a, id, 'style_pack.copy', { from: row.id, stylePackId: next.id, version: next.version });
    return this.packs.view(next);
  }
}
