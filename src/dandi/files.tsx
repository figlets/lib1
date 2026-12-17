// Small files of a dandiset (BIDS sidecars, READMEs, participants tables…), and a preview of any file by type.
import { Fragment, type ReactNode } from "react";
import { countNet } from "../core/net";
import { downloadUrl, parsePath, resolveAssetUrl, type Asset } from "./api";
import { assetHref, useAsync, useAssetMeta } from "./hooks";
import { Empty, KeyValue, Loaded, NwbSessionInfo, NwbTree } from "./components";
import { VideoPlayer } from "./video";
import { NiftiInfo, OmeZarrInfo, VolumeThumbnail, VolumeViewer, dandiZarrUrl, useNiftiHeader, useOmeZarr } from "../volume/index";

const textCache = new Map<string, Promise<string>>();

/** The text of a small asset (JSON, TSV, Markdown…). Refuses files over `maxBytes`. */
export function fetchAssetText(assetId: string, maxBytes = 4_000_000): Promise<string> {
  let p = textCache.get(assetId);
  if (!p) {
    p = (async () => {
      const r = await fetch(downloadUrl(assetId));
      if (!r.ok) throw new Error(`HTTP ${r.status} downloading the file`);
      const n = Number(r.headers.get("content-length") ?? 0);
      if (n > maxBytes) throw new Error(`The file is too large to show (${n} bytes).`);
      const text = await r.text();
      countNet("dandi-files", text.length);
      return text;
    })();
    p.catch(() => textCache.delete(assetId));
    textCache.set(assetId, p);
  }
  return p;
}

export function useAssetText(assetId: string | undefined) {
  return useAsync(() => (assetId ? fetchAssetText(assetId) : Promise.reject(new Error("No file"))), [assetId]);
}

export function useAssetJson<T = unknown>(assetId: string | undefined) {
  return useAsync(async () => (assetId ? (JSON.parse(await fetchAssetText(assetId)) as T) : Promise.reject(new Error("No file"))), [assetId]);
}

/** The first asset whose path matches (a RegExp, or a string: exact path, else the end of the path). */
export function findAsset(assets: Asset[], pattern: string | RegExp): Asset | undefined {
  if (pattern instanceof RegExp) return assets.find((a) => pattern.test(a.path));
  return assets.find((a) => a.path === pattern) ?? assets.find((a) => a.path.endsWith(pattern));
}

/** Tab-separated values (BIDS participants.tsv, samples.tsv, events.tsv…). "n/a" becomes empty. */
export function parseTsv(text: string): { columns: string[]; rows: string[][] } {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  const columns = (lines[0] ?? "").split("\t");
  const rows = lines.slice(1).map((l) => l.split("\t").map((c) => (c === "n/a" ? "" : c)));
  return { columns, rows };
}

/** A TSV file as a table, with column descriptions (e.g. from participants.json) as hover titles. */
export function TsvTable({ text, descriptions }: { text: string; descriptions?: Record<string, { Description?: string } | string> }) {
  const { columns, rows } = parseTsv(text);
  const desc = (c: string) => {
    const d = descriptions?.[c];
    return typeof d === "string" ? d : d?.Description;
  };
  return (
    <div className="dd-table-scroll">
      <table className="dd-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} title={desc(c)} style={{ cursor: desc(c) ? "help" : "default" }}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {columns.map((_, j) => (
                <td key={j}>{r[j] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const fmtValue = (v: unknown): ReactNode =>
  v === null || v === undefined
    ? ""
    : typeof v === "object"
      ? Array.isArray(v) && v.every((x) => typeof x !== "object")
        ? v.join(", ")
        : <JsonView value={v} />
      : typeof v === "string" && /^https?:\/\//.test(v)
        ? <a href={v} target="_blank" rel="noreferrer">{v}</a>
        : String(v);

/** A JSON object (e.g. a BIDS sidecar with acquisition parameters) as nested label/value rows. */
export function JsonView({ value }: { value: unknown }) {
  if (typeof value !== "object" || value === null) return <span>{String(value)}</span>;
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value);
  return <KeyValue rows={entries.map(([k, v]) => [k.replace(/([a-z])([A-Z])/g, "$1 $2"), fmtValue(v)])} />;
}

/** Light Markdown: headings, paragraphs, bullet lists, links, inline code and bold. */
export function MarkdownText({ text }: { text: string }) {
  const inline = (t: string) =>
    t.split(/(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*|https?:\/\/\S+)/).map((s, i) => {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(s);
      if (link) return <a key={i} href={link[2]} target="_blank" rel="noreferrer">{link[1]}</a>;
      if (/^https?:\/\//.test(s)) return <a key={i} href={s} target="_blank" rel="noreferrer">{s}</a>;
      if (s.startsWith("`") && s.endsWith("`") && s.length > 1) return <code key={i}>{s.slice(1, -1)}</code>;
      if (s.startsWith("**") && s.endsWith("**") && s.length > 3) return <strong key={i}>{s.slice(2, -2)}</strong>;
      return <Fragment key={i}>{s}</Fragment>;
    });
  const blocks = text.replace(/\r/g, "").split(/\n{2,}/).filter((b) => b.trim());
  return (
    <div className="dd-markdown">
      {blocks.map((b, i) => {
        const h = /^(#{1,6})\s+(.*)$/.exec(b.trim());
        if (h && !b.trim().includes("\n")) {
          const Tag = (`h${Math.min(6, h[1].length + 2)}`) as "h3";
          return <Tag key={i}>{inline(h[2])}</Tag>;
        }
        const lines = b.split("\n");
        const marker = /^\s*([-*]|\d+\.)\s+/;
        if (marker.test(lines[0])) {
          // list items, each possibly wrapped over several lines
          const items: string[] = [];
          for (const l of lines) {
            if (marker.test(l)) items.push(l.replace(marker, ""));
            else items[items.length - 1] += " " + l.trim();
          }
          return <ul key={i}>{items.map((t, j) => <li key={j}>{inline(t)}</li>)}</ul>;
        }
        return <p key={i}>{inline(b)}</p>;
      })}
    </div>
  );
}

/**
 * A BIDS dataset's top-level files: dataset_description.json (name, authors, license, funding…),
 * the README and the participants table. Renders nothing for files the dandiset doesn't have.
 */
export function BidsDatasetInfo({ assets, show = ["description", "readme", "participants"] }: { assets: Asset[]; show?: ("description" | "readme" | "participants" | "changes")[] }) {
  const desc = findAsset(assets, "dataset_description.json");
  const readme = findAsset(assets, /^README(\.md|\.txt|\.rst)?$/i);
  const parts = findAsset(assets, "participants.tsv");
  const partsJson = findAsset(assets, "participants.json");
  const changes = findAsset(assets, "CHANGES");
  const d = useAssetJson<Record<string, unknown>>(show.includes("description") ? desc?.asset_id : undefined);
  const r = useAssetText(show.includes("readme") ? readme?.asset_id : undefined);
  const p = useAssetText(show.includes("participants") ? parts?.asset_id : undefined);
  const pj = useAssetJson<Record<string, { Description?: string }>>(show.includes("participants") ? partsJson?.asset_id : undefined);
  const c = useAssetText(show.includes("changes") ? changes?.asset_id : undefined);
  if (!desc && !readme && !parts) return <Empty>Not a BIDS dataset (no dataset_description.json, README or participants.tsv).</Empty>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {desc && show.includes("description") && <Loaded state={d} label="Reading dataset_description.json…">{(j) => <JsonView value={j} />}</Loaded>}
      {readme && show.includes("readme") && <Loaded state={r} label="Reading the README…">{(t) => <MarkdownText text={t} />}</Loaded>}
      {parts && show.includes("participants") && (
        <div>
          <div className="dd-dim" style={{ marginBottom: 4 }}>participants.tsv</div>
          <Loaded state={p}>{(t) => <TsvTable text={t} descriptions={pj.data} />}</Loaded>
        </div>
      )}
      {changes && show.includes("changes") && (
        <div>
          <div className="dd-dim" style={{ marginBottom: 4 }}>CHANGES</div>
          <Loaded state={c}>{(t) => <pre className="dd-pre">{t}</pre>}</Loaded>
        </div>
      )}
    </div>
  );
}

// ---- a preview of any file, by type ----

export type AssetKind = "nwb" | "ome-zarr" | "zarr" | "nifti" | "video" | "image" | "json" | "tsv" | "text" | "other";

export function assetKind(path: string): AssetKind {
  const { ext, name } = parsePath(path);
  if (ext === ".nwb") return "nwb";
  if (ext === ".ome.zarr") return "ome-zarr";
  if (ext === ".zarr" || ext === ".nwb.zarr") return "zarr";
  if (ext === ".nii" || ext === ".nii.gz") return "nifti";
  if (/^\.(mp4|m4v|mov|webm)$/.test(ext)) return "video";
  if (/^\.(png|jpe?g|gif|webp|svg)$/.test(ext)) return "image";
  if (ext === ".json") return "json";
  if (ext === ".tsv") return "tsv";
  if (/^\.(md|txt|rst|csv)$/.test(ext) || /^(README|CHANGES|LICENSE|\.bidsignore)$/i.test(name)) return "text";
  return "other";
}

/**
 * Shows one file the best way its type allows: NWB (session info + contents tree), OME-Zarr (slice viewer +
 * levels), NIfTI (header), video (player), image, JSON (fields), TSV (table), Markdown/text. Pass `path`
 * when you have it (else it is looked up).
 */
export function AssetPreview({ assetId, path: given, viewerHeight = 300 }: { assetId: string; path?: string; viewerHeight?: number }) {
  const meta = useAssetMeta(given ? undefined : assetId);
  const path = given ?? meta.data?.path ?? "";
  const kind = path ? assetKind(path) : null;
  const url = useAsync(async () => (kind === "ome-zarr" || kind === "nifti" || kind === "image" ? (await resolveAssetUrl(assetId)).url : undefined), [assetId, kind]);
  if (!path) return <Loaded state={meta}>{() => null}</Loaded>;
  switch (kind) {
    case "nwb":
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <NwbSessionInfo assetId={assetId} />
          <NwbTree assetId={assetId} />
        </div>
      );
    case "ome-zarr":
      return <OmeZarrPreview url={url.data} error={url.error} height={viewerHeight} />;
    case "nifti":
      return <NiftiPreview url={url.data} error={url.error} />;
    case "video":
      return <VideoPlayer assetId={assetId} />;
    case "image":
      return url.data ? <img src={url.data} crossOrigin="anonymous" alt={path} style={{ maxWidth: "100%" }} /> : <Loaded state={url}>{() => null}</Loaded>;
    case "json":
      return <TextAsset assetId={assetId} render={(t) => <JsonView value={JSON.parse(t)} />} />;
    case "tsv":
      return <TextAsset assetId={assetId} render={(t) => <TsvTable text={t} />} />;
    case "text":
      return <TextAsset assetId={assetId} render={(t) => (path.toLowerCase().endsWith(".md") || /^README/i.test(parsePath(path).name) ? <MarkdownText text={t} /> : <pre className="dd-pre">{t}</pre>)} />;
    default:
      return (
        <Empty>
          No preview for this kind of file. <a href={downloadUrl(assetId)} target="_blank" rel="noreferrer">Download ↗</a>
        </Empty>
      );
  }
}

function TextAsset({ assetId, render }: { assetId: string; render: (text: string) => ReactNode }) {
  const t = useAssetText(assetId);
  return <Loaded state={t}>{(text) => {
    try {
      return render(text);
    } catch (e) {
      return <div className="dd-error">{String((e as Error)?.message ?? e)}</div>;
    }
  }}</Loaded>;
}

function OmeZarrPreview({ url, error, height }: { url?: string; error?: string; height: number }) {
  const img = useOmeZarr(url);
  if (error) return <div className="dd-error">{error}</div>;
  return (
    <Loaded state={img} label="Opening the image…">
      {(image) => (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <VolumeViewer image={image} height={height} />
          <OmeZarrInfo image={image} />
        </div>
      )}
    </Loaded>
  );
}

function NiftiPreview({ url, error }: { url?: string; error?: string }) {
  const h = useNiftiHeader(url);
  if (error) return <div className="dd-error">{error}</div>;
  return <Loaded state={h} label="Reading the NIfTI header…">{(header) => <NiftiInfo header={header} />}</Loaded>;
}

/**
 * Thumbnails of OME-Zarr images (the middle slice of each, at its coarsest level), each linking to its
 * file page. Shows the first `max`; for big microscopy dandisets pass a filtered list.
 */
export function OmeZarrGallery({ assets, size = 150, max = 24 }: { assets: Asset[]; size?: number; max?: number }) {
  const images = assets.filter((a) => assetKind(a.path) === "ome-zarr").slice(0, max);
  if (!images.length) return <Empty>No OME-Zarr images.</Empty>;
  return (
    <div className="dd-gallery">
      {images.map((a) => (
        <a key={a.asset_id} className="dd-gallery-item" href={assetHref(a)} title={a.path}>
          <GalleryThumb asset={a} size={size} />
          <span className="dd-gallery-label">{parsePath(a.path).name}</span>
        </a>
      ))}
    </div>
  );
}

function GalleryThumb({ asset, size }: { asset: Asset; size: number }) {
  const img = useOmeZarr(asset.zarr ? dandiZarrUrl(asset.zarr) : undefined);
  if (img.error) return <div className="vol-thumb-empty" style={{ width: size, height: size }} title={img.error} />;
  return img.data ? <VolumeThumbnail image={img.data} size={size} /> : <div className="vol-thumb-empty" style={{ width: size, height: size }} />;
}
