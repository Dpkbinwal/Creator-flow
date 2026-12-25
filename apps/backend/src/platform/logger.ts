import { randomUUID } from 'crypto';
import pino from 'pino';
import pinoHttp from 'pino-http';
import { config } from './config';
import { logContext } from './log-context';

export const logger = pino({
  level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL,
  // NFR-OBS-01: the current job's run_id/step_id/job_id/attempt/provider on every line (platform/log-context.ts).
  mixin: logContext,
  // Never log credentials or session material (docs/11).
  redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]', 'res.headers["set-cookie"]'],
});

export const httpLogger = pinoHttp({
  logger,
  genReqId: (req, res) => {
    const incoming = req.headers['x-request-id'];
    const id = typeof incoming === 'string' && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader('x-request-id', id);
    return id;
  },
  // The OAuth callback query carries a one-time code and state, and a client report PDF link may carry the report
  // token (docs/38 §3.9 `?t=`): log the path only.
  serializers: {
    req: (req: { url?: string }) => (req.url?.includes('/social-accounts/callback') || req.url?.includes('/client-report/pdf') ? { ...req, url: `${req.url.split('?')[0]}?[redacted]` } : req),
  },
  autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/health/live' || req.url === '/health/ready' || req.url === '/health/version' },
});
