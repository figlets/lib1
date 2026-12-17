import { afterEach, describe, expect, it, vi } from "vitest";
import { neuroglancerUrl, percentileRange, readOmeZarrMeta } from "./omezarr";

function mockFetch(files: Record<string, unknown>) {
  vi.stubGlobal("fetch", async (url: string) => {
    const body = files[url];
    return body === undefined
      ? new Response("", { status: 404 })
      : new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
}
afterEach(() => vi.unstubAllGlobals());

const base = "https://example.org/img.ome.zarr/";

describe("readOmeZarrMeta", () => {
  it("reads Zarr v3 / NGFF 0.6 with coordinate systems, sequences and sharding (like DANDI:000243)", async () => {
    const level = (shape: number[]) => ({
      zarr_format: 3, node_type: "array", shape, data_type: "int16",
      chunk_grid: { name: "regular", configuration: { chunk_shape: [960, 1152, 1856] } },
      codecs: [{ name: "sharding_indexed", configuration: { chunk_shape: [64, 64, 64], codecs: [{ name: "bytes" }, { name: "blosc", configuration: { cname: "zstd" } }] } }],
    });
    mockFetch({
      [`${base}zarr.json`]: {
        zarr_format: 3, node_type: "group",
        attributes: { ome: { version: "0.6", multiscales: [{
          coordinateSystems: [{ name: "intrinsic", axes: ["z", "y", "x"].map((name) => ({ name, type: "space", unit: "millimeter" })) }],
          datasets: [
            { path: "0", coordinateTransformations: [{ type: "scale", scale: [0.05, 0.05, 0.05] }] },
            { path: "1", coordinateTransformations: [{ type: "sequence", transformations: [{ type: "scale", scale: [0.1, 0.1, 0.1] }, { type: "translation", translation: [0.025, 0.025, 0.025] }] }] },
          ],
        }] } },
      },
      [`${base}0/zarr.json`]: level([900, 1100, 1800]),
      [`${base}1/zarr.json`]: level([450, 550, 900]),
    });
    const m = await readOmeZarrMeta(base);
    expect(m.zarrVersion).toBe(3);
    expect(m.omeVersion).toBe("0.6");
    expect(m.axes.map((a) => [a.name, a.unit])).toEqual([["z", "millimeter"], ["y", "millimeter"], ["x", "millimeter"]]);
    expect(m.levels[0]).toMatchObject({ shape: [900, 1100, 1800], dtype: "int16", chunks: [64, 64, 64], shards: [960, 1152, 1856] });
    expect(m.levels[0].codecs).toEqual(["sharding_indexed", "bytes", "blosc(zstd)"]);
    expect(m.levels[1].scale[0]).toBeCloseTo(0.1);
    expect(m.levels[1].translation[0]).toBeCloseTo(0.025);
    expect(m.channels).toHaveLength(1);
  });

  it("reads Zarr v2 / NGFF 0.4 with channels and a multiscale-level transform", async () => {
    mockFetch({
      [`${base}.zattrs`]: {
        multiscales: [{
          version: "0.4",
          axes: [{ name: "c", type: "channel" }, { name: "z", type: "space", unit: "micrometer" }, { name: "y", type: "space", unit: "micrometer" }, { name: "x", type: "space", unit: "micrometer" }],
          datasets: [{ path: "0", coordinateTransformations: [{ type: "scale", scale: [1, 2, 0.5, 0.5] }] }],
          coordinateTransformations: [{ type: "scale", scale: [1, 1, 2, 2] }],
        }],
        omero: { channels: [{ label: "DAPI", color: "0000FF", window: { start: 10, end: 500 } }, { label: "GFP", color: "00FF00" }] },
      },
      [`${base}0/.zarray`]: { zarr_format: 2, shape: [2, 10, 512, 512], chunks: [1, 1, 256, 256], dtype: "<u2", compressor: { id: "blosc", cname: "lz4" }, filters: null },
    });
    const m = await readOmeZarrMeta(base);
    expect(m.zarrVersion).toBe(2);
    expect(m.omeVersion).toBe("0.4");
    expect(m.levels[0]).toMatchObject({ dtype: "<u2", chunks: [1, 1, 256, 256], codecs: ["blosc(lz4)"] });
    expect(m.levels[0].scale).toEqual([1, 2, 1, 1]);
    expect(m.channels.map((c) => [c.label, c.color])).toEqual([["DAPI", "0000FF"], ["GFP", "00FF00"]]);
    expect(m.channels[0].window).toMatchObject({ start: 10, end: 500 });
  });

  it("rejects a group without multiscales", async () => {
    mockFetch({ [`${base}zarr.json`]: { zarr_format: 3, node_type: "group", attributes: {} } });
    await expect(readOmeZarrMeta(base)).rejects.toThrow(/multiscales/);
  });
});

describe("helpers", () => {
  it("finds a robust display range", () => {
    const v = Array.from({ length: 1000 }, (_, i) => i + 1);
    const [lo, hi] = percentileRange(v, 0.01, 0.99);
    expect(lo).toBeGreaterThan(5);
    expect(hi).toBeLessThan(995);
  });
  it("links to Neuroglancer", () => {
    expect(decodeURIComponent(neuroglancerUrl(base, { zarrVersion: 3 }))).toContain(`zarr3://${base}`);
  });
});
