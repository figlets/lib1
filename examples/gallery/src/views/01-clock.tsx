// One shared clock drives everything. Components read it three ways: coarse state (re-render on
// play/pause/seek), throttled time (for text), and every animation frame (canvas, 3D, sound),
// which never goes through React state.
import { useRef } from "react";
import { useClock, useClockState, useTime, useClockFrame, fmtTime } from "@figlets/lib1/core";
import { Transport } from "@figlets/lib1/timeline";
import { CanvasPlot } from "@figlets/lib1/plots";
import { useSynthRange, trials } from "../synth";

export const meta = { title: "Clock and transport", pkg: "core", blurb: "Play (Space), change the speed ([ and ]), or jump. The readouts below follow the same clock at different rates: coarse state, throttled text, and a canvas redrawn every frame." };

export default function ClockView() {
  useSynthRange();
  const clock = useClock();
  const st = useClockState();        // re-renders on play / pause / rate / seek only
  const t = useTime(4);              // re-renders 4 times a second
  const frames = useRef(0);
  useClockFrame(() => { frames.current++; });   // every frame, no re-render

  return (
    <div className="g-col">
      <Transport />
      <div className="g-grid">
        <div className="g-box"><h3>useClockState()</h3>
          <div className="g-note">{st.playing ? "playing" : "paused"} at {st.rate}× · range {fmtTime(st.t0, 0)}–{fmtTime(st.t1, 0)} · seeks: {st.seekGen}</div></div>
        <div className="g-box"><h3>useTime(4)</h3><div className="g-note">t = {fmtTime(t, 1)} · {frames.current} frames drawn so far</div></div>
        <div className="g-box"><h3>Jump</h3>
          {[0, 60, 300].map((s) => <button key={s} onClick={() => clock.seek(s)} style={{ marginRight: 6 }}>seek {fmtTime(s, 0)}</button>)}
          <button onClick={async () => { await trials.load(); const i = trials.last(clock.t); clock.seek(trials.start[Math.min(trials.length - 1, i + 1)]); }}>next trial</button>
        </div>
      </div>
      <div className="g-box"><h3>useClockFrame: a canvas redrawn every frame (the sweep turns once per second of session time)</h3>
        <CanvasPlot live height={160} draw={(g, w, h, f) => {
          const tt = f?.t ?? clock.t, cx = w / 2, cy = h / 2, R = h * 0.4, a = (tt % 1) * 2 * Math.PI - Math.PI / 2;
          g.strokeStyle = "rgba(255,255,255,0.15)"; g.beginPath(); g.arc(cx, cy, R, 0, 2 * Math.PI); g.stroke();
          g.strokeStyle = "#ffd36b"; g.lineWidth = 3; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + R * Math.cos(a), cy + R * Math.sin(a)); g.stroke();
          g.fillStyle = "#cfd8e3"; g.font = "13px Inter, system-ui"; g.textAlign = "center"; g.fillText(fmtTime(tt, 2), cx, h - 8);
        }} />
      </div>
    </div>
  );
}
