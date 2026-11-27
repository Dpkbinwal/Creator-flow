import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import type { Request, Response } from 'express';
import type { ApiErrorBody, ErrorCode } from '@cf/shared';
import { AppError } from './errors';
import { logger } from './logger';

const CODE_BY_STATUS: Record<number, ErrorCode> = {
  400: 'VALIDATION_FAILED', 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 404: 'NOT_FOUND',
  409: 'CONFLICT', 412: 'PRECONDITION_FAILED', 413: 'VALIDATION_FAILED', 429: 'RATE_LIMITED',
};

/** Renders every error in the standard format (docs/09 §1) and never leaks internals. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(err: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { id?: string }>();
    const res = ctx.getResponse<Response>();
    const requestId = req.id ? String(req.id) : undefined;

    let status = 500;
    let body: ApiErrorBody['error'] = { code: 'INTERNAL', message: 'Something went wrong.', requestId };

    if (err instanceof AppError) {
      status = err.status;
      body = { code: err.code, message: err.message, details: err.details, requestId };
    } else if (err instanceof HttpException) {
      status = err.getStatus();
      body = { code: CODE_BY_STATUS[status] ?? 'INTERNAL', message: status === 404 ? 'Route not found.' : err.message, requestId };
    } else if ((err as { type?: string })?.type === 'entity.parse.failed') {
      status = 400;
      body = { code: 'VALIDATION_FAILED', message: 'Request body is not valid JSON.', requestId };
    }

    if (status >= 500) {
      logger.error({ err, requestId }, 'unhandled error');
      Sentry.captureException(err);
    }
    if (status === 429) res.setHeader('Retry-After', '60'); // every limiter uses a 60 s window
    res.status(status).json({ error: body } satisfies ApiErrorBody);
  }
}
