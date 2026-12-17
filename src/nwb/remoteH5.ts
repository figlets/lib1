import { countNet } from "../core/net";

// A remote HDF5/NWB file read through a small pool of h5wasm workers. Requests are queued by
// priority (lower = sooner) so that a big background read (say, 6 MB of pose data) never blocks
// the small reads the user is waiting for.

type Job = {
  msg: any; prio: number; seq: number;
  res: (v: any) => void; rej: (e: Error) => void; onProgress?: (bytes: number) => void;
};

/**
 * Set by @figlets/lib1/vite for builds made inside a WebContainer: where the worker should load
 * h5wasm from (see h5worker.ts). Empty, or not defined at all without the plugin, means bundled.
 */
declare const __FIGLETS_H5WASM_URL__: string | undefined;
const H5WASM_URL = typeof __FIGLETS_H5WASM_URL__ === "string" ? __FIGLETS_H5WASM_URL__ : "";

class H5Worker {
  w = new Worker(new URL("./h5worker.ts", import.meta.url), { type: "module" });
  busy = true;               // until opened
  ready: Promise<void>;
  private pend = new Map<number, Job>();
  private id = 0;
  constructor(url: string, size: number) {
    this.w.onmessage = (e) => {
      const d = e.data, j = this.pend.get(d.id);
      if (!j) return;
      if (d.progress !== undefined) { j.onProgress?.(d.progress); return; }
      this.pend.delete(d.id);
      d.ok ? j.res(d) : j.rej(new Error(d.error));
    };
    this.ready = this.send({ type: "open", url, size, h5wasmUrl: H5WASM_URL || undefined }).then(() => { this.busy = false; });
  }
  send(msg: any, onProgress?: (b: number) => void): Promise<any> {
    return new Promise((res, rej) => {
      const id = ++this.id;
      this.pend.set(id, { msg, prio: 0, seq: 0, res, rej, onProgress });
      this.w.postMessage({ ...msg, id });
    });
  }
  terminate() { this.w.terminate(); }
}

export type ReadOptions = { slice?: [number, number]; f32?: boolean; priority?: number; onProgress?: (bytes: number) => void };
export type ReadResult<T = any> = { value: T; shape: number[]; bytes: number };

export class RemoteH5 {
  private workers: H5Worker[];
  private queue: Job[] = [];
  private seq = 0;
  readonly opened: Promise<void>;
  /** total compressed bytes fetched so far */
  bytes = 0;

  constructor(readonly url: string, readonly size: number, nWorkers = 2) {
    this.workers = Array.from({ length: nWorkers }, () => new H5Worker(url, size));
    for (const w of this.workers) w.ready.then(() => this.pump(), () => {});
    // usable as soon as the first worker has the file open
    this.opened = Promise.any(this.workers.map((w) => w.ready));
  }

  private enqueue(msg: any, prio: number, onProgress?: (b: number) => void): Promise<any> {
    return new Promise((res, rej) => {
      this.queue.push({ msg, prio, seq: ++this.seq, res, rej, onProgress });
      this.queue.sort((a, b) => a.prio - b.prio || a.seq - b.seq);
      this.pump();
    });
  }
  private pump() {
    for (const w of this.workers) {
      if (w.busy || !this.queue.length) continue;
      const j = this.queue.shift()!;
      w.busy = true;
      w.send(j.msg, j.onProgress)
        .then((r) => { if (r.bytes) { this.bytes += r.bytes; countNet("nwb", r.bytes, 0); } j.res(r); }, j.rej)
        .finally(() => { w.busy = false; this.pump(); });
    }
  }

  read<T = any>(path: string, o: ReadOptions = {}): Promise<ReadResult<T>> {
    return this.enqueue({ type: "read", path, slice: o.slice, f32: o.f32 }, o.priority ?? 5, o.onProgress);
  }
  /** Read a dataset, resolving to undefined (instead of throwing) if it is missing. */
  async tryRead<T = any>(path: string, o: ReadOptions = {}): Promise<T | undefined> {
    try { return (await this.read<T>(path, o)).value; } catch { return undefined; }
  }
  /**
   * Rows [s0, s1) of a 2-D int16 recording (samples × channels), processed in the worker:
   * zero-phase high-pass at `hp` Hz and low-pass at `lp` Hz (0 = off; both = a band-pass) and/or
   * common median reference. `cols` reads only those columns (returned rows × cols).
   */
  readEphys(path: string, s0: number, s1: number, o: { hp: number; car: boolean; fs: number; lp?: number; cols?: number[]; priority?: number; onProgress?: (b: number) => void }): Promise<ReadResult<Int16Array>> {
    return this.enqueue({ type: "ephys", path, s0, s1, hp: o.hp, car: o.car, fs: o.fs, lp: o.lp, cols: o.cols }, o.priority ?? 5, o.onProgress);
  }
  /**
   * Rows [s0, s1) of the chosen columns of a 2-D dataset (e.g. a few channels of an LFP), as float32,
   * channel after channel (value.length = cols.length × (s1 − s0)). Raw stored values: apply the
   * series' conversion yourself.
   */
  readColumns(path: string, s0: number, s1: number, cols: number[], o: { priority?: number; onProgress?: (b: number) => void } = {}): Promise<ReadResult<Float32Array>> {
    return this.enqueue({ type: "columns", path, s0, s1, cols }, o.priority ?? 5, o.onProgress);
  }
  /** Number of workers (parallel reads). */
  get concurrency() { return this.workers.length; }
  async info(path: string, priority = 1): Promise<{ kind: string; shape?: number[]; dtype?: string; chunks?: number[]; attrs: Record<string, any> } | null> {
    return (await this.enqueue({ type: "info", path }, priority)).value;
  }
  /** A dataset of object references (e.g. units/electrode_group) as the paths they point to ("" if unresolved). */
  async refs(path: string, priority = 1): Promise<string[]> {
    return (await this.enqueue({ type: "refs", path }, priority)).value;
  }
  async keys(path: string, priority = 1): Promise<string[]> {
    return (await this.enqueue({ type: "keys", path }, priority)).value;
  }
  close() { for (const w of this.workers) w.terminate(); this.queue = []; }
}
