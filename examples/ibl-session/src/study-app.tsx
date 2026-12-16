// The IBL study view (@figlets/lib1/study's StudyPage): the Allen atlas for the brain view and region
// names, the Cosmos divisions, a colour per test, and what the tests don't control for.
import { useMemo } from "react";
import { AllenAtlas, ATLAS_URL } from "@figlets/lib1/ephys";
import { StudyPage } from "@figlets/lib1/study";
import { IBL_STUDY, cosmosOf } from "./study";

export function StudyApp() {
  const atlas = useMemo(() => new AllenAtlas(ATLAS_URL), []);
  const divisions = useMemo(() => ({ label: "Divisions (Cosmos)", of: (b: string) => cosmosOf(atlas, b) }), [atlas]);
  return (
    <StudyPage config={IBL_STUDY} atlas={atlas} divisions={divisions} unitsNote="Units that pass IBL quality control"
      testColors={{ stim: "#7fb2ff", choice: "#c792ea", feedback: "#5fd08a", block: "#ff9e64" }}
      defaultSplit={{ stim: "stim-side", choice: "move-choice", feedback: "fb-outcome", block: "block" }}
      about={<>Simple two-group Mann–Whitney tests per unit in the Brain-Wide Map's windows (stimulus 0–100 ms, choice −100–0 ms before movement, feedback 0–200 ms, block −400 to −100 ms before the stimulus). Unlike the paper, they don't control for correlated conditions (most trials are correct, so the stimulus side and the choice go together) or slow drifts (which can look like block selectivity), so these counts are an upper bound on what the paper's tests would find.</>} />
  );
}
