import 'reflect-metadata';
import * as Sentry from '@sentry/node';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureHttp } from './bootstrap';
import { startChaosHooks } from './platform/chaos';
import { config } from './platform/config';
import { logger } from './platform/logger';
import { startMetricsServer } from './platform/metrics';
import { assertProductionReady, buildInfo } from './platform/production';

// NFR-OBS-04: errors are tagged with the release (the deployed commit), so a regression points at its deploy.
if (config.SENTRY_DSN) Sentry.init({ dsn: config.SENTRY_DSN, environment: config.NODE_ENV, release: buildInfo().commit ?? buildInfo().version });
assertProductionReady(); // NFR-SEC-08: no dev secrets, plain HTTP or simulated providers in production
startChaosHooks(); // no-op unless CHAOS_FREEZE_FILE is set (chaos harness CH-03)

// One image, three roles (ADR-001): api | worker | all.
async function bootstrap() {
  const runApi = config.ROLE === 'api' || config.ROLE === 'all';
  const runWorker = config.ROLE === 'worker' || config.ROLE === 'all';

  if (runApi) {
    // rawBody: payment webhooks (Razorpay) are verified against the exact bytes they were signed over.
    const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'], rawBody: true });
    configureHttp(app);
    await app.listen(config.PORT);
    logger.info(`[api] listening on :${config.PORT}`);
  } else {
    // docs/29 §4.5: a worker-only process also closes cleanly on SIGTERM (BullMQ workers finish or hand back their
    // jobs, periodic schedulers stop, DB and Redis connections close) instead of being killed mid-job.
    const ctx = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
    ctx.enableShutdownHooks();
  }
  // docs/29 §4.4: queue depth/age, step and provider timings, AI spend, event-loop lag (each process its own).
  if (config.METRICS_PORT) { startMetricsServer(config.METRICS_PORT, config.METRICS_TOKEN); logger.info(`[metrics] :${config.METRICS_PORT}/metrics`); }
  if (runWorker) logger.info('[worker] processors, relay, reconciler and periodic jobs started');
}
bootstrap();
