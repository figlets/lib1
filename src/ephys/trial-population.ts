// Population measures per condition, from the trial PSTH set's per-trial window counts: how well the
// stimulus can be read out from all the units together (cross-validated decoding accuracy), and how
// variable the units' responses are from trial to trial (Fano factor), each within each condition
// (e.g. low, middle and high arousal). Every condition gets the same number of trials per stimulus
// class, so the accuracies compare fairly.
import type { TrialGroup } from "./trials";

/** Decode `classes` (e.g. the tone frequencies) from every unit's count in `window`, within each of `conditions`. */
export type TrialPopulation = {
  id: string; label: string; window: string; classes: TrialGroup[]; conditions: TrialGroup[]; description?: string;
  /** a per-trial value to describe each condition by (e.g. pupil size): its median and 10th–90th percentiles per condition */
  covariate?: { label: string; unit?: string; values: ArrayLike<number> };
};

export type PopulationResult = {
  id: string; label: string; window: string; description?: string;
  /** chance accuracy (1 / classes) */
  chance: number;
  classes: string[];
  conditions: { id: string; label: string; color: string }[];
  /** per condition: mean cross-validated accuracy over the repeats, and its SD over them */
  accuracy: number[]; accuracySd: number[];
  /** per condition: mean Fano factor (variance / mean of the count) over units × classes with a mean ≥ 0.1 spikes */
  fano: number[];
  /** trials per class per condition used (the same for every condition), and units used */
  perClass: number; nUnits: number;
  /** the covariate per condition, over the condition's trials: median and 10th / 90th percentiles */
  covariate?: { label: string; unit?: string; median: number[]; lo: number[]; hi: number[] };
};

/** a small seeded random generator (mulberry32) */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const hashSeed = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };

/**
 * Decoding accuracy and Fano factor per condition. `counts(u)` gives unit u's count in the window for
 * every trial; `valid(k)` whether trial k has the event. Decoder: nearest class centroid on z-scored
 * counts (scaled on the training trials), stratified `folds`-fold cross-validation, `repeats` random
 * draws of the equalised trials. Simple and linear, not the paper's exact decoder: compare conditions
 * with it, not absolute numbers with other studies.
 */
export function populationMeasures(
  pop: TrialPopulation, nUnits: number, counts: (u: number) => ArrayLike<number>, valid: (k: number) => boolean,
  o: { folds?: number; repeats?: number; seed?: number; minPerClass?: number } = {},
): PopulationResult {
  const folds = o.folds ?? 5, repeats = o.repeats ?? 10, K = pop.classes.length, C = pop.conditions.length;
  const base: PopulationResult = {
    id: pop.id, label: pop.label, window: pop.window, description: pop.description, chance: K ? 1 / K : 0,
    classes: pop.classes.map((g) => g.label), conditions: pop.conditions.map((g) => ({ id: g.id, label: g.label, color: g.color })),
    accuracy: pop.conditions.map(() => NaN), accuracySd: pop.conditions.map(() => NaN), fano: pop.conditions.map(() => NaN), perClass: 0, nUnits,
  };
  if (pop.covariate) {
    const v = pop.covariate.values, q = (xs: number[], f: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(f * xs.length))] : NaN);
    const per = pop.conditions.map((g) => g.trials.filter((k) => valid(k)).map((k) => v[k]).filter((x) => x === x).sort((a, b) => a - b));
    base.covariate = { label: pop.covariate.label, unit: pop.covariate.unit, median: per.map((xs) => q(xs, 0.5)), lo: per.map((xs) => q(xs, 0.1)), hi: per.map((xs) => q(xs, 0.9)) };
  }
  if (K < 2 || !C || !nUnits) return base;
  // trials of each class within each condition
  const inCond = pop.conditions.map((g) => new Set(g.trials));
  const pools = pop.conditions.map((_, ci) => pop.classes.map((cl) => cl.trials.filter((k) => valid(k) && inCond[ci].has(k))));
  const m = Math.min(...pools.flatMap((p) => p.map((x) => x.length)));
  if (m < Math.max(folds, o.minPerClass ?? 10)) return base;
  base.perClass = m;
  const X = Array.from({ length: nUnits }, (_, u) => counts(u));
  const rand = rng(o.seed ?? 1);
  const pick = (arr: number[], n: number) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); };
  for (let ci = 0; ci < C; ci++) {
    const accs: number[] = [];
    let fanoSum = 0, fanoN = 0;
    for (let r = 0; r < repeats; r++) {
      const sel = pools[ci].map((p) => pick(p, m));   // [class][m] trial indices
      if (r === 0) for (let u = 0; u < nUnits; u++) for (const ks of sel) {
        let s = 0, s2 = 0; for (const k of ks) { const x = X[u][k]; s += x; s2 += x * x; }
        const mean = s / m; if (mean < 0.1) continue;
        fanoSum += (s2 - m * mean * mean) / (m - 1) / mean; fanoN++;
      }
      let correct = 0, total = 0;
      for (let f = 0; f < folds; f++) {
        const isTest = (i: number) => i % folds === f;
        // scale each unit on the training trials
        const mu = new Float64Array(nUnits), sd = new Float64Array(nUnits);
        let nTr = 0;
        for (const ks of sel) ks.forEach((k, i) => { if (isTest(i)) return; nTr++; for (let u = 0; u < nUnits; u++) { const x = X[u][k]; mu[u] += x; sd[u] += x * x; } });
        for (let u = 0; u < nUnits; u++) { mu[u] /= nTr; sd[u] = Math.sqrt(Math.max(0, sd[u] / nTr - mu[u] * mu[u])); }
        const w = Float64Array.from(sd, (s) => (s > 1e-9 ? 1 / s : 0));
        // class centroids on the training trials
        const cent = sel.map((ks) => { const c = new Float64Array(nUnits); let n = 0; ks.forEach((k, i) => { if (isTest(i)) return; n++; for (let u = 0; u < nUnits; u++) c[u] += (X[u][k] - mu[u]) * w[u]; }); for (let u = 0; u < nUnits; u++) c[u] /= Math.max(1, n); return c; });
        sel.forEach((ks, cl) => ks.forEach((k, i) => {
          if (!isTest(i)) return;
          let best = -1, bd = Infinity;
          for (let j = 0; j < K; j++) { let d = 0; const c = cent[j]; for (let u = 0; u < nUnits; u++) { const z = (X[u][k] - mu[u]) * w[u] - c[u]; d += z * z; } if (d < bd) { bd = d; best = j; } }
          total++; if (best === cl) correct++;
        }));
      }
      accs.push(correct / total);
    }
    const mean = accs.reduce((a, b) => a + b, 0) / accs.length;
    base.accuracy[ci] = mean;
    base.accuracySd[ci] = accs.length > 1 ? Math.sqrt(accs.reduce((a, b) => a + (b - mean) ** 2, 0) / (accs.length - 1)) : 0;
    base.fano[ci] = fanoN ? fanoSum / fanoN : NaN;
  }
  return base;
}
