// NWB → Resource mappers. Each returns a lazily loaded Resource from core (Intervals, Events,
// Series, ChunkedSeries) that reads only what it needs from a remote NWB file, and resolves to
// "absent" (not an error) when the data isn't in this file. Use these instead of hand-writing
// loaders; drop to the Resource classes directly only for genuinely custom merging.
import { ChunkedChannels, ChunkedSeries, Events, Intervals, Series } from "../core/index";
import type { RemoteH5 } from "./remoteH5";

/** The file to read from: a getter, because the session usually opens it after the Resources are made. */
export type H5Ref = () => RemoteH5;

export const f64 = (v: any): Float64Array => (v instanceof Float64Array ? v : Float64Array.from(v ?? [], Number));
export const f32 = (v: any): Float32Array => (v instanceof Float32Array ? v : Float32Array.from(v ?? [], Number));
/** Decode an HDF5 string value (h5wasm gives strings, or bytes for some encodings). */
export const str = (v: any): string => (v instanceof Uint8Array ? new TextDecoder().decode(v) : v == null ? "" : String(v));
export const strs = (v: any): string[] => (v == null ? [] : Array.from(v as ArrayLike<any>, str));

export function maxOf(a: ArrayLike<number>) {
  let m = -Infinity;
  for (let i = 0; i < a.length; i++) { const v = Number(a[i]); if (v > m) m = v; }
  return m;
}

/** Read several datasets of one group at once; missing ones are undefined. */
export async function readColumns(h5: RemoteH5, group: string, columns: string[], priority = 2): Promise<Record<string, any>> {
  const v = await Promise.all(columns.map((c) => h5.tryRead(`${group}/${c}`, { priority })));
  return Object.fromEntries(columns.map((c, i) => [c, v[i]]));
}

type Opt = { priority?: number; group?: string };

/**
 * An NWB TimeIntervals table (trials, epochs, stimulus presentations…). `columns` are read along with
 * start/stop_time; `map` turns the raw columns into the typed ones the app uses (default: as read).
 * Rows are sorted by start time if they aren't already.
 */
export function nwbIntervals<C extends Record<string, ArrayLike<any>> = Record<string, any>>(
  id: string, label: string, h5: H5Ref, path: string,
  o: Opt & {
    columns?: string[]; map?: (raw: Record<string, any>, n: number) => C;
    /**
     * Multiply the times by this, for a table stored in the wrong unit (e.g. 1e-3 when the times are in
     * milliseconds). A number, or a function deciding from the raw start/stop times (and the file).
     */
    timeScale?: number | ((start: Float64Array, stop: Float64Array) => number | Promise<number>);
  } = {},
): Intervals<C> {
  return new Intervals<C>(id, label, async () => {
    const H = h5(), p = o.priority ?? 2;
    const start = await H.tryRead(`${path}/start_time`, { priority: p });
    if (!start) return undefined;
    const [stop, raw] = await Promise.all([H.read(`${path}/stop_time`, { priority: p }).then((r) => r.value), readColumns(H, path, o.columns ?? [], p)]);
    let s = f64(start), e = f64(stop);
    const n = s.length;
    const k = typeof o.timeScale === "function" ? await o.timeScale(s, e) : o.timeScale ?? 1;
    if (k !== 1) { s = s.map((x) => x * k); e = e.map((x) => x * k); }
    let cols = (o.map ? o.map(raw, n) : raw) as C;
    if (!isSorted(s)) {
      const ix = Array.from(s.keys()).sort((a, b) => s[a] - s[b]);
      cols = Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, reorder(v as any, ix)])) as C;
      return { start: f64(ix.map((i) => s[i])), stop: f64(ix.map((i) => e[i])), cols };
    }
    return { start: s, stop: e, cols };
  }, o.group);
}

/** Point events from a timestamps dataset (e.g. `processing/behavior/Licks/timestamps`). */
export function nwbEvents(id: string, label: string, h5: H5Ref, timestampsPath: string, o: Opt = {}): Events {
  return new Events(id, label, async () => {
    const t = await h5().tryRead(timestampsPath, { priority: o.priority ?? 2 });
    return t ? f64(t).sort() : undefined;
  }, o.group);
}

/**
 * Point events from an AnnotationSeries (a text label per timestamp), keeping those whose label
 * matches `match` (e.g. /peak/ for the peaks of start/peak/stop triples).
 */
export function nwbAnnotationEvents(id: string, label: string, h5: H5Ref, path: string, o: Opt & { match?: RegExp } = {}): Events {
  return new Events(id, label, async () => {
    const H = h5(), p = o.priority ?? 2;
    const t = await H.tryRead(`${path}/timestamps`, { priority: p }); if (!t) return undefined;
    const ts = f64(t);
    if (!o.match) return ts.sort();
    const lab = strs(await H.read(`${path}/data`, { priority: p }).then((r) => r.value));
    return f64(Array.from(ts).filter((_, i) => o.match!.test(lab[i]))).sort();
  }, o.group);
}

/**
 * Intervals assembled from an AnnotationSeries that marks each event's start and stop (and
 * optionally its peak) with labelled timestamps, e.g. "Ripple start 20" / "Ripple peak 20" /
 * "Ripple stop 20". The `peak` column is NaN where an event has none.
 */
export function nwbAnnotationIntervals(id: string, label: string, h5: H5Ref, path: string,
  o: Opt & { start: RegExp; stop: RegExp; peak?: RegExp }): Intervals<{ peak: Float64Array }> {
  return new Intervals<{ peak: Float64Array }>(id, label, async () => {
    const H = h5(), p = o.priority ?? 2;
    const t = await H.tryRead(`${path}/timestamps`, { priority: p }); if (!t) return undefined;
    const ts = f64(t), lab = strs(await H.read(`${path}/data`, { priority: p }).then((r) => r.value));
    const ix = Array.from(ts.keys()).sort((a, b) => ts[a] - ts[b]);
    const S: number[] = [], E: number[] = [], P: number[] = [];
    let s0 = NaN, pk = NaN;
    for (const i of ix) {
      const l = lab[i];
      if (o.start.test(l)) { s0 = ts[i]; pk = NaN; }
      else if (o.peak?.test(l)) pk = ts[i];
      else if (o.stop.test(l) && s0 === s0) { S.push(s0); E.push(ts[i]); P.push(pk); s0 = NaN; }
    }
    return { start: f64(S), stop: f64(E), cols: { peak: f64(P) } };
  }, o.group);
}

/** How a TimeSeries group is sampled: regular (starting_time + rate) or with explicit timestamps. */
export async function timeSeriesInfo(h5: RemoteH5, path: string, priority = 1) {
  const [data, st, ts] = await Promise.all([
    h5.info(`${path}/data`, priority).catch(() => null), h5.info(`${path}/starting_time`, priority).catch(() => null), h5.info(`${path}/timestamps`, priority).catch(() => null),
  ]);
  if (!data?.shape) return null;
  const n = data.shape[0];
  if (st) {
    const t0 = Number(await h5.tryRead(`${path}/starting_time`, { priority }) ?? 0), rate = Number(st.attrs?.rate ?? 0);
    if (rate > 0) return { n, regular: true as const, t0, fs: rate, end: t0 + n / rate, chunk: data.chunks?.[0], shape: data.shape };
  }
  return { n, regular: false as const, timestamps: !!ts, chunk: data.chunks?.[0], shape: data.shape, end: NaN };
}

/**
 * A scalar TimeSeries loaded whole (fine up to a few million samples). Regular or timestamped.
 * `column` picks one column of a 2-D data array. `timesFrom` reuses another Series' timestamps
 * (e.g. pupil samples that share the camera's frame times).
 */
export function nwbTimeSeries(id: string, label: string, h5: H5Ref, path: string, o: Opt & { column?: number; timesFrom?: Series } = {}): Series {
  const S: Series = new Series(id, label, async () => {
    const H = h5(), p = o.priority ?? 3;
    const info = await timeSeriesInfo(H, path, p);
    if (!info) return undefined;
    const est = info.n * 4 * (info.shape.length > 1 ? info.shape[1] : 1);
    const r = await H.read(`${path}/data`, { priority: p, f32: true, onProgress: (b) => S.setState({ progress: Math.min(0.99, b / est) }) });
    let d = r.value as Float32Array;
    if (info.shape.length > 1) { const w = info.shape[1], c = o.column ?? 0; d = Float32Array.from({ length: info.n }, (_, i) => d[i * w + c]); }
    if (o.timesFrom) { await o.timesFrom.load(); return { data: d, timestamps: o.timesFrom.timestamps ?? undefined, t0: o.timesFrom.t0, fs: o.timesFrom.fs }; }
    if (info.regular) return { data: d, t0: info.t0, fs: info.fs };
    const ts = await H.read(`${path}/timestamps`, { priority: p });
    return { data: d, timestamps: f64(ts.value) };
  }, o.group);
  return S;
}

/**
 * A long, regularly sampled TimeSeries fetched in chunks around the playhead (e.g. a 1 kHz wheel
 * over an hour). Call `want(t0, t1)` from a layer or lane each frame. A series stored with
 * timestamps that are (nearly) uniform also works: its rate is taken from the first and last
 * timestamps (check with tools/nwb_tree.py that the spacing is uniform before relying on it).
 */
export function nwbChunkedSeries(id: string, label: string, h5: H5Ref, path: string, o: Opt & { maxChunks?: number; chunk?: number; fs?: number } = {}): ChunkedSeries {
  return new ChunkedSeries(id, label,
    async () => {
      const H = h5(), info = await timeSeriesInfo(H, path, 1);
      if (!info) return undefined;
      let t0 = info.regular ? info.t0 : 0, fs = info.regular ? info.fs : o.fs;
      if (!info.regular && info.timestamps) {
        const [a, b] = await Promise.all([0, info.n - 1].map((i) => H.read(`${path}/timestamps`, { slice: [i, i + 1], priority: 1 }).then((r) => Number((r.value as any)[0]))));
        t0 = a; fs ??= (info.n - 1) / (b - a);
      }
      if (!fs) throw new Error(`${path}: not regularly sampled (use nwbTimeSeries)`);
      return { t0, fs, n: info.n, chunk: o.chunk ?? info.chunk ?? 1_000_000 };
    },
    async (_k, s0, s1, prog) => {
      const est = (s1 - s0) * 8 * 0.6;
      const r = await h5().read(`${path}/data`, { slice: [s0, s1], f32: true, priority: o.priority ?? 1, onProgress: (b) => prog(Math.min(0.99, b / est)) });
      return r.value as Float32Array;
    }, o.maxChunks ?? 6, o.group);
}

/**
 * A few channels of an ElectricalSeries (LFP or raw), in µV, fetched in chunks around the view. Each
 * column is labelled with its electrode's group (e.g. "shank3 · 2"). Choose channels with
 * `setChannels()`; only those channels' storage chunks are read (cheap when the file is chunked per
 * channel, as many are).
 */
export function nwbChannels(id: string, label: string, h5: H5Ref, path: string, o: Opt & { maxChunks?: number; chunk?: number; electrodes?: string } = {}): ChunkedChannels {
  let toUV = 1;
  return new ChunkedChannels(id, label,
    async () => {
      const H = h5(), info = await timeSeriesInfo(H, path, 1);
      if (!info || info.shape.length < 2 || !info.regular) return undefined;
      const d = await H.info(`${path}/data`, 1);
      toUV = Number(d?.attrs?.conversion ?? 1) * 1e6;
      const E = o.electrodes ?? "general/extracellular_ephys/electrodes";
      const [rows, group] = await Promise.all([H.tryRead(`${path}/electrodes`, { priority: 1 }), H.tryRead(`${E}/group_name`, { priority: 1 })]);
      const g = group ? strs(group) : [];
      const count = new Map<string, number>();
      const labels = Array.from({ length: info.shape[1] }, (_, c) => {
        const row = rows ? Number(rows[c]) : c, name = g[row] ?? "ch";
        const j = count.get(name) ?? 0; count.set(name, j + 1);
        return `${name} · ${j}`;
      });
      return { t0: info.t0, fs: info.fs, n: info.n, chunk: o.chunk ?? info.chunk ?? 100_000, nChannels: info.shape[1], labels };
    },
    async (s0, s1, cols, prog) => {
      const est = (s1 - s0) * cols.length * 2 * 0.7;
      const r = await h5().readColumns(`${path}/data`, s0, s1, cols, { priority: o.priority ?? 2, onProgress: (b) => prog(Math.min(0.99, b / est)) });
      const v = r.value; if (toUV !== 1) for (let i = 0; i < v.length; i++) v[i] *= toUV;
      return v;
    }, o.maxChunks ?? 8, o.group);
}

/**
 * Frame times of a camera (or any per-sample clock), as a Series whose value is the frame index.
 * Tries each source in turn; the first that yields timestamps wins. Sources are usually
 * `datasetTimes(h5, path)`; a source may also open another file (e.g. a raw file's ImageSeries).
 */
export function nwbFrameTimes(id: string, label: string, sources: ((s: Series) => Promise<ArrayLike<number> | undefined>)[], o: Opt = {}): Series {
  return new Series(id, label, async (S) => {
    for (const src of sources) {
      const t = await src(S).catch(() => undefined);
      if (t && t.length) { const ts = f64(t); return { data: Float32Array.from(ts, (_, i) => i), timestamps: ts }; }
    }
    return undefined;
  }, o.group);
}
/** A frame-times source: a timestamps dataset in the given file (progress estimated from `nEstimate` samples). */
export const datasetTimes = (h5: H5Ref, path: string, priority = 3, nEstimate = 300_000) =>
  (S: Series) => h5().read(path, { priority, onProgress: (b) => S.setState({ progress: Math.min(0.99, b / (nEstimate * 8 * 0.9)) }) }).then((r) => r.value as ArrayLike<number>);

// ------------------------------------------------------------------ session length

/** End of an intervals table (max stop_time), or undefined if it isn't there. */
export async function endOfIntervals(h5: RemoteH5, path: string) {
  const s = await h5.tryRead(`${path}/stop_time`, { priority: 0 });
  return s ? maxOf(s) : undefined;
}
/** End of a regularly sampled TimeSeries (starting_time + n / rate); undefined if not regular or missing. */
export async function endOfTimeSeries(h5: RemoteH5, path: string) {
  const i = await timeSeriesInfo(h5, path, 0).catch(() => null);
  return i?.regular ? i.end : undefined;
}

function isSorted(a: ArrayLike<number>) { for (let i = 1; i < a.length; i++) if (a[i] < a[i - 1]) return false; return true; }
function reorder(v: ArrayLike<any>, ix: number[]): any {
  if (ArrayBuffer.isView(v)) { const C = (v as any).constructor; return C.from(ix.map((i) => (v as any)[i])); }
  return ix.map((i) => v[i]);
}
