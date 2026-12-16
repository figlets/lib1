// The timeline: an overview of the whole session on top, a zoomable detail strip below that
// follows the playhead. Click or drag to seek, scroll to zoom, click a lane's label for its
// description and value now. Ready-made lanes cover intervals, events, small series and streamed
// series; each takes a Resource and loads it.
import { useMemo } from "react";
import { fmtTime } from "@figlets/lib1/core";
import { Timeline, Transport, intervalsLane, eventsLane, seriesLane, chunkedSeriesLane, nearest, secondsPerPixel, type Lane } from "@figlets/lib1/timeline";
import { useSynthRange, trials, stimOn, licks, pupil, wheel } from "../synth";

export const meta = { title: "Timeline and lanes", pkg: "timeline", blurb: "Play, drag across the detail strip, scroll to zoom. Trials (green correct, red error), stimulus onsets, licks, pupil, and a 1 kHz wheel signal streamed in chunks around the playhead." };

export default function TimelineView() {
  useSynthRange();
  const lanes = useMemo((): Lane[] => {
    const c = () => trials.cols;
    return [
      { ...intervalsLane("trials", "Trials", trials, { height: 16, overviewHeight: 12, color: (i) => (c().correct[i] ? "#57e389" : "#ff6b6b"), name: (i) => `${c().side[i] < 0 ? "L" : "R"} ${c().contrast[i] * 100}%`,
          description: "Each trial: green correct, red error; the label is the stimulus side and contrast." }),
        // a tooltip for the trial under the pointer
        tooltip: (t) => { const i = trials.at(t); if (i < 0) return null; const x = c();
          return { title: `Trial ${i + 1}`, rows: [["side", x.side[i] < 0 ? "left" : "right"], ["contrast", `${x.contrast[i] * 100}%`], ["outcome", x.correct[i] ? "correct" : "error"]] }; } },
      eventsLane("stim", "Stimulus", stimOn, { color: "#ffd36b", height: 12, overviewHeight: 0, description: "Stimulus onsets." }),
      { ...eventsLane("licks", "Licks", licks, { color: "#ff7fa0", height: 12, overviewHeight: 10, description: "Lick times; the overview shows their rate." }),
        tooltip: (t, v) => { const i = nearest(licks.times, t, 3 * secondsPerPixel(v)); return i < 0 ? null : { title: "Lick", rows: [["at", fmtTime(licks.times[i], 3)]] }; } },
      seriesLane("pupil", "Pupil", pupil, { color: "#7fd8ff", height: 30, overviewHeight: 14, description: "A small series, loaded whole." }),
      chunkedSeriesLane("wheel", "Wheel", wheel, { color: "#9cc2ff", height: 46, overviewHeight: 16, minSpan: 5, keepResident: true,
        description: "A long 1 kHz signal streamed in 10 s chunks around the view; the overview fills in as chunks arrive." }),
    ];
  }, []);
  return (
    <div className="g-col">
      <Transport />
      <Timeline lanes={lanes} span={30} />
    </div>
  );
}
