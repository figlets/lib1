// "Show more": optional parts of a dataset listed with what they cost. Nothing is fetched until the
// person switches one on; then its resources load (progress shows in the row). An element can be
// unavailable in this dataset, have settings (⚙), quick toggles and a note. The app mounts the
// widget for an element only while it is on (useElement).
import { useMemo } from "react";
import { Settings, useSettings, useResource } from "@figlets/lib1/core";
import { ShowMore, createElements, useElement, setElement } from "@figlets/lib1/layout";
import { TimePlot } from "@figlets/lib1/plots";
import { pupil, licks, useSynthRange } from "../synth";

const els = createElements({ pupil: false, licks: false, video: false });

export const meta = { title: "Show more (opt-in elements)", pkg: "layout", blurb: "Switch elements on: each loads its data only then and shows its widget. One is unavailable in this dataset, one has settings and a quick toggle." };

export default function ShowMoreView() {
  useSynthRange();
  const st = useMemo(() => new Settings<{ smooth: boolean }>("gallery-pupil", "Pupil", [{ key: "smooth", label: "Smooth", type: "toggle", default: false }]), []);
  const v = useSettings(st);
  const pupilOn = useElement(els, "pupil"), licksOn = useElement(els, "licks");
  return (
    <div style={{ display: "grid", gridTemplateColumns: "260px 1fr", gap: 12 }}>
      <ShowMore elements={els} items={[
        { id: "pupil", label: "Pupil diameter", size: "≈ 70 kB", resources: [pupil], settings: st, quick: [{ key: "smooth", label: "Smooth", hint: "A moving average over 1 s" }],
          description: "Pupil size from eye tracking (synthetic here)." },
        { id: "licks", label: "Licks", size: "≈ 2 kB", resources: [licks], description: "Lick times.", note: "Licks cluster after rewards." },
        { id: "video", label: "Face video", size: "streamed", unavailable: "no video for this session", description: "Shown greyed out: the dataset lacks it." },
      ]} footer={<a href="#" onClick={(e) => { e.preventDefault(); setElement(els, "pupil", false); setElement(els, "licks", false); }}>switch all off</a>} />
      <div className="g-col">
        {!pupilOn && !licksOn && <div className="g-note">Switch something on.</div>}
        {pupilOn && <div className="g-box"><h3>Pupil diameter{v.smooth ? " (smoothed)" : ""}</h3><PupilPlot smooth={v.smooth} /></div>}
        {licksOn && <LickCount />}
      </div>
    </div>
  );
}

function PupilPlot({ smooth }: { smooth: boolean }) {
  const ready = useResource(pupil).ready;   // re-renders when it arrives
  const d = useMemo(() => {
    if (!ready) return null;
    const x = pupil.data; if (!smooth) return x;
    const out = new Float32Array(x.length), k = 30; let s = 0;
    for (let i = 0; i < x.length; i++) { s += x[i] - (i >= k ? x[i - k] : 0); out[i] = s / Math.min(i + 1, k); }
    return out;
  }, [ready, smooth]);
  return <TimePlot v={d} t0={0} dt={1 / 30} range={[0, 1]} height={120} />;
}

function LickCount() {
  const s = useResource(licks);
  return <div className="g-box"><h3>Licks</h3><div className="g-note">{s.ready ? `${licks.times.length} licks loaded` : "loading…"}</div></div>;
}
