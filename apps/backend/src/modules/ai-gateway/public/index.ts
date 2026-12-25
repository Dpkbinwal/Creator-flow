// The ONLY importable surface of the ai-gateway module (docs/06 §4 boundary rules).
export { AiGatewayModule } from '../ai-gateway.module';
export { AiGatewayService as AiGateway } from '../internal/gateway.service';
export type { EstimateShape } from '../internal/gateway.service';
// docs/29 §5.2 application service for AI keys, prices, routes and budgets.
export { AiSettingsService } from '../internal/ai-settings.service';
export { BudgetService as AiBudget } from '../internal/budget.service';
export { BreakerService as AiCircuits } from '../internal/state.services';
export { GateRequired, RegenerateScenes, isProvidersExhausted } from '../internal/types';
export type { CallRequest, CallResult, CallScope, NodeRequest, NodeResult, SimulateOptions, TextImage, UsageCall } from '../internal/types';
export type { StockClip } from '../internal/stock';
export { stockQuery } from '../internal/stock';
// docs/37 phase B: per-speaker voice turns joined into one track.
export { joinWavs } from '../internal/engines/wav';
