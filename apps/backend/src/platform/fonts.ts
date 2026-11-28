// FR-WS-02 brand fonts: the files bundled in apps/backend/assets/fonts (SIL OFL 1.1). Renders never fetch fonts: FFmpeg
// gets the file through `fontsdir`, Motion pages get it inlined as a data: URL.
import { readFileSync } from 'fs';
import * as path from 'path';
import { brandFontOf, type BrandFont } from '@cf/shared';

/** apps/backend/assets/fonts, from src/platform or dist/platform alike. */
export const FONTS_DIR = path.resolve(__dirname, '../../assets/fonts');

const cache = new Map<string, Buffer>();

/** The bundled font for a brand kit's family (case-insensitive), with its bytes; null when it is not one of ours. */
export function brandFont(family: string | null | undefined): (BrandFont & { data: Buffer }) | null {
  const f = brandFontOf(family);
  if (!f) return null;
  let data = cache.get(f.file);
  if (!data) {
    data = readFileSync(path.join(FONTS_DIR, f.file));
    cache.set(f.file, data);
  }
  return { ...f, data };
}

/**
 * A Motion page with the brand font: an inlined @font-face and a rule that sets every element in it (the writer was
 * told to use it; this makes sure, whatever its own CSS says). Inserted before </head> (or at the start).
 */
export function withBrandFont(html: string, font: { family: string; data: Buffer } | null): string {
  if (!font) return html;
  const css = `<style data-cf="brand-font">@font-face{font-family:"${font.family}";src:url(data:font/ttf;base64,${font.data.toString('base64')}) format("truetype");font-display:block}html body,html body *{font-family:"${font.family}",Arial,Helvetica,sans-serif !important}</style>`;
  const i = html.search(/<\/head>/i);
  return i >= 0 ? html.slice(0, i) + css + html.slice(i) : css + html;
}
