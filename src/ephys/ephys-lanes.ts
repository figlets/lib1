// Timeline lane for the spikes. Overview: whole-session firing-rate heatmap. Detail: a raster
// (every spike; per-second bins when zoomed out past 2 minutes) or the rate heatmap, as chosen in
// the spikes settings. Rows follow the shared unit view (filter, order, colours, selection).
import { fmtTime } from "../core/index";
import type { Lane, LaneView } from "../timeline/index";
import type { EphysData } from "./ephys-data";
import type { UnitView } from "./unit-view";

const STRIP = 4;
const RASTER_MAX_SPAN = 120;

export function makeEphysLanes(S: EphysData, view: UnitView, showUnit?: (u: number, compare: boolean) => void): Lane[] {
  const sp = S.spikes, U = S.units;
  let heat: { cv: HTMLCanvasElement; version: number } | null = null;
  /** the raster's rows: the shown units (the same in every view) */
  const RS = () => view.shown;

  /** heatmap image: one row per visible unit (display order), columns = rate bins, each unit scaled to its own 99th percentile */
  const heatmap = () => {
    if (heat?.version === view.version || !sp.rates) return heat?.cv ?? null;
    const M = sp.manifest, R = sp.rates, rows = view.shown.order;
    const cols = Math.min(M.nRateBins, 1600), per = M.nRateBins / cols;
    const cv = document.createElement("canvas"); cv.width = cols; cv.height = Math.max(1, rows.length);
    const g = cv.getContext("2d")!, img = g.createImageData(cols, cv.height);
    rows.forEach((u, y) => {
      const row = R.subarray(u * M.nRateBins, (u + 1) * M.nRateBins);
      const sorted = Array.from(row).sort((a, b) => a - b), ref = Math.max(2, sorted[Math.floor(sorted.length * 0.99)]);
      for (let c = 0; c < cols; c++) {
        let s = 0; const b0 = Math.floor(c * per), b1 = Math.max(b0 + 1, Math.floor((c + 1) * per));
        for (let b = b0; b < b1; b++) s += row[b];
        const v = Math.min(1, s / (b1 - b0) / ref), o = 4 * (y * cols + c);
        img.data[o] = Math.min(255, 30 + 420 * v); img.data[o + 1] = Math.min(255, 18 + 260 * v * v); img.data[o + 2] = Math.min(255, 40 + 120 * v ** 3); img.data[o + 3] = 255;
      }
    });
    g.putImageData(img, 0, 0);
    heat = { cv, version: view.version };
    return cv;
  };
  const drawHeat = (g: CanvasRenderingContext2D, v: LaneView) => {
    const cv = heatmap(); if (!cv) return;
    const M = sp.manifest, x0 = v.x(0), x1 = v.x(M.nRateBins * M.rateBinSeconds);
    const sx0 = Math.max(0, ((-x0) / (x1 - x0)) * cv.width), sx1 = Math.min(cv.width, ((v.w - x0) / (x1 - x0)) * cv.width);
    if (sx1 <= sx0) return;
    g.imageSmoothingEnabled = (sx1 - sx0) > v.w;
    g.drawImage(cv, sx0, 0, sx1 - sx0, cv.height, Math.max(0, x0), 0, Math.min(v.w, x1) - Math.max(0, x0), v.h);
    g.imageSmoothingEnabled = true;
  };
  /** raster from the per-second rate matrix (for long spans): one dot per bin, brighter = more spikes */
  const drawBinnedRaster = (g: CanvasRenderingContext2D, v: LaneView, rowH: number) => {
    const M = sp.manifest, R = sp.rates; if (!R) return;
    const b0 = Math.max(0, Math.floor(v.t0 / M.rateBinSeconds)), b1 = Math.min(M.nRateBins - 1, Math.ceil(v.t1 / M.rateBinSeconds));
    const bw = Math.max(1, (M.rateBinSeconds / (v.t1 - v.t0)) * v.w);
    for (const u of RS().order) {
      g.fillStyle = view.color[u];
      const y = RS().rowOf[u] * rowH, row = u * M.nRateBins;
      for (let b = b0; b <= b1; b++) {
        const c = R[row + b]; if (!c) continue;
        g.globalAlpha = Math.min(1, 0.25 + c / 12);
        g.fillRect(v.x(b * M.rateBinSeconds), y, bw, Math.max(1, rowH));
      }
    }
    g.globalAlpha = 1;
  };
  const note = (g: CanvasRenderingContext2D, v: LaneView, s: string) => {
    g.fillStyle = "rgba(7,9,13,0.7)"; g.font = "10px Inter, system-ui"; const w = g.measureText(s).width + 8;
    g.fillRect(v.w - w - 2, v.h - 14, w, 13); g.fillStyle = "#9fb3c8"; g.textAlign = "right"; g.textBaseline = "bottom"; g.fillText(s, v.w - 6, v.h - 2);
  };
  const strip = (g: CanvasRenderingContext2D, v: LaneView, rowH: number) => {
    for (const u of RS().order) { g.fillStyle = view.color[u]; g.fillRect(0, RS().rowOf[u] * rowH, STRIP, Math.max(1, rowH) + 0.5); }
    for (const u of view.selected) {
      const r = RS().rowOf[u]; if (r < 0) continue;
      g.strokeStyle = "#ffd36b"; g.lineWidth = 1; g.strokeRect(0.5, r * rowH - 0.5, v.w - 1, Math.max(2, rowH) + 1);
    }
  };

  const lane: Lane = {
    id: "spikes", label: "Spikes", height: view.v.laneHeight, overviewHeight: 36, resources: [sp, U], settings: view.settings,
    description: S.schema.text.lane,
    draw(g, v) {
      if (!U.ready || !sp.ready || !RS().order.length) {
        if (U.ready && !RS().order.length) { g.fillStyle = "#5d6878"; g.font = "10.5px Inter, system-ui"; g.textBaseline = "middle"; g.fillText(view.order.length ? "every matching unit is hidden (Units panel)" : "no units match the filters (Units panel)", 8, v.h / 2); }
        return;
      }
      const rowH = v.h / RS().order.length;
      if (v.mode === "overview" || view.v.display === "heatmap") drawHeat(g, v);
      else if (v.t1 - v.t0 > RASTER_MAX_SPAN) { drawBinnedRaster(g, v, rowH); note(g, v, "1 s bins (zoom in to ≤ 2 min for single spikes)"); }
      else {
        sp.want(v.t0, v.t1);
        let lastU = -1;
        sp.forEach(v.t0, v.t1, (t, u) => {
          const r = RS().rowOf[u]; if (r < 0) return;
          if (u !== lastU) { g.fillStyle = view.color[u]; lastU = u; }
          g.fillRect(v.x(t), r * rowH, 1, Math.max(1, rowH));
        }, false);
        if (!sp.has(v.t0, v.t1)) note(g, v, "loading…");
      }
      if (v.mode === "detail") strip(g, v, rowH); else for (const u of RS().order) { g.fillStyle = view.color[u]; g.fillRect(0, RS().rowOf[u] * rowH, STRIP, Math.max(1, rowH) + 0.5); }
    },
    onClick(_t, y, e) {
      // Shift-click a row: focus that unit in the Units panel (⌘/Ctrl as well: compare it with the focused one)
      if (!e.shiftKey || !RS().order.length) return false;
      const rowH = lane.height / RS().order.length, u = RS().order[Math.min(RS().order.length - 1, Math.floor(y / rowH))];
      if (showUnit) showUnit(u, e.metaKey || e.ctrlKey); else view.select(u, e.metaKey || e.ctrlKey);
      return true;
    },
    tooltip(t) {
      if (!U.ready || !sp.ready) return null;
      const L = U.list, M = sp.manifest;
      let total = 0; const r = RS().order.map((u) => { const x = sp.rateAt(u, t); total += x; return [x, u] as const; });
      const top = r.sort((a, b) => b[0] - a[0]).slice(0, 3).filter(([x]) => x > 0);
      return {
        title: `Population at ${fmtTime(t, 1)}`,
        rows: [
          ["shown units", `${total.toFixed(0)} spikes/s across ${RS().order.length} of ${L.length} units`],
          ...top.map(([x, u]) => ["most active", `unit ${L[u].row} (<span style="color:${view.color[u]}">${L[u].beryl}</span>) ${x.toFixed(0)} Hz`] as [string, string]),
          ["source", `${sp.nSpikes.toLocaleString()} spikes, ${sp.attached ? "all sorted units" : M.selection}`],
        ],
      };
    },
  };
  view.settings.onChange((k, v) => {
    if (k === "laneHeight") { const L = lane as Lane & { h0?: number }; L.h0 = v.laneHeight; lane.height = v.laneHeight; }
  });
  return [lane];
}
