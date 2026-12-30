/** The overlay: readouts, controls and settings. Emits intents, holds no world state. */
import { ICONS } from './icons';
import { QUALITY, type QualityLevel } from '../app/quality';
import { clipName, LONGEST_NAME } from '../app/urlState';

export interface UiHandlers {
  zoom(direction: 1 | -1): void;
  north(): void;
  random(): void;
  orbit(): void;
  discovery(): void;
  share(): void;
  fullscreen(): void;
  newWorld(seed: string): void;
  localTime(hours: number): void;
  timeRate(rate: number): void;
  clouds(on: boolean): void;
  daylight(on: boolean): void;
  quality(level: QualityLevel): void;
  adaptive(on: boolean): void;
  /** The visitor has seen how to move about. */
  welcomed(): void;
}

export interface Readout {
  altitude: number;
  lat: number;
  lon: number;
  biome: string;
  elevation: number | null;
  heading: number;
  localHours: number;
}

/** The gestures that matter first, for a mouse and for fingers. */
const GESTURES = matchMedia('(pointer: coarse)').matches
  ? [['Drag', 'Move'], ['Pinch', 'Zoom'], ['Twist two fingers', 'Turn'], ['Slide two fingers', 'Tilt'], ['Double-tap', 'Fly there']]
  : [['Drag', 'Move'], ['Scroll', 'Zoom to cursor'], ['Right-drag or Shift-drag', 'Turn and tilt'], ['Double-click', 'Fly there']];
const KEYS = [['W A S D', 'Move'], ['Q E, R F', 'Turn, tilt'], ['P', 'Pause time'], ['H', 'Hide interface']];
const list = (rows: string[][]) => `<dl class="keys">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;

const DEG = 180 / Math.PI;
const int = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function formatDistance(m: number): string {
  if (m < 100) return `${m.toFixed(1)} m`;
  if (m < 2000) return `${int.format(m)} m`;
  if (m < 100_000) return `${(m / 1000).toFixed(1)} km`;
  return `${int.format(m / 1000)} km`;
}

export function formatCoordinate(rad: number, positive: string, negative: string, digits: number): string {
  const d = rad * DEG;
  return `${Math.abs(d).toFixed(digits)}° ${d >= 0 ? positive : negative}`;
}

export function formatClock(hours: number): string {
  const total = Math.round(hours * 60) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export class Interface {
  private readonly $ = <T extends HTMLElement>(sel: string) => this.root.querySelector(sel) as T;
  private toastTimer = 0;
  private draggingTime = false;

  constructor(private readonly root: HTMLElement, on: UiHandlers) {
    const button = (id: string, icon: string, label: string, key = '') =>
      `<button type="button" id="${id}" aria-label="${label}" title="${label}${key ? ` (${key})` : ''}">${icon}</button>`;
    root.innerHTML = `
      <div class="readout chrome">
        <div class="biome" id="r-biome"></div>
        <dl>
          <div><dt>Altitude</dt><dd id="r-alt"></dd></div>
          <div><dt>Position</dt><dd id="r-pos"></dd></div>
          <div id="r-elev-row"><dt>Elevation</dt><dd id="r-elev"></dd></div>
          <div><dt>World</dt><dd id="r-seed"></dd></div>
        </dl>
      </div>
      <section class="welcome chrome" id="welcome" aria-labelledby="w-title" hidden>
        <h2 id="w-title">How to explore</h2>
        ${list(GESTURES)}
        <div class="row"><button type="button" class="action" id="b-tour">Show me a place</button><button type="button" class="plain" id="b-welcomed">Got it</button></div>
      </section>
      <div class="rail chrome">
        <button type="button" class="compass" id="b-north" aria-label="Face north" title="Face north (N)">${ICONS.compass}</button>
        <div class="group">${button('b-in', ICONS.plus, 'Zoom in', '+')}${button('b-out', ICONS.minus, 'Zoom out', '−')}</div>
        <div class="group">
          ${button('b-random', ICONS.random, 'Go somewhere new', 'G')}
          ${button('b-orbit', ICONS.orbit, 'Return to orbit', 'O')}
          ${button('b-discover', ICONS.play, 'Start discovery mode', 'V')}
        </div>
        <div class="group">
          ${button('b-share', ICONS.share, 'Copy link to this view')}
          ${button('b-full', ICONS.fullscreen, 'Full screen')}
          ${button('b-settings', ICONS.settings, 'Settings')}
        </div>
      </div>
      <section class="panel chrome" id="settings" aria-label="Settings" hidden>
        <header><h2>Settings</h2><button type="button" id="b-close" aria-label="Close settings">${ICONS.close}</button></header>
        <form class="field" id="f-seed"><label for="i-seed">World seed</label>
          <div class="row"><input type="text" id="i-seed" maxlength="${LONGEST_NAME}" autocomplete="off" spellcheck="false" /><button class="action" type="submit">Create world</button></div>
        </form>
        <div class="field"><label for="i-time">Local time<output id="o-time"></output></label><input type="range" id="i-time" min="0" max="23.95" step="0.05" /></div>
        <div class="field"><label for="i-rate">Passage of time</label>
          <select id="i-rate"><option value="0">Paused</option><option value="1">Real time</option><option value="30" selected>30× faster</option><option value="300">300× faster</option><option value="3000">3,000× faster</option></select></div>
        <div class="field"><label for="i-quality">Rendering quality</label>
          <select id="i-quality">${Object.entries(QUALITY).map(([k, q]) => `<option value="${k}">${q.label}</option>`).join('')}</select></div>
        <label class="check">Lower resolution when slow<input type="checkbox" id="i-adaptive" checked /></label>
        <label class="check">Clouds and weather<input type="checkbox" id="i-clouds" checked /></label>
        <label class="check">Arrive in daylight<input type="checkbox" id="i-daylight" checked /></label>
        <hr />
        ${list(matchMedia('(any-pointer: fine)').matches ? [...GESTURES, ...KEYS] : GESTURES)}
        <p class="stats" id="stats"></p>
        <p class="about"><a href="./licences.txt" target="_blank" rel="noopener">Open-source licences</a></p>
      </section>
      <div class="toast" id="toast" role="status"></div>
      <div class="loading" id="loading"><strong id="l-title"></strong><span id="l-stage" role="status"></span><div class="bar"><i id="l-bar"></i></div></div>`;

    const click = (id: string, fn: () => void) => this.$(`#${id}`).addEventListener('click', fn);
    click('b-in', () => on.zoom(1));
    click('b-out', () => on.zoom(-1));
    click('b-north', () => on.north());
    click('b-random', () => on.random());
    click('b-orbit', () => on.orbit());
    click('b-discover', () => on.discovery());
    click('b-share', () => on.share());
    click('b-full', () => on.fullscreen());
    click('b-settings', () => this.toggleSettings());
    click('b-close', () => this.toggleSettings(false));
    const seen = () => {
      this.$('#welcome').hidden = true;
      on.welcomed();
    };
    click('b-welcomed', seen);
    click('b-tour', () => {
      seen();
      on.random();
    });
    if (!document.fullscreenEnabled) this.$('#b-full').remove();
    this.$('#f-seed').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = clipName(this.$<HTMLInputElement>('#i-seed').value.trim());
      if (v) on.newWorld(v);
    });
    const time = this.$<HTMLInputElement>('#i-time');
    time.addEventListener('input', () => {
      this.draggingTime = true;
      on.localTime(Number(time.value));
    });
    time.addEventListener('change', () => (this.draggingTime = false));
    this.$('#i-rate').addEventListener('change', (e) => on.timeRate(Number((e.target as HTMLSelectElement).value)));
    this.$('#i-quality').addEventListener('change', (e) => on.quality((e.target as HTMLSelectElement).value as QualityLevel));
    const check = (id: string, fn: (v: boolean) => void) =>
      this.$(id).addEventListener('change', (e) => fn((e.target as HTMLInputElement).checked));
    check('#i-clouds', on.clouds);
    check('#i-daylight', on.daylight);
    check('#i-adaptive', on.adaptive);
    // Wherever the focus is: a click on the globe takes it away from here.
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.toggleSettings(false);
    });
  }

  get settingsOpen(): boolean {
    return !this.$('#settings').hidden;
  }

  toggleSettings(open = !this.settingsOpen): void {
    const was = this.settingsOpen;
    this.$('#settings').hidden = !open;
    this.$('#b-settings').setAttribute('aria-pressed', String(open));
    if (was && !open) this.$('#b-settings').focus();
  }

  /** Tells a first-time visitor how to move about. It stays until closed, out of the way. */
  welcome(): void {
    this.$('#welcome').hidden = false;
  }

  toggleVisible(): void {
    const hidden = this.root.classList.toggle('hidden');
    if (hidden) this.toast('Press H to bring the interface back');
  }

  setSeed(seed: string): void {
    this.$('#r-seed').textContent = seed;
    this.$<HTMLInputElement>('#i-seed').value = seed;
  }

  setQuality(level: QualityLevel): void {
    this.$<HTMLSelectElement>('#i-quality').value = level;
  }

  setRate(rate: number): void {
    this.$<HTMLSelectElement>('#i-rate').value = String(rate);
  }

  setDiscovery(active: boolean): void {
    const b = this.$('#b-discover');
    b.innerHTML = active ? ICONS.stop : ICONS.play;
    const label = active ? 'Stop discovery mode' : 'Start discovery mode';
    b.setAttribute('aria-label', label);
    b.title = `${label} (V)`;
    b.setAttribute('aria-pressed', String(active));
  }

  update(r: Readout): void {
    const digits = r.altitude > 1e6 ? 1 : r.altitude > 5e4 ? 2 : r.altitude > 2000 ? 3 : 5;
    const set = (id: string, v: string) => {
      const el = this.$(id);
      if (el.textContent !== v) el.textContent = v;
    };
    set('#r-alt', formatDistance(Math.max(0, r.altitude)));
    set('#r-pos', `${formatCoordinate(r.lat, 'N', 'S', digits)}, ${formatCoordinate(r.lon, 'E', 'W', digits)}`);
    set('#r-biome', r.biome);
    this.$('#r-elev-row').style.display = r.elevation === null ? 'none' : '';
    if (r.elevation !== null) set('#r-elev', `${int.format(r.elevation)} m`);
    (this.$('.needle') as unknown as SVGElement).style.transform = `rotate(${(-r.heading * DEG).toFixed(1)}deg)`;
    if (this.settingsOpen) {
      set('#o-time', formatClock(r.localHours));
      if (!this.draggingTime) this.$<HTMLInputElement>('#i-time').value = String(r.localHours);
    }
  }

  setStats(text: string): void {
    this.$('#stats').textContent = text;
  }

  toast(text: string): void {
    const t = this.$('#toast');
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => t.classList.remove('on'), 2400);
  }

  loading(title: string, stage: string, fraction: number): void {
    const l = this.$('#loading');
    l.classList.remove('done', 'failed');
    this.root.classList.add('busy');
    this.$('.readout').style.visibility = 'hidden';
    this.$('#l-title').textContent = title;
    this.$('#l-stage').textContent = stage;
    this.$('#l-bar').style.transform = `scaleX(${fraction})`;
  }

  loaded(): void {
    this.root.classList.remove('busy');
    this.$('#loading').classList.add('done');
    this.$('.readout').style.visibility = '';
  }

  fail(title: string, detail: string): void {
    this.loading(title, detail, 0);
    this.$('#loading').classList.add('failed');
  }
}
