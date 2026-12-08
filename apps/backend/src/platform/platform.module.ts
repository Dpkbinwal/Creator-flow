import { Global, Injectable, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { config } from './config';
import { QueueService } from './queues';
import { InteractiveJobs } from './interactive';
import { RealtimePublisher } from './realtime';
import { PeriodicJobs } from './scheduler';
import { ReadReplica } from './read-replica';
import { tenantExtension } from './tenant';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    const url = process.env.DATABASE_URL ?? '';
    // Explicit pool size unless the URL already sets one (load test, docs/04 NFR-PERF-07).
    super(url && !/[?&]connection_limit=/.test(url) ? { datasources: { db: { url: `${url}${url.includes('?') ? '&' : '?'}connection_limit=${config.DB_POOL_SIZE}` } } } : undefined);
  }
  /** docs/29 §4.3: a client whose tenant-model queries are confined to this workspace (see platform/tenant.ts). */
  tenant(workspaceId: string) {
    return this.$extends(tenantExtension(workspaceId));
  }
  async onModuleInit() {
    await this.$connect();
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }
}

@Injectable()
export class RedisService extends Redis implements OnModuleDestroy {
  constructor() {
    super(config.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false, lazyConnect: false });
    this.on('error', () => {}); // surfaced through health checks and callers, not as crashes
  }
  async onModuleDestroy() {
    this.disconnect();
  }
}

/** Shared infrastructure (docs/07 §1 src/platform). Global so modules don't re-import it. */
@Global()
@Module({
  providers: [PrismaService, RedisService, QueueService, RealtimePublisher, PeriodicJobs, InteractiveJobs,
    { provide: ReadReplica, useFactory: (p: PrismaService) => new ReadReplica(p), inject: [PrismaService] }],
  exports: [PrismaService, RedisService, QueueService, RealtimePublisher, PeriodicJobs, InteractiveJobs, ReadReplica],
})
export class PlatformModule {}
