/** Finds how many workers serve this device best, by timing real loads.
 *
 *  More workers are not always faster. They share a few fast cores with the page and the
 *  browser's own graphics process, and finished tiles still have to be drawn. Where the gain
 *  ends depends on the processor, the browser and whether the device is saving power, and
 *  none of that can be asked for. So two neighbouring counts take turns while views load, and
 *  what counts is tiles reaching the screen per second. Fewer workers win a near tie: each
 *  one holds its own 20 MB copy of the planet and takes time from drawing. */

/** Counts worth telling apart. Closer neighbours differ by less than the timings do. */
const STEPS = [1, 2, 3, 4, 6, 8];
/** The larger count has to load at least this much faster to be worth it (as a logarithm). */
const WORTH = Math.log(1.06);
/** A turn is timed for at least this long and this many tiles, … */
const TURN_MS = 900;
const TURN_TILES = 30;
/** … after a start that is not timed, in which tiles of the turn before still arrive. */
const LEAD_MS = 350;
/** New workers run slowly until the browser has optimised their code. */
const WARM_UP_MS = 1500;
/** A longer gap between frames means a hidden page or a sleeping device. */
const AWAY_MS = 1000;
/** Views differ, so two turns in a row differ by some 20% even with the same count (measured
 *  in Firefox and Safari's engine). A few pairs that happen to agree prove less than they seem. */
const NOISE = 0.2;
const MIN_PAIRS = 4;
const MAX_PAIRS = 30;
/** Tiles to load before checking a settled count again; doubles while the answer holds. */
const REST = 6000;
const MAX_REST = 48_000;

export class PoolTuner {
  /** Workers that should get tiles at the moment. */
  count: number;
  /** The best count found so far. */
  best: number;
  private readonly steps: number[];
  /** Position in `steps` of the smaller of the two counts being compared, or -1. */
  private low = -1;
  /** Speed that the best count gives up against larger ones, so that small losses do not
   *  add up on the way down. */
  private spent = 0;
  /** The count this round of comparisons began with. */
  private started: number;
  private turn = 0;
  private lead = 0;
  private time = 0;
  private tiles = 0;
  private lastRate = 0;
  private readonly gains: number[] = [];
  private resting = 0;
  private rest = REST;
  private last = -1;
  private demand = false;

  /** `known` says that `start` was measured before, so it can wait to be checked again.
   *  `onBest` hears the outcome of every comparison. */
  constructor(max: number, start: number, known = false, private readonly onBest: (count: number) => void = () => {}) {
    this.steps = STEPS.filter((n) => n <= Math.max(1, max));
    this.started = this.best = this.count = this.steps.filter((n) => n <= start).pop() ?? 1;
    if (!known) this.check();
  }

  /** True while no comparison is running. */
  get settled(): boolean {
    return this.low < 0;
  }

  /** The most workers needed until the current comparison ends. */
  get needed(): number {
    return this.low < 0 ? this.best : this.steps[this.low + 1];
  }

  /** Call every frame: tiles that reached the screen since the last call, and how many the
   *  view still lacks. `available` is the number of workers able to work. */
  observe(now: number, taken: number, missing: number, available: number): void {
    const ms = now - this.last;
    const timed = this.demand && ms > 0;
    this.last = now;
    // Time counts only while there is work for the larger count, whichever has its turn.
    // Otherwise a slow pan, which any count can follow, would make them look equal.
    this.demand = missing >= this.needed && available >= this.needed;
    if (this.low < 0) {
      this.resting += taken;
      if (this.resting >= this.rest) this.check();
      return;
    }
    if (ms > AWAY_MS) this.beginTurn(Math.max(LEAD_MS, this.lead));
    else if (timed) {
      if (this.lead > 0) this.lead -= ms;
      else {
        this.time += ms;
        this.tiles += taken;
        if (this.time >= TURN_MS && this.tiles >= TURN_TILES) this.endTurn();
      }
    }
  }

  /** The larger count could not be had, so stay with the ones that work. */
  limit(count: number): void {
    while (this.steps.length > 1 && this.steps[this.steps.length - 1] > count) this.steps.pop();
    this.best = Math.min(this.best, this.steps[this.steps.length - 1]);
    if (this.low >= 0 && this.low + 1 >= this.steps.length) this.check();
  }

  /** Starts a round of comparisons: first with more workers, then, unless that helped, with
   *  fewer. Looking up first shows how much speed the best count already gives up. */
  private check(): void {
    this.started = this.best;
    this.spent = 0;
    if (this.steps.length < 2) this.settle();
    else this.compare(Math.min(this.steps.indexOf(this.best), this.steps.length - 2));
  }

  private compare(low: number): void {
    this.low = low;
    this.gains.length = 0;
    this.turn = 0;
    this.beginTurn(WARM_UP_MS);
  }

  /** Turns run more, fewer, fewer, more, …, so that a steady drift cancels out. */
  private beginTurn(lead: number): void {
    const more = this.turn % 4 === 0 || this.turn % 4 === 3;
    this.count = this.steps[this.low + (more ? 1 : 0)];
    this.lead = lead;
    this.time = this.tiles = 0;
  }

  private endTurn(): void {
    const rate = this.tiles / this.time;
    if (this.turn % 2 === 0) this.lastRate = rate;
    else {
      const gain = Math.log(rate / this.lastRate);
      this.gains.push(this.turn % 4 === 3 ? gain : -gain);
      if (this.decide()) return;
    }
    this.turn++;
    this.beginTurn(LEAD_MS);
  }

  /** Ends the comparison once the result is clear, or close enough not to matter. */
  private decide(): boolean {
    if (this.gains.length < MIN_PAIRS) return false;
    const g = [...this.gains].sort((a, b) => a - b);
    // One stall can ruin a pair, so the extremes do not count once there are enough.
    if (g.length > MIN_PAIRS) {
      g.pop();
      g.shift();
    }
    const mean = g.reduce((a, b) => a + b) / g.length;
    const spread = Math.sqrt(g.reduce((a, b) => a + (b - mean) ** 2, 0) / (g.length - 1));
    const error = Math.max(NOISE, spread) / Math.sqrt(g.length);
    const worth = WORTH - this.spent;
    if (Math.abs(mean - worth) < 1.5 * error && this.gains.length < MAX_PAIRS) return false;

    const { low, steps } = this;
    const more = mean > worth;
    const climbing = this.best === steps[low];
    this.best = steps[more ? low + 1 : low];
    if (!more) this.spent += Math.max(0, mean);
    this.onBest(this.best);
    if (more && climbing && low + 2 < steps.length) this.compare(low + 1);
    else if (!more && this.best <= this.started && low > 0) this.compare(low - 1);
    else this.settle();
    return true;
  }

  private settle(): void {
    this.low = -1;
    this.count = this.best;
    this.rest = this.best === this.started ? Math.min(MAX_REST, this.rest * 2) : REST;
    this.resting = 0;
  }
}
