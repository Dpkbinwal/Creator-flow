// docs/27 phase D: the project's active (approved) Style Pack, as generation steps read it.
import { Injectable } from '@nestjs/common';
import type { StylePack } from '@cf/shared';
import { PrismaService } from '../../../platform/platform.module';
import type { ActiveLook } from './look';

@Injectable()
export class StyleLookService {
  constructor(private readonly prisma: PrismaService) {}

  /** The approved pack new generations follow, or null (brand kit and defaults). Read when each step runs. */
  async active(projectId: string): Promise<ActiveLook | null> {
    const p = await this.prisma.stylePack.findFirst({
      where: { projectId, status: 'active' }, orderBy: { version: 'desc' },
      select: { id: true, version: true, pack: true, characterSheetAssetId: true, characterSheetBrief: true },
    });
    if (!p?.pack) return null;
    return { id: p.id, version: p.version, pack: p.pack as unknown as StylePack, characterSheetAssetId: p.characterSheetAssetId, characterSheetBrief: p.characterSheetBrief };
  }
}
