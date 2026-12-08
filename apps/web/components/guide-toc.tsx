'use client';
// The Platform guide's section index: sticky beside the text on wide screens, a collapsible list on phones. The section
// being read is highlighted, and a filter narrows the list (e.g. "mcp", "webhook", "skill").
import { useEffect, useMemo, useState } from 'react';
import type { DocHeading } from '../lib/markdown';

export function GuideToc({ items }: { items: DocHeading[] }) {
  const [active, setActive] = useState<string | null>(items[0]?.id ?? null);
  const [q, setQ] = useState('');

  useEffect(() => {
    const els = items.map((h) => document.getElementById(h.id)).filter((x): x is HTMLElement => !!x);
    const obs = new IntersectionObserver(
      (entries) => {
        const seen = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (seen[0]) setActive(seen[0].target.id);
      },
      { rootMargin: '-72px 0px -70% 0px' },
    );
    els.forEach((el) => obs.observe(el));
    return () => obs.disconnect();
  }, [items]);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? items.filter((h) => h.text.toLowerCase().includes(t)) : items;
  }, [items, q]);

  const list = (
    <ul className="space-y-0.5 text-sm">
      {shown.map((h) => (
        <li key={h.id}>
          <a
            href={`#${h.id}`}
            aria-current={active === h.id ? 'location' : undefined}
            className={[
              'block rounded-[6px] py-1 pr-2 leading-snug hover:bg-surface-2',
              h.level === 3 ? 'pl-5 text-[13px]' : 'pl-2 font-medium',
              active === h.id ? 'bg-accent-soft text-accent' : h.level === 3 ? 'text-fg-3' : 'text-fg-2',
            ].join(' ')}
          >
            {h.text}
          </a>
        </li>
      ))}
      {!shown.length && <li className="px-2 py-1 text-fg-3">No section matches “{q}”.</li>}
    </ul>
  );
  const filter = (
    <input
      type="search"
      value={q}
      onChange={(e) => setQ(e.target.value)}
      placeholder="Find a section…"
      aria-label="Find a section"
      className="mb-2 h-8 w-full rounded-ctl border border-line-2 bg-surface px-2.5 text-sm placeholder:text-fg-3 focus:border-accent focus:outline-none"
    />
  );

  return (
    <>
      <details className="mb-4 rounded-ctl border border-line bg-surface p-3 lg:hidden">
        <summary className="cursor-pointer text-sm font-medium">On this page</summary>
        <div className="mt-3">{filter}{list}</div>
      </details>
      <nav aria-label="Guide sections" className="sticky top-20 hidden max-h-[calc(100vh-6rem)] overflow-y-auto lg:block">
        <p className="mb-2 px-2 text-xs font-medium uppercase tracking-wide text-fg-3">On this page</p>
        {filter}
        {list}
      </nav>
    </>
  );
}
