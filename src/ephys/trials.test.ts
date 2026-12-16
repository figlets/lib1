import { describe, expect, it } from "vitest";
import { spikeSet } from "./test-util";
import { computeTrialPsth, designKey, trialAt, trialSpan, trialLabels, type TrialDesign } from "./trials";

describe("trial PSTHs", () => {
  // 4 trials with events at 5, 15, 25, NaN; unit 0 fires 50 ms after every event, unit 1 only in trials 0 and 2,
  // plus a background spike of unit 1 far from any event
  const events = [5, 15, 25, NaN];
  const sp: [number, number][] = [[5.05, 0], [15.05, 0], [25.05, 0], [5.15, 1], [25.15, 1], [40, 1]];
  const design: TrialDesign = {
    id: "test", nTrials: 4, binS: 0.1,
    alignments: [{ id: "ev", label: "Event", times: events, window: [-0.2, 0.3] }],
    splits: [{ id: "parity", label: "Parity", align: "ev", groups: [{ id: "even", label: "even", color: "#fff", trials: [0, 2] }, { id: "odd", label: "odd", color: "#000", trials: [1, 3] }] }],
    windows: [{ id: "resp", label: "response", align: "ev", range: [0, 0.2] }],
  };
  it("bins spikes per condition and counts per trial", async () => {
    const files = await computeTrialPsth(spikeSet(sp, 2) as any, design);
    const m = JSON.parse(new TextDecoder().decode(files.get("manifest.json")!));
    expect(m.alignments[0].nBins).toBe(5);
    expect(m.conditions.map((c: any) => c.n)).toEqual([2, 1]);   // trial 3 has no event
    const b = files.get("rates.bin")!, rates = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
    // even trials: unit 0 has one spike per trial in bin 2 ([0, 0.1)) → 10 Hz; unit 1 one per trial in bin 3 → 10 Hz
    expect(Array.from(rates.subarray(0, 5)).map((x) => +x.toFixed(3))).toEqual([0, 0, 10, 0, 0]);
    expect(Array.from(rates.subarray(5, 10)).map((x) => +x.toFixed(3))).toEqual([0, 0, 0, 10, 0]);
    // odd trials (only trial 1 has the event): unit 0 → 10 Hz in bin 2, unit 1 silent
    expect(Array.from(rates.subarray(10, 15)).map((x) => +x.toFixed(3))).toEqual([0, 0, 10, 0, 0]);
    expect(Array.from(rates.subarray(15, 20))).toEqual([0, 0, 0, 0, 0]);
    const c = files.get("counts.bin")!, counts = new Uint16Array(c.buffer, c.byteOffset, c.byteLength / 2);
    expect(Array.from(counts)).toEqual([1, 1, 1, 0, 1, 0, 1, 0]);   // [unit][trial]
  });
  it("keys the cache by what the results depend on", () => {
    const k = designKey(design);
    expect(k).toMatch(/^[0-9a-f]{16}$/);
    expect(designKey({ ...design, binS: 0.05 })).not.toBe(k);
    expect(designKey({ ...design, splits: [] })).not.toBe(k);
    expect(designKey({ ...design, contrasts: [] })).toBe(k);   // tests on the counts don't change the files
  });
  it("finds the trial at a time, its span and its conditions", () => {
    const d: TrialDesign = { ...design, bounds: { start: [4, 14, 24, 34], stop: [6, 16, 26, 36] } };
    expect(trialAt(d, 3)).toBe(-1); expect(trialAt(d, 15)).toBe(1); expect(trialAt(d, 50)).toBe(3);
    expect(trialAt(design, 15)).toBe(1);   // no bounds: by the first event (0.5 s early)
    expect(trialSpan(d, 0)).toEqual([4, 6]);
    expect(trialSpan(design, 0).map((x) => +x.toFixed(2))).toEqual([4.5, 6]);
    expect(trialLabels(d, 2)).toEqual(["even"]);
  });
});
