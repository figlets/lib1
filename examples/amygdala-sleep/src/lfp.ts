// The LFP: what each shank recorded (the structure of its units), how strongly its ripple-band
// power rises at the recorded ripples (finds the hippocampal shanks from the data), and the probe
// view's signal (each shank's LFP channels, ripple band by default).
import { bandpass, type RemoteH5 } from "@figlets/lib1/nwb";
import type { SignalSpec } from "@figlets/lib1/ephys";
import type { SleepSession } from "./data";

const LFP = "processing/ecephys/LFP/LFP";

/** The probe view's signal: each shank's LFP channels (in the main file). */
export function lfpSignal(S: SleepSession): SignalSpec {
  let file: Promise<RemoteH5 | null> | null = null;
  return {
    label: "LFP",
    // one extra connection to the file for the probe view (so it doesn't queue behind the rest)
    open: () => (file ??= S.openAsset("main", 2)),
    series: async (h5, probe) => {
      const info = await h5.info(`${LFP}/data`, 0).catch(() => null); if (!info) return null;
      const [rows, group] = await Promise.all([h5.tryRead(`${LFP}/electrodes`, { priority: 0 }), h5.tryRead("general/extracellular_ephys/electrodes/group_name", { priority: 0 })]);
      const g = Array.from((group ?? []) as ArrayLike<any>, (x) => String(x));
      const cols = Array.from((rows ?? []) as ArrayLike<number>, Number).map((r, c) => (g[r] === probe ? c : -1)).filter((c) => c >= 0);
      return cols.length ? { path: LFP, cols } : null;
    },
    filters: [
      { value: "ripple", label: "ripple band (100–250 Hz)", hp: 100, lp: 250 },
      { value: "raw", label: "as recorded", hp: 0, lp: 0 },
      { value: "theta", label: "theta (6–12 Hz)", hp: 6, lp: 12 },
      { value: "gamma", label: "gamma (30–90 Hz)", hp: 30, lp: 90 },
    ],
    defaultFilter: "ripple", car: false, maxWindowMs: 2000, playRate: 0.25, display: { scale: 60, traceHeight: 1.6, windowMs: 500 },
  };
}

export type Ranked = { group: string; ratio: number };
let ranking: Promise<Ranked[]> | null = null;
/** filled in as the measurements arrive (for labels) */
export const measured: Ranked[] = [];
/**
 * Each shank's ripple-band (100–250 Hz) LFP power at the recorded ripple peaks, relative to its
 * average: one channel per shank, read around the session's densest ripples (one chunk, ~3 MB). On
 * the hippocampal shanks it is several times baseline; elsewhere about 1×. Strongest first.
 */
export function rippleRanking(S: SleepSession): Promise<Ranked[]> {
  return (ranking ??= (async () => {
    const M = S.lfp; await Promise.all([M.load(), S.ripplePeaks.load()]);
    const P = S.ripplePeaks.times, groups = [...new Set(M.labels.map((l) => l.split(" · ")[0]))];
    if (!M.ready || !P.length) return groups.map((group) => ({ group, ratio: NaN }));
    const counts = new Map<number, number>(); for (const t of P) { const k = M.chunkAt(t); counts.set(k, (counts.get(k) ?? 0) + 1); }
    const k = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0], s0 = k * M.chunk, s1 = Math.min(M.n, s0 + M.chunk), n = s1 - s0;
    const cols = groups.map((g) => { const c = M.labels.map((l, i) => (l.startsWith(g + " ·") ? i : -1)).filter((i) => i >= 0); return c[Math.floor(c.length / 2)]; });
    const v = (await S.h5.readColumns(`${LFP}/data`, s0, s1, cols, { priority: 2 })).value;
    const pk = Array.from(P).filter((t) => M.chunkAt(t) === k).map((t) => Math.round((t - M.t0) * M.fs) - s0).filter((i) => i > 30 && i < n - 30);
    const out = groups.map((group, j) => {
      const y = bandpass(v.subarray(j * n, (j + 1) * n), M.fs, 100, 250);
      let all = 0; for (let i = 0; i < n; i++) all += y[i] * y[i];
      let at = 0; for (const i of pk) for (let d = -25; d < 25; d++) at += y[i + d] * y[i + d];
      return { group, ratio: (at / (pk.length * 50)) / (all / n) };
    }).sort((a, b) => b.ratio - a.ratio);
    measured.splice(0, measured.length, ...out);
    return out;
  })().catch(() => []));
}

/**
 * What each shank recorded, from the units on it: their structure labels (the authors' histology)
 * by electrode group. A small read (one reference and one label per unit). The probes moved between
 * days, so this is per session.
 */
const SHORT: Record<string, string> = { hpc: "hippocampus", bla: "BLA", cen: "central nuclei", den: "endopiriform", pir: "piriform" };
export const structures = new Map<string, string>();
let structuresP: Promise<void> | null = null;
export function loadStructures(S: SleepSession) {
  return (structuresP ??= (async () => {
    const [refs, loc] = await Promise.all([S.h5.refs("units/electrode_group", 1).catch(() => [] as string[]), S.h5.tryRead("units/location", { priority: 1 })]);
    if (!refs.length || !loc) return;
    const by = new Map<string, Map<string, number>>();
    refs.forEach((r, i) => { const g = r.split("/").pop() ?? "", l = String(loc[i]).toLowerCase(); if (!by.has(g)) by.set(g, new Map()); by.get(g)!.set(l, (by.get(g)!.get(l) ?? 0) + 1); });
    for (const [g, m] of by) structures.set(g, [...m.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => SHORT[l] ?? l).join(" / "));
  })());
}

/** "shank3 · hippocampus · ripples 8.1×" (what's known so far) */
export const shankLabel = (g: string) => {
  const r = measured.find((x) => x.group === g)?.ratio, st = structures.get(g);
  return [g, st ?? (structures.size ? "no units" : ""), r === undefined || r !== r ? "" : `ripples ${r.toFixed(1)}×`].filter(Boolean).join(" · ");
};

/** The hippocampal shanks to begin with (ripples ≥ 2× baseline), else the strongest. */
export async function hippocampalShanks(S: SleepSession) {
  const [m] = await Promise.all([rippleRanking(S), loadStructures(S)]);
  const h = m.filter((x) => x.ratio >= 2).map((x) => x.group);
  return h.length ? h : m.slice(0, 1).map((x) => x.group);
}
