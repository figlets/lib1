// How units are shown, shared by the spike raster, the brain view, the probe view and the Units
// panel. One set of shown units for every view:
//   shown = matches the filters (probe, region, quality, search)
//           and not hidden by hand (the Show checkboxes in the Units panel).
// Selection is separate: the focused unit (and an optional second one to compare), highlighted
// everywhere. Order and colour are display settings (remembered); filters, hidden units and the
// selection last for this visit only.
import { Settings, divergingRgb, sequentialRgb, rgbCss } from "../core/index";
import type { RemoteH5 } from "../nwb/index";
import type { Schema, Fmt } from "./schema";
import type { Units, Unit } from "./ephys";

/** a built-in order, or "m:<column>" to order by any column of the units table */
export type SortKey = "depth" | "rate" | "region" | "amplitude" | "quality" | "unit" | `m:${string}`;
export type SpikeV = {
  display: "raster" | "heatmap"; laneHeight: number;
  /** "region" | "probe" | "unit" | "white", or "m:<metric>" for a metric with a colour scale (see setComputedMetric) */
  sortBy: string; colorBy: string;
  pointSize: number;
};
export type UnitFilter = { probes: string[]; regions: string[]; minQuality: number; search: string };
const NO_FILTER = (): UnitFilter => ({ probes: [], regions: [], minQuality: 0, search: "" });
export type Rows = { order: number[]; rowOf: Int32Array; mask: Uint8Array };
/** a per-unit column of the NWB units table (indexed by the unit's row in that table) */
export type Metric = { key: string; numeric: boolean; values: ArrayLike<number> | string[] };

const PROBE_COLORS = ["#7fd8ff", "#ffb86b", "#b8f58a", "#e3a5ff"];
/** A distinct colour per unit: golden-angle hues, so units with neighbouring indices differ clearly. */
export const unitColor = (i: number) => `hsl(${(i * 137.508) % 360}, 80%, 63%)`;
const str = (v: any) => (v instanceof Uint8Array ? new TextDecoder().decode(v) : String(v ?? ""));

export class UnitView {
  readonly settings: Settings<SpikeV>;
  filter: UnitFilter = NO_FILTER();
  /** units hidden by hand (they match the filters but you unticked them) */
  private hidden = new Set<number>();
  /** units matching the filters, in display order (the Units panel's table) */
  order: number[] = [];
  /** unit index → row in `order` (−1 if it doesn't match) */
  rowOf: Int32Array = new Int32Array(0);
  /** the shown units (every view shows these), in display order */
  shown: Rows = { order: [], rowOf: new Int32Array(0), mask: new Uint8Array(0) };
  /** unit index → CSS colour */
  color: string[] = [];
  /** selected unit indices (first = focused, second = compared with it) */
  selected: number[] = [];
  /** every per-unit column of the NWB units table, once loaded (see loadMetrics) */
  metrics = new Map<string, Metric>();
  /** colour scales of metrics that units can be coloured by ("m:<key>"): computed metrics register one */
  scales = new Map<string, { label: string; range: [number, number]; center?: number }>();
  /** number of units in the NWB units table (all sorted units, not just those in the spike data) */
  nSorted = 0;
  /** reverse the order (clicking the sorted column again); this visit only */
  sortReverse = false;
  /** bumps whenever filters/shown units/order/colours change (cheap change detection for drawers) */
  version = 0;
  private ls = new Set<() => void>();
  private selLs = new Set<() => void>();
  private listRef: Unit[] | null = null;
  private metricsP: Promise<void> | null = null;

  constructor(private units: Units, private regionColor: (acr: string) => string, private h5: () => RemoteH5, private schema: Schema) {
    const Q = schema.text.quality;
    this.settings = new Settings<SpikeV>(`${schema.key}-spikes`, "Spikes", [
      { type: "heading", key: "h-tl", label: "Timeline lane" },
      { key: "display", label: "Show as", type: "select", default: "raster",
        options: [{ value: "raster", label: "Raster (each spike)" }, { value: "heatmap", label: "Rate heatmap" }],
        hint: "Raster draws every spike (per-second bins when zoomed out past 2 minutes); the heatmap shows each unit's firing rate." },
      { key: "laneHeight", label: "Lane height", type: "range", min: 40, max: 360, step: 10, default: 90, format: (v) => `${v}px` },
      { type: "heading", key: "h-units", label: "Units" },
      { key: "sortBy", label: "Order by", type: "select", default: schema.defaults?.sortBy ?? "depth",
        options: () => [{ value: "depth", label: "Depth (per probe)" }, { value: "rate", label: "Firing rate" }, { value: "region", label: "Region" },
          { value: "amplitude", label: "Amplitude" }, ...(schema.columns.quality ? [{ value: "quality", label: Q.charAt(0).toUpperCase() + Q.slice(1).replace(/ score$/, "") }] : []), { value: "unit", label: "Unit number" },
          ...[...this.metrics.keys()].map((k) => ({ value: `m:${k}`, label: schema.metrics[k]?.[1] ?? k.replace(/_/g, " ") }))] },
      { key: "colorBy", label: "Colour by", type: "select", default: schema.defaults?.colorBy ?? "region",
        options: () => [{ value: "region", label: "Brain region" }, { value: "probe", label: "Probe" }, { value: "unit", label: "Unit" }, { value: "white", label: "None" },
          ...[...this.scales.entries()].map(([k, sc]) => ({ value: `m:${k}`, label: sc.label }))],
        hint: "Analyses can add colour scales (e.g. a selectivity score: blue below its neutral value, orange above)." },
      { type: "heading", key: "h-3d", label: "Brain view" },
      { key: "pointSize", label: "Point size", type: "range", min: 0.3, max: 3, step: 0.1, default: 1, format: (v) => `${v.toFixed(1)}×` },
    ]);
    // colour scales come from computed metrics, which exist only once an analysis has run in this visit:
    // don't start out coloured by one (a remembered metric order just falls back to depth until it exists)
    if (this.v.colorBy.startsWith("m:")) this.settings.set("colorBy", schema.defaults?.colorBy ?? "region");
    this.settings.onChange((k) => { if (k === "sortBy") this.sortReverse = false; if (k === "sortBy" || k === "colorBy") this.recompute(); });
    units.onChange(() => { if (units.ready) this.recompute(); });
  }
  get v() { return this.settings.v; }
  get list(): Unit[] { return this.units.ready ? this.units.list : []; }
  get probes() { return [...new Set(this.list.map((u) => u.probe))].sort(); }
  /** do the units' quality scores differ (only once the other units are merged in)? */
  get qualityVaries() { const L = this.list; return L.some((u) => u.quality !== L[0].quality); }
  /** regions present (Beryl parcellation) with their unit counts */
  get regions() {
    const m = new Map<string, number>(); for (const u of this.list) m.set(u.beryl, (m.get(u.beryl) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }

  // ------------------------------------------------------------------ metrics (all columns of the units table)
  /** Read every per-unit column of the NWB units table (once). */
  loadMetrics() {
    return (this.metricsP ??= (async () => {
      const h5 = this.h5(), U = this.schema.units, keys = await h5.keys(U, 2);
      const infos = await Promise.all(keys.map((k) => h5.info(`${U}/${k}`, 2)));
      const idInfo = infos[keys.indexOf("id")], n = idInfo?.shape?.[0] ?? Math.max(...infos.map((i) => i?.shape?.[0] ?? 0));
      this.nSorted = n;
      const cols = keys.filter((k, i) => {
        const s = infos[i]?.shape;
        return s?.length === 1 && s[0] === n && !k.endsWith("_index") && k !== "electrodes";
      });
      const vals = await Promise.all(cols.map((k) => h5.read(`${U}/${k}`, { priority: 2 }).then((r) => r.value).catch(() => null)));
      cols.forEach((k, i) => {
        const v = vals[i]; if (!v) return;
        const numeric = typeof (v as any)[0] === "number" || typeof (v as any)[0] === "bigint";
        this.metrics.set(k, { key: k, numeric, values: numeric ? Float64Array.from(v as ArrayLike<number>, Number) : Array.from(v as ArrayLike<any>, str) });
      });
      this.recompute();
    })().catch((e) => { console.warn("unit metrics", e); this.metricsP = null; }));
  }
  /** order by a column of the units table: numbers high to low, text A to Z, missing values last */
  private metricCmp(key: string, tie: (a: number, b: number) => number) {
    const m = this.metrics.get(key), L = this.list;
    if (!m) return tie;
    const val = (i: number) => m.values[L[i].row];
    return m.numeric
      ? (a: number, b: number) => { const x = val(a) as number, y = val(b) as number; return (x === x ? 0 : 1) - (y === y ? 0 : 1) || (y - x) || tie(a, b); }
      : (a: number, b: number) => String(val(a)).localeCompare(String(val(b))) || tie(a, b);
  }
  /** Sort by `key`; sorting by the current key again reverses the order. */
  sortBy(key: SortKey) {
    if (this.v.sortBy === key) { this.sortReverse = !this.sortReverse; this.recompute(); }
    else { this.sortReverse = false; this.settings.set("sortBy", key); }
  }
  /**
   * Add a per-unit value computed in the app (e.g. a selectivity score), indexed by unit index: it
   * becomes a metric like the units table's columns (shown in the details, sortable, a table column).
   * With `scale`, units can also be coloured by it ("Colour by"); `center` makes the scale diverging.
   */
  setComputedMetric(key: string, byUnit: ArrayLike<number>, o: { label: string; group?: string; fmt?: Fmt; description?: string; scale?: { range: [number, number]; center?: number } }) {
    const L = this.list, size = Math.max(this.nSorted, ...L.map((u) => u.row + 1), 0), values = new Float64Array(size).fill(NaN);
    L.forEach((u, i) => { if (i < byUnit.length) values[u.row] = byUnit[i]; });
    this.metrics.set(key, { key, numeric: true, values });
    this.schema.metrics[key] = [o.group ?? "analysis", o.label, o.fmt ?? null, o.description ?? ""];
    if (o.scale) this.scales.set(key, { label: o.label, ...o.scale }); else this.scales.delete(key);
    this.recompute();
  }
  /** a unit's colour on a metric's scale (grey when it has no value) */
  private metricColor(key: string, u: Unit): string | null {
    const m = this.metrics.get(key), sc = this.scales.get(key); if (!m || !sc) return null;
    const v = m.values[u.row] as number; if (typeof v !== "number" || v !== v) return "#5d6470";
    const [lo, hi] = sc.range;
    if (sc.center !== undefined) { const half = Math.max(sc.center - lo, hi - sc.center) || 1; return rgbCss(divergingRgb(Math.max(-1, Math.min(1, (v - sc.center) / half)), true)); }
    return rgbCss(sequentialRgb((v - lo) / (hi - lo || 1)));
  }
  /** a unit's value for a metric (undefined until loaded) */
  metric(key: string, u: Unit): number | string | undefined { return this.metrics.get(key)?.values[u.row]; }

  // ------------------------------------------------------------------ filters
  matchesFilter(u: Unit) {
    const f = this.filter;
    if (f.probes.length && !f.probes.includes(u.probe)) return false;
    if (f.regions.length && !f.regions.includes(u.beryl)) return false;
    if (u.quality < f.minQuality - 1e-6) return false;
    const q = f.search.trim().toLowerCase();
    if (q) {
      const hay = `${u.beryl} ${u.region} ${u.probe} ${u.ksLabel}`.toLowerCase();
      for (const tok of q.split(/\s+/)) if (/^\d+$/.test(tok) ? String(u.row) !== tok : !hay.includes(tok)) return false;
    }
    return true;
  }
  setFilter(p: Partial<UnitFilter>) { this.filter = { ...this.filter, ...p }; this.recompute(); }
  resetFilter() { this.filter = NO_FILTER(); this.recompute(); }
  get filtered() { const f = this.filter; return !!(f.probes.length || f.regions.length || f.minQuality || f.search.trim()); }
  /** does unit u match the filters? */
  matches(u: number) { return this.rowOf[u] >= 0; }

  // ------------------------------------------------------------------ shown units (one set for every view)
  /** is unit u shown (in the raster, the brain and the probe view)? */
  shows(u: number) { return this.shown.mask[u] === 1; }
  get nHidden() { return this.order.filter((u) => this.hidden.has(u)).length; }
  /** show or hide these units by hand */
  setShown(us: number[], on: boolean) { for (const u of us) on ? this.hidden.delete(u) : this.hidden.add(u); this.recompute(); }
  /** show just these of the matching units */
  showOnly(us: number[]) { const keep = new Set(us); for (const u of this.order) keep.has(u) ? this.hidden.delete(u) : this.hidden.add(u); this.recompute(); }
  /** show every unit that matches the filters */
  showAll() { this.hidden.clear(); this.recompute(); }

  recompute() {
    const L = this.list, v = this.v;
    if (L !== this.listRef) {
      // the unit list changed (e.g. other units merged in or taken out): carry hidden units and the
      // selection over by NWB row
      const old = this.listRef ?? [], byRow = new Map(L.map((u, i) => [u.row, i]));
      const carry = (us: Iterable<number>) => [...us].map((u) => (old[u] ? byRow.get(old[u].row) : undefined)).filter((u): u is number => u !== undefined);
      this.hidden = new Set(carry(this.hidden)); this.selected = carry(this.selected);
      this.listRef = L;
    }
    const depthCmp = (a: number, b: number) => L[a].probe.localeCompare(L[b].probe) || L[b].ras[2] - L[a].ras[2];
    const cmp = v.sortBy === "rate" ? (a: number, b: number) => L[b].firingRate - L[a].firingRate
      : v.sortBy === "amplitude" ? (a: number, b: number) => L[b].amplitude - L[a].amplitude
      : v.sortBy === "region" ? (a: number, b: number) => L[a].beryl.localeCompare(L[b].beryl) || depthCmp(a, b)
      : v.sortBy === "quality" ? (a: number, b: number) => L[b].quality - L[a].quality || depthCmp(a, b)
      : v.sortBy === "unit" ? (a: number, b: number) => L[a].probe.localeCompare(L[b].probe) || L[a].row - L[b].row
      : v.sortBy.startsWith("m:") ? this.metricCmp(v.sortBy.slice(2), depthCmp)
      : depthCmp;
    const all = L.map((_, i) => i).sort(cmp);
    if (this.sortReverse) all.reverse();
    const pick = (keep: (u: number) => boolean): Rows => {
      const order = all.filter(keep), rowOf = new Int32Array(L.length).fill(-1), mask = new Uint8Array(L.length);
      order.forEach((u, r) => { rowOf[u] = r; mask[u] = 1; });
      return { order, rowOf, mask };
    };
    const m = pick((u) => this.matchesFilter(L[u]));
    this.order = m.order; this.rowOf = m.rowOf;
    this.shown = pick((u) => m.mask[u] === 1 && !this.hidden.has(u));
    const probes = this.probes;
    this.color = L.map((u, i) => v.colorBy.startsWith("m:") ? this.metricColor(v.colorBy.slice(2), u) ?? this.regionColor(u.beryl)
      : v.colorBy === "region" ? this.regionColor(u.beryl)
      : v.colorBy === "probe" ? PROBE_COLORS[probes.indexOf(u.probe) % PROBE_COLORS.length]
      : v.colorBy === "unit" ? unitColor(i) : "#e8edf3");
    this.version++;
    for (const f of this.ls) f();
  }
  onChange(f: () => void) { this.ls.add(f); return () => this.ls.delete(f); }

  /** Select (focus) a unit; with `add`, toggle it as the unit to compare with (the first stays focused). */
  select(u: number | null, add = false) {
    if (u === null) this.selected = [];
    else if (add) this.selected = this.selected.includes(u) ? this.selected.filter((x) => x !== u) : (this.selected.length ? [this.selected[0], u] : [u]);
    else this.selected = this.selected.length === 1 && this.selected[0] === u ? [] : [u];
    for (const f of this.selLs) f();
  }
  /** focus a unit (no toggling) */
  focus(u: number) { if (this.selected[0] !== u) { this.selected = [u]; for (const f of this.selLs) f(); } }
  isSelected(u: number) { return this.selected.includes(u); }
  onSelect(f: () => void) { this.selLs.add(f); return () => this.selLs.delete(f); }
}
