// The IBL study's batch job (@figlets/lib1/study does the rest): per session, open the processed NWB file
// and read the trials, from which the trial design follows.
import { SkipJob } from "@figlets/lib1/core";
import { StudyBatchPage, type Prepare } from "@figlets/lib1/study";
import { IblSession } from "./data";
import { iblDesign } from "./analysis";
import { IBL_STUDY } from "./study";

const prepare: Prepare = async (ctx, t) => {
  const m = ctx.job.meta, S = new IblSession(m.id);
  t.onClose(() => S.h5?.close());
  let st = ctx.stage("open", "Open the NWB file");
  st.detail(`${(m.size / 1e9).toFixed(2)} GB file, read in parts`);
  await t.abortable(S.open());
  st.done(`sub-${S.meta.subject} · ${S.meta.lab} · ${Math.round(S.meta.duration / 60)} min`);
  st = ctx.stage("trials", "Read the trials");
  await t.follow(S.trials, st);
  if (!S.trials.ready || S.trials.length < 40) throw new SkipJob(S.trials.ready ? `only ${S.trials.length} trials` : "no trials table");
  const nCorrect = Array.from(S.trials.cols.rewarded).filter(Boolean).length;
  st.done(`${S.trials.length} trials · ${Math.round((100 * nCorrect) / S.trials.length)}% correct`);
  return {
    ephys: S.ephys, design: iblDesign(S),
    info: { id: m.id, subject: S.meta.subject, lab: S.meta.lab, date: S.meta.start.slice(0, 10), nTrials: S.trials.length, pCorrect: nCorrect / S.trials.length, duration: S.meta.duration, asset: m.asset },
  };
};

export function BatchApp() {
  return <StudyBatchPage config={IBL_STUDY} prepare={prepare} extraColumns={(meta) => ({ subject: String(meta.subject ?? "") })}
    reads={<>the trials and the spike times of the units that pass IBL quality control (from the shared cache, or from the file: about 100–400 MB per session)</>} />;
}
