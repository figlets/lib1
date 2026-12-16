// Reading a study's index and summaries: the newest index generation from the shared cache, or the
// preview a dry run kept in this browser (IndexedDB), and each session's summary on request.
import { latestGeneration, readSet, type DerivedFiles } from "../derived-cache/index";
import { dandisetVersion } from "../nwb/index";
import { StudyIndex } from "../ephys/index";
import { indexPrefix, studyVersion, INDEX_FILES, SUMMARY_FILES, type StudyConfig } from "./config";

export type LoadedIndex = { index: StudyIndex; generation: number; source: "cache" | "local"; bytes: number };

/** The newest study index in the shared cache (null if there is none yet). */
export async function loadCachedIndex(c: StudyConfig, onStep?: (what: string) => void): Promise<LoadedIndex | null> {
  const v = await dandisetVersion(c.dandiset);
  onStep?.("finding the newest study index");
  const gen = await latestGeneration((g) => indexPrefix(c, v, g));
  if (!gen) return null;
  onStep?.(`loading generation ${gen}`);
  const r = await readSet(indexPrefix(c, v, gen), INDEX_FILES);
  if (!r) return null;
  return { index: StudyIndex.fromFiles(r.files), generation: gen, source: "cache", bytes: r.bytes };
}

// ---- a preview kept in this browser (IndexedDB), for a batch run without an upload key
const DB = "figlets-study", STORE = "index";
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function put(key: string, value: unknown) {
  const d = await db();
  await new Promise<void>((res, rej) => { const t = d.transaction(STORE, "readwrite"); t.objectStore(STORE).put(value, key); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  d.close();
}
async function get<T>(key: string): Promise<T | undefined> {
  const d = await db();
  const v = await new Promise<T | undefined>((res, rej) => { const r = d.transaction(STORE).objectStore(STORE).get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  d.close(); return v;
}
/** The study's preview in this browser: its index, and the summaries it computed. */
export function localIndex(c: StudyConfig) {
  const KEY = `${c.dandiset}/${c.key}/${studyVersion(c)}`;
  return {
    save: (files: DerivedFiles, generation: number) => put(KEY, { generation, savedAt: Date.now(), files: [...files] }),
    async load(): Promise<LoadedIndex | null> {
      const v = await get<{ generation: number; files: [string, Uint8Array][] }>(KEY);
      if (!v) return null;
      const files: DerivedFiles = new Map(v.files);
      return { index: StudyIndex.fromFiles(files), generation: v.generation, source: "local", bytes: [...files.values()].reduce((s, b) => s + b.byteLength, 0) };
    },
    saveSummary: (id: string, files: DerivedFiles) => put(`${KEY}/summary/${id}`, [...files]),
    summary: async (id: string): Promise<DerivedFiles | null> => { const v = await get<[string, Uint8Array][]>(`${KEY}/summary/${id}`); return v ? new Map(v) : null; },
  };
}

/** A session's summary: from the shared cache, or (for the preview) from this browser first. Kept in memory once read. */
const summaries = new Map<string, Promise<{ files: DerivedFiles; bytes: number } | null>>();
export function fetchSummary(c: StudyConfig, s: { id: string; summary: string }, source: "cache" | "local") {
  const k = `${c.key}:${source}:${s.id}`;
  let p = summaries.get(k);
  if (!p) {
    const fromCache = () => readSet(s.summary, SUMMARY_FILES).then((r) => (r ? { files: r.files, bytes: r.bytes } : null));
    p = source === "local" ? localIndex(c).summary(s.id).then((f) => (f ? { files: f, bytes: 0 } : fromCache())) : fromCache();
    p.catch(() => summaries.delete(k));
    summaries.set(k, p);
  }
  return p;
}
