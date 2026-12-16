// Canvas 2D plots that take plain arrays and fill their container's width: TimePlot (with a live
// playhead: click it to seek), Histogram, Bars, Scatter (click a point), Heatmap. For anything else,
// CanvasPlot gives you a sized canvas and a draw function.
import { useMemo, useState } from "react";
import { useClock, useResource } from "@figlets/lib1/core";
import { TimePlot, Histogram, Bars, Scatter, Heatmap, CanvasPlot, label } from "@figlets/lib1/plots";
import { Transport } from "@figlets/lib1/timeline";
import { useSynthRange, units, trials, DURATION } from "../synth";

export const meta = { title: "Plots", pkg: "plots", blurb: "Population firing rate with a playhead (play it), inter-spike intervals, rate per unit, a scatter of two unit properties (click a point), and a rate heatmap. All from the synthetic units." };

export default function PlotsView() {
  useSynthRange();
  const clock = useClock();
  const [picked, setPicked] = useState(0);
  const tr = useResource(trials);   // loads the trials; re-renders when they arrive
  const rate = useMemo(() => {   // population rate in 1 s bins
    const r = new Float32Array(DURATION);
    for (const u of units) for (const t of u.spikes) r[Math.floor(t)] += 1 / units.length;
    return r;
  }, []);
  const isi = useMemo(() => { const s = units[picked].spikes; return Float64Array.from(s.slice(1), (t, i) => Math.log10((t - s[i]) * 1000)); }, [picked]);
  const heat = useMemo(() => {   // each unit's rate in 10 s bins
    const nb = DURATION / 10, m = new Float64Array(units.length * nb);
    units.forEach((u, r) => { for (const t of u.spikes) m[r * nb + Math.floor(t / 10)]++; });
    return { m, nb };
  }, []);
  const cv = units.map((u) => { const d = Array.from(u.spikes.slice(1), (t, i) => t - u.spikes[i]); const mu = d.reduce((a, b) => a + b, 0) / d.length; return Math.sqrt(d.reduce((a, b) => a + (b - mu) ** 2, 0) / d.length) / mu; });
  return (
    <div className="g-col">
      <Transport />
      <div className="g-box"><h3>TimePlot: population rate (Hz per unit), live playhead; click to seek</h3>
        <div onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); clock.seek(((e.clientX - r.left) / r.width) * DURATION); }}><TimePlot v={rate} t0={0} dt={1} height={80} unit=" Hz" /></div></div>
      <div className="g-grid">
        <div className="g-box"><h3>Histogram: inter-spike intervals of {units[picked].name} (log₁₀ ms)</h3><Histogram values={isi} nBins={50} range={[0, 3.5]} color={units[picked].color} /></div>
        <div className="g-box"><h3>Bars: mean rate per unit</h3><Bars values={units.map((u) => u.rate)} left="unit 1" right="unit 12" marks={[(picked + 0.5) / units.length]} /></div>
        <div className="g-box"><h3>Scatter: rate vs. irregularity (CV of ISIs); click a point</h3>
          <Scatter x={units.map((u) => u.rate)} y={cv} colors={units.map((u) => u.color)} highlight={new Set([picked])} xLabel="rate (Hz)" yLabel="CV" onPick={setPicked} />
          <div className="g-note">{units[picked].name}: {units[picked].kind}</div></div>
        <div className="g-box"><h3>Heatmap: each unit's rate in 10 s bins (rows scaled to their peak)</h3><Heatmap data={heat.m} rows={units.length} cols={heat.nb} height={140} /></div>
        <div className="g-box"><h3>CanvasPlot: your own drawing (trial contrasts over the session)</h3>
          <CanvasPlot height={90} deps={[tr.ready]} draw={(g, w, h) => {
            if (!tr.ready) { label(g, "loading…", 4, 14); return; }
            const c = trials.cols;
            for (let i = 0; i < trials.length; i++) { g.fillStyle = c.side[i] < 0 ? "#5ec2ff" : "#ff9a5e"; const y = h - 6 - c.contrast[i] * (h - 14); g.fillRect((trials.start[i] / DURATION) * w, y, 3, 3); }
            label(g, "contrast (blue left, orange right)", 4, 10);
          }} /></div>
      </div>
    </div>
  );
}
