import type { Metadata, Viewport } from 'next';

// The client connect page: no app chrome, no session. The token lives only in the URL, so the page never sends it on
// as a Referer and is kept out of search engines.
export const metadata: Metadata = {
  title: 'Connect your accounts',
  description: 'Connect your social accounts',
  referrer: 'no-referrer',
  robots: { index: false, follow: false, nocache: true },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default function ConnectLayout({ children }: { children: React.ReactNode }) {
  return children;
}
