// Colours for categories (regions, units, conditions) on the dark theme.
export const PALETTE = ["#5ec2ff", "#ff9a5e", "#57e389", "#c6a8ff", "#ffd36b", "#ff7fa0", "#7fd8ff", "#b5e27a", "#e8a3ff", "#9cc2ff"];
const assigned = new Map<string, string>();
/** a distinct colour per name, in order of first use ("" → grey); stable for the page's lifetime */
export function categoricalColor(name: string) {
  if (!name) return "#9aa7b8";
  let c = assigned.get(name);
  if (!c) { c = PALETTE[assigned.size % PALETTE.length]; assigned.set(name, c); }
  return c;
}

type RGB = [number, number, number];
const mix = (a: RGB, b: RGB, f: number): RGB => [0, 1, 2].map((k) => Math.round(a[k] + (b[k] - a[k]) * f)) as RGB;
const ramp = (stops: RGB[], x: number): RGB => {
  const t = Math.max(0, Math.min(1, x)) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(t));
  return mix(stops[i], stops[i + 1], t - i);
};
// readable on a dark background: blue ← grey → orange (diverging), dark blue → yellow (sequential)
const DIV: RGB[] = [[64, 140, 255], [120, 170, 235], [70, 76, 88], [240, 160, 90], [255, 110, 60]];
const SEQ: RGB[] = [[30, 40, 80], [50, 110, 170], [70, 180, 170], [190, 220, 100], [255, 230, 110]];
/**
 * Diverging colour for x in [−1, 1] (0 = neutral grey), as [r, g, b] 0–255. The default neutral is
 * dark (for heatmaps on the dark theme); pass `light` for marks that must stay visible at 0 (e.g.
 * points in a 3D scene).
 */
export const divergingRgb = (x: number, light = false): RGB => ramp(light ? DIV_LIGHT : DIV, (x + 1) / 2);
const DIV_LIGHT: RGB[] = [[50, 130, 255], [120, 165, 230], [170, 175, 185], [245, 165, 100], [255, 100, 45]];
/** Sequential colour for x in [0, 1], as [r, g, b] 0–255. */
export const sequentialRgb = (x: number): RGB => ramp(SEQ, x);
export const rgbCss = (c: RGB) => `rgb(${c[0]},${c[1]},${c[2]})`;
