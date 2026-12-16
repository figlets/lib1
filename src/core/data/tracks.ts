// Time-indexed data primitives. Each is a `Resource`: it has a label, a load state (with
// progress) that the UI shows, and loads lazily. Times are seconds in the session time base.

export type LoadStatus = "idle" | "loading" | "ready" | "error" | "absent";
export type LoadState = { status: LoadStatus; progress?: number; bytes?: number; error?: string };

export abstract class Resource {
  state: LoadState = { status: "idle" };
  /** shown instead of "not recorded in this session" when the resource is absent */
  absentNote?: string;
  /** what it is doing / where the data came from, e.g. "computing in your browser" (shown in loading UI) */
  detail?: string;
  private ls = new Set<(r: Resource) => void>();
  private loading: Promise<void> | null = null;
  constructor(readonly id: string, readonly label: string, readonly group = "data") {}

  get ready() { return this.state.status === "ready"; }
  setState(s: Partial<LoadState>) { this.state = { ...this.state, ...s }; for (const f of this.ls) f(this); }
  onChange(f: (r: Resource) => void) { this.ls.add(f); return () => this.ls.delete(f); }

  /** Idempotent: starts loading once, later calls return the same promise. */
  load(): Promise<void> {
    this.loading ??= (async () => {
      this.setState({ status: "loading", progress: 0 });
      try {
        const found = await this.doLoad();
        this.setState(found === false ? { status: "absent", progress: 1 } : { status: "ready", progress: 1 });
      } catch (e) {
        console.warn(`[${this.id}]`, e);
        this.setState({ status: "error", error: String((e as Error)?.message ?? e) });
      }
    })();
    return this.loading;
  }
  /** Forget the previous outcome and load again (e.g. after the conditions for loading changed). */
  reload(): Promise<void> {
    this.loading = null;
    this.setState({ status: "idle", progress: 0, error: undefined });
    return this.load();
  }
  /** Return false if the data does not exist for this session. */
  protected abstract doLoad(): Promise<void | boolean>;
}

/** Index of the last element <= x in a sorted array (-1 if none). */
export function bisectRight(a: ArrayLike<number>, x: number, lo = 0, hi = a.length): number {
  while (lo < hi) { const m = (lo + hi) >>> 1; if (a[m] <= x) lo = m + 1; else hi = m; }
  return lo - 1;
}
/** Index of the first element >= x. */
export function bisectLeft(a: ArrayLike<number>, x: number, lo = 0, hi = a.length): number {
  while (lo < hi) { const m = (lo + hi) >>> 1; if (a[m] < x) lo = m + 1; else hi = m; }
  return lo;
}

/** Point events (licks, valve openings, ...). */
export class Events extends Resource {
  times: Float64Array = new Float64Array(0);
  constructor(id: string, label: string, private loader: (r: Events) => Promise<Float64Array | undefined>, group?: string) { super(id, label, group); }
  protected async doLoad() {
    const t = await this.loader(this);
    if (!t) return false;
    this.times = t;
  }
  /** [i0, i1) of events with t0 < time <= t1 (what a playhead sweeping t0→t1 crossed). */
  crossed(t0: number, t1: number): [number, number] { return [bisectRight(this.times, t0) + 1, bisectRight(this.times, t1) + 1]; }
  /** [i0, i1) of events with t0 <= time < t1. */
  range(t0: number, t1: number): [number, number] { return [bisectLeft(this.times, t0), bisectLeft(this.times, t1)]; }
  /** Seconds since the most recent event at or before t (Infinity if none). */
  since(t: number) { const i = bisectRight(this.times, t); return i < 0 ? Infinity : t - this.times[i]; }
}

/** A table of intervals with arbitrary per-row columns (trials, epochs, ...). */
export class Intervals<C extends Record<string, ArrayLike<any>> = Record<string, ArrayLike<any>>> extends Resource {
  start: Float64Array = new Float64Array(0);
  stop: Float64Array = new Float64Array(0);
  cols = {} as C;
  constructor(id: string, label: string, private loader: (r: Intervals<C>) => Promise<{ start: Float64Array; stop: Float64Array; cols: C } | undefined>, group?: string) { super(id, label, group); }
  protected async doLoad() {
    const r = await this.loader(this);
    if (!r) return false;
    this.start = r.start; this.stop = r.stop; this.cols = r.cols;
  }
  get length() { return this.start.length; }
  /** Row whose [start, stop) contains t, or -1. */
  at(t: number): number { const i = bisectRight(this.start, t); return i >= 0 && t < this.stop[i] ? i : -1; }
  /** Last row starting at or before t (even if it already ended), or -1. */
  last(t: number): number { return bisectRight(this.start, t); }
}

/**
 * A scalar signal. Either regularly sampled (t0 + i/fs) or with explicit timestamps. Loads whole;
 * use `ChunkedSeries` for signals too large to fetch at once.
 */
export class Series extends Resource {
  data: Float32Array = new Float32Array(0);
  timestamps: Float64Array | null = null;
  t0 = 0;
  fs = 1;
  constructor(id: string, label: string, private loader: (r: Series) => Promise<{ data: Float32Array; timestamps?: Float64Array; t0?: number; fs?: number } | undefined>, group?: string) { super(id, label, group); }
  protected async doLoad() {
    const r = await this.loader(this);
    if (!r) return false;
    this.data = r.data; this.timestamps = r.timestamps ?? null; this.t0 = r.t0 ?? 0; this.fs = r.fs ?? 1;
  }
  /** Fractional sample index for time t. */
  index(t: number): number {
    const ts = this.timestamps;
    if (!ts) return (t - this.t0) * this.fs;
    const i = bisectRight(ts, t);
    if (i < 0) return -1;
    if (i >= ts.length - 1) return t > ts[ts.length - 1] ? ts.length : ts.length - 1;   // past the last sample: outside the data
    return i + (t - ts[i]) / (ts[i + 1] - ts[i]);
  }
  /** Linearly interpolated value at t (NaN outside the data or when not loaded). */
  value(t: number): number {
    const n = this.data.length; if (!n) return NaN;
    const x = this.index(t); if (x < 0 || x > n - 1) return NaN;
    const i = Math.floor(x), f = x - i, a = this.data[i], b = this.data[Math.min(n - 1, i + 1)];
    return a + (b - a) * f;
  }
  /** min/max envelope over [t0, t1] in `bins` bins (for drawing). */
  envelope(t0: number, t1: number, bins: number, out = new Float32Array(bins * 2)): Float32Array {
    out.fill(NaN);
    const n = this.data.length; if (!n) return out;
    const i0 = Math.max(0, Math.floor(this.index(t0))), i1 = Math.min(n - 1, Math.ceil(this.index(t1)));
    if (i1 < i0) return out;
    const span = t1 - t0;
    const ts = this.timestamps;
    const stride = Math.max(1, Math.floor((i1 - i0) / (bins * 8))); // sample sparsely when very dense
    for (let i = i0; i <= i1; i += stride) {
      const t = ts ? ts[i] : this.t0 + i / this.fs, v = this.data[i];
      if (v !== v) continue;
      const b = Math.floor(((t - t0) / span) * bins); if (b < 0 || b >= bins) continue;
      const lo = out[2 * b], hi = out[2 * b + 1];
      if (!(lo <= v)) out[2 * b] = v; if (!(hi >= v)) out[2 * b + 1] = v;
    }
    return out;
  }
}

/**
 * A long, regularly sampled signal fetched in chunks around the playhead (e.g. a 1 kHz wheel
 * trace over 95 minutes). `value(t)` is NaN where the chunk has not arrived; call `want(t0, t1)`
 * each frame with the time span that should be resident.
 */
export class ChunkedSeries extends Resource {
  t0 = 0; fs = 1; n = 0; chunk = 1;
  private chunks = new Map<number, Float32Array>();
  private inflight = new Set<number>();
  /** coarse min/max per chunk-slice (filled as chunks load), for overviews */
  overview: Float32Array = new Float32Array(0);
  overviewBins = 0;
  private ls2 = new Set<() => void>();

  constructor(
    id: string, label: string,
    private meta: () => Promise<{ t0: number; fs: number; n: number; chunk: number } | undefined>,
    private fetchChunk: (k: number, s0: number, s1: number, onProgress: (f: number) => void) => Promise<Float32Array>,
    readonly maxChunks = 6, group?: string,
  ) { super(id, label, group); }

  protected async doLoad() {
    const m = await this.meta();
    if (!m) return false;
    Object.assign(this, m);
    this.overviewBins = Math.ceil(this.nChunks) * 256;
    this.overview = new Float32Array(this.overviewBins * 2).fill(NaN);
  }
  get nChunks() { return Math.ceil(this.n / this.chunk); }
  get t1() { return this.t0 + this.n / this.fs; }
  onChunk(f: () => void) { this.ls2.add(f); return () => this.ls2.delete(f); }
  loadedChunks() { return [...this.chunks.keys()]; }
  pending() { return this.inflight.size; }

  want(t0: number, t1: number) {
    if (!this.ready) return;
    const k0 = Math.max(0, Math.floor(((t0 - this.t0) * this.fs) / this.chunk));
    const k1 = Math.min(this.nChunks - 1, Math.floor(((t1 - this.t0) * this.fs) / this.chunk));
    for (let k = k0; k <= k1; k++) {
      const c = this.chunks.get(k);
      if (c) { this.chunks.delete(k); this.chunks.set(k, c); continue; }
      if (this.inflight.has(k)) continue;
      this.inflight.add(k);
      const s0 = k * this.chunk, s1 = Math.min(this.n, s0 + this.chunk);
      this.setState({ progress: 0 });
      this.fetchChunk(k, s0, s1, (f) => this.setState({ progress: f }))
        .then((d) => {
          this.chunks.set(k, d);
          while (this.chunks.size > this.maxChunks) this.chunks.delete(this.chunks.keys().next().value!);
          this.summarize(k, d);
          for (const f of this.ls2) f();
        })
        .catch((e) => console.warn(`[${this.id}] chunk ${k}`, e))
        .finally(() => { this.inflight.delete(k); this.setState({ progress: 1 }); });
    }
  }
  has(t: number) { return this.chunks.has(Math.floor(((t - this.t0) * this.fs) / this.chunk)); }
  value(t: number): number {
    const x = (t - this.t0) * this.fs; if (x < 0 || x > this.n - 1) return NaN;
    const i = Math.floor(x), k = Math.floor(i / this.chunk), c = this.chunks.get(k);
    if (!c) return NaN;
    const j = i - k * this.chunk, a = c[j];
    const b = j + 1 < c.length ? c[j + 1] : this.chunks.get(k + 1)?.[0] ?? a;
    return a + (b - a) * (x - i);
  }
  /** Raw samples s0..s1 if resident (for drawing a window), else null. */
  envelope(t0: number, t1: number, bins: number, out = new Float32Array(bins * 2)): Float32Array {
    out.fill(NaN);
    const span = t1 - t0, i0 = Math.max(0, Math.floor((t0 - this.t0) * this.fs)), i1 = Math.min(this.n - 1, Math.ceil((t1 - this.t0) * this.fs));
    const stride = Math.max(1, Math.floor((i1 - i0) / (bins * 8)));
    for (let i = i0; i <= i1; i += stride) {
      const k = Math.floor(i / this.chunk), c = this.chunks.get(k); if (!c) { i = (k + 1) * this.chunk - stride; continue; }
      const v = c[i - k * this.chunk], b = Math.floor((((this.t0 + i / this.fs) - t0) / span) * bins);
      if (b < 0 || b >= bins || v !== v) continue;
      if (!(out[2 * b] <= v)) out[2 * b] = v; if (!(out[2 * b + 1] >= v)) out[2 * b + 1] = v;
    }
    return out;
  }
  private summarize(k: number, d: Float32Array) {
    const per = this.chunk / 256;
    for (let b = 0; b < 256; b++) {
      let lo = Infinity, hi = -Infinity;
      const j0 = Math.floor(b * per), j1 = Math.min(d.length, Math.floor((b + 1) * per));
      for (let j = j0; j < j1; j++) { const v = d[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
      if (j1 > j0) { this.overview[2 * (k * 256 + b)] = lo; this.overview[2 * (k * 256 + b) + 1] = hi; }
    }
  }
}

/**
 * A few chosen channels of a long multi-channel recording (e.g. 4 of 160 LFP channels), fetched in
 * chunks around the playhead. Choose the channels with `setChannels()` (column indices); chunks
 * are cached per set of channels. `labels` names each column (e.g. its shank).
 */
export class ChunkedChannels extends Resource {
  t0 = 0; fs = 1; n = 0; chunk = 1; nChannels = 0;
  labels: string[] = [];
  channels: number[] = [];
  private chunks = new Map<string, Float32Array[]>();
  private inflight = new Set<string>();
  private ls2 = new Set<() => void>();
  constructor(
    id: string, label: string,
    private meta: () => Promise<{ t0: number; fs: number; n: number; chunk: number; nChannels: number; labels?: string[] } | undefined>,
    private fetchChunk: (s0: number, s1: number, cols: number[], onProgress: (f: number) => void) => Promise<Float32Array>,
    readonly maxChunks = 8, group?: string,
  ) { super(id, label, group); }
  protected async doLoad() {
    const m = await this.meta(); if (!m) return false;
    this.t0 = m.t0; this.fs = m.fs; this.n = m.n; this.chunk = m.chunk; this.nChannels = m.nChannels;
    this.labels = m.labels ?? Array.from({ length: m.nChannels }, (_, i) => `ch ${i}`);
  }
  get nChunks() { return Math.ceil(this.n / this.chunk); }
  onChunk(f: () => void) { this.ls2.add(f); return () => this.ls2.delete(f); }
  pending() { return this.inflight.size; }
  setChannels(cols: number[]) { this.channels = cols.filter((c) => c >= 0 && c < this.nChannels); for (const f of this.ls2) f(); }
  private key(k: number) { return `${k}|${this.channels.join(",")}`; }
  /** chunk index of time t */
  chunkAt(t: number) { return Math.floor(((t - this.t0) * this.fs) / this.chunk); }
  /** samples of the active channels for chunk k (one array per channel), if loaded */
  get(k: number) { const c = this.chunks.get(this.key(k)); if (c) { this.chunks.delete(this.key(k)); this.chunks.set(this.key(k), c); } return c; }
  want(t0: number, t1: number) {
    if (!this.ready || !this.channels.length) return;
    const k0 = Math.max(0, this.chunkAt(t0)), k1 = Math.min(this.nChunks - 1, this.chunkAt(t1));
    for (let k = k0; k <= k1; k++) {
      const key = this.key(k);
      if (this.chunks.has(key) || this.inflight.has(key)) continue;
      this.inflight.add(key);
      const cols = this.channels.slice(), s0 = k * this.chunk, s1 = Math.min(this.n, s0 + this.chunk);
      this.setState({ progress: 0 });
      this.fetchChunk(s0, s1, cols, (f) => this.setState({ progress: f }))
        .then((v) => {
          const m = s1 - s0;
          this.chunks.set(key, cols.map((_, j) => v.subarray(j * m, (j + 1) * m)));
          while (this.chunks.size > this.maxChunks) this.chunks.delete(this.chunks.keys().next().value!);
          for (const f of this.ls2) f();
        })
        .catch((e) => console.warn(`[${this.id}] chunk ${k}`, e))
        .finally(() => { this.inflight.delete(key); this.setState({ progress: 1 }); });
    }
  }
}
