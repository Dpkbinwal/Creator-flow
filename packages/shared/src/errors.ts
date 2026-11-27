// Step error classes (docs/07 §6). Workers classify every failure into one of these.
import type { ErrorClass } from './pipeline';

export class StepError extends Error {
  constructor(readonly errorClass: ErrorClass, message: string, readonly retryAfterMs?: number) {
    super(message);
    this.name = errorClass;
  }
  get retryable() {
    return this.errorClass === 'TransientError';
  }
}

export const TransientError = (m: string, retryAfterMs?: number) => new StepError('TransientError', m, retryAfterMs);
export const PermanentError = (m: string) => new StepError('PermanentError', m);
export const BadOutputError = (m: string) => new StepError('BadOutputError', m);
