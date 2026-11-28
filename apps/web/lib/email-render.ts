'use client';
// Admin email preview (docs/25): the same @cf/shared MJML builder the backend sends with, compiled in the browser by
// mjml-browser (loaded on demand, only on the Email templates pages).
import { useEffect, useState } from 'react';
import { renderEmail, type EmailContent, type EmailLayout, type EmailVars, type MjmlCompiler, type RenderedEmail } from '@cf/shared';

type Mjml2Html = (mjml: string, opts?: Record<string, unknown>) => Promise<{ html: string }> | { html: string };
let compiler: Promise<MjmlCompiler> | null = null;
function browserCompiler(): Promise<MjmlCompiler> {
  return (compiler ??= import('mjml-browser').then((m: { default?: Mjml2Html } & Record<string, unknown>) => {
    const fn = (m.default ?? (m as unknown as Mjml2Html)) as Mjml2Html;
    return async (src: string) => (await fn(src, { validationLevel: 'soft' })).html;
  }));
}

/** Rendered email for a draft; keeps the last good result while a new one compiles (debounced). */
export function useRenderedEmail(content: EmailContent | null, vars: EmailVars, layout: EmailLayout, delayMs = 150) {
  const [out, setOut] = useState<RenderedEmail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify([content, vars, layout]);
  useEffect(() => {
    if (!content) return;
    let live = true;
    const t = setTimeout(() => {
      browserCompiler()
        .then((c) => renderEmail(content, vars, layout, c))
        .then((r) => { if (live) { setOut(r); setError(null); } })
        .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'Preview failed'); });
    }, delayMs);
    return () => { live = false; clearTimeout(t); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { rendered: out, error };
}
