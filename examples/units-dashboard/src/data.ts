// What a session of DANDI:000232 contains, and where (O'Connor lab, Johns Hopkins): mice in a
// cross-modal sensory selection task (a touch to the whiskers or a light, licking left or right), with
// a 64-channel silicon probe in anterior lateral motor cortex (ALM). The units table has spike times
// only. Many trial columns have no description in the files; the app says so rather than guess.
import { Events } from "@figlets/lib1/core";
import { NwbSession, listSessions as listNwbSessions, nwbIntervals, nwbEvents, endOfIntervals, f64, strs } from "@figlets/lib1/nwb";
import { EphysData, type EphysSchema } from "@figlets/lib1/ephys";

export const DANDISET = "000232";
export const DEFAULT_SESSION = "EF0148_ses-20190304T141057";
const T = "intervals/trials";

export type TrialCols = {
  type: string[]; block: string[]; stimOn: Float64Array; somOn: Float64Array; visOn: Float64Array; firstLick: Float64Array; response: Float64Array;
};

const EPHYS: EphysSchema = {
  key: "x232",
  columns: {},
  sets: { main: { transform: "spikes-by-time", text: "all units" } },
  computeWithoutKey: true,            // ~200 k spikes: cheap to sort in the browser
  defaults: { sortBy: "rate", colorBy: "unit" },
  text: { mainUnits: "units", lane: "Spikes of every sorted unit in ALM. Rows are the shown units (chosen in the units table). Overview: rate over the session; detail: a raster." },
};

export class Session extends NwbSession {
  readonly ephys: EphysData;
  constructor(id: string) {
    super(id, {
      dandiset: DANDISET,
      glob: (s) => `*sub-${s}_*`,
      assets: { main: (p) => p.endsWith("ecephys.nwb") },
      duration: async (s) => (await endOfIntervals(s.h5, T)) ?? 0,
    });
    this.ephys = new EphysData(this, EPHYS);
  }
  private h = () => this.h5;

  trials = nwbIntervals<TrialCols>("trials", "Trials", this.h, T, {
    columns: ["trialType", "blockType", "stimOnset_times", "somOnset_times", "visOnset_times", "firstLick_times", "response"], priority: 0,
    map: (r) => ({ type: strs(r.trialType), block: strs(r.blockType), stimOn: f64(r.stimOnset_times), somOn: f64(r.somOnset_times), visOn: f64(r.visOnset_times), firstLick: f64(r.firstLick_times), response: f64(r.response) }),
  });
  /** lick onsets, left and right (ragged per trial in the file; the values are what we need) */
  licksLeft = nwbEvents("licksL", "Licks (left)", this.h, `${T}/lLickOnset_times`, { priority: 1 });
  licksRight = nwbEvents("licksR", "Licks (right)", this.h, `${T}/rLickOnset_times`, { priority: 1 });
  /** stimulus onsets, from the trials (for aligning spikes) */
  stimOn = new Events("stimOn", "Stimulus onsets", async () => { await this.trials.load(); return this.trials.ready ? f64(Array.from(this.trials.cols.stimOn).filter((x) => x === x)).sort() : undefined; });
  touchOn = new Events("touchOn", "Touch onsets", async () => { await this.trials.load(); return this.trials.ready ? f64(Array.from(this.trials.cols.somOn).filter((x) => x === x)).sort() : undefined; });
  lightOn = new Events("lightOn", "Light onsets", async () => { await this.trials.load(); return this.trials.ready ? f64(Array.from(this.trials.cols.visOn).filter((x) => x === x)).sort() : undefined; });
  firstLicks = new Events("firstLicks", "First licks", async () => { await this.trials.load(); return this.trials.ready ? f64(Array.from(this.trials.cols.firstLick).filter((x) => x === x)).sort() : undefined; });

  get resources() { return [this.trials, this.licksLeft, this.licksRight, ...this.ephys.resources]; }
}

export const listSessions = () => listNwbSessions(DANDISET, "*ecephys.nwb", (path) => {
  const m = path.match(/^sub-([^/]+)\/sub-[^_]+_ses-([^_]+)_/);
  return m ? { id: `${m[1]}_ses-${m[2]}`, label: `sub-${m[1]}`, detail: m[2] } : null;
});
