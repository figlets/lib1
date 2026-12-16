// DANDI:000986 as a study (@figlets/lib1/study): its sessions and the version of its tone design.
import type { StudyConfig } from "@figlets/lib1/study";
import { DANDISET, listStudySessions, toneStatesPrefix } from "./data";
import { TONE_DESIGN_VERSION } from "./analysis";

export const AC_STUDY: StudyConfig = {
  key: "tones", title: "Auditory cortex, tones and arousal", dandiset: DANDISET, designVersion: TONE_DESIGN_VERSION,
  spikeSet: "spikes-by-time", listSessions: listStudySessions,
  // the design is built from each tone's pupil and running state: a set of its own
  sets: (e, v) => [{ id: "states", label: "tone states", prefix: toneStatesPrefix(v, e.asset) }],
};
