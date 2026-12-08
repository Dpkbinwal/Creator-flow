// Pure text processing for content intelligence (docs/29 §8.1): feed parsing, HTML → text, normalising, SimHash,
// keywords and chunking. No I/O, so every step is unit-testable and deterministic.
import { createHash } from 'crypto';

export interface FeedItem { url: string; title: string; author: string | null; publishedAt: Date | null; html: string }
export interface Feed { title: string | null; items: FeedItem[] }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const cdata = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
function tag(block: string, names: string[]): string | null {
  for (const n of names) {
    const m = new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`, 'i').exec(block);
    if (m) return cdata(m[1]!).trim();
  }
  return null;
}
function attr(block: string, tagName: string, name: string, where?: (t: string) => boolean): string | null {
  for (const m of block.matchAll(new RegExp(`<${tagName}\\b([^>]*)/?>`, 'gi'))) {
    const t = m[1]!;
    if (where && !where(t)) continue;
    const a = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(t);
    if (a) return a[2] ?? a[3] ?? null;
  }
  return null;
}
function date(s: string | null): Date | null {
  if (!s) return null;
  const d = new Date(s.trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

/** True when the body looks like RSS or Atom. */
export function isFeed(body: string, contentType = ''): boolean {
  return /(rss|atom)\+xml|\/xml/.test(contentType) || /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<(rss|feed|rdf:RDF)\b/i.test(body);
}

/** RSS 2.0 / RSS 1.0 (RDF) / Atom. Tolerant: a broken item is skipped, not fatal. */
export function parseFeed(xml: string, base: string): Feed {
  const atom = /<feed\b/i.test(xml) && !/<rss\b/i.test(xml);
  const head = xml.slice(0, xml.search(atom ? /<entry\b/i : /<item\b/i) >>> 0 || xml.length);
  const title = tag(head, ['title']);
  const blocks = [...xml.matchAll(atom ? /<entry\b[\s\S]*?<\/entry>/gi : /<item\b[\s\S]*?<\/item>/gi)].map((m) => m[0]);
  const items: FeedItem[] = [];
  for (const b of blocks) {
    const link = atom
      ? attr(b, 'link', 'href', (t) => !/rel\s*=\s*["'](?!alternate)/i.test(t)) ?? attr(b, 'link', 'href')
      : tag(b, ['link']) ?? attr(b, 'item', 'rdf:about') ?? tag(b, ['guid']);
    if (!link) continue;
    let url: string;
    try { url = new URL(decodeEntities(link.trim()), base).toString(); } catch { continue; }
    if (!/^https?:/.test(url)) continue;
    // YouTube channel feeds put the video description in <media:group><media:description>.
    const html = tag(b, ['content:encoded', 'content', 'description', 'summary', 'media:description']) ?? '';
    items.push({
      url,
      title: decodeEntities(stripTags(tag(b, ['title']) ?? '')).trim() || url,
      author: decodeEntities(stripTags(tag(b, ['dc:creator', 'author']) ?? '')).trim() || null,
      publishedAt: date(tag(b, ['pubDate', 'published', 'updated', 'dc:date'])),
      html: decodeEntities(html),
    });
  }
  return { title: title ? decodeEntities(stripTags(title)).trim() : null, items };
}

const stripTags = (s: string) => s.replace(/<[^>]*>/g, ' ');

/**
 * HTML → readable text (a light Readability): drop scripts, styles, navigation, headers, footers, forms and asides;
 * prefer <article>, then <main>, then <body>; keep paragraph breaks.
 */
export function htmlToText(html: string): { title: string | null; text: string } {
  const title = tag(html, ['title']);
  let h = html.replace(/<!--[\s\S]*?-->/g, ' ');
  h = h.replace(/<(script|style|noscript|template|svg|nav|header|footer|form|aside|iframe|button|select)\b[\s\S]*?<\/\1>/gi, ' ');
  const pick = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(h) ?? /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(h) ?? /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(h);
  h = pick ? pick[1]! : h;
  h = h.replace(/<\/(p|div|li|h[1-6]|blockquote|section|tr)>|<br\s*\/?>/gi, '\n');
  const text = decodeEntities(stripTags(h)).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length > 0).join('\n');
  return { title: title ? decodeEntities(stripTags(title)).replace(/\s+/g, ' ').trim() : null, text: text.replace(/\n{3,}/g, '\n\n') };
}

/** Lower-case, no punctuation, collapsed spaces: the form hashes and keywords are computed on. */
export function normalise(s: string): string {
  return s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

export const contentHash = (title: string, text: string) => createHash('sha256').update(normalise(`${title}\n${text}`)).digest('hex');

/** 64-bit SimHash over word 3-shingles (as a signed BIGINT for Postgres). Near-duplicates differ in a few bits. */
export function simhash(text: string): bigint {
  const words = normalise(text).split(' ').filter(Boolean);
  const v = new Array<number>(64).fill(0);
  const grams = words.length < 3 ? [words.join(' ')] : words.slice(0, -2).map((_, i) => `${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  for (const g of grams) {
    const h = createHash('sha256').update(g).digest();
    for (let i = 0; i < 64; i++) v[i]! += (h[i >> 3]! >> (i & 7)) & 1 ? 1 : -1;
  }
  let x = 0n;
  for (let i = 0; i < 64; i++) if (v[i]! > 0) x |= 1n << BigInt(i);
  return BigInt.asIntN(64, x);
}
export function hamming(a: bigint, b: bigint): number {
  let x = BigInt.asUintN(64, a ^ b);
  let n = 0;
  while (x) { x &= x - 1n; n++; }
  return n;
}
/** Two texts at or below this SimHash distance are the same story (re-posts, syndicated copies, small edits). */
export const NEAR_DUPLICATE_BITS = 3;

const STOP = new Set(('a an and are as at be been but by can could did do does for from had has have how i if in into is it its just like more most my no not now of on or our out over so some than that the their them then there these they this to too up us was we what when which who why will with you your about after all also any because before being both did each few get got here him his her into just know make many may me might much must new no nor off once only other own same say says she should since still such take than then those through under until very via want way were while within without would yet one two three first last next year years day days week time times people said says use used using get gets via per vs').split(' '));

/** Top keywords of a text (title words count triple). Numbers and very short words are ignored. */
export function keywords(title: string, text: string, max = 8): string[] {
  const counts = new Map<string, number>();
  const add = (s: string, w: number) => {
    for (const t of normalise(s).split(' ')) {
      if (t.length < 3 || STOP.has(t) || /^\d+$/.test(t)) continue;
      counts.set(t, (counts.get(t) ?? 0) + w);
    }
  };
  add(title, 3);
  add(text.slice(0, 4000), 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, max).map(([k]) => k);
}
export function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const sa = new Set(a);
  const inter = b.filter((x) => sa.has(x)).length;
  return inter / (sa.size + new Set(b).size - inter);
}

/** Paragraph-packed chunks of about `target` characters (never splitting a paragraph unless it alone is too long). */
export function chunk(text: string, target = 900, max = 1600): string[] {
  const paras = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  let cur = '';
  const flush = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
  for (const p of paras) {
    if (p.length > max) {
      flush();
      const sentences = p.match(/[^.!?。]+[.!?。]+|\S[^.!?。]*$/g) ?? [p];
      for (const s of sentences) { if ((cur + ' ' + s).length > target) flush(); cur += ` ${s}`; }
      flush();
      continue;
    }
    if (cur && cur.length + p.length + 1 > target) flush();
    cur += (cur ? '\n' : '') + p;
  }
  flush();
  return out.map((c) => (c.length > max ? c.slice(0, max) : c));
}

/** robots.txt: the Disallow/Allow rules for our agent (or "*"); longest match wins, Allow wins ties. */
export function robotsAllows(robots: string, path: string, agent = 'creatorflowbot'): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let g: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const k = m[1]!.toLowerCase();
    const v = m[2]!.trim();
    if (k === 'user-agent') {
      if (!g || !lastWasAgent) { g = { agents: [], rules: [] }; groups.push(g); }
      g.agents.push(v.toLowerCase());
      lastWasAgent = true;
    } else if ((k === 'disallow' || k === 'allow') && g) {
      lastWasAgent = false;
      if (v) g.rules.push({ allow: k === 'allow', path: v });
    } else lastWasAgent = false;
  }
  const mine = groups.filter((x) => x.agents.some((a) => a !== '*' && agent.includes(a)));
  const rules = (mine.length ? mine : groups.filter((x) => x.agents.includes('*'))).flatMap((x) => x.rules);
  let best: { allow: boolean; len: number } | null = null;
  for (const r of rules) {
    const re = new RegExp(`^${r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')}`);
    if (!re.test(path)) continue;
    if (!best || r.path.length > best.len || (r.path.length === best.len && r.allow)) best = { allow: r.allow, len: r.path.length };
  }
  return best ? best.allow : true;
}

/** Quote check (docs/29 §8.3): the quote must appear in the passage, ignoring case, spacing, quote marks and dashes. */
export function quoteMatches(quote: string, passage: string): boolean {
  const f = (s: string) => s.toLowerCase().normalize('NFKC').replace(/[‘’`´]/g, "'").replace(/[“”«»]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/\s+/g, ' ').trim();
  const q = f(quote).replace(/^["']+|["']+$/g, '').replace(/(\.\.\.|[.,;:!?])+$/, '').trim();
  return q.length >= 12 && f(passage).includes(q);
}

/**
 * docs/29 §8: a YouTube channel address → its public Atom feed. /channel/UC… maps directly; for @handle, /c/ and /user/
 * addresses the channel page is read for its channel id. Null when the address is not a YouTube channel.
 */
export function youtubeChannelId(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/(^|\.)youtube\.com$/i.test(u.hostname)) return null;
    const m = /^\/channel\/(UC[\w-]{22})/.exec(u.pathname);
    if (m) return m[1]!;
    return u.searchParams.get('channel_id');
  } catch { return null; }
}
export const isYoutubeChannelPage = (url: string) => { try { const u = new URL(url); return /(^|\.)youtube\.com$/i.test(u.hostname) && /^\/(@[\w.-]+|c\/[\w.-]+|user\/[\w.-]+)\/?/.test(u.pathname); } catch { return false; } };
export const youtubeFeedUrl = (channelId: string) => `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
/** The channel id named on a channel page (canonical link, or the page's own metadata). */
export function channelIdFromPage(html: string): string | null {
  return /<link[^>]+rel=["']canonical["'][^>]+href=["'][^"']*\/channel\/(UC[\w-]{22})/i.exec(html)?.[1]
    ?? /"(?:channelId|externalId)"\s*:\s*"(UC[\w-]{22})"/.exec(html)?.[1]
    ?? /<meta[^>]+itemprop=["'](?:channelId|identifier)["'][^>]+content=["'](UC[\w-]{22})/i.exec(html)?.[1]
    ?? null;
}
