// Test helpers.
import { ChunkedSpikes } from "./spikes";

/** an in-memory spike set: chunks of `cs` seconds, spikes as [time, unit] */
export function spikeSet(spikes: [number, number][], nUnits: number, cs = 10) {
  const nChunks = Math.ceil((Math.max(...spikes.map((s) => s[0])) + 1e-9) / cs) || 1, files = new Map<string, Uint8Array>();
  files.set("manifest.json", new TextEncoder().encode(JSON.stringify({ version: 1, units: Array.from({ length: nUnits }, (_, i) => i), nSpikes: spikes.length, chunkSeconds: cs, nChunks, t1: nChunks * cs, rateBinSeconds: 1, nRateBins: 1 })));
  for (let k = 0; k < nChunks; k++) {
    const sp = spikes.filter(([t]) => t >= k * cs && t < (k + 1) * cs).sort((a, b) => a[0] - b[0]), n = sp.length;
    const buf = new ArrayBuffer(4 + 4 * n + 2 * n + (n % 2 ? 2 : 0)), dv = new DataView(buf);
    dv.setUint32(0, n, true); const T = new Float32Array(buf, 4, n), U = new Uint16Array(buf, 4 + 4 * n, n);
    sp.forEach(([t, u], i) => { T[i] = t - k * cs; U[i] = u; });
    files.set(`spikes/${k}.bin`, new Uint8Array(buf));
  }
  return new ChunkedSpikes("s", "spikes", async () => ({ files }));
}
