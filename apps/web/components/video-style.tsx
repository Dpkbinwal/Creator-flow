'use client';
// docs/34 Phase 4: choose a named video style and a quality tier, and see what it costs before the run starts.
// The gallery previews are small animated SVGs drawn here (no assets to load); they hold still for people who ask for
// reduced motion. Prices come from the server (GET /styles, GET /credits/estimate), never from the client.
import { QUALITY_TIER_LABEL, type QualityTier, type StyleCatalogItem, type VideoStyleId } from '@cf/shared';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { creditsUsd, fmtCredits, useStyleCatalog, useStyleEstimate, useWallet } from '../lib/credits';
import { Dialog } from './dialog';
import { Icon } from './icons';
import { cx } from './list-kit';
import { Badge, Button, Skeleton } from './ui';

const TIERS: QualityTier[] = ['standard', 'pro', 'ultra'];
const TIER_NOTE: Record<QualityTier, string> = {
  standard: 'Uses your plan’s videos. No credits.',
  pro: 'AI motion on the key scenes. Uses credits.',
  ultra: 'Top models and more AI motion. Uses credits.',
};
const LANE_LABEL = { code: 'Animated by code', hybrid: 'AI stills, animated', ai_video: 'AI video on key scenes' } as const;
const PLAN_NAME: Record<string, string> = { free: 'Free', starter: 'Starter', creator: 'Creator', agency: 'Agency', enterprise: 'Enterprise' };

// ───────────────────────── previews ─────────────────────────

const ART_CSS = `
.cfa *{transform-box:fill-box;transform-origin:center}
@keyframes cfa-bounce{0%,100%{transform:translateY(0)}50%{transform:translateY(-14%)}}
@keyframes cfa-slide{from{transform:translateX(-60%)}to{transform:translateX(160%)}}
@keyframes cfa-spin{to{transform:rotate(360deg)}}
@keyframes cfa-pop{0%,40%{transform:scale(0)}55%{transform:scale(1.12)}65%,100%{transform:scale(1)}}
@keyframes cfa-draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
@keyframes cfa-wobble{0%,100%{transform:rotate(-4deg) scale(1,1)}50%{transform:rotate(4deg) scale(1.06,.94)}}
@keyframes cfa-drop{0%{transform:translateY(-160%)}30%,100%{transform:translateY(0)}}
@keyframes cfa-float{0%,100%{transform:translateY(0)}50%{transform:translateY(-8%)}}
@keyframes cfa-drift{from{transform:translateX(-20%)}to{transform:translateX(20%)}}
@keyframes cfa-fade{0%,100%{opacity:.35}50%{opacity:.9}}
@keyframes cfa-bar{0%,100%{transform:scaleY(.35)}50%{transform:scaleY(1)}}
@media (prefers-reduced-motion:reduce){.cfa *{animation:none!important}}
`;
let cssInjected = false;
function useArtCss() {
  useEffect(() => {
    if (cssInjected || typeof document === 'undefined') return;
    const el = document.createElement('style');
    el.dataset.cf = 'style-art';
    el.textContent = ART_CSS;
    document.head.appendChild(el);
    cssInjected = true;
  }, []);
}
const a = (name: string, s: number, extra = '') => ({ style: { animation: `cfa-${name} ${s}s ${extra || 'ease-in-out infinite'}` } });

function Art({ id }: { id: VideoStyleId }) {
  switch (id) {
    case 'cartoon_2d':
      return (<>
        <rect width="90" height="160" fill="#ffd84d" /><rect y="118" width="90" height="42" fill="#5bc26a" />
        <g {...a('bounce', 1.1)}><circle cx="45" cy="88" r="20" fill="#ff6b5b" stroke="#1d1d1f" strokeWidth="3" /><circle cx="38" cy="84" r="3.2" fill="#1d1d1f" /><circle cx="52" cy="84" r="3.2" fill="#1d1d1f" /><path d="M37 94q8 7 16 0" fill="none" stroke="#1d1d1f" strokeWidth="2.6" strokeLinecap="round" /></g>
      </>);
    case 'anime':
      return (<>
        <defs><linearGradient id="an-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#1b2a6b" /><stop offset="1" stopColor="#f2709c" /></linearGradient></defs>
        <rect width="90" height="160" fill="url(#an-sky)" />
        {[22, 48, 70, 96, 124].map((y, i) => <rect key={y} y={y} width="44" height="1.6" fill="#fff" opacity=".7" {...a('slide', 0.7 + i * 0.13, 'linear infinite')} />)}
        <path d="M45 40l5 14 15 1-12 9 4 15-12-9-12 9 4-15-12-9 15-1z" fill="#fff6c7" {...a('pop', 2.2)} />
      </>);
    case 'flat_vector':
      return (<>
        <rect width="90" height="160" fill="#eef1ff" />
        <circle cx="30" cy="56" r="18" fill="#5a46d4" {...a('float', 2.4)} />
        <rect x="46" y="74" width="28" height="28" rx="4" fill="#ff8a3d" {...a('spin', 6, 'linear infinite')} />
        <path d="M18 128l18-30 18 30z" fill="#2bb3a3" {...a('float', 3)} />
      </>);
    case 'comic_book':
      return (<>
        <defs><pattern id="cb-dots" width="6" height="6" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="1.6" fill="#f05a5a" /></pattern></defs>
        <rect width="90" height="160" fill="#fff4d6" /><rect x="6" y="8" width="78" height="66" fill="url(#cb-dots)" stroke="#111" strokeWidth="3" />
        <rect x="6" y="84" width="36" height="68" fill="#7cc6fe" stroke="#111" strokeWidth="3" /><rect x="48" y="84" width="36" height="68" fill="#ffd84d" stroke="#111" strokeWidth="3" />
        <g {...a('pop', 1.8)}><path d="M22 22h46a8 8 0 0 1 8 8v12a8 8 0 0 1-8 8H40l-10 9 2-9h-10a8 8 0 0 1-8-8V30a8 8 0 0 1 8-8z" fill="#fff" stroke="#111" strokeWidth="2.5" /><text x="45" y="41" fontSize="11" fontWeight="900" textAnchor="middle" fill="#111" fontFamily="system-ui">POW!</text></g>
      </>);
    case 'storybook':
      return (<>
        <rect width="90" height="160" fill="#fbf3e4" />
        <circle cx="62" cy="40" r="16" fill="#ffc98b" opacity=".75" {...a('fade', 4)} />
        <ellipse cx="30" cy="120" rx="44" ry="22" fill="#9ccf9a" opacity=".7" /><ellipse cx="72" cy="130" rx="36" ry="18" fill="#7fb8d8" opacity=".6" />
        <path d="M30 104c-6-14 4-26 12-20 8-6 18 6 12 20z" fill="#e9907f" opacity=".85" {...a('float', 3.4)} />
        <rect width="90" height="160" fill="none" stroke="#e7d6b8" strokeWidth="6" />
      </>);
    case 'sketch_whiteboard':
      return (<>
        <rect width="90" height="160" fill="#fdfdfb" />
        <g fill="none" stroke="#222" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path pathLength={1} strokeDasharray="1" d="M20 60h50M20 60v50h50V60M30 74h30M30 86h22" {...a('draw', 3, 'ease-in-out infinite alternate')} />
          <path pathLength={1} strokeDasharray="1" d="M45 118l-8 18M45 118l8 18M45 118v-8" {...a('draw', 3, 'ease-in-out .6s infinite alternate')} />
        </g>
        <circle cx="70" cy="38" r="7" fill="none" stroke="#e44" strokeWidth="2.4" pathLength={1} strokeDasharray="1" {...a('draw', 2, 'ease-in-out infinite alternate')} />
      </>);
    case 'claymation':
      return (<>
        <rect width="90" height="160" fill="#c9b79c" /><rect y="116" width="90" height="44" fill="#8c6f52" />
        <g {...a('wobble', 1, 'steps(4) infinite')}>
          <ellipse cx="45" cy="98" rx="20" ry="22" fill="#e46e52" /><ellipse cx="45" cy="66" rx="14" ry="13" fill="#f2b28d" />
          <circle cx="40" cy="64" r="2.4" fill="#2b1d14" /><circle cx="50" cy="64" r="2.4" fill="#2b1d14" /><ellipse cx="45" cy="71" rx="4" ry="2" fill="#a8483a" />
          <circle cx="38" cy="92" r="1" fill="#b94f39" /><circle cx="52" cy="104" r="1" fill="#b94f39" />
        </g>
      </>);
    case 'toy_bricks': {
      const brick = (x: number, y: number, w: number, c: string, d: number) => (
        <g key={`${x}-${y}`} {...a('drop', 2.6, `cubic-bezier(.3,1.4,.6,1) ${d}s infinite`)}>
          <rect x={x} y={y} width={w} height="14" rx="1.5" fill={c} />{Array.from({ length: Math.round(w / 10) }, (_, i) => <rect key={i} x={x + 2 + i * 10} y={y - 3} width="6" height="3" rx="1" fill={c} />)}
        </g>
      );
      return (<><rect width="90" height="160" fill="#dfefff" /><rect y="136" width="90" height="24" fill="#4caf50" />{brick(15, 122, 60, '#e53935', 0)}{brick(25, 105, 40, '#1e88e5', 0.25)}{brick(30, 88, 30, '#fdd835', 0.5)}</>);
    }
    case '3d_animation':
      return (<>
        <defs><radialGradient id="d3-ball" cx=".35" cy=".3" r=".75"><stop offset="0" stopColor="#fff" /><stop offset=".25" stopColor="#7fd3ff" /><stop offset="1" stopColor="#1a5ea8" /></radialGradient><linearGradient id="d3-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffe2c4" /><stop offset="1" stopColor="#f6a6a6" /></linearGradient></defs>
        <rect width="90" height="160" fill="url(#d3-bg)" /><ellipse cx="45" cy="128" rx="22" ry="5" fill="#000" fillOpacity=".22" {...a('fade', 2.2)} />
        <circle cx="45" cy="82" r="22" fill="url(#d3-ball)" {...a('float', 2.2)} />
      </>);
    case 'retro_low_poly':
      return (<>
        <rect width="90" height="160" fill="#140a2e" />
        {Array.from({ length: 7 }, (_, i) => <path key={i} d={`M${-40 + i * 25} 160L45 104`} stroke="#ff3fa4" strokeWidth=".8" opacity=".7" />)}
        {[112, 122, 136, 154].map((y) => <path key={y} d={`M0 ${y}H90`} stroke="#ff3fa4" strokeWidth=".8" opacity=".7" />)}
        <g {...a('spin', 8, 'linear infinite')}><path d="M45 40l18 22-18 22-18-22z" fill="#3fe0ff" /><path d="M45 40l18 22H27z" fill="#9af0ff" /><path d="M27 62h36L45 84z" fill="#1f8fb0" /></g>
        {Array.from({ length: 40 }, (_, i) => <rect key={i} y={i * 4} width="90" height="1" fill="#000" opacity=".25" />)}
      </>);
    case 'realistic_cinematic':
      return (<>
        <defs><linearGradient id="rc-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#0f2027" /><stop offset=".55" stopColor="#2c5364" /><stop offset="1" stopColor="#d9a066" /></linearGradient><radialGradient id="rc-vig" cx=".5" cy=".5" r=".7"><stop offset=".6" stopColor="#000" stopOpacity="0" /><stop offset="1" stopColor="#000" stopOpacity=".6" /></radialGradient></defs>
        <rect width="90" height="160" fill="url(#rc-sky)" /><path d="M0 120l20-16 16 10 22-22 32 28v40H0z" fill="#0b1418" />
        <circle cx="45" cy="104" r="10" fill="#ffd9a0" opacity=".8" {...a('drift', 6, 'ease-in-out infinite alternate')} />
        <rect width="90" height="160" fill="url(#rc-vig)" /><rect width="90" height="14" fill="#000" /><rect y="146" width="90" height="14" fill="#000" />
      </>);
    case 'motion_graphics':
    default:
      return (<>
        <rect width="90" height="160" fill="#101522" />
        {[0, 1, 2, 3].map((i) => <rect key={i} x={16 + i * 16} y="70" width="10" height="56" rx="2" fill={i % 2 ? '#ff3d6e' : '#f4f6fb'} style={{ transformOrigin: 'bottom', animation: `cfa-bar ${1 + i * 0.2}s ease-in-out infinite` }} />)}
        <text x="45" y="52" fontSize="15" fontWeight="800" textAnchor="middle" fill="#f4f6fb" fontFamily="system-ui" {...a('pop', 2)}>73%</text>
      </>);
  }
}

/** An animated 9:16 preview of a style. */
export function StyleArt({ id, className }: { id: VideoStyleId; className?: string }) {
  useArtCss();
  return (
    <svg viewBox="0 0 90 160" className={cx('cfa block h-full w-full', className)} aria-hidden preserveAspectRatio="xMidYMid slice">
      <Art id={id} />
    </svg>
  );
}

// ───────────────────────── gallery ─────────────────────────

/** Credit cost of a 60 s video per tier, for the gallery. */
function TierCosts({ s }: { s: StyleCatalogItem }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1">
      {TIERS.map((t) => {
        const x = s.tiers[t];
        return (
          <span key={t} title={`${QUALITY_TIER_LABEL[t]}: ${LANE_LABEL[x.lane]}`} className={cx('rounded-full border px-1.5 py-px text-[10.5px]', x.allowed ? 'border-line text-fg-2' : 'border-dashed border-line text-fg-3')}>
            {QUALITY_TIER_LABEL[t]} {x.estimate60s ? `~${fmtCredits(x.estimate60s)}` : 'free'}{!x.allowed && ' 🔒'}
          </span>
        );
      })}
    </div>
  );
}

export function StyleGallery({ value, onPick }: { value: VideoStyleId | null; onPick: (id: VideoStyleId | null) => void }) {
  const cat = useStyleCatalog();
  const [q, setQ] = useState('');
  const items = useMemo(() => (cat.data?.styles ?? []).filter((s) => !q || `${s.label} ${s.description}`.toLowerCase().includes(q.toLowerCase())), [cat.data, q]);
  if (cat.isLoading) return <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[260px] rounded-card" />)}</div>;
  if (cat.error) return <p className="text-sm text-bad">Could not load the styles. Try again.</p>;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search styles" aria-label="Search styles" className="h-9 w-full max-w-[240px] rounded-ctl border border-line bg-surface px-3 text-sm" />
        <span className="text-xs text-fg-3">Credits shown for a 60 s video. Your plan: {PLAN_NAME[cat.data!.planId] ?? cat.data!.planId}.</span>
      </div>
      <div role="radiogroup" aria-label="Video style" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        <button type="button" role="radio" aria-checked={value === null} onClick={() => onPick(null)}
          className={cx('flex flex-col items-start rounded-card border p-3 text-left transition', value === null ? 'border-accent ring-2 ring-accent/40' : 'border-line hover:border-fg-3')}>
          <span className="grid aspect-[9/16] w-full max-h-[150px] place-items-center rounded-ctl border border-dashed border-line bg-surface-2 text-fg-3"><Icon name="sliders" className="h-6 w-6" /></span>
          <span className="mt-2 font-medium">No named style</span>
          <span className="text-xs text-fg-3">The video mode and Style Pack decide the look, as before.</span>
        </button>
        {items.map((s) => (
          <button key={s.id} type="button" role="radio" aria-checked={value === s.id} onClick={() => onPick(s.id)}
            className={cx('group flex flex-col items-start rounded-card border p-3 text-left transition', value === s.id ? 'border-accent ring-2 ring-accent/40' : 'border-line hover:border-fg-3')}>
            <span className="relative w-full overflow-hidden rounded-ctl border border-line">
              <span className="block aspect-[9/16] max-h-[150px] w-full"><StyleArt id={s.id} /></span>
              {value === s.id && <span className="absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-full bg-accent text-white"><Icon name="check" className="h-3.5 w-3.5" /></span>}
            </span>
            <span className="mt-2 font-medium">{s.label}</span>
            <span className="line-clamp-2 text-xs text-fg-3">{s.description}</span>
            <TierCosts s={s} />
          </button>
        ))}
      </div>
    </div>
  );
}

// ───────────────────────── tier + estimate ─────────────────────────

export function TierPicker({ value, onChange, allowed, disabled }: { value: QualityTier; onChange: (t: QualityTier) => void; allowed: QualityTier[]; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label="Quality tier" className="grid grid-cols-3 gap-1 rounded-ctl border border-line bg-surface-2 p-1">
      {TIERS.map((t) => {
        const ok = allowed.includes(t);
        return (
          <button key={t} type="button" role="radio" aria-checked={value === t} disabled={disabled || !ok} onClick={() => onChange(t)}
            title={ok ? TIER_NOTE[t] : `${QUALITY_TIER_LABEL[t]} needs a higher plan`}
            className={cx('rounded-[6px] px-2 py-1.5 text-sm font-medium transition', value === t ? 'bg-surface text-fg shadow-sm' : 'text-fg-2 hover:text-fg', !ok && 'cursor-not-allowed opacity-50')}>
            {QUALITY_TIER_LABEL[t]}{!ok && <Icon name="lock" className="ml-1 inline h-3 w-3" />}
          </button>
        );
      })}
    </div>
  );
}

/** The credit cost of a style + tier for this video, against the wallet. */
export function EstimateBox({ style, tier, durationS, heroSeconds }: { style: VideoStyleId; tier: QualityTier; durationS: number; heroSeconds: number | null }) {
  const est = useStyleEstimate({ style, tier, durationS, heroSeconds });
  const e = est.data;
  if (!e) return <Skeleton className="h-[88px] rounded-ctl" />;
  const pct = e.available > 0 ? Math.min(100, Math.round((e.credits / e.available) * 100)) : 100;
  return (
    <div className={cx('rounded-ctl border p-3', !e.enough ? 'border-bad/50 bg-bad/5' : 'border-line bg-surface-2/60')} aria-live="polite">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-fg-2">{e.credits ? 'This video uses about' : 'This video uses'}</span>
        <span data-testid="style-estimate" className="font-mono text-lg font-semibold">{e.credits ? `${fmtCredits(e.credits)} credits` : '1 plan video'}</span>
      </div>
      {e.credits > 0 && (
        <>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Share of your available credits">
            <div className={cx('h-full rounded-full', e.enough ? 'bg-accent' : 'bg-bad')} style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1.5 text-xs text-fg-3">
            {e.perScene.map((p) => p.kind === 'keyframe' ? `${p.count} styled stills` : `${p.seconds}s AI motion`).join(' + ')} · ≈ {creditsUsd(e.credits)} · {fmtCredits(e.available)} available
          </p>
          {!e.enough && <p className="mt-1.5 text-sm text-bad">Not enough credits. <Link href="/billing#credits" className="font-medium underline underline-offset-2">Top up</Link> or pick Standard.</p>}
        </>
      )}
      {e.downgraded && <p className="mt-1.5 text-xs text-warn">{QUALITY_TIER_LABEL[e.requestedTier]} needs the {PLAN_NAME[e.upgradeTo ?? ''] ?? e.upgradeTo} plan; this video will use {QUALITY_TIER_LABEL[e.tier]}.</p>}
      {e.credits === 0 && <p className="mt-1 text-xs text-fg-3">{e.lane === 'code' ? 'Animated by code: no AI video costs.' : 'Standard tier: no credits.'}</p>}
    </div>
  );
}

// ───────────────────────── the card (a video, or a project's default) ─────────────────────────

export interface StyleChoice { style: VideoStyleId | null; qualityTier: QualityTier | null; heroSeconds: number | null }

/**
 * Pick a style, a tier and (for AI-video tiers) the seconds of AI motion. `inherited` is what applies when this level
 * sets nothing (a video follows its project). Saves through `onSave`.
 */
export function VideoStyleCard({ title, subtitle, value, inherited, durationS, locked, saving, error, onSave }: {
  title: string; subtitle: React.ReactNode; value: StyleChoice; inherited?: { style: VideoStyleId | null; qualityTier: QualityTier } | null;
  durationS: number; locked?: boolean; saving?: boolean; error?: string | null; onSave: (c: StyleChoice) => void;
}) {
  const cat = useStyleCatalog();
  const wallet = useWallet();
  const [f, setF] = useState<StyleChoice>(value);
  const [gallery, setGallery] = useState(false);
  useEffect(() => setF(value), [value]);
  const dirty = JSON.stringify(f) !== JSON.stringify(value);
  const style = f.style ?? inherited?.style ?? null;
  const tier: QualityTier = f.qualityTier ?? inherited?.qualityTier ?? 'standard';
  const item = cat.data?.styles.find((s) => s.id === style) ?? null;
  const allowed = cat.data?.tiers ?? ['standard'];
  const lane = item?.tiers[tier]?.lane ?? null;
  const defaultHero = item ? Math.min(durationS, Math.round((item.tiers[tier].heroSeconds * durationS) / 60)) : 0;
  const hero = f.heroSeconds ?? defaultHero;

  return (
    <section className="overflow-hidden rounded-card border border-line bg-surface" aria-labelledby="vstyle-h">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-5 py-3.5">
        <div><h2 id="vstyle-h" className="font-semibold tracking-tight">{title}</h2><p className="text-sm text-fg-3">{subtitle}</p></div>
        {wallet.data && <Link href="/billing#credits" className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-xs text-fg-2 hover:text-fg"><Icon name="wallet" className="h-3.5 w-3.5" />{fmtCredits(wallet.data.available)} credits</Link>}
      </div>
      <div className="space-y-4 px-5 py-4">
        <div className="flex gap-4">
          <button type="button" onClick={() => setGallery(true)} disabled={locked} className="relative h-[142px] w-[80px] shrink-0 overflow-hidden rounded-ctl border border-line bg-surface-2 hover:border-fg-3" aria-label="Choose a style">
            {style ? <StyleArt id={style} /> : <span className="grid h-full place-items-center text-fg-3"><Icon name="sliders" className="h-5 w-5" /></span>}
          </button>
          <div className="min-w-0 flex-1">
            <p className="font-medium">{item?.label ?? 'No named style'}{!f.style && inherited?.style && <span className="ml-2 text-xs font-normal text-fg-3">(project default)</span>}</p>
            <p className="mt-0.5 line-clamp-3 text-sm text-fg-2">{item?.description ?? 'The video mode and Style Pack decide the look.'}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" variant="secondary" disabled={locked} onClick={() => setGallery(true)}><Icon name="palette" className="h-4 w-4" />{style ? 'Change style' : 'Choose a style'}</Button>
              {f.style && inherited && <Button type="button" variant="secondary" disabled={locked} onClick={() => setF({ style: null, qualityTier: null, heroSeconds: null })}>Use project’s</Button>}
            </div>
          </div>
        </div>

        {style && (
          <>
            <div>
              <div className="mb-1.5 flex items-baseline justify-between"><span className="text-sm font-medium">Quality</span>{lane && <Badge tone={lane === 'ai_video' ? 'accent' : 'info'}>{LANE_LABEL[lane]}</Badge>}</div>
              <TierPicker value={tier} allowed={allowed} disabled={locked} onChange={(t) => setF({ ...f, style: f.style ?? style, qualityTier: t, heroSeconds: null })} />
              <p className="mt-1 text-xs text-fg-3">{TIER_NOTE[tier]}</p>
            </div>
            {lane === 'ai_video' && (
              <div>
                <label htmlFor="hero-s" className="flex items-baseline justify-between text-sm"><span className="font-medium">AI motion</span><span className="font-mono text-fg-2">{hero}s of {durationS}s</span></label>
                <input id="hero-s" type="range" min={0} max={Math.min(180, durationS)} step={1} value={hero} disabled={locked}
                  onChange={(e) => setF({ ...f, style: f.style ?? style, qualityTier: f.qualityTier ?? tier, heroSeconds: Number(e.target.value) })} className="mt-1 w-full accent-[var(--accent,#5a46d4)]" />
                <p className="text-xs text-fg-3">The hook, the ending and the longest scenes get AI motion first; the rest are animated stills.</p>
              </div>
            )}
            <EstimateBox style={style} tier={tier} durationS={durationS} heroSeconds={f.heroSeconds} />
          </>
        )}
        {error && <p className="text-sm text-bad">{error}</p>}
        {!locked && (
          <div className="flex justify-end gap-2">
            {dirty && <Button type="button" variant="secondary" onClick={() => setF(value)}>Undo</Button>}
            <Button type="button" disabled={!dirty || saving} onClick={() => onSave(f)}>{saving ? 'Saving…' : 'Save style'}</Button>
          </div>
        )}
      </div>
      <Dialog open={gallery} onClose={() => setGallery(false)} title="Choose a video style" wide>
        <StyleGallery value={f.style ?? (inherited ? null : style)} onPick={(id) => { setF({ style: id, qualityTier: id ? (f.qualityTier ?? (inherited ? null : tier)) : null, heroSeconds: null }); setGallery(false); }} />
      </Dialog>
    </section>
  );
}
