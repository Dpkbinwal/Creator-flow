// docs/29 §7 V10: the Motion template registry. Built-in presets (the tested HTML builders in presets.ts) are listed
// with their slots and a sample; a workspace template is data: brand tokens + the presets the writer may use, saved as
// versions (every save is a new row). Projects pick a template by key and render with its latest version; the Motion
// step records the version it used. The preview studio renders any preset with any tokens and client brand kit.
import { Injectable } from '@nestjs/common';
import { Prisma, type MotionTemplate } from '@prisma/client';
import { randomUUID } from 'crypto';
import { ALWAYS_FITS, formatSize, MOTION_PRESET_IDS, type BrandTokens, type MotionPresetId, type MotionPresetInfo, type MotionPreview, type MotionTemplateView, type SaveMotionTemplateBody } from '@cf/shared';
import type { z } from 'zod';
import { PreviewMotionBody } from '@cf/shared';
import { brandFont, withBrandFont } from '../../../platform/fonts';
import { Errors } from '../../../platform/errors';
import { PrismaService } from '../../../platform/platform.module';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { Policy } from '../../auth/public';
import type { MotionLook } from '../../style/public';
import { withPreviewDriver, type MotionInput } from './motion';
import { buildPreset, PRESET_GUIDE } from './presets';

export const DEFAULT_PALETTE = { bg: '#14141a', fg: '#f5f3ee', accent: '#7c6cf0' };

/** A sample fill per preset (what the studio previews before anyone types). */
export const PRESET_SAMPLES: Record<MotionPresetId, Record<string, unknown>> = {
  hook: { headline: 'Stop scrolling: this saves an hour', kicker: 'Every single day' },
  kinetic: { lines: ['Small habits', 'build big', 'results'], emphasis: 'big' },
  list_item: { number: 2, total: 5, title: 'Batch your errands', detail: 'One trip on Saturday beats five short ones during the week.' },
  stat: { value: 73, suffix: '%', label: 'of viewers decide in the first 3 seconds' },
  compare: { leftLabel: 'Myth', leftText: 'You need hours a day to get fit', rightLabel: 'Fact', rightText: 'Twenty focused minutes is enough' },
  chat: { title: 'Customer', messages: [{ from: 'them', text: 'Is it really ready in 10 minutes?' }, { from: 'me', text: 'Yes, from box to plate in ten.' }] },
  quote: { quote: 'The best time to start was yesterday. The next best time is now.', by: 'Our founder' },
  sketch: { title: 'How it works', points: ['Pick a plan', 'We deliver weekly', 'Cook in 10 minutes'] },
};

/** Narration that grounds every sample (presets refuse numbers and quotes that the scene does not say). */
const SAMPLE_NARRATION = [
  'Stop scrolling: this saves an hour every single day.',
  'Small habits build big results.',
  'Tip 2: batch your errands. One trip on Saturday beats five short ones during the week.',
  '73% of viewers decide in the first 3 seconds.',
  'Myth: you need hours a day to get fit. Fact: twenty focused minutes is enough.',
  'Is it really ready in 10 minutes? Yes, from box to plate in ten.',
  '"The best time to start was yesterday. The next best time is now."',
  'How it works. Pick a plan. We deliver weekly. Cook in 10 minutes.',
].join(' ');

export interface ResolvedTemplate { key: string; version: number; name: string; tokens: BrandTokens; presets: MotionPresetId[] }

/** Applies template tokens over a palette and look (unset tokens keep the brand kit / approved look). */
export function applyTokens(palette: { bg: string; fg: string; accent: string }, look: MotionLook | null, t: ResolvedTemplate | null): { palette: { bg: string; fg: string; accent: string }; look: MotionLook | null } {
  if (!t) return { palette, look };
  const k = t.tokens;
  const base: MotionLook = look ?? { summary: '', weight: 'black', case: 'mixed', fontClass: 'geometric', easing: 'smooth', energy: null, presets: {} };
  const weights = Object.fromEntries(t.presets.map((p) => [p, look?.presets[p] && look.presets[p]! > 0 ? look.presets[p]! : 1 / t.presets.length]));
  return {
    palette: { bg: k.bg ?? palette.bg, fg: k.fg ?? palette.fg, accent: k.accent ?? palette.accent },
    look: {
      ...base,
      summary: base.summary || `${t.name} template`,
      ...(k.weight ? { weight: k.weight } : {}), ...(k.case ? { case: k.case } : {}), ...(k.fontClass ? { fontClass: k.fontClass } : {}),
      ...(k.easing ? { easing: k.easing } : {}), ...(k.energy ? { energy: k.energy } : {}),
      presets: weights,
    },
  };
}

@Injectable()
export class MotionTemplateService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  presets(): MotionPresetInfo[] {
    return MOTION_PRESET_IDS.map((id) => ({ id, ...PRESET_GUIDE[id], sample: PRESET_SAMPLES[id] }));
  }

  private async latest(workspaceId: string, key: string): Promise<MotionTemplate | null> {
    return this.prisma.tenant(workspaceId).motionTemplate.findFirst({ where: { key, archivedAt: null }, orderBy: { version: 'desc' } });
  }

  private async views(workspaceId: string, rows: MotionTemplate[]): Promise<MotionTemplateView[]> {
    if (!rows.length) return [];
    const keys = rows.map((r) => r.key);
    const versions = await this.prisma.tenant(workspaceId).motionTemplate.groupBy({ by: ['key'], where: { key: { in: keys } }, _count: { _all: true } });
    const projects = await this.prisma.tenant(workspaceId).project.groupBy({ by: ['motionTemplateKey'], where: { motionTemplateKey: { in: keys } }, _count: { _all: true } });
    return rows.map((r) => ({
      id: r.id, key: r.key, version: r.version, name: r.name, description: r.description, tokens: r.tokens as BrandTokens, presets: r.presets as MotionPresetId[],
      createdAt: r.createdAt.toISOString(),
      versions: versions.find((v) => v.key === r.key)?._count._all ?? 1,
      projects: projects.find((p) => p.motionTemplateKey === r.key)?._count._all ?? 0,
    }));
  }

  async list(a: AuthContext): Promise<{ presets: MotionPresetInfo[]; templates: MotionTemplateView[] }> {
    Policy.assert(a, 'motion_template.read');
    // The latest live version of each key.
    const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT DISTINCT ON (key) id FROM motion_templates
       WHERE workspace_id = ${a.workspaceId}::uuid AND archived_at IS NULL
       ORDER BY key, version DESC`);
    const latest = rows.length ? await this.prisma.tenant(a.workspaceId).motionTemplate.findMany({ where: { id: { in: rows.map((r) => r.id) } }, orderBy: { name: 'asc' } }) : [];
    return { presets: this.presets(), templates: await this.views(a.workspaceId, latest) };
  }

  async versions(a: AuthContext, key: string): Promise<{ items: MotionTemplateView[] }> {
    Policy.assert(a, 'motion_template.read');
    const rows = await this.prisma.tenant(a.workspaceId).motionTemplate.findMany({ where: { key }, orderBy: { version: 'desc' } });
    if (!rows.length) throw Errors.notFound('Template');
    return { items: await this.views(a.workspaceId, rows) };
  }

  async create(a: AuthContext, input: SaveMotionTemplateBody & { key?: string }): Promise<MotionTemplateView> {
    Policy.assert(a, 'motion_template.manage');
    const key = input.key ?? slug(input.name);
    if (!/^[a-z0-9][a-z0-9-]{1,38}$/.test(key)) throw Errors.validation([{ path: ['key'], message: 'Use a name with at least two letters or digits.' }]);
    const prior = await this.prisma.tenant(a.workspaceId).motionTemplate.findFirst({ where: { key }, orderBy: { version: 'desc' }, select: { version: true, archivedAt: true } });
    if (prior && !prior.archivedAt) {
      throw Errors.validation([{ path: ['name'], message: 'A template with this name already exists. Open it and save a new version instead.' }]);
    }
    // An archived key comes back as a new version, so old runs still name exactly what they rendered with.
    const version = prior ? prior.version + 1 : 1;
    if (prior) await this.prisma.tenant(a.workspaceId).motionTemplate.updateMany({ where: { key }, data: { archivedAt: null } });
    const row = await this.insert(a, key, version, input);
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'motion_template.create', targetType: 'motion_template', targetId: row.id, after: { key, version, name: input.name }, ip: a.ip });
    return (await this.views(a.workspaceId, [row]))[0]!;
  }

  /** Saves a new version (the old ones stay, so runs that used them can still say exactly what they rendered with). */
  async save(a: AuthContext, key: string, input: SaveMotionTemplateBody): Promise<MotionTemplateView> {
    Policy.assert(a, 'motion_template.manage');
    const current = await this.latest(a.workspaceId, key);
    if (!current) throw Errors.notFound('Template');
    let row: MotionTemplate;
    try {
      row = await this.insert(a, key, current.version + 1, input);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('Someone saved this template at the same time. Reload and try again.');
      throw e;
    }
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'motion_template.save', targetType: 'motion_template', targetId: row.id, before: { version: current.version, tokens: current.tokens, presets: current.presets }, after: { version: row.version, tokens: input.tokens, presets: input.presets }, ip: a.ip });
    return (await this.views(a.workspaceId, [row]))[0]!;
  }

  /** Archives every version; projects that used it go back to the brand kit and look. */
  async archive(a: AuthContext, key: string): Promise<void> {
    Policy.assert(a, 'motion_template.manage');
    const current = await this.latest(a.workspaceId, key);
    if (!current) throw Errors.notFound('Template');
    const db = this.prisma.tenant(a.workspaceId);
    await db.motionTemplate.updateMany({ where: { key, archivedAt: null }, data: { archivedAt: new Date() } });
    const cleared = await db.project.updateMany({ where: { motionTemplateKey: key }, data: { motionTemplateKey: null } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'motion_template.archive', targetType: 'motion_template', targetId: current.id, before: { key, version: current.version }, after: { projectsCleared: cleared.count }, ip: a.ip });
  }

  private insert(a: AuthContext, key: string, version: number, input: SaveMotionTemplateBody) {
    return this.prisma.tenant(a.workspaceId).motionTemplate.create({
      data: { id: randomUUID(), workspaceId: a.workspaceId, key, version, name: input.name, description: input.description ?? null, tokens: input.tokens as Prisma.InputJsonValue, presets: input.presets, createdBy: a.userId },
    });
  }

  /** The template a project renders with (its latest live version), or null. */
  async forProject(workspaceId: string, key: string | null): Promise<ResolvedTemplate | null> {
    if (!key) return null;
    const t = await this.latest(workspaceId, key);
    if (!t) return null;
    const presets = (t.presets as MotionPresetId[]).filter((p) => MOTION_PRESET_IDS.includes(p));
    return { key: t.key, version: t.version, name: t.name, tokens: t.tokens as BrandTokens, presets: presets.some((p) => ALWAYS_FITS.includes(p)) ? presets : [...presets, 'kinetic'] };
  }

  /** The studio preview: one preset rendered with tokens over a client's brand kit, looping in the browser. */
  async preview(a: AuthContext, input: z.output<typeof PreviewMotionBody>): Promise<MotionPreview> {
    Policy.assert(a, 'motion_template.read');
    let palette = { ...DEFAULT_PALETTE };
    let brandName = 'Your brand';
    let font: ReturnType<typeof brandFont> = null;
    if (input.clientId) {
      const c = await this.prisma.tenant(a.workspaceId).client.findFirst({ where: { id: input.clientId }, include: { brandKit: true } });
      if (!c) throw Errors.notFound('Client');
      const colors = (c.brandKit?.colors ?? {}) as Record<string, string>;
      palette = { bg: colors.background ?? colors.bg ?? palette.bg, fg: colors.text ?? colors.fg ?? palette.fg, accent: colors.primary ?? colors.accent ?? palette.accent };
      brandName = c.name;
      font = brandFont((c.brandKit?.fonts as { heading?: string } | null)?.heading);
    }
    const tokens = input.tokens ?? {};
    const applied = applyTokens(palette, null, { key: 'preview', version: 0, name: 'Preview', tokens, presets: [input.preset] });
    const { width, height } = formatSize(input.aspectRatio ?? '9x16', 540, 960);
    const durationS = input.durationS ?? 4;
    const slots = input.slots ?? PRESET_SAMPLES[input.preset];
    const caption = String((slots as { headline?: string; title?: string; label?: string }).headline ?? (slots as { title?: string }).title ?? (slots as { label?: string }).label ?? 'Preview');
    const words = SAMPLE_NARRATION.split(/\s+/).slice(0, 40).map((w, k) => ({ w, s: (k * durationS) / 40, e: ((k + 1) * durationS) / 40 }));
    const motionInput: MotionInput = {
      sceneNo: input.preset === 'hook' ? 1 : 2, caption, narration: `${SAMPLE_NARRATION} ${JSON.stringify(slots)}`, durationS, width, height,
      palette: applied.palette, style: 'Template preview', brandName, words, instructions: null, seed: 'preview', font: font?.family ?? null, look: applied.look,
    };
    const built = buildPreset(input.preset, slots, motionInput);
    if (!built.ok) return { html: '', ok: false, problems: built.problems, width, height, durationS };
    return { html: withPreviewDriver(withBrandFont(built.html, font)), ok: true, problems: [], width, height, durationS };
  }
}

const slug = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 39);
