/** Shared helpers for driving the app in real browsers with a real GPU. */
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright-core';

export const BASE = process.env.EARTH_URL ?? 'http://localhost:5183/';

/** A browser that takes longer than this to open an empty page never will. */
const START_SECONDS = 12;

function launch(name: string): Promise<Browser> {
  if (name === 'firefox') return firefox.launch({ headless: true });
  if (name === 'webkit') return webkit.launch({ headless: true });
  return chromium.launch({ channel: name, headless: true, args: ['--use-angle=metal', '--enable-gpu'] });
}

/** EARTH_BROWSER picks the engine: chrome (default), firefox, or webkit for Safari's. Now and then Chrome
 *  starts without a process for its pages, and whoever asks for one waits forever. Then it is started anew. */
export async function openBrowser(name = process.env.EARTH_BROWSER ?? 'chrome'): Promise<Browser> {
  for (let left = 2; ; left--) {
    const browser = await launch(name);
    let timer: NodeJS.Timeout;
    const late = new Promise<false>((done) => { timer = setTimeout(() => done(false), START_SECONDS * 1000); });
    const opened = browser.newPage().then(async (page) => {
      await page.evaluate('1');
      await page.close();
      return true;
    });
    // Closing the browser makes this fail, which is then expected.
    opened.catch(() => {});
    const ok = await Promise.race([opened, late]).finally(() => clearTimeout(timer));
    if (ok) return browser;
    console.error(`${name} opened no page within ${START_SECONDS} s${left ? '; starting it again' : ''}`);
    await browser.close();
    if (!left) throw new Error(`${name} does not open pages`);
  }
}

/** The browser's own milliseconds per frame with nothing to draw. Safari and others stop
 *  at 30 frames a second when the computer saves power. */
export async function idlePace(browser: Browser): Promise<number> {
  const page = await browser.newPage();
  await page.evaluate('globalThis.__name = (f) => f');
  const gaps = await page.evaluate(() => new Promise<number[]>((done) => {
    const g: number[] = [];
    let last = 0;
    const tick = (t: number) => {
      if (last) g.push(t - last);
      last = t;
      if (g.length < 50) requestAnimationFrame(tick);
      else done(g.slice(10));
    };
    requestAnimationFrame(tick);
  }));
  await page.close();
  return gaps.sort((a, b) => a - b)[gaps.length >> 1];
}

export interface View {
  seed: string;
  lat: number;
  lon: number;
  range: number;
  heading?: number;
  tilt?: number;
  /** Local solar time at the target; defaults to mid-morning. */
  local?: number;
}

/** Waits for the globe, but gives up at once on a page error and says what it saw. */
export async function waitReady(page: Page, limit: number): Promise<void> {
  let failure = '';
  page.on('pageerror', (e) => (failure ||= e.stack ?? e.message));
  const t0 = Date.now();
  for (;;) {
    const s = await page.evaluate(() => {
      const w = window.__earth?.engine.world;
      return {
        handle: !!window.__earth, world: !!w, ready: !!w?.terrain.ready, stats: w?.terrain.stats,
        failed: !!document.querySelector('.loading.failed'),
        text: document.getElementById('loading')?.innerText,
      };
    });
    if (s.ready) return;
    if (failure || s.failed || Date.now() - t0 > limit) throw new Error(`Not ready after ${Date.now() - t0} ms: ${failure || JSON.stringify(s)}`);
    await page.waitForTimeout(100);
  }
}

export async function openPage(browser: Browser, seed: string, width = 1280, height = 800, quality = process.env.EARTH_QUALITY ?? 'high'): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: Number(process.env.EARTH_DPR ?? 1), hasTouch: !!process.env.EARTH_TOUCH });
  // EARTH_LACKS=EXT_clip_control,… hides graphics features, to run the paths taken by
  // devices that do not have them. EARTH_LACKS=readPixels makes reading back return zeros.
  await page.addInitScript((lacks) => {
    const real = WebGL2RenderingContext.prototype.getExtension as (name: string) => unknown;
    WebGL2RenderingContext.prototype.getExtension = function (this: WebGL2RenderingContext, name: string) {
      return lacks.includes(name) ? null : real.call(this, name);
    } as typeof WebGL2RenderingContext.prototype.getExtension;
    if (lacks.includes('readPixels')) WebGL2RenderingContext.prototype.readPixels = () => {};
  }, (process.env.EARTH_LACKS ?? '').split(','));
  page.on('pageerror', (e) => console.error('PAGE ERROR', e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') console.error(`[${m.type()}]`, m.text().slice(0, 1500));
  });
  // The script runner wraps named functions in a helper that pages do not have.
  await page.addInitScript('globalThis.__name = (f) => f');
  await page.addInitScript((q) => {
    localStorage.setItem('quality', q);
    // The greeting of a first visit is checked by itself.
    localStorage.setItem('welcomed', 'yes');
  }, quality);
  await page.goto(`${BASE}?inspect#seed=${encodeURIComponent(seed)}`);
  await waitReady(page, 60_000);
  await page.evaluate(() => {
    const e = window.__earth!.engine;
    e.clock.paused = true;
    e.governor.enabled = false;
  });
  return page;
}

/** Jumps to a view and waits until every visible tile has arrived and faded in. */
export async function goTo(page: Page, v: View, timeout = 15_000): Promise<number> {
  await page.evaluate((v) => {
    const { engine } = window.__earth!;
    const nav = engine.nav!;
    const R = Math.PI / 180;
    nav.flyTo({ lat: v.lat * R, lon: v.lon * R, range: v.range, heading: (v.heading ?? 0) * R, tilt: (v.tilt ?? 0) * R }, 1000);
    nav.flight!.elapsed = nav.flight!.duration;
    engine.clock.setLocal(v.lon * R, v.local ?? 9.5);
  }, v);
  const t0 = Date.now();
  // Two frames let the new view register its needs before asking whether it is settled.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
  await page.waitForFunction(() => window.__earth!.engine.world!.terrain.settled, null, { timeout });
  // Versions before December 2026 have no shadows to wait for.
  await page.waitForFunction(() => window.__earth!.engine.world!.shadows?.settled ?? true, null, { timeout });
  await page.waitForFunction(() => window.__earth!.engine.world!.treeShadows?.settled ?? true, null, { timeout });
  await page.waitForFunction(() => window.__earth!.engine.world!.weather?.settled ?? true, null, { timeout });
  await page.waitForFunction(() => window.__earth!.engine.world!.sea?.settled ?? true, null, { timeout });
  return Date.now() - t0;
}
