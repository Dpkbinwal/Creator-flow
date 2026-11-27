// Word-level diff (LCS over word and whitespace tokens) for the script version compare view (FR-SCR-03).
export type DiffPart = { type: 'eq' | 'add' | 'del'; text: string };

// A word keeps its trailing whitespace, so shared spaces never split an inserted phrase into fragments.
const tokenize = (s: string) => s.match(/^\s+|\S+\s*/g) ?? [];

export function diffWords(a: string, b: string): DiffPart[] {
  if (a === b) return a ? [{ type: 'eq', text: a }] : [];
  const x = tokenize(a);
  const y = tokenize(b);
  // Trim the common prefix and suffix first: most edits are local, so the table stays small.
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let endX = x.length;
  let endY = y.length;
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) { endX--; endY--; }
  const xs = x.slice(start, endX);
  const ys = y.slice(start, endY);
  const n = xs.length;
  const m = ys.length;
  const w = m + 1;
  const t = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i * w + j] = xs[i] === ys[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
  }
  const out: DiffPart[] = [];
  const push = (type: DiffPart['type'], text: string) => {
    const last = out[out.length - 1];
    if (last && last.type === type) last.text += text;
    else out.push({ type, text });
  };
  if (start) push('eq', x.slice(0, start).join(''));
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (xs[i] === ys[j]) { push('eq', xs[i]); i++; j++; }
    else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) { push('del', xs[i]); i++; }
    else { push('add', ys[j]); j++; }
  }
  while (i < n) push('del', xs[i++]);
  while (j < m) push('add', ys[j++]);
  if (endX < x.length) push('eq', x.slice(endX).join(''));
  return out;
}

/** Words added and removed (whitespace-only changes do not count). */
export function diffStats(parts: DiffPart[]) {
  const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
  return {
    added: parts.filter((p) => p.type === 'add').reduce((n, p) => n + words(p.text), 0),
    removed: parts.filter((p) => p.type === 'del').reduce((n, p) => n + words(p.text), 0),
  };
}
