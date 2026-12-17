// Hooks and summary views for images: open an OME-Zarr once per URL, its levels table, a NIfTI header table.
import { useEffect, useState, type ReactNode } from "react";
import { OmeZarr, neuroglancerUrl } from "./omezarr";
import { niftiXformName, readNiftiHeader, type NiftiHeader } from "./nifti";

type Async<T> = { data: T | undefined; error: string | undefined; loading: boolean };

function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const [s, set] = useState<Async<T>>({ data: undefined, error: undefined, loading: true });
  useEffect(() => {
    let live = true;
    set({ data: undefined, error: undefined, loading: true });
    fn().then(
      (data) => live && set({ data, error: undefined, loading: false }),
      (e) => live && set({ data: undefined, error: String(e?.message ?? e), loading: false }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return s;
}

const opened = new Map<string, Promise<OmeZarr>>();

/** Open an OME-Zarr image (shared: the same URL opens once per page, with one chunk cache). */
export function openOmeZarr(url: string): Promise<OmeZarr> {
  const key = url.replace(/\/?$/, "/");
  let p = opened.get(key);
  if (!p) {
    p = OmeZarr.open(key);
    p.catch(() => opened.delete(key));
    opened.set(key, p);
  }
  return p;
}

export function useOmeZarr(url: string | undefined): Async<OmeZarr> {
  return useAsync(() => (url ? openOmeZarr(url) : Promise.reject(new Error("No image URL"))), [url]);
}

export function useNiftiHeader(url: string | undefined): Async<NiftiHeader> {
  return useAsync(() => (url ? readNiftiHeader(url) : Promise.reject(new Error("No file URL"))), [url]);
}

const short = (u?: string) => (u ? ({ millimeter: "mm", micrometer: "µm", nanometer: "nm", meter: "m", second: "s", millisecond: "ms" } as Record<string, string>)[u] ?? u : "");
const fmt = (x: number) => (Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 1 ? x.toFixed(2) : x.toPrecision(3));

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div style={{ overflowX: "auto" }}>
    <table className="vol-table">
      <thead>
        <tr>
          {head.map((h) => (
            <th key={h} style={{ cursor: "default" }}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j}>{c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

/** An OME-Zarr image's format, axes, physical size, and every resolution level (shape, voxel size, chunks, codecs). */
export function OmeZarrInfo({ image, links = true }: { image: OmeZarr; links?: boolean }) {
  const m = image.meta;
  const sp = image.spatialAxes;
  const L0 = m.levels[0];
  const voxels = L0.shape.reduce((a, b) => a * b, 1);
  const bytesPer = Number(/\d+/.exec(L0.dtype)?.[0] ?? 8) / 8;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <table className="vol-kv">
        <tbody>
          <tr><th>Format</th><td>OME-NGFF {m.omeVersion}, Zarr v{m.zarrVersion}{m.name ? ` · "${m.name}"` : ""}</td></tr>
          <tr><th>Axes</th><td>{m.axes.map((a) => `${a.name}${a.unit ? ` (${short(a.unit)})` : ""}`).join(" × ")}</td></tr>
          <tr><th>Full size</th><td>{L0.shape.join(" × ")} voxels, {L0.dtype} ({(voxels * bytesPer / 1e9).toFixed(2)} GB uncompressed)</td></tr>
          <tr><th>Voxel size</th><td>{sp.map((a) => `${fmt(L0.scale[a])}`).join(" × ")} {short(m.axes[sp[0]]?.unit)}</td></tr>
          <tr>
            <th>Physical extent</th>
            <td>{sp.map((a) => { const [lo, hi] = image.extent(a); return fmt(hi - lo); }).join(" × ")} {short(m.axes[sp[0]]?.unit)}</td>
          </tr>
          <tr><th>Storage</th><td>chunks of {L0.chunks.join("×")}{L0.shards ? `, in shards of ${L0.shards.join("×")}` : ""}; {L0.codecs.filter((c) => c !== "bytes").join(", ")}</td></tr>
          {m.channels.length > 1 && <tr><th>Channels</th><td>{m.channels.map((c) => c.label).join(", ")}</td></tr>}
          {links && (
            <tr>
              <th>Open in</th>
              <td>
                <a href={neuroglancerUrl(m.url, m)} target="_blank" rel="noreferrer">Neuroglancer ↗</a>{" "}
                <span className="vol-dim">·</span> <a href={m.url + (m.zarrVersion === 3 ? "zarr.json" : ".zattrs")} target="_blank" rel="noreferrer">metadata ↗</a>
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <Table
        head={["Level", "Shape", "Voxel size", "Chunks", "Compression"]}
        rows={m.levels.map((l, i) => [
          i,
          l.shape.join("×"),
          sp.map((a) => fmt(l.scale[a])).join("×"),
          `${l.chunks.join("×")}${l.shards ? ` (sharded)` : ""}`,
          l.codecs.filter((c) => c !== "sharding_indexed" && c !== "bytes").join(", ") || "none",
        ])}
      />
    </div>
  );
}

/** A NIfTI file's header: dimensions, voxel size, type, scaling, orientation. */
export function NiftiInfo({ header: h }: { header: NiftiHeader }) {
  const sp = h.dims.slice(0, 3);
  return (
    <table className="vol-kv">
      <tbody>
        <tr><th>Format</th><td>NIfTI-{h.version}</td></tr>
        <tr><th>Dimensions</th><td>{h.dims.join(" × ")}</td></tr>
        <tr><th>Voxel size</th><td>{h.pixdim.slice(0, 3).map(fmt).join(" × ")} {h.spatialUnit}{h.dims.length > 3 && h.pixdim[3] ? `, ${fmt(h.pixdim[3])} ${h.timeUnit}` : ""}</td></tr>
        <tr><th>Physical extent</th><td>{sp.map((n, i) => fmt(n * (h.pixdim[i] ?? 1))).join(" × ")} {h.spatialUnit}</td></tr>
        <tr><th>Data type</th><td>{h.datatype} ({h.bitpix} bits)</td></tr>
        {(h.sclSlope !== 0 && (h.sclSlope !== 1 || h.sclInter !== 0)) && <tr><th>Scaling</th><td>value × {h.sclSlope} + {h.sclInter}</td></tr>}
        <tr><th>Orientation</th><td>qform: {niftiXformName(h.qformCode)}, sform: {niftiXformName(h.sformCode)}</td></tr>
        {h.sform && (
          <tr>
            <th>sform</th>
            <td style={{ fontFamily: "ui-monospace, monospace", fontSize: 11 }}>
              {h.sform.map((r, i) => <div key={i}>{r.map((x) => fmt(x).padStart(9)).join(" ")}</div>)}
            </td>
          </tr>
        )}
        {h.description && <tr><th>Description</th><td>{h.description}</td></tr>}
      </tbody>
    </table>
  );
}
