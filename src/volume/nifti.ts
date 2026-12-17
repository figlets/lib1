// NIfTI-1 / NIfTI-2 headers (.nii or .nii.gz) read with one range request, without downloading the
// volume: dimensions, voxel size and units, data type, scaling and the scanner-space transform.

export type NiftiHeader = {
  version: 1 | 2;
  dims: number[]; // dim[1..dim[0]]
  pixdim: number[]; // voxel size per dimension
  datatype: string;
  bitpix: number;
  spatialUnit: string;
  timeUnit: string;
  sclSlope: number;
  sclInter: number;
  description: string;
  qformCode: number;
  sformCode: number;
  /** 3×4 sform rows (voxel → scanner mm), when sformCode > 0. */
  sform?: number[][];
  intent: string;
  voxOffset: number;
};

const DATATYPES: Record<number, string> = {
  2: "uint8", 4: "int16", 8: "int32", 16: "float32", 32: "complex64", 64: "float64", 128: "rgb24",
  256: "int8", 512: "uint16", 768: "uint32", 1024: "int64", 1280: "uint64", 2304: "rgba32",
};
const SPACE_UNITS: Record<number, string> = { 0: "", 1: "m", 2: "mm", 3: "µm" };
const TIME_UNITS: Record<number, string> = { 0: "", 8: "s", 16: "ms", 24: "µs", 32: "Hz", 40: "ppm", 48: "rad/s" };
const XFORM: Record<number, string> = { 0: "unknown", 1: "scanner", 2: "aligned", 3: "Talairach", 4: "MNI 152", 5: "template" };
export const niftiXformName = (code: number) => XFORM[code] ?? String(code);

async function firstBytes(url: string, n: number): Promise<Uint8Array> {
  const r = await fetch(url, { headers: { Range: `bytes=0-${65535}` } });
  if (!r.ok) throw new Error(`HTTP ${r.status} reading the NIfTI header`);
  const raw = new Uint8Array(await r.arrayBuffer());
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return raw;
  // gzip: decompress just the start of the stream (the rest of the file isn't needed)
  const ds = new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = ds.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  try {
    while (got < n) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
    }
  } catch {
    /* the truncated stream ends with an error once the data runs out */
  }
  reader.cancel().catch(() => {});
  const out = new Uint8Array(got);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export async function readNiftiHeader(url: string): Promise<NiftiHeader> {
  const b = await firstBytes(url, 544);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let le = true;
  let version: 1 | 2;
  if (v.getInt32(0, true) === 348) version = 1;
  else if (v.getInt32(0, false) === 348) [version, le] = [1, false];
  else if (v.getInt32(0, true) === 540) version = 2;
  else if (v.getInt32(0, false) === 540) [version, le] = [2, false];
  else throw new Error("Not a NIfTI file (unexpected header size).");
  const str = (o: number, n: number) => new TextDecoder().decode(b.subarray(o, o + n)).replace(/\0.*$/s, "").trim();
  let dims: number[], pixdim: number[], datatype: number, bitpix: number, voxOffset: number, sclSlope: number, sclInter: number;
  let units: number, description: string, qformCode: number, sformCode: number, intentCode: number, sform: number[][] | undefined;
  if (version === 1) {
    const nd = v.getInt16(40, le);
    dims = Array.from({ length: Math.min(7, Math.max(0, nd)) }, (_, i) => v.getInt16(42 + 2 * i, le));
    intentCode = v.getInt16(68, le);
    datatype = v.getInt16(70, le);
    bitpix = v.getInt16(72, le);
    pixdim = Array.from({ length: dims.length }, (_, i) => v.getFloat32(80 + 4 * i, le));
    voxOffset = v.getFloat32(108, le);
    sclSlope = v.getFloat32(112, le);
    sclInter = v.getFloat32(116, le);
    units = v.getUint8(123);
    description = str(148, 80);
    qformCode = v.getInt16(252, le);
    sformCode = v.getInt16(254, le);
    if (sformCode > 0) sform = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat32(280 + 16 * r + 4 * c, le)));
  } else {
    datatype = v.getInt16(12, le);
    bitpix = v.getInt16(14, le);
    const nd = Number(v.getBigInt64(16, le));
    dims = Array.from({ length: Math.min(7, Math.max(0, nd)) }, (_, i) => Number(v.getBigInt64(24 + 8 * i, le)));
    pixdim = Array.from({ length: dims.length }, (_, i) => v.getFloat64(112 + 8 * i, le));
    voxOffset = Number(v.getBigInt64(168, le));
    sclSlope = v.getFloat64(176, le);
    sclInter = v.getFloat64(184, le);
    description = str(240, 80);
    qformCode = v.getInt32(344, le);
    sformCode = v.getInt32(348, le);
    if (sformCode > 0) sform = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat64(400 + 32 * r + 8 * c, le)));
    units = v.getInt32(500, le);
    intentCode = v.getInt32(504, le);
  }
  return {
    version,
    dims,
    pixdim,
    datatype: DATATYPES[datatype] ?? `code ${datatype}`,
    bitpix,
    spatialUnit: SPACE_UNITS[units & 0x07] ?? "",
    timeUnit: TIME_UNITS[units & 0x38] ?? "",
    sclSlope,
    sclInter,
    description,
    qformCode,
    sformCode,
    sform,
    intent: intentCode ? `code ${intentCode}` : "none",
    voxOffset,
  };
}
