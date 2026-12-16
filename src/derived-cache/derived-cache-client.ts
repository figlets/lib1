// Vendored from derived-cache (github.com/magland/derived-cache, client/client.ts @ 8dff648).
// Update by copying the file again; keep it dependency-free.
// Browser client for the derived-data cache. Dependency-free; copy or import as-is.
//
//   const cache = new DerivedCacheClient({ apiUrl: DEFAULT_API_URL, uploadKey: getStoredUploadKey });
//   const prefix = setPrefix({ namespace: "dandi", source: ["000409", dandisetVersion, assetId], transform: "spikes-by-time", version: "1" });
//   let base = await cache.baseUrl(prefix);            // read straight from the bucket; null if missing
//   if (!base) base = (await cache.uploadSet(prefix, files, { onProgress })).baseUrl;
//
// Reads (status/exists/baseUrl and the files themselves) go only to `publicUrl`, the public R2
// bucket, never to the API, so cached sets stay usable when the API is down. Only uploads need
// `apiUrl` and an upload key.

export type FileData = Blob | ArrayBuffer | ArrayBufferView | string;
export type FileInput = Record<string, FileData> | Map<string, FileData> | Array<{ path: string; data: FileData; contentType?: string }>;

export type SetStatus = {
  prefix: string;
  gen: string;
  /** URL to which file paths are appended: `${baseUrl}/${path}` */
  baseUrl: string;
  files: Record<string, number>;
  nFiles: number;
  totalBytes: number;
  committedAt: string;
  expiresAt: string;
  uploader: string;
};

export type UploadProgress = {
  phase: "start" | "upload" | "commit" | "done";
  bytesUploaded: number;
  totalBytes: number;
  filesUploaded: number;
  totalFiles: number;
};

export type UploadOptions = {
  onProgress?: (p: UploadProgress) => void;
  /** Requested lifetime; the server caps it at its maximum. */
  ttlDays?: number;
  /** Parallel requests (default 4). */
  concurrency?: number;
  /** Target size of a batch request (default 4 MiB, capped by the server's limit). */
  batchBytes?: number;
  retries?: number;
  signal?: AbortSignal;
};

export type ClientOptions = {
  /** Public read URL of the bucket, no trailing slash. Default DEFAULT_PUBLIC_URL; in dev "<worker>/o". */
  publicUrl?: string;
  /** Upload API (the Worker). Needed only for uploads. */
  apiUrl?: string;
  /** Upload key, or a function returning it (e.g. read from localStorage on demand). */
  uploadKey?: string | null | (() => string | null | undefined | Promise<string | null | undefined>);
  fetch?: typeof fetch;
  /** Clock override (tests). */
  now?: () => number;
};

export class DerivedCacheError extends Error {
  readonly status: number;
  readonly details: unknown;
  constructor(message: string, status = 0, details?: unknown) {
    super(message);
    this.name = "DerivedCacheError";
    this.status = status;
    this.details = details;
  }
}

/** The public bucket that serves derived data. */
export const DEFAULT_PUBLIC_URL = "https://derived-data.neurosift.app";
/** The upload API (Worker). Pass it as `apiUrl` to enable uploads. */
export const DEFAULT_API_URL = "https://derived-data-api.neurosift.app";

// ---- per-person upload key, remembered in this browser ----

export const UPLOAD_KEY_STORAGE = "derived-cache-upload-key";

/** The upload key saved in localStorage, or null (also null where storage is unavailable). */
export function getStoredUploadKey(): string | null {
  try {
    return globalThis.localStorage?.getItem(UPLOAD_KEY_STORAGE) || null;
  } catch {
    return null;
  }
}

/** Save (or with null, forget) the upload key in localStorage. */
export function setStoredUploadKey(key: string | null): void {
  try {
    if (key) globalThis.localStorage?.setItem(UPLOAD_KEY_STORAGE, key.trim());
    else globalThis.localStorage?.removeItem(UPLOAD_KEY_STORAGE);
  } catch {
    /* storage unavailable: the key just isn't remembered */
  }
}

export type KeyInfo = { name: string; namespaces: string[] | null; admin: boolean; expires: string | null };

// ---- key scheme (mirrors src/keys.ts) ----

const NAMESPACE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SOURCE_SEG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TRANSFORM = /^[a-z0-9][a-z0-9._-]{0,63}@[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const PATH_SEG = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

export function isValidPrefix(prefix: string): boolean {
  const s = prefix.split("/");
  return prefix.length <= 512 && s.length >= 3 && s.length <= 10 && NAMESPACE.test(s[0]) && s.slice(1, -1).every((x) => SOURCE_SEG.test(x)) && TRANSFORM.test(s[s.length - 1]);
}

export function isValidPath(path: string): boolean {
  const s = path.split("/");
  return path.length > 0 && path.length <= 512 && s.length <= 8 && s.every((x) => PATH_SEG.test(x));
}

/** Build `<namespace>/<source...>/<transform>@<version>`, validating each part. */
export function setPrefix(p: { namespace: string; source: string | string[]; transform: string; version: string | number }): string {
  const src = Array.isArray(p.source) ? p.source : [p.source];
  const prefix = [p.namespace, ...src, `${p.transform}@${p.version}`].join("/");
  if (!isValidPrefix(prefix)) throw new DerivedCacheError(`invalid set prefix: ${prefix}`);
  return prefix;
}

// ---- client ----

type Item = { path: string; blob: Blob };
type Limits = { maxFileBytes: number; maxSetBytes: number; maxFilesPerSet: number; maxBatchBytes: number; maxBatchFiles: number };

function toBlob(d: FileData, type?: string): Blob {
  if (d instanceof Blob) return type && !d.type ? new Blob([d], { type }) : d;
  if (typeof d === "string") return new Blob([d], { type: type ?? "" });
  if (ArrayBuffer.isView(d)) return new Blob([new Uint8Array(d.buffer as ArrayBuffer, d.byteOffset, d.byteLength)], { type: type ?? "" });
  return new Blob([d], { type: type ?? "" });
}

function normalize(files: FileInput): Item[] {
  const list: Item[] = Array.isArray(files)
    ? files.map((f) => ({ path: f.path, blob: toBlob(f.data, f.contentType) }))
    : [...(files instanceof Map ? files.entries() : Object.entries(files))].map(([path, d]) => ({ path, blob: toBlob(d) }));
  const seen = new Set<string>();
  for (const it of list) {
    if (!isValidPath(it.path)) throw new DerivedCacheError(`invalid file path: ${it.path}`);
    if (seen.has(it.path)) throw new DerivedCacheError(`duplicate file path: ${it.path}`);
    seen.add(it.path);
  }
  return list;
}

const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); rej(signal.reason); }, { once: true });
  });

export class DerivedCacheClient {
  readonly publicUrl: string;
  readonly apiUrl: string | undefined;
  private readonly f: typeof fetch;
  private readonly now: () => number;
  private readonly opts: ClientOptions;

  constructor(opts: ClientOptions) {
    this.opts = opts;
    this.publicUrl = (opts.publicUrl ?? DEFAULT_PUBLIC_URL).replace(/\/+$/, "");
    this.apiUrl = opts.apiUrl?.replace(/\/+$/, "");
    this.f = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.now = opts.now ?? Date.now;
  }

  /** Read the set's commit marker straight from the bucket. null if missing or expired. */
  async status(prefix: string): Promise<SetStatus | null> {
    if (!isValidPrefix(prefix)) throw new DerivedCacheError(`invalid set prefix: ${prefix}`);
    const r = await this.f(`${this.publicUrl}/${prefix}/_set.json`, { cache: "no-cache" });
    if (r.status === 404 || r.status === 403) return null;
    if (!r.ok) throw new DerivedCacheError(`status check failed: HTTP ${r.status}`, r.status);
    const m = (await r.json()) as any;
    if (!m || typeof m.gen !== "string" || typeof m.expiresAt !== "string") return null;
    if (Date.parse(m.expiresAt) <= this.now()) return null; // expired; the sweep will remove it
    return { ...m, baseUrl: `${this.publicUrl}/${prefix}/${m.gen}` };
  }

  /** Is this set present, committed and unexpired? */
  async exists(prefix: string): Promise<boolean> {
    return (await this.status(prefix)) !== null;
  }

  /**
   * Base URL for the set's files (append `/<path>`), or null if the set is missing. This is async
   * because the files live under a per-upload generation directory named by the commit marker.
   */
  async baseUrl(prefix: string): Promise<string | null> {
    return (await this.status(prefix))?.baseUrl ?? null;
  }

  /**
   * Check an upload key (default: the configured one). Returns who it belongs to, or null if the
   * key is unknown, revoked or expired. Use it to validate a key the user pastes in.
   */
  async whoami(key?: string | null): Promise<KeyInfo | null> {
    if (!this.apiUrl) throw new DerivedCacheError("no apiUrl configured");
    const k = key ?? (typeof this.opts.uploadKey === "function" ? await this.opts.uploadKey() : this.opts.uploadKey);
    if (!k) return null;
    const r = await this.f(`${this.apiUrl}/v1/whoami`, { headers: { Authorization: `Bearer ${k.trim()}` } });
    if (r.status === 401) return null;
    if (!r.ok) throw new DerivedCacheError(`key check failed: HTTP ${r.status}`, r.status);
    return (await r.json()) as KeyInfo;
  }

  /**
   * Upload a set of files under `prefix` and commit it. Readers see nothing until the commit
   * succeeds. If someone else committed the set first, theirs is kept and returned.
   */
  async uploadSet(prefix: string, files: FileInput, o: UploadOptions = {}): Promise<SetStatus> {
    if (!this.apiUrl) throw new DerivedCacheError("no apiUrl configured; uploads are disabled");
    if (!isValidPrefix(prefix)) throw new DerivedCacheError(`invalid set prefix: ${prefix}`);
    const items = normalize(files);
    if (items.length === 0) throw new DerivedCacheError("no files to upload");
    const key = typeof this.opts.uploadKey === "function" ? await this.opts.uploadKey() : this.opts.uploadKey;
    if (!key) throw new DerivedCacheError("no upload key", 401);

    const totalBytes = items.reduce((s, it) => s + it.blob.size, 0);
    const prog: UploadProgress = { phase: "start", bytesUploaded: 0, totalBytes, filesUploaded: 0, totalFiles: items.length };
    const report = () => o.onProgress?.({ ...prog });
    report();

    const created = await this.call("POST", "/v1/uploads", key, JSON.stringify({ prefix, ttlDays: o.ttlDays, totalBytes, nFiles: items.length }), o, "application/json");
    if (created.alreadyComplete) {
      const s = await this.status(prefix);
      if (s) { prog.phase = "done"; report(); return s; }
    }
    const { uploadId, uploadToken } = created as { uploadId: string; uploadToken: string };
    const limits = created.limits as Limits;
    const base = `/v1/uploads/${uploadId}`;

    try {
      // plan requests: big files alone, small files packed into batches
      const cap = Math.min(o.batchBytes ?? 4 * 2 ** 20, limits.maxBatchBytes);
      const jobs: Item[][] = [];
      let cur: Item[] = [], curBytes = 0;
      for (const it of [...items].sort((a, b) => a.blob.size - b.blob.size)) {
        if (it.blob.size > limits.maxFileBytes) throw new DerivedCacheError(`file ${it.path} is ${it.blob.size} bytes; limit is ${limits.maxFileBytes}`, 413);
        if (it.blob.size > cap / 2) { jobs.push([it]); continue; }
        if (cur.length && (curBytes + it.blob.size > cap || cur.length >= limits.maxBatchFiles)) { jobs.push(cur); cur = []; curBytes = 0; }
        cur.push(it); curBytes += it.blob.size;
      }
      if (cur.length) jobs.push(cur);

      prog.phase = "upload";
      let next = 0;
      const worker = async () => {
        while (next < jobs.length) {
          const job = jobs[next++];
          if (job.length === 1) {
            await this.call("PUT", `${base}/files/${encPath(job[0].path)}`, uploadToken, job[0].blob, o, job[0].blob.type || "application/octet-stream");
          } else {
            const form = new FormData();
            for (const it of job) form.append(it.path, it.blob, it.path.split("/").pop());
            await this.call("POST", `${base}/batch`, uploadToken, form, o);
          }
          prog.filesUploaded += job.length;
          prog.bytesUploaded += job.reduce((s, it) => s + it.blob.size, 0);
          report();
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, Math.min(o.concurrency ?? 4, jobs.length)) }, worker));

      prog.phase = "commit";
      report();
      const expected: Record<string, number> = {};
      for (const it of items) expected[it.path] = it.blob.size;
      const done = await this.call("POST", `${base}/commit`, uploadToken, JSON.stringify({ files: expected }), o, "application/json");
      prog.phase = "done";
      report();
      const s = await this.status(prefix).catch(() => null);
      if (s) return s;
      // the bucket may be briefly behind a CDN cache; fall back to what the API reported
      return { ...done, files: done.status === "committed" ? expected : {}, baseUrl: `${this.publicUrl}/${prefix}/${done.gen}` } as SetStatus;
    } catch (e) {
      this.f(`${this.apiUrl}${base}`, { method: "DELETE", headers: { Authorization: `Bearer ${uploadToken}` } }).catch(() => {});
      throw e;
    }
  }

  /** One API request with retries on network errors, 429 and 5xx. Returns the parsed JSON. */
  private async call(method: string, path: string, token: string, body: BodyInit, o: UploadOptions, contentType?: string): Promise<any> {
    const retries = o.retries ?? 3;
    for (let attempt = 0; ; attempt++) {
      let r: Response;
      try {
        const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
        if (contentType) headers["Content-Type"] = contentType;
        r = await this.f(`${this.apiUrl}${path}`, { method, headers, body, signal: o.signal });
      } catch (e) {
        if (o.signal?.aborted || attempt >= retries) throw e instanceof DerivedCacheError ? e : new DerivedCacheError(`${method} ${path}: ${e}`);
        await sleep(500 * 2 ** attempt, o.signal);
        continue;
      }
      if (r.ok) return r.json();
      const j: any = await r.json().catch(() => ({}));
      if ((r.status === 429 || r.status >= 500) && attempt < retries) {
        await sleep(500 * 2 ** attempt, o.signal);
        continue;
      }
      throw new DerivedCacheError(j.error ?? `${method} ${path}: HTTP ${r.status}`, r.status, j.details);
    }
  }
}
