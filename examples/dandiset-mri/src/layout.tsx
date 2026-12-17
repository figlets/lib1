// A whole-dandiset dashboard for DANDI:000243, MRI of an ex vivo human brainstem: one T2-weighted volume
// shared as NIfTI and as OME-Zarr (NGFF 0.6, Zarr v3 with sharding), in a BIDS layout.
//
// Structure (the same as Dandiset Dashboard's generated apps): src/dashboard.config.ts names the dandiset;
// this file lists the panels of the overview and of each file's page; src/panels/ holds one component
// per panel; src/App.tsx is the shell (header, hash routing, grid).
import type { PanelSpec } from "@figlets/lib1/dandi";
import { AssetPreview, KeyValue, fmtBytes, useAssetMeta } from "@figlets/lib1/dandi";
import { AboutPanel } from "./panels/AboutPanel";
import { GlancePanel } from "./panels/GlancePanel";
import { FilesPanel } from "./panels/FilesPanel";
import { PeoplePanel } from "./panels/PeoplePanel";
import { ResourcesPanel } from "./panels/ResourcesPanel";
import { VolumePanel } from "./panels/VolumePanel";
import { ImageDetailsPanel } from "./panels/ImageDetailsPanel";
import { AcquisitionPanel } from "./panels/AcquisitionPanel";
import { BidsPanel } from "./panels/BidsPanel";
import { FormatsPanel } from "./panels/FormatsPanel";

export const overview: PanelSpec[] = [
  { id: "about", title: "About this dandiset", span: 7, render: () => <AboutPanel /> },
  { id: "glance", title: "At a glance", span: 5, render: () => <GlancePanel /> },
  { id: "volume", title: "T2-weighted MRI (OME-Zarr): click a view to move the crosshair, scroll to step slices", span: 12, render: () => <VolumePanel /> },
  { id: "image", title: "Image", span: 7, render: () => <ImageDetailsPanel /> },
  { id: "acquisition", title: "Acquisition", span: 5, render: () => <AcquisitionPanel /> },
  { id: "bids", title: "BIDS dataset", span: 7, render: () => <BidsPanel /> },
  { id: "formats", title: "NIfTI and OME-Zarr", span: 5, render: () => <FormatsPanel /> },
  { id: "files", title: "Files", span: 12, render: () => <FilesPanel /> },
  { id: "people", title: "Contributors", span: 6, render: () => <PeoplePanel /> },
  { id: "resources", title: "Related resources", span: 6, render: () => <ResourcesPanel /> },
];

export type AssetRef = { assetId: string; path?: string };

function FileMeta({ asset }: { asset: AssetRef }) {
  const m = useAssetMeta(asset.assetId);
  return <KeyValue rows={[["Path", m.data?.path ?? asset.path], ["Size", m.data?.contentSize ? fmtBytes(m.data.contentSize) : undefined], ["Format", m.data?.encodingFormat]]} />;
}

export function assetPage(asset: AssetRef): PanelSpec[] {
  return [
    { id: "file", title: "File", span: 12, render: () => <FileMeta asset={asset} /> },
    { id: "preview", title: "Contents", span: 12, render: () => <AssetPreview assetId={asset.assetId} path={asset.path} viewerHeight={320} /> },
  ];
}
