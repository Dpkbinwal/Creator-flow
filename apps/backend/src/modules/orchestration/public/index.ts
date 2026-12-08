// The ONLY importable surface of the orchestration module (docs/06 §4 boundary rules).
export { OrchestrationModule } from '../orchestration.module';
/** docs/29 §5.2: the run commands and queries (start, control, gates), each asserting the policy for its actor. */
export { RunsService } from '../internal/runs.service';
