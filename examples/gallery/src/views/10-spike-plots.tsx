// Plots for spike trains: EventAligned (a raster of spikes around each event, with the PSTH under
// it) and Correlogram (a unit's autocorrelogram with the refractory period shaded, or the cross-
// correlogram of two units). The statistics behind them (psth, correlogram…) are exported too.
import { useEffect, useState } from "react";
import { useResource } from "@figlets/lib1/core";
import { EventAligned, Correlogram } from "@figlets/lib1/plots";
import { units, stimOn, rewards } from "../synth";

export const meta = { title: "Spike-train plots", pkg: "plots", blurb: "Pick a unit and an event: the raster and PSTH show how it responds. Stimulus-driven units fire right after stimulus onset, reward units after rewards; theta-paced units show a 7 Hz rhythm in their autocorrelogram." };

export default function SpikePlotsView() {
  const [u, setU] = useState(0), [v, setV] = useState(2), [ev, setEv] = useState<"stim" | "reward">("stim");
  const E = ev === "stim" ? stimOn : rewards;
  const st = useResource(E);
  useEffect(() => { stimOn.load(); rewards.load(); }, []);
  const unitSelect = (x: number, set: (i: number) => void) => (
    <select value={x} onChange={(e) => set(Number(e.target.value))}>{units.map((w, i) => <option key={i} value={i}>{w.name} · {w.kind}</option>)}</select>
  );
  return (
    <div className="g-col">
      <div>Unit {unitSelect(u, setU)} aligned to <select value={ev} onChange={(e) => setEv(e.target.value as any)}><option value="stim">stimulus onset</option><option value="reward">reward</option></select></div>
      <div className="g-grid">
        <div className="g-box"><h3>EventAligned: ±0.5 s around each {ev === "stim" ? "stimulus" : "reward"}</h3>
          <EventAligned spikes={units[u].spikes} events={st.ready ? E.times : null} window={0.5} nBins={50} color={units[u].color} height={180} /></div>
        <div className="g-box"><h3>Correlogram: autocorrelogram of {units[u].name} (±200 ms)</h3>
          <Correlogram a={units[u].spikes} binS={0.004} windowS={0.2} color={units[u].color} height={140} /></div>
        <div className="g-box"><h3>Correlogram: cross-correlogram with {unitSelect(v, setV)}</h3>
          <Correlogram a={units[u].spikes} b={units[v].spikes} binS={0.004} windowS={0.2} color="#ffd36b" height={140} /></div>
      </div>
    </div>
  );
}
