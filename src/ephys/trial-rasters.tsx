// Trial-by-trial rasters for the trial analysis panel: one unit across every trial (aligned to a
// chosen event, grouped by a split, sortable by when another event happened), one region across
// every trial (its shown units pooled, as a rate strip per trial), and one trial across every shown
// unit (the trial at the playhead, aligned to a chosen event). Only the chosen event is
// drawn (a line), so nothing covers the spikes; the other events' times are in the hover text. Clicking a spot in either pauses
// the clock there, so the rest of the app (the probe view's raw voltage, the video, the timeline)
// shows that moment. They need only the design and the spikes, not the cached PSTHs.
import { useEffect, useMemo, useState } from "react";
import { useClock, useTime, fmtTime } from "../core/index";
import { RowRaster, PsthLines, smooth, type RasterRow, type RasterMark } from "../plots/index";
import { sequentialRgb, rgbCss } from "../core/index";
import type { ChunkedSpikes } from "./spikes";
import { useUnitView, useSpikeTrain } from "./units-ui";
import type { UnitView } from "./unit-view";
import type { EphysData } from "./ephys-data";
import { trialAt, trialSpan, trialLabels, type TrialDesign } from "./trials";

const lb = (a: ArrayLike<number>, x: number) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; };

/** the alignment picker ("Aligned to …") */
function AlignSelect({ d, value, onChange }: { d: TrialDesign; value: string; onChange: (id: string) => void }) {
  return <label className="fg-dim">aligned to <select value={value} onChange={(e) => onChange(e.target.value)}>{d.alignments.map((a) => <option key={a.id} value={a.id}>{a.label.toLowerCase()}</option>)}</select></label>;
}
/** the design's splits as ways to group trials, whatever the alignment (splits with the same groups, e.g. "All trials" per alignment, appear once) */
function groupings(d: TrialDesign) {
  const seen = new Set<string>();
  return d.splits.filter((s) => { const k = `${s.label}|${s.groups.map((g) => `${g.id}:${g.trials.length}`).join(",")}`; if (seen.has(k)) return false; seen.add(k); return true; });
}
/** "first wheel movement +312 ms · feedback +804 ms": the trial's other events relative to the chosen one */
function otherEvents(d: TrialDesign, k: number, align: string, e: number) {
  return d.alignments.filter((a) => a.id !== align && a.times[k] === a.times[k]).map((a) => { const ms = (a.times[k] - e) * 1000; return `${a.label.toLowerCase()} ${ms >= 0 ? "+" : "−"}${Math.abs(ms).toFixed(0)} ms`; }).join(" · ");
}
function RawButton({ onShowRaw }: { onShowRaw?: () => void }) {
  return onShowRaw ? <button onClick={onShowRaw} title="Open the probe view with the raw voltage at the playhead (pauses at 0.1×; raw voltage streams ~3 MB/s per probe)">Raw voltage here</button> : null;
}

/** One unit (the focused one) across every trial, aligned to a chosen event, grouped by a split. */
export function UnitTrialRaster({ design: D, ephys, view, onShowRaw }: { design: TrialDesign; ephys: EphysData; view: UnitView; onShowRaw?: () => void }) {
  const V = useUnitView(view), clock = useClock();
  const u = V.list[V.selected[0]], spikes = useSpikeTrain(ephys, u?.row);
  const G = useMemo(() => groupings(D), [D]);
  // default grouping: the one covering the most trials, the finest on a tie (e.g. side × contrast)
  const [splitId, setSplit] = useState(() => {
    const cover = (s: TrialDesign["splits"][number]) => new Set(s.groups.flatMap((g) => g.trials)).size;
    const c = G.filter((s) => s.groups.length > 1).sort((x, y) => cover(y) - cover(x) || y.groups.length - x.groups.length);
    return (c[0] ?? G[0]).id;
  });
  const [alignId, setAlign] = useState(D.alignments[0]?.id ?? ""), [sortBy, setSortBy] = useState("trial"), [winI, setWinI] = useState(0);
  const S = G.find((s) => s.id === splitId) ?? G[0], A = D.alignments.find((a) => a.id === alignId) ?? D.alignments[0];
  const WINDOWS: [number, number][] = [A.window, [-1, 2], [-0.2, 0.5]], W = WINDOWS[winI] ?? A.window;
  const R = useMemo(() => {
    if (!spikes) return null;
    const rows: (RasterRow & { trial: number })[] = [], rowOf = new Map<number, number>();
    const key = (k: number) => (sortBy === "trial" ? k : (D.alignments.find((a) => a.id === sortBy)?.times[k] ?? NaN) - A.times[k]);
    for (const g of S.groups) {
      const ks = g.trials.filter((k) => A.times[k] === A.times[k]).sort((x, y) => { const p = key(x), q = key(y); return (p === p ? 0 : 1) - (q === q ? 0 : 1) || p - q || x - y; });
      ks.forEach((k, i) => {
        const e = A.times[k], out: number[] = [];
        for (let j = lb(spikes, e + W[0]); j < spikes.length && spikes[j] < e + W[1]; j++) out.push(spikes[j] - e);
        rowOf.set(k, rows.length);
        const other = otherEvents(D, k, A.id, e);
        rows.push({ trial: k, times: Float64Array.from(out), color: g.color, strip: g.color, sep: i === 0, group: `${g.label} (${ks.length})`, title: `Trial ${k + 1} · ${trialLabels(D, k).join(" · ")}${other ? ` · ${other}` : ""}` });
      });
    }
    return { rows, rowOf };
  }, [spikes, S, A, sortBy, W[0], W[1], D]);
  if (!u) return <div className="fg-dim" style={{ padding: 6 }}>Focus a unit (click one in the Units panel or a row of the heatmap) to see its spikes in every trial.</div>;
  const order = V.shown.order, at = order.indexOf(u.index), step = (d: number) => { const n = order[at + d]; if (n !== undefined) view.focus(n); };
  const n = R?.rows.length ?? 0, rowHeight = n > 400 ? 2 : n > 150 ? 3 : 5;
  return (
    <div>
      <div className="fg-row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 6, fontSize: 12 }}>
        <button onClick={() => step(-1)} disabled={at <= 0} title="Previous shown unit">‹</button>
        <b style={{ color: V.color[u.index] }}>Unit {u.row}</b><span className="fg-dim">{u.beryl}</span>
        <button onClick={() => step(1)} disabled={at < 0 || at >= order.length - 1} title="Next shown unit">›</button>
        <AlignSelect d={D} value={A.id} onChange={(id) => { setAlign(id); if (sortBy === id) setSortBy("trial"); }} />
        <label className="fg-dim">grouped by <select value={S.id} onChange={(e) => setSplit(e.target.value)}>{G.map((s) => <option key={s.id} value={s.id}>{s.label.toLowerCase()}</option>)}</select></label>
        <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} title="Order of the trials within each group">
          <option value="trial">trials in order</option>
          {D.alignments.filter((a) => a.id !== A.id).map((a) => <option key={a.id} value={a.id}>by time of {a.label.toLowerCase()}</option>)}
        </select>
        <select value={winI} onChange={(e) => setWinI(+e.target.value)}>{WINDOWS.map((w, i) => <option key={i} value={i}>{w[0]} to +{w[1]} s</option>)}</select>
        <RawButton onShowRaw={onShowRaw} />
      </div>
      <div className="fg-dim" style={{ fontSize: 11, marginBottom: 4 }}>
        One row per trial ({n}), 0 = {A.label.toLowerCase()} (white line), grouped by {S.label.toLowerCase()} (labels on the left, with trial counts).
        Hover a row for the trial's other events. The trial at the playhead is outlined; click to go to that moment.
      </div>
      {!R ? <div className="fg-dim">reading the unit's spikes…</div> : <>
        <RowRaster rows={R.rows} range={W} rowHeight={rowHeight} marks={[{ t: 0, color: "#ffffff" }]}
          overlay={(g, X, rowY, rh, f) => {
            if (!f) return; const k = trialAt(D, f.t), r = R.rowOf.get(k); if (r === undefined) return;
            g.strokeStyle = "#ffd36b"; g.lineWidth = 1; g.strokeRect(0.5, rowY(r) - 1.5, g.canvas.clientWidth - 1, Math.max(2, rh) + 3);
            const x = f.t - A.times[k]; if (x >= W[0] && x <= W[1]) { g.fillStyle = "#ffd36b"; g.fillRect(Math.round(X(x)) - 1, rowY(r) - 4, 2, Math.max(2, rh) + 8); }
          }}
          onPick={(r, x) => { const k = R.rows[r].trial; clock.pause(); clock.seek(A.times[k] + x); }} axis={`s from ${A.label.toLowerCase()}`} />
      </>}
    </div>
  );
}

/** Every shown unit in one trial: the trial at the playhead (it follows the clock), with its events. */
export function TrialUnitRaster({ design: D, ephys, view, onShowRaw }: { design: TrialDesign; ephys: EphysData; view: UnitView; onShowRaw?: () => void }) {
  const V = useUnitView(view), clock = useClock(), t = useTime(4), sp = ephys.spikes;
  const [alignId, setAlign] = useState(D.alignments[0]?.id ?? "");
  const A = D.alignments.find((x) => x.id === alignId) ?? D.alignments[0];
  const k = Math.max(0, trialAt(D, t)), [a, b] = trialSpan(D, k), ref0 = A?.times[k], hasRef = ref0 !== undefined && ref0 === ref0, ref = hasRef ? ref0 : a;
  const [chunks, setChunks] = useState(0);
  useEffect(() => sp.onChunk(() => setChunks((x) => x + 1)) as unknown as () => void, [sp]);
  useEffect(() => { sp.load().then(() => sp.want(a - 1, b + 1)); }, [sp, a, b]);
  const complete = sp.ready && sp.has(a, b);
  const R = useMemo(() => {
    if (!sp.ready) return null;
    const order = V.shown.order, per = new Map<number, number[]>(order.map((u) => [u, []]));
    sp.forEach(a, b, (time, u) => per.get(u)?.push(time - ref), false);
    const L = V.list;
    const rows: RasterRow[] = order.map((u) => ({ times: Float64Array.from(per.get(u)!), color: V.color[u], strip: V.color[u], title: `Unit ${L[u].row} · ${L[u].beryl || "no region"} · ${per.get(u)!.length} spikes in this trial` }));
    return { rows, order };
  }, [sp, sp.ready, a, b, ref, V.version, chunks]);
  const marks: RasterMark[] = hasRef ? [{ t: 0, color: "#ffffff" }] : [];
  const go = (d: number) => { const j = Math.max(0, Math.min(D.nTrials - 1, k + d)); clock.seek(trialSpan(D, j)[0]); };
  const sel = V.selected[0], hi = R && sel !== undefined ? R.order.indexOf(sel) : -1;
  const n = R?.rows.length ?? 0;
  return (
    <div>
      <div className="fg-row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 6, fontSize: 12 }}>
        <button onClick={() => go(-1)} disabled={k <= 0} title="Previous trial">‹</button>
        <b>Trial {k + 1}</b><span className="fg-dim">of {D.nTrials}</span>
        <button onClick={() => go(1)} disabled={k >= D.nTrials - 1} title="Next trial">›</button>
        <span>{trialLabels(D, k).join(" · ")}</span>
        <span className="fg-dim">{fmtTime(a, 1)}–{fmtTime(b, 1)}</span>
        <AlignSelect d={D} value={A?.id ?? ""} onChange={setAlign} />
        <RawButton onShowRaw={onShowRaw} />
      </div>
      <div className="fg-dim" style={{ fontSize: 11, marginBottom: 4 }}>
        The trial at the playhead (it follows the clock; ‹ › step), one row per shown unit ({n}) in the Units panel's order and colours;
        {hasRef ? <> 0 = {A!.label.toLowerCase()} (white line){otherEvents(D, k, A!.id, ref) ? `; ${otherEvents(D, k, A!.id, ref)}` : ""}.</> : <> this trial has no {A?.label.toLowerCase()}: time from the trial's start.</>}
        {" "}Click to go to that moment and focus the unit.{!complete && sp.ready ? " Loading spike chunks…" : ""}
      </div>
      {!R ? <div className="fg-dim">{sp.state.status === "absent" ? sp.absentNote ?? "no spike data" : "loading the spikes…"}</div> : <>
        <RowRaster rows={R.rows} range={[a - ref, b - ref]} rowHeight={n > 200 ? 2 : n > 80 ? 3 : 5} marks={marks} highlight={hi}
          overlay={(g, X, _rowY, _rh, f) => { if (!f) return; const x = f.t - ref; if (x >= a - ref && x <= b - ref) { g.fillStyle = "#ffd36b"; g.fillRect(Math.round(X(x)), 0, 1.5, g.canvas.clientHeight); } }}
          onPick={(r, x) => { view.focus(R.order[r]); clock.pause(); clock.seek(ref + x); }} axis={`s from ${hasRef ? A!.label.toLowerCase() : "trial start"}`} />
      </>}
    </div>
  );
}

// ------------------------------------------------------------------ region raster

/** Every spike of the main set within a window around each trial's event: unit, trial and time from the event. */
type Pool = { unit: Uint16Array; trial: Uint16Array; dt: Float32Array };
const pools = new WeakMap<ChunkedSpikes, Map<string, Promise<Pool>>>();
/** Read (once per alignment and window) the spikes around every trial's event, in one pass over the spike chunks. */
function alignedPool(sp: ChunkedSpikes, times: ArrayLike<number>, key: string, W: [number, number], onProgress: (f: number) => void): Promise<Pool> {
  let m = pools.get(sp); if (!m) pools.set(sp, (m = new Map()));
  let p = m.get(key);
  if (!p) {
    p = (async () => {
      const idx = Array.from({ length: times.length }, (_, k) => k).filter((k) => times[k] === times[k]).sort((x, y) => times[x] - times[y]);
      const ev = Float64Array.from(idx, (k) => times[k]);
      const iv: [number, number][] = [];
      for (const e of ev) { const l = iv.at(-1); if (l && e + W[0] <= l[1]) l[1] = e + W[1]; else iv.push([e + W[0], e + W[1]]); }
      const U: number[] = [], T: number[] = [], D: number[] = []; let lo = 0;
      const nU = sp.manifest.units.length;
      await sp.scan(iv, (t, u) => {
        if (u >= nU) return;
        while (lo < ev.length && ev[lo] + W[1] <= t) lo++;
        for (let j = lo; j < ev.length && ev[j] + W[0] <= t; j++) { U.push(u); T.push(idx[j]); D.push(t - ev[j]); }
      }, { onProgress });
      return { unit: Uint16Array.from(U), trial: Uint16Array.from(T), dt: Float32Array.from(D) };
    })();
    p.catch(() => m!.delete(key));
    m.set(key, p);
  }
  return p;
}

/**
 * One brain region across every trial: the spikes of its shown units pooled, binned and drawn as a
 * colour strip per trial (rate per unit), aligned to a chosen event, grouped by a split and sortable
 * like the unit raster, with the mean rate per group below. The spikes around every trial are read
 * once per alignment and window (one pass over the spike chunks), so switching region is instant.
 */
export function RegionTrialRaster({ design: D, ephys, view, onShowRaw, regionColor = () => "#9fb3c8" }: { design: TrialDesign; ephys: EphysData; view: UnitView; onShowRaw?: () => void; regionColor?: (r: string) => string }) {
  const V = useUnitView(view), clock = useClock(), sp = ephys.spikes;
  const G = useMemo(() => groupings(D), [D]);
  const [splitId, setSplit] = useState(() => {
    const cover = (s: TrialDesign["splits"][number]) => new Set(s.groups.flatMap((g) => g.trials)).size;
    const c = G.filter((s) => s.groups.length > 1 && s.groups.length <= 5).sort((x, y) => cover(y) - cover(x) || y.groups.length - x.groups.length);
    return (c[0] ?? G[0]).id;
  });
  const [alignId, setAlign] = useState(D.alignments[0]?.id ?? ""), [sortBy, setSortBy] = useState("trial"), [winI, setWinI] = useState(0), [binS, setBinS] = useState(0.02);
  const S = G.find((s) => s.id === splitId) ?? G[0], A = D.alignments.find((a) => a.id === alignId) ?? D.alignments[0];
  const WINDOWS: [number, number][] = [A.window, [-1, 2], [-0.2, 0.5]], W = WINDOWS[winI] ?? A.window;
  // regions of the shown units (main spike set), largest first; default: the focused unit's
  const regions = useMemo(() => {
    const by = new Map<string, number[]>(), nMain = sp.ready ? sp.manifest.units.length : 0;
    for (const u of V.shown.order) { if (u >= nMain) continue; const r = V.list[u]?.beryl || "(no region)"; if (!by.has(r)) by.set(r, []); by.get(r)!.push(u); }
    return [...by].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  }, [V.version, sp.ready]);
  const [region, setRegion] = useState<string | null>(null);
  const focused = V.list[V.selected[0]]?.beryl;
  const reg = regions.find(([r]) => r === region) ?? regions.find(([r]) => r === focused) ?? regions[0];
  const [pool, setPool] = useState<Pool | null>(null), [prog, setProg] = useState(0), [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true; setPool(null); setErr(null); setProg(0);
    sp.load().then(() => { if (!sp.ready) throw new Error(sp.absentNote ?? "no spike data"); return alignedPool(sp, A.times, `${A.id}|${W[0]}|${W[1]}`, W, (f) => live && setProg(f)); })
      .then((p) => live && setPool(p), (e) => live && setErr(String(e?.message ?? e)));
    return () => { live = false; };
  }, [sp, A, W[0], W[1]]);
  const R = useMemo(() => {
    if (!pool || !reg) return null;
    const nb = Math.max(1, Math.round((W[1] - W[0]) / binS)), nT = D.nTrials, inReg = new Uint8Array(65536); for (const u of reg[1]) inReg[u] = 1;
    const counts = new Float32Array(nT * nb);
    for (let i = 0; i < pool.dt.length; i++) { if (!inReg[pool.unit[i]]) continue; const b = Math.floor((pool.dt[i] - W[0]) / binS); if (b >= 0 && b < nb) counts[pool.trial[i] * nb + b]++; }
    const scale = 1 / (reg[1].length * binS);   // spikes per bin → Hz per unit
    for (let i = 0; i < counts.length; i++) counts[i] *= scale;
    // colour scale: the 1st to the 99th percentile of the trials' bins (a region's pooled rate sits well above 0)
    const vals = Float32Array.from(counts).sort(), vmin = vals[Math.floor(vals.length * 0.01)] ?? 0;
    const vmax = Math.max(vmin + 1e-6, vals[Math.floor(vals.length * 0.99)] || vals[vals.length - 1] || 1);
    const key = (k: number) => (sortBy === "trial" ? k : (D.alignments.find((a) => a.id === sortBy)?.times[k] ?? NaN) - A.times[k]);
    const rows: (RasterRow & { trial: number })[] = [], rowOf = new Map<number, number>(), means: { label: string; color: string; mean: Float64Array; sem: Float64Array; n: number }[] = [];
    for (const g of S.groups) {
      const ks = g.trials.filter((k) => A.times[k] === A.times[k]).sort((x, y) => { const p = key(x), q = key(y); return (p === p ? 0 : 1) - (q === q ? 0 : 1) || p - q || x - y; });
      const s1 = new Float64Array(nb), s2 = new Float64Array(nb);
      ks.forEach((k, i) => {
        const row = counts.subarray(k * nb, (k + 1) * nb);
        for (let b = 0; b < nb; b++) { s1[b] += row[b]; s2[b] += row[b] * row[b]; }
        rowOf.set(k, rows.length);
        const other = otherEvents(D, k, A.id, A.times[k]);
        let tot = 0; for (let b = 0; b < nb; b++) tot += row[b];
        rows.push({ trial: k, times: [], heat: Float32Array.from(row, (x) => (x - vmin) / (vmax - vmin)), strip: g.color, sep: i === 0, group: `${g.label} (${ks.length})`,
          title: `Trial ${k + 1} · ${trialLabels(D, k).join(" · ")}${other ? ` · ${other}` : ""} · ${(tot / nb).toFixed(1)} Hz per unit in the window` });
      });
      const n = ks.length, mean = new Float64Array(nb), sem = new Float64Array(nb);
      for (let b = 0; b < nb; b++) { mean[b] = n ? s1[b] / n : 0; sem[b] = n > 1 ? Math.sqrt(Math.max(0, (s2[b] - n * mean[b] ** 2) / (n - 1)) / n) : 0; }
      if (n) means.push({ label: g.label, color: g.color, mean: smooth(mean, 1), sem: smooth(sem, 1), n });
    }
    return { rows, rowOf, vmin, vmax, nb, means };
  }, [pool, reg, S, A, sortBy, W[0], W[1], binS, D]);
  if (!sp.ready && sp.state.status !== "loading") return <div className="fg-dim" style={{ padding: 6 }}>{sp.state.status === "absent" ? sp.absentNote ?? "no spike data" : "Switch on the spikes to see the regions' activity in every trial."}</div>;
  const ri = regions.findIndex(([r]) => r === reg?.[0]);
  const n = R?.rows.length ?? 0, rowHeight = n > 400 ? 2 : n > 150 ? 3 : 5;
  return (
    <div>
      <div className="fg-row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 6, fontSize: 12 }}>
        <button onClick={() => setRegion(regions[ri - 1]?.[0] ?? null)} disabled={ri <= 0} title="Previous region (more units)">‹</button>
        <select value={reg?.[0] ?? ""} onChange={(e) => setRegion(e.target.value)} title="The region whose shown units are pooled (with their counts)" style={{ color: reg ? regionColor(reg[0]) : undefined }}>
          {regions.map(([r, us]) => <option key={r} value={r}>{r} ({us.length} unit{us.length === 1 ? "" : "s"})</option>)}
        </select>
        <button onClick={() => setRegion(regions[ri + 1]?.[0] ?? null)} disabled={ri < 0 || ri >= regions.length - 1} title="Next region (fewer units)">›</button>
        <AlignSelect d={D} value={A.id} onChange={(id) => { setAlign(id); if (sortBy === id) setSortBy("trial"); }} />
        <label className="fg-dim">grouped by <select value={S.id} onChange={(e) => setSplit(e.target.value)}>{G.map((s) => <option key={s.id} value={s.id}>{s.label.toLowerCase()}</option>)}</select></label>
        <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} title="Order of the trials within each group">
          <option value="trial">trials in order</option>
          {D.alignments.filter((a) => a.id !== A.id).map((a) => <option key={a.id} value={a.id}>by time of {a.label.toLowerCase()}</option>)}
        </select>
        <select value={winI} onChange={(e) => setWinI(+e.target.value)}>{WINDOWS.map((w, i) => <option key={i} value={i}>{w[0]} to +{w[1]} s</option>)}</select>
        <select value={binS} onChange={(e) => setBinS(+e.target.value)} title="Bin size of the rate strips">{[0.01, 0.02, 0.05].map((b) => <option key={b} value={b}>{b * 1000} ms bins</option>)}</select>
        <RawButton onShowRaw={onShowRaw} />
      </div>
      <div className="fg-dim" style={{ fontSize: 11, marginBottom: 4 }}>
        One row per trial ({n}): the spikes of {reg ? `the ${reg[1].length} shown unit${reg[1].length === 1 ? "" : "s"} in ${reg[0]}` : "a region's shown units"} pooled, as their mean rate per unit
        (colour, from the 1st to the 99th percentile of the bins{R ? `: ${R.vmin.toFixed(1)} to ${R.vmax.toFixed(1)} Hz` : ""}); 0 = {A.label.toLowerCase()} (white line), grouped by {S.label.toLowerCase()}.
        The trial at the playhead is outlined; click to go to that moment. Filter the units in the Units panel to change who's pooled.
      </div>
      {err ? <div className="fg-dim">{err}</div> : !R ? <div className="fg-dim">reading the spikes around every trial… {Math.round(prog * 100)}%</div> : <>
        <div className="fg-row" style={{ gap: 6, fontSize: 11, marginBottom: 4 }}>
          <span className="fg-dim">{R.vmin.toFixed(1)} Hz</span>
          <span style={{ width: 120, height: 8, borderRadius: 4, background: `linear-gradient(to right, ${Array.from({ length: 9 }, (_, i) => rgbCss(sequentialRgb(i / 8))).join(",")})` }} />
          <span className="fg-dim">{R.vmax.toFixed(1)} Hz per unit</span>
        </div>
        <RowRaster rows={R.rows} range={W} rowHeight={rowHeight} marks={[{ t: 0, color: "#ffffff" }]}
          overlay={(g, X, rowY, rh, f) => {
            if (!f) return; const k = trialAt(D, f.t), r = R.rowOf.get(k); if (r === undefined) return;
            g.strokeStyle = "#ffd36b"; g.lineWidth = 1; g.strokeRect(0.5, rowY(r) - 1.5, g.canvas.clientWidth - 1, Math.max(2, rh) + 3);
            const x = f.t - A.times[k]; if (x >= W[0] && x <= W[1]) { g.fillStyle = "#ffd36b"; g.fillRect(Math.round(X(x)) - 1, rowY(r) - 4, 2, Math.max(2, rh) + 8); }
          }}
          onPick={(r, x) => { const k = R.rows[r].trial; clock.pause(); clock.seek(A.times[k] + x); }} axis={`s from ${A.label.toLowerCase()}`} />
        <div style={{ marginTop: 8 }}><PsthLines traces={R.means} t0={W[0]} binS={binS} unit="Hz/unit" height={120} title={`mean rate per unit in ${reg?.[0]} ± SEM over trials, per group`} /></div>
      </>}
    </div>
  );
}
