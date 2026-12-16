// @figlets/lib1/study: a study-wide trial analysis. A batch job summarises every session of a dataset in
// the browser into the shared cache and publishes a study index; a study page explores it (which
// regions have more units passing each test than chance, how that varies between sessions, pooled
// PSTHs, units in the brain) with links back to the sessions, where a banner offers what was asked.
// The app supplies a StudyConfig (dandiset, sessions, design version) and a `prepare` per session.
export { studyVersion, summaryPrefix, indexPrefix, spikesPrefix, requiredSets, sessionUrl, studyPage, batchPage, SUMMARY_FILES, INDEX_FILES, type StudyConfig, type StudyEntry, type StudySet } from "./config";
export { loadCachedIndex, localIndex, fetchSummary, type LoadedIndex } from "./data";
export { StudyBatch, abortable, follow, type Prepare, type PrepareTools, type PreparedSession, type StudyJob, type StudyBatchOptions } from "./batch";
export { StudyBatchPage } from "./batch-page";
export { StudyPage, NOT_REGIONS, type StudyPageOptions } from "./study-page";
export { readStudyLink, StudyLinkBanner, useStudyLink, type StudyLink } from "./study-link";
