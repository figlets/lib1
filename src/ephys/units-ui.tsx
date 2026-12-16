// React UI for units: a table (filters, sortable columns, optional metric columns, show/hide in every
// view, selection) and the details of the focused unit (every metric, correlograms, spikes aligned to
// events, rate over the session). Both read a UnitView (the shared model) and an EphysData.
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { fmtTime, useClock } from "../core/index";
import { Correlogram, EventAligned, SplitAligned, TimePlot } from "../plots/index";
import type { EphysData } from "./ephys-data";
import type { UnitView, SortKey } from "./unit-view";
import type { Unit } from "./ephys";
import type { MetricInfo } from "./schema";
import type { TrialDesign } from "./trials";
import { isiViolationFraction } from "../plots/index";
import "./units-ui.css";

/** Re-render on any change of the unit view (filters, shown units, order, colours, selection). */
export function useUnitView(view: UnitView) {
  const sub = useMemo(() => (f: () => void) => { const a = view.onChange(f), b = view.onSelect(f); return () => { a(); b(); }; }, [view]);
  const snap = () => `${view.version}|${view.selected.join(",")}|${view.list.length}`;
  useSyncExternalStore(sub, snap, snap);
  return view;
}

// ------------------------------------------------------------------ spike trains (per unit, cached)
const trains = new WeakMap<EphysData, Map<number, Promise<Float64Array>>>();
let indexes = new WeakMap<EphysData, Promise<Float64Array>>();
/** One unit's spike times, read straight from the NWB units table (cached; no time-sorted set needed). */
export function spikeTrain(e: EphysData, row: number): Promise<Float64Array> {
  let m = trains.get(e); if (!m) { m = new Map(); trains.set(e, m); }
  let p = m.get(row);
  if (!p) {
    const U = e.schema.units;
    let idx = indexes.get(e);
    if (!idx) { idx = e.h5.read(`${U}/spike_times_index`, { priority: 2 }).then((x) => Float64Array.from(x.value as ArrayLike<number>, Number)); indexes.set(e, idx); }
    p = idx.then((ix) => e.h5.read(`${U}/spike_times`, { slice: [row ? ix[row - 1] : 0, ix[row]], priority: 3 })).then((x) => Float64Array.from(x.value as ArrayLike<number>, Number));
    m.set(row, p);
  }
  return p;
}
/** A unit's spike times as React state (null while reading). */
export function useSpikeTrain(e: EphysData, row: number | null | undefined) {
  const [t, setT] = useState<Float64Array | null>(null);
  useEffect(() => { setT(null); if (row == null) return; let live = true; spikeTrain(e, row).then((x) => live && setT(x)); return () => { live = false; }; }, [e, row]);
  return t;
}

// ------------------------------------------------------------------ the table
const short = (k: string, M: Record<string, MetricInfo>) => ({ presence_ratio: "presence", isi_violations_ratio: "ISI viol", spike_count: "spikes", kilosort2_label: "KS" } as Record<string, string>)[k] ?? M[k]?.[1] ?? k.replace(/_/g, " ");
const fmtVal = (k: string, v: number | string, M: Record<string, MetricInfo>) => typeof v === "string" ? v : v !== v ? "—" : (M[k]?.[2] ?? ((x: number) => (Number.isInteger(x) ? String(x) : x.toPrecision(3))))(v);
const QUALITY = [{ v: 0, l: "any quality" }, { v: 0.33, l: "quality ≥ 0.33" }, { v: 0.66, l: "quality ≥ 0.67" }, { v: 1, l: "quality 1" }];

/**
 * The units: filters (search, probe, region, quality when it varies), sortable columns (click a header;
 * again to reverse), optional metric columns, a Show checkbox per unit (Shift-click: a range) that hides
 * it in every view, and selection (click; Shift-click to compare).
 */
export function UnitsTable({ view, ephys, maxHeight }: { view: UnitView; ephys: EphysData; maxHeight?: number | string }) {
  const V = useUnitView(view), S = ephys.schema, M = S.metrics, L = V.list;
  const [cols, setCols] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(`${S.key}-units-cols`) ?? "[]"); } catch { return []; } });
  const [lastShow, setLastShow] = useState(-1);
  useEffect(() => { if (L.length) V.loadMetrics(); }, [L.length]);
  if (!L.length) return <div className="fg-units-empty fg-dim">{ephys.units.state.status === "loading" || ephys.spikes.state.status === "loading" ? "Loading the units…" : ephys.spikes.state.status === "absent" ? ephys.spikes.absentNote ?? "No spike data." : "The units load with the spike data."}</div>;
  const f = V.filter, probes = V.probes, regions = V.regions, qv = V.qualityVaries, C = S.columns, lc = C.label;
  const multiProbe = probes.length > 1, hasRegion = L.some((u) => u.beryl), hasDepth = !!C.depth || !!C.peakChannel, hasAmp = !!C.amplitude;
  const extra = cols.filter((k) => V.metrics.has(k)), sort = V.v.sortBy as string;
  const th = (text: ReactNode, key: SortKey | null, cls = "", title = "") => (
    <th className={`${cls}${key === sort ? " sorted" : ""}`} onClick={key ? () => V.sortBy(key) : undefined} title={(title ? title + ". " : "") + (key ? "Click to order by this (also orders the raster); again to reverse" : "")}>
      {text}{key === sort ? (V.sortReverse ? " ▴" : " ▾") : ""}
    </th>
  );
  const num = (v: number, d = 0) => (v === v ? v.toFixed(d) : "—");
  const base = new Set([C.rate, C.amplitude, C.depth, C.label, C.probe, C.quality].filter(Boolean) as string[]);
  const allCols = [...V.metrics.keys()].filter((k) => !base.has(k)).sort((a, b) => (Object.keys(M).indexOf(a) + 1 || 999) - (Object.keys(M).indexOf(b) + 1 || 999) || a.localeCompare(b));
  const setColsKeep = (c: string[]) => { setCols(c); try { localStorage.setItem(`${S.key}-units-cols`, JSON.stringify(c)); } catch { /* none */ } };
  return (
    <div className="fg-units">
      <div className="fg-units-filters">
        <input type="search" placeholder="search: region, unit number, label…" value={f.search} onChange={(e) => V.setFilter({ search: e.target.value })} />
        {V.filtered && <a href="#" onClick={(e) => { e.preventDefault(); V.resetFilter(); }}>reset</a>}
        {multiProbe && probes.map((p) => <button key={p} className={`fg-chip${f.probes.includes(p) ? " on" : ""}`} onClick={() => V.setFilter({ probes: f.probes.includes(p) ? f.probes.filter((x) => x !== p) : [...f.probes, p] })}>{p}</button>)}
        {qv && <select value={String(QUALITY.find((x) => Math.abs(x.v - f.minQuality) < 1e-6)?.v ?? 0)} onChange={(e) => V.setFilter({ minQuality: Number(e.target.value) })} title={S.text.quality}>{QUALITY.map((x) => <option key={x.v} value={x.v}>{x.l}</option>)}</select>}
        {f.regions.map((r) => <button key={r} className="fg-chip on" title="Remove this region from the filter" onClick={() => V.setFilter({ regions: f.regions.filter((x) => x !== r) })}>{r} ×</button>)}
        {regions.some(([r]) => r) && <select value="" onChange={(e) => e.target.value && V.setFilter({ regions: [...f.regions, e.target.value] })} title="Limit to units in these regions">
          <option value="">{f.regions.length ? "+ region" : "all regions"}</option>
          {regions.filter(([r]) => !f.regions.includes(r)).map(([r, n]) => <option key={r} value={r}>{r || "(unassigned)"} · {n}</option>)}
        </select>}
      </div>
      <div className="fg-units-bulk">
        <span className="fg-dim">{V.shown.order.length} shown · {V.order.length} match · {L.length} loaded{V.nHidden ? ` · ${V.nHidden} hidden by hand` : ""}</span>
        <span style={{ flex: 1 }} />
        {V.nHidden > 0 && <button onClick={() => V.showAll()} title="Show every unit that matches the filters">Show all</button>}
        {V.selected.length > 0 && <button onClick={() => V.showOnly(V.selected)} title="Hide every other matching unit">Only selected</button>}
        <details className="fg-units-cols"><summary title="Choose extra columns: any metric of the units table">Columns</summary>
          <div className="menu">{allCols.length ? allCols.map((k) => <label key={k} title={M[k]?.[3] || k}><input type="checkbox" checked={cols.includes(k)} onChange={(e) => setColsKeep(e.target.checked ? [...cols, k] : cols.filter((x) => x !== k))} /> {M[k]?.[1] ?? k.replace(/_/g, " ")}</label>) : <span className="fg-dim">loading metrics…</span>}</div>
        </details>
      </div>
      <div className="fg-units-tbl" style={{ maxHeight }}>
        <table>
          <thead><tr>
            <th className="ck" title="Show / hide every matching unit"><input type="checkbox" checked={V.order.length > 0 && V.order.every((u) => V.shows(u))} onChange={(e) => (e.target.checked ? V.showAll() : V.showOnly([]))} /></th>
            {th("unit", "unit", "l")}{multiProbe && th("probe", null, "l")}{hasRegion && th("region", "region", "l")}{hasDepth && th("µm", "depth", "", "Distance from the probe tip")}
            {th("Hz", "rate", "", "Mean firing rate")}{hasAmp && th("µV", "amplitude", "", "Median spike amplitude")}{qv && th("q", "quality", "", S.text.quality)}{lc && th(short(lc, M), `m:${lc}`, "l", M[lc]?.[1] ?? lc)}
            {extra.map((k) => <th key={k} className={`mc${`m:${k}` === sort ? " sorted" : ""}`} onClick={() => V.sortBy(`m:${k}`)} title={M[k]?.[3] || k}>{short(k, M)}{`m:${k}` === sort ? (V.sortReverse ? " ▴" : " ▾") : ""}</th>)}
          </tr></thead>
          <tbody>
            {V.order.length ? V.order.map((i) => {
              const x = L[i], on = V.shows(i), sel = V.isSelected(i) ? (V.selected[0] === i ? "sel" : "sel2") : "";
              return (
                <tr key={i} className={`${sel}${on ? "" : " off"}`} onClick={(e) => { if ((e.target as HTMLElement).tagName !== "INPUT") V.select(i, e.shiftKey); }}>
                  <td className="ck"><input type="checkbox" checked={on} title="Show this unit (in every view)" onChange={(e) => {
                    const r1 = V.rowOf[i], r0 = (e.nativeEvent as MouseEvent).shiftKey && lastShow >= 0 ? V.rowOf[lastShow] : -1;
                    V.setShown(r0 >= 0 ? V.order.slice(Math.min(r0, r1), Math.max(r0, r1) + 1) : [i], e.target.checked); setLastShow(i);
                  }} /></td>
                  <td className="l"><i style={{ background: V.color[i] }} />{x.row}</td>
                  {multiProbe && <td className="l fg-dim">{x.probe}</td>}
                  {hasRegion && <td className="l">{x.beryl}</td>}
                  {hasDepth && <td>{Math.round(x.depthFromTip)}</td>}
                  <td>{num(x.firingRate, 1)}</td>
                  {hasAmp && <td>{num(x.amplitude)}</td>}
                  {qv && <td className={x.quality < 1 ? "fg-dim" : ""}>{x.quality.toFixed(2)}</td>}
                  {lc && <td className="l fg-dim">{x.ksLabel}</td>}
                  {extra.map((k) => { const v = V.metric(k, x); return <td key={k} className={typeof v === "string" ? "l" : ""}>{v === undefined ? "" : fmtVal(k, v, M)}</td>; })}
                </tr>
              );
            }) : <tr><td colSpan={9 + extra.length} className="fg-dim">No units match the filters.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ details of the focused unit
export type AlignEvents = { id: string; label: string; times: () => ArrayLike<number> | null; load?: () => Promise<unknown> };

/**
 * The focused unit (and the one compared with it): header, every metric of the units table grouped,
 * the autocorrelogram (± window, click to change), a cross-correlogram when two are selected, spikes
 * aligned to the chosen events, and the rate over the session with the playhead. With a trial `design`,
 * the events menu also offers its splits: a raster grouped by condition over one PSTH per group.
 */
export function UnitDetails({ view, ephys, alignTo = [], design, onShowInScene }: { view: UnitView; ephys: EphysData; alignTo?: AlignEvents[]; design?: TrialDesign | null; onShowInScene?: (u: Unit) => void }) {
  const V = useUnitView(view), L = V.list, S = ephys.schema, M = S.metrics, clock = useClock();
  const u = L[V.selected[0]], u2 = L[V.selected[1]];
  const t = useSpikeTrain(ephys, u?.row), t2 = useSpikeTrain(ephys, u2?.row);
  const [win, setWin] = useState(0.05), [alignId, setAlignId] = useState(alignTo[0]?.id ?? ""), [alignWin, setAlignWin] = useState(0.5);
  const split = design?.splits.find((x) => `split:${x.id}` === alignId), splitAlign = split && design!.alignments.find((a) => a.id === split.align);
  const A = split ? undefined : alignTo.find((a) => a.id === alignId) ?? alignTo[0];
  const [, bump] = useState(0);
  useEffect(() => { if (A && !A.times() && A.load) A.load().then(() => bump((x) => x + 1)); }, [A]);
  if (!u) return <div className="fg-units-empty fg-dim">Click a unit (Shift-click a second one to compare) to see its metrics, correlograms and spikes around events.</div>;
  const col = V.color[u.index], E = A?.times() ?? null;
  const groups = new Map<string, [string, string, string][]>();
  const add = (g: string, k: string, v: string, title = "") => { if (!groups.has(g)) groups.set(g, []); groups.get(g)!.push([k, v, title]); };
  if (u.region || u.beryl) add("position", "region", u.beryl && u.beryl !== u.region ? `${u.region} (${u.beryl})` : u.region);
  for (const k of [...V.metrics.keys()].sort((a, b) => (Object.keys(M).indexOf(a) + 1 || 999) - (Object.keys(M).indexOf(b) + 1 || 999) || a.localeCompare(b))) {
    const v = V.metric(k, u); if (v === undefined) continue; add(M[k]?.[0] ?? "other", M[k]?.[1] ?? k.replace(/_/g, " "), fmtVal(k, v, M), M[k]?.[3] ?? k);
  }
  if (t) add("quality", "ISIs < 1.5 ms", `${(isiViolationFraction(t) * 100).toFixed(2)}%`, "Computed here from the spike times");
  const sp = ephys.spikes, rates = sp.ready && sp.rates ? sp.rates.subarray(u.index * sp.manifest.nRateBins, (u.index + 1) * sp.manifest.nRateBins) : null;
  return (
    <div className="fg-unit">
      <div className="fg-unit-hd">
        <b style={{ color: col }}>Unit {u.row}</b>{[u.beryl, u.probe].filter(Boolean).map((x) => ` · ${x}`).join("")}
        {u2 && <span className="fg-dim"> vs <b style={{ color: V.color[u2.index] }}>unit {u2.row}</b></span>}
        <span style={{ flex: 1 }} />
        <label className="fg-chip"><input type="checkbox" checked={V.shows(u.index)} disabled={!V.matches(u.index)} onChange={(e) => V.setShown([u.index], e.target.checked)} /> shown</label>
        {onShowInScene && <button onClick={() => onShowInScene(u)}>Show in scene</button>}
        <button onClick={() => V.select(null)}>Clear</button>
      </div>
      <div className="fg-mgrid">{["quality", "firing", "amplitude", "position", "analysis", "identity", "other"].filter((g) => groups.has(g)).map((g) => (
        <div key={g} className="fg-mg"><div className="gh">{g}</div>{groups.get(g)!.map(([k, v, ti]) => <div key={k} className="mr" title={ti}><span>{k}</span><span>{v}</span></div>)}</div>
      ))}{!V.metrics.size && <div className="fg-dim">loading metrics…</div>}</div>
      <div className="fg-plot"><div className="pt">Autocorrelogram <span className="fg-dim">±<a href="#" onClick={(e) => { e.preventDefault(); setWin(win === 0.05 ? 0.2 : win === 0.2 ? 0.02 : 0.05); }}>{win * 1000} ms</a>, 1 ms bins; shaded: ±1.5 ms</span></div><Correlogram a={t} windowS={win} color={col} /></div>
      {u2 && <div className="fg-plot"><div className="pt">Cross-correlogram: unit {u2.row} relative to unit {u.row}</div><Correlogram a={t} b={t2} windowS={win} color={V.color[u2.index]} /></div>}
      {(A || split) && <div className="fg-plot"><div className="pt">Aligned to <select value={split ? alignId : A!.id} onChange={(e) => setAlignId(e.target.value)}>
          {alignTo.length > 0 && <optgroup label="Events">{alignTo.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</optgroup>}
          {design && <optgroup label="Trials, split by condition">{design.splits.map((x) => <option key={x.id} value={`split:${x.id}`}>{design.alignments.find((a) => a.id === x.align)?.label ?? x.align}: {x.label}</option>)}</optgroup>}
        </select>
        {A && <span className="fg-dim"> ±<a href="#" onClick={(e) => { e.preventDefault(); const W = [0.1, 0.25, 0.5, 1, 2]; setAlignWin(W[(W.indexOf(alignWin) + 1) % W.length]); }}>{alignWin * 1000} ms</a></span>}
        {split && splitAlign && <span className="fg-dim"> {(splitAlign.window[0] * 1000).toString().replace("-", "−")} to +{splitAlign.window[1] * 1000} ms; mean ± SEM across trials</span>}</div>
        {A && <EventAligned spikes={t} events={E} window={alignWin} color={col} />}
        {split && splitAlign && <SplitAligned spikes={t} events={splitAlign.times} groups={split.groups} window={splitAlign.window} binS={design!.binS} />}</div>}
      {rates && <div className="fg-plot"><div className="pt">Rate over the session <span className="fg-dim">({sp.manifest.rateBinSeconds} s bins) · click to go there</span></div>
        <div onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); clock.seek(((e.clientX - r.left) / r.width) * sp.manifest.nRateBins * sp.manifest.rateBinSeconds); }}>
          <TimePlot v={rates} t0={0} dt={sp.manifest.rateBinSeconds} color={col} unit=" spk/bin" />
        </div></div>}
      {t && <div className="fg-dim" style={{ fontSize: 11 }}>{t.length.toLocaleString()} spikes · first {fmtTime(t[0] ?? 0)} · last {fmtTime(t[t.length - 1] ?? 0)}</div>}
    </div>
  );
}
