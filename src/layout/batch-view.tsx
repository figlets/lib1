// The progress of a BatchRun (@figlets/lib1/core): controls, a status bar with counts, time left and data
// moved, the items in progress with their stages, a table of every item (filterable, expandable)
// and the log. While it runs it keeps the screen awake (where the browser allows), warns before the
// page is closed, and notes when the tab is hidden (background tabs can be slowed down).
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { fmtBytes, fmtDuration, type BatchJob, type BatchRun, type JobStatus, type LogLevel } from "../core/index";

export const JOB_COLORS: Record<JobStatus, string> = { done: "#5fd08a", cached: "#5aa9e6", skipped: "#8792a2", failed: "#ff6b6b", running: "#ffd36b", pending: "#2a3442" };
const JOB_LABELS: Record<JobStatus, string> = { done: "computed", cached: "already done", skipped: "skipped", failed: "failed", running: "running", pending: "to do" };

/** Re-render when the run changes (coalesced). */
export function useBatch<M>(run: BatchRun<M>) {
  return useSyncExternalStore((f) => run.subscribe(f), () => run.version, () => run.version);
}

/** Keep the screen awake while `on` (Screen Wake Lock API, where available), and ask before leaving. */
export function useKeepAwake(on: boolean) {
  const [state, setState] = useState<"off" | "on" | "unavailable">("off");
  const [hidden, setHidden] = useState(typeof document !== "undefined" && document.visibilityState === "hidden");
  useEffect(() => {
    const vis = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", vis);
    return () => document.removeEventListener("visibilitychange", vis);
  }, []);
  useEffect(() => {
    if (!on) { setState("off"); return; }
    let lock: any = null, live = true;
    const get = async () => {
      try { lock = await (navigator as any).wakeLock?.request("screen"); if (!lock) { setState("unavailable"); return; } setState("on"); lock.addEventListener?.("release", () => live && setState("off")); }
      catch { setState("unavailable"); }
    };
    get();
    const vis = () => { if (document.visibilityState === "visible" && live) get(); };
    const leave = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    document.addEventListener("visibilitychange", vis); window.addEventListener("beforeunload", leave);
    return () => { live = false; lock?.release?.().catch(() => {}); document.removeEventListener("visibilitychange", vis); window.removeEventListener("beforeunload", leave); };
  }, [on]);
  return { wake: state, hidden };
}

const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function BatchView<M>({ run, link, controls, empty }: {
  run: BatchRun<M>;
  /** a link for an item (e.g. its page), shown in the table */
  link?: (job: BatchJob<M>) => string | null;
  /** extra controls beside the buttons */
  controls?: ReactNode;
  /** shown instead of the table when there are no items */
  empty?: ReactNode;
}) {
  useBatch(run);
  const busy = run.status === "running" || run.status === "pausing" || run.status === "stopping";
  const { wake, hidden } = useKeepAwake(busy);
  const [hiddenSince, setHiddenSince] = useState<number | null>(null);
  useEffect(() => {
    if (busy && hidden) { setHiddenSince(Date.now()); run.addLog("the tab is hidden: the browser may slow the work down; keep it visible (e.g. in its own window)", "warn"); }
    else setHiddenSince(null);
  }, [busy, hidden]);
  const c = run.counts(), total = run.jobs.length, eta = run.eta(), B = run.bytes;
  const finished = c.done + c.cached + c.skipped + c.failed;
  // a 1 s tick for the clocks while running
  const [, tick] = useState(0);
  useEffect(() => { if (!busy) return; const h = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(h); }, [busy]);
  const [filter, setFilter] = useState<JobStatus | "all">("all");
  const running = run.jobs.filter((j) => j.status === "running");

  return (
    <div className="fg-batch">
      <div className="fg-row" style={{ flexWrap: "wrap", gap: 8 }}>
        {!busy && <button className="on" disabled={!c.pending} onClick={() => run.start()} title="Work through the items still to do">{run.status === "paused" ? "Resume" : "Start"}</button>}
        {run.status === "running" && <button onClick={() => run.pause()} title="Finish the items in progress, then stop">Pause</button>}
        {run.status === "pausing" && <button onClick={() => run.start()} title="Keep going after all">Keep going</button>}
        {(run.status === "running" || run.status === "pausing") && <button onClick={() => run.stop()} title="Abort the items in progress now (they go back to the queue)">Stop now</button>}
        <button disabled={!c.failed} onClick={() => run.retry()} title="Put the failed items back in the queue">Retry failed{c.failed ? ` (${c.failed})` : ""}</button>
        <label className="fg-dim" title="Items worked on at the same time">at a time <select value={run.concurrency} disabled={busy} onChange={(e) => { run.concurrency = Number(e.target.value); run.changed(true); }}>{[1, 2, 3].map((n) => <option key={n}>{n}</option>)}</select></label>
        {controls}
        <span style={{ flex: 1 }} />
        <span className="fg-dim" style={{ fontSize: 12 }}>
          {busy && (wake === "on" ? "keeping the screen awake" : wake === "unavailable" ? "can't keep the screen awake: turn off sleep while it runs" : "")}
        </span>
      </div>

      <div className="fg-batch-summary">
        <div className="fg-batch-bar" title={`${finished} of ${total} finished`}>
          {(["done", "cached", "skipped", "failed", "running"] as JobStatus[]).map((s) => c[s] ? <span key={s} style={{ width: `${(100 * c[s]) / Math.max(1, total)}%`, background: JOB_COLORS[s] }} /> : null)}
        </div>
        <div className="fg-row" style={{ flexWrap: "wrap", gap: 6, marginTop: 6 }}>
          <button className={`fg-chip${filter === "all" ? " on" : ""}`} onClick={() => setFilter("all")}>all {total}</button>
          {(["running", "pending", "done", "cached", "skipped", "failed"] as JobStatus[]).map((s) => (
            <button key={s} className={`fg-chip${filter === s ? " on" : ""}`} onClick={() => setFilter(filter === s ? "all" : s)} disabled={!c[s]}>
              <span className="dot" style={{ background: JOB_COLORS[s] }} /> {JOB_LABELS[s]} {c[s]}
            </button>
          ))}
        </div>
        <div className="fg-batch-stats">
          <span><b>{run.status === "finished" ? "finished" : run.status}</b>{run.activity ? ` · ${run.activity}` : ""}</span>
          <span title="Running time (pauses excluded)">elapsed {fmtDuration(run.elapsed)}</span>
          <span title={eta ? `Mean time of the ${eta.basis} item${eta.basis === 1 ? "" : "s"} computed in this run, times the items still to do${run.concurrency > 1 ? `, divided by ${run.concurrency} at a time` : ""}` : "Shown once an item has been computed"}>
            time left {eta ? `≈ ${fmtDuration(eta.ms)}` : "–"}
          </span>
          <span title="Downloaded / uploaded by this run">↓ {fmtBytes(B.down)} · ↑ {fmtBytes(B.up)}</span>
          {hiddenSince && <span style={{ color: JOB_COLORS.running }}>tab hidden: work may be slowed</span>}
        </div>
      </div>

      {running.map((j) => <RunningJob key={j.id} job={j} link={link?.(j) ?? null} />)}

      {total ? <JobTable run={run} filter={filter} link={link} /> : empty}
      <LogView run={run} />
    </div>
  );
}

function StageRows({ job }: { job: BatchJob<any> }) {
  return (
    <div className="fg-batch-stages">
      {job.stages.map((s, i) => (
        <div key={i} className={`st ${s.status}`}>
          <span className="ic">{s.status === "done" ? "✓" : s.status === "failed" ? "✗" : s.status === "skipped" ? "–" : "▸"}</span>
          <span className="lb">{s.label}</span>
          <span className="pb">{s.status === "running" && <span style={{ width: `${Math.round(s.progress * 100)}%` }} />}</span>
          <span className="dt" title={s.detail}>{s.detail}</span>
          <span className="tm">{fmtDuration((s.end ?? Date.now()) - s.start)}</span>
        </div>
      ))}
      {job.error && <div className="err">{job.error}</div>}
    </div>
  );
}

function RunningJob({ job, link }: { job: BatchJob<any>; link: string | null }) {
  return (
    <div className="fg-card fg-batch-running">
      <div className="fg-row" style={{ gap: 8 }}>
        <span className="dot" style={{ background: JOB_COLORS.running }} />
        <b>{job.label}</b>
        {link && <a href={link} target="_blank" rel="noopener">open</a>}
        {job.attempts > 1 && <span className="fg-dim">attempt {job.attempts}</span>}
        <span style={{ flex: 1 }} />
        <span className="fg-dim">↓ {fmtBytes(job.down)}{job.up ? ` · ↑ ${fmtBytes(job.up)}` : ""} · {fmtDuration(Date.now() - (job.start ?? Date.now()))}</span>
      </div>
      <StageRows job={job} />
    </div>
  );
}

function JobTable<M>({ run, filter, link }: { run: BatchRun<M>; filter: JobStatus | "all"; link?: (job: BatchJob<M>) => string | null }) {
  const [open, setOpen] = useState<string | null>(null);
  const [limit, setLimit] = useState(200);
  const rows = run.jobs.map((j, i) => ({ j, i })).filter(({ j }) => filter === "all" || j.status === filter);
  return (
    <div className="fg-batch-table">
      <table>
        <thead><tr><th>#</th><th>item</th><th>status</th><th>outcome</th><th title="Downloaded">↓</th><th title="Uploaded">↑</th><th>time</th></tr></thead>
        <tbody>
          {rows.slice(0, limit).map(({ j, i }) => {
            const href = link?.(j);
            return [
              <tr key={j.id} className={open === j.id ? "open" : ""} onClick={() => setOpen(open === j.id ? null : j.id)} style={{ cursor: "pointer" }}>
                <td className="fg-dim">{i + 1}</td>
                <td>{j.label}{href && <> <a href={href} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()} title="Open this item's page">↗</a></>}</td>
                <td><span className="dot" style={{ background: JOB_COLORS[j.status] }} /> {JOB_LABELS[j.status]}{j.attempts > 1 ? ` ×${j.attempts}` : ""}</td>
                <td className={j.error ? "err" : "fg-dim"} title={j.error ?? j.note}>{j.error ?? j.note ?? (j.status === "running" ? j.stages.at(-1)?.label : "")}</td>
                <td className="num">{j.down ? fmtBytes(j.down) : ""}</td>
                <td className="num">{j.up ? fmtBytes(j.up) : ""}</td>
                <td className="num">{j.start ? fmtDuration((j.end ?? Date.now()) - j.start) : ""}</td>
              </tr>,
              open === j.id && <tr key={`${j.id}-x`} className="detail"><td /><td colSpan={6}>
                {j.stages.length ? <StageRows job={j} /> : <span className="fg-dim">{j.status === "pending" ? "not started" : "no stages recorded in this run"}</span>}
                <JobLog run={run} job={j} />
              </td></tr>,
            ];
          })}
        </tbody>
      </table>
      {rows.length > limit && <button style={{ margin: 6 }} onClick={() => setLimit(limit + 500)}>show {Math.min(500, rows.length - limit)} more</button>}
    </div>
  );
}

function JobLog({ run, job }: { run: BatchRun<any>; job: BatchJob<any> }) {
  const lines = run.log.filter((l) => l.job === job.label).slice(-30);
  if (!lines.length) return null;
  return <div className="fg-batch-log small">{lines.map((l, i) => <div key={i} className={l.level}><span className="t">{time(l.t)}</span> {l.msg}</div>)}</div>;
}

function LogView({ run }: { run: BatchRun<any> }) {
  const [level, setLevel] = useState<LogLevel | "all">("all");
  const [follow, setFollow] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => run.log.filter((l) => level === "all" || l.level === level || (level === "warn" && l.level === "error")).slice(-400), [run.version, level]);
  useEffect(() => { if (follow && box.current) box.current.scrollTop = box.current.scrollHeight; }, [lines, follow]);
  const copy = () => navigator.clipboard?.writeText(run.log.map((l) => `${new Date(l.t).toISOString()} ${l.level} ${l.job ? `${l.job}: ` : ""}${l.msg}`).join("\n"));
  return (
    <div className="fg-card" style={{ padding: 0 }}>
      <div className="fg-row" style={{ gap: 6, padding: "4px 8px", borderBottom: "1px solid var(--fg-line)" }}>
        <b style={{ fontSize: 12 }}>Log</b>
        {(["all", "warn", "error"] as const).map((l) => <button key={l} className={`fg-chip${level === l ? " on" : ""}`} onClick={() => setLevel(l)}>{l === "all" ? "everything" : l === "warn" ? "warnings & errors" : "errors"}</button>)}
        <span style={{ flex: 1 }} />
        <label className="fg-dim" style={{ fontSize: 11 }}><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> follow</label>
        <button className="fg-chip" onClick={copy} title="Copy the whole log">copy</button>
      </div>
      <div ref={box} className="fg-batch-log">
        {lines.map((l, i) => <div key={i} className={l.level}><span className="t">{time(l.t)}</span> {l.job && <b>{l.job}</b>} {l.msg}</div>)}
        {!lines.length && <div className="fg-dim">nothing yet</div>}
      </div>
    </div>
  );
}

/** CSV of the items (id, label, status, note or error, bytes, seconds), e.g. for a report download. */
export function batchCsv<M>(run: BatchRun<M>, extra?: (job: BatchJob<M>) => Record<string, string | number>): string {
  const q = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = run.jobs.map((j) => ({ id: j.id, label: j.label, status: j.status, outcome: j.error ?? j.note ?? "", down_bytes: j.down, up_bytes: j.up, seconds: j.start && j.end ? ((j.end - j.start) / 1000).toFixed(1) : "", attempts: j.attempts, ...(extra?.(j) ?? {}) }));
  const head = Object.keys(rows[0] ?? { id: 0 });
  return [head.join(","), ...rows.map((r) => head.map((h) => q((r as any)[h])).join(","))].join("\n");
}
/** Offer a text as a file to save. */
export function saveText(name: string, text: string, type = "text/csv") {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
