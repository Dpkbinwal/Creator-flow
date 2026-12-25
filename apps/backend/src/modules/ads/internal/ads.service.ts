import { Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma, type AdVariant, type ProductBrief } from '@prisma/client';
import { isIP } from 'net';
import {
  AD_ANGLE_LABELS, AD_RUN_NODES, AD_SCENES, formatPrice,
  type AdAngle, type AdLength, type AdLine, type AdVariantView, type BriefStatus, type BriefSummary, type BriefView,
  type CreateBriefBody, type GenerateVariantsBody, type MadeAd, type MakeAdsResult, type PatchBriefBody,
} from '@cf/shared';
import { AppError, Errors } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { PrismaService } from '../../../platform/platform.module';
import { isPublicAddress } from '../../../platform/ssrf';
import { AuditService } from '../../audit/public';
import { Policy, type AuthContext } from '../../auth/public';
import { ContentService } from '../../content/public';
import { MediaService } from '../../media/public';
import { RunsService } from '../../orchestration/public';
import { VideosService } from '../../workspace/public';
import { AdsAi } from './ai';
import { allowPrivate, BriefReader, READ_STALE_MS } from './brief-reader';
import { numbersIn, scrubBanned, shortName, variantsPrompt, type VariantOut, type VariantsInput } from './prompts';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const strings = (j: Prisma.JsonValue): string[] => (Array.isArray(j) ? j.filter((x): x is string => typeof x === 'string') : []);

/**
 * The address check that needs no network (the request never fetches): https only (http only where private addresses are
 * allowed: tests / on-prem), no credentials, and a literal IP must be public. Host names are resolved and checked again,
 * on every hop, by the worker that reads the page (platform/ssrf safeGet).
 */
export function checkPageUrl(raw: string, privateOk: boolean): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw Errors.validation([{ path: 'url', message: 'Enter the product page address, e.g. https://shop.example.com/product' }]); }
  if (url.protocol !== 'https:' && !(privateOk && url.protocol === 'http:')) throw Errors.validation([{ path: 'url', message: 'The address must start with https://' }]);
  if (url.username || url.password) throw Errors.validation([{ path: 'url', message: 'Remove the user name and password from the address.' }]);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!privateOk && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || (isIP(host) && !isPublicAddress(host)))) {
    throw Errors.validation([{ path: 'url', message: `${host} is a private or internal address; only public web pages can be read.` }]);
  }
  return url;
}

type WriteJob = { a: AuthContext; briefId: string; body: GenerateVariantsBody };
type RemakeJob = { a: AuthContext; variantId: string };

/** docs/38 §3.3 Product to ad: briefs, variants, and making a kept variant into a video with its run. */
@Injectable()
export class AdsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: InteractiveJobs,
    private readonly reader: BriefReader,
    private readonly ai: AdsAi,
    private readonly media: MediaService,
    private readonly audit: AuditService,
    private readonly videos: VideosService,
    private readonly content: ContentService,
    private readonly runs: RunsService,
  ) {}

  onModuleInit() {
    this.jobs.register<WriteJob>('ads.writeVariants', (d) => this.writeVariantsNow(d.a, d.briefId, d.body));
    this.jobs.register<RemakeJob>('ads.remakeVariant', (d) => this.remakeNow(d.a, d.variantId));
  }

  // ───────────────────────── briefs ─────────────────────────

  private async brief(a: AuthContext, id: string) {
    const b = await this.prisma.tenant(a.workspaceId).productBrief.findFirst({ where: { id } });
    if (!b) throw Errors.notFound('Product brief');
    return b;
  }

  async create(a: AuthContext, input: CreateBriefBody): Promise<BriefView> {
    Policy.assert(a, 'ads.manage');
    const db = this.prisma.tenant(a.workspaceId);
    const client = await db.client.findFirst({ where: { id: input.clientId }, select: { id: true, archivedAt: true } });
    if (!client) throw Errors.notFound('Client');
    if (client.archivedAt) throw Errors.conflict('This client is archived.');
    const url = checkPageUrl(input.url, allowPrivate()).toString();
    const b = await db.productBrief.create({ data: { workspaceId: a.workspaceId, clientId: client.id, url, createdBy: a.userId } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ads.brief.create', targetType: 'client', targetId: client.id, after: { briefId: b.id, url }, ip: a.ip });
    await this.reader.enqueue({ briefId: b.id, workspaceId: a.workspaceId, userId: a.userId });
    return this.view(a, b);
  }

  /** Read the page again: after a failure, or when a read lost its worker. */
  async reread(a: AuthContext, id: string): Promise<BriefView> {
    Policy.assert(a, 'ads.manage');
    const b = await this.brief(a, id);
    const stale = (b.status === 'queued' || b.status === 'reading') && Date.now() - b.updatedAt.getTime() > READ_STALE_MS;
    if (b.status !== 'failed' && !stale) throw Errors.conflict(b.status === 'ready' ? 'This page was read already. Add the page again to start a new brief.' : 'This page is being read now.');
    const next = await this.prisma.productBrief.update({ where: { id: b.id }, data: { status: 'queued', error: null } });
    await this.reader.enqueue({ briefId: b.id, workspaceId: a.workspaceId, userId: a.userId });
    return this.view(a, next);
  }

  async list(a: AuthContext, clientId?: string): Promise<{ items: BriefSummary[] }> {
    Policy.assert(a, 'ads.read');
    const db = this.prisma.tenant(a.workspaceId);
    const rows = await db.productBrief.findMany({
      where: clientId ? { clientId } : {}, orderBy: { createdAt: 'desc' }, take: 50,
      include: { variants: { select: { kept: true, madeVideoId: true } } },
    });
    const names = await this.clientNames(a.workspaceId, rows.map((r) => r.clientId));
    return {
      items: rows.map((r) => {
        const img = strings(r.imageAssetIds)[0];
        return {
          id: r.id, clientId: r.clientId, clientName: names.get(r.clientId) ?? 'Client', url: r.url, title: r.title, status: r.status as BriefStatus,
          imageUrl: img ? this.media.fileUrl(img) : null, variants: r.variants.length, kept: r.variants.filter((v) => v.kept).length,
          made: r.variants.filter((v) => v.madeVideoId).length, createdAt: r.createdAt.toISOString(),
        };
      }),
    };
  }

  async get(a: AuthContext, id: string): Promise<BriefView> {
    Policy.assert(a, 'ads.read');
    return this.view(a, await this.brief(a, id));
  }

  async patch(a: AuthContext, id: string, input: PatchBriefBody): Promise<BriefView> {
    Policy.assert(a, 'ads.manage');
    const b = await this.brief(a, id);
    if (b.status !== 'ready') throw Errors.conflict('The page is not read yet.');
    const claims = input.claims.map((c) => c.replace(/\s+/g, ' ')).filter((c, i, all) => all.findIndex((x) => x.toLowerCase() === c.toLowerCase()) === i);
    const next = await this.prisma.productBrief.update({ where: { id: b.id }, data: { claims, claimsEdited: true } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ads.brief.claims', targetType: 'client', targetId: b.clientId, before: { claims: b.claims }, after: { briefId: b.id, claims }, ip: a.ip });
    return this.view(a, next);
  }

  async remove(a: AuthContext, id: string): Promise<void> {
    Policy.assert(a, 'ads.manage');
    const b = await this.brief(a, id);
    await this.prisma.productBrief.delete({ where: { id: b.id } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ads.brief.delete', targetType: 'client', targetId: b.clientId, before: { briefId: b.id, url: b.url, title: b.title }, ip: a.ip });
  }

  // ───────────────────────── variants (written on a worker) ─────────────────────────

  generate(a: AuthContext, briefId: string, body: GenerateVariantsBody): Promise<BriefView> {
    Policy.assert(a, 'ads.generate');
    return this.jobs.run<BriefView>('ads.writeVariants', { a, briefId, body });
  }

  remake(a: AuthContext, variantId: string): Promise<AdVariantView> {
    Policy.assert(a, 'ads.generate');
    return this.jobs.run<AdVariantView>('ads.remakeVariant', { a, variantId });
  }

  private async promptInput(a: AuthContext, b: ProductBrief, body: { angles: AdAngle[]; lengthSec: AdLength; reviewText?: string | null }, avoid: string[], seed: string): Promise<VariantsInput> {
    const kit = await this.prisma.brandKit.findFirst({ where: { clientId: b.clientId, workspaceId: a.workspaceId }, select: { tone: true, bannedWords: true } });
    return {
      title: b.title ?? 'This product', brand: b.brand, price: formatPrice(b.price, b.currency), claims: strings(b.claims), angles: body.angles, lengthSec: body.lengthSec,
      scenes: AD_SCENES[body.lengthSec], reviewText: body.reviewText ?? null, tone: kit?.tone ?? null, bannedWords: kit?.bannedWords ?? [],
      hasPhotos: strings(b.imageAssetIds).length > 0, avoid, seed,
    };
  }

  /**
   * Checks every variant, real or simulated, before it is kept: the right number of lines, only numbers the page or the
   * team gave, banned words removed, product scenes mapped onto the photos in turn, and a customer story without a
   * pasted review always labelled a dramatisation.
   */
  private finish(i: VariantsInput, out: VariantOut, photos: number) {
    const allowed = new Set(numbersIn(`${i.title} ${i.brand ?? ''} ${i.price ?? ''} ${i.claims.join(' ')} ${i.reviewText ?? ''}`));
    const scrub = (s: string) => scrubBanned(s, i.bannedWords);
    const dramatised = out.angle === 'story' && !i.reviewText;
    let hook = scrub(out.hook);
    if (dramatised && !/dramati[sz]/i.test(hook)) hook = clip(`A dramatisation: ${hook}`, 200);
    let n = 0;
    const lines: AdLine[] = out.lines.slice(0, i.scenes).map((l, k) => {
      const text = k === 0 ? hook : scrub(l.text);
      return { text, caption: clip(scrub(l.caption) || text, 60), imageIndex: l.product && photos ? n++ % photos : null };
    }).filter((l) => l.text.length > 0);
    if (lines.length < 3 || hook.length < 3) return null;
    const used = numbersIn([hook, ...lines.map((l) => `${l.text} ${l.caption}`)].join(' '));
    if (used.some((x) => !allowed.has(x))) return null;
    return { angle: out.angle, hook, cover: clip(scrub(out.cover) || hook, 40), style: clip(out.style, 60), lines, dramatised, reviewText: out.angle === 'story' ? i.reviewText : null };
  }

  async writeVariantsNow(a: AuthContext, briefId: string, body: GenerateVariantsBody): Promise<BriefView> {
    Policy.assert(a, 'ads.generate');
    const b = await this.brief(a, briefId);
    if (b.status !== 'ready') throw Errors.conflict('The page is not read yet.');
    const input = await this.promptInput(a, b, body, [], `${b.id}:${Date.now()}`);
    const { value, providerId } = await this.ai.json(a.workspaceId, variantsPrompt, input, 'Ad variants', `${b.id}:${Date.now()}`);
    const photos = strings(b.imageAssetIds).length;
    const rows = value.variants.filter((v) => body.angles.includes(v.angle)).map((v) => this.finish(input, v, photos)).filter((v): v is NonNullable<typeof v> => !!v);
    if (!rows.length) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', 'The model wrote variants with facts that are not on the page, so none were kept. Try again.');
    await this.prisma.$transaction(async (tx) => {
      // A new set replaces the variants nobody kept or made; kept and made ones stay.
      await tx.adVariant.deleteMany({ where: { briefId: b.id, workspaceId: a.workspaceId, kept: false, madeAt: null } });
      await tx.adVariant.createMany({
        data: rows.map((r) => ({ workspaceId: a.workspaceId, briefId: b.id, angle: r.angle, hook: r.hook, cover: r.cover, style: r.style, lengthSec: body.lengthSec, lines: r.lines as unknown as Prisma.InputJsonValue, reviewText: r.reviewText, dramatised: r.dramatised, providerId })),
      });
    });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ads.variants.write', targetType: 'client', targetId: b.clientId, after: { briefId: b.id, angles: body.angles, lengthSec: body.lengthSec, count: rows.length, review: !!body.reviewText, providerId }, ip: a.ip });
    return this.view(a, await this.brief(a, b.id));
  }

  private async variant(a: AuthContext, id: string) {
    const v = await this.prisma.tenant(a.workspaceId).adVariant.findFirst({ where: { id }, include: { brief: true } });
    if (!v) throw Errors.notFound('Ad variant');
    return v;
  }

  async remakeNow(a: AuthContext, variantId: string): Promise<AdVariantView> {
    Policy.assert(a, 'ads.generate');
    const v = await this.variant(a, variantId);
    if (v.madeAt) throw Errors.conflict('This variant was made into a video already.');
    const input = await this.promptInput(a, v.brief, { angles: [v.angle as AdAngle], lengthSec: v.lengthSec as AdLength, reviewText: v.reviewText }, [v.hook], `${v.id}:${Date.now()}`);
    const { value, providerId } = await this.ai.json(a.workspaceId, variantsPrompt, input, 'Ad variant (remake)', `${v.id}:${Date.now()}`);
    const photos = strings(v.brief.imageAssetIds).length;
    const r = value.variants.filter((x) => x.angle === v.angle).map((x) => this.finish(input, x, photos)).find((x) => !!x && x.hook !== v.hook);
    if (!r) throw new AppError(502, 'DEPENDENCY_UNAVAILABLE', 'The model did not write a usable new version. Try again.');
    const next = await this.prisma.adVariant.update({ where: { id: v.id }, data: { hook: r.hook, cover: r.cover, style: r.style, lines: r.lines as unknown as Prisma.InputJsonValue, dramatised: r.dramatised, providerId } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ads.variant.remake', targetType: 'client', targetId: v.brief.clientId, before: { hook: v.hook }, after: { variantId: v.id, hook: r.hook }, ip: a.ip });
    return this.variantView(next);
  }

  async keep(a: AuthContext, variantId: string, kept: boolean): Promise<AdVariantView> {
    Policy.assert(a, 'ads.manage');
    const v = await this.variant(a, variantId);
    const next = await this.prisma.adVariant.update({ where: { id: v.id }, data: { kept } });
    return this.variantView(next);
  }

  // ───────────────────────── make (video + script + run) ─────────────────────────

  async makeOne(a: AuthContext, variantId: string, projectId: string): Promise<MakeAdsResult> {
    Policy.assert(a, 'ads.make');
    const v = await this.variant(a, variantId);
    if (v.madeAt) throw Errors.conflict('This variant was made into a video already.');
    await this.project(a, projectId, v.brief.clientId);
    const r = await this.make(a, v, v.brief, projectId);
    return { results: [r], brief: await this.view(a, await this.brief(a, v.briefId)) };
  }

  /** "Make N videos": every kept variant of the brief that is not made yet. */
  async makeKept(a: AuthContext, briefId: string, projectId: string): Promise<MakeAdsResult> {
    Policy.assert(a, 'ads.make');
    const b = await this.brief(a, briefId);
    const kept = await this.prisma.adVariant.findMany({ where: { briefId: b.id, workspaceId: a.workspaceId, kept: true, madeAt: null }, orderBy: { createdAt: 'asc' } });
    if (!kept.length) throw Errors.conflict('Keep at least one variant first.');
    await this.project(a, projectId, b.clientId);
    const results: MadeAd[] = [];
    for (const v of kept) results.push(await this.make(a, v, b, projectId));
    return { results, brief: await this.view(a, await this.brief(a, b.id)) };
  }

  private async project(a: AuthContext, projectId: string, clientId: string) {
    const p = await this.prisma.tenant(a.workspaceId).project.findFirst({ where: { id: projectId }, select: { clientId: true, status: true } });
    if (!p) throw Errors.notFound('Project');
    if (p.clientId !== clientId) throw Errors.validation([{ path: 'projectId', message: 'Pick a project of the same client as the product.' }]);
    if (p.status === 'archived') throw Errors.conflict('This project is archived.');
  }

  /**
   * One variant → a video in the project (the variant's length, English), its script saved from the variant's lines with
   * the product photos named per scene (the Storyboard step binds them as scene assets), and a run of AD_RUN_NODES: no
   * niche, research or script step, ending at client review. The variant is claimed first, so it is made once.
   */
  private async make(a: AuthContext, v: AdVariant, b: ProductBrief, projectId: string): Promise<MadeAd> {
    const claimed = await this.prisma.adVariant.updateMany({ where: { id: v.id, workspaceId: a.workspaceId, madeAt: null }, data: { madeAt: new Date() } });
    if (!claimed.count) return { variantId: v.id, videoId: v.madeVideoId, runId: v.madeRunId, error: 'Made already.' };
    const angle = v.angle as AdAngle;
    const banned = (await this.prisma.brandKit.findFirst({ where: { clientId: b.clientId, workspaceId: a.workspaceId }, select: { bannedWords: true } }))?.bannedWords ?? [];
    const short = scrubBanned(shortName(b.title ?? 'Product'), banned) || 'Product';
    const lines = v.lines as unknown as AdLine[];
    const photos = strings(b.imageAssetIds);
    const title = clip(`${short} · ${AD_ANGLE_LABELS[angle]}${v.dramatised ? ' (dramatisation)' : ''}`, 120);
    const topic = clip(`${scrubBanned(b.title ?? short, banned) || short}: ${AD_ANGLE_LABELS[angle].toLowerCase()} ad`, 300);
    let videoId: string;
    try {
      videoId = (await this.videos.create(a, projectId, { title, topic, targetSeconds: v.lengthSec, language: 'en' })).id;
    } catch (e) {
      await this.prisma.adVariant.update({ where: { id: v.id }, data: { madeAt: null } });
      throw e;
    }
    await this.prisma.adVariant.update({ where: { id: v.id }, data: { madeVideoId: videoId } });
    const body = lines.slice(1, -1).map((l) => l.text).join(' ');
    try {
      await this.content.saveScript(a, { videoId }, {
        language: 'en', basedOnVersion: 0, title: title.length >= 3 ? title : 'Product ad', hook: clip(v.hook, 200),
        body: clip(body.length >= 10 ? body : lines.map((l) => l.text).join(' '), 4000), cta: clip(lines[lines.length - 1]!.text, 200),
        scenes: lines.map((l) => ({ text: clip(l.text, 600), caption: clip(l.caption, 60), assetId: l.imageIndex !== null ? photos[l.imageIndex] ?? null : null })),
      });
    } catch (e) {
      return { variantId: v.id, videoId, runId: null, error: `The video was made but its script was not saved: ${(e as Error).message}` };
    }
    let runId: string | null = null;
    let error: string | null = null;
    try {
      runId = (await this.runs.start(a, { videoId }, { templateKey: 'custom', nodes: [...AD_RUN_NODES], topic, targetSeconds: v.lengthSec })).runId;
      await this.prisma.adVariant.update({ where: { id: v.id }, data: { madeRunId: runId } });
    } catch (e) {
      // The video and its script exist; the run can be started from the video page once the cause is fixed (e.g. plan limit).
      error = `The video and script are ready, but the run did not start: ${(e as Error).message}`;
    }
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'ads.variant.make', targetType: 'project', targetId: projectId, after: { briefId: b.id, variantId: v.id, videoId, runId, angle, photos: lines.filter((l) => l.imageIndex !== null).length }, ip: a.ip });
    return { variantId: v.id, videoId, runId, error };
  }

  // ───────────────────────── views ─────────────────────────

  private async clientNames(workspaceId: string, ids: string[]) {
    const rows = ids.length ? await this.prisma.tenant(workspaceId).client.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } }) : [];
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  variantView(v: AdVariant): AdVariantView {
    return {
      id: v.id, briefId: v.briefId, angle: v.angle as AdAngle, hook: v.hook, cover: v.cover, style: v.style, lengthSec: v.lengthSec as AdLength,
      lines: v.lines as unknown as AdLine[], kept: v.kept, reviewText: v.reviewText, dramatised: v.dramatised, videoId: v.madeVideoId, runId: v.madeRunId,
      createdAt: v.createdAt.toISOString(),
    };
  }

  private async view(a: AuthContext, b: ProductBrief): Promise<BriefView> {
    const [variants, kit, names] = await Promise.all([
      this.prisma.adVariant.findMany({ where: { briefId: b.id, workspaceId: a.workspaceId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      this.prisma.brandKit.findFirst({ where: { clientId: b.clientId, workspaceId: a.workspaceId }, select: { tone: true, bannedWords: true, colors: true, logoAssetId: true } }),
      this.clientNames(a.workspaceId, [b.clientId]),
    ]);
    const colors = (kit?.colors ?? {}) as Record<string, unknown>;
    const accent = [colors.primary, colors.accent, ...Object.values(colors)].find((c): c is string => typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c)) ?? null;
    return {
      id: b.id, clientId: b.clientId, clientName: names.get(b.clientId) ?? 'Client', url: b.url, finalUrl: b.finalUrl, title: b.title, description: b.description,
      price: b.price, currency: b.currency, brand: b.brand, claims: strings(b.claims), claimsEdited: b.claimsEdited,
      images: strings(b.imageAssetIds).map((id) => ({ assetId: id, url: this.media.fileUrl(id) })), imagesFound: b.imagesFound,
      source: (b.source as BriefView['source']) ?? null, status: b.status as BriefStatus, error: b.error,
      brandKit: kit ? { tone: kit.tone, bannedWords: kit.bannedWords, accent, hasLogo: !!kit.logoAssetId } : null,
      variants: variants.map((v) => this.variantView(v)), createdAt: b.createdAt.toISOString(), updatedAt: b.updatedAt.toISOString(),
    };
  }
}
