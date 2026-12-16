// A batch job over many items (e.g. every session of a dataset), run in the browser: a queue with
// per-item stages and progress, bytes moved, a log, pause / resume / stop / retry, and an estimate
// of the time left. The work for one item is the app's async function; it reports through the
// context it's given. Subscribe to redraw (notifications are coalesced to a few per second).
export type JobStatus = "pending" | "running" | "done" | "cached" | "skipped" | "failed";
export type StageStatus = "running" | "done" | "skipped" | "failed";
export type JobStage = { id: string; label: string; status: StageStatus; progress: number; detail?: string; start: number; end?: number };
export type BatchJob<M = unknown> = {
  id: string; label: string; status: JobStatus; meta: M;
  stages: JobStage[];
  /** why it was skipped or failed, or a short outcome ("123 units in 7 regions") */
  note?: string;
  error?: string;
  start?: number; end?: number;
  /** bytes downloaded / uploaded for it */
  down: number; up: number;
  /** times it has been attempted */
  attempts: number;
};
export type LogLevel = "info" | "warn" | "error";
export type LogEntry = { t: number; level: LogLevel; job?: string; msg: string };
export type StageHandle = {
  progress(fraction: number, detail?: string): void;
  detail(text: string): void;
  done(detail?: string): void;
  skip(detail?: string): void;
};
export type JobContext<M> = {
  job: BatchJob<M>;
  /** start a stage (the previous running stage, if any, is marked done) */
  stage(id: string, label: string): StageHandle;
  log(msg: string, level?: LogLevel): void;
  /** set the bytes moved for this job so far (absolute values) */
  bytes(down: number, up?: number): void;
  /** aborted by stop() */
  signal: AbortSignal;
};
/** What the work function returns: how the item ended, with an optional note. */
export type JobOutcome = { status: "done" | "cached" | "skipped"; note?: string };
export type BatchStatus = "idle" | "running" | "pausing" | "paused" | "stopping" | "finished";

export class StoppedError extends Error { constructor() { super("stopped"); this.name = "StoppedError"; } }
/** Throw from the work function to mark the item skipped rather than failed (e.g. "no trials"). */
export class SkipJob extends Error { constructor(msg: string) { super(msg); this.name = "SkipJob"; } }

export class BatchRun<M = unknown> {
  jobs: BatchJob<M>[] = [];
  log: LogEntry[] = [];
  status: BatchStatus = "idle";
  /** items worked on at the same time */
  concurrency = 1;
  /** what the run is doing between items (e.g. "updating the study index") */
  activity: string | null = null;
  /** time spent running (pauses excluded), ms */
  private activeMs = 0;
  private activeSince: number | null = null;
  private ac = new AbortController();
  private ls = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private workers = 0;
  version = 0;
  maxLog = 5000;

  constructor(
    private work: (ctx: JobContext<M>) => Promise<JobOutcome>,
    private hooks: {
      /** after each finished item (awaited before that worker takes the next one) */
      afterJob?: (job: BatchJob<M>, run: BatchRun<M>) => Promise<void>;
      /** when the queue is empty (awaited before the run counts as finished) */
      onFinish?: (run: BatchRun<M>) => Promise<void>;
    } = {},
  ) {}

  subscribe(f: () => void) { this.ls.add(f); return () => { this.ls.delete(f); }; }
  /** redraw soon (coalesced) */
  changed(now = false) {
    this.version++;
    if (now) { if (this.timer) { clearTimeout(this.timer); this.timer = null; } for (const f of [...this.ls]) f(); return; }
    this.timer ??= setTimeout(() => { this.timer = null; for (const f of [...this.ls]) f(); }, 200);
  }
  addLog(msg: string, level: LogLevel = "info", job?: string) {
    this.log.push({ t: Date.now(), level, job, msg });
    if (this.log.length > this.maxLog) this.log.splice(0, this.log.length - this.maxLog);
    (level === "error" ? console.warn : console.log)(`[batch]${job ? ` ${job}:` : ""} ${msg}`);
    this.changed();
  }

  /** Replace the queue (only while idle, paused or finished). */
  setJobs(list: { id: string; label: string; meta: M; status?: JobStatus; note?: string }[]) {
    if (this.status === "running" || this.status === "pausing" || this.status === "stopping") throw new Error("the run is busy");
    this.jobs = list.map((j) => ({ id: j.id, label: j.label, meta: j.meta, status: j.status ?? "pending", note: j.note, stages: [], down: 0, up: 0, attempts: 0 }));
    this.status = "idle"; this.changed(true);
  }
  get(id: string) { return this.jobs.find((j) => j.id === id); }

  start() {
    if (this.status === "running" || this.status === "stopping") return;
    if (this.status === "pausing") { this.status = "running"; this.changed(true); return; }
    this.ac = new AbortController();
    this.status = "running"; this.activeSince = Date.now();
    this.addLog(`started (${this.counts().pending} to do, ${this.concurrency} at a time)`);
    const n = Math.max(1, this.concurrency) - this.workers;
    for (let i = 0; i < n; i++) this.worker();
    this.changed(true);
  }
  /** finish the items in progress, then stop taking new ones */
  pause() { if (this.status === "running") { this.status = "pausing"; this.addLog("pausing after the items in progress"); this.changed(true); } }
  /** abort the items in progress (they go back to the queue) */
  stop() {
    if (this.status !== "running" && this.status !== "pausing") return;
    this.status = "stopping"; this.ac.abort(new StoppedError()); this.addLog("stopping", "warn"); this.changed(true);
  }
  /** put failed items (or the given ones) back in the queue */
  retry(ids?: string[]) {
    let n = 0;
    for (const j of this.jobs) if (ids ? ids.includes(j.id) : j.status === "failed") { j.status = "pending"; j.error = undefined; j.note = undefined; j.stages = []; n++; }
    if (n) { this.addLog(`${n} item${n === 1 ? "" : "s"} back in the queue`); if (this.status === "finished") this.status = "idle"; }
    this.changed(true);
  }

  counts() {
    const c: Record<JobStatus, number> = { pending: 0, running: 0, done: 0, cached: 0, skipped: 0, failed: 0 };
    for (const j of this.jobs) c[j.status]++;
    return c;
  }
  /** running time (ms), pauses excluded */
  get elapsed() { return this.activeMs + (this.activeSince ? Date.now() - this.activeSince : 0); }
  /** total bytes down / up */
  get bytes() { let d = 0, u = 0; for (const j of this.jobs) { d += j.down; u += j.up; } return { down: d, up: u }; }
  /**
   * Estimated time left (ms) from the mean duration of the items that were computed ("done") in this
   * run, or null before there is one. Cached and skipped items are quick and don't count.
   */
  eta(): { ms: number; basis: number } | null {
    const done = this.jobs.filter((j) => j.status === "done" && j.start && j.end);
    if (!done.length) return null;
    const mean = done.reduce((s, j) => s + (j.end! - j.start!), 0) / done.length;
    const running = this.jobs.filter((j) => j.status === "running").reduce((s, j) => s + Math.max(0, mean - (Date.now() - (j.start ?? Date.now()))), 0);
    return { ms: (this.counts().pending * mean + running) / Math.max(1, this.concurrency), basis: done.length };
  }

  private next(): BatchJob<M> | undefined { return this.jobs.find((j) => j.status === "pending"); }

  private async worker() {
    this.workers++;
    try {
      while (this.status === "running") {
        const job = this.next(); if (!job) break;
        await this.runOne(job);
        if (this.hooks.afterJob && (this.status === "running" || this.status === "pausing")) {
          try { await this.hooks.afterJob(job, this); } catch (e) { this.addLog(`after ${job.label}: ${errText(e)}`, "error"); }
        }
      }
    } finally {
      this.workers--;
      if (this.workers === 0) await this.settle();
    }
  }
  private async settle() {
    const left = this.next();
    if (!left && this.status === "running" && this.hooks.onFinish) {
      try { await this.hooks.onFinish(this); } catch (e) { this.addLog(`finishing: ${errText(e)}`, "error"); }
    }
    if (this.activeSince) { this.activeMs += Date.now() - this.activeSince; this.activeSince = null; }
    const was = this.status;
    this.status = was === "stopping" ? "paused" : was === "pausing" ? "paused" : this.next() ? "paused" : "finished";
    const c = this.counts();
    this.addLog(this.status === "finished"
      ? `finished: ${c.done} computed, ${c.cached} already done, ${c.skipped} skipped, ${c.failed} failed`
      : `${was === "stopping" ? "stopped" : "paused"}: ${c.pending} still to do`, c.failed && this.status === "finished" ? "warn" : "info");
    this.changed(true);
  }

  private async runOne(job: BatchJob<M>) {
    job.status = "running"; job.start = Date.now(); job.end = undefined; job.stages = []; job.error = undefined; job.note = undefined; job.attempts++;
    this.changed();
    const signal = this.ac.signal;
    const closeRunning = (status: StageStatus) => { for (const s of job.stages) if (s.status === "running") { s.status = status; s.end = Date.now(); } };
    const ctx: JobContext<M> = {
      job, signal,
      stage: (id, label) => {
        if (signal.aborted) throw new StoppedError();
        closeRunning("done");
        const s: JobStage = { id, label, status: "running", progress: 0, start: Date.now() };
        job.stages.push(s); this.changed();
        return {
          progress: (f, d) => { s.progress = Math.max(0, Math.min(1, f)); if (d !== undefined) s.detail = d; this.changed(); },
          detail: (d) => { s.detail = d; this.changed(); },
          done: (d) => { s.status = "done"; s.progress = 1; s.end = Date.now(); if (d !== undefined) s.detail = d; this.changed(); },
          skip: (d) => { s.status = "skipped"; s.end = Date.now(); if (d !== undefined) s.detail = d; this.changed(); },
        };
      },
      log: (msg, level = "info") => this.addLog(msg, level, job.label),
      bytes: (down, up) => { job.down = down; if (up !== undefined) job.up = up; this.changed(); },
    };
    try {
      const out = await this.work(ctx);
      closeRunning("done");
      job.status = out.status; job.note = out.note;
      this.addLog(`${out.status === "done" ? "done" : out.status}${out.note ? `: ${out.note}` : ""} (${fmtDuration(Date.now() - job.start)})`, "info", job.label);
    } catch (e) {
      if (signal.aborted || e instanceof StoppedError) {
        closeRunning("skipped"); job.status = "pending"; job.note = "stopped; back in the queue"; job.attempts--;
        this.addLog("stopped; back in the queue", "warn", job.label);
      } else if (e instanceof SkipJob) {
        closeRunning("skipped"); job.status = "skipped"; job.note = e.message;
        this.addLog(`skipped: ${e.message}`, "info", job.label);
      } else {
        closeRunning("failed"); job.status = "failed"; job.error = errText(e);
        this.addLog(`failed: ${job.error}`, "error", job.label);
      }
    }
    job.end = Date.now();
    this.changed();
  }
}

export const errText = (e: unknown) => String((e as Error)?.message ?? e);
/** 3 s, 4 min 05 s, 2 h 10 min */
export function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h < 48 ? `${h} h ${m} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
}
/** 812 kB, 3.4 MB, 1.20 GB */
export function fmtBytes(b: number): string {
  if (b < 1e6) return `${Math.round(b / 1e3)} kB`;
  if (b < 1e9) return `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`;
  return `${(b / 1e9).toFixed(2)} GB`;
}
