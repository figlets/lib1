// A 2D dashboard built only from figlets widgets plus a little custom code: the session's trials,
// licks and spikes on a synchronized timeline; the units table and the focused unit's details; and a
// population view (every shown unit's spikes around an event, as a heatmap). No 3D.
import { useEffect, useMemo, useState } from "react";
import { useClock, useResource, fmtTime } from "@figlets/lib1/core";
import { Panel, SplitPane, Tabs, LoadingList, SettingsButton, useDomTips, InfoButton } from "@figlets/lib1/layout";
import { Timeline, Transport, intervalsLane, eventsLane, nearest, secondsPerPixel, type Lane } from "@figlets/lib1/timeline";
import { Heatmap, psth, PLOT } from "@figlets/lib1/plots";
import { UnitView, UnitsTable, UnitDetails, makeEphysLanes, spikeTrain, useUnitView, type AlignEvents } from "@figlets/lib1/ephys";
import { assetLinks } from "@figlets/lib1/nwb";
import { UploadKeyLink } from "@figlets/lib1/derived-cache";
import { Session, DANDISET, DEFAULT_SESSION, listSessions } from "./data";

const C = { touch: "#ff9a5e", light: "#5ec2ff", left: "#c6a8ff", right: "#57e389", stim: "#ffd36b" };
const sessionId = new URL(location.href).searchParams.get("session") ?? DEFAULT_SESSION;

export function App() {
  useDomTips();
  const S = useMemo(() => new Session(sessionId), []);
  const clock = useClock();
  (window as any).fg = { S, clock };   // for debugging from the console
  const [open, setOpen] = useState<"opening" | "ready" | string>("opening");
  useEffect(() => {
    S.open().then(async () => {
      clock.setRange(0, S.meta.duration);
      await S.trials.load();
      clock.seek(S.trials.length ? S.trials.start[0] : 0);
      setOpen("ready");
      S.ephys.units.load();          // spikes are small here: sort them in the browser right away
    }, (e) => setOpen(String(e?.message ?? e)));
  }, [S]);
  if (open !== "ready") return <div style={{ padding: 20 }}>{open === "opening" ? "Opening the session…" : `Could not open this session: ${open}`}</div>;
  return <Dashboard S={S} />;
}

function Dashboard({ S }: { S: Session }) {
  const view = useMemo(() => new UnitView(S.ephys.units, () => "#9aa7b8", () => S.h5, S.ephys.schema), [S]);
  useUnitView(view);
  const spikes = useResource(S.ephys.spikes, false);
  const lanes = useMemo(() => makeLanes(S, view), [S, view, spikes.ready]);
  const alignTo: AlignEvents[] = useMemo(() => [
    { id: "stim", label: "Stimulus onset", times: () => (S.stimOn.ready ? S.stimOn.times : null), load: () => S.stimOn.load() },
    { id: "touch", label: "Touch onset", times: () => (S.touchOn.ready ? S.touchOn.times : null), load: () => S.touchOn.load() },
    { id: "light", label: "Light onset", times: () => (S.lightOn.ready ? S.lightOn.times : null), load: () => S.lightOn.load() },
    { id: "lick", label: "First lick", times: () => (S.firstLicks.ready ? S.firstLicks.times : null), load: () => S.firstLicks.load() },
    { id: "lickL", label: "Licks (left)", times: () => (S.licksLeft.ready ? S.licksLeft.times : null), load: () => S.licksLeft.load() },
    { id: "lickR", label: "Licks (right)", times: () => (S.licksRight.ready ? S.licksRight.times : null), load: () => S.licksRight.load() },
  ], [S]);
  return (
    <div style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column", padding: 8, gap: 8 }}>
      <Header S={S} />
      {/* what's loading, top right, fading out once everything has arrived */}
      <LoadingList resources={S.resources.filter((r) => r.id !== "spikes-other" && r.id !== "probes")} style={{ position: "absolute", right: 16, top: 64, width: 300, zIndex: 20 }} />
      <div style={{ flex: 1, minHeight: 0 }}>
        <SplitPane direction="row" sizes={[0.42, 0.58]} storageKey="dash-main">
          <SplitPane direction="column" sizes={[0.45, 0.55]} storageKey="dash-left">
            <Panel title="Units" flush actions={<SettingsButton settings={view.settings} />}><UnitsTable view={view} ephys={S.ephys} /></Panel>
            <Panel title="Focused unit" flush><UnitDetails view={view} ephys={S.ephys} alignTo={alignTo} /></Panel>
          </SplitPane>
          <SplitPane direction="column" sizes={[0.55, 0.45]} storageKey="dash-right">
            <Panel title="Session" flush>
              <Transport />
              <Timeline lanes={lanes} span={30} />
            </Panel>
            <Panel title="Population" flush>
              <Tabs tabs={[
                { id: "psth", label: "Aligned rate, all shown units", content: <Population S={S} view={view} alignTo={alignTo} /> },
                { id: "trials", label: "Trials", content: <TrialsSummary S={S} /> },
              ]} />
            </Panel>
          </SplitPane>
        </SplitPane>
      </div>
    </div>
  );
}

function Header({ S }: { S: Session }) {
  const M = S.meta;
  const [links, setLinks] = useState<{ dandiset: string; neurosift: string } | null>(null);
  const [sessions, setSessions] = useState<{ id: string; label: string; detail?: string }[]>([]);
  useEffect(() => { assetLinks(DANDISET, S.mainAsset.asset_id).then(setLinks); listSessions().then(setSessions); }, [S]);
  return (
    <div className="fg-card fg-row" style={{ flexWrap: "wrap", gap: 12 }}>
      <b>sub-{M.subject}</b>
      <span className="fg-dim">{[M.lab, M.institution, M.start.slice(0, 10), fmtTime(M.duration, 0)].filter(Boolean).join(" · ")}</span>
      <span className="fg-dim">{M.experimentDescription}</span>
      <span style={{ flex: 1 }} />
      <select value={sessionId} onChange={(e) => { location.search = `?session=${e.target.value}`; }} title="Choose another session">
        {(sessions.length ? sessions : [{ id: sessionId, label: sessionId }]).map((s) => <option key={s.id} value={s.id}>{s.label} {s.detail ?? ""}</option>)}
      </select>
      <InfoButton title="About the data" info={{ title: "About these data", note: "DANDI:000232, O'Connor lab (Johns Hopkins): mice choose between a touch to the whiskers and a light, licking left or right, while a 64-channel silicon probe records anterior lateral motor cortex (ALM). Many trial columns (trialType, blockType, response…) have no description in the files, so their meaning is shown as stored (e.g. response 0, 1 or 2) rather than interpreted.", rows: [["units", "spike times only (no positions or waveforms)"], ["spikes", "sorted by time in your browser (about 200 k)"]] }} />
      {links && <a href={links.dandiset} target="_blank" rel="noopener">DANDI</a>}
      {links && <a href={links.neurosift} target="_blank" rel="noopener">Neurosift</a>}
      <span style={{ fontSize: 11 }}><UploadKeyLink onSaved={() => S.ephys.retryDerived()} /></span>
    </div>
  );
}

/** Timeline lanes: trials (touch vs light, response as stored), stimulus and lick events, the spike raster. */
function makeLanes(S: Session, view: UnitView): Lane[] {
  const T = S.trials, c = () => T.cols;
  const lanes: Lane[] = [
    { ...intervalsLane("trials", "Trials", T, { height: 16, overviewHeight: 12, order: 0,
        color: (i) => (/som/i.test(c().type[i]) ? C.touch : /vis/i.test(c().type[i]) ? C.light : "#6b7480"),
        name: (i) => `${/som/i.test(c().type[i]) ? "touch" : /vis/i.test(c().type[i]) ? "light" : c().type[i]} · r${c().response[i]}` }),
      description: "Each trial, coloured by its stimulus (orange: touch, blue: light, from trialType). r is the response column as stored (0, 1 or 2; its meaning isn't documented in the file).",
      tooltip: (t) => { const i = T.at(t); if (i < 0) return null; const x = c();
        return { title: `Trial ${i + 1} of ${T.length}`, rows: [["type", x.type[i]], ["block", x.block[i]], ["response", `${x.response[i]} (as stored)`], ["stimulus", x.stimOn[i] === x.stimOn[i] ? fmtTime(x.stimOn[i], 2) : "—"], ["first lick", x.firstLick[i] === x.firstLick[i] ? `+${((x.firstLick[i] - x.stimOn[i]) * 1000).toFixed(0)} ms` : "none"]] }; } },
    intervalsLane("block", "Block", T, { height: 10, overviewHeight: 10, order: 1, color: (i) => ({ Whisker: C.touch, Visual: C.light } as Record<string, string>)[c().block[i]] ?? "#6b7480",
      name: (i) => c().block[i], description: "The block type of each trial (as stored: Whisker, Visual, Change)." }),
    eventsLane("touch", "Touch", S.touchOn, { color: C.touch, height: 10, overviewHeight: 0, order: 2, description: "Whisker stimulus onsets." }),
    eventsLane("light", "Light", S.lightOn, { color: C.light, height: 10, overviewHeight: 0, order: 3, description: "Visual stimulus onsets." }),
    { ...eventsLane("lickL", "Lick left", S.licksLeft, { color: C.left, height: 12, overviewHeight: 11, order: 4, description: "Lick onsets at the left port." }),
      tooltip: (t, v) => { const i = nearest(S.licksLeft.times, t, 3 * secondsPerPixel(v)); return i < 0 ? null : { title: "Lick (left)", rows: [["at", fmtTime(S.licksLeft.times[i], 3)]] }; } },
    eventsLane("lickR", "Lick right", S.licksRight, { color: C.right, height: 12, overviewHeight: 11, order: 5, description: "Lick onsets at the right port." }),
  ];
  for (const r of [S.touchOn, S.lightOn, S.licksLeft, S.licksRight]) r.load();
  if (S.ephys.spikes.ready) { const ls = makeEphysLanes(S.ephys, view); ls.forEach((l) => (l.order = 10)); lanes.push(...ls); }
  return lanes;
}

/** Every shown unit's rate around the chosen events (rows in the table's order, each scaled to its own peak). */
function Population({ S, view, alignTo }: { S: Session; view: UnitView; alignTo: AlignEvents[] }) {
  const V = useUnitView(view);
  const [id, setId] = useState("stim"), [win, setWin] = useState(1);
  const A = alignTo.find((a) => a.id === id)!;
  const [data, setData] = useState<{ m: Float64Array; rows: number; cols: number } | null>(null);
  const order = V.shown.order, key = order.join(",");
  useEffect(() => {
    let live = true; setData(null);
    (async () => {
      await A.load?.(); const E = A.times(); if (!E || !order.length) return;
      const nb = 60, m = new Float64Array(order.length * nb);
      const trains = await Promise.all(order.map((u) => spikeTrain(S.ephys, V.list[u].row)));
      trains.forEach((t, r) => m.set(psth(t, E, win, nb).rate, r * nb));
      if (live) setData({ m, rows: order.length, cols: nb });
    })();
    return () => { live = false; };
  }, [id, win, key]);
  return (
    <div style={{ padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
      <div className="fg-row">Aligned to
        <select value={id} onChange={(e) => setId(e.target.value)}>{alignTo.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select>
        <select value={win} onChange={(e) => setWin(Number(e.target.value))}>{[0.25, 0.5, 1, 2].map((w) => <option key={w} value={w}>±{w * 1000} ms</option>)}</select>
        <span className="fg-dim">{order.length} units · each row scaled to its own peak · centre line = the event</span>
      </div>
      {!V.list.length ? <div className="fg-dim">The units load with the spikes…</div> : !data ? <div className="fg-dim">Reading spike trains…</div> : (
        <div style={{ position: "relative" }}>
          <Heatmap data={data.m} rows={data.rows} cols={data.cols} height={Math.max(120, Math.min(420, data.rows * 12))} />
          <div style={{ position: "absolute", left: "50%", top: 0, bottom: 0, width: 1, background: PLOT.now, opacity: 0.6 }} />
        </div>
      )}
    </div>
  );
}

/** A small summary of the trial table, as stored. */
function TrialsSummary({ S }: { S: Session }) {
  const T = S.trials, x = T.cols, count = (a: ArrayLike<string | number>) => { const m = new Map<string, number>(); for (const v of Array.from(a)) m.set(String(v), (m.get(String(v)) ?? 0) + 1); return [...m.entries()]; };
  const rows: [string, [string, number][]][] = [["trialType", count(x.type)], ["blockType", count(x.block)], ["response", count(x.response)]];
  return (
    <div style={{ padding: 10, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12, fontSize: 12 }}>
      {rows.map(([k, v]) => <div key={k}><div className="fg-dim" style={{ marginBottom: 4 }}>{k} (as stored)</div>{v.map(([a, n]) => <div key={a} className="fg-row" style={{ justifyContent: "space-between" }}><span>{a}</span><span>{n}</span></div>)}</div>)}
      <div className="fg-dim">{T.length} trials. These columns have no description in the file, so their codes are shown as they are.</div>
    </div>
  );
}
