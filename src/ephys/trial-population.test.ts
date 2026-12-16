import { describe, expect, it } from "vitest";
import { populationMeasures, type TrialPopulation } from "./trial-population";

describe("population measures", () => {
  // 600 trials: class = k % 3; condition A = first half, B = second half. In A each unit fires more
  // for "its" class; in B the counts don't depend on the class.
  const n = 600, nU = 6, cls = (k: number) => k % 3;
  let s = 7; const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const pois = (lam: number) => { let L = Math.exp(-lam), k = 0, p = 1; do { k++; p *= rand(); } while (p > L); return k - 1; };
  const X = Array.from({ length: nU }, (_, u) => Float64Array.from({ length: n }, (_, k) => pois(k < n / 2 ? (cls(k) === u % 3 ? 6 : 2) : 3)));
  const g = (id: string, trials: number[]) => ({ id, label: id, color: "#fff", trials });
  const all = Array.from({ length: n }, (_, k) => k);
  const pop: TrialPopulation = {
    id: "p", label: "P", window: "w",
    classes: [0, 1, 2].map((c) => g(`c${c}`, all.filter((k) => cls(k) === c))),
    conditions: [g("A", all.slice(0, n / 2)), g("B", all.slice(n / 2))],
  };
  it("decodes the classes where the units carry them, and not where they don't", () => {
    const r = populationMeasures(pop, nU, (u) => X[u], () => true, { seed: 3 });
    expect(r.chance).toBeCloseTo(1 / 3);
    expect(r.perClass).toBe(100);
    expect(r.accuracy[0]).toBeGreaterThan(0.8);
    expect(Math.abs(r.accuracy[1] - 1 / 3)).toBeLessThan(0.1);
    // Poisson counts: Fano ≈ 1
    expect(r.fano[0]).toBeGreaterThan(0.8); expect(r.fano[0]).toBeLessThan(1.25);
    expect(r.fano[1]).toBeGreaterThan(0.8); expect(r.fano[1]).toBeLessThan(1.25);
    // the same seed gives the same result
    expect(populationMeasures(pop, nU, (u) => X[u], () => true, { seed: 3 }).accuracy).toEqual(r.accuracy);
  });
  it("describes each condition by a covariate", () => {
    const r = populationMeasures({ ...pop, covariate: { label: "pupil", unit: "%", values: Float64Array.from(all, (k) => k) } }, nU, (u) => X[u], () => true);
    expect(r.covariate!.median).toEqual([150, 450]);
    expect(r.covariate!.lo[0]).toBe(30); expect(r.covariate!.hi[1]).toBe(570);
  });
  it("needs enough trials", () => {
    const small = { ...pop, conditions: [g("A", all.slice(0, 20))] };
    expect(populationMeasures(small, nU, (u) => X[u], () => true).accuracy[0]).toBeNaN();
  });
});
