// Product page reading (docs/38 §3.3): schema.org JSON-LD `Product` first, Open Graph / product meta tags second, the
// page title and text last. Pure functions (no I/O) so every case is unit-testable.
import { MAX_BRIEF_IMAGES, type BriefSource } from '@cf/shared';
import { decodeEntities, htmlToText } from '../../intel/public';

export interface ProductFacts {
  title: string | null;
  description: string | null;
  price: string | null;
  currency: string | null;
  brand: string | null;
  /** Absolute image URLs in page order, deduplicated (more than MAX_BRIEF_IMAGES may be listed). */
  images: string[];
  source: BriefSource;
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const clean = (s: unknown, n = 2000): string | null => {
  if (typeof s !== 'string' && typeof s !== 'number') return null;
  const t = decodeEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  return t ? clip(t, n) : null;
};
const isObj = (x: Json | undefined): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const list = (x: Json | undefined): Json[] => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]);
const typeIs = (o: Obj, t: string) => list(o['@type']).some((v) => typeof v === 'string' && v.toLowerCase().replace(/^.*[/#:]/, '') === t.toLowerCase());

/** Every JSON-LD block on the page, parsed (broken blocks are skipped). */
export function jsonLdBlocks(html: string): Json[] {
  const out: Json[] = [];
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    const raw = m[1]!.replace(/^\s*<!--|-->\s*$/g, '').trim();
    try { out.push(JSON.parse(raw) as Json); } catch { /* invalid JSON-LD is common; ignore it */ }
  }
  return out;
}

/** The first schema.org Product (or ProductGroup) anywhere in the blocks, including @graph and nested values. */
export function findProduct(blocks: Json[]): Obj | null {
  const seen = new Set<Json>();
  const walk = (x: Json | undefined, depth: number): Obj | null => {
    if (depth > 6 || x === null || x === undefined || typeof x !== 'object' || seen.has(x)) return null;
    seen.add(x);
    if (Array.isArray(x)) { for (const v of x) { const f = walk(v, depth + 1); if (f) return f; } return null; }
    if (typeIs(x, 'Product') || typeIs(x, 'ProductGroup')) return x;
    for (const k of ['@graph', 'mainEntity', 'itemListElement', 'item', 'about']) { const f = walk(x[k], depth + 1); if (f) return f; }
    return null;
  };
  for (const b of blocks) { const f = walk(b, 0); if (f) return f; }
  return null;
}

const imageUrls = (x: Json | undefined): string[] =>
  list(x).flatMap((v) => (typeof v === 'string' ? [v] : isObj(v) ? [v.contentUrl, v.url].filter((u): u is string => typeof u === 'string').slice(0, 1) : []));

function offerPrice(offers: Json | undefined): { price: string | null; currency: string | null } {
  for (const o of list(offers)) {
    if (!isObj(o)) continue;
    const spec = list(o.priceSpecification).find(isObj);
    const price = o.price ?? o.lowPrice ?? spec?.price ?? null;
    const currency = o.priceCurrency ?? spec?.priceCurrency ?? null;
    const p = normalisePrice(price);
    if (p) return { price: p, currency: typeof currency === 'string' ? currency.trim().toUpperCase().slice(0, 3) || null : null };
  }
  return { price: null, currency: null };
}

/** "₹1,299.00" / "1299" / 1299 → "1299" (or "1299.5"); anything without a number → null. */
export function normalisePrice(v: Json | undefined): string | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? String(Math.round(v * 100) / 100) : null;
  if (typeof v !== 'string') return null;
  const m = /\d[\d,]*(?:\.\d+)?/.exec(v.replace(/\s/g, ''));
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ''));
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : null;
}

/** <meta property|name="key" content="…"> values in page order (keys compared lower-case). */
export function metaTags(html: string): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  for (const m of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = m[1]!;
    const get = (name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
    const k = get('property') ?? get('name') ?? get('itemprop');
    const c = get('content');
    if (!k || !c) continue;
    out.push({ key: (k[1] ?? k[2] ?? k[3] ?? '').toLowerCase().trim(), value: decodeEntities(c[1] ?? c[2] ?? c[3] ?? '').trim() });
  }
  return out;
}

function absolute(u: string, base: string): string | null {
  try {
    const url = new URL(u.trim(), base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch { return null; }
}

/** Reads the product facts from a page. `base` is the page's final URL (relative image paths resolve against it). */
export function parseProductPage(html: string, base: string): ProductFacts {
  const product = findProduct(jsonLdBlocks(html));
  const meta = metaTags(html);
  const m = (...keys: string[]) => { for (const k of keys) { const f = meta.find((x) => x.key === k && x.value); if (f) return f.value; } return null; };
  const ogImages = meta.filter((x) => ['og:image', 'og:image:url', 'og:image:secure_url', 'twitter:image'].includes(x.key)).map((x) => x.value);
  const page = htmlToText(html);

  let title: string | null = null;
  let description: string | null = null;
  let brand: string | null = null;
  let price: string | null = null;
  let currency: string | null = null;
  let images: string[] = [];
  let source: BriefSource = 'html';

  if (product) {
    source = 'json-ld';
    title = clean(product.name, 200);
    description = clean(product.description);
    const b = list(product.brand)[0];
    brand = clean(isObj(b) ? b.name : b, 120);
    ({ price, currency } = offerPrice(product.offers));
    images = imageUrls(product.image);
    // A ProductGroup lists its photos on the variants.
    if (!images.length) images = list(product.hasVariant).filter(isObj).flatMap((v) => imageUrls(v.image));
  }
  const og = !!(m('og:title') || ogImages.length || m('product:price:amount', 'og:price:amount'));
  if (og && source === 'html') source = 'open-graph';
  title ??= clean(m('og:title', 'twitter:title'), 200);
  description ??= clean(m('og:description', 'description', 'twitter:description'));
  brand ??= clean(m('product:brand', 'og:brand', 'brand'), 120);
  if (!price) {
    price = normalisePrice(m('product:price:amount', 'og:price:amount', 'price') ?? undefined);
    const c = m('product:price:currency', 'og:price:currency', 'pricecurrency');
    currency = price && c ? c.toUpperCase().slice(0, 3) : currency;
  }
  if (!images.length) images = ogImages;
  title ??= clean(page.title, 200);
  description ??= clean(page.text.split('\n').filter((l) => l.split(' ').length >= 6).slice(0, 4).join(' '), 1200);

  const abs = images.map((u) => absolute(u, base)).filter((u): u is string => !!u);
  return { title, description, price, currency, brand, images: [...new Set(abs)].slice(0, MAX_BRIEF_IMAGES * 2), source };
}

const HYPE = /\b(best|amazing|incredible|perfect|world'?s|#1|number one|revolutionary|guaranteed|miracle)\b/i;

/**
 * The deterministic claim reader (the simulated answer of the claims prompt): the first three factual sentences of the
 * description, i.e. statements of 3–30 words that are not questions, exclamations or pure hype.
 */
export function factualSentences(description: string | null, max = 3): string[] {
  if (!description) return [];
  const sentences = description.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])|\s*[•·|]\s*|\n+/).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const s of sentences) {
    const words = s.split(' ').length;
    if (words < 3 || words > 30 || /[?!]$/.test(s) || HYPE.test(s)) continue;
    const t = s.replace(/[.;:,]+$/, '');
    if (!out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(clip(t, 200));
    if (out.length >= max) break;
  }
  return out;
}

/** Image bytes really are a picture of a supported type (the Content-Type header is only the server's claim). */
export function sniffImage(b: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return 'image/gif';
  return null;
}
