// A cited source: a link to the article, or (for a document the team uploaded) its name without a link.
import { UPLOAD_URL_PREFIX } from '@cf/shared';
import { Icon } from './icons';

export const isUpload = (url: string) => url.startsWith(UPLOAD_URL_PREFIX);
export const sourceHost = (url: string) => {
  if (isUpload(url)) return 'uploaded document';
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
};

export function SourceLink({ url, title, className = '' }: { url: string; title: string; className?: string }) {
  if (isUpload(url)) {
    return <span className={`inline-flex items-center gap-1 ${className}`} title="A document uploaded to this client"><Icon name="folder" className="h-3 w-3" />{title}</span>;
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow" className={`inline-flex items-center gap-1 hover:underline ${className}`}>
      {title}<Icon name="external" className="h-3 w-3" /><span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}
