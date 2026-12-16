// What a study is: a dandiset, how to list its sessions, the version of the app's trial design, and
// where its pages are. The cache keys of the per-session summaries and the study index follow from it.
import { setPrefix } from "../derived-cache/index";
import { TRIAL_SUMMARY_VERSION, SPIKES_BY_TIME_VERSION } from "../ephys/index";

/** A session of the study: its id (as the session page's ?session= takes it), a label, its NWB asset. */
export type StudyEntry = { id: string; label: string; asset: string; size: number; [k: string]: unknown };

export type StudyConfig = {
  /** short name, part of the cache keys and of the browser's preview store, e.g. "ibl-task" */
  key: string;
  /** e.g. "IBL Brain-Wide Map" */
  title: string;
  dandiset: string;
  /**
   * the version of the app's trial design: summaries are keyed by it (not by each session's trial
   * data, so the study page can find them), so bump it whenever the design changes what it computes
   */
  designVersion: string | number;
  /** the spike set the summaries sit beside (its transform), e.g. "spikes-by-time" */
  spikeSet: string;
  /** every session of the study */
  listSessions(): Promise<StudyEntry[]>;
  /**
   * derived sets a session needs besides its spike times and summary (e.g. per-trial states the design
   * is built from): the batch job checks them all and redoes a session whose sets aren't all shared
   */
  sets?: (entry: StudyEntry, dandisetVersion: string) => StudySet[];
  /** the pages, relative to each other (defaults "./", "./study.html", "./batch.html") */
  sessionPage?: string; studyPage?: string; batchPage?: string;
};

/** summary format × design version */
export const studyVersion = (c: StudyConfig) => `s${TRIAL_SUMMARY_VERSION}-d${c.designVersion}`;
/** a session's summary, next to its spike set (and trial PSTHs) */
export const summaryPrefix = (c: StudyConfig, dandisetVersion: string, asset: string) =>
  setPrefix({ namespace: "dandi", source: [c.dandiset, dandisetVersion, asset, c.spikeSet], transform: `trial-summary.${c.key}`, version: studyVersion(c) });
/** generation `gen` of the study index */
export const indexPrefix = (c: StudyConfig, dandisetVersion: string, gen: number) =>
  setPrefix({ namespace: "dandi", source: [c.dandiset, dandisetVersion], transform: `study-index.${c.key}`, version: `${studyVersion(c)}-g${gen}` });

/** A derived set a session of the study needs, by its cache prefix. */
export type StudySet = { id: string; label: string; prefix: string };
/** a session's spike-time set (the summaries' source) */
export const spikesPrefix = (c: StudyConfig, dandisetVersion: string, asset: string) =>
  setPrefix({ namespace: "dandi", source: [c.dandiset, dandisetVersion, asset], transform: c.spikeSet, version: SPIKES_BY_TIME_VERSION });
/** Every set a session needs, as far as it can be known before opening it: spike times, the app's sets, the summary. */
export function requiredSets(c: StudyConfig, e: StudyEntry, dandisetVersion: string): StudySet[] {
  return [
    { id: "spikes", label: "spike times", prefix: spikesPrefix(c, dandisetVersion, e.asset) },
    ...(c.sets?.(e, dandisetVersion) ?? []),
    { id: "summary", label: "summary", prefix: summaryPrefix(c, dandisetVersion, e.asset) },
  ];
}

export const SUMMARY_FILES = ["summary.json", "regions.bin"];
export const INDEX_FILES = ["index.json", "units.bin", "regions.bin"];

/**
 * A session's page, asked to open the trial analysis: optionally with a unit (NWB row) focused, a tab
 * open and the units coloured by a test. The page offers it in a banner (see readStudyLink).
 */
export function sessionUrl(c: StudyConfig, id: string, o: { unit?: number; test?: string; tab?: string } = {}) {
  const q = new URLSearchParams({ session: id, analysis: "1" });
  if (o.unit != null) q.set("unit", String(o.unit));
  if (o.test) q.set("test", o.test);
  if (o.tab) q.set("tab", o.tab);
  return `${c.sessionPage ?? "./"}?${q}`;
}
export const studyPage = (c: StudyConfig) => c.studyPage ?? "./study.html";
export const batchPage = (c: StudyConfig) => c.batchPage ?? "./batch.html";
