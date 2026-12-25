// Claude Code on this laptop (AI models → Claude Code): runs the signed-in `claude` CLI headless, so writing, Motion
// scenes and drawings are billed to the person's own Claude Code subscription instead of an API key. The same pattern as
// the timesheet bot's claude-cli.ts:
//
// - `--system-prompt` REPLACES Claude Code's own prompt and `--tools ""` drops every tool schema: a call costs ~1k
//   tokens of overhead instead of ~22k, and the model can only answer (it is never given the machine).
// - `--strict-mcp-config`, `--setting-sources ""`, `--disable-slash-commands`, `--no-session-persistence`: no MCP
//   servers, no user/project settings or hooks, nothing saved. It runs in an empty temp folder, so no CLAUDE.md is read.
// - Never `--bare`: bare mode ignores the subscription login.
// - ANTHROPIC_* variables are removed from the child's environment, so it always uses the login, never an API key.
// - The prompt goes over stdin (Windows caps a command line at 8191 characters).
// - On Windows the real claude.exe is spawned (Node refuses the .cmd shim without a shell).
//
// Drawings: the model writes one SVG; it is cleaned (no scripts, links or foreign content), rendered to PNG by the
// sandboxed Chromium pool, and the SVG source travels inside the PNG (zTXt "cf-svg"). A character reference drawn this
// way is therefore reusable: later scenes get the exact drawing to copy, which keeps characters consistent.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { BadOutputError, StepError, TransientError, type ClaudeCodeModel } from '@cf/shared';
import { config } from '../../../../platform/config';
import { extractJson } from '../claude';

export interface ClaudeCodeReply { text: string; units: Record<string, number> }

const isScript = (p: string) => /\.(m?js|cjs)$/i.test(p);

/** The program to run, or null when there is none this process may use. */
export function claudeCodeBin(): { cmd: string; pre: string[] } | null {
  const b = config.CLAUDE_CODE_BIN;
  // Tests never reach the real CLI (it would spend the developer's subscription): only a fake script is allowed.
  if (config.NODE_ENV === 'test') return b && isScript(b) ? { cmd: process.execPath, pre: [b] } : null;
  if (b) return isScript(b) ? { cmd: process.execPath, pre: [b] } : { cmd: b, pre: [] };
  if (process.platform !== 'win32') return { cmd: 'claude', pre: [] };
  const found = [
    process.env.USERPROFILE && join(process.env.USERPROFILE, '.local', 'bin', 'claude.exe'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'claude', 'claude.exe'),
    process.env.APPDATA && join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
  ].find((p): p is string => !!p && existsSync(p));
  return found ? { cmd: found, pre: [] } : null;
}

/** The child's environment: everything except Anthropic credentials and endpoints, so the CLI uses its own login. */
function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^ANTHROPIC_/.test(k)) env[k] = v;
  return { ...env, ...extra };
}

let workDir: string | null = null;
/** An empty folder of its own, so the CLI finds no CLAUDE.md, settings or git repo around it. */
function cwd(): string {
  if (!workDir) {
    workDir = join(tmpdir(), 'cf-claude-code');
    mkdirSync(workDir, { recursive: true });
  }
  return workDir;
}

// ───────────────────────── availability ─────────────────────────

export interface ClaudeCodeStatus { installed: boolean; version: string | null; reason: string | null }
let probe: { at: number; ok: boolean; value: Promise<ClaudeCodeStatus> } | null = null;

/** Is the CLI here and answering? `claude --version`, cached a minute (15 s after a failure). */
export function claudeCodeStatus(): Promise<ClaudeCodeStatus> {
  const now = Date.now();
  if (probe && now - probe.at < (probe.ok ? 60_000 : 15_000)) return probe.value;
  const bin = claudeCodeBin();
  const entry = { at: now, ok: false, value: Promise.resolve<ClaudeCodeStatus>({ installed: false, version: null, reason: 'Claude Code is not installed on this machine' }) };
  if (bin) {
    entry.value = new Promise<ClaudeCodeStatus>((resolve) => {
      let out = '';
      const child = spawn(bin.cmd, [...bin.pre, '--version'], { cwd: cwd(), env: childEnv({}), windowsHide: true });
      const t = setTimeout(() => child.kill(), 10_000);
      child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c));
      child.on('error', () => { clearTimeout(t); resolve({ installed: false, version: null, reason: 'Claude Code is not installed on this machine' }); });
      child.on('close', (code) => {
        clearTimeout(t);
        const version = out.trim().split('\n')[0]?.slice(0, 80) || null;
        if (code === 0) { entry.ok = true; resolve({ installed: true, version, reason: null }); }
        else resolve({ installed: false, version: null, reason: 'Claude Code did not answer on this machine' });
      });
    });
  }
  probe = entry;
  return entry.value;
}
/** Tests: forget the cached probe. */
export function resetClaudeCodeProbe() { probe = null; }

// ───────────────────────── calls ─────────────────────────

let running = 0;
const waiting: (() => void)[] = [];
async function slot(signal: AbortSignal): Promise<() => void> {
  if (running >= config.CLAUDE_CODE_CONCURRENCY) {
    await new Promise<void>((resolve, reject) => {
      const go = () => { signal.removeEventListener('abort', stop); resolve(); };
      const stop = () => { const i = waiting.indexOf(go); if (i >= 0) waiting.splice(i, 1); reject(signal.reason); };
      waiting.push(go);
      signal.addEventListener('abort', stop, { once: true });
    });
  }
  running++;
  let done = false;
  return () => { if (done) return; done = true; running--; waiting.shift()?.(); };
}

interface Envelope {
  result?: unknown;
  is_error?: boolean;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
}

/** CLI failures → pipeline error classes (the gateway falls back, retries or waits accordingly). */
export function claudeCodeError(detail: string): StepError {
  const d = detail.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (/usage limit|rate limit|limit reached|hit your limit|too many requests|429|overloaded/i.test(d)) {
    return new StepError('QuotaError', `Claude Code limit reached on your subscription: ${d}`, 15 * 60_000);
  }
  if (/not (logged|signed) in|log ?in|authenticat|credential|unauthori[sz]ed|401|403|invalid api key/i.test(d)) {
    return new StepError('AuthError', `Claude Code is not signed in on this machine (run \`claude\` once and sign in): ${d}`);
  }
  return TransientError(`Claude Code failed: ${d}`);
}

/**
 * One headless answer. `json` tidies a JSON answer (a fence or a sentence around it); drawings keep the raw text.
 * Aborts kill the CLI and rethrow the signal's reason.
 */
export async function askClaudeCode(
  input: { system: string; user: string; model: ClaudeCodeModel; maxOutTokens: number; json: boolean },
  signal: AbortSignal,
): Promise<ClaudeCodeReply> {
  const bin = claudeCodeBin();
  if (!bin) throw new StepError('ResourceError', 'Claude Code is not installed on this machine.');
  const release = await slot(signal);
  try {
    const args = [
      ...bin.pre,
      '--print', '--output-format', 'json', '--model', input.model,
      '--system-prompt', input.system,
      '--tools', '', '--max-turns', '1',
      '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
    ];
    const maxOut = String(Math.min(64_000, Math.max(8_000, input.maxOutTokens + 4_000)));
    const child = spawn(bin.cmd, args, { cwd: cwd(), env: childEnv({ CLAUDE_CODE_MAX_OUTPUT_TOKENS: maxOut }), windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, config.CLAUDE_CODE_TIMEOUT_MS);
    const onAbort = () => child.kill();
    signal.addEventListener('abort', onAbort, { once: true });
    const code = await new Promise<number>((resolve, reject) => {
      child.on('error', (e: NodeJS.ErrnoException) => reject(new StepError('ResourceError', `Claude Code could not start (${e.code ?? e.message}).`)));
      child.on('close', (c) => resolve(c ?? 0));
      child.stdin.on('error', () => { /* the CLI can exit before reading everything; `close` says why */ });
      child.stdin.end(input.user, 'utf8');
    }).finally(() => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); });

    if (signal.aborted) throw signal.reason;
    if (timedOut) throw TransientError(`Claude Code did not answer within ${Math.round(config.CLAUDE_CODE_TIMEOUT_MS / 1000)} s.`);
    let env: Envelope | null = null;
    try { env = JSON.parse(stdout) as Envelope; } catch { /* below */ }
    if (code !== 0 || !env) throw claudeCodeError(String(env?.result ?? '') || stderr.trim() || stdout.trim() || `exit code ${code}`);
    if (env.is_error || typeof env.result !== 'string') throw claudeCodeError(String(env.result ?? 'no answer'));
    if (!env.result.trim()) throw BadOutputError('Claude Code returned no text.');
    const u = env.usage ?? {};
    const cacheWrite = u.cache_creation_input_tokens ?? 0;
    const cacheRead = u.cache_read_input_tokens ?? 0;
    return {
      text: input.json ? extractJson(env.result) : env.result,
      units: {
        tokensIn: Math.round((u.input_tokens ?? 0) + cacheWrite * 1.25 + cacheRead * 0.1),
        tokensOut: u.output_tokens ?? 0,
        inputTokens: u.input_tokens ?? 0, cacheWriteTokens: cacheWrite, cacheReadTokens: cacheRead,
      },
    };
  } finally {
    release();
  }
}

// ───────────────────────── drawings ─────────────────────────

export const DRAW_PROMPT_VERSION = 'claude-code-draw@1';

export const DRAW_SYSTEM = `You are an illustrator who draws with SVG code. Each request describes one picture for a video.
Answer with exactly one complete <svg>…</svg> element and nothing else: no prose, no markdown fence.

Picture rules:
- Use the viewBox given in the request and fill the whole canvas edge to edge (sky, room, landscape…): no empty margins.
- Storybook illustration: layered flat shapes with soft linear and radial gradients, clear light direction, depth from
  overlapping planes (background, middle ground, foreground). Rich but readable: about 60 to 200 elements.
- People and animals: simple, appealing figures with clear silhouettes, faces with eyes and expression, distinct clothing
  colours, believable proportions, standing on the ground. The main subject is large and easy to see.
- Follow the time of day, place, mood and colours the request describes.
- Never draw text, letters, numbers, signs with writing, logos, captions or watermarks.
- Only SVG drawing elements: path, rect, circle, ellipse, polygon, polyline, line, g, defs, linearGradient,
  radialGradient, stop, clipPath, mask, pattern, filter (feGaussianBlur, feOffset, feMerge, feFlood, feComposite,
  feBlend, feColorMatrix, feDropShadow, feTurbulence, feDisplacementMap), use (local #ids only), title.
- No script, foreignObject, image, a, animate, style imports, fonts or external links of any kind.
- Keep the SVG under 60 KB.`;

export interface DrawInput { prompt: string; width: number; height: number; palette: { bg: string; fg: string; accent: string }; reference: string | null }

export function drawUser(d: DrawInput): string {
  const shape = d.width > d.height ? 'landscape' : d.width < d.height ? 'portrait' : 'square';
  return [
    `Draw this picture: ${d.prompt}`,
    `Canvas: viewBox="0 0 ${d.width} ${d.height}" (${shape}).`,
    `Colour hint (use it unless the description says otherwise): background ${d.palette.bg}, accent ${d.palette.accent}.`,
    ...(d.reference
      ? ['', 'Character reference: the main character must look exactly like this drawing. Reuse its shapes, colours, hair, skin, clothes and proportions; you may change the pose, expression, size and position.', d.reference]
      : []),
  ].join('\n');
}

/** The first complete <svg> element in an answer, or null. */
export function extractSvg(text: string): string | null {
  const m = /<svg[\s>][\s\S]*<\/svg>/i.exec(text);
  return m ? m[0] : null;
}

const MAX_SVG = 400_000;

/**
 * Makes model-written SVG safe to render and to keep: no scripts, event handlers, foreign content, external links or
 * imports; then sizes it to the canvas (viewBox, full-bleed). The render sandbox also blocks the network and JS.
 */
export function prepareSvg(svg: string, width: number, height: number): string {
  if (svg.length > MAX_SVG) throw BadOutputError(`The drawing is too large (${Math.round(svg.length / 1000)} KB).`);
  let s = svg
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!ENTITY[\s\S]*?>/gi, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script[^>]*\/>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, '')
    .replace(/<foreignObject[^>]*\/>/gi, '')
    .replace(/<(iframe|object|embed|image|audio|video|a)\b[\s\S]*?(<\/\1\s*>|\/>)/gi, '')
    .replace(/<\/?a\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*("(?!#)[^"]*"|'(?!#)[^']*')/gi, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\(\s*(['"]?)(?!#)[^)]*\)/gi, 'none')
    .replace(/javascript:/gi, '');
  // The root element: drawn to fill the canvas whatever size the model wrote.
  s = s.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
    let a = attrs.replace(/\s(width|height|preserveAspectRatio)\s*=\s*("[^"]*"|'[^']*')/gi, '');
    if (!/\sviewBox\s*=/i.test(a)) a += ` viewBox="0 0 ${width} ${height}"`;
    if (!/\sxmlns\s*=/i.test(a)) a += ' xmlns="http://www.w3.org/2000/svg"';
    return `<svg${a} width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice">`;
  });
  if (!/<(path|rect|circle|ellipse|polygon|polyline|line)\b/i.test(s)) throw BadOutputError('The drawing has no shapes.');
  return s;
}

// PNG zTXt chunk "cf-svg": the drawing's source, so a reference drawing can be copied by later scenes.
const KEYWORD = 'cf-svg';
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The PNG with the SVG source added as a compressed text chunk (before IEND). */
export function pngWithSvg(png: Buffer, svg: string): Buffer {
  if (png.length < 12 || !png.subarray(0, 8).equals(SIG)) return png;
  const iend = png.lastIndexOf(Buffer.from('IEND', 'ascii')) - 4;
  if (iend < 8) return png;
  const data = Buffer.concat([Buffer.from(KEYWORD, 'latin1'), Buffer.from([0, 0]), deflateSync(Buffer.from(svg, 'utf8'))]);
  const type = Buffer.from('zTXt', 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  return Buffer.concat([png.subarray(0, iend), len, type, data, crc, png.subarray(iend)]);
}

/** The SVG source a Claude Code drawing carries, or null (another provider's picture, or none). */
export function svgFromPng(png: Buffer): string | null {
  if (png.length < 12 || !png.subarray(0, 8).equals(SIG)) return null;
  let off = 8;
  while (off + 12 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('ascii', off + 4, off + 8);
    const start = off + 8;
    if (start + len + 4 > png.length) return null;
    if (type === 'zTXt') {
      const data = png.subarray(start, start + len);
      const nul = data.indexOf(0);
      if (nul > 0 && data.toString('latin1', 0, nul) === KEYWORD && data[nul + 1] === 0) {
        try { return inflateSync(data.subarray(nul + 2)).toString('utf8'); } catch { return null; }
      }
    }
    if (type === 'IEND') return null;
    off = start + len + 4;
  }
  return null;
}
