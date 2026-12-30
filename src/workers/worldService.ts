/** Main-thread face of the generation workers: one atlas job, then a tile pool. */
import { recall, remember } from '../app/storage';
import type { Vec3 } from '../core/math';
import type { Progress } from '../world/atlas/buildAtlas';
import type { Atlas } from '../world/atlas/format';
import type { WorldConfig } from '../world/config';
import type { FogMap } from '../world/fogMap';
import type { ShoreMap } from '../world/shoreMap';
import type { TileData, TileKey, TileOptions } from '../world/tileBuilder';
import { PoolTuner } from './poolTuner';
import type { AtlasRequest, AtlasResponse, ProbeResult, TileRequest, TileResponse } from './protocol';

/** Compiled along with the first atlas; the same for every world. */
let kernel: WebAssembly.Module | null = null;

export function generateAtlas(config: WorldConfig, onProgress: Progress): Promise<Atlas> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./atlas.worker.ts', import.meta.url), { type: 'module' });
    const finish = (fn: () => void) => {
      worker.terminate();
      fn();
    };
    worker.onmessage = (e: MessageEvent<AtlasResponse>) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.fraction, m.stage);
      else if (m.type === 'done') {
        kernel = m.kernel;
        finish(() => resolve(m.atlas));
      }
      else finish(() => reject(new Error(m.message)));
    };
    worker.onerror = (e) => finish(() => reject(new Error(e.message || 'World generation failed')));
    const req: AtlasRequest = { config };
    worker.postMessage(req);
  });
}

/** A first guess, until the pool has measured: leave a core each to the page and to drawing. */
export function defaultWorkerCount(cores = navigator.hardwareConcurrency || 4): number {
  return Math.max(1, Math.min(8, cores - 2));
}

/** Where the measured count is kept for the next visit. */
const SAVED = 'workers';
/** Waits before trying again when no worker could start, for example on a poor connection. */
const RETRY_MS = [500, 1000, 2000, 4000, 8000];

interface Slot {
  worker: Worker;
  /** Tiles it is making or has waiting. */
  busy: number;
  /** Questions it has yet to answer. */
  asked: number;
}

/** A pool that finds its own size. Each worker holds one tile plus one queued, so it never
 *  idles between messages yet stale requests cannot pile up behind the camera. A worker gets
 *  no work until it says it is ready, because it may never be: its file can fail to load, and
 *  a page left open can outlive that file when the site is updated. */
export class TileWorkerPool {
  /** Workers that can be given work, oldest first. */
  private readonly slots: Slot[] = [];
  /** Started and not ready yet. */
  private readonly joining = new Set<Worker>();
  /** Questions that came before the first worker was ready. */
  private early: (() => void)[] = [];
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Called when no worker could be started, even after several tries. */
  onFail: () => void = () => {};
  private nextId = 1;
  private readonly tiles = new Map<number, { slot: Slot; done: (t: TileData, ms: number) => void }>();
  private readonly questions = new Map<number, { slot: Slot; done: (result: never) => void }>();
  /** Absent when the address fixes the count. */
  private readonly tuner: PoolTuner | null;
  private readonly reference: boolean;
  static readonly DEPTH = 2;

  constructor(private readonly atlas: Atlas) {
    // `?kernel=js` runs the TypeScript reference instead of WebAssembly and `?workers=3`
    // fixes the number of workers, both for comparisons.
    const query = new URLSearchParams(location.search);
    this.reference = query.get('kernel') === 'js';
    const fixed = Math.min(16, Math.floor(Number(query.get('workers'))));
    const cores = navigator.hardwareConcurrency || 4;
    const saved = Number(recall(SAVED));
    this.tuner = fixed >= 1 ? null
      : new PoolTuner(Math.min(8, Math.max(2, cores)), saved >= 1 ? saved : defaultWorkerCount(), saved >= 1, (n) => remember(SAVED, String(n)));
    const count = this.tuner?.best ?? fixed;
    for (let i = 0; i < count; i++) this.start();
  }

  private start(): void {
    const worker = new Worker(new URL('./tile.worker.ts', import.meta.url), { type: 'module' });
    const slot: Slot = { worker, busy: 0, asked: 0 };
    worker.onmessage = (e: MessageEvent<TileResponse>) => {
      const m = e.data;
      if (m.type === 'ready') {
        if (!this.joining.delete(worker)) return;
        this.slots.push(slot);
        this.retries = 0;
        for (const ask of this.early.splice(0)) ask();
      } else if (m.type === 'tile') {
        const job = this.tiles.get(m.id);
        this.tiles.delete(m.id);
        slot.busy--;
        job?.done(m.tile, m.ms);
      } else {
        const question = this.questions.get(m.id);
        this.questions.delete(m.id);
        slot.asked--;
        question?.done(m.result as never);
      }
    };
    // One of the first workers is replaced by `observe` if it fails. One that was added to a
    // running pool is not: the pool then stays with the workers it has.
    const added = this.slots.length > 0;
    worker.onerror = () => {
      if (!this.joining.delete(worker)) return;
      worker.terminate();
      if (added) this.tuner?.limit(this.slots.length + this.joining.size);
      else if (this.slots.length + this.joining.size === 0) this.retry();
    };
    this.joining.add(worker);
    const req: TileRequest = { type: 'atlas', atlas: this.atlas, kernel: this.reference ? null : kernel };
    worker.postMessage(req);
  }

  private retry(): void {
    if (this.retries < RETRY_MS.length) this.retryTimer = setTimeout(() => this.start(), RETRY_MS[this.retries++]);
    else this.onFail();
  }

  /** Call every frame with the tiles that reached the screen since the last call and the
   *  number the view still lacks, so that the pool can learn its best size. */
  observe(now: number, taken: number, missing: number): void {
    const { tuner, slots } = this;
    if (!tuner || slots.length === 0) return;
    tuner.observe(now, taken, missing, slots.length);
    if (slots.length + this.joining.size < tuner.needed) this.start();
    else if (slots.length > tuner.needed) {
      const last = slots[slots.length - 1];
      if (last.busy === 0 && last.asked === 0) slots.pop()!.worker.terminate();
    }
  }

  /** How many workers get tiles at the moment. */
  get size(): number {
    return Math.min(this.slots.length, this.tuner?.count ?? Infinity);
  }

  get capacity(): number {
    let n = 0;
    for (const s of this.slots.slice(0, this.size)) n += Math.max(0, TileWorkerPool.DEPTH - s.busy);
    return n;
  }

  private leastBusy(): Slot {
    return this.slots.slice(0, this.size).reduce((a, b) => (b.busy < a.busy ? b : a));
  }

  /** Only while there is `capacity`. */
  requestTile(key: TileKey, options: TileOptions, done: (t: TileData, ms: number) => void): void {
    const slot = this.leastBusy();
    const id = this.nextId++;
    slot.busy++;
    this.tiles.set(id, { slot, done });
    const req: TileRequest = { type: 'tile', id, key, options };
    slot.worker.postMessage(req);
  }

  /** What the ground is like at a point. */
  probe(dir: Vec3, spacing: number): Promise<ProbeResult> {
    return this.ask((id) => ({ type: 'probe', id, dir, spacing }));
  }

  /** Where fog can lie around a point. */
  fog(dir: Vec3): Promise<FogMap> {
    return this.ask((id) => ({ type: 'fog', id, dir }));
  }

  /** Where the shore lies around a point, up to reach metres away. */
  shore(dir: Vec3, reach: number): Promise<ShoreMap> {
    return this.ask((id) => ({ type: 'shore', id, dir, reach }));
  }

  private ask<T>(question: (id: number) => TileRequest): Promise<T> {
    return new Promise<T>((done) => {
      const ask = () => {
        const slot = this.leastBusy();
        const id = this.nextId++;
        slot.asked++;
        this.questions.set(id, { slot, done });
        slot.worker.postMessage(question(id));
      };
      if (this.slots.length) ask();
      else this.early.push(ask);
    });
  }

  dispose(): void {
    for (const s of this.slots) s.worker.terminate();
    for (const w of this.joining) w.terminate();
    clearTimeout(this.retryTimer);
    this.joining.clear();
    this.early = [];
    this.tiles.clear();
    this.questions.clear();
  }
}
