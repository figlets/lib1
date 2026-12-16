// The IBL Brain-Wide Map as a study (@figlets/lib1/study): its sessions, the version of its trial design,
// and the IBL's coarse brain divisions for the study view.
import type { StudyConfig, StudyEntry } from "@figlets/lib1/study";
import type { AllenAtlas } from "@figlets/lib1/ephys";
import { listAssets } from "@figlets/lib1/nwb";
import { DANDISET, IBL_EPHYS } from "./data";
import { IBL_DESIGN_VERSION } from "./analysis";

/** Every session with a processed NWB file (sorted by subject, then session). */
async function listStudySessions(): Promise<StudyEntry[]> {
  const list = await listAssets(DANDISET, "*desc-processed_behavior+ecephys.nwb");
  return list.map((a) => {
    const m = a.path.match(/^sub-([^/]+)\/sub-[^_]+_ses-([0-9a-f-]+)_/);
    return m ? { id: m[2], label: `sub-${m[1]} ${m[2].slice(0, 8)}`, subject: m[1], asset: a.asset_id, size: a.size } : null;
  }).filter((x): x is NonNullable<typeof x> => !!x).sort((a, b) => a.subject.localeCompare(b.subject) || a.id.localeCompare(b.id));
}

export const IBL_STUDY: StudyConfig = {
  key: "ibl-task", title: "IBL Brain-Wide Map", dandiset: DANDISET, designVersion: IBL_DESIGN_VERSION,
  spikeSet: IBL_EPHYS.sets.main.transform, listSessions: listStudySessions,
};

/** The IBL's coarse brain divisions ("Cosmos"): each Beryl region's ancestor among these. */
export const COSMOS = ["Isocortex", "OLF", "HPF", "CTXsp", "CNU", "TH", "HY", "MB", "HB", "CB"];
export function cosmosOf(atlas: AllenAtlas, beryl: string): string {
  const s = atlas.get(beryl); if (!s) return "other";
  return atlas.path(s).map((x) => x.acronym).find((a) => COSMOS.includes(a)) ?? "other";
}
