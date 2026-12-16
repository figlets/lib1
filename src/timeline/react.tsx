// React wrappers: <Timeline lanes={…} /> (whole-session overview + zoomable detail, drawn on a canvas
// each frame from the shared clock) and <Transport /> (play/pause, time, speed, plus a slot for sound
// and other buttons).
import { useEffect, useRef, type ReactNode } from "react";
import { fmtTime, useClock, useClockFrame, useClockState, useTime } from "../core/index";
import { TimelineView, type Lane } from "./timeline-view";
import "./timeline.css";

export function Timeline({ lanes, span, className, style }: { lanes: Lane[]; /** initial detail span (s) */ span?: number; className?: string; style?: React.CSSProperties }) {
  const clock = useClock(), box = useRef<HTMLDivElement>(null), view = useRef<TimelineView | null>(null);
  useEffect(() => {
    const v = new TimelineView(clock, box.current!);
    if (span) v.span = span;
    v.reveal();                     // start at the playhead (the app may have seeked before mounting)
    view.current = v;
    return () => { v.dispose(); view.current = null; };
  }, [clock]);
  useEffect(() => { view.current?.setLanes(lanes); }, [lanes]);
  useClockFrame(() => view.current?.draw(), 50);
  return <div ref={box} className={className} style={style} />;
}

export const RATES = [0.01, 0.03, 0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 32, 64];
const nearest = (r: number) => RATES.reduce((a, b) => (Math.abs(Math.log(b / r)) < Math.abs(Math.log(a / r)) ? b : a));

/**
 * Play/pause (Space), the time, and the speed ([ and ]). `children` go on the right (e.g. the sound
 * button from @figlets/lib1/audio, or an app's "Units" button).
 */
export function Transport({ children, keys = true }: { children?: ReactNode; keys?: boolean }) {
  const clock = useClock(), st = useClockState(), t = useTime(15);
  useEffect(() => {
    if (!keys) return;
    const f = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input,select,textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === "Space") { e.preventDefault(); clock.toggle(); }
      else if (e.key === "]" || e.key === "[") { const i = RATES.indexOf(nearest(clock.rate)) + (e.key === "]" ? 1 : -1); clock.setRate(RATES[Math.max(0, Math.min(RATES.length - 1, i))]); }
    };
    window.addEventListener("keydown", f); return () => window.removeEventListener("keydown", f);
  }, [clock, keys]);
  return (
    <div className={`fg-transport${st.stalled ? " stalled" : ""}`}>
      <button className="play" title="Play / pause (Space)" onClick={() => clock.toggle()}>{st.playing ? "❚❚" : "▶"}</button>
      <span className="time">{fmtTime(t, 2)} / {fmtTime(st.t1, 0)}</span>
      <select title="Playback speed ([ and ])" value={nearest(st.rate)} onChange={(e) => clock.setRate(Number(e.target.value))}>
        {RATES.map((r) => <option key={r} value={r}>{r}×</option>)}
      </select>
      {children}
    </div>
  );
}
