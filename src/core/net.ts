// Counters of the data a page has downloaded, by kind ("dandi-api", "nwb", "zarr", "baked"…), so tools can
// report what a page costs. Readers in this package count themselves; also on globalThis.__figletsNet.
// (Cross-origin downloads report no sizes in the browser's own Resource Timing, so these are the numbers to use.)

export type NetCount = { requests: number; bytes: number };
export type NetStats = { total: NetCount; byKind: Record<string, NetCount> };

const stats: NetStats = { total: { requests: 0, bytes: 0 }, byKind: {} };
(globalThis as { __figletsNet?: NetStats }).__figletsNet = stats;

/** Count a download (or bytes only, with `requests` 0). */
export function countNet(kind: string, bytes: number, requests = 1) {
  const k = (stats.byKind[kind] ??= { requests: 0, bytes: 0 });
  k.requests += requests;
  k.bytes += bytes;
  stats.total.requests += requests;
  stats.total.bytes += bytes;
}

/** A copy of the counters so far. */
export function netStats(): NetStats {
  return JSON.parse(JSON.stringify(stats));
}

/** fetch() that counts the response body's size under `kind` and returns it as an ArrayBuffer-backed Response. */
export async function countedFetch(kind: string, input: string, init?: RequestInit): Promise<Response> {
  const r = await fetch(input, init);
  const buf = await r.arrayBuffer();
  countNet(kind, buf.byteLength);
  return new Response(buf, { status: r.status, statusText: r.statusText, headers: r.headers });
}
