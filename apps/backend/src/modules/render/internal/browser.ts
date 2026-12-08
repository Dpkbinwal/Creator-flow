// One shared headless Chromium (launched lazily, relaunched after a crash, and recycled after a number of pages so a
// long-lived worker does not grow without bound: docs/29 §7 V1). Every job gets its own BrowserContext:
// no storage, service workers blocked, every request except the scene document aborted and recorded, WebSockets
// refused and recorded, deterministic Math.random / Date / performance.now (docs/07 §8.1, §8.3; spike S2).
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import { TransientError } from '@cf/shared';
import { logger } from '../../../platform/logger';

// --disable-partial-raster: without it Chromium reuses stale tiles and the same t can differ by a few pixels
// depending on seek history (S2). --force-color-profile=srgb: stable colours. The resolver rule is a backstop
// behind request interception (no DNS for anything), and WebRTC may not use raw UDP.
export const CHROMIUM_ARGS = [
  '--disable-partial-raster',
  '--force-color-profile=srgb',
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-domain-reliability',
  '--disable-sync',
  '--no-first-run',
  '--mute-audio',
];

/** The scene is served from this fake origin by the route handler (never resolved, never reaches the network). */
export const SCENE_URL = 'http://scene.invalid/index.html';

// Injected before any page script. Contract rule: these must not drive visuals; the harness pins them anyway.
const DETERMINISM_STUBS = `(() => {
  let s = 42;
  Math.random = () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const RealDate = Date;
  function FixedDate(...a) { if (!new.target) return new RealDate(0).toString(); return a.length ? new RealDate(...a) : new RealDate(0); }
  FixedDate.prototype = RealDate.prototype; FixedDate.now = () => 0; FixedDate.UTC = RealDate.UTC; FixedDate.parse = RealDate.parse;
  window.Date = FixedDate;
  try { Object.defineProperty(performance, 'now', { value: () => 0, configurable: true }); } catch (e) { performance.now = () => 0; }
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) { try { delete window[k]; window[k] = undefined; } catch (e) {} }
})();`;

export interface Sandbox {
  context: BrowserContext;
  page: Page;
  cdp: CDPSession;
  /** Every blocked request/WebSocket URL, in order. */
  networkAttempts: string[];
  /** Uncaught page errors. */
  pageErrors: string[];
  /** Set when the renderer process crashed. */
  crashed: () => boolean;
  /** Stop runaway JS (infinite loop) so the context can close cleanly. */
  terminateJs: () => Promise<void>;
  close: () => Promise<void>;
}

/** One launched Chromium: how many pages it has opened and how many are still open. */
interface Generation {
  browser: Promise<Browser>;
  opened: number;
  open: number;
  retired: boolean;
}

export class BrowserPool {
  private current: Generation | null = null;
  /** Every Chromium still running (the current one and retired ones finishing their last pages). */
  private readonly live = new Set<Generation>();
  private closing = false;
  /** Chromium launches and recycles so far (health and tests). */
  readonly stats = { launches: 0, recycled: 0 };
  /** Chromium processes still running. */
  get running(): number {
    return this.live.size;
  }

  /** `recycleAfter`: pages one Chromium may open before new pages go to a fresh one (0 = never). */
  constructor(private readonly recycleAfter = 0) {}

  /** The Chromium new pages go to, launching (or replacing a retired or crashed one) as needed. */
  private async generation(): Promise<Generation> {
    if (this.closing) throw TransientError('Render engine is shutting down');
    if (!this.current || this.current.retired) {
      const gen: Generation = { browser: null as unknown as Promise<Browser>, opened: 0, open: 0, retired: false };
      this.stats.launches++;
      gen.browser = chromium.launch({ headless: true, args: CHROMIUM_ARGS }).then(
        (b) => {
          b.on('disconnected', () => {
            this.live.delete(gen);
            if (this.current === gen) this.current = null;
            if (!this.closing && !gen.retired) logger.warn('render: Chromium disconnected; it will be relaunched on the next job');
          });
          return b;
        },
        (e: Error) => {
          this.live.delete(gen);
          if (this.current === gen) this.current = null;
          throw TransientError(`Chromium failed to launch: ${e.message.split('\n')[0]}`);
        },
      );
      this.current = gen;
      this.live.add(gen);
    }
    const gen = this.current;
    const b = await gen.browser;
    if (!b.isConnected()) {
      if (this.current === gen) this.current = null;
      return this.generation();
    }
    return gen;
  }

  async get(): Promise<Browser> {
    return (await this.generation()).browser;
  }

  /** A page of `gen` closed: a retired Chromium is closed once its last page is. */
  private release(gen: Generation): void {
    gen.open = Math.max(0, gen.open - 1);
    if (gen.retired && gen.open === 0) void gen.browser.then((b) => b.close()).catch(() => {});
  }

  /** Counts a new page on `gen`; past `recycleAfter` pages it is retired (in-flight pages finish on it). */
  private track(gen: Generation): void {
    gen.opened++;
    gen.open++;
    if (this.recycleAfter > 0 && gen.opened >= this.recycleAfter && !gen.retired) {
      gen.retired = true;
      this.stats.recycled++;
      logger.info({ pages: gen.opened }, 'render: recycling Chromium');
    }
  }

  /** Opens a locked-down page of `width`×`height` CSS px (deviceScaleFactor 1) and loads nothing yet. */
  async open(width: number, height: number): Promise<Sandbox> {
    const gen = await this.generation();
    const browser = await gen.browser;
    this.track(gen);
    let released = false;
    const done = () => {
      if (released) return;
      released = true;
      this.release(gen);
    };
    let context: BrowserContext;
    try {
      context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 1,
        serviceWorkers: 'block',
        acceptDownloads: false,
        javaScriptEnabled: true,
        locale: 'en-US',
        timezoneId: 'UTC',
        colorScheme: 'light',
        reducedMotion: 'no-preference',
      });
    } catch (e) {
      done();
      throw TransientError(`Chromium context failed: ${(e as Error).message.split('\n')[0]}`);
    }
    const networkAttempts: string[] = [];
    const pageErrors: string[] = [];
    let html = '';
    let served = false;
    let crashed = false;
    try {
      await context.addInitScript(DETERMINISM_STUBS);
      await context.route('**/*', (route) => {
        const url = route.request().url();
        if (url === SCENE_URL && !served && route.request().isNavigationRequest()) {
          served = true;
          return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
        }
        if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
        networkAttempts.push(url.slice(0, 300));
        return route.abort('blockedbyclient');
      });
      await context.routeWebSocket(/.*/, (ws) => {
        networkAttempts.push(ws.url().slice(0, 300));
        ws.close().catch(() => {});
      });
      const page = await context.newPage();
      page.on('pageerror', (e) => {
        if (pageErrors.length < 20) pageErrors.push(e.message.split('\n')[0].slice(0, 300));
      });
      page.on('crash', () => (crashed = true));
      page.on('popup', (p) => p.close().catch(() => {}));
      const cdp = await context.newCDPSession(page);
      const sandbox: Sandbox & { setHtml: (h: string) => void } = {
        context,
        page,
        cdp,
        networkAttempts,
        pageErrors,
        crashed: () => crashed,
        setHtml: (h: string) => (html = h),
        terminateJs: async () => {
          await Promise.race([cdp.send('Runtime.terminateExecution').catch(() => {}), new Promise((r) => setTimeout(r, 1000))]);
        },
        close: async () => {
          await Promise.race([context.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
          done();
        },
      };
      return sandbox;
    } catch (e) {
      await context.close().catch(() => {});
      done();
      throw TransientError(`Chromium page failed: ${(e as Error).message.split('\n')[0]}`);
    }
  }

  /** Opens a sandbox and navigates to the given HTML (waits for `load`, at most `timeoutMs`). */
  async load(html: string, width: number, height: number, timeoutMs: number, signal?: AbortSignal): Promise<Sandbox> {
    const sb = (await this.open(width, height)) as Sandbox & { setHtml: (h: string) => void };
    // If the job is aborted mid-load the caller has already moved on: close the context here so it cannot leak.
    const onAbort = () => void sb.terminateJs().finally(() => sb.close());
    if (signal?.aborted) {
      await sb.close();
      throw signal.reason instanceof Error ? signal.reason : new Error('aborted');
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    sb.setHtml(html);
    try {
      await sb.page.goto(SCENE_URL, { waitUntil: 'load', timeout: timeoutMs });
    } catch (e) {
      await sb.terminateJs();
      await sb.close();
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('aborted');
      throw new LoadTimeout(e as Error, timeoutMs);
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
    if (signal?.aborted) {
      await sb.close();
      throw signal.reason instanceof Error ? signal.reason : new Error('aborted');
    }
    return sb;
  }

  async close(): Promise<void> {
    this.closing = true;
    this.current = null;
    const all = [...this.live];
    this.live.clear();
    await Promise.all(all.map((g) => g.browser.then((x) => x.close()).catch(() => {})));
  }
}

/** The page did not reach `load` in time (infinite loop, huge synchronous work) or failed to navigate. */
export class LoadTimeout extends Error {
  constructor(readonly cause: Error, readonly timeoutMs: number) {
    super(/Timeout/i.test(cause.message) ? `Page did not finish loading within ${timeoutMs} ms (infinite loop or blocking script?)` : `Page failed to load: ${cause.message.split('\n')[0]}`);
  }
}

/** Fast frame capture: CDP JPEG q90 (~6x faster than PNG on this CPU, spike S2). */
export async function captureJpeg(cdp: CDPSession, quality = 90): Promise<Buffer> {
  const r = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality, optimizeForSpeed: true });
  return Buffer.from(r.data, 'base64');
}

/** In-page: seek to t and wait two animation frames so style/layout/paint are committed before capture (S2). */
export const seekSource = (t: number) =>
  `(async () => { await window.__cf.seek(${JSON.stringify(t)}); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); })()`;

/** Runs `fn` with a deadline; on expiry stops page JS and rejects with `onTimeout()`. */
export async function withPageTimeout<T>(sb: Sandbox, p: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      void sb.terminateJs().finally(() => reject(onTimeout()));
    }, ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } catch (e) {
    // Terminating the runaway script also rejects `p` ("execution context destroyed"): report the timeout instead.
    if (timedOut) throw onTimeout();
    throw e;
  } finally {
    clearTimeout(timer);
    p.catch(() => {});
  }
}
