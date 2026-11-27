// Public (browser) settings in one place. Next.js inlines NEXT_PUBLIC_* values at build time, so each one must be read
// with its full literal name here; components import from this module instead of reading process.env themselves.

/** Where the documentation pack is published (FR-SET-03). Unset = the Help section shows no docs link. */
export const docsUrl: string | null = process.env.NEXT_PUBLIC_DOCS_URL?.trim() || null;
