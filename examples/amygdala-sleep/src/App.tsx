// DANDI:000061 (Girardeau, Inema & Buzsáki 2017): a rat on a linear track and in its sleep box
// through the day's phases. Rewards, air puffs and hippocampal ripples sound where they happen;
// sleep states, ripples, LFP and spikes are on the timeline; a probe view flies the hippocampal
// shanks' LFP in; the header and "About this experiment" link to Encore Science's record of these data.
import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import { useClock, useTime, useResource, useSettings, Settings, fmtTime, categoricalColor } from "@figlets/lib1/core";
import { Panel, SplitPane, StageWithOverlays, LoadingList, ShowMore, SettingsButton, useDomTips, createElements, useElement, setElement } from "@figlets/lib1/layout";
import { Timeline, Transport, intervalsLane, eventsLane, channelsLane, nearest, secondsPerPixel, type Lane } from "@figlets/lib1/timeline";
import { Scene3D, ViewButtons, view, type Stage, type CameraView } from "@figlets/lib1/scene3d";
import { AudioBus, SoundButton } from "@figlets/lib1/audio";
import { LinearTrack, type TrackDriver, type Whereabouts } from "@figlets/lib1/apparatus";
import { UnitView, UnitsTable, UnitDetails, makeEphysLanes, useUnitView, ProbeView, probeViewFrame, type AlignEvents, type ProbeViewLayer } from "@figlets/lib1/ephys";
import { AboutButton, nwbAboutSections, encoreDataset, encoreAboutSections, encoreLink, dataNotes, type About, type AboutSection } from "@figlets/lib1/about";
import { assetLinks, bandpass } from "@figlets/lib1/nwb";
import { UploadKeyLink } from "@figlets/lib1/derived-cache";
import { SleepSession, DANDISET, DEFAULT_SESSION, listSessions, REGIONS } from "./data";
import { lfpSignal, rippleRanking, loadStructures, shankLabel, hippocampalShanks, measured } from "./lfp";

const sessionId = new URL(location.href).searchParams.get("session") ?? DEFAULT_SESSION;
const C = { awake: "#6fb6ff", nrem: "#5a4b96", rem: "#c06bd6", left: "#5ec2ff", right: "#ff9a5e", puff: "#ff6b6b", ripple: "#ffd36b", track: "#2f5d8f", sleep: "#3d3366" };
const stateColor = (l: string) => (/non/i.test(l) ? C.nrem : /rem/i.test(l) ? C.rem : C.awake);
const PHASE: Record<string, string> = { prerun: "pre-run (track, no air puff)", presleep: "pre-sleep (sleep box)", run: "run (track, air puff)", postsleep: "post-sleep (sleep box)", postrun: "post-run (track, no air puff)" };
const PV_PLACE = { pos: new THREE.Vector3(-40, 45, -70), scale: 2.2 };

const bus = new AudioBus();
bus.channel("task", "Rewards and air puffs");
bus.channel("ripples", "Ripples");
bus.channel("spikes", "Spikes");
const elements = createElements({ ripples: true, lfp: false, spikes: false, probeview: false });

export function App() {
  useDomTips();
  const S = useMemo(() => new SleepSession(sessionId), []);
  const clock = useClock();
  Object.assign(((window as any).fg ??= {}), { S, clock, bus });   // for debugging from the console
  const [open, setOpen] = useState<"opening" | "ready" | string>("opening");
  useEffect(() => {
    S.open().then(async () => {
      clock.setRange(0, S.meta.duration);
      for (const r of [S.epochs, S.states, S.laps, S.rewardsLeft, S.rewardsRight, S.puffs]) r.load();
      await S.epochs.load();
      clock.seek(S.epochs.length ? S.epochs.start[0] : 0);
      setOpen("ready");
    }, (e) => setOpen(String(e?.message ?? e)));
  }, [S]);
  if (open !== "ready") return <div style={{ padding: 20 }}>{open === "opening" ? "Opening the session…" : `Could not open this session: ${open}`}</div>;
  return <Main S={S} />;
}

function Main({ S }: { S: SleepSession }) {
  const clock = useClock();
  const [stage, setStage] = useState<Stage | null>(null);
  const [pv, setPv] = useState<ProbeViewLayer | null>(null);
  const on = { ripples: useElement(elements, "ripples"), lfp: useElement(elements, "lfp"), spikes: useElement(elements, "spikes"), probeview: useElement(elements, "probeview") };
  const [pvMounted, setPvMounted] = useState(false);
  useEffect(() => { if (on.probeview) setPvMounted(true); }, [on.probeview]);
  useEffect(() => { if (on.spikes) S.ephys.units.load(); }, [on.spikes]);

  const units = useMemo(() => new UnitView(S.ephys.units, categoricalColor, () => S.h5, S.ephys.schema), [S]);
  useUnitView(units);
  const spikes = useResource(S.ephys.spikes, false);
  const lfp = useLfp(S, on.lfp);
  const signal = useMemo(() => lfpSignal(S), [S]);
  const lanes = useMemo(() => makeLanes(S, units, lfp, { ...on, spikes: on.spikes && spikes.ready }), [S, units, lfp, on.ripples, on.lfp, on.spikes, spikes.ready]);

  // the views: three fixed ones, and the probe view framed on the shanks shown (computed when used)
  const views = useMemo<CameraView[]>(() => [
    view([20, 120, 215], [0, 12, 12], "Track and sleep box"),
    view([25, 60, 95], [0, 3, 42], "Sleep box"),
    view([-150, 60, 40], [0, 30, 0], "Along the track"),
    { label: "Probe view", get pos() { return pv ? probeViewFrame(pv).pos : PV_PLACE.pos; }, get target() { return pv ? probeViewFrame(pv).target : PV_PLACE.pos; } },
  ], [pv]);
  // switching the probe view on flies there once its shanks are placed
  useEffect(() => {
    if (!on.probeview || !pv || !stage) return;
    let n = 0;
    const h = setInterval(() => {   // wait (up to ~10 s) for the shanks to be chosen and placed
      if (pv.shown.length || ++n > 40) { clearInterval(h); const v = probeViewFrame(pv); stage.flyTo(v.pos, v.target, 1.6); }
    }, 250);
    return () => clearInterval(h);
  }, [on.probeview, pv, stage]);

  // ← → jump between the day's phases
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input,select,textarea")) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); stepPhase(S, clock, e.key === "ArrowRight" ? 1 : -1); }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [S, clock]);

  const alignTo: AlignEvents[] = useMemo(() => [
    { id: "ripples", label: "Ripples (peaks)", times: () => (S.ripplePeaks.ready ? S.ripplePeaks.times : null), load: () => S.ripplePeaks.load() },
    { id: "rewards", label: "Rewards", times: () => (S.rewards.ready ? S.rewards.times : null), load: () => S.rewards.load() },
    { id: "puffs", label: "Air puffs", times: () => (S.puffs.ready ? S.puffs.times : null), load: () => S.puffs.load() },
    { id: "laps", label: "Lap starts", times: () => (S.laps.ready ? S.laps.start : null), load: () => S.laps.load() },
  ], [S]);
  const loading = [S.epochs, S.states, S.laps, S.rewardsLeft, S.rewardsRight, S.puffs, ...(on.ripples ? [S.ripples] : []), ...(on.lfp ? [S.lfp] : []), ...(on.spikes ? [S.ephys.units, S.ephys.spikes] : [])];
  const lfpState = useResource(S.lfp, false);

  return (
    <div style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column", padding: 8, gap: 8 }}>
      <Header S={S} />
      <div style={{ flex: 1, minHeight: 0 }}>
        <SplitPane direction="row" sizes={[0.62, 0.38]} storageKey="am-main">
          <SplitPane direction="column" sizes={[0.62, 0.38]} storageKey="am-left">
            <StageWithOverlays
              stage={<Scene3D audio={bus} views={views} onStage={(s) => { setStage(s); (window as any).fg.stage = s; }} far={4000}>
                <Track S={S} />
                {pvMounted && <ProbeView ephys={S.ephys} view={units} signal={signal} placement={PV_PLACE} regionColor={categoricalColor}
                  probeLabel={shankLabel} initialShown={() => hippocampalShanks(S)} visible={on.probeview} onLayer={setPv} />}
              </Scene3D>}
              topLeft={<div className="fg-card"><NowLine S={S} /><div style={{ marginTop: 6 }}><ViewButtons stage={stage} views={views} /></div></div>}
              topRight={<>
                <ShowMore elements={elements} items={[
                  { id: "ripples", label: "Ripples", size: "≈ 0.5 MB", resources: [S.ripples, S.ripplePeaks],
                    description: "Hippocampal sharp-wave ripples detected in the recordings: brief, fast oscillations, frequent in non-REM sleep, during which hippocampal (and here amygdala) activity is replayed. Each sounds as a short chirp from the rat's head; the overview shows their rate." },
                  { id: "lfp", label: "LFP", size: "≈ 0.5 MB / 85 s", resources: [S.lfp], settings: lfp.settings, unavailable: lfpState.status === "absent" ? "this file has no LFP" : undefined,
                    description: "The local field potential (LFP) of one shank, as stacked traces on the timeline. Zoom in to a ripple tick to see the oscillation itself; ⚙ for the shank, a band-pass (ripple, theta) and trace height." },
                  { id: "spikes", label: "Spikes", size: "≈ 60 MB", resources: [S.ephys.spikes], settings: units.settings,
                    description: "Spike times of every sorted unit (BLA, central nuclei, piriform, hippocampus): a raster lane coloured by structure, and the Units panel. Sorted by time in your browser from the NWB file the first time (about 60 MB read), unless someone has shared them to the cache." },
                  { id: "probeview", label: "Probe view", size: "≈ 0.5 MB / s", resources: [S.ephys.probes], settings: pv?.settings,
                    description: "The hippocampal shanks stood upright beside the scene, their LFP flying in (ripple band, slowed to 0.25×): watch each ripple arrive. Shanks are labelled with their measured ripple power. Key 4.",
                    quick: () => pv ? [{ key: "showRaw", label: "LFP", hint: "Stream each shown shank's LFP onto its sites" }, { key: "showSpikes", label: "Spikes", hint: "Spikes fly in to their units (needs this session's spikes in the shared cache)" }, ...pv.probeToggles()] : [] },
                ]} />
                <LoadingList resources={loading} />
              </>}
            />
            <Panel title="Session" flush>
              <Transport>
                <button title="Previous phase (←)" onClick={() => stepPhase(S, clock, -1)}>◀ phase</button>
                <button title="Next phase (→)" onClick={() => stepPhase(S, clock, 1)}>phase ▶</button>
                <SoundButton bus={bus} channels={["task", "ripples", "spikes"]} />
              </Transport>
              <Timeline lanes={lanes} span={60} />
            </Panel>
          </SplitPane>
          {on.spikes ? (
            <SplitPane direction="column" sizes={[0.45, 0.55]} storageKey="am-right">
              <Panel title="Units" flush actions={<SettingsButton settings={units.settings} />}><UnitsTable view={units} ephys={S.ephys} /></Panel>
              <Panel title="Focused unit" flush><UnitDetails view={units} ephys={S.ephys} alignTo={alignTo} /></Panel>
            </SplitPane>
          ) : (
            <Panel title="Units">
              <div className="fg-dim" style={{ padding: 12, lineHeight: 1.5 }}>
                Switch on <b>Spikes</b> (top right of the scene) to list the units of the amygdala, piriform cortex and hippocampus, see their spikes around ripples, rewards and air puffs, and add their raster to the timeline.
                It reads about 60 MB from the NWB file the first time.
                <div style={{ marginTop: 10 }}><button onClick={() => setElement(elements, "spikes", true)}>Switch on Spikes</button></div>
              </div>
            </Panel>
          )}
        </SplitPane>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ what's happening at t
const phaseAt = (S: SleepSession, t: number) => { const P = S.epochs; if (!P.ready) return ""; const i = P.at(t); return i >= 0 ? P.cols.name[i] : ""; };
const stateAt = (S: SleepSession, t: number) => { const X = S.states; if (!X.ready) return ""; const i = X.at(t); return i >= 0 ? X.cols.label[i] : ""; };
function stepPhase(S: SleepSession, clock: { t: number; seek(t: number): void }, d: number) {
  const P = S.epochs; if (!P.ready || !P.length) return;
  const i = Math.max(0, Math.min(P.length - 1, P.last(clock.t + 0.5) + d));
  clock.seek(P.start[i]);
}

function NowLine({ S }: { S: SleepSession }) {
  const t = useTime(6), ph = phaseAt(S, t), st = stateAt(S, t);
  if (!ph) return <div className="fg-dim" style={{ fontSize: 12.5 }}>between phases</div>;
  return <div style={{ fontSize: 12.5 }}><b>{ph}</b> <span className="fg-dim">{PHASE[ph]?.replace(/^\S+ /, "") ?? ""}</span>{st && <> · <b style={{ color: stateColor(st) }}>{st}</b></>}</div>;
}

// ------------------------------------------------------------------ the scene
function Track({ S }: { S: SleepSession }) {
  const M = S.meta;
  const where = useMemo(() => whereabouts(S), [S]);
  const driver: TrackDriver = {
    resources: [S.epochs, S.laps, S.rewardsLeft, S.rewardsRight, S.puffs],
    where,
    events: (t0, t1, fx) => {
      for (const [ev, end] of [[S.rewardsLeft, "left"], [S.rewardsRight, "right"]] as const) if (ev.ready) { const [a, b] = ev.crossed(t0, t1); if (b > a) fx.reward(end); }
      if (S.puffs.ready) { const [a, b] = S.puffs.crossed(t0, t1); if (b > a) fx.puff(); }
      // ripples chirp only at moderate speed (they come about once a second in sleep)
      if (S.ripplePeaks.ready && elements.get().ripples && t1 - t0 < 0.5) { const [a, b] = S.ripplePeaks.crossed(t0, t1); for (let i = a; i < b; i++) fx.chirp(190, 0.05); }
    },
    tips: {
      animal: ({ frame: { t } }) => {
        const w = where(t), ph = phaseAt(S, t), st = stateAt(S, t);
        return { title: `Rat ${M.subject}`, rows: [["phase", ph ? PHASE[ph] ?? ph : "—"], ["state", st || "not scored here"]], note: w.place === "track"
          ? "The rat's position on the track isn't in this dataset (it has no position tracking). It is drawn faintly, moving along the track lap by lap: the laps come from the trials table, and which end it reaches from the rewards it collects and the laps' alternation."
          : "Between the sessions on the track the rat rests and sleeps in this box; its brain states are scored from the recordings." };
      },
      leftWell: ({ frame: { t } }) => ({ title: "Left reward well", rows: [["rewards so far", String(S.rewardsLeft.ready ? S.rewardsLeft.range(0, t)[1] : "…")]], note: "A drop of water at the end of the track." }),
      rightWell: ({ frame: { t } }) => ({ title: "Right reward well", rows: [["rewards so far", String(S.rewardsRight.ready ? S.rewardsRight.range(0, t)[1] : "…")]], note: "A drop of water at the end of the track." }),
      track: () => ({ title: "Linear track", note: "During the run (training) phase an air puff is delivered at one place on the track, in one running direction; the place changes from day to day. Its location isn't in this dataset, so puffs are shown at the rat." }),
      pot: ({ frame: { t } }) => ({ title: "Sleep box", rows: [["state", stateAt(S, t) || "—"]], note: "The rat sleeps here before and after the track sessions. Hippocampal ripples during sleep chirp from its head (when Ripples is on)." }),
    },
  };
  useEffect(() => { S.ripplePeaks.load(); }, [S]);
  return <LinearTrack driver={driver} scale={1.8} />;
}

/**
 * Where to draw the rat. In a sleep phase: in the box (lying down in non-REM / REM sleep). On the
 * track: its position isn't recorded, so it moves end to end over each lap; which end each lap
 * finishes at comes from the reward collected right after it, else from the alternation of laps.
 */
function whereabouts(S: SleepSession): (t: number) => Whereabouts {
  let ends: Int8Array | null = null;
  const lapEnds = () => {
    const L = S.laps, n = L.length, e = new Int8Array(n);
    const side = (t0: number, t1: number) => {
      const l = S.rewardsLeft.range(t0, t1), r = S.rewardsRight.range(t0, t1);
      const tl = l[1] > l[0] ? S.rewardsLeft.times[l[0]] : Infinity, tr = r[1] > r[0] ? S.rewardsRight.times[r[0]] : Infinity;
      return tl === Infinity && tr === Infinity ? 0 : tl < tr ? -1 : 1;
    };
    for (let i = 0; i < n; i++) e[i] = side(L.stop[i] - 1, i + 1 < n ? L.start[i + 1] : L.stop[i] + 10);
    const k = e.findIndex((x) => x !== 0);
    if (k < 0) { for (let i = 0; i < n; i++) e[i] = i % 2 ? 1 : -1; return e; }
    for (let i = k - 1; i >= 0; i--) e[i] = -e[i + 1];
    for (let i = k + 1; i < n; i++) if (!e[i]) e[i] = -e[i - 1];
    return e;
  };
  return (t) => {
    const ph = phaseAt(S, t);
    if (!ph) return { place: "away" };
    if (!SleepSession.onTrack(ph)) return { place: "pot", asleep: /rem/i.test(stateAt(S, t)) };
    const L = S.laps;
    if (!L.ready || !L.length || !S.rewardsLeft.ready || !S.rewardsRight.ready) return { place: "track", x: 0, facing: 1, inferred: true };
    ends ??= lapEnds();
    const i = L.last(t);
    if (i < 0) return { place: "track", x: -ends[0], facing: ends[0] as 1 | -1, inferred: true };
    const to = ends[i] as 1 | -1;
    if (t < L.stop[i]) { const f = (t - L.start[i]) / Math.max(0.1, L.stop[i] - L.start[i]); return { place: "track", x: -to + 2 * to * f, facing: to, inferred: true }; }
    const next = i + 1 < L.length ? (ends[i + 1] as 1 | -1) : (-to as 1 | -1);
    return { place: "track", x: to, facing: next, inferred: true };
  };
}

// ------------------------------------------------------------------ LFP on the timeline
type LfpV = { group: string; band: string; gain: number };
const BANDS: Record<string, { label: string; lo: number; hi: number } | null> = {
  raw: null, ripple: { label: "ripple band (100–250 Hz)", lo: 100, hi: 250 }, theta: { label: "theta (6–12 Hz)", lo: 6, hi: 12 }, slow: { label: "below 30 Hz", lo: 0, hi: 30 },
};
/** One shank's channels; the strongest-ripple shank is chosen once LFP is first switched on (reads ~3 MB). */
function useLfp(S: SleepSession, on: boolean) {
  const M = S.lfp, groups = () => [...new Set(M.labels.map((l) => l.split(" · ")[0]))];
  const settings = useMemo(() => new Settings<LfpV>("g17-lfp", "LFP", [
    { key: "group", label: "Shank", type: "select", default: "", persist: false, options: () => groups().map((g) => ({ value: g, label: shankLabel(g) })),
      hint: "Which shank's 8 channels to show, in shank order. Each is labelled with the structure of the units recorded on it (the authors' histology, per session) and, once measured, its ripple-band (100–250 Hz) power at the recorded ripples relative to its average: hippocampal shanks are several times higher, the others about 1×." },
    { key: "band", label: "Show", type: "select", default: "raw", options: Object.entries(BANDS).map(([value, b]) => ({ value, label: b?.label ?? "the LFP as recorded" })) },
    { key: "gain", label: "Trace height", type: "range", min: 0.5, max: 4, step: 0.25, default: 1, format: (v) => `${v}×` },
  ]), [S]);
  const v = useSettings(settings);
  useEffect(() => {
    if (!on) return;
    let live = true;
    (async () => {
      await M.load(); if (!M.ready || !live) return;
      if (!settings.v.group) {
        const [m] = await Promise.all([rippleRanking(S), loadStructures(S)]);
        if (live) settings.set("group", m[0]?.group ?? groups()[0] ?? "");
        return;
      }
      const g = settings.v.group;
      M.setChannels(M.labels.map((l, i) => (l.split(" · ")[0] === g ? i : -1)).filter((i) => i >= 0));
    })();
    return () => { live = false; };
  }, [on, v.group]);
  return useMemo(() => ({ settings }), [settings]);
}

// ------------------------------------------------------------------ timeline
function makeLanes(S: SleepSession, units: UnitView, lfp: { settings: Settings<LfpV> }, on: { ripples: boolean; lfp: boolean; spikes: boolean }): Lane[] {
  const P = S.epochs, ST = S.states;
  const lanes: Lane[] = [
    { ...intervalsLane("phases", "Phase", P, { height: 12, overviewHeight: 12, order: 0, color: (i) => (SleepSession.onTrack(P.cols.name[i]) ? C.track : C.sleep), name: (i) => P.cols.name[i],
        description: "The day's phases: sessions on the track (pre-run, run with the air puff, post-run) and sleep in the box between them. The file stores these times in milliseconds; they are converted here." }),
      tooltip: (t) => { const i = P.at(t); return i < 0 ? null : { title: PHASE[P.cols.name[i]] ?? P.cols.name[i], rows: [["from", `${fmtTime(P.start[i])} to ${fmtTime(P.stop[i])}`], ["length", fmtTime(P.stop[i] - P.start[i])]] }; } },
    intervalsLane("states", "Brain state", ST, { height: 12, overviewHeight: 12, order: 10, color: (i) => stateColor(ST.cols.label[i]), name: (i) => ST.cols.label[i],
      description: "Brain states scored from the recordings: awake (blue), non-REM sleep (indigo), REM sleep (violet)." }),
    intervalsLane("laps", "Laps", S.laps, { height: 12, overviewHeight: 0, order: 20, color: () => "#4f6a8a", description: "Runs from one end of the track to the other (the trials table)." }),
    eventsLane("rewL", "Reward left", S.rewardsLeft, { color: C.left, height: 12, overviewHeight: 0, order: 30, description: "Water rewards at the left end." }),
    eventsLane("rewR", "Reward right", S.rewardsRight, { color: C.right, height: 12, overviewHeight: 0, order: 31, description: "Water rewards at the right end." }),
    eventsLane("puffs", "Air puffs", S.puffs, { color: C.puff, height: 12, overviewHeight: 10, order: 32, description: "Air puffs to the rat during the run phase (the aversive experience the paper studies)." }),
  ];
  if (on.ripples) lanes.push({ ...eventsLane("ripples", "Ripples", S.ripplePeaks, { color: C.ripple, height: 14, overviewHeight: 10, order: 40,
      description: "Hippocampal ripples, each at its peak; the overview shows their rate (highest in non-REM sleep)." }),
    tooltip: (t, v) => {
      const R = S.ripples, i = nearest(S.ripplePeaks.times, t, Math.max(3 * secondsPerPixel(v), 0.02)); if (i < 0 || !R.ready) return null;
      const j = R.last(S.ripplePeaks.times[i]);
      return { title: "Ripple", rows: [["peak", fmtTime(S.ripplePeaks.times[i], 3)], ...(j >= 0 ? [["length", `${((R.stop[j] - R.start[j]) * 1000).toFixed(0)} ms`] as [string, string]] : [])] };
    } });
  if (on.lfp) lanes.push(channelsLane("lfp", "LFP", S.lfp, { height: 150, order: 45, unit: "µV", maxSpan: 20, settings: lfp.settings,
    color: () => "#9fd0a8", gain: () => lfp.settings.v.gain,
    transform: () => { const b = BANDS[lfp.settings.v.band]; return b ? { key: lfp.settings.v.band, f: (x, fs) => bandpass(x, fs, b.lo, b.hi) } : null; },
    description: "The local field potential of one shank's 8 channels (1,250 Hz), streamed around the view when zoomed in to 20 s or less. ⚙ picks the shank (each labelled with its measured ripple power; the strongest, a hippocampal shank, to begin with) and a band: the ripple band shows each ripple as a burst of fast oscillation." }));
  if (on.spikes) { const ls = makeEphysLanes(S.ephys, units); ls.forEach((l) => (l.order = 50)); lanes.push(...ls); }
  return lanes;
}

// ------------------------------------------------------------------ header and About
function Header({ S }: { S: SleepSession }) {
  const M = S.meta;
  const [links, setLinks] = useState<{ dandiset: string; neurosift: string } | null>(null);
  const [sessions, setSessions] = useState<{ id: string; label: string; detail?: string }[]>([]);
  const [encore, setEncore] = useState<{ label: string; href: string } | null>(null);
  useEffect(() => { assetLinks(DANDISET, S.mainAsset.asset_id).then(setLinks); listSessions().then(setSessions); encoreDataset("dandi", DANDISET).then((r) => setEncore(encoreLink(r)), () => {}); }, [S]);
  useEffect(() => { document.title = `${sessionId} · amygdala and sleep`; }, []);
  const about = useMemo(() => buildAbout(S), [S]);
  return (
    <div className="fg-card fg-row" style={{ flexWrap: "wrap", gap: 12 }}>
      <b>{sessionId}</b>
      <span className="fg-dim">{[M.lab, M.institution, M.start.slice(0, 10), `${(M.duration / 3600).toFixed(1)} h`, `${M.species || "rat"} ${M.subject}`].filter(Boolean).join(" · ")}</span>
      <span style={{ flex: 1 }} />
      <select value={sessionId} onChange={(e) => { location.search = `?session=${e.target.value}`; }} title="Choose another session">
        {(sessions.length ? sessions : [{ id: sessionId, label: sessionId }]).map((s) => <option key={s.id} value={s.id}>{s.label} {s.detail ?? ""}</option>)}
      </select>
      <AboutButton about={about} />
      {links && <a href={links.dandiset} target="_blank" rel="noopener">DANDI</a>}
      {links && <a href={links.neurosift} target="_blank" rel="noopener">Neurosift</a>}
      {encore && <a href={encore.href} target="_blank" rel="noopener" title="Encore Science's tests of the paper's claims on this dataset">{encore.label}</a>}
      <span style={{ fontSize: 11 }}><UploadKeyLink onSaved={() => S.ephys.retryDerived()} /></span>
    </div>
  );
}

/** Ours (the experiment, what you see and hear, notes about the data), then a link to Encore Science, then the metadata. */
async function buildAbout(S: SleepSession): Promise<About> {
  await S.epochs.load();
  const [encore, meta] = await Promise.all([encoreDataset("dandi", S.dandiset).catch(() => null), nwbAboutSections(S)]);
  return { title: "About this experiment", subtitle: `Hippocampus–amygdala reactivation in sleep · ${sessionId}`, sections: [...aboutExperiment(S), ...encoreAboutSections(encore), notes(), ...meta] };
}
function aboutExperiment(S: SleepSession): AboutSection[] {
  const P = S.epochs, order = P.ready ? Array.from(P.cols.name).map((n) => PHASE[n] ?? n) : [];
  return [
    { heading: "The experiment", text: [
      "How does the brain consolidate an emotional memory of a place? Girardeau, Inema and Buzsáki recorded from the hippocampus, which maps places, and the basolateral amygdala (BLA), which assigns them emotional value, in rats learning where on a track something unpleasant happens.",
      "Each day a rat runs back and forth on a linear track for water at both ends. In the training run, an air puff hits it at one place on the track when it runs in one direction; the place changes from day to day, and the rat learns to slow down before it. The rat sleeps in a box before and after training, and runs the track again without puffs afterwards.",
      `${order.length ? `Today's phases, in order: ${order.join("; ")}. ` : ""}Silicon probes record units in both amygdalae (BLA, central nuclei, piriform cortex) and in dorsal CA1 of the hippocampus, along with the local field potential from which sleep states and hippocampal ripples are scored.`,
      "The paper reports that in the sleep after training, hippocampus and BLA neurons reactivate their joint waking activity, mostly during hippocampal ripples, and more for the aversive (air-puff) direction: a possible mechanism for linking a place to danger.",
    ] },
    { heading: "What you see and hear", rows: [
      ["track", "the rat runs end to end lap by lap (drawn faintly: its position isn't in the data, see below); the wells glow and click on rewards; a white burst and a hiss mark each air puff"],
      ["sleep box", "between track sessions the rat rests in the box, lying down in non-REM and REM sleep"],
      ["ripples", "each hippocampal ripple chirps from the rat's head (Ripples, on by default); in sleep they come about once a second"],
      ["timeline", "the day's phases, brain states, laps, rewards (left, right), air puffs, ripples, and with Spikes on the raster of every unit coloured by structure"],
      ["LFP", "switch on LFP and zoom in to a ripple tick: in the ripple band, the hippocampal shank shows each ripple as a burst of fast oscillation"],
      ["probe view", "key 4: the hippocampal shanks side by side, their LFP flying in (ripple band, 0.25×): watch each ripple arrive. Shanks are labelled with their measured ripple power"],
      ["aligned spikes", "in the Units panel, a unit's spikes around ripples, rewards, air puffs or lap starts (raster and rate)"],
      ["structures", Object.entries(REGIONS).map(([k, v]) => `${k} ${v}`).join(" · ")],
      ["keys", "← → jump between phases · 1–4 camera views · Space plays · A this panel · sound is off until you turn it on"],
    ] },
  ];
}
function notes(): AboutSection {
  return dataNotes([
    ["corrected", "The epochs table stores its times in milliseconds, not seconds; they are divided by 1,000 here (they then match the states, laps and events)."],
    ["notShown", "The files hold video frames of the track, but their timestamps do not line up with the session's phases, so the video isn't shown."],
    ["inferred", "There is no position tracking: the rat's place on the track is drawn from the laps and rewards, not measured. The air puff's location isn't recorded either."],
    ["read", "A unit's shank is its electrode group (an object reference in the units table); the shank_id column is the unit's number within its shank, not the shank. Each shank is labelled with the structure of the units on it (the authors' histology labels), which changes between days as the probes were lowered."],
    ["assumed", "The probe view places each shank's 8 sites by the Buzsaki32/64 design (staggered, 20 µm apart, ordered by shank_electrode_number); the file has no site positions."],
    ["inferred", `Electrodes have no coordinates and every location is "unknown", so there is no brain view. Which shank is in the hippocampus is found from the data: the LFP shank where ripple-band power rises most at the recorded ripples${measured.length ? ` (here: ${measured.filter((m) => m.ratio >= 2).map((m) => m.group).join(", ") || "none above 2×"})` : ""}.`],
    ["notShown", "Raw voltage (20 kHz) is in some files, but at about 100 MB per 20 s it is too heavy to stream here. The LFP (1,250 Hz) is shown a shank at a time."],
  ]);
}
