// Generates grafana/dashboards/creatorflow-ops.json. Edit here, then: node ops/observability/gen-dashboard.cjs ops/observability/grafana/dashboards/creatorflow-ops.json
const ds = { type: 'prometheus', uid: 'cf-prometheus' };
let id = 1, y = 0;
const panels = [];
const row = (title) => { panels.push({ type: 'row', id: id++, title, collapsed: false, gridPos: { h: 1, w: 24, x: 0, y: y++ }, panels: [] }); };
let x = 0, rowH = 0;
const place = (w, h) => { if (x + w > 24) { x = 0; y += rowH; rowH = 0; } const g = { h, w, x, y }; x += w; rowH = Math.max(rowH, h); return g; };
const flush = () => { if (x) { y += rowH; x = 0; rowH = 0; } };
const ts = (title, targets, unit = 'short', w = 12, h = 8, desc) => panels.push({
  type: 'timeseries', id: id++, title, description: desc, datasource: ds, gridPos: place(w, h),
  fieldConfig: { defaults: { unit, custom: { lineWidth: 2, fillOpacity: 8, showPoints: 'never' } }, overrides: [] },
  options: { legend: { displayMode: 'table', placement: 'right', calcs: ['lastNotNull', 'max'] }, tooltip: { mode: 'multi', sort: 'desc' } },
  targets: targets.map(([expr, legendFormat], i) => ({ datasource: ds, expr, legendFormat, refId: String.fromCharCode(65 + i) })),
});
const stat = (title, expr, unit, thresholds, desc) => panels.push({
  type: 'stat', id: id++, title, description: desc, datasource: ds, gridPos: place(4, 4),
  fieldConfig: { defaults: { unit, decimals: unit === 'currencyUSD' ? 2 : undefined, thresholds: { mode: 'absolute', steps: thresholds.map(([v, color]) => ({ value: v, color })) } }, overrides: [] },
  options: { colorMode: 'background', graphMode: 'area', reduceOptions: { calcs: ['lastNotNull'] }, textMode: 'value' },
  targets: [{ datasource: ds, expr, refId: 'A' }],
});

row('Overview');
stat('Videos finished (24 h)', 'sum(increase(cf_step_duration_seconds_count{node="edit",outcome="succeeded"}[24h]))', 'short', [[null, 'blue']], 'Edit steps that succeeded: one per rendered video version.');
stat('AI spend (24 h)', 'sum(increase(cf_ai_cost_usd_total[24h]))', 'currencyUSD', [[null, 'green'], [50, 'orange'], [200, 'red']]);
stat('Cost per video (24 h)', 'sum(increase(cf_ai_cost_usd_total[24h])) / clamp_min(sum(increase(cf_step_duration_seconds_count{node="edit",outcome="succeeded"}[24h])), 1)', 'currencyUSD', [[null, 'green'], [1, 'orange'], [4, 'red']], 'AI spend divided by finished videos. Premium videos dominate.');
stat('Oldest waiting job', 'max(cf_queue_oldest_waiting_seconds)', 's', [[null, 'green'], [120, 'orange'], [900, 'red']], 'Across all lanes. Autoscaling keys on this, per lane.');
stat('Provider errors (10 m)', 'sum(rate(cf_provider_calls_total{outcome="error"}[10m])) / clamp_min(sum(rate(cf_provider_calls_total[10m])), 1e-9)', 'percentunit', [[null, 'green'], [0.1, 'orange'], [0.25, 'red']]);
stat('Processes up', 'sum(up{job="creatorflow"})', 'short', [[null, 'red'], [1, 'green']]);
flush();

row('Queues (docs/29 §4.1 lanes)');
ts('Oldest waiting job per lane', [['max by (queue) (cf_queue_oldest_waiting_seconds)', '{{queue}}']], 's', 12, 8, 'The autoscaling signal: scale a lane on how long its oldest job has waited, not on CPU.');
ts('Waiting jobs per lane', [['max by (queue) (cf_queue_jobs{state=~"waiting|paused"})', '{{queue}}']], 'short');
ts('Active jobs per lane', [['max by (queue) (cf_queue_jobs{state="active"})', '{{queue}}']], 'short');
ts('Delayed and failed jobs', [['max by (queue) (cf_queue_jobs{state="delayed"})', 'delayed {{queue}}'], ['max by (queue) (cf_queue_jobs{state="failed"})', 'failed {{queue}}']], 'short');
flush();

row('Pipeline');
ts('Step time p95 by node', [['histogram_quantile(0.95, sum by (le, node) (rate(cf_step_duration_seconds_bucket[15m])))', '{{node}}']], 's');
ts('Step time p50 by node', [['histogram_quantile(0.50, sum by (le, node) (rate(cf_step_duration_seconds_bucket[15m])))', '{{node}}']], 's');
ts('Step outcomes per minute', [['sum by (outcome) (rate(cf_step_duration_seconds_count[5m])) * 60', '{{outcome}}']], 'short');
ts('Scene task time p95', [['histogram_quantile(0.95, sum by (le, node) (rate(cf_task_duration_seconds_bucket[15m])))', '{{node}}']], 's');
flush();

row('AI providers');
ts('Calls per minute', [['sum by (provider, outcome) (rate(cf_provider_calls_total[5m])) * 60', '{{provider}} {{outcome}}']], 'short');
ts('Error ratio', [['sum by (provider) (rate(cf_provider_calls_total{outcome="error"}[10m])) / clamp_min(sum by (provider) (rate(cf_provider_calls_total[10m])), 1e-9)', '{{provider}}']], 'percentunit');
ts('Latency p95', [['histogram_quantile(0.95, sum by (le, provider) (rate(cf_provider_call_seconds_bucket[15m])))', '{{provider}}']], 's');
ts('AI spend per hour', [['sum by (provider) (increase(cf_ai_cost_usd_total[1h]))', '{{provider}}']], 'currencyUSD');
flush();

row('Render (docs/29 §7 V1)');
ts('Render slots', [['sum(cf_render_jobs_running)', 'running'], ['sum(cf_render_jobs_waiting)', 'waiting for a slot']], 'short');
ts('Chromium', [['sum(cf_render_browsers)', 'browsers open'], ['sum(increase(cf_render_browser_recycles_total[1h]))', 'recycled / h']], 'short');
ts('Temp dirs swept per hour', [['sum(increase(cf_render_swept_dirs_total[1h]))', 'swept']], 'short', 12, 6);
ts('Edit step time p95', [['histogram_quantile(0.95, sum by (le) (rate(cf_step_duration_seconds_bucket{node="edit"}[30m])))', 'edit p95'], ['histogram_quantile(0.95, sum by (le) (rate(cf_task_duration_seconds_bucket{node="video"}[30m])))', 'scene clip p95']], 's', 12, 6);
flush();

row('Processes');
ts('Event loop lag p99', [['cf_event_loop_lag_seconds', '{{instance}}']], 's');
ts('Memory', [['cf_process_resident_bytes', 'rss {{instance}}'], ['cf_process_heap_used_bytes', 'heap {{instance}}']], 'bytes');
flush();

row('Publishing and jobs');
ts('Posts per hour', [['sum by (platform, outcome) (increase(cf_posts_total[1h]))', '{{platform}} {{outcome}}']], 'short');
ts('Periodic jobs per hour', [['sum by (exported_job, outcome) (increase(cf_periodic_runs_total[1h]))', '{{exported_job}} {{outcome}}']], 'short');
flush();

const dash = {
  uid: 'creatorflow-ops', title: 'CreatorFlow · Operations', tags: ['creatorflow'], timezone: 'browser', schemaVersion: 39, version: 1,
  refresh: '30s', time: { from: 'now-6h', to: 'now' }, editable: false, graphTooltip: 1,
  description: 'docs/29 §4.4: queues per lane, pipeline step times, providers, cost per video, render, processes. Provisioned from ops/observability.',
  panels,
};
require('fs').writeFileSync(process.argv[2], JSON.stringify(dash, null, 2) + '\n');
console.log(panels.length, 'panels');
