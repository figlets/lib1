// Baked data: results computed once while a dashboard is designed (e.g. a survey of every session, a
// histogram over thousands of units) and shipped with the app as static files under data/, so the
// published page loads one small file instead of reading many large ones.
//
// Format: JSON, with typed arrays stored compactly as {"$typed": "Float32Array", "b64": "..."} (little-endian
// bytes, base64). encodeBaked() writes it; loadBaked()/useBaked() read it.
import { countedFetch } from "../core/net";
import { useAsync, type Async } from "./hooks";

const TYPED = {
  Float32Array, Float64Array, Int8Array, Int16Array, Int32Array, Uint8Array, Uint16Array, Uint32Array, Uint8ClampedArray,
} as const;
type TypedName = keyof typeof TYPED;

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Serialize a value (objects, arrays, numbers, strings, typed arrays) for a baked data file. */
export function encodeBaked(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
      const name = v.constructor.name as TypedName;
      if (!(name in TYPED)) return Array.from(v as unknown as ArrayLike<number>);
      return { $typed: name, b64: toB64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    }
    if (typeof v === "number" && !Number.isFinite(v)) return null; // JSON has no NaN/Infinity
    if (typeof v === "bigint") return Number(v);
    return v;
  });
}

/** Parse a baked data file (typed arrays come back as typed arrays). */
export function decodeBaked<T = unknown>(text: string): T {
  return JSON.parse(text, (_k, v) => {
    if (v && typeof v === "object" && typeof v.$typed === "string" && typeof v.b64 === "string" && v.$typed in TYPED) {
      const bytes = fromB64(v.b64);
      const C = TYPED[v.$typed as TypedName];
      return new C(bytes.buffer as ArrayBuffer, 0, bytes.byteLength / C.BYTES_PER_ELEMENT);
    }
    return v;
  }) as T;
}

/** Where a baked file is served from: data/<name>.json next to the app's index.html (works under any sub-path). */
export const bakedUrl = (name: string) => new URL(`data/${name}.json`, document.baseURI).href;

const loaded = new Map<string, Promise<unknown>>();

/** Load data/<name>.json (cached). Rejects with a clear message when it hasn't been baked yet. */
export function loadBaked<T = unknown>(name: string): Promise<T> {
  let p = loaded.get(name) as Promise<T> | undefined;
  if (!p) {
    p = (async () => {
      const r = await countedFetch("baked", bakedUrl(name));
      if (!r.ok) throw new Error(`Baked data "${name}" is missing (data/${name}.json, HTTP ${r.status}). Bake it first.`);
      const text = await r.text();
      if (text.trimStart().startsWith("<")) throw new Error(`Baked data "${name}" is missing (data/${name}.json).`);
      return decodeBaked<T>(text);
    })();
    p.catch(() => loaded.delete(name));
    loaded.set(name, p);
  }
  return p;
}

export function useBaked<T = unknown>(name: string): Async<T> {
  return useAsync(() => loadBaked<T>(name), [name]);
}

/** What a bake module (src/bake/<name>.ts in a dashboard) receives. */
export type BakeContext = {
  /** A line for the bake log (shown to whoever runs the bake). */
  log: (message: string) => void;
  /** Progress from 0 to 1, with an optional note. */
  progress: (fraction: number, note?: string) => void;
};

/**
 * Run `fn` over `items` with at most `limit` at a time (S3 serves ~6 requests at once per browser), in order
 * of the results. `onDone(done, total)` after each, e.g. to report a bake's progress.
 */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>, onDone?: (done: number, total: number) => void): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
      onDone?.(++done, items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}
