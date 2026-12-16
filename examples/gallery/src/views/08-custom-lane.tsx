// A custom lane: any object with id, label, heights, resources and a draw(g, v) function drawing
// into a canvas strip, where v gives the visible window (t0, t1), a time→x mapping and the size.
// Add a tooltip(t, v) for the value under the pointer. Here: each trial as a triangle pointing to
// the stimulus side, its size the contrast, its colour the outcome.
import { useMemo } from "react";
import { Timeline, Transport, type Lane } from "@figlets/lib1/timeline";
import { useSynthRange, trials } from "../synth";

export const meta = { title: "A custom lane", pkg: "timeline", blurb: "Trials drawn as triangles: pointing to the stimulus side, sized by contrast, green if correct. Hover them for details. Write lanes like this for task-specific pictures." };

const trialArrows: Lane = {
  id: "arrows", label: "Trials", height: 40, overviewHeight: 20, resources: [trials],
  description: "Each trial as a triangle pointing to the stimulus side; size = contrast; green correct, red error.",
  draw(g, v) {
    if (!trials.ready) return;
    const T = trials, c = T.cols, mid = v.h / 2;
    for (let i = 0; i < T.length; i++) {
      const x = v.x(c.stimOn[i]); if (x < -20 || x > v.w + 20) continue;
      const s = (v.mode === "overview" ? 2 : 5) + (v.mode === "overview" ? 3 : 10) * Math.sqrt(c.contrast[i]);
      g.fillStyle = c.correct[i] ? "#57e389" : "#ff6b6b";
      g.globalAlpha = c.contrast[i] === 0 ? 0.4 : 0.9;
      g.beginPath(); g.moveTo(x + c.side[i] * s, mid); g.lineTo(x - c.side[i] * s * 0.6, mid - s * 0.8); g.lineTo(x - c.side[i] * s * 0.6, mid + s * 0.8); g.fill();
    }
    g.globalAlpha = 1;
  },
  tooltip(t) {
    if (!trials.ready) return null;
    const i = trials.at(t); if (i < 0) return null; const c = trials.cols;
    return { title: `Trial ${i + 1} of ${trials.length}`, color: c.correct[i] ? "#57e389" : "#ff6b6b",
      rows: [["stimulus", `${c.side[i] < 0 ? "left" : "right"}, ${c.contrast[i] * 100}%`], ["reaction", `${Math.round((c.feedback[i] - c.stimOn[i]) * 1000)} ms`], ["outcome", c.correct[i] ? "correct" : "error"]] };
  },
};

export default function CustomLaneView() {
  useSynthRange();
  const lanes = useMemo(() => [trialArrows], []);
  return <div className="g-col"><Transport /><Timeline lanes={lanes} span={40} /></div>;
}
