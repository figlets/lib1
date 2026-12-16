// The batch job's page: what it does, the options, the study index's state, and the run's progress
// (BatchView). The app gives the study's config and its `prepare` (see batch.ts).
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { errText } from "../core/index";
import { BatchView, batchCsv, saveText, useBatch, useDomTips } from "../layout/index";
import { UploadKeyLink, useUploadKey } from "../derived-cache/index";
import { StudyBatch, type Prepare, type StudyBatchOptions } from "./batch";
import { studyPage, type StudyConfig } from "./config";

export function StudyBatchPage({ config: c, prepare, reads, extraSets, shareSpikesSize = "≈ 100–300 MB each", sharePsthSize = "≈ 4 MB each", extraColumns }: {
  config: StudyConfig; prepare: Prepare;
  /** what a session costs to read, e.g. "the trials and the spike times (from the shared cache, or ~250 MB from the NWB file)" */
  reads: ReactNode;
  /** the app's own sets (StudyConfig.sets), in words, e.g. "each tone's pupil and running state" */
  extraSets?: ReactNode;
  shareSpikesSize?: string; sharePsthSize?: string;
  /** extra columns for the CSV report */
  extraColumns?: (meta: Record<string, unknown>) => Record<string, string | number>;
}) {
  useDomTips();
  const B = useMemo(() => new StudyBatch(c, prepare), [c, prepare]);
  (window as any).fg = { batch: B };
  useBatch(B.run);
  const { key, who } = useUploadKey();
  const [survey, setSurvey] = useState<{ done: number; total: number; what: string } | null>({ done: 0, total: 0, what: "starting" });
  const [error, setError] = useState<string | null>(null);
  const [opts, setOpts] = useState<StudyBatchOptions>(B.opts);
  useEffect(() => { B.opts = opts; }, [opts]);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; started.current = true;
    B.survey((done, total, what) => setSurvey({ done, total, what })).then(() => setSurvey(null), (e) => setError(errText(e)));
  }, [B]);
  useEffect(() => { document.title = `Study batch · ${c.title}`; }, [c]);
  const R = B.run, busy = R.status === "running" || R.status === "pausing" || R.status === "stopping";
  const counts = R.counts(), I = B.index, dry = !key, study = studyPage(c);
  return (
    <div style={{ maxWidth: 1180, margin: "0 auto", padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="fg-card fg-row" style={{ flexWrap: "wrap", gap: 12 }}>
        <b>{c.title} · study batch job</b>
        <span className="fg-dim">every session's trial analysis, summarised into the shared cache for the study view</span>
        <span style={{ flex: 1 }} />
        <a href={I?.source === "built" && dry ? `${study}?local=1` : study} target="_blank" rel="noopener">Study view ↗</a>
        <span style={{ fontSize: 11 }}><UploadKeyLink /></span>
      </div>

      <div className="fg-card" style={{ lineHeight: 1.55, fontSize: 12.5 }}>
        <div>For each session it opens the NWB file on DANDI and reads {reads}, computes the trial PSTHs and the per-unit tests, and summarises them. Every {opts.indexEvery} sessions, and at the end, it {dry ? "rebuilds" : "publishes a new generation of"} the study index the study view reads.</div>
        <div style={{ marginTop: 6 }}>It first checks, for every session, which of the sets it needs are already in the shared cache: the spike times, {extraSets ? <>{extraSets}, </> : null}the trial PSTHs and the summary. A session that has them all is done; the others are redone, and {dry ? "(with an upload key) " : ""}what was missing is shared: spike times {shareSpikesSize}, trial PSTHs {sharePsthSize}, a summary ≈ 150 kB. So you can stop and resume later, here or in another browser, and a new version of the design or of the summaries is picked up by itself.</div>
        {dry
          ? <div style={{ marginTop: 6, color: "#ffd36b" }}>No upload key: this is a <b>dry run</b>. Nothing is uploaded; the study index is kept in this browser, and the study view can preview it (<a href={`${study}?local=1`} target="_blank" rel="noopener">study view, preview</a>). Add an upload key (top right) to share the results.</div>
          : <div style={{ marginTop: 6 }} className="fg-dim">Uploading as <b style={{ color: "var(--fg-text)" }}>{who?.name ?? "…"}</b>.</div>}
        <div style={{ marginTop: 6 }} className="fg-dim">Keep this tab visible while it runs (in its own window, say): browsers slow down background tabs. It keeps the screen awake where the browser allows.</div>
      </div>

      <div className="fg-card fg-row" style={{ flexWrap: "wrap", gap: 16, fontSize: 12.5 }}>
        <label>update the index every <input type="number" min={1} max={500} value={opts.indexEvery} disabled={busy} onChange={(e) => setOpts({ ...opts, indexEvery: Math.max(1, Number(e.target.value) || 10) })} style={{ width: 52 }} /> sessions</label>
      </div>

      <div className="fg-card fg-row" style={{ flexWrap: "wrap", gap: 12, fontSize: 12.5 }}>
        <b>Study index</b>
        {I ? <span>generation {I.generation} · {I.index.meta.sessions.length} session{I.index.meta.sessions.length === 1 ? "" : "s"} · {I.index.nUnits.toLocaleString()} units · {I.index.meta.regions.length} region{I.index.meta.regions.length === 1 ? "" : "s"} · built {new Date(I.index.meta.builtAt).toLocaleString()} <span className="fg-dim">({I.source === "cache" ? "from the shared cache" : dry ? "built in this run, kept in this browser" : "published in this run"})</span></span>
          : <span className="fg-dim">{survey ? "…" : "none yet"}</span>}
        <span style={{ flex: 1 }} />
        <button disabled={busy || !!survey || !!R.activity || !(counts.done + counts.cached)} onClick={() => B.updateIndex()} title="Add the sessions summarised so far to the index now">Update the index now</button>
        <button disabled={!R.jobs.length} onClick={() => saveText(`${c.key}-study-batch-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`, batchCsv(R, (j) => ({ asset: j.meta.asset, ...(extraColumns?.(j.meta) ?? {}) })))} title="Every session's status, outcome, bytes and time, as CSV">Download report</button>
      </div>

      {error && <div className="fg-card err">Couldn't list the sessions: {error}</div>}
      {survey && !error && (
        <div className="fg-card">
          <div className="fg-row" style={{ gap: 8 }}><b>Preparing</b><span className="fg-dim">{survey.what}{survey.total ? ` · ${survey.done} of ${survey.total}` : ""}</span></div>
          <div className="fg-batch-bar" style={{ marginTop: 6 }}><span style={{ width: `${survey.total ? (100 * survey.done) / survey.total : 3}%`, background: "#5aa9e6" }} /></div>
        </div>
      )}
      {!survey && <BatchView run={R} link={(j) => `${c.sessionPage ?? "./"}?session=${encodeURIComponent(j.id)}`}
        controls={counts.pending && !busy && !R.elapsed ? <span className="fg-dim">{counts.pending} to do{counts.cached ? `, ${counts.cached} already done` : ""}</span> : null} />}
    </div>
  );
}
