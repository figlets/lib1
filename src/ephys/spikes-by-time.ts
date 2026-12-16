// spikes-by-time@1: re-sort an NWB units table's spike times (stored unit by unit) into
// time-ordered chunk files, computed in the browser. Same output as tools/preprocess_ibl_session.py:
//   manifest.json   units (NWB unit rows kept), chunking, rate binning
//   spikes/<k>.bin  uint32 n, float32[n] (time − k·chunkSeconds), uint16[n] unit index (padded to 4 bytes)
//   rates.bin       uint8[nUnits × nRateBins] spike counts per unit per second (clipped at 255)
// Which units go in is a UnitSet (see schema.ts): e.g. IBL keeps ibl_quality_score == 1 in the default
// set ("spikes-by-time") and the rest in a second set loaded on request ("spikes-by-time-other").
import type { RemoteH5 } from "../nwb/index";
import type { UnitSet } from "./schema";

export const VERSION = 1;
const CHUNK_S = 20;
const RATE_BIN_S = 1;

export type SpikesByTimeInput = {
  h5: RemoteH5; dandiset: string; dandisetVersion: string; session: string; processedAsset: string; sessionEnd: number;
  /** which units */
  set: UnitSet;
  /** the units table (default "units") */
  unitsPath?: string;
  onProgress?: (fraction: number, what: string) => void;
};

// yield to the event loop through a message channel: unlike setTimeout, it isn't throttled to once a
// second (or once a minute) when the tab is in the background, e.g. during a long batch job
const ch = typeof MessageChannel !== "undefined" ? new MessageChannel() : null, waiting: (() => void)[] = [];
if (ch) ch.port1.onmessage = () => waiting.shift()?.();
const tick = () => new Promise<void>((r) => { if (ch) { waiting.push(r); ch.port2.postMessage(0); } else setTimeout(r, 0); });

export async function computeSpikesByTime(o: SpikesByTimeInput): Promise<Map<string, Uint8Array>> {
  const { h5 } = o, prog = o.onProgress ?? (() => {});
  prog(0, "reading unit table");
  const U = o.unitsPath ?? "units", set = o.set;
  const [q, idxEnd] = await Promise.all([
    set.column ? h5.read(`${U}/${set.column}`, { priority: 2 }).then((r) => r.value as ArrayLike<any>) : Promise.resolve(null),
    h5.read(`${U}/spike_times_index`, { priority: 2 }).then((r) => Float64Array.from(r.value as ArrayLike<number>, Number)),
  ]);
  const keep: number[] = []; for (let u = 0; u < idxEnd.length; u++) if (!q || !set.keep || set.keep(q[u])) keep.push(u);
  const ranges = keep.map((u, j) => ({ a: u ? idxEnd[u - 1] : 0, b: idxEnd[u], j }));
  const inf = await h5.info(`${U}/spike_times`, 2);
  const n = inf?.shape?.[0] ?? 0, step = inf?.chunks?.[0] ?? 1_250_000;

  // read the spike-time column in its storage chunks (in parallel across the workers), keeping
  // only the spikes of kept units
  const blocks: { s0: number; parts: { t: Float64Array; j: number }[] }[] = [];
  let done = 0, kept = 0, tMax = 0;
  const reads: Promise<void>[] = [];
  for (let s0 = 0; s0 < n; s0 += step) {
    const s1 = Math.min(n, s0 + step), overl = ranges.filter((r) => r.a < s1 && r.b > s0);
    if (!overl.length) { done += s1 - s0; continue; }
    reads.push(h5.read(`${U}/spike_times`, { slice: [s0, s1], priority: 6 }).then((r) => {
      const block = r.value as Float64Array, parts: { t: Float64Array; j: number }[] = [];
      for (const rg of overl) {
        const t = block.slice(Math.max(rg.a, s0) - s0, Math.min(rg.b, s1) - s0);
        parts.push({ t, j: rg.j }); kept += t.length;
        if (t.length && t[t.length - 1] > tMax) tMax = t[t.length - 1];
      }
      blocks.push({ s0, parts });
      done += s1 - s0;
      prog(0.85 * (done / n), `reading spike times (${Math.round((done / n) * 100)}%)`);
    }));
  }
  await Promise.all(reads);
  // deterministic output: process blocks in file order (they arrive in completion order), and keep
  // equal spike times in that order when sorting (matches the Python writer's stable argsort)
  blocks.sort((a, b) => a.s0 - b.s0);

  // bucket into time chunks, then sort each chunk by time
  prog(0.86, "sorting spikes by time");
  const t1 = Math.max(o.sessionEnd, tMax), nChunks = Math.ceil(t1 / CHUNK_S), nBins = Math.ceil(t1 / RATE_BIN_S);
  const counts = new Uint32Array(nChunks), rates = new Uint32Array(keep.length * nBins);
  for (const b of blocks) for (const p of b.parts) for (let i = 0; i < p.t.length; i++) {
    const t = p.t[i];
    counts[Math.min(nChunks - 1, Math.floor(t / CHUNK_S))]++;
    rates[p.j * nBins + Math.min(nBins - 1, Math.floor(t / RATE_BIN_S))]++;
  }
  const bt = Array.from(counts, (c) => new Float64Array(c)), bu = Array.from(counts, (c) => new Uint16Array(c)), fill = new Uint32Array(nChunks);
  for (const b of blocks) for (const p of b.parts) for (let i = 0; i < p.t.length; i++) {
    const t = p.t[i], k = Math.min(nChunks - 1, Math.floor(t / CHUNK_S)), f = fill[k]++;
    bt[k][f] = t; bu[k][f] = p.j;
  }
  blocks.length = 0;
  const files = new Map<string, Uint8Array>();
  for (let k = 0; k < nChunks; k++) {
    const T = bt[k], U = bu[k], m = T.length, idx = new Uint32Array(m);
    for (let i = 0; i < m; i++) idx[i] = i;
    idx.sort((a, b) => T[a] - T[b] || a - b);
    const bytes = 4 + 4 * m + 2 * m + (m % 2 ? 2 : 0), buf = new ArrayBuffer(bytes), dv = new DataView(buf);
    dv.setUint32(0, m, true);
    const ft = new Float32Array(buf, 4, m), fu = new Uint16Array(buf, 4 + 4 * m, m), base = k * CHUNK_S;
    for (let i = 0; i < m; i++) { ft[i] = T[idx[i]] - base; fu[i] = U[idx[i]]; }
    files.set(`spikes/${k}.bin`, new Uint8Array(buf));
    if (k % 20 === 0) { prog(0.86 + 0.13 * (k / nChunks), "sorting spikes by time"); await tick(); }
  }
  const r8 = new Uint8Array(rates.length); for (let i = 0; i < rates.length; i++) r8[i] = Math.min(255, rates[i]);
  files.set("rates.bin", r8);
  const manifest = {
    version: VERSION, dandiset: o.dandiset, dandisetVersion: o.dandisetVersion, session: o.session,
    processedAsset: o.processedAsset, selection: set.text, units: keep, nSpikes: kept,
    chunkSeconds: CHUNK_S, nChunks, t1, rateBinSeconds: RATE_BIN_S, nRateBins: nBins,
    computedBy: "browser",
  };
  files.set("manifest.json", new TextEncoder().encode(JSON.stringify(manifest)));
  prog(1, "done");
  return files;
}
