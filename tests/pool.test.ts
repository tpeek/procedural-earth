import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PoolTuner } from '../src/workers/poolTuner';
import { defaultWorkerCount, TileWorkerPool } from '../src/workers/worldService';
import type { Atlas } from '../src/world/atlas/format';
import type { TileData } from '../src/world/tileBuilder';

/** Tiles per second reaching the screen, by number of workers. */
type Speed = (workers: number) => number;
/** Between two listed counts, as while the pool grows, the smaller one's speed applies. */
const table = (t: Record<number, number>): Speed => (n) => t[n] ?? t[n - 1];

function random(seed: number): () => number {
  let s = seed * 7919 + 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** A pretend device that loads one view after another. Tiles differ in cost, frames vary, a
 *  new count takes effect only gradually, and now and then everything stalls. Turns differ by
 *  as much as they do in real browsers, where pairs at an equal count spread by 14 to 20%. */
class Device {
  now = 0;
  loaded = 0;
  loading = 0;
  private flow = 0;
  private part = 0;
  private cost = 0;
  constructor(readonly tuner: PoolTuner, public speed: Speed, private readonly rnd: () => number, private readonly missing = 40) {}

  views(count: number, tiles = 350): this {
    for (let v = 0; v < count; v++) {
      this.idle(300 + this.rnd() * 2000);
      for (let left = tiles; left > 0;) {
        const ms = this.rnd() < 0.002 ? 350 : this.rnd() < 0.6 ? 17 : 17 + this.rnd() * 70;
        this.cost = Math.max(-0.4, Math.min(0.4, this.cost + (this.rnd() - 0.5) * 0.08));
        this.flow += (this.speed(this.tuner.count) - this.flow) * Math.min(1, ms / 200);
        this.part = Math.min(20, this.part + (this.flow * Math.exp(this.cost) * (ms > 300 ? 0 : ms)) / 1000);
        const taken = Math.min(left, 5, Math.floor(this.part));
        this.part -= taken;
        left -= taken;
        this.now += ms;
        this.loading += ms;
        this.loaded += taken;
        this.tuner.observe(Math.round(this.now), taken, Math.min(left, this.missing), 8);
      }
    }
    return this;
  }

  idle(ms: number): void {
    for (const end = this.now + ms; this.now < end;) this.tuner.observe(Math.round((this.now += 17)), 0, 0, 8);
  }
}

/** The count reached after some views, for many differently random devices. */
function outcomes(speed: Speed, start: number, views = 60, max = 8): number[] {
  return Array.from({ length: 60 }, (_, seed) => new Device(new PoolTuner(max, start), speed, random(seed + 1)).views(views).tuner.best);
}
const share = (counts: number[], good: (n: number) => boolean) => counts.filter(good).length / counts.length;

describe('choosing the number of workers', () => {
  // Measured while loading three views on an M1 (four fast cores, four slow).
  const chrome = table({ 1: 36, 2: 63, 3: 74, 4: 91, 6: 111, 8: 112 });
  const webkit = table({ 1: 32, 2: 57, 3: 64, 4: 73, 6: 72, 8: 70 });

  it('is tested against as much noise as real loads have', () => {
    const gains: number[] = [];
    for (let seed = 1; seed <= 40; seed++) {
      const tuner = new PoolTuner(8, 6) as unknown as { gains: number[]; decide(): boolean };
      const decide = tuner.decide.bind(tuner);
      tuner.decide = () => (gains.push(tuner.gains[tuner.gains.length - 1]), decide());
      new Device(tuner as unknown as PoolTuner, () => 90, random(seed)).views(25);
    }
    const mean = gains.reduce((a, b) => a + b) / gains.length;
    const spread = Math.sqrt(gains.reduce((a, b) => a + (b - mean) ** 2, 0) / gains.length);
    expect(Math.abs(mean)).toBeLessThan(0.03);
    expect(spread).toBeGreaterThan(0.17);
    expect(spread).toBeLessThan(0.22);
  });

  it('keeps six where six are fastest, and uses four where more add nothing', () => {
    // Eight are as fast as six there, so ending on eight loses nothing but memory.
    expect(share(outcomes(chrome, 6), (n) => n >= 6)).toBeGreaterThan(0.9);
    expect(share(outcomes(chrome, 6), (n) => n === 6)).toBeGreaterThan(0.75);
    expect(share(outcomes(webkit, 6), (n) => n === 4)).toBeGreaterThan(0.8);
  });

  it('finds the same answer from a poor first guess', () => {
    expect(share(outcomes(chrome, 1), (n) => n >= 6)).toBeGreaterThan(0.85);
    expect(share(outcomes(webkit, 8), (n) => n === 4)).toBeGreaterThan(0.75);
  });

  it('backs away when too many workers slow each other down', () => {
    const crowded = table({ 1: 30, 2: 55, 3: 60, 4: 50, 6: 38, 8: 30 });
    expect(share(outcomes(crowded, 6), (n) => n === 2 || n === 3)).toBe(1);
  });

  it('never strays far from the best speed, whatever the curve', () => {
    const rnd = random(99);
    for (let i = 0; i < 40; i++) {
      // One worker's speed, a limit on what the page can draw, and a cost of crowding. The
      // limit stays below 120, about what five tiles a frame let the pretend device show.
      const [one, cap, crowd] = [8 + rnd() * 50, 40 + rnd() * 80, rnd() * 0.06];
      const speed: Speed = (n) => Math.min(cap, (one * n) / (1 + crowd * n * (n - 1)));
      const best = Math.max(...[1, 2, 3, 4, 6, 8].map(speed));
      const slow = outcomes(speed, 6, 50).map((n) => speed(n) / best);
      expect(share(slow, (s) => s > 0.85)).toBeGreaterThan(0.95);
    }
  });

  it('costs next to nothing while it searches', () => {
    for (const speed of [chrome, webkit]) {
      const run = (max: number, start: number, seed: number) => {
        const d = new Device(new PoolTuner(max, start), speed, random(seed)).views(60);
        return d.loaded / d.loading;
      };
      let tuned = 0;
      let left = 0;
      for (let seed = 1; seed <= 20; seed++) {
        tuned += run(8, 6, seed);
        const d = new Device({ count: 6, observe() {} } as unknown as PoolTuner, speed, random(seed)).views(60);
        left += d.loaded / d.loading;
      }
      expect(tuned / left).toBeGreaterThan(0.95);
    }
  });

  it('notices when the device changes, for example when it starts to save power', () => {
    let right = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const d = new Device(new PoolTuner(8, 6, true), chrome, random(seed)).views(10);
      d.speed = table({ 1: 30, 2: 52, 3: 60, 4: 62, 6: 48, 8: 40 });
      d.views(200);
      if (d.tuner.best === 3 || d.tuner.best === 4) right++;
    }
    expect(right).toBeGreaterThan(27);
  });

  it('draws no conclusion from loads too small to need more workers', () => {
    const found = vi.fn();
    const d = new Device(new PoolTuner(8, 6, false, found), () => 12, random(5), 4).views(200, 20);
    expect(d.tuner.best).toBe(6);
    expect(found).not.toHaveBeenCalled();
  });

  it('is not fooled by a page that was hidden', () => {
    let right = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const d = new Device(new PoolTuner(8, 6), chrome, random(seed));
      for (let i = 0; i < 40; i++) {
        d.views(1);
        d.now += 60_000;
      }
      if (d.tuner.best >= 6) right++;
    }
    expect(right).toBeGreaterThan(26);
  });

  it('trusts a count from an earlier visit for a while before checking it', () => {
    const found = vi.fn();
    const d = new Device(new PoolTuner(8, 4, true, found), chrome, random(4)).views(15);
    expect(d.tuner.needed).toBe(4);
    expect(found).not.toHaveBeenCalled();
    d.views(100);
    expect(found).toHaveBeenCalled();
    expect(d.tuner.best).toBeGreaterThanOrEqual(6);
  });

  describe('without noise', () => {
    /** Feeds a perfectly even device for some seconds and lists each result with its time. */
    function steady(tuner: PoolTuner, speed: Speed, seconds: number, o: { available?: number; gap?: (count: number) => number } = {}): void {
      let part = 0;
      let turn = 0;
      for (let i = 0; i < seconds * 60; i++) {
        turn = tuner.count === last ? turn + 1 : 0;
        last = tuner.count;
        clock += 1000 / 60 + (turn === 50 ? (o.gap?.(tuner.count) ?? 0) : 0);
        part += speed(tuner.count) / 60;
        const taken = Math.floor(part);
        part -= taken;
        tuner.observe(clock, taken, 40, o.available ?? 8);
      }
    }
    let clock = 0;
    let last = 0;
    let results: { count: number; at: number }[] = [];
    const tuner = (start: number, max = 8) => {
      clock = 0;
      results = [];
      return new PoolTuner(max, start, false, (count) => results.push({ count, at: clock / 1000 }));
    };

    it('decides quickly when it is obvious and slowly when it is close', () => {
      steady(tuner(6, 6), table({ 4: 60, 6: 120 }), 60);
      expect(results[0].count).toBe(6);
      expect(results[0].at).toBeLessThan(15);
      // Ten per cent, four times in a row, could still be luck.
      steady(tuner(6, 6), table({ 4: 100, 6: 110 }), 120);
      expect(results[0].count).toBe(6);
      expect(results[0].at).toBeGreaterThan(20);
    });

    it('does not let small losses add up on the way down', () => {
      const t = tuner(6, 6);
      steady(t, table({ 1: 82, 2: 90, 3: 95, 4: 100, 6: 105 }), 400);
      expect(results[0].count).toBe(4);
      expect(t.best).toBe(4);
      expect(results.every((x) => x.count === 4)).toBe(true);
    });

    it('returns to the best count after trying another', () => {
      for (const [speed, best] of [[(n: number) => 20 * n, 8], [() => 90, 1], [table({ 1: 20, 2: 40, 3: 60, 4: 90, 6: 90, 8: 90 }), 4]] as const) {
        const t = tuner(4);
        for (let i = 0; i < 600 && !t.settled; i++) steady(t, speed, 1);
        expect(t.settled).toBe(true);
        expect(t.best).toBe(best);
        expect(t.count).toBe(best);
      }
    });

    it('stops looking once it has climbed as far as it pays', () => {
      const t = tuner(2);
      for (let i = 0; i < 600 && !t.settled; i++) steady(t, table({ 1: 25, 2: 50, 3: 75, 4: 95, 6: 95, 8: 95 }), 1);
      expect(results.map((x) => x.count)).toEqual([3, 4, 4]);
    });

    it('still tries fewer when more cannot be had', () => {
      const t = tuner(6);
      t.limit(6);
      steady(t, () => 90, 100);
      expect(results[0].count).toBe(4);
    });

    it('starts a turn again when the page was away in the middle of it', () => {
      const t = tuner(6, 6);
      steady(t, table({ 4: 80, 6: 110 }), 40, { gap: (n) => (n === 6 ? 30_000 : 0) });
      expect(results[0].count).toBe(6);
    });

    it('waits for the workers it wants to compare', () => {
      const t = tuner(6, 6);
      steady(t, () => 90, 120, { available: 5 });
      expect(results).toHaveLength(0);
      steady(t, () => 90, 120, { available: 6 });
      expect(results[0].count).toBe(4);
    });
  });

  it('starts from sensible counts', () => {
    expect([1, 2, 4, 6, 8, 10, 24].map((c) => defaultWorkerCount(c))).toEqual([1, 1, 2, 4, 6, 8, 8]);
    expect(new PoolTuner(8, 100).best).toBe(8);
    expect(new PoolTuner(2, 6).best).toBe(2);
    expect(new PoolTuner(8, 5).best).toBe(4);
  });
});

describe('worker pool', () => {
  class FakeWorker {
    static all: FakeWorker[] = [];
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    sent: { type: string; id: number }[] = [];
    ended = false;
    constructor() {
      FakeWorker.all.push(this);
    }
    postMessage(m: { type: string; id: number }): void {
      if (this.ended) throw new Error('work given to a stopped worker');
      this.sent.push(m);
    }
    terminate(): void {
      this.ended = true;
    }
    ready(): void {
      this.onmessage!({ data: { type: 'ready' } });
    }
    fail(): void {
      this.onerror!({});
    }
    /** Finishes the oldest job. */
    work(): boolean {
      const i = this.sent.findIndex((m) => m.type !== 'atlas');
      if (i < 0) return false;
      const [m] = this.sent.splice(i, 1);
      this.onmessage!({ data: m.type === 'tile' ? { type: 'tile', id: m.id, tile: {}, ms: 1 } : { type: m.type, id: m.id, result: { to: m.type } } });
      return true;
    }
  }
  const store = new Map<string, string>();
  const key = { face: 0, level: 3, ix: 0, iy: 0 };
  const open = (search = '', cores = 8, first: (w: FakeWorker, i: number) => void = (w) => w.ready()) => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('location', { search });
    vi.stubGlobal('navigator', { hardwareConcurrency: cores });
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    const before = FakeWorker.all.length;
    const pool = new TileWorkerPool({} as Atlas);
    FakeWorker.all.slice(before).forEach(first);
    return pool;
  };
  const alive = () => FakeWorker.all.filter((w) => !w.ended);

  /** Loads tiles until `until`, at a speed that depends on the pool's size. Every tile must
   *  come back, from a worker that is still running. */
  function load(pool: TileWorkerPool, speed: Speed, until: () => boolean, late: (w: FakeWorker) => void = (w) => w.ready()): void {
    let now = 0;
    let part = 0;
    let turn = 0;
    const seen = new Set(FakeWorker.all);
    for (let i = 0; i < 40_000 && !until(); i++) {
      for (const w of FakeWorker.all) if (!seen.has(w)) seen.add(w) && late(w);
      for (let c = pool.capacity; c > 0; c--) {
        asked++;
        pool.requestTile(key, { texels: 128, quads: 32 }, (_: TileData) => back++);
      }
      if (i % 20 === 0) questions.push(pool.probe([1, 0, 0], 5));
      part += (speed(pool.size) * 17) / 1000;
      let taken = 0;
      for (; part >= 1; part--) {
        const w = alive();
        while (!w[turn++ % w.length].work());
        taken++;
      }
      pool.observe((now += 17), taken, 40);
    }
    expect(until()).toBe(true);
    for (const w of alive()) while (w.work());
    expect(back).toBe(asked);
  }
  let asked = 0;
  let back = 0;
  let questions: Promise<unknown>[] = [];

  beforeEach(() => {
    FakeWorker.all = [];
    store.clear();
    asked = back = 0;
    questions = [];
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shrinks to the best size, stops the rest and remembers it', async () => {
    const pool = open();
    expect(alive()).toHaveLength(6);
    load(pool, table({ 1: 30, 2: 57, 3: 64, 4: 73, 6: 72, 8: 70 }), () => store.has('workers') && alive().length === 4);
    expect(store.get('workers')).toBe('4');
    await Promise.all(questions);
    FakeWorker.all = [];
    expect(open().size).toBe(4);
    expect(alive()).toHaveLength(4);
  });

  it('lets a worker answer what it was asked before stopping it', async () => {
    const pool = open();
    for (let i = 0; i < 5; i++) pool.requestTile(key, { texels: 128, quads: 32 }, () => {});
    const answer = pool.probe([1, 0, 0], 5);
    const asked = FakeWorker.all[5];
    expect(asked.sent.map((m) => m.type)).toEqual(['atlas', 'probe']);
    Object.assign((pool as unknown as { tuner: object }).tuner, { low: -1, best: 4, count: 4 });
    for (let i = 0; i < 10; i++) pool.observe(i * 17, 0, 0);
    expect(asked.ended).toBe(false);
    asked.work();
    await answer;
    pool.observe(200, 0, 0);
    expect(asked.ended).toBe(true);
  });

  it('gives each question about the ground its own answer', async () => {
    const pool = open();
    const answers = Promise.all([pool.probe([1, 0, 0], 5), pool.fog([1, 0, 0]), pool.probe([0, 1, 0], 5), pool.shore([0, 1, 0], 512)]);
    for (const w of alive().reverse()) while (w.work());
    expect(await answers).toEqual(['probe', 'fog', 'probe', 'shore'].map((to) => ({ to })));
  });

  it('grows where more workers are faster', () => {
    const pool = open('', 4);
    expect(alive()).toHaveLength(2);
    load(pool, (n) => 20 * n, () => store.get('workers') === '4');
    expect(pool.size).toBe(4);
    expect(alive()).toHaveLength(4);
  });

  it('gives no tiles to a late worker before it is ready', () => {
    const pool = open('', 4);
    load(pool, (n) => 20 * n, () => FakeWorker.all.length > 2, () => {});
    const late = FakeWorker.all[2];
    for (let i = 0; i < 50; i++) pool.observe(1e6 + i * 17, 0, 40);
    expect(pool.size).toBe(2);
    expect(late.sent.map((m) => m.type)).toEqual(['atlas']);
    late.ready();
    expect(pool.capacity).toBeGreaterThan(0);
  });

  it('carries on with the workers it has when another cannot start', () => {
    const pool = open('', 4);
    load(pool, (n) => 20 * n, () => asked > 8000, (w) => w.fail());
    expect(pool.size).toBe(2);
    expect(alive()).toHaveLength(2);
    expect(FakeWorker.all).toHaveLength(3);
  });

  it('gives no work to the first workers either before they are ready', async () => {
    const pool = open('', 8, () => {});
    expect(pool.capacity).toBe(0);
    const answer = pool.probe([1, 0, 0], 5);
    for (let i = 0; i < 50; i++) pool.observe(i * 17, 0, 40);
    expect(FakeWorker.all).toHaveLength(6);
    expect(FakeWorker.all.flatMap((w) => w.sent.map((m) => m.type))).toEqual(Array(6).fill('atlas'));
    FakeWorker.all[3].ready();
    expect(pool.capacity).toBe(TileWorkerPool.DEPTH);
    FakeWorker.all[3].work();
    await answer;
  });

  it('replaces one of the first workers when it cannot start, and loses no tile', () => {
    const pool = open('', 8, (w, i) => (i === 2 ? w.fail() : w.ready()));
    expect(pool.size).toBe(5);
    load(pool, () => 60, () => asked > 3000);
    expect(FakeWorker.all[2].sent.map((m) => m.type)).toEqual(['atlas']);
    expect(FakeWorker.all.length).toBeGreaterThan(6);
  });

  it('tries again when no worker can start, and says so when that does not help', () => {
    vi.useFakeTimers();
    try {
      let failed = 0;
      const pool = open('', 8, (w) => w.fail());
      pool.onFail = () => failed++;
      expect(alive()).toHaveLength(0);
      vi.advanceTimersByTime(600);
      expect(alive()).toHaveLength(1);
      alive()[0].ready();
      expect(pool.size).toBe(1);
      pool.observe(17, 0, 40);
      expect(alive()).toHaveLength(2);
      pool.dispose();

      const dead = open('', 8, (w) => w.fail());
      dead.onFail = () => failed++;
      for (let s = 0; s < 60; s++) {
        vi.advanceTimersByTime(1000);
        for (const w of alive()) w.fail();
      }
      expect(failed).toBe(1);
      expect(vi.getTimerCount()).toBe(0);

      const closed = open('', 8, (w) => w.fail());
      closed.dispose();
      vi.advanceTimersByTime(60_000);
      expect(alive()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses exactly the count given in the address, and keeps it to that visit', () => {
    const pool = open('?inspect&workers=3');
    load(pool, () => 60, () => asked > 5000);
    expect(alive()).toHaveLength(3);
    expect(store.size).toBe(0);
    pool.dispose();
    expect(alive()).toHaveLength(0);
  });

  it('ignores a saved count that makes no sense', () => {
    for (const [saved, size] of [['', 6], ['x', 6], ['-2', 6], ['0', 6], ['500', 8], ['5', 4]] as const) {
      store.set('workers', saved);
      expect(open().size).toBe(size);
    }
  });
});
