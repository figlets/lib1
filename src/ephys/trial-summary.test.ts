import { describe, expect, it } from "vitest";
import { latestGeneration } from "../derived-cache/index";
import { computeTrialPsth, TrialPsth, type TrialDesign } from "./trials";
import { summarizeTrialPsth, buildStudyIndex, StudyIndex, parseSummary, summaryTrace, encodeColumns, decodeColumns } from "./trial-summary";
import type { Unit } from "./ephys";
import { spikeSet } from "./test-util";

const events = [5, 15, 25, 35];
// unit 0 fires after every event; unit 1 only after "even" events (trials 0, 2); unit 2 is silent
const sp: [number, number][] = [[5.05, 0], [15.05, 0], [25.05, 0], [35.05, 0], [5.05, 1], [5.06, 1], [25.05, 1], [25.06, 1], [44, 2]];
const design: TrialDesign = {
  id: "test", nTrials: 4, binS: 0.1,
  alignments: [{ id: "ev", label: "Event", times: events, window: [-0.4, 0.3] }],
  splits: [{ id: "parity", label: "Parity", align: "ev", groups: [{ id: "even", label: "even", color: "#fff", trials: [0, 2] }, { id: "odd", label: "odd", color: "#000", trials: [1, 3] }] }],
  windows: [{ id: "pre", label: "before", align: "ev", range: [-0.4, -0.1] }, { id: "resp", label: "response", align: "ev", range: [0, 0.1] }],
  baseline: "pre",
  contrasts: [
    { id: "parity", label: "Parity", window: "resp", a: { id: "even", label: "even", color: "", trials: [0, 2] }, b: { id: "odd", label: "odd", color: "", trials: [1, 3] } },
    { id: "evoked", label: "Evoked", kind: "baseline", window: "resp", baseline: "pre" },
    { id: "across", label: "Across", kind: "across", window: "resp", groups: [{ id: "even", label: "even", color: "", trials: [0, 2] }, { id: "odd", label: "odd", color: "", trials: [1, 3] }] },
    { id: "evenOnly", label: "Evoked, even", kind: "baseline", window: "resp", baseline: "pre", within: { id: "even", label: "even", color: "", trials: [0, 2] } },
  ],
};
class MemPsth extends TrialPsth {
  constructor(private files: Map<string, Uint8Array>) { super({} as any, async () => design); }
  protected async doLoad() { this.design = design; (this as any).source = { files: this.files }; return this.parse(); }
}
const unit = (index: number, beryl: string): Unit => ({ index, row: 100 + index, probe: "probe00", region: `${beryl}1`, beryl, ras: [index, 2, 3], depthFromTip: 0, relX: 0, firingRate: 1.5, amplitude: 0, ptt: 0, quality: 1, ksLabel: "good" });

async function summary(id: string) {
  const P = new MemPsth(await computeTrialPsth(spikeSet(sp, 3) as any, design));
  await P.load();
  return summarizeTrialPsth(P, [unit(0, "VISp"), unit(1, "VISp"), unit(2, "CA1")], { session: { id, nTrials: 4 } });
}

describe("session summaries and the study index", () => {
  it("summarises units, tests and region sums", async () => {
    const { summary: S, files } = await summary("s1");
    expect(S.units.row).toEqual([100, 101, 102]);
    expect(S.regions).toEqual([{ acr: "VISp", units: 2 }, { acr: "CA1", units: 1 }]);
    expect(S.conditions.map((c) => c.key)).toEqual(["parity/even", "parity/odd"]);
    expect(S.units.auc.parity[1]).toBe(1);   // unit 1 fires only in even trials
    const { sums } = parseSummary(files);
    expect(sums.length).toBe(2 * 2 * 2 * 7);   // regions × conditions × (sum, sumsq) × bins
    // VISp, even trials, response bin (4): unit 0 → 10 Hz, unit 1 → 20 Hz; baselines are 0, so z = rate / 1
    const t = summaryTrace(S, sums, ["VISp"], "parity/even")!;
    expect(t.n).toBe(2); expect(t.mean[4]).toBeCloseTo(15); expect(t.sem[4]).toBeCloseTo(5);
  });
  it("runs every kind of test", async () => {
    const P = new MemPsth(await computeTrialPsth(spikeSet(sp, 3) as any, design)); await P.load();
    const ev = P.selectivity("evoked")!, ac = P.selectivity("across")!, eo = P.selectivity("evenOnly")!;
    expect(ev.auc[0]).toBe(1);        // unit 0: a spike after every event, none before
    expect(ev.auc[2]).toBe(0.5);      // unit 2: silent
    expect(ac.auc[1]).toBeGreaterThan(ac.auc[0]);   // unit 1 tells even from odd; unit 0 doesn't
    expect(ac.auc[0]).toBe(0);
    expect(eo.auc[1]).toBe(1);        // within the even trials, unit 1 always responds
    const { summary: S } = summarizeTrialPsth(P, [unit(0, "VISp"), unit(1, "VISp"), unit(2, "CA1")], { session: { id: "s", nTrials: 4 } });
    expect(S.contrasts.map((c) => c.kind)).toEqual(["groups", "baseline", "across", "baseline"]);
    expect(S.contrasts[2].effect!.center).toBeNull();
    expect(S.contrasts[1].text).toMatch(/resp vs pre/);
  });
  it("pools sessions, incrementally or all at once", async () => {
    const a = await summary("s1"), b = await summary("s2"), c = await summary("s3");
    const add = (x: typeof a, p: string) => ({ prefix: p, ...parseSummary(x.files) });
    const all = buildStudyIndex({ add: [add(a, "pa"), add(b, "pb"), add(c, "pc")], generation: 1 });
    const I1 = StudyIndex.fromFiles(buildStudyIndex({ add: [add(a, "pa")], generation: 1 }).files);
    const inc = buildStudyIndex({ base: I1, add: [add(a, "pa"), add(b, "pb"), add(c, "pc")], generation: 2 });   // s1 again is ignored
    for (const built of [all, inc]) {
      const I = StudyIndex.fromFiles(built.files);
      expect(I.nUnits).toBe(9); expect(I.meta.sessions.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
      expect(I.meta.regions.map((r) => [r.acr, r.units, r.sessions])).toEqual([["VISp", 6, 3], ["CA1", 3, 3]]);
      const t = I.trace(["VISp"], "parity/even")!;
      expect(t.n).toBe(6); expect(t.mean[4]).toBeCloseTo(15);
      expect(I.unit(4)).toMatchObject({ row: 101, beryl: "VISp", region: "VISp1", session: { id: "s2" } });
      expect(I.meta.conditions[0].n).toBe(6);   // 2 even trials × 3 sessions
    }
    expect(inc.meta.generation).toBe(2);
  });
  it("tests regions against chance", async () => {
    const a = await summary("s1");
    const I = StudyIndex.fromFiles(buildStudyIndex({ add: [{ prefix: "p", ...parseSummary(a.files) }], generation: 1 }).files);
    const rows = I.regionRows({ alpha: 0.5 });
    expect(rows[0]).toMatchObject({ region: "VISp", units: 2, sessions: 1 });
    expect(rows[0].tests.parity.n).toBe(2);
    const coarse = I.regionRows({ alpha: 0.5, group: (b) => (b === "VISp" ? "Isocortex" : "HPF") });
    expect(coarse.map((r) => r.region)).toEqual(["Isocortex", "HPF"]);
    expect(coarse[0].members).toEqual(["VISp"]);
  });
  it("gives per-session results", async () => {
    const a = await summary("s1"), b = await summary("s2");
    const I = StudyIndex.fromFiles(buildStudyIndex({ add: [{ prefix: "pa", ...parseSummary(a.files) }, { prefix: "pb", ...parseSummary(b.files) }], generation: 1 }).files);
    const rows = I.sessionRows({ alpha: 0.5 });
    expect(rows.map((r) => [r.session.id, r.units])).toEqual([["s1", 3], ["s2", 3]]);
    expect(rows[0].regions.sort()).toEqual(["CA1", "VISp"]);
    const t = rows[0].tests.parity;
    expect(t.n).toBe(3); expect(t.lo).toBeLessThanOrEqual(t.frac); expect(t.hi).toBeGreaterThanOrEqual(t.frac);
    const visp = I.sessionRows({ alpha: 0.5, keep: (i) => I.unit(i).beryl === "VISp" });
    expect(visp.map((r) => r.units)).toEqual([2, 2]);
    expect(I.sessionRows({ alpha: 0.5, keep: () => false })).toEqual([]);
  });
  it("lays out columns", () => {
    const { bytes, columns } = encodeColumns(3, [["a", "u16", [1, 2, 3]], ["b", "f32", [0.5, NaN, 2]], ["c", "u32", [7, 8, 9]]]);
    const d = decodeColumns(bytes.buffer as ArrayBuffer, 3, columns);
    expect(Array.from(d.a)).toEqual([1, 2, 3]); expect(d.b[1]).toBeNaN(); expect(Array.from(d.c)).toEqual([7, 8, 9]);
    expect(columns.map((c) => c.offset % 4)).toEqual([0, 0, 0]);
  });
  it("finds the latest generation, also after the oldest expired", async () => {
    for (const [a, n] of [[1, 0], [1, 1], [1, 2], [1, 3], [1, 7], [1, 8], [1, 9], [1, 100], [6, 9], [20, 31], [90, 140]]) {
      let calls = 0;
      const g = await latestGeneration((k) => `p${k}`, async (p) => { calls++; const k = Number(p.slice(1)); return k >= a && k <= n; });
      expect(g).toBe(n); expect(calls).toBeLessThan(60);
    }
  });
});
