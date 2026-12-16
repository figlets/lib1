// The auditory-cortex study's batch job (@figlets/lib1/study does the rest): per session, open the NWB
// file, read the tones and each tone's pupil and running state, from which the design follows.
import { SkipJob } from "@figlets/lib1/core";
import { StudyBatchPage, type Prepare } from "@figlets/lib1/study";
import { ToneSession } from "./data";
import { toneDesign } from "./analysis";
import { AC_STUDY } from "./study";

const prepare: Prepare = async (ctx, t) => {
  const m = ctx.job.meta, S = new ToneSession(m.id);
  t.onClose(() => S.h5?.close());
  let st = ctx.stage("open", "Open the NWB file");
  st.detail(`${(m.size / 1e9).toFixed(2)} GB file, read in parts`);
  await t.abortable(S.open());
  st.done(`sub-${S.meta.subject} · ${Math.round(S.meta.duration / 60)} min`);
  st = ctx.stage("tones", "Read the tones");
  await t.follow(S.tones, st);
  if (!S.tones.ready || S.tones.length < 100) throw new SkipJob(S.tones.ready ? `only ${S.tones.length} tones` : "no tones table");
  st.done(`${S.tones.length.toLocaleString()} tones`);
  st = ctx.stage("states", "Pupil and running at each tone");
  S.states.opts.computeWithoutKey = true; S.states.opts.share = t.share;
  S.states.onUpload = t.upload;
  t.bytes(() => S.states.bytesFetched);
  await t.follow(S.states, st);
  if (!S.states.ready) throw new Error(`tone states: ${S.states.state.status}`);
  const valid = Array.from(S.states.pupil).filter((x) => x === x).length;
  st.done(`${S.states.origin === "cache" ? "from the shared cache" : "computed here"} · pupil for ${valid.toLocaleString()} tones`);
  return {
    ephys: S.ephys, design: toneDesign(S, S.states),
    info: { id: m.id, subject: S.meta.subject, lab: S.meta.lab, date: S.meta.start.slice(0, 10), nTrials: S.tones.length, duration: S.meta.duration, asset: m.asset },
  };
};

export function BatchApp() {
  return <StudyBatchPage config={AC_STUDY} prepare={prepare} shareSpikesSize="≈ 30 MB each" extraSets="each tone's pupil and running state"
    reads={<>the tones, the pupil and running recordings (≈ 120 MB for a 2-hour session, unless the tone states are in the shared cache) and the spike times (from the shared cache, or ≈ 40 MB from the file)</>} />;
}
