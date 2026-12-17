// Viewing OME-Zarr images: orthogonal slice views with a shared crosshair (3-D) or a single view (2-D),
// progressive loading (a coarse level at once, then the level that fits the view), window/level and
// colour maps, time and channel controls, a thumbnail and an intensity histogram.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Bars } from "../plots/index";
import { OmeZarr, percentileRange, type Slice2D } from "./omezarr";
import "./volume.css";

// ---- colour maps ----

export type Colormap = "gray" | "inverted" | "hot" | "viridis" | "tint";
const VIRIDIS = [[68, 1, 84], [72, 40, 120], [62, 74, 137], [49, 104, 142], [38, 130, 142], [31, 158, 137], [53, 183, 121], [110, 206, 88], [181, 222, 43], [253, 231, 37]];

function lut(map: Colormap, tint = "FFFFFF"): Uint8ClampedArray {
  const out = new Uint8ClampedArray(256 * 3);
  const tr = parseInt(tint.slice(0, 2), 16), tg = parseInt(tint.slice(2, 4), 16), tb = parseInt(tint.slice(4, 6), 16);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let r: number, g: number, b: number;
    if (map === "inverted") r = g = b = 255 - i;
    else if (map === "hot") [r, g, b] = [Math.min(255, 3 * i), Math.max(0, Math.min(255, 3 * i - 255)), Math.max(0, 3 * i - 510)];
    else if (map === "viridis") {
      const x = t * (VIRIDIS.length - 1), k = Math.min(VIRIDIS.length - 2, Math.floor(x)), f = x - k;
      [r, g, b] = [0, 1, 2].map((c) => VIRIDIS[k][c] + f * (VIRIDIS[k + 1][c] - VIRIDIS[k][c]));
    } else if (map === "tint") [r, g, b] = [tr * t, tg * t, tb * t];
    else r = g = b = i;
    out[3 * i] = r;
    out[3 * i + 1] = g;
    out[3 * i + 2] = b;
  }
  return out;
}

/** Render a slice into an RGBA image with a display window and a colour map. */
function toImage(s: Slice2D, win: [number, number], table: Uint8ClampedArray, flipRows: boolean): ImageData {
  const img = new ImageData(s.cols, s.rows);
  const px = img.data;
  const [lo, hi] = win;
  const k = 255 / (hi - lo || 1);
  for (let r = 0; r < s.rows; r++) {
    const src = (flipRows ? s.rows - 1 - r : r) * s.cols;
    for (let c = 0; c < s.cols; c++) {
      const v = Number(s.data[src + c]);
      const i = Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round((v - lo) * k))) : 0;
      const o = 4 * (r * s.cols + c);
      px[o] = table[3 * i];
      px[o + 1] = table[3 * i + 1];
      px[o + 2] = table[3 * i + 2];
      px[o + 3] = 255;
    }
  }
  return img;
}

// ---- one slice view ----

export type SliceViewProps = {
  image: OmeZarr;
  /** The axis the view looks along (fixed at `position[axis]`); -1 for a 2-D image. */
  axis: number;
  /** Physical position per axis index (spatial axes only are used). */
  position: Record<number, number>;
  /** Index per non-spatial axis (time, channel). */
  fixed: Record<number, number>;
  level: number;
  window: [number, number];
  colormap: Colormap;
  tint?: string;
  /**
   * Axes drawn increasing upwards when they are a view's rows (default ["z"]). For anatomical images in
   * RAS orientation pass ["z", "y"]: superior and anterior up.
   */
  upAxes?: string[];
  crosshair?: boolean;
  height?: number;
  onPick?: (pos: Record<number, number>) => void;
  onStep?: (axis: number, voxels: number) => void;
};

export function SliceView(p: SliceViewProps) {
  const { image, axis, level, window: win, colormap, tint, height = 300 } = p;
  const coarsest = image.levels.length - 1;
  const index = axis >= 0 ? image.toIndex(level, axis, p.position[axis]) : 0;
  const coarseIndex = axis >= 0 ? image.toIndex(coarsest, axis, p.position[axis]) : 0;
  const fixedKey = JSON.stringify(p.fixed);
  const [slice, setSlice] = useState<Slice2D | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<string>("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(300);

  // Coarse first (if the target is finer), then the target level; a newer request supersedes older ones.
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    const want = (l: number, i: number) => image.slice(l, axis, i, p.fixed);
    const fine = want(level, index);
    if (level !== coarsest) want(coarsest, coarseIndex).then((s) => live && setSlice((cur) => (cur && cur.level === level ? cur : s)), () => {});
    fine.then(
      (s) => {
        if (!live) return;
        setSlice(s);
        setLoading(false);
      },
      (e) => {
        if (!live) return;
        setError(String(e?.message ?? e));
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, axis, level, index, coarseIndex, fixedKey]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(60, Math.floor(el.clientWidth))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const table = useMemo(() => lut(colormap, tint), [colormap, tint]);
  const rowAxis = slice?.rowAxis ?? -1;
  const colAxis = slice?.colAxis ?? -1;
  const flip = rowAxis >= 0 && (p.upAxes ?? ["z"]).includes(image.axes[rowAxis]?.name);

  // Physical size of the view, for aspect ratio and coordinate mapping.
  const geo = useMemo(() => {
    if (!slice) return null;
    const [r0, r1] = image.extent(slice.rowAxis);
    const [c0, c1] = image.extent(slice.colAxis);
    const aspect = (r1 - r0) / (c1 - c0 || 1);
    let w = width, h = Math.round(width * aspect);
    if (h > height) {
      h = height;
      w = Math.round(height / aspect);
    }
    return { r0, r1, c0, c1, w, h };
  }, [slice, image, width, height]);

  // draw
  useEffect(() => {
    const cv = canvas.current;
    if (!cv || !slice || !geo) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(geo.w * dpr);
    cv.height = Math.round(geo.h * dpr);
    cv.style.width = `${geo.w}px`;
    cv.style.height = `${geo.h}px`;
    const g = cv.getContext("2d")!;
    const off = document.createElement("canvas");
    off.width = slice.cols;
    off.height = slice.rows;
    off.getContext("2d")!.putImageData(toImage(slice, win, table, flip), 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(off, 0, 0, cv.width, cv.height);
    if (p.crosshair !== false && axis >= 0) {
      const x = ((p.position[slice.colAxis] - geo.c0) / (geo.c1 - geo.c0)) * cv.width;
      let y = ((p.position[slice.rowAxis] - geo.r0) / (geo.r1 - geo.r0)) * cv.height;
      if (flip) y = cv.height - y;
      g.strokeStyle = "rgba(255, 211, 107, 0.7)";
      g.lineWidth = dpr;
      g.beginPath();
      g.moveTo(Math.round(x) + 0.5, 0);
      g.lineTo(Math.round(x) + 0.5, cv.height);
      g.moveTo(0, Math.round(y) + 0.5);
      g.lineTo(cv.width, Math.round(y) + 0.5);
      g.stroke();
    }
  }, [slice, geo, win, table, flip, p.position, p.crosshair, axis]);

  // wheel steps through slices (a non-passive listener, so the page doesn't scroll)
  const stepRef = useRef(p.onStep);
  stepRef.current = p.onStep;
  useEffect(() => {
    const cv = canvas.current;
    if (!cv || axis < 0) return;
    const on = (e: WheelEvent) => {
      if (!stepRef.current) return;
      e.preventDefault();
      stepRef.current(axis, e.deltaY > 0 ? 1 : -1);
    };
    cv.addEventListener("wheel", on, { passive: false });
    return () => cv.removeEventListener("wheel", on);
  }, [axis]);

  const toPhysical = (e: React.MouseEvent) => {
    if (!slice || !geo) return null;
    const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width;
    let fy = (e.clientY - r.top) / r.height;
    if (flip) fy = 1 - fy;
    return {
      pos: { [slice.colAxis]: geo.c0 + fx * (geo.c1 - geo.c0), [slice.rowAxis]: geo.r0 + fy * (geo.r1 - geo.r0) },
      rc: [Math.min(slice.rows - 1, Math.floor(fy * slice.rows)), Math.min(slice.cols - 1, Math.floor(fx * slice.cols))],
    };
  };
  const unit = (a: number) => image.axes[a]?.unit ?? "";
  const short = (u: string) => ({ millimeter: "mm", micrometer: "µm", nanometer: "nm", meter: "m", second: "s" })[u] ?? u;
  const name = (a: number) => image.axes[a]?.name ?? "?";
  const L = image.levels[level];

  return (
    <div className="vol-view" ref={box}>
      <div className="vol-view-head">
        {axis >= 0 ? (
          <span>
            {name(axis)} = {p.position[axis].toFixed(2)} {short(unit(axis))}{" "}
            <span className="vol-dim">
              (slice {index + 1}/{L.shape[axis]})
            </span>
          </span>
        ) : (
          <span>{slice ? `${name(slice.rowAxis)} × ${name(slice.colAxis)}` : ""}</span>
        )}
        <span className="vol-dim">
          {slice ? `${slice.cols}×${slice.rows}, level ${slice.level}` : ""}
          {loading ? " · loading…" : ""}
        </span>
      </div>
      <div className="vol-canvas-wrap" style={{ height: geo?.h ?? height }}>
        {error ? (
          <div className="vol-error">{error}</div>
        ) : (
          <canvas
            ref={canvas}
            className={p.onPick ? "pickable" : undefined}
            onClick={(e) => {
              const q = toPhysical(e);
              if (q) p.onPick?.(q.pos);
            }}
            onMouseMove={(e) => {
              const q = toPhysical(e);
              if (!q || !slice) return;
              const v = slice.data[q.rc[0] * slice.cols + q.rc[1]];
              setHover(`${name(slice.colAxis)} ${q.pos[slice.colAxis].toFixed(2)}, ${name(slice.rowAxis)} ${q.pos[slice.rowAxis].toFixed(2)} ${short(unit(slice.colAxis))} · value ${v}`);
            }}
            onMouseLeave={() => setHover("")}
          />
        )}
        {!slice && !error && <div className="vol-loading">Loading…</div>}
      </div>
      <div className="vol-hover">{hover || " "}</div>
    </div>
  );
}

// ---- the viewer ----

export type VolumeViewerProps = {
  image: OmeZarr;
  /** Largest slice side (pixels) for the automatic level choice. Smaller = faster. */
  maxPixels?: number;
  /** Height of each view in px. */
  height?: number;
  colormap?: Colormap;
  /** Initial display range; default: percentiles of a coarse slice. */
  window?: [number, number];
  /** Axes drawn increasing upwards (see SliceView). */
  upAxes?: string[];
  /** Which views to show (axis names), default every spatial axis. */
  views?: string[];
  style?: CSSProperties;
};

/**
 * An OME-Zarr image: three orthogonal slice views with a shared crosshair (click to move it, wheel to
 * step slices), or one view for a 2-D image; resolution level (auto or fixed), colour map, display window
 * (with the histogram of the coarse level), and time / channel controls when the image has them.
 */
export function VolumeViewer({ image, maxPixels = 480, height = 300, colormap: cm0 = "gray", window: w0, upAxes, views, style }: VolumeViewerProps) {
  const sp = image.spatialAxes;
  const nonSpatial = image.axes.map((_, i) => i).filter((i) => !sp.includes(i));
  const autoLevel = image.levelFor(maxPixels, sp);
  const [levelChoice, setLevelChoice] = useState<"auto" | number>("auto");
  const level = levelChoice === "auto" ? autoLevel : levelChoice;
  const [position, setPosition] = useState<Record<number, number>>(() =>
    Object.fromEntries(sp.map((a) => {
      const [lo, hi] = image.extent(a);
      return [a, (lo + hi) / 2];
    })),
  );
  const [fixed, setFixed] = useState<Record<number, number>>(() => Object.fromEntries(nonSpatial.map((a) => [a, 0])));
  const [colormap, setColormap] = useState<Colormap>(cm0);
  const cAxis = image.axes.findIndex((a) => a.type === "channel" || a.name === "c");
  const channel = cAxis >= 0 ? image.meta.channels[fixed[cAxis] ?? 0] : image.meta.channels[0];

  // Coarse data for the default window and the histogram: the coarsest level's middle slice of each view.
  const [sample, setSample] = useState<ArrayLike<number> | null>(null);
  const [win, setWin] = useState<[number, number] | null>(w0 ?? null);
  const [range, setRange] = useState<[number, number]>([0, 1]); // slider limits: the sample's min and max
  const [histRange, setHistRange] = useState<[number, number]>([0, 1]); // histogram: 0.1–99.9th percentiles
  const fixedKey = JSON.stringify(fixed);
  useEffect(() => {
    let live = true;
    const coarse = image.levels.length - 1;
    const axes = sp.length > 2 ? sp : [-1];
    Promise.all(axes.map((a) => image.slice(coarse, a, a >= 0 ? Math.floor(image.levels[coarse].shape[a] / 2) : 0, fixed))).then((ss) => {
      if (!live) return;
      const all = new Float32Array(ss.reduce((n, s) => n + s.data.length, 0));
      let o = 0;
      for (const s of ss) for (let i = 0; i < s.data.length; i++) all[o++] = Number(s.data[i]);
      setSample(all);
      setRange(percentileRange(all, 0, 1, false));
      setHistRange(percentileRange(all, 0.001, 0.999, false));
      const omero = channel?.window;
      setWin((w) => w ?? (omero && omero.end > omero.start ? [omero.start, omero.end] : percentileRange(all)));
    }, () => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, fixedKey]);

  // Log counts: a large uniform background would otherwise flatten everything else.
  const hist = useMemo(() => {
    if (!sample) return null;
    const n = 64, [lo, hi] = histRange, h = new Float64Array(n);
    for (let i = 0; i < sample.length; i++) {
      const k = Math.floor(((sample[i] - lo) / (hi - lo || 1)) * n);
      if (k >= 0 && k < n) h[k]++;
    }
    return h.map((c) => Math.log1p(c));
  }, [sample, histRange]);

  const step = (axis: number, voxels: number) =>
    setPosition((p) => {
      const L = image.levels[level];
      const [lo, hi] = image.extent(axis);
      return { ...p, [axis]: Math.min(hi, Math.max(lo, p[axis] + voxels * L.scale[axis])) };
    });

  const shown = sp.length >= 3 ? sp.filter((a) => !views || views.includes(image.axes[a].name)) : [-1];
  const w = win ?? [0, 1];
  const frac = (v: number) => Math.min(1, Math.max(0, (v - histRange[0]) / (histRange[1] - histRange[0] || 1)));
  const unitShort = (u?: string) => (u ? ({ millimeter: "mm", micrometer: "µm", nanometer: "nm" } as Record<string, string>)[u] ?? u : "");

  return (
    <div className="vol" style={style}>
      <div className="vol-views" style={{ gridTemplateColumns: `repeat(${shown.length}, minmax(0, 1fr))` }}>
        {shown.map((a) => (
          <SliceView
            key={a}
            image={image}
            axis={a}
            position={position}
            fixed={fixed}
            level={level}
            window={w}
            colormap={colormap}
            tint={channel?.color}
            upAxes={upAxes}
            height={height}
            onPick={(pos) => setPosition((p) => ({ ...p, ...pos }))}
            onStep={step}
          />
        ))}
      </div>
      <div className="vol-controls">
        {sp.length >= 3 &&
          sp.map((a) => {
            const [lo, hi] = image.extent(a);
            const L = image.levels[level];
            return (
              <label key={a} className="vol-slider">
                <span>{image.axes[a].name}</span>
                <input
                  type="range"
                  min={lo}
                  max={hi}
                  step={L.scale[a]}
                  value={position[a]}
                  onChange={(e) => setPosition((p) => ({ ...p, [a]: Number(e.target.value) }))}
                />
                <span className="vol-dim">
                  {position[a].toFixed(1)} {unitShort(image.axes[a].unit)}
                </span>
              </label>
            );
          })}
        {nonSpatial.map((a) =>
          image.levels[0].shape[a] > 1 ? (
            <label key={a} className="vol-slider">
              <span>{image.axes[a].name}</span>
              {a === cAxis ? (
                <select value={fixed[a]} onChange={(e) => setFixed((f) => ({ ...f, [a]: Number(e.target.value) }))}>
                  {image.meta.channels.map((c, i) => (
                    <option key={i} value={i}>
                      {c.label}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <input
                    type="range"
                    min={0}
                    max={image.levels[0].shape[a] - 1}
                    value={fixed[a]}
                    onChange={(e) => setFixed((f) => ({ ...f, [a]: Number(e.target.value) }))}
                  />
                  <span className="vol-dim">
                    {fixed[a] + 1}/{image.levels[0].shape[a]}
                  </span>
                </>
              )}
            </label>
          ) : null,
        )}
        <div className="vol-row">
          <label>
            Level{" "}
            <select value={String(levelChoice)} onChange={(e) => setLevelChoice(e.target.value === "auto" ? "auto" : Number(e.target.value))}>
              <option value="auto">auto ({autoLevel})</option>
              {image.levels.map((L, i) => (
                <option key={i} value={i}>
                  {i}: {sp.map((a) => L.shape[a]).join("×")}
                </option>
              ))}
            </select>
          </label>
          <label>
            Colours{" "}
            <select value={colormap} onChange={(e) => setColormap(e.target.value as Colormap)}>
              {(["gray", "inverted", "hot", "viridis", ...(channel && channel.color !== "FFFFFF" ? ["tint"] : [])] as Colormap[]).map((c) => (
                <option key={c} value={c}>
                  {c === "tint" ? `channel colour` : c}
                </option>
              ))}
            </select>
          </label>
          <button onClick={() => sample && setWin(percentileRange(sample))} title="Display range from the 0.5–99.5th percentiles">
            Auto contrast
          </button>
        </div>
        <div className="vol-window">
          <Bars values={hist} height={48} marks={[frac(w[0]), frac(w[1])]} shade={[frac(w[0]), frac(w[1])]} left={String(Math.round(histRange[0]))} right={`${Math.round(histRange[1])} (log counts)`} />
          <label className="vol-slider">
            <span>min</span>
            <input type="range" min={range[0]} max={range[1]} value={w[0]} onChange={(e) => setWin([Math.min(Number(e.target.value), w[1] - 1), w[1]])} />
            <span className="vol-dim">{Math.round(w[0])}</span>
          </label>
          <label className="vol-slider">
            <span>max</span>
            <input type="range" min={range[0]} max={range[1]} value={w[1]} onChange={(e) => setWin([w[0], Math.max(Number(e.target.value), w[0] + 1)])} />
            <span className="vol-dim">{Math.round(w[1])}</span>
          </label>
        </div>
      </div>
    </div>
  );
}

// ---- small views ----

/** A small picture of the image: the middle slice along `axis` (default the first spatial axis) at the coarsest level. */
export function VolumeThumbnail({ image, axis, size = 160, colormap = "gray", upAxes }: { image: OmeZarr; axis?: string; size?: number; colormap?: Colormap; upAxes?: string[] }) {
  const sp = image.spatialAxes;
  const a = axis ? image.axisIndex(axis) : sp.length >= 3 ? sp[0] : -1;
  const coarse = image.levels.length - 1;
  const [extent] = useState(() => (a >= 0 ? image.extent(a) : [0, 0]));
  const [win, setWin] = useState<[number, number] | null>(null);
  useEffect(() => {
    let live = true;
    image.slice(coarse, a, a >= 0 ? Math.floor(image.levels[coarse].shape[a] / 2) : 0).then((s) => live && setWin(percentileRange(s.data)), () => {});
    return () => {
      live = false;
    };
  }, [image, a, coarse]);
  if (!win) return <div className="vol-thumb-empty" style={{ width: size, height: size }} />;
  return (
    <div style={{ width: size }}>
      <SliceView
        image={image}
        axis={a}
        position={a >= 0 ? { [a]: (extent[0] + extent[1]) / 2 } : {}}
        fixed={{}}
        level={coarse}
        window={win}
        colormap={colormap}
        upAxes={upAxes}
        crosshair={false}
        height={size}
      />
    </div>
  );
}
