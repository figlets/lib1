// @figlets/lib1/ephys: extracellular electrophysiology. An EphysSchema says where a dataset keeps its
// probes and units and what its columns mean; EphysData reads probes, units and time-sorted spikes
// (shared cache, or computed in the browser); UnitView is the shared model of which units are shown,
// in what order and colour, and which are selected; the UI shows it (UnitsTable, UnitDetails, raster lane).
// A TrialDesign + TrialPsth give trial-aligned PSTHs and selectivity of every unit (TrialAnalysisPanel).
export { EphysData } from "./ephys-data";
export { resolveSchema, COMMON_METRICS, f0, f2, f3, pct, type EphysSchema, type Schema, type UnitSet, type MetricInfo, type Fmt } from "./schema";
export { Probes, Units, type Probe, type Unit, type Channel, type Trajectory } from "./ephys";
export { ChunkedSpikes, type SpikeManifest, type SpikeChunk, type SpikeSource, type SpikeLocator } from "./spikes";
export { computeSpikesByTime, VERSION as SPIKES_BY_TIME_VERSION } from "./spikes-by-time";
export { UnitView, unitColor, type SortKey } from "./unit-view";
export { makeEphysLanes } from "./ephys-lanes";
export { UnitsTable, UnitDetails, useUnitView, spikeTrain, useSpikeTrain, type AlignEvents } from "./units-ui";
// trial-aligned analysis of every unit (cached derived set) and its panel
export { TrialPsth, computeTrialPsth, regionPsths, contrastEffect, contrastText, designKey, trialAt, trialSpan, trialLabels, NORMALIZE, TRIAL_PSTH_VERSION, type TrialDesign, type TrialAlignment, type TrialGroup, type TrialSplit, type TrialWindow, type TrialContrast, type ContrastEffect, type Normalize } from "./trials";
export { TrialAnalysisPanel, useSelectivityMetrics } from "./trial-ui";
export { UnitTrialRaster, TrialUnitRaster, RegionTrialRaster } from "./trial-rasters";
// 3D (inside <Scene3D>)
export { ProbeView, probeViewFrame, Brain, Spikes3D, type ProbeViewProps } from "./scene";
export { ProbeViewLayer, FLY_POS } from "./flythrough/probe-view";
export { RawProbeSource, rawApSpec, type SignalSpec, type RawChannel } from "./flythrough/raw-source";
export { BrainLayer, BRAIN_CENTER, type BrainPlacement } from "./brain";
export { SpikesLayer } from "./spikes-layer";
export { AtlasMapLayer } from "./atlas-map";
export { ATLAS_URL, AllenAtlas, BREGMA_CCF, rasToCcf, ccfToRas, ccfToSceneMatrix, rasToScene, type Structure } from "./atlas";
export { summarizeTrialPsth, parseSummary, effectOf, summaryTrace, buildStudyIndex, StudyIndex, encodeColumns, decodeColumns, TRIAL_SUMMARY_VERSION, STUDY_INDEX_VERSION, type SessionSummary, type SessionInfo, type SummaryCondition, type SummaryContrast, type StudyIndexMeta, type StudySession, type StudyAddition, type RegionRow, type RegionTest, type SessionRow, type PooledTrace, type ColumnMeta } from "./trial-summary";
export { populationMeasures, type TrialPopulation, type PopulationResult } from "./trial-population";
