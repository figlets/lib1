// What a session of DANDI:000061 contains, and where (Girardeau, Inema & Buzsáki 2017, Buzsáki lab,
// NYU): rats run a linear track for water at both ends, with an air puff at one place during the
// training run, and sleep in a box before and after. Units in the basolateral amygdala, central
// nuclei, piriform cortex and dorsal hippocampus; sleep states; hippocampal ripples.
import { Events, Intervals } from "@figlets/lib1/core";
import {
  NwbSession, listSessions as listNwbSessions, nwbIntervals, nwbAnnotationEvents, nwbAnnotationIntervals, nwbChannels,
  endOfIntervals, maxOf, f64, strs,
} from "@figlets/lib1/nwb";
import { EphysData, type EphysSchema } from "@figlets/lib1/ephys";

export const DANDISET = "000061";
export const DEFAULT_SESSION = "Rat08-20130711";
const B = "processing/behavior", ST = "stimulus/presentation";

/** The epochs table stores its times in milliseconds (a metadata error); detect it and convert. */
const MS = (start: Float64Array, stop: Float64Array) => (maxOf(stop) > 200_000 && start.length ? 1e-3 : 1);

export const REGIONS: Record<string, string> = { bla: "basolateral amygdala", cen: "central nuclei", den: "dorsal endopiriform nucleus", hpc: "hippocampus (CA1)", pir: "piriform cortex" };

const EPHYS: EphysSchema = {
  key: "g17",
  // a unit's shank is its electrode group (by reference); shank_id is the unit's number within its shank
  columns: { probeRef: "electrode_group", region: "location", label: "cell_type" },
  // the electrodes table has no site positions: NeuroNexus Buzsaki32/64 shanks carry 8 sites in a
  // staggered column, 20 µm apart vertically (order along the shank assumed from shank_electrode_number)
  layoutColumns: ["shank_electrode_number"],
  layout: ({ index, cols }) => { const k = Number(cols.shank_electrode_number ?? index); return { relX: k % 2 ? 6 : -6, relY: (7 - k) * 20 + 10 }; },
  layoutNote: "assumed: the Buzsaki32/64 design (8 staggered sites 20 µm apart); the file has no site positions",
  sets: { main: { transform: "spikes-by-time", text: "all units" } },
  computeWithoutKey: true,
  defaults: { sortBy: "region", colorBy: "region" },
  text: {
    mainUnits: "units",
    lane: "Spiking of every sorted unit, coloured by structure (bla, cen, den, hpc, pir). Rows are the shown units (chosen in the Units panel). Overview: firing rate over the whole session. Detail: a raster or a rate heatmap. Shift-click a row to open that unit in the Units panel.",
  },
  metrics: {
    location: ["identity", "structure", null, "Structure the unit was recorded in (from histology): bla basolateral amygdala, cen central nuclei, den dorsal endopiriform, hpc hippocampus, pir piriform cortex"],
    cell_type: ["identity", "cell type", null, "excitatory / inhibitory from monosynaptic connections; the rest unclassified (only some files have it)"],
    shank_id: ["identity", "number on its shank", (x) => x.toFixed(0), "The unit's number within its shank (not the shank itself, which is its electrode group)"],
  },
};

export class SleepSession extends NwbSession {
  readonly ephys: EphysData;
  constructor(sessionId: string) {
    super(sessionId, {
      dandiset: DANDISET,
      glob: (id) => `*ses-${id}_*`,
      assets: { main: (p) => p.endsWith(".nwb") },
      duration: async (s) => {
        const ep = await s.h5.tryRead("intervals/epochs/stop_time", { priority: 0 });
        return Math.max(ep ? maxOf(ep) * MS(f64(ep), f64(ep)) : 0, await endOfIntervals(s.h5, `${B}/states`) ?? 0);
      },
    });
    this.ephys = new EphysData(this, EPHYS);
  }
  private h = () => this.h5;

  /** the day's phases: pre-run, pre-sleep, run (with air puffs), post-sleep, post-run */
  epochs = nwbIntervals<{ name: string[] }>("epochs", "Session phases", this.h, "intervals/epochs", {
    columns: ["tags"], priority: 0, timeScale: MS, map: (r, n) => ({ name: strs(r.tags).slice(0, n) }),
  });
  /** scored brain states: Awake, Non-REM, REM */
  states = nwbIntervals<{ label: string[] }>("states", "Brain states", this.h, `${B}/states`, { columns: ["label"], priority: 0, map: (r) => ({ label: strs(r.label) }) });
  /** laps on the track (the trials table) */
  laps = nwbIntervals("laps", "Laps", this.h, "intervals/trials", { priority: 1 });
  rewardsLeft = nwbAnnotationEvents("rewardsLeft", "Left rewards", this.h, `${ST}/lrw`, { priority: 1 });
  rewardsRight = nwbAnnotationEvents("rewardsRight", "Right rewards", this.h, `${ST}/rrw`, { priority: 1 });
  puffs = nwbAnnotationEvents("puffs", "Air puffs", this.h, `${ST}/puf`, { priority: 1 });
  /** hippocampal ripples: start / peak / stop triples */
  ripples = nwbAnnotationIntervals("ripples", "Ripples", this.h, `${ST}/rip`, { start: /start/i, peak: /peak/i, stop: /stop/i, priority: 2 });

  /** the ripples' peaks (their starts where a peak is missing), as point events for lanes and sound */
  ripplePeaks = new Events("ripplePeaks", "Ripple peaks", async () => {
    await this.ripples.load(); if (!this.ripples.ready) return undefined;
    const R = this.ripples, P = R.cols.peak;
    return Float64Array.from(R.start, (s, i) => (P[i] === P[i] ? P[i] : s)).sort();
  });

  /** both ends' rewards together (for aligning spikes to) */
  rewards = new Events("rewards", "Rewards", async () => {
    await Promise.all([this.rewardsLeft.load(), this.rewardsRight.load()]);
    if (!this.rewardsLeft.ready && !this.rewardsRight.ready) return undefined;
    return Float64Array.from([...this.rewardsLeft.times, ...this.rewardsRight.times]).sort();
  });
  /** the local field potential: 160 channels at 1250 Hz (in some files), read a few channels at a time */
  lfp = nwbChannels("lfp", "LFP", this.h, "processing/ecephys/LFP/LFP", { maxChunks: 6 });

  get resources() { return [this.epochs, this.states, this.laps, this.rewardsLeft, this.rewardsRight, this.puffs, this.ripples, this.ripplePeaks, this.rewards, this.lfp, ...this.ephys.resources]; }

  /** a phase is on the track (run) or in the sleep box */
  static onTrack(name: string) { return /run/i.test(name); }
}

export type Epochs = Intervals<{ name: string[] }>;

export const listSessions = () => listNwbSessions(DANDISET, "*.nwb", (path) => {
  const m = path.match(/^sub-([^/]+)\/sub-[^_]+_ses-([^_]+)_/);
  return m ? { id: m[2], label: m[2], detail: m[1] } : null;
});
