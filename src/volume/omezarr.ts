// OME-Zarr (OME-NGFF) images in the browser: Zarr v2 and v3 (including sharding), NGFF 0.4, 0.5 and 0.6.
// Metadata is parsed here; array chunks are read and decoded by zarrita (blosc, zstd, gzip… via numcodecs),
// through a store that caches the byte ranges it fetched, so stepping through slices re-uses them.
import * as zarr from "zarrita";
import { countNet } from "../core/net";

export type Axis = { name: string; type?: string; unit?: string };

export type Level = {
  path: string;
  shape: number[];
  dtype: string;
  /** Shape of one stored chunk (the inner chunk when sharded). */
  chunks: number[];
  /** Shape of one shard (a file holding many chunks), for sharded arrays. */
  shards?: number[];
  /** Physical size of one voxel per axis (in the axis' unit) and the offset of voxel 0's centre. */
  scale: number[];
  translation: number[];
  /** Codec / compressor names, outermost first, e.g. ["sharding_indexed", "bytes", "blosc(zstd)"]. */
  codecs: string[];
};

export type Channel = { label: string; color: string; window?: { start: number; end: number; min?: number; max?: number }; active: boolean };

export type OmeZarrMeta = {
  url: string;
  zarrVersion: 2 | 3;
  omeVersion: string;
  name: string;
  axes: Axis[];
  levels: Level[];
  channels: Channel[];
  /** Other coordinate systems and transforms (NGFF 0.6), as given. */
  extraTransforms?: unknown[];
};

// ---- a fetch store: memory cache, merged range requests, persistent cache ----
//
// - Memory: whole objects and byte ranges, up to a byte budget (oldest out first).
// - Merging: range reads of one object issued together (zarrita reads a shard's chunks concurrently) are
//   merged when they are within 64 kB of each other, up to 8 MB per request. S3 serves over HTTP/1.1, so the
//   browser runs only ~6 requests at a time per host: fewer, larger requests are much faster.
// - Persistent: ranges up to 4 MB are kept in the browser's Cache Storage for a week, so revisiting a page
//   (or reopening the dashboard) doesn't download them again. Not available outside secure contexts.

type RangeQuery = { offset: number; length: number } | { suffixLength: number };
type Pending = { offset: number; length: number; resolve: (v: Uint8Array | undefined) => void; reject: (e: unknown) => void };

const MERGE_GAP = 64 * 1024;
const MERGE_MAX = 8 * 1024 * 1024;
const PERSIST_MAX = 4 * 1024 * 1024;
const PERSIST_DAYS = 7;
const PERSIST_CACHE = "figlets-ranges-v1";

let persistent: Promise<Cache | null> | null = null;
function persistentCache(): Promise<Cache | null> {
  persistent ??= typeof caches !== "undefined" && (globalThis as { isSecureContext?: boolean }).isSecureContext
    ? caches.open(PERSIST_CACHE).catch(() => null)
    : Promise.resolve(null);
  return persistent;
}

/** Delete every range this package kept in the browser's Cache Storage. */
export async function clearPersistentRanges(): Promise<void> {
  if (typeof caches !== "undefined") await caches.delete(PERSIST_CACHE);
  persistent = null;
}

class CachedFetchStore {
  private inner: zarr.FetchStore;
  private cache = new Map<string, Promise<Uint8Array | undefined>>();
  private sizes = new Map<string, number>();
  private bytes = 0;
  private batches = new Map<string, Pending[]>();
  constructor(readonly url: string, private budget = 384e6, private persist = true) {
    this.inner = new zarr.FetchStore(url);
  }
  private remember(key: string, p: Promise<Uint8Array | undefined>) {
    this.cache.set(key, p);
    p.then(
      (v) => {
        if (!this.cache.has(key)) return;
        const n = v?.byteLength ?? 0;
        this.sizes.set(key, n);
        this.bytes += n;
        for (const k of this.cache.keys()) {
          if (this.bytes <= this.budget) break;
          if (k === key) continue;
          this.bytes -= this.sizes.get(k) ?? 0;
          this.sizes.delete(k);
          this.cache.delete(k);
        }
      },
      () => this.cache.delete(key),
    );
    return p;
  }
  private use(key: string) {
    const p = this.cache.get(key);
    if (p) {
      this.cache.delete(key);
      this.cache.set(key, p);
    }
    return p;
  }
  get(key: `/${string}`, opts?: RequestInit) {
    return (
      this.use(key) ??
      this.remember(
        key,
        this.inner.get(key, opts).then((v) => {
          countNet("zarr", v?.byteLength ?? 0);
          return v;
        }),
      )
    );
  }
  getRange(key: `/${string}`, range: RangeQuery, opts?: RequestInit) {
    const k = `${key}#${"suffixLength" in range ? `-${range.suffixLength}` : `${range.offset}+${range.length}`}`;
    return this.use(k) ?? this.remember(k, this.fetchRange(key, range, opts));
  }

  private persistKey(key: string, range: RangeQuery) {
    const r = "suffixLength" in range ? `s${range.suffixLength}` : `${range.offset}-${range.length}`;
    return `${this.url.replace(/\/$/, "")}${key}?figlets-range=${r}`;
  }
  private async fromPersistent(key: string, range: RangeQuery): Promise<Uint8Array | undefined> {
    if (!this.persist) return undefined;
    const c = await persistentCache();
    const hit = await c?.match(this.persistKey(key, range)).catch(() => undefined);
    if (!hit) return undefined;
    const at = Number(hit.headers.get("x-figlets-stored") ?? 0);
    if (Date.now() - at > PERSIST_DAYS * 864e5) return undefined;
    countNet("zarr-cached", 0); // a request saved
    return new Uint8Array(await hit.arrayBuffer());
  }
  private toPersistent(key: string, range: RangeQuery, bytes: Uint8Array) {
    if (!this.persist || bytes.byteLength > PERSIST_MAX) return;
    persistentCache().then((c) =>
      c?.put(this.persistKey(key, range), new Response(bytes.slice(), { headers: { "x-figlets-stored": String(Date.now()) } })).catch(() => {}),
    );
  }

  private async fetchRange(key: `/${string}`, range: RangeQuery, opts?: RequestInit): Promise<Uint8Array | undefined> {
    const cached = await this.fromPersistent(key, range);
    if (cached) return cached;
    if ("suffixLength" in range) {
      const v = await this.inner.getRange(key, range, opts);
      countNet("zarr", v?.byteLength ?? 0);
      if (v) this.toPersistent(key, range, v);
      return v;
    }
    // Queue it; everything queued for this object in the same few milliseconds goes out together.
    const v = await new Promise<Uint8Array | undefined>((resolve, reject) => {
      let batch = this.batches.get(key);
      if (!batch) {
        batch = [];
        this.batches.set(key, batch);
        setTimeout(() => this.flush(key, opts), 2);
      }
      batch.push({ offset: range.offset, length: range.length, resolve, reject });
    });
    if (v) this.toPersistent(key, range, v);
    return v;
  }

  private flush(key: `/${string}`, opts?: RequestInit) {
    const items = (this.batches.get(key) ?? []).sort((a, b) => a.offset - b.offset);
    this.batches.delete(key);
    const groups: Pending[][] = [];
    for (const it of items) {
      const g = groups[groups.length - 1];
      const start = g?.[0].offset ?? 0;
      const end = g ? Math.max(...g.map((x) => x.offset + x.length)) : 0;
      if (g && it.offset <= end + MERGE_GAP && it.offset + it.length - start <= MERGE_MAX) g.push(it);
      else groups.push([it]);
    }
    for (const g of groups) {
      const start = g[0].offset;
      const end = Math.max(...g.map((x) => x.offset + x.length));
      this.inner.getRange(key, { offset: start, length: end - start }, opts).then(
        (buf) => {
          countNet("zarr", buf?.byteLength ?? 0);
          for (const it of g) it.resolve(buf ? buf.slice(it.offset - start, it.offset - start + it.length) : undefined);
        },
        (e) => g.forEach((it) => it.reject(e)),
      );
    }
  }
  get cachedBytes() {
    return this.bytes;
  }
}

// ---- metadata ----

async function getJson(url: string): Promise<any | null> {
  const r = await fetch(url);
  if (r.status === 404 || r.status === 403) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  const text = await r.text();
  countNet("zarr", text.length);
  return JSON.parse(text);
}

/** Scale and translation of one dataset, from its coordinateTransformations (any NGFF version). */
function flattenTransforms(list: any[] | undefined, n: number): { scale: number[]; translation: number[] } {
  let scale = Array(n).fill(1);
  let translation = Array(n).fill(0);
  const apply = (t: any) => {
    if (!t) return;
    if (t.type === "sequence") (t.transformations ?? []).forEach(apply);
    else if (t.type === "scale" && Array.isArray(t.scale)) {
      scale = scale.map((s, i) => s * (t.scale[i] ?? 1));
      translation = translation.map((v, i) => v * (t.scale[i] ?? 1));
    } else if (t.type === "translation" && Array.isArray(t.translation)) translation = translation.map((v, i) => v + (t.translation[i] ?? 0));
  };
  (list ?? []).forEach(apply);
  return { scale, translation };
}

function codecNames(meta: any, v3: boolean): { codecs: string[]; chunks: number[]; shards?: number[] } {
  if (!v3) {
    const c = meta.compressor;
    const name = c ? (c.id === "blosc" ? `blosc(${c.cname})` : c.id) : "none";
    return { codecs: [...(meta.filters ?? []).map((f: any) => f.id), name], chunks: meta.chunks };
  }
  const gridChunks = meta.chunk_grid?.configuration?.chunk_shape ?? [];
  const describe = (cs: any[]): string[] =>
    cs.map((c) => (c.name === "blosc" ? `blosc(${c.configuration?.cname})` : c.name));
  const shard = (meta.codecs ?? []).find((c: any) => c.name === "sharding_indexed");
  if (shard) {
    return {
      codecs: ["sharding_indexed", ...describe(shard.configuration?.codecs ?? [])],
      chunks: shard.configuration?.chunk_shape ?? gridChunks,
      shards: gridChunks,
    };
  }
  return { codecs: describe(meta.codecs ?? []), chunks: gridChunks };
}

const DEFAULT_COLORS = ["FFFFFF", "00FF00", "FF00FF", "00FFFF", "FFFF00", "FF0000", "0000FF"];

/** Read an OME-Zarr image's metadata (multiscales, axes with units, levels, channels). */
export async function readOmeZarrMeta(url: string): Promise<OmeZarrMeta> {
  const base = url.replace(/\/?$/, "/");
  let zarrVersion: 2 | 3 = 3;
  let attrs: any;
  const v3 = await getJson(`${base}zarr.json`);
  if (v3) attrs = v3.attributes?.ome ?? v3.attributes ?? {};
  else {
    zarrVersion = 2;
    attrs = (await getJson(`${base}.zattrs`)) ?? {};
  }
  const ms = attrs.multiscales?.[0];
  if (!ms) throw new Error("Not an OME-Zarr image: no multiscales in the group's attributes.");
  const omeVersion = String(attrs.version ?? ms.version ?? "0.4");
  const rawAxes = ms.axes ?? ms.coordinateSystems?.[0]?.axes;
  const levels: Level[] = [];
  for (const ds of ms.datasets ?? []) {
    const meta = zarrVersion === 3 ? await getJson(`${base}${ds.path}/zarr.json`) : await getJson(`${base}${ds.path}/.zarray`);
    if (!meta) throw new Error(`Missing array metadata for level ${ds.path}`);
    const shape: number[] = meta.shape;
    const n = shape.length;
    const { scale, translation } = flattenTransforms(ds.coordinateTransformations, n);
    // NGFF 0.4/0.5: transforms on the multiscale apply to every level after its own
    if (!ms.coordinateSystems && ms.coordinateTransformations) {
      const g = flattenTransforms(ms.coordinateTransformations, n);
      for (let i = 0; i < n; i++) {
        translation[i] = translation[i] * g.scale[i] + g.translation[i];
        scale[i] *= g.scale[i];
      }
    }
    levels.push({
      path: ds.path,
      shape,
      dtype: zarrVersion === 3 ? meta.data_type : meta.dtype,
      scale,
      translation,
      ...codecNames(meta, zarrVersion === 3),
    });
  }
  if (!levels.length) throw new Error("The multiscales lists no datasets.");
  const n = levels[0].shape.length;
  const fallback = ["t", "c", "z", "y", "x"].slice(5 - n);
  const axes: Axis[] = (rawAxes ?? fallback).map((a: any, i: number) =>
    typeof a === "string" ? { name: a, type: a === "t" ? "time" : a === "c" ? "channel" : "space" } : { name: a.name ?? fallback[i], type: a.type, unit: a.unit },
  );
  const cAxis = axes.findIndex((a) => a.type === "channel" || a.name === "c");
  const nChannels = cAxis >= 0 ? levels[0].shape[cAxis] : 1;
  const omero = attrs.omero?.channels ?? [];
  const channels: Channel[] = Array.from({ length: nChannels }, (_, i) => ({
    label: omero[i]?.label ?? (nChannels > 1 ? `Channel ${i}` : "Intensity"),
    color: String(omero[i]?.color ?? (nChannels > 1 ? DEFAULT_COLORS[i % DEFAULT_COLORS.length] : "FFFFFF")).replace(/^#/, ""),
    window: omero[i]?.window,
    active: omero[i]?.active ?? i < 3,
  }));
  return {
    url: base,
    zarrVersion,
    omeVersion,
    name: ms.name ?? "",
    axes,
    levels,
    channels,
    extraTransforms: ms.coordinateSystems ? ms.coordinateTransformations : undefined,
  };
}

// ---- reading ----

export type Slice2D = {
  data: ArrayLike<number>;
  rows: number;
  cols: number;
  /** Axis indices shown as rows and columns. */
  rowAxis: number;
  colAxis: number;
  level: number;
};

/** An opened OME-Zarr image: metadata plus cached reads of slices and blocks at any level. */
export class OmeZarr {
  private store: CachedFetchStore;
  private arrays = new Map<number, Promise<zarr.Array<zarr.DataType, CachedFetchStore>>>();
  constructor(readonly meta: OmeZarrMeta) {
    this.store = new CachedFetchStore(meta.url);
  }
  static async open(url: string) {
    return new OmeZarr(await readOmeZarrMeta(url));
  }
  get axes() {
    return this.meta.axes;
  }
  get levels() {
    return this.meta.levels;
  }
  /** Indices of the spatial axes (z, y, x order as stored). */
  get spatialAxes(): number[] {
    const s = this.meta.axes.map((a, i) => (a.type === "space" || /^[xyz]$/.test(a.name) ? i : -1)).filter((i) => i >= 0);
    return s.length ? s : this.meta.axes.map((_, i) => i).slice(-2);
  }
  axisIndex(name: string) {
    return this.meta.axes.findIndex((a) => a.name === name);
  }
  get cachedBytes() {
    return this.store.cachedBytes;
  }
  private array(level: number) {
    let p = this.arrays.get(level);
    if (!p) {
      const loc = zarr.root(this.store).resolve(this.meta.levels[level].path);
      p = (this.meta.zarrVersion === 3 ? zarr.open.v3(loc, { kind: "array" }) : zarr.open.v2(loc, { kind: "array" })) as Promise<
        zarr.Array<zarr.DataType, CachedFetchStore>
      >;
      p.catch(() => this.arrays.delete(level));
      this.arrays.set(level, p);
    }
    return p;
  }

  /**
   * Read a block: per axis a number (that index), [start, stop) or null (everything).
   * Returns the data (C order) and its shape (axes given as numbers are dropped).
   */
  async read(level: number, selection: (number | [number, number] | null)[]): Promise<{ data: ArrayLike<number>; shape: number[] }> {
    const arr = await this.array(level);
    const sel = selection.map((s) => (s === null ? null : typeof s === "number" ? s : zarr.slice(s[0], s[1])));
    const out = (await zarr.get(arr, sel)) as unknown as { data: ArrayLike<number>; shape: number[] };
    if (typeof out === "number" || typeof out === "bigint") return { data: [Number(out)], shape: [] };
    return { data: out.data, shape: out.shape };
  }

  /**
   * A 2-D slice through the image at `level`: `axis` (e.g. the z axis) fixed at `index`; other non-shown
   * axes (time, channel) at `fixed[axisIndex]` (default 0). Rows and columns are the two remaining spatial
   * axes, in stored order.
   */
  async slice(level: number, axis: number, index: number, fixed: Record<number, number> = {}): Promise<Slice2D> {
    const sp = this.spatialAxes.filter((a) => a !== axis);
    const [rowAxis, colAxis] = sp.length >= 2 ? sp.slice(-2) : [sp[0], sp[0]];
    const shape = this.meta.levels[level].shape;
    const sel = shape.map((n, i) => (i === rowAxis || i === colAxis ? null : i === axis ? clamp(index, 0, n - 1) : clamp(fixed[i] ?? 0, 0, n - 1)));
    const { data, shape: s } = await this.read(level, sel);
    return { data, rows: s[0], cols: s[1] ?? 1, rowAxis, colAxis, level };
  }

  /** Voxel index along `axis` at `level` for a physical position. */
  toIndex(level: number, axis: number, position: number) {
    const L = this.meta.levels[level];
    return clamp(Math.round((position - L.translation[axis]) / L.scale[axis]), 0, L.shape[axis] - 1);
  }
  /** Physical position of a voxel centre. */
  toPosition(level: number, axis: number, index: number) {
    const L = this.meta.levels[level];
    return L.translation[axis] + index * L.scale[axis];
  }
  /** Physical extent [min, max] covered along an axis (from the finest level). */
  extent(axis: number): [number, number] {
    const L = this.meta.levels[0];
    const half = L.scale[axis] / 2;
    return [L.translation[axis] - half, L.translation[axis] + (L.shape[axis] - 1) * L.scale[axis] + half];
  }
  /** The coarsest level whose 2-D slices have at most `maxPixels` along each side (else the finest). */
  levelFor(maxPixels: number, axes = this.spatialAxes): number {
    for (let i = 0; i < this.meta.levels.length; i++) {
      if (axes.every((a) => this.meta.levels[i].shape[a] <= maxPixels)) return i;
    }
    return this.meta.levels.length - 1;
  }
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Robust display range: the given percentiles of the non-zero values (zeros are usually background). */
export function percentileRange(data: ArrayLike<number>, lo = 0.005, hi = 0.995, skipZeros = true): [number, number] {
  const n = data.length;
  const step = Math.max(1, Math.floor(n / 200_000));
  const vals: number[] = [];
  for (let i = 0; i < n; i += step) {
    const v = Number(data[i]);
    if (Number.isFinite(v) && !(skipZeros && v === 0)) vals.push(v);
  }
  if (!vals.length) return [0, 1];
  vals.sort((a, b) => a - b);
  const q = (p: number) => vals[Math.min(vals.length - 1, Math.max(0, Math.round(p * (vals.length - 1))))];
  const a = q(lo), b = q(hi);
  return a < b ? [a, b] : [a, a + 1];
}

/** "https://dandiarchive.s3.amazonaws.com/zarr/<id>/" for a Zarr asset's `zarr` id (from the asset listing). */
export const dandiZarrUrl = (zarrId: string) => `https://dandiarchive.s3.amazonaws.com/zarr/${zarrId}/`;

/** A link that opens the image in Neuroglancer. */
export function neuroglancerUrl(zarrUrl: string, meta?: Pick<OmeZarrMeta, "zarrVersion">, name = "image"): string {
  const scheme = meta?.zarrVersion === 2 ? "zarr2" : "zarr3";
  const state = { layers: [{ type: "image", source: `${scheme}://${zarrUrl.replace(/\/?$/, "/")}`, name }], layout: "4panel" };
  return `https://neuroglancer-demo.appspot.com/#!${encodeURIComponent(JSON.stringify(state))}`;
}
