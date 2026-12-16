import { describe, expect, it } from "vitest";
import { bandpass } from "./dsp";
import { nwbIntervals, nwbAnnotationIntervals, nwbAnnotationEvents, nwbChunkedSeries, timeSeriesInfo, endOfIntervals } from "./nwb";
import type { RemoteH5 } from "./remoteH5";

/** A stand-in for a remote NWB file: datasets by path, with the RemoteH5 methods the mappers use. */
function stubFile(data: Record<string, any>, attrs: Record<string, Record<string, any>> = {}, chunks: Record<string, number[]> = {}): RemoteH5 {
  const shapeOf = (v: any) => (Array.isArray(v) || ArrayBuffer.isView(v) ? [(v as any).length] : []);
  const f = {
    async read(path: string, o: { slice?: [number, number] } = {}) {
      if (!(path in data)) throw new Error(`no such dataset: ${path}`);
      let v = data[path];
      if (o.slice) v = v.slice(o.slice[0], o.slice[1]);
      return { value: v, shape: shapeOf(v), bytes: 0 };
    },
    async tryRead(path: string) { return data[path]; },
    async info(path: string) {
      if (!(path in data)) return null;
      return { kind: "dataset", shape: data[path].__shape ?? shapeOf(data[path]), chunks: chunks[path], attrs: attrs[path] ?? {} };
    },
  };
  return f as unknown as RemoteH5;
}

describe("dsp", () => {
  const fs = 1250, n = 5000, tone = (f: number) => Float64Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * f * i) / fs));
  const rms = (x: ArrayLike<number>) => { let s = 0; for (let i = 500; i < n - 500; i++) s += x[i] * x[i]; return Math.sqrt(s / (n - 1000)); };
  it("passes the ripple band and rejects slow and fast signals", () => {
    expect(rms(bandpass(tone(170), fs, 100, 250))).toBeGreaterThan(0.6);
    expect(rms(bandpass(tone(8), fs, 100, 250))).toBeLessThan(0.02);
    expect(rms(bandpass(tone(500), fs, 100, 250))).toBeLessThan(0.05);
  });
});

describe("NWB mappers", () => {
  it("nwbIntervals: reads columns, sorts rows, and rescales times stored in the wrong unit", async () => {
    const f = stubFile({ "intervals/epochs/start_time": Float64Array.from([308400, 0]), "intervals/epochs/stop_time": Float64Array.from([9211500, 308400]), "intervals/epochs/tags": ["presleep", "prerun"] });
    const I = nwbIntervals<{ name: string[] }>("e", "E", () => f, "intervals/epochs", { columns: ["tags"], timeScale: 1e-3, map: (r) => ({ name: r.tags }) });
    await I.load();
    expect(I.start[0]).toBe(0); expect(I.start[1]).toBeCloseTo(308.4);
    expect(I.cols.name).toEqual(["prerun", "presleep"]);
    expect(await endOfIntervals(f, "intervals/epochs")).toBe(9211500);
    const absent = nwbIntervals("x", "X", () => f, "intervals/none"); await absent.load();
    expect(absent.state.status).toBe("absent");
  });
  it("nwbAnnotationIntervals / Events: start/peak/stop triples from labelled timestamps", async () => {
    const f = stubFile({ "rip/timestamps": Float64Array.from([1.0, 1.02, 1.05, 2.0, 2.04]), "rip/data": ["Ripple start 1", "Ripple peak 1", "Ripple stop 1", "Ripple start 2", "Ripple stop 2"] });
    const R = nwbAnnotationIntervals("r", "R", () => f, "rip", { start: /start/, peak: /peak/, stop: /stop/ });
    await R.load();
    expect(Array.from(R.start)).toEqual([1.0, 2.0]);
    expect(R.cols.peak[0]).toBeCloseTo(1.02); expect(R.cols.peak[1]).toBeNaN();
    const P = nwbAnnotationEvents("p", "P", () => f, "rip", { match: /peak/ }); await P.load();
    expect(Array.from(P.times)).toEqual([1.02]);
  });
  it("timeSeriesInfo: regular (starting_time + rate) vs timestamped", async () => {
    const f = stubFile({ "a/data": new Float32Array(1000), "a/starting_time": 2, "b/data": new Float32Array(4), "b/timestamps": Float64Array.from([0, 1, 2, 3]) },
      { "a/starting_time": { rate: 100 } });
    const a = await timeSeriesInfo(f, "a"), b = await timeSeriesInfo(f, "b");
    expect(a?.regular && a.fs).toBe(100); expect(a?.end).toBeCloseTo(12);
    expect(b?.regular).toBe(false); expect(b?.timestamps).toBe(true);
  });
  it("nwbChunkedSeries: takes the rate from uniform timestamps", async () => {
    const n = 2000, ts = Float64Array.from({ length: n }, (_, i) => 84.76 + i / 1000), d = Float32Array.from({ length: n }, (_, i) => i);
    const f = stubFile({ "run/data": d, "run/timestamps": ts }, {}, { "run/data": [500] });
    const S = nwbChunkedSeries("s", "S", () => f, "run");
    await S.load();
    expect(S.t0).toBeCloseTo(84.76); expect(S.fs).toBeCloseTo(1000); expect(S.chunk).toBe(500);
    S.want(85.0, 85.1); await new Promise((r) => setTimeout(r, 0));
    expect(S.value(85.0)).toBeCloseTo(240, 0);
  });
});
