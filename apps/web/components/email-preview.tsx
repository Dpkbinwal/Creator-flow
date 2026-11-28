'use client';
// Sandboxed email preview (docs/25): no scripts, no same-origin access; links open in a new tab.
export function EmailPreviewFrame({ html, width = '100%', height = 640, title }: { html: string; width?: number | string; height?: number; title: string }) {
  return (
    <iframe title={title} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={html.replace('<head>', '<head><base target="_blank">')}
      style={{ width, height, maxWidth: '100%' }} className="mx-auto block rounded-ctl border border-line bg-white transition-[width]" />
  );
}
