import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../modules/auth/public';
import { PrismaService, RedisService } from '../platform/platform.module';
import { config } from '../platform/config';
import { buildInfo } from '../platform/production';

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Public()
  @Get()
  async check() {
    const [db, cache] = await Promise.all([
      this.prisma.$queryRaw`select 1`.then(() => 'up').catch(() => 'down'),
      this.redis.ping().then(() => 'up').catch(() => 'down'),
    ]);
    return { status: db === 'up' && cache === 'up' ? 'ok' : 'degraded', role: config.ROLE, db, redis: cache };
  }

  /** What is running (version, commit, environment): deploy and rollback checks. */
  @Public()
  @Get('version')
  version() { return buildInfo(); }

  /** Liveness: the process answers (docs/09 §2.8). */
  @Public()
  @Get('live')
  live() { return { status: 'ok' }; }

  /** Readiness: Postgres and Redis reachable; 503 otherwise ("API down" alert source, docs/15 §5). */
  @Public()
  @Get('ready')
  async ready() {
    const r = await this.check();
    if (r.status !== 'ok') throw new ServiceUnavailableException(r);
    return r;
  }
}
