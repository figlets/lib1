// Trial-aligned analysis of every unit. A TrialDesign (written by the app for its task) says which
// events to align to, how to split the trials into groups, and which response windows to count for
// selectivity tests. TrialPsth computes, for every unit of the main spike set, the mean rate per
// group in small bins around each alignment, plus each trial's spike count in each window, by
// scanning the time-sorted spike chunks once. That costs the whole task's spikes (tens of MB), so the
// result is a derived set in the shared cache (a few MB): computed once, by someone with an upload
// key or anyone who asks, then loaded by everyone.
//   manifest.json   units, bin size, alignments, conditions (split × group, with trial counts), windows
//   rates.bin       float32, per condition: [unit][bin] mean rate in Hz
//   counts.bin      uint16, per window: [unit][trial] spike count (0 for trials without the event)
import { setPrefix, DerivedSet, type DerivedFiles } from "../derived-cache/index";
import { dandisetVersion } from "../nwb/index";
import { mannWhitney, signedRank, kruskalWallis, smooth, type Trace } from "../plots/index";
import type { EphysData } from "./ephys-data";
import { populationMeasures, hashSeed, type TrialPopulation, type PopulationResult } from "./trial-population";
import type { Unit } from "./ephys";

export const TRIAL_PSTH_VERSION = 1;

/** An event to align to: one time per trial (NaN where the trial has none), and the window around it (s). */
export type TrialAlignment = { id: string; label: string; times: ArrayLike<number>; window: [number, number]; description?: string };
/** A group of trials (indices into the trial table). */
export type TrialGroup = { id: string; label: string; color: string; trials: number[] };
/** One way of splitting the trials, around one alignment (e.g. stimulus side, around stimulus onset). */
export type TrialSplit = { id: string; label: string; align: string; groups: TrialGroup[]; description?: string };
/** A response window relative to an alignment, in which each trial's spikes are counted. */
export type TrialWindow = { id: string; label: string; align: string; range: [number, number] };
/**
 * A per-unit test on each trial's firing rate in `window` (spike count ÷ the window's length):
 * - "groups" (the default): the trials in `a` against those in `b` (Mann–Whitney; effect: ROC area,
 *   0.5 = no difference, above = higher in `a`)
 * - "baseline": the same trials' rate in `window` against their rate in the `baseline` window
 *   (paired signed-rank; effect: the fraction of trials higher in `window`, 0.5 = no change). Give
 *   the two windows the same length: with few spikes per trial, a short window is usually 0 while a
 *   long one isn't, which biases the test even when nothing changes
 * - "across": the trials of each of `groups` (Kruskal–Wallis; effect: ε², 0 = no difference, e.g.
 *   how well the unit tells the stimuli apart)
 * `within` restricts any kind to the trials of one group (e.g. one arousal level).
 */
export type TrialContrast = { id: string; label: string; window: string; description?: string; within?: TrialGroup } & (
  | { kind?: "groups"; a: TrialGroup; b: TrialGroup }
  | { kind: "baseline"; baseline: string; group?: TrialGroup }
  | { kind: "across"; groups: TrialGroup[] }
);
/** How a test's effect reads: its name, where "no effect" is, a colour range, and what each side means. */
export type ContrastEffect = { kind: "groups" | "baseline" | "across"; name: string; center: number | null; range: [number, number]; up?: string; down?: string; upColor?: string; downColor?: string };
export function contrastEffect(c: TrialContrast): ContrastEffect {
  if (c.kind === "baseline") return { kind: "baseline", name: "fraction of trials above baseline", center: 0.5, range: [0.3, 0.7], up: "excited", down: "suppressed", upColor: "#ff9a5e", downColor: "#5ec2ff" };
  if (c.kind === "across") return { kind: "across", name: "ε² (how much the groups differ)", center: null, range: [0, 0.15] };
  return { kind: "groups", name: "ROC area", center: 0.5, range: [0.3, 0.7], up: `more for ${c.a.label}`, down: `more for ${c.b.label}`, upColor: c.a.color, downColor: c.b.color };
}
/** what a test compares, in words ("left vs right stimulus", "response vs baseline", "across 5 frequencies") */
export function contrastText(c: TrialContrast): string {
  const w = c.within ? ` (${c.within.label} only)` : "";
  if (c.kind === "baseline") return `${c.window} vs ${c.baseline} window${c.group ? `, ${c.group.label}` : ""}${w}`;
  if (c.kind === "across") return `across ${c.groups.length} groups (${c.groups.map((g) => g.label).join(", ")})${w}`;
  return `${c.a.label} vs ${c.b.label}${w}`;
}
export type TrialDesign = {
  /** short name, part of the cache key, e.g. "ibl-bwm" */
  id: string;
  nTrials: number;
  /** bin size of the PSTHs (s) */
  binS: number;
  alignments: TrialAlignment[];
  splits: TrialSplit[];
  windows: TrialWindow[];
  contrasts?: TrialContrast[];
  /** population measures: decode stimulus classes from all units together, within each condition (see trial-population.ts) */
  population?: TrialPopulation[];
  /** the window that normalises rates (Δ from its mean, or z-scored by its spread across trials) */
  baseline?: string;
  /** each trial's start and stop (s): which trial the playhead is in, and the span a trial raster shows (not part of the cache key) */
  bounds?: { start: ArrayLike<number>; stop: ArrayLike<number> };
};
export type Normalize = "hz" | "delta" | "z";
export const NORMALIZE: { value: Normalize; label: string; unit: string; hint: string }[] = [
  { value: "hz", label: "Rate", unit: "Hz", hint: "Mean firing rate across trials" },
  { value: "delta", label: "Δ rate", unit: "Δ Hz", hint: "Rate minus the unit's mean rate in the baseline window" },
  { value: "z", label: "z-score", unit: "z", hint: "Rate minus the baseline mean, divided by the standard deviation of the baseline rate across trials (+1 Hz, so silent units don't blow up)" },
];

type Cond = { split: string; group: string; align: string; n: number; offset: number; nBins: number };
type Manifest = {
  version: number; design: string; key: string; binS: number; nTrials: number; units: number[];
  alignments: { id: string; window: [number, number]; nBins: number }[];
  conditions: Cond[]; windows: { id: string; align: string; range: [number, number] }[];
};

const nBinsOf = (a: TrialAlignment, binS: number) => Math.round((a.window[1] - a.window[0]) / binS);

/** The trial at time t: by the design's bounds (last start ≤ t), else by its first event (−1 before the first). */
export function trialAt(d: TrialDesign, t: number): number {
  const s = d.bounds?.start ?? d.alignments[0]?.times; if (!s) return -1;
  let best = -1, bt = -Infinity;
  for (let k = 0; k < s.length; k++) { const x = d.bounds ? s[k] : s[k] - 0.5; if (x === x && x <= t && x > bt) { bt = x; best = k; } }
  return best;
}
/** A trial's span: its bounds (or events), widened to show every event with a margin. */
export function trialSpan(d: TrialDesign, k: number): [number, number] {
  const ev = d.alignments.map((a) => a.times[k]).filter((x) => x === x);
  let a = d.bounds ? d.bounds.start[k] : Math.min(...ev) - 0.5, b = d.bounds ? d.bounds.stop[k] : Math.max(...ev) + 1;
  if (ev.length) { a = Math.min(a, Math.min(...ev) - 0.3); b = Math.max(b, Math.max(...ev) + 0.5); }
  return [a, b];
}
/** what a trial was, from the splits with 2–5 groups (e.g. "right stimulus · 25% · correct") */
export function trialLabels(d: TrialDesign, k: number): string[] {
  const out: string[] = [];
  for (const s of d.splits) if (s.groups.length >= 2 && s.groups.length <= 5) for (const g of s.groups) if (g.trials.includes(k) && !out.includes(g.label)) out.push(g.label);
  return out;
}
/** A short hash of what the results depend on (event times, windows, groups, bins): part of the cache key. */
export function designKey(d: TrialDesign): string {
  const canon = JSON.stringify({
    binS: d.binS, nTrials: d.nTrials,
    alignments: d.alignments.map((a) => [a.id, a.window, Array.from(a.times, (t) => (t === t ? Math.round(t * 1e4) : null))]),
    splits: d.splits.map((s) => [s.id, s.align, s.groups.map((g) => [g.id, g.trials])]),
    windows: d.windows.map((w) => [w.id, w.align, w.range]),
  });
  const h = (seed: number) => { let x = seed >>> 0; for (let i = 0; i < canon.length; i++) { x ^= canon.charCodeAt(i); x = Math.imul(x, 16777619) >>> 0; } return x.toString(16).padStart(8, "0"); };
  return h(2166136261) + h(0x811c9dc5 ^ 0x5bd1e995);
}

/** The time intervals a design looks at (merged), to read only the spike chunks it needs. */
function intervalsOf(d: TrialDesign): [number, number][] {
  const iv: [number, number][] = [];
  const add = (times: ArrayLike<number>, a: number, b: number) => { for (let k = 0; k < times.length; k++) { const t = times[k]; if (t === t) iv.push([t + a, t + b]); } };
  const A = new Map(d.alignments.map((a) => [a.id, a]));
  for (const a of d.alignments) add(a.times, a.window[0], a.window[1]);
  for (const w of d.windows) { const a = A.get(w.align); if (a) add(a.times, w.range[0], w.range[1]); }
  iv.sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const x of iv) { const l = out.at(-1); if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]); else out.push([x[0], x[1]]); }
  return out;
}

/** Sorted events of an alignment with their trial indices (trials without the event left out). */
function sortedEvents(times: ArrayLike<number>) {
  const idx = Array.from({ length: times.length }, (_, k) => k).filter((k) => times[k] === times[k]).sort((a, b) => times[a] - times[b]);
  return { ev: Float64Array.from(idx, (k) => times[k]), tr: Int32Array.from(idx) };
}

/**
 * Compute the files of a trial PSTH set from the main spike set (every unit), in one pass over the
 * spike chunks covering the design's windows.
 */
export async function computeTrialPsth(spikes: EphysData["spikes"], d: TrialDesign, progress: (f: number, what: string) => void = () => {}): Promise<DerivedFiles> {
  await spikes.load(); if (!spikes.ready) throw new Error("no spike data");
  const nU = spikes.manifest.units.length, nT = d.nTrials, A = new Map(d.alignments.map((a) => [a.id, a]));
  // conditions (split × group) laid out one after another in the rates buffer
  const conds: Cond[] = []; let off = 0;
  for (const s of d.splits) {
    const a = A.get(s.align); if (!a) throw new Error(`split ${s.id}: no alignment ${s.align}`);
    const nB = nBinsOf(a, d.binS);
    for (const g of s.groups) { conds.push({ split: s.id, group: g.id, align: a.id, n: g.trials.filter((k) => a.times[k] === a.times[k]).length, offset: off, nBins: nB }); off += nU * nB; }
  }
  const rates = new Float32Array(off), counts = new Uint16Array(d.windows.length * nU * nT);
  // per alignment: events in time order, each trial's conditions, and a pointer that follows the spikes
  const tracks = d.alignments.map((a) => {
    const { ev, tr } = sortedEvents(a.times), condsOf: number[][] = Array.from({ length: nT }, () => []);
    conds.forEach((c, ci) => { if (c.align !== a.id) return; for (const g of d.splits.find((s) => s.id === c.split)!.groups.find((g) => g.id === c.group)!.trials) condsOf[g]?.push(ci); });
    return { a, ev, tr, condsOf, nB: nBinsOf(a, d.binS), lo: 0 };
  });
  const wins = d.windows.map((w, wi) => { const a = A.get(w.align); if (!a) throw new Error(`window ${w.id}: no alignment ${w.align}`); return { wi, ...sortedEvents(a.times), range: w.range, lo: 0 }; });
  const binS = d.binS;
  progress(0, "reading spike chunks");
  await spikes.scan(intervalsOf(d), (t, u) => {
    if (u >= nU) return;
    for (const T of tracks) {
      const { ev, tr, condsOf, nB } = T, [pre, post] = T.a.window;
      while (T.lo < ev.length && ev[T.lo] <= t - post) T.lo++;
      for (let j = T.lo; j < ev.length && ev[j] <= t - pre; j++) {
        const b = Math.floor((t - ev[j] - pre) / binS); if (b < 0 || b >= nB) continue;
        for (const ci of condsOf[tr[j]]) rates[conds[ci].offset + u * nB + b]++;
      }
    }
    for (const W of wins) {
      const { ev, tr, range: [a, b] } = W;
      while (W.lo < ev.length && ev[W.lo] <= t - b) W.lo++;
      for (let j = W.lo; j < ev.length && ev[j] <= t - a; j++) { const i = (W.wi * nU + u) * nT + tr[j]; if (counts[i] < 65535) counts[i]++; }
    }
  }, { onProgress: (f) => progress(f * 0.97, `reading spike chunks (${Math.round(f * 100)}%)`) });
  for (const c of conds) { const s = c.n ? 1 / (c.n * binS) : 0; for (let i = c.offset; i < c.offset + nU * c.nBins; i++) rates[i] *= s; }
  const manifest: Manifest = {
    version: TRIAL_PSTH_VERSION, design: d.id, key: designKey(d), binS, nTrials: nT, units: spikes.manifest.units,
    alignments: d.alignments.map((a) => ({ id: a.id, window: a.window, nBins: nBinsOf(a, binS) })),
    conditions: conds, windows: d.windows.map((w) => ({ id: w.id, align: w.align, range: w.range })),
  };
  progress(1, "done");
  return new Map([
    ["manifest.json", new TextEncoder().encode(JSON.stringify(manifest))],
    ["rates.bin", new Uint8Array(rates.buffer)],
    ["counts.bin", new Uint8Array(counts.buffer)],
  ]);
}

/**
 * The trial-aligned PSTHs of every unit in the main spike set, for a design: from the shared cache,
 * or computed here (see DerivedSet). `design` is asked for when loading (e.g. once the trials are read).
 */
export class TrialPsth extends DerivedSet {
  design: TrialDesign | null = null;
  manifest!: Manifest;
  private rates = new Float32Array(0);
  private counts = new Uint16Array(0);
  private sel = new Map<string, { auc: Float64Array; p: Float64Array }>();
  private base: { mean: Float64Array; sd: Float64Array } | null = null;

  constructor(readonly ephys: EphysData, private getDesign: () => Promise<TrialDesign>) {
    super("trial-psth", "Trial-aligned PSTHs", { uploadLabel: "Sharing the trial PSTHs to the cache" }, "ephys");
  }
  protected async prefix() {
    this.design = await this.getDesign();
    await this.ephys.spikes.load();
    if (!this.ephys.spikes.ready) throw new Error("it needs the spike data, which isn't available (see Spikes)");
    const S = this.ephys.session, version = await dandisetVersion(S.dandiset);
    const mb = Math.round((this.ephys.spikes.nSpikes * 6) / 1e6);
    this.opts.cost = `reads up to ~${mb} MB of spike times`;
    return setPrefix({ namespace: "dandi", source: [S.dandiset, version, S.mainAsset.asset_id, this.ephys.schema.sets.main.transform], transform: `trial-psth.${this.design.id}`, version: `${TRIAL_PSTH_VERSION}-${designKey(this.design)}` });
  }
  protected compute(progress: (f: number, what: string) => void) { return computeTrialPsth(this.ephys.spikes, this.design!, progress); }
  protected async parse() {
    const m = await this.json<Manifest>("manifest.json"), r = await this.file("rates.bin"), c = await this.file("counts.bin");
    if (!m || !r || !c) return false;
    this.manifest = m; this.rates = new Float32Array(r); this.counts = new Uint16Array(c);
    this.sel.clear(); this.base = null; this.pops.clear();
  }

  get nUnits() { return this.ready ? this.manifest.units.length : 0; }
  get binS() { return this.manifest.binS; }
  alignment(id: string) { return this.design?.alignments.find((a) => a.id === id); }
  split(id: string) { return this.design?.splits.find((s) => s.id === id); }
  private cond(split: string, group: string) { return this.manifest.conditions.find((c) => c.split === split && c.group === group); }
  /** trials in a group (with the event) */
  nTrials(split: string, group: string) { return this.cond(split, group)?.n ?? 0; }
  /** a unit's mean rate (Hz) per bin for one group of a split; bins start at the alignment's window start */
  rate(split: string, group: string, u: number): Float32Array | null {
    const c = this.cond(split, group); if (!c || u >= this.nUnits) return null;
    return this.rates.subarray(c.offset + u * c.nBins, c.offset + (u + 1) * c.nBins);
  }
  /** each trial's spike count of unit u in a window (0 where the trial has no event) */
  windowCounts(win: string, u: number): Uint16Array | null {
    const wi = this.manifest.windows.findIndex((w) => w.id === win); if (wi < 0 || u >= this.nUnits) return null;
    const nT = this.manifest.nTrials; return this.counts.subarray((wi * this.nUnits + u) * nT, (wi * this.nUnits + u + 1) * nT);
  }
  /** trials that have the event a window is aligned to */
  private validTrials(win: string): number[] {
    const w = this.design?.windows.find((x) => x.id === win), a = w && this.alignment(w.align); if (!a) return [];
    return Array.from({ length: this.manifest.nTrials }, (_, k) => k).filter((k) => a.times[k] === a.times[k]);
  }
  private pops = new Map<string, PopulationResult>();
  /** a population measure of the design (decoding accuracy and Fano factor per condition), computed once */
  population(id: string, units?: number[]): PopulationResult | null {
    const pop = this.design?.population?.find((x) => x.id === id); if (!pop || !this.ready) return null;
    const key = `${id}|${units?.join(",") ?? "all"}`;
    let r = this.pops.get(key);
    if (!r) {
      const us = units ?? Array.from({ length: this.nUnits }, (_, u) => u), ok = new Set(this.validTrials(pop.window));
      r = populationMeasures(pop, us.length, (i) => this.windowCounts(pop.window, us[i])!, (k) => ok.has(k), { seed: hashSeed(`${this.manifest.key}|${id}`) });
      this.pops.set(key, r);
    }
    return r;
  }
  /** each unit's rate in the baseline window: mean and standard deviation across trials (Hz) */
  baseline(): { mean: Float64Array; sd: Float64Array } {
    if (this.base) return this.base;
    const n = this.nUnits, mean = new Float64Array(n), sd = new Float64Array(n), win = this.design?.baseline;
    const w = this.design?.windows.find((x) => x.id === win);
    if (w) {
      const dur = w.range[1] - w.range[0], tr = this.validTrials(w.id);
      for (let u = 0; u < n; u++) {
        const c = this.windowCounts(w.id, u)!; let s = 0, s2 = 0;
        for (const k of tr) { const r = c[k] / dur; s += r; s2 += r * r; }
        mean[u] = tr.length ? s / tr.length : 0; sd[u] = tr.length > 1 ? Math.sqrt(Math.max(0, (s2 - tr.length * mean[u] ** 2) / (tr.length - 1))) : 0;
      }
    }
    return (this.base = { mean, sd });
  }
  /** a unit's PSTH for one group, normalised (see NORMALIZE) */
  normalized(split: string, group: string, u: number, mode: Normalize): Float64Array | null {
    const r = this.rate(split, group, u); if (!r) return null;
    if (mode === "hz") return Float64Array.from(r);
    const B = this.baseline(), m = B.mean[u], s = mode === "z" ? B.sd[u] + 1 : 1;
    return Float64Array.from(r, (x) => (x - m) / s);
  }
  /**
   * Every unit's effect and p for a test of the design (see TrialContrast): `auc` holds the effect
   * (ROC area, fraction above baseline, or ε²; see contrastEffect), `p` the test's p.
   */
  selectivity(contrast: string): { auc: Float64Array; p: Float64Array } | null {
    const c = this.design?.contrasts?.find((x) => x.id === contrast); if (!c || !this.ready) return null;
    let s = this.sel.get(contrast);
    if (!s) {
      const dur = (id: string) => { const w = this.design!.windows.find((x) => x.id === id); return w ? w.range[1] - w.range[0] : 1; };
      const within = c.within ? new Set(c.within.trials) : null;
      const valid = (win: string) => { const ok = new Set(this.validTrials(win)); return (ks: number[]) => ks.filter((k) => ok.has(k) && (!within || within.has(k))); };
      const n = this.nUnits, auc = new Float64Array(n), p = new Float64Array(n), d = dur(c.window);
      if (c.kind === "baseline") {
        const ok2 = new Set(this.validTrials(c.baseline)), db = dur(c.baseline);
        const ks = valid(c.window)(c.group ? c.group.trials : Array.from({ length: this.manifest.nTrials }, (_, k) => k)).filter((k) => ok2.has(k));
        for (let u = 0; u < n; u++) { const w = this.windowCounts(c.window, u)!, b = this.windowCounts(c.baseline, u)!, r = signedRank(ks.map((k) => w[k] / d), ks.map((k) => b[k] / db)); auc[u] = r.auc; p[u] = r.p; }
      } else if (c.kind === "across") {
        const gs = c.groups.map((g) => valid(c.window)(g.trials));
        for (let u = 0; u < n; u++) { const w = this.windowCounts(c.window, u)!, r = kruskalWallis(gs.map((ks) => ks.map((k) => w[k]))); auc[u] = r.eps2; p[u] = r.p; }
      } else {
        const v = valid(c.window), A = v(c.a.trials), B = v(c.b.trials);
        for (let u = 0; u < n; u++) { const w = this.windowCounts(c.window, u)!, r = mannWhitney(A.map((k) => w[k]), B.map((k) => w[k])); auc[u] = r.auc; p[u] = r.p; }
      }
      this.sel.set(contrast, (s = { auc, p }));
    }
    return s;
  }
}

/**
 * Population PSTHs per brain region: for each region with at least `minUnits` of `units`, the mean
 * across its units of their normalised PSTH per group of a split, with the standard error across
 * units. Sorted by unit count (most first).
 */
export function regionPsths(P: TrialPsth, units: Unit[], split: string, mode: Normalize, o: { minUnits?: number; smoothBins?: number; region?: (u: Unit) => string } = {}) {
  const S = P.split(split); if (!S || !P.ready) return [];
  const by = new Map<string, Unit[]>(), reg = o.region ?? ((u: Unit) => u.beryl || "(no region)");
  for (const u of units) if (u.index < P.nUnits) { const r = reg(u); if (!by.has(r)) by.set(r, []); by.get(r)!.push(u); }
  const out: { region: string; units: Unit[]; traces: Trace[] }[] = [];
  for (const [region, us] of by) {
    if (us.length < (o.minUnits ?? 3)) continue;
    const traces = S.groups.map((g) => {
      const rows = us.map((u) => P.normalized(split, g.id, u.index, mode)!).filter(Boolean), nb = rows[0]?.length ?? 0;
      const mean = new Float64Array(nb), sem = new Float64Array(nb);
      for (let b = 0; b < nb; b++) { let s = 0, s2 = 0; for (const r of rows) { s += r[b]; s2 += r[b] * r[b]; } const n = rows.length; mean[b] = s / n; sem[b] = n > 1 ? Math.sqrt(Math.max(0, (s2 - n * mean[b] ** 2) / (n - 1)) / n) : 0; }
      return { label: g.label, color: g.color, mean: smooth(mean, o.smoothBins ?? 1), sem: smooth(sem, o.smoothBins ?? 1), n: P.nTrials(split, g.id) };
    });
    out.push({ region, units: us, traces });
  }
  return out.sort((a, b) => b.units.length - a.units.length || a.region.localeCompare(b.region));
}
