import { KeyValue, Loaded, fmtBytes, findAsset, assetHref, resolveAssetUrl, useAssets, useAsync } from "@figlets/lib1/dandi";
import { NiftiInfo, dandiZarrUrl, readNiftiHeader, useOmeZarr } from "@figlets/lib1/volume";

/**
 * The same scan is shared twice: as NIfTI (one gzipped file, read whole) and as OME-Zarr (a multiscale
 * pyramid in chunks, read piece by piece in the browser). This compares them.
 */
export function FormatsPanel() {
  const assets = useAssets();
  const nii = assets.data && findAsset(assets.data, /\.nii(\.gz)?$/);
  const zarrAsset = assets.data && findAsset(assets.data, /\.ome\.zarr$/);
  const header = useAsync(async () => (nii ? readNiftiHeader((await resolveAssetUrl(nii.asset_id)).url) : undefined), [nii?.asset_id]);
  const image = useOmeZarr(zarrAsset?.zarr ? dandiZarrUrl(zarrAsset.zarr) : undefined);
  const L0 = image.data?.levels[0];
  const h = header.data;
  const match = h && L0 && [...h.dims.slice(0, 3)].reverse().join("×") === L0.shape.join("×");
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <KeyValue
        rows={[
          ["NIfTI", nii ? <a href={assetHref(nii)}>{nii.path.split("/").pop()}</a> : "none"],
          ["", nii ? `${fmtBytes(nii.size)} gzipped, one file` : undefined],
          ["OME-Zarr", zarrAsset ? <a href={assetHref(zarrAsset)}>{zarrAsset.path.split("/").pop()}</a> : "none"],
          ["", zarrAsset && image.data ? `${fmtBytes(zarrAsset.size)}, ${image.data.levels.length} resolution levels, chunks of ${L0?.chunks.join("×")}` : undefined],
          ["Same grid?", h && L0 ? (match ? `yes: ${L0.shape.join("×")} voxels (NIfTI stores x first, OME-Zarr z first)` : `NIfTI ${h.dims.join("×")} vs OME-Zarr ${L0.shape.join("×")}`) : "…"],
        ]}
      />
      {nii && <div className="dd-dim">NIfTI header</div>}
      {nii && <Loaded state={header} label="Reading the NIfTI header…">{(hd) => (hd ? <NiftiInfo header={hd} /> : null)}</Loaded>}
    </div>
  );
}
