/**
 * docs/34 §6d — Phase 0 style benchmark. Picks the best model per style × price band from real renders.
 *
 *   pnpm --filter @cf/backend style-bench                       # estimate only: prints the plan and its cost, spends $0
 *   pnpm --filter @cf/backend style-bench -- --run --cap 150    # real calls on fal.ai (needs FAL_KEY in .env)
 *   options: --styles claymation,anime  --briefs 3  --models 3  --out ../../docs/benchmarks/style-bench
 *
 * For each style it draws one keyframe per brief with the style's Pro keyframe model, then animates that keyframe with
 * the first `--models` fal video models of each AI tier (Pro = mid band, Ultra = top band) as a 5 s clip. Every file is
 * saved under a random blind id; `blind.md` lists them for the reviewers without model names and `key.json` maps the
 * ids back. Cost is the catalog price × units the adapters report; the run stops before any call that would pass the
 * cap. Spend is printed per call. Nothing here touches the database.
 */
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1]!.startsWith('--') ? process.argv[i + 1]! : def;
};
const RUN = process.argv.includes('--run');
const CAP = Math.min(500, Math.max(1, Number(arg('cap', '150'))));
const BRIEF_COUNT = Math.min(5, Math.max(1, Number(arg('briefs', '3'))));
const MODELS_PER_BAND = Math.min(5, Math.max(1, Number(arg('models', '3'))));
const OUT = path.resolve(process.cwd(), arg('out', '../../docs/benchmarks/style-bench'), new Date().toISOString().slice(0, 10));

/** docs/34 §6d: five fixed briefs (product explainer, story, listicle, news, motivational). */
const BRIEFS = [
  'a barista hands a steaming cup of coffee across a small cafe counter, morning light',
  'a young fox explorer discovers a glowing map inside a hollow tree',
  'three colourful kitchen gadgets lined up on a bright countertop, one lights up',
  'a city street at dusk with people checking a big public screen showing a rocket launch',
  'a runner reaches the top of a hill at sunrise and raises both arms',
].slice(0, BRIEF_COUNT);

const CLIP_MS = 5000;

async function main() {
  const shared = await import('@cf/shared');
  const { VIDEO_STYLES, providerDef } = shared;
  const styles = arg('styles', '').split(',').map((s) => s.trim()).filter(Boolean);
  const chosen = VIDEO_STYLES.filter((s) => (styles.length ? styles.includes(s.id) : true));

  const priceOf = (id: string, units: Record<string, number>) => {
    const p = providerDef(id)!.price;
    return p.kind === 'per_image' ? p.usd * (units.images ?? 1) : p.kind === 'per_second' ? p.usd * (units.seconds ?? 0) : 0;
  };

  // ── the plan ──
  type Job = { style: string; brief: number; kind: 'image' | 'video'; provider: string; tier: string; estUsd: number };
  const jobs: Job[] = [];
  for (const s of chosen) {
    const needsStill = s.tiers.pro.lane !== 'code' || s.tiers.ultra.lane !== 'code';
    if (!needsStill) continue;
    const imageId = [...s.tiers.ultra.image, ...s.tiers.pro.image].find((id) => providerDef(id)?.vendor === 'fal.ai') ?? 'fal-flux';
    BRIEFS.forEach((_, b) => {
      jobs.push({ style: s.id, brief: b, kind: 'image', provider: imageId, tier: 'keyframe', estUsd: priceOf(imageId, { images: 1 }) });
      for (const tier of ['pro', 'ultra'] as const) {
        if (s.tiers[tier].lane !== 'ai_video') continue;
        const models = s.tiers[tier].video.filter((id) => providerDef(id)?.vendor === 'fal.ai').slice(0, MODELS_PER_BAND);
        for (const m of models) {
          if (jobs.some((j) => j.style === s.id && j.brief === b && j.provider === m)) continue;
          // Veo makes 4/6/8 s (a 5 s ask becomes 6 s); the others make 5 s.
          const secs = /veo/.test(m) ? 6 : 5;
          jobs.push({ style: s.id, brief: b, kind: 'video', provider: m, tier, estUsd: priceOf(m, { seconds: secs }) });
        }
      }
    });
  }
  const est = jobs.reduce((a, j) => a + j.estUsd, 0);
  console.log(`Style bench: ${chosen.length} styles × ${BRIEFS.length} briefs → ${jobs.length} calls (${jobs.filter((j) => j.kind === 'video').length} clips), estimated $${est.toFixed(2)}; cap $${CAP}.`);
  if (!RUN) {
    const byStyle = new Map<string, number>();
    for (const j of jobs) byStyle.set(j.style, (byStyle.get(j.style) ?? 0) + j.estUsd);
    for (const [s, usd] of byStyle) console.log(`  ${s.padEnd(22)} $${usd.toFixed(2)}`);
    console.log('Estimate only. Add --run (and FAL_KEY in .env) to spend.');
    return;
  }
  const key = process.env.FAL_KEY;
  if (!key) throw new Error('FAL_KEY is not set in .env: the bench needs the platform fal key.');
  if (est > CAP) console.log(`Note: the plan ($${est.toFixed(2)}) is above the cap; it will stop at $${CAP}.`);

  const { falImageAdapter, falVideoAdapter } = await import('./modules/ai-gateway/internal/fal');
  const style = (id: string) => VIDEO_STYLES.find((s) => s.id === id)!;
  fs.mkdirSync(OUT, { recursive: true });
  const stills = new Map<string, Buffer>();
  const rows: { blind: string; style: string; brief: number; kind: string; provider: string; tier: string; ok: boolean; usd: number; ms: number; file: string | null; error: string | null }[] = [];
  let spent = 0;

  for (const j of jobs) {
    if (spent + j.estUsd > CAP) { console.log(`Cap reached ($${spent.toFixed(2)}); stopping.`); break; }
    const s = style(j.style);
    const prompt = `${BRIEFS[j.brief]}. ${s.recipe.stylePrompt}`;
    const blind = randomBytes(4).toString('hex');
    const t0 = Date.now();
    try {
      const signal = AbortSignal.timeout(10 * 60_000);
      let file: string;
      let usd: number;
      if (j.kind === 'image') {
        const r = await falImageAdapter(j.provider).image!({ prompt, negativePrompt: s.recipe.negativePrompt, width: 1080, height: 1920, seed: `bench|${j.style}|${j.brief}` }, key, signal);
        stills.set(`${j.style}|${j.brief}`, r.data);
        file = path.join(OUT, `${blind}.jpg`);
        fs.writeFileSync(file, r.data);
        usd = priceOf(j.provider, r.units);
      } else {
        const still = stills.get(`${j.style}|${j.brief}`);
        if (!still) throw new Error('no keyframe for this brief (its image call failed)');
        const r = await falVideoAdapter(j.provider).video!({ png: still, prompt: `${prompt}. ${s.recipe.motion}`, negativePrompt: s.recipe.negativePrompt, durationMs: CLIP_MS, width: 1080, height: 1920, fps: 30, seed: `bench|${j.style}|${j.brief}` }, key, signal);
        file = path.join(OUT, `${blind}.mp4`);
        fs.writeFileSync(file, r.data);
        usd = priceOf(j.provider, r.units);
      }
      spent += usd;
      rows.push({ blind, ...j, ok: true, usd, ms: Date.now() - t0, file: path.basename(file), error: null });
      console.log(`  ✓ ${j.style} b${j.brief} ${j.provider} ${((Date.now() - t0) / 1000).toFixed(0)} s $${usd.toFixed(3)} (total $${spent.toFixed(2)})`);
    } catch (e) {
      rows.push({ blind, ...j, ok: false, usd: 0, ms: Date.now() - t0, file: null, error: (e as Error).message.slice(0, 200) });
      console.log(`  ✗ ${j.style} b${j.brief} ${j.provider}: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  // ── reports: a blind sheet for reviewers, the key, and a cost/latency table per model ──
  const shuffled = [...rows.filter((r) => r.ok && r.kind === 'video')].sort(() => Math.random() - 0.5);
  const blindMd = ['# Style bench: blind review sheet', '', 'Score each clip 1–5 for **on-style look**, **motion quality** and **consistency with its still**. Model names are hidden.', '',
    '| Clip | Style | Brief | Look | Motion | Consistency |', '|---|---|---|---|---|---|',
    ...shuffled.map((r) => `| ${r.file} | ${r.style} | ${r.brief + 1} | | | |`)].join('\n');
  fs.writeFileSync(path.join(OUT, 'blind.md'), blindMd);
  fs.writeFileSync(path.join(OUT, 'key.json'), JSON.stringify(rows, null, 2));
  const per = new Map<string, { n: number; ok: number; usd: number; ms: number[] }>();
  for (const r of rows) {
    const k = `${r.provider}`;
    const v = per.get(k) ?? { n: 0, ok: 0, usd: 0, ms: [] };
    v.n++; if (r.ok) { v.ok++; v.usd += r.usd; v.ms.push(r.ms); }
    per.set(k, v);
  }
  const p50 = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]! : 0);
  const summary = ['# Style bench: cost and latency', '', `Date ${new Date().toISOString()} · spent $${spent.toFixed(2)} of $${CAP} cap · ${rows.length} calls`, '',
    '| Provider | Calls | OK | Spent | p50 latency |', '|---|---|---|---|---|',
    ...[...per].map(([k, v]) => `| ${k} | ${v.n} | ${v.ok} | $${v.usd.toFixed(2)} | ${(p50(v.ms) / 1000).toFixed(0)} s |`)].join('\n');
  fs.writeFileSync(path.join(OUT, 'summary.md'), summary);
  console.log(`\nWrote ${OUT}\\{blind.md, key.json, summary.md} and ${rows.filter((r) => r.ok).length} files. Spent $${spent.toFixed(2)}.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
