// One probe's voltage streamed for the probe view: by default the raw AP band (30 kHz × 384
// channels) from the session's raw NWB file, as in IBL; a SignalSpec can point it at any
// ElectricalSeries instead (e.g. the LFP of one shank, in the main file). Chunks are read and
// filtered (high-/low-/band-pass, common median reference) in the data workers, cached, and
// prefetched by priority around the playhead. The sample clock is aligned to the session with the
// series' own timestamps (first and last sample, which also corrects drift) or its starting time and rate.
import { Resource } from "../../core/index";
import { RemoteH5, resolveAsset } from "../../nwb/index";

/** Where a probe's signal lives. */
export type SignalSpec = {
  /** what it is, for labels and messages (e.g. "Raw voltage", "LFP") */
  label: string;
  /** open the file holding it (null: this session has none) */
  open: () => Promise<RemoteH5 | null>;
  /** the series for a probe, and which of its columns are this probe's channels (all if omitted); null if none */
  series: (h5: RemoteH5, probe: string) => Promise<{ path: string; cols?: number[] } | null>;
  /** the filter choices offered (value → high-pass / low-pass in Hz, 0 = off) and the default */
  filters?: { value: string; label: string; hp: number; lp: number }[];
  defaultFilter?: string;
  /** whether common median referencing is offered (it suits many channels on one probe) */
  car?: boolean;
  /** longest look-ahead for the traces (ms); default 1000 */
  maxWindowMs?: number;
  /** playback rate to drop to when the signal is switched on (default 0.1) */
  playRate?: number;
  /** display defaults that suit the signal: colour scale (µV), trace height, look-ahead (ms) */
  display?: { scale?: number; traceHeight?: number; windowMs?: number };
};

/** IBL-style raw AP band: `ElectricalSeries<probe>AP` in the session's raw NWB asset. */
export function rawApSpec(rawAsset: () => Promise<string | undefined>, dandiset: string): SignalSpec {
  return {
    label: "Raw voltage",
    // each probe opens the file with its own workers (each streams ~3 MB/s)
    open: async () => {
      const id = await rawAsset(); if (!id) return null;
      const a = await resolveAsset(dandiset, id);
      const h5 = new RemoteH5(a.url, a.size, Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 2)));
      await h5.opened; return h5;
    },
    series: async (h5, probe) => {
      const names = (await h5.keys("/acquisition")).filter((k) => /^ElectricalSeries.*AP$/.test(k));
      const want = `ElectricalSeries${probe}AP`;
      return names.includes(want) ? { path: `/acquisition/${want}` } : null;
    },
    filters: [{ value: "0", label: "off", hp: 0, lp: 0 }, { value: "150", label: "150 Hz", hp: 150, lp: 0 }, { value: "300", label: "300 Hz", hp: 300, lp: 0 }, { value: "600", label: "600 Hz", hp: 600, lp: 0 }],
    defaultFilter: "300", car: true, maxWindowMs: 1000, playRate: 0.1,
  };
}

export type RawChannel = { index: number; x: number; y: number; region: string; beryl: string; /** electrodes-table row */ row?: number };

const dec = (v: any) => (v instanceof Uint8Array ? new TextDecoder().decode(v) : String(v ?? ""));

export class RawProbeSource extends Resource {
  h5: RemoteH5 | null = null;
  probe = "";
  series = "";
  nSamples = 0;
  nChannels = 0;
  chunkRows = 13020;
  uVPerCount = 2.34375;
  /** session time of sample 0, and samples per second of session time */
  t0 = 0;
  fs = 30000;
  channels: RawChannel[] = [];
  hp = 300;
  lp = 0;
  car = true;
  /** the series' columns read for this probe (undefined: all) */
  cols: number[] | undefined;
  /** nominal sampling rate of the series (the filter design uses it) */
  nominalFs = 30000;
  private cache = new Map<string, Int16Array>();
  private inflight = new Set<string>();
  private queue: number[] = [];
  private gen = 0;
  maxCached = 24;
  private bytesRecent: { t: number; b: number }[] = [];
  onChunk: ((k: number) => void) | null = null;

  constructor(readonly spec: SignalSpec, probe: string) {
    super(`signal-${probe}`, `${spec.label} (${probe})`, "ephys");
    this.probe = probe;
  }

  protected async doLoad() {
    this.h5 = await this.spec.open();
    if (!this.h5) return false;
    this.setState({ progress: 0.1 });
    const where = await this.spec.series(this.h5, this.probe);
    if (!where) return false;
    await this.selectSeries(where.path, where.cols);
  }

  /** Read the series' layout and clock alignment. */
  private async selectSeries(path: string, cols?: number[]) {
    const h5 = this.h5!;
    this.series = path; this.cols = cols;
    this.gen++; this.cache.clear(); this.inflight.clear(); this.queue = [];
    const d = await h5.info(`${this.series}/data`, 0);
    this.nSamples = d?.shape?.[0] ?? 0; this.nChannels = cols?.length ?? d?.shape?.[1] ?? 0; this.chunkRows = d?.chunks?.[0] ?? 13020;
    this.uVPerCount = Number(d?.attrs?.conversion ?? 2.34375e-6) * 1e6;
    const r = (p: string) => h5.tryRead(p, { priority: 0 });
    const E = "/general/extracellular_ephys/electrodes", L = "/general/localization/ElectrodesIBLBregma";
    const [rows, relX, relY, loc, region, beryl] = await Promise.all([r(`${this.series}/electrodes`), r(`${E}/rel_x`), r(`${E}/rel_y`), r(`${E}/location`), r(`${L}/brain_region`), r(`${L}/beryl_location`)]);
    const all = Array.from((rows ?? []) as ArrayLike<number>, Number), picked = cols ? cols.map((c) => all[c] ?? c) : all;
    this.channels = picked.map((row, i) => ({
      index: i, row, x: Number(relX?.[row] ?? 0), y: Number(relY?.[row] ?? i * 10),
      region: dec(region?.[row] ?? loc?.[row]), beryl: dec(beryl?.[row] ?? loc?.[row]),
    }));
    this.setState({ progress: 0.4 });
    // clock alignment: first and last sample timestamps (each costs one timestamps chunk)
    const tsPath = `${this.series}/timestamps`;
    const [a, b] = await Promise.all([
      h5.read(tsPath, { slice: [0, 1], priority: 0 }).then((x) => Number((x.value as any)[0])).catch(() => NaN),
      h5.read(tsPath, { slice: [this.nSamples - 1, this.nSamples], priority: 0 }).then((x) => Number((x.value as any)[0])).catch(() => NaN),
    ]);
    // nominal rate (filter design) from starting_time's rate attribute when there is one
    const st = await h5.info(`${this.series}/starting_time`, 0).catch(() => null);
    const rate = Number(st?.attrs?.rate ?? 0);
    this.nominalFs = rate > 0 ? rate : 30000;
    if (a === a && b === b && b > a) { this.t0 = a; this.fs = (this.nSamples - 1) / (b - a); }
    else if (rate > 0) { this.t0 = Number(await h5.tryRead(`${this.series}/starting_time`, { priority: 0 }) ?? 0); this.fs = rate; }
    else { this.t0 = 0; this.fs = 30000; }
  }

  /** sample index (fractional) for session time t, and back */
  sampleAt(t: number) { return (t - this.t0) * this.fs; }
  timeAt(s: number) { return this.t0 + s / this.fs; }
  get nChunks() { return Math.ceil(this.nSamples / this.chunkRows); }

  setFilter(hp: number, car: boolean, lp = 0) { this.hp = hp; this.lp = lp; this.car = car; this.gen++; this.cache.clear(); this.inflight.clear(); this.queue = []; }
  private key(k: number) { return `${this.probe}|${k}|${this.hp}|${this.lp}|${this.car ? 1 : 0}`; }
  chunk(k: number): Int16Array | undefined {
    const key = this.key(k), c = this.cache.get(key);
    if (c) { this.cache.delete(key); this.cache.set(key, c); }
    return c;
  }
  has(k: number) { return this.cache.has(this.key(k)); }
  get pending() { return this.inflight.size + this.queue.length; }
  throughputMBs() {
    const now = performance.now();
    this.bytesRecent = this.bytesRecent.filter((e) => now - e.t < 5000);
    return this.bytesRecent.reduce((s, e) => s + e.b, 0) / 5 / 1e6;
  }

  /** Ask for chunks in priority order (first = most urgent); replaces the previous wish list. */
  want(ks: number[]) {
    if (!this.ready) return;
    this.queue = ks.filter((k) => k >= 0 && k < this.nChunks && !this.cache.has(this.key(k)) && !this.inflight.has(this.key(k)));
    this.pump();
  }
  private pump() {
    const h5 = this.h5; if (!h5) return;
    while (this.queue.length && this.inflight.size < h5.concurrency) {
      const k = this.queue.shift()!, key = this.key(k), gen = this.gen;
      if (this.cache.has(key) || this.inflight.has(key)) continue;
      this.inflight.add(key);
      const s0 = k * this.chunkRows;
      h5.readEphys(`${this.series}/data`, s0, s0 + this.chunkRows, { hp: this.hp, lp: this.lp, car: this.car, fs: this.nominalFs, cols: this.cols, priority: 1 })
        .then((r) => {
          if (gen !== this.gen) return;
          this.cache.set(key, r.value);
          while (this.cache.size > this.maxCached) this.cache.delete(this.cache.keys().next().value!);
          this.bytesRecent.push({ t: performance.now(), b: r.bytes });
          this.onChunk?.(k);
        })
        .catch((e) => console.warn("raw chunk failed", k, e))
        .finally(() => { this.inflight.delete(key); this.pump(); });
    }
  }

  /** Copy samples s0..s1 (inclusive, clamped) into dst (rows × channels, counts); false if missing. */
  gather(s0: number, s1: number, dst: Float32Array): boolean {
    const C = this.nChannels, R = this.chunkRows, N = this.nSamples;
    for (let s = s0; s <= s1; ) {
      const sc = Math.max(0, Math.min(N - 1, s)), k = Math.floor(sc / R), blk = this.chunk(k);
      if (!blk) return false;
      const off = sc - k * R;
      if (sc !== s) { dst.set(blk.subarray(off * C, off * C + C), (s - s0) * C); s++; continue; }
      const cnt = Math.max(1, Math.min(s1 - s + 1, blk.length / C - off));
      dst.set(blk.subarray(off * C, (off + cnt) * C), (s - s0) * C);
      s += cnt;
    }
    return true;
  }
}
