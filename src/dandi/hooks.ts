// React hooks over the DANDI API and NWB files. Each returns {data, error, loading}.
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { RemoteH5 } from "../nwb/index";
import { getAssetMeta, getDandisetMeta, listAssets, resolveAssetUrl, type Asset, type AssetMeta, type DandisetMeta } from "./api";
import { dandiZarrUrl, openOmeZarr } from "../volume/index";

export type Async<T> = { data: T | undefined; error: string | undefined; loading: boolean };

/** Run an async function when `deps` change; the result of a stale call is dropped. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const [state, setState] = useState<Async<T>>({ data: undefined, error: undefined, loading: true });
  useEffect(() => {
    let live = true;
    setState((s) => ({ data: s.data, error: undefined, loading: true }));
    fn().then(
      (data) => live && setState({ data, error: undefined, loading: false }),
      (e) => live && setState({ data: undefined, error: String(e?.message ?? e), loading: false }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

// ---- which dandiset (set once by the shell; every panel reads it) ----

export type DandisetRef = { dandisetId: string; version: string };
export const DandisetContext = createContext<DandisetRef>({ dandisetId: "000000", version: "draft" });
export const useDandisetRef = () => useContext(DandisetContext);

/** The dandiset's metadata (name, description, contributors, assetsSummary…). */
export function useDandiset(): Async<DandisetMeta> {
  const { dandisetId, version } = useDandisetRef();
  return useAsync(() => getDandisetMeta(dandisetId, version), [dandisetId, version]);
}

/** Every asset (or those matching `glob`), with loading progress for big dandisets. */
export function useAssets(opts: { glob?: string; max?: number } = {}): Async<Asset[]> & { progress: [number, number] } {
  const { dandisetId, version } = useDandisetRef();
  const [progress, setProgress] = useState<[number, number]>([0, 0]);
  const state = useAsync(
    () => listAssets(dandisetId, version, { ...opts, onProgress: (a, b) => setProgress([a, b]) }),
    [dandisetId, version, opts.glob, opts.max],
  );
  return { ...state, progress };
}

export function useAssetMeta(assetId: string | undefined): Async<AssetMeta> {
  return useAsync(() => (assetId ? getAssetMeta(assetId) : Promise.reject(new Error("No asset"))), [assetId]);
}

// ---- NWB files ----

const openFiles = new Map<string, Promise<RemoteH5>>();

/** Open an NWB (HDF5) asset for reading with range requests. Shared: the same asset opens once. */
export function openNwb(assetId: string): Promise<RemoteH5> {
  let p = openFiles.get(assetId);
  if (!p) {
    p = resolveAssetUrl(assetId).then(async ({ url, size }) => {
      const h5 = new RemoteH5(url, size);
      await h5.opened;
      return h5;
    });
    p.catch(() => openFiles.delete(assetId));
    openFiles.set(assetId, p);
  }
  return p;
}

/**
 * Open an NWB file just for `fn` and close it afterwards (its workers stop). For bakes and other batch work
 * over many files, where the shared `openNwb` cache would keep every file open.
 */
export async function withNwb<T>(assetId: string, fn: (h5: RemoteH5) => Promise<T>): Promise<T> {
  const { url, size } = await resolveAssetUrl(assetId);
  const h5 = new RemoteH5(url, size, 1);
  try {
    await h5.opened;
    return await fn(h5);
  } finally {
    h5.close();
  }
}

export function useNwb(assetId: string | undefined): Async<RemoteH5> {
  return useAsync(() => (assetId ? openNwb(assetId) : Promise.reject(new Error("No asset"))), [assetId]);
}

/** Read one dataset of an NWB asset (undefined if it is missing). Keep reads small: this is all in memory. */
export function useNwbValue<T = unknown>(assetId: string | undefined, path: string): Async<T | undefined> {
  return useAsync(async () => {
    if (!assetId) return undefined;
    const h5 = await openNwb(assetId);
    return h5.tryRead<T>(path);
  }, [assetId, path]);
}

// ---- routing: "#/" is the overview, "#/asset/<asset_id>" a single file (session) ----

export type Route = { page: "overview" } | { page: "asset"; assetId: string; path?: string };

function parseHash(): Route {
  const m = /^#\/asset\/([0-9a-f-]{36})(?:\?path=(.*))?$/.exec(location.hash);
  return m ? { page: "asset", assetId: m[1], path: m[2] ? decodeURIComponent(m[2]) : undefined } : { page: "overview" };
}

export function useRoute(): Route {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(parseHash, [hash]);
}

/** Link to a file's page; pass the path too so the page can show it before the metadata loads. */
export const assetHref = (asset: { asset_id: string; path?: string }) =>
  `#/asset/${asset.asset_id}${asset.path ? `?path=${encodeURIComponent(asset.path)}` : ""}`;
export const overviewHref = "#/";

/**
 * Start opening a file before it is needed (e.g. on hover): its metadata, and for NWB files the HDF5
 * workers and the file's header, for OME-Zarr images the multiscale metadata. Errors are ignored here;
 * the page that uses the file reports them.
 */
export function prefetchAsset(asset: Pick<Asset, "asset_id" | "path"> & { zarr?: string | null }) {
  getAssetMeta(asset.asset_id).catch(() => {});
  if (asset.path.endsWith(".nwb")) openNwb(asset.asset_id).catch(() => {});
  else if (asset.path.endsWith(".ome.zarr") && asset.zarr) openOmeZarr(dandiZarrUrl(asset.zarr)).catch(() => {});
}
