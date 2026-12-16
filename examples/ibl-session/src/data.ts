// What an IBL Brain-Wide Map session (DANDI:000409) contains, and where: the NWB paths, trial
// columns and ephys schema. Everything is a lazily loaded Resource, streamed from the processed
// NWB file on S3 (camera frame times fall back to the raw file for sessions without pose data).
import { Intervals } from "@figlets/lib1/core";
import {
  NwbSession, listSessions as listNwbSessions, nwbIntervals, nwbEvents, nwbTimeSeries, nwbChunkedSeries, nwbFrameTimes,
  datasetTimes, endOfIntervals, endOfTimeSeries, f64, strs,
} from "@figlets/lib1/nwb";
import { EphysData, f2, f3, pct, type EphysSchema } from "@figlets/lib1/ephys";

export const DANDISET = "000409";
export const DEFAULT_SESSION = "f99ac31f-171b-4208-a55d-5644c0ad51c3"; // sub-UCLA035, 748 trials, 2 probes
const P = "processing";
const WHEEL = `${P}/wheel/WheelPositionSmoothed`;

export type TrialCols = {
  stimOn: Float64Array; stimOff: Float64Array; goCue: Float64Array; choiceT: Float64Array; feedback: Float64Array;
  moveOnset: Float64Array; contrast: Float64Array; side: Int8Array /* -1 left, +1 right */;
  choice: Int8Array /* -1 clockwise, +1 counter-clockwise, 0 none */; rewarded: Uint8Array; pLeft: Float64Array; block: Int32Array;
};

const TRIAL_COLUMNS = ["gabor_stimulus_onset_time", "gabor_stimulus_offset_time", "auditory_cue_time", "choice_registration_time", "feedback_time",
  "wheel_movement_onset_time", "gabor_stimulus_contrast", "gabor_stimulus_side", "mouse_wheel_choice", "is_mouse_rewarded", "probability_left", "block_index"];

export const IBL_EPHYS: EphysSchema = {
  key: "ibl",
  localization: { path: "general/localization/ElectrodesIBLBregma" },
  trajectories: "general/ibl_probe_insertion_trajectories",
  columns: {
    probe: "probe_name", depth: "distance_from_probe_tip_um", peakChannel: "max_electrode", rate: "firing_rate", amplitude: "median_spike_amplitude_uV",
    ptt: "peak_to_trough_duration_ms", quality: "ibl_quality_score", label: "kilosort2_label", spikeAmplitudes: "spike_amplitudes_uV", waveform: "waveform_mean",
  },
  sets: {
    main: { transform: "spikes-by-time", text: "ibl_quality_score == 1", column: "ibl_quality_score", keep: (q) => q === 1 },
    other: { transform: "spikes-by-time-other", text: "ibl_quality_score != 1", column: "ibl_quality_score", keep: (q) => !(q === 1) },
  },
  text: {
    mainUnits: "good units", mainWhy: "IBL quality score 1: they pass all three IBL metrics", otherUnits: "other units",
    otherWhy: "Load the spike times of the units that fail IBL quality too (for this visit), if they're prepared", quality: "IBL quality score",
    lane: "Spiking of every unit that passed IBL quality control. Rows are the shown units (chosen in the Units panel, the same in every view), ordered and coloured as set in the spike settings; the left strip shows each unit's colour, selected units are outlined. Overview: firing rate over the whole session. Detail: a raster or a rate heatmap (see Display settings). Shift-click a row to select that unit and open it in the Units panel.",
  },
  metrics: {
    unit_name: ["identity", "name", null, "Unit name in the IBL pipeline"],
    cluster_uuid: ["identity", "cluster uuid", null, "IBL cluster UUID"],
    probe_name: ["identity", "probe", null, ""],
    max_electrode: ["identity", "peak channel", (x) => x.toFixed(0), "Electrode with the largest waveform"],
    kilosort2_label: ["quality", "Kilosort label", null, "Kilosort 2.5's own good / MUA label"],
    ibl_quality_score: ["quality", "IBL quality score", f2, "Fraction of the three IBL metrics passed (sliding RP violation, noise cutoff, amplitude)"],
    sliding_rp_violation: ["quality", "sliding RP violation", f2, "1 if the unit passes the sliding refractory-period test (IBL metric)"],
    rp_violation: ["quality", "RP violation", f3, "Refractory-period violation estimate"],
    noise_cutoff: ["quality", "noise cutoff", f2, "How far the amplitude distribution's low tail is cut off by the detection threshold (IBL metric; < 5 passes)"],
    missed_spikes_estimate: ["quality", "missed spikes (est.)", pct, "Estimated fraction of spikes below the detection threshold"],
    presence_ratio_std: ["firing", "presence ratio std", f2, ""],
    median_spike_amplitude_uV: ["amplitude", "median amplitude", (x) => `${x.toFixed(0)} µV`, ""],
    min_spike_amplitude_uV: ["amplitude", "min amplitude", (x) => `${x.toFixed(0)} µV`, ""],
    max_spike_amplitude_uV: ["amplitude", "max amplitude", (x) => `${x.toFixed(0)} µV`, ""],
    spike_amplitude_std_dB: ["amplitude", "amplitude std", (x) => `${x.toFixed(2)} dB`, ""],
    peak_to_trough_duration_ms: ["amplitude", "peak-to-trough", (x) => `${x.toFixed(2)} ms`, "Waveform width"],
    distance_from_probe_tip_um: ["position", "distance from tip", (x) => `${x.toFixed(0)} µm`, ""],
    cumulative_drift_um_per_hour: ["position", "drift", (x) => `${x.toFixed(0)} µm/h`, "Cumulative drift of the unit's position"],
  },
};

export class IblSession extends NwbSession {
  readonly ephys: EphysData;
  constructor(sessionId: string) {
    super(sessionId, {
      dandiset: DANDISET,
      glob: (id) => `*ses-${id}*`,
      assets: {
        main: (p) => p.includes("desc-processed"), raw: (p) => p.includes("desc-raw"),
        videoLeft: (p) => p.endsWith("VideoLeftCamera.mp4"), videoRight: (p) => p.endsWith("VideoRightCamera.mp4"), videoBody: (p) => p.endsWith("VideoBodyCamera.mp4"),
      },
      // the epochs table spans the session; a few sessions lack it: then the trials and the wheel recording
      duration: async (s) => (await endOfIntervals(s.h5, "intervals/epochs"))
        ?? Math.max(await endOfIntervals(s.h5, "intervals/trials") ?? 0, await endOfTimeSeries(s.h5, WHEEL) ?? 0),
    });
    this.ephys = new EphysData(this, IBL_EPHYS);
  }
  private h = () => this.h5;

  trials = nwbIntervals<TrialCols>("trials", "Trials", this.h, "intervals/trials", {
    columns: TRIAL_COLUMNS, priority: 0,
    map: (r) => ({
      stimOn: f64(r.gabor_stimulus_onset_time), stimOff: f64(r.gabor_stimulus_offset_time), goCue: f64(r.auditory_cue_time),
      choiceT: f64(r.choice_registration_time), feedback: f64(r.feedback_time), moveOnset: f64(r.wheel_movement_onset_time),
      contrast: f64(r.gabor_stimulus_contrast).map((c) => c / 100), // stored in percent
      side: Int8Array.from(strs(r.gabor_stimulus_side), (s) => (s === "left" ? -1 : s === "right" ? 1 : 0)),
      choice: Int8Array.from(strs(r.mouse_wheel_choice), (s) => (s === "clockwise" ? -1 : s === "counter_clockwise" ? 1 : 0)),
      rewarded: Uint8Array.from(r.is_mouse_rewarded ?? [], (b: any) => (b ? 1 : 0)),
      pLeft: f64(r.probability_left), block: Int32Array.from(r.block_index ?? [], Number),
    }),
  });
  /** the coarse task/passive epochs, refined by the passive sub-phases when present (absent in a few sessions) */
  epochs = new Intervals<{ type: string[] }>("epochs", "Session phases", async () => {
    const H = this.h5, rd = (p: string) => H.tryRead(p, { priority: 0 });
    const s = await rd("intervals/epochs/start_time"); if (!s) return undefined;
    const [e, ty] = await Promise.all([rd("intervals/epochs/stop_time"), rd("intervals/epochs/protocol_type")]);
    const pi = `${P}/passive_protocol/passive_intervals`;
    const [ps, pe, pn] = await Promise.all([rd(`${pi}/start_time`), rd(`${pi}/stop_time`), rd(`${pi}/protocol_name`)]);
    const rows: [number, number, string][] = [];
    for (let i = 0; i < s.length; i++) if (ty[i] !== "passive" || !ps) rows.push([s[i], e[i], ty[i]]);
    if (ps) for (let i = 0; i < ps.length; i++) rows.push([ps[i], pe[i], pn[i]]);
    rows.sort((a, b) => a[0] - b[0]);
    return { start: f64(rows.map((r) => r[0])), stop: f64(rows.map((r) => r[1])), cols: { type: rows.map((r) => r[2]) } };
  });
  passiveGabor = nwbIntervals<{ contrast: Float64Array; position: Float64Array }>("passiveGabor", "Passive Gabor patches", this.h, `${P}/passive_protocol/gabor_table`,
    { columns: ["contrast", "position"], priority: 1, map: (r) => ({ contrast: f64(r.contrast), position: f64(r.position) }) });
  replay = nwbIntervals<{ type: string[] }>("replay", "Passive tones / noise / valve", this.h, `${P}/passive_protocol/passive_task_replay`,
    { columns: ["stim_type"], priority: 1, map: (r) => ({ type: strs(r.stim_type) }) });
  licks = nwbEvents("licks", "Licks", this.h, `${P}/lick_times/EventsLickTimes/timestamps`);
  wheelMoves = nwbIntervals<{ amp: Float64Array }>("wheelMoves", "Wheel movements", this.h, `${P}/wheel/WheelMovementIntervals`,
    { columns: ["peak_amplitude"], map: (r) => ({ amp: f64(r.peak_amplitude) }) });
  wheel = nwbChunkedSeries("wheel", "Wheel position (1 kHz)", this.h, WHEEL);
  /** left-camera frame times: from pose (nose tip), else the pupil table, else the raw file (66 sessions have no pose or pupil data) */
  camTimes = nwbFrameTimes("camTimes", "Left camera frame times", [
    datasetTimes(this.h, `${P}/pose_estimation/LeftCamera/PoseEstimationSeriesNoseTip/timestamps`, 3, 345_872),
    datasetTimes(this.h, `${P}/pupil/LeftPupilDiameterSmoothed/timestamps`, 3, 345_872),
    (S) => { S.detail = "from the raw ephys file"; return this.readFromAsset("raw", "acquisition/VideoLeftCamera/timestamps", { priority: 3 }); },
  ]);
  pupil = nwbTimeSeries("pupil", "Pupil diameter", this.h, `${P}/pupil/LeftPupilDiameterSmoothed`, { priority: 4, timesFrom: this.camTimes });
  motion = nwbTimeSeries("motion", "Face motion energy", this.h, `${P}/motion_energy/LeftCameraMotionEnergy`, { priority: 6, timesFrom: this.camTimes });

  get resources() {
    return [this.trials, this.epochs, this.wheel, this.licks, this.wheelMoves, this.camTimes, this.pupil, this.motion, this.passiveGabor, this.replay, ...this.ephys.resources];
  }
}

/** All sessions with a processed file, for the session picker. */
export const listSessions = () => listNwbSessions(DANDISET, "*desc-processed_behavior+ecephys.nwb", (path) => {
  const m = path.match(/^sub-([^/]+)\/sub-[^_]+_ses-([0-9a-f-]+)_/);
  return m ? { id: m[2], label: `sub-${m[1]}`, detail: m[2].slice(0, 8) } : null;
});
