// The shared derived-data cache (derived-cache service): reads straight from the public bucket;
// uploads need the person's own upload key (kept in localStorage).
import { Resource } from "../core/index";
import {
  DerivedCacheClient, DEFAULT_API_URL, getStoredUploadKey, setStoredUploadKey, setPrefix, type FileInput, type KeyInfo,
} from "./derived-cache-client";

export { setPrefix, getStoredUploadKey, setStoredUploadKey, type KeyInfo };
export const cache = new DerivedCacheClient({ apiUrl: DEFAULT_API_URL, uploadKey: getStoredUploadKey });

/** Uploading a computed set, as a Resource so the loading panel shows its progress. */
export class UploadTask extends Resource {
  committedBase: string | null = null;
  /** bytes sent so far / in all */
  bytesUploaded = 0;
  totalBytes = 0;
  /** someone else had already committed the set (theirs is kept) */
  alreadyThere = false;
  /** `ttlDays`: the lifetime to ask for (the service caps it at its maximum; default: the service's default) */
  constructor(id: string, label: string, readonly prefix: string, private files: FileInput, private ttlDays?: number) { super(id, label, "cache"); }
  /** when the committed set expires (once uploaded) */
  expiresAt: string | null = null;
  protected async doLoad() {
    const st = await cache.uploadSet(this.prefix, this.files, {
      ttlDays: this.ttlDays,
      onProgress: (p) => {
        this.bytesUploaded = p.bytesUploaded; this.totalBytes = p.totalBytes;
        this.detail = p.phase === "commit" ? "committing" : p.phase === "done" ? "shared" : `${(p.bytesUploaded / 1e6).toFixed(1)} of ${(p.totalBytes / 1e6).toFixed(1)} MB`;
        this.setState({ progress: p.totalBytes ? p.bytesUploaded / p.totalBytes : 0 });
      },
    });
    this.committedBase = st.baseUrl ?? null;
    this.expiresAt = st.expiresAt ?? null;
    this.alreadyThere = this.bytesUploaded === 0 && this.totalBytes > 0;
  }
}

export type DerivedFiles = Map<string, Uint8Array>;
export type DerivedSetOptions = {
  /** the set's cache prefix (see setPrefix); may wait for inputs, e.g. the dataset's version (or override prefix()) */
  prefix?: () => Promise<string>;
  /** compute the files in this browser, reporting progress (0..1) and what it is doing (or override compute()) */
  compute?: (progress: (fraction: number, what: string) => void) => Promise<DerivedFiles>;
  /** a few words for the upload in the loading list, e.g. "Sharing the PSTHs to the cache" */
  uploadLabel?: string;
  /** what computing it costs, for the absent note, e.g. "reads ~55 MB of spike times" */
  cost?: string;
  /** compute without an upload key (kept in memory, not shared) without being asked */
  computeWithoutKey?: boolean;
  /** false: never upload what's computed here, even with an upload key (e.g. a dry run) */
  share?: boolean;
};

/**
 * A derived data set that lives in the shared cache. Loading looks it up there; if it's missing,
 * a browser with an upload key computes it and shares it (`onUpload` reports the upload task);
 * without a key it stays absent until `computeHere()` asks to compute it anyway (not shared).
 * Read its files with `file(path)` / `json(path)` once ready.
 */
export class DerivedSet extends Resource {
  /** where the files came from */
  origin: "cache" | "computed-shared" | "computed" | null = null;
  /** the uploading task, when this browser computed and is sharing it */
  upload: UploadTask | null = null;
  onUpload: ((t: UploadTask) => void) | null = null;
  private source: { baseUrl: string } | { files: DerivedFiles } | null = null;
  private here = false;
  /** bytes fetched from the cache so far (the set's files) */
  bytesFetched = 0;
  /** the cache prefix it was looked up under (once loading has started) */
  cachePrefix: string | null = null;
  constructor(id: string, label: string, readonly opts: DerivedSetOptions = {}, group = "derived") { super(id, label, group); }
  /** the cache prefix (subclasses may override instead of passing opts.prefix) */
  protected prefix(): Promise<string> { if (!this.opts.prefix) throw new Error("DerivedSet: no prefix"); return this.opts.prefix(); }
  /** compute the files here (subclasses may override instead of passing opts.compute) */
  protected compute(progress: (fraction: number, what: string) => void): Promise<DerivedFiles> { if (!this.opts.compute) throw new Error("DerivedSet: no compute"); return this.opts.compute(progress); }

  /** what computing it costs (opts.cost), e.g. "reads ~55 MB of spike times" */
  get cost() { return this.opts.cost; }
  /** Compute it in this browser even without an upload key (then it isn't shared). */
  computeHere() { this.here = true; return this.reload(); }
  /** Try again (e.g. after an upload key was saved) if it was missing. */
  retry() { if (this.state.status === "absent") this.reload(); }

  protected async doLoad(): Promise<void | boolean> {
    this.source = null; this.origin = null;
    const prefix = await this.prefix();
    this.cachePrefix = prefix;
    this.detail = "checking the shared cache"; this.setState({ progress: 0.02 });
    const base = await cache.baseUrl(prefix).catch((e) => { console.warn("derived cache unavailable", e); return null; });
    if (base) { this.source = { baseUrl: base }; this.origin = "cache"; this.detail = "from the shared cache"; return this.parse(); }
    const key = !!getStoredUploadKey() && this.opts.share !== false;
    if (!key && !this.here && !this.opts.computeWithoutKey) {
      this.detail = undefined;
      this.absentNote = `not in the shared cache yet: compute it in your browser${this.opts.cost ? ` (${this.opts.cost})` : ""}, or add an upload key to compute and share it`;
      return false;
    }
    const files = await this.compute((f, what) => { this.detail = `computing in your browser: ${what}`; this.setState({ progress: 0.05 + 0.95 * f }); });
    this.source = { files };
    if (key) {
      this.origin = "computed-shared"; this.detail = "computed in your browser, sharing to the cache";
      const task = new UploadTask(`upload-${this.id}`, this.opts.uploadLabel ?? `Sharing ${this.label} to the cache`, prefix, files);
      this.upload = task; this.onUpload?.(task);
      task.load().then(() => { this.detail = task.ready ? "computed and shared to the cache" : "computed (sharing failed)"; this.setState({}); });
    } else { this.origin = "computed"; this.detail = this.opts.share === false ? "computed in your browser (not shared)" : "computed in your browser (not shared: add an upload key to share it)"; }
    return this.parse();
  }
  /** Read what's needed from the files once they're found (override); return false if unusable. */
  protected async parse(): Promise<void | boolean> {}

  /** Bytes of one file of the set (null if missing). */
  async file(path: string): Promise<ArrayBuffer | null> {
    const S = this.source; if (!S) return null;
    if ("files" in S) { const b = S.files.get(path); return b ? (b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer) : null; }
    const r = await fetch(`${S.baseUrl}/${path}`);
    if (!r.ok || (r.headers.get("content-type") ?? "").includes("html")) return null;
    const b = await r.arrayBuffer(); this.bytesFetched += b.byteLength;
    return b;
  }
  async json<T = any>(path: string): Promise<T | null> { const b = await this.file(path); return b ? JSON.parse(new TextDecoder().decode(b)) : null; }
}

/**
 * The newest generation of a set that is re-published as a whole under numbered prefixes (e.g. a
 * study index rebuilt as sessions are added: `…/study-index.x@1-g1`, `…@1-g2`, …). Cached sets
 * can't be replaced, so each rebuild is uploaded as the next generation. Sets expire, oldest first,
 * so the ones that exist are a run [a, n]: find one by probing 1, 2, 3, 4, 6, 8, 12, 16, … then the
 * last by doubling and bisecting (a few dozen small requests at most); 0 if there is none.
 */
export async function latestGeneration(prefixOf: (gen: number) => string, exists: (prefix: string) => Promise<boolean> = (p) => cache.exists(p)): Promise<number> {
  let lo = 0;
  for (let p = 1, k = 0; p <= 1 << 20; k++, p = k < 3 ? p + 1 : Math.round(p * 1.5)) if (await exists(prefixOf(p))) { lo = p; break; }
  if (!lo) return 0;
  let hi = lo * 2;
  while (await exists(prefixOf(hi))) { lo = hi; hi *= 2; if (hi > 1 << 22) break; }
  // lo exists, hi doesn't
  while (hi - lo > 1) { const m = (lo + hi) >>> 1; if (await exists(prefixOf(m))) lo = m; else hi = m; }
  return lo;
}

/** Read every file of a committed set from the cache (null if the set is missing). */
export async function readSet(prefix: string, paths: string[]): Promise<{ baseUrl: string; files: DerivedFiles; bytes: number } | null> {
  const st = await cache.status(prefix); if (!st) return null;
  const files: DerivedFiles = new Map(); let bytes = 0;
  await Promise.all(paths.map(async (p) => {
    const r = await fetch(`${st.baseUrl}/${p}`);
    if (!r.ok) throw new Error(`${prefix}: ${p} missing (HTTP ${r.status})`);
    const b = new Uint8Array(await r.arrayBuffer()); bytes += b.byteLength; files.set(p, b);
  }));
  return { baseUrl: st.baseUrl, files, bytes };
}
