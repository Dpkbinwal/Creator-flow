import { Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import Redis from 'ioredis';
import { Server } from 'socket.io';
import { config, runsApi } from '../../../platform/config';
import { logger } from '../../../platform/logger';
import { PrismaService } from '../../../platform/platform.module';
import { channel } from '../../../platform/queues';
import { SessionsService } from '../../auth/public';

const parseCookies = (header = '') =>
  Object.fromEntries(header.split(';').map((p) => p.trim().split('=')).filter((kv) => kv.length === 2).map(([k, v]) => [k, decodeURIComponent(v)]));

/**
 * Live status over Socket.IO at /ws (docs/09 §3, docs/07 §10).
 * Auth = the session cookie; the Origin must be an allowed web origin (blocks cross-site WebSocket hijacking).
 * Every API instance subscribes to the Redis channels itself, so this scales horizontally (ADR-009).
 */
@Injectable()
export class RealtimeGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private io?: Server;
  private sub?: Redis;

  constructor(
    private readonly host: HttpAdapterHost,
    private readonly sessions: SessionsService,
    private readonly prisma: PrismaService,
  ) {}

  onApplicationBootstrap() {
    if (!runsApi) return;
    const origins = config.WEB_ORIGINS.split(',').map((o) => o.trim());
    this.io = new Server(this.host.httpAdapter.getHttpServer(), {
      path: '/ws',
      transports: ['websocket'],
      cors: { origin: origins, credentials: true },
      allowRequest: (req, cb) => cb(null, !req.headers.origin || origins.includes(req.headers.origin)),
    });

    this.io.use(async (socket, next) => {
      // docs/35 B1: the mobile app sends its bearer access token in the handshake (`auth: { token }`) instead of a cookie.
      const cookie = parseCookies(socket.handshake.headers.cookie)['cf_session'];
      const bearer = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
      const s = cookie
        ? await this.sessions.resolve(cookie).catch(() => null)
        : typeof bearer === 'string' ? await this.sessions.resolve(bearer, 'bearer').catch(() => null) : null;
      if (!s) return next(new Error('UNAUTHENTICATED'));
      if (!s.workspaceId || (s.workspaceStatus !== 'active' && !s.impersonatorUserId)) return next(new Error('NO_WORKSPACE')); // reconnects after a switch
      socket.data.workspaceId = s.workspaceId;
      next();
    });

    this.io.on('connection', (socket) => {
      const ws = socket.data.workspaceId as string;
      void socket.join(`ws:${ws}`);
      socket.on('join', async (msg: { room?: string }, ack?: (r: { ok: boolean }) => void) => {
        const m = /^run:([0-9a-f-]{36})$/.exec(msg?.room ?? '');
        // Joining a run room is authorised by workspace (docs/09 §3).
        const ok = !!m && !!(await this.prisma.workflowRun.findFirst({ where: { id: m[1], workspaceId: ws }, select: { id: true } }).catch(() => null));
        if (ok) void socket.join(msg.room!);
        ack?.({ ok });
      });
      socket.on('leave', (msg: { room?: string }) => { if (msg?.room) void socket.leave(msg.room); });
    });

    this.sub = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
    this.sub.on('error', () => {});
    void this.sub.psubscribe(channel.realtimePattern).catch(() => {});
    this.sub.on('pmessage', (_p, ch, msg) => {
      const rest = ch.slice(`${config.QUEUE_PREFIX}:rt:`.length); // "run:<id>" | "ws:<id>"
      try {
        const e = JSON.parse(msg) as { type: string; payload: unknown };
        this.io?.to(rest).emit(e.type, e.payload);
      } catch { /* ignore malformed */ }
    });
    logger.info('[api] realtime gateway on /ws');
  }

  async onModuleDestroy() {
    this.sub?.disconnect();
    await new Promise<void>((r) => (this.io ? this.io.close(() => r()) : r()));
  }
}
