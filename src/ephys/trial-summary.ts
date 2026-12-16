// Study-wide trial analysis: a small summary of each session's trial PSTHs, and an index that pools
// the summaries of every session of a study, for a page that explores the whole study and links
// back to the sessions.
//
// A session summary (a derived set per session, ~100–200 kB) has
//   summary.json  the session (subject, trials…), the design's conditions and tests, and per unit:
//                 NWB row, probe, region, position, firing rate, baseline rate, and each test's
//                 ROC area and p
//   regions.bin   float32, per region, per condition: sum[nBins] then sumsq[nBins] of the units'
//                 z-scored PSTHs (so regions can be pooled across sessions: mean and SEM over units)
// A study index (re-published as a new generation as sessions are added; see latestGeneration) has
//   index.json    the sessions, conditions, tests, regions and the units table's layout
//   units.bin     the units table of every session, one column after another
//   regions.bin   the regions' pooled sums, laid out as in a summary
import { binomialSf, binomialCi } from "../plots/index";
import type { DerivedFiles } from "../derived-cache/index";
import { contrastEffect, contrastText, type TrialPsth, type ContrastEffect } from "./trials";
import type { PopulationResult } from "./trial-population";
import type { Unit } from "./ephys";

export const TRIAL_SUMMARY_VERSION = 1;
export const STUDY_INDEX_VERSION = 1;

/** What a summary says about its session (apps may add fields). */
export type SessionInfo = {
  id: string; subject?: string; lab?: string; date?: string; nTrials: number; pCorrect?: number; duration?: number; asset?: string;
  [k: string]: unknown;
};
/**
 * A test as the summaries record it: `effect` says how its per-unit value reads (ROC area, fraction
 * above baseline, ε²), `text` what it compares; `a`/`b` say what values above / below the centre mean
 * (e.g. "more for right stimulus" / "more for left stimulus"; empty for tests without a direction).
 */
export type SummaryContrast = { id: string; label: string; window: string; a: string; b: string; description?: string; kind?: ContrastEffect["kind"]; effect?: ContrastEffect; text?: string };
/** a test's effect description (summaries written before tests had kinds were all two-group ROC areas) */
export const effectOf = (c: SummaryContrast): ContrastEffect => c.effect ?? { kind: "groups", name: "ROC area", center: 0.5, range: [0.3, 0.7], up: `more for ${c.a}`, down: `more for ${c.b}` };
export type SummaryCondition = { key: string; split: string; splitLabel: string; group: string; label: string; color: string; align: string; n: number };
export type SummaryAlignment = { id: string; label: string; window: [number, number]; nBins: number };
export type SessionSummary = {
  version: number; design: string; designKey: string; psthPrefix?: string | null;
  session: SessionInfo;
  binS: number; alignments: SummaryAlignment[];
  windows: { id: string; label: string; align: string; range: [number, number] }[];
  baseline: string | null;
  contrasts: SummaryContrast[];
  conditions: SummaryCondition[];
  units: {
    row: number[]; probe: string[]; region: string[]; beryl: string[]; ras: number[];
    rate: number[]; base: number[]; auc: Record<string, (number | null)[]>; p: Record<string, (number | null)[]>;
  };
  /** regions in regions.bin order, with their unit counts */
  regions: { acr: string; units: number }[];
  /** the design's population measures (decoding accuracy and Fano factor per condition) */
  population?: PopulationResult[];
};

const r4 = (x: number) => (x === x ? Math.round(x * 1e4) / 1e4 : null);
const sig3 = (x: number) => (x === x ? Number(x.toPrecision(3)) : null);
const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const dec = <T>(b: Uint8Array | ArrayBuffer) => JSON.parse(new TextDecoder().decode(b)) as T;

/**
 * Summarise a loaded TrialPsth: every unit's tests and region, and per region the sums of its units'
 * z-scored PSTHs for each condition of `splits` (default: every split). `region` names a unit's
 * region (default its Beryl region).
 */
export function summarizeTrialPsth(P: TrialPsth, units: Unit[], o: { session: SessionInfo; splits?: string[]; region?: (u: Unit) => string }): { summary: SessionSummary; files: DerivedFiles } {
  const D = P.design; if (!D || !P.ready) throw new Error("the trial PSTHs aren't loaded");
  const reg = o.region ?? ((u: Unit) => u.beryl || "unknown");
  const us = units.filter((u) => u.index < P.nUnits);
  const alignments: SummaryAlignment[] = D.alignments.map((a) => ({ id: a.id, label: a.label, window: a.window, nBins: Math.round((a.window[1] - a.window[0]) / D.binS) }));
  const nbOf = new Map(alignments.map((a) => [a.id, a.nBins]));
  const splits = D.splits.filter((s) => !o.splits || o.splits.includes(s.id));
  const conditions: SummaryCondition[] = splits.flatMap((s) => s.groups.map((g) => ({
    key: `${s.id}/${g.id}`, split: s.id, splitLabel: s.label, group: g.id, label: g.label, color: g.color, align: s.align, n: P.nTrials(s.id, g.id),
  })));
  const contrasts: SummaryContrast[] = (D.contrasts ?? []).map((c) => { const E = contrastEffect(c); return { id: c.id, label: c.label, window: c.window, a: E.up ?? "", b: E.down ?? "", description: c.description, kind: E.kind, effect: E, text: contrastText(c) }; });
  const B = P.baseline();
  const auc: Record<string, (number | null)[]> = {}, p: Record<string, (number | null)[]> = {};
  for (const c of contrasts) { const s = P.selectivity(c.id)!; auc[c.id] = us.map((u) => r4(s.auc[u.index])); p[c.id] = us.map((u) => sig3(s.p[u.index])); }

  // region sums of the z-scored PSTHs
  const byRegion = new Map<string, Unit[]>();
  for (const u of us) { const r = reg(u); if (!byRegion.has(r)) byRegion.set(r, []); byRegion.get(r)!.push(u); }
  const regions = [...byRegion].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).map(([acr, list]) => ({ acr, units: list.length }));
  const per = conditions.reduce((s, c) => s + 2 * nbOf.get(c.align)!, 0);
  const sums = new Float32Array(regions.length * per);
  regions.forEach((r, ri) => {
    let off = ri * per;
    for (const c of conditions) {
      const nb = nbOf.get(c.align)!;
      if (c.n > 0) for (const u of byRegion.get(r.acr)!) {
        const z = P.normalized(c.split, c.group, u.index, "z"); if (!z) continue;
        for (let b = 0; b < nb; b++) { sums[off + b] += z[b]; sums[off + nb + b] += z[b] * z[b]; }
      }
      off += 2 * nb;
    }
  });
  const summary: SessionSummary = {
    version: TRIAL_SUMMARY_VERSION, design: D.id, designKey: P.manifest.key, psthPrefix: P.cachePrefix,
    session: o.session, binS: D.binS, alignments,
    windows: D.windows.map((w) => ({ id: w.id, label: w.label, align: w.align, range: w.range })),
    baseline: D.baseline ?? null, contrasts, conditions,
    units: {
      row: us.map((u) => u.row), probe: us.map((u) => u.probe), region: us.map((u) => u.region), beryl: us.map(reg),
      ras: us.flatMap((u) => u.ras.map((x) => Math.round(x))), rate: us.map((u) => Math.round(u.firingRate * 1000) / 1000),
      base: us.map((u) => Math.round(B.mean[u.index] * 1000) / 1000), auc, p,
    },
    regions,
    population: (D.population ?? []).map((p) => P.population(p.id, us.map((u) => u.index))!).filter(Boolean).map((r) => ({
      ...r, accuracy: r.accuracy.map((x) => r4(x) ?? NaN), accuracySd: r.accuracySd.map((x) => r4(x) ?? NaN), fano: r.fano.map((x) => r4(x) ?? NaN),
      ...(r.covariate ? { covariate: { ...r.covariate, median: r.covariate.median.map((x) => r4(x) ?? NaN), lo: r.covariate.lo.map((x) => r4(x) ?? NaN), hi: r.covariate.hi.map((x) => r4(x) ?? NaN) } } : {}),
    })),
  };
  return { summary, files: new Map([["summary.json", enc(summary)], ["regions.bin", new Uint8Array(sums.buffer)]]) };
}

/** Read a summary's files. */
export function parseSummary(files: DerivedFiles): { summary: SessionSummary; sums: Float32Array } {
  const j = files.get("summary.json"), b = files.get("regions.bin");
  if (!j || !b) throw new Error("summary: missing files");
  return { summary: dec<SessionSummary>(j), sums: new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) };
}

/** A region's pooled z-scored PSTH for one condition, from the region sums of one session or many. */
export type PooledTrace = { mean: Float64Array; sem: Float64Array; n: number };
function pooled(sum: ArrayLike<number>, sumsq: ArrayLike<number>, n: number): PooledTrace {
  const nb = sum.length, mean = new Float64Array(nb), sem = new Float64Array(nb);
  for (let b = 0; b < nb; b++) { const m = n ? sum[b] / n : NaN; mean[b] = m; sem[b] = n > 1 ? Math.sqrt(Math.max(0, (sumsq[b] - n * m * m) / (n - 1)) / n) : 0; }
  return { mean, sem, n };
}
/** The pooled trace of one region (or several, added together) in one session's summary. */
export function summaryTrace(S: SessionSummary, sums: Float32Array, acrs: string[], condKey: string): PooledTrace | null {
  const nbOf = new Map(S.alignments.map((a) => [a.id, a.nBins]));
  const per = S.conditions.reduce((s, c) => s + 2 * nbOf.get(c.align)!, 0);
  let off = 0, cond: SummaryCondition | undefined;
  for (const c of S.conditions) { if (c.key === condKey) { cond = c; break; } off += 2 * nbOf.get(c.align)!; }
  if (!cond || !cond.n) return null;
  const nb = nbOf.get(cond.align)!, sum = new Float64Array(nb), sq = new Float64Array(nb); let n = 0;
  S.regions.forEach((r, ri) => {
    if (!acrs.includes(r.acr)) return;
    n += r.units; const o = ri * per + off;
    for (let b = 0; b < nb; b++) { sum[b] += sums[o + b]; sq[b] += sums[o + nb + b]; }
  });
  return n ? pooled(sum, sq, n) : null;
}

// ---------------------------------------------------------------------------------- columns

type ColType = "u16" | "u32" | "f32";
export type ColumnMeta = { name: string; type: ColType; offset: number };
const CTOR = { u16: Uint16Array, u32: Uint32Array, f32: Float32Array } as const;
type Col = Uint16Array | Uint32Array | Float32Array;

/** Lay out equal-length numeric columns one after another (each 4-byte aligned). */
export function encodeColumns(n: number, cols: [string, ColType, ArrayLike<number>][]): { bytes: Uint8Array; columns: ColumnMeta[] } {
  const columns: ColumnMeta[] = []; let off = 0;
  for (const [name, type] of cols) { columns.push({ name, type, offset: off }); off += Math.ceil((n * CTOR[type].BYTES_PER_ELEMENT) / 4) * 4; }
  const buf = new ArrayBuffer(off);
  cols.forEach(([, type, v], i) => { const a = new CTOR[type](buf, columns[i].offset, n); for (let k = 0; k < n; k++) a[k] = v[k] ?? NaN; });
  return { bytes: new Uint8Array(buf), columns };
}
export function decodeColumns(buf: ArrayBuffer, n: number, columns: ColumnMeta[]): Record<string, Col> {
  return Object.fromEntries(columns.map((c) => [c.name, new CTOR[c.type](buf, c.offset, n)]));
}

// ---------------------------------------------------------------------------------- the index

export type StudySession = SessionInfo & { summary: string; nUnits: number; population?: PopulationResult[]; /** its trial PSTH set's cache prefix */ psth?: string };
export type StudyIndexMeta = {
  version: number; kind: "trial-study-index"; design: string; summaryVersion: number; generation: number; builtAt: string;
  binS: number; alignments: SummaryAlignment[]; windows: SessionSummary["windows"]; baseline: string | null;
  contrasts: SummaryContrast[];
  /** conditions in regions.bin order (n: trials, summed over sessions) */
  conditions: SummaryCondition[];
  sessions: StudySession[];
  strings: { probe: string[]; region: string[]; beryl: string[] };
  units: { n: number; columns: ColumnMeta[] };
  /** regions in regions.bin order: units and sessions, and per condition how many units are in the sums */
  regions: { acr: string; units: number; sessions: number; n: number[] }[];
  /** anything else the app records (e.g. which sessions it found) */
  extra?: Record<string, unknown>;
};
export type StudyAddition = { prefix: string; summary: SessionSummary; sums: Float32Array };

/**
 * Build a study index from a previous one (optional) plus more session summaries. Sessions already
 * in the previous index are skipped (summaries can't change: a new summary version starts a new index).
 */
export function buildStudyIndex(o: { base?: StudyIndex | null; add: StudyAddition[]; generation: number; extra?: Record<string, unknown> }): { meta: StudyIndexMeta; files: DerivedFiles; warnings: string[] } {
  const warnings: string[] = [], base = o.base ?? null;
  const have = new Set(base?.meta.sessions.map((s) => s.id) ?? []);
  const add = o.add.filter((a) => { if (have.has(a.summary.session.id)) return false; have.add(a.summary.session.id); return true; });
  const first = base?.meta ?? add[0]?.summary; if (!first) throw new Error("nothing to index");
  // conditions: union in first-seen order; trial counts summed
  const conds: SummaryCondition[] = (base?.meta.conditions ?? []).map((c) => ({ ...c }));
  const condIdx = new Map(conds.map((c, i) => [c.key, i]));
  const nbAlign = new Map(first.alignments.map((a) => [a.id, a.nBins]));
  for (const a of add) for (const c of a.summary.conditions) {
    if (nbAlign.get(c.align) !== a.summary.alignments.find((x) => x.id === c.align)?.nBins) { warnings.push(`${a.summary.session.id}: ${c.key} has a different binning; left out`); continue; }
    const i = condIdx.get(c.key);
    if (i == null) { condIdx.set(c.key, conds.length); conds.push({ ...c }); } else conds[i].n += c.n;
  }
  const nbC = conds.map((c) => nbAlign.get(c.align)!);
  // regions: Float64 accumulators per region per condition
  type Acc = { units: number; sessions: number; n: number[]; sum: Float64Array[]; sq: Float64Array[] };
  const regions = new Map<string, Acc>();
  const acc = (acr: string) => { let r = regions.get(acr); if (!r) regions.set(acr, (r = { units: 0, sessions: 0, n: conds.map(() => 0), sum: nbC.map((nb) => new Float64Array(nb)), sq: nbC.map((nb) => new Float64Array(nb)) })); return r; };
  if (base) base.meta.regions.forEach((r, ri) => {
    const A = acc(r.acr); A.units += r.units; A.sessions += r.sessions;
    base.meta.conditions.forEach((c, ci) => {
      const k = condIdx.get(c.key)!, t = base.regionSums(ri, ci);
      A.n[k] += r.n[ci]; for (let b = 0; b < t.sum.length; b++) { A.sum[k][b] += t.sum[b]; A.sq[k][b] += t.sq[b]; }
    });
  });
  for (const a of add) {
    const S = a.summary, nbOf = new Map(S.alignments.map((x) => [x.id, x.nBins]));
    const per = S.conditions.reduce((s, c) => s + 2 * nbOf.get(c.align)!, 0);
    S.regions.forEach((r, ri) => {
      const A = acc(r.acr); A.units += r.units; A.sessions += 1;
      let off = ri * per;
      for (const c of S.conditions) {
        const nb = nbOf.get(c.align)!, k = condIdx.get(c.key);
        if (k != null && nbC[k] === nb && c.n > 0) { A.n[k] += r.units; for (let b = 0; b < nb; b++) { A.sum[k][b] += a.sums[off + b]; A.sq[k][b] += a.sums[off + nb + b]; } }
        off += 2 * nb;
      }
    });
  }
  const regionList = [...regions].sort((a, b) => b[1].units - a[1].units || a[0].localeCompare(b[0]));
  const per = nbC.reduce((s, nb) => s + 2 * nb, 0), rbin = new Float32Array(regionList.length * per);
  regionList.forEach(([, A], ri) => { let off = ri * per; nbC.forEach((nb, k) => { rbin.set(A.sum[k], off); rbin.set(A.sq[k], off + nb); off += 2 * nb; }); });

  // units: the previous table, then each added session's units
  const contrasts = base?.meta.contrasts ?? first.contrasts;
  const strings = { probe: [...(base?.meta.strings.probe ?? [])], region: [...(base?.meta.strings.region ?? [])], beryl: [...(base?.meta.strings.beryl ?? [])] };
  const sidx = { probe: new Map(strings.probe.map((s, i) => [s, i])), region: new Map(strings.region.map((s, i) => [s, i])), beryl: new Map(strings.beryl.map((s, i) => [s, i])) };
  const str = (k: keyof typeof strings, v: string) => { let i = sidx[k].get(v); if (i == null) { i = strings[k].length; strings[k].push(v); sidx[k].set(v, i); } return i; };
  const cols: Record<string, number[]> = { session: [], row: [], probe: [], region: [], beryl: [], x: [], y: [], z: [], rate: [], base: [] };
  for (const c of contrasts) { cols[`auc_${c.id}`] = []; cols[`p_${c.id}`] = []; }
  const sessions: StudySession[] = [...(base?.meta.sessions ?? [])];
  if (base) {
    const B = base.cols, n = base.nUnits;
    for (let i = 0; i < n; i++) for (const k of Object.keys(cols)) cols[k].push(B[k]?.[i] ?? NaN);
  }
  for (const a of add) {
    const S = a.summary, U = S.units, si = sessions.length;
    sessions.push({ ...S.session, summary: a.prefix, nUnits: U.row.length, ...(S.psthPrefix ? { psth: S.psthPrefix } : {}), ...(S.population?.length ? { population: S.population } : {}) });
    for (let i = 0; i < U.row.length; i++) {
      cols.session.push(si); cols.row.push(U.row[i]);
      cols.probe.push(str("probe", U.probe[i])); cols.region.push(str("region", U.region[i])); cols.beryl.push(str("beryl", U.beryl[i]));
      cols.x.push(U.ras[3 * i]); cols.y.push(U.ras[3 * i + 1]); cols.z.push(U.ras[3 * i + 2]);
      cols.rate.push(U.rate[i]); cols.base.push(U.base[i]);
      for (const c of contrasts) { cols[`auc_${c.id}`].push(U.auc[c.id]?.[i] ?? NaN); cols[`p_${c.id}`].push(U.p[c.id]?.[i] ?? NaN); }
    }
  }
  const n = cols.row.length;
  const types: Record<string, ColType> = { session: "u16", row: "u32", probe: "u16", region: "u16", beryl: "u16" };
  const { bytes, columns } = encodeColumns(n, Object.keys(cols).map((k) => [k, types[k] ?? "f32", cols[k]]));
  const meta: StudyIndexMeta = {
    version: STUDY_INDEX_VERSION, kind: "trial-study-index", design: first.design, summaryVersion: TRIAL_SUMMARY_VERSION, generation: o.generation,
    builtAt: new Date().toISOString(), binS: first.binS, alignments: first.alignments, windows: first.windows, baseline: first.baseline,
    contrasts, conditions: conds, sessions, strings, units: { n, columns },
    regions: regionList.map(([acr, A]) => ({ acr, units: A.units, sessions: A.sessions, n: A.n })),
    extra: { ...(base?.meta.extra ?? {}), ...(o.extra ?? {}) },
  };
  return { meta, warnings, files: new Map([["index.json", enc(meta)], ["units.bin", bytes], ["regions.bin", new Uint8Array(rbin.buffer)]]) };
}

/** One test's result in a region: units passing at α, the fraction, and a binomial test against α. */
export type RegionTest = { n: number; sig: number; frac: number; p: number; up: number };
export type RegionRow = { region: string; members: string[]; units: number; sessions: number; tests: Record<string, RegionTest> };
/** One session's results: its units (that `keep` lets through), regions, and each test's count and fraction with a 95% interval. */
export type SessionRow = { index: number; session: StudySession; units: number; regions: string[]; tests: Record<string, { n: number; sig: number; frac: number; lo: number; hi: number; up: number }> };

/** A loaded study index: the units table, the regions' pooled PSTHs and per-region test results. */
export class StudyIndex {
  readonly cols: Record<string, Col>;
  private regionIdx: Map<string, number>;
  private per: number;
  private offs: number[];
  constructor(readonly meta: StudyIndexMeta, unitsBin: ArrayBuffer, private regionsBin: Float32Array) {
    this.cols = decodeColumns(unitsBin, meta.units.n, meta.units.columns);
    this.regionIdx = new Map(meta.regions.map((r, i) => [r.acr, i]));
    const nbOf = new Map(meta.alignments.map((a) => [a.id, a.nBins]));
    this.offs = []; let off = 0;
    for (const c of meta.conditions) { this.offs.push(off); off += 2 * nbOf.get(c.align)!; }
    this.per = off;
  }
  static fromFiles(files: DerivedFiles): StudyIndex {
    const j = files.get("index.json"), u = files.get("units.bin"), r = files.get("regions.bin");
    if (!j || !u || !r) throw new Error("study index: missing files");
    const ab = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    return new StudyIndex(dec<StudyIndexMeta>(j), ab(u), new Float32Array(ab(r)));
  }
  get nUnits() { return this.meta.units.n; }
  /** each test's "no effect" value (null: tests without a direction, e.g. across groups) */
  private centres(): Record<string, number | null> { return Object.fromEntries(this.meta.contrasts.map((c) => [c.id, effectOf(c).center])); }
  /** sums of region ri for condition ci */
  regionSums(ri: number, ci: number) {
    const c = this.meta.conditions[ci], nb = this.meta.alignments.find((a) => a.id === c.align)!.nBins, o = ri * this.per + this.offs[ci];
    return { sum: this.regionsBin.subarray(o, o + nb), sq: this.regionsBin.subarray(o + nb, o + 2 * nb) };
  }
  /** pooled z-scored PSTH (mean ± SEM over units) of some regions together, for one condition */
  trace(acrs: string[], condKey: string): PooledTrace | null {
    const ci = this.meta.conditions.findIndex((c) => c.key === condKey); if (ci < 0) return null;
    const nb = this.meta.alignments.find((a) => a.id === this.meta.conditions[ci].align)!.nBins;
    const sum = new Float64Array(nb), sq = new Float64Array(nb); let n = 0;
    for (const acr of acrs) {
      const ri = this.regionIdx.get(acr); if (ri == null) continue;
      n += this.meta.regions[ri].n[ci]; const t = this.regionSums(ri, ci);
      for (let b = 0; b < nb; b++) { sum[b] += t.sum[b]; sq[b] += t.sq[b]; }
    }
    return n ? pooled(sum, sq, n) : null;
  }
  /** a unit's fields */
  unit(i: number) {
    const C = this.cols, M = this.meta;
    return {
      i, session: M.sessions[C.session[i]], row: C.row[i], probe: M.strings.probe[C.probe[i]], region: M.strings.region[C.region[i]], beryl: M.strings.beryl[C.beryl[i]],
      ras: [C.x[i], C.y[i], C.z[i]] as [number, number, number], rate: C.rate[i], base: C.base[i],
      auc: Object.fromEntries(M.contrasts.map((c) => [c.id, C[`auc_${c.id}`][i]])), p: Object.fromEntries(M.contrasts.map((c) => [c.id, C[`p_${c.id}`][i]])),
    };
  }
  /**
   * Per region (or per group of regions, by `group`, e.g. the coarse divisions), how many units pass
   * each test at α, the fraction, and a one-sided binomial test of that count against α (is the
   * region selective more often than chance?). `up` is the fraction of passing units with AUC > 0.5.
   * Only units matching `keep` count.
   */
  regionRows(o: { alpha: number; group?: (beryl: string) => string; keep?: (i: number) => boolean }): RegionRow[] {
    const C = this.cols, M = this.meta, grp = o.group ?? ((b: string) => b), cs = M.contrasts, centre = this.centres();
    const rows = new Map<string, { members: Set<string>; units: number; sess: Set<number>; t: Record<string, { n: number; sig: number; up: number }> }>();
    for (let i = 0; i < this.nUnits; i++) {
      if (o.keep && !o.keep(i)) continue;
      const b = M.strings.beryl[C.beryl[i]], g = grp(b);
      let r = rows.get(g); if (!r) rows.set(g, (r = { members: new Set(), units: 0, sess: new Set(), t: Object.fromEntries(cs.map((c) => [c.id, { n: 0, sig: 0, up: 0 }])) }));
      r.members.add(b); r.units++; r.sess.add(C.session[i]);
      for (const c of cs) {
        const p = C[`p_${c.id}`][i], a = C[`auc_${c.id}`][i]; if (!(p === p)) continue;
        const t = r.t[c.id]; t.n++; if (p < o.alpha) { t.sig++; if (a > (centre[c.id] ?? -Infinity)) t.up++; }
      }
    }
    return [...rows].map(([region, r]) => ({
      region, members: [...r.members], units: r.units, sessions: r.sess.size,
      tests: Object.fromEntries(cs.map((c) => { const t = r.t[c.id]; return [c.id, { n: t.n, sig: t.sig, frac: t.n ? t.sig / t.n : 0, p: binomialSf(t.sig, t.n, o.alpha), up: t.sig ? t.up / t.sig : 0 }]; })),
    })).sort((a, b) => b.units - a.units);
  }
  /**
   * Per session: how many of its units (matching `keep`, e.g. in one region) pass each test at α,
   * the fraction with a 95% Wilson interval, and which regions they're in. Sessions with no
   * matching units are left out.
   */
  sessionRows(o: { alpha: number; keep?: (i: number) => boolean }): SessionRow[] {
    const C = this.cols, M = this.meta, cs = M.contrasts, centre = this.centres();
    const by = new Map<number, { units: number; regions: Set<string>; t: Record<string, { n: number; sig: number; up: number }> }>();
    for (let i = 0; i < this.nUnits; i++) {
      if (o.keep && !o.keep(i)) continue;
      const si = C.session[i];
      let r = by.get(si); if (!r) by.set(si, (r = { units: 0, regions: new Set(), t: Object.fromEntries(cs.map((c) => [c.id, { n: 0, sig: 0, up: 0 }])) }));
      r.units++; r.regions.add(M.strings.beryl[C.beryl[i]]);
      for (const c of cs) {
        const p = C[`p_${c.id}`][i]; if (!(p === p)) continue;
        const t = r.t[c.id]; t.n++; if (p < o.alpha) { t.sig++; if (C[`auc_${c.id}`][i] > (centre[c.id] ?? -Infinity)) t.up++; }
      }
    }
    return [...by].map(([index, r]) => ({
      index, session: M.sessions[index], units: r.units, regions: [...r.regions],
      tests: Object.fromEntries(cs.map((c) => { const t = r.t[c.id], [lo, hi] = binomialCi(t.sig, t.n); return [c.id, { n: t.n, sig: t.sig, frac: t.n ? t.sig / t.n : 0, lo, hi, up: t.sig ? t.up / t.sig : 0 }]; })),
    })).sort((a, b) => a.index - b.index);
  }
}
