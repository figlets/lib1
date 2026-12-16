// Ready-made timeline lanes for the core data types. Each draws in both the whole-session overview
// and the zoomed detail strip. Give them a description and tooltip (Lane fields) to explain the data;
// write a custom Lane only for task-specific pictures (e.g. trials).
import type { Lane, LaneView } from "./timeline-view";
import { bisectLeft, type Series, type ChunkedSeries, type ChunkedChannels, type Events, type Intervals } from "../core/index";

type LaneOpts = { height?: number; overviewHeight?: number } & Partial<Pick<Lane, "description" | "tooltip" | "settings" | "order">>;

/** [first, last) rows whose start may be visible in the view (one before, for intervals that started earlier) */
export function visibleRange(start: ArrayLike<number>, v: LaneView) { return [Math.max(0, bisectLeft(start, v.t0) - 1), bisectLeft(start, v.t1)]; }

/** index of the value in a sorted array nearest t within tol, or −1 */
export function nearest(a: ArrayLike<number>, t: number, tol: number) {
  const i = bisectLeft(a, t); let best = -1, d = tol;
  for (const j of [i - 1, i]) if (j >= 0 && j < a.length && Math.abs(a[j] - t) <= d) { d = Math.abs(a[j] - t); best = j; }
  return best;
}
/** seconds per pixel of a lane view (use for hover tolerances) */
export const secondsPerPixel = (v: LaneView) => (v.t1 - v.t0) / v.w;

/** Draw a min/max envelope (from Series.envelope / ChunkedSeries.envelope) scaled to [lo, hi]. */
export function drawEnvelope(g: CanvasRenderingContext2D, env: Float32Array, bins: number, v: LaneView, color: string, lo: number, hi: number) {
  const sy = (x: number) => v.h - 3 - ((x - lo) / (hi - lo || 1)) * (v.h - 6);
  g.fillStyle = color; g.strokeStyle = color;
  const bw = v.w / bins;
  g.beginPath();
  let pen = false;
  for (let b = 0; b < bins; b++) {
    const a = env[2 * b], c = env[2 * b + 1];
    if (a !== a) { pen = false; continue; }
    const x = b * bw, y0 = sy(c), y1 = sy(a);
    if (y1 - y0 < 1.2) { if (!pen) g.moveTo(x, (y0 + y1) / 2); else g.lineTo(x, (y0 + y1) / 2); pen = true; }
    else { g.fillRect(x, y0, Math.max(1, bw), y1 - y0); pen = false; g.moveTo(x, (y0 + y1) / 2); pen = true; }
  }
  g.lineWidth = 1.2; g.stroke(); g.lineWidth = 1;
}

/** Robust (1st–99th percentile) range of a data array, sampled. */
export function robustRange(d: Float32Array): [number, number] {
  const n = d.length, step = Math.max(1, Math.floor(n / 20000)), s: number[] = [];
  for (let i = 0; i < n; i += step) { const x = d[i]; if (x === x) s.push(x); }
  s.sort((a, b) => a - b);
  return s.length ? [s[Math.floor(s.length * 0.01)], s[Math.floor(s.length * 0.99)]] : [0, 1];
}

/** A small note drawn in a lane (e.g. "loading…"). */
export function laneNote(g: CanvasRenderingContext2D, v: LaneView, text: string, where: "left" | "right" = "left") {
  g.fillStyle = "#7f9ab8"; g.font = "10px Inter, system-ui"; g.textBaseline = where === "left" ? "middle" : "bottom"; g.textAlign = where;
  g.fillText(text, where === "left" ? 6 : v.w - 4, where === "left" ? v.h / 2 : v.h - 2);
  g.textAlign = "left";
}

/** A scalar Series (loaded whole) as an envelope; the detail strip shows the value at the playhead. */
export function seriesLane(id: string, label: string, s: Series, o: LaneOpts & { color: string; digits?: number }): Lane {
  let range: [number, number] | null = null;
  let ovCache: { w: number; env: Float32Array } | null = null;
  return {
    id, label, height: o.height ?? 30, overviewHeight: o.overviewHeight ?? 14, resources: [s], description: o.description, tooltip: o.tooltip, settings: o.settings, order: o.order,
    draw(g, v) {
      range ??= robustRange(s.data);
      const bins = Math.max(1, Math.floor(v.w / 1.5));
      let env: Float32Array;
      if (v.mode === "overview") {
        if (!ovCache || ovCache.w !== bins) ovCache = { w: bins, env: s.envelope(v.t0, v.t1, bins) };
        env = ovCache.env;
      } else env = s.envelope(v.t0, v.t1, bins);
      drawEnvelope(g, env, bins, v, o.color, range[0], range[1]);
      if (v.mode === "detail") {
        const val = s.value(v.now);
        if (val === val) { g.fillStyle = "#cfd8e3"; g.font = "10px Inter, system-ui"; g.textAlign = "right"; g.textBaseline = "top"; g.fillText(val.toFixed(o.digits ?? 1), v.w - 4, 2); g.textAlign = "left"; }
      }
    },
  };
}

/**
 * A long ChunkedSeries (loaded around the playhead). The overview fills in from per-chunk summaries
 * as chunks load; `detrendOverview` shows each segment's excursion around its centre (for signals
 * that drift, like a wheel's absolute angle). Chunks are fetched by whoever calls `W.want()` (usually a
 * layer, around the playhead); `keepResident` makes the lane itself fetch its detail span when that
 * fits in the chunk cache (for apps without such a layer).
 */
export function chunkedSeriesLane(id: string, label: string, W: ChunkedSeries, o: LaneOpts & { color: string; detrendOverview?: boolean; minSpan?: number; keepResident?: boolean }): Lane {
  return {
    id, label, height: o.height ?? 46, overviewHeight: o.overviewHeight ?? 16, resources: [W], description: o.description, tooltip: o.tooltip, settings: o.settings, order: o.order,
    draw(g, v) {
      const bins = Math.max(1, Math.floor(v.w / 1.5));
      if (v.mode === "overview") {
        const env = new Float32Array(bins * 2).fill(NaN), ov = W.overview, nb = W.overviewBins, dtb = W.chunk / 256 / W.fs;
        let lo = Infinity, hi = -Infinity;
        for (let k = 0; k < nb; k++) {
          const a = ov[2 * k], b = ov[2 * k + 1]; if (a !== a) continue;
          const t = W.t0 + k * dtb, bi = Math.floor(((t - v.t0) / (v.t1 - v.t0)) * bins); if (bi < 0 || bi >= bins) continue;
          const m = o.detrendOverview ? (a + b) / 2 : 0, ea = a - m, eb = b - m;
          if (!(env[2 * bi] <= ea)) env[2 * bi] = ea; if (!(env[2 * bi + 1] >= eb)) env[2 * bi + 1] = eb;
          lo = Math.min(lo, ea); hi = Math.max(hi, eb);
        }
        if (lo < hi) drawEnvelope(g, env, bins, v, o.color, lo, hi);
        else { g.fillStyle = "#5d6878"; g.font = "10px Inter, system-ui"; g.textBaseline = "middle"; g.fillText("loads around the playhead", 6, v.h / 2); }
        return;
      }
      if (o.keepResident && (v.t1 - v.t0) * W.fs <= W.chunk * Math.max(1, W.maxChunks - 2)) W.want(v.t0, v.t1);
      const env = W.envelope(v.t0, v.t1, bins);
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < env.length; i++) { const x = env[i]; if (x === x) { if (x < lo) lo = x; if (x > hi) hi = x; } }
      const half = (o.minSpan ?? 1) / 2;
      if (!(lo < hi)) { const val = W.value(v.now); lo = val - half; hi = val + half; }
      const pad = Math.max(0.3 * (o.minSpan ?? 1), (hi - lo) * 0.1);
      drawEnvelope(g, env, bins, v, o.color, lo - pad, hi + pad);
      if (W.pending()) laneNote(g, v, "loading…", "right");
    },
  };
}

/** Point events: ticks in the detail strip, a rate histogram in the overview. */
export function eventsLane(id: string, label: string, L: Events, o: LaneOpts & { color: string }): Lane {
  let hist: { bins: number; cnt: Float32Array; mx: number } | null = null;
  return {
    id, label, height: o.height ?? 16, overviewHeight: o.overviewHeight ?? 10, resources: [L], description: o.description, tooltip: o.tooltip, settings: o.settings, order: o.order,
    draw(g, v) {
      if (v.mode === "overview") {
        const bins = Math.floor(v.w / 2);
        if (!hist || hist.bins !== bins) {
          const cnt = new Float32Array(bins);
          for (const t of L.times) { const b = Math.floor(((t - v.t0) / (v.t1 - v.t0)) * bins); if (b >= 0 && b < bins) cnt[b]++; }
          let mx = 1; for (const c of cnt) if (c > mx) mx = c;
          hist = { bins, cnt, mx };
        }
        const { cnt, mx } = hist;
        g.fillStyle = o.color;
        for (let b = 0; b < bins; b++) if (cnt[b]) { const hh = (cnt[b] / mx) * (v.h - 2); g.fillRect(b * 2, v.h - 1 - hh, 2, hh); }
        return;
      }
      const [a, b] = L.range(v.t0, v.t1);
      g.strokeStyle = o.color; g.beginPath();
      for (let i = a; i < b; i++) { const x = Math.round(v.x(L.times[i])) + 0.5; g.moveTo(x, 3); g.lineTo(x, v.h - 3); }
      g.stroke();
    },
  };
}

/**
 * Intervals as coloured blocks (epochs, stimulus presentations, behavioural states…). `color` and
 * `name` take the row index; names are written inside blocks wide enough to hold them.
 */
export function intervalsLane<C extends Record<string, ArrayLike<any>>>(id: string, label: string, I: Intervals<C>,
  o: LaneOpts & { color: (i: number) => string; name?: (i: number) => string; alpha?: (i: number) => number }): Lane {
  return {
    id, label, height: o.height ?? 10, overviewHeight: o.overviewHeight ?? 10, resources: [I], description: o.description, settings: o.settings, order: o.order,
    tooltip: o.tooltip ?? ((t) => {
      const i = I.at(t); if (i < 0) return null;
      return { title: o.name?.(i) ?? label, color: o.color(i), rows: [["from", `${I.start[i].toFixed(2)} s to ${I.stop[i].toFixed(2)} s`]] };
    }),
    draw(g, v) {
      const [i0, i1] = visibleRange(I.start, v);
      for (let i = i0; i < Math.min(i1 + 1, I.length); i++) {
        const x0 = v.x(I.start[i]), x1 = v.x(I.stop[i]); if (x1 < 0 || x0 > v.w) continue;
        g.globalAlpha = o.alpha?.(i) ?? 1;
        g.fillStyle = o.color(i); g.fillRect(x0, 1, Math.max(1, x1 - x0), v.h - 2);
        g.globalAlpha = 1;
        const name = o.name?.(i);
        if (name && x1 - x0 > 60 && v.h >= 10) {
          g.fillStyle = "#dfe7f1"; g.font = "9.5px Inter, system-ui"; g.textBaseline = "middle"; g.textAlign = "left";
          g.fillText(name, Math.max(0, x0) + 4, v.h / 2);
        }
      }
    },
  };
}

/**
 * Stacked traces of a few channels (ChunkedChannels), drawn when zoomed in to `maxSpan` seconds or
 * less (they load around the view). `transform` filters each loaded chunk once per setting (e.g. a
 * ripple-band band-pass); `gain` scales the traces; `color` per row. Each row is scaled to its own
 * spread in view, so quiet and loud channels are both readable; the scale is said in the corner.
 */
export function channelsLane(id: string, label: string, M: ChunkedChannels, o: LaneOpts & {
  color?: (row: number) => string; maxSpan?: number; unit?: string;
  transform?: () => { key: string; f: (x: Float32Array, fs: number) => Float32Array } | null;
  gain?: () => number;
}): Lane {
  const maxSpan = o.maxSpan ?? 20;
  const cache = new Map<Float32Array, { key: string; y: Float32Array }>();
  const series = (x: Float32Array) => {
    const tr = o.transform?.(); if (!tr) return x;
    let c = cache.get(x); if (!c || c.key !== tr.key) { c = { key: tr.key, y: tr.f(x, M.fs) }; cache.set(x, c); }
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
    return c.y;
  };
  return {
    id, label, height: o.height ?? 120, overviewHeight: o.overviewHeight ?? 0, resources: [M], description: o.description, tooltip: o.tooltip, settings: o.settings, order: o.order,
    draw(g, v) {
      if (v.mode === "overview") return;
      const span = v.t1 - v.t0, rows = M.channels.length;
      if (!rows) { laneNote(g, v, "no channels chosen (⚙)"); return; }
      if (span > maxSpan) { laneNote(g, v, `zoom in to ${maxSpan} s or less to see the traces`); return; }
      M.want(v.t0, v.t1);
      const k0 = Math.max(0, M.chunkAt(v.t0)), k1 = Math.min(M.nChunks - 1, M.chunkAt(v.t1));
      const rowH = v.h / rows, bins = Math.max(1, Math.floor(v.w)), gain = o.gain?.() ?? 1;
      let missing = false;
      for (let r = 0; r < rows; r++) {
        // min/max per pixel across the chunks in view
        const lo = new Float32Array(bins).fill(Infinity), hi = new Float32Array(bins).fill(-Infinity);
        let sum = 0, sum2 = 0, cnt = 0;
        for (let k = k0; k <= k1; k++) {
          const ch = M.get(k); if (!ch) { missing = true; continue; }
          const y = series(ch[r]), s0 = k * M.chunk;
          const i0 = Math.max(0, Math.floor((v.t0 - M.t0) * M.fs) - s0), i1 = Math.min(y.length - 1, Math.ceil((v.t1 - M.t0) * M.fs) - s0);
          for (let i = i0; i <= i1; i++) {
            const t = M.t0 + (s0 + i) / M.fs, b = Math.floor(((t - v.t0) / span) * bins); if (b < 0 || b >= bins) continue;
            const val = y[i]; if (val < lo[b]) lo[b] = val; if (val > hi[b]) hi[b] = val;
            sum += val; sum2 += val * val; cnt++;
          }
        }
        if (!cnt) continue;
        const mean = sum / cnt, sd = Math.sqrt(Math.max(1e-12, sum2 / cnt - mean * mean));
        const yc = rowH * (r + 0.5), k = (rowH * 0.5 * gain) / (4 * sd);
        g.strokeStyle = o.color?.(r) ?? "#9cc2ff"; g.lineWidth = 1; g.beginPath();
        for (let b = 0; b < bins; b++) {
          if (lo[b] === Infinity) continue;
          g.moveTo(b + 0.5, yc - (hi[b] - mean) * k); g.lineTo(b + 0.5, yc - (lo[b] - mean) * k + 0.5);
          if (b + 1 < bins && lo[b + 1] !== Infinity) g.lineTo(b + 1.5, yc - (lo[b + 1] - mean) * k);
        }
        g.stroke();
        g.fillStyle = "#6f7b8c"; g.font = "9.5px Inter, system-ui"; g.textBaseline = "top"; g.textAlign = "left";
        g.fillText(`${M.labels[M.channels[r]] ?? M.channels[r]}  ±${(4 * sd / gain).toFixed(0)}${o.unit ? " " + o.unit : ""}`, 4, rowH * r + 2);
      }
      if (missing || M.pending()) laneNote(g, v, "loading…", "right");
    },
  };
}
