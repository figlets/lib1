// Canvas 2D plots. <CanvasPlot> handles sizing (its container's width, a fixed height), device pixel
// ratio and redraws; the plots below are built on it and take plain arrays, so they work with any
// data. `live` plots redraw every frame from the shared clock (e.g. to move a playhead).
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useClockFrame, divergingRgb, sequentialRgb, type FrameContext } from "../core/index";
import { correlogram, psth, alignedRows, histogram, quantileRange, alignedCounts, trialMean, smooth } from "./stats";

export const PLOT = { text: "#6f7b8c", grid: "rgba(255,255,255,0.08)", now: "#ffd36b", font: "10px Inter, system-ui, sans-serif", color: "#7fb2ff" };
export type Draw = (g: CanvasRenderingContext2D, w: number, h: number, f?: FrameContext) => void;

/**
 * A canvas `height` px tall spanning its container. `draw` runs when `deps` change, on resize, and
 * (if `live`) every frame with the clock's FrameContext.
 */
export function CanvasPlot({ draw, height = 80, deps = [], live = false, className, style, onClick, title }: {
  draw: Draw; height?: number; deps?: unknown[]; live?: boolean; className?: string; style?: CSSProperties;
  onClick?: (x: number, y: number, w: number, h: number) => void; title?: string;
}) {
  const cv = useRef<HTMLCanvasElement>(null), [w, setW] = useState(0), drawRef = useRef(draw);
  drawRef.current = draw;
  useEffect(() => {
    const el = cv.current!.parentElement!;
    const ro = new ResizeObserver(() => setW(Math.max(10, Math.floor(el.clientWidth))));
    ro.observe(el); setW(Math.max(10, Math.floor(el.clientWidth)));
    return () => ro.disconnect();
  }, []);
  const paint = (f?: FrameContext) => {
    const c = cv.current; if (!c || !w) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(height * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(height * dpr); }
    const g = c.getContext("2d")!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, height);
    drawRef.current(g, w, height, f);
  };
  useEffect(() => { paint(); }, [w, height, ...deps]);
  useClockFrame((f) => { if (live) paint(f); }, 60);
  return <canvas ref={cv} className={className} title={title} style={{ display: "block", width: "100%", height, ...style }}
    onClick={onClick ? (e) => { const r = e.currentTarget.getBoundingClientRect(); onClick(e.clientX - r.left, e.clientY - r.top, r.width, r.height); } : undefined} />;
}

/** small corner label */
export function label(g: CanvasRenderingContext2D, text: string, x: number, y: number, align: CanvasTextAlign = "left", color = PLOT.text) {
  g.fillStyle = color; g.font = PLOT.font; g.textAlign = align; g.textBaseline = "top"; g.fillText(text, x, y);
}
/** "loading…" / "no data" in the middle-left */
export function note(g: CanvasRenderingContext2D, text: string, h: number) {
  g.fillStyle = "#5d6878"; g.font = "10.5px Inter, system-ui"; g.textAlign = "left"; g.textBaseline = "middle"; g.fillText(text, 6, h / 2);
}

/** Bars (e.g. a histogram or a PSTH); `marks` draws vertical lines at fractions of the width (0.5 = centre). */
export function Bars({ values, height = 70, color = PLOT.color, marks = [], shade, left, right, empty = "no data" }: {
  values: ArrayLike<number> | null; height?: number; color?: string; marks?: number[]; shade?: [number, number]; left?: string; right?: string; empty?: string;
}) {
  return <CanvasPlot height={height} deps={[values, color, left, right, marks.join(), shade?.join()]} draw={(g, w, h) => {
    if (!values || !values.length) { note(g, empty, h); return; }
    const n = values.length, bw = w / n; let mx = 1e-12; for (let i = 0; i < n; i++) mx = Math.max(mx, values[i]);
    if (shade) { g.fillStyle = "rgba(255,107,107,0.12)"; g.fillRect(shade[0] * w, 0, (shade[1] - shade[0]) * w, h); }
    g.fillStyle = color; g.globalAlpha = 0.85;
    for (let k = 0; k < n; k++) { const hh = (values[k] / mx) * (h - 14); g.fillRect(k * bw + 0.25, h - hh, Math.max(1, bw - 0.5), hh); }
    g.globalAlpha = 1; g.fillStyle = "rgba(255,255,255,0.35)";
    for (const m of marks) g.fillRect(Math.round(m * w), 0, 1, h);
    if (left) label(g, left, 2, 1); if (right) label(g, right, w - 2, 1, "right");
  }} />;
}

/** Autocorrelogram (`b` omitted) or cross-correlogram of spike trains, with the refractory period shaded. */
export function Correlogram({ a, b, binS = 0.001, windowS = 0.05, refractoryS = 0.0015, color, height = 90 }: {
  a: ArrayLike<number> | null; b?: ArrayLike<number> | null; binS?: number; windowS?: number; refractoryS?: number; color?: string; height?: number;
}) {
  const cg = useMemo(() => (a && (b === undefined || b) ? correlogram(a, b ?? null, binS, windowS) : null), [a, b, binS, windowS]);
  const half = refractoryS / (2 * windowS);
  return <Bars values={cg} height={height} color={color} marks={[0.5]} shade={b ? undefined : [0.5 - half, 0.5 + half]}
    left={`−${windowS * 1000} ms`} right={`+${windowS * 1000} ms`} empty="reading spike times…" />;
}

/**
 * Spikes around events: a raster (a sample of up to `maxRows` events, spread through the list) over
 * a PSTH from all events, with peak and baseline rates. Both arrays sorted, in seconds.
 */
export function EventAligned({ spikes, events, window = 0.5, nBins = 50, maxRows = 150, color = PLOT.color, height = 110 }: {
  spikes: ArrayLike<number> | null; events: ArrayLike<number> | null; window?: number; nBins?: number; maxRows?: number; color?: string; height?: number;
}) {
  const { R, P, base, peak } = useMemo(() => {
    const ok = !!spikes && !!events && events.length > 0;
    if (!ok) return { R: null, P: null, base: 0, peak: 0 };
    const rows = Math.min(maxRows, events!.length), step = events!.length / Math.max(1, rows);
    const sample = Float64Array.from({ length: rows }, (_, r) => events![Math.floor(r * step)]);
    const P = psth(spikes!, events!, window, nBins), nb = Math.max(1, Math.floor(nBins / 5));
    return { R: alignedRows(spikes!, sample, window), P, base: P.rate.slice(0, nb).reduce((a, b) => a + b, 0) / nb, peak: Math.max(...P.rate) };
  }, [spikes, events, window, nBins, maxRows]);
  return (
    <div>
      <CanvasPlot height={height} deps={[R, color]} draw={(g, w, h) => {
        if (!R) { note(g, !spikes ? "reading spikes…" : events && !events.length ? "no events" : "loading events…", h); return; }
        const rh = h / R.length; g.fillStyle = color;
        R.forEach((row, r) => { for (const d of row) g.fillRect(((d + window) / (2 * window)) * w, r * rh, 1.2, Math.max(1, rh)); });
        g.fillStyle = "rgba(255,255,255,0.35)"; g.fillRect(w / 2, 0, 1, h);
        label(g, `${R.length < events!.length ? `${R.length} of ` : ""}${events!.length.toLocaleString()} events`, w - 3, 2, "right");
      }} />
      <Bars values={P?.rate ?? null} height={Math.round(height * 0.6)} color={color} marks={[0.5]} empty=""
        left={`−${window * 1000} ms`} right={P ? `peak ${peak.toFixed(1)} Hz · baseline ${base.toFixed(1)} Hz · +${window * 1000} ms` : ""} />
    </div>
  );
}

/**
 * Values over time with an optional moving playhead: `t` (sorted) and `v` arrays, or regular samples
 * `v` from `t0` every `dt`. `range` fixes the time span (default: the data's).
 */
export function TimePlot({ v, t, t0 = 0, dt = 1, range, color = PLOT.color, height = 60, playhead = true, fill = true, unit = "" }: {
  v: ArrayLike<number> | null; t?: ArrayLike<number>; t0?: number; dt?: number; range?: [number, number]; color?: string; height?: number; playhead?: boolean; fill?: boolean; unit?: string;
}) {
  return <CanvasPlot height={height} live={playhead} deps={[v, t, color, range]} draw={(g, w, h, f) => {
    if (!v || !v.length) { note(g, "no data", h); return; }
    const n = v.length, T = (i: number) => (t ? t[i] : t0 + i * dt);
    const [a, b] = range ?? [T(0), T(n - 1)], [lo, hi] = quantileRange(v, 0.001), span = hi - lo || 1;
    const X = (x: number) => ((x - a) / (b - a || 1)) * w, Y = (y: number) => h - 2 - ((y - lo) / span) * (h - 14);
    g.strokeStyle = color; g.fillStyle = color; g.lineWidth = 1;
    const bins = Math.max(1, Math.floor(w)), mn = new Float32Array(bins).fill(Infinity), mxv = new Float32Array(bins).fill(-Infinity);
    for (let i = 0; i < n; i++) { const k = Math.floor((X(T(i)) / w) * bins); if (k < 0 || k >= bins || v[i] !== v[i]) continue; if (v[i] < mn[k]) mn[k] = v[i]; if (v[i] > mxv[k]) mxv[k] = v[i]; }
    for (let k = 0; k < bins; k++) {
      if (mn[k] === Infinity) continue;
      if (fill) { g.globalAlpha = 0.85; g.fillRect(k, Y(mxv[k]), 1, Math.max(1, h - 2 - Y(mxv[k]))); g.globalAlpha = 1; }
      else g.fillRect(k, Y(mxv[k]), 1, Math.max(1, Y(mn[k]) - Y(mxv[k])));
    }
    label(g, `${hi.toPrecision(3)}${unit}`, w - 3, 1, "right");
    if (playhead && f && f.t >= a && f.t <= b) { g.fillStyle = PLOT.now; g.fillRect(Math.round(X(f.t)), 0, 1, h); }
  }} />;
}

/** A histogram of values (robust range by default). */
export function Histogram({ values, nBins = 40, range, color, height = 70, unit = "" }: { values: ArrayLike<number> | null; nBins?: number; range?: [number, number]; color?: string; height?: number; unit?: string }) {
  const [lo, hi] = range ?? (values ? quantileRange(values) : [0, 1]);
  return <Bars values={values ? histogram(values, nBins, lo, hi) : null} color={color} height={height} left={`${lo.toPrecision(3)}${unit}`} right={`${hi.toPrecision(3)}${unit}`} />;
}

/** Points (x, y), optionally coloured per point, with a highlighted subset. */
export function Scatter({ x, y, colors, highlight, height = 160, color = PLOT.color, xLabel = "", yLabel = "", onPick }: {
  x: ArrayLike<number>; y: ArrayLike<number>; colors?: string[]; highlight?: Set<number>; height?: number; color?: string; xLabel?: string; yLabel?: string; onPick?: (i: number) => void;
}) {
  const [xl, xh] = quantileRange(x, 0), [yl, yh] = quantileRange(y, 0);
  const X = (v: number, w: number) => 6 + ((v - xl) / (xh - xl || 1)) * (w - 12), Y = (v: number, h: number) => h - 14 - ((v - yl) / (yh - yl || 1)) * (h - 26);
  return <CanvasPlot height={height} deps={[x, y, colors, highlight]} draw={(g, w, h) => {
    for (let i = 0; i < x.length; i++) {
      const on = highlight?.has(i);
      g.fillStyle = colors?.[i] ?? color; g.globalAlpha = highlight && !on ? 0.35 : 0.9;
      const r = on ? 3.5 : 2; g.beginPath(); g.arc(X(x[i], w), Y(y[i], h), r, 0, Math.PI * 2); g.fill();
      if (on) { g.strokeStyle = "#fff"; g.globalAlpha = 1; g.stroke(); }
    }
    g.globalAlpha = 1; label(g, xLabel, w / 2, h - 11, "center"); label(g, yLabel, 4, 1);
  }} onClick={onPick ? (px, py, w, h) => {
    let best = -1, bd = 64;
    for (let i = 0; i < x.length; i++) { const d = (X(x[i], w) - px) ** 2 + (Y(y[i], h) - py) ** 2; if (d < bd) { bd = d; best = i; } }
    if (best >= 0) onPick(best);
  } : undefined} />;
}

/**
 * A matrix as an image (rows × cols, row-major). By default each row is scaled to its own max; with
 * `global` to the whole matrix's; with `range` to [lo, hi]. `diverging` maps values symmetric about 0
 * (blue below, orange above; NaN dark). `rowColors` draws a strip on the left (e.g. regions), `xMarks`
 * vertical lines at fractions of the width, `highlight` outlines one row, `onPickRow` reports clicks.
 */
export function Heatmap({ data, rows, cols, height = 120, global = false, color = [127, 178, 255], range, diverging = false, rowColors, xMarks = [], highlight = -1, onPickRow }: {
  data: ArrayLike<number> | null; rows: number; cols: number; height?: number; global?: boolean; color?: [number, number, number];
  range?: [number, number]; diverging?: boolean; rowColors?: string[]; xMarks?: number[]; highlight?: number; onPickRow?: (row: number) => void;
}) {
  const strip = rowColors ? 6 : 0;
  return <CanvasPlot height={height} deps={[data, rows, cols, global, range?.join(), diverging, rowColors, xMarks.join(), highlight]} draw={(g, w, h) => {
    if (!data || !rows || !cols) { note(g, "no data", h); return; }
    const img = g.createImageData(cols, rows); let gm = 1e-12; if (global && !range) for (let i = 0; i < data.length; i++) if (Math.abs(data[i]) > gm) gm = Math.abs(data[i]);
    for (let r = 0; r < rows; r++) {
      let m = gm; if (!global && !range) { m = 1e-12; for (let c = 0; c < cols; c++) m = Math.max(m, Math.abs(data[r * cols + c])); }
      for (let c = 0; c < cols; c++) {
        const v = data[r * cols + c], o = 4 * (r * cols + c);
        let rgb: [number, number, number];
        if (v !== v) rgb = [20, 24, 30];
        else if (diverging) { const s = range ? Math.max(Math.abs(range[0]), Math.abs(range[1])) || 1 : m; rgb = divergingRgb(v / s); }
        else { const a = range ? (v - range[0]) / (range[1] - range[0] || 1) : v / m, f = Math.max(0, Math.min(1, a)); rgb = [color[0] * f, color[1] * f, color[2] * f]; }
        img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2]; img.data[o + 3] = 255;
      }
    }
    const tmp = document.createElement("canvas"); tmp.width = cols; tmp.height = rows; tmp.getContext("2d")!.putImageData(img, 0, 0);
    g.imageSmoothingEnabled = false; g.drawImage(tmp, strip, 0, w - strip, h);
    const rh = h / rows;
    if (rowColors) for (let r = 0; r < rows; r++) { g.fillStyle = rowColors[r] ?? "#555"; g.fillRect(0, r * rh, strip - 1, Math.max(1, rh)); }
    g.fillStyle = "rgba(255,255,255,0.45)"; for (const x of xMarks) g.fillRect(strip + Math.round(x * (w - strip)), 0, 1, h);
    if (highlight >= 0 && highlight < rows) { g.strokeStyle = "#fff"; g.lineWidth = 1; g.strokeRect(0.5, highlight * rh + 0.5, w - 1, Math.max(2, rh) - 1); }
  }} onClick={onPickRow ? (_x, y, _w, h) => onPickRow(Math.min(rows - 1, Math.max(0, Math.floor((y / h) * rows)))) : undefined} />;
}

// ------------------------------------------------------------------ trial-aligned plots

/** One line of a PSTH plot: a mean per bin, optionally its standard error (a band), with a legend entry. */
export type Trace = { label: string; color: string; mean: ArrayLike<number>; sem?: ArrayLike<number>; n?: number; dashed?: boolean };

/** About 4–6 round tick values covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, target = 5): number[] {
  const span = hi - lo; if (!(span > 0)) return [lo];
  const raw = span / target, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

/**
 * Lines (mean ± SEM bands) over time around an event: bin i covers [t0 + i·binS, t0 + (i+1)·binS)
 * seconds. Axes with round ticks; `marks` are vertical lines at times (default the event, 0); the
 * legend lists the traces (with n). `yRange` fixes the y axis (e.g. to compare small multiples);
 * `zero` draws a horizontal line at 0 (e.g. for baseline-subtracted rates). With many traces the
 * bands are left out (`bands`) so the lines stay readable.
 */
export function PsthLines({ traces, t0, binS, height = 130, unit = "Hz", marks = [0], yRange, zero = false, legend = true, title, bands = traces.length <= 4, onPickTime }: {
  traces: Trace[]; t0: number; binS: number; height?: number; unit?: string; marks?: number[]; yRange?: [number, number]; zero?: boolean;
  legend?: boolean; title?: string; /** draw the SEM bands (default: up to 4 traces) */ bands?: boolean; onPickTime?: (t: number) => void;
}) {
  const nb = Math.max(0, ...traces.map((t) => t.mean.length)), t1 = t0 + nb * binS;
  const [lo, hi] = useMemo(() => {
    if (yRange) return yRange;
    let a = Infinity, b = -Infinity;
    for (const t of traces) for (let i = 0; i < t.mean.length; i++) { const m = t.mean[i], e = t.sem?.[i] ?? 0; if (m !== m) continue; a = Math.min(a, m - e); b = Math.max(b, m + e); }
    if (a === Infinity) return [0, 1] as [number, number];
    if (unit === "Hz" && !zero) a = Math.min(0, a);
    const pad = (b - a) * 0.05 || 1; return [a === 0 ? 0 : a - pad, b + pad] as [number, number];
  }, [traces, yRange?.join(), unit, zero]);
  const L = 34, B = 14, T = title ? 13 : 4;
  return (
    <div>
      <CanvasPlot height={height} deps={[traces, lo, hi, t0, binS, marks.join(), title, bands]} draw={(g, w, h) => {
        if (!nb) { note(g, "no data", h); return; }
        const pw = w - L - 4, ph = h - B - T;
        const X = (t: number) => L + ((t - t0) / (t1 - t0)) * pw, Y = (v: number) => T + ph - ((v - lo) / (hi - lo || 1)) * ph;
        g.font = PLOT.font; g.fillStyle = PLOT.text;
        for (const v of niceTicks(lo, hi, Math.max(2, Math.floor(ph / 28)))) { const y = Math.round(Y(v)); g.fillStyle = PLOT.grid; g.fillRect(L, y, pw, 1); g.fillStyle = PLOT.text; g.textAlign = "right"; g.textBaseline = "middle"; g.fillText(+v.toPrecision(3) + "", L - 4, y); }
        for (const v of niceTicks(t0, t1, Math.max(2, Math.floor(pw / 60)))) { const x = Math.round(X(v)); g.fillStyle = PLOT.grid; g.fillRect(x, T, 1, ph); g.fillStyle = PLOT.text; g.textAlign = "center"; g.textBaseline = "top"; g.fillText(`${+v.toFixed(3)}`, x, T + ph + 2); }
        g.textAlign = "left"; g.textBaseline = "top"; g.fillText(unit, 2, T);
        if (title) { g.fillStyle = "#c9d4e0"; g.font = "600 10.5px Inter, system-ui"; g.fillText(title, L, 0); g.font = PLOT.font; }
        if (zero && lo < 0 && hi > 0) { g.fillStyle = "rgba(255,255,255,0.3)"; g.fillRect(L, Math.round(Y(0)), pw, 1); }
        g.fillStyle = "rgba(255,255,255,0.45)"; for (const m of marks) if (m >= t0 && m <= t1) g.fillRect(Math.round(X(m)), T, 1, ph);
        g.save(); g.beginPath(); g.rect(L, T, pw, ph); g.clip();
        const xc = (i: number) => X(t0 + (i + 0.5) * binS);
        for (const t of traces) if (t.sem && bands) {
          g.fillStyle = t.color; g.globalAlpha = 0.18; g.beginPath(); let started = false;
          for (let i = 0; i < t.mean.length; i++) { const m = t.mean[i]; if (m !== m) continue; const y = Y(m + t.sem[i]); if (!started) { g.moveTo(xc(i), y); started = true; } else g.lineTo(xc(i), y); }
          for (let i = t.mean.length - 1; i >= 0; i--) { const m = t.mean[i]; if (m !== m) continue; g.lineTo(xc(i), Y(m - t.sem[i])); }
          g.closePath(); g.fill(); g.globalAlpha = 1;
        }
        for (const t of traces) {
          g.strokeStyle = t.color; g.lineWidth = 1.5; g.setLineDash(t.dashed ? [4, 3] : []); g.beginPath(); let pen = false;
          for (let i = 0; i < t.mean.length; i++) { const m = t.mean[i]; if (m !== m) { pen = false; continue; } if (!pen) { g.moveTo(xc(i), Y(m)); pen = true; } else g.lineTo(xc(i), Y(m)); }
          g.stroke();
        }
        g.setLineDash([]); g.restore();
      }} onClick={onPickTime ? (x, _y, w) => onPickTime(t0 + ((x - L) / (w - L - 4)) * (t1 - t0)) : undefined} />
      {legend && traces.length > 1 && <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 10px", fontSize: 10.5, color: PLOT.text, paddingLeft: L }}>
        {traces.map((t) => <span key={t.label} style={{ whiteSpace: "nowrap" }}><span style={{ display: "inline-block", width: 10, height: 2, background: t.color, verticalAlign: "middle", marginRight: 4 }} />{t.label}{t.n != null ? ` (${t.n})` : ""}</span>)}
      </div>}
    </div>
  );
}

/** A group of trials for SplitAligned and the trial analyses: a label, a colour and trial indices. */
export type TrialGroupLike = { label: string; color: string; trials: ArrayLike<number> };

/**
 * One spike train around a per-trial event, split into groups of trials: a raster (rows grouped and
 * coloured by group; up to `maxRows`, sampled evenly within each group) over a PSTH per group (mean ±
 * SEM across trials, Gaussian-smoothed by `smoothBins`). `events` holds one time per trial (NaN: no
 * event, left out). Window [pre, post] in seconds (pre negative).
 */
export function SplitAligned({ spikes, events, groups, window, binS = 0.02, smoothBins = 1, maxRows = 160, height = 110, marks = [0] }: {
  spikes: ArrayLike<number> | null; events: ArrayLike<number> | null; groups: TrialGroupLike[]; window: [number, number];
  binS?: number; smoothBins?: number; maxRows?: number; height?: number; marks?: number[];
}) {
  const [pre, post] = window;
  const res = useMemo(() => {
    if (!spikes || !events) return null;
    const valid = groups.map((gr) => Array.from(gr.trials).filter((k) => events[k] === events[k]));
    const total = valid.reduce((a, v) => a + v.length, 0); if (!total) return { rows: [], traces: [] as Trace[] };
    const rows: { color: string; d: Float64Array; sep: boolean }[] = [];
    valid.forEach((v, gi) => {
      const take = Math.max(v.length ? 1 : 0, Math.round((v.length / total) * Math.min(maxRows, total))), step = v.length / Math.max(1, take);
      const ev = Float64Array.from({ length: take }, (_, r) => events[v[Math.floor(r * step)]]);
      alignedRowsWindow(spikes, ev, pre, post).forEach((d, r) => rows.push({ color: groups[gi].color, d, sep: r === 0 && rows.length > 0 }));
    });
    const { counts, nBins } = alignedCounts(spikes, events, pre, post, binS);
    const traces = groups.map((gr, gi) => { const m = trialMean(counts, nBins, binS, valid[gi]); return { label: gr.label, color: gr.color, mean: smooth(m.mean, smoothBins), sem: smooth(m.sem, smoothBins), n: m.n }; });
    return { rows, traces };
  }, [spikes, events, groups, pre, post, binS, smoothBins, maxRows]);
  return (
    <div>
      <CanvasPlot height={height} deps={[res]} draw={(g, w, h) => {
        if (!res) { note(g, !spikes ? "reading spikes…" : "loading trials…", h); return; }
        if (!res.rows.length) { note(g, "no trials", h); return; }
        const L = 34, pw = w - L - 4, rh = h / res.rows.length, X = (d: number) => L + ((d - pre) / (post - pre)) * pw;
        res.rows.forEach((r, i) => {
          if (r.sep) { g.fillStyle = "rgba(255,255,255,0.25)"; g.fillRect(L, i * rh, pw, 1); }
          g.fillStyle = r.color; g.fillRect(L - 5, i * rh, 3, Math.max(1, rh));
          for (const d of r.d) g.fillRect(X(d), i * rh, 1.2, Math.max(1, rh));
        });
        g.fillStyle = "rgba(255,255,255,0.4)"; for (const m of marks) g.fillRect(Math.round(X(m)), 0, 1, h);
        label(g, `${res.rows.length} trials shown`, w - 3, 2, "right");
      }} />
      {res && res.traces.length > 0 && <PsthLines traces={res.traces} t0={pre} binS={binS} marks={marks} height={Math.round(height * 0.95)} />}
    </div>
  );
}

/** spike times relative to each event within [e + pre, e + post) */
function alignedRowsWindow(spikes: ArrayLike<number>, events: ArrayLike<number>, pre: number, post: number): Float64Array[] {
  return Array.from(events, (e) => {
    let lo = 0, hi = spikes.length; while (lo < hi) { const m = (lo + hi) >> 1; if (spikes[m] < e + pre) lo = m + 1; else hi = m; }
    const out: number[] = []; for (let i = lo; i < spikes.length && spikes[i] < e + post; i++) out.push(spikes[i] - e);
    return Float64Array.from(out);
  });
}

// ------------------------------------------------------------------ rasters with one row per trial (or unit)

/**
 * One row of a RowRaster: spike times (in the raster's x units), colours, marks (short bars at the
 * row's own events), and `group`: consecutive rows with the same group get one label in the left margin.
 */
/**
 * A row of a RowRaster: spike times as ticks, and/or `heat`: values in [0, 1] in equal bins spanning
 * the raster's range, drawn as a colour strip (e.g. a population's rate, too dense for ticks).
 */
export type RasterRow = { times: ArrayLike<number>; heat?: ArrayLike<number>; color?: string; strip?: string; marks?: { t: number; color: string }[]; sep?: boolean; title?: string; group?: string };
/** A vertical line across every row, with an optional label at the top. */
export type RasterMark = { t: number; color: string; label?: string };

/**
 * A raster with one row per item (every trial of a unit, or every unit in a trial): each spike a
 * tick at its x in `range`, an optional colour strip per row, per-row marks (short bars at the row's
 * own events), lines across all rows, separators between groups. Its height grows with the rows
 * (`rowHeight` px each), so put it in a scrolling box. Rows with a `group` get group labels in a
 * left margin (`groupWidth` px; a group too short for its label gets only its bracket, the label is in
 * the hover text). `axis` (a unit, e.g. "s from stimulus onset") adds a time axis that sticks to the
 * bottom of the scrolling box. `overlay` draws on top every frame (e.g. the playhead); `onPick(row, x)`
 * reports clicks; hovering shows the row's `title`.
 */
export function RowRaster({ rows, range, rowHeight = 3, minHeight = 100, color = PLOT.color, marks = [], highlight = -1, groupWidth = 84, axis, overlay, onPick, empty = "no rows" }: {
  rows: RasterRow[]; range: [number, number]; rowHeight?: number; minHeight?: number; color?: string; marks?: RasterMark[]; highlight?: number; groupWidth?: number; axis?: string;
  overlay?: (g: CanvasRenderingContext2D, X: (t: number) => number, rowY: (r: number) => number, rowH: number, f?: FrameContext) => void;
  onPick?: (row: number, x: number) => void; empty?: string;
}) {
  const hasGroups = rows.some((r) => r.group), G = hasGroups ? groupWidth : 0;
  const [a, b] = range, hasStrip = rows.some((r) => r.strip), L = G + (hasStrip ? 6 : 0), nLab = marks.filter((m) => m.label).length, top = nLab > 1 ? 24 : nLab ? 12 : 0;
  const height = Math.max(minHeight, top + rows.length * rowHeight);
  const geom = (w: number) => {
    const rh = rows.length ? (height - top) / rows.length : 1;
    return { rh, X: (t: number) => L + ((t - a) / (b - a || 1)) * (w - L), rowY: (r: number) => top + r * rh };
  };
  const [tip, setTip] = useState("");
  return (
    <div style={{ position: "relative" }} title={tip}
      onMouseMove={(e) => { const y = e.clientY - e.currentTarget.getBoundingClientRect().top - top, r = Math.floor((y / (height - top)) * rows.length); setTip(rows[r]?.title ?? rows[r]?.group ?? ""); }}>
      <CanvasPlot height={height} deps={[rows, a, b, marks, highlight, color]} draw={(g, w, h) => {
        if (!rows.length) { note(g, empty, Math.min(h, 60)); return; }
        const { rh, X, rowY } = geom(w), tickH = Math.max(1, rh > 3 ? rh - 1 : rh);
        // heat rows: one image (bins × rows), stretched over the plot without smoothing
        const nb = Math.max(0, ...rows.map((r) => r.heat?.length ?? 0));
        if (nb) {
          const img = new ImageData(nb, rows.length);
          rows.forEach((r, i) => { const v = r.heat; if (!v) return; for (let k = 0; k < v.length; k++) { const x = v[k]; if (!(x === x)) continue; const c = sequentialRgb(Math.max(0, Math.min(1, x))), o = 4 * (i * nb + k); img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255; } });
          const off = document.createElement("canvas"); off.width = nb; off.height = rows.length; off.getContext("2d")!.putImageData(img, 0, 0);
          g.imageSmoothingEnabled = false; g.drawImage(off, X(a), top, X(b) - X(a), rowY(rows.length) - top); g.imageSmoothingEnabled = true;
        }
        if (highlight >= 0 && highlight < rows.length) { g.fillStyle = "rgba(127,178,255,0.22)"; g.fillRect(0, rowY(highlight), w, Math.max(2, rh)); }
        // labels left to right, each on the first of two lines where it doesn't overlap the previous one
        const ends = [-Infinity, -Infinity]; g.font = PLOT.font;
        for (const m of [...marks].sort((p, q) => p.t - q.t)) {
          const x = X(m.t); g.fillStyle = m.color; g.globalAlpha = 0.55; g.fillRect(Math.round(x), top, 1, h - top); g.globalAlpha = 1;
          if (!m.label) continue;
          const line = x + 2 > ends[0] ? 0 : x + 2 > ends[1] ? 1 : 0, tw = g.measureText(m.label).width;
          label(g, m.label, x + 2, line * 12, "left", m.color); g.fillStyle = m.color; g.fillRect(Math.round(x), line * 12, 1, top - line * 12);
          ends[line] = x + 2 + tw + 6;
        }
        rows.forEach((r, i) => {
          const y = rowY(i);
          if (r.sep && i) { g.fillStyle = "rgba(255,255,255,0.3)"; g.fillRect(L, y, w - L, 1); }
          if (r.strip) { g.fillStyle = r.strip; g.fillRect(G, y, 5, Math.max(1, rh)); }
          if (r.marks) for (const m of r.marks) { if (m.t < a || m.t > b) continue; g.fillStyle = m.color; g.fillRect(Math.round(X(m.t)) - 1, y, 3, Math.max(1, rh)); }
          g.fillStyle = r.color ?? color;
          for (let k = 0; k < r.times.length; k++) { const t = r.times[k]; if (t >= a && t < b) g.fillRect(X(t), y, 1.2, tickH); }
        });
        // group labels: one per run of rows with the same group, centred on it, with a bracket
        if (hasGroups) {
          g.font = PLOT.font; g.textAlign = "right"; g.textBaseline = "middle";
          for (let i = 0; i < rows.length;) {
            let j = i; while (j < rows.length && rows[j].group === rows[i].group) j++;
            const name = rows[i].group, c = rows[i].strip ?? rows[i].color ?? color, y0 = rowY(i), y1 = rowY(j);
            if (name) {
              g.fillStyle = c; g.fillRect(G - 4, y0 + 1, 2, Math.max(1, y1 - y0 - 2)); g.fillStyle = "#c9d4e0";
              if (y1 - y0 >= 9) {
                let s = name; while (s.length > 1 && g.measureText(s).width > G - 8) s = s.slice(0, -2) + "…";
                g.fillText(s, G - 6, Math.min(y1 - 6, Math.max(y0 + 6, (y0 + y1) / 2)));
              }
            }
            i = j;
          }
          g.textAlign = "left"; g.textBaseline = "alphabetic";
        }
      }} />
      {overlay && <CanvasPlot height={height} live deps={[rows, a, b]} style={{ position: "absolute", left: 0, top: 0, pointerEvents: "none" }}
        draw={(g, w, _h, f) => { const { rh, X, rowY } = geom(w); overlay(g, X, rowY, rh, f); }} />}
      {onPick && <div style={{ position: "absolute", inset: 0, cursor: "pointer" }} onClick={(e) => {
        const R = e.currentTarget.getBoundingClientRect(), x = e.clientX - R.left, y = e.clientY - R.top - top;
        const r = Math.floor((y / (height - top)) * rows.length); if (r < 0 || r >= rows.length) return;
        if (x < L) return;   // the group labels
        onPick(r, a + ((x - L) / (R.width - L)) * (b - a));
      }} />}
      {axis && <div style={{ position: "sticky", bottom: 0, background: "var(--fg-panel-solid, #0d1118)" }}><TimeAxis range={range} strip={L} unit={axis} /></div>}
    </div>
  );
}

/** A time axis (round ticks) to put under a RowRaster with the same range and strip. */
export function TimeAxis({ range, strip = 0, unit = "s", format }: { range: [number, number]; strip?: number; unit?: string; format?: (t: number) => string }) {
  return <CanvasPlot height={14} deps={[range[0], range[1], strip]} draw={(g, w) => {
    const [a, b] = range, X = (t: number) => strip + ((t - a) / (b - a || 1)) * (w - strip);
    g.font = PLOT.font; g.fillStyle = PLOT.text; g.textBaseline = "top";
    const uw = g.measureText(unit).width;   // tick labels that would run into the unit text are left out
    for (const v of niceTicks(a, b, Math.max(2, Math.floor(w / 70)))) {
      const x = X(v), t = format ? format(v) : `${+v.toFixed(3)}`; g.fillRect(Math.round(x), 0, 1, 3);
      if (x + g.measureText(t).width / 2 < w - uw - 8) { g.textAlign = "center"; g.fillText(t, x, 3); }
    }
    g.textAlign = "right"; g.fillText(unit, w - 1, 3);
  }} />;
}

/** A point of a DotStrip: its value, an optional interval, and what hovering it says. */
export type StripPoint = { x: number; lo?: number; hi?: number; id: string | number; title?: string };
export type StripRow = { label: string; color: string; points: StripPoint[] };

/**
 * The spread of a value across items, one row per measure: a dot per item (jittered vertically so
 * they don't hide each other), its interval as a thin line, the median as a tick with the
 * interquartile range as a bar. E.g. each session's fraction of selective units, per test, with
 * binomial intervals. `marks` draws labelled vertical lines (e.g. chance); `highlight` rings the
 * items with that id; hover shows a point's title; `onPick(id, row)` on click.
 */
export function DotStrip({ rows, range, marks = [], rowHeight = 30, labelWidth = 96, highlight, fmt = (x) => `${+x.toFixed(2)}`, onPick, empty = "no data" }: {
  rows: StripRow[]; range?: [number, number]; marks?: { x: number; label?: string; color?: string }[]; rowHeight?: number; labelWidth?: number;
  highlight?: string | number | null; fmt?: (x: number) => string; onPick?: (id: string | number, row: number) => void; empty?: string;
}) {
  const height = rows.length * rowHeight + 18;
  const [lo, hi] = useMemo(() => {
    if (range) return range;
    let a = Infinity, b = -Infinity;
    for (const r of rows) for (const p of r.points) { a = Math.min(a, p.lo ?? p.x); b = Math.max(b, p.hi ?? p.x); }
    for (const m of marks) { a = Math.min(a, m.x); b = Math.max(b, m.x); }
    return a === Infinity ? [0, 1] as [number, number] : [Math.min(0, a), b + (b - a) * 0.05 || 1] as [number, number];
  }, [rows, range?.join(), marks]);
  // deterministic jitter in [−0.3, 0.3] of a row
  const jit = (i: number) => (((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1 - 0.5) * 0.6;
  const geom = (w: number) => ({ X: (v: number) => labelWidth + ((v - lo) / (hi - lo || 1)) * (w - labelWidth - 8), Y: (r: number, i: number) => r * rowHeight + rowHeight / 2 + jit(i) * rowHeight });
  const wRef = useRef(0);
  const pick = (px: number, py: number) => {
    const { X, Y } = geom(wRef.current); let best: { id: string | number; row: number; title?: string } | null = null, bd = 49;
    rows.forEach((r, ri) => r.points.forEach((p, i) => { const d = (X(p.x) - px) ** 2 + (Y(ri, i) - py) ** 2; if (d < bd) { bd = d; best = { id: p.id, row: ri, title: p.title }; } }));
    return best as { id: string | number; row: number; title?: string } | null;
  };
  const [tip, setTip] = useState("");
  return (
    <div title={tip} onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setTip(pick(e.clientX - r.left, e.clientY - r.top)?.title ?? ""); }} style={{ cursor: onPick ? "pointer" : undefined }}>
      <CanvasPlot height={height} deps={[rows, lo, hi, highlight, marks]} onClick={onPick ? (x, y) => { const b = pick(x, y); if (b) onPick(b.id, b.row); } : undefined} draw={(g, w, h) => {
        wRef.current = w;
        if (!rows.some((r) => r.points.length)) { note(g, empty, h); return; }
        const { X, Y } = geom(w), ph = h - 18;
        // axis
        g.strokeStyle = PLOT.grid; g.lineWidth = 1;
        // tick labels that would run into a mark's label are left out
        const taken = marks.filter((m) => m.label).map((m) => [X(m.x), X(m.x) + 6 + g.measureText(m.label!).width] as const);
        for (const t of niceTicks(lo, hi, 5)) {
          const x = Math.round(X(t)) + 0.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, ph); g.stroke();
          const tw = g.measureText(fmt(t)).width / 2 + 3;
          if (!taken.some(([a, b]) => x + tw > a && x - tw < b)) label(g, fmt(t), x, ph + 4, "center");
        }
        for (const m of marks) { const x = Math.round(X(m.x)) + 0.5; g.strokeStyle = m.color ?? "#c9d4e0"; g.globalAlpha = 0.6; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, ph); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; if (m.label) label(g, m.label, x + 3, ph + 4, "left", m.color ?? "#c9d4e0"); }
        rows.forEach((r, ri) => {
          const yc = ri * rowHeight + rowHeight / 2;
          g.fillStyle = r.color; g.font = PLOT.font; g.textAlign = "right"; g.textBaseline = "middle"; g.fillText(r.label, labelWidth - 8, yc);
          // intervals, then dots
          g.strokeStyle = r.color; g.globalAlpha = 0.28; g.lineWidth = 1;
          r.points.forEach((p, i) => { if (p.lo == null || p.hi == null) return; const y = Math.round(Y(ri, i)) + 0.5; g.beginPath(); g.moveTo(X(p.lo), y); g.lineTo(X(p.hi), y); g.stroke(); });
          g.globalAlpha = 0.85; g.fillStyle = r.color;
          r.points.forEach((p, i) => { g.beginPath(); g.arc(X(p.x), Y(ri, i), 2.6, 0, Math.PI * 2); g.fill(); });
          g.globalAlpha = 1;
          // median and interquartile range
          const xs = r.points.map((p) => p.x).filter((x) => x === x).sort((a, b) => a - b);
          if (xs.length >= 3) {
            const q = (f: number) => xs[Math.min(xs.length - 1, Math.max(0, Math.round(f * (xs.length - 1))))];
            g.fillStyle = "rgba(255,255,255,0.18)"; g.fillRect(X(q(0.25)), yc - 2, Math.max(1, X(q(0.75)) - X(q(0.25))), 4);
            g.fillStyle = "#fff"; g.fillRect(Math.round(X(q(0.5))) - 1, yc - rowHeight * 0.38, 2, rowHeight * 0.76);
          }
          if (highlight != null) r.points.forEach((p, i) => { if (p.id !== highlight) return; g.strokeStyle = "#fff"; g.lineWidth = 1.5; g.beginPath(); g.arc(X(p.x), Y(ri, i), 4.5, 0, Math.PI * 2); g.stroke(); });
        });
      }} />
    </div>
  );
}

/** An item of PairedLines: its value in each condition, and what hovering it says. */
export type PairedItem = { id: string | number; values: ArrayLike<number>; title?: string };

/**
 * One value per condition for many items (e.g. each session's decoding accuracy at low, middle and
 * high arousal): a faint line per item joining its conditions, the mean across items ± SEM in bold,
 * and an optional dashed reference (e.g. chance). Hover a line for its title; click to pick it.
 */
export function PairedLines({ labels, colors, items, range, reference, fitReference = true, height = 170, unit = "", fmt = (v) => `${+v.toFixed(2)}`, highlight, onPick, empty = "no data" }: {
  labels: string[]; colors?: string[]; items: PairedItem[]; range?: [number, number]; reference?: { value: number; label: string };
  /** stretch the axis to include the reference (false: draw it only if it falls within the data's range) */
  fitReference?: boolean;
  height?: number; unit?: string; fmt?: (v: number) => string; highlight?: string | number | null; onPick?: (id: string | number) => void; empty?: string;
}) {
  const C = labels.length;
  const [lo, hi] = useMemo(() => {
    if (range) return range;
    let a = Infinity, b = -Infinity;
    for (const it of items) for (let i = 0; i < C; i++) { const v = it.values[i]; if (v === v) { a = Math.min(a, v); b = Math.max(b, v); } }
    if (reference && fitReference) { a = Math.min(a, reference.value); b = Math.max(b, reference.value); }
    if (a === Infinity) return [0, 1] as [number, number];
    const pad = (b - a) * 0.08 || 0.05; return [a - pad, b + pad] as [number, number];
  }, [items, range?.join(), reference?.value, fitReference, C]);
  const L = 44, R = 44, T = 8, B = 20;
  const geom = (w: number, h: number) => ({ X: (i: number) => L + (C > 1 ? (i / (C - 1)) * (w - L - R) : (w - L - R) / 2), Y: (v: number) => T + (1 - (v - lo) / (hi - lo || 1)) * (h - T - B) });
  const wRef = useRef(0);
  const pick = (px: number, py: number) => {
    const { X, Y } = geom(wRef.current, height); let best: PairedItem | null = null, bd = 64;
    for (const it of items) for (let i = 0; i < C - 1; i++) {
      const v0 = it.values[i], v1 = it.values[i + 1]; if (!(v0 === v0 && v1 === v1)) continue;
      const x0 = X(i), x1 = X(i + 1); if (px < x0 - 4 || px > x1 + 4) continue;
      const f = Math.max(0, Math.min(1, (px - x0) / (x1 - x0))), y = Y(v0 + f * (v1 - v0)), d = (y - py) ** 2;
      if (d < bd) { bd = d; best = it; }
    }
    return best as PairedItem | null;
  };
  const [tip, setTip] = useState("");
  return (
    <div title={tip} style={{ cursor: onPick ? "pointer" : undefined }} onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setTip(pick(e.clientX - r.left, e.clientY - r.top)?.title ?? ""); }}>
      <CanvasPlot height={height} deps={[items, lo, hi, highlight, labels.join(), reference?.value]} onClick={onPick ? (x, y) => { const it = pick(x, y); if (it) onPick(it.id); } : undefined} draw={(g, w, h) => {
        wRef.current = w;
        if (!items.length || C < 1) { note(g, empty, h); return; }
        const { X, Y } = geom(w, h);
        g.font = PLOT.font; g.strokeStyle = PLOT.grid; g.lineWidth = 1;
        for (const t of niceTicks(lo, hi, 4)) { const y = Math.round(Y(t)) + 0.5; g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke(); label(g, fmt(t), L - 4, y - 5, "right"); }
        if (unit) label(g, unit, 2, 0);
        labels.forEach((s, i) => label(g, s, X(i), h - B + 5, "center", colors?.[i] ?? PLOT.text));
        if (reference && reference.value >= lo && reference.value <= hi) { const y = Math.round(Y(reference.value)) + 0.5; g.strokeStyle = "#c9d4e0"; g.globalAlpha = 0.6; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; label(g, reference.label, w - R, y - 12, "right", "#c9d4e0"); }
        // each item, faint
        for (const it of items) {
          const on = highlight != null && it.id === highlight;
          g.strokeStyle = on ? "#ffffff" : "rgba(160,180,210,0.35)"; g.lineWidth = on ? 2 : 1; g.beginPath(); let started = false;
          for (let i = 0; i < C; i++) { const v = it.values[i]; if (!(v === v)) { started = false; continue; } if (started) g.lineTo(X(i), Y(v)); else { g.moveTo(X(i), Y(v)); started = true; } }
          g.stroke();
          for (let i = 0; i < C; i++) { const v = it.values[i]; if (v === v) { g.fillStyle = on ? "#ffffff" : colors?.[i] ?? PLOT.color; g.globalAlpha = on ? 1 : 0.6; g.beginPath(); g.arc(X(i), Y(v), on ? 3 : 2, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1; } }
        }
        // the mean ± SEM
        const mean: number[] = [], sem: number[] = [];
        for (let i = 0; i < C; i++) { const xs = items.map((it) => it.values[i]).filter((v) => v === v); const m = xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length); mean.push(xs.length ? m : NaN); sem.push(xs.length > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1) / xs.length) : 0); }
        g.strokeStyle = "#ffd36b"; g.lineWidth = 2.5; g.beginPath();
        mean.forEach((m, i) => { if (m === m) { if (i) g.lineTo(X(i), Y(m)); else g.moveTo(X(i), Y(m)); } }); g.stroke();
        mean.forEach((m, i) => { if (!(m === m)) return; g.fillStyle = "#ffd36b"; g.fillRect(X(i) - 1, Y(m + sem[i]), 2, Y(m - sem[i]) - Y(m + sem[i])); g.beginPath(); g.arc(X(i), Y(m), 4, 0, Math.PI * 2); g.fill(); });
        g.lineWidth = 1;
      }} />
    </div>
  );
}
