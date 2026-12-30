/** Where a frame's time goes: full frames with parts switched off, forced to finish.
 *  EARTH_DPR=2 profiles a high-density screen. */
import { goTo, openBrowser, openPage } from './browser';

const browser = await openBrowser();
const page = await openPage(browser, 'meridian');
for (const [name, lat, lon, range, tilt] of [['orbit', 0, 85, 1.75e7, 0], ['region', -10, 85, 2.5e6, 0], ['valley', 1.4, 78, 4000, 72], ['clouds', 3.875, 156.625, 9000, 75]] as const) {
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
    // One map drawn anew in every frame, about as often as with the clock at its usual speed.
    const shadows = w.shadows as unknown as { enabled: boolean; power: number; maps: ({ frame: { power: number; sun: number[] } } | null)[] };
    const update0 = w.shadows.update.bind(w.shadows);
    let turn = 0;
    w.shadows.update = (...a) => {
      const m = shadows.maps[turn++ % shadows.maps.length];
      if (m) m.frame.sun = [0, 0, 0];
      update0(...a);
    };
    out['drawing a shadow map each time'] = time();
    w.shadows.update = update0;
    shadows.enabled = false;
    out['without shadows'] = time();
    shadows.enabled = true;
    // Layers are re-hidden every frame because the engine sets their visibility itself.
    const clouds = w.clouds;
    const update = clouds.update.bind(clouds);
    clouds.update = (km, visible, _low, volume) => {
      update(km, visible, 0, volume);
      clouds.high.visible = clouds.over.visible = false;
    };
    // The volume is drawn below 170 km, by tracing rays. Without it the picture goes out as it is.
    const { volume } = e;
    const trace = volume.render.bind(volume);
    const develop = e.post.render.bind(e.post);
    out['without cloud sheets'] = time();
    volume.render = () => {};
    e.post.render = (renderer) => develop(renderer);
    out['…or the volume'] = time();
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
    volume.render = trace;
    e.post.render = develop;
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) e.step(0);
    out['script only'] = +((performance.now() - t0) / 20).toFixed(1);
    return out;
  });
  console.log(name.padEnd(8), Object.entries(r).map(([k, v]) => `${k} ${v} ms`).join(', '));
}
await browser.close();
