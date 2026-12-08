// A small Markdown renderer for the project's own docs (headings, paragraphs, nested lists, tables, code blocks, rules,
// and inline code / bold / italic / links). It renders trusted repo files only: no HTML passthrough, so nothing in a
// doc can inject markup. Links to other repo docs (*.md) become plain text, since those files are not served.
import type { ReactNode } from 'react';

export interface DocHeading { level: 2 | 3; text: string; id: string }

export const slug = (s: string) =>
  s.toLowerCase().replace(/`/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-');

const plain = (s: string) => s.replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

/** The h2/h3 headings with their anchor ids (the page's table of contents). */
export function headings(md: string): DocHeading[] {
  const out: DocHeading[] = [];
  let fence = false;
  for (const line of md.split(/\r?\n/)) {
    if (line.startsWith('```')) fence = !fence;
    if (fence) continue;
    const m = /^(##|###)\s+(.*)$/.exec(line);
    if (m) out.push({ level: m[1]!.length as 2 | 3, text: plain(m[2]!), id: slug(plain(m[2]!)) });
  }
  return out;
}

// ───────────────────────── inline ─────────────────────────

const INLINE = /(`[^`]+`)|(\[[^\]]+\]\([^)\s]+\))|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)/g;

function inline(text: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const k = `${key}-${n++}`;
    if (m[1]) out.push(<code key={k} className="rounded-[5px] bg-surface-2 px-1 py-px font-mono text-[0.86em] text-fg [overflow-wrap:anywhere]">{t.slice(1, -1)}</code>);
    else if (m[2]) {
      const [, label, href] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t)!;
      if (/^https?:\/\//.test(href!)) out.push(<a key={k} href={href} target="_blank" rel="noreferrer" className="text-accent underline-offset-2 hover:underline">{inline(label!, k)}</a>);
      else if (href!.startsWith('#')) out.push(<a key={k} href={href} className="text-accent underline-offset-2 hover:underline">{inline(label!, k)}</a>);
      else out.push(<span key={k} className="font-medium text-fg" title={`docs/${href!.replace(/^\.?\//, '')} in the repository`}>{inline(label!, k)}</span>);
    } else if (m[3]) out.push(<strong key={k} className="font-semibold text-fg">{inline(t.slice(2, -2), k)}</strong>);
    else out.push(<em key={k}>{inline(t.slice(1, -1), k)}</em>);
    last = m.index! + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// ───────────────────────── blocks ─────────────────────────

interface Item { text: string; ordered: boolean; children: Item[] }
const LIST = /^(\s*)([-*]|\d+\.)\s+(.*)$/;

function listTree(lines: string[]): Item[] {
  const root: Item[] = [];
  const stack: { indent: number; items: Item[] }[] = [{ indent: -1, items: root }];
  for (const line of lines) {
    const m = LIST.exec(line);
    if (!m) { // a wrapped line continues the last item
      const items = stack[stack.length - 1]!.items;
      const lastItem = items[items.length - 1];
      if (lastItem) lastItem.text += ` ${line.trim()}`;
      continue;
    }
    const indent = m[1]!.length;
    while (stack.length > 1 && indent <= stack[stack.length - 1]!.indent) stack.pop();
    const item: Item = { text: m[3]!, ordered: /\d/.test(m[2]!), children: [] };
    stack[stack.length - 1]!.items.push(item);
    stack.push({ indent, items: item.children });
  }
  return root;
}

function List({ items, depth = 0, k }: { items: Item[]; depth?: number; k: string }) {
  const ordered = items[0]?.ordered;
  const cls = cx(ordered ? 'list-decimal' : depth ? 'list-[circle]' : 'list-disc', 'space-y-1 pl-5 marker:text-fg-3', depth ? 'mt-1' : 'my-3');
  const body = items.map((it, i) => (
    <li key={i} className="pl-0.5">
      {inline(it.text, `${k}-${i}`)}
      {it.children.length > 0 && <List items={it.children} depth={depth + 1} k={`${k}-${i}`} />}
    </li>
  ));
  return ordered ? <ol className={cls}>{body}</ol> : <ul className={cls}>{body}</ul>;
}

const cells = (row: string) =>
  row.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

function Table({ rows, k }: { rows: string[]; k: string }) {
  const [head, , ...body] = rows;
  return (
    <div className="my-4 overflow-x-auto rounded-ctl border border-line">
      <table className="w-full min-w-[520px] border-collapse text-left text-sm">
        <thead className="bg-surface-2">
          <tr>{cells(head!).map((c, i) => <th key={i} scope="col" className="border-b border-line px-3 py-2 font-medium text-fg">{inline(c, `${k}-h${i}`)}</th>)}</tr>
        </thead>
        <tbody>
          {body.map((r, ri) => (
            <tr key={ri} className="border-b border-line last:border-0 align-top">
              {cells(r).map((c, i) => <td key={i} className={cx('px-3 py-2 text-fg-2', i === 0 && 'whitespace-nowrap text-fg')}>{inline(c, `${k}-${ri}-${i}`)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/** Renders a Markdown document. `skipTitle` drops the first `# ` heading (the page shows its own title). */
export function Markdown({ source, skipTitle = false }: { source: string; skipTitle?: boolean }) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const out: ReactNode[] = [];
  let i = 0;
  let titleSkipped = !skipTitle;
  while (i < lines.length) {
    const line = lines[i]!;
    const k = `b${i}`;
    if (!line.trim()) { i++; continue; }
    if (line.startsWith('```')) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith('```')) code.push(lines[i++]!);
      i++;
      out.push(<pre key={k} className="my-4 overflow-x-auto rounded-ctl border border-line bg-surface-2 p-3 font-mono text-[13px] leading-relaxed text-fg"><code>{code.join('\n')}</code></pre>);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1]!.length;
      const text = h[2]!;
      i++;
      if (level === 1) { if (!titleSkipped) { titleSkipped = true; continue; } out.push(<h1 key={k} className="mb-3 text-2xl font-semibold">{inline(text, k)}</h1>); continue; }
      const id = slug(plain(text));
      if (level === 2) out.push(<h2 key={k} id={id} className="mt-10 scroll-mt-20 border-b border-line pb-2 text-xl font-semibold tracking-tight first:mt-0"><a href={`#${id}`} className="hover:text-accent">{inline(text, k)}</a></h2>);
      else if (level === 3) out.push(<h3 key={k} id={id} className="mt-7 scroll-mt-20 text-base font-semibold"><a href={`#${id}`} className="hover:text-accent">{inline(text, k)}</a></h3>);
      else out.push(<h4 key={k} className="mt-5 text-sm font-semibold">{inline(text, k)}</h4>);
      continue;
    }
    if (/^-{3,}\s*$/.test(line)) { out.push(<hr key={k} className="my-8 border-line" />); i++; continue; }
    if (line.trimStart().startsWith('|')) {
      const rows: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith('|')) rows.push(lines[i++]!);
      out.push(<Table key={k} rows={rows} k={k} />);
      continue;
    }
    if (line.startsWith('>')) {
      const q: string[] = [];
      while (i < lines.length && lines[i]!.startsWith('>')) q.push(lines[i++]!.replace(/^>\s?/, ''));
      out.push(<blockquote key={k} className="my-4 border-l-2 border-accent pl-4 text-fg-2"><Markdown source={q.join('\n')} /></blockquote>);
      continue;
    }
    if (LIST.test(line)) {
      const block: string[] = [];
      while (i < lines.length && lines[i]!.trim() && (LIST.test(lines[i]!) || /^\s+\S/.test(lines[i]!))) block.push(lines[i++]!);
      out.push(<List key={k} items={listTree(block)} k={k} />);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,4}\s|```|\||>|-{3,}\s*$)/.test(lines[i]!) && !LIST.test(lines[i]!)) para.push(lines[i++]!.trim());
    if (!para.length) para.push(lines[i++]!.trim()); // never stall on a line no rule takes
    out.push(<p key={k} className="my-3 leading-relaxed">{inline(para.join(' '), k)}</p>);
  }
  return <>{out}</>;
}
