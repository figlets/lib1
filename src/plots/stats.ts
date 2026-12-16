// Spike-train correlograms. Times in seconds, sorted ascending.

/**
 * Counts of (b − a) time differences in bins of `binS` over [−winS, +winS] (2·n+1 bins, centre bin
 * straddles zero). With `b` omitted it's the autocorrelogram (each spike's pairing with itself is
 * excluded). O(N · spikes per window).
 */
export function correlogram(a: ArrayLike<number>, b: ArrayLike<number> | null, binS: number, winS: number): Float64Array {
  const auto = !b, B = b ?? a, nb = Math.round(winS / binS), out = new Float64Array(2 * nb + 1);
  let j0 = 0;
  for (let i = 0; i < a.length; i++) {
    const t = a[i];
    while (j0 < B.length && B[j0] < t - winS) j0++;
    for (let j = j0; j < B.length; j++) {
      const d = B[j] - t;
      if (d > winS) break;
      if (auto && j === i) continue;
      const k = Math.round(d / binS) + nb;
      if (k >= 0 && k < out.length) out[k]++;
    }
  }
  return out;
}

/** Fraction of inter-spike intervals shorter than `refractoryS` (a simple contamination estimate). */
export function isiViolationFraction(t: ArrayLike<number>, refractoryS = 0.0015): number {
  if (t.length < 2) return 0;
  let n = 0; for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] < refractoryS) n++;
  return n / (t.length - 1);
}

/** Index of the first element >= x in a sorted array. */
const lb = (a: ArrayLike<number>, x: number) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; };

/**
 * Peri-event time histogram: the mean rate (Hz) of `spikes` around each of `events`, in `nBins` bins
 * over [−window, +window] s. Both arrays sorted ascending.
 */
export function psth(spikes: ArrayLike<number>, events: ArrayLike<number>, window: number, nBins = 50): { rate: Float64Array; binS: number } {
  const counts = new Float64Array(nBins), binS = (2 * window) / nBins;
  for (let k = 0; k < events.length; k++) {
    const e = events[k];
    for (let i = lb(spikes, e - window); i < spikes.length && spikes[i] < e + window; i++) counts[Math.min(nBins - 1, Math.floor((spikes[i] - e + window) / binS))]++;
  }
  const rate = counts.map((c) => (events.length ? c / events.length / binS : 0));
  return { rate, binS };
}

/** Spike times relative to each event, for a raster: rows[k] = spikes in [e−window, e+window] minus e. */
export function alignedRows(spikes: ArrayLike<number>, events: ArrayLike<number>, window: number): Float64Array[] {
  return Array.from(events, (e) => { const out: number[] = []; for (let i = lb(spikes, e - window); i < spikes.length && spikes[i] < e + window; i++) out.push(spikes[i] - e); return Float64Array.from(out); });
}

/** Counts in equal bins over [lo, hi] (values outside are dropped). */
export function histogram(values: ArrayLike<number>, nBins: number, lo: number, hi: number): Float64Array {
  const out = new Float64Array(nBins), w = (hi - lo) / nBins || 1;
  for (let i = 0; i < values.length; i++) { const v = values[i]; if (v >= lo && v <= hi) out[Math.min(nBins - 1, Math.floor((v - lo) / w))]++; }
  return out;
}

/** Robust (p, 1−p) quantile range of a sample, ignoring NaN. */
export function quantileRange(values: ArrayLike<number>, p = 0.01): [number, number] {
  const s = Array.from(values).filter((x) => x === x).sort((a, b) => a - b);
  return s.length ? [s[Math.floor(s.length * p)], s[Math.min(s.length - 1, Math.floor(s.length * (1 - p)))]] : [0, 1];
}

// ------------------------------------------------------------------ trial-aligned analysis

/**
 * Spike counts around each trial's event: `counts[trial × nBins + bin]` over [pre, post) s from the
 * event (pre negative), in bins of `binS`. `events` is one time per trial (NaN = no event: a row of
 * zeros, and the trial should be left out of averages); it need not be sorted. `spikes` sorted.
 */
export function alignedCounts(spikes: ArrayLike<number>, events: ArrayLike<number>, pre: number, post: number, binS: number): { counts: Float32Array; nBins: number } {
  const nBins = Math.round((post - pre) / binS), counts = new Float32Array(events.length * nBins);
  for (let k = 0; k < events.length; k++) {
    const e = events[k]; if (e !== e) continue;
    for (let i = lb(spikes, e + pre); i < spikes.length && spikes[i] < e + post; i++) {
      const b = Math.floor((spikes[i] - e - pre) / binS);
      if (b >= 0 && b < nBins) counts[k * nBins + b]++;
    }
  }
  return { counts, nBins };
}

/**
 * Mean rate (Hz) and its standard error across the given trials, per bin, from alignedCounts output.
 * Trials whose event is NaN (pass `events`) are skipped. `n` is the number of trials used.
 */
export function trialMean(counts: ArrayLike<number>, nBins: number, binS: number, trials: ArrayLike<number>, events?: ArrayLike<number>): { mean: Float64Array; sem: Float64Array; n: number } {
  const s = new Float64Array(nBins), s2 = new Float64Array(nBins); let n = 0;
  for (let j = 0; j < trials.length; j++) {
    const k = trials[j]; if (events && events[k] !== events[k]) continue;
    n++; for (let b = 0; b < nBins; b++) { const r = counts[k * nBins + b] / binS; s[b] += r; s2[b] += r * r; }
  }
  const mean = new Float64Array(nBins), sem = new Float64Array(nBins);
  for (let b = 0; b < nBins; b++) {
    if (!n) { mean[b] = NaN; sem[b] = NaN; continue; }
    mean[b] = s[b] / n; sem[b] = n > 1 ? Math.sqrt(Math.max(0, (s2[b] - n * mean[b] ** 2) / (n - 1)) / n) : 0;
  }
  return { mean, sem, n };
}

/** Gaussian smoothing with σ in bins (edges renormalised; NaN stays NaN). σ ≤ 0 returns a copy. */
export function smooth(v: ArrayLike<number>, sigmaBins: number): Float64Array {
  const n = v.length, out = new Float64Array(n);
  if (!(sigmaBins > 0)) { for (let i = 0; i < n; i++) out[i] = v[i]; return out; }
  const r = Math.ceil(3 * sigmaBins), k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-0.5 * ((i - r) / sigmaBins) ** 2));
  for (let i = 0; i < n; i++) {
    if (v[i] !== v[i]) { out[i] = NaN; continue; }
    let s = 0, w = 0;
    for (let j = -r; j <= r; j++) { const x = v[i + j]; if (i + j < 0 || i + j >= n || x !== x) continue; s += k[j + r] * x; w += k[j + r]; }
    out[i] = s / w;
  }
  return out;
}

/** Standard normal upper-tail probability (Abramowitz–Stegun 7.1.26, |error| < 1.5e-7). */
export function normalSf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
  const erfc = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
  return z >= 0 ? erfc / 2 : 1 - erfc / 2;
}

/**
 * Mann–Whitney U test of two samples: `auc` = P(a > b) + ½·P(a = b) (the ROC area: 0.5 = no
 * difference, 1 = every a above every b) and a two-sided p from the normal approximation with the
 * tie correction. NaN values are ignored; p is NaN when either sample is empty.
 */
export function mannWhitney(a: ArrayLike<number>, b: ArrayLike<number>): { auc: number; p: number; nA: number; nB: number } {
  const v: { x: number; g: 0 | 1 }[] = [];
  for (let i = 0; i < a.length; i++) if (a[i] === a[i]) v.push({ x: a[i], g: 0 });
  for (let i = 0; i < b.length; i++) if (b[i] === b[i]) v.push({ x: b[i], g: 1 });
  const nA = v.filter((e) => e.g === 0).length, nB = v.length - nA;
  if (!nA || !nB) return { auc: NaN, p: NaN, nA, nB };
  v.sort((p, q) => p.x - q.x);
  let rA = 0, tie = 0;
  for (let i = 0; i < v.length;) {
    let j = i; while (j < v.length && v[j].x === v[i].x) j++;
    const rank = (i + j + 1) / 2, t = j - i; tie += t ** 3 - t;
    for (let k = i; k < j; k++) if (v[k].g === 0) rA += rank;
    i = j;
  }
  const U = rA - (nA * (nA + 1)) / 2, N = nA + nB, mu = (nA * nB) / 2;
  const sd = Math.sqrt(((nA * nB) / 12) * (N + 1 - tie / (N * (N - 1))));
  const z = sd > 0 ? (Math.abs(U - mu) - 0.5) / sd : 0;
  return { auc: U / (nA * nB), p: sd > 0 ? Math.min(1, 2 * normalSf(Math.max(0, z))) : 1, nA, nB };
}

/** ln Γ(x) (Lanczos), for x > 0 */
function lnGamma(x: number): number {
  const g = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  x -= 1; let a = 0.99999999999980993; const t = x + 7.5;
  for (let i = 0; i < 8; i++) a += g[i] / (x + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/**
 * One-sided binomial test: P(X ≥ k) for X ~ Binomial(n, p), summed exactly in log space. E.g. is
 * the fraction of a region's units that pass a test at α more than the α expected by chance?
 */
export function binomialSf(k: number, n: number, p: number): number {
  if (k <= 0) return 1; if (k > n) return 0; if (p <= 0) return 0; if (p >= 1) return 1;
  const lp = Math.log(p), lq = Math.log1p(-p), lnN = lnGamma(n + 1);
  let s = 0;
  for (let i = k; i <= n; i++) {
    const t = Math.exp(lnN - lnGamma(i + 1) - lnGamma(n - i + 1) + i * lp + (n - i) * lq);
    s += t; if (t < s * 1e-12 && i > n * p) break;
  }
  return Math.min(1, s);
}

/** Wilson score interval for a proportion k/n (default 95%): [lo, hi], or [0, 1] when n = 0. */
export function binomialCi(k: number, n: number, z = 1.96): [number, number] {
  if (n <= 0) return [0, 1];
  const p = k / n, z2 = z * z, d = 1 + z2 / n, c = (p + z2 / (2 * n)) / d, h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

/** Regularized upper incomplete gamma Q(a, x) (series below a + 1, continued fraction above). */
function gammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  const gln = lnGamma(a);
  if (x < a + 1) {
    let sum = 1 / a, del = sum, ap = a;
    for (let n = 0; n < 500; n++) { ap++; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-14) break; }
    return Math.max(0, 1 - sum * Math.exp(-x + a * Math.log(x) - gln));
  }
  let b = x + 1 - a, c = 1 / 1e-300, d = 1 / b, h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a); b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d; const del = d * c; h *= del; if (Math.abs(del - 1) < 1e-14) break;
  }
  return Math.min(1, Math.exp(-x + a * Math.log(x) - gln) * h);
}
/** P(X ≥ x) for a chi-square distribution with `df` degrees of freedom. */
export const chiSquareSf = (x: number, df: number) => gammaQ(df / 2, x / 2);

/** ranks (1-based, ties averaged) of `v`; returns the ranks and Σ(t³ − t) over tie groups */
function ranks(v: ArrayLike<number>): { r: Float64Array; ties: number } {
  const n = v.length, idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => v[a] - v[b]), r = new Float64Array(n);
  let ties = 0;
  for (let i = 0; i < n;) { let j = i; while (j + 1 < n && v[idx[j + 1]] === v[idx[i]]) j++; const avg = (i + j) / 2 + 1; for (let k = i; k <= j; k++) r[idx[k]] = avg; const t = j - i + 1; ties += t * t * t - t; i = j + 1; }
  return { r, ties };
}

/**
 * Wilcoxon signed-rank test of paired samples (e.g. each trial's rate after a tone vs before it):
 * `auc` = P(a > b) + ½·P(a = b) over the pairs (0.5 = no change, 1 = always higher), and a two-sided
 * p from the normal approximation with tie correction (zero differences dropped).
 */
export function signedRank(a: ArrayLike<number>, b: ArrayLike<number>): { auc: number; p: number; n: number } {
  const n = Math.min(a.length, b.length), d: number[] = [];
  let up = 0, eq = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - b[i]; if (x > 0) up++; else if (x === 0) eq++; if (x !== 0 && x === x) d.push(x); }
  const auc = n ? (up + eq / 2) / n : 0.5, m = d.length;
  if (m < 1) return { auc, p: 1, n };
  const { r, ties } = ranks(d.map(Math.abs));
  let wPlus = 0; for (let i = 0; i < m; i++) if (d[i] > 0) wPlus += r[i];
  const mean = (m * (m + 1)) / 4, sd = Math.sqrt((m * (m + 1) * (2 * m + 1)) / 24 - ties / 48);
  if (!(sd > 0)) return { auc, p: 1, n };
  const z = (Math.abs(wPlus - mean) - 0.5) / sd;
  return { auc, p: Math.min(1, 2 * normalSf(Math.max(0, z))), n };
}

/**
 * Kruskal–Wallis test across groups (e.g. responses to each tone frequency): H (tie-corrected), its
 * p from the chi-square distribution with k − 1 degrees of freedom, and the effect size
 * ε² = H / (n − 1) (0: no difference between the groups, 1: the groups are fully separated).
 */
export function kruskalWallis(groups: ArrayLike<number>[]): { h: number; p: number; eps2: number; n: number } {
  const gs = groups.filter((g) => g.length > 0), all: number[] = [];
  for (const g of gs) for (let i = 0; i < g.length; i++) all.push(g[i]);
  const n = all.length, k = gs.length;
  if (k < 2 || n < 3) return { h: 0, p: 1, eps2: 0, n };
  const { r, ties } = ranks(all);
  let off = 0, s = 0;
  for (const g of gs) { let rs = 0; for (let i = 0; i < g.length; i++) rs += r[off + i]; s += (rs * rs) / g.length; off += g.length; }
  let h = (12 / (n * (n + 1))) * s - 3 * (n + 1);
  const corr = 1 - ties / (n * n * n - n); if (corr > 0) h /= corr;
  h = Math.max(0, h);
  return { h, p: chiSquareSf(h, k - 1), eps2: Math.min(1, h / (n - 1)), n };
}
