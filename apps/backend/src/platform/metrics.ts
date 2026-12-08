// docs/29 §4.4: Prometheus metrics, needed before autoscaling (ADR-009 #9). A tiny in-process registry in the
// Prometheus text format (no extra dependency): counters and histograms are recorded where the work happens; gauges
// (queue depth and age, event-loop lag, memory) are read when scraped. Each process (api, worker, or both) serves
// its own numbers on METRICS_PORT; Prometheus adds the instance label. Workers autoscale on queue AGE per lane.
import { createServer, type Server } from 'http';
import { monitorEventLoopDelay } from 'perf_hooks';

type Labels = Record<string, string>;
const key = (l: Labels) => Object.keys(l).sort().map((k) => `${k}="${String(l[k]).replace(/["\\\n]/g, '_')}"`).join(',');

class Counter {
  readonly values = new Map<string, number>();
  constructor(readonly name: string, readonly help: string) {}
  inc(labels: Labels = {}, by = 1) { const k = key(labels); this.values.set(k, (this.values.get(k) ?? 0) + by); }
  render() {
    const out = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const [k, v] of this.values) out.push(`${this.name}${k ? `{${k}}` : ''} ${v}`);
    return out.join('\n');
  }
}

class Histogram {
  private readonly series = new Map<string, { counts: number[]; sum: number; n: number }>();
  constructor(readonly name: string, readonly help: string, readonly buckets: number[]) {}
  observe(labels: Labels, value: number) {
    const k = key(labels);
    let s = this.series.get(k);
    if (!s) this.series.set(k, (s = { counts: this.buckets.map(() => 0), sum: 0, n: 0 }));
    this.buckets.forEach((b, i) => { if (value <= b) s!.counts[i]!++; });
    s.sum += value; s.n++;
  }
  render() {
    const out = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const [k, s] of this.series) {
      const pre = k ? `${k},` : '';
      this.buckets.forEach((b, i) => out.push(`${this.name}_bucket{${pre}le="${b}"} ${s.counts[i]}`));
      out.push(`${this.name}_bucket{${pre}le="+Inf"} ${s.n}`, `${this.name}_sum${k ? `{${k}}` : ''} ${s.sum}`, `${this.name}_count${k ? `{${k}}` : ''} ${s.n}`);
    }
    return out.join('\n');
  }
}

const SECONDS = [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600, 1200];

export const metrics = {
  /** One pipeline step finished (any outcome), by node and outcome (succeeded | retrying | failed). */
  stepSeconds: new Histogram('cf_step_duration_seconds', 'Pipeline step execution time', SECONDS),
  /** One scene task finished. */
  taskSeconds: new Histogram('cf_task_duration_seconds', 'Scene task execution time', SECONDS),
  /** AI provider calls through the gateway, by provider, capability and outcome (ok | error). */
  providerCalls: new Counter('cf_provider_calls_total', 'AI provider calls'),
  providerSeconds: new Histogram('cf_provider_call_seconds', 'AI provider call latency', SECONDS),
  /** Money spent on AI, in USD, by provider. Divide by finished videos for cost per video. */
  aiCostUsd: new Counter('cf_ai_cost_usd_total', 'AI spend in USD'),
  /** Posts that reached the platform, by platform and outcome (published | failed). */
  posts: new Counter('cf_posts_total', 'Publish outcomes'),
  /** Periodic singleton jobs (platform/scheduler.ts), by job and outcome (ran | skipped | failed). */
  periodic: new Counter('cf_periodic_runs_total', 'Periodic job runs'),
};

/** Gauges read at scrape time (queue depth/age come from the QueueService, registered at boot). */
type GaugeSource = () => Promise<string>;
const gaugeSources: GaugeSource[] = [];
/** Registers a scrape-time gauge source; returns its remover (call it on shutdown). */
export const addGauges = (fn: GaugeSource) => {
  gaugeSources.push(fn);
  return () => { const i = gaugeSources.indexOf(fn); if (i >= 0) gaugeSources.splice(i, 1); };
};

const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();

export async function renderMetrics(): Promise<string> {
  const mem = process.memoryUsage();
  const lines = [
    '# HELP cf_event_loop_lag_seconds Event loop delay p99 since the last scrape', '# TYPE cf_event_loop_lag_seconds gauge',
    `cf_event_loop_lag_seconds ${(loop.percentile(99) / 1e9).toFixed(6)}`,
    '# HELP cf_process_resident_bytes Resident memory', '# TYPE cf_process_resident_bytes gauge', `cf_process_resident_bytes ${mem.rss}`,
    '# HELP cf_process_heap_used_bytes Heap in use', '# TYPE cf_process_heap_used_bytes gauge', `cf_process_heap_used_bytes ${mem.heapUsed}`,
  ];
  loop.reset();
  const parts = [lines.join('\n'), ...Object.values(metrics).map((m) => m.render())];
  for (const g of gaugeSources) parts.push(await g().catch(() => ''));
  return `${parts.filter(Boolean).join('\n')}\n`;
}

/** Serves GET /metrics on its own port (works for api and worker-only processes). Optional bearer token. */
export function startMetricsServer(port: number, token?: string): Server {
  const server = createServer((req, res) => {
    // Liveness for worker-only processes, which serve no other HTTP (docs/29 §7 V1: the render worker's healthcheck).
    // Reveals nothing, so it needs no token.
    if (req.url === '/healthz' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/plain' }).end('ok'); return; }
    if (req.url !== '/metrics' || req.method !== 'GET') { res.writeHead(404).end(); return; }
    if (token && req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401).end(); return; }
    renderMetrics().then((body) => res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }).end(body), () => res.writeHead(500).end());
  });
  server.listen(port);
  return server;
}
