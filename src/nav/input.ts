/** Translates mouse, touch and keyboard events into navigator calls. */
import type { Navigator } from './navigator';

export interface InputActions {
  toggleUi(): void;
  random(): void;
  orbit(): void;
  discovery(): void;
  pauseTime(): void;
  flyToScreen(x: number, y: number): void;
}

/** A finger that moves farther than this many pixels, or stays longer than this many
 *  milliseconds, does not tap. */
const TAP = { far: 12, long: 300 };
/** Two taps within this many milliseconds and pixels of each other are a double tap. */
const DOUBLE = { apart: 320, far: 28 };

/** What a key does. The keys for moving are known by their place on the keyboard, so that they lie
 *  together on every one. Plus and minus have other places on most keyboards that are not American. */
const meaning = (e: KeyboardEvent): string =>
  e.key === '+' || e.key === '=' ? '+' : e.key === '-' || e.key === '_' ? '-' : e.code;

/** Whether keys pressed there belong to a field. */
const inField = (t: EventTarget | null): boolean => ['INPUT', 'SELECT', 'TEXTAREA'].includes((t as HTMLElement | null)?.tagName ?? '');

export class InputController {
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private mode: 'none' | 'pan' | 'orbit' | 'pinch' = 'none';
  private last = { x: 0, y: 0 };
  private pinch = { dist: 0, angle: 0, cx: 0, cy: 0 };
  /** What each held key does, by its place on the keyboard: letting go of Shift changes what it is called. */
  private readonly held = new Map<string, string>();
  private readonly abort = new AbortController();
  /** Where and when the finger came down, while it may still be tapping. */
  private touched: { t: number; x: number; y: number } | null = null;
  private lastTap = { t: -Infinity, x: 0, y: 0 };
  /** Replaced whenever a new world loads. */
  nav: Navigator | null = null;

  constructor(private readonly el: HTMLElement, private readonly actions: InputActions) {
    const o = { signal: this.abort.signal };
    el.addEventListener('pointerdown', this.down, o);
    el.addEventListener('pointermove', this.move, o);
    el.addEventListener('pointerup', this.up, o);
    el.addEventListener('pointercancel', this.up, o);
    el.addEventListener('contextmenu', (e) => e.preventDefault(), o);
    el.addEventListener('wheel', this.wheel, { ...o, passive: false });
    el.addEventListener('dblclick', (e) => {
      const p = this.ndc(e.clientX, e.clientY);
      this.actions.flyToScreen(p.x, p.y);
    }, o);
    window.addEventListener('keydown', this.key, o);
    window.addEventListener('keyup', this.key, o);
    window.addEventListener('blur', this.letGo, o);
    // An open list keeps the keys to itself, and the page never hears of their release.
    window.addEventListener('focusin', (e) => inField(e.target) && this.letGo(), o);
  }

  private ndc(cx: number, cy: number): { x: number; y: number } {
    const r = this.el.getBoundingClientRect();
    return { x: ((cx - r.left) / r.width) * 2 - 1, y: 1 - ((cy - r.top) / r.height) * 2 };
  }

  private readonly down = (e: PointerEvent): void => {
    // Two fingers say everything. More would only pull at the globe against each other.
    if (!this.nav || this.pointers.size === 2) return;
    this.el.setPointerCapture(e.pointerId);
    this.el.focus({ preventScroll: true });
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.last = { x: e.clientX, y: e.clientY };
    if (this.pointers.size === 2) {
      this.touched = null;
      this.nav.endDrag(0);
      this.mode = 'pinch';
      this.pinch = this.measure();
      return;
    }
    if (e.button === 2 || e.button === 1 || e.ctrlKey || e.shiftKey) this.mode = 'orbit';
    else {
      if (e.pointerType === 'touch') this.touched = { t: e.timeStamp, x: e.clientX, y: e.clientY };
      this.grab(e.clientX, e.clientY, e.timeStamp);
    }
  };

  private grab(x: number, y: number, now: number): void {
    const p = this.ndc(x, y);
    this.mode = 'pan';
    this.nav?.beginDrag(p.x, p.y, now);
    this.el.classList.add('grabbing');
  }

  private readonly move = (e: PointerEvent): void => {
    const nav = this.nav;
    if (!nav || !this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touched && Math.hypot(e.clientX - this.touched.x, e.clientY - this.touched.y) > TAP.far) this.touched = null;
    if (this.mode === 'pan') {
      const p = this.ndc(e.clientX, e.clientY);
      nav.moveDrag(p.x, p.y, e.timeStamp);
    } else if (this.mode === 'orbit') {
      nav.orbitBy((e.clientX - this.last.x) * 0.0045, -(e.clientY - this.last.y) * 0.0038);
    } else if (this.mode === 'pinch' && this.pointers.size === 2) {
      const m = this.measure();
      const p = this.ndc(m.cx, m.cy);
      if (m.dist > 1 && this.pinch.dist > 1) nav.zoomBy(this.pinch.dist / m.dist, p.x, p.y);
      let turn = m.angle - this.pinch.angle;
      if (turn > Math.PI) turn -= 2 * Math.PI;
      if (turn < -Math.PI) turn += 2 * Math.PI;
      nav.orbitBy(-turn, -(m.cy - this.pinch.cy) * 0.004);
      this.pinch = m;
    }
    this.last = { x: e.clientX, y: e.clientY };
  };

  private readonly up = (e: PointerEvent): void => {
    if (!this.pointers.delete(e.pointerId)) return;
    this.el.classList.remove('grabbing');
    if (this.mode === 'pan') this.nav?.endDrag(e.timeStamp);
    const tapped = this.touched && e.type === 'pointerup' && e.timeStamp - this.touched.t < TAP.long;
    this.touched = null;
    const { lastTap } = this;
    this.lastTap = { t: tapped ? e.timeStamp : -Infinity, x: e.clientX, y: e.clientY };
    if (tapped && e.timeStamp - lastTap.t < DOUBLE.apart && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < DOUBLE.far) {
      this.lastTap.t = -Infinity;
      const p = this.ndc(e.clientX, e.clientY);
      this.actions.flyToScreen(p.x, p.y);
    }
    this.mode = 'none';
    // After a pinch, the finger that stays takes hold of the globe where it is.
    const [left] = this.pointers.values();
    if (left) this.grab(left.x, left.y, e.timeStamp);
  };

  private measure(): { dist: number; angle: number; cx: number; cy: number } {
    const [a, b] = [...this.pointers.values()];
    return { dist: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  }

  private readonly wheel = (e: WheelEvent): void => {
    e.preventDefault();
    // Scrolling sideways is no wish to zoom, and must not end a flight.
    if (!this.nav || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1;
    // Trackpad pinches arrive as small ctrl+wheel deltas and need more gain.
    const gain = e.ctrlKey ? 0.012 : 0.0019;
    const d = Math.max(-260, Math.min(260, e.deltaY * unit));
    const p = this.ndc(e.clientX, e.clientY);
    this.nav.zoomBy(Math.exp(d * gain), p.x, p.y);
  };

  private readonly key = (e: KeyboardEvent): void => {
    // A key can be let go anywhere and along with any other. Only pressing it depends on that.
    if (e.type === 'keyup') {
      this.held.delete(e.code);
      this.syncKeys(e.shiftKey);
      return;
    }
    // While Command is down, macOS does not say that other keys were let go.
    if (e.metaKey) this.letGo();
    if (inField(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    const what = meaning(e);
    this.held.set(e.code, what);
    if (e.code.startsWith('Arrow')) e.preventDefault();
    this.syncKeys(e.shiftKey);
    if (e.repeat) return;
    // A tap should zoom by a visible step; holding the key then continues smoothly.
    if (what === '+') this.nav?.zoomBy(0.8);
    else if (what === '-') this.nav?.zoomBy(1.25);
    else if (e.code === 'KeyH') this.actions.toggleUi();
    else if (e.code === 'KeyG') this.actions.random();
    else if (e.code === 'KeyO' || e.code === 'Home') this.actions.orbit();
    else if (e.code === 'KeyV') this.actions.discovery();
    else if (e.code === 'KeyP') this.actions.pauseTime();
    else if (e.code === 'KeyN') this.nav?.faceNorth();
  };

  private readonly letGo = (): void => {
    this.held.clear();
    this.syncKeys(false);
  };

  private syncKeys(fast: boolean): void {
    if (!this.nav) return;
    const held = [...this.held.values()];
    const on = (...c: string[]) => (c.some((k) => held.includes(k)) ? 1 : 0);
    const k = this.nav.keys;
    k.east = on('ArrowRight', 'KeyD') - on('ArrowLeft', 'KeyA');
    k.north = on('ArrowUp', 'KeyW') - on('ArrowDown', 'KeyS');
    k.turn = on('KeyE') - on('KeyQ');
    k.tilt = on('KeyR') - on('KeyF');
    k.zoom = on('+', 'PageUp') - on('-', 'PageDown');
    k.fast = fast;
  }

  dispose(): void {
    this.abort.abort();
  }
}
