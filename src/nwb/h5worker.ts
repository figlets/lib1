/// <reference lib="webworker" />
// Generic remote-HDF5 worker. h5wasm runs on a lazily-loaded virtual file whose reads become
// synchronous HTTP range requests (allowed in workers), merged per read and cached in 64 KiB
// blocks (LRU). Used for NWB files streamed straight from DANDI's S3 bucket, no server needed.
import type * as H5wasm from "h5wasm";

// Must match the h5wasm version in package.json (pinned exactly).
const H5WASM_CDN = "https://cdn.jsdelivr.net/npm/h5wasm@0.11.1/dist/esm/hdf5_hl.js";
/** Set by @figlets/lib1/vite for builds made in a WebContainer (then the bundled branch drops out). */
declare const __FIGLETS_H5WASM_URL__: string | undefined;
const BUILD_URL = typeof __FIGLETS_H5WASM_URL__ === "string" ? __FIGLETS_H5WASM_URL__ : "";
let h5wasm: typeof H5wasm;
/**
 * h5wasm embeds its WebAssembly as raw (non-ASCII) text in a ~4 MB file, which WebContainers
 * (e.g. App Builder) corrupt when they read it in chunks: in their dev server and in builds made
 * there. So h5wasm is loaded from a CDN when `fromUrl` is given (the main thread passes it for
 * builds made in a WebContainer, see @figlets/lib1/vite) or when running in a WebContainer
 * preview; everywhere else the bundled copy is used.
 */
async function loadH5wasm(fromUrl?: string): Promise<typeof H5wasm> {
  if (h5wasm) return h5wasm;
  const inWebContainer = /(^|\.)webcontainer(-api)?\.io$/.test(self.location.hostname);
  const url = BUILD_URL || fromUrl || (inWebContainer ? H5WASM_CDN : "");
  const mod = url ? await import(/* @vite-ignore */ url) : await import("h5wasm");
  h5wasm = (mod.default ?? mod) as typeof H5wasm;
  return h5wasm;
}
import { processChunk } from "./dsp";

export type H5Request =
  | { id: number; type: "open"; url: string; size: number; h5wasmUrl?: string }
  | { id: number; type: "read"; path: string; slice?: [number, number]; f32?: boolean }
  /** rows [s0, s1) of chosen columns of a 2-D dataset, as float32, one channel after another */
  | { id: number; type: "columns"; path: string; s0: number; s1: number; cols: number[] }
  | { id: number; type: "info"; path: string }
  | { id: number; type: "keys"; path: string }
  /** a dataset of object references (e.g. units/electrode_group), as the paths of the objects they point to */
  | { id: number; type: "refs"; path: string }
  /** rows [s0, s1) of a 2-D int16 (samples × channels) dataset, high-passed and/or median-referenced */
  | { id: number; type: "ephys"; path: string; s0: number; s1: number; hp: number; car: boolean; fs: number; lp?: number; cols?: number[] };

const BLOCK = 1 << 16;
const MAX_BLOCKS = 4096;           // ~256 MiB of compressed bytes per worker
const MAX_RANGE = 4 << 20;         // split big reads so progress can be reported
const blocks = new Map<number, Uint8Array>();
let fileUrl = "", fileSize = 0, file: any = null;
let curId = 0, curBytes = 0;

function fetchRange(start: number, end: number): Uint8Array {
  const xhr = new XMLHttpRequest();
  xhr.open("GET", fileUrl, false);
  xhr.responseType = "arraybuffer";
  xhr.setRequestHeader("Range", `bytes=${start}-${end}`);
  xhr.send(null);
  if (xhr.status !== 206 && xhr.status !== 200) throw new Error(`range request failed: ${xhr.status}`);
  const buf = new Uint8Array(xhr.response as ArrayBuffer);
  curBytes += buf.length;
  if (curId) (self as any).postMessage({ id: curId, progress: curBytes });
  return buf;
}
function touch(b: number, d: Uint8Array) {
  blocks.delete(b); blocks.set(b, d);
  while (blocks.size > MAX_BLOCKS) blocks.delete(blocks.keys().next().value!);
}
function readInto(dst: Int8Array | Uint8Array, off: number, pos: number, n: number) {
  const b0 = Math.floor(pos / BLOCK), b1 = Math.floor((pos + n - 1) / BLOCK);
  let b = b0;
  while (b <= b1) {
    if (blocks.has(b)) { b++; continue; }
    let e = b;
    while (e + 1 <= b1 && !blocks.has(e + 1) && (e + 2 - b) * BLOCK <= MAX_RANGE) e++;
    const start = b * BLOCK, end = Math.min(fileSize, (e + 1) * BLOCK) - 1;
    const data = fetchRange(start, end);
    for (let k = b; k <= e; k++) touch(k, data.subarray((k - b) * BLOCK, Math.min(data.length, (k - b + 1) * BLOCK)));
    b = e + 1;
  }
  let done = 0;
  while (done < n) {
    const p = pos + done, bi = Math.floor(p / BLOCK), o = p - bi * BLOCK;
    const blk = blocks.get(bi)!; touch(bi, blk);
    const m = Math.min(n - done, blk.length - o);
    dst.set(blk.subarray(o, o + m), off + done);
    done += m;
  }
}

async function openRemote(url: string, size: number, h5wasmUrl?: string) {
  await loadH5wasm(h5wasmUrl);
  const Module: any = await h5wasm.ready;
  const FS = Module.FS;
  fileUrl = url; fileSize = size;
  const name = "remote.h5";
  if (file) { try { file.close(); } catch { /* ignore */ } file = null; }
  try { FS.unlink("/" + name); } catch { /* not there */ }
  blocks.clear();
  const node = FS.createFile("/", name, {}, true, false);
  node.contents = null;
  Object.defineProperty(node, "usedBytes", { get: () => fileSize, configurable: true });
  const ops: any = {};
  for (const k of Object.keys(node.stream_ops)) ops[k] = node.stream_ops[k];
  ops.read = (_s: any, buffer: Int8Array, offset: number, length: number, position: number) => {
    const n = Math.min(length, fileSize - position);
    if (n <= 0) return 0;
    readInto(buffer, offset, position, n);
    return n;
  };
  node.stream_ops = ops;
  file = new h5wasm.File("/" + name, "r");
}

const dec = (v: any) => (v instanceof Uint8Array ? new TextDecoder().decode(v) : v);

function read(path: string, slice?: [number, number], f32?: boolean) {
  const ds = file.get(path);
  if (!ds) throw new Error(`no such dataset: ${path}`);
  const shape: number[] = ds.shape ?? [];
  let v: any;
  if (slice && shape.length) {
    const s0 = Math.max(0, slice[0]), s1 = Math.min(shape[0], slice[1]);
    v = ds.slice([[s0, s1], ...shape.slice(1).map(() => [] as number[])]);
    shape[0] = s1 - s0;
  } else v = ds.value;
  if (ArrayBuffer.isView(v)) {
    if (v instanceof BigInt64Array || v instanceof BigUint64Array) v = Float64Array.from(v as any, Number);
    if (f32 && v instanceof Float64Array) v = Float32Array.from(v);
    return { value: v, shape, transfer: [(v as any).buffer] };
  }
  if (Array.isArray(v)) v = v.map(dec);
  else v = dec(v);
  return { value: v, shape, transfer: [] };
}

function info(path: string) {
  const o = file.get(path);
  if (!o) return null;
  const attrs: Record<string, any> = {};
  try { for (const [k, a] of Object.entries<any>(o.attrs ?? {})) { try { attrs[k] = dec(a.value); } catch { /* skip */ } } } catch { /* none */ }
  const isDs = o.type === "Dataset";
  // h5wasm keeps the chunk shape in the dataset's metadata (older versions: .chunks)
  let chunks: number[] | undefined;
  if (isDs) { try { chunks = o.metadata?.chunks ?? o.chunks ?? undefined; } catch { /* contiguous */ } }
  return { kind: isDs ? "dataset" : "group", shape: isDs ? o.shape : undefined, dtype: isDs ? String(o.dtype) : undefined, chunks: chunks ?? undefined, attrs };
}

self.onmessage = async (e: MessageEvent<H5Request>) => {
  const m = e.data;
  curId = m.id; curBytes = 0;
  try {
    if (m.type === "open") {
      await openRemote(m.url, m.size, m.h5wasmUrl);
      (self as any).postMessage({ id: m.id, ok: true });
    } else if (m.type === "read") {
      const r = read(m.path, m.slice, m.f32);
      (self as any).postMessage({ id: m.id, ok: true, value: r.value, shape: r.shape, bytes: curBytes }, r.transfer);
    } else if (m.type === "columns") {
      // column by column, so only those columns' chunks are fetched (datasets chunked per channel)
      const ds = file.get(m.path);
      if (!ds) throw new Error(`no such dataset: ${m.path}`);
      const s0 = Math.max(0, m.s0), s1 = Math.min(ds.shape[0], m.s1), n = s1 - s0;
      const out = new Float32Array(n * m.cols.length);
      m.cols.forEach((c, j) => { const v = ds.slice([[s0, s1], [c, c + 1]]) as ArrayLike<number>; for (let i = 0; i < n; i++) out[j * n + i] = Number(v[i]); });
      (self as any).postMessage({ id: m.id, ok: true, value: out, shape: [m.cols.length, n], bytes: curBytes }, [out.buffer]);
    } else if (m.type === "info") {
      (self as any).postMessage({ id: m.id, ok: true, value: info(m.path) });
    } else if (m.type === "ephys") {
      const ds = file.get(m.path);
      if (!ds) throw new Error(`no such dataset: ${m.path}`);
      const s0 = Math.max(0, m.s0), s1 = Math.min(ds.shape[0], m.s1), rows = s1 - s0;
      let raw: Int16Array, nch: number;
      if (m.cols) {
        // only these columns, one slice each (cheap when the file is chunked per channel), interleaved as rows × cols
        nch = m.cols.length; raw = new Int16Array(rows * nch);
        m.cols.forEach((c, j) => { const v = ds.slice([[s0, s1], [c, c + 1]]) as ArrayLike<number>; for (let i = 0; i < rows; i++) raw[i * nch + j] = Number(v[i]); });
      } else { nch = ds.shape[1]; raw = ds.slice([[s0, s1], []]) as Int16Array; }
      const out = processChunk(raw, nch, m.fs, m.hp, m.car, m.lp ?? 0);
      const data = out === raw ? out.slice() : out;
      (self as any).postMessage({ id: m.id, ok: true, value: data, shape: [rows, nch], bytes: curBytes }, [data.buffer]);
    } else if (m.type === "refs") {
      const ds = file.get(m.path);
      if (!ds) throw new Error(`no such dataset: ${m.path}`);
      const v = ds.value as any[];
      const out = Array.from(v ?? [], (r: any) => { try { const o = file.dereference(r); return String(o?.path ?? o?.name ?? ""); } catch { return ""; } });
      (self as any).postMessage({ id: m.id, ok: true, value: out });
    } else if (m.type === "keys") {
      let ks: string[] = [];
      try { ks = file.get(m.path)?.keys() ?? []; } catch { /* none */ }
      (self as any).postMessage({ id: m.id, ok: true, value: ks });
    }
  } catch (err) {
    (self as any).postMessage({ id: m.id, ok: false, error: String((err as Error)?.message ?? err) });
  } finally { curId = 0; }
};
