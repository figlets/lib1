// An IBL Brain-Wide Map session (DANDI:000409) as an explorable, sonified 3D scene: the rig with the
// mouse, its task and behaviour, the brain with probes and units, the probe view with raw voltage,
// the left-camera video, all on one clock, with the Units panel beside it. The dataset-specific
// parts live in data.ts (where things are), lanes.ts, rig-driver.ts, tips.ts and about.ts.
import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import { useClock, useTime, useResource, fmtTime, categoricalColor } from "@figlets/lib1/core";
import { Panel, SplitPane, StageWithOverlays, LoadingList, ShowMore, SettingsButton, useDomTips, createElements, useElement, setElement, type TipAction } from "@figlets/lib1/layout";
import { Timeline, Transport, type Lane } from "@figlets/lib1/timeline";
import { Scene3D, StageLayer, ViewButtons, VideoLayer, view, type Stage, type CameraView } from "@figlets/lib1/scene3d";
import { AudioBus, SoundButton } from "@figlets/lib1/audio";
import { HeadFixedRig, POS, type RigLayer } from "@figlets/lib1/apparatus";
import { UnitView, UnitsTable, UnitDetails, makeEphysLanes, useUnitView, ProbeView, probeViewFrame, Spikes3D, BrainLayer, ATLAS_URL, TrialPsth, TrialAnalysisPanel, type AlignEvents, type ProbeViewLayer } from "@figlets/lib1/ephys";
import { AboutButton, nwbAboutSections, encoreDataset, encoreAboutSections, encoreLink, type About } from "@figlets/lib1/about";
import { assetLinks } from "@figlets/lib1/nwb";
import { UploadKeyLink, type UploadTask } from "@figlets/lib1/derived-cache";
import { IblSession, DANDISET, DEFAULT_SESSION, listSessions } from "./data";
import { makeLanes as iblLanes, COLORS } from "./lanes";
import { iblRigDriver } from "./rig-driver";
import { aboutIbl } from "./about";
import { iblDesign } from "./analysis";
import { readStudyLink, StudyLinkBanner, useStudyLink } from "@figlets/lib1/study";

const params = new URL(location.href).searchParams;
const sessionId = params.get("session") ?? DEFAULT_SESSION;
// a link from the study view (study.html) asks for the trial analysis (a tab, a unit, a test): the
// page opens in its default state and a banner offers it (@figlets/lib1/study)
const link = readStudyLink(), linkTab = link.tab, linkTest = link.test ?? undefined;

const bus = new AudioBus();
for (const [id, label] of [["task", "Task sounds (cue, error, reward)"], ["stimulus", "Stimulus tone"], ["wheel", "Wheel"], ["licks", "Licks"], ["spikes", "Spikes"], ["raw", "Raw voltage"]]) bus.channel(id, label);
// nothing below is fetched until switched on (wheel and licks are small and on by default)
const elements = createElements({ wheel: true, licks: true, pupil: false, motion: false, video: false, brain: false, spikes: false, probeview: false, analysis: false });

export function App() {
  useDomTips();
  const S = useMemo(() => new IblSession(sessionId), []);
  const clock = useClock();
  Object.assign(((window as any).fg ??= {}), { S, clock, bus });   // for debugging from the console
  const [open, setOpen] = useState<"opening" | "ready" | string>("opening");
  useEffect(() => {
    S.open().then(async () => {
      clock.setRange(0, S.meta.duration);
      for (const r of [S.trials, S.epochs, S.replay, S.passiveGabor]) r.load();
      await S.trials.load();
      clock.seek(S.trials.length ? S.trials.start[0] - 0.5 : 0);   // half a second before the first trial
      setOpen("ready");
    }, (e) => setOpen(String(e?.message ?? e)));
  }, [S]);
  if (open !== "ready") return <div style={{ padding: 20 }}>{open === "opening" ? "Opening the session…" : `Could not open this session: ${open}`}</div>;
  return <Main S={S} />;
}

function Main({ S }: { S: IblSession }) {
  const clock = useClock();
  const [stage, setStage] = useState<Stage | null>(null);
  const [rig, setRig] = useState<RigLayer | null>(null);
  const [pv, setPv] = useState<ProbeViewLayer | null>(null);
  const on = Object.fromEntries(["wheel", "licks", "pupil", "motion", "video", "brain", "spikes", "probeview", "analysis"].map((k) => [k, useElement(elements, k)])) as Record<string, boolean>;
  // the trial analysis: PSTHs of every unit split by the task's conditions (cached, or computed here)
  const design = useMemo(() => iblDesign(S), [S]);
  const psth = useMemo(() => new TrialPsth(S.ephys, async () => design), [S, design]);
  (window as any).fg.psth = psth;
  const [uploads, setUploads] = useState<UploadTask[]>([]);
  useEffect(() => { const add = (t: UploadTask) => setUploads((u) => [...u, t]); S.ephys.onUpload = add; psth.onUpload = add; }, [S, psth]);
  useEffect(() => { if (on.analysis) setElement(elements, "spikes", true); }, [on.analysis]);

  // the brain lives as long as the page: it colours units by region even while hidden
  const brain = useMemo(() => new BrainLayer(S.ephys.probes, ATLAS_URL, {}), [S]);
  const units = useMemo(() => new UnitView(S.ephys.units, (acr) => brain.regionColor(acr) ?? categoricalColor(acr), () => S.h5, S.ephys.schema), [S, brain]);
  useUnitView(units);
  useEffect(() => { const off = S.ephys.units.onChange(() => { if (S.ephys.units.ready) brain.atlas.ready().then(() => units.recompute()); }); return () => { off(); }; }, [S, brain, units]);
  useEffect(() => { if (on.spikes) S.ephys.units.load(); }, [on.spikes]);
  const spikes = useResource(S.ephys.spikes, false);
  const video = useMemo(() => new VideoLayer("videoLeft", "Left camera", () => S.assetUrl("videoLeft"), S.camTimes, POS.leftCam, new THREE.Vector3(-17, 3.5, -2), 14), [S]);
  const driver = useMemo(() => iblRigDriver(S), [S]);
  const [probeViewEver, setProbeViewEver] = useState(false);
  useEffect(() => { if (on.probeview) setProbeViewEver(true); }, [on.probeview]);

  const lanes = useMemo(() => {
    const all = iblLanes(S); all.forEach((l, i) => (l.order = i * 10));
    const pick = (id: string) => all.find((l) => l.id === id)!;
    const out: Lane[] = ["phases", "block", "trials", "passive"].map(pick);
    for (const id of ["wheel", "licks", "pupil", "motion"]) if (on[id]) out.push(pick(id));
    if (on.spikes && spikes.ready) { const ls = makeEphysLanes(S.ephys, units, (u) => units.focus(u)); ls.forEach((l) => (l.order = pick("trials").order! + 5)); out.push(...ls); }
    return out;
  }, [S, units, on.wheel, on.licks, on.pupil, on.motion, on.spikes, spikes.ready]);

  const views = useMemo<CameraView[]>(() => [
    on.brain ? view([32, 19, 44], [-1, 5.5, -3], "Rig and brain") : view([30, 16, 34], [-3, -1, -4], "Rig overview"),
    view([5.5, 1.6, -6.5], [0, -0.3, -0.8], "Face, paws and spout"),
    view([0, 1.6, 0.6], [0, 1.2, -11], "The mouse's view of the screen"),
    view([-21, 5, 18.5], [-17, 3.5, -2], "Left camera video"),
    { label: "Brain, probes and units", get pos() { return brain.center().add(new THREE.Vector3(19, 7, 8)); }, get target() { return brain.center(); } },
    { label: "Probe view", get pos() { return pv ? probeViewFrame(pv).pos : new THREE.Vector3(60, 14, 20); }, get target() { return pv ? probeViewFrame(pv).target : new THREE.Vector3(38, 6, -8); } },
  ], [on.brain, brain, pv]);
  const fly = (i: number) => { const v = views[i]; stage?.flyTo(v.pos, v.target, 1.6); };
  // "Raw voltage here" (trial rasters): pause at 0.1× and show the probe view with the raw voltage at the playhead
  const [wantRaw, setWantRaw] = useState(0);
  const showRaw = () => { clock.pause(); clock.setRate(0.1); setElement(elements, "probeview", true); setWantRaw((x) => x + 1); };
  useEffect(() => { if (!wantRaw || !pv) return; pv.settings.set("showRaw", true); const h = setTimeout(() => fly(5), 400); return () => clearTimeout(h); }, [wantRaw, pv]);
  useEffect(() => { if (on.brain) fly(0); }, [on.brain]);
  // what a study-view link asked for: the unit focused and the units coloured (then shown in the brain) as the data arrives
  const fromStudy = useStudyLink(link, { ephys: S.ephys, view: units, psth, analysisOn: on.analysis, onColoured: () => { setElement(elements, "brain", true); setTimeout(() => fly(4), 700); } });
  useEffect(() => { if (on.video) fly(3); }, [on.video]);
  useEffect(() => { if (on.probeview && pv) { const h = setTimeout(() => fly(5), 600); return () => clearTimeout(h); } }, [on.probeview, pv]);

  // clicking a rig part offers the matching element
  useEffect(() => {
    if (!rig) return;
    const toggle = (id: string, show: string, hide: string): TipAction[] => [{ label: elements.get()[id] ? hide : show, run: () => setElement(elements, id, !elements.get()[id]) }];
    rig.actionsFor = (part) => {
      if (part === "leftCam") return S.assets.videoLeft ? toggle("video", "Show its video", "Hide its video") : [];
      if (part === "mouse") return [...toggle("brain", "Show the brain & probes", "Hide the brain"), ...(elements.get().spikes ? [] : [{ label: "Show spikes", run: () => setElement(elements, "spikes", true) }])];
      if (part === "wheel") return toggle("wheel", "Load the wheel movement", "Hide the wheel lane");
      if (part === "eye") return toggle("pupil", "Load pupil diameter", "Hide pupil diameter");
      if (part === "mouth") return toggle("licks", "Show licks", "Hide licks");
      return [];
    };
  }, [rig, S]);

  // ← → step through trials, parking 0.5 s before each start
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input,select,textarea")) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); gotoTrial(S, clock, e.key === "ArrowRight" ? 1 : -1); }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [S, clock]);

  /** buttons in a unit's info (brain point, probe-view circle) */
  const unitActions = (u: number): TipAction[] => [{ label: "Open in the Units panel", run: () => { setElement(elements, "spikes", true); units.focus(u); } }];
  const alignTo: AlignEvents[] = useMemo(() => {
    const col = (k: "stimOn" | "goCue" | "moveOnset" | "feedback", keep?: (i: number) => boolean) => () => {
      if (!S.trials.ready) return null;
      const c = S.trials.cols; return Float64Array.from(Array.from(c[k]).filter((t, i) => t === t && (!keep || keep(i)))).sort();
    };
    const load = () => S.trials.load();
    return [
      { id: "stimOn", label: "Stimulus onset", times: col("stimOn"), load },
      { id: "move", label: "Movement onset", times: col("moveOnset"), load },
      { id: "reward", label: "Feedback: correct (reward)", times: col("feedback", (i) => !!S.trials.cols.rewarded[i]), load },
      { id: "error", label: "Feedback: error (noise)", times: col("feedback", (i) => !S.trials.cols.rewarded[i]), load },
      { id: "licks", label: "Licks", times: () => (S.licks.ready ? S.licks.times : null), load: () => S.licks.load() },
    ];
  }, [S]);
  const resourcesOf: Record<string, any[]> = { wheel: [S.wheel, S.wheelMoves], licks: [S.licks], pupil: [S.camTimes, S.pupil], motion: [S.camTimes, S.motion], video: video.resources, brain: [S.ephys.probes], spikes: [S.ephys.units, S.ephys.spikes], probeview: [S.ephys.probes], analysis: [S.ephys.spikes, S.ephys.units, psth] };
  const loading = [...new Set([S.trials, S.epochs, S.replay, S.passiveGabor, ...Object.keys(resourcesOf).filter((k) => on[k]).flatMap((k) => resourcesOf[k]), ...uploads])];

  return (
    <div style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column", padding: 8, gap: 8 }}>
      <Header S={S} onKeySaved={() => { S.ephys.retryDerived(); psth.retry(); }} />
      {fromStudy.banner && <StudyLinkBanner link={link} design={design} onOpen={() => { fromStudy.close(); setElement(elements, "analysis", true); }} onDismiss={fromStudy.dismiss} />}
      <div style={{ flex: 1, minHeight: 0 }}>
        <SplitPane direction="row" sizes={[0.62, 0.38]} storageKey="ibl-main">
          <SplitPane direction="column" sizes={[0.64, 0.36]} storageKey="ibl-left">
            <StageWithOverlays
              stage={<Scene3D audio={bus} views={views} onStage={(s) => { setStage(s); (window as any).fg.stage = s; }}>
                <HeadFixedRig driver={driver} onLayer={setRig} />
                {on.brain && <StageLayer layer={brain} />}
                {on.brain && on.spikes && <Spikes3D ephys={S.ephys} view={units} brain={brain} unitActions={(u) => unitActions(u.index)} />}
                {on.video && <StageLayer layer={video} />}
                {probeViewEver && <ProbeView ephys={S.ephys} view={units} regionColor={(acr) => brain.regionColor(acr)} visible={on.probeview} onLayer={setPv} />}
              </Scene3D>}
              topLeft={<div className="fg-card"><TrialLine S={S} /><div style={{ marginTop: 6 }}><ViewButtons stage={stage} views={views} /></div></div>}
              topRight={<>
                <ShowMore elements={elements} items={[
                  { id: "wheel", label: "Wheel", size: "≈ 9 MB / 20 min", resources: resourcesOf.wheel, description: "The wheel the mouse turns to respond (1 kHz): turns the wheel in the scene, moves the stimulus in closed loop, plays its rolling sound, plus a timeline lane. Loaded around the playhead." },
                  { id: "licks", label: "Licks", size: "≈ 0.3 MB", resources: resourcesOf.licks, description: "Lick times detected from the tongue in the video: the tongue flicks and ticks on each lick, plus a timeline lane." },
                  { id: "pupil", label: "Pupil diameter", size: "≈ 5 MB", resources: resourcesOf.pupil, description: "Pupil size from eye tracking: scales the pupil on the model's eye, plus a timeline lane." },
                  { id: "motion", label: "Face motion", size: "≈ 5 MB", resources: resourcesOf.motion, description: "Motion energy of the face/whisker region in the video, as a timeline lane." },
                  { id: "video", label: "Left camera video", size: "streamed", resources: resourcesOf.video, unavailable: S.assets.videoLeft ? undefined : "no left-camera video for this session",
                    description: "The left camera's video (face and paws), shown on a screen linked to the camera and kept in sync with the session. Key 4." },
                  { id: "brain", label: "Brain & probes", size: "≈ 1.5 MB", resources: resourcesOf.brain, description: "The two probes placed in the Allen brain atlas (shown enlarged above the rig, linked to the head), with the brain regions they pass through. Key 5." },
                  { id: "spikes", label: "Spikes", size: "cached or computed", resources: resourcesOf.spikes, settings: units.settings,
                    description: "Spike times of every well-isolated unit: a raster lane on the timeline, the units in the brain (with Brain & probes) flashing and clicking as they spike, and the Units panel. They come from the shared cache (chunks load around the playhead). If this session isn't cached yet, someone with an upload key computes it once (their browser reads ~250 MB) and shares it." },
                  { id: "probeview", label: "Probe view", size: "≈ 0.5 MB", resources: resourcesOf.probeview, settings: pv?.settings,
                    description: "The chosen probes stood upright beside the rig, side by side, with time flowing toward them: spikes fly in and land at their units' positions (if this session's spikes are precomputed), and/or the raw voltage of every channel streams in (~3 MB/s per probe, best at 0.1×). Key 6.",
                    quick: () => pv ? [{ key: "showSpikes", label: "Spikes", hint: "Spikes fly in and land at their units' positions (needs this session's spikes precomputed in the shared cache)" }, { key: "showRaw", label: "Raw voltage", hint: "Streams the raw AP band of every channel of each shown probe (~3 MB/s per probe, best at 0.1×)" }, ...pv.probeToggles()] : [] },
                  { id: "analysis", label: "Trial analysis (PSTHs)", size: "≈ 4 MB cached", resources: resourcesOf.analysis,
                    description: "Every unit's firing around stimulus onset, the first wheel movement and feedback, split by the task's conditions (stimulus side and contrast, block, choice, outcome): population PSTHs per brain region, a heatmap of all units, selectivity tests that can colour the units in the brain, and trial-by-trial rasters (one unit in every trial, every unit in one trial; click to go there, then see the raw voltage). Needs the spikes; the PSTHs come from the shared cache, or are computed once in a browser (reading the task's spike times) and shared." },
                ]} />
                <LoadingList resources={loading} />
              </>}
            />
            <Panel title="Session" flush>
              <Transport>
                <button title="Previous trial (←)" onClick={() => gotoTrial(S, clock, -1)}>◀ trial</button>
                <button title="Next trial (→)" onClick={() => gotoTrial(S, clock, 1)}>trial ▶</button>
                <SoundButton bus={bus} channels={["task", "stimulus", "wheel", "licks", "spikes", "raw"]} />
              </Transport>
              <Timeline lanes={lanes} span={20} />
            </Panel>
          </SplitPane>
          {on.spikes ? (
            <SplitPane key={on.analysis ? "a" : "u"} direction="column" sizes={on.analysis ? [0.5, 0.2, 0.3] : [0.45, 0.55]} storageKey={on.analysis ? "ibl-right-analysis" : "ibl-right"}>
              {on.analysis && <Panel title="Trial analysis" flush><TrialAnalysisPanel psth={psth} view={units} design={design} onShowRaw={showRaw} regionColor={(r) => brain.regionColor(r)} initialTab={linkTab} initialContrast={linkTest}
                onColorBy={() => { setElement(elements, "brain", true); setTimeout(() => fly(4), 700); }} /></Panel>}
              <Panel title="Units" flush actions={<SettingsButton settings={units.settings} />}><UnitsTable view={units} ephys={S.ephys} /></Panel>
              <Panel title="Focused unit" flush><UnitDetails view={units} ephys={S.ephys} alignTo={alignTo} design={design}
                onShowInScene={(u) => { setElement(elements, "brain", true); setTimeout(() => { const p = brainUnitWorld(S, brain, u.index); if (p) stage?.flyTo(p.clone().add(new THREE.Vector3(6, 3, 8)), p); }, 300); }} /></Panel>
            </SplitPane>
          ) : (
            <Panel title="Units">
              <div className="fg-dim" style={{ padding: 12, lineHeight: 1.5 }}>
                Switch on <b>Spikes</b> to list this session's well-isolated units with their regions and metrics, see their responses around stimulus, movement and feedback, and show them in the brain.
                Spikes come from the shared cache; if this session isn't cached yet, someone with an upload key computes it once.
                <div style={{ marginTop: 10 }}><button onClick={() => setElement(elements, "spikes", true)}>Switch on Spikes</button></div>
              </div>
            </Panel>
          )}
        </SplitPane>
      </div>
    </div>
  );
}

/** a unit's place in the enlarged brain (from its channel coordinates) */
function brainUnitWorld(S: IblSession, brain: BrainLayer, u: number) {
  const U = S.ephys.units; if (!U.ready) return null;
  const unit = U.list[u]; return unit?.ras ? brain.rasToWorld(unit.ras) : null;
}

function gotoTrial(S: IblSession, clock: { t: number; seek(t: number): void }, d: number) {
  if (!S.trials.ready) return;
  const T = S.trials;
  const i = Math.max(0, Math.min(T.length - 1, T.last(clock.t + 0.6) + d));
  clock.seek(T.start[i] - 0.5);
}

/** the current trial (or passive phase) */
function TrialLine({ S }: { S: IblSession }) {
  const t = useTime(8);
  const ep = S.epochs.ready ? S.epochs.at(t) : -1, phase = ep >= 0 ? S.epochs.cols.type[ep] : "";
  let line: React.ReactNode = "";
  if (phase === "spontaneousActivity") line = <><b>Passive</b> <span className="fg-dim">spontaneous activity</span></>;
  else if (phase === "taskReplay") line = <><b>Passive</b> <span className="fg-dim">task replay</span></>;
  else if (S.trials.ready) {
    const T = S.trials, c = T.cols, i = T.last(t);
    if (i < 0) line = <span className="fg-dim">Task starts at {fmtTime(T.start[0], 1)}</span>;
    else {
      const side = c.side[i] < 0 ? <b style={{ color: COLORS.left }}>left</b> : <b style={{ color: COLORS.right }}>right</b>;
      const outcome = t >= c.feedback[i] ? (c.rewarded[i] ? <b style={{ color: COLORS.correct }}>correct</b> : <b style={{ color: COLORS.error }}>error</b>) : "…";
      line = <><b>Trial {i + 1}/{T.length}</b> {side} <span className="fg-dim">{Math.round(c.contrast[i] * 1000) / 10}% ·</span> {outcome}</>;
    }
  }
  return <div style={{ fontSize: 12.5 }}>{line}</div>;
}

function Header({ S, onKeySaved }: { S: IblSession; onKeySaved: () => void }) {
  const M = S.meta;
  const [links, setLinks] = useState<{ dandiset: string; neurosift: string } | null>(null);
  const [sessions, setSessions] = useState<{ id: string; label: string; detail?: string }[]>([]);
  const [encore, setEncore] = useState<{ label: string; href: string } | null>(null);
  useEffect(() => { assetLinks(DANDISET, S.mainAsset.asset_id).then(setLinks); listSessions().then(setSessions); encoreDataset("dandi", DANDISET).then((r) => setEncore(encoreLink(r)), () => {}); }, [S]);
  useEffect(() => { document.title = `sub-${M.subject} · IBL session`; }, [M]);
  const about = useMemo(() => buildAbout(S), [S]);
  return (
    <div className="fg-card fg-row" style={{ flexWrap: "wrap", gap: 12 }}>
      <b>sub-{M.subject}</b>
      <span className="fg-dim" title="Lab · recording date · session length · protocol">{[M.lab, M.start.slice(0, 10), `${Math.round(M.duration / 60)} min`, M.protocol].filter(Boolean).join(" · ")}</span>
      <span style={{ flex: 1 }} />
      <select value={sessionId} onChange={(e) => { location.search = `?session=${e.target.value}`; }} title="Choose another session" style={{ maxWidth: 220 }}>
        {(sessions.length ? sessions : [{ id: sessionId, label: sessionId }]).map((s) => <option key={s.id} value={s.id}>{s.label} {s.detail ?? ""}</option>)}
      </select>
      <a href="./study.html" title="Every summarised session of the Brain-Wide Map at once: which regions are selective for the stimulus, choice, feedback and block prior, with links back to the sessions">Study view</a>
      <AboutButton about={about} />
      {links && <a href={links.dandiset} target="_blank" rel="noopener">DANDI</a>}
      {links && <a href={links.neurosift} target="_blank" rel="noopener">Neurosift</a>}
      {encore && <a href={encore.href} target="_blank" rel="noopener" title="Encore Science's tests of the paper's claims on this dataset">{encore.label}</a>}
      <span style={{ fontSize: 11 }}><UploadKeyLink onSaved={onKeySaved} /></span>
    </div>
  );
}

/** the task and this view (ours), then a link to Encore Science, then the dataset and session metadata */
async function buildAbout(S: IblSession): Promise<About> {
  await S.trials.load();
  const M = S.meta;
  const [encore, meta] = await Promise.all([encoreDataset("dandi", S.dandiset).catch(() => null), nwbAboutSections(S)]);
  return { title: "About this experiment", subtitle: `IBL Brain-Wide Map · sub-${M.subject} · ${M.start.slice(0, 10)}`, sections: [...aboutIbl(S), ...encoreAboutSections(encore), ...meta] };
}
