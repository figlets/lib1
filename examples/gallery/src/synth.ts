// A synthetic 10-minute session for the gallery: trials, stimulus onsets, licks, a pupil trace, a
// streamed wheel signal, 8 channels of "LFP" with ripples, and 12 units with different response
// properties. Deterministic (seeded), generated on demand with small delays so loading shows.
// Real apps read the same Resource types from NWB files (see @figlets/lib1/nwb).
import { useEffect } from "react";
import { Events, Intervals, Series, ChunkedSeries, ChunkedChannels, useClock } from "@figlets/lib1/core";

export const DURATION = 600;
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
function rng(seed: number) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

/** Use the synthetic session's time range (call in a view). */
export function useSynthRange() {
  const clock = useClock();
  useEffect(() => {
    clock.setRange(0, DURATION);
    if (clock.t <= 0 || clock.t >= DURATION) clock.seek(12);
  }, [clock]);
}

// ------------------------------------------------------------------ trials and events
type TrialCols = { side: Int8Array; contrast: Float64Array; correct: Uint8Array; stimOn: Float64Array; feedback: Float64Array };
const trialTable = (() => {
  const r = rng(1), start: number[] = [], stop: number[] = [], side: number[] = [], contrast: number[] = [], correct: number[] = [], stimOn: number[] = [], feedback: number[] = [];
  for (let t = 10; t < DURATION - 8; ) {
    const s = r() < 0.5 ? -1 : 1, c = [0.125, 0.25, 0.5, 1, 1][Math.floor(r() * 5)];   // mostly visible, for a showcase
    const on = t + 0.6 + r() * 0.4, rt = 0.25 + r() * 0.6 + (1 - c) * 0.4;
    start.push(t); stimOn.push(on); feedback.push(on + rt); stop.push(on + rt + 1.5);
    side.push(s); contrast.push(c); correct.push(r() < 0.55 + 0.45 * c ? 1 : 0);
    t = on + rt + 2 + r() * 2.5;
  }
  return { start: Float64Array.from(start), stop: Float64Array.from(stop), cols: {
    side: Int8Array.from(side), contrast: Float64Array.from(contrast), correct: Uint8Array.from(correct), stimOn: Float64Array.from(stimOn), feedback: Float64Array.from(feedback),
  } as TrialCols };
})();
export const trials = new Intervals<TrialCols>("trials", "Trials", async () => { await delay(300); return trialTable; });
export const stimOn = new Events("stimOn", "Stimulus onsets", async () => { await delay(200); return trialTable.cols.stimOn; });
export const rewards = new Events("rewards", "Rewards", async () => {
  await delay(200); return trialTable.cols.feedback.filter((_, i) => trialTable.cols.correct[i] === 1);
});
export const licks = new Events("licks", "Licks", async () => {
  await delay(400);
  const r = rng(2), out: number[] = [];
  trialTable.cols.feedback.forEach((f, i) => { if (!trialTable.cols.correct[i]) return; let t = f + 0.08; for (let k = 0; k < 4 + r() * 6; k++) { out.push(t); t += 0.13 + r() * 0.05; } });
  for (let k = 0; k < 60; k++) out.push(r() * DURATION);
  return Float64Array.from(out).sort();
});
/** sleep-like blocks (for the track view) */
export const blocks = new Intervals<{ kind: string[] }>("blocks", "Blocks", async () => {
  await delay(150);
  return { start: Float64Array.from([0, 150, 300, 450]), stop: Float64Array.from([150, 300, 450, 600]), cols: { kind: ["run", "sleep", "run", "sleep"] } };
});
/** ripple times, during the sleep blocks */
export const ripples = new Events("ripples", "Ripples", async () => {
  await delay(200);
  const r = rng(3), out: number[] = [];
  for (const [a, b] of [[150, 300], [450, 600]]) for (let t = a + r(); t < b; t += 0.4 + r() * 1.6) out.push(t);
  return Float64Array.from(out);
});

// ------------------------------------------------------------------ signals
/** pupil diameter (0..1), 30 Hz */
export const pupil = new Series("pupil", "Pupil diameter", async () => {
  await delay(500);
  const r = rng(4), fs = 30, n = DURATION * fs, d = new Float32Array(n);
  let x = 0.5;
  for (let i = 0; i < n; i++) { x += 0.004 * gauss(r) + 0.002 * (0.5 - x); d[i] = Math.max(0.1, Math.min(1, x + 0.15 * Math.sin(i / fs / 23))); }
  return { data: d, t0: 0, fs };
});
/** wheel speed: 1 kHz, streamed in 10 s chunks (each takes a moment to "download") */
const wheelAt = (t: number) => {
  const i = trialTable.start.findIndex((s, k) => t >= s && t < trialTable.stop[k]);
  const burst = i >= 0 && t > trialTable.cols.stimOn[i] && t < trialTable.cols.feedback[i] ? 18 * trialTable.cols.side[i] : 0;
  return 4 * Math.sin(t * 0.7) * Math.sin(t * 0.13) + burst;
};
export const wheel = new ChunkedSeries("wheel", "Wheel speed", async () => { await delay(200); return { t0: 0, fs: 1000, n: DURATION * 1000, chunk: 10_000 }; },
  async (_k, s0, s1, onProgress) => {
    await delay(120); onProgress(1);
    const r = rng(s0 + 5), out = new Float32Array(s1 - s0);
    for (let i = 0; i < out.length; i++) out[i] = wheelAt((s0 + i) / 1000) + 0.6 * gauss(r);
    return out;
  });
/** 8 channels at 1250 Hz: slow waves, theta, and ripples (150 Hz bursts) at the ripple times on channels 3–5 */
let ripT: Float64Array | null = null;
export const lfp = new ChunkedChannels("lfp", "LFP", async () => {
  await ripples.load(); ripT = ripples.times;
  return { t0: 0, fs: 1250, n: DURATION * 1250, chunk: 12_500, nChannels: 8, labels: Array.from({ length: 8 }, (_, i) => `site ${i + 1}`) };
}, async (s0, s1, cols, onProgress) => {
  await delay(100); onProgress(1);
  const n = s1 - s0, out = new Float32Array(n * cols.length), r = rng(s0 + 11);
  cols.forEach((c, j) => {
    for (let i = 0; i < n; i++) {
      const t = (s0 + i) / 1250;
      let v = 80 * Math.sin(2 * Math.PI * 0.8 * t + c) + 40 * Math.sin(2 * Math.PI * 7 * t) + 15 * gauss(r);
      if (ripT && c >= 2 && c <= 4) {
        let k = 0, hi = ripT.length; while (k < hi) { const m = (k + hi) >> 1; if (ripT[m] < t - 0.05) k = m + 1; else hi = m; }
        if (k < ripT.length && Math.abs(ripT[k] - t) < 0.05) v += 60 * Math.exp(-(((ripT[k] - t) / 0.02) ** 2)) * Math.sin(2 * Math.PI * 150 * t);
      }
      out[j * n + i] = v;
    }
  });
  return out;
});

// ------------------------------------------------------------------ units
export type SynthUnit = { id: number; name: string; kind: string; rate: number; spikes: Float64Array; color: string };
const KINDS = ["stimulus-driven", "reward", "theta-paced", "irregular", "bursty", "suppressed by stimulus"];
const COLORS = ["#5ec2ff", "#ff9a5e", "#57e389", "#c6a8ff", "#ffd36b", "#ff7fa0"];
/** 12 units (2 of each kind), spike times in seconds */
export const units: SynthUnit[] = Array.from({ length: 12 }, (_, u) => {
  const r = rng(100 + u), kind = KINDS[u % 6], base = 2 + r() * 8, out: number[] = [];
  const on = trialTable.cols.stimOn, rew = trialTable.cols.feedback.filter((_, i) => trialTable.cols.correct[i]);
  const lastBefore = (a: Float64Array, t: number) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= t) lo = m + 1; else hi = m; } return lo - 1; };
  /** is there an event x with d0 < t − x < d1? */
  const near = (a: Float64Array, t: number, d0: number, d1: number) => { const k = lastBefore(a, t - d0); return k >= 0 && t - a[k] > d0 && t - a[k] < d1; };
  const rateAt = (t: number) => {
    let rate = base;
    // stimulus-driven units grow with contrast; the second one prefers right-side stimuli
    if (kind === "stimulus-driven") { const k = lastBefore(on, t); if (k >= 0 && t - on[k] > 0.04 && t - on[k] < 0.25) rate *= 1 + 7 * trialTable.cols.contrast[k] * (u < 6 || trialTable.cols.side[k] > 0 ? 1 : 0.25); }
    if (kind === "suppressed by stimulus" && near(on, t, 0, 0.4)) rate *= 0.1;
    if (kind === "reward" && near(rew, t, 0.05, 0.6)) rate *= 5;
    if (kind === "theta-paced") rate *= 1 + 0.9 * Math.sin(2 * Math.PI * 7 * t);
    return rate;
  };
  // an inhomogeneous Poisson process by thinning: candidates at the peak rate, kept with probability rate(t) / peak
  const peak = base * 8;
  for (let t = 0; t < DURATION; ) {
    t += -Math.log(r() + 1e-12) / peak;
    if (r() * peak > rateAt(t)) continue;
    if (kind === "bursty" && r() < 0.15) { for (let k = 0; k < 3; k++) { out.push(t); t += 0.004 + r() * 0.002; } continue; }
    if (out.length && t - out[out.length - 1] < 0.002) continue;   // refractory period
    out.push(t);
  }
  const spikes = Float64Array.from(out.filter((x) => x < DURATION));
  return { id: u + 1, name: `unit ${u + 1}`, kind, rate: spikes.length / DURATION, spikes, color: COLORS[u % 6] };
});
