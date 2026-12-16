// Probe geometry, units and spikes for a session. Channel positions and unit metadata are small
// and streamed from the NWB file (paths and column names come from the EphysSchema); spike times
// come from the time-sorted chunks (spikes-by-time), from the shared cache or computed in the browser.
import { Resource } from "../core/index";
import type { RemoteH5 } from "../nwb/index";
import type { ChunkedSpikes } from "./spikes";
import type { Schema } from "./schema";

export type Channel = { row: number; relX: number; relY: number; ras: [number, number, number]; region: string; beryl: string; atlasId: number };
export type Trajectory = { source: string; ml: number; ap: number; dv: number; depth: number; theta: number; phi: number };
export type Probe = {
  name: string; model: string; channels: Channel[]; trajectories: Trajectory[];
  /** contiguous runs of the same Beryl region along the shank, tip first */
  runs: { beryl: string; from: number; to: number }[];
  /** whether the channels have brain coordinates (from the localization table) */
  located: boolean;
  /** set when the site positions are assumed (from the probe's design), not read from the file */
  layoutNote?: string;
};
export type Unit = {
  /** is the unit's position on its shank known (a depth or a peak channel with site positions)? */
  positioned?: boolean;
  /** index into the derived spike files' unit list (== position in Units.list) */
  index: number; row: number; probe: string; region: string; beryl: string;
  ras: [number, number, number]; depthFromTip: number; /** lateral position (µm) of the peak channel on the shank */ relX: number;
  firingRate: number; amplitude: number; ptt: number; quality: number; ksLabel: string;
};

const s = (v: any) => (v instanceof Uint8Array ? new TextDecoder().decode(v) : String(v ?? ""));

export class Probes extends Resource {
  list: Probe[] = [];
  constructor(private h5: () => RemoteH5, private schema: Schema) { super("probes", "Probe geometry & brain regions", "ephys"); }
  /** do any probes have brain coordinates? (the brain view needs them) */
  get located() { return this.list.some((p) => p.located); }
  protected async doLoad() {
    const h5 = this.h5(), r = (p: string) => h5.tryRead(p, { priority: 1 }), S = this.schema, E = S.electrodes, Lc = S.localization;
    const L = Lc?.path;
    const [x, y, z, probeName, region, beryl, atlasId, relX, relY, group] = await Promise.all([
      L ? r(`${L}/${Lc!.x ?? "x"}`) : undefined, L ? r(`${L}/${Lc!.y ?? "y"}`) : undefined, L ? r(`${L}/${Lc!.z ?? "z"}`) : undefined,
      L ? r(`${L}/${Lc!.probe ?? "probe_name"}`) : undefined, L ? r(`${L}/${Lc!.region ?? "brain_region"}`) : undefined,
      L ? r(`${L}/${Lc!.beryl ?? "beryl_location"}`) : undefined, L ? r(`${L}/${Lc!.atlasId ?? "atlas_id"}`) : undefined,
      r(`${E}/rel_x`), r(`${E}/rel_y`), r(`${E}/${S.electrodeProbe}`),
    ]);
    const located = !!x;
    const n = x?.length ?? relY?.length ?? group?.length ?? 0;
    if (!n) return false;
    // no site positions in the file: the schema's layout (the probe's design), flagged as assumed
    let lay: ((i: number) => { relX: number; relY: number }) | null = null;
    if (!relY && S.layout) {
      const extra = await Promise.all((S.layoutColumns ?? []).map((c) => r(`${E}/${c}`)));
      const cols = (i: number) => Object.fromEntries((S.layoutColumns ?? []).map((c, j) => [c, extra[j]?.[i]]));
      const seen = new Map<string, number>();
      const idx = Array.from({ length: n }, (_, i) => { const g = s(probeName?.[i] ?? group?.[i] ?? "probe"), k = seen.get(g) ?? 0; seen.set(g, k + 1); return k; });
      lay = (i) => S.layout!({ row: i, group: s(probeName?.[i] ?? group?.[i] ?? "probe"), index: idx[i], cols: cols(i) });
    }
    // without brain coordinates, the electrodes table's own location column names the region
    const fallbackRegion = located ? undefined : await r(`${E}/location`);
    const by = new Map<string, Channel[]>();
    for (let i = 0; i < n; i++) {
      const p = s(probeName?.[i] ?? group?.[i] ?? "probe");
      if (!by.has(p)) by.set(p, []);
      // placeholder locations ("unknown", "none") mean no region
      const clean = (x: string) => (/^(unknown|none|nan|n\/a)$/i.test(x.trim()) ? "" : x);
      const reg = clean(s(region?.[i] ?? fallbackRegion?.[i] ?? "")), ber = clean(s(beryl?.[i] ?? reg));
      const pos = lay ? lay(i) : { relX: Number(relX?.[i] ?? 0), relY: Number(relY?.[i] ?? 0) };
      by.get(p)!.push({ row: i, relX: pos.relX, relY: pos.relY, ras: located ? [x[i], y[i], z[i]] : [0, 0, 0], region: reg, beryl: ber, atlasId: Number(atlasId?.[i] ?? 0) });
    }
    for (const [name, chans] of by) {
      chans.sort((a, b) => a.relY - b.relY || a.relX - b.relX);
      const dev = await h5.info(`${S.devices}/${name}`).catch(() => null);
      const model = String(dev?.attrs?.description ?? "").match(/A (\S+) probe/)?.[1] ?? "";
      const T = S.trajectories ? `${S.trajectories}/${name}` : null;
      const tv = T ? await Promise.all(["trajectory_source", "ml", "ap", "dv", "depth_um", "theta", "phi"].map((k) => r(`${T}/${k}`))) : [];
      const trajectories: Trajectory[] = tv[0] ? Array.from(tv[0] as ArrayLike<any>, (src, i) => ({
        source: s(src), ml: tv[1][i], ap: tv[2][i], dv: tv[3][i], depth: tv[4][i], theta: tv[5][i], phi: tv[6][i],
      })) : [];
      const runs: Probe["runs"] = [];
      chans.forEach((c, i) => { const last = runs.at(-1); if (last && last.beryl === c.beryl) last.to = i; else runs.push({ beryl: c.beryl, from: i, to: i }); });
      this.list.push({ name, model, channels: chans, trajectories, runs, located, layoutNote: lay ? S.layoutNote ?? "assumed site positions (not in the file)" : undefined });
    }
    this.list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));   // shank2 before shank10
  }
  get(name: string) { return this.list.find((p) => p.name === name); }
}

export class Units extends Resource {
  list: Unit[] = [];
  constructor(private h5: () => RemoteH5, private spikes: ChunkedSpikes, private probes: Probes, private schema: Schema, private duration: () => number) {
    super("units", "Unit metadata", "ephys");
    this.absentNote = "units need the spike data (not in the shared cache yet)";
  }
  protected async doLoad() {
    // probe geometry is optional (some datasets have none): units then have no position or region
    await Promise.all([this.spikes.load(), this.probes.load()]);
    if (!this.spikes.ready) return false;
    const h5 = this.h5(), r = (c?: string) => (c ? h5.tryRead(`${this.schema.units}/${c}`, { priority: 1 }) : Promise.resolve(undefined));
    const C = this.schema.columns;
    const [pn, dist, maxE, fr, amp, ptt, q, ks, stIdx, reg] = await Promise.all([C.probe, C.depth, C.peakChannel, C.rate, C.amplitude, C.ptt, C.quality, C.label, C.rate ? undefined : "spike_times_index", C.region].map(r));
    const pname = this.schema.probeName ?? s;
    // each unit's electrode group by object reference (its name is the probe / shank)
    const refs = C.probeRef ? await h5.refs(`${this.schema.units}/${C.probeRef}`, 1).catch(() => null) : null;
    const byRef = refs?.map((p) => p.split("/").pop() ?? "");
    const byRow = new Map<number, { probe: string; ch: Channel }>();
    for (const p of this.probes.list) for (const ch of p.channels) byRow.set(ch.row, { probe: p.name, ch });
    const T = this.duration() || 1;
    this.list = this.spikes.unitIds.map((row, index) => {
      const me = Number(maxE?.[row] ?? -1), peakHit = byRow.get(me);
      const probeName = byRef?.[row] || (pn ? pname(pn[row]) : peakHit?.probe ?? this.probes.list[0]?.name ?? "");
      const probe = this.probes.get(probeName);
      const d = dist ? Number(dist[row] ?? 0) : peakHit?.ch.relY ?? 0;
      const chans = probe?.channels ?? [];
      // position along the shank at the unit's distance from the tip, nudged sideways by its peak channel's column
      let ras: [number, number, number] = [0, 0, 0], region = "", beryl = "", relX = 35;
      if (chans.length) {
        let i = chans.findIndex((c) => c.relY >= d); if (i < 0) i = chans.length - 1;
        const a = chans[Math.max(0, i - 1)], b = chans[i];
        const f = b.relY > a.relY ? (d - a.relY) / (b.relY - a.relY) : 0;
        ras = [0, 1, 2].map((k) => a.ras[k] + (b.ras[k] - a.ras[k]) * Math.max(0, Math.min(1, f))) as [number, number, number];
        const peak = chans.find((c) => c.row === me) ?? b;
        ras[0] += (peak.relX - 35) * 1.2;
        region = peak.region || b.region; beryl = peak.beryl || b.beryl; relX = peak.relX;
      }
      if (reg) { region = s(reg[row]); beryl = region; }
      if (!beryl && this.schema.region) { region = beryl = this.schema.region; }
      const rate = fr ? Number(fr[row] ?? 0) : stIdx ? (Number(stIdx[row]) - (row ? Number(stIdx[row - 1]) : 0)) / T : 0;
      return {
        index, row, probe: probeName, region, beryl, ras, depthFromTip: d, relX, positioned: !!dist || !!peakHit,
        firingRate: rate, amplitude: Number(amp?.[row] ?? NaN), ptt: Number(ptt?.[row] ?? NaN),
        quality: Number(q?.[row] ?? 1), ksLabel: s(ks?.[row] ?? ""),
      };
    });
  }
}
