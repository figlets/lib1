// A session's ephys: probes, units and time-sorted spikes, read from its NWB file per the
// EphysSchema. Spike times come from the shared derived-data cache when someone has computed them;
// otherwise a browser with an upload key computes them once and shares them. An optional second
// unit set ("other" units) is prepared and loaded only on request, then merged after the main set.
import { dandisetVersion, type NwbSession } from "../nwb/index";
import { cache, setPrefix, getStoredUploadKey, UploadTask } from "../derived-cache/index";
import { ChunkedSpikes } from "./spikes";
import { Probes, Units } from "./ephys";
import { computeSpikesByTime, VERSION as SPIKES_VERSION } from "./spikes-by-time";
import { resolveSchema, type EphysSchema, type Schema, type UnitSet } from "./schema";

type Which = "main" | "other";

export class EphysData {
  readonly schema: Schema;
  probes: Probes;
  units: Units;
  spikes: ChunkedSpikes;
  /** the optional second unit set: prepared and loaded only on request, then merged into `spikes` */
  otherSpikes: ChunkedSpikes;
  /** whether the main spike set is in the shared cache (set by checkSpikesCached) */
  spikesCache: "unknown" | "checking" | "cached" | "missing" = "unknown";
  /** called when a computed set starts uploading to the shared cache (show it in the loading panel) */
  onUpload: ((t: UploadTask) => void) | null = null;
  /**
   * What to do when the main spike set isn't in the shared cache: "default" computes and shares it
   * only with an upload key; "memory" computes it here and keeps it in memory (never uploads);
   * "share" computes it and shares it if there's a key (else keeps it in memory). Batch jobs set it.
   */
  spikesPolicy: "default" | "memory" | "share" = "default";

  constructor(readonly session: NwbSession, schema: EphysSchema) {
    this.schema = resolveSchema(schema);
    const h5 = () => session.h5;
    this.spikes = new ChunkedSpikes("spikes", "Spike times", (r) => this.locateSpikes(r, "main"), "ephys");
    this.spikes.absentNote = "not in the shared cache yet";
    this.otherSpikes = new ChunkedSpikes("spikes-other", `Spike times (${this.schema.text.otherUnits})`, (r) => this.locateSpikes(r, "other"), "ephys");
    this.otherSpikes.absentNote = "not prepared yet";
    this.probes = new Probes(h5, this.schema);
    this.units = new Units(h5, this.spikes, this.probes, this.schema, () => session.meta?.duration ?? 0);
  }
  get h5() { return this.session.h5; }
  get hasOtherSet() { return !!this.schema.sets.other; }
  get resources() { return [this.probes, this.units, this.spikes, this.otherSpikes]; }

  private set(which: Which): UnitSet { return which === "main" ? this.schema.sets.main : this.schema.sets.other!; }
  private async spikesPrefix(which: Which = "main") {
    const S = this.session, asset = S.mainAsset.asset_id, version = await dandisetVersion(S.dandiset);
    return { asset, version, prefix: setPrefix({ namespace: "dandi", source: [S.dandiset, version, asset], transform: this.set(which).transform, version: SPIKES_VERSION }) };
  }
  /** developer option: ?derived=local reads files written by tools/preprocess_ibl_session.py into public/derived/ */
  get localDerived() { return new URLSearchParams(location.search).get("derived") === "local"; }
  /** can this browser prepare a missing set (local mode, or with an upload key)? */
  get canPrepare() { return this.localDerived || !!getStoredUploadKey(); }

  /** Look up (only) whether the main spike set is in the shared cache. */
  async checkSpikesCached(): Promise<boolean> {
    if (this.localDerived) { this.spikesCache = "cached"; return true; }
    this.spikesCache = "checking";
    const { prefix } = await this.spikesPrefix();
    const ok = !!(await cache.baseUrl(prefix).catch(() => null));
    this.spikesCache = ok ? "cached" : "missing";
    return ok;
  }

  // ------------------------------------------------------------------ the other units (opt-in)
  /** whether the other units are merged into `spikes` (and so into the unit list) */
  includeOther = false;
  /** set by prepareOther(): the other units may be computed here (and shared) if they're missing */
  private computeOther = false;
  private otherListeners = new Set<() => void>();
  onOtherChange(f: () => void) { this.otherListeners.add(f); return () => this.otherListeners.delete(f); }
  private emitOther() { for (const f of this.otherListeners) f(); }
  /** Merge the other units in (loading them from the cache if they're there), or take them out. */
  async setIncludeOther(on: boolean) {
    if (!this.hasOtherSet) return;
    this.includeOther = on; this.emitOther();
    if (on) {
      if (this.otherSpikes.state.status === "absent") await this.otherSpikes.reload(); else await this.otherSpikes.load();
      if (!this.includeOther) return;
      if (!this.otherSpikes.ready) { this.emitOther(); return; }
      await this.spikes.load();
      this.spikes.attach(this.otherSpikes);
    } else this.spikes.attach(null);
    await this.units.reload();
    this.emitOther();
  }
  /** The explicit step: compute the other units in this browser (needs an upload key) and share them, then merge them in. */
  async prepareOther() {
    this.computeOther = true;
    await this.otherSpikes.reload();
    await this.setIncludeOther(true);
  }

  /**
   * Find a spikes-by-time set in the shared cache. If it's missing, compute it here and share it, but
   * only with an upload key, and for the other units only after prepareOther().
   */
  private async locateSpikes(r: ChunkedSpikes, which: Which) {
    const other = which === "other";
    if (other && !this.hasOtherSet) return null;
    // (a missing other-units set can be computed in memory in local mode, without sharing)
    if (this.localDerived) {
      const baseUrl = `./derived/${this.session.sessionId}${other ? "/other" : ""}`;
      const have = await fetch(`${baseUrl}/manifest.json`).then((x) => x.ok && !(x.headers.get("content-type") ?? "").includes("html")).catch(() => false);
      if (have || !other || !this.computeOther) { r.detail = "local files (public/derived)"; return have || !other ? { baseUrl } : null; }
      const { asset, version } = await this.spikesPrefix(which);
      const files = await this.compute(r, which, asset, version);
      r.detail = "computed in your browser (local mode: not shared)";
      return { files };
    }
    const { asset, version, prefix } = await this.spikesPrefix(which);
    r.detail = "checking the shared cache"; r.setState({ progress: 0.02 });
    const base = await cache.baseUrl(prefix).catch((e) => { console.warn("derived cache unavailable", e); return null; });
    if (base) { r.detail = "from the shared cache"; if (!other) this.spikesCache = "cached"; return { baseUrl: base }; }
    if (!other) this.spikesCache = "missing";
    if (other && !this.computeOther) { r.detail = undefined; r.absentNote = "not prepared yet"; return null; }
    // everything goes through the shared cache: compute here only for someone who can share it
    // (or, for datasets that allow it, compute here without sharing)
    const policy = other ? "default" : this.spikesPolicy;
    if (policy === "memory" || (policy === "share" && !getStoredUploadKey()) || (!getStoredUploadKey() && this.schema.computeWithoutKey)) {
      const files = await this.compute(r, which, asset, version);
      r.detail = policy === "memory" ? "computed in your browser (not shared)" : "computed in your browser (not shared: add an upload key to share it)";
      return { files };
    }
    if (!getStoredUploadKey()) {
      r.detail = undefined;
      r.absentNote = "not in the shared cache yet: add an upload key (under Show more) to compute and share it";
      return null;
    }
    const files = await this.compute(r, which, asset, version);
    r.detail = "computed in your browser, sharing to the cache";
    const task = new UploadTask(other ? "upload-spikes-other" : "upload-spikes", other ? `Sharing the ${this.schema.text.otherUnits}' spike times to the cache` : "Sharing spike times to the cache", prefix, files);
    this.onUpload?.(task);
    task.load().then(() => { r.detail = task.ready ? "computed and shared to the cache" : "computed (sharing failed)"; r.setState({}); });
    return { files };
  }
  private compute(r: ChunkedSpikes, which: Which, asset: string, version: string) {
    const S = this.session;
    return computeSpikesByTime({
      h5: S.h5, dandiset: S.dandiset, dandisetVersion: version, session: S.sessionId, processedAsset: asset, sessionEnd: S.meta.duration,
      set: this.set(which), unitsPath: this.schema.units,
      onProgress: (f, what) => { r.detail = `computing in your browser: ${what}`; r.setState({ progress: 0.05 + 0.95 * f }); },
    });
  }

  /** After an upload key is saved: try again for derived data that was missing for lack of one. */
  retryDerived() {
    if (this.spikes.state.status === "absent") { this.spikes.reload(); if (this.units.state.status === "absent") this.units.reload(); }
  }
}
