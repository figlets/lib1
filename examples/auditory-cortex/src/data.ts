// What a session of DANDI:000986 contains, and where (McCormick lab, University of Oregon): mouse
// auditory cortex recorded while the mouse hears pure tones passively, between blocks of silence,
// running on a wheel, with pupil tracking. Units are spike times only (no probe metadata).
import { NwbSession, listSessions as listNwbSessions, listAssets, nwbIntervals, nwbChunkedSeries, endOfIntervals, timeSeriesInfo, dandisetVersion, f64 } from "@figlets/lib1/nwb";
import { EphysData, type EphysSchema } from "@figlets/lib1/ephys";
import { DerivedSet, setPrefix } from "@figlets/lib1/derived-cache";

export const DANDISET = "000986";
export const DEFAULT_SESSION = "LA11_ses-2";
const B = "processing/behavior";

const EPHYS: EphysSchema = {
  key: "a1",
  columns: {},
  sets: { main: { transform: "spikes-by-time", text: "all units" } },
  // ~5 M spikes: small enough to compute in the browser when the shared cache doesn't have them
  computeWithoutKey: true,
  // every unit is in auditory cortex (the files have no probe geometry or locations)
  region: "auditory cortex",
  defaults: { sortBy: "rate", colorBy: "unit" },
  text: {
    mainUnits: "units",
    lane: "Spiking of every sorted unit in auditory cortex. Rows are the shown units (chosen in the Units panel), ordered and coloured as set in the spike settings. Overview: firing rate over the whole session. Detail: a raster or a rate heatmap. Shift-click a row to open that unit in the Units panel.",
  },
};

export class ToneSession extends NwbSession {
  readonly ephys: EphysData;
  constructor(sessionId: string) {
    super(sessionId, {
      dandiset: DANDISET,
      glob: (id) => `*sub-${id}_behavior.nwb`,
      assets: { main: (p) => p.endsWith(".nwb") },
      duration: async (s) => Math.max(await endOfIntervals(s.h5, "intervals/trials") ?? 0, await endOfIntervals(s.h5, "intervals/spontaneous_blocks") ?? 0),
    });
    this.ephys = new EphysData(this, EPHYS);
  }
  private h = () => this.h5;

  /** the tones (one row per presentation) */
  tones = nwbIntervals<{ freq: Float64Array; level: Float64Array; dur: Float64Array }>("tones", "Tones", this.h, "intervals/trials", {
    columns: ["stim_frequency", "stim_amplitude", "stim_duration"], priority: 0,
    map: (r) => ({ freq: f64(r.stim_frequency), level: f64(r.stim_amplitude), dur: f64(r.stim_duration) }),
  });
  /** blocks of silence between the tone blocks */
  silence = nwbIntervals("silence", "Spontaneous blocks", this.h, "intervals/spontaneous_blocks", { priority: 0 });
  /** running speed (cm/s) and pupil diameter (max-normalized): ~1 kHz with uniform timestamps, streamed in 2-minute chunks */
  running = nwbChunkedSeries("running", "Running speed", this.h, `${B}/running_speed`, { chunk: 120_000 });
  pupil = nwbChunkedSeries("pupil", "Pupil diameter", this.h, `${B}/PupilTracking/pupil_diameter`, { chunk: 120_000 });

  /** each tone's arousal and locomotion state just before it (a small derived set; see ToneStates) */
  states = new ToneStates(this);

  get resources() { return [this.tones, this.silence, this.running, this.pupil, this.states, ...this.ephys.resources]; }
}

/** where a session's tone states live in the shared cache */
export const toneStatesPrefix = (dandisetVersion: string, asset: string) =>
  setPrefix({ namespace: "dandi", source: [DANDISET, dandisetVersion, asset], transform: "tone-states", version: 1 });

/** the window before each tone over which pupil and running are averaged (s) */
export const STATE_WINDOW: [number, number] = [-0.5, 0];
const SERIES = { pupil: `${B}/PupilTracking/pupil_diameter`, speed: `${B}/running_speed` };

/**
 * Each tone's pupil diameter and running speed, averaged over the half second before it: what the
 * analysis splits the tones by (arousal, locomotion). It needs both 1 kHz series in full (~60 MB each
 * for a 2-hour session), so it's a derived set in the shared cache (a few tens of kB): computed once,
 * by someone with an upload key or anyone who asks, then loaded by everyone.
 *   states.bin   float32: pupil[n tones], then speed[n tones] (NaN where there's no data)
 */
export class ToneStates extends DerivedSet {
  pupil = new Float32Array(0);
  speed = new Float32Array(0);
  constructor(private S: ToneSession) {
    super("tone-states", "Pupil and running at each tone", { uploadLabel: "Sharing the tone states to the cache", cost: "reads the pupil and running recordings, ~120 MB for a 2-hour session" }, "behavior");
  }
  protected async prefix() { return toneStatesPrefix(await dandisetVersion(this.S.dandiset), this.S.mainAsset.asset_id); }
  protected async compute(progress: (f: number, what: string) => void) {
    const S = this.S, T = S.tones; await T.load();
    const n = T.length, out = new Float32Array(2 * n).fill(NaN);
    for (const [j, key] of (["pupil", "speed"] as const).entries()) {
      const path = SERIES[key], H = S.h5, info = await timeSeriesInfo(H, path, 1);
      if (!info) continue;
      let t0 = info.regular ? info.t0 : 0, fs = info.regular ? info.fs : 0;
      if (!info.regular) {
        const [a, b] = await Promise.all([0, info.n - 1].map((i) => H.read(`${path}/timestamps`, { slice: [i, i + 1], priority: 1 }).then((r) => Number((r.value as any)[0]))));
        t0 = a; fs = (info.n - 1) / (b - a);
      }
      // read the series in parts, averaging each tone's window as its samples arrive (tones in time order)
      const step = 2_000_000, sum = new Float64Array(n), cnt = new Uint32Array(n);
      const lo = T.start.map((t) => Math.max(0, Math.floor((t + STATE_WINDOW[0] - t0) * fs))), hi = T.start.map((t) => Math.min(info.n, Math.floor((t + STATE_WINDOW[1] - t0) * fs)));
      for (let s0 = 0; s0 < info.n; s0 += step) {
        const s1 = Math.min(info.n, s0 + step);
        progress((j + s0 / info.n) / 2, `reading ${key === "pupil" ? "pupil diameter" : "running speed"} (${Math.round((100 * s0) / info.n)}%)`);
        const v = (await H.read(`${path}/data`, { slice: [s0, s1], f32: true, priority: 2 })).value as Float32Array;
        for (let i = 0; i < n; i++) {
          const a = Math.max(lo[i], s0), b = Math.min(hi[i], s1);
          for (let q = a; q < b; q++) { const x = v[q - s0]; if (x === x) { sum[i] += key === "speed" ? Math.abs(x) : x; cnt[i]++; } }
        }
      }
      for (let i = 0; i < n; i++) out[j * n + i] = cnt[i] ? sum[i] / cnt[i] : NaN;
    }
    progress(1, "done");
    return new Map([["states.bin", new Uint8Array(out.buffer)]]);
  }
  protected async parse() {
    const b = await this.file("states.bin"); if (!b) return false;
    const a = new Float32Array(b), n = a.length / 2;
    this.pupil = a.subarray(0, n); this.speed = a.subarray(n);
  }
}

/** Every session, with its NWB asset (for the study's batch job). */
export async function listStudySessions() {
  const list = await listAssets(DANDISET, "*_behavior.nwb");
  return list.map((a) => {
    const m = a.path.match(/^sub-([^/]+)\/sub-[^_]+_ses-([^_]+)_behavior\.nwb$/);
    return m ? { id: `${m[1]}_ses-${m[2]}`, label: `sub-${m[1]} session ${m[2]}`, subject: m[1], asset: a.asset_id, size: a.size } : null;
  }).filter((x): x is NonNullable<typeof x> => !!x).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

export const listSessions = () => listNwbSessions(DANDISET, "*_behavior.nwb", (path) => {
  const m = path.match(/^sub-([^/]+)\/sub-[^_]+_ses-([^_]+)_behavior\.nwb$/);
  return m ? { id: `${m[1]}_ses-${m[2]}`, label: `sub-${m[1]}`, detail: `session ${m[2]}` } : null;
});
