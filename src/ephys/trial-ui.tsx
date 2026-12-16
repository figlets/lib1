// The trial analysis panel: population PSTHs per brain region, a heatmap of every shown unit's PSTH,
// and selectivity tests (ROC area per unit), from a TrialPsth; plus trial-by-trial rasters (one unit
// in every trial, every unit in one trial; see trial-rasters.tsx). It works on the units the UnitView
// shows (filter them in the Units panel), and feeds back into it: selectivity scores become unit
// metrics (sortable, a colour scale for the brain and the raster), clicking a unit focuses it.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useResource } from "../core/index";
import { Heatmap, Histogram, PsthLines, quantileRange, smooth } from "../plots/index";
import { useUnitView } from "./units-ui";
import type { UnitView } from "./unit-view";
import { NORMALIZE, regionPsths, contrastEffect, contrastText, type Normalize, type TrialPsth, type TrialDesign } from "./trials";
import { UnitTrialRaster, TrialUnitRaster, RegionTrialRaster } from "./trial-rasters";
import type { Unit } from "./ephys";
import "./units-ui.css";

const ALPHA = 0.01;
const pFmt = (p: number) => (p !== p ? "—" : p < 1e-4 ? p.toExponential(0) : p.toPrecision(2));

const regionOfUnit = (u: Unit) => u.beryl || "(no region)";
const TEST_NAME = { groups: "Mann–Whitney", baseline: "signed-rank", across: "Kruskal–Wallis" } as const;
/** Register each test's effect (ROC area, fraction above baseline or ε²) and p as unit metrics (once the PSTHs are ready). */
export function useSelectivityMetrics(psth: TrialPsth, view: UnitView) {
  const st = useResource(psth, false);
  useEffect(() => {
    if (!st.ready || !view.list.length) return;
    for (const c of psth.design?.contrasts ?? []) {
      const s = psth.selectivity(c.id); if (!s) continue;
      const E = contrastEffect(c);
      view.setComputedMetric(`p_${c.id}`, s.p, { label: `p: ${c.label}`, fmt: pFmt, description: `${TEST_NAME[E.kind]} p of ${c.label} (${contrastText(c)})` });
      view.setComputedMetric(`auc_${c.id}`, s.auc, { label: c.label, fmt: (x) => x.toFixed(2), scale: { range: E.range, center: E.center ?? undefined },
        description: `${E.name[0].toUpperCase()}${E.name.slice(1)}, ${contrastText(c)}${E.center != null ? `: ${E.center} = no difference, above = ${E.up}` : ": 0 = no difference"}. ${c.description ?? ""}` });
    }
  }, [st.ready, view.list.length, psth, view]);
}

type Tab = "regions" | "heatmap" | "selectivity" | "population" | "unit" | "region" | "trial";
const TABS: [Tab, string, string][] = [
  ["regions", "Regions", "Population PSTHs per brain region"], ["heatmap", "Heatmap", "Every unit's PSTH"], ["selectivity", "Selectivity", "Which units tell the conditions apart"], ["population", "Population", "Decoding the stimulus from all the units together, per condition, and how variable their responses are"],
  ["unit", "Unit raster", "The focused unit's spikes in every trial"], ["region", "Region raster", "Every trial, the shown units of one region pooled (their rate as a colour strip)"],
  ["trial", "Trial raster", "Every unit's spikes in the trial at the playhead"],
];

/**
 * The panel. `regionColor` colours region names; `onUnit` is called when a unit is picked in the
 * heatmap (after focusing it); `onColorBy` after "Colour units by this" (e.g. to show the brain);
 * `onShowRaw` adds a "Raw voltage here" button to the rasters (e.g. open the probe view's raw voltage).
 * The rasters need only the `design` (default: the PSTH set's, once it starts loading) and the spikes.
 */
export function TrialAnalysisPanel({ psth, view, design, regionColor = () => "#9fb3c8", onUnit, onColorBy, onShowRaw, initialTab, initialContrast }: {
  psth: TrialPsth; view: UnitView; design?: TrialDesign; regionColor?: (region: string) => string; onUnit?: (u: Unit) => void; onColorBy?: (key: string) => void; onShowRaw?: () => void;
  /** the tab to open on (e.g. from a link): regions, heatmap, selectivity, unit or trial */
  initialTab?: string;
  /** the selectivity test shown first (a contrast id of the design) */
  initialContrast?: string;
}) {
  const st = useResource(psth, false), V = useUnitView(view), D = design ?? psth.design;
  useSelectivityMetrics(psth, view);
  const [tab, setTab] = useState<Tab>(() => (TABS.some(([t]) => t === initialTab) ? (initialTab as Tab) : "regions"));
  const units = V.shown.order.map((i) => V.list[i]).filter((u) => u && (!st.ready || u.index < psth.nUnits));
  const needsPsth = tab === "regions" || tab === "heatmap" || tab === "selectivity" || tab === "population";
  return (
    <div className="fg-units" style={{ overflow: "hidden" }}>
      <div className="fg-units-filters">
        {TABS.filter(([t]) => (D || (t !== "unit" && t !== "region" && t !== "trial")) && (t !== "population" || !!D?.population?.length)).map(([t, l, h]) => <button key={t} title={h} className={`fg-chip${tab === t ? " on" : ""}`} onClick={() => setTab(t)}>{l}</button>)}
        <span style={{ flex: 1 }} />
        <span className="fg-dim" title="The units shown in the Units panel (filter them there)">{units.length} of {V.list.length} units</span>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "6px 8px" }}>
        {needsPsth && !st.ready && <Status psth={psth} />}
        {st.ready && tab === "regions" && <Regions psth={psth} view={view} units={units} regionColor={regionColor} />}
        {st.ready && tab === "heatmap" && <Population psth={psth} view={view} units={units} onUnit={onUnit} />}
        {st.ready && tab === "selectivity" && <Selectivity psth={psth} view={view} units={units} regionColor={regionColor} regionOf={regionOfUnit} onColorBy={onColorBy} initial={initialContrast} />}
        {st.ready && tab === "population" && <PopulationMeasures psth={psth} />}
        {D && tab === "unit" && <UnitTrialRaster design={D} ephys={psth.ephys} view={view} onShowRaw={onShowRaw} />}
        {D && tab === "region" && <RegionTrialRaster design={D} ephys={psth.ephys} view={view} onShowRaw={onShowRaw} regionColor={regionColor} />}
        {D && tab === "trial" && <TrialUnitRaster design={D} ephys={psth.ephys} view={view} onShowRaw={onShowRaw} />}
        {needsPsth && st.ready && <div className="fg-dim" style={{ fontSize: 11, marginTop: 8 }}>{psth.origin === "cache" ? "From the shared cache." : psth.detail}</div>}
      </div>
    </div>
  );
}

function Status({ psth }: { psth: TrialPsth }) {
  const st = useResource(psth, false);
  return (
    <div className="fg-dim" style={{ lineHeight: 1.5, fontSize: 12 }}>
      {st.status === "loading" || st.status === "idle" ? <>Preparing the trial PSTHs… {psth.detail ?? ""} {st.progress ? `${Math.round(st.progress * 100)}%` : ""}</>
        : st.status === "absent" ? <>This session's trial PSTHs aren't in the shared cache yet. Your browser can compute them{psth.cost ? ` (it ${psth.cost}; once they're computed the analysis is instant)` : ""}.
          With an upload key (see the header), the result is shared to the cache, so nobody has to compute it again.
          <div style={{ marginTop: 8 }}><button onClick={() => psth.computeHere()}>Compute in my browser</button></div></>
        : <>Could not prepare the trial PSTHs: {st.error}</>}
    </div>
  );
}

/** split and normalisation pickers (shared by the tabs) */
function useControls(psth: TrialPsth) {
  const D = psth.design!;
  const [split, setSplit] = useState(D.splits[0]?.id ?? "");
  const [norm, setNorm] = useState<Normalize>("z");
  const S = D.splits.find((s) => s.id === split) ?? D.splits[0], A = D.alignments.find((a) => a.id === S?.align);
  const ui = (extra?: ReactNode) => (
    <div className="fg-row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 6, fontSize: 12 }}>
      <select value={S?.id} onChange={(e) => setSplit(e.target.value)} title={S?.description}>
        {D.alignments.map((a) => <optgroup key={a.id} label={a.label}>{D.splits.filter((s) => s.align === a.id).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</optgroup>)}
      </select>
      <select value={norm} onChange={(e) => setNorm(e.target.value as Normalize)} title={NORMALIZE.find((n) => n.value === norm)?.hint}>
        {NORMALIZE.map((n) => <option key={n.value} value={n.value} title={n.hint}>{n.label}</option>)}
      </select>
      {extra}
    </div>
  );
  return { S, A, norm, ui, unit: NORMALIZE.find((n) => n.value === norm)!.unit };
}

function Regions({ psth, view, units, regionColor }: { psth: TrialPsth; view: UnitView; units: Unit[]; regionColor: (r: string) => string }) {
  const { S, A, norm, ui, unit } = useControls(psth);
  const [same, setSame] = useState(true), [minUnits, setMinUnits] = useState(3);
  const regs = useMemo(() => (S ? regionPsths(psth, units, S.id, norm, { minUnits }) : []), [psth, units, S, norm, minUnits]);
  const yRange = useMemo<[number, number] | undefined>(() => {
    if (!same || !regs.length) return undefined;
    let lo = Infinity, hi = -Infinity; for (const r of regs) for (const t of r.traces) for (let i = 0; i < t.mean.length; i++) { lo = Math.min(lo, t.mean[i] - (t.sem?.[i] ?? 0)); hi = Math.max(hi, t.mean[i] + (t.sem?.[i] ?? 0)); }
    return lo < hi ? [norm === "hz" ? 0 : lo, hi] : undefined;
  }, [regs, same, norm]);
  if (!S || !A) return null;
  return (
    <div>
      {ui(<>
        <label className="fg-chip" title="One y axis for every region, to compare their sizes"><input type="checkbox" checked={same} onChange={(e) => setSame(e.target.checked)} /> same scale</label>
        <select value={minUnits} onChange={(e) => setMinUnits(+e.target.value)} title="Regions with fewer of the shown units are left out">{[1, 3, 5, 10].map((n) => <option key={n} value={n}>≥ {n} units</option>)}</select>
      </>)}
      <div className="fg-dim" style={{ fontSize: 11, marginBottom: 6 }}>{S.description ?? S.label}. Mean across each region's units ± SEM across units; 0 = {A.label.toLowerCase()}.</div>
      {!regs.length && <div className="fg-dim">No region has {minUnits} or more of the shown units.</div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))", gap: 8 }}>
        {regs.map((r) => (
          <div key={r.region} className="fg-card" style={{ padding: "4px 6px" }}>
            <div className="fg-row" style={{ gap: 6, fontSize: 12 }}>
              <b style={{ color: regionColor(r.region) }}>{r.region}</b><span className="fg-dim">{r.units.length} units</span><span style={{ flex: 1 }} />
              <a href="#" title="Show only this region's units (in every view)" onClick={(e) => { e.preventDefault(); view.setFilter({ regions: [r.region] }); }}>only these</a>
            </div>
            <PsthLines traces={r.traces} t0={A.window[0]} binS={psth.binS} unit={unit} zero={norm !== "hz"} yRange={yRange} height={110} legend={false} />
          </div>
        ))}
      </div>
      {regs.length > 0 && <Legend traces={regs[0].traces} />}
    </div>
  );
}

function Legend({ traces }: { traces: { label: string; color: string; n?: number }[] }) {
  return <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 12px", fontSize: 11, marginTop: 6 }} className="fg-dim">
    {traces.map((t) => <span key={t.label}><span style={{ display: "inline-block", width: 12, height: 2, background: t.color, verticalAlign: "middle", marginRight: 4 }} />{t.label}{t.n != null ? ` (${t.n} trials)` : ""}</span>)}
  </div>;
}

function Population({ psth, view, units, onUnit }: { psth: TrialPsth; view: UnitView; units: Unit[]; onUnit?: (u: Unit) => void }) {
  const { S, A, norm, ui } = useControls(psth);
  const V = useUnitView(view);
  const [group, setGroup] = useState(""), [sort, setSort] = useState<"view" | "peak" | "trough">("peak");
  const G = S?.groups.find((g) => g.id === group) ?? S?.groups[0];
  const M = useMemo(() => {
    if (!S || !G || !A) return null;
    const rows = units.map((u) => ({ u, v: smooth(psth.normalized(S.id, G.id, u.index, norm)!, 1) }));
    const post0 = Math.max(0, Math.round(-A.window[0] / psth.binS));   // first bin at or after the event
    const peakAt = (v: Float64Array, sign: number) => { let b = post0, m = -Infinity; for (let i = post0; i < v.length; i++) if (sign * v[i] > m) { m = sign * v[i]; b = i; } return b; };
    if (sort !== "view") rows.sort((a, b) => peakAt(a.v, sort === "peak" ? 1 : -1) - peakAt(b.v, sort === "peak" ? 1 : -1));
    const nb = rows[0]?.v.length ?? 0, data = new Float32Array(rows.length * nb);
    rows.forEach((r, i) => data.set(r.v, i * nb));
    const [lo, hi] = quantileRange(data, 0.02), m = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
    return { rows, data, nb, range: (norm === "hz" ? [0, hi] : [-m, m]) as [number, number] };
  }, [psth, units, S, G, A, norm, sort]);
  if (!S || !A || !G || !M) return null;
  const sel = V.selected[0], hiRow = M.rows.findIndex((r) => r.u.index === sel);
  return (
    <div>
      {ui(<>
        {S.groups.length > 1 && <select value={G.id} onChange={(e) => setGroup(e.target.value)}>{S.groups.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}</select>}
        <select value={sort} onChange={(e) => setSort(e.target.value as any)}>
          <option value="peak">order by time of peak</option><option value="trough">order by time of dip</option><option value="view">order as in the Units panel</option>
        </select>
      </>)}
      <div className="fg-dim" style={{ fontSize: 11, marginBottom: 4 }}>One row per unit ({G.label}, {psth.nTrials(S.id, G.id)} trials); left strip: the unit's colour. {norm === "hz" ? "Brighter = higher rate" : "Orange above baseline, blue below"} ({M.range[0].toPrecision(2)} to {M.range[1].toPrecision(2)}). Click a row to focus the unit.</div>
      <Heatmap data={M.data} rows={M.rows.length} cols={M.nb} height={Math.max(160, Math.min(560, M.rows.length * 3))} range={M.range} diverging={norm !== "hz"}
        rowColors={M.rows.map((r) => V.color[r.u.index])} xMarks={[-A.window[0] / (A.window[1] - A.window[0])]} highlight={hiRow}
        onPickRow={(i) => { const u = M.rows[i]?.u; if (u) { view.focus(u.index); onUnit?.(u); } }} />
      <div className="fg-row fg-dim" style={{ fontSize: 10.5, paddingLeft: 6 }}><span>{A.window[0] * 1000} ms</span><span style={{ flex: 1, textAlign: "center" }}>0 = {A.label.toLowerCase()}</span><span>+{A.window[1] * 1000} ms</span></div>
    </div>
  );
}

function Selectivity({ psth, view, units, regionColor, regionOf, onColorBy, initial }: { psth: TrialPsth; view: UnitView; units: Unit[]; regionColor: (r: string) => string; regionOf: (u: Unit) => string; onColorBy?: (key: string) => void; initial?: string }) {
  const D = psth.design!, C = D.contrasts ?? [];
  const V = useUnitView(view);
  const [cid, setCid] = useState((C.find((c) => c.id === initial) ?? C[0])?.id ?? "");
  const c = C.find((x) => x.id === cid) ?? C[0];
  const s = c ? psth.selectivity(c.id) : null;
  const E = c ? contrastEffect(c) : null;
  const stats = useMemo(() => {
    if (!c || !s || !E) return null;
    const by = new Map<string, { n: number; up: number; down: number }>();
    let up = 0, down = 0;
    for (const u of units) {
      const k = regionOf(u), r = by.get(k) ?? { n: 0, up: 0, down: 0 }; r.n++;
      // tests with a direction split the selective units by it; the others count them all as "up"
      if (s.p[u.index] < ALPHA) { if (E.center == null || s.auc[u.index] > E.center) { r.up++; up++; } else { r.down++; down++; } }
      by.set(k, r);
    }
    return { up, down, regions: [...by.entries()].filter(([, r]) => r.n >= 3).sort((a, b) => (b[1].up + b[1].down) / b[1].n - (a[1].up + a[1].down) / a[1].n) };
  }, [c, s, units, regionOf]);
  if (!C.length) return <div className="fg-dim">This design has no selectivity tests.</div>;
  if (!c || !s || !stats || !E) return null;
  const w = D.windows.find((x) => x.id === c.window), a = w && D.alignments.find((x) => x.id === w.align);
  const key = `auc_${c.id}`, coloured = V.v.colorBy === `m:${key}`;
  const upC = E.upColor ?? "#ffd36b", downC = E.downColor ?? "#5ec2ff";
  const what = c.kind === "baseline" ? <>each trial's rate there vs in the <b>{c.baseline}</b> window{c.group ? <>, {c.group.label} ({c.group.trials.length} trials)</> : null}</>
    : c.kind === "across" ? <>compared across {c.groups.map((g, i) => <span key={g.id}>{i ? ", " : ""}<b style={{ color: g.color }}>{g.label}</b> ({g.trials.length})</span>)}</>
    : <><b style={{ color: c.a.color }}>{c.a.label}</b> ({c.a.trials.length} trials) vs <b style={{ color: c.b.color }}>{c.b.label}</b> ({c.b.trials.length})</>;
  return (
    <div>
      <div className="fg-row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 6, fontSize: 12 }}>
        <select value={c.id} onChange={(e) => setCid(e.target.value)}>{C.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
        <button className={coloured ? "on" : ""} onClick={() => { view.settings.set("colorBy", coloured ? "region" : `m:${key}`); if (!coloured) onColorBy?.(key); }}
          title={`Colour the units in every view (brain, probe view, raster, tables) by their ${E.name}${E.center != null ? `: orange = ${E.up}, blue = ${E.down}` : ""}`}>{coloured ? "Colour by region" : "Colour units by this"}</button>
        <button onClick={() => view.sortBy(`m:${key}`)} title={`Order the units by their ${E.name} (click again to reverse)`}>Sort units</button>
      </div>
      <div className="fg-dim" style={{ fontSize: 11.5, lineHeight: 1.45, marginBottom: 6 }}>
        Firing rate {w && a ? <>{w.range[0] * 1000} to {w.range[1] * 1000} ms from {a.label.toLowerCase()}</> : null}, {what}{c.within ? <>, only <b style={{ color: c.within.color }}>{c.within.label}</b> trials</> : null}.
        {" "}{E.name[0].toUpperCase() + E.name.slice(1)} per unit ({TEST_NAME[E.kind]}); p &lt; {ALPHA} counts as selective, without correction for the number of units. {c.description ?? ""}
      </div>
      <div style={{ fontSize: 12.5, marginBottom: 4 }}>
        <b>{stats.up + stats.down}</b> of {units.length} shown units pass ({((100 * (stats.up + stats.down)) / Math.max(1, units.length)).toFixed(0)}%)
        {E.center != null && <>: <span style={{ color: upC }}>{stats.up} {E.up}</span>, <span style={{ color: downC }}>{stats.down} {E.down}</span></>}
        <span className="fg-dim"> · chance ≈ {(ALPHA * 100).toFixed(0)}%</span>
      </div>
      <div className="fg-plot"><div className="pt">{E.name[0].toUpperCase() + E.name.slice(1)} of the shown units <span className="fg-dim">({E.center != null ? `0 to 1; ${E.center} = no difference` : "0 = no difference"})</span></div>
        <Histogram values={Float64Array.from(units.map((u) => s.auc[u.index]).filter((x) => x === x))} range={E.center != null ? [0, 1] : [0, Math.max(E.range[1] * 2, 0.1)]} nBins={40} height={70} /></div>
      <div className="fg-plot"><div className="pt">By region <span className="fg-dim">(≥ 3 shown units; bar: fraction that pass{E.center != null ? ", coloured by direction" : ""})</span></div>
        <table style={{ width: "100%", fontSize: 11.5, borderCollapse: "collapse" }}><tbody>
          {stats.regions.map(([r, x]) => (
            <tr key={r} style={{ cursor: "pointer" }} title="Show only this region's units" onClick={() => view.setFilter({ regions: [r] })}>
              <td style={{ color: regionColor(r), whiteSpace: "nowrap", paddingRight: 6 }}>{r}</td>
              <td className="fg-dim" style={{ textAlign: "right", paddingRight: 6 }}>{x.up + x.down}/{x.n}</td>
              <td style={{ width: "60%" }}><div style={{ display: "flex", height: 8, background: "rgba(255,255,255,0.05)", borderRadius: 2 }}>
                <div style={{ width: `${(100 * x.up) / x.n}%`, background: upC }} /><div style={{ width: `${(100 * x.down) / x.n}%`, background: downC }} />
              </div></td>
            </tr>
          ))}
        </tbody></table>
      </div>
    </div>
  );
}

/** The design's population measures: decoding accuracy per condition (with chance), and the Fano factor. */
function PopulationMeasures({ psth }: { psth: TrialPsth }) {
  const D = psth.design!, pops = D.population ?? [];
  const rs = useMemo(() => pops.map((p) => psth.population(p.id)).filter((r): r is NonNullable<typeof r> => !!r), [psth, pops]);
  if (!rs.length) return <div className="fg-dim">This design has no population measures.</div>;
  return (
    <div>
      {rs.map((r) => {
        const top = Math.max(r.chance * 1.5, ...r.accuracy.filter((v) => v === v).map((v, i) => v + (r.accuracySd[i] || 0))) * 1.05;
        return (
          <div key={r.id} style={{ marginBottom: 12, fontSize: 12 }}>
            <b>{r.label}</b> <span className="fg-dim">· every unit of the session ({r.nUnits}), {r.perClass} trials per class in each condition</span>
            {r.description && <div className="fg-dim" style={{ fontSize: 11.5, lineHeight: 1.45, margin: "2px 0 4px" }}>{r.description}</div>}
            <div className="fg-dim" style={{ fontSize: 11, margin: "4px 0 2px" }}>cross-validated accuracy (± SD over random draws of the trials); dashed: chance ({Math.round(r.chance * 100)}%)</div>
            {r.perClass ? r.conditions.map((c, i) => (
              <div key={c.id} className="fg-row" style={{ gap: 6, margin: "2px 0" }}>
                <span style={{ width: 110, color: c.color, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{c.label}</span>
                <span style={{ position: "relative", flex: 1, height: 12, background: "rgba(255,255,255,0.05)", borderRadius: 2 }}>
                  <span style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${(100 * r.accuracy[i]) / top}%`, background: c.color, opacity: 0.85, borderRadius: 2 }} />
                  <span style={{ position: "absolute", top: 4, height: 4, left: `${(100 * (r.accuracy[i] - r.accuracySd[i])) / top}%`, width: `${(200 * r.accuracySd[i]) / top}%`, background: "#fff", opacity: 0.6 }} />
                  <span style={{ position: "absolute", top: -2, bottom: -2, left: `${(100 * r.chance) / top}%`, borderLeft: "1px dashed #c9d4e0" }} />
                </span>
                <span style={{ width: 44, textAlign: "right" }}>{r.accuracy[i] === r.accuracy[i] ? `${(100 * r.accuracy[i]).toFixed(1)}%` : "–"}</span>
                <span className="fg-dim" style={{ width: 70, textAlign: "right" }} title="Fano factor: variance ÷ mean of each unit's count, averaged over units and classes">Fano {r.fano[i] === r.fano[i] ? r.fano[i].toFixed(2) : "–"}</span>
                {r.covariate && <span className="fg-dim" style={{ width: 110, textAlign: "right" }} title={`${r.covariate.label}: median (10th–90th percentile) over the condition's trials`}>{r.covariate.label} {r.covariate.median[i].toFixed(0)}{r.covariate.unit ? ` ${r.covariate.unit}` : ""} ({r.covariate.lo[i].toFixed(0)}–{r.covariate.hi[i].toFixed(0)})</span>}
              </div>
            )) : <div className="fg-dim">Too few trials per class in some condition.</div>}
          </div>
        );
      })}
      <div className="fg-dim" style={{ fontSize: 11 }}>Decoder: nearest class centroid on each unit's z-scored count, 5-fold cross-validation, 10 random draws of equal numbers of trials per class and condition. A simple linear decoder: compare the conditions with it, not the numbers with other studies.</div>
    </div>
  );
}
