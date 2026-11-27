// The ONLY importable surface of the production module (docs/06 §4 boundary rules).
export { ProductionModule } from '../production.module';
export { ProductionProcessor, PRODUCTION_NODES } from '../internal/processor.service';
export { ProductionService } from '../internal/production.service';
