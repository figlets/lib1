import { Loaded, findAsset, useAssets } from "@figlets/lib1/dandi";
import { OmeZarrInfo, dandiZarrUrl, useOmeZarr } from "@figlets/lib1/volume";

/** Format, physical size and the resolution pyramid of the OME-Zarr image. */
export function ImageDetailsPanel() {
  const assets = useAssets();
  const zarrAsset = assets.data && findAsset(assets.data, /\.ome\.zarr$/);
  const image = useOmeZarr(zarrAsset?.zarr ? dandiZarrUrl(zarrAsset.zarr) : undefined);
  return <Loaded state={image} label="Reading the image metadata…">{(img) => <OmeZarrInfo image={img} />}</Loaded>;
}
