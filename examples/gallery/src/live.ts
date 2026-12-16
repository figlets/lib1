// Real data for the "live" views: one session of DANDI:000232 (O'Connor lab, ALM, 23 units,
// ~200 k spikes), small enough to open quickly. Nothing is read until a live view asks.
import { NwbSession, nwbIntervals, endOfIntervals, f64, strs } from "@figlets/lib1/nwb";
import { EphysData, type EphysSchema } from "@figlets/lib1/ephys";

const SCHEMA: EphysSchema = {
  key: "x232",
  columns: {},
  sets: { main: { transform: "spikes-by-time", text: "all units" } },
  computeWithoutKey: true,        // small: sort the spikes in the browser
  defaults: { sortBy: "rate", colorBy: "unit" },
};

export class LiveSession extends NwbSession {
  readonly ephys: EphysData;
  constructor() {
    super("EF0148_ses-20190304T141057", {
      dandiset: "000232",
      glob: (s) => `*sub-${s}_*`,
      assets: { main: (p) => p.endsWith("ecephys.nwb") },
      duration: async (s) => (await endOfIntervals(s.h5, "intervals/trials")) ?? 0,
    });
    this.ephys = new EphysData(this, SCHEMA);
  }
  private h = () => this.h5;
  trials = nwbIntervals("trials", "Trials", this.h, "intervals/trials", {
    columns: ["trialType", "stimOnset_times"], map: (r) => ({ type: strs(r.trialType), stimOn: f64(r.stimOnset_times) }),
  });
}

let session: Promise<LiveSession> | null = null;
/** the shared live session, opened once */
export const openLive = () => (session ??= (async () => { const s = new LiveSession(); await s.open(); return s; })());
