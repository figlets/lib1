import { describe, expect, it } from "vitest";
import { correlogram, psth, alignedRows, histogram, isiViolationFraction, alignedCounts, trialMean, smooth, mannWhitney, normalSf } from "./stats";

describe("plot statistics", () => {
  it("psth: rate around events", () => {
    // one spike 10 ms after each of 4 events → 1 spike per event in that 20 ms bin = 50 Hz
    const ev = [1, 2, 3, 4], sp = ev.map((e) => e + 0.01);
    const { rate, binS } = psth(sp, ev, 0.5, 50);
    expect(binS).toBeCloseTo(0.02);
    expect(rate[25]).toBeCloseTo(50);
    expect(rate.reduce((a, b) => a + b, 0)).toBeCloseTo(50);
  });
  it("aligned rows and histogram", () => {
    expect(Array.from(alignedRows([0.9, 1.05, 2.2], [1], 0.2)[0]).map((x) => +x.toFixed(2))).toEqual([-0.1, 0.05]);
    expect(Array.from(histogram([0, 0.5, 1, 2], 2, 0, 1))).toEqual([1, 2]);
  });
  it("correlogram and ISI violations", () => {
    const t = [0, 0.01, 0.02];
    const cg = correlogram(t, null, 0.01, 0.02);   // bins −20..+20 ms
    expect(Array.from(cg)).toEqual([1, 2, 0, 2, 1]);
    expect(isiViolationFraction([0, 0.001, 0.1])).toBeCloseTo(0.5);
  });
  it("aligned counts and trial means", () => {
    // trials at 1, 2, NaN; spikes 5 ms after trial 0's event and 15 ms after trial 1's (10 ms bins over [−20, 20) ms)
    const { counts, nBins } = alignedCounts([1.005, 2.015, 5], [1, 2, NaN], -0.02, 0.02, 0.01);
    expect(nBins).toBe(4);
    expect(Array.from(counts)).toEqual([0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
    const m = trialMean(counts, nBins, 0.01, [0, 1, 2], [1, 2, NaN]);
    expect(m.n).toBe(2);
    expect(Array.from(m.mean)).toEqual([0, 0, 50, 50]);
    expect(m.sem[2]).toBeCloseTo(50);
  });
  it("smoothing keeps the mean of a flat signal and spreads a spike", () => {
    expect(Array.from(smooth([2, 2, 2, 2], 1)).every((x) => Math.abs(x - 2) < 1e-12)).toBe(true);
    const s = smooth([0, 0, 1, 0, 0], 1); expect(s[2]).toBeLessThan(1); expect(s[1]).toBeGreaterThan(0);
  });
  it("Mann–Whitney: ROC area and p", () => {
    expect(normalSf(0)).toBeCloseTo(0.5); expect(normalSf(1.96)).toBeCloseTo(0.025, 3);
    const sep = mannWhitney([5, 6, 7, 8, 9, 10, 11, 12], [1, 2, 3, 4, 0, -1, -2, -3]);
    expect(sep.auc).toBe(1); expect(sep.p).toBeLessThan(0.01);
    const same = mannWhitney([1, 2, 3, 4], [1, 2, 3, 4]);
    expect(same.auc).toBeCloseTo(0.5); expect(same.p).toBeGreaterThan(0.5);
    expect(mannWhitney([1, NaN], []).p).toBeNaN();
  });
});

describe("binomialSf", () => {
  it("matches exact tails", async () => {
    const { binomialSf } = await import("./stats");
    expect(binomialSf(0, 10, 0.3)).toBe(1);
    expect(binomialSf(11, 10, 0.3)).toBe(0);
    expect(binomialSf(10, 10, 0.5)).toBeCloseTo(1 / 1024, 10);
    expect(binomialSf(9, 10, 0.5)).toBeCloseTo(11 / 1024, 10);
    // P(X ≥ 3 | n = 100, p = 0.01) = 1 − P(0) − P(1) − P(2)
    const q = 0.99, ref = 1 - q ** 100 - 100 * 0.01 * q ** 99 - 4950 * 1e-4 * q ** 98;
    expect(binomialSf(3, 100, 0.01)).toBeCloseTo(ref, 10);
    expect(binomialSf(500, 5000, 0.01)).toBeLessThan(1e-100);
  });
});

describe("binomialCi", () => {
  it("gives Wilson intervals", async () => {
    const { binomialCi } = await import("./stats");
    expect(binomialCi(0, 0)).toEqual([0, 1]);
    const [lo, hi] = binomialCi(5, 10);
    expect(lo).toBeCloseTo(0.2366, 3); expect(hi).toBeCloseTo(0.7634, 3);
    const [l0, h0] = binomialCi(0, 20);
    expect(l0).toBe(0); expect(h0).toBeCloseTo(0.161, 2);
  });
});

describe("signedRank, kruskalWallis, chiSquareSf", () => {
  it("match reference values", async () => {
    const { signedRank, kruskalWallis, chiSquareSf } = await import("./stats");
    expect(chiSquareSf(3.841, 1)).toBeCloseTo(0.05, 3);
    expect(chiSquareSf(9.488, 4)).toBeCloseTo(0.05, 3);
    expect(chiSquareSf(0, 3)).toBe(1);
    // every "after" above its "before": auc 1, small p; no change: p 1
    const before = Array.from({ length: 30 }, (_, i) => i % 5), after = before.map((x, i) => x + 1 + (i % 3));
    const s = signedRank(after, before);
    expect(s.auc).toBe(1); expect(s.p).toBeLessThan(1e-5);
    expect(signedRank(before, before).p).toBe(1);
    expect(signedRank(before, after).auc).toBe(0);
    // three separated groups vs identical groups
    const k = kruskalWallis([[1, 2, 3, 4], [11, 12, 13, 14], [21, 22, 23, 24]]);
    expect(k.h).toBeCloseTo(9.846, 2); expect(k.p).toBeCloseTo(0.0073, 3); expect(k.eps2).toBeCloseTo(9.846 / 11, 3);
    expect(kruskalWallis([[1, 2, 3], [1, 2, 3]]).p).toBeCloseTo(1, 5);
    expect(kruskalWallis([[1, 2, 3]]).p).toBe(1);
  });
});
