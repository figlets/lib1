// Spike trains re-sorted by time into chunk files. The files can live at a URL (e.g. a shared
// derived-data cache) or in memory (just computed in the browser). The format is generic:
//   <base>/manifest.json   { units: [...], chunkSeconds, nChunks, t1, rateBinSeconds, nRateBins, nSpikes }
//   <base>/spikes/<k>.bin  uint32 n, float32[n] (time - k*chunkSeconds), uint16[n] unit index
//   <base>/rates.bin       uint8[nUnits*nRateBins] spike counts per unit per bin
// Chunks around the playhead are fetched on demand; the per-unit rate matrix gives a cheap
// whole-session overview. A second set (e.g. more units of the same recording) can be attached:
// its units then follow this set's (unit index = this set's unit count + its own index) and every
// accessor below covers both.
import { Resource } from "../core/index";

export type SpikeManifest = {
  version: number; units: number[]; nSpikes: number; chunkSeconds: number; nChunks: number; t1: number;
  rateBinSeconds: number; nRateBins: number; [k: string]: any;
};
export type SpikeChunk = { t0: number; times: Float32Array; units: Uint16Array };
/** Where the files are: under a URL base, or already in memory (path → bytes). */
export type SpikeSource = { baseUrl: string } | { files: Map<string, Uint8Array> };
/** Resolves the source when the resource loads (may compute it; may report progress on `r`). */
export type SpikeLocator = (r: ChunkedSpikes) => Promise<SpikeSource | null>;

export class ChunkedSpikes extends Resource {
  manifest!: SpikeManifest;
  private ownRates: Uint8Array | null = null;
  private extra: { s: ChunkedSpikes; off: number; rates: Uint8Array | null; unsub: () => void } | null = null;
  private chunks = new Map<number, SpikeChunk>();
  private inflight = new Set<number>();
  private ls2 = new Set<(k: number) => void>();
  maxChunks = 40;

  source: SpikeSource | null = null;
  /** bytes fetched from the source URL so far (manifest, rates, chunks) */
  bytesFetched = 0;
  private locate: SpikeLocator;

  /** `source`: a URL base (string) or a locator that finds or computes the files. */
  constructor(id: string, label: string, source: string | SpikeLocator, group?: string) {
    super(id, label, group);
    this.locate = typeof source === "string" ? async () => ({ baseUrl: source }) : source;
  }

  /** Bytes of one file of the set (null if missing). */
  private async file(path: string): Promise<ArrayBuffer | null> {
    const S = this.source; if (!S) return null;
    if ("files" in S) { const b = S.files.get(path); return b ? (b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer) : null; }
    const r = await fetch(`${S.baseUrl}/${path}`);
    if (!r.ok || (r.headers.get("content-type") ?? "").includes("html")) return null;
    const b = await r.arrayBuffer(); this.bytesFetched += b.byteLength;
    return b;
  }

  protected async doLoad() {
    this.source = await this.locate(this);
    const m = await this.file("manifest.json");
    if (!m) return false;
    this.manifest = JSON.parse(new TextDecoder().decode(m));
    // the rate matrix is small (≈ units × minutes); load it with the manifest
    const rr = await this.file("rates.bin");
    if (rr) this.ownRates = new Uint8Array(rr);
  }

  /**
   * Merge another (loaded) set's units after this set's, or detach it with null. The other set must
   * use the same rate binning; its rate rows are fitted to this set's number of bins.
   */
  attach(s: ChunkedSpikes | null) {
    this.extra?.unsub(); this.extra = null;
    if (!s || !s.ready || !this.ready || s === this) return;
    const off = this.manifest.units.length, nb = this.manifest.nRateBins, nb2 = s.manifest.nRateBins, n2 = s.manifest.units.length;
    let rates: Uint8Array | null = null;
    if (this.ownRates && s.ownRates) {
      rates = new Uint8Array((off + n2) * nb);
      rates.set(this.ownRates.subarray(0, off * nb));
      for (let u = 0; u < n2; u++) rates.set(s.ownRates.subarray(u * nb2, u * nb2 + Math.min(nb, nb2)), (off + u) * nb);
    }
    this.extra = { s, off, rates, unsub: s.onChunk((k) => { for (const f of this.ls2) f(k); }) };
  }
  /** the attached set, if any */
  get attached(): ChunkedSpikes | null { return this.extra?.s ?? null; }
  /** per-unit spike counts per rate bin (units of an attached set follow this set's) */
  get rates(): Uint8Array | null { return this.extra?.rates ?? this.ownRates; }
  get nUnits(): number { return (this.manifest?.units.length ?? 0) + (this.extra?.s.nUnits ?? 0); }
  /** the source unit ids (e.g. NWB unit rows) of every unit index, attached set included */
  get unitIds(): number[] { return this.ready ? [...this.manifest.units, ...(this.extra?.s.manifest.units ?? [])] : []; }
  /** total spike count, attached set included */
  get nSpikes() { return (this.manifest?.nSpikes ?? 0) + (this.extra?.s.manifest.nSpikes ?? 0); }
  onChunk(f: (k: number) => void) { this.ls2.add(f); return () => this.ls2.delete(f); }
  pending(): number { return this.inflight.size + (this.extra?.s.pending() ?? 0); }

  /** Make sure the chunks covering [t0, t1] are resident (or on their way). */
  want(t0: number, t1: number) {
    if (!this.ready) return;
    this.extra?.s.want(t0, t1);
    const M = this.manifest, cs = M.chunkSeconds;
    const k0 = Math.max(0, Math.floor(t0 / cs)), k1 = Math.min(M.nChunks - 1, Math.floor(t1 / cs));
    for (let k = k0; k <= k1; k++) {
      const c = this.chunks.get(k);
      if (c) { this.chunks.delete(k); this.chunks.set(k, c); continue; }
      if (this.inflight.has(k)) continue;
      this.inflight.add(k);
      this.file(`spikes/${k}.bin`)
        .then((buf) => {
          if (!buf) throw new Error(`chunk ${k} missing`);
          const n = new DataView(buf).getUint32(0, true);
          this.chunks.set(k, { t0: k * cs, times: new Float32Array(buf, 4, n), units: new Uint16Array(buf, 4 + 4 * n, n) });
          while (this.chunks.size > this.maxChunks) this.chunks.delete(this.chunks.keys().next().value!);
          for (const f of this.ls2) f(k);
        })
        .catch((e) => console.warn(`[${this.id}]`, e))
        .finally(() => this.inflight.delete(k));
    }
  }
  /** Is every chunk covering [t0, t1] resident? */
  has(t0: number, t1: number) {
    if (!this.ready) return false;
    if (this.extra && !this.extra.s.has(t0, t1)) return false;
    const cs = this.manifest.chunkSeconds;
    for (let k = Math.max(0, Math.floor(t0 / cs)); k <= Math.min(this.manifest.nChunks - 1, Math.floor(t1 / cs)); k++) if (!this.chunks.has(k)) return false;
    return true;
  }
  /**
   * Call f(time, unit) for every resident spike with t0 < time <= t1 (or t0 <= time < t1 with
   * `halfOpenLeft` false). Returns the number of spikes visited.
   */
  forEach(t0: number, t1: number, f: (time: number, unit: number) => void, crossed = true): number {
    if (!this.ready || t1 < t0) return 0;
    const cs = this.manifest.chunkSeconds;
    let n = 0;
    for (let k = Math.max(0, Math.floor(t0 / cs)); k <= Math.min(this.manifest.nChunks - 1, Math.floor(t1 / cs)); k++) {
      const c = this.chunks.get(k); if (!c) continue;
      const a = t0 - c.t0, b = t1 - c.t0, T = c.times;
      // binary search the first index past a
      let lo = 0, hi = T.length;
      while (lo < hi) { const m = (lo + hi) >>> 1; if (crossed ? T[m] <= a : T[m] < a) lo = m + 1; else hi = m; }
      for (let i = lo; i < T.length; i++) {
        const x = T[i];
        if (crossed ? x > b : x >= b) break;
        f(c.t0 + x, c.units[i]); n++;
      }
    }
    // an attached set's spikes follow (each set is in time order; the two are not interleaved)
    if (this.extra) { const off = this.extra.off; n += this.extra.s.forEach(t0, t1, (t, u) => f(t, u + off), crossed); }
    return n;
  }
  /** One chunk of this set (attached set not included): resident, or fetched without caching it. */
  async readChunk(k: number): Promise<SpikeChunk> {
    const c = this.chunks.get(k); if (c) return c;
    const buf = await this.file(`spikes/${k}.bin`);
    if (!buf) throw new Error(`chunk ${k} missing`);
    const n = new DataView(buf).getUint32(0, true), cs = this.manifest.chunkSeconds;
    return { t0: k * cs, times: new Float32Array(buf, 4, n), units: new Uint16Array(buf, 4 + 4 * n, n) };
  }
  /**
   * Visit every spike of this set (not an attached one) inside the given time intervals, chunk by
   * chunk in time order, fetching `concurrency` chunks at a time (without filling the playhead cache).
   * For analyses over the whole session, e.g. trial-aligned PSTHs of every unit.
   */
  async scan(intervals: [number, number][], f: (time: number, unit: number) => void, o: { concurrency?: number; onProgress?: (fraction: number) => void } = {}) {
    await this.load(); if (!this.ready) throw new Error("no spike data");
    const M = this.manifest, cs = M.chunkSeconds, need = new Set<number>();
    for (const [a, b] of intervals) for (let k = Math.max(0, Math.floor(a / cs)); k <= Math.min(M.nChunks - 1, Math.floor(b / cs)); k++) need.add(k);
    const ks = [...need].sort((a, b) => a - b), conc = o.concurrency ?? 6;
    const pending = new Map<number, Promise<SpikeChunk>>();
    let next = 0; const fill = () => { while (next < ks.length && pending.size < conc) { const k = ks[next++]; pending.set(k, this.readChunk(k)); } };
    for (let i = 0; i < ks.length; i++) {
      fill();
      const c = await pending.get(ks[i])!; pending.delete(ks[i]);
      for (let j = 0; j < c.times.length; j++) f(c.t0 + c.times[j], c.units[j]);
      o.onProgress?.((i + 1) / ks.length);
    }
    return ks.length;
  }
  /** Spike count of unit u in the rate bin containing t (from the overview matrix). */
  rateAt(u: number, t: number): number {
    const R = this.rates; if (!R) return 0;
    const M = this.manifest, b = Math.floor(t / M.rateBinSeconds);
    return b >= 0 && b < M.nRateBins ? R[u * M.nRateBins + b] / M.rateBinSeconds : 0;
  }
}
