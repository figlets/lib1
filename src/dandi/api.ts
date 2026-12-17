// DANDI archive REST API, for the browser (every endpoint allows cross-origin requests).
// Results are cached per page load, so any number of panels can ask for the same thing.

export const DANDI_API = "https://api.dandiarchive.org/api";

/** One file of a dandiset (an NWB file, a video, a Zarr…). */
export type Asset = {
  asset_id: string;
  path: string; // e.g. "sub-mouse1/sub-mouse1_ses-1_behavior+ecephys.nwb"
  size: number; // bytes
  created?: string;
  modified?: string;
  zarr?: string | null; // set for Zarr assets
};

export type Named = { name?: string; identifier?: string; schemaKey?: string };

export type Contributor = {
  name: string;
  schemaKey?: "Person" | "Organization" | string;
  roleName?: string[]; // e.g. ["dcite:Author", "dcite:ContactPerson"]
  email?: string;
  identifier?: string; // ORCID for people
  affiliation?: { name?: string }[];
  includeInCitation?: boolean;
};

export type AssetsSummary = {
  numberOfBytes?: number;
  numberOfFiles?: number;
  numberOfSubjects?: number;
  numberOfSamples?: number;
  numberOfCells?: number;
  species?: Named[];
  approach?: Named[];
  measurementTechnique?: Named[];
  dataStandard?: Named[];
  variableMeasured?: string[];
};

/** The metadata of one version of a dandiset (DANDI schema; only the commonly used fields are typed). */
export type DandisetMeta = {
  identifier?: string; // "DANDI:000232"
  name: string;
  description?: string;
  version?: string;
  url?: string;
  doi?: string;
  citation?: string;
  license?: string[];
  keywords?: string[];
  contributor?: Contributor[];
  about?: Named[]; // anatomy, disorders…
  studyTarget?: string[];
  protocol?: string[];
  ethicsApproval?: { identifier?: string; contactPoint?: { name?: string } }[];
  relatedResource?: { relation?: string; url?: string; identifier?: string; name?: string; resourceType?: string }[];
  assetsSummary?: AssetsSummary;
  dateCreated?: string;
  datePublished?: string;
  [key: string]: unknown;
};

/** The dandiset's entry in the archive (both versions it may have). */
export type DandisetEntry = {
  identifier: string;
  created: string;
  modified: string;
  embargo_status?: string;
  contact_person?: string;
  draft_version?: VersionSummary | null;
  most_recent_published_version?: VersionSummary | null;
};
export type VersionSummary = { version: string; name: string; asset_count: number; size: number; status?: string; created?: string; modified?: string };

/** Full metadata of one asset (subject, session, techniques, download URLs…). */
export type AssetMeta = {
  path?: string;
  contentSize?: number;
  contentUrl?: string[];
  encodingFormat?: string;
  dateModified?: string;
  wasAttributedTo?: {
    identifier?: string; // subject id
    species?: Named;
    sex?: Named;
    age?: { value?: string; unitText?: string };
    genotype?: string | Named;
    strain?: Named;
  }[];
  wasGeneratedBy?: { name?: string; description?: string; startDate?: string; identifier?: string; schemaKey?: string }[];
  approach?: Named[];
  measurementTechnique?: Named[];
  variableMeasured?: { value?: string; schemaKey?: string }[];
  [key: string]: unknown;
};

const cache = new Map<string, Promise<unknown>>();

/** GET a DANDI API path (or full URL) as JSON, cached. */
export function dandiGet<T>(pathOrUrl: string): Promise<T> {
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${DANDI_API}${pathOrUrl}`;
  let p = cache.get(url) as Promise<T> | undefined;
  if (!p) {
    p = fetch(url).then(async (r) => {
      if (!r.ok) throw new Error(`DANDI API ${r.status} for ${url.replace(DANDI_API, "")}`);
      return r.json() as Promise<T>;
    });
    p.catch(() => cache.delete(url)); // let a later call retry
    cache.set(url, p);
  }
  return p;
}

export function getDandisetEntry(dandisetId: string): Promise<DandisetEntry> {
  return dandiGet<DandisetEntry>(`/dandisets/${dandisetId}/`);
}

export function getDandisetMeta(dandisetId: string, version: string): Promise<DandisetMeta> {
  return dandiGet<DandisetMeta>(`/dandisets/${dandisetId}/versions/${version}/`);
}

/**
 * Every asset of a dandiset version (paged, 1000 at a time), optionally only those matching a glob
 * such as "sub-*\/*.nwb" or "*ecephys*". `max` stops early for very large dandisets.
 */
export function listAssets(
  dandisetId: string,
  version: string,
  opts: { glob?: string; max?: number; onProgress?: (loaded: number, total: number) => void } = {},
): Promise<Asset[]> {
  const key = `assets:${dandisetId}:${version}:${opts.glob ?? ""}:${opts.max ?? ""}`;
  let p = cache.get(key) as Promise<Asset[]> | undefined;
  if (!p) {
    p = (async () => {
      const out: Asset[] = [];
      const glob = opts.glob ? `&glob=${encodeURIComponent(opts.glob)}` : "";
      let url: string | null = `${DANDI_API}/dandisets/${dandisetId}/versions/${version}/assets/?page_size=1000&order=path${glob}`;
      while (url && out.length < (opts.max ?? Infinity)) {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`DANDI API ${r.status} listing assets`);
        const j: { count: number; next: string | null; results: Asset[] } = await r.json();
        out.push(...j.results);
        opts.onProgress?.(out.length, j.count);
        url = j.next;
      }
      return opts.max ? out.slice(0, opts.max) : out;
    })();
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

export function getAssetMeta(assetId: string): Promise<AssetMeta> {
  return dandiGet<AssetMeta>(`/assets/${assetId}/`);
}

/** The asset's direct S3 URL (for range requests, e.g. by RemoteH5) and size. */
export async function resolveAssetUrl(assetId: string): Promise<{ url: string; size: number }> {
  const m = await getAssetMeta(assetId);
  const urls = m.contentUrl ?? [];
  const url = urls.find((u) => u.includes("s3.amazonaws.com")) ?? urls[0] ?? downloadUrl(assetId);
  return { url, size: m.contentSize ?? 0 };
}

export const downloadUrl = (assetId: string) => `${DANDI_API}/assets/${assetId}/download/`;
export const dandisetUrl = (dandisetId: string, version: string) => `https://dandiarchive.org/dandiset/${dandisetId}/${version}`;
export const neurosiftUrl = (dandisetId: string, version: string, assetId: string) =>
  `https://neurosift.app/nwb?url=${encodeURIComponent(downloadUrl(assetId))}&dandisetId=${dandisetId}&dandisetVersion=${version}`;
export const neurosiftDandisetUrl = (dandisetId: string) => `https://neurosift.app/dandiset/${dandisetId}`;

// ---- paths (BIDS-like names: sub-<label>/sub-<label>_ses-<label>_<suffix>.<ext>) ----

export type ParsedPath = {
  dir: string;
  name: string;
  ext: string; // ".nwb", ".mp4", ".nwb.zarr"…
  subject?: string; // from "sub-<label>"
  session?: string; // from "ses-<label>"
  entities: Record<string, string>; // every key-value entity, e.g. {sub, ses, task, run, acq}
  suffix?: string; // e.g. "behavior+ecephys", "image", "ecephys"
};

export function parsePath(path: string): ParsedPath {
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash) : "";
  const name = path.slice(slash + 1);
  const m = /(\.nwb\.zarr|\.ome\.zarr|\.nii\.gz|\.[A-Za-z0-9]+)$/.exec(name);
  const ext = m ? m[1].toLowerCase() : "";
  const stem = ext ? name.slice(0, -ext.length) : name;
  const entities: Record<string, string> = {};
  let suffix: string | undefined;
  for (const part of stem.split("_")) {
    const kv = /^([A-Za-z]+)-(.+)$/.exec(part);
    if (kv) entities[kv[1]] = kv[2];
    else suffix = part;
  }
  // Folder names like "sub-X" or "ses-Y" count too.
  for (const seg of dir.split("/")) {
    const kv = /^(sub|ses)-(.+)$/.exec(seg);
    if (kv && !entities[kv[1]]) entities[kv[1]] = kv[2];
  }
  return { dir, name, ext, subject: entities.sub, session: entities.ses, entities, suffix };
}

export function fmtBytes(b: number): string {
  if (!Number.isFinite(b)) return "–";
  const u = ["B", "kB", "MB", "GB", "TB", "PB"];
  let i = 0;
  while (b >= 1000 && i < u.length - 1) {
    b /= 1000;
    i++;
  }
  return `${b < 10 && i ? b.toFixed(1) : Math.round(b)} ${u[i]}`;
}

/** "dcite:ContactPerson" → "Contact person" */
export function roleLabel(role: string): string {
  const r = role.replace(/^dcite:/, "");
  return r.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase()).replace(/ (\w)/g, (_, c) => ` ${c.toLowerCase()}`);
}
