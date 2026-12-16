// DANDI archive REST helpers (all endpoints allow cross-origin browser requests).

const API = "https://api.dandiarchive.org/api";

export type DandiAsset = { asset_id: string; path: string; size: number };

const versions = new Map<string, Promise<string>>();
export function dandisetVersion(dandiset: string): Promise<string> {
  let p = versions.get(dandiset);
  if (!p) {
    p = fetch(`${API}/dandisets/${dandiset}/`).then((r) => r.json()).then((j) => j.most_recent_published_version?.version ?? "draft");
    versions.set(dandiset, p);
  }
  return p;
}

/** List assets matching a glob (e.g. "sub-X/*", "*desc-processed*"). */
export async function listAssets(dandiset: string, glob: string): Promise<DandiAsset[]> {
  const ver = await dandisetVersion(dandiset);
  const out: DandiAsset[] = [];
  let url: string | null = `${API}/dandisets/${dandiset}/versions/${ver}/assets/?glob=${encodeURIComponent(glob)}&page_size=1000`;
  while (url) {
    const j: { results: DandiAsset[]; next: string | null } = await (await fetch(url)).json();
    out.push(...j.results);
    url = j.next;
  }
  return out;
}

/** Direct S3 URL and size for an asset, so range requests go straight to the bucket. */
export async function resolveAsset(dandiset: string, assetId: string): Promise<{ url: string; size: number; path: string }> {
  const ver = await dandisetVersion(dandiset);
  const j = await (await fetch(`${API}/dandisets/${dandiset}/versions/${ver}/assets/${assetId}/`)).json();
  const urls: string[] = j.contentUrl ?? [];
  const url = urls.find((u) => u.includes("s3.amazonaws.com")) ?? urls[0];
  return { url, size: j.contentSize, path: j.path };
}

export async function assetLinks(dandiset: string, assetId: string) {
  const ver = await dandisetVersion(dandiset);
  return {
    dandiset: `https://dandiarchive.org/dandiset/${dandiset}/${ver}`,
    neurosift: `https://neurosift.app/nwb?url=${encodeURIComponent(`${API}/assets/${assetId}/download/`)}&dandisetId=${dandiset}&dandisetVersion=${ver}`,
  };
}

export type DandisetInfo = {
  name: string; description: string; citation: string; keywords: string[]; url: string; doi: string; license: string[];
  /** papers, protocols, code: [relation, url, name] */
  related: { relation: string; url: string; name: string }[];
};
const infos = new Map<string, Promise<DandisetInfo>>();
/** The dandiset's own metadata (name, description, citation, related papers…), for an "About" panel. */
export function dandisetInfo(dandiset: string): Promise<DandisetInfo> {
  let p = infos.get(dandiset);
  if (!p) {
    p = dandisetVersion(dandiset).then((ver) => fetch(`${API}/dandisets/${dandiset}/versions/${ver}/`)).then((r) => r.json()).then((m: any) => ({
      name: m.name ?? "", description: m.description ?? "", citation: m.citation ?? "", keywords: m.keywords ?? [], url: m.url ?? `https://dandiarchive.org/dandiset/${dandiset}`,
      doi: m.doi ?? "", license: m.license ?? [],
      related: (m.relatedResource ?? []).filter((r: any) => r.url || r.identifier)
        .map((r: any) => ({ relation: String(r.relation ?? "").replace(/^dcite:/, ""), url: r.url ?? r.identifier, name: r.name ?? r.url ?? r.identifier })),
    }));
    infos.set(dandiset, p);
  }
  return p;
}
