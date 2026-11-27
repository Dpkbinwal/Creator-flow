// The ONLY importable surface of the audit module (docs/06 §4 boundary rules).
export { AuditModule } from '../audit.module';
export { AuditService } from '../internal/audit.service';
export type { AuditEvent } from '../internal/audit.service';
