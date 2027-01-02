/** Browser checks against a running dev or preview server.
 *  tsx scripts/check.ts frames | zoom | ui | controls | recover | shadows | plants | clouds | sky | weather | water | touch | soak   (each takes about a minute)
 *  EARTH_BROWSER=firefox or webkit runs them in another engine; touch needs Chrome.
 *  EARTH_QUALITY=low, medium or ultra checks another quality than High.
 *  EARTH_URL points them at another server, such as a production preview. EARTH_DPR=2
 *  imitates a high-density screen, with the resolution governor on as users have it. */
import type { Page } from 'playwright-core';
import type { Globals } from '../src/render/globals';
import { SHAPES } from '../src/render/trees/plantKinds';
import { COVER } from '../src/world/undergrowth';
import { goTo, idlePace, openBrowser, openPage, waitReady } from './browser';

const mode = process.argv[2] ?? 'ui';
const seconds = Number(process.argv[3] ?? 50);
let failures = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const quantile = (a: number[], q: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(q * a.length))] ?? 0;

const browser = await openBrowser();
const pace = mode === 'frames' || mode === 'zoom' ? await idlePace(browser) : 0;
if (pace > 20) console.log(`      this browser draws at most ${Math.round(1000 / pace)} frames a second, even when idle`);
const errors: string[] = [];
const page = await openPage(browser, 'meridian');
page.on('pageerror', (e) => errors.push(e.message));
// Chrome reports wrong use of the graphics chip as mere warnings.
page.on('console', (m) => (m.type() === 'error' || /GL_INVALID|GL ERROR/.test(m.text())) && errors.push(m.text()));

/** Starts recording the gaps between animation frames. */
const record = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { gaps: number[]; stop: boolean };
  w.gaps = [];
  w.stop = false;
  let last = performance.now();
  const tick = (t: number) => {
    w.gaps.push(t - last);
    last = t;
    if (!w.stop) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
const recorded = (p: Page) => p.evaluate(() => {
  const w = window as unknown as { gaps: number[]; stop: boolean };
  w.stop = true;
  return w.gaps.slice(2);
});
const state = () => page.evaluate(() => {
  const e = window.__earth!.engine;
  const n = e.nav!;
  const s = e.world!.terrain.stats;
  return { ...n.state, altitude: n.altitude, clearance: n.clearance, flying: !!n.flight, ...s, gpuTextures: e.renderer.info.memory.textures, gpuGeometries: e.renderer.info.memory.geometries, heap: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0, seed: e.world!.atlas.config.seedText };
});

if (mode === 'frames') {
  // Steady cost of a settled view, with nothing left to generate.
  const dense = Number(process.env.EARTH_DPR ?? 1) > 1;
  const only = process.argv[3]?.split(',');
  for (const [name, lat, lon, range, tilt] of [['orbit', 0, 85, 1.75e7, 0], ['region', -10, 85, 2.5e6, 0], ['range', 0.9, 77.2, 60_000, 55], ['valley', 1.4, 78, 4000, 72], ['ground', 1.4, 78, 60, 80]] as const) {
    if (only && !only.includes(name)) continue;
    const ms = await goTo(page, { seed: 'meridian', lat, lon, range, tilt }, 25_000);
    if (dense) {
      await page.evaluate(() => (window.__earth!.engine.governor.enabled = true));
      await page.waitForTimeout(4000);
    }
    await record(page);
    await page.waitForTimeout(1500);
    const scale = await page.evaluate(() => window.__earth!.engine.governor.renderScale);
    const g = await recorded(page);
    const s = await state();
    check(`${name} holds a steady frame rate`, quantile(g, 0.5) < Math.max(25, pace * 1.1), `median ${quantile(g, 0.5).toFixed(1)} ms, 95th ${quantile(g, 0.95).toFixed(1)} ms, ${s.drawn} tiles, settled in ${(ms / 1000).toFixed(1)} s${dense ? `, resolution ×${scale.toFixed(2)}` : ''}`);
  }
}

if (mode === 'zoom') {
  await page.mouse.move(700, 380);
  await record(page);
  const trail: { altitude: number; clearance: number; drawn: number }[] = [];
  for (let i = 0; i < 130; i++) {
    await page.mouse.wheel(0, -160);
    await page.waitForTimeout(90);
    if (i % 3 === 0) trail.push(await state());
  }
  await page.waitForTimeout(1500);
  const down = await recorded(page);
  const low = await state();
  check('scrolling descends from orbit to the ground', low.clearance < 400, `${Math.round(low.clearance)} m above ground`);
  check('altitude falls steadily', trail.every((t, i) => i === 0 || t.altitude <= trail[i - 1].altitude * 1.02));
  check('the camera never enters terrain', trail.every((t) => t.clearance > 1.4), `lowest ${Math.min(...trail.map((t) => t.clearance)).toFixed(1)} m`);
  check('terrain is always on screen', trail.every((t) => t.drawn > 0));
  check('frames keep pace while tiles stream', quantile(down, 0.5) < Math.max(34, pace * 1.1) && quantile(down, 0.99) < 120, `median ${quantile(down, 0.5).toFixed(1)}, 95th ${quantile(down, 0.95).toFixed(1)}, 99th ${quantile(down, 0.99).toFixed(1)}, worst ${Math.max(...down).toFixed(0)} ms`);
  for (let i = 0; i < 90; i++) {
    await page.mouse.wheel(0, 260);
    await page.waitForTimeout(70);
  }
  await page.waitForTimeout(2500);
  const high = await state();
  check('scrolling back returns to orbit', high.altitude > 1e7, `${Math.round(high.altitude / 1000)} km`);
}

/** Shows the greeting in windows of many sizes and lists those where it lies over something else. */
const greeting = async (p: Page) => {
  const was = p.viewportSize()!;
  await p.evaluate(() => window.__earth!.ui.welcome());
  const over: string[] = [];
  for (const [w, h] of [[320, 480], [320, 568], [320, 640], [360, 600], [360, 640], [375, 667], [412, 600], [390, 844], [568, 320], [667, 375], [844, 390], [1280, 800]]) {
    await p.setViewportSize({ width: w, height: h });
    await p.waitForTimeout(60);
    const hit = await p.evaluate(() => {
      const greeting = document.getElementById('welcome')!;
      const g = greeting.getBoundingClientRect();
      const under = ['.rail', '.readout'].filter((s) => {
        const o = document.querySelector(s)!.getBoundingClientRect();
        return g.right > o.left && g.left < o.right && g.bottom > o.top && g.top < o.bottom;
      });
      const spills = [...greeting.querySelectorAll('*')].some((e) => {
        const q = e.getBoundingClientRect();
        return q.right > g.right - 8 || q.bottom > g.bottom;
      });
      return [...under, ...(spills ? ['its own edge'] : [])];
    });
    if (hit.length) over.push(`${w}×${h}: ${hit.join(', ')}`);
  }
  await p.evaluate(() => (document.getElementById('welcome')!.hidden = true));
  await p.setViewportSize(was);
  return over;
};

if (mode === 'controls') {
  // What hands do that a tidy script would not: keys let go late, fingers left behind.
  const still = (p = page) => p.evaluate(() => {
    const n = window.__earth!.engine.nav!;
    n.flyTo({ lat: 0.35, lon: -2, range: 500_000, heading: 0, tilt: 0 }, 1000);
    n.flight!.elapsed = n.flight!.duration;
  }).then(() => p.waitForTimeout(250));
  /** How far the camera still moves, once a glide would be over. */
  const drift = async () => {
    await page.waitForTimeout(1800);
    const a = await state();
    await page.waitForTimeout(300);
    const b = await state();
    return Math.hypot(b.lat - a.lat, b.lon - a.lon);
  };
  const settings = (open: boolean) => page.evaluate((o) => window.__earth!.ui.toggleSettings(o), open);

  const drifting: string[] = [];
  let went = 0;
  for (const [name, by] of [['Alt', 'Alt'], ['Control', 'Control'], ['Command', 'Meta'], ['a list', '']] as const) {
    await still();
    await settings(!by);
    const from = await state();
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(300);
    went = Math.max(went, (await state()).lat - from.lat);
    if (by) await page.keyboard.down(by);
    else await page.focus('#i-quality');
    await page.keyboard.up('KeyW');
    if (by) await page.keyboard.up(by);
    if ((await drift()) > 1e-6) drifting.push(name);
  }
  await settings(false);
  check('W moves until it is let go, also along with other keys', went > 1e-4 && drifting.length === 0, drifting.join(', '));

  // Where German keyboards have plus and minus. Swedish ones have plus where Americans have minus.
  const wrong: string[] = [];
  for (const [key, code, closer] of [['+', 'BracketRight', true], ['-', 'Slash', false], ['+', 'Minus', true], ['=', 'Equal', true], ['-', 'NumpadSubtract', false]] as const) {
    await still();
    await page.evaluate(([key, code]) => {
      for (const type of ['keydown', 'keyup']) document.getElementById('view')!.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true }));
    }, [key, code]);
    await page.waitForTimeout(700);
    const { range } = await state();
    if (closer ? range > 450_000 : range < 550_000) wrong.push(`${key} at ${code}`);
  }
  check('plus and minus zoom on other keyboards too', wrong.length === 0, wrong.join(', '));

  await page.click('#b-settings');
  await page.keyboard.press('Escape');
  const atOnce = !(await page.isVisible('#settings'));
  await page.click('#b-settings');
  await page.mouse.click(300, 300);
  await page.keyboard.press('Escape');
  check('Escape closes the settings, wherever the focus is', atOnce && !(await page.isVisible('#settings')));

  /** Plays touches inside the page: [milliseconds to wait, finger, what it does, x, y]. */
  type Touch = [number, number, 'down' | 'move' | 'up', number, number];
  const touch = (steps: Touch[]) => page.evaluate(async (steps) => {
    const view = document.getElementById('view')!;
    const real = view.setPointerCapture;
    view.setPointerCapture = () => {};
    const nav = window.__earth!.engine.nav!;
    const seen = [];
    for (const [wait, pointerId, what, clientX, clientY] of steps) {
      await new Promise((r) => setTimeout(r, wait));
      view.dispatchEvent(new PointerEvent(`pointer${what}`, { pointerId, pointerType: 'touch', clientX, clientY, bubbles: true, button: what === 'move' ? -1 : 0 }));
      seen.push({ lat: nav.state.lat, lon: nav.state.lon });
    }
    view.setPointerCapture = real;
    return { seen, flying: !!nav.flight };
  }, steps);
  const swipe = (x: number): Touch[] => [[40, 1, 'down', x, 400], [16, 1, 'move', x - 30, 400], [16, 1, 'move', x - 70, 400], [16, 1, 'move', x - 110, 400], [10, 1, 'up', x - 110, 400]];
  const tap = (x: number, wait: number): Touch[] => [[wait, 1, 'down', x, 400], [50, 1, 'up', x + 2, 401]];
  await still();
  const swiped = await touch([...swipe(700), ...swipe(700)]);
  await still();
  const once = await touch([...swipe(700), ...tap(590, 60)]);
  await still();
  const twice = await touch([...tap(700, 0), ...tap(704, 80)]);
  check('two quick swipes are no double tap, two taps are', !swiped.flying && !once.flying && twice.flying, [swiped, once, twice].map((t) => t.flying).join(', '));
  await page.waitForTimeout(100);

  await still();
  const { seen: three } = await touch([[0, 1, 'down', 440, 400], [30, 2, 'down', 840, 400], [30, 3, 'down', 640, 700], [16, 3, 'move', 700, 600], [16, 1, 'move', 441, 400], [16, 3, 'move', 760, 500], [16, 2, 'move', 841, 400], [16, 3, 'up', 760, 500], [16, 2, 'up', 841, 400], [16, 1, 'up', 441, 400]]);
  const jumped = Math.max(...three.map((s) => Math.hypot(s.lat - three[0].lat, s.lon - three[0].lon)));
  check('a third finger changes nothing', jumped < 2e-3, jumped.toExponential(1));
  await still();
  const { seen: after } = await touch([[0, 1, 'down', 540, 400], [30, 2, 'down', 740, 400], [30, 1, 'move', 520, 400], [30, 1, 'up', 520, 400], [60, 2, 'move', 700, 400], [30, 2, 'move', 640, 400], [30, 2, 'move', 600, 400], [200, 2, 'up', 600, 400]]);
  check('the finger that stays after a pinch moves the globe', after[6].lon - after[3].lon > 5e-3, (after[6].lon - after[3].lon).toExponential(1));

  // Sideways, as on a trackpad that is swiped not quite straight.
  const flying = async (deltaX: number, deltaY: number) => {
    await still();
    await page.click('#b-discover');
    await page.evaluate(() => window.__earth!.engine.nav!.flyTo({ lat: 0.5, lon: -1.5, range: 900_000, heading: 0, tilt: 0 }));
    await page.mouse.move(640, 300);
    await page.mouse.wheel(deltaX, deltaY);
    await page.waitForTimeout(150);
    return (await state()).flying && (await page.getAttribute('#b-discover', 'aria-pressed')) === 'true';
  };
  const [sideways, upward] = [await flying(120, 8), await flying(0, -120)];
  check('scrolling sideways leaves a tour alone, scrolling up ends it', sideways && !upward, `${sideways}, ${upward}`);
  await still();

  await settings(true);
  const ends: string[] = [];
  for (const key of ['Home', 'End']) {
    await page.focus('#i-time');
    await page.keyboard.press(key);
    await page.waitForTimeout(300);
    ends.push(`${await page.inputValue('#i-time')} is ${await page.textContent('#o-time')}`);
  }
  check('the time slider stays at the end it is moved to', ends[0] === '0 is 00:00' && ends[1] === '23.95 is 23:57', ends.join(', '));
  await settings(false);

  const over = await greeting(page);
  check('the greeting leaves buttons and readout free in every window', over.length === 0, over.join('; '));

  // The name of the place comes from the workers, which a change of quality replaces.
  await page.evaluate(() => {
    const e = window.__earth!.engine;
    const other = e.quality === 'low' ? 'medium' : 'low';
    const list = document.getElementById('i-quality') as HTMLSelectElement;
    const pick = (q: string) => {
      list.value = q;
      list.dispatchEvent(new Event('change'));
    };
    const back = e.quality;
    // An answer that never comes, as from a worker that is stopped while it thinks.
    const { pool } = e.world!;
    pool.probe = () => new Promise(() => {});
    setTimeout(() => {
      pick(other);
      pick(back);
    }, 800);
  });
  await page.waitForTimeout(1200);
  await page.waitForFunction(() => window.__earth!.engine.world!.terrain.ready, null, { timeout: 30_000 });
  const names = new Set<string>();
  for (const [lat, lon] of [[0.9, 77.2], [-10, 85], [20, -117], [80, 0]]) {
    await goTo(page, { seed: 'meridian', lat, lon, range: 60_000 }, 30_000);
    await page.waitForTimeout(900);
    names.add((await page.textContent('#r-biome')) ?? '');
  }
  check('the name of the place keeps up after a change of quality', names.size >= 3, [...names].join('; '));

  // A name of 64 letters without a gap, in every window.
  const long = 'W'.repeat(64);
  await page.fill('#i-seed', long, { force: true });
  const covered: string[] = [];
  await page.evaluate((s) => window.__earth!.ui.setSeed(s), long);
  for (const [w, h] of [[1280, 800], [700, 800], [390, 844], [844, 390], [667, 375], [320, 568]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(60);
    if (process.argv[3]) await page.screenshot({ path: `${process.argv[3]}/long-${w}.png` });
    const hit = await page.evaluate(() => {
      const [a, b] = ['.readout', '.rail'].map((s) => document.querySelector(s)!.getBoundingClientRect());
      const text = document.getElementById('r-seed')!;
      const range = document.createRange();
      range.selectNodeContents(text);
      const t = range.getBoundingClientRect();
      return (a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom) || a.left < 0 || a.right > innerWidth || a.top < 0 || t.right > a.right || t.bottom > a.bottom;
    });
    if (hit) covered.push(`${w}×${h}`);
  }
  check('a long name of a world stays in its place', covered.length === 0, covered.join(', '));
  await page.setViewportSize({ width: 1280, height: 800 });

  // The address of a world that is still being made.
  await still();
  await page.evaluate(() => window.__earth!.ui.toggleSettings(true));
  await page.fill('#i-seed', 'third world');
  await page.click('#f-seed button');
  const early = new Set<string>();
  for (const t0 = Date.now(); Date.now() - t0 < 60_000 && !(await page.evaluate(() => document.getElementById('loading')!.classList.contains('done'))); ) {
    early.add(new URL(page.url()).hash);
    await page.waitForTimeout(100);
  }
  // The address follows within two seconds, or later on a busy computer.
  await page.waitForFunction(() => /&at=/.test(location.hash), null, { timeout: 15_000 }).catch(() => {});
  const late = new URL(page.url()).hash;
  check('the address never mixes two worlds', early.size === 1 && early.has('#seed=third+world') && late.startsWith('#seed=third+world&at='), [...early, late].join(' '));
  // A link whose name is too long, and would be cut through the middle of an emoji.
  await page.evaluate((name) => (location.hash = `#${new URLSearchParams({ seed: name })}`), `x${'🌍'.repeat(40)}`);
  await page.waitForFunction(() => window.__earth!.engine.world?.atlas.config.seedText.startsWith('x') && document.getElementById('loading')!.classList.contains('done') && /&at=/.test(location.hash), null, { timeout: 60_000 });
  const linked = await page.evaluate(() => [window.__earth!.engine.world!.atlas.config.seedText, new URLSearchParams(location.hash.slice(1)).get('seed')!]);
  check('a link to a world with a long name of emoji leads back to it', linked[0] === linked[1], linked.map((n) => `${n.slice(0, 3)}…${n.slice(-2)}, ${n.length} long`).join(' and '));

  // As when the window moves to another screen. Only the density changes, not the size.
  const dense = await page.evaluate(async () => {
    const e = window.__earth!.engine;
    const before = e.canvas.width;
    const real = devicePixelRatio;
    Object.defineProperty(window, 'devicePixelRatio', { value: real * 1.5, configurable: true });
    await new Promise((r) => setTimeout(r, 400));
    const after = e.canvas.width;
    Object.defineProperty(window, 'devicePixelRatio', { value: real, configurable: true });
    await new Promise((r) => setTimeout(r, 400));
    return [before, after, e.canvas.width];
  });
  check('the picture follows the density of the screen', dense[1] > dense[0] * 1.2 && dense[2] === dense[0], dense.join(', '));
}

if (mode === 'recover') {
  /** Average colour in each square of an 8 by 5 grid over the picture. */
  const squares = async () => {
    const shot = (await page.screenshot({ type: 'png' })).toString('base64');
    return page.evaluate(async (shot) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
      const c = new OffscreenCanvas(8, 5).getContext('2d')!;
      c.imageSmoothingQuality = 'high';
      c.drawImage(image, 0, 0, 8, 5);
      return [...c.getImageData(0, 0, 8, 5).data].filter((_, i) => i % 4 < 3);
    }, shot);
  };
  const apart = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  const lose = (away: number) => page.evaluate(async (away) => {
    const gl = window.__earth!.engine.renderer.getContext();
    const chip = gl.getExtension('WEBGL_lose_context')!;
    chip.loseContext();
    await new Promise((r) => setTimeout(r, away));
    const said = document.getElementById('l-stage')!.innerText;
    chip.restoreContext();
    return said;
  }, away);
  const shown = () => page.waitForFunction(() => document.getElementById('loading')!.classList.contains('done') && window.__earth!.engine.world?.terrain.settled, null, { timeout: 60_000 });
  const quiet = async () => {
    await shown();
    await page.waitForTimeout(3500);
  };
  await page.addStyleTag({ content: '#ui { opacity: 0 }' });
  for (const [name, lat, lon, range, tilt] of [['orbit', 0, 85, 1.75e7, 0], ['mountains', 0.9, 77.2, 60_000, 55], ['ground', 1.4, 78, 300, 78]] as const) {
    await goTo(page, { seed: 'meridian', lat, lon, range, tilt }, 30_000);
    await quiet();
    const before = await squares();
    if (process.argv[3]) await page.screenshot({ path: `${process.argv[3]}/${name}-before.png` });
    const was = await state();
    const said = await lose(700);
    await quiet();
    if (process.argv[3]) await page.screenshot({ path: `${process.argv[3]}/${name}-after.png` });
    const now = await state();
    const off = apart(before, await squares());
    check(`${name}: the same view comes back when the graphics chip does`, off < 12 && Math.abs(now.lat - was.lat) < 1e-6 && Math.abs(now.range / was.range - 1) < 1e-3, `off by ${off} of 255; meanwhile: ${said}`);
  }
  const textures = (await state()).gpuTextures;
  await lose(50);
  await quiet();
  const again = (await state()).gpuTextures;
  check('nothing piles up from one loss to the next', Math.abs(again - textures) < textures * 0.1, `${textures} then ${again} textures`);

  // Lost while a world is being made: the new one appears, not the old.
  await page.evaluate(() => {
    window.__earth!.ui.setSeed('fourth world');
    (document.getElementById('f-seed') as HTMLFormElement).requestSubmit();
  });
  await page.waitForTimeout(600);
  await lose(6000);
  await quiet();
  check('a world made meanwhile appears', (await state()).seed === 'fourth world');
  // Lost for good.
  await page.evaluate(() => window.__earth!.engine.renderer.getContext().getExtension('WEBGL_lose_context')!.loseContext());
  await page.waitForTimeout(10_500);
  check('the page says so when the chip stays away', await page.evaluate(() => document.getElementById('loading')!.classList.contains('failed') && /Reload/.test(document.getElementById('l-stage')!.innerText)));
}

if (mode === 'ui') {
  const settled = async () => {
    await page.waitForFunction(() => !window.__earth!.engine.nav!.flight, null, { timeout: 30_000 });
    await page.waitForTimeout(150);
  };
  // Let go while still moving, as a hand does. A busy computer can deliver the release late
  // enough to look like a deliberate stop, so the glide gets three tries.
  let moved = 0;
  let glided = 0;
  for (let attempt = 0; attempt < 3 && glided < 1e-3; attempt++) {
    const before = await state();
    await page.mouse.move(640, 400);
    await page.mouse.down();
    for (let i = 1; i < 12; i++) await page.mouse.move(640 - i * 14, 400 + i * 5);
    await Promise.all([page.mouse.move(472, 460), page.mouse.up()]);
    const dragged = await state();
    await page.waitForTimeout(150);
    moved = Math.abs(dragged.lon - before.lon);
    glided = Math.abs((await state()).lon - dragged.lon);
  }
  check('dragging moves the globe', moved > 0.05);
  check('the globe keeps turning after release', glided > 1e-3);

  await page.click('#b-random');
  await settled();
  const there = await state();
  const light = await page.evaluate(() => (window.__earth!.engine as unknown as { post: { sceneLight: number | null } }).post.sceneLight);
  check('the light meter reads the scene', process.env.EARTH_LACKS?.includes('readPixels') ? light === null : light !== null && light > 0 && light < 100, String(light));
  check('random destination lands somewhere close', there.range < 2e5 && there.clearance > 1.4, `${Math.round(there.range / 1000)} km away, biome ${await page.textContent('#r-biome')}`);

  const tilt0 = there.tilt;
  await page.mouse.move(640, 400);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(760, 330, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  const turned = await state();
  check('right-drag turns and tilts', Math.abs(turned.heading - there.heading) > 0.05 && turned.tilt !== tilt0);
  await page.click('#b-north');
  await page.waitForTimeout(1600);
  check('compass faces north', Math.abs((await state()).heading) < 0.02);
  const r0 = (await state()).range;
  await page.keyboard.press('Equal');
  await page.waitForTimeout(900);
  check('plus key zooms in', (await state()).range < r0 * 0.9);
  const p0 = await state();
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(700);
  await page.keyboard.up('KeyW');
  check('W moves forward', (await state()).lat > p0.lat);

  // Links: the address must restore this exact view. Let the glide end first.
  await page.waitForFunction(() => {
    const w = window as unknown as { was?: string };
    const s = JSON.stringify(window.__earth!.engine.nav!.state);
    const still = w.was === s;
    w.was = s;
    return still;
  }, null, { polling: 400, timeout: 15_000 });
  await page.click('#b-share');
  const link = page.url();
  const opened = Date.now();
  const here = await state();
  const second = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await second.goto(link);
  await waitReady(second, 60_000);
  console.log(`      the link opened in ${((Date.now() - opened) / 1000).toFixed(1)} s`);
  // That page has never been opened before, so it greets its visitor. This one has.
  await second.waitForFunction(() => document.getElementById('loading')!.classList.contains('done'), null, { timeout: 60_000 });
  const greeted = await second.isVisible('#welcome');
  await second.click('#b-welcomed');
  check('a first visit explains the controls, a later one does not', greeted && !(await second.isVisible('#welcome')) && !(await page.isVisible('#welcome')) && (await second.evaluate(() => localStorage.getItem('welcomed'))) === 'yes');
  const covered: string[] = [];
  for (const [w, h] of [[1280, 800], [390, 844], [844, 390], [667, 375], [320, 568]]) {
    await second.setViewportSize({ width: w, height: h });
    const hit = await second.evaluate(() => {
      const [a, b] = ['.readout', '.rail'].map((s) => document.querySelector(s)!.getBoundingClientRect());
      return (a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom) || a.left < 0 || a.right > innerWidth || a.top < 0 || b.left < 0 || b.top < 0;
    });
    if (hit) covered.push(`${w}×${h}`);
  }
  check('buttons and readout keep apart in every window', covered.length === 0, covered.join(', '));
  const licences = await second.evaluate(async () => (await fetch('./licences.txt')).text());
  check('the site carries the licences of what it contains', /three\.js authors/.test(licences) && /SIL OPEN FONT LICENSE/i.test(licences));
  const there2 = await second.evaluate(() => ({ ...window.__earth!.engine.nav!.state }));
  await second.close();
  check('a shared link restores the view', Math.hypot(there2.lat - here.lat, there2.lon - here.lon) * 6_371_000 < here.range * 1e-3 && Math.abs(there2.range / here.range - 1) < 0.01, `${(Math.hypot(there2.lat - here.lat, there2.lon - here.lon) * 6_371_000).toFixed(1)} m apart at ${Math.round(here.range)} m, range ×${(there2.range / here.range).toFixed(3)}`);

  await page.click('#b-orbit');
  await settled();
  check('return to orbit', (await state()).altitude > 1e7);
  await page.click('#b-discover');
  await page.waitForTimeout(400);
  check('discovery mode starts', (await page.getAttribute('#b-discover', 'aria-pressed')) === 'true');
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(300);
  check('touching the controls ends discovery', (await page.getAttribute('#b-discover', 'aria-pressed')) === 'false');

  await page.click('#b-settings');
  check('settings open', await page.isVisible('#settings'));
  await page.locator('#i-time').fill('18');
  await page.selectOption('#i-rate', '0');
  const hours = await page.evaluate(() => window.__earth!.engine.clock.localHours(window.__earth!.engine.nav!.state.lon));
  check('local time can be set', Math.abs(hours - 18) < 0.2, hours.toFixed(2));
  await page.fill('#i-seed', 'second world');
  await page.click('#f-seed button');
  await page.waitForFunction(() => window.__earth!.engine.world?.atlas.config.seedText === 'second world' && window.__earth!.engine.world.terrain.ready, null, { timeout: 60_000 });
  check('a new seed creates a new world', (await state()).seed === 'second world');
  await page.keyboard.press('Escape');
  await page.mouse.click(640, 400);
  await page.keyboard.press('KeyH');
  await page.waitForTimeout(500);
  check('H hides the interface', await page.evaluate(() => document.getElementById('ui')!.classList.contains('hidden')));

  // An uneven window, so that most resolutions do not come out as whole pixels by themselves.
  await page.setViewportSize({ width: 1283, height: 797 });
  await page.waitForTimeout(300);
  const uneven = await page.evaluate(() => {
    const e = window.__earth!.engine;
    const gl = e.renderer.getContext();
    const { target } = (e as unknown as { post: { target: { width: number; height: number } } }).post;
    const bad: string[] = [];
    for (let s = 1; s > 0.54; s -= 0.05) {
      e.governor.renderScale = s;
      e.resize();
      e.step(0);
      const drawn = [...(gl.getParameter(gl.VIEWPORT) as Int32Array)].slice(2).join('×');
      const canvas = `${e.canvas.width}×${e.canvas.height}`;
      if (drawn !== canvas || `${target.width}×${target.height}` !== canvas) bad.push(`${canvas} drawn as ${drawn}`);
    }
    e.governor.renderScale = 1;
    e.resize();
    return bad;
  });
  check('the picture fills the canvas exactly at every resolution', uneven.length === 0, uneven[0]);
  const samples = await page.evaluate(() => {
    const e = window.__earth!.engine;
    const { target } = (e as unknown as { post: { target: { samples: number } } }).post;
    return (['low', 'high'] as const).map((q) => {
      e.setQuality(q);
      return target.samples;
    });
  });
  check('edge smoothing follows the chosen quality', samples[0] === 0 && samples[1] >= 2, samples.join(' then '));

  // New worlds delete the shaders of old ones, and Chrome complains if the chip is not past
  // them yet. So hold the chip up first, with slow work and a marker that waits behind it, as
  // the light meter's reading does. That work must run, or this would prove nothing.
  const logged = errors.length;
  const trouble = await page.evaluate(`(async () => {
    const { engine } = window.__earth;
    const gl = engine.renderer.getContext();
    gl.getError();
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, 'layout(location = 0) in vec2 at; void main() { gl_Position = vec4(at, 0, 1); }'],
      [gl.FRAGMENT_SHADER, 'precision highp float; out vec4 o; void main() { float a = 1.0; for (int i = 0; i < 20000; i++) a = sin(a * 1.7 + float(i) + gl_FragCoord.x); o = vec4(a); }'],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, '#version 300 es\\n' + source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return 'the slow work does not run';
    const target = gl.createTexture();
    const frame = gl.createFramebuffer();
    const triangle = gl.createVertexArray();
    const array0 = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    gl.bindVertexArray(triangle);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(array0);
    const at = gl.getParameter(gl.TEXTURE_BINDING_2D);
    gl.bindTexture(gl.TEXTURE_2D, target);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 256, 256);
    gl.bindTexture(gl.TEXTURE_2D, at);
    for (const quality of ['low', 'high', 'medium', 'high']) {
      // Put back all that is changed here: three.js does not know of it, and its own reset
      // forgets that depth is reversed.
      const [draws, reads, used, array, view] = [gl.DRAW_FRAMEBUFFER_BINDING, gl.READ_FRAMEBUFFER_BINDING, gl.CURRENT_PROGRAM, gl.VERTEX_ARRAY_BINDING, gl.VIEWPORT].map((k) => gl.getParameter(k));
      const on = [gl.SCISSOR_TEST, gl.CULL_FACE].filter((k) => gl.isEnabled(k));
      for (const k of on) gl.disable(k);
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      gl.viewport(0, 0, 256, 256);
      gl.bindVertexArray(triangle);
      gl.useProgram(program);
      for (let i = 0; i < 10; i++) gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.useProgram(used);
      gl.bindVertexArray(array);
      gl.viewport(...view);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draws);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, reads);
      for (const k of on) gl.enable(k);
      engine.setQuality(quality);
      await new Promise((done) => setTimeout(done, 600));
    }
    return gl.getError() ? 'WebGL error' : '';
  })()`);
  await page.waitForTimeout(500);
  check('a new world on a busy graphics chip logs nothing', !trouble && errors.length === logged, errors[logged]?.slice(0, 120) ?? String(trouble));
}

if (mode === 'shadows') {
  // Long flights, as on a tour. From high up mountains darken next to nothing, so whatever the
  // shadows change there is wrong.
  const flights: string[] = [];
  let falsely = 0;
  for (const [name, far, orbit] of [['75°', 75, false], ['120°', 120, false], ['170°', 170, false], ['100° by way of orbit', 100, true]] as const) {
    await goTo(page, { seed: 'meridian', lat: 10, lon: 82, range: 40_000, tilt: 60, local: 10 }, 60_000);
    const most = await page.evaluate(async ([far, orbit]) => {
      const e = window.__earth!.engine;
      const nav = e.nav!;
      const { shadows } = e.world!;
      const gl = e.renderer.getContext();
      const [W, H] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
      const look = () => {
        e.step(0);
        const px = new Uint8Array(W * H * 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px;
      };
      e.renderer.setAnimationLoop(null);
      const fly = async (to: Parameters<typeof nav.flyTo>[0], pace: number, watch: boolean) => {
        nav.flyTo(to, pace);
        let most = 0;
        for (let n = 1; nav.flight; n++) {
          e.step(1 / 20);
          await new Promise((r) => setTimeout(r));
          if (!watch || n % 3 || nav.altitude > 3e6 || nav.altitude < 1.5e5) continue;
          const a = look();
          shadows.enabled = false;
          const b = look();
          shadows.enabled = true;
          let darker = 0;
          for (let i = 1; i < a.length; i += 16) if (b[i] > 30 && a[i] < b[i] * 0.75) darker++;
          most = Math.max(most, darker / (a.length / 16));
        }
        return most;
      };
      const R = Math.PI / 180;
      if (orbit) await fly({ lat: 0.1, lon: 82 * R, range: 1.75e7, heading: 0, tilt: 0 }, 3, false);
      const lon = (82 - far) * R;
      e.clock.setLocal(lon, 9.5);
      const most = await fly({ lat: 25 * R, lon, range: 60_000, heading: 0, tilt: 0.9 }, 0.62, true);
      e.renderer.setAnimationLoop((t) => (e as unknown as { tick(t: number): void }).tick(t));
      return most;
    }, [far, orbit] as const);
    falsely = Math.max(falsely, most);
    flights.push(`${name} ${(most * 100).toFixed(1)} %`);
  }
  check('long flights end without false shadows on the ground', falsely < 0.03, flights.join(', '));

  // Compares the maps with rays followed to the sun through the terrain itself, step by step.
  for (const [name, lat, lon, range, local] of [
    ['a ridge in the morning', -24.138, 30.31, 9000, 7.2], ['a canyon in the evening', -37.887, -98.325, 2600, 16.6],
    ['a mountain range from high up', -24.138, 30.31, 250_000, 7.2], ['a canyon at noon', -37.887, -98.325, 2600, 12],
  ] as const) {
    await goTo(page, { seed: 'meridian', lat, lon, range, tilt: 45, heading: 20, local }, 60_000);
    const r = await page.evaluate(() => {
      const e = window.__earth!.engine;
      const w = e.world!;
      const gl = e.renderer.getContext() as WebGL2RenderingContext;
      const s = w.shadows as unknown as {
        maps: ({ frame: { power: number; half: number; origin: number[]; x: number[]; y: number[]; up: number[]; sun: number[]; middle: number[] } } | null)[];
        target: Parameters<typeof e.renderer.setRenderTarget>[0]; settings: { texels: number }; power: number;
      };
      const n = s.settings.texels;
      const out = { dark: 0, lit: 0, wrong: 0, soft: 0, worst: '' };
      let seed = 1;
      const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      s.maps.forEach((m, layer) => {
        if (!m || m.frame.power > s.power + 4) return;
        const f = m.frame;
        const px = new Float32Array(n * n * 4);
        e.renderer.setRenderTarget(s.target, layer);
        gl.readPixels(0, 0, n, n, gl.RGBA, gl.FLOAT, px);
        e.renderer.setRenderTarget(null);
        const texel = (2 * f.half) / n;
        const at = (p: number[]) => w.terrain.heightAt(p as [number, number, number]);
        for (let k = 0; k < 400; k++) {
          const i = Math.floor((0.05 + 0.9 * random()) * n);
          const j = Math.floor((0.05 + 0.9 * random()) * n);
          const u = f.middle[0] + ((i + 0.5) / n * 2 - 1) * f.half;
          const v = f.middle[1] + ((j + 0.5) / n * 2 - 1) * f.half;
          // The spot on the ground below this texel.
          let z = 0;
          let p = [0, 0, 0];
          for (let q = 0; q < 12; q++) {
            p = f.origin.map((o, c) => o + f.x[c] * u + f.y[c] * v + f.up[c] * z);
            z += w.radius + at(p) - Math.hypot(p[0], p[1], p[2]);
          }
          // By how many metres, and by what angle, the ground rises over the ray at most.
          let over = -Infinity;
          for (let t = 1.5 * texel; t < 700_000; t += Math.max(0.5 * texel, t * 0.004)) {
            const q = p.map((c, a) => c + f.sun[a] * t);
            const r = Math.hypot(q[0], q[1], q[2]) - w.radius;
            if (r > 9500) break;
            over = Math.max(over, (at(q) - r) / t);
          }
          const o = (j * n + i) * 4;
          const share = px[o + 1] > 0 ? 0 : px[o] < 0 ? 1 : 0.5;
          // Near the outline of the sun either answer is right.
          if (Math.abs(over) < 0.02) out.soft++;
          else {
            if (over > 0) out.dark++;
            else out.lit++;
            if (over > 0 ? share === 1 : share === 0) {
              out.wrong++;
              out.worst += ` ${f.power}:${i},${j}:${over.toFixed(3)}/${px[o].toFixed(0)},${px[o + 1].toFixed(0)}`;
            }
          }
        }
      });
      return out;
    });
    check(`the shadows of ${name} are where the ground hides the sun`, r.wrong < 0.02 * (r.dark + r.lit) && r.dark + r.lit > 1000, `${r.dark} spots in shadow, ${r.lit} in sunlight, ${r.wrong} wrong`);
    if (process.env.EARTH_DETAIL) console.log(r.worst.slice(0, 1500));
  }
  // The same for trees. A ray through the heart of a crown must be dark, one that misses all of
  // them must not.
  for (const [name, lat, lon, local] of [
    ['acacias early', 12.60012, 103.60171, 7.2], ['oaks in the afternoon', 35.29468, -82.83386, 15.5], ['oaks at noon', 35.29468, -82.83386, 12], ['a wooded slope', 20.60215, -109.18271, 9],
  ] as const) {
    await goTo(page, { seed: 'meridian', lat, lon, range: 60, tilt: 10, heading: 20, local }, 60_000);
    const r = await page.evaluate(() => {
      const e = window.__earth!.engine;
      const w = e.world!;
      const gl = e.renderer.getContext() as WebGL2RenderingContext;
      const s = w.treeShadows as unknown as {
        maps: ({ frame: { half: number; origin: number[]; x: number[]; y: number[]; sun: number[]; middle: number[] } } | null)[];
        target: Parameters<typeof e.renderer.setRenderTarget>[0]; texels: number;
      };
      const n = s.texels;
      const f = s.maps[0]!.frame;
      const px = new Float32Array(n * n * 4);
      e.renderer.setRenderTarget(s.target, 0);
      gl.readPixels(0, 0, n, n, gl.RGBA, gl.FLOAT, px);
      e.renderer.setRenderTarget(null);
      // Half axes of each kind's crown and the height of its middle, as shares of the tree's height.
      const crowns = [[0.2, 0.2, 0.58], [0.05, 0.25, 0.5], [0.2, 0.12, 0.76], [0.4, 0.09, 0.7], [0.06, 0.04, 0.75]];
      const trees: { foot: number[]; h: number; kind: number }[] = [];
      const shrubs: typeof trees = [];
      for (const c of [...w.forest.casters, ...w.undergrowth.casters]) {
        const at = c.geometry.getAttribute('aPlace').array;
        const look = c.geometry.getAttribute('aLook').array;
        for (let i = 0; i < c.geometry.instanceCount!; i++) {
          const p = [0, 1, 2].map((k) => at[i * 4 + k] + c.center[k] - f.origin[k]);
          if (Math.hypot(...p) < 400) (c.low ? shrubs : trees).push({ foot: p, h: at[i * 4 + 3], kind: Math.floor(look[i * 4 + 3] / 32) });
        }
      }
      const up = f.origin.map((x) => x / Math.hypot(...f.origin));
      const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const close = trees.filter((t) => Math.hypot(...t.foot) < 45);
      const out = { dark: 0, lit: 0, missing: 0, extra: 0 };
      let seed = 1;
      const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let k = 0; k < 6000; k++) {
        // A place on the ground near the middle of the map.
        const a = random() * 6.2832;
        const d = Math.sqrt(random()) * 45;
        const rise = dot(f.sun, up);
        let p = f.origin.map((_, c) => f.x[c] * d * Math.cos(a) + (f.sun[c] - up[c] * rise) * d * Math.sin(a));
        if (k % 3 === 0) {
          // Trees can be few: aim at the shadow of one of them.
          const t = close[Math.floor(random() * close.length)];
          const long = (crowns[t.kind][2] * t.h) / rise;
          p = t.foot.map((x, c) => x + up[c] * crowns[t.kind][2] * t.h - f.sun[c] * long + f.x[c] * (random() - 0.5) * 0.5 * t.h);
        }
        const world = p.map((x, c) => x + f.origin[c]);
        const lift = w.radius + w.terrain.heightAt(world as [number, number, number]) - Math.hypot(...world);
        const g = p.map((x, c) => x + up[c] * lift);
        // How close the ray passes to the middle of any crown, in half axes, and to any tree.
        let heart = Infinity;
        let height = 0;
        let clear = Infinity;
        for (const t of trees) {
          const [wide, tall, middle] = crowns[t.kind];
          const to = t.foot.map((x, c) => x + up[c] * t.h * middle - g[c]);
          const along = dot(to, f.sun);
          const all = t.foot.map((x, c) => x + up[c] * t.h * 0.5 - g[c]);
          const near = dot(all, f.sun);
          clear = Math.min(clear, Math.hypot(...all.map((x, c) => x - f.sun[c] * near)) / t.h);
          if (along < 0.3 * t.h) continue;
          const off = to.map((x, c) => x - f.sun[c] * along);
          const v = dot(off, up);
          const inside = Math.hypot(Math.hypot(...off.map((x, c) => x - up[c] * v)) / wide, v / tall) / t.h;
          if (inside < heart) {
            heart = inside;
            height = t.h;
          }
        }
        for (const t of shrubs) {
          const all = t.foot.map((x, c) => x + up[c] * t.h * 0.5 - g[c]);
          const near = dot(all, f.sun);
          clear = Math.min(clear, Math.hypot(...all.map((x, c) => x - f.sun[c] * near)) / t.h / 1.4);
        }
        const i = Math.floor(((dot(g, f.x) - f.middle[0]) / f.half * 0.5 + 0.5) * n);
        const j = Math.floor(((dot(g, f.y) - f.middle[1]) / f.half * 0.5 + 0.5) * n);
        if (i < 0 || j < 0 || i >= n || j >= n) continue;
        const cover = px[(j * n + i) * 4];
        if (heart < 0.8) {
          out.dark++;
          // The sun shines between the twigs of a thin crown, but never far from a shadow.
          const gap = Math.ceil((0.07 * height * n) / (2 * f.half));
          let shade = cover;
          for (let v = Math.max(0, j - gap); v <= Math.min(n - 1, j + gap); v++) {
            for (let u = Math.max(0, i - gap); u <= Math.min(n - 1, i + gap); u++) shade = Math.max(shade, px[(v * n + u) * 4]);
          }
          if (shade < 0.5) out.missing++;
        } else if (clear > 0.95) {
          out.lit++;
          if (cover > 0.1) out.extra++;
        }
      }
      return out;
    });
    check(`the shadows of ${name} are where their crowns hide the sun`, r.missing < 0.06 * r.dark && r.extra < 0.01 * r.lit && r.dark > 200, `${r.dark} spots in shadow, ${r.missing} of them wrongly lit; ${r.lit} in sunlight, ${r.extra} of them wrongly dark`);
  }
}

if (mode === 'clouds') {
  // Each picture is taken three ways: with clouds as a volume, with the same clouds as a thin
  // sheet, and without. The high deck is left out, and shadows on the ground stay the same.
  type Way = 'volume' | 'sheet' | 'none';
  const compare = (ways: Way[], part: [number, number], frames = 40, solid = false) => page.evaluate(([ways, part, frames, solid]) => {
    const e = window.__earth!.engine;
    const clouds = e.world!.clouds;
    const gl = e.renderer.getContext() as WebGL2RenderingContext;
    const [W, H] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const from = Math.floor(H * part[0]);
    const rows = Math.floor(H * part[1]) - from;
    e.renderer.setAnimationLoop(null);
    const paused = e.clock.paused;
    e.clock.paused = true;
    const update = clouds.update.bind(clouds);
    const render = e.post.render.bind(e.post);
    let way: Way = 'volume';
    clouds.update = (km, visible, low, volume) => {
      update(km, visible, way === 'sheet' ? 1 : low, volume && way === 'volume');
      clouds.high.visible = clouds.over.visible = false;
      clouds.low.visible = way === 'sheet';
    };
    e.post.render = (renderer, source) => render(renderer, way === 'volume' ? source : e.post.target);
    const shot = () => {
      e.step(1e-4);
      const px = new Uint8Array(W * rows * 4);
      gl.readPixels(0, from, W, rows, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    for (let i = 0; i < frames; i++) e.step(1 / 60);
    const shots = ways.map((w) => {
      way = w;
      return shot();
    });
    // The alpha of the scene tells which share of a pixel is ground or plants.
    const scene = new Float32Array(W * rows * 4).fill(1);
    if (solid) {
      // Not through setRenderTarget, which binds the buffer with several samples per pixel.
      const { __webglFramebuffer } = e.renderer.properties.get(e.post.target) as { __webglFramebuffer: WebGLFramebuffer };
      const bound = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, __webglFramebuffer);
      gl.readPixels(0, from, W, rows, gl.RGBA, gl.FLOAT, scene);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bound);
    }
    clouds.update = update;
    e.post.render = render;
    e.clock.paused = paused;
    e.renderer.setAnimationLoop((t) => (e as unknown as { tick(t: number): void }).tick(t));
    // For every pair of ways, the share of pixels that differ; and how well the clouds of the
    // first two agree, as the share of cloudy pixels that are cloudy in both.
    const differ = (a: Uint8Array, b: Uint8Array, i: number) => Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60;
    const last = shots[shots.length - 1];
    const counts = shots.map(() => 0);
    let both = 0;
    let either = 0;
    let looked = 0;
    for (let i = 0; i < last.length; i += 4) {
      if (scene[i + 3] < 0.999) continue;
      looked++;
      const cloudy = shots.map((s) => differ(s, last, i));
      cloudy.forEach((c, k) => (counts[k] += +c));
      both += +(cloudy[0] && cloudy[1]);
      either += +(cloudy[0] || cloudy[1]);
    }
    return { cover: counts.map((n) => n / looked), agree: both / Math.max(1, either), looked: looked / (W * rows) };
  }, [ways, part, frames, solid] as const);
  const percent = (v: number) => `${(100 * v).toFixed(1)} %`;
  const see = (v: Omit<Parameters<typeof goTo>[1], 'seed'>) => goTo(page, { seed: 'meridian', ...v }, 60_000);
  const memory = () => page.evaluate(() => ({ ...window.__earth!.engine.renderer.info.memory }));

  await see({ lat: 3.607, lon: 148.711, range: 100_000, tilt: 0, heading: 0, local: 10 });
  const above = await compare(['volume', 'sheet', 'none'], [0, 1]);
  check('near clouds stand where the sheet for far ones has them', above.agree > 0.7 && above.cover[0] > 0.1 && above.cover[0] < 0.9, `${percent(above.cover[0])} and ${percent(above.cover[1])} of the picture, ${percent(above.agree)} the same`);

  await see({ lat: -42.625, lon: -47.875, range: 2500, tilt: 89, heading: 60, local: 10 });
  const sky = await compare(['volume', 'volume', 'none'], [0.56, 1]);
  check('clouds stand in the sky above a plain', sky.cover[0] > 0.05 && sky.cover[0] < 0.9, percent(sky.cover[0]));
  const ground = await compare(['volume', 'volume', 'none'], [0, 0.4]);
  check('and none in front of the ground below them', ground.cover[0] < 0.001, percent(ground.cover[0]));
  const still = await compare(['volume', 'volume', 'volume', 'volume', 'volume'], [0, 1], 120);
  check('they keep still when nothing moves', Math.max(...still.cover) < 0.002, `${percent(Math.max(...still.cover))} of the picture changes`);

  await see({ lat: -42.625, lon: -47.875, range: 60, tilt: 99, heading: 60, local: 10 });
  const trees = await compare(['volume', 'volume', 'none'], [0.2, 1], 40, true);
  check('nor in front of trees against the sky', trees.cover[0] < 0.0005 && trees.looked > 0.1, `${(100 * trees.cover[0]).toFixed(3)} % of trees and ground, which fill ${percent(trees.looked)}`);

  // Clouds in motion are put together from earlier frames. The picture on the way has to show what
  // it shows after a stop in the same place. That holds above the clouds: inside, they part.
  await see({ lat: 3.875, lon: 156.625, range: 18_000, tilt: 75, heading: 60, local: 10 });
  const trail = await page.evaluate(() => {
    const e = window.__earth!.engine;
    const gl = e.renderer.getContext();
    const [W, H] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    e.renderer.setAnimationLoop(null);
    const { paused } = e.clock;
    e.clock.paused = true;
    const shot = () => {
      e.step(1e-4);
      const px = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const s = e.nav!.state;
    for (let i = 0; i < 40; i++) {
      // 7.2 km per second, straight ahead.
      const step = (0.4 * s.range) / 60 / e.world!.radius;
      s.lat += step * Math.cos(s.heading);
      s.lon += (step * Math.sin(s.heading)) / Math.cos(s.lat);
      e.step(1 / 60);
    }
    const moving = shot();
    for (let i = 0; i < 90; i++) e.step(1 / 60);
    const still = shot();
    e.clock.paused = paused;
    e.renderer.setAnimationLoop((t) => (e as unknown as { tick(t: number): void }).tick(t));
    // Edges are a little softer in motion. Trails lie where no cloud is anywhere near.
    const around = [-10, -5, 0, 5, 10].flatMap((y) => [-10, -5, 0, 5, 10].map((x) => (y * W + x) * 4));
    let n = 0;
    for (let y = 10; y < H - 10; y++) {
      for (let x = 10; x < W - 10; x++) {
        const i = (y * W + x) * 4;
        if (moving[i] - still[i] > 12 && around.every((o) => moving[i] - still[i + o] > 12)) n++;
      }
    }
    return n / (W * H);
  });
  check('and leave no trails when the camera flies', trail < 0.001, `${(100 * trail).toFixed(3)} % of the picture shows cloud where there is none after a stop`);

  // A camera that comes to rest inside a cloud gets to see what it came for.
  await see({ lat: 6.627, lon: 131.975, range: 3500, tilt: 55, heading: 60, local: 10 });
  await page.evaluate(() => {
    const { volume } = window.__earth!.engine;
    (volume as unknown as { rest: number }).rest = 0;
    volume.reset();
  });
  /** Mean opacity of the clouds in the lower half of the picture, after this many frames. */
  const opacity = (frames: number) => page.evaluate((frames) => {
    const e = window.__earth!.engine;
    const gl = e.renderer.getContext();
    e.renderer.setAnimationLoop(null);
    for (let i = 0; i < frames; i++) e.step(1 / 60);
    const { smooth, now } = e.volume as unknown as { smooth: typeof e.volume.target[]; now: number };
    const [W, H] = [smooth[now].width, smooth[now].height >> 1];
    const px = new Float32Array(W * H * 4);
    e.renderer.setRenderTarget(smooth[now]);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px);
    e.renderer.setRenderTarget(null);
    e.renderer.setAnimationLoop((t) => (e as unknown as { tick(t: number): void }).tick(t));
    let sum = 0;
    for (let i = 3; i < px.length; i += 4) sum += px[i];
    return sum / (W * H);
  }, frames);
  const [closed, parted] = [await opacity(2), await opacity(240)];
  check('clouds part in front of a camera at rest', closed > 0.7 && parted < 0.6, `they hide ${percent(closed)} of the ground on arrival, ${percent(parted)} four seconds later`);

  const first = await memory();
  await page.evaluate(() => (window.__earth!.engine.cloudsVisible = false));
  await page.waitForTimeout(3000);
  const off = await compare(['volume', 'volume', 'none'], [0, 1]);
  check('switched off, there are none', off.cover[0] < 0.0005, percent(off.cover[0]));
  await page.evaluate(() => (window.__earth!.engine.cloudsVisible = true));
  for (const range of [400_000, 3000, 400_000, 3000]) await see({ lat: 5.44, lon: 75.234, range, tilt: 60, heading: 60, local: 10 });
  const last = await memory();
  check('memory does not grow from visit to visit', last.textures <= first.textures * 1.15 && last.geometries <= first.geometries * 1.15, `${first.textures} then ${last.textures} textures, ${first.geometries} then ${last.geometries} shapes`);

  // Where clouds meet a slope, their edge must not climb in steps as high as a block of rays. Ridges
  // in front of clouds are sharp by right: they make about 300 jumps, and such steps about 850.
  const slope = await openPage(browser, 'aurora');
  await slope.addStyleTag({ content: '#ui { opacity: 0 }' });
  await goTo(slope, { seed: 'aurora', lat: 7.604, lon: -6.898, range: 12_000, heading: -27, tilt: 65, local: 9 }, 30_000);
  await slope.waitForTimeout(3500);
  const picture = (await slope.screenshot({ clip: { x: 0, y: 160, width: 1280, height: 400 } })).toString('base64');
  const jumps = await slope.evaluate(async (picture) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${picture}`)).blob());
    const c = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    c.drawImage(image, 0, 0);
    const { data } = c.getImageData(0, 0, image.width, image.height);
    let n = 0;
    for (let o = image.width * 4 + 1; o < data.length; o += 4) if (Math.abs(data[o] - data[o - image.width * 4]) > 40) n++;
    return n;
  }, picture);
  check('clouds end softly at a slope, not in steps', jumps < 550, `${jumps} hard jumps`);

  // Down through a closed cover as fast as on a tour. What the smoothed picture remembers must not
  // fall behind the camera, or the ground shows through. Each look is compared with one at rest.
  await goTo(slope, { seed: 'aurora', lat: 3.34, lon: -100, range: 1.5e6, tilt: 20, local: 15.4 }, 60_000);
  const torn = await slope.evaluate(async () => {
    const e = window.__earth!.engine;
    const nav = e.nav!;
    const gl = e.renderer.getContext();
    const [W, H] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const shot = () => {
      const px = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const R = Math.PI / 180;
    const looks: number[] = [];
    e.renderer.setAnimationLoop(null);
    nav.flyTo({ lat: 3.34 * R, lon: -112.9 * R, range: 22_000, heading: -87 * R, tilt: 68 * R }, 0.62);
    for (let n = 1; nav.flight; n++) {
      e.step(1 / 30);
      if (n % 8 === 0 && nav.altitude < 130_000 && nav.altitude > 30_000) {
        const a = shot();
        for (let i = 0; i < 12; i++) e.step(0);
        const b = shot();
        let dark = 0;
        for (let i = 1; i < a.length; i += 16) if (b[i] > 100 && a[i] < b[i] * 0.6) dark++;
        looks.push(dark / (a.length / 16));
      }
      await new Promise((r) => setTimeout(r));
    }
    return looks;
  });
  await slope.close();
  check('a closed cover of clouds stays closed on a fast way down', torn.length > 4 && Math.max(...torn) < 0.02, torn.map(percent).join(', '));
}

if (mode === 'sky') {
  // Kinds of cloud by weather, high veils, and what mountains do to clouds. Each picture is taken twice:
  // as it is, and without one of them.
  type Part = 'low' | 'high' | 'shade';
  const without = (part: Part, rows: [number, number]) => page.evaluate(([part, rows]) => {
    const e = window.__earth!.engine;
    const { clouds, shadows } = e.world!;
    const gl = e.renderer.getContext();
    const [W, H] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const [from, to] = rows.map((r) => Math.floor(H * r));
    e.renderer.setAnimationLoop(null);
    const { paused } = e.clock;
    e.clock.paused = true;
    const shot = () => {
      // Clouds are smoothed over many frames.
      for (let i = 0; i < 50; i++) e.step(i < 49 ? 1 / 60 : 1e-4);
      const px = new Uint8Array(W * (to - from) * 4);
      gl.readPixels(0, from, W, to - from, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const whole = shot();
    const update = clouds.update.bind(clouds);
    const shade = shadows.update.bind(shadows);
    const render = e.post.render.bind(e.post);
    if (part === 'high') {
      clouds.update = (...a) => {
        update(...a);
        clouds.high.visible = clouds.over.visible = false;
      };
    } else if (part === 'low') e.post.render = (renderer) => render(renderer, e.post.target);
    else {
      shadows.update = (...a) => {
        shade(...a);
        for (const v of (e as unknown as { globals: Globals }).globals.uShadeZ.value) v.w += 1e6;
      };
    }
    const rest = shot();
    clouds.update = update;
    shadows.update = shade;
    e.post.render = render;
    e.clock.paused = paused;
    e.renderer.setAnimationLoop((t) => (e as unknown as { tick(t: number): void }).tick(t));
    let [brighter, darker, black] = [0, 0, 0];
    for (let i = 0; i < whole.length; i += 4) {
      const d = whole[i] + whole[i + 1] + whole[i + 2] - rest[i] - rest[i + 1] - rest[i + 2];
      brighter += +(d > 30);
      darker += +(d < -30);
      black += +(whole[i] + whole[i + 1] + whole[i + 2] === 0);
    }
    const n = whole.length / 4;
    return { brighter: brighter / n, darker: darker / n, black };
  }, [part, rows] as const);
  const percent = (v: number) => `${(100 * v).toFixed(1)} %`;
  const see = (v: Omit<Parameters<typeof goTo>[1], 'seed'>) => goTo(page, { seed: 'meridian', ...v }, 60_000);

  // The same look at the sky a little above the horizon, over warm and over cool sea.
  await see({ lat: -7.5, lon: -48.7, range: 40_000, tilt: 87, heading: 278, local: 9 });
  const towers = await without('low', [0.62, 0.74]);
  check('thunderheads tower over warm sea', towers.brighter > 0.08, percent(towers.brighter));
  await see({ lat: 22.5, lon: 24.6, range: 40_000, tilt: 87, heading: 20, local: 9 });
  const [layers, above] = [await without('low', [0.3, 0.58]), await without('low', [0.62, 0.74])];
  check('over cool sea clouds stay flat', layers.brighter > 0.01 && above.brighter < 0.005, `${percent(layers.brighter)} along the horizon, ${percent(above.brighter)} above it`);
  await see({ lat: 1.5, lon: 151.6, range: 60_000, tilt: 78, heading: 60, local: 9 });
  const { black } = await without('low', [0, 1]);
  check('no pixel under them goes missing', black === 0, `${black} black`);

  await see({ lat: -37.5, lon: -47.7, range: 20_000, tilt: 70, heading: 40, local: 1 });
  const night = await without('low', [0.5, 1]);
  check('by night clouds are paler than the desert below them', night.brighter > 0.03 && night.darker < 0.005, `${percent(night.brighter)} of the picture is brighter, ${percent(night.darker)} darker`);

  const veils: string[] = [];
  let least = 1;
  for (const km of [11.6, 14, 20, 40]) {
    await see({ lat: 43.56, lon: 2.84, range: (km * 1000) / Math.cos((40 * Math.PI) / 180), tilt: 40, heading: 90, local: 10 });
    const v = await without('high', [0, 1]);
    least = Math.min(least, v.brighter);
    veils.push(`${percent(v.brighter)} from ${km} km`);
  }
  check('high veils show from every height above them, over water too', least > 0.5, veils.join(', '));
  await see({ lat: 43.55, lon: 2.6, range: 9000, tilt: 97, heading: 60, local: 10 });
  const veil = await without('high', [0.6, 1]);
  check('and from below', veil.brighter > 0.15, percent(veil.brighter));

  await see({ lat: 41, lon: -54.79, range: 35_000, tilt: 62, heading: 0, local: 6.8 });
  const shaded = await without('shade', [0, 1]);
  check('clouds behind a mountain lie in its shadow at sunrise', shaded.darker > 0.002 && shaded.brighter < 0.0005, `${percent(shaded.darker)} of the picture is darker, ${percent(shaded.brighter)} brighter`);
  await see({ lat: 41, lon: -54.79, range: 35_000, tilt: 62, heading: 0, local: 12 });
  const noon = await without('shade', [0, 1]);
  check('and in none at noon', noon.darker < 0.0005, percent(noon.darker));
}

if (mode === 'plants') {
  const views = {
    meadow: { lat: -32.9921, lon: 71.18611, range: 22, tilt: 86, heading: 20, local: 9 },
    desert: { lat: -33.09206, lon: -26.92676, range: 22, tilt: 86, heading: 20, local: 9 },
    forest: { lat: 36.16366, lon: -107.74869, range: 22, tilt: 86, heading: 20, local: 10 },
    shore: { lat: -39.95807, lon: 79.43669, range: 26, tilt: 84, heading: 20, local: 9.5 },
    taiga: { lat: 47.15628, lon: -110.90033, range: 16, tilt: 82, heading: 30, local: 11 },
  };
  const see = (v: keyof typeof views, more = {}) => goTo(page, { seed: 'meridian', ...views[v], ...more }, 60_000);
  const count = () => page.evaluate(() => {
    const e = window.__earth!.engine;
    const w = e.world!;
    return { ...w.cover.stats, shrubs: w.undergrowth.stats.portraits + w.undergrowth.stats.models, near: w.undergrowth.stats.models, geometries: e.renderer.info.memory.geometries, textures: e.renderer.info.memory.textures };
  });
  /** How many plants of a kind close by are drawn in full. */
  const close = (kind: number) => page.evaluate(([kind, shapes]) => {
    const { near } = window.__earth!.engine.world!.undergrowth as unknown as { near: { mesh: { geometry: { instanceCount: number } } }[] };
    return near.slice(kind * shapes, (kind + 1) * shapes).reduce((n, s) => n + s.mesh.geometry.instanceCount, 0);
  }, [kind, SHAPES] as const);
  /** Share of the picture's pixels that change while `seconds` pass. */
  const moved = (seconds: number, part: 'grass' | 'everything' | 'nothing') => page.evaluate(([seconds, part]) => {
    const e = window.__earth!.engine;
    const w = e.world!;
    const gl = e.renderer.getContext();
    const [W, H] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    e.renderer.setAnimationLoop(null);
    w.cover.enabled = part !== 'nothing';
    const update = w.undergrowth.update.bind(w.undergrowth);
    const hide = () => [w.undergrowth.group, w.forest.group].forEach((g) => (g.visible = part === 'everything'));
    w.undergrowth.update = (...a) => { update(...a); hide(); };
    const shot = (dt: number) => {
      e.step(dt);
      const px = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    for (let i = 0; i < 4; i++) shot(0.05);
    const a = shot(0.001);
    const b = shot(seconds);
    let n = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) n++;
    w.undergrowth.update = update;
    w.cover.enabled = w.undergrowth.group.visible = w.forest.group.visible = true;
    e.renderer.setAnimationLoop((t) => (e as unknown as { tick(t: number): void }).tick(t));
    return n / (W * H);
  }, [seconds, part] as const);
  const percent = (v: number) => `${(100 * v).toFixed(1)} %`;
  await page.evaluate(() => (window.__earth!.engine.cloudsVisible = false));

  await see('meadow');
  const meadow = await count();
  check('a meadow is full of grass', meadow.blades > 20_000 && meadow.shrubs > 50, `${meadow.blades} blades, ${meadow.shrubs} shrubs, ${meadow.near} of them close`);
  const [still, grass, all] = [await moved(0.5, 'nothing'), await moved(0.5, 'grass'), await moved(0.5, 'everything')];
  check('the wind moves the grass and nothing else moves', still < 0.002 && grass > 0.02, `${percent(grass)} of the picture changes in half a second, ${percent(still)} without grass`);
  check('and the shrubs', all > 0.02, percent(all));

  await see('desert');
  const desert = await count();
  check('a desert has stones and no grass', desert.stones > 1000 && desert.blades < 0.02 * meadow.blades, `${desert.stones} stones, ${desert.blades} blades`);
  check('flowers grow in the meadow, none in the desert', meadow.flowers > 300 && desert.flowers === 0, `${meadow.flowers} and ${desert.flowers}`);
  const strays = [await close(COVER.reed), await close(COVER.log)];

  await see('forest');
  const forest = await count();
  check('a forest has an undergrowth', forest.shrubs > 500, `${forest.shrubs} plants`);

  await see('shore');
  const reeds = await close(COVER.reed);
  check('reeds stand along a lake, none in the desert', reeds > 50 && strays[0] === 0, `${reeds} close by, ${strays[0]} in the desert`);
  await see('taiga');
  const trunks = await close(COVER.log);
  check('fallen trunks lie in a forest, none in the desert', trunks > 5 && strays[1] === 0, `${trunks} close by, ${strays[1]} in the desert`);

  await see('meadow', { range: 3000, tilt: 40 });
  const high = await count();
  check('none of it is drawn from far above', high.meshes === 0 && high.shrubs === 0, `${high.meshes} meshes, ${high.shrubs} shrubs`);

  // Back and forth between places, memory must not pile up.
  const sizes: { geometries: number; textures: number }[] = [];
  for (let k = 0; k < 3; k++) {
    for (const v of ['meadow', 'desert', 'forest'] as const) await see(v);
    sizes.push(await count());
  }
  const [, first, last] = sizes;
  check('memory does not grow from visit to visit', last.geometries <= first.geometries * 1.1 && last.textures <= first.textures * 1.1, `${first.geometries} then ${last.geometries} shapes, ${first.textures} then ${last.textures} textures`);
}

if (mode === 'touch') {
  // Real touch events on a phone-sized, high-density page with the settings a phone gets.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  phone.on('pageerror', (e) => errors.push(e.message));
  await phone.goto(`${page.url().split('#')[0]}#seed=meridian`);
  await phone.waitForFunction(() => window.__earth?.engine.world?.terrain.ready, null, { timeout: 60_000 });
  await phone.waitForTimeout(1500);
  const cdp = await phone.context().newCDPSession(phone);
  type Finger = [number, number];
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', fingers: Finger[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: fingers.map(([x, y], id) => ({ x, y, id })) });
  const gesture = async (path: (t: number) => Finger[], steps = 14) => {
    await send('touchStart', path(0));
    for (let i = 1; i <= steps; i++) {
      await send('touchMove', path(i / steps));
      await phone.waitForTimeout(16);
    }
    await send('touchEnd', []);
  };
  const look = () => phone.evaluate(() => ({ ...window.__earth!.engine.nav!.state, flying: !!window.__earth!.engine.nav!.flight }));
  const rest = async () => {
    await phone.waitForFunction(() => !window.__earth!.engine.nav!.flight, null, { timeout: 30_000 });
    await phone.waitForTimeout(1200);
  };
  check('a phone starts on Low quality', await phone.evaluate(() => (document.getElementById('i-quality') as HTMLSelectElement | null)?.value) === 'low');
  let a = await look();
  await gesture((t) => [[200 - 90 * t, 420 + 20 * t]]);
  let b = await look();
  check('one finger turns the globe', Math.abs(b.lon - a.lon) > 0.05);
  await rest();
  a = await look();
  await gesture((t) => [[195 - 30 - 60 * t, 420], [195 + 30 + 60 * t, 420]]);
  await rest();
  b = await look();
  check('spreading two fingers zooms in', b.range < a.range * 0.6, `×${(b.range / a.range).toFixed(2)}`);
  await phone.tap('#b-random');
  await rest();
  a = await look();
  await gesture((t) => [[195 - 80 * Math.cos(t), 420 - 80 * Math.sin(t)], [195 + 80 * Math.cos(t), 420 + 80 * Math.sin(t)]]);
  await rest();
  b = await look();
  check('twisting two fingers turns the view', Math.abs(b.heading - a.heading) > 0.5, `${((b.heading - a.heading) * 57.3).toFixed(0)}°`);
  await gesture((t) => [[150, 460 - 120 * t], [240, 460 - 120 * t]]);
  await rest();
  a = await look();
  check('sliding two fingers tilts the view', Math.abs(a.tilt - b.tilt) > 0.1, `${((a.tilt - b.tilt) * 57.3).toFixed(0)}°`);
  for (let i = 0; i < 2; i++) {
    await send('touchStart', [[195, 520]]);
    await send('touchEnd', []);
    await phone.waitForTimeout(90);
  }
  await rest();
  b = await look();
  check('a double tap flies closer', b.range < a.range * 0.8, `×${(b.range / a.range).toFixed(2)}`);
  check('the page itself never scrolls or zooms', await phone.evaluate(() => scrollX === 0 && scrollY === 0 && (visualViewport?.scale ?? 1) === 1));
  if (process.argv[3]) await phone.screenshot({ path: process.argv[3] });
  const over = await greeting(phone);
  check('the greeting for fingers leaves buttons and readout free in every window', over.length === 0, over.join('; '));
  await phone.close();
}

if (mode === 'weather') {
  // The clock stands still, so that each picture shows the hour it is meant to.
  await page.evaluate(() => (window.__earth!.engine.clock.paused = true));
  const see = (lat: number, lon: number, range: number, tilt: number, heading: number, local: number) => goTo(page, { seed: 'meridian', lat, lon, range, tilt, heading, local }, 60_000);
  /** What the engine knows about the weather here, and how a picture changes without some part of it:
   *  the share of pixels that differ. A few always do, as clouds and leaves move. */
  const without = (part: 'drops' | 'fog' | 'haze', rows: readonly [number, number] = [0, 1]) => page.evaluate(([part, rows]) => {
    const e = window.__earth!.engine;
    const { globals: g } = e as unknown as { globals: Record<'uFog' | 'uHaze', { value: any }> };
    const weather = e.world!.weather;
    const gl = e.renderer.getContext();
    const [W, H] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const from = Math.floor(H * rows[0]);
    const count = Math.floor(H * rows[1]) - from;
    e.renderer.setAnimationLoop(null);
    const shot = (frames: number) => {
      for (let i = 0; i < frames; i++) e.step(1 / 60);
      e.step(1e-5);
      const px = new Uint8Array(W * count * 4);
      gl.readPixels(0, from, W, count, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const drops = (e as unknown as { drops: { mesh: { visible: boolean } } }).drops.mesh;
    const whole = shot(150);
    const now = { name: weather.name, falling: weather.falling, snow: weather.snow, fog: g.uFog.value.x, haze: g.uHaze.value };
    const update = weather.update.bind(weather);
    if (part === 'drops') drops.visible = false;
    else weather.update = (...a) => {
      update(...a);
      if (part === 'fog') g.uFog.value.set(0, 0, 0, 0);
      if (part === 'haze') g.uHaze.value = 1;
    };
    const less = shot(part === 'drops' ? 0 : 150);
    drops.visible = true;
    weather.update = update;
    e.renderer.setAnimationLoop((t) => (e as unknown as { tick(t: number): void }).tick(t));
    let differ = 0;
    for (let i = 0; i < whole.length; i += 4) {
      const d = whole[i] + whole[i + 1] + whole[i + 2] - less[i] - less[i + 1] - less[i + 2];
      differ += +(Math.abs(d) > 9);
    }
    return { ...now, differ: differ / (W * count) };
  }, [part, rows] as const);
  const percent = (v: number) => `${(100 * v).toFixed(1)} %`;

  await see(-37.9, -98.6, 14_000, 75, 110, 8.2);
  const dawn = await without('fog');
  check('fog fills a valley in the morning', dawn.fog > 5 && dawn.differ > 0.1, `${percent(dawn.differ)} of the picture`);
  await see(-37.9, -98.6, 14_000, 75, 110, 13);
  const noon = await without('fog');
  check('and has lifted by noon', noon.fog === 0 && noon.differ < 0.02, percent(noon.differ));

  await see(1.4, 78, 12_000, 78, 60, 12);
  const jungle = await without('haze', [0.3, 0.75]);
  await see(19.5, 57.2, 12_000, 78, 60, 12);
  const desert = await without('haze', [0.3, 0.75]);
  check('air is milky over rainforest and clear over desert', jungle.haze > 15 && desert.haze < 4 && jungle.differ > 5 * desert.differ, `${jungle.haze.toFixed(1)} and ${desert.haze.toFixed(1)} times the clearest, ${percent(jungle.differ)} and ${percent(desert.differ)} of the picture`);

  await see(3.732, 151.499, 1200, 80, 60, 11);
  const rain = await without('drops');
  check('rain falls from thick cloud', /rain/.test(rain.name) && rain.snow < 0.1 && rain.differ > 0.002, `${rain.name}, ${percent(rain.differ)} of the picture`);
  const label = await page.evaluate(() => document.body.innerText);
  check('and the readout says so', /rain\b(?!forest)/i.test(label));
  await see(59.014, -107.021, 20, 84, 120, 12);
  const snow = await without('drops');
  check('where it is cold, snow does', /snow/.test(snow.name) && snow.snow > 0.9 && snow.differ > 0.002, `${snow.name}, ${percent(snow.differ)} of the picture`);
  await see(19.5, 57.2, 60, 82, 60, 12);
  const dry = await without('drops');
  check('and none under a clear sky', dry.name === '' && dry.differ < 0.0005, `${(100 * dry.differ).toFixed(3)} %`);

  await see(59.014, -107.021, 20, 84, 120, 12);
  await page.evaluate(() => (window.__earth!.engine.cloudsVisible = false));
  await page.waitForTimeout(3000);
  const off = await without('drops');
  check('without clouds there is no weather', off.name === '' && off.fog === 0 && off.differ < 0.0005, `${off.name || 'none'}, ${(100 * off.differ).toFixed(3)} %`);
}
if (mode === 'water') {
  await page.evaluate(() => (window.__earth!.engine.clock.paused = true));
  const see = (lat: number, lon: number, range: number, tilt: number, heading: number, local: number) => goTo(page, { seed: 'meridian', lat, lon, range, tilt, heading, local }, 60_000);
  /** Share of the picture that changes when shores or reflections are left out, when every tile is drawn
   *  with the full shader, or as time goes by. */
  const change = (what: 'shore' | 'mirror' | 'full' | number, rows: readonly [number, number] = [0, 1]) => page.evaluate(([what, rows]) => {
    const e = window.__earth!.engine as any;
    const g = e.globals;
    const { sea, terrain } = e.world;
    const gl = e.renderer.getContext() as WebGL2RenderingContext;
    const [W, H] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const from = Math.floor(H * rows[0]);
    const count = Math.floor(H * rows[1]) - from;
    e.renderer.setAnimationLoop(null);
    const time = g.uTime.value;
    const shot = (later = 0) => {
      // The last picture is mirrored in this one, so one frame is not enough.
      for (let i = 0; i < 3; i++) {
        g.uTime.value = time + later;
        e.step(1e-5);
      }
      const px = new Uint8Array(W * count * 4);
      gl.readPixels(0, from, W, count, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const whole = shot();
    const update = sea.update.bind(sea);
    const { steps } = e.mirror;
    if (what === 'mirror') e.mirror.steps = 0;
    if (what === 'shore') sea.update = (...a: unknown[]) => { update(...a); g.uShoreOn.value.set(0, 0); };
    const { far, dry, wet } = terrain.materials;
    const kinds = new Set(terrain.group.children.filter((m: any) => m.visible).map((m: any) => (m.material === far ? 'far' : m.material === dry ? 'dry' : 'wet')));
    if (what === 'full') terrain.materials.far = terrain.materials.dry = wet;
    const other = shot(typeof what === 'number' ? what : 0);
    Object.assign(terrain.materials, { far, dry });
    e.mirror.steps = steps;
    sea.update = update;
    e.renderer.setAnimationLoop((t: number) => e.tick(t));
    let differ = 0;
    let white = 0;
    for (let i = 0; i < whole.length; i += 4) {
      const [r, g, b] = [whole[i], whole[i + 1], whole[i + 2]];
      const d = r + g + b - other[i] - other[i + 1] - other[i + 2];
      differ += +(Math.abs(d) > 24);
      // Foam is white itself, unlike water that merely reflects something brighter.
      white += +(d > 60 && Math.min(r, g, b) > 150);
    }
    return { differ: differ / (W * count), white: white / (W * count), kinds: [...kinds].sort().join(' and ') };
  }, [what, rows] as const);
  const percent = (v: number) => `${(100 * v).toFixed(1)} %`;

  await see(1.635, 175.1384, 220, 60, 97, 10);
  const surf = await change('shore');
  check('waves break along an open beach', surf.white > 0.003, `white water on ${percent(surf.white)} of the picture`);
  const later = await change(3);
  check('and run on', later.differ > 0.01, percent(later.differ));
  await see(-38.26, -98.6384, 40, 88, 200, 13);
  const calm = await change('shore', [0, 0.45]);
  check('but not on a sheltered river', calm.white < 0.001, percent(calm.white));
  const forest = await change('mirror', [0, 0.45]);
  check('which mirrors the forest beside it', forest.differ > 0.4, percent(forest.differ));
  const above = await change('mirror', [0.55, 1]);
  check('and leaves the forest itself alone', above.differ < 0.01, percent(above.differ));
  await see(6.627, 131.975, 60_000, 0, 0, 10);
  // Clouds go on building up from frame to frame, which changes a few pixels by itself, and ever fewer.
  const before = await change(0);
  const high = await change('mirror');
  const still = Math.max(before.differ, (await change(0)).differ);
  check('nothing is mirrored from high up', high.differ < 0.001 + 2 * still && still < 0.01, `${(100 * high.differ).toFixed(2)} %, and ${(100 * still).toFixed(2)} % by itself`);

  // Tiles leave out what they do not need. Nobody may see which.
  for (const [name, lat, lon, range, tilt, local] of [['a beach', 1.635, 175.1384, 220, 60, 10], ['a river', 1.4, 78, 4000, 72, 10], ['a coast from 70 km', -2.5527, 59.1779, 70_000, 40, 10], ['the planet', 0, 150, 1.75e7, 0, 10]] as const) {
    await see(lat, lon, range, tilt, 0, local);
    const same = await change('full');
    check(`${name} looks the same with the full shader everywhere`, same.differ < 0.0005 && same.kinds !== 'wet', `${same.kinds} tiles, ${(100 * same.differ).toFixed(3)} %`);
  }
}
if (mode === 'soak') {
  // Discovery on fast-forward: simulated time runs ahead of the clock on the wall.
  const speed = 6;
  await page.evaluate(() => (window.__earth!.engine.clock.paused = false));
  await page.keyboard.press('KeyV');
  await page.evaluate((speed) => {
    const e = window.__earth!.engine;
    const step = e.step.bind(e);
    e.step = (dt: number) => {
      const update = e.nav!.update.bind(e.nav!);
      const frame = e.onFrame;
      // Extra navigation steps between drawn frames; drawing happens once.
      for (let i = 1; i < speed; i++) {
        frame(dt);
        update(dt);
      }
      step(dt);
    };
  }, speed);
  const log: Awaited<ReturnType<typeof state>>[] = [];
  const t0 = Date.now();
  let flights = 0;
  let flying = false;
  let worst = Infinity;
  while (Date.now() - t0 < seconds * 1000) {
    await page.waitForTimeout(250);
    const s = await state();
    if (s.flying && !flying) flights++;
    flying = s.flying;
    worst = Math.min(worst, s.clearance);
    log.push(s);
  }
  const mb = (n: number) => (n / 1e6).toFixed(0);
  const early = quantile(log.slice(Math.floor(log.length * 0.3), Math.floor(log.length * 0.6)).map((s) => s.heap), 0.1);
  const late = quantile(log.slice(Math.floor(log.length * 0.7)).map((s) => s.heap), 0.1);
  check('discovery keeps visiting places', flights >= 4, `${flights} flights in ${seconds * speed} simulated seconds`);
  check('the camera never enters terrain', worst > 1.4, `lowest ${worst.toFixed(1)} m`);
  check('terrain is always on screen', log.every((s) => s.drawn > 0));
// The cache may overshoot while a view needs more tiles than usual, but never keeps growing.
  const limit = await page.evaluate(() => (window.__earth!.engine.world!.terrain as unknown as { settings: { cacheSize: number } }).settings.cacheSize);
  const most = Math.max(...log.map((s) => s.slots));
  check('tile memory stays within the cache limit', most <= limit * 1.15, `at most ${most} slots for a limit of ${limit}`);
  check('every texture belongs to a slot or a fixed set', log.every((s) => s.gpuTextures <= s.slots * 2 + 40), `${log[log.length - 1].gpuTextures} textures for ${log[log.length - 1].slots} slots`);
  check('script memory stays level', late < early * 1.35, `${mb(early)} MB then ${mb(late)} MB`);
  console.log(`      ${log[log.length - 1].generated} tiles generated, ${log[log.length - 1].resident} kept`);
}

check('no errors were logged', errors.length === 0, errors[0]?.slice(0, 200));
await browser.close();
process.exit(failures ? 1 : 0);
