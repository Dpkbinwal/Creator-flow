import { Injectable, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { MAX_BRIEF_CLAIMS, MAX_BRIEF_IMAGES } from '@cf/shared';
import { config } from '../../../platform/config';
import { AppError } from '../../../platform/errors';
import { InteractiveJobs } from '../../../platform/interactive';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { QueueService } from '../../../platform/queues';
import { safeGet, type SafeGetResult } from '../../../platform/ssrf';
import { AuditService } from '../../audit/public';
import { plainFetchError, robotsAllows } from '../../intel/public';
import { MediaService } from '../../media/public';
import { AdsAi } from './ai';
import { parseProductPage, sniffImage } from './product-page';
import { claimsPrompt, numbersIn } from './prompts';

/** User-given URLs may reach private addresses only in tests / on-prem (the same switch as intel sources). */
export const allowPrivate = () => config.INTEL_ALLOW_PRIVATE === 'true';
export const READ_JOB = 'ads.readBrief';
const PAGE_MAX_BYTES = 2_000_000;
const IMAGE_MAX_BYTES = 8_000_000;
const IMAGE_MIN_BYTES = 64; // smaller "images" are tracking pixels
/** A brief still "reading" after this long lost its worker; it may be read again. */
export const READ_STALE_MS = 3 * 60_000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export interface ReadJob { briefId: string; workspaceId: string; userId: string | null }

/** Our sentence, or a plain one for a network error (intel's wording promises a retry we do not make here). */
const plain = (e: unknown) => plainFetchError(e).replace(/\s*We try again later\.$/, ' Try again in a minute.').replace(/^The source could not be read\..*$/, 'The page could not be read. Check the address and try again.');

/**
 * docs/38 §3.3: reads a product page on a worker (never in the request that asked for it). The page and every photo go
 * through the SSRF-safe fetcher (each hop resolved and checked, connection pinned to the checked address, size and time
 * caps, robots.txt honoured); photos are type-checked by their bytes and stored in the workspace's media library; the
 * claims are read by the claims prompt (simulated: the first three factual sentences of the description).
 */
@Injectable()
export class BriefReader implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: InteractiveJobs,
    private readonly queues: QueueService,
    private readonly media: MediaService,
    private readonly ai: AdsAi,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.jobs.register<ReadJob>(READ_JOB, (d) => this.read(d));
  }

  /** Queues the read on the interactive lane without waiting: the page shows the brief's status until it is ready. */
  async enqueue(job: ReadJob) {
    await this.queues.queue('interactive').add(READ_JOB, job, { attempts: 1, removeOnComplete: { age: 300 }, removeOnFail: { age: 3600 } });
  }

  private get(url: string, maxBytes: number, accept: string): Promise<SafeGetResult> {
    return safeGet(url, { allowPrivate: allowPrivate(), maxBytes, timeoutMs: 15_000, maxRedirects: 4, headers: { accept } });
  }

  private async robotsOk(url: string): Promise<boolean> {
    const u = new URL(url);
    try {
      const r = await this.get(`${u.origin}/robots.txt`, 200_000, 'text/plain');
      return r.status === 200 ? robotsAllows(r.body.toString('utf8'), `${u.pathname}${u.search}`) : true;
    } catch { return true; } // no robots.txt (or none reachable) = allowed
  }

  /** The job. Never throws: a failure is written on the brief as a sentence the person can act on. */
  async read(job: ReadJob): Promise<{ status: string }> {
    const stale = new Date(Date.now() - READ_STALE_MS);
    const claimed = await this.prisma.productBrief.updateMany({
      where: { id: job.briefId, workspaceId: job.workspaceId, OR: [{ status: 'queued' }, { status: 'reading', updatedAt: { lt: stale } }] },
      data: { status: 'reading', error: null },
    });
    if (!claimed.count) return { status: 'skipped' };
    const brief = await this.prisma.productBrief.findUniqueOrThrow({ where: { id: job.briefId } });
    try {
      const out = await this.readPage(brief.id, brief.workspaceId, brief.url);
      await this.prisma.productBrief.update({ where: { id: brief.id }, data: { ...out, status: 'ready', error: null } });
      await this.audit.record({ workspaceId: brief.workspaceId, actorKind: 'system', actorId: job.userId, action: 'ads.brief.read', targetType: 'client', targetId: brief.clientId, after: { briefId: brief.id, url: brief.url, images: (out.imageAssetIds as string[]).length, source: out.source } });
      return { status: 'ready' };
    } catch (e) {
      const error = e instanceof AppError ? e.message : plain(e);
      logger.info({ briefId: brief.id, url: brief.url, err: (e as Error).message }, 'ads: product page read failed');
      await this.prisma.productBrief.update({ where: { id: brief.id }, data: { status: 'failed', error } });
      return { status: 'failed' };
    }
  }

  private async readPage(briefId: string, workspaceId: string, url: string) {
    if (!(await this.robotsOk(url))) throw new AppError(422, 'VALIDATION_FAILED', 'The site\'s robots.txt does not allow reading this page.');
    const page = await this.get(url, PAGE_MAX_BYTES, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5');
    if (page.status >= 400) throw new AppError(422, 'VALIDATION_FAILED', `The site answered ${page.status}. Check the address.`);
    const ct = String(page.headers['content-type'] ?? '').toLowerCase();
    const html = page.body.toString('utf8');
    if (ct && !/html|xml/.test(ct) && !/<html|<head|<meta/i.test(html.slice(0, 4000))) throw new AppError(422, 'VALIDATION_FAILED', 'This address is not a web page. Use the product page\'s address.');
    const facts = parseProductPage(html, page.url);
    if (!facts.title) throw new AppError(422, 'VALIDATION_FAILED', 'No product was found on this page. Use the address of one product\'s page.');

    // Photos: in page order, the first MAX_BRIEF_IMAGES that really are pictures.
    const host = new URL(page.url).hostname;
    const imageAssetIds: string[] = [];
    for (const src of facts.images) {
      if (imageAssetIds.length >= MAX_BRIEF_IMAGES) break;
      try {
        const r = await this.get(src, IMAGE_MAX_BYTES, 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8');
        if (r.status !== 200 || r.truncated || r.body.length < IMAGE_MIN_BYTES) continue;
        const mime = sniffImage(r.body);
        if (!mime) continue;
        const put = await this.media.put({
          workspaceId, kind: 'image', body: r.body, mime, providerId: 'product-page', licence: `Product photo from ${host}`.slice(0, 200),
          idempotencyKey: `ads:${briefId}:img:${sha(src).slice(0, 24)}`,
        });
        if (!imageAssetIds.includes(put.id)) imageAssetIds.push(put.id);
      } catch (e) {
        logger.info({ briefId, src, err: (e as Error).message }, 'ads: product photo skipped');
      }
    }

    // Claims: only what the page says; a number the page does not contain drops the claim.
    const { value, providerId } = await this.ai.json(workspaceId, claimsPrompt, { title: facts.title, brand: facts.brand, description: facts.description, seed: briefId }, 'Product claims', briefId);
    const known = new Set(numbersIn(`${facts.title} ${facts.description ?? ''} ${facts.price ?? ''}`));
    const claims = value.claims.filter((c) => numbersIn(c).every((n) => known.has(n))).slice(0, MAX_BRIEF_CLAIMS);

    return {
      finalUrl: page.url !== url ? page.url : null, title: facts.title, description: facts.description, price: facts.price, currency: facts.currency, brand: facts.brand,
      claims: claims as Prisma.InputJsonValue, claimsEdited: false, imageAssetIds: imageAssetIds as Prisma.InputJsonValue, imagesFound: facts.images.length, source: facts.source, providerId,
    };
  }
}
