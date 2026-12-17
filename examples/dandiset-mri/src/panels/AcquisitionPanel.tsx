import { JsonView, Loaded, findAsset, useAssetJson, useAssets } from "@figlets/lib1/dandi";

/** The scan's BIDS sidecar (sub-*_T2w.json): acquisition parameters as recorded. */
export function AcquisitionPanel() {
  const assets = useAssets();
  const sidecar = assets.data && findAsset(assets.data, /_T2w\.json$/);
  const json = useAssetJson(sidecar?.asset_id);
  if (assets.data && !sidecar) return <div className="dd-empty">No acquisition sidecar.</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {sidecar && <div className="dd-dim">{sidecar.path}</div>}
      <Loaded state={json}>{(j) => <JsonView value={j} />}</Loaded>
    </div>
  );
}
