import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHmac, randomUUID } from 'crypto';
import * as http from 'http';
import * as https from 'https';
import { config, runsWorker } from '../../../platform/config';
import { decryptSecret, encryptSecret, randomToken } from '../../../platform/crypto';
import { Errors } from '../../../platform/errors';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { RealtimePublisher, type RealtimeEvent } from '../../../platform/realtime';
import type { AuthContext } from '../../auth/public';
import { AuditService } from '../../audit/public';
import { resolveTarget } from '../../../platform/ssrf';

/** Events a receiver can subscribe to (docs/29 §6.4). */
export const WEBHOOK_EVENTS = ['run.completed', 'run.failed', 'run.gate_waiting', 'review.decided', 'post.published', 'post.failed', 'analytics.updated'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number] | 'ping';

const MAX_ENDPOINTS = 10;
const BACKOFF_MS = [30_000, 120_000, 600_000, 3_600_000, 6 * 3_600_000]; // then failed (6 tries in all)
const DISABLE_AFTER = 20; // consecutive failed deliveries
const TIMEOUT_MS = 10_000;
const allowPrivate = () => config.WEBHOOK_ALLOW_PRIVATE === 'true';

/** Realtime hint → webhook event (null = not a webhook event). Published after the source transaction committed. */
function toWebhook(e: RealtimeEvent): { event: WebhookEvent; data: Record<string, unknown> } | null {
  const p = e.payload;
  switch (e.type) {
    case 'run.status':
      if (p.status === 'completed') return { event: 'run.completed', data: { runId: p.runId } };
      if (p.status === 'failed') return { event: 'run.failed', data: { runId: p.runId } };
      if (p.status === 'waiting') return { event: 'run.gate_waiting', data: { runId: p.runId, gateReason: p.gateReason ?? null } };
      return null;
    case 'approval.updated':
      return p.status === 'approved' || p.status === 'changes_requested' ? { event: 'review.decided', data: { approvalId: p.approvalId, versionId: p.versionId ?? null, decision: p.status } } : null;
    case 'post.updated':
      if (p.status === 'published') return { event: 'post.published', data: { postId: p.postId } };
      if (p.status === 'failed') return { event: 'post.failed', data: { postId: p.postId } };
      return null;
    case 'analytics.updated':
      return { event: 'analytics.updated', data: { day: p.day ?? null } };
    default:
      return null;
  }
}

/** `v1=` HMAC-SHA256 over `<timestamp>.<body>` (the receiver recomputes it and rejects old timestamps). */
export const signature = (secret: string, timestamp: string, body: string) => `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

/**
 * Outbound webhooks (docs/29 §6.4). Endpoints subscribe to events; every matching event becomes a delivery row
 * (a Postgres queue). Worker processes claim due rows with SKIP LOCKED (safe on every replica), POST them signed,
 * retry with backoff, and disable an endpoint after 20 failures in a row. Destinations must be public addresses,
 * checked when saved and again at each send, with the connection pinned to the checked address; no redirects.
 */
@Injectable()
export class WebhooksService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private ticking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimePublisher,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap() {
    this.realtime.onEvent((ws, e) => {
      const w = toWebhook(e);
      if (w) void this.enqueue(ws, w.event, w.data).catch((err) => logger.warn({ err: (err as Error).message }, 'webhook enqueue failed'));
    });
    if (runsWorker) this.timer = setInterval(() => void this.tick(), config.WEBHOOK_TICK_MS);
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  // ───────────────────────── endpoints ─────────────────────────

  view(e: { id: string; url: string; events: string[]; enabled: boolean; disabledReason: string | null; failures: number; createdAt: Date }) {
    return { id: e.id, url: e.url, events: e.events, enabled: e.enabled, disabledReason: e.disabledReason, failures: e.failures, createdAt: e.createdAt.toISOString() };
  }

  async list(a: AuthContext) {
    const rows = await this.prisma.webhookEndpoint.findMany({ where: { workspaceId: a.workspaceId }, orderBy: { createdAt: 'desc' } });
    return { items: rows.map((r) => this.view(r)), events: WEBHOOK_EVENTS };
  }

  async create(a: AuthContext, body: { url?: unknown; events?: unknown }) {
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    const events = Array.isArray(body.events) ? [...new Set(body.events)] : [];
    if (!events.length || !events.every((e) => (WEBHOOK_EVENTS as readonly unknown[]).includes(e))) throw Errors.validation([{ path: ['events'], message: `Pick events from: ${WEBHOOK_EVENTS.join(', ')}.` }]);
    try { await resolveTarget(url, allowPrivate()); } catch (e) { throw Errors.validation([{ path: ['url'], message: (e as Error).message }]); }
    if ((await this.prisma.webhookEndpoint.count({ where: { workspaceId: a.workspaceId } })) >= MAX_ENDPOINTS) throw Errors.conflict(`A workspace can have at most ${MAX_ENDPOINTS} webhook endpoints.`);
    const secret = `whsec_${randomToken(24)}`;
    const row = await this.prisma.webhookEndpoint.create({ data: { workspaceId: a.workspaceId, url, secretEnc: encryptSecret(secret), events: events as string[], createdBy: a.userId } });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'webhook.create', targetType: 'webhook_endpoint', targetId: row.id, after: { url, events }, ip: a.ip });
    return { ...this.view(row), secret }; // shown once
  }

  async update(a: AuthContext, id: string, body: { enabled?: unknown; events?: unknown }) {
    const e = await this.prisma.webhookEndpoint.findFirst({ where: { id, workspaceId: a.workspaceId } });
    if (!e) throw Errors.notFound('Webhook endpoint');
    const data: Prisma.WebhookEndpointUpdateInput = {};
    if (typeof body.enabled === 'boolean') Object.assign(data, { enabled: body.enabled, ...(body.enabled ? { disabledReason: null, failures: 0 } : { disabledReason: 'Turned off by the team' }) });
    if (body.events !== undefined) {
      const events = Array.isArray(body.events) ? [...new Set(body.events)] : [];
      if (!events.length || !events.every((x) => (WEBHOOK_EVENTS as readonly unknown[]).includes(x))) throw Errors.validation([{ path: ['events'], message: `Pick events from: ${WEBHOOK_EVENTS.join(', ')}.` }]);
      data.events = events as string[];
    }
    const row = await this.prisma.webhookEndpoint.update({ where: { id }, data });
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'webhook.update', targetType: 'webhook_endpoint', targetId: id, after: { enabled: row.enabled, events: row.events }, ip: a.ip });
    return this.view(row);
  }

  async remove(a: AuthContext, id: string) {
    const r = await this.prisma.webhookEndpoint.deleteMany({ where: { id, workspaceId: a.workspaceId } });
    if (!r.count) throw Errors.notFound('Webhook endpoint');
    await this.audit.record({ workspaceId: a.workspaceId, actorKind: 'user', actorId: a.userId, action: 'webhook.delete', targetType: 'webhook_endpoint', targetId: id, ip: a.ip });
  }

  /** "Send test": a `ping` delivery through the normal queue. */
  async test(a: AuthContext, id: string) {
    const e = await this.prisma.webhookEndpoint.findFirst({ where: { id, workspaceId: a.workspaceId } });
    if (!e) throw Errors.notFound('Webhook endpoint');
    const d = await this.prisma.webhookDelivery.create({ data: { endpointId: e.id, workspaceId: e.workspaceId, event: 'ping', payload: this.envelope('ping', e.workspaceId, { message: 'Test delivery from CreatorFlow' }) } });
    return { deliveryId: d.id };
  }

  async deliveries(a: AuthContext, id: string) {
    const e = await this.prisma.webhookEndpoint.findFirst({ where: { id, workspaceId: a.workspaceId }, select: { id: true } });
    if (!e) throw Errors.notFound('Webhook endpoint');
    const rows = await this.prisma.webhookDelivery.findMany({ where: { endpointId: id }, orderBy: { createdAt: 'desc' }, take: 50 });
    return { items: rows.map((d) => ({ id: d.id, event: d.event, status: d.status, attempts: d.attempts, lastStatus: d.lastStatus, lastError: d.lastError, createdAt: d.createdAt.toISOString(), sentAt: d.sentAt?.toISOString() ?? null, nextTryAt: d.status === 'pending' ? d.nextTryAt.toISOString() : null })) };
  }

  // ───────────────────────── delivery ─────────────────────────

  private envelope(event: WebhookEvent, workspaceId: string, data: Record<string, unknown>) {
    return { id: randomUUID(), type: event, createdAt: new Date().toISOString(), workspaceId, data } as Prisma.InputJsonValue;
  }

  async enqueue(workspaceId: string, event: WebhookEvent, data: Record<string, unknown>) {
    const eps = await this.prisma.webhookEndpoint.findMany({ where: { workspaceId, enabled: true, events: { has: event } }, select: { id: true } });
    if (!eps.length) return 0;
    const payload = this.envelope(event, workspaceId, data);
    await this.prisma.webhookDelivery.createMany({ data: eps.map((e) => ({ endpointId: e.id, workspaceId, event, payload })) });
    return eps.length;
  }

  /** One pass: claim due deliveries (SKIP LOCKED + lease), send them in parallel. */
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        UPDATE webhook_deliveries SET lease_until = now() + interval '60 seconds'
        WHERE id IN (
          SELECT d.id FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
          WHERE d.status = 'pending' AND d.next_try_at <= now() AND (d.lease_until IS NULL OR d.lease_until < now()) AND e.enabled
          ORDER BY d.next_try_at LIMIT 20 FOR UPDATE OF d SKIP LOCKED)
        RETURNING id`;
      await Promise.all(rows.map((r) => this.deliver(r.id).catch((e) => logger.warn({ deliveryId: r.id, err: (e as Error).message }, 'webhook delivery crashed'))));
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'webhook pass failed');
    } finally {
      this.ticking = false;
    }
  }

  private async deliver(id: string) {
    const d = await this.prisma.webhookDelivery.findUnique({ where: { id }, include: { endpoint: true } });
    if (!d || d.status !== 'pending') return;
    const body = JSON.stringify(d.payload);
    const ts = String(Math.floor(Date.now() / 1000));
    let status = 0;
    let error: string | null = null;
    try {
      status = await this.post(d.endpoint.url, body, {
        'content-type': 'application/json', 'user-agent': 'CreatorFlow-Webhooks/1',
        'x-creatorflow-event': d.event, 'x-creatorflow-delivery': d.id, 'x-creatorflow-timestamp': ts,
        'x-creatorflow-signature': signature(decryptSecret(d.endpoint.secretEnc), ts, body),
      });
      if (status < 200 || status >= 300) error = status >= 300 && status < 400 ? `HTTP ${status} (redirects are not followed)` : `HTTP ${status}`;
    } catch (e) {
      error = (e as Error).message;
    }
    const attempts = d.attempts + 1;
    if (!error) {
      await this.prisma.$transaction([
        this.prisma.webhookDelivery.update({ where: { id }, data: { status: 'sent', attempts, lastStatus: status, lastError: null, sentAt: new Date(), leaseUntil: null } }),
        this.prisma.webhookEndpoint.update({ where: { id: d.endpointId }, data: { failures: 0 } }),
      ]);
      return;
    }
    const final = attempts > BACKOFF_MS.length;
    const wait = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)]! * config.BACKOFF_SCALE;
    const ep = await this.prisma.$transaction(async (tx) => {
      await tx.webhookDelivery.update({ where: { id }, data: { status: final ? 'failed' : 'pending', attempts, lastStatus: status || null, lastError: error!.slice(0, 500), nextTryAt: new Date(Date.now() + wait), leaseUntil: null } });
      return tx.webhookEndpoint.update({ where: { id: d.endpointId }, data: { failures: { increment: 1 } } });
    });
    if (ep.enabled && ep.failures >= DISABLE_AFTER) {
      await this.prisma.webhookEndpoint.update({ where: { id: ep.id }, data: { enabled: false, disabledReason: `Turned off after ${DISABLE_AFTER} failed deliveries in a row (last: ${error})` } });
      logger.warn({ endpointId: ep.id }, 'webhook endpoint disabled after repeated failures');
    }
  }

  /** POST with the connection pinned to the checked public address; no redirects; 10 s timeout; small response read. */
  private async post(raw: string, body: string, headers: Record<string, string>): Promise<number> {
    const t = await resolveTarget(raw, allowPrivate());
    const mod = t.url.protocol === 'https:' ? https : http;
    return new Promise<number>((resolve, reject) => {
      const req = mod.request(t.url, {
        method: 'POST',
        headers: { ...headers, 'content-length': Buffer.byteLength(body) },
        timeout: TIMEOUT_MS,
        // Pin: connect to the address we validated, whatever DNS says now.
        lookup: (_host, _opts, cb) => (cb as (e: Error | null, a: string, f: number) => void)(null, t.address, t.family),
      }, (res) => {
        let n = 0;
        res.on('data', (c: Buffer) => { n += c.length; if (n > 64_000) res.destroy(); });
        res.on('end', () => resolve(res.statusCode ?? 0));
        res.on('error', () => resolve(res.statusCode ?? 0));
      });
      req.on('timeout', () => req.destroy(new Error(`no answer within ${TIMEOUT_MS / 1000} s`)));
      req.on('error', reject);
      req.end(body);
    });
  }
}
