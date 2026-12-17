import { Loaded, findAsset, useAssets } from "@figlets/lib1/dandi";
import { VolumeViewer, dandiZarrUrl, useOmeZarr } from "@figlets/lib1/volume";

/** The brainstem T2-weighted volume (OME-Zarr), in three orthogonal slice views. */
export function VolumePanel() {
  const assets = useAssets();
  const zarrAsset = assets.data && findAsset(assets.data, /\.ome\.zarr$/);
  const image = useOmeZarr(zarrAsset?.zarr ? dandiZarrUrl(zarrAsset.zarr) : undefined);
  if (assets.data && !zarrAsset) return <div className="dd-empty">This dandiset has no OME-Zarr image.</div>;
  return (
    <Loaded state={image} label="Opening the OME-Zarr image…">
      {/* The volume is RAS (README): z = superior, y = anterior, both drawn upwards. */}
      {(img) => <VolumeViewer image={img} height={320} maxPixels={480} upAxes={["z", "y"]} />}
    </Loaded>
  );
}
