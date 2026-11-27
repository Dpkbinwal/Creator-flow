// Maps Whisper's recognised words (with timings) back onto the SCRIPT words. We know the script, so this is
// alignment, not recognition (spike S6): captions always show the script text; Whisper only supplies timings.

export interface WordTiming {
  w: string;
  s: number;
  e: number;
}
export interface AsrChunk {
  text: string;
  timestamp: [number, number | null];
}

/** The caption words of a script: whitespace-separated tokens with at least one letter or digit (punctuation kept). */
export function scriptWords(text: string): string[] {
  return text
    .normalize('NFC')
    .trim()
    .split(/\s+/)
    .filter((t) => /[\p{L}\p{N}]/u.test(t));
}

// ---------- normalisation ----------

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function below1000(n: number): string[] {
  const out: string[] = [];
  if (n >= 100) {
    out.push(ONES[Math.floor(n / 100)], 'hundred');
    n %= 100;
  }
  if (n >= 20) {
    out.push(TENS[Math.floor(n / 10)]);
    if (n % 10) out.push(ONES[n % 10]);
  } else if (n > 0 || out.length === 0) out.push(ONES[n]);
  return out;
}

/** English number words for a non-negative integer (up to trillions); digit-by-digit beyond that. */
export function numberWords(digits: string): string[] {
  const n = Number(digits);
  if (!Number.isSafeInteger(n) || n >= 1e15) return digits.split('').map((d) => ONES[Number(d)]);
  if (n === 0) return ['zero'];
  // Years are read in pairs ("nineteen ninety"), as Whisper and TTS usually do.
  if (digits.length === 4 && n >= 1100 && n <= 2099 && n % 1000 >= 10 && !(n >= 2000 && n < 2010)) {
    return [...below1000(Math.floor(n / 100)), ...(n % 100 < 10 ? ['oh', ONES[n % 100]] : below1000(n % 100))];
  }
  const scales: [number, string][] = [[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];
  const out: string[] = [];
  let rest = n;
  for (const [v, name] of scales) {
    if (rest >= v) {
      out.push(...below1000(Math.floor(rest / v)), name);
      rest %= v;
    }
  }
  if (rest > 0) out.push(...below1000(rest));
  return out;
}

/** Comparable sub-tokens of a word: lower-case, no punctuation/apostrophes, numbers spelled out, hyphens split. */
export function normTokens(word: string): string[] {
  let w = word.normalize('NFC').toLowerCase();
  w = w.replace(/(\d),(?=\d{3}\b)/g, '$1'); // 1,000 → 1000
  w = w.replace(/%/g, ' percent ').replace(/&/g, ' and ').replace(/\+/g, ' plus ');
  // Devanagari digits → ASCII (they are then spelled out in English, which only helps when Whisper wrote digits too).
  w = w.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
  const out: string[] = [];
  for (const piece of w.split(/[\s\-‐-―/]+/)) {
    const p = piece.replace(/[^\p{L}\p{M}\p{N}.]/gu, '').replace(/^\.+|\.+$/g, '');
    if (!p) continue;
    const num = /^(\d+)(?:\.(\d+))?(st|nd|rd|th|s)?$/.exec(p);
    if (num) {
      out.push(...numberWords(num[1]));
      if (num[2]) out.push('point', ...num[2].split('').map((d) => ONES[Number(d)]));
      continue;
    }
    const letters = p.replace(/\./g, '');
    if (!letters) continue;
    out.push(/[ऀ-ॿ؀-ۿ]/.test(letters) ? skeleton(letters) || letters : letters);
  }
  return out;
}

// Whisper usually writes Hindi speech in Urdu (Perso-Arabic) script, while scripts are in Devanagari. Both map onto
// a rough Latin consonant skeleton (Urdu omits short vowels; long ī/e and ū/o are written with ی and و, so the
// matching Devanagari vowels map to y/v) so fuzzy matching still works across the two scripts.
const SKELETON: Record<string, string> = {
  // Devanagari consonants (aspirates → consonant + h, as Urdu writes them with ھ)
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'c', 'छ': 'ch', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'ळ': 'l', 'व': 'v',
  'श': 's', 'ष': 's', 'स': 's', 'ह': 'h', 'ं': 'n', 'ँ': 'n', 'ः': 'h',
  'क़': 'k', 'ख़': 'k', 'ग़': 'g', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f',
  'ी': 'y', 'े': 'y', 'ै': 'y', 'ई': 'y', 'ए': 'y', 'ऐ': 'y', 'ू': 'v', 'ो': 'v', 'ौ': 'v', 'ऊ': 'v', 'ओ': 'v', 'औ': 'v',
  // Perso-Arabic (Urdu) letters
  'ب': 'b', 'پ': 'p', 'ت': 't', 'ٹ': 't', 'ث': 's', 'ج': 'j', 'چ': 'c', 'ح': 'h', 'خ': 'k', 'د': 'd', 'ڈ': 'd',
  'ذ': 'z', 'ر': 'r', 'ڑ': 'r', 'ز': 'z', 'ژ': 'z', 'س': 's', 'ش': 's', 'ص': 's', 'ض': 'z', 'ط': 't', 'ظ': 'z',
  'ف': 'f', 'ق': 'k', 'ک': 'k', 'ك': 'k', 'گ': 'g', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ں': 'n', 'و': 'v', 'ہ': 'h',
  'ه': 'h', 'ھ': 'h', 'ۂ': 'h', 'ی': 'y', 'ي': 'y', 'ے': 'y', 'ئ': 'y', 'ۓ': 'y', 'ؤ': 'v',
};
function skeleton(word: string): string {
  let out = '';
  for (const ch of word.normalize('NFC')) out += SKELETON[ch] ?? '';
  return out;
}

function lev(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** 0 = same word, 0.3–0.6 = likely a misspelling ("fones"/"phones"), 1 = different word. */
function subCost(a: string, b: string): number {
  if (a === b) return 0;
  const r = lev(a, b) / Math.max(a.length, b.length);
  if (r <= 0.34) return 0.3;
  if (r <= 0.5 && Math.min(a.length, b.length) >= 3) return 0.6;
  if (a.startsWith(b) || b.startsWith(a)) return 0.6; // "every"/"everyday", "can"/"cannot"
  return 1;
}

// ---------- energy (for onset snapping) ----------

export interface Energy {
  frameS: number;
  rms: Float32Array;
  silence: number;
}

/** 10 ms frame RMS and a silence threshold (8% of the 95th-percentile frame), as in spike S6. */
export function frameEnergy(samples: Float32Array, sampleRate: number, frameS = 0.01): Energy {
  const win = Math.max(1, Math.round(sampleRate * frameS));
  const frames = Math.floor(samples.length / win);
  const rms = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let j = f * win; j < (f + 1) * win; j++) s += samples[j] * samples[j];
    rms[f] = Math.sqrt(s / win);
  }
  const sorted = Float32Array.from(rms).sort();
  const p95 = sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0;
  return { frameS: win / sampleRate, rms, silence: p95 * 0.08 };
}

// ---------- the alignment ----------

interface Sub {
  word: number; // owner index (script word or ASR chunk)
  t: string;
}

/**
 * One timing per script word, monotonic, within [0, durationS].
 * 1. Sequence-align script sub-tokens with Whisper sub-tokens (edit distance with fuzzy substitutions), so
 *    misspellings, split/merged words and spelled-out numbers still line up.
 * 2. A script word takes the span of the Whisper words it aligned with; words sharing one Whisper word split it.
 * 3. Words Whisper missed are interpolated between their neighbours (weighted by length).
 * 4. Onset snapping (spike S6): starts move forward and ends move back through silence.
 */
export function alignScript(text: string, chunks: AsrChunk[], durationS: number, energy?: Energy): WordTiming[] {
  const words = scriptWords(text);
  const n = words.length;
  if (!n) return [];
  const weight = words.map((w) => Math.max(1, w.replace(/[^\p{L}\p{N}]/gu, '').length));

  // Whisper words with sane times.
  const asr = chunks
    .map((c) => {
      const s = Number.isFinite(c.timestamp?.[0]) ? Number(c.timestamp[0]) : NaN;
      const eRaw = c.timestamp?.[1];
      const e = eRaw != null && Number.isFinite(eRaw) ? Number(eRaw) : s + 0.3;
      return { text: c.text ?? '', s: Math.max(0, Math.min(s, durationS)), e: Math.max(0, Math.min(Math.max(e, s), durationS)) };
    })
    .filter((c) => Number.isFinite(c.s) && normTokens(c.text).length > 0);

  const A: Sub[] = words.flatMap((w, i) => normTokens(w).map((t) => ({ word: i, t })));
  const B: Sub[] = asr.flatMap((c, j) => normTokens(c.text).map((t) => ({ word: j, t })));

  // Edit-distance DP (substitution ≤ 1 < gap pair 2, so the alignment stays positional where words differ).
  const spans: ({ s: number; e: number } | null)[] = new Array(n).fill(null);
  if (A.length && B.length) {
    const m = A.length;
    const k = B.length;
    const W = k + 1;
    const cost = new Float64Array((m + 1) * W);
    const move = new Uint8Array((m + 1) * W); // 0 diag, 1 up (script gap), 2 left (asr extra)
    for (let i = 1; i <= m; i++) { cost[i * W] = i; move[i * W] = 1; }
    for (let j = 1; j <= k; j++) { cost[j] = j; move[j] = 2; }
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= k; j++) {
        const d = cost[(i - 1) * W + j - 1] + subCost(A[i - 1].t, B[j - 1].t);
        const u = cost[(i - 1) * W + j] + 1;
        const l = cost[i * W + j - 1] + 1;
        const idx = i * W + j;
        if (d <= u && d <= l) { cost[idx] = d; move[idx] = 0; }
        else if (u <= l) { cost[idx] = u; move[idx] = 1; }
        else { cost[idx] = l; move[idx] = 2; }
      }
    }
    const chunkWord = new Int32Array(asr.length).fill(-1); // script word each Whisper word aligned with
    let i = m;
    let j = k;
    while (i > 0 && j > 0) {
      const mv = move[i * W + j];
      if (mv === 0) {
        const wi = A[i - 1].word;
        const cj = B[j - 1].word;
        const c = asr[cj];
        const sp = spans[wi];
        spans[wi] = sp ? { s: Math.min(sp.s, c.s), e: Math.max(sp.e, c.e) } : { s: c.s, e: c.e };
        if (chunkWord[cj] < 0) chunkWord[cj] = wi;
        i--; j--;
      } else if (mv === 1) i--;
      else j--;
    }
    // A leftover Whisper word right after a matched one, with no missed script word in between, is the rest of
    // that word split in two ("کریں گے" for "करेंगे", "every day" for "everyday"): extend the word over it.
    for (let c = 0; c < asr.length; c++) {
      if (chunkWord[c] >= 0) continue;
      let p = c - 1;
      while (p >= 0 && chunkWord[p] < 0) p--;
      let q = c + 1;
      while (q < asr.length && chunkWord[q] < 0) q++;
      if (p < 0) continue;
      const wp = chunkWord[p];
      const wq = q < asr.length ? chunkWord[q] : n;
      const sp = spans[wp]!;
      if (wq <= wp + 1 && asr[c].s - sp.e <= 0.25) {
        sp.e = Math.max(sp.e, asr[c].e);
        chunkWord[c] = wp;
      }
    }
  }

  const speech = speechBounds(energy, durationS);
  const out: { s: number; e: number }[] = new Array(n);
  const distribute = (from: number, to: number, t0: number, t1: number) => {
    const total = weight.slice(from, to + 1).reduce((a, b) => a + b, 0);
    let acc = 0;
    for (let x = from; x <= to; x++) {
      const s = t0 + ((t1 - t0) * acc) / total;
      acc += weight[x];
      out[x] = { s, e: t0 + ((t1 - t0) * acc) / total };
    }
  };

  // Groups of anchored words whose spans overlap (several script words on one Whisper word) share the span.
  const anchored = spans.map((s, i) => (s ? i : -1)).filter((i) => i >= 0);
  if (!anchored.length) {
    distribute(0, n - 1, speech.start, speech.end);
  } else {
    const fixed: boolean[] = new Array(n).fill(false);
    let g = 0;
    while (g < anchored.length) {
      const first = anchored[g];
      let last = first;
      let start = spans[first]!.s;
      let end = spans[first]!.e;
      while (g + 1 < anchored.length && spans[anchored[g + 1]]!.s < end - 0.01) {
        g++;
        last = anchored[g];
        start = Math.min(start, spans[last]!.s);
        end = Math.max(end, spans[last]!.e);
      }
      if (first === last) out[first] = { s: start, e: end };
      else distribute(first, last, start, end);
      for (let x = first; x <= last; x++) fixed[x] = true;
      g++;
    }
    // Runs of words Whisper missed: fill the gap between neighbours, borrowing from a neighbour if it is too tight.
    const MIN_WORD_S = 0.12;
    let x = 0;
    while (x < n) {
      if (fixed[x]) { x++; continue; }
      let y = x;
      while (y + 1 < n && !fixed[y + 1]) y++;
      let from = x;
      let to = y;
      let t0 = x > 0 ? out[x - 1].e : Math.min(speech.start, out[y + 1].s);
      let t1 = y < n - 1 ? out[y + 1].s : Math.max(speech.end, out[x - 1].e);
      const need = MIN_WORD_S * (y - x + 1);
      if (t1 - t0 < need && x > 0) { from = x - 1; t0 = out[x - 1].s; }
      if (t1 - t0 < need && y < n - 1) { to = y + 1; t1 = out[y + 1].e; }
      if (t1 < t0) t1 = t0;
      distribute(from, to, t0, t1);
      x = y + 1;
    }
  }

  // Onset snapping, then enforce order and bounds.
  if (energy) {
    for (const w of out) {
      w.s = snapForward(energy, w.s, w.e);
      w.e = snapBack(energy, w.s, w.e);
    }
  }
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const result: WordTiming[] = [];
  let prevE = 0;
  for (let i = 0; i < n; i++) {
    const s = round(Math.min(Math.max(out[i].s, prevE, 0), durationS));
    const e = round(Math.min(Math.max(out[i].e, s), durationS));
    result.push({ w: words[i], s, e });
    prevE = e;
  }
  return result;
}

function speechBounds(energy: Energy | undefined, durationS: number) {
  if (!energy || !energy.rms.length) return { start: 0, end: durationS };
  let a = 0;
  while (a < energy.rms.length && energy.rms[a] < energy.silence) a++;
  let b = energy.rms.length - 1;
  while (b > a && energy.rms[b] < energy.silence) b--;
  if (a >= energy.rms.length) return { start: 0, end: durationS };
  return { start: a * energy.frameS, end: Math.min(durationS, (b + 1) * energy.frameS) };
}

/** Moves a start forward to the first frame with speech energy, never past the word's end (spike S6). */
function snapForward(en: Energy, s: number, e: number): number {
  let f = Math.floor(s / en.frameS + 1e-9);
  const last = Math.floor(e / en.frameS) - 2; // keep ≥ 20 ms of word
  while (f < last && f < en.rms.length && en.rms[f] < en.silence) f++;
  return Math.max(s, f * en.frameS);
}

/** Pulls an end back to the last frame with speech energy, so captions don't linger over pauses. */
function snapBack(en: Energy, s: number, e: number): number {
  let f = Math.ceil(e / en.frameS - 1e-9) - 1;
  const first = Math.floor(s / en.frameS) + 2;
  while (f > first && f < en.rms.length && en.rms[f] < en.silence) f--;
  return Math.min(e, Math.max(s, (f + 1) * en.frameS));
}
