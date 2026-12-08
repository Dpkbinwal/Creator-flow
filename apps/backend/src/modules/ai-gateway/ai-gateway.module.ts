import { Module, OnModuleDestroy } from '@nestjs/common';
import { AuditModule } from '../audit/public';
import { RenderModule } from '../render/public';
import { AiController } from './internal/ai.controller';
import { AiSettingsService } from './internal/ai-settings.service';
import { SettingsCache } from './internal/settings-cache';
import { BudgetService } from './internal/budget.service';
import { shutdownVoiceEngines } from './internal/engines/voice';
import { AiGatewayService } from './internal/gateway.service';
import { BreakerService, KeysService, OverridesService, QuotaService, RoutesService, SimulationService } from './internal/state.services';

/** Phase 3: the Provider Router, keys, routes, breakers, quotas and budgets (docs/07 §7). Simulated until real keys. */
@Module({
  imports: [AuditModule, RenderModule],
  controllers: [AiController],
  providers: [AiSettingsService, SettingsCache, AiGatewayService, BudgetService, KeysService, RoutesService, BreakerService, QuotaService, SimulationService, OverridesService],
  exports: [AiGatewayService, BudgetService, BreakerService, AiSettingsService],
})
export class AiGatewayModule implements OnModuleDestroy {
  /** Stops the local voice engine worker thread (Kokoro/Whisper) with the app. */
  onModuleDestroy() {
    return shutdownVoiceEngines();
  }
}
