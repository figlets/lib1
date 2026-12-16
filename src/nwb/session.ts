// One session of a DANDI dataset: finds its assets (processed NWB, raw NWB, videos…), opens the main
// NWB file remotely and reads the standard metadata. Apps subclass or wrap it and declare their
// Resources (with the mappers in ./nwb) against `() => session.h5`.
import { RemoteH5 } from "./remoteH5";
import { assetLinks, listAssets, resolveAsset, type DandiAsset } from "./dandi";

export type NwbMeta = {
  sessionId: string; subject: string; lab: string; institution: string; start: string; protocol: string;
  description: string; sex: string; species: string; dob: string; weight: string; age: string;
  experimentDescription: string; experimenter: string; relatedPublications: string[];
  /** seconds; the timeline's extent */
  duration: number;
};

export type NwbSessionOptions = {
  dandiset: string;
  /** glob that lists this session's assets, e.g. `*ses-${id}*` or `sub-X/sub-X_ses-${id}*` */
  glob: (sessionId: string) => string;
  /** name each asset kind by a test on its path; `main` is the NWB file opened by `open()` */
  assets: Record<string, (path: string) => boolean> & { main: (path: string) => boolean };
  /** session length in seconds, once the main file is open (see endOfIntervals / endOfTimeSeries) */
  duration: (s: NwbSession) => Promise<number>;
  /** h5wasm workers for the main file (parallel reads); default 3 */
  workers?: number;
};

export class NwbSession {
  h5!: RemoteH5;
  assets: Record<string, DandiAsset | undefined> = {};
  meta!: NwbMeta;
  constructor(readonly sessionId: string, readonly opts: NwbSessionOptions) {}
  get dandiset() { return this.opts.dandiset; }
  get mainAsset() { return this.assets.main!; }

  /** Find the assets and open the main NWB file; throws if there is no main file. */
  async open() {
    const list = await listAssets(this.dandiset, this.opts.glob(this.sessionId));
    for (const a of list) for (const [k, test] of Object.entries(this.opts.assets)) if (!this.assets[k] && test(a.path)) this.assets[k] = a;
    if (!this.assets.main) throw new Error(`no NWB file found for session ${this.sessionId}`);
    const r = await resolveAsset(this.dandiset, this.assets.main.asset_id);
    this.h5 = new RemoteH5(r.url, r.size, this.opts.workers ?? 3);
    await this.h5.opened;
    const raw = (p: string) => this.h5.tryRead(p, { priority: 0 });
    const s = (p: string) => raw(p).then((v) => (v == null ? "" : Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(v as any, String).join(", ") : String(v)));
    const [subject, lab, institution, start, protocol, description, sex, species, dob, weight, age, experimentDescription, experimenter, pubs] = await Promise.all([
      s("general/subject/subject_id"), s("general/lab"), s("general/institution"), s("session_start_time"), s("general/protocol"),
      s("session_description"), s("general/subject/sex"), s("general/subject/species"), s("general/subject/date_of_birth"), s("general/subject/weight"),
      s("general/subject/age"), s("general/experiment_description"), s("general/experimenter"), raw("general/related_publications"),
    ]);
    const relatedPublications = pubs == null ? [] : (Array.isArray(pubs) || ArrayBuffer.isView(pubs) ? Array.from(pubs as any, String) : [String(pubs)]);
    this.meta = { sessionId: this.sessionId, subject, lab, institution, start, protocol, description, sex, species, dob, weight, age, experimentDescription, experimenter, relatedPublications, duration: 0 };
    this.meta.duration = await this.opts.duration(this);
  }

  /** A direct (range-request capable) URL for an asset kind, or null if this session has none. */
  async assetUrl(kind: string) {
    const a = this.assets[kind]; if (!a) return null;
    return (await resolveAsset(this.dandiset, a.asset_id)).url;
  }
  /** Open another NWB asset of this session (e.g. the raw file) with its own worker pool. */
  async openAsset(kind: string, workers = 1) {
    const a = this.assets[kind]; if (!a) return null;
    const r = await resolveAsset(this.dandiset, a.asset_id);
    const h5 = new RemoteH5(r.url, r.size, workers);
    await h5.opened;
    return h5;
  }
  /** Read one dataset from another asset, then close it (e.g. camera frame times kept only in the raw file). */
  async readFromAsset(kind: string, path: string, o: { priority?: number; onProgress?: (b: number) => void } = {}) {
    const h5 = await this.openAsset(kind); if (!h5) return undefined;
    try { return await h5.read(path, o).then((x) => x.value).catch(() => undefined); } finally { h5.close(); }
  }
  /** DANDI and Neurosift links for the main file. */
  links() { return assetLinks(this.dandiset, this.mainAsset.asset_id); }
}

/** Every session of a dandiset that has a main file matching `glob`, for a session picker. */
export async function listSessions(dandiset: string, glob: string, parse: (path: string) => SessionEntry | null): Promise<SessionEntry[]> {
  const list = await listAssets(dandiset, glob);
  return list.map((a) => parse(a.path)).filter((x): x is SessionEntry => !!x).sort((a, b) => a.label.localeCompare(b.label));
}
export type SessionEntry = { id: string; label: string; detail?: string };
