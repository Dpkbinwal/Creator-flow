'use client';
// AI models (docs/10, docs/18 §4 "AI Model Settings"; FR-AI-01..07, FR-BUD-01..04).
// Everything is live server state: routes, provider health (refreshed every 30 s and on focus), keys, budgets and spend.
import { HEALTH_STATUSES } from '@cf/shared';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { clockTime, cx, HEALTH, HealthDot } from '../../../components/ai';
import { BUDGETS_KEY, BudgetPanel } from '../../../components/ai-budget';
import { ClaudeCodeCard } from '../../../components/ai-claude-code';
import { ProviderList, PROVIDERS_KEY, SimulationLab } from '../../../components/ai-providers';
import { PresetSwitch, RouteCard } from '../../../components/ai-routing';
import { Icon, type IconName } from '../../../components/icons';
import { Button, Card, Empty, ErrorBanner, PageHeader, Spinner } from '../../../components/ui';
import { api, type AiProviderView, type AiRoutesView, type BudgetsView, type Capability, type Mode, type Preset, atLeast } from '../../../lib/api';
import { useAiLive } from '../../../lib/live';
import { useMe } from '../../../lib/session';

const ROUTES_KEY = ['ai-routes'];

export default function AiModelsPage() {
  useAiLive();
  const { data: me } = useMe();
  const isAdmin = atLeast(me?.role, 'admin');
  const qc = useQueryClient();

  const routes = useQuery({
    queryKey: ROUTES_KEY,
    queryFn: async () => (await api<AiRoutesView>('/ai/routes')).data,
    refetchOnWindowFocus: true,
  });
  const providers = useQuery({
    queryKey: PROVIDERS_KEY,
    queryFn: async () => (await api<{ items: AiProviderView[] }>('/ai/providers')).data.items,
    refetchInterval: 30_000, // FR-AI-05
    refetchOnWindowFocus: true,
  });
  const budgets = useQuery({
    queryKey: BUDGETS_KEY,
    enabled: isAdmin,
    queryFn: async () => (await api<BudgetsView>('/budgets')).data,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  const applyPreset = useMutation({
    mutationFn: async (preset: Preset) => (await api<AiRoutesView>('/ai/routes', { method: 'PUT', body: { preset } })).data,
    onSuccess: (d) => qc.setQueryData(ROUTES_KEY, d),
  });
  const saveRoute = useMutation({
    mutationFn: async (r: { capability: Capability; mode: Mode; order: string[] }) => (await api<AiRoutesView>('/ai/routes', { method: 'PUT', body: { routes: [r] } })).data,
    onMutate: () => applyPreset.reset(),
    onSuccess: (d) => qc.setQueryData(ROUTES_KEY, d),
  });

  // /ai#budget etc.: scroll once the section exists (content arrives after the first render).
  const scrolled = useRef(false);
  const ready = !!routes.data && !!providers.data && (!isAdmin || !budgets.isLoading);
  useEffect(() => {
    if (!ready || scrolled.current || !window.location.hash) return;
    scrolled.current = true;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [ready]);

  const r = routes.data;
  const list = providers.data ?? [];
  const simulation = r?.simulation ?? list.some((p) => p.key?.simulated);

  const sections: { id: string; label: string; show: boolean }[] = [
    { id: 'claude-code', label: 'Claude Code', show: true },
    { id: 'routing', label: 'Routing', show: true },
    { id: 'providers', label: 'Providers & keys', show: true },
    { id: 'lab', label: 'Simulation lab', show: isAdmin && !!r?.simulation },
    { id: 'budget', label: 'Budget & spend', show: isAdmin },
  ];

  return (
    <>
      <PageHeader
        title="AI models"
        subtitle="Choose which AI does each job, in what order, and how much it may spend. Every provider sits behind the same adapter, so you can swap one without touching your workflows."
      />

      <div className="space-y-3">
        {simulation && (
          <div role="note" aria-label="Simulation mode" className="flex gap-3 rounded-card border border-info/30 bg-info-soft px-4 py-3">
            <Icon name="flask" className="mt-0.5 h-4 w-4 shrink-0 text-info" />
            <div className="text-base">
              <p className="font-medium text-fg">Simulation mode: no real AI calls are made</p>
              <p className="mt-0.5 text-fg-2">
                Every provider is simulated with a dummy key, so runs, fallbacks and budgets behave as they will in production.
                Costs shown are realistic estimates, not charges. Add real keys below when you are ready to go live.
              </p>
              {r?.claudeCode.model && <p className="mt-1 font-medium text-fg">Except Claude Code, which is on: writing, Motion scenes and pictures are real.</p>}
            </div>
          </div>
        )}
        {!isAdmin && me && (
          <div className="flex gap-3 rounded-card border border-line bg-surface-2 px-4 py-3 text-base text-fg-2">
            <Icon name="lock" className="mt-0.5 h-4 w-4 shrink-0" />
            <span>You can see how AI work is routed and how each provider is doing. Only admins can change routes, keys and budgets.</span>
          </div>
        )}
        <div className="flex gap-3 rounded-card border border-line px-4 py-3 text-sm text-fg-2">
          <Icon name="lock" className="mt-0.5 h-4 w-4 shrink-0 text-fg-3" />
          <span>API keys are sent once to the server vault and never returned to the browser. Only a masked hint such as <code className="font-mono">AIza…x9Qk</code> is shown.</span>
        </div>
      </div>

      <nav aria-label="Sections" className="mt-5 flex flex-wrap gap-1.5">
        {sections.filter((s) => s.show).map((s) => (
          <a key={s.id} href={`#${s.id}`} className="rounded-ctl border border-line-2 px-2.5 py-1 text-sm text-fg-2 hover:bg-surface-2 hover:text-fg">{s.label}</a>
        ))}
      </nav>

      <HealthSummary providers={providers} />

      {/* ───────── Claude Code ───────── */}
      <Section id="claude-code" icon="code" title="Claude Code" body="Use the Claude subscription you already have, through the Claude Code app on this computer. Switch it off at any time; nothing else changes.">
        {routes.isLoading ? <Spinner /> : r && <ClaudeCodeCard routes={r} isAdmin={isAdmin} routesKey={ROUTES_KEY} />}
      </Section>

      {/* ───────── Routing ───────── */}
      <Section id="routing" icon="route" title="Routing" body="Pick a preset, then fine-tune any job. The router uses the first provider in a job's list that is allowed by its mode, healthy, has quota left and fits the budget.">
        {routes.isLoading ? <Spinner /> : routes.error ? <LoadError error={routes.error} onRetry={() => routes.refetch()} /> : r && (
          <>
            <PresetSwitch routes={r} isAdmin={isAdmin} busy={applyPreset.isPending || saveRoute.isPending} onApply={(p) => applyPreset.mutate(p)} />
            <div className="mt-3 space-y-2">
              <ErrorBanner error={applyPreset.error} />
              <ErrorBanner error={saveRoute.error} />
              {applyPreset.isSuccess && <p className="text-sm text-ok" role="status">Preset applied. New steps use it right away; steps already running finish on their current provider.</p>}
            </div>
            <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
              {r.routes.map((route) => (
                <RouteCard
                  key={route.capability}
                  route={route}
                  preset={r.preset}
                  providers={list}
                  isAdmin={isAdmin}
                  saving={applyPreset.isPending || (saveRoute.isPending && saveRoute.variables?.capability === route.capability)}
                  onSave={(x) => saveRoute.mutateAsync(x)}
                />
              ))}
            </div>
            {providers.isLoading && <p className="mt-2 text-sm text-fg-3">Loading provider health…</p>}
          </>
        )}
      </Section>

      {/* ───────── Providers & keys ───────── */}
      <Section id="providers" icon="key" title="Providers & keys" body="Health refreshes every 30 seconds. Prices and free-tier limits come from the provider catalog.">
        {providers.isLoading ? <Spinner /> : providers.error && !providers.data ? <LoadError error={providers.error} onRetry={() => providers.refetch()} /> : list.length === 0 ? (
          <Empty title="No providers configured" body="The provider catalog is empty. It is seeded when the backend starts." />
        ) : <ProviderList providers={list} isAdmin={isAdmin} />}
      </Section>

      {/* ───────── Simulation lab ───────── */}
      {isAdmin && r?.simulation && list.length > 0 && (
        <Section id="lab" icon="flask" title="Simulation lab" body="For testing only. Works while simulation mode is on and never touches a real provider.">
          <SimulationLab providers={list} />
        </Section>
      )}

      {/* ───────── Budget & spend ───────── */}
      {isAdmin ? (
        <Section id="budget" icon="wallet" title="Budget & spend" body="Hard caps for the workspace, each run and each client, and where this month's money went.">
          {budgets.isLoading ? <Spinner /> : budgets.error ? <LoadError error={budgets.error} onRetry={() => budgets.refetch()} /> : budgets.data && <BudgetPanel budgets={budgets.data} />}
        </Section>
      ) : (
        <section id="budget" className="mt-10 scroll-mt-6">
          <Card className="flex gap-3 px-4 py-3 text-base text-fg-2"><Icon name="wallet" className="mt-0.5 h-4 w-4 shrink-0" />Budgets and spend are visible to admins only.</Card>
        </section>
      )}
    </>
  );
}

function Section({ id, icon, title, body, children }: { id: string; icon: IconName; title: string; body: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="mt-10 scroll-mt-6">
      <div className="mb-4 flex items-start gap-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-surface-2 text-fg-2"><Icon name={icon} /></span>
        <div>
          <h2 id={`${id}-h`} className="text-md font-semibold tracking-tight">{title}</h2>
          <p className="mt-0.5 max-w-3xl text-sm text-fg-2">{body}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="space-y-3">
      <ErrorBanner error={error} />
      <Button variant="secondary" onClick={onRetry}><Icon name="retry" className="h-3.5 w-3.5" />Try again</Button>
    </div>
  );
}

function HealthSummary({ providers }: { providers: UseQueryResult<AiProviderView[]> }) {
  const list = providers.data ?? [];
  const counts = HEALTH_STATUSES.map((s) => [s, list.filter((p) => p.health.status === s).length] as const).filter(([, n]) => n > 0);
  const open = list.filter((p) => p.breaker !== 'closed').length;
  return (
    <Card className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
      <span className="flex items-center gap-2 text-sm font-medium"><Icon name="pulse" className="h-4 w-4 text-fg-3" />Provider health</span>
      {providers.isLoading ? <span className="text-sm text-fg-3">Checking…</span> : providers.error && !providers.data ? <span className="text-sm text-bad">Could not load provider health.</span> : (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Providers by health">
          {counts.map(([s, n]) => (
            <li key={s} className="flex items-center gap-1.5"><HealthDot status={s} /><span className="font-mono">{n}</span><span className="text-fg-2">{HEALTH[s].label.toLowerCase()}</span></li>
          ))}
          {open > 0 && <li className="text-bad">{open} circuit breaker{open > 1 ? 's' : ''} not closed</li>}
        </ul>
      )}
      <span className="ml-auto flex items-center gap-3 text-xs text-fg-3">
        {providers.dataUpdatedAt > 0 && <span className={cx(providers.isFetching && 'animate-pulse')}>{providers.isFetching ? 'Refreshing…' : `Updated ${clockTime(providers.dataUpdatedAt)} · every 30 s`}</span>}
        {providers.error && providers.data && <span className="text-warn">Last refresh failed; showing the previous check.</span>}
        <Button variant="ghost" className="h-7 px-2 text-xs" disabled={providers.isFetching} onClick={() => providers.refetch()}><Icon name="retry" className="h-3.5 w-3.5" />Refresh</Button>
      </span>
    </Card>
  );
}
