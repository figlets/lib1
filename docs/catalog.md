# figlets catalog

Every widget and utility, what it takes, and what it does when its data is missing. Import from
`@figlets/lib1/<module>`. The examples in `examples/` show each one in use; the column "seen in" names
one.

Conventions that hold everywhere:

- **Time** is session seconds (the NWB file's time base). There is one clock per app (`<FigletsProvider>`).
- **Resources** (`Events`, `Intervals`, `Series`, `ChunkedSeries`, `ChunkedChannels`, `ChunkedSpikes`, …)
  load lazily. Their state is `idle` → `loading` → `ready`, or `absent` (not in this dataset, not an
  error) or `error`. Widgets that take a Resource draw a placeholder until it is ready, and say
  "not available" when it is absent.
- **Fast time never goes through React state.** Canvas, 3D and audio code reads the clock in
  `useClockFrame` (or a layer's `update`). Components re-render for coarse changes only.
- **Colours** are on a dark theme; `categoricalColor(name)` gives stable distinct colours.
- **Sound** is off until the person turns it on. Nothing downloads until it's needed or switched on.

## core: time, stores, data

| Export | What | Notes |
|---|---|---|
| `<FigletsProvider clock?>` | holds the shared `Clock` and its `Ticker` | wrap the app once |
| `useClock()` | the `Clock`: `t, rate, playing, t0, t1, stalled`; `seek(t)`, `play()`, `pause()`, `toggle()`, `setRate(r)`, `setRange(t0, t1)`, `setStalled(b)`, `onSeek(f)`, `onState(f)` | call `setRange(0, duration)` once the session is open |
| `useClockState()` | `{playing, rate, t0, t1, stalled, seekGen}` | re-renders only on these |
| `useTime(hz = 10)` | the time, throttled | for text readouts |
| `useClockFrame(fn, order = 0)` | `fn(f)` every frame with `{t, prevT, dt, rate, playing, jumped}` | trigger events crossed in `(prevT, t]` unless `jumped` |
| `useResource(r, load = true)` | a Resource's state (+ `ready`) | starts loading unless `load` is false |
| `createStore(v)` / `useStore(store, select?)` | a tiny shared store | e.g. app-level modes |
| `createSelection(max)` | focused/selected items (`focus`, `toggle`, `has`, `clear`) | selections don't persist across reloads |
| `Settings(id, title, specs)` / `useSettings(s)` | typed settings with select / toggle / range / button / heading specs, `showIf`, `persist` | persisted in localStorage unless `persist: false` |
| `Events(id, label, load)` | sorted times; `crossed(t0, t1)`, `range(t0, t1)` | |
| `Intervals<C>(id, label, load)` | `start`, `stop`, `cols`; `at(t)`, `last(t)`, `length` | |
| `Series(id, label, load)` | `value(t)` (NaN outside), `timestamps` | |
| `ChunkedSeries` | streamed 1-D signal: `want(t0, t1)`, `has(t)`, `value(t)` | call `want` each frame around the playhead |
| `ChunkedChannels` | streamed multi-channel signal: `setChannels`, `labels`, `fs`, `chunkAt(t)` | |
| `bisectLeft/Right`, `fmtTime(s, digits)` | helpers | |
| `categoricalColor(name)`, `PALETTE` | colours | |
| `divergingRgb(x, light)`, `sequentialRgb(x)`, `rgbCss` | colour scales for the dark theme: diverging for x in [−1, 1] (dark neutral for heatmaps, `light` for points), sequential for [0, 1] | |
| `BatchRun<M>(work, {afterJob, onFinish})` | a batch job over many items in the browser (e.g. every session of a dataset): `setJobs`, `start`, `pause` (after the items in progress), `stop` (abort; they go back to the queue), `retry`, `concurrency`; per item `status`, `stages` (with progress and detail), bytes down/up, `note`/`error`, attempts; `log`, `counts()`, `elapsed`, `eta()`, `activity`. `work(ctx)` reports through `ctx.stage(id, label)` → `progress/detail/done/skip`, `ctx.bytes`, `ctx.log`, `ctx.signal`, and returns `{status: "done" \| "cached" \| "skipped", note}`; throw `SkipJob(why)` to skip | show it with `<BatchView>` |
| `fmtDuration(ms)`, `fmtBytes(b)` | "4 min 05 s", "3.4 MB" | |

## nwb: NWB on DANDI

| Export | What | Missing data |
|---|---|---|
| `NwbSession(id, {dandiset, glob, assets, duration})` | finds the session's assets, opens `main`; `meta` (subject, lab, start, duration…), `h5`, `assets`, `openAsset(kind)`, `assetUrl(kind)`, `links()` | `open()` rejects with a message: show it |
| `listSessions(dandiset, glob, parse)` | session picker entries | |
| `RemoteH5` | `read`, `tryRead` (undefined if absent), `info`, `keys`, `refs` (object references → paths), `readColumns` | reads are range requests via workers |
| `nwbIntervals(id, label, h5, path, {columns, map, timeScale})` | a TimeIntervals table → `Intervals` | `absent` if the path doesn't exist; `timeScale` fixes tables stored in ms |
| `nwbEvents`, `nwbAnnotationEvents`, `nwbAnnotationIntervals` | timestamps / AnnotationSeries → `Events` / `Intervals` | |
| `nwbTimeSeries(…, {timesFrom})` | small TimeSeries → `Series` | |
| `nwbChunkedSeries(…, {chunk})` | long TimeSeries, streamed → `ChunkedSeries` | |
| `nwbChannels(…, {maxChunks})` | ElectricalSeries (LFP), streamed → `ChunkedChannels` | |
| `nwbFrameTimes(id, label, sources)` | first source that works (e.g. pose timestamps, then the raw file) | |
| `endOfIntervals`, `endOfTimeSeries` | for `duration` | |
| `bandpass`, `butterHighpass`, `butterLowpass`, `filtfilt` | zero-phase Butterworth filters | |
| `assetLinks(dandiset, assetId)`, `dandisetInfo` | DANDI and Neurosift links; dataset metadata | |

## derived-cache: precomputed data

| Export | What |
|---|---|
| `cache`, `UploadTask(id, label, prefix, files, ttlDays?)` | read precomputed sets (e.g. spikes sorted by time) from the shared public bucket; upload a set with a key (as a Resource: `bytesUploaded`, `totalBytes`, `alreadyThere`, `expiresAt`). Sets expire (the service's default lifetime, or `ttlDays` up to its maximum) |
| `DerivedSet(id, label, {prefix, compute, cost, uploadLabel, computeWithoutKey, share})` | a Resource for any heavy derived result: loads it from the cache; if missing, computes it here and shares it when there's an upload key, or stays `absent` until `computeHere()` (computed, not shared). `computeWithoutKey` computes without asking; `share: false` never uploads (a dry run). `file(path)`, `json(path)`, `origin`, `onUpload`, `retry()`, `bytesFetched`, `cachePrefix`. Subclass it and override `prefix()`, `compute()`, `parse()` (see `TrialPsth`) |
| `latestGeneration(gen => prefix)` | the newest of a set re-published under numbered prefixes (sets can't be replaced), e.g. a study index rebuilt as sessions are added; copes with the oldest having expired |
| `readSet(prefix, paths)` | every file of a committed set (null if missing) |
| `useUploadKey()`, `<UploadKeyLink onSaved>` | "Add an upload key" link and dialog (the person types their own key) |

## layout: theme and primitives

Importing `@figlets/lib1/layout` loads the theme; put `class="fg-root"` on `<body>`.

| Export | Props | Seen in |
|---|---|---|
| `<Panel title actions flush>` | a titled box (`flush`: no padding) | all |
| `<SplitPane direction sizes min storageKey>` | draggable split of its children (sizes remembered under `storageKey`) | all |
| `<Tabs tabs={[{id, label, content}]}>` | tabs | units-dashboard |
| `<StageWithOverlays stage topLeft topRight bottomLeft bottomRight dock fullscreen>` | a stage (3D or anything) with corner overlays; the top-right one scrolls | auditory-cortex |
| `<Card>`, `className="fg-card"` | a card | all |
| `<InfoButton info>` | "?" that opens a tooltip (`TipContent`) | units-dashboard |
| `<SettingsButton settings>` | ⚙ that opens a `Settings` panel | all |
| `<LoadingList resources>` | progress of what is loading; fades when done | all |
| `<ShowMore elements items>` + `createElements`, `useElement`, `setElement` | opt-in parts with sizes; switching one on loads its `resources`; `settings`, `quick` toggles (array or function), `note`, `unavailable` | auditory-cortex |
| `useDomTips()` | enables `data-tip` tooltips on any element | all |
| `<BatchView run link controls empty>` | a `BatchRun`'s progress: start / pause / stop / retry, a status bar with counts (click to filter), elapsed, time left, bytes moved, each item in progress with its stages, a table of every item (expand for its stages and log), the log (filter, follow, copy). While running it keeps the screen awake where allowed, asks before the page is closed and warns when the tab is hidden. `batchCsv(run)` + `saveText(name, text)` for a report | ibl-session batch.html |
| `tooltip`, `TipContent` (`{title, rows, note, color, actions}` or a string) | the shared tooltip | |

## timeline

| Export | What | Seen in |
|---|---|---|
| `<Timeline lanes span>` | overview of the whole session + a zoomable detail strip that follows the playhead; click/drag to seek, wheel to zoom; a lane's label opens its description, value now and settings | all |
| `<Transport>{children}</Transport>` | play/pause (Space), time, speed (`[` `]`); children on the right (sound button, ◀ ▶ buttons) | all |
| `intervalsLane(id, label, I, {color(i), name(i), height, overviewHeight})` | coloured bars | all |
| `eventsLane(id, label, E, {color})` | ticks; overview shows the rate | all |
| `seriesLane`, `chunkedSeriesLane(…, {minSpan, keepResident})` | line / envelope; chunked streams around the view | auditory-cortex |
| `channelsLane(id, label, M, {maxSpan, transform, gain, unit})` | stacked traces (LFP), only when zoomed in to `maxSpan` | amygdala-sleep |
| `Lane` | custom: `{id, label, height, overviewHeight, resources, order, description, settings, draw(g, v), tooltip(t, v)}` | ibl-session (`lanes.ts`) |
| `nearest`, `secondsPerPixel`, `visibleRange` | for tooltips and drawing | |

A lane spread over `{...intervalsLane(...), tooltip}` is the usual way to add a task-specific tooltip.

## plots: canvas 2D

All take plain arrays and size to their container's width.

| Export | What |
|---|---|
| `<TimePlot v t0 dt range playhead>` | a signal with a live playhead |
| `<EventAligned spikes events window nBins>` | raster + PSTH around events |
| `<Correlogram a b binS windowS>` | auto- (b omitted) or cross-correlogram, refractory shading |
| `<SplitAligned spikes events groups window binS>` | one spike train around a per-trial event (NaN = none), trials split into groups `{label, color, trials}`: raster grouped by condition over a PSTH per group (mean ± SEM, smoothed) |
| `<RowRaster rows range rowHeight marks highlight groupWidth axis overlay onPick>` (+ `<TimeAxis>`) | one row per item (every trial of a unit, every unit in a trial): ticks per spike, or a colour strip per row (`heat`: values in [0, 1] in equal bins over the range, e.g. a pooled population's rate), a colour strip, group labels in a left margin (rows' `group`), per-row marks, labelled lines across rows, group separators, hover titles, a time axis that sticks to the bottom of the scrolling box (`axis`); `overlay` redraws every frame (playhead), `onPick(row, x)` for click-to-seek. Grows with the rows: put it in a scrolling box |
| `<PsthLines traces t0 binS unit yRange zero bands>` | lines with SEM bands on time axes (`Trace = {label, color, mean, sem, n}`), event marks, legend; small multiples share `yRange` |
| `<Bars>`, `<Histogram values nBins>`, `<Scatter x y colors onPick>` | |
| `<DotStrip rows range marks highlight fmt onPick>` | the spread of a value across items, one row per measure (`StripRow = {label, color, points: [{x, lo, hi, id, title}]}`): a dot per item with its interval, the median and interquartile range, labelled lines (e.g. chance), hover titles, click to pick. E.g. each session's fraction of selective units per test |
| `<PairedLines labels colors items reference fitReference onPick>` | one value per condition for many items (e.g. each session's decoding accuracy at low, middle and high arousal): a faint line per item, the mean ± SEM in bold, a dashed reference (e.g. chance); hover, click to pick |
| `<Heatmap data rows cols range diverging rowColors xMarks highlight onPickRow>` | a matrix as an image: per-row, global or fixed range, diverging map about 0, a colour strip per row, click to pick a row |
| `<CanvasPlot draw height live>` | your own drawing (`live`: redrawn every frame) |
| `psth`, `alignedRows`, `correlogram`, `isiViolationFraction`, `histogram`, `quantileRange` | the statistics |
| `alignedCounts(spikes, events, pre, post, binS)`, `trialMean(counts, nBins, binS, trials)`, `smooth(v, σ)` | per-trial binned counts around per-trial events; mean rate ± SEM over a group of trials; Gaussian smoothing |
| `mannWhitney(a, b)` → `{auc, p}` | ROC area and two-sided p (normal approximation, tie-corrected), e.g. for selectivity |
| `signedRank(a, b)` → `{auc, p}` | paired Wilcoxon signed-rank (e.g. each trial's response vs its own baseline): fraction of pairs higher, two-sided p |
| `kruskalWallis(groups)` → `{h, p, eps2}` | across several groups (e.g. tone frequencies): H, p (chi-square), effect size ε²; `chiSquareSf(x, df)` |
| `binomialSf(k, n, p)` | P(X ≥ k) for a binomial, exact: e.g. are more of a region's units selective than the α expected by chance? |
| `binomialCi(k, n)` | Wilson 95% interval of a proportion |

## scene3d: 3D with react-three-fiber

| Export | What | Seen in |
|---|---|---|
| `<Scene3D audio views background fov near far lights onStage>` | an r3f `<Canvas>` whose loop steps the shared clock; pan (left), orbit (right), zoom to the pointer, double-click to focus; keys 1–9 fly to `views` | all 3D examples |
| `view([x,y,z], [tx,ty,tz], label)` | a `CameraView` (a view may also use getters, computed when used) | |
| `<ViewButtons stage views>` | buttons for the views (place in an overlay; get `stage` from `onStage`) | |
| `useStage()` | inside the scene: `flyTo`, `setView`, `hoverable`, `audio`, `clock`, `camera` | |
| `useHoverInfo(ref, fn, {highlight, priority, marker})` | info for a JSX object; `fn({hit, frame})` runs every frame while pinned | |
| `<StageLayer layer>` | mount an imperative `Layer` (`object`, `resources` + `anchor` spinner, `update(f)`, `onSeek`, `attach(stage)`) | |
| `VideoLayer(id, label, url(), frameTimes, camPos, panelPos, width)` | a video screen locked to per-frame timestamps | ibl-session |
| `textSprite(text, color, h)` | a label | |

Write ordinary r3f JSX for anything new (meshes, lines, `useClockFrame` to animate). Use a `Layer`
for big procedural builds.

## audio

| Export | What |
|---|---|
| `AudioBus` | `channel(id, label)` (mixer channel), `source(pos, gain, channel)` → `SpatialSource`, `toggle()`, `on` |
| `SpatialSource` | `tone(freq, dur, level)`, `noise(dur, level, {type, freq})`, `click(freq, level)`, `setPosition` |
| `ToneVoice`, `NoiseVoice` | continuous voices; `set(level, freq)` every frame |
| `GrainSynth` | many short grains (spikes) |
| `shown(obj)`, `ViewTest` | only what is visible should sound |
| `<SoundButton bus channels>` | on/off (M) + mixer; put it in `<Transport>` |

Register channels with readable labels at startup; pass `channels` to list only the ones the app uses.

## ephys

| Export | What | Missing data |
|---|---|---|
| `EphysSchema` | where a dataset keeps probes and units and what columns mean: `key`, `columns` (`probe`, `probeRef`, `region`, `depth`, `rate`…), `sets.main` (+ `other`), `layout` (site positions when the file has none, with `layoutNote`), `region` (the area of units with no location, e.g. "auditory cortex"), `computeWithoutKey`, `defaults`, `text`, `metrics` | |
| `EphysData(session, schema)` | `probes`, `units`, `spikes` (time-sorted, from the shared cache or computed in the browser), `checkSpikesCached`, `retryDerived`; `spikesPolicy` "memory" / "share" for batch jobs (compute when missing, keep in memory / also share) | spikes `absent` with a note when not cached and not computable |
| `UnitView(units, regionColor, h5, schema)` / `useUnitView` | which units are shown, order, colours, filter, focus/selection; `settings` | |
| `<UnitsTable view ephys>` | filter, columns, sort, show checkboxes (Shift-range), focus | "units load with the spikes" |
| `<UnitDetails view ephys alignTo design onShowInScene>` | metrics, auto/cross-correlogram, event-aligned raster + PSTH (or, with a `TrialDesign`, split by condition: raster per group + a PSTH per group), rate over the session (click to seek) | |
| `view.setComputedMetric(key, byUnit, {label, fmt, scale})` | add a per-unit value computed in the app: shown in the details, a table column, sortable; with `scale: {range, center}` also a "Colour by" option (`colorBy: "m:<key>"`), diverging when `center` is set | |
| `makeEphysLanes(ephys, view, showUnit)` | raster/heatmap lane | |
| `spikeTrain(ephys, row)`, `useSpikeTrain` | one unit's spike times | |
| `AlignEvents` | `{id, label, times(), load()}` for `UnitDetails` | |
| `TrialContrast` (in a design's `contrasts`) | a per-unit test on each trial's rate in a window: two groups (`a`, `b`; Mann–Whitney, ROC area), `kind: "baseline"` (the window vs a baseline window, same trials; signed-rank), `kind: "across"` (`groups`; Kruskal–Wallis, ε²); `within` restricts it to one group. `contrastEffect(c)` says how its value reads, `contrastText(c)` what it compares | |
| `TrialPopulation` (in a design's `population`) → `psth.population(id)` | decode `classes` (e.g. tone frequencies) from every unit's count in a window, within each of `conditions` (e.g. arousal levels): cross-validated accuracy (nearest centroid on z-scored counts, equal trials per class in every condition, seeded) and the mean Fano factor per condition (`populationMeasures`); shown in the panel's Population tab, the summaries and the study view | |
| `TrialDesign` | the app's description of a trial analysis: `alignments` (per-trial times + window), `splits` (groups of trials per alignment), `windows` (response windows to count), `contrasts` (two groups compared in a window), `baseline`, `binS`, `bounds` (trial start/stop, for the trial at the playhead) | |
| `trialAt(design, t)`, `trialSpan(design, k)`, `trialLabels(design, k)` | the trial at a time, a trial's span (covering its events), what it was ("right stimulus · 25% · correct") | |
| `<UnitTrialRaster design ephys view onShowRaw>` | the focused unit in every trial: aligned to a chosen event (only it is drawn; the other events are in the hover text), grouped by any split, sorted by trial or by when another event happened, the trial at the playhead outlined; click pauses the clock at that moment | "focus a unit" |
| `<RegionTrialRaster design ephys view onShowRaw regionColor>` | one region across every trial: the spikes of its shown units pooled, binned (10/20/50 ms) and drawn as a colour strip per trial (rate per unit, scaled from the 1st to the 99th percentile), aligned, grouped and sorted like the unit raster, with the mean rate per group below; the spikes around every trial are read once per alignment and window (one pass over the spike chunks), so switching region is instant; click pauses there | needs the spike chunks |
| `<TrialUnitRaster design ephys view onShowRaw>` | every shown unit in the trial at the playhead (follows the clock; ‹ › step), aligned to a chosen event; click pauses there and focuses the unit | spikes load chunk by chunk |
| `TrialPsth(ephys, () => design)` | every unit's mean rate per group around each alignment, plus each trial's counts per window, in one pass over the spike chunks (`ChunkedSpikes.scan`); a `DerivedSet` in the shared cache, keyed by the session, unit set and a hash of the design. `rate`, `normalized(…, "hz" \| "delta" \| "z")`, `baseline()`, `selectivity(contrast)` → ROC area and p per unit | needs the spikes; `absent` until cached or computed (`computeHere()`) |
| `<TrialAnalysisPanel psth view design regionColor onUnit onColorBy onShowRaw initialTab initialContrast>` | tabs Regions, Heatmap, Selectivity, Population (with a design's `population`; these need the PSTH set) and Unit raster, Region raster, Trial raster (need only the design and spikes; `onShowRaw` adds a "Raw voltage here" button, e.g. to open the probe view). For the shown units: population PSTHs per brain region (small multiples, any split, normalisation), a heatmap of every unit (sorted by peak/dip time), selectivity per contrast (fraction per region, ROC histogram, colour/sort units by it). Registers the ROC areas and p as unit metrics (`useSelectivityMetrics`) | a "Compute in my browser" button when not cached |
| `regionPsths(psth, units, split, normalize)` | the per-region population PSTHs, for your own layout | |
| `summarizeTrialPsth(psth, units, {session, splits, region})` | a session's summary for a study-wide analysis (~150 kB): per unit its row, probe, region, position, rate, baseline and each test's ROC area and p; per region the sums of its units' z-scored PSTHs per condition (`summary.json`, `regions.bin`); `parseSummary`, `summaryTrace` | |
| `buildStudyIndex({base, add, generation})`, `StudyIndex` | pools the summaries of many sessions into one index (`index.json`, `units.bin`, `regions.bin`), incrementally on top of the previous one. `StudyIndex.fromFiles`: `cols` (every unit, as typed columns), `unit(i)`, `trace(regions, condition)` (pooled mean ± SEM over units), `regionRows({alpha, group, keep})` (per region or division: units passing each test, the fraction, a binomial test against α), `sessionRows({alpha, keep})` (per session, e.g. within one region: units, regions, each test's fraction with a 95% interval) | |
| `AtlasMapLayer(atlas, pos, scale)` | the brain outline with a point per unit (IBL-Bregma µm), e.g. every unit of a study: `setPoints(ras, colors)`, `setColors`, `pointTip(i)` (hover info with buttons), `center()` | serve the atlas |
| `<Brain>` or `BrainLayer(probes, atlasBase, placement)` | probes in the Allen atlas with their regions; `regionColor`, `rasToWorld`, `center()` | needs channel coordinates; serve the atlas (tools/build_atlas.py) |
| `<Spikes3D ephys view brain>` | units in the brain flashing and clicking as they spike | |
| `<ProbeView ephys view signal placement probeLabel initialShown visible onLayer>` + `probeViewFrame(pv)` | probes upright, spikes and/or a signal flying in; `pv.settings`, `pv.probeToggles()` for `ShowMore` | site positions from the file or `schema.layout` |
| `SignalSpec` / `rawApSpec` | what streams onto the sites (raw AP band by default; LFP: see amygdala-sleep `lfp.ts`) | |

## study: every session at once

| Export | What |
|---|---|
| `StudyConfig` | a study: `key`, `title`, `dandiset`, `designVersion` (summaries are keyed by it), `spikeSet`, `listSessions()` → `{id, label, asset, size}`, `sets` (the app's own derived sets per session, e.g. per-trial states), page paths. `requiredSets(config, entry, version)`: everything a session needs |
| `<StudyBatchPage config prepare reads extraSets shareSpikesSize sharePsthSize>` | the batch job's page: first checks, per session, which of its sets are in the shared cache (spike times, the app's sets, the summary, and the trial PSTHs where the index knows them); sessions with all of them are done, the others are redone and what was missing is shared (with an upload key; otherwise a dry run kept in the browser); publishes generations of the study index; resumable, with stages, progress, bytes, time left, log, report. `prepare(ctx, tools)` opens a session and returns `{ephys, design, info}` (`tools.follow`, `abortable`, `share`, `bytes`, `onClose`, `upload`) |
| `StudyBatch(config, prepare)` | the job itself, for a page of your own: `survey`, `run` (a `BatchRun`), `updateIndex`, `opts` |
| `<StudyPage config atlas divisions notRegions testColors defaultSplit about unitsNote>` | the study view: per test, how many regions have more units passing than chance; Regions (table, pooled PSTHs, spread across sessions, sessions, most selective units) and Sessions (spread per test, table, each session against the others), Population (with a design's population measures: each session's decoding accuracy and Fano factor per condition as paired lines, paired tests between neighbouring conditions, and a summary card); every unit in the brain with an `atlas`; `?local=1` shows the dry run's preview. Everything links to the session pages |
| `readStudyLink()`, `useStudyLink(link, {ephys, view, psth, analysisOn, onColoured})`, `<StudyLinkBanner link design onOpen onDismiss>` | on a session page: a link from the study view, offered in a banner and applied (unit focused, units coloured by the test) as the data arrives |
| `loadCachedIndex(config)`, `localIndex(config)`, `fetchSummary(config, session, source)`, `summaryPrefix`, `indexPrefix`, `sessionUrl` | the index and summaries, for views of your own |

## apparatus (centimetres)

| Export | What |
|---|---|
| `<HeadFixedRig driver hide onLayer>` | mouse on a wheel, screen with a Gabor, spout, speaker, two cameras. `RigDriver`: `wheel`/`wheelVelocity`, `stimulus`, `pupil`, `licks`, `events(t0, t1, fx)` with `fx.cue/reward/error`, `tips`, `prepare`, `busy`. `hide` parts the setup lacks |
| `<LinearTrack driver scale>` | track with wells, sleep box and the animal. `TrackDriver`: `where(t)` (`track` x / `pot` / `away`, `inferred`), `events` with `fx.reward/puff/chirp`, `tips` |
| `POS`, `TRACK`, `buildRodent` | positions and the model |

The driver may be a new object each render (it's read through a ref).

## about

| Export | What |
|---|---|
| `<AboutButton about>` | "About this experiment" link + key A; `about` may be a promise |
| `About`, `AboutSection` | `{heading, text, rows, links, tags, items: [{mark, markColor, text, detail}], more, small}` |
| `dataNotes([[kind, text]])` | "Notes about this data": `corrected`, `assumed`, `inferred`, `notShown`, `read` |
| `nwbAboutSections(session)` | this session, the dataset, papers and resources, cite |
| `encoreDataset(archive, id)` + `encoreAboutSections(rec)` / `encoreLink(rec)` | whether Encore Science has a record for the dataset, and a short section or a `{label, href}` linking to it. Encore's content isn't copied: link to it. `null` → nothing |

## dandi: dashboards for a whole dandiset

Everything reads the DANDI API and S3 from the browser (CORS), cached per page load. Wrap the app in
`<DandisetContext.Provider value={{dandisetId, version}}>`; the hooks read it.

| Export | What | Missing data |
|---|---|---|
| `getDandisetEntry(id)`, `getDandisetMeta(id, version)` | the archive entry (versions); a version's metadata (`DandisetMeta`: name, description, contributor, license, relatedResource, `assetsSummary` with species/approach/techniques…) | rejects with the HTTP status |
| `listAssets(id, version, {glob, max, onProgress})` | every file (`Asset`: `asset_id`, `path`, `size`, `zarr` id for Zarr assets), paged 1000 at a time | |
| `getAssetMeta(assetId)`, `resolveAssetUrl(assetId)` | one file's metadata (subject, session, techniques); its direct S3 URL (a Zarr's root URL) and size | |
| `parsePath(path)` | BIDS-style path: `subject`, `session`, `suffix`, `ext` (`.nwb`, `.ome.zarr`, `.nii.gz`…), all `entities` (`sample`, `stain`, `run`…) | |
| `downloadUrl`, `dandisetUrl`, `neurosiftUrl`, `neurosiftDandisetUrl`, `fmtBytes`, `roleLabel` | links and formatting | |
| `useDandiset()`, `useAssets({glob, max})` (+ `progress`), `useAssetMeta(id)`, `useAsync(fn, deps)` | hooks returning `{data, error, loading}` | `error` set |
| `openNwb(assetId)` / `useNwb`, `useNwbValue(assetId, path)` | an NWB file as `RemoteH5`; one small dataset | `undefined` for a missing path |
| `useRoute()`, `assetHref(asset)`, `overviewHref` | hash routing: `#/` and `#/asset/<id>?path=…` | |
| `<DashboardGrid panels>` + `PanelSpec` `{id, title, span (of 12), height, flush, actions, render}` | the page grid; each panel has its own error boundary | a failing panel shows its error and Retry |
| `<Loaded state label>{(data) => …}</Loaded>`, `<Spinner>`, `<Empty>` | loading / error / content | |
| `<StatTiles stats>`, `<SummaryStats meta>`, `<BarList items>` + `tally(items, key, value)`, `<KeyValue rows>`, `<Tags items>` | numbers, bars, label/value rows | |
| `<AssetTable assets columns onPick>` | sortable, filterable files table; a row opens the file's page | |
| `<DandisetDescription meta>`, `<Contributors>`, `<RelatedResources meta>` | the dandiset's own metadata | "No contributors listed." |
| `<NwbTree assetId root>`, `<NwbSessionInfo assetId>` | an NWB file's groups/datasets (expandable, from `root`); session and subject metadata | |
| `<NwbObjectInfo assetId path preview>` | one object of an NWB file: neurodata type, description, attributes, then its contents (a group: name, type, shape, description) or its shape and first values (a dataset) | "… is not in this file" |
| `<VideoPlayer assetId onVideo>`, `mp4Info(url, size)` | a video in CORS mode with live status, the real error, codec (and whether this browser decodes it), size, frames; an MP4 header's codec/size/frames/duration | says why it can't play (blocked, codec) |
| `fetchAssetText`, `useAssetText`, `useAssetJson`, `findAsset(assets, pattern)`, `parseTsv` | small files: BIDS sidecars, README, participants.tsv… | refuses files over 4 MB |
| `<JsonView value>`, `<TsvTable text descriptions>`, `<MarkdownText text>` | a sidecar's fields, a TSV table (column descriptions from the .json), light Markdown | |
| `<BidsDatasetInfo assets show>` | dataset_description.json, README, participants (+ CHANGES) | "Not a BIDS dataset" |
| `assetKind(path)`, `<AssetPreview assetId path>` | any file by type: NWB, OME-Zarr (viewer + levels), NIfTI (header), video, image, JSON, TSV, text | "No preview" + download link |
| `<OmeZarrGallery assets size max>` | thumbnails of OME-Zarr images, each linking to its page | |

## volume: images (OME-Zarr, NIfTI)

| Export | What | Notes |
|---|---|---|
| `readOmeZarrMeta(url)` → `OmeZarrMeta` | Zarr v2 or v3, OME-NGFF 0.4/0.5/0.6: `axes` (name, type, unit), `levels` (shape, dtype, chunks, shards, codecs, physical `scale`/`translation` per axis, from scale/translation/sequence transforms), `channels` (omero label, colour, window) | rejects when the group has no `multiscales` |
| `OmeZarr.open(url)` / `openOmeZarr(url)` (shared per URL) / `useOmeZarr(url)` | an opened image: `slice(level, axis, index, fixed)` → `Slice2D` (rows × cols of the other two spatial axes), `read(level, selection)` (any block), `toIndex` / `toPosition` (physical ↔ voxel), `extent(axis)`, `levelFor(maxPixels)`, `spatialAxes` | arrays are read by zarrita (sharding, blosc/zstd/gzip/lz4); fetched byte ranges are cached (384 MB), so stepping slices re-uses them |
| `dandiZarrUrl(zarrId)`, `neuroglancerUrl(url, meta)` | a DANDI Zarr asset's S3 root (from the asset listing's `zarr`); a Neuroglancer link | |
| `<VolumeViewer image maxPixels height upAxes views colormap window>` | three orthogonal slice views with a shared crosshair (click to move it, wheel to step slices) or one view for 2-D; coarse level first, then the level whose slices fit `maxPixels`; level, colour map, window/level over a log histogram, time and channel controls | `upAxes={["z","y"]}` for RAS anatomical images (superior and anterior up) |
| `<SliceView image axis position fixed level window colormap upAxes onPick onStep>` | one view, for layouts of your own | |
| `<VolumeThumbnail image axis size>` | the middle slice at the coarsest level | |
| `<OmeZarrInfo image>` | format, axes, size, voxel size, physical extent, storage, every level; links to Neuroglancer and the metadata | |
| `percentileRange(data, lo, hi, skipZeros)` | a robust display range | the background is often not 0 (MRI): look at the histogram |
| `readNiftiHeader(url)` / `useNiftiHeader` → `NiftiHeader`, `<NiftiInfo header>` | a `.nii` / `.nii.gz` header from one range request (gzip decoded on the fly): dims, voxel size and units, datatype, scaling, qform/sform | the volume itself is not read (gzip can't be read in parts) |

### dandi: speed

| Export | What |
|---|---|
| `useBaked(name)` / `loadBaked(name)` | `data/<name>.json` shipped with the app (results computed once, at design time), decoded (typed arrays come back typed) |
| `encodeBaked(value)` / `decodeBaked(text)` | the baked format: JSON with typed arrays as base64 bytes (`{"$typed": "Float32Array", "b64": …}`) |
| `BakeContext` | what a dashboard's `src/bake/<name>.ts` receives: `log(message)`, `progress(fraction, note)` |
| `mapLimit(items, limit, fn, onDone)` | a few at a time (S3 serves ~6 requests per browser at once); for bakes over many files |
| `withNwb(assetId, fn)` | an NWB file opened for one task and closed after (batch work over many files; `openNwb` keeps files open) |
| `prefetchAsset(asset)` | start opening a file before it is needed (the asset table does it on hover) |
| `DashboardGrid` `lazy` / `PanelSpec.eager` | panels mount when scrolled near (default); `data-state` and `fg:panel-start/ready:<id>` marks time each panel |

From `@figlets/lib1/core`: `countNet(kind, bytes)`, `netStats()`, `countedFetch(kind, url)`: what a page downloaded,
by kind ("dandi-api", "nwb", "zarr", "baked"…), also on `globalThis.__figletsNet`. The volume module's Zarr
reads merge nearby byte ranges into one request and keep ranges in Cache Storage for a week
(`clearPersistentRanges()`).
