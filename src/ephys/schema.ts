// Everything dataset-specific about extracellular ephys in an NWB file: where things live, which
// units-table columns mean what, which units are loaded by default, and the words the UI uses.
// The IBL app passes IBL_SCHEMA-like values; a new dataset writes its own (most fields optional).

export type Fmt = (x: number) => string;
/** how a units-table column is shown: group in the details grid, label, number format, description */
export type MetricInfo = [group: string, label: string, fmt: Fmt | null, description: string];

/** One set of units whose spike times are re-sorted by time and cached together. */
export type UnitSet = {
  /** derived-cache transform name (also the cache folder), e.g. "spikes-by-time" */
  transform: string;
  /** human-readable rule, recorded in the manifest, e.g. "ibl_quality_score == 1" */
  text: string;
  /** units-table column the rule reads (omit to keep every unit) */
  column?: string;
  keep?: (value: any) => boolean;
};

export type EphysSchema = {
  /** prefix for settings and localStorage keys (e.g. "ibl" → "ibl-spikes", "ibl-units-cols") */
  key: string;
  units?: string;          // default "units"
  electrodes?: string;     // default "general/extracellular_ephys/electrodes" (rel_x, rel_y per electrode row)
  /**
   * Per-electrode coordinates in µm from bregma (x = ML right+, y = AP anterior+, z = DV up+), with
   * the probe name and brain regions. Without it there is no brain view and units have no region.
   */
  localization?: { path: string; x?: string; y?: string; z?: string; probe?: string; region?: string; beryl?: string; atlasId?: string };
  /** where electrodes are grouped into probes when there is no localization (electrodes column), default "group_name" */
  electrodeProbe?: string;
  /** per-probe insertion trajectories group (one subgroup per probe), optional */
  trajectories?: string;
  devices?: string;        // default "general/devices"
  /** units-table columns (all optional; missing ones fall back as noted) */
  columns: {
    probe?: string;        // else the peak channel's probe
    probeRef?: string;     // a column of object references to each unit's electrode group (e.g. "electrode_group"): its name is the probe
    region?: string;       // the unit's own brain-region label; else the peak channel's region
    depth?: string;        // µm from the tip; else the peak channel's rel_y
    peakChannel?: string;  // electrode row with the largest waveform
    rate?: string;         // Hz; else spikes / session length
    amplitude?: string;    // µV
    ptt?: string;          // waveform peak-to-trough, ms
    quality?: string;      // a 0..1 score (shown and filterable when it varies)
    label?: string;        // a curation label (e.g. Kilosort good / mua)
    spikeAmplitudes?: string; // ragged per-spike amplitudes (µV), for the amplitude plot
    waveform?: string;     // mean waveform per unit (samples × channels), for the waveform plot
  };
  /**
   * Site positions when the electrodes table has none (no rel_x / rel_y): from the probe's known
   * design, given each electrode's group, its index within the group and any `layoutColumns` it asks
   * for. Shown as an assumed layout (`layoutNote`) wherever positions are used.
   */
  layout?: (e: { row: number; group: string; index: number; cols: Record<string, any> }) => { relX: number; relY: number };
  layoutColumns?: string[];
  layoutNote?: string;
  /** how a probe value reads (e.g. a shank number → "shank 3"); default as stored */
  probeName?: (value: any) => string;
  /** spike sets: `main` loads by default; `other` (optional) only on request, merged after main */
  sets: { main: UnitSet; other?: UnitSet };
  /**
   * When a set isn't in the shared cache and this browser has no upload key: compute it here (kept in
   * memory, not shared) instead of leaving spikes unavailable. Fine for small datasets (reads the
   * whole spike_times column); leave off for large ones.
   */
  computeWithoutKey?: boolean;
  /**
   * the region of units with no location in the file, when the recording is all from one known area
   * (e.g. "auditory cortex"): they're grouped under it in the region views and study summaries
   */
  region?: string;
  /** initial spike-display settings (e.g. colour by unit when there are no brain regions) */
  defaults?: { sortBy?: string; colorBy?: "region" | "probe" | "unit" | "white" };
  /** words for the UI */
  text?: {
    mainUnits?: string;    // "good units"
    mainWhy?: string;      // "IBL quality score 1: they pass all three IBL metrics"
    otherUnits?: string;   // "other units"
    otherWhy?: string;     // tooltip for including them
    quality?: string;      // "IBL quality score"
    lane?: string;         // the raster lane's description
  };
  /** labels/formats for known units-table columns (merged over the defaults) */
  metrics?: Record<string, MetricInfo>;
  /** columns shown in the units table by default (beyond unit/probe/region) */
  baseColumns?: string[];
};

export const f2: Fmt = (x) => x.toFixed(2), f3: Fmt = (x) => x.toFixed(3), f0: Fmt = (x) => x.toFixed(0), pct: Fmt = (x) => `${(x * 100).toFixed(1)}%`;

/** labels for columns common to many NWB units tables */
export const COMMON_METRICS: Record<string, MetricInfo> = {
  id: ["identity", "NWB id", f0, ""],
  presence_ratio: ["firing", "presence ratio", f2, "Fraction of the session with spikes"],
  firing_rate: ["firing", "firing rate", (x) => `${x.toFixed(2)} Hz`, "Mean over the session"],
  spike_count: ["firing", "spikes", (x) => x.toLocaleString(), ""],
  isi_violations_ratio: ["quality", "ISI violations", f3, "Ratio of ISI violations (spikes closer than the refractory period)"],
  isi_violations: ["quality", "ISI violations", f3, "ISI violation rate"],
  amplitude_cutoff: ["quality", "amplitude cutoff", f3, "Estimated fraction of spikes below the detection threshold"],
  snr: ["quality", "SNR", f2, "Signal-to-noise ratio of the mean waveform"],
  isolation_distance: ["quality", "isolation distance", f2, ""],
  l_ratio: ["quality", "L-ratio", f3, ""],
  d_prime: ["quality", "d′", f2, ""],
  nn_hit_rate: ["quality", "NN hit rate", f2, ""],
  nn_miss_rate: ["quality", "NN miss rate", f2, ""],
  amplitude: ["amplitude", "amplitude", (x) => `${x.toFixed(0)} µV`, ""],
  waveform_duration: ["amplitude", "waveform duration", (x) => `${x.toFixed(2)} ms`, ""],
  depth: ["position", "depth", (x) => `${x.toFixed(0)} µm`, ""],
};

export const resolveSchema = (s: EphysSchema) => ({
  ...s,
  units: s.units ?? "units",
  electrodes: s.electrodes ?? "general/extracellular_ephys/electrodes",
  devices: s.devices ?? "general/devices",
  electrodeProbe: s.electrodeProbe ?? "group_name",
  text: {
    mainUnits: "units", mainWhy: "", otherUnits: "other units", otherWhy: "", quality: "quality",
    lane: "Spiking of every unit. Rows are the shown units (chosen in the Units panel, the same in every view), ordered and coloured as set in the spike settings; the left strip shows each unit's colour, selected units are outlined. Overview: firing rate over the whole session. Detail: a raster or a rate heatmap (see Display settings). Shift-click a row to select that unit and open it in the Units panel.",
    ...s.text,
  },
  metrics: { ...COMMON_METRICS, ...s.metrics },
});
export type Schema = ReturnType<typeof resolveSchema>;
