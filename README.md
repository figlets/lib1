# @figlets/lib1

Building blocks for interactive, synchronized visualizations of scientific experiments and datasets:
React widgets and utilities for watching and exploring a recording session (NWB files streamed from
DANDI in the browser, a shared clock, timelines, canvas plots, 3D scenes, spatial audio, ephys views)
and for summarising a whole study.

This is the figlets packages (from [figlets_proto1](https://github.com/figlets/figlets_proto1)) as one
package with a subpath per module.

## Install

The package is not on npm. Install a release tarball from this repository through jsDelivr:

```bash
npm install https://cdn.jsdelivr.net/gh/figlets/lib1@v0.1.1/releases/figlets-lib1-0.1.1.tgz
```

The same tarballs are on GitHub Pages (`https://figlets.github.io/lib1/figlets-lib1-<version>.tgz`, plus
`figlets-lib1-latest.tgz`), which works for npm on a normal machine. Use the jsDelivr URL inside
WebContainers (e.g. App Builder): npm there runs through the browser, and GitHub Pages rejects the CORS
preflight npm's headers trigger. `https://figlets.github.io/lib1/versions.json` lists the versions.
Peer dependencies: `react`, `react-dom` (19), `three` and
`@react-three/fiber` (9); npm 7+ installs them automatically.

Add the Vite plugin, which sets the worker and dependency pre-bundling options figlets needs:

```ts
// vite.config.ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import figlets from "@figlets/lib1/vite";

export default defineConfig({ plugins: [react(), figlets()] });
```

Inside a WebContainer (e.g. App Builder), the plugin makes the NWB reader load h5wasm from jsDelivr instead
of bundling it: WebContainers corrupt h5wasm's large, non-ASCII file when they read it in chunks, in their
dev server and in builds made there. Builds made elsewhere bundle it as usual.

## Modules

| Import from | What it provides |
|---|---|
| `@figlets/lib1/core` | clock, selection and settings stores with hooks; lazy data Resources |
| `@figlets/lib1/nwb` | NWB on DANDI in the browser: remote HDF5, DANDI API, session model, NWB mappers, filters |
| `@figlets/lib1/derived-cache` | the shared derived-data cache (precomputed sets, uploads with a key) |
| `@figlets/lib1/layout` | theme, panels, split panes, tabs, docks, stage with overlays, popovers, opt-in elements |
| `@figlets/lib1/timeline` | overview + detail timeline, transport, lanes |
| `@figlets/lib1/plots` | canvas 2D plots: lines, aligned rasters/PSTHs, correlograms, histograms, scatter, heatmaps |
| `@figlets/lib1/scene3d` | react-three-fiber stage, controls, camera views, hover info, video screens |
| `@figlets/lib1/audio` | spatial audio bus, mixer, event voices, grains |
| `@figlets/lib1/ephys` | units and spikes, units table/panel, brain atlas and probes, probe flythrough |
| `@figlets/lib1/apparatus` | rodent, head-fixed rig, linear track |
| `@figlets/lib1/about` | "About this experiment" panels, DANDI/NWB metadata, links to Encore Science |
| `@figlets/lib1/study` | study-wide trial analysis: an in-browser batch job and a study page |
| `@figlets/lib1/dandi` | whole-dandiset dashboards: DANDI API and hooks, panel grid, asset table, BIDS files, video, a preview of any file |
| `@figlets/lib1/volume` | images: OME-Zarr (Zarr v2/v3, NGFF 0.4–0.6) slices with caching, orthogonal viewer, NIfTI headers |
| `@figlets/lib1/vite` | the Vite plugin above |

The brain atlas assets are hosted with the library: pass `ATLAS_URL` (from `@figlets/lib1/ephys`)
wherever an atlas base is taken.

## Docs and examples (shipped in the package)

- `docs/recipes.md`: how to build an app, step by step. Start here.
- `docs/catalog.md`: every widget and utility, with props and behaviour when data is missing.
- `examples/`: complete example apps (`units-dashboard`, `auditory-cortex`, `amygdala-sleep`,
  `ibl-session`, `gallery`, `dandiset-mri`). Copy the one closest to your dataset.

After installing, they are in `node_modules/@figlets/lib1/`.

## Develop

```bash
npm install
npm run typecheck
npm test
npm run build   # dist/: ES modules + type declarations
```

To release: bump `version` in `package.json`, run `npm run release` (builds and packs
`releases/figlets-lib1-<version>.tgz`), and commit the tarball. Pushing to `main` runs
`.github/workflows/pages.yml`: it tags the commit `v<version>` (which the jsDelivr URL uses) if that tag
doesn't exist yet, and deploys the site: every tarball in `releases/`, `figlets-lib1-latest.tgz`, the atlas
assets and `versions.json`. Earlier versions stay available.

`tools/` holds Python helpers for working with datasets (`nwb_tree.py` prints a remote NWB file's
structure; `survey_sessions.py` checks every session of a dataset; `build_atlas.py` builds the atlas
assets). Install with `pip install -r tools/requirements.txt`.
