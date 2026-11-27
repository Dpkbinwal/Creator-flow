// Shared frame for the public legal pages (/privacy, /terms, /data-deletion). Server-rendered, no login, no app chrome.
import Link from 'next/link';
import { contactEmail } from '../lib/public-config';

export const LEGAL_UPDATED = '28 November 2026';
/** Until counsel approves the texts, every page says it is a draft (go-live checklist: "legal_pages"). */
export const LEGAL_DRAFT = true;
export const CONTACT = contactEmail;

export function LegalPage({ title, intro, children }: { title: string; intro: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-bg">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <Link href="/" className="flex items-center gap-2 font-semibold">
            <span aria-hidden className="grid h-7 w-7 place-items-center rounded-[8px] bg-accent text-white">
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 4.5v15l13-7.5z" /></svg>
            </span>
            CreatorFlow AI
          </Link>
          <nav aria-label="Legal" className="flex gap-4 text-sm text-fg-2">
            <Link href="/privacy" className="hover:text-fg">Privacy</Link>
            <Link href="/terms" className="hover:text-fg">Terms</Link>
            <Link href="/data-deletion" className="hover:text-fg">Data deletion</Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
        {LEGAL_DRAFT && (
          <p role="note" className="mb-6 rounded-ctl border border-warn/30 bg-warn-soft px-3.5 py-2.5 text-sm">
            <b className="font-medium">Draft for legal review.</b> This text has not been approved by counsel yet and will change before launch.
          </p>
        )}
        <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.02em]">{title}</h1>
        <p className="mt-2 text-sm text-fg-3">Last updated {LEGAL_UPDATED}</p>
        <p className="mt-5 text-base leading-7 text-fg-2">{intro}</p>
        <div className="legal mt-8 space-y-8 text-base leading-7 [&_a]:text-accent [&_a]:underline [&_a]:underline-offset-2 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_li]:ml-5 [&_li]:list-disc [&_li]:pl-1 [&_p+p]:mt-3 [&_ul]:mt-2 [&_ul]:space-y-1.5">
          {children}
        </div>
        <p className="mt-12 border-t border-line pt-6 text-sm text-fg-3">Questions: <a href={`mailto:${CONTACT}`} className="text-accent underline underline-offset-2">{CONTACT}</a></p>
      </main>
    </div>
  );
}
