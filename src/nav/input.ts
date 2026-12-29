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

export class InputController {
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private mode: 'none' | 'pan' | 'orbit' | 'pinch' = 'none';
  private last = { x: 0, y: 0 };
  private pinch = { dist: 0, angle: 0, cx: 0, cy: 0 };
  private readonly held = new Set<string>();
  private readonly abort = new AbortController();
  private lastTap = { t: 0, x: 0, y: 0 };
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
    window.addEventListener('blur', () => {
      this.held.clear();
      this.syncKeys(false);
    }, o);
  }

  private ndc(cx: number, cy: number): { x: number; y: number } {
    const r = this.el.getBoundingClientRect();
    return { x: ((cx - r.left) / r.width) * 2 - 1, y: 1 - ((cy - r.top) / r.height) * 2 };
  }

  private readonly down = (e: PointerEvent): void => {
    if (!this.nav) return;
    this.el.setPointerCapture(e.pointerId);
    this.el.focus({ preventScroll: true });
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.last = { x: e.clientX, y: e.clientY };
    if (this.pointers.size === 2) {
      this.nav.endDrag(0);
      this.mode = 'pinch';
      this.pinch = this.measure();
      return;
    }
    const p = this.ndc(e.clientX, e.clientY);
    if (e.button === 2 || e.button === 1 || e.ctrlKey || e.shiftKey) this.mode = 'orbit';
    else {
      this.mode = 'pan';
      this.nav.beginDrag(p.x, p.y, e.timeStamp);
      this.el.classList.add('grabbing');
    }
  };

  private readonly move = (e: PointerEvent): void => {
    const nav = this.nav;
    if (!nav || !this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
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
    if (e.pointerType === 'touch' && this.mode === 'pan') {
      const near = Math.hypot(e.clientX - this.lastTap.x, e.clientY - this.lastTap.y) < 28;
      if (near && e.timeStamp - this.lastTap.t < 320) {
        const p = this.ndc(e.clientX, e.clientY);
        this.actions.flyToScreen(p.x, p.y);
      }
      this.lastTap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
    }
    this.mode = 'none';
  };

  private measure(): { dist: number; angle: number; cx: number; cy: number } {
    const [a, b] = [...this.pointers.values()];
    return { dist: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  }

  private readonly wheel = (e: WheelEvent): void => {
    e.preventDefault();
    if (!this.nav) return;
    const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1;
    // Trackpad pinches arrive as small ctrl+wheel deltas and need more gain.
    const gain = e.ctrlKey ? 0.012 : 0.0019;
    const d = Math.max(-260, Math.min(260, e.deltaY * unit));
    const p = this.ndc(e.clientX, e.clientY);
    this.nav.zoomBy(Math.exp(d * gain), p.x, p.y);
  };

  private readonly key = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const down = e.type === 'keydown';
    if (down) this.held.add(e.code);
    else this.held.delete(e.code);
    if (e.code.startsWith('Arrow')) e.preventDefault();
    this.syncKeys(e.shiftKey);
    if (!down || e.repeat) return;
    // A tap should zoom by a visible step; holding the key then continues smoothly.
    if (e.code === 'Equal' || e.code === 'NumpadAdd') this.nav?.zoomBy(0.8);
    else if (e.code === 'Minus' || e.code === 'NumpadSubtract') this.nav?.zoomBy(1.25);
    else if (e.code === 'KeyH') this.actions.toggleUi();
    else if (e.code === 'KeyG') this.actions.random();
    else if (e.code === 'KeyO' || e.code === 'Home') this.actions.orbit();
    else if (e.code === 'KeyV') this.actions.discovery();
    else if (e.code === 'KeyP') this.actions.pauseTime();
    else if (e.code === 'KeyN') this.nav?.faceNorth();
  };

  private syncKeys(fast: boolean): void {
    if (!this.nav) return;
    const on = (...c: string[]) => (c.some((k) => this.held.has(k)) ? 1 : 0);
    const k = this.nav.keys;
    k.east = on('ArrowRight', 'KeyD') - on('ArrowLeft', 'KeyA');
    k.north = on('ArrowUp', 'KeyW') - on('ArrowDown', 'KeyS');
    k.turn = on('KeyE') - on('KeyQ');
    k.tilt = on('KeyR') - on('KeyF');
    k.zoom = on('Equal', 'NumpadAdd', 'PageUp') - on('Minus', 'NumpadSubtract', 'PageDown');
    k.fast = fast;
  }

  dispose(): void {
    this.abort.abort();
  }
}
