// docs/38 §3.9: the client report as one self-contained HTML document (inline CSS, the logo as a data: URL, no
// scripts, no network) for Chromium to print to PDF. Same content and order as the web page /report/<token>, built
// from the same ClientReportView, so the PDF never needs the web app to be running.
import type { ClientReportView } from '@cf/shared';
import { fmtNum } from './report-narrative';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const PLATFORM: Record<string, string> = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', threads: 'Threads' };
const KPI_LABEL: Record<string, string> = { views: 'Views', likes: 'Likes', comments: 'Comments', shares: 'Shares', watchTimeH: 'Watch time (h)', engagementRate: 'Engagement', posts: 'Videos posted' };
const KPI_ORDER = ['views', 'posts', 'engagementRate', 'watchTimeH', 'likes', 'comments', 'shares'];
const rate = (r: number) => `${(r * 100).toFixed(1)}%`;
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const HEX = /^#[0-9a-f]{6}$/i;

export function kpiDelta(k: ClientReportView['kpis'][number]): { text: string; up: boolean } | null {
  if (k.previous === null) return null;
  if (k.key === 'engagementRate') {
    const pts = Math.round((k.value - k.previous) * 1000) / 10;
    return { text: `${pts >= 0 ? '+' : '−'}${Math.abs(pts)} pts`, up: pts >= 0 };
  }
  if (k.key === 'posts') {
    const d = k.value - k.previous;
    return { text: `${d >= 0 ? '+' : '−'}${Math.abs(d)}`, up: d >= 0 };
  }
  if (k.previous <= 0) return null;
  const pct = Math.round(((k.value - k.previous) / k.previous) * 100);
  return { text: `${pct >= 0 ? '+' : '−'}${Math.abs(pct)}%`, up: pct >= 0 };
}

export function reportHtml(r: ClientReportView, logoDataUrl: string | null): string {
  const accent = r.brandColor && HEX.test(r.brandColor) ? r.brandColor : '#5a46d4';
  const s = r.sections;
  const n = r.narrative;
  const kpis = KPI_ORDER.map((k) => r.kpis.find((x) => x.key === k)).filter((k): k is NonNullable<typeof k> => !!k).slice(0, 4);
  const sec: string[] = [];

  if (s.summary) {
    sec.push(`<section><h2 class="big">The month in one line</h2>${n.summary ? `<p class="lede">${esc(n.summary)}</p>` : ''}
      ${kpis.length ? `<div class="kpis">${kpis.map((k) => {
        const d = kpiDelta(k);
        return `<div class="kpi"><span class="lbl">${esc(KPI_LABEL[k.key] ?? k.label)}</span><strong>${k.key === 'engagementRate' ? rate(k.value) : esc(fmtNum(k.value))}</strong>${d ? `<span class="delta ${d.up ? 'up' : 'down'}">${esc(d.text)}</span>` : ''}</div>`;
      }).join('')}</div>` : ''}</section>`);
  }
  if (s.top) {
    sec.push(`<section><h2>Best videos</h2>${r.top.length ? r.top.slice(0, 5).map((t, i) => `<div class="row"><span class="mono num">${i + 1}</span><div class="grow"><strong>${esc(t.title || t.projectTitle)}</strong><span class="muted">${esc(PLATFORM[t.platform] ?? t.platform)} · ${esc(day(t.publishedAt))}</span></div><strong class="mono">${esc(fmtNum(t.totals.views))}</strong></div>`).join('') : '<p class="muted">Nothing was published in this period.</p>'}</section>`);
  }
  if (s.platforms && r.platforms.length) {
    sec.push(`<section><h2>By platform</h2><div class="plats">${r.platforms.map((p) => `<div class="plat"><span>${esc(PLATFORM[p.platform] ?? p.platform)}</span><strong class="mono">${esc(fmtNum(p.views))}</strong></div>`).join('')}</div></section>`);
  }
  if (s.learned && n.worked.length) sec.push(`<section><h2>What worked</h2><ul>${n.worked.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></section>`);
  if (s.next && n.next.length) {
    sec.push(`<section><h2>Plan for ${esc(nextMonthName(n.month))}</h2><ul>${n.next.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></section>`);
  }

  const b = r.branding;
  const logo = logoDataUrl ? `<img class="logo" src="${esc(logoDataUrl)}" alt="">` : `<span class="logo initials" style="background:${accent}">${esc(initials(b.agencyName))}</span>`;
  const footer = `Prepared by ${esc(b.agencyName)}${b.poweredBy ? ` with ${esc(b.poweredBy)}` : ''} · ${esc(day(r.from))} – ${esc(day(r.to))} (${r.range} days)${r.note ? ` · ${esc(r.note)}` : ''}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(r.clientName)} · ${esc(n.monthLabel)} results</title><style>
@page{size:A4;margin:14mm 14mm 16mm}
*{box-sizing:border-box}
body{margin:0;color:#111113;font-family:"Segoe UI",system-ui,-apple-system,Roboto,Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.mono{font-family:ui-monospace,"Cascadia Mono",Consolas,Menlo,monospace}
.head{display:flex;justify-content:space-between;align-items:center;gap:16px;border-bottom:1px solid #ececee;padding-bottom:16px;margin-bottom:22px}
.brand{display:flex;align-items:center;gap:12px}
.logo{width:44px;height:44px;border-radius:10px;object-fit:contain}
.initials{display:grid;place-items:center;color:#fff;font-weight:700;font-size:15px}
.brand strong{display:block;font-size:16px}
.muted{color:#696a72;font-size:12px;display:block}
.when{font-size:12px;color:#56575f;text-align:right}
.accent{height:4px;background:${accent};border-radius:2px;margin:-23px 0 22px}
section{margin:0 0 22px;break-inside:avoid}
h2{margin:0 0 10px;font-size:15px}
h2.big{font-size:19px;letter-spacing:-.01em}
.lede{margin:0 0 14px;font-size:15px;line-height:1.6;color:#2a2a30}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
.kpi{background:#f5f5f6;border-radius:12px;padding:12px 14px}
.kpi .lbl{display:block;font-size:11px;color:#56575f}
.kpi strong{display:block;font-size:21px;letter-spacing:-.01em}
.delta{font-size:11px;font-weight:600}.up{color:#12733a}.down{color:#b42318}
.row{display:flex;align-items:center;gap:12px;border-top:1px solid #ececee;padding:9px 0}
.num{width:18px;color:#696a72}
.grow{flex:1;min-width:0}.grow strong{display:block;font-size:13px}
.plats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.plat{border:1px solid #ececee;border-radius:10px;padding:10px 12px;display:flex;justify-content:space-between;gap:8px}
ul{margin:0;padding-left:18px;color:#2a2a30;line-height:1.7}
footer{border-top:1px solid #ececee;padding-top:12px;font-size:11px;color:#696a72}
.sample{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:6px;background:#fff4e5;color:#8a4b00;font-size:10px;font-weight:600}
</style></head><body>
<header class="head"><div class="brand">${logo}<div><strong>${esc(b.agencyName)}</strong><span class="muted">Monthly results for ${esc(r.clientName)}</span></div></div>
<div class="when mono">${esc(n.monthLabel)}${r.sample ? '<span class="sample">Sample data</span>' : ''}</div></header>
<div class="accent"></div>
${sec.join('\n')}
<footer>${footer}</footer>
</body></html>`;
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '·';
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function nextMonthName(month: string) {
  const m = Number(month.split('-')[1] ?? 1);
  return MONTHS[m % 12]!;
}
