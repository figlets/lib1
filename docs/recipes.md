# figlets recipes

How to build an app for a new dataset, in the order that saves iterations. Each step points at an
example that does it. See `catalog.md` for every widget's props.

## 1. Look at the data before writing code

```bash
python3 -m venv .venv && .venv/bin/pip install -r tools/requirements.txt
.venv/bin/python tools/nwb_tree.py 000061 '*Rat08-20130711*'
```

`nwb_tree.py` prints the file's groups, datasets (shape, dtype, chunks), neurodata types and how each
TimeSeries is sampled, reading metadata only. Note:

- the tables (trials, epochs, states) and their columns; which columns have no description;
- event timestamps, AnnotationSeries, long TimeSeries (stream them), ElectricalSeries (LFP);
- the units table: spike times, electrode group references, location, quality columns;
- the electrodes table: positions (`rel_x`, `rel_y`, coordinates) or none;
- anything odd: times in milliseconds, placeholder locations ("unknown"), video timestamps that don't match.

Then check a few sessions, not just one: sessions differ (missing tables, one or three probes, no
video). `tools/survey_sessions.py` is a template for surveying all of them.

## 2. Scaffold the example

Copy an example's `package.json`, `vite.config.ts`, `index.html` and `src/main.tsx` (e.g. from
`examples/auditory-cortex`), rename it, list the `@figlets/lib1/*` modules it uses, and add a
`dev:<name>` script to the root `package.json`. Then `npm install` at the root.

## 3. `data.ts`: where things are

One class per session, extending `NwbSession`, with one lazy Resource per stream. Nothing loads
until something asks for it. See `examples/amygdala-sleep/src/data.ts`.

```ts
export class Session extends NwbSession {
  constructor(id: string) {
    super(id, {
      dandiset: "000061",
      glob: (id) => `*ses-${id}_*`,
      assets: { main: (p) => p.endsWith(".nwb") },
      duration: async (s) => (await endOfIntervals(s.h5, "intervals/trials")) ?? 0,
    });
  }
  private h = () => this.h5;
  trials = nwbIntervals("trials", "Trials", this.h, "intervals/trials", { columns: ["choice"], map: (r) => ({ choice: strs(r.choice) }) });
  licks = nwbEvents("licks", "Licks", this.h, "processing/behavior/licks/timestamps");
  running = nwbChunkedSeries("running", "Running speed", this.h, "processing/behavior/running_speed", { chunk: 120_000 });
}
```

- Fix stored errors here and say so later in the About notes (e.g. `timeScale` for a table in ms).
- Derived events (ripple peaks, one event type out of a trials column) are `new Events(id, label, async () => …)`.
- Ephys: an `EphysSchema` (columns, spike sets, a `layout` for site positions the file lacks with a
  `layoutNote`), then `this.ephys = new EphysData(this, SCHEMA)`. Set `computeWithoutKey` only when
  spikes are small enough to sort in the browser (well under ~10 M).

## 4. `App.tsx`: open, then lay out

Open the session, set the clock's range, seek to where the action starts, then render. All examples
do this the same way:

```tsx
useEffect(() => { S.open().then(async () => {
  clock.setRange(0, S.meta.duration);
  await S.trials.load();
  clock.seek(S.trials.length ? S.trials.start[0] - 0.5 : 0);
  setOpen("ready");
}, (e) => setOpen(String(e?.message ?? e))); }, [S]);
```

Layout: a header card (session picker, About, DANDI/Neurosift links), then `SplitPane`s of `Panel`s.
A 3D app puts `<StageWithOverlays stage={<Scene3D>…}>` on the left with the timeline under it, and
units on the right (`examples/auditory-cortex/src/App.tsx`). A 2D app needs no stage
(`examples/units-dashboard`).

Optional or heavy parts go in `<ShowMore>` with their size; mount the widget only when its element is
on (`useElement`). Show what is loading with `<LoadingList>`.

## 5. The timeline

Build the lanes in one function returning `Lane[]` (memoized on what's switched on):
`intervalsLane` for tables, `eventsLane` for events, `chunkedSeriesLane` for long signals,
`channelsLane` for LFP, `makeEphysLanes` for the raster. Give each a `description` (what it is, and
what is assumed). Add a `tooltip` for the value at a time. For task pictures (trials with side,
contrast and outcome) write a custom `Lane` (`examples/ibl-session/src/lanes.ts`).

## 6. The scene

Inside `<Scene3D audio={bus} views={VIEWS}>`:

- An apparatus with a driver: `<HeadFixedRig driver hide>` or `<LinearTrack driver>`. The driver maps
  session time to the scene: `wheelVelocity: (t) => running.value(t) / R`, `events(t0, t1, fx)` to
  play cues and rewards where they happen, `tips` for what each part is. Chunked signals need
  `prepare: (f) => series.want(f.t - 2, f.t + 3)`.
- Your own objects as r3f JSX; animate them with `useClockFrame`; give them info with `useHoverInfo`.
- Ephys: `<Brain>` and `<Spikes3D>` (needs channel coordinates), `<ProbeView>` (needs site positions).

When data isn't measured but is drawn anyway (a position inferred from laps), draw it fainter and say
so in its info.

## 7. Sound

One `AudioBus` per page. Register its channels with labels at startup, pass the bus to `<Scene3D>`,
and put `<SoundButton bus channels>` in `<Transport>`. Sound stays off until the person turns it on.
Transpose what isn't audible (tones of 2–32 kHz played three octaves down) and say so.

## 8. Units

`UnitView` + `<UnitsTable>` + `<UnitDetails alignTo>`, as in every example. `alignTo` lists the
events a unit's spikes can be aligned to (stimulus, movement, reward, ripples…).

For a task with trials, write a `TrialDesign` (examples/ibl-session/src/analysis.ts is the model):
the events to align to (one time per trial, NaN where a trial has none) with a window, the ways
to split the trials (stimulus side, contrast, choice, outcome…; each a list of groups of trial
indices with labels and colours), the response windows to count, and the two-group contrasts to
test in them. Then:

```tsx
const design = useMemo(() => myDesign(S), [S]);           // after the trials are loaded
const psth = useMemo(() => new TrialPsth(S.ephys, async () => design), [S, design]);
<TrialAnalysisPanel psth={psth} view={units} design={design} regionColor={(r) => brain.regionColor(r)}
  onShowRaw={() => { /* e.g. pause at 0.1×, open the probe view with raw voltage */ }} />
<UnitDetails view={units} ephys={S.ephys} alignTo={alignTo} design={design} />
```

Give the design the trials' `bounds` (start/stop) so the trial raster knows which trial the
playhead is in. Clicking in either raster pauses the clock at that moment, so everything else on
the clock (probe view, video, timeline) shows it. Use the windows and conditions of the study's own analyses where it has them, and say in the
contrast's `description` what the simple test doesn't control for (e.g. correlated conditions,
slow drifts). The PSTHs of every unit are computed once (reading the task's spike chunks) and
shared through the cache; changing the design changes its cache key.

### Every session at once

To explore a whole study (how many units pass each test, per region and per session, with links
back to the sessions), use `@figlets/lib1/study`. The app writes three small files; examples/ibl-session
and examples/auditory-cortex (`study.ts`, `batch.tsx`, `study-app.tsx`) are the models:

1. **The study** (`study.ts`): a `StudyConfig`: the dandiset, `listSessions()` (id, label, NWB
   asset), the spike set the summaries sit beside, and `designVersion`. Summaries are keyed by that
   version, not by each session's trial data (so the study page can find them): bump it whenever
   the design changes what it computes.
2. **The batch job** (`batch.tsx`, its own page): `<StudyBatchPage config prepare reads>`. `prepare`
   opens a session and reads what the design needs, reporting stages (`ctx.stage`, `tools.follow`),
   and returns `{ephys, design, info}`; skip a session with `throw new SkipJob(why)`. The rest
   (spikes, units, PSTHs, summary, uploads, the index generations, a dry run without an upload key)
   is the package's. Declare any derived set of your own in `StudyConfig.sets`, so the job knows a
   session missing it needs redoing; everything computed is shared.
3. **The study page** (`study-app.tsx`): `<StudyPage config atlas divisions testColors defaultSplit about>`.
   Without an atlas there's no brain view; with one region (e.g. a recording all in auditory
   cortex, `EphysSchema.region`) the region opens at once.
4. **The session page**: `readStudyLink()` at load, `useStudyLink(link, {ephys, view, psth, analysisOn})`
   and `<StudyLinkBanner>`: the page opens in its default state with a banner offering what the
   link asked for (nothing heavy loads until it's clicked); add a "Study view" link in the header.

If the design needs more than the trials (e.g. each tone's pupil and running state), compute it as
a `DerivedSet` (shared through the cache, computed once) and build the design from it, in `prepare`
and on the session page (see examples/auditory-cortex/src/data.ts, `ToneStates`).

Population measures (`TrialDesign.population`): decode stimulus classes from all units together
within each condition (e.g. tone frequency at each arousal level), with the Fano factor; they go
into the summaries and the study view's Population tab, each session a line across the conditions.

Tests (`TrialContrast`): two groups of trials (`a`, `b`: Mann–Whitney, effect ROC area), a window
against a baseline window on the same trials (`kind: "baseline"`: signed-rank), or across groups
(`kind: "across"`: Kruskal–Wallis, effect ε²); `within` restricts any of them to one group (e.g.
frequency tuning at one arousal level).

## 9. About this experiment

`<AboutButton about={buildAbout(S)}>`: your sections first, then a link to Encore, then the metadata:

1. **The experiment**: the question, the task, the recording, in plain words, with numbers from this
   session where they're loaded.
2. **What you see and hear**: one row per thing on screen, including keys.
3. `encoreAboutSections(await encoreDataset("dandi", id))`: a pointer to Encore Science's record, where it exists (its claims, outcomes and findings stay on encorescience.org; don't copy them). `encoreLink(rec)` gives the same link for a header.
4. `dataNotes([...])`: what was **corrected** (ms → s), **assumed** (probe layout), **inferred**
   (which shank is in the hippocampus, from ripple power), **not shown** (and why), **read** (how a
   column was interpreted).
5. `...await nwbAboutSections(S)`.

## 10. Check it in the browser

- `npm run typecheck` and `npm test` at the root.
- `npm run dev -w examples/<name> -- --port 5190`, open it, and check: the session opens; the clock
  plays and the timeline follows; each Show more element loads; hover info is right; About reads well.
- Keep checks light: avoid switching on large downloads (raw voltage, big spike sets) unless needed.

Pitfalls seen while building the examples:

- After hot reloads a page can be left half-updated (e.g. a session object recreated but not
  opened). Reload or open a fresh tab before believing an error.
- A browser tab that isn't visible gets no animation frames. The clock, the timeline and the 3D
  scene then don't advance. Check data states with the console (`window.fg`) instead of screenshots.
- The first open of a file is slow while the h5wasm workers start.
- Overlays cover the scene in a small window: frame views for the stage's real size.

## 11. A dashboard for a whole dandiset

For an overview of a dandiset (what it is, its subjects and sessions, its files) rather than one session,
use `@figlets/lib1/dandi`. examples/dandiset-mri is a complete one (DANDI:000243).

- Lay the page out as a list of `PanelSpec`s on `<DashboardGrid>` (12 columns), one component per panel,
  each answering one question. Give every file a page (`#/asset/<id>`, `useRoute`) and start it with
  `<AssetPreview>`, which shows any file the best way its type allows.
- `useAssets()` once (cached; big dandisets have tens of thousands of files: show `progress`), then
  derive tables and counts from paths with `parsePath`. Read file contents only on the pages that need them.
- BIDS dandisets carry their own documentation: `<BidsDatasetInfo>` shows dataset_description.json, the
  README and participants.tsv; sidecar JSONs (`*_T2w.json`, `*_SPIM.json`) hold acquisition parameters
  (`useAssetJson` + `<JsonView>`).
- Videos, images and audio from S3 need `crossOrigin="anonymous"` when the page is cross-origin isolated
  (e.g. App Builder's preview), or the browser reports a misleading "format not supported".
  `<VideoPlayer>` does it, and says when the codec (often HEVC) can't be decoded here.

## 12. Images and volumes: OME-Zarr and NIfTI

`@figlets/lib1/volume` reads OME-Zarr (the archive stores them as Zarr assets; the listing's `zarr` id
gives the S3 root: `dandiZarrUrl(asset.zarr)`) and NIfTI headers.

1. **Look first**: `readOmeZarrMeta(url)` gives the axes with units, the levels (shape, voxel size,
   chunks, shards, compression) and channels. Note the format version (NGFF 0.4–0.6, Zarr v2/v3), how many
   levels there are and how big the finest is, and the orientation (from the README or sidecar, e.g. RAS).
2. **Show it**: `<VolumeViewer image upAxes>`. It loads the coarsest level at once and then the level
   that fits the view (`maxPixels`); slices of the finest levels of big images are slow, so let the user
   pick them (the Level menu) rather than defaulting to them. Pass `upAxes={["z", "y"]}` for RAS
   anatomical images; microscopy usually wants the default.
3. **Summarise it**: `<OmeZarrInfo>` (pyramid, storage, Neuroglancer link), `<VolumeThumbnail>` or
   `<OmeZarrGallery>` for many images.
4. **NIfTI**: only the header can be read in place (`readNiftiHeader`): show it, and when the dandiset has
   the same image as OME-Zarr (as converted dandisets often do), view that instead.

Contrast: the background of MRI and light-sheet images is rarely 0. The viewer's window starts at the
0.5–99.5th percentiles of a coarse sample and shows a log histogram; adjust from there.

## 13. Fast dashboards

A published dashboard should show what is on screen within about a second. What makes pages slow is
reading many files (each NWB file is dozens of small range requests before its first value) and reading
big ones.

1. **Bake what spans many files.** Counts, tables and distributions over every session (trials per
   session, units per area, durations, histograms) are computed once while the dashboard is designed and
   shipped as a small file. In a dashboard made by Dandiset Dashboard: write `src/bake/<name>.ts`
   (`export default async function bake(ctx: BakeContext)` returning the data), run it with the
   `bake_data` tool, and load it in a panel with `useBaked("<name>")`. Use `mapLimit(files, 6, …)` and
   `withNwb(id, …)` inside; return typed arrays (`Float32Array`) for numbers and summaries rather than
   raw data; include the dandiset version and the date. A published dandiset version never changes, so
   the baked file stays right.
2. **Read live only what the person picks**: a file's page, a unit, a slice. Hovering a row of the asset
   table already starts opening that file (`prefetchAsset`).
3. **Put fast panels first.** Panels below the fold mount when scrolled near; slow ones there cost nothing
   at load.
4. **Measure.** The timing marks (`fg:panel-ready:<id>`) and counters (`netStats()`) say which panel is
   slow and what it downloads. Targets: panels on screen ready within 1.5 s on the overview and 3 s on a
   file's page; under 5 MB and 60 requests of data on first load.

