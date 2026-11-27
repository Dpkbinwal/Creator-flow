import Link from 'next/link';

export const metadata = { title: 'Page not found · CreatorFlow AI' };

/** 404 for any unknown URL (signed in or not): say what happened and offer the two ways back. */
export default function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-md text-center">
        <span aria-hidden className="mx-auto grid h-12 w-12 place-items-center rounded-[12px] bg-accent text-white shadow-sm">
          <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 4.5v15l13-7.5z" />
          </svg>
        </span>
        <p className="mt-6 font-mono text-[13px] text-fg-3">404</p>
        <h1 className="mt-1 text-[24px] font-semibold tracking-tight">This page doesn&apos;t exist</h1>
        <p className="mt-2 text-[14px] text-fg-2">
          The link may be old, or the item was deleted. If someone sent you a review link, ask them for a new one.
        </p>
        <div className="mt-6 flex justify-center gap-2">
          <Link href="/" className="inline-flex h-9 items-center rounded-md bg-accent px-4 text-[13px] font-medium text-white hover:opacity-90">
            Go to dashboard
          </Link>
          <Link href="/login" className="inline-flex h-9 items-center rounded-md border border-line px-4 text-[13px] font-medium hover:bg-surface-2">
            Sign in
          </Link>
        </div>
      </div>
    </main>
  );
}
