import '@fontsource-variable/instrument-sans';
import './ui/style.css';
import { Engine } from './app/engine';
import { suggestQuality, type QualityLevel } from './app/quality';
import { recall, remember } from './app/storage';
import type { World } from './app/world';
import { decodeView, encodeView, encodeWorld } from './app/urlState';
import { dirToLatLon } from './core/geo';
import { dot, scale, length } from './core/math';
import { latLonToDir } from './core/geo';
import { ORBIT_RANGE, type CameraState } from './nav/cameraModel';
import { Discovery, frameDestination } from './nav/discovery';
import { InputController } from './nav/input';
import type { PointOfInterest } from './world/atlas/format';
import { DEFAULT_SEED } from './world/config';
import { Interface } from './ui/interface';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const root = document.getElementById('ui') as HTMLElement;

const saved = recall('quality') as QualityLevel | null;
const quality: QualityLevel = saved && ['low', 'medium', 'high', 'ultra'].includes(saved) ? saved : suggestQuality();

let engine: Engine;
let discovery: Discovery | null = null;
let seed = DEFAULT_SEED;
let daylight = true;
let resumeRate = 30;
let lastVisit: PointOfInterest | null = null;

const ui = new Interface(root, {
  zoom: (d) => engine.nav?.zoomBy(d > 0 ? 0.5 : 2),
  north: () => engine.nav?.faceNorth(),
  random: goSomewhere,
  orbit: returnToOrbit,
  discovery: toggleDiscovery,
  share,
  fullscreen: () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen();
  },
  newWorld: (s) => {
    ui.toggleSettings(false);
    // Until the new world has a view of its own, its name is all that a link to it needs.
    history.replaceState(null, '', encodeWorld(s));
    void openWorld(s, null, null);
  },
  localTime: (h) => engine.clock.setLocal(engine.nav?.state.lon ?? 0, h),
  timeRate: setRate,
  clouds: (on) => (engine.cloudsVisible = on),
  daylight: (on) => (daylight = on),
  quality: (q) => {
    remember('quality', q);
    const touring = discovery?.active;
    engine.setQuality(q);
    connectWorld();
    if (touring) toggleDiscovery();
  },
  welcomed: () => remember('welcomed', 'yes'),
  adaptive: (on) => {
    engine.governor.enabled = on;
    if (!on) {
      engine.governor.renderScale = engine.governor.detailScale = 1;
      engine.resize();
    }
  },
});

function setRate(rate: number): void {
  engine.clock.paused = rate === 0;
  if (rate > 0) engine.clock.rate = resumeRate = rate;
}

function stopDiscovery(): void {
  if (!discovery?.active) return;
  discovery.stop();
  ui.setDiscovery(false);
}

function toggleDiscovery(): void {
  if (!discovery) return;
  if (discovery.active) stopDiscovery();
  else {
    discovery.start();
    ui.setDiscovery(true);
  }
}

/** Shifts the time of day so the destination is lit, usually by a low, raking sun. */
function lightDestination(to: CameraState, seconds: number): void {
  if (!daylight || engine.clock.paused) return;
  const now = engine.clock.localHours(to.lon);
  if (now > 7.8 && now < 16.4) return;
  engine.clock.slewTo(to.lon, Math.random() < 0.5 ? 8.2 + Math.random() * 1.6 : 14.4 + Math.random() * 1.8, seconds);
}

function goSomewhere(): void {
  const nav = engine.nav;
  const pois = engine.world?.atlas.pois;
  if (!nav || !pois?.length) return;
  stopDiscovery();
  let choice = pois[0];
  for (let i = 0; i < 12; i++) {
    choice = pois[Math.floor(Math.random() * pois.length)];
    if (choice.kind !== lastVisit?.kind) break;
  }
  lastVisit = choice;
  const to = frameDestination(choice, Math.random);
  const flight = nav.flyTo(to, 0.9);
  lightDestination(to, flight.duration * 0.7);
}

function returnToOrbit(): void {
  const nav = engine.nav;
  if (!nav) return;
  stopDiscovery();
  nav.flyTo({ lat: nav.state.lat * 0.6, lon: nav.state.lon, heading: 0, tilt: 0, range: ORBIT_RANGE });
}

async function share(): Promise<void> {
  writeUrl();
  try {
    await navigator.clipboard.writeText(location.href);
    ui.toast('Link copied');
  } catch {
    ui.toast('Copy the link from the address bar');
  }
}

function writeUrl(): void {
  const nav = engine.nav;
  if (nav && !opening) history.replaceState(null, '', encodeView(seed, nav.state, engine.clock.hours));
}

function connectWorld(): void {
  const world = engine.world;
  if (!world) return;
  input.nav = world.nav;
  world.nav.onIntervene = stopDiscovery;
  world.pool.onFail = () => ui.fail('The surface could not be loaded', 'Check the connection, then reload the page.');
  discovery = new Discovery(world.nav, world.atlas.pois, Math.random, (to) => lightDestination(to, 9));
  ui.setDiscovery(false);
}

/** A first view that shows land rather than whichever ocean faces longitude zero. */
function openingView(pois: PointOfInterest[]): CameraState {
  let best = { score: -1, lat: 0, lon: 0 };
  for (let i = 0; i < 48; i++) {
    const lon = (i / 48) * 2 * Math.PI - Math.PI;
    for (const lat of [-0.2, 0.05, 0.3]) {
      const c = latLonToDir(lat, lon);
      let score = 0;
      for (const p of pois) score += Math.max(0, dot(c, p.dir) - 0.35);
      if (score > best.score) best = { score, lat, lon };
    }
  }
  return { lat: best.lat, lon: best.lon, heading: 0, tilt: 0, range: ORBIT_RANGE };
}

async function openWorld(nextSeed: string, camera: CameraState | null, hours: number | null): Promise<void> {
  stopDiscovery();
  opening = true;
  seed = nextSeed;
  canvas.classList.remove('shown');
  ui.setSeed(seed);
  ui.loading(seed, 'Starting', 0.01);
  try {
    const start: CameraState = camera ?? { lat: 0.1, lon: 0, heading: 0, tilt: 0, range: ORBIT_RANGE };
    const world = await engine.load(seed, start, (f, stage) => ui.loading(seed, stage, f * 0.9));
    if (!world) return;
    if (!camera) Object.assign(world.nav.state, openingView(world.atlas.pois));
    // Morning light from one side reveals relief and leaves the terminator in view.
    if (hours !== null) engine.clock.hours = hours;
    else engine.clock.setLocal(world.nav.state.lon, 9.6);
    connectWorld();
    awaitView();
  } catch (err) {
    ui.fail('This world could not be created', err instanceof Error ? err.message : String(err));
  }
}

/** Keeps the planet hidden until it is worth looking at. */
function awaitView(): void {
  ui.loading(seed, 'Drawing the surface', 0.95);
  awaitingFirstView = true;
  firstViewWait = 0;
}

/** How long the graphics chip may stay away before the page asks for help. */
const PATIENCE_MS = 10_000;
let patience = 0;
let touring = false;

function pictureLost(): void {
  touring = !!discovery?.active;
  stopDiscovery();
  input.nav = discovery = null;
  canvas.classList.remove('shown');
  // While a world is being made, its progress is the better message.
  if (!opening) ui.loading(seed, 'Waiting for the graphics chip', 0.95);
  patience = window.setTimeout(() => ui.fail('The planet cannot be drawn', 'The browser has stopped this page from using the graphics chip. Reload the page to come back to this view.'), PATIENCE_MS);
}

function pictureRestored(): void {
  clearTimeout(patience);
  if (!engine.world) return;
  connectWorld();
  if (touring) toggleDiscovery();
  awaitView();
}

/** From the wish for a new world until it is on the screen. */
let opening = false;
let awaitingFirstView = false;
let firstViewWait = 0;
let uiClock = 0;
let probeClock = 0;
/** The world that still owes an answer. One that was replaced never gives it. */
let probing: World | null = null;
let statsClock = 0;
let biome = '';
let elevation: number | null = null;

function frame(dt: number): void {
  const world = engine.world;
  if (!world) return;
  const nav = world.nav;
  // Wait briefly for detail, then show what there is and let it sharpen in view.
  if (awaitingFirstView && world.terrain.ready) firstViewWait += dt;
  if (awaitingFirstView && world.terrain.ready && (world.terrain.stats.pending < 6 || firstViewWait > 1.5)) {
    awaitingFirstView = opening = false;
    nav.snap();
    canvas.classList.add('shown');
    ui.loaded();
    if (!recall('welcomed')) ui.welcome();
  }
  discovery?.update(dt);

  uiClock += dt;
  probeClock += dt;
  statsClock += dt;
  if (uiClock > 0.08) {
    uiClock = 0;
    ui.update({
      altitude: nav.altitude > 40_000 ? nav.altitude : nav.clearance,
      lat: nav.state.lat, lon: nav.state.lon, biome: [biome, world.weather.name].filter(Boolean).join(', '), elevation,
      heading: nav.state.heading, localHours: engine.clock.localHours(nav.state.lon),
    });
  }
  if (probeClock > 0.3 && probing !== world) {
    probeClock = 0;
    probing = world;
    const spacing = Math.min(20_000, Math.max(2, nav.state.range / 800));
    void world.pool.probe(latLonToDir(nav.state.lat, nav.state.lon), spacing).then((r) => {
      probing = null;
      biome = r.biome;
      elevation = r.wet && r.waterLevel <= 0.01 ? null : r.elevation;
    });
  }
  if (statsClock > 0.5 && ui.settingsOpen) {
    statsClock = 0;
    const s = world.terrain.stats;
    const g = engine.governor;
    ui.setStats(`${Math.round(1000 / g.frameMs)} fps at ${Math.round(engine.pixelRatio * 100)}% scale. ${s.drawn} tiles drawn, ${s.resident} in memory, ${s.pending} loading with ${world.pool.size} worker${world.pool.size === 1 ? '' : 's'}.`);
  }
}

setInterval(() => {
  // Keep the address current, but never while a flight would make it a blur.
  if (engine?.nav && !engine.nav.flight && !document.hidden) writeUrl();
}, 1500);

let input: InputController;
try {
  engine = new Engine(canvas, quality);
  ui.setQuality(quality);
  input = new InputController(canvas, {
    toggleUi: () => ui.toggleVisible(),
    random: goSomewhere,
    orbit: returnToOrbit,
    discovery: toggleDiscovery,
    pauseTime: () => {
      const paused = !engine.clock.paused;
      setRate(paused ? 0 : resumeRate);
      ui.setRate(paused ? 0 : resumeRate);
      ui.toast(paused ? 'Time paused' : 'Time running');
    },
    flyToScreen: (x, y) => {
      const nav = engine.nav;
      const p = nav?.pick(x, y);
      if (!nav || !p) return;
      const { lat, lon } = dirToLatLon(scale(p, 1 / length(p)));
      const range = Math.max(40, nav.state.range * 0.3);
      nav.flyTo({ lat, lon, heading: nav.state.heading, tilt: Math.max(nav.state.tilt, range < 6e4 ? 0.9 : 0), range }, 1.25);
    },
  });
  engine.onFrame = frame;
  engine.onLost = pictureLost;
  engine.onRestored = pictureRestored;
  engine.start();
  const shared = decodeView(location.hash);
  void openWorld(shared?.seed ?? DEFAULT_SEED, shared?.camera ?? null, shared?.hours ?? null);
  window.addEventListener('hashchange', () => {
    const v = decodeView(location.hash);
    if (v) void openWorld(v.seed, v.camera, v.hours);
  });
} catch (err) {
  ui.fail('This browser cannot show the planet', err instanceof Error ? err.message : String(err));
}

// A narrow handle for the automated browser checks in scripts/.
declare global {
  interface Window {
    __earth?: { engine: Engine; ui: Interface };
  }
}
if (new URLSearchParams(location.search).has('inspect')) window.__earth = { engine: engine!, ui };
