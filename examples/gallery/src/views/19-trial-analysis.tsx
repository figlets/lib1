// Trial-aligned analysis: spikes around a per-trial event, split into groups of trials. SplitAligned
// shows one unit (raster grouped by condition over one PSTH per group); RowRaster shows it in every
// trial, one row each (click to seek there), or, with `heat` rows, a pooled population's rate per
// trial (like the IBL example's region raster); alignedCounts + trialMean +
// PsthLines build population PSTHs; Heatmap (diverging) shows every unit at once; mannWhitney gives
// each unit's ROC area between two groups. On a real session, @figlets/lib1/ephys's TrialPsth computes all
// of this for every unit in one pass over the spike chunks and caches it, and TrialAnalysisPanel shows
// it by brain region (see the IBL example).
import { useEffect, useMemo, useState } from "react";
import { useResource, useClock } from "@figlets/lib1/core";
import { SplitAligned, PsthLines, Heatmap, RowRaster, alignedCounts, trialMean, smooth, mannWhitney, type Trace, type RasterRow } from "@figlets/lib1/plots";
import { units, trials } from "../synth";

export const meta = { title: "Trial analysis", pkg: "plots", blurb: "Responses split by trial condition: one unit's raster and PSTH per stimulus contrast or side, every unit as a z-scored heatmap, and a selectivity test (ROC area) per unit. The stimulus-driven units scale with contrast; unit 7 prefers right-side stimuli." };

const W: [number, number] = [-0.5, 1], BIN = 0.02;
const RAMP = ["#4b5a72", "#5e7fa8", "#7fa6d8", "#a9cdf5", "#e6f1ff"];

export default function TrialAnalysisView() {
  const T = useResource(trials);
  useEffect(() => { trials.load(); }, []);
  const [u, setU] = useState(0), [by, setBy] = useState<"contrast" | "side">("contrast");
  const D = useMemo(() => {
    if (!T.ready) return null;
    const c = trials.cols, n = trials.length, all = Array.from({ length: n }, (_, k) => k);
    const levels = [...new Set(Array.from(c.contrast))].sort((a, b) => a - b);
    return {
      events: c.stimOn,
      contrast: levels.map((x, i) => ({ label: `${x * 100}%`, color: RAMP[Math.round((i / Math.max(1, levels.length - 1)) * 4)], trials: all.filter((k) => c.contrast[k] === x) })),
      side: [{ label: "left", color: "#5ec2ff", trials: all.filter((k) => c.side[k] < 0) }, { label: "right", color: "#ff9a5e", trials: all.filter((k) => c.side[k] > 0) }],
      all,
    };
  }, [T.ready]);
  // every unit: counts per trial, z-scored PSTH (baseline: the 0.5 s before the stimulus), side selectivity 0–250 ms
  const pop = useMemo(() => {
    if (!D) return null;
    return units.map((w) => {
      const { counts, nBins } = alignedCounts(w.spikes, D.events, W[0], W[1], BIN);
      const m = trialMean(counts, nBins, BIN, D.all), nb0 = Math.round(-W[0] / BIN);
      const base = D.all.map((k) => { let s = 0; for (let b = 0; b < nb0; b++) s += counts[k * nBins + b]; return s / -W[0]; });
      const mu = base.reduce((a, b) => a + b, 0) / base.length, sd = Math.sqrt(base.reduce((a, b) => a + (b - mu) ** 2, 0) / (base.length - 1));
      const resp = (k: number) => { let s = 0; for (let b = nb0; b < nb0 + Math.round(0.25 / BIN); b++) s += counts[k * nBins + b]; return s; };
      const sel = mannWhitney(D.side[1].trials.map(resp), D.side[0].trials.map(resp));
      return { w, z: smooth(Float64Array.from(m.mean, (x) => (x - mu) / (sd + 1)), 1), mean: m.mean, sel };
    });
  }, [D]);
  const clock = useClock();
  // one row per trial, grouped (and coloured) by the chosen split, sorted by reaction time within a group
  const rows = useMemo(() => {
    if (!D) return [];
    const c = trials.cols, sp = units[u].spikes, out: (RasterRow & { k: number })[] = [];
    for (const g of by === "contrast" ? D.contrast : D.side) {
      [...g.trials].sort((x, y) => (c.feedback[x] - c.stimOn[x]) - (c.feedback[y] - c.stimOn[y])).forEach((k, i) => {
        const e = c.stimOn[k], times: number[] = [];
        for (const t of sp) { if (t >= e + W[0] && t < e + W[1]) times.push(t - e); else if (t >= e + W[1]) break; }
        out.push({ k, times: Float64Array.from(times), color: g.color, strip: g.color, sep: i === 0, group: `${g.label} (${g.trials.length})`, title: `trial ${k + 1} · ${g.label} · feedback +${((c.feedback[k] - e) * 1000).toFixed(0)} ms (${c.correct[k] ? "correct" : "error"})` });
      });
    }
    return out;
  }, [D, u, by]);
  // the stimulus-driven units pooled: their mean rate per unit in every trial, as heat rows
  const pooled = useMemo(() => {
    if (!D) return null;
    const ws = units.filter((w) => w.kind === "stimulus-driven"), c = trials.cols;
    let nb = 0; const sum: Float32Array[] = [];
    for (const w of ws) { const r = alignedCounts(w.spikes, D.events, W[0], W[1], BIN); nb = r.nBins; D.all.forEach((k) => { sum[k] ??= new Float32Array(nb); for (let b = 0; b < nb; b++) sum[k][b] += r.counts[k * nb + b] / (ws.length * BIN); }); }
    const vmax = Math.max(1, ...sum.flatMap((r) => Array.from(r))) * 0.8, out: (RasterRow & { k: number })[] = [];
    for (const g of by === "contrast" ? D.contrast : D.side) [...g.trials].sort((x, y) => (c.feedback[x] - c.stimOn[x]) - (c.feedback[y] - c.stimOn[y])).forEach((k, i) =>
      out.push({ k, times: [], heat: Float32Array.from(sum[k], (x) => x / vmax), strip: g.color, sep: i === 0, group: `${g.label} (${g.trials.length})`, title: `trial ${k + 1} · ${g.label}` }));
    return { rows: out, n: ws.length, vmax };
  }, [D, by]);
  if (!D || !pop || !pooled) return <div className="g-note">Loading the trials…</div>;
  const groups = by === "contrast" ? D.contrast : D.side;
  const popTraces: Trace[] = [
    { label: "stimulus-driven units", color: "#5ec2ff", ...meanSem(pop.filter((p) => p.w.kind === "stimulus-driven").map((p) => p.z)) },
    { label: "suppressed units", color: "#ff7fa0", ...meanSem(pop.filter((p) => p.w.kind.startsWith("suppressed")).map((p) => p.z)) },
    { label: "the others", color: "#9aa7b8", ...meanSem(pop.filter((p) => p.w.kind !== "stimulus-driven" && !p.w.kind.startsWith("suppressed")).map((p) => p.z)) },
  ];
  const heat = new Float32Array(pop.length * pop[0].z.length); pop.forEach((p, i) => heat.set(p.z, i * p.z.length));
  return (
    <div className="g-col">
      <div>Unit <select value={u} onChange={(e) => setU(+e.target.value)}>{units.map((w, i) => <option key={i} value={i}>{w.name} · {w.kind}</option>)}</select>{" "}
        split by <select value={by} onChange={(e) => setBy(e.target.value as any)}><option value="contrast">stimulus contrast</option><option value="side">stimulus side</option></select></div>
      <div className="g-grid">
        <div className="g-box"><h3>SplitAligned: {units[u].name} around stimulus onset, by {by}</h3>
          <SplitAligned spikes={units[u].spikes} events={D.events} groups={groups} window={W} binS={BIN} height={150} /></div>
        <div className="g-box"><h3>RowRaster: {units[u].name} in every trial, grouped by {by} (labelled), sorted by reaction time</h3>
          <div style={{ maxHeight: 260, overflow: "auto" }}>
            <RowRaster rows={rows} range={W} rowHeight={2} marks={[{ t: 0, color: "#ffffff", label: "stimulus" }]}
              overlay={(g, X, _y, _h, f) => { if (!f) return; const k = rows.findIndex((r) => f.t >= trials.cols.stimOn[r.k] + W[0] && f.t < trials.cols.stimOn[r.k] + W[1]); if (k < 0) return; const r = rows[k]; g.fillStyle = "#ffd36b"; g.fillRect(Math.round(X(f.t - trials.cols.stimOn[r.k])), _y(k) - 3, 2, 8); }}
              onPick={(r, x) => { clock.pause(); clock.seek(trials.cols.stimOn[rows[r].k] + x); }} axis="s from stimulus" />
          </div>
          <div className="g-note">Hover a row for the trial; click to seek there (the playhead shows on its trial).</div></div>
        <div className="g-box"><h3>RowRaster with heat rows: the {pooled.n} stimulus-driven units pooled, every trial, grouped by {by}</h3>
          <div style={{ maxHeight: 260, overflow: "auto" }}>
            <RowRaster rows={pooled.rows} range={W} rowHeight={2} marks={[{ t: 0, color: "#ffffff", label: "stimulus" }]}
              onPick={(r, x) => { clock.pause(); clock.seek(trials.cols.stimOn[pooled.rows[r].k] + x); }} axis="s from stimulus" />
          </div>
          <div className="g-note">Each row is a trial; the colour is the units' mean rate (0 to {pooled.vmax.toFixed(0)} Hz). A region's units pooled this way are the IBL example's Region raster.</div></div>
        <div className="g-box"><h3>PsthLines: population, z-scored to the pre-stimulus baseline (mean ± SEM across units)</h3>
          <PsthLines traces={popTraces} t0={W[0]} binS={BIN} unit="z" zero height={170} /></div>
        <div className="g-box"><h3>Heatmap (diverging): every unit's z-scored PSTH; click a row</h3>
          <Heatmap data={heat} rows={pop.length} cols={pop[0].z.length} height={170} diverging range={[-4, 4]} rowColors={pop.map((p) => p.w.color)}
            xMarks={[-W[0] / (W[1] - W[0])]} highlight={u} onPickRow={setU} />
          <div className="g-note">Orange above baseline, blue below; rows are units 1–12, the left strip their colour.</div></div>
        <div className="g-box"><h3>mannWhitney: side selectivity, 0–250 ms (ROC area, right vs left)</h3>
          <table style={{ fontSize: 12, width: "100%" }}><tbody>{pop.map((p, i) => (
            <tr key={i} style={{ cursor: "pointer", background: i === u ? "rgba(127,178,255,0.15)" : undefined }} onClick={() => setU(i)}>
              <td style={{ color: p.w.color }}>{p.w.name}</td><td className="g-note">{p.w.kind}</td>
              <td style={{ textAlign: "right" }}>{p.sel.auc.toFixed(2)}</td><td style={{ textAlign: "right" }} className={p.sel.p < 0.01 ? "" : "g-note"}>p = {p.sel.p < 1e-4 ? p.sel.p.toExponential(0) : p.sel.p.toFixed(3)}</td>
            </tr>))}</tbody></table></div>
      </div>
    </div>
  );
}

function meanSem(rows: Float64Array[]) {
  const nb = rows[0]?.length ?? 0, mean = new Float64Array(nb), sem = new Float64Array(nb), n = rows.length;
  for (let b = 0; b < nb; b++) { let s = 0, s2 = 0; for (const r of rows) { s += r[b]; s2 += r[b] ** 2; } mean[b] = s / n; sem[b] = n > 1 ? Math.sqrt(Math.max(0, (s2 - n * mean[b] ** 2) / (n - 1)) / n) : 0; }
  return { mean, sem, n };
}
