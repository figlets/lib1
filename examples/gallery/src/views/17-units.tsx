// Units: EphysData reads a session's units and spike times (here sorted by time in the browser; for
// big datasets they come precomputed from the shared cache). UnitView is the shared model of which
// units are shown, their order, colours and the focused unit; UnitsTable and UnitDetails show it,
// and makeEphysLanes adds the raster to a timeline. All three stay in sync.
import { useEffect, useMemo, useState } from "react";
import { useClock, useResource, categoricalColor } from "@figlets/lib1/core";
import { Panel, SplitPane, SettingsButton } from "@figlets/lib1/layout";
import { Timeline, Transport } from "@figlets/lib1/timeline";
import { UnitView, UnitsTable, UnitDetails, makeEphysLanes, useUnitView, type AlignEvents } from "@figlets/lib1/ephys";
import { openLive, type LiveSession } from "../live";

export const meta = { title: "Units table and details", pkg: "ephys", live: true, blurb: "23 real units from anterior lateral motor cortex (DANDI:000232; about 2 MB read). Click a unit for its metrics, autocorrelogram and spikes around stimulus onsets; Shift-click a second to compare. Uncheck units to hide them in the raster." };

export default function UnitsView() {
  const [S, setS] = useState<LiveSession | null>(null);
  const clock = useClock();
  useEffect(() => { openLive().then(async (s) => { clock.setRange(0, s.meta.duration); await s.trials.load(); clock.seek(s.trials.start[0]); s.ephys.units.load(); setS(s); }); }, []);
  if (!S) return <div className="g-note">Opening the session…</div>;
  return <Units S={S} />;
}

function Units({ S }: { S: LiveSession }) {
  const view = useMemo(() => new UnitView(S.ephys.units, categoricalColor, () => S.h5, S.ephys.schema), [S]);
  useUnitView(view);
  const spikes = useResource(S.ephys.spikes, false);
  const lanes = useMemo(() => (spikes.ready ? makeEphysLanes(S.ephys, view) : []), [spikes.ready]);
  const alignTo: AlignEvents[] = useMemo(() => [{ id: "stim", label: "Stimulus onset", load: () => S.trials.load(),
    times: () => (S.trials.ready ? Float64Array.from(Array.from(S.trials.cols.stimOn as Float64Array).filter((x) => x === x)) : null) }], [S]);
  return (
    <SplitPane direction="column" sizes={[0.62, 0.38]} storageKey="gallery-units">
      <SplitPane direction="row" sizes={[0.5, 0.5]} storageKey="gallery-units-b">
        <Panel title="UnitsTable" flush actions={<SettingsButton settings={view.settings} />}><UnitsTable view={view} ephys={S.ephys} /></Panel>
        <Panel title="UnitDetails" flush><UnitDetails view={view} ephys={S.ephys} alignTo={alignTo} /></Panel>
      </SplitPane>
      <Panel title="makeEphysLanes: the raster" flush><Transport /><Timeline lanes={lanes} span={10} /></Panel>
    </SplitPane>
  );
}
