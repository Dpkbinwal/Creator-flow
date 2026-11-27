// Builds site/index.html (the "CreatorFlow Docs" artifact) from the Markdown files in this folder.
// The Markdown files are the single source of truth; run `npm run build:site` after editing any of them.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';

const here = dirname(fileURLToPath(import.meta.url));

const DOCS = [
  { file: 'README.md', id: 'overview', num: '00', short: 'Overview', group: 'Start here' },
  { file: '01-BRD.md', id: 'brd', num: '01', short: 'Business requirements', group: 'Business and product' },
  { file: '02-PRD.md', id: 'prd', num: '02', short: 'Product requirements', group: 'Business and product' },
  { file: '03-FRD.md', id: 'frd', num: '03', short: 'Functional requirements', group: 'Business and product' },
  { file: '04-NFRD.md', id: 'nfrd', num: '04', short: 'Non-functional requirements', group: 'Business and product' },
  { file: '05-POC.md', id: 'poc', num: '05', short: 'Proof of concept', group: 'Business and product' },
  { file: '06-Solution-Architecture.md', id: 'architecture', num: '06', short: 'Solution architecture', group: 'Engineering' },
  { file: '07-Technical-Design.md', id: 'technical-design', num: '07', short: 'Technical design', group: 'Engineering' },
  { file: '08-Data-Model.md', id: 'data-model', num: '08', short: 'Data model', group: 'Engineering' },
  { file: '09-API-Spec.md', id: 'api', num: '09', short: 'API and events', group: 'Engineering' },
  { file: '10-AI-Model-Strategy.md', id: 'ai-models', num: '10', short: 'AI models and cost', group: 'Engineering' },
  { file: '11-Security-Privacy.md', id: 'security', num: '11', short: 'Security and privacy', group: 'Engineering' },
  { file: '16-ADRs.md', id: 'adrs', num: '16', short: 'Architecture decisions', group: 'Engineering' },
  { file: '12-Test-Strategy.md', id: 'testing', num: '12', short: 'Test strategy', group: 'Quality and delivery' },
  { file: '17-Traceability-Matrix.md', id: 'traceability', num: '17', short: 'Traceability matrix', group: 'Quality and delivery' },
  { file: '13-Project-Plan.md', id: 'project-plan', num: '13', short: 'Project plan', group: 'Quality and delivery' },
  { file: '14-RAID-Log.md', id: 'raid', num: '14', short: 'RAID log', group: 'Quality and delivery' },
  { file: '15-Operations-Runbook.md', id: 'runbook', num: '15', short: 'Operations runbook', group: 'Quality and delivery' },
  { file: '18-UX-Spec.md', id: 'ux', num: '18', short: 'UX spec and design system', group: 'Reference' },
  { file: '19-Glossary.md', id: 'glossary', num: '19', short: 'Glossary', group: 'Reference' },
];
const idByFile = Object.fromEntries(DOCS.map(d => [d.file, d.id]));

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const slug = s => String(s).toLowerCase().replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

let current = null;      // doc being rendered
let headings = [];       // h2s of the current doc for its mini table of contents

const renderer = new marked.Renderer();
renderer.heading = (text, level, raw) => {
  const id = `${current.id}-${slug(raw)}`;
  if (level === 2) headings.push({ id, text: raw.replace(/[`*]/g, '') });
  const l = Math.min(level + 1, 6); // doc title is the h2 of the page, so shift down
  return `<h${l} id="${id}">${text}</h${l}>\n`;
};
renderer.link = (href, title, text) => {
  const m = /^([\w-]+\.md)(#.*)?$/.exec(href || '');
  if (m && idByFile[m[1]]) return `<a href="#${idByFile[m[1]]}">${text}</a>`;
  if (/^https?:/.test(href)) return `<a href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`;
  return `<a href="${esc(href)}">${text}</a>`;
};
renderer.code = (code, lang) => {
  if ((lang || '').trim() === 'mermaid') return `<div class="diagram"><pre class="mermaid">${esc(code)}</pre></div>\n`;
  return `<div class="code"><pre><code>${esc(code)}</code></pre></div>\n`;
};
renderer.table = (header, body) => `<div class="tbl"><table><thead>${header}</thead><tbody>${body}</tbody></table></div>\n`;
marked.setOptions({ gfm: true, renderer });

const sections = [];
const nav = [];
let wordCount = 0;
for (const d of DOCS) {
  current = d; headings = [];
  let md = readFileSync(join(here, d.file), 'utf8');
  const h1 = /^#\s+(.+)$/m.exec(md);
  const title = h1 ? h1[1].replace(/^\d\d\s*·\s*/, '') : d.short;
  md = md.replace(/^#\s+.+$/m, '');
  wordCount += md.split(/\s+/).length;
  const html = marked.parse(md);
  const toc = headings.length > 2
    ? `<nav class="toc" aria-label="Sections in ${esc(d.short)}"><span class="toc-label">In this document</span>${headings.map(h => `<a href="#${h.id}">${esc(h.text)}</a>`).join('')}</nav>`
    : '';
  sections.push(`<article class="doc" id="${d.id}" data-doc="${d.id}">
  <header class="doc-head"><span class="doc-num">${d.num === '00' ? 'Index' : 'Doc ' + d.num}</span><h2>${esc(title)}</h2><span class="doc-file">${esc(d.file)}</span></header>
  ${toc}
  <div class="prose">${html}</div>
</article>`);
  nav.push(d);
}

const groups = [...new Set(DOCS.map(d => d.group))];
const navHtml = groups.map(g => `<div class="nav-group"><span class="nav-label">${esc(g)}</span>${
  nav.filter(d => d.group === g).map(d => `<a class="nav-link" href="#${d.id}" data-target="${d.id}"><span class="nav-num">${d.num}</span><span class="nav-text">${esc(d.short)}</span><span class="nav-hits" aria-hidden="true"></span></a>`).join('')
}</div>`).join('');

const page = `<title>CreatorFlow Docs</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap">
<style>
/* Layout: sticky document index on the left, one continuous reading column on the right; collapses to a top index on phones. */
:root{
  --bg:#fafafa; --surface:#ffffff; --surface-2:#f4f4f6; --line:#e9e9ec; --line-2:#dcdce1;
  --fg:#111113; --fg-2:#55565e; --fg-3:#8a8b93; --accent:#6d5ce8; --accent-soft:rgba(109,92,232,.09);
  --mark:rgba(237,161,0,.28);
  --font:'Geist',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
  --mono:'Geist Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){
  --bg:#0c0c0e; --surface:#131315; --surface-2:#1a1a1d; --line:#222226; --line-2:#2e2e33;
  --fg:#ededef; --fg-2:#a3a4ab; --fg-3:#6f7078; --accent:#9384f5; --accent-soft:rgba(147,132,245,.12);
  --mark:rgba(201,133,0,.35); color-scheme:dark }}
:root[data-theme="dark"]{
  --bg:#0c0c0e; --surface:#131315; --surface-2:#1a1a1d; --line:#222226; --line-2:#2e2e33;
  --fg:#ededef; --fg-2:#a3a4ab; --fg-3:#6f7078; --accent:#9384f5; --accent-soft:rgba(147,132,245,.12);
  --mark:rgba(201,133,0,.35); color-scheme:dark }
*{box-sizing:border-box}
html{scroll-behavior:smooth;scroll-padding-top:24px}
@media (prefers-reduced-motion: reduce){html{scroll-behavior:auto}}
body{background:var(--bg);color:var(--fg);font-family:var(--font);font-size:15px;line-height:1.6;-webkit-font-smoothing:antialiased}
a{color:var(--fg);text-decoration-color:var(--line-2);text-underline-offset:3px}
a:hover{text-decoration-color:var(--fg)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
.shell{display:grid;grid-template-columns:272px minmax(0,1fr);max-width:1360px;margin:0 auto;
  padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
/* Sidebar */
.side{position:sticky;top:env(safe-area-inset-top,0px);height:100vh;overflow:auto;padding-block:28px 32px;padding-right:20px;border-right:1px solid var(--line)}
.brand{display:flex;flex-direction:column;gap:2px;margin-bottom:20px}
.brand b{font-weight:600;font-size:16px;letter-spacing:-.01em}
.brand span{color:var(--fg-3);font-size:12.5px}
.search{position:relative;margin-bottom:18px}
.search input{width:100%;font:inherit;font-size:13.5px;color:var(--fg);background:var(--surface);border:1px solid var(--line-2);border-radius:8px;padding:8px 10px}
.search input::placeholder{color:var(--fg-3)}
.search small{display:block;margin-top:6px;color:var(--fg-3);font-size:12px;min-height:1em}
.nav-group{display:flex;flex-direction:column;gap:1px;margin-bottom:16px}
.nav-label{font-size:11px;text-transform:uppercase;letter-spacing:.07em;color:var(--fg-3);margin:0 0 6px 8px}
.nav-link{display:grid;grid-template-columns:24px minmax(0,1fr) auto;align-items:center;gap:6px;padding:6px 8px;border-radius:7px;text-decoration:none;color:var(--fg-2);font-size:13.5px}
.nav-link:hover{background:var(--surface-2);color:var(--fg)}
.nav-link.on{background:var(--surface-2);color:var(--fg);font-weight:500}
.nav-num{font-family:var(--mono);font-size:11.5px;color:var(--fg-3)}
.nav-hits{font-family:var(--mono);font-size:11px;color:var(--fg-3)}
.nav-link.miss{opacity:.38}
.side-foot{margin-top:8px;padding-top:14px;border-top:1px solid var(--line);font-size:12.5px;color:var(--fg-3);display:flex;flex-direction:column;gap:6px}
/* Main */
main{min-width:0;padding-block:28px 96px;padding-left:48px}
.hero{padding:8px 0 28px;border-bottom:1px solid var(--line);margin-bottom:12px;max-width:820px}
.hero .eyebrow{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--fg-3)}
.hero h1{font-size:clamp(26px,3.4vw,34px);line-height:1.15;letter-spacing:-.02em;font-weight:600;margin:8px 0 10px;text-wrap:balance}
.hero p{color:var(--fg-2);margin:0 0 16px;max-width:62ch}
.facts{display:flex;flex-wrap:wrap;gap:8px 18px;font-size:13px;color:var(--fg-2)}
.facts span b{font-family:var(--mono);font-weight:500;color:var(--fg);font-variant-numeric:tabular-nums}
.doc{padding-top:40px;margin-top:8px;border-top:1px solid var(--line);max-width:920px}
.doc:first-of-type{border-top:0}
.doc-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 14px;margin-bottom:8px}
.doc-head h2{font-size:24px;line-height:1.25;letter-spacing:-.015em;font-weight:600;margin:0;flex:1 1 100%;text-wrap:balance}
.doc-num{font-family:var(--mono);font-size:12px;color:var(--accent);order:-1}
.doc-file{font-family:var(--mono);font-size:12px;color:var(--fg-3);order:-1}
.toc{display:flex;flex-wrap:wrap;gap:6px 8px;margin:14px 0 6px;align-items:center}
.toc-label{font-size:12px;color:var(--fg-3);margin-right:4px}
.toc a{font-size:12.5px;color:var(--fg-2);text-decoration:none;border:1px solid var(--line);border-radius:999px;padding:2px 10px;background:var(--surface)}
.toc a:hover{color:var(--fg);border-color:var(--line-2)}
/* Prose */
.prose{min-width:0}
.prose h3{font-size:18px;font-weight:600;letter-spacing:-.01em;margin:34px 0 10px;text-wrap:balance}
.prose h4{font-size:15.5px;font-weight:600;margin:26px 0 8px}
.prose h5,.prose h6{font-size:14px;font-weight:600;margin:20px 0 6px}
.prose p,.prose li{max-width:72ch}
.prose ul,.prose ol{padding-left:22px}
.prose li{margin:3px 0}
.prose hr{border:0;border-top:1px solid var(--line);margin:22px 0}
.prose blockquote{margin:16px 0;padding:2px 0 2px 16px;border-left:2px solid var(--accent);color:var(--fg-2)}
.prose code{font-family:var(--mono);font-size:.86em;background:var(--surface-2);border:1px solid var(--line);border-radius:5px;padding:.05em .35em}
.code{overflow-x:auto;margin:14px 0;border:1px solid var(--line);border-radius:10px;background:var(--surface)}
.code pre{margin:0;padding:14px 16px}
.code code{background:none;border:0;padding:0;font-size:12.5px;line-height:1.55;white-space:pre}
.tbl{overflow-x:auto;margin:14px 0;border:1px solid var(--line);border-radius:10px;background:var(--surface)}
.tbl table{border-collapse:collapse;width:100%;font-size:13.5px;font-variant-numeric:tabular-nums}
.tbl th{text-align:left;font-weight:500;color:var(--fg-2);background:var(--surface-2);border-bottom:1px solid var(--line)}
.tbl th,.tbl td{padding:8px 12px;vertical-align:top;border-bottom:1px solid var(--line)}
.tbl tr:last-child td{border-bottom:0}
.tbl td{min-width:90px}
.tbl td:first-child{white-space:nowrap}
.diagram{overflow-x:auto;margin:16px 0;padding:16px;border:1px solid var(--line);border-radius:10px;background:var(--surface)}
.diagram pre.mermaid{margin:0;font-family:var(--mono);font-size:12px;color:var(--fg-2);white-space:pre;background:none}
.prose input[type=checkbox]{margin-right:6px;accent-color:var(--accent)}
mark{background:var(--mark);color:inherit;border-radius:3px;padding:0 1px}
.totop{display:inline-block;margin-top:18px;font-size:12.5px;color:var(--fg-3)}
/* Phone */
.mob-index{display:none}
@media (max-width: 900px){
  .shell{grid-template-columns:minmax(0,1fr)}
  .side{display:none}
  main{padding-left:0;padding-block:16px 72px}
  .mob-index{display:block;margin:0 0 8px;border:1px solid var(--line);border-radius:10px;background:var(--surface)}
  .mob-index summary{cursor:pointer;padding:10px 14px;font-weight:500;font-size:14px}
  .mob-index .inner{padding:4px 10px 12px}
  .mob-index .search{margin:6px 4px 12px}
  .tbl td:first-child{white-space:normal}
}
</style>

<div class="shell">
  <aside class="side" aria-label="Documents">
    <div class="brand"><b>CreatorFlow AI</b><span>Project documentation · v1.0 · 2026-11-25</span></div>
    <div class="search"><label for="q" class="nav-label" style="display:block;margin-left:0">Search all documents</label>
      <input id="q" type="search" placeholder="e.g. outbox, budget, FR-PUB" autocomplete="off"><small id="qinfo" aria-live="polite"></small></div>
    <nav>${navHtml}</nav>
    <div class="side-foot"><a href="https://claude.ai/artifact/YQeEX55UCPTnaxRQ46Xyw4" target="_blank" rel="noopener">Open the clickable prototype (POC-1)</a><span>Source: Markdown files in creatorflow/docs</span></div>
  </aside>
  <main id="top">
    <details class="mob-index"><summary>Documents and search</summary><div class="inner">
      <div class="search"><label for="q2" class="nav-label" style="display:block;margin-left:0">Search all documents</label>
        <input id="q2" type="search" placeholder="e.g. outbox, budget, FR-PUB" autocomplete="off"><small id="qinfo2" aria-live="polite"></small></div>
      <nav>${navHtml}</nav></div></details>
    <section class="hero">
      <span class="eyebrow">Documentation pack · baseline for review</span>
      <h1>CreatorFlow AI: from brief to published short, with people only where judgement matters</h1>
      <p>Business, product, functional and non-functional requirements, the proof of concept, architecture, design, testing, delivery and operations, in one place. Every requirement links to the tests that prove it.</p>
      <div class="facts"><span><b>20</b> documents</span><span><b>99</b> functional requirements</span><span><b>66</b> non-functional requirements</span><span><b>14</b> chaos tests</span><span><b>8</b> decision records</span><span><b>${Math.round(wordCount / 1000)}k</b> words</span></div>
    </section>
    ${sections.join('\n')}
    <a class="totop" href="#top">Back to top</a>
  </main>
</div>

<script>
(function(){
  var docs = Array.prototype.slice.call(document.querySelectorAll('.doc'));
  var links = Array.prototype.slice.call(document.querySelectorAll('.nav-link'));
  // Highlight the document currently in view
  if ('IntersectionObserver' in window){
    var io = new IntersectionObserver(function(entries){
      entries.forEach(function(e){
        if (e.isIntersecting){
          var id = e.target.id;
          links.forEach(function(a){ a.classList.toggle('on', a.dataset.target === id); });
        }
      });
    }, {rootMargin:'-20% 0px -70% 0px'});
    docs.forEach(function(d){ io.observe(d); });
  }
  // Close the phone index after choosing a document
  var mob = document.querySelector('.mob-index');
  if (mob) mob.addEventListener('click', function(e){ if (e.target.closest('.nav-link')) mob.open = false; });

  // Full-text search: counts per document, dims documents without matches, highlights matches
  var blocks = docs.map(function(d){ return {id:d.id, el:d, text:d.textContent.toLowerCase()}; });
  var marked = [];
  function clearMarks(){
    marked.forEach(function(m){ var p = m.parentNode; if (!p) return; p.replaceChild(document.createTextNode(m.textContent), m); p.normalize(); });
    marked = [];
  }
  function highlight(root, term){
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {acceptNode:function(n){
      if (!n.nodeValue || n.nodeValue.toLowerCase().indexOf(term) < 0) return NodeFilter.FILTER_REJECT;
      var p = n.parentNode; if (p.closest && p.closest('pre.mermaid, svg, script, style')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT; }});
    var nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.slice(0, 400).forEach(function(n){
      var v = n.nodeValue, lower = v.toLowerCase(), i = lower.indexOf(term), frag = document.createDocumentFragment(), last = 0;
      while (i >= 0){
        frag.appendChild(document.createTextNode(v.slice(last, i)));
        var m = document.createElement('mark'); m.textContent = v.slice(i, i + term.length); frag.appendChild(m); marked.push(m);
        last = i + term.length; i = lower.indexOf(term, last);
      }
      frag.appendChild(document.createTextNode(v.slice(last)));
      n.parentNode.replaceChild(frag, n);
    });
  }
  var timer = null;
  function run(value, info){
    var term = value.trim().toLowerCase();
    clearMarks();
    var total = 0, docsHit = 0, first = null;
    blocks.forEach(function(b){
      var count = 0;
      if (term.length >= 2){ var i = b.text.indexOf(term); while (i >= 0){ count++; i = b.text.indexOf(term, i + term.length); } }
      total += count; if (count) { docsHit++; if (!first) first = b; }
      document.querySelectorAll('.nav-link[data-target="' + b.id + '"]').forEach(function(a){
        a.classList.toggle('miss', term.length >= 2 && !count);
        a.querySelector('.nav-hits').textContent = term.length >= 2 && count ? count : '';
      });
    });
    var msg = term.length < 2 ? '' : (total ? total + ' matches in ' + docsHit + ' documents' : 'No matches. Try a shorter word.');
    ['qinfo','qinfo2'].forEach(function(id){ var el = document.getElementById(id); if (el) el.textContent = msg; });
    if (term.length >= 2 && total){ blocks.forEach(function(b){ if (b.text.indexOf(term) >= 0) highlight(b.el.querySelector('.prose'), term); }); }
    return first;
  }
  ['q','q2'].forEach(function(id){
    var input = document.getElementById(id); if (!input) return;
    input.addEventListener('input', function(){
      var other = document.getElementById(id === 'q' ? 'q2' : 'q'); if (other) other.value = input.value;
      clearTimeout(timer); timer = setTimeout(function(){ run(input.value); }, 180);
    });
    input.addEventListener('keydown', function(e){
      if (e.key === 'Enter'){ e.preventDefault(); var m = marked[0]; if (m) m.scrollIntoView({block:'center'}); }
      if (e.key === 'Escape'){ input.value = ''; run(''); }
    });
  });
})();
</script>
`;

mkdirSync(join(here, 'site'), { recursive: true });
writeFileSync(join(here, 'site', 'index.html'), page);
console.log(`Built site/index.html from ${DOCS.length} documents (${Math.round(page.length / 1024)} KB, ~${wordCount} words).`);
