import type { Metadata, Viewport } from 'next';

// The public project review page (docs/23 P5) and the review portal (FR-APR-02): no app chrome, no session. The token lives only in the URL, so the page
// never sends it on as a Referer and is kept out of search engines.
export const metadata: Metadata = {
  title: 'Review',
  description: 'Private video review',
  referrer: 'no-referrer',
  robots: { index: false, follow: false, nocache: true },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default function ReviewLayout({ children }: { children: React.ReactNode }) {
  return children;
}
