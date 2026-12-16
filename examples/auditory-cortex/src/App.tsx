// DANDI:000986 in 3D: a head-fixed mouse running on a wheel while it hears tones from a speaker, its
// pupil following arousal, and its auditory-cortex units on the timeline. The tones sound from the
// speaker, transposed three octaves down (2–32 kHz becomes 250 Hz–4 kHz) so every one is audible.
import { useEffect, useMemo, useState } from "react";
import { useClock, useTime, useResource, fmtTime } from "@figlets/lib1/core";
import { Panel, SplitPane, StageWithOverlays, LoadingList, ShowMore, SettingsButton, InfoButton, useDomTips, createElements, useElement, setElement } from "@figlets/lib1/layout";
import { Timeline, Transport, intervalsLane, chunkedSeriesLane, nearest, secondsPerPixel, type Lane } from "@figlets/lib1/timeline";
import { Scene3D, ViewButtons, view, type Stage } from "@figlets/lib1/scene3d";
import { AudioBus, SoundButton } from "@figlets/lib1/audio";
import { HeadFixedRig, type RigDriver } from "@figlets/lib1/apparatus";
import { UnitView, UnitsTable, UnitDetails, makeEphysLanes, useUnitView, TrialPsth, TrialAnalysisPanel, type AlignEvents } from "@figlets/lib1/ephys";
import { readStudyLink, StudyLinkBanner, useStudyLink } from "@figlets/lib1/study";
import { assetLinks } from "@figlets/lib1/nwb";
import { UploadKeyLink } from "@figlets/lib1/derived-cache";
import { ToneSession, DANDISET, DEFAULT_SESSION, listSessions } from "./data";
import { toneDesign, toneColor, kHz } from "./analysis";

const TRANSPOSE = 8;                       // tones are played 3 octaves lower
const WHEEL_R = 3.1;                       // the rig's wheel radius (cm): running speed → angular speed
const sessionId = new URL(location.href).searchParams.get("session") ?? DEFAULT_SESSION;
// a link from the study view (study.html) asks for the trial analysis: offered in a banner (@figlets/lib1/study)
const link = readStudyLink(), linkTab = link.tab, linkTest = link.test ?? undefined;

const VIEWS = [
  view([26, 12, 26], [0, -2, -2], "Mouse, wheel and speaker"),
  view([6, 1.5, -6.5], [0, -0.3, -0.8], "Face and eye"),
];
// one audio bus for the page; the rig plays its speaker on "task" and the wheel on "wheel"
const bus = new AudioBus();
bus.channel("task", "Tones (3 octaves down)");
bus.channel("wheel", "Running wheel");
// optional parts, off until the person switches them on (spikes: ~40 MB read the first time)
const elements = createElements({ running: true, pupil: true, spikes: false, analysis: false });

export function App() {
  useDomTips();
  const S = useMemo(() => new ToneSession(sessionId), []);
  const clock = useClock();
  (window as any).fg = { S, clock, bus };
  const [open, setOpen] = useState<"opening" | "ready" | string>("opening");
  useEffect(() => {
    S.open().then(async () => {
      clock.setRange(0, S.meta.duration);
      await S.tones.load();
      clock.seek(S.tones.length ? S.tones.start[0] - 2 : 0);
      setOpen("ready");
    }, (e) => setOpen(String(e?.message ?? e)));
  }, [S]);
  if (open !== "ready") return <div style={{ padding: 20 }}>{open === "opening" ? "Opening the session…" : `Could not open this session: ${open}`}</div>;
  return <Main S={S} />;
}

function Main({ S }: { S: ToneSession }) {
  const [stage, setStage] = useState<Stage | null>(null);
  const spikesOn = useElement(elements, "spikes"), runningOn = useElement(elements, "running"), pupilOn = useElement(elements, "pupil"), analysisOn = useElement(elements, "analysis");
  useEffect(() => { if (spikesOn) S.ephys.units.load(); }, [spikesOn]);
  const view_ = useMemo(() => new UnitView(S.ephys.units, () => "#9aa7b8", () => S.h5, S.ephys.schema), [S]);
  useUnitView(view_);
  // the trial analysis: needs each tone's pupil and running state first (a small cached set), then the PSTHs
  const states = useResource(S.states, false);
  useEffect(() => { if (analysisOn) { setElement(elements, "spikes", true); S.states.load(); } }, [analysisOn]);
  const design = useMemo(() => (states.ready ? toneDesign(S, S.states) : null), [S, states.ready]);
  const psth = useMemo(() => new TrialPsth(S.ephys, async () => { await S.states.load(); if (!S.states.ready) throw new Error("it needs each tone's pupil and running state first"); return toneDesign(S, S.states); }), [S]);
  (window as any).fg.psth = psth;
  useEffect(() => { if (analysisOn && states.ready) { if (psth.state.status === "error") psth.reload(); else psth.load(); } }, [analysisOn, states.ready, psth]);
  const fromStudy = useStudyLink(link, { ephys: S.ephys, view: view_, psth, analysisOn });
  const spikes = useResource(S.ephys.spikes, false);
  const lanes = useMemo(() => makeLanes(S, view_, { spikes: spikesOn && spikes.ready, running: runningOn, pupil: pupilOn }), [S, view_, spikesOn, spikes.ready, runningOn, pupilOn]);
  const alignTo: AlignEvents[] = useMemo(() => [
    { id: "tone", label: "Tone onset (all)", times: () => (S.tones.ready ? S.tones.start : null), load: () => S.tones.load() },
    ...[2000, 4000, 8000, 16000, 32000].map((f) => ({ id: `tone${f}`, label: `Tone onset, ${kHz(f)}`, load: () => S.tones.load(),
      times: () => (S.tones.ready ? Float64Array.from(Array.from(S.tones.start).filter((_, i) => S.tones.cols.freq[i] === f)) : null) })),
  ], [S]);
  const loading = [S.tones, S.silence, ...(runningOn ? [S.running] : []), ...(pupilOn ? [S.pupil] : []), ...(spikesOn ? [S.ephys.units, S.ephys.spikes] : []), ...(analysisOn ? [S.states, ...(states.ready ? [psth] : [])] : [])];

  return (
    <div style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column", padding: 8, gap: 8 }}>
      <Header S={S} />
      {fromStudy.banner && <StudyLinkBanner link={link} design={design} onOpen={() => { fromStudy.close(); setElement(elements, "analysis", true); }} onDismiss={fromStudy.dismiss} />}
      <div style={{ flex: 1, minHeight: 0 }}>
        <SplitPane direction="row" sizes={[0.62, 0.38]} storageKey="ac-main">
          <SplitPane direction="column" sizes={[0.64, 0.36]} storageKey="ac-left">
            <StageWithOverlays
              stage={<Scene3D audio={bus} views={VIEWS} onStage={setStage}><Rig S={S} running={runningOn} pupil={pupilOn} /></Scene3D>}
              topLeft={<div className="fg-card"><NowLine S={S} /><div style={{ marginTop: 6 }}><ViewButtons stage={stage} views={VIEWS} /></div></div>}
              topRight={<>
                <ShowMore elements={elements} items={[
                  { id: "running", label: "Running", size: "≈ 1 MB / 2 min", resources: [S.running], description: "Running speed: turns the wheel in the scene and plays its rolling sound, plus a timeline lane." },
                  { id: "pupil", label: "Pupil diameter", size: "≈ 1 MB / 2 min", resources: [S.pupil], description: "Pupil diameter (arousal): scales the pupil on the model's eye, plus a timeline lane." },
                  { id: "spikes", label: "Spikes", size: "≈ 40 MB", resources: [S.ephys.spikes], description: "Spike times of every sorted unit: a raster lane on the timeline and the Units panel. Sorted by time in your browser from the NWB file the first time, unless someone has shared them to the cache." },
                  { id: "analysis", label: "Trial analysis (PSTHs)", size: "cached, or ≈ 120 MB once", resources: [S.states],
                    description: "Every unit's response to the tones, split by frequency and by the mouse's state just before each tone (pupil-linked arousal in thirds, running or still): population PSTHs, a heatmap of every unit, per-unit tests (tone-evoked, frequency tuning overall and at each arousal level, arousal and running effects) and trial-by-trial rasters. Each tone's state needs the pupil and running recordings read once (≈ 120 MB for a 2-hour session); like the PSTHs, it comes from the shared cache when someone has computed it." },
                ]} />
                <LoadingList resources={loading} />
              </>}
            />
            <Panel title="Session" flush>
              <Transport><SoundButton bus={bus} channels={["task", "wheel"]} /></Transport>
              <Timeline lanes={lanes} span={20} />
            </Panel>
          </SplitPane>
          {spikesOn ? (
            <SplitPane key={analysisOn ? "a" : "u"} direction="column" sizes={analysisOn ? [0.5, 0.2, 0.3] : [0.45, 0.55]} storageKey={analysisOn ? "ac-right-analysis" : "ac-right"}>
              {analysisOn && <Panel title="Trial analysis" flush>{design
                ? <TrialAnalysisPanel psth={psth} view={view_} design={design} initialTab={linkTab} initialContrast={linkTest} />
                : <StatesStatus S={S} />}</Panel>}
              <Panel title="Units" flush actions={<SettingsButton settings={view_.settings} />}><UnitsTable view={view_} ephys={S.ephys} /></Panel>
              <Panel title="Focused unit" flush><UnitDetails view={view_} ephys={S.ephys} alignTo={alignTo} design={design ?? undefined} /></Panel>
            </SplitPane>
          ) : (
            <Panel title="Units">
              <div className="fg-dim" style={{ padding: 12, lineHeight: 1.5 }}>
                Switch on <b>Spikes</b> (top right of the scene) to list the units of auditory cortex, see their tuning to each tone frequency and add their raster to the timeline.
                It reads about 40 MB from the NWB file the first time.
              </div>
            </Panel>
          )}
        </SplitPane>
      </div>
    </div>
  );
}

/** Before the analysis: each tone's pupil and running state (loading, or "compute it here"). */
function StatesStatus({ S }: { S: ToneSession }) {
  const st = useResource(S.states, false);
  return (
    <div className="fg-dim" style={{ padding: 12, lineHeight: 1.55, fontSize: 12.5 }}>
      The analysis splits the tones by the mouse's state just before each one, so it needs the pupil and running state at every tone first.{" "}
      {st.status === "loading" ? <>{S.states.detail ?? "loading"}… {Math.round((st.progress ?? 0) * 100)}%</>
        : st.status === "absent" ? <><div style={{ margin: "6px 0" }}>{S.states.absentNote}.</div><button onClick={() => S.states.computeHere()}>Compute in my browser ({S.states.cost})</button></>
        : st.status === "error" ? <>Couldn't get them: {st.error}</> : "…"}
    </div>
  );
}

/** The rig without its screen, spout and cameras (no task here, and no video in this dataset). */
function Rig({ S, running, pupil }: { S: ToneSession; running: boolean; pupil: boolean }) {
  const M = S.meta, T = S.tones;
  const driver: RigDriver = {
    resources: [S.tones, S.running, S.pupil],
    prepare: (f) => {
      if (running) S.running.want(f.t - 2, f.t + 3 + (f.playing ? 30 * f.rate : 0));
      if (pupil) S.pupil.want(f.t - 2, f.t + 3 + (f.playing ? 30 * f.rate : 0));
    },
    busy: (t) => running && (S.running.state.status === "loading" || (S.running.ready && !S.running.has(t) && t >= S.running.t0 && t <= S.running.t1)),
    wheelVelocity: (t) => (running ? S.running.value(t) / WHEEL_R : 0),
    pupil: (t) => (pupil ? S.pupil.value(t) : NaN),
    events: (t0, t1, fx) => {
      if (!T.ready) return;
      for (let i = Math.max(0, T.last(t0)); i <= T.last(t1); i++) if (t0 < T.start[i] && T.start[i] <= t1) fx.cue(T.cols.freq[i] / TRANSPOSE, T.cols.dur[i]);
    },
    tips: {
      mouse: () => ({ title: `Mouse sub-${M.subject}`, rows: [["sex", M.sex || "?"], ["lab", M.lab]], note: "Head-fixed on a wheel it can run on, hearing tones passively (no task)." }),
      wheel: ({ frame: { t } }) => { const v = S.running.value(t); return { title: "Running wheel", rows: [["speed", v === v ? `${v.toFixed(1)} cm/s` : running ? "loading…" : "switch on Running"]], note: "Running speed from a rotary encoder on the wheel (pre-processed and smoothed by the authors)." }; },
      eye: ({ frame: { t } }) => { const p = S.pupil.value(t); return { title: "Pupil", rows: [["diameter", p === p ? `${(p * 100).toFixed(0)}% of its maximum` : pupil ? "loading…" : "switch on Pupil diameter"]], note: "Pupil diameter, normalized to its maximum over the session; the disc on the model scales with it." }; },
      speaker: ({ frame: { t } }) => {
        if (!T.ready) return { title: "Speaker" };
        const i = T.last(t);
        return { title: "Speaker", rows: i >= 0 ? [["last tone", `${kHz(T.cols.freq[i])} · ${T.cols.level[i]} dB · ${(T.cols.dur[i] * 1000).toFixed(0)} ms, ${(t - T.start[i]).toFixed(1)} s ago`]] : [],
          note: "Pure tones (2–32 kHz). You hear them three octaves lower, so 32 kHz is audible." };
      },
    },
  };
  return <HeadFixedRig driver={driver} hide={["screen", "spout", "leftCam", "rightCam"]} />;
}

/** What is happening now: a silent block, or the last tone. */
function NowLine({ S }: { S: ToneSession }) {
  const t = useTime(8), T = S.tones;
  let line: React.ReactNode = "";
  if (S.silence.ready && S.silence.at(t) >= 0) line = <><b>Silence</b> <span className="fg-dim">spontaneous block</span></>;
  else if (T.ready) {
    const i = T.last(t);
    line = i < 0 ? <span className="fg-dim">Tones start at {fmtTime(T.start[0], 1)}</span>
      : <><b>Tone {i + 1}/{T.length}</b> <b style={{ color: toneColor(T.cols.freq[i]) }}>{kHz(T.cols.freq[i])}</b> <span className="fg-dim">· {T.cols.level[i]} dB</span></>;
  }
  return <div style={{ fontSize: 12.5 }}>{line}</div>;
}

function Header({ S }: { S: ToneSession }) {
  const M = S.meta;
  const [links, setLinks] = useState<{ dandiset: string; neurosift: string } | null>(null);
  const [sessions, setSessions] = useState<{ id: string; label: string; detail?: string }[]>([]);
  useEffect(() => { assetLinks(DANDISET, S.mainAsset.asset_id).then(setLinks); listSessions().then(setSessions); }, [S]);
  useEffect(() => { document.title = `sub-${M.subject} · auditory cortex`; }, [M]);
  return (
    <div className="fg-card fg-row" style={{ flexWrap: "wrap", gap: 12 }}>
      <b>sub-{M.subject}</b>
      <span className="fg-dim">{[M.lab, M.institution, M.start.slice(0, 10), `${Math.round(M.duration / 60)} min`].filter(Boolean).join(" · ")}</span>
      <span style={{ flex: 1 }} />
      <select value={sessionId} onChange={(e) => { location.search = `?session=${e.target.value}`; }} title="Choose another session">
        {(sessions.length ? sessions : [{ id: sessionId, label: sessionId }]).map((s) => <option key={s.id} value={s.id}>{s.label} {s.detail ?? ""}</option>)}
      </select>
      <a href="./study.html" title="Every summarised session at once: how many units are tone-evoked, tuned, and modulated by arousal and running, and how that varies between sessions">Study view</a>
      <InfoButton title="About this experiment" info={() => ({
        title: "About this experiment",
        note: `A mouse is head-fixed above a wheel it can run on. While neurons in its auditory cortex are recorded with a Neuropixels 1.0 probe, it hears brief pure tones (25 ms; 2, 4, 8, 16 or 32 kHz; 60 dB) from a speaker, passively: no task, no reward${S.tones.ready ? ` (${S.tones.length.toLocaleString()} tones in this session)` : ""}. Blocks of tones alternate with blocks of silence (about 5 minutes each). Arousal is tracked through pupil diameter, locomotion through running speed.`,
        rows: [
          ["speaker", "each tone plays from it, three octaves down; sound is off until you turn it on"],
          ["wheel / eye", "turn with running speed; the pupil scales with pupil diameter"],
          ["units", "spike times only (no probe geometry in the files), so no brain or probe view"],
          ["trial analysis", "every unit's response to the tones (−0.2 to +0.4 s, 5 ms bins), split by frequency, by arousal (pupil in the half second before the tone, in thirds) and by running (≥ 2 cm/s) or being still (≤ 0.5 cm/s); per-unit tests: tone-evoked, frequency tuning (overall and at each arousal level, the paper's question), and arousal and running effects on the response and on spontaneous firing"],
          ["study view", "the header's Study view link: every summarised session at once, and how much the results vary between sessions"],
        ],
      })} />
      {links && <a href={links.dandiset} target="_blank" rel="noopener">DANDI</a>}
      {links && <a href={links.neurosift} target="_blank" rel="noopener">Neurosift</a>}
      <span style={{ fontSize: 11 }}><UploadKeyLink onSaved={() => S.ephys.retryDerived()} /></span>
    </div>
  );
}

/** Silent blocks, tones coloured by frequency, running, pupil, and the raster once spikes are on. */
function makeLanes(S: ToneSession, view: UnitView, on: { spikes: boolean; running: boolean; pupil: boolean }): Lane[] {
  const T = S.tones;
  const lanes: Lane[] = [
    intervalsLane("silence", "Silent blocks", S.silence, { height: 10, overviewHeight: 10, color: () => "#5a4b96", name: () => "spontaneous", order: 0,
      description: "Blocks without tones (spontaneous activity), between the blocks of tone presentations." }),
    { ...intervalsLane("tones", "Tones", T, { height: 16, overviewHeight: 12, color: (i) => toneColor(T.cols.freq[i]), order: 10,
        description: "Each tone presentation, coloured by frequency (blue 2 kHz → red 32 kHz)." }),
      tooltip: (t, v) => {
        const i = nearest(T.start, t, Math.max(4 * secondsPerPixel(v), 0.05)); if (i < 0) return null;
        return { title: `Tone ${i + 1} of ${T.length}`, color: toneColor(T.cols.freq[i]), rows: [["frequency", kHz(T.cols.freq[i])], ["level", `${T.cols.level[i]} dB`], ["duration", `${(T.cols.dur[i] * 1000).toFixed(0)} ms`], ["at", fmtTime(T.start[i], 2)]] };
      } },
  ];
  if (on.running) lanes.push(chunkedSeriesLane("running", "Running", S.running, { color: "#9cc2ff", height: 40, overviewHeight: 14, minSpan: 5, keepResident: true, order: 20,
    description: "Running speed on the wheel (cm/s). Turns the wheel in the scene. Streams around the playhead." }));
  if (on.pupil) lanes.push(chunkedSeriesLane("pupil", "Pupil", S.pupil, { color: "#7fd8ff", height: 30, overviewHeight: 12, minSpan: 0.2, keepResident: true, order: 30,
    description: "Pupil diameter, normalized to its maximum. Scales the pupil on the model's eye." }));
  for (const r of [T, S.silence]) r.load();
  if (on.spikes) { const ls = makeEphysLanes(S.ephys, view); ls.forEach((l) => (l.order = 15)); lanes.push(...ls); }
  return lanes;
}
