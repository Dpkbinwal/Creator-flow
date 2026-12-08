// docs/29 §7 V6: the scene asset library. A client's recurring characters, settings and props, each with a description,
// an optional reference image from the Media Library, a fixed seed and a licence note. Storyboard scenes reference
// them (scenes.entity_ids): the storyboard step tags scenes by name when it writes them, the editor can retag any
// scene, and the image step puts each entity's description, reference image and seed into the scene's image request,
// so the same presenter, kitchen or product looks the same across scenes and across videos.
import { Injectable } from '@nestjs/common';
import { Prisma, type SceneEntity } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { matchSceneEntities, type CreateSceneEntityBody, type SceneEntityKind, type SceneEntityView, type UpdateSceneEntityBody } from '@cf/shared';
import type { z } from 'zod';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { MediaService } from '../../media/public';

/** A client's library stays small enough to show on one page and to send with every storyboard. */
export const MAX_ENTITIES_PER_CLIENT = 40;

/** A stable seed per entity, so the same character is drawn from the same noise in every scene that supports seeds. */
export const entitySeed = (id: string) => parseInt(createHash('sha256').update(`entity:${id}`).digest('hex').slice(0, 7), 16);

/** What the pipeline needs about an entity. */
export interface SceneEntityRef { id: string; kind: SceneEntityKind; name: string; aliases: string[]; description: string; referenceAssetId: string | null; seed: number; isDefault: boolean }

@Injectable()
export class SceneLibraryService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly media: MediaService) {}

  private async client(a: AuthContext, clientId: string) {
    const c = await this.prisma.tenant(a.workspaceId).client.findFirst({ where: { id: clientId }, select: { id: true } });
    if (!c) throw Errors.notFound('Client');
  }

  private async entity(a: AuthContext, id: string) {
    const e = await this.prisma.tenant(a.workspaceId).sceneEntity.findFirst({ where: { id, archivedAt: null } });
    if (!e) throw Errors.notFound('Library item');
    return e;
  }

  /** A reference must be an image in this workspace's Media Library. */
  private async checkReference(a: AuthContext, assetId: string | null | undefined) {
    if (!assetId) return;
    const asset = await this.media.findInWorkspace(assetId, a.workspaceId);
    if (!asset) throw Errors.validation([{ path: ['referenceAssetId'], message: 'That file is not in this workspace.' }]);
    if (!asset.mime.startsWith('image/')) throw Errors.validation([{ path: ['referenceAssetId'], message: 'A reference must be an image.' }]);
  }

  private async view(rows: SceneEntity[]): Promise<SceneEntityView[]> {
    if (!rows.length) return [];
    // How many scenes use each entity (any storyboard version).
    const counts = await this.prisma.$queryRaw<{ id: string; n: bigint }[]>(Prisma.sql`
      SELECT e.id::text AS id, count(s.id) AS n
        FROM unnest(${rows.map((r) => r.id)}::uuid[]) AS e(id)
        LEFT JOIN scenes s ON s.entity_ids @> ARRAY[e.id]
       GROUP BY e.id`);
    return rows.map((e) => ({
      id: e.id, clientId: e.clientId, kind: e.kind as SceneEntityKind, name: e.name, aliases: e.aliases, description: e.description,
      referenceAssetId: e.referenceAssetId, referenceUrl: e.referenceAssetId ? this.media.fileUrl(e.referenceAssetId) : null,
      seed: e.seed, licence: e.licence, isDefault: e.isDefault,
      sceneCount: Number(counts.find((c) => c.id === e.id)?.n ?? 0),
      createdAt: e.createdAt.toISOString(), updatedAt: e.updatedAt.toISOString(),
    }));
  }

  async list(a: AuthContext, clientId: string): Promise<{ items: SceneEntityView[] }> {
    await this.client(a, clientId);
    const rows = await this.prisma.tenant(a.workspaceId).sceneEntity.findMany({ where: { clientId, archivedAt: null }, orderBy: [{ kind: 'asc' }, { name: 'asc' }] });
    return { items: await this.view(rows) };
  }

  async create(a: AuthContext, clientId: string, input: z.output<typeof CreateSceneEntityBody>): Promise<SceneEntityView> {
    await this.client(a, clientId);
    const db = this.prisma.tenant(a.workspaceId);
    if ((await db.sceneEntity.count({ where: { clientId, archivedAt: null } })) >= MAX_ENTITIES_PER_CLIENT) {
      throw Errors.validation([{ path: ['name'], message: `A client's library holds up to ${MAX_ENTITIES_PER_CLIENT} items. Archive one first.` }]);
    }
    await this.checkReference(a, input.referenceAssetId);
    const id = randomUUID();
    const row = await this.write(() =>
      this.prisma.$transaction(async (tx) => {
        if (input.isDefault) await tx.sceneEntity.updateMany({ where: { workspaceId: a.workspaceId, clientId, isDefault: true }, data: { isDefault: false } });
        return tx.sceneEntity.create({
          data: {
            id, workspaceId: a.workspaceId, clientId, kind: input.kind, name: input.name, aliases: dedupe(input.aliases), description: input.description,
            referenceAssetId: input.referenceAssetId ?? null, seed: entitySeed(id), licence: input.licence ?? null, isDefault: !!input.isDefault, createdBy: a.userId,
          },
        });
      }),
    );
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'library.entity.create', targetType: 'scene_entity', targetId: row.id, after: { clientId, kind: row.kind, name: row.name }, ip: a.ip });
    return (await this.view([row]))[0]!;
  }

  async update(a: AuthContext, id: string, input: z.output<typeof UpdateSceneEntityBody>): Promise<SceneEntityView> {
    const e = await this.entity(a, id);
    if (input.isDefault && e.kind !== 'character') throw Errors.validation([{ path: ['isDefault'], message: 'Only a character can be the main character.' }]);
    await this.checkReference(a, input.referenceAssetId);
    const row = await this.write(() =>
      this.prisma.$transaction(async (tx) => {
        if (input.isDefault) await tx.sceneEntity.updateMany({ where: { workspaceId: a.workspaceId, clientId: e.clientId, isDefault: true, NOT: { id } }, data: { isDefault: false } });
        return tx.sceneEntity.update({
          where: { id },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.aliases !== undefined ? { aliases: dedupe(input.aliases) } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.referenceAssetId !== undefined ? { referenceAssetId: input.referenceAssetId } : {}),
            ...(input.licence !== undefined ? { licence: input.licence } : {}),
            ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
          },
        });
      }),
    );
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'library.entity.update', targetType: 'scene_entity', targetId: id, before: { name: e.name, description: e.description, referenceAssetId: e.referenceAssetId }, after: input, ip: a.ip });
    return (await this.view([row]))[0]!;
  }

  /** Archived, not deleted: storyboards that used it keep their history; new storyboards no longer see it. */
  async archive(a: AuthContext, id: string): Promise<void> {
    const e = await this.entity(a, id);
    await this.prisma.tenant(a.workspaceId).sceneEntity.update({ where: { id }, data: { archivedAt: new Date(), isDefault: false } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'library.entity.archive', targetType: 'scene_entity', targetId: id, before: { clientId: e.clientId, kind: e.kind, name: e.name }, ip: a.ip });
  }

  // ───────────────────────── for the pipeline ─────────────────────────

  /** The client's live library (what a new storyboard is tagged against). */
  async forClient(workspaceId: string, clientId: string): Promise<SceneEntityRef[]> {
    const rows = await this.prisma.tenant(workspaceId).sceneEntity.findMany({ where: { clientId, archivedAt: null }, orderBy: [{ kind: 'asc' }, { name: 'asc' }] });
    return rows.map(toRef);
  }

  /** Entities by id (archived ones too: an old storyboard still renders the way it was made). */
  async byIds(workspaceId: string, ids: string[]): Promise<SceneEntityRef[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.tenant(workspaceId).sceneEntity.findMany({ where: { id: { in: ids } } });
    return ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is SceneEntity => !!r).map(toRef);
  }

  /** Tags storyboard scenes with the library entities they mention (see matchSceneEntities). */
  tag<S extends { narration?: string; caption?: string; prompt: string; hasCharacter: boolean }>(scenes: S[], library: SceneEntityRef[]): (S & { entityIds: string[] })[] {
    return scenes.map((s) => ({ ...s, entityIds: matchSceneEntities(s, library) }));
  }

  /** Entity ids a scene edit may use: live entities of the scene's own client. */
  async assertUsable(workspaceId: string, clientId: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const n = await this.prisma.tenant(workspaceId).sceneEntity.count({ where: { id: { in: ids }, clientId, archivedAt: null } });
    if (n !== new Set(ids).size) throw Errors.validation([{ path: ['entityIds'], message: 'Some of those library items are not in this client\'s library.' }]);
  }

  private async write<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw Errors.validation([{ path: ['name'], message: 'This client already has one with that name.' }]);
      }
      throw e;
    }
  }
}

const dedupe = (xs: string[]) => [...new Map(xs.map((x) => [x.toLowerCase(), x])).values()];
const toRef = (e: SceneEntity): SceneEntityRef => ({
  id: e.id, kind: e.kind as SceneEntityKind, name: e.name, aliases: e.aliases, description: e.description, referenceAssetId: e.referenceAssetId, seed: e.seed, isDefault: e.isDefault,
});
