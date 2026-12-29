/** Where a frame's time goes: full frames with parts switched off, forced to finish.
 *  EARTH_DPR=2 profiles a high-density screen. */
import { goTo, openBrowser, openPage } from './browser';

const browser = await openBrowser();
const page = await openPage(browser, 'meridian');
for (const [name, lat, lon, range, tilt] of [['orbit', 0, 85, 1.75e7, 0], ['region', -10, 85, 2.5e6, 0], ['valley', 1.4, 78, 4000, 72]] as const) {
  await goTo(page, { seed: 'meridian', lat, lon, range, tilt }, 25_000);
  const r = await page.evaluate(() => {
    const e = window.__earth!.engine;
    const w = e.world!;
    const gl = e.renderer.getContext() as WebGL2RenderingContext;
    const px = new Uint8Array(4);
    const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    // Eight frames per reading, as the wait for a single one would count towards it.
    const time = (n = 7) => {
      const all: number[] = [];
      for (let i = 0; i < n; i++) {
        e.step(0);
        finish();
        const t = performance.now();
        for (let k = 0; k < 8; k++) e.step(0);
        finish();
        all.push((performance.now() - t) / 8);
      }
      all.sort((a, b) => a - b);
      return +all[Math.floor(n / 2)].toFixed(1);
    };
    const out: Record<string, number> = { whole: time() };
    // Layers are re-hidden every frame because the engine sets their visibility itself.
    const clouds = w.clouds;
    const update = clouds.update.bind(clouds);
    clouds.update = () => { clouds.low.visible = clouds.high.visible = false; };
    out['without cloud layers'] = time();
    e.cloudsVisible = false;
    (e as unknown as { cloudFade: number }).cloudFade = 0;
    out['…or cloud shadows'] = time();
    // Both at once: with the terrain alone gone, the sky fills the hole and costs as much.
    w.terrain.group.visible = w.sky.dome.visible = false;
    out['…or terrain and sky'] = time();
    w.terrain.group.visible = w.sky.dome.visible = true;
    e.cloudsVisible = true;
    (e as unknown as { cloudFade: number }).cloudFade = 1;
    clouds.update = update;
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) e.step(0);
    out['script only'] = +((performance.now() - t0) / 20).toFixed(1);
    return out;
  });
  console.log(name.padEnd(8), Object.entries(r).map(([k, v]) => `${k} ${v} ms`).join(', '));
}
await browser.close();
