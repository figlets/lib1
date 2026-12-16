// The study-wide batch job, run in the browser. For every session: the app's `prepare` opens it and
// reads what its trial design needs (trials, per-trial states…); then the spike times (from the shared
// cache, or computed from the NWB file), the units, the trial PSTHs and tests, a summary uploaded to
// the shared cache. Every few sessions, and at the end, a new generation of the study index is
// published for the study page. Sessions whose summary is already in the cache are skipped, so a run
// can be stopped and picked up again later, here or in another browser. Without an upload key it's a
// dry run: nothing is uploaded, and the index (and the summaries) are kept in this browser as a preview.
import { BatchRun, SkipJob, errText, fmtBytes, type JobContext, type JobOutcome, type Resource, type StageHandle } from "../core/index";
import { cache, getStoredUploadKey, readSet, UploadTask, latestGeneration } from "../derived-cache/index";
import { dandisetVersion } from "../nwb/index";
import { TrialPsth, summarizeTrialPsth, parseSummary, buildStudyIndex, StudyIndex, type EphysData, type TrialDesign, type SessionInfo, type StudyAddition, type Unit } from "../ephys/index";
import { summaryPrefix, indexPrefix, requiredSets, SUMMARY_FILES, INDEX_FILES, type StudyConfig, type StudyEntry, type StudySet } from "./config";
import { loadCachedIndex, localIndex } from "./data";

/** a session to do: its summary's prefix, every set it needs, and which of them aren't in the cache yet */
export type StudyJob = StudyEntry & { prefix: string; sets: StudySet[]; missing: string[] };
/** the lifetime asked for summaries and the index (the cache service caps it at its maximum) */
const TTL_DAYS = 365;
export type StudyBatchOptions = { indexEvery: number };
/** which of the sets aren't in the shared cache (checked `concurrency` at a time) */
async function missingSets(sets: StudySet[]): Promise<string[]> {
  const ok = await Promise.all(sets.map((x) => cache.exists(x.prefix).catch(() => false)));
  return sets.filter((_, i) => !ok[i]).map((x) => x.id);
}
const needs = (j: StudyJob) => j.missing.map((id) => j.sets.find((x) => x.id === id)?.label ?? id).join(", ");

/** wait for p, or throw when the run is stopped */
export function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((res, rej) => {
    const off = () => rej(signal.reason);
    signal.addEventListener("abort", off, { once: true });
    p.then((v) => { signal.removeEventListener("abort", off); res(v); }, (e) => { signal.removeEventListener("abort", off); rej(e); });
  });
}
/** load a resource, mirroring its progress and detail on a stage; throws if it fails */
export async function follow(r: Resource, st: StageHandle, signal: AbortSignal, load: () => Promise<void> = () => r.load()) {
  const off = r.onChange(() => st.progress(r.state.progress ?? 0, r.detail ?? undefined));
  try { await abortable(load(), signal); } finally { off(); }
  if (r.state.status === "error") throw new Error(`${r.label}: ${r.state.error}`);
}

/** What the app's `prepare` hands back for a session, once it's open and its design is known. */
export type PreparedSession = {
  ephys: EphysData;
  design: TrialDesign;
  /** what the summary says about the session (id, subject, trials…) */
  info: SessionInfo;
  /** options for summarizeTrialPsth (which splits to pool per region, how to name a unit's region) */
  summarize?: { splits?: string[]; region?: (u: Unit) => string };
};
/** What `prepare` gets besides the job's context: helpers, whether this run shares, and hooks for bytes and clean-up. */
export type PrepareTools = {
  follow: (r: Resource, st: StageHandle, load?: () => Promise<void>) => Promise<void>;
  abortable: <T>(p: Promise<T>) => Promise<T>;
  /** this run uploads to the shared cache (an upload key, not a dry run) */
  share: boolean;
  /** count bytes read besides the session's NWB file and the spikes, e.g. other derived sets (called every second) */
  bytes: (f: () => number) => void;
  /** run when the session is done with (or failed): close files */
  onClose: (f: () => void) => void;
  /** add an upload to wait for (e.g. a derived set the app computed and shares) */
  upload: (t: UploadTask) => void;
};
export type Prepare = (ctx: JobContext<StudyJob>, tools: PrepareTools) => Promise<PreparedSession>;

export class StudyBatch {
  readonly run: BatchRun<StudyJob>;
  opts: StudyBatchOptions = { indexEvery: 10 };
  version = "";
  /** summaries in memory (computed in this run, or fetched for the index) */
  private summaries = new Map<string, StudyAddition>();
  /** the newest index (from the cache, or built in this run) */
  index: { index: StudyIndex; generation: number; source: "cache" | "local" | "built" } | null = null;
  private sinceIndex = 0;
  sessionsListed = 0;
  constructor(readonly config: StudyConfig, private prepare: Prepare) {
    this.run = new BatchRun<StudyJob>((ctx) => this.work(ctx), {
      afterJob: async (job) => { if (job.status === "done" && ++this.sinceIndex >= this.opts.indexEvery) await this.updateIndex(); },
      onFinish: async () => { await this.updateIndex(); },
    });
  }
  get dryRun() { return !getStoredUploadKey(); }

  /**
   * List the sessions and look up, for each, which of the sets it needs are already in the cache
   * (spike times, the app's sets, the summary, and its trial PSTHs where the index knows them). A
   * session with all of them is done; the others are redone, and only what's missing is shared.
   */
  async survey(onProgress: (done: number, total: number, what: string) => void) {
    const R = this.run, c = this.config;
    onProgress(0, 0, "listing the sessions on DANDI");
    this.version = await dandisetVersion(c.dandiset);
    const list = await c.listSessions();
    this.sessionsListed = list.length;
    R.addLog(`DANDI:${c.dandiset} version ${this.version}: ${list.length} sessions`);
    onProgress(0, list.length, "loading the study index");
    try {
      const L = await loadCachedIndex(c);
      if (L) { this.index = { index: L.index, generation: L.generation, source: "cache" }; R.addLog(`study index: generation ${L.generation} with ${L.index.meta.sessions.length} sessions, ${L.index.nUnits} units (${fmtBytes(L.bytes)})`); }
      else R.addLog("no study index in the shared cache yet");
    } catch (e) { R.addLog(`couldn't load the study index: ${errText(e)}`, "warn"); }
    // the PSTH sets' prefixes depend on each session's trials: known only for sessions in the index
    const psthOf = new Map((this.index?.index.meta.sessions ?? []).filter((s) => s.psth).map((s) => [s.id, s.psth!]));
    const metas: StudyJob[] = list.map((e) => {
      const sets = requiredSets(c, e, this.version), psth = psthOf.get(e.id);
      if (psth) sets.splice(sets.length - 1, 0, { id: "psth", label: "trial PSTHs", prefix: psth });
      return { ...e, prefix: summaryPrefix(c, this.version, e.asset), sets, missing: [] };
    });
    R.setJobs(metas.map((m) => ({ id: m.id, label: m.label, meta: m })));
    let done = 0, next = 0;
    const worker = async () => {
      while (next < metas.length) {
        const m = metas[next++], j = R.get(m.id)!;
        m.missing = await missingSets(m.sets);
        if (!m.missing.length) { j.status = "cached"; j.note = "everything in the shared cache"; }
        else j.note = `needs ${needs(m)}`;
        onProgress(++done, metas.length, "checking the shared cache");
        R.changed();
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    const complete = metas.filter((m) => !m.missing.length).length, tally = new Map<string, number>();
    for (const m of metas) for (const id of m.missing) tally.set(id, (tally.get(id) ?? 0) + 1);
    R.addLog(`${complete} of ${metas.length} sessions have everything in the shared cache${tally.size ? `; missing: ${[...tally].map(([id, n]) => `${metas[0].sets.find((x) => x.id === id)?.label ?? id} in ${n}`).join(", ")}` : ""}`);
    R.changed(true);
  }

  private async work(ctx: JobContext<StudyJob>): Promise<JobOutcome> {
    const { job, signal } = ctx, m = job.meta, share = !this.dryRun;
    // somebody else may have done some of it since the survey
    m.missing = await missingSets(m.sets);
    if (!m.missing.length) return { status: "cached", note: "everything appeared in the shared cache meanwhile" };
    ctx.log(`needs ${needs(m)}`);
    let prep: PreparedSession | null = null, P: TrialPsth | null = null;
    const uploads: UploadTask[] = [], closers: (() => void)[] = [], counters: (() => number)[] = [];
    let summaryUp = 0;
    const tally = () => {
      const E = prep?.ephys;
      ctx.bytes(counters.reduce((s, f) => s + f(), 0) + (E ? (E.session.h5?.bytes ?? 0) + E.spikes.bytesFetched : 0) + (P?.bytesFetched ?? 0),
        uploads.reduce((s, t) => s + t.bytesUploaded, 0) + summaryUp);
    };
    const ticker = setInterval(tally, 1000);
    try {
      prep = await this.prepare(ctx, {
        follow: (r, st, load) => follow(r, st, signal, load), abortable: (p) => abortable(p, signal), share,
        bytes: (f) => counters.push(f), onClose: (f) => closers.push(f), upload: (t) => uploads.push(t),
      });
      const E = prep.ephys;
      closers.push(() => E.session.h5?.close());

      let st = ctx.stage("spikes", "Spike times");
      E.spikesPolicy = share ? "share" : "memory";
      E.onUpload = (t) => uploads.push(t);
      await follow(E.spikes, st, signal);
      if (!E.spikes.ready) throw new SkipJob(`no spike times (${E.spikes.absentNote ?? "absent"})`);
      const sp = E.spikes;
      st.done(`${sp.manifest.units.length} units, ${(sp.nSpikes / 1e6).toFixed(1)} M spikes · ${sp.detail ?? ""}`);
      if (!sp.manifest.units.length) throw new SkipJob("no units in the spike set");

      st = ctx.stage("units", "Units and brain regions");
      await follow(E.units, st, signal, async () => { await E.probes.load(); await E.units.load(); });
      const units = E.units.list;
      const regions = new Set(units.map((u) => prep!.summarize?.region?.(u) ?? (u.beryl || "unknown")));
      st.done(`${units.length} units in ${regions.size} region${regions.size === 1 ? "" : "s"}${E.probes.located ? "" : " (no brain coordinates)"}`);

      st = ctx.stage("psth", "Trial PSTHs and tests");
      const design = prep.design;
      P = new TrialPsth(E, async () => design);
      P.opts.computeWithoutKey = true; P.opts.share = share;
      P.onUpload = (t) => uploads.push(t);
      await follow(P, st, signal);
      if (!P.ready) throw new Error(`trial PSTHs: ${P.state.status}${P.absentNote ? ` (${P.absentNote})` : ""}`);
      st.done(P.origin === "cache" ? "from the shared cache" : P.origin === "computed-shared" ? "computed here (sharing it)" : "computed here");

      // wait for the uploads (not fatal if they fail: the summary is what counts)
      const warn: string[] = [];
      for (const t of uploads) {
        st = ctx.stage(`up-${t.id}`, t.label.replace(/ to the cache$/, ""));
        await follow(t, st, signal).catch((e) => { if (signal.aborted) throw e; });
        if (t.state.status === "error") { warn.push(`${t.label} failed: ${t.state.error}`); st.skip(t.state.error); }
        else st.done(t.alreadyThere ? "already in the cache" : `${fmtBytes(t.totalBytes)} shared`);
      }
      for (const w of warn) ctx.log(w, "warn");

      st = ctx.stage("summary", share ? "Summarise and share" : "Summarise");
      const nUnits = units.filter((u) => u.index < P!.nUnits).length;
      const { summary, files } = summarizeTrialPsth(P, units, { session: prep.info, ...prep.summarize });
      const sigs = summary.contrasts.map((c) => `${c.label.toLowerCase()} ${summary.units.p[c.id].filter((p) => p != null && p < 0.01).length}`).join(", ");
      const summaryThere = !m.missing.includes("summary");
      if (share && !summaryThere) {
        const t = new UploadTask(`summary-${m.id}`, "Share the summary", m.prefix, files, TTL_DAYS);
        const off = t.onChange(() => { summaryUp = t.bytesUploaded; st.progress(t.state.progress ?? 0, t.detail); });
        await abortable(t.load(), signal).finally(off);
        if (t.state.status === "error") throw new Error(`uploading the summary: ${t.state.error}`);
      }
      this.summaries.set(m.id, { prefix: m.prefix, ...parseSummary(files) });
      if (!share) await localIndex(this.config).saveSummary(m.id, files).catch((e) => ctx.log(`couldn't keep the summary in this browser: ${errText(e)}`, "warn"));
      st.done(`${nUnits} units · p < 0.01: ${sigs}${summaryThere ? " · the summary was already in the cache" : ""}`);
      tally();
      return { status: "done", note: `${share ? `shared ${needs(m)} · ` : ""}${nUnits} units in ${summary.regions.length} region${summary.regions.length === 1 ? "" : "s"} · ${sigs}${warn.length ? ` · ${warn.length} upload warning${warn.length > 1 ? "s" : ""}` : ""}` };
    } finally {
      clearInterval(ticker); tally();
      for (const f of closers) { try { f(); } catch { /* already closed */ } }
    }
  }

  /**
   * Publish a new generation of the study index: the newest one plus the sessions summarised since
   * (computed in this run, or found in the cache but not yet indexed). Without an upload key it's
   * kept in this browser only.
   */
  async updateIndex(): Promise<void> {
    const R = this.run, c = this.config;
    this.sinceIndex = 0;
    R.activity = "updating the study index"; R.changed(true);
    try {
      // someone else may have published a newer one
      const latest = await latestGeneration((g) => indexPrefix(c, this.version, g));
      if (latest && (!this.index || (this.index.source !== "built" && latest > this.index.generation))) {
        R.activity = `loading study index generation ${latest}`; R.changed(true);
        const r = await readSet(indexPrefix(c, this.version, latest), INDEX_FILES);
        if (r) this.index = { index: StudyIndex.fromFiles(r.files), generation: latest, source: "cache" };
      }
      const base = this.index?.index ?? null, have = new Set(base?.meta.sessions.map((s) => s.id) ?? []);
      const todo = R.jobs.filter((j) => (j.status === "done" || j.status === "cached") && !have.has(j.id));
      if (!todo.length) { R.addLog("study index: nothing new to add"); return; }
      // fetch the summaries that aren't in memory (sessions summarised before this run)
      const fetch = todo.filter((j) => !this.summaries.has(j.id));
      let got = 0, bytes = 0;
      for (const j of fetch) {
        R.activity = `fetching summaries for the index (${got + 1} of ${fetch.length})`; R.changed();
        try {
          const r = await readSet(j.meta.prefix, SUMMARY_FILES);
          if (r) { this.summaries.set(j.id, { prefix: j.meta.prefix, ...parseSummary(r.files) }); bytes += r.bytes; }
        } catch (e) { R.addLog(`couldn't fetch the summary of ${j.label}: ${errText(e)}`, "warn"); }
        got++;
      }
      if (fetch.length) R.addLog(`fetched ${fetch.length} summaries (${fmtBytes(bytes)}) for the index`);
      const add = todo.map((j) => this.summaries.get(j.id)).filter((x): x is StudyAddition => !!x);
      if (!add.length) return;
      const gen = Math.max(latest, this.index?.generation ?? 0) + 1;
      R.activity = `building study index generation ${gen}`; R.changed(true);
      const built = buildStudyIndex({ base, add, generation: gen, extra: { sessionsListed: this.sessionsListed, dandisetVersion: this.version } });
      for (const w of built.warnings) R.addLog(w, "warn");
      const size = [...built.files.values()].reduce((s, b) => s + b.byteLength, 0);
      const n = built.meta.sessions.length;
      const what = `generation ${gen}: ${n} session${n === 1 ? "" : "s"}, ${built.meta.units.n} units, ${built.meta.regions.length} region${built.meta.regions.length === 1 ? "" : "s"} (${fmtBytes(size)})`;
      if (!this.dryRun) {
        R.activity = `uploading study index ${what}`; R.changed(true);
        const t = new UploadTask(`index-${gen}`, "Share the study index", indexPrefix(c, this.version, gen), built.files, TTL_DAYS);
        await t.load();
        if (t.state.status === "error") throw new Error(`uploading the study index: ${t.state.error}`);
        if (t.alreadyThere) { R.addLog(`study index generation ${gen} was published by someone else meanwhile; trying again on top of it`, "warn"); this.index = null; return this.updateIndex(); }
        R.addLog(`study index published: ${what}${t.expiresAt ? `; kept until ${t.expiresAt.slice(0, 10)}` : ""}`);
      } else R.addLog(`study index built (dry run, kept in this browser): ${what}`);
      this.index = { index: StudyIndex.fromFiles(built.files), generation: gen, source: "built" };
      await localIndex(c).save(built.files, gen).catch((e) => R.addLog(`couldn't keep the preview in this browser: ${errText(e)}`, "warn"));
    } catch (e) {
      R.addLog(`study index: ${errText(e)}`, "error");
    } finally { R.activity = null; R.changed(true); }
  }
}
