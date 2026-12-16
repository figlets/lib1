// Multi-channel signals (LFP): channelsLane draws stacked traces, streamed only when the view is
// zoomed in to `maxSpan` seconds or less. A transform filters each chunk (here a Butterworth band
// pass from @figlets/lib1/nwb), chosen in the lane's settings.
import { useEffect, useMemo } from "react";
import { Settings, useClock } from "@figlets/lib1/core";
import { Timeline, Transport, channelsLane, eventsLane } from "@figlets/lib1/timeline";
import { bandpass } from "@figlets/lib1/nwb";
import { useSynthRange, lfp, ripples } from "../synth";

type V = { band: string; gain: number };
const BANDS: Record<string, [number, number] | null> = { raw: null, ripple: [100, 250], theta: [5, 10] };

export const meta = { title: "LFP lane with filters", pkg: "timeline", blurb: "Eight channels of a synthetic LFP with ripples on sites 3–5. Open the lane's ⚙ (click its label) for the ripple band: each ripple becomes a burst." };

export default function LfpView() {
  useSynthRange();
  const clock = useClock();
  const st = useMemo(() => new Settings<V>("gallery-lfp", "LFP", [
    { key: "band", label: "Show", type: "select", default: "ripple", options: [{ value: "raw", label: "as recorded" }, { value: "ripple", label: "ripple band (100–250 Hz)" }, { value: "theta", label: "theta (5–10 Hz)" }] },
    { key: "gain", label: "Trace height", type: "range", min: 0.5, max: 4, step: 0.25, default: 1 },
  ]), []);
  // which channels to stream (all 8 here), and start at a ripple
  useEffect(() => {
    lfp.load().then(() => lfp.setChannels([0, 1, 2, 3, 4, 5, 6, 7]));
    ripples.load().then(() => clock.seek(ripples.times[5] - 0.5));
  }, []);
  const lanes = useMemo(() => [
    eventsLane("ripples", "Ripples", ripples, { color: "#ffd36b", height: 12, overviewHeight: 10, description: "Ripple times (where the bursts are)." }),
    channelsLane("lfp", "LFP", lfp, { height: 220, unit: "µV", maxSpan: 10, settings: st, color: (row) => (row >= 2 && row <= 4 ? "#9fd0a8" : "#7f9ab8"),
      gain: () => st.v.gain,
      transform: () => { const b = BANDS[st.v.band]; return b ? { key: st.v.band, f: (x, fs) => bandpass(x, fs, b[0], b[1]) } : null; },
      description: "8 channels at 1,250 Hz, streamed when zoomed in to 10 s or less." }),
  ], [st]);
  return (
    <div className="g-col">
      <Transport />
      <Timeline lanes={lanes} span={2} />
    </div>
  );
}
