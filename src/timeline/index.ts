// @figlets/lib1/timeline: a synchronized timeline (whole-session overview + zoomable detail that follows the
// playhead), transport controls, and ready-made lanes (series, chunked series, events, intervals,
// multi-channel signals). Write a custom Lane (draw + tooltip) for task-specific pictures.
export { Timeline, Transport, RATES } from "./react";
export { TimelineView, type Lane, type LaneView } from "./timeline-view";
export {
  seriesLane, chunkedSeriesLane, eventsLane, intervalsLane, channelsLane,
  drawEnvelope, robustRange, laneNote, visibleRange, nearest, secondsPerPixel,
} from "./lanes";
