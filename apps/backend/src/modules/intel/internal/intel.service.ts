import { randomUUID } from 'crypto';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { Prisma, type IntelOpportunity, type IntelSource } from '@prisma/client';
import {
  INTEL_ITEM_DAYS, MAX_SOURCES_PER_CLIENT, UPLOAD_URL_PREFIX, type UploadSourceBody, OPPORTUNITY_WINDOW_DAYS, SOURCE_FETCH_MINUTES,
  type CreateSourceBody, type HookType, type OpportunityCitation, type OpportunityView, type SocialPlatform, type SourceKind, type SourceView, type UpdateSourceBody,
} from '@cf/shared';
import { config, runsWorker } from '../../../platform/config';
import { Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { PeriodicJobs } from '../../../platform/scheduler';
import { safeGet, type SafeGetResult } from '../../../platform/ssrf';
import { AuditService } from '../../audit/public';
import type { AuthContext } from '../../auth/public';
import { LearningService } from '../../learning/public';
import { plainFetchError } from './fetch-errors';
import { chunk, contentHash, htmlToText, isFeed, jaccard, keywords, NEAR_DUPLICATE_BITS, normalise, parseFeed, robotsAllows, simhash, type FeedItem, channelIdFromPage, isYoutubeChannelPage, youtubeChannelId, youtubeFeedUrl } from './extract';

const DAY = 86_400_000;
const allowPrivate = () => config.INTEL_ALLOW_PRIVATE === 'true';
const FEED_MAX_BYTES = 2_000_000;
const PAGE_MAX_BYTES = 1_000_000;
const MAX_ITEMS_PER_FETCH = 50;
/** Feed entries with less text than this get their article page fetched (a few per run, robots.txt permitting). */
const THIN_TEXT = 600;
const ARTICLE_FETCHES_PER_RUN = 5;
const MIN_TEXT = 80;
const FAILS_BEFORE_ERROR = 5;
const CLUSTER_JACCARD = 0.3;
const MAX_OPPORTUNITIES = 30;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

interface Cluster { key: string; keywords: string[]; items: ItemRow[] }
interface ItemRow { id: string; source_id: string; url: string; title: string; keywords: string[]; duplicate_of: string | null; at: Date }

/** Hook templates per type for an opportunity's topic (deterministic; the script step writes the real hook). */
const HOOKS: Record<HookType, (t: string) => string> = {
  question: (t) => `What does "${t}" mean for you?`,
  statistic: (t) => (/\d/.test(t) ? `${t}: here are the numbers.` : `The numbers behind ${t}.`),
  how_to: (t) => `How to use ${t} before everyone else.`,
  bold_claim: (t) => `${t} changes more than you think.`,
  story: (t) => `Here is what happened with ${t}.`,
  pattern_interrupt: (t) => `Stop scrolling: ${t} matters today.`,
};
const LENGTH_OF: Record<string, number> = { 'under 20 s': 15, '20–40 s': 30, '40–70 s': 55, 'over 70 s': 80 };

/**
 * Content intelligence, part 1 (docs/29 §8): per-client sources fetched on a worker through the SSRF-safe fetcher
 * (every hop checked, robots.txt honoured, size and time caps), items deduplicated (exact hash, then SimHash within the
 * client), chunked for full-text search, then clustered and scored into cited opportunities:
 * relevance × velocity × novelty × prior (the learning loop's view of what worked for this client).
 */
@Injectable()
export class IntelService implements OnApplicationBootstrap {
  @Inject(PeriodicJobs) private readonly periodic!: PeriodicJobs;
  private readonly robots = new Map<string, { at: number; body: string | null }>();

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly learning: LearningService) {}

  onApplicationBootstrap() {
    if (!runsWorker) return;
    this.periodic.every('intel.fetch', config.INTEL_TICK_MS, () => this.tick());
  }

  // ───────────────────────── sources ─────────────────────────

  private async client(a: AuthContext, clientId: string) {
    const c = await this.prisma.client.findFirst({ where: { id: clientId, workspaceId: a.workspaceId }, select: { id: true } });
    if (!c) throw Errors.notFound('Client');
  }
  private async source(a: AuthContext, id: string) {
    const s = await this.prisma.intelSource.findFirst({ where: { id, workspaceId: a.workspaceId } });
    if (!s) throw Errors.notFound('Source');
    return s;
  }

  async listSources(a: AuthContext, clientId: string): Promise<{ items: SourceView[] }> {
    await this.client(a, clientId);
    const rows = await this.prisma.intelSource.findMany({ where: { clientId }, orderBy: { createdAt: 'asc' } });
    const counts = await this.prisma.intelItem.groupBy({ by: ['sourceId'], where: { clientId }, _count: { _all: true } });
    return { items: rows.map((s) => toSourceView(s, counts.find((c) => c.sourceId === s.id)?._count._all ?? 0)) };
  }

  /** Add a source: it is fetched right away, so a wrong URL, a blocked address or an unreadable page fails here. */
  async createSource(a: AuthContext, clientId: string, input: CreateSourceBody): Promise<SourceView & { added: number }> {
    await this.client(a, clientId);
    if ((await this.prisma.intelSource.count({ where: { clientId } })) >= MAX_SOURCES_PER_CLIENT) {
      throw Errors.validation([{ path: ['url'], message: `A client can have up to ${MAX_SOURCES_PER_CLIENT} sources. Remove one first.` }]);
    }
    let first: SafeGetResult;
    let url = input.url;
    try {
      url = await this.resolveYoutube(input.url, input.kind);
      if (!(await this.allowedByRobots(url))) throw new Error('The site\'s robots.txt does not allow fetching this address.');
      first = await this.get(url, FEED_MAX_BYTES);
    } catch (e) {
      logger.info({ url: input.url, err: (e as Error).message }, 'intel source add failed');
      throw Errors.validation([{ path: ['url'], message: plainFetchError(e) }]);
    }
    if (first.status >= 400) throw Errors.validation([{ path: ['url'], message: `The site answered ${first.status}.` }]);
    const body = first.body.toString('utf8');
    const ct = String(first.headers['content-type'] ?? '');
    const kind: SourceKind = input.kind ?? (url !== input.url || youtubeChannelId(url) ? 'youtube' : isFeed(body, ct) ? 'rss' : 'web');
    if ((kind === 'rss' || kind === 'youtube') && !isFeed(body, ct)) throw Errors.validation([{ path: ['url'], message: kind === 'youtube' ? 'This YouTube channel has no public video feed.' : 'This address is not an RSS or Atom feed. Add it as a web page instead.' }]);
    const title = input.title ?? (kind === 'web' ? htmlToText(body).title : parseFeed(body, first.url).title) ?? new URL(url).hostname;
    let src: IntelSource;
    try {
      src = await this.prisma.intelSource.create({
        data: { workspaceId: a.workspaceId, clientId, kind, url, title: clip(title, 120), fetchEveryMin: input.fetchEveryMinutes ?? SOURCE_FETCH_MINUTES.default, createdBy: a.userId, leaseUntil: new Date(Date.now() + 5 * 60_000) },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('This client already has that source.');
      throw e;
    }
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'intel.source.create', targetType: 'intel_source', targetId: src.id, after: { clientId, kind, url }, ip: a.ip });
    const added = await this.fetchSource(src, first);
    await this.rescore(clientId);
    const fresh = await this.prisma.intelSource.findUniqueOrThrow({ where: { id: src.id } });
    return { ...toSourceView(fresh, await this.prisma.intelItem.count({ where: { sourceId: src.id } })), added };
  }

  /** A YouTube channel address becomes its Atom feed; anything else is returned unchanged. */
  private async resolveYoutube(url: string, kind?: string): Promise<string> {
    const direct = youtubeChannelId(url);
    if (direct && !/\/feeds\/videos\.xml/.test(url)) return youtubeFeedUrl(direct);
    if (isYoutubeChannelPage(url)) {
      const page = await this.get(url, PAGE_MAX_BYTES);
      const id = page.status < 400 ? channelIdFromPage(page.body.toString('utf8')) : null;
      if (!id) throw new Error('Could not find this YouTube channel. Use its address with /channel/UC…');
      return youtubeFeedUrl(id);
    }
    if (kind === 'youtube' && !direct) {
      // A feed address given directly (any host: mirrors and tests) is accepted when it is a feed.
      return url;
    }
    return url;
  }

  /** docs/29 §8: an uploaded document as its own source (never fetched, kept until removed). */
  async uploadSource(a: AuthContext, clientId: string, input: UploadSourceBody): Promise<SourceView & { added: number }> {
    await this.client(a, clientId);
    if ((await this.prisma.intelSource.count({ where: { clientId } })) >= MAX_SOURCES_PER_CLIENT) {
      throw Errors.validation([{ path: ['text'], message: `A client can have up to ${MAX_SOURCES_PER_CLIENT} sources. Remove one first.` }]);
    }
    const text = input.format === 'html' ? htmlToText(input.text).text : input.text.replace(/\r\n/g, '\n');
    if (text.trim().length < MIN_TEXT) throw Errors.validation([{ path: ['text'], message: 'There is too little readable text in this document.' }]);
    const id = randomUUID();
    const url = `${UPLOAD_URL_PREFIX}${id}`;
    const src = await this.prisma.intelSource.create({
      data: { id, workspaceId: a.workspaceId, clientId, kind: 'upload', url, title: clip(input.title, 120), status: 'active', nextFetchAt: null, lastFetchedAt: new Date(), createdBy: a.userId },
    });
    const added = (await this.ingest(src, { url, title: input.title, author: null, publishedAt: new Date(), text })) ? 1 : 0;
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'intel.source.upload', targetType: 'intel_source', targetId: src.id, after: { clientId, title: input.title, chars: text.length, added }, ip: a.ip });
    await this.rescore(clientId);
    return { ...toSourceView(src, added), added };
  }

  async updateSource(a: AuthContext, id: string, input: UpdateSourceBody): Promise<SourceView> {
    const s = await this.source(a, id);
    const status = input.paused === undefined ? s.status : input.paused ? 'paused' : 'active';
    const row = await this.prisma.intelSource.update({
      where: { id },
      data: {
        ...(input.title ? { title: input.title } : {}), ...(input.fetchEveryMinutes ? { fetchEveryMin: input.fetchEveryMinutes } : {}),
        status, ...(status === 'active' && s.status !== 'active' ? { failCount: 0, lastError: null, nextFetchAt: new Date() } : {}),
      },
    });
    return toSourceView(row, await this.prisma.intelItem.count({ where: { sourceId: id } }));
  }

  async deleteSource(a: AuthContext, id: string) {
    const s = await this.source(a, id);
    await this.prisma.intelSource.delete({ where: { id } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'intel.source.delete', targetType: 'intel_source', targetId: id, before: { clientId: s.clientId, url: s.url }, ip: a.ip });
    await this.rescore(s.clientId);
  }

  async fetchNow(a: AuthContext, id: string): Promise<SourceView & { added: number }> {
    const s = await this.source(a, id);
    if (s.kind === 'upload') throw Errors.validation([{ path: ['id'], message: 'An uploaded document is not fetched. Upload a new version instead.' }]);
    if (s.leaseUntil && s.leaseUntil > new Date()) throw Errors.conflict('This source is being fetched right now. Try again in a minute.');
    await this.prisma.intelSource.update({ where: { id }, data: { leaseUntil: new Date(Date.now() + 5 * 60_000) } });
    const added = await this.fetchSource(s);
    await this.rescore(s.clientId);
    const fresh = await this.prisma.intelSource.findUniqueOrThrow({ where: { id } });
    return { ...toSourceView(fresh, await this.prisma.intelItem.count({ where: { sourceId: id } })), added };
  }

  // ───────────────────────── fetching ─────────────────────────

  /** Worker loop: claim due sources (SKIP LOCKED + a lease, so replicas never fetch the same one), fetch, rescore. */
  async tick(): Promise<{ fetched: number }> {
    const ids = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE intel_sources SET lease_until = now() + interval '5 minutes'
      WHERE id IN (
        SELECT id FROM intel_sources
        WHERE status = 'active' AND next_fetch_at <= now() AND (lease_until IS NULL OR lease_until < now())
        ORDER BY next_fetch_at LIMIT 10 FOR UPDATE SKIP LOCKED)
      RETURNING id`;
    const clients = new Set<string>();
    for (const { id } of ids) {
      const s = await this.prisma.intelSource.findUnique({ where: { id } });
      if (!s) continue;
      await this.fetchSource(s);
      clients.add(s.clientId);
    }
    for (const c of clients) await this.rescore(c).catch((e: Error) => logger.warn({ clientId: c, err: e.message }, 'opportunity scoring failed'));
    return { fetched: ids.length };
  }

  private get(url: string, maxBytes: number, headers?: Record<string, string>) {
    return safeGet(url, { allowPrivate: allowPrivate(), maxBytes, timeoutMs: 10_000, maxRedirects: 3, headers });
  }

  /** robots.txt for the URL's origin (cached a day; unreachable robots.txt = allowed, as crawlers conventionally do). */
  private async allowedByRobots(url: string): Promise<boolean> {
    const u = new URL(url);
    let hit = this.robots.get(u.origin);
    if (!hit || Date.now() - hit.at > DAY) {
      let body: string | null = null;
      try {
        const r = await this.get(`${u.origin}/robots.txt`, 200_000);
        if (r.status === 200) body = r.body.toString('utf8');
      } catch { /* no robots.txt */ }
      hit = { at: Date.now(), body };
      this.robots.set(u.origin, hit);
    }
    return hit.body ? robotsAllows(hit.body, `${u.pathname}${u.search}`) : true;
  }

  /** Fetch one source (optionally with a response already in hand) and ingest what is new. Never throws. */
  async fetchSource(src: IntelSource, prefetched?: SafeGetResult): Promise<number> {
    const now = new Date();
    try {
      if (!(await this.allowedByRobots(src.url))) throw new Error('The site\'s robots.txt does not allow fetching this address.');
      const feed = src.kind === 'rss' || src.kind === 'youtube';
      const r = prefetched ?? await this.get(src.url, feed ? FEED_MAX_BYTES : PAGE_MAX_BYTES, {
        ...(src.etag ? { 'if-none-match': src.etag } : {}), ...(src.lastModified ? { 'if-modified-since': src.lastModified } : {}),
      });
      let added = 0;
      if (r.status !== 304) {
        if (r.status >= 400) throw new Error(`The site answered ${r.status}.`);
        const body = r.body.toString('utf8');
        const entries: (FeedItem & { text?: string })[] = feed
          ? parseFeed(body, r.url).items.slice(0, MAX_ITEMS_PER_FETCH)
          : [{ url: r.url, title: htmlToText(body).title ?? src.title, author: null, publishedAt: null, html: body }];
        if (feed && !entries.length && !isFeed(body)) throw new Error('The address no longer returns a feed.');
        let pages = 0;
        for (const e of entries) {
          let text = htmlToText(e.html).text;
          if (src.kind === 'rss' && text.length < THIN_TEXT && pages < ARTICLE_FETCHES_PER_RUN && !(await this.known(src.clientId, e.url))) {
            pages++;
            try {
              if (await this.allowedByRobots(e.url)) {
                const p = await this.get(e.url, PAGE_MAX_BYTES);
                const full = p.status < 400 ? htmlToText(p.body.toString('utf8')).text : '';
                if (full.length > text.length) text = full;
              }
            } catch { /* keep the feed text */ }
          }
          if (await this.ingest(src, { url: e.url, title: e.title, author: e.author, publishedAt: e.publishedAt, text })) added++;
        }
      }
      await this.prisma.intelSource.update({
        where: { id: src.id },
        data: {
          status: src.status === 'paused' ? 'paused' : 'active', lastError: null, failCount: 0, lastFetchedAt: now, leaseUntil: null,
          nextFetchAt: new Date(now.getTime() + src.fetchEveryMin * 60_000),
          etag: typeof r.headers.etag === 'string' ? r.headers.etag : src.etag, lastModified: typeof r.headers['last-modified'] === 'string' ? r.headers['last-modified'] : src.lastModified,
        },
      });
      return added;
    } catch (e) {
      const fails = src.failCount + 1;
      const backoffMin = Math.min(24 * 60, src.fetchEveryMin * 2 ** Math.min(fails - 1, 6));
      await this.prisma.intelSource.update({
        where: { id: src.id },
        data: { failCount: fails, lastError: clip(plainFetchError(e), 300), status: fails >= FAILS_BEFORE_ERROR ? 'error' : src.status, leaseUntil: null, lastFetchedAt: now, nextFetchAt: new Date(now.getTime() + backoffMin * 60_000) },
      });
      logger.info({ sourceId: src.id, err: (e as Error).message, fails }, 'intel source fetch failed');
      return 0;
    }
  }

  private async known(clientId: string, url: string) {
    return !!(await this.prisma.intelItem.findFirst({ where: { clientId, url }, select: { id: true } }));
  }

  /**
   * Store one entry unless it is already known. Exact copies are skipped; a near-copy (SimHash ≤ 3 bits) from the SAME
   * source is an edit and is skipped; from ANOTHER source it is kept as a mention (it shows the story is spreading)
   * but not chunked, so search results are not repeated.
   */
  private async ingest(src: IntelSource, e: { url: string; title: string; author: string | null; publishedAt: Date | null; text: string }): Promise<boolean> {
    const text = e.text.trim();
    if (text.length < MIN_TEXT) return false;
    const title = clip(e.title.replace(/\s+/g, ' ').trim(), 300);
    const hash = contentHash(title, text);
    const sh = simhash(`${title}\n${text}`);
    const since = new Date(Date.now() - INTEL_ITEM_DAYS * DAY);
    const near = await this.prisma.$queryRaw<{ id: string; source_id: string }[]>`
      SELECT id, source_id FROM intel_items
      WHERE client_id = ${src.clientId}::uuid AND fetched_at > ${since} AND duplicate_of IS NULL
        AND bit_count((simhash # ${sh})::bit(64)) <= ${NEAR_DUPLICATE_BITS}
      ORDER BY fetched_at LIMIT 1`;
    if (near[0]?.source_id === src.id) return false;
    const id = await this.prisma.$transaction(async (tx) => {
      const created = await tx.intelItem.createMany({
        data: [{
          workspaceId: src.workspaceId, clientId: src.clientId, sourceId: src.id, url: e.url, title, author: e.author ? clip(e.author, 120) : null,
          publishedAt: e.publishedAt && e.publishedAt.getTime() <= Date.now() + DAY ? e.publishedAt : null,
          text: text.slice(0, 100_000), contentHash: hash, simhash: sh, keywords: keywords(title, text), duplicateOf: near[0]?.id ?? null,
        }],
        skipDuplicates: true,
      });
      if (!created.count) return null;
      const row = await tx.intelItem.findUniqueOrThrow({ where: { clientId_contentHash: { clientId: src.clientId, contentHash: hash } }, select: { id: true } });
      if (!near[0]) {
        await tx.intelChunk.createMany({ data: chunk(text).slice(0, 200).map((t, seq) => ({ workspaceId: src.workspaceId, clientId: src.clientId, itemId: row.id, seq, text: t })) });
      }
      return row.id;
    });
    return !!id;
  }

  // ───────────────────────── retrieval (docs/29 §8.3) ─────────────────────────

  /** True when the client has any searchable passage (then research is grounded and scripts are fact-checked). */
  async hasCorpus(clientId: string): Promise<boolean> {
    return !!(await this.prisma.intelChunk.findFirst({ where: { clientId }, select: { id: true } }));
  }

  /**
   * The client's best-matching stored passages for a text (full-text rank over chunks of its own fetched items).
   * These, never raw web text, are what the research and fact-check models see.
   */
  async retrieve(clientId: string, text: string, k = 6): Promise<{ chunkId: string; itemId: string; url: string; title: string; text: string; publishedAt: Date | null }[]> {
    const terms = keywords(text, '', 16).map(normalise).filter((t) => /^[\p{L}\p{N}]+$/u.test(t));
    if (!terms.length) return [];
    const since = new Date(Date.now() - INTEL_ITEM_DAYS * DAY);
    const rows = await this.prisma.$queryRaw<{ chunk_id: string; item_id: string; url: string; title: string; text: string; published_at: Date | null }[]>`
      SELECT c.id AS chunk_id, c.item_id, i.url, i.title, c.text, i.published_at
      FROM intel_chunks c JOIN intel_items i ON i.id = c.item_id, to_tsquery('simple', ${terms.join(' | ')}) q
      WHERE c.client_id = ${clientId}::uuid AND (i.fetched_at > ${since} OR i.url LIKE ${UPLOAD_URL_PREFIX + '%'}) AND c.tsv @@ q
      ORDER BY ts_rank_cd(c.tsv, q) DESC, c.id LIMIT ${k}`;
    return rows.map((r) => ({ chunkId: r.chunk_id, itemId: r.item_id, url: r.url, title: r.title, text: r.text, publishedAt: r.published_at }));
  }

  /** docs/35 G38: the quoted passages an opportunity was found in (its citations), in the same shape as retrieve(). */
  async opportunityPassages(clientId: string, opportunityId: string, k = 4): Promise<{ chunkId: string; itemId: string; url: string; title: string; text: string; publishedAt: Date | null }[]> {
    const o = await this.prisma.intelOpportunity.findFirst({ where: { id: opportunityId, clientId }, select: { citations: true } });
    const cites = (Array.isArray(o?.citations) ? o!.citations : []) as { itemId?: string; chunkId?: string | null; url?: string; title?: string; quote?: string; publishedAt?: string | null }[];
    return cites
      .filter((c) => c?.url && c.quote)
      .slice(0, k)
      .map((c) => ({ chunkId: c.chunkId ?? '', itemId: c.itemId ?? '', url: c.url!, title: c.title ?? c.url!, text: c.quote!, publishedAt: c.publishedAt ? new Date(c.publishedAt) : null }));
  }

  // ───────────────────────── opportunities ─────────────────────────

  /** Re-cluster the client's recent items and upsert its opportunities (decided ones keep their status). */
  async rescore(clientId: string): Promise<number> {
    const client = await this.prisma.client.findUnique({ where: { id: clientId }, select: { id: true, workspaceId: true, lockedNiche: true, defaultPlatforms: true } });
    if (!client) return 0;
    const since = new Date(Date.now() - OPPORTUNITY_WINDOW_DAYS * DAY);
    const items = await this.prisma.$queryRaw<ItemRow[]>`
      SELECT id, source_id, url, title, keywords, duplicate_of, COALESCE(published_at, fetched_at) AS at
      FROM intel_items WHERE client_id = ${clientId}::uuid AND COALESCE(published_at, fetched_at) > ${since}
      ORDER BY id LIMIT 400`;

    // Greedy clustering on keyword overlap; a near-duplicate joins its original's cluster. Oldest item = stable key.
    const clusters: Cluster[] = [];
    const byItem = new Map<string, Cluster>();
    for (const it of items) {
      let c = it.duplicate_of ? byItem.get(it.duplicate_of) : undefined;
      if (!c) {
        let best = 0;
        for (const x of clusters) { const j = jaccard(it.keywords, x.keywords); if (j >= CLUSTER_JACCARD && j > best) { best = j; c = x; } }
      }
      if (!c) { c = { key: it.id, keywords: it.keywords, items: [] }; clusters.push(c); }
      c.items.push(it);
      byItem.set(it.id, c);
    }

    // Relevance: full-text rank of the items against the client's niche and recent project topics.
    const lock = client.lockedNiche as { title?: string; audience?: string } | null;
    const projects = await this.prisma.project.findMany({ where: { clientId }, orderBy: { updatedAt: 'desc' }, take: 30, select: { title: true, topic: true, brief: true } });
    const nicheText = [lock?.title, lock?.audience, ...projects.flatMap((p) => [p.title, p.topic, p.brief?.slice(0, 300)])].filter(Boolean).join(' ');
    const terms = keywords(nicheText, '', 24).map(normalise).filter((t) => /^[\p{L}\p{N}]+$/u.test(t));
    const rank = new Map<string, number>();
    if (terms.length && items.length) {
      const rows = await this.prisma.$queryRaw<{ id: string; r: number }[]>`
        SELECT id, ts_rank_cd(tsv, to_tsquery('simple', ${terms.join(' | ')}))::float8 AS r FROM intel_items WHERE id = ANY(${items.map((i) => i.id)}::uuid[])`;
      for (const r of rows) rank.set(r.id, r.r);
    }

    // Novelty against the client's past videos and decided opportunities; prior from posts that did well (§9).
    const past = await this.prisma.$queryRaw<{ t: string; good: boolean }[]>`
      SELECT coalesce(v.title, pr.title) || ' ' || coalesce(v.topic, pr.topic, '') AS t,
        EXISTS (SELECT 1 FROM posts p JOIN post_outcomes o ON o.post_id = p.id WHERE p.video_id = v.id AND o.baseline_n >= 3 AND o.score > 0.5) AS good
      FROM videos v JOIN projects pr ON pr.id = v.project_id WHERE v.client_id = ${clientId}::uuid ORDER BY v.created_at DESC LIMIT 200`;
    const decided = await this.prisma.intelOpportunity.findMany({ where: { clientId, status: { not: 'new' } }, select: { title: true, clusterKey: true } });
    const pastKw = [...past.map((p) => keywords(p.t, '')), ...decided.map((d) => keywords(d.title, ''))];
    const goodKw = past.filter((p) => p.good).map((p) => keywords(p.t, ''));

    const now = Date.now();
    const scored = await Promise.all(clusters.map(async (c) => {
      const main = c.items.filter((i) => !i.duplicate_of);
      const seed = main.sort((a, b) => +b.at - +a.at)[0] ?? c.items[0]!;
      const r = Math.max(0, ...c.items.map((i) => rank.get(i.id) ?? 0));
      const relevance = terms.length ? 0.2 + 0.8 * (r / (r + 0.5)) : 0.5;
      const recent = c.items.filter((i) => now - +i.at < 3 * DAY).length;
      const sources = new Set(c.items.map((i) => i.source_id)).size;
      const velocity = Math.max(0.1, 1 - Math.exp(-(recent + 0.5 * (sources - 1)) / 2));
      const novelty = 1 - Math.max(0, ...pastKw.map((k) => jaccard(c.keywords, k)));
      const prior = 0.85 + 0.3 * Math.max(0, ...goodKw.map((k) => jaccard(c.keywords, k)));
      const score = Math.max(0, Math.min(100, Math.round(100 * relevance * (0.35 + 0.65 * velocity) * (0.3 + 0.7 * novelty) * prior)));
      return { c, seed, relevance, velocity, novelty, prior, score, sources };
    }));
    const top = scored.sort((a, b) => b.score - a.score || b.c.items.length - a.c.items.length).slice(0, MAX_OPPORTUNITIES);

    for (const s of top) {
      const topic = clip(s.seed.title.replace(/[.!?]+$/, ''), 70);
      const hints = await this.learning.hints(clientId, `${clientId}|${s.c.key}`).catch(() => ({ hookType: null, lengthBucket: null }));
      const order: HookType[] = [...new Set<HookType>([hints.hookType ?? 'question', 'question', 'statistic', 'how_to', 'bold_claim'])].slice(0, 3);
      const hooks = order.map((type) => ({ type, text: clip(HOOKS[type](topic), 140) }));
      const format = /^\s*(how|why)\b/i.test(topic) ? 'how-to' : /\b\d+\b/.test(topic) ? 'listicle' : 'explainer';
      const cites = await this.citations(s.c);
      const angle = `${s.c.items.length} mention${s.c.items.length === 1 ? '' : 's'} from ${s.sources} source${s.sources === 1 ? '' : 's'} in the last ${OPPORTUNITY_WINDOW_DAYS} days. ${s.novelty >= 0.7 ? 'New for this client.' : 'Close to a past video: find a fresh angle.'}`;
      const data = {
        title: topic, angle, hooks: hooks as unknown as Prisma.InputJsonValue, format, lengthS: LENGTH_OF[hints.lengthBucket ?? ''] ?? 30,
        platform: (client.defaultPlatforms[0] as string | undefined) ?? null, score: s.score,
        relevance: round(s.relevance), velocity: round(s.velocity), novelty: round(s.novelty), prior: round(s.prior),
        mentions: s.c.items.length, sources: s.sources, itemIds: s.c.items.map((i) => i.id), citations: cites as unknown as Prisma.InputJsonValue, lastSeenAt: new Date(),
      };
      const existing = await this.prisma.intelOpportunity.findUnique({ where: { clientId_clusterKey: { clientId, clusterKey: s.c.key } }, select: { status: true } });
      if (!existing) await this.prisma.intelOpportunity.createMany({ data: [{ ...data, workspaceId: client.workspaceId, clientId, clusterKey: s.c.key }], skipDuplicates: true });
      else if (existing.status === 'new') await this.prisma.intelOpportunity.update({ where: { clientId_clusterKey: { clientId, clusterKey: s.c.key } }, data });
      else await this.prisma.intelOpportunity.update({ where: { clientId_clusterKey: { clientId, clusterKey: s.c.key } }, data: { mentions: data.mentions, sources: data.sources, lastSeenAt: data.lastSeenAt } });
    }
    // Undecided opportunities whose story is gone (or fell out of the top) are removed; decided ones stay as history.
    await this.prisma.intelOpportunity.deleteMany({ where: { clientId, status: 'new', clusterKey: { notIn: top.map((s) => s.c.key) } } });
    return top.length;
  }

  /** Up to three citations: each a stored chunk (the first passage) of a fetched item, never model-made text. */
  private async citations(c: Cluster): Promise<OpportunityCitation[]> {
    const pick = [...c.items].sort((a, b) => Number(!!a.duplicate_of) - Number(!!b.duplicate_of) || +b.at - +a.at).slice(0, 3);
    const chunks = await this.prisma.intelChunk.findMany({ where: { itemId: { in: pick.map((i) => i.id) }, seq: 0 }, select: { id: true, itemId: true, text: true } });
    return pick.map((i) => {
      const ch = chunks.find((x) => x.itemId === i.id);
      return { itemId: i.id, chunkId: ch?.id ?? null, url: i.url, title: i.title, quote: ch ? clip(ch.text.replace(/\s+/g, ' '), 220) : '', publishedAt: i.at.toISOString() };
    });
  }

  async listOpportunities(a: AuthContext, clientId: string, q: { status: 'new' | 'used' | 'dismissed' | 'all'; limit: number }): Promise<{ items: OpportunityView[] }> {
    await this.client(a, clientId);
    const rows = await this.prisma.intelOpportunity.findMany({
      where: { clientId, ...(q.status === 'all' ? {} : { status: q.status }) }, orderBy: [{ score: 'desc' }, { lastSeenAt: 'desc' }], take: q.limit,
    });
    return { items: rows.map(toOpportunityView) };
  }

  async patchOpportunity(a: AuthContext, id: string, status: 'new' | 'used' | 'dismissed'): Promise<OpportunityView> {
    const o = await this.prisma.intelOpportunity.findFirst({ where: { id, workspaceId: a.workspaceId } });
    if (!o) throw Errors.notFound('Opportunity');
    const row = await this.prisma.intelOpportunity.update({ where: { id }, data: { status, statusBy: a.userId } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'intel.opportunity.status', targetType: 'intel_opportunity', targetId: id, before: { status: o.status }, after: { status }, ip: a.ip });
    return toOpportunityView(row);
  }

  /**
   * docs/38 §3.5 Autopilot (planner, no person): the client's open opportunities, best score first, leaving out the
   * given ids and titles (the ones its videos used in the last 60 days). Read-only; `claimForSchedule` takes one.
   */
  async openForSchedule(clientId: string, exclude: { ids: string[]; titles: string[] }, limit = 5): Promise<{ id: string; title: string; angle: string; score: number }[]> {
    const titles = new Set(exclude.titles.map((t) => t.trim().toLowerCase()));
    const rows = await this.prisma.intelOpportunity.findMany({
      where: { clientId, status: 'new', ...(exclude.ids.length ? { id: { notIn: exclude.ids } } : {}) },
      orderBy: [{ score: 'desc' }, { lastSeenAt: 'desc' }], take: limit + titles.size, select: { id: true, title: true, angle: true, score: true },
    });
    return rows.filter((o) => !titles.has(o.title.trim().toLowerCase())).slice(0, limit);
  }

  /** Marks an open opportunity used by a scheduled video (atomic: false when another planner took it first). Audited. */
  async claimForSchedule(id: string, by: { workspaceId: string; projectId: string }): Promise<boolean> {
    const r = await this.prisma.intelOpportunity.updateMany({ where: { id, workspaceId: by.workspaceId, status: 'new' }, data: { status: 'used', statusBy: null } });
    if (!r.count) return false;
    await this.audit.record({ workspaceId: by.workspaceId, actorKind: 'system', action: 'intel.opportunity.status', targetType: 'intel_opportunity', targetId: id, before: { status: 'new' }, after: { status: 'used', by: 'autopilot', projectId: by.projectId } });
    return true;
  }

  /** Gives a claimed opportunity back (its slot was planned by another worker first). */
  async releaseForSchedule(id: string, workspaceId: string): Promise<void> {
    await this.prisma.intelOpportunity.updateMany({ where: { id, workspaceId, status: 'used', statusBy: null }, data: { status: 'new' } });
  }
}

const round = (x: number) => Math.round(x * 1000) / 1000;

function toSourceView(s: IntelSource, items: number): SourceView {
  return {
    id: s.id, clientId: s.clientId, kind: s.kind as SourceKind, url: s.url, title: s.title, status: s.status as SourceView['status'],
    lastError: s.lastError, lastFetchedAt: s.lastFetchedAt?.toISOString() ?? null, nextFetchAt: s.status === 'active' ? s.nextFetchAt?.toISOString() ?? null : null,
    fetchEveryMinutes: s.fetchEveryMin, items, createdAt: s.createdAt.toISOString(),
  };
}

function toOpportunityView(o: IntelOpportunity): OpportunityView {
  return {
    id: o.id, clientId: o.clientId, title: o.title, angle: o.angle, hooks: o.hooks as unknown as OpportunityView['hooks'], format: o.format, lengthSeconds: o.lengthS,
    platform: (o.platform as SocialPlatform | null) ?? null, score: o.score, factors: { relevance: o.relevance, velocity: o.velocity, novelty: o.novelty, prior: o.prior },
    mentions: o.mentions, sources: o.sources, citations: o.citations as unknown as OpportunityCitation[], status: o.status as OpportunityView['status'],
    firstSeenAt: o.firstSeenAt.toISOString(), lastSeenAt: o.lastSeenAt.toISOString(),
  };
}
