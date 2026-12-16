// The study view: every summarised session of a study at once, from the study index in the shared
// cache (built by the batch job). For each per-unit test: how many regions have more units passing it
// than chance; per region the units in the brain (with an atlas), the pooled PSTHs, the spread across
// sessions, the sessions and the most selective units; per session its results against the others.
// Everything links back to the session pages.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import * as THREE from "three";
import { divergingRgb, sequentialRgb, rgbCss, fmtBytes, errText, categoricalColor } from "../core/index";
import { Panel, SplitPane, useDomTips, type TipContent } from "../layout/index";
import { Scene3D, StageLayer, type CameraView } from "../scene3d/index";
import { PsthLines, DotStrip, PairedLines, signedRank } from "../plots/index";
import { AtlasMapLayer, parseSummary, summaryTrace, effectOf, type AllenAtlas, type StudyIndex, type RegionRow, type SessionRow, type SummaryContrast, type ContrastEffect } from "../ephys/index";
import { sessionUrl as sessionUrlOf, batchPage, type StudyConfig } from "./config";
import { loadCachedIndex, localIndex, fetchSummary, type LoadedIndex } from "./data";
import "./study.css";

/** labels that aren't brain regions (outside the brain, fibre tracts, unlocalised) */
export const NOT_REGIONS = new Set(["root", "void", "unknown", "", "fiber tracts", "VS"]);
const PALETTE = ["#7fb2ff", "#c792ea", "#5fd08a", "#ff9e64", "#ffd36b", "#5ec2ff", "#ff7fa0", "#b5e07a", "#e6a1ff", "#9aa7b8"];
const pctTxt = (x: number) => `${(100 * x).toFixed(x < 0.1 ? 1 : 0)}%`;
const pTxt = (p: number) => (p < 1e-300 ? "< 1e-300" : p < 1e-4 ? p.toExponential(0) : p < 0.01 ? p.toFixed(4) : p.toFixed(2));
/** a short name for a test's per-unit value */
const shortName = (E: ContrastEffect) => (E.kind === "across" ? "ε²" : E.kind === "baseline" ? "P(↑)" : "AUC");

export type StudyPageOptions = {
  /** the Allen atlas: region names and colours, and the brain view of every unit (none: no brain view) */
  atlas?: AllenAtlas | null;
  /** a coarser grouping of the regions to offer beside them, e.g. the IBL's Cosmos divisions */
  divisions?: { label: string; of: (region: string) => string };
  /** region labels to leave out (default NOT_REGIONS) */
  notRegions?: Set<string>;
  /** a colour per test id (default: a palette in order) */
  testColors?: Record<string, string>;
  /** the PSTH split to show first for a test (default: the first) */
  defaultSplit?: Record<string, string>;
  /** under the summary cards: what the tests are and what they don't control for */
  about?: ReactNode;
  /** what the units are, in the tables' hover text (e.g. "Units that pass IBL quality control") */
  unitsNote?: string;
};

export function StudyPage({ config: c, ...o }: { config: StudyConfig } & StudyPageOptions) {
  useDomTips();
  const local = useMemo(() => new URLSearchParams(location.search).has("local"), []);
  const [L, setL] = useState<LoadedIndex | null>(null);
  const [status, setStatus] = useState<string>(local ? "loading the preview kept in this browser" : "finding the newest study index");
  const [failed, setFailed] = useState<string | null>(null);
  const [atlasReady, setAtlasReady] = useState(!o.atlas);
  useEffect(() => { o.atlas?.ready().then(() => setAtlasReady(true)); }, [o.atlas]);
  useEffect(() => {
    document.title = `Study view · ${c.title}`;
    const P = localIndex(c);
    (local ? P.load() : loadCachedIndex(c, setStatus)).then(async (r) => {
      if (r) { setL(r); return; }
      if (local) { setFailed("There's no preview in this browser: run the batch job without an upload key first."); return; }
      const preview = await P.load().catch(() => null);
      setFailed(`There's no study index in the shared cache yet: run the batch job to build it.${preview ? ` This browser keeps a preview from a dry run (${preview.index.meta.sessions.length} sessions): add ?local=1 to the address to see it.` : ""}`);
    }, (e) => setFailed(errText(e)));
  }, [c]);
  const shell = (body: ReactNode) => (
    <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="fg-card fg-row" style={{ gap: 12 }}><b>{c.title} · study view</b><span style={{ flex: 1 }} /><a href={c.sessionPage ?? "./"}>A session</a><a href={batchPage(c)}>Batch job</a></div>
      {body}
    </div>
  );
  if (failed) return shell(<div className="fg-card" style={{ lineHeight: 1.6 }}>{failed} <a href={batchPage(c)}>Open the batch job</a>.</div>);
  if (!L || !atlasReady) return shell(<div className="fg-card">{L ? "loading the atlas" : status}…</div>);
  return <Study c={c} L={L} o={o} />;
}

type Level = "fine" | "coarse";
type Focus = { type: "region"; id: string } | { type: "session"; id: number } | null;
type Ctx = {
  c: StudyConfig; I: StudyIndex; source: "cache" | "local"; atlas: AllenAtlas | null;
  testColor: (id: string) => string; regionInfo: (r: string) => { name: string; color: string };
  divisionOf: ((r: string) => string) | null; level: Level; alpha: number; test: string; unitsNote: string;
  url: (id: string, o?: { unit?: number; test?: string; tab?: string }) => string;
};

function Study({ c, L, o }: { c: StudyConfig; L: LoadedIndex; o: StudyPageOptions }) {
  const I = L.index, M = I.meta, C = M.contrasts, atlas = o.atlas ?? null;
  const notRegions = o.notRegions ?? NOT_REGIONS;
  const [test, setTest] = useState(C[0]?.id ?? "");
  const [level, setLevel] = useState<Level>("fine");
  const [alpha, setAlpha] = useState(0.01);
  const [minUnits, setMinUnits] = useState(20);
  const [left, setLeft] = useState<"regions" | "sessions" | "population">("regions");
  const pops = useMemo(() => populationsOf(I), [I]);
  // what the detail panel shows (a region or a session), and what it showed before (for "back")
  const [focus, setFocusRaw] = useState<Focus>(null);
  const [back, setBack] = useState<Focus>(null);
  const setFocus = (f: Focus) => { setBack(f && focus && (f.type !== focus.type || f.id !== focus.id) ? focus : null); setFocusRaw(f); };
  const region = focus?.type === "region" ? focus.id : null, session = focus?.type === "session" ? focus.id : null;
  const setRegion = (r: string | null) => setFocus(r ? { type: "region", id: r } : null);
  const openSession = (si: number) => setFocus({ type: "session", id: si });
  const [sort, setSort] = useState<string>("units");
  const divisionOf = o.divisions?.of ?? null;
  const group = useMemo(() => (level === "coarse" && divisionOf ? divisionOf : (b: string) => b), [level, divisionOf]);
  const berylIdx = I.cols.beryl, regionOfUnit = useMemo(() => M.strings.beryl.map((b) => group(b)), [M, group]);
  const inBrain = useMemo(() => M.strings.beryl.map((b) => !notRegions.has(b)), [M, notRegions]);
  const rows = useMemo(() => I.regionRows({ alpha, group, keep: (i) => inBrain[berylIdx[i]] }), [I, alpha, group, inBrain, berylIdx]);
  const tested = rows.filter((r) => r.units >= minUnits && !notRegions.has(r.region));
  const bonf = 0.01 / Math.max(1, tested.length);
  const sorted = useMemo(() => [...tested].sort((a, b) => sort === "units" ? b.units - a.units : sort === "region" ? a.region.localeCompare(b.region) : sort === "sessions" ? b.sessions - a.sessions : (b.tests[sort]?.frac ?? 0) - (a.tests[sort]?.frac ?? 0)), [tested, sort]);
  const sel = region ? rows.find((r) => r.region === region) ?? null : null;
  const sessionRows = useMemo(() => I.sessionRows({ alpha, keep: (i) => inBrain[berylIdx[i]] }), [I, alpha, inBrain, berylIdx]);
  useEffect(() => { if (focus?.type === "region") setFocusRaw(null); setBack(null); }, [level]);
  // a study of one region (e.g. one cortical area): show it at once
  useEffect(() => { if (!focus && rows.length === 1) setFocusRaw({ type: "region", id: rows[0].region }); }, [rows]);
  const listed = Number(M.extra?.sessionsListed ?? 0);
  const contrast = C.find((x) => x.id === test);
  const focusUnit = useMemo(() => region ? (i: number) => regionOfUnit[I.cols.beryl[i]] === region : session != null ? (i: number) => I.cols.session[i] === session : null, [region, session, regionOfUnit, I]);
  const ctx: Ctx = {
    c, I, source: L.source, atlas, level, alpha, test, divisionOf, unitsNote: o.unitsNote ?? "Units",
    testColor: (id) => o.testColors?.[id] ?? PALETTE[Math.max(0, C.findIndex((x) => x.id === id)) % PALETTE.length],
    regionInfo: (r) => { const st = level === "fine" ? atlas?.get(r) : undefined; return { name: st?.name ?? r, color: st?.color ?? (atlas?.get(r)?.color ?? categoricalColor(r)) }; },
    url: (id, x) => sessionUrlOf(c, id, x),
  };
  const backLink = back && <button className="fg-chip" onClick={() => { setFocusRaw(back); setBack(null); }}>‹ {back.type === "region" ? back.id : M.sessions[back.id]?.subject ? `sub-${M.sessions[back.id].subject}` : M.sessions[back.id]?.id}</button>;
  const detail = (
    <Panel title={sel ? <>Region: {sel.region}</> : session != null ? <>Session: {sessionName(M.sessions[session])}</> : "Details"} flush actions={backLink}>
      {sel ? <RegionDetail x={ctx} row={sel} bonf={bonf} onSession={openSession} defaultSplit={o.defaultSplit} />
        : session != null ? <SessionDetail x={ctx} si={session} row={sessionRows.find((r) => r.index === session)} all={sessionRows} group={group} inBrain={inBrain} onRegion={setRegion} />
        : <div className="fg-dim" style={{ padding: 12, lineHeight: 1.6 }}>Click a region or a session (left){atlas ? ", or a unit in the brain," : ""} to see its details: for a region its pooled PSTHs, how it varies across sessions, its sessions and its most selective units; for a session its regions. Everything links to the session pages.</div>}
    </Panel>
  );
  return (
    <div style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column", padding: 8, gap: 8 }}>
      <div className="fg-card fg-row" style={{ flexWrap: "wrap", gap: 12 }}>
        <b>{c.title} · study view</b>
        <span className="fg-dim" title="Sessions summarised in the study index, of the sessions in the dandiset">
          {M.sessions.length}{listed ? ` of ${listed}` : ""} sessions · {I.nUnits.toLocaleString()} units · {M.regions.length} region{M.regions.length === 1 ? "" : "s"} · index generation {L.generation}, built {new Date(M.builtAt).toLocaleString()} · {fmtBytes(L.bytes)}
          {L.source === "local" && <b style={{ color: "#ffd36b" }}> · preview kept in this browser (not shared)</b>}
        </span>
        <span style={{ flex: 1 }} />
        <a href={batchPage(c)} title="The batch job that summarises every session and builds this index">Batch job</a>
        <a href={`https://dandiarchive.org/dandiset/${c.dandiset}`} target="_blank" rel="noopener">DANDI</a>
      </div>
      <Claim x={ctx} rows={tested} C={C} bonf={bonf} setTest={setTest} about={o.about} pops={pops} onPopulation={() => setLeft("population")} />
      <div style={{ flex: 1, minHeight: 0 }}>
        <SplitPane direction="row" sizes={[0.47, 0.53]} storageKey={`${c.key}-study-main`}>
          <Panel title={<span className="fg-row" style={{ gap: 4 }}>
              <button className={`fg-chip${left === "regions" ? " on" : ""}`} onClick={() => setLeft("regions")} title="Pooled over sessions, per region">Regions</button>
              <button className={`fg-chip${left === "sessions" ? " on" : ""}`} onClick={() => setLeft("sessions")} title="Per session: how much the results vary">Sessions</button>
              {pops.length > 0 && <button className={`fg-chip${left === "population" ? " on" : ""}`} onClick={() => setLeft("population")} title="Population measures per session and condition: decoding accuracy, variability">Population</button>}
            </span>} flush actions={<span className="fg-dim" style={{ fontSize: 11 }}>{left === "regions" ? `${tested.length} with ≥ ${minUnits} units` : `${sessionRows.length} sessions`}</span>}>
            <div className="fg-units">
              {left !== "population" && <div className="fg-units-filters">
                {left === "regions" && o.divisions && <label title={`Regions, or ${o.divisions.label.toLowerCase()}`}>
                  <select value={level} onChange={(e) => setLevel(e.target.value as Level)}><option value="fine">Regions</option><option value="coarse">{o.divisions.label}</option></select>
                </label>}
                <label title="A unit counts as selective if its test's p is below this">p &lt; <select value={alpha} onChange={(e) => setAlpha(Number(e.target.value))}>{[0.05, 0.01, 0.001].map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
                {left === "regions" && <label title="Regions with fewer units are left out">≥ <select value={minUnits} onChange={(e) => setMinUnits(Number(e.target.value))}>{[5, 10, 20, 50, 100].map((a) => <option key={a}>{a}</option>)}</select> units</label>}
              </div>}
              {left === "regions"
                ? <RegionTable x={ctx} rows={sorted} C={C} bonf={bonf} sort={sort} setSort={setSort} selected={region} onSelect={(r) => setRegion(r === region ? null : r)} />
                : left === "sessions" ? <SessionsTab x={ctx} rows={sessionRows} selected={session} onSelect={(si) => (si === session ? setFocus(null) : openSession(si))} />
                : <PopulationTab x={ctx} pops={pops} selected={session} onSelect={(si) => (si === session ? setFocus(null) : openSession(si))} />}
            </div>
          </Panel>
          {atlas ? (
            <SplitPane direction="column" sizes={[0.5, 0.5]} storageKey={`${c.key}-study-right`}>
              <Panel title={<>Units in the brain <span className="fg-dim" style={{ fontWeight: 400 }}>· {contrast?.label}</span></>} flush>
                <StudyBrain x={ctx} atlas={atlas} rows={rows} minUnits={minUnits} regionOfUnit={regionOfUnit} focusUnit={focusUnit} onRegion={setRegion} onSession={openSession} />
              </Panel>
              {detail}
            </SplitPane>
          ) : detail}
        </SplitPane>
      </div>
    </div>
  );
}

const sessionName = (s?: { subject?: string; id: string }) => (s ? (s.subject ? `sub-${s.subject}` : s.id) : "");

/** For each test: in how many regions do more units pass it than chance? */
function Claim({ x, rows, C, bonf, setTest, about, pops = [], onPopulation }: { x: Ctx; rows: RegionRow[]; C: SummaryContrast[]; bonf: number; setTest: (t: string) => void; about?: ReactNode; pops?: Population[]; onPopulation?: () => void }) {
  const word = x.level === "coarse" ? "divisions" : rows.length === 1 ? "region" : "regions";
  return (
    <div className="fg-card" style={{ fontSize: 12.5 }}>
      <div className="fg-row" style={{ gap: 12, flexWrap: "wrap" }}>
        {C.map((c) => {
          const above = rows.filter((r) => r.tests[c.id]?.p < bonf).length;
          let n = 0, s = 0; for (const r of rows) { n += r.tests[c.id]?.n ?? 0; s += r.tests[c.id]?.sig ?? 0; }
          return (
            <button key={c.id} className={`fg-claim${x.test === c.id ? " on" : ""}`} onClick={() => setTest(c.id)} title={`${c.text ?? ""}${c.description ? `\n${c.description}` : ""}\n\nA region counts if its number of units with p < ${x.alpha} is above chance (one-sided binomial test against ${x.alpha}, Bonferroni-corrected over the ${rows.length} ${word}).`}>
              <span className="t" style={{ color: x.testColor(c.id) }}>{c.label}</span>
              <span className="v"><b>{above}</b> of {rows.length} {word}</span>
              <span className="bar"><span style={{ width: `${rows.length ? (100 * above) / rows.length : 0}%`, background: x.testColor(c.id) }} /></span>
              <span className="fg-dim">{pctTxt(n ? s / n : 0)} of units (chance {pctTxt(x.alpha)})</span>
            </button>
          );
        })}
        {pops.filter((p) => p.items.length).map((p) => {
          const best = p.labels.map((_, i) => p.items.filter((it) => argmax(it.accuracy) === i).length);
          return (
            <button key={`pop-${p.id}`} className="fg-claim" onClick={onPopulation} title={`${p.description ?? ""}\n\nEach session's cross-validated accuracy per condition; the card counts in how many sessions each condition is the best decoded. Click for the details.`}>
              <span className="t" style={{ color: "#ffd36b" }}>{p.label}</span>
              <span className="v">best decoded: {p.labels.map((l, i) => <span key={l}>{i ? " · " : ""}<span style={{ color: p.colors[i] }}>{l.replace(/ arousal$/, "")}</span> <b>{best[i]}</b></span>)}</span>
              <span className="fg-dim">of {p.items.length} sessions (chance accuracy {pctTxt(p.chance)})</span>
            </button>
          );
        })}
      </div>
      {about && <div className="fg-dim" style={{ marginTop: 6, fontSize: 11.5, lineHeight: 1.45 }}>{about}</div>}
    </div>
  );
}

function RegionTable({ x, rows, C, bonf, sort, setSort, selected, onSelect }: {
  x: Ctx; rows: RegionRow[]; C: SummaryContrast[]; bonf: number; sort: string; setSort: (s: string) => void; selected: string | null; onSelect: (r: string) => void;
}) {
  const max = Math.max(0.2, ...rows.flatMap((r) => C.map((c) => r.tests[c.id]?.frac ?? 0)));
  const th = (key: string, label: ReactNode, title: string, style?: React.CSSProperties) =>
    <th key={key} title={title} onClick={() => setSort(key)} style={{ cursor: "pointer", ...style }} className={sort === key ? "sorted" : ""}>{label}{sort === key ? " ▾" : ""}</th>;
  const showDivision = x.level === "fine" && !!x.divisionOf;
  return (
    <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
      <table className="fg-study-table">
        <thead><tr>
          {th("region", x.level === "coarse" ? "division" : "region", "Sort by name")}
          {showDivision && <th title="The coarser division it belongs to">in</th>}
          {th("sessions", "sess.", "Sessions with units here (sort)", { textAlign: "right" })}
          {th("units", "units", `${x.unitsNote} (sort)`, { textAlign: "right" })}
          {C.map((c) => th(c.id, <span style={{ color: x.testColor(c.id), fontWeight: x.test === c.id ? 700 : 500 }}>{c.label}</span>, `Fraction of units with p < ${x.alpha} (sort). The tick marks chance (${x.alpha}); a filled bar is above chance (binomial test, Bonferroni-corrected).`))}
        </tr></thead>
        <tbody>
          {rows.map((r) => {
            const info = x.regionInfo(r.region);
            return (
              <tr key={r.region} className={selected === r.region ? "on" : ""} onClick={() => onSelect(r.region)}>
                <td title={info.name}><span className="sw" style={{ background: info.color }} />{r.region}</td>
                {showDivision && <td className="fg-dim">{x.divisionOf!(r.region)}</td>}
                <td className="num">{r.sessions}</td>
                <td className="num">{r.units}</td>
                {C.map((c) => {
                  const t = r.tests[c.id], above = t.p < bonf, E = effectOf(c);
                  return (
                    <td key={c.id} className="bar" title={`${c.label}: ${t.sig} of ${t.n} units with p < ${x.alpha} (${pctTxt(t.frac)}); binomial p = ${pTxt(t.p)}${above ? " (above chance)" : ""}${E.up && t.sig ? `; ${pctTxt(t.up)} of them ${E.up}` : ""}`}>
                      <span className="track"><span className="fill" style={{ width: `${(100 * t.frac) / max}%`, background: above ? x.testColor(c.id) : "transparent", borderColor: x.testColor(c.id) }} /><span className="chance" style={{ left: `${(100 * x.alpha) / max}%` }} /></span>
                      <span className="v">{pctTxt(t.frac)}</span>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Per session: the spread of each test's fraction of selective units across sessions, and a sortable table. */
function SessionsTab({ x, rows, selected, onSelect }: { x: Ctx; rows: SessionRow[]; selected: number | null; onSelect: (si: number) => void }) {
  const C = x.I.meta.contrasts;
  const [minU, setMinU] = useState(10);
  const [sort, setSort] = useState("session");
  const shown = rows.filter((r) => r.units >= minU);
  const strip = useMemo(() => C.map((c) => ({
    label: c.label, color: x.testColor(c.id),
    points: shown.map((r) => { const t = r.tests[c.id]; return { id: r.index, x: t.frac, lo: t.lo, hi: t.hi, title: `${sessionName(r.session)} ${r.session.date ?? ""}: ${t.sig} of ${t.n} units (${pctTxt(t.frac)}, 95% interval ${pctTxt(t.lo)}–${pctTxt(t.hi)})` }; }),
  })), [shown, C]);
  const sorted = useMemo(() => [...shown].sort((a, b) => sort === "session" ? (a.session.subject ?? a.session.id).localeCompare(b.session.subject ?? b.session.id) || (a.session.date ?? "").localeCompare(b.session.date ?? "")
    : sort === "units" ? b.units - a.units : sort === "regions" ? b.regions.length - a.regions.length : sort === "trials" ? b.session.nTrials - a.session.nTrials
    : sort === "correct" ? Number(b.session.pCorrect ?? 0) - Number(a.session.pCorrect ?? 0) : (b.tests[sort]?.frac ?? 0) - (a.tests[sort]?.frac ?? 0)), [shown, sort]);
  const max = Math.max(0.2, ...shown.flatMap((r) => C.map((c) => r.tests[c.id].frac)));
  const hasCorrect = rows.some((r) => r.session.pCorrect != null), manyRegions = rows.some((r) => r.regions.length > 1);
  const th = (key: string, label: ReactNode, title: string, style?: React.CSSProperties) =>
    <th key={key} title={title} onClick={() => setSort(key)} style={{ cursor: "pointer", ...style }} className={sort === key ? "sorted" : ""}>{label}{sort === key ? " ▾" : ""}</th>;
  return (
    <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
      <div style={{ padding: "6px 8px" }}>
        <div className="fg-row" style={{ gap: 8, fontSize: 12 }}>
          <b>Spread across sessions</b>
          <span className="fg-dim">each dot a session's fraction of units with p &lt; {x.alpha} (line: 95% interval; white tick: median; bar: middle half)</span>
          <span style={{ flex: 1 }} />
          <label className="fg-dim" title="Sessions with fewer units are left out: their fractions are too noisy">≥ <select value={minU} onChange={(e) => setMinU(Number(e.target.value))}>{[1, 5, 10, 20, 50].map((a) => <option key={a}>{a}</option>)}</select> units</label>
        </div>
        <DotStrip rows={strip} range={[0, Math.min(1, Math.max(0.2, ...strip.flatMap((r) => r.points.map((p) => p.hi ?? p.x))))]} marks={[{ x: x.alpha, label: "chance" }]} fmt={(v) => `${Math.round(v * 100)}%`} highlight={selected} onPick={(id) => onSelect(Number(id))} labelWidth={120} empty={`no sessions with ≥ ${minU} units`} />
      </div>
      <table className="fg-study-table">
        <thead><tr>
          {th("session", "session", "Subject and date (sort)")}
          {th("trials", "trials", "Trials (sort)", { textAlign: "right" })}
          {hasCorrect && th("correct", "correct", "Fraction of trials correct (sort)", { textAlign: "right" })}
          {th("units", "units", `${x.unitsNote} (sort)`, { textAlign: "right" })}
          {manyRegions && th("regions", "reg.", "Regions with units (sort)", { textAlign: "right" })}
          {C.map((c) => th(c.id, <span style={{ color: x.testColor(c.id), fontWeight: x.test === c.id ? 700 : 500 }}>{c.label}</span>, `Fraction of the session's units with p < ${x.alpha} (sort); the tick marks chance`))}
        </tr></thead>
        <tbody>{sorted.map((r) => (
          <tr key={r.index} className={selected === r.index ? "on" : ""} onClick={() => onSelect(r.index)}>
            <td title={`${r.session.lab ?? ""} · ${r.session.id}`}>{sessionName(r.session)} <span className="fg-dim">{r.session.date}</span></td>
            <td className="num">{r.session.nTrials}</td>
            {hasCorrect && <td className="num">{r.session.pCorrect != null ? `${Math.round(100 * Number(r.session.pCorrect))}%` : ""}</td>}
            <td className="num">{r.units}</td>
            {manyRegions && <td className="num">{r.regions.filter((v) => !NOT_REGIONS.has(v)).length}</td>}
            {C.map((c) => { const t = r.tests[c.id]; return (
              <td key={c.id} className="bar" title={`${c.label}: ${t.sig} of ${t.n} units (${pctTxt(t.frac)}; 95% interval ${pctTxt(t.lo)}–${pctTxt(t.hi)})`}>
                <span className="track"><span className="fill" style={{ width: `${(100 * t.frac) / max}%`, background: x.testColor(c.id), borderColor: x.testColor(c.id) }} /><span className="chance" style={{ left: `${(100 * x.alpha) / max}%` }} /></span>
                <span className="v">{pctTxt(t.frac)}</span>
              </td>); })}
          </tr>))}
        </tbody>
      </table>
    </div>
  );
}

/** One session: its numbers against the other sessions', and its regions; a link to its page. */
function SessionDetail({ x, si, row, all, group, inBrain, onRegion }: {
  x: Ctx; si: number; row?: SessionRow; all: SessionRow[]; group: (b: string) => string; inBrain: boolean[]; onRegion: (r: string) => void;
}) {
  const I = x.I, M = I.meta, s = M.sessions[si], C = M.contrasts;
  const regions = useMemo(() => I.regionRows({ alpha: x.alpha, group, keep: (i) => I.cols.session[i] === si && inBrain[I.cols.beryl[i]] }), [I, si, x.alpha, group, inBrain]);
  const [sort, setSort] = useState("units");
  const sorted = useMemo(() => [...regions].sort((a, b) => sort === "units" ? b.units - a.units : sort === "region" ? a.region.localeCompare(b.region) : (b.tests[sort]?.frac ?? 0) - (a.tests[sort]?.frac ?? 0)), [regions, sort]);
  if (!s) return null;
  const rank = (c: string) => { const f = row?.tests[c].frac ?? 0, xs = all.map((r) => r.tests[c].frac); return xs.length > 1 ? Math.round((100 * xs.filter((v) => v < f).length) / (xs.length - 1)) : null; };
  return (
    <div style={{ height: "100%", overflow: "auto", fontSize: 12.5 }}>
      <div style={{ padding: "6px 10px" }}>
        <div className="fg-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <b>{sessionName(s)}</b>
          <span className="fg-dim">{[s.date, s.lab, `${s.nTrials} trials`, s.pCorrect != null ? `${Math.round(100 * Number(s.pCorrect))}% correct` : "", s.duration ? `${Math.round(Number(s.duration) / 60)} min` : ""].filter(Boolean).join(" · ")}</span>
          <span style={{ flex: 1 }} />
          <a href={x.url(s.id, { test: x.test, tab: "selectivity" })} target="_blank" rel="noopener" title="Its page, offering the trial analysis with the units coloured by this test">Open the session ↗</a>
        </div>
        {row && <table className="fg-study-mini" style={{ marginTop: 6 }}><tbody>{C.map((c) => { const t = row.tests[c.id], k = rank(c.id); return (
          <tr key={c.id} style={{ fontWeight: c.id === x.test ? 600 : 400 }}>
            <td style={{ color: x.testColor(c.id) }}>{c.label}</td>
            <td className="num">{t.sig} / {t.n}</td><td className="num">{pctTxt(t.frac)}</td>
            <td className="fg-dim">95% interval {pctTxt(t.lo)}–{pctTxt(t.hi)}</td>
            <td className="fg-dim">{k != null ? `higher than ${k}% of sessions` : ""}</td>
          </tr>); })}</tbody></table>}
      </div>
      {(s.population ?? []).map((r) => (
        <div key={r.id} style={{ padding: "4px 10px" }}>
          <b style={{ fontSize: 12 }}>{r.label}</b> <span className="fg-dim">({r.nUnits} units, {r.perClass} tones per class, chance {pctTxt(r.chance)})</span>
          <table className="fg-study-mini"><tbody>
            <tr><td className="fg-dim">accuracy</td>{r.conditions.map((c, i) => <td key={c.id} className="num"><span style={{ color: c.color }}>{c.label}</span> {num(r.accuracy[i]) === num(r.accuracy[i]) ? pctTxt(num(r.accuracy[i])) : "–"}</td>)}</tr>
            <tr><td className="fg-dim">Fano factor</td>{r.conditions.map((c, i) => <td key={c.id} className="num">{num(r.fano[i]) === num(r.fano[i]) ? num(r.fano[i]).toFixed(2) : "–"}</td>)}</tr>
          </tbody></table>
        </div>
      ))}
      {regions.length > 1 && <>
        <RegionTable x={x} rows={sorted} C={C} bonf={0.01 / Math.max(1, regions.length)} sort={sort} setSort={setSort} selected={null} onSelect={onRegion} />
        <div className="fg-dim" style={{ fontSize: 11, padding: "4px 10px" }}>This session's units only; click a region for it across every session.</div>
      </>}
      {regions.length === 1 && <div style={{ padding: "0 10px" }}><a href="#" onClick={(e) => { e.preventDefault(); onRegion(regions[0].region); }}>{regions[0].region} across every session</a></div>}
    </div>
  );
}

const GREY: [number, number, number] = [0.3, 0.33, 0.38];
/** a test's value as a colour: diverging about its centre, or sequential from 0 */
function effectRgb(E: ContrastEffect, v: number): [number, number, number] {
  if (E.center != null) { const h = (E.range[1] - E.range[0]) / 2 || 0.2, d = divergingRgb(Math.max(-1, Math.min(1, (v - E.center) / h))); return [d[0] / 255, d[1] / 255, d[2] / 255]; }
  const s = sequentialRgb(Math.max(0, Math.min(1, v / (E.range[1] || 1)))); return [s[0] / 255, s[1] / 255, s[2] / 255];
}
function StudyBrain({ x, atlas, rows, minUnits, regionOfUnit, focusUnit, onRegion, onSession }: {
  x: Ctx; atlas: AllenAtlas; rows: RegionRow[]; minUnits: number; regionOfUnit: string[];
  /** the units to bring forward (the others are dimmed), or null for all */
  focusUnit: ((i: number) => boolean) | null; onRegion: (r: string) => void; onSession: (si: number) => void;
}) {
  const I = x.I, test = x.test, alpha = x.alpha;
  const [mode, setMode] = useState<"unit" | "region">("unit");
  const layer = useMemo(() => new AtlasMapLayer(atlas, new THREE.Vector3(0, 0, 0), 10), [atlas]);
  const views = useMemo<CameraView[]>(() => {
    const c = layer.center();
    return [{ label: "Brain", pos: c.clone().add(new THREE.Vector3(9, 6, 9)), target: c }, { label: "From above", pos: c.clone().add(new THREE.Vector3(0, 15, 0.01)), target: c }, { label: "From the side", pos: c.clone().add(new THREE.Vector3(14, 0, 0)), target: c }];
  }, [layer]);
  const M = I.meta, C = I.cols, n = I.nUnits;
  const contrast = M.contrasts.find((c) => c.id === test), E = contrast ? effectOf(contrast) : null;
  useEffect(() => {
    const ras = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) { ras[3 * i] = C.x[i]; ras[3 * i + 1] = C.y[i]; ras[3 * i + 2] = C.z[i]; }
    layer.setPoints(ras, new Float32Array(3 * n));
  }, [layer, I]);
  // colours: each unit by its test's value (if it passes), or by its region's fraction that pass
  useEffect(() => {
    if (!E) return;
    const col = new Float32Array(3 * n), p = C[`p_${test}`], a = C[`auc_${test}`];
    const frac = new Map(rows.filter((r) => r.units >= minUnits).map((r) => [r.region, r.tests[test]?.frac ?? 0]));
    const fmax = Math.max(0.05, ...frac.values());
    for (let i = 0; i < n; i++) {
      const reg = regionOfUnit[C.beryl[i]];
      let rgb = GREY;
      if (mode === "unit") { if (p[i] < alpha) rgb = effectRgb(E, a[i]); }
      else { const f = frac.get(reg); if (f != null) { const s = sequentialRgb(Math.min(1, f / fmax)); rgb = [s[0] / 255, s[1] / 255, s[2] / 255]; } }
      const dim = focusUnit && !focusUnit(i) ? 0.3 : 1;
      col[3 * i] = rgb[0] * dim; col[3 * i + 1] = rgb[1] * dim; col[3 * i + 2] = rgb[2] * dim;
    }
    layer.setColors(col);
  }, [layer, I, test, alpha, mode, rows, minUnits, regionOfUnit, focusUnit]);
  useEffect(() => {
    layer.pointTip = (i): TipContent => {
      const u = I.unit(i), info = x.regionInfo(u.beryl), s = u.session;
      return {
        title: `${sessionName(s)} · unit ${u.row}`, color: info.color,
        rows: [
          ["region", `${info.name} (${u.beryl})`],
          ["session", `${s.date ?? ""} · ${s.lab ?? ""} · ${s.nTrials} trials`],
          ["rate", `${u.rate.toFixed(1)} Hz (baseline ${u.base.toFixed(1)} Hz)`],
          ...M.contrasts.map((c): [string, string] => [c.label.toLowerCase(), `${shortName(effectOf(c))} ${u.auc[c.id].toFixed(2)} · p ${pTxt(u.p[c.id])}${u.p[c.id] < alpha ? " ✓" : ""}`]),
        ],
        note: E?.center != null ? `${shortName(E)} above ${E.center}: ${E.up}.` : undefined,
        actions: [
          { label: "Open in its session", run: () => window.open(x.url(s.id, { unit: u.row, test, tab: "unit" }), "_blank") },
          { label: `Show ${regionOfUnit[C.beryl[i]]}`, run: () => onRegion(regionOfUnit[C.beryl[i]]) },
          { label: "Show its session", run: () => onSession(C.session[i]) },
        ],
      };
    };
  }, [layer, I, test, alpha, regionOfUnit, onRegion, onSession]);
  return (
    <div style={{ position: "relative", height: "100%" }}>
      <Scene3D views={views} lights><StageLayer layer={layer} /></Scene3D>
      {E && <div className="fg-card" style={{ position: "absolute", left: 8, top: 8, fontSize: 11.5, padding: "6px 8px" }}>
        <div className="fg-row" style={{ gap: 4 }}>
          <button className={`fg-chip${mode === "unit" ? " on" : ""}`} onClick={() => setMode("unit")} title={`Each unit that passes by its ${E.name}; the others grey`}>units</button>
          <button className={`fg-chip${mode === "region" ? " on" : ""}`} onClick={() => setMode("region")} title="Each unit by its region's fraction of units that pass">regions</button>
        </div>
        {mode === "unit"
          ? <div style={{ marginTop: 4 }}><Ramp f={(v) => { const c = effectRgb(E, E.range[0] + v * (E.range[1] - E.range[0])); return `rgb(${c.map((k) => Math.round(k * 255)).join(",")})`; }} />
              <div className="fg-row fg-dim" style={{ justifyContent: "space-between", width: 140 }}><span>{shortName(E)} {E.range[0]}</span>{E.center != null && <span>{E.center}</span>}<span>{E.range[1]}</span></div><div className="fg-dim">grey: p ≥ {alpha}</div></div>
          : <div style={{ marginTop: 4 }}><Ramp f={(v) => rgbCss(sequentialRgb(v))} /><div className="fg-row fg-dim" style={{ justifyContent: "space-between", width: 140 }}><span>0</span><span>fraction that pass</span><span>max</span></div><div className="fg-dim">grey: fewer than {minUnits} units</div></div>}
        <div className="fg-dim" style={{ marginTop: 2 }}>hover a unit · drag to turn</div>
      </div>}
    </div>
  );
}
const Ramp = ({ f }: { f: (x: number) => string }) => <div style={{ width: 140, height: 8, borderRadius: 4, background: `linear-gradient(to right, ${Array.from({ length: 9 }, (_, i) => f(i / 8)).join(",")})` }} />;

/** "#rrggbb" or "rgb(r,g,b)" / "hsl(…)" with an alpha */
function withAlpha(c: string, a: number) {
  if (c.startsWith("#") && c.length === 7) { const n = parseInt(c.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`; }
  const m = c.match(/^(rgb|hsl)\((.*)\)$/); return m ? `${m[1]}a(${m[2]},${a})` : c;
}

function RegionDetail({ x, row, bonf, onSession, defaultSplit }: { x: Ctx; row: RegionRow; bonf: number; onSession: (si: number) => void; defaultSplit?: Record<string, string> }) {
  const I = x.I, M = I.meta, C = I.cols, test = x.test, alpha = x.alpha, info = x.regionInfo(row.region);
  const splits = useMemo(() => { const seen = new Map<string, { id: string; label: string; align: string }>(); for (const c of M.conditions) if (!seen.has(c.split)) seen.set(c.split, { id: c.split, label: c.splitLabel, align: c.align }); return [...seen.values()]; }, [M]);
  const pick = (t: string) => (defaultSplit?.[t] && splits.some((s) => s.id === defaultSplit[t]) ? defaultSplit[t] : splits[0]?.id);
  const [split, setSplit] = useState(pick(test));
  useEffect(() => { setSplit(pick(test)); }, [test]);
  const S = splits.find((s) => s.id === split) ?? splits[0], A = M.alignments.find((a) => a.id === S?.align);
  const conds = M.conditions.filter((c) => c.split === S?.id);
  const pooled = useMemo(() => conds.map((c) => { const t = I.trace(row.members, c.key); return t ? { label: c.label, color: c.color, mean: t.mean, sem: t.sem } : null; }).filter((v): v is NonNullable<typeof v> => !!v), [I, row, S]);
  const members = useMemo(() => new Set(row.members.map((m) => M.strings.beryl.indexOf(m))), [row, M]);
  const [minU, setMinU] = useState(5);
  const perSession = useMemo(() => I.sessionRows({ alpha, keep: (i) => members.has(C.beryl[i]) }), [I, alpha, members]);
  const strip = useMemo(() => M.contrasts.map((c) => ({
    label: c.label, color: x.testColor(c.id),
    points: perSession.filter((r) => r.units >= minU).map((r) => { const t = r.tests[c.id]; return { id: r.index, x: t.frac, lo: t.lo, hi: t.hi, title: `${sessionName(r.session)} ${r.session.date ?? ""}: ${t.sig} of ${t.n} units here (${pctTxt(t.frac)}, 95% interval ${pctTxt(t.lo)}–${pctTxt(t.hi)})` }; }),
  })), [perSession, minU, M]);
  const cur = M.contrasts.find((v) => v.id === test), E = cur ? effectOf(cur) : null;
  const top = useMemo(() => {
    const p = C[`p_${test}`], a = C[`auc_${test}`], centre = E?.center ?? 0, units: number[] = [];
    for (let i = 0; i < I.nUnits; i++) if (members.has(C.beryl[i])) units.push(i);
    return units.sort((u, v) => p[u] - p[v] || Math.abs(a[v] - centre) - Math.abs(a[u] - centre)).slice(0, 20);
  }, [I, members, test]);
  const [sessSort, setSessSort] = useState<"units" | "frac">("units");
  const sessions = useMemo(() => [...perSession].sort((u, v) => sessSort === "units" ? v.units - u.units : v.tests[test].frac - u.tests[test].frac), [perSession, sessSort, test]);

  // each session's PSTH (from its summary, fetched on request)
  const [showSessions, setShowSessions] = useState(false);
  const [loaded, setLoaded] = useState<{ si: number; summary: ReturnType<typeof parseSummary> }[]>([]);
  const [loading, setLoading] = useState<{ done: number; total: number; bytes: number; missing: number } | null>(null);
  useEffect(() => { setLoaded([]); setLoading(null); }, [row]);
  useEffect(() => {
    if (!showSessions) return;
    let live = true;
    const list = perSession.map((r) => r.index), out: typeof loaded = [];
    let done = 0, bytes = 0, missing = 0, next = 0;
    setLoading({ done, total: list.length, bytes, missing });
    const worker = async () => {
      while (live && next < list.length) {
        const si = list[next++];
        const r = await fetchSummary(x.c, M.sessions[si], x.source).catch(() => null);
        if (r) { out.push({ si, summary: parseSummary(r.files) }); bytes += r.bytes; } else missing++;
        done++; if (live) setLoading({ done, total: list.length, bytes, missing });
      }
    };
    Promise.all([worker(), worker(), worker(), worker()]).then(() => { if (live) setLoaded(out); });
    return () => { live = false; };
  }, [showSessions, row, perSession, x.source]);
  const sessionTraces = useMemo(() => !showSessions ? [] : loaded.flatMap(({ si, summary }) => conds.map((c) => {
    const t = summaryTrace(summary.summary, summary.sums, row.members, c.key); return t ? { label: `${sessionName(M.sessions[si])} ${c.label}`, color: withAlpha(c.color, 0.28), mean: t.mean } : null;
  }).filter((v): v is NonNullable<typeof v> => !!v)), [showSessions, loaded, S, row]);
  return (
    <div style={{ height: "100%", overflow: "auto", padding: "6px 10px", fontSize: 12.5 }}>
      <div className="fg-row" style={{ gap: 8, flexWrap: "wrap" }}>
        <span className="sw" style={{ display: "inline-block", width: 10, height: 10, borderRadius: 2, background: info.color }} />
        <b>{info.name}</b>
        <span className="fg-dim">{x.level === "fine" ? `${row.region}${x.divisionOf ? ` · in ${x.divisionOf(row.region)}` : ""}` : `${row.members.length} regions`} · {row.units} units in {row.sessions} session{row.sessions === 1 ? "" : "s"}</span>
      </div>
      <table className="fg-study-mini" style={{ marginTop: 6 }}>
        <tbody>{M.contrasts.map((c) => { const t = row.tests[c.id], e = effectOf(c); return (
          <tr key={c.id} style={{ fontWeight: c.id === test ? 600 : 400 }}>
            <td style={{ color: x.testColor(c.id) }}>{c.label}</td>
            <td className="num">{t.sig} / {t.n}</td><td className="num">{pctTxt(t.frac)}</td>
            <td className="fg-dim">binomial p {pTxt(t.p)}{t.p < bonf ? " · above chance" : ""}</td>
            <td className="fg-dim">{t.sig && e.up ? `${pctTxt(t.up)} ${e.up}` : ""}</td>
          </tr>); })}</tbody>
      </table>

      <div className="fg-row" style={{ gap: 8, marginTop: 10 }}>
        <b style={{ fontSize: 12 }}>Across sessions</b>
        <span className="fg-dim">each dot a session's fraction of its units here with p &lt; {alpha}; click one for the session</span>
        <span style={{ flex: 1 }} />
        <label className="fg-dim" title="Sessions with fewer units in this region are left out: their fractions are too noisy">≥ <select value={minU} onChange={(e) => setMinU(Number(e.target.value))}>{[1, 3, 5, 10, 20].map((a) => <option key={a}>{a}</option>)}</select> units</label>
      </div>
      <DotStrip rows={strip} range={[0, Math.min(1, Math.max(0.2, ...strip.flatMap((r) => r.points.map((p) => p.hi ?? p.x))))]} marks={[{ x: alpha, label: "chance" }]} fmt={(v) => `${Math.round(v * 100)}%`} onPick={(id) => onSession(Number(id))} rowHeight={24} labelWidth={120} empty={`no session has ≥ ${minU} units here`} />

      <div className="fg-row" style={{ gap: 6, marginTop: 10 }}>
        <b style={{ fontSize: 12 }}>PSTH</b>
        <select value={S?.id} onChange={(e) => setSplit(e.target.value)}>{splits.map((s) => <option key={s.id} value={s.id}>{M.alignments.find((a) => a.id === s.align)?.label}: {s.label}</option>)}</select>
        <label title={`Draw each session's mean as a faint line under the pooled one (reads the ${perSession.length} sessions' summaries, ≈ 150 kB each${x.source === "local" ? ", from this browser where it has them" : ""})`}>
          <input type="checkbox" checked={showSessions} onChange={(e) => setShowSessions(e.target.checked)} /> each session
        </label>
        {showSessions && loading && loading.done < loading.total && <span className="fg-dim">reading summaries {loading.done} of {loading.total}{loading.bytes ? ` · ${fmtBytes(loading.bytes)}` : ""}</span>}
        {showSessions && loading && loading.done === loading.total && loading.missing > 0 && <span className="fg-dim">{loading.missing} summar{loading.missing === 1 ? "y" : "ies"} not available</span>}
      </div>
      {A && pooled.length ? <div style={{ marginTop: 8 }}>
          <PsthLines traces={[...sessionTraces, ...pooled]} t0={A.window[0]} binS={M.binS} unit="z" height={showSessions ? 190 : 150} legend={!showSessions} bands={!showSessions && pooled.length <= 4}
            title={showSessions ? `bold: all ${row.units} units · faint: each session` : `mean ± SEM over ${row.units} units`} />
          {showSessions && <div className="fg-row" style={{ gap: 10, flexWrap: "wrap", fontSize: 11 }}>{pooled.map((t) => <span key={t.label}><span className="sw" style={{ display: "inline-block", width: 10, height: 3, background: t.color, verticalAlign: "middle", marginRight: 4 }} />{t.label}</span>)}<span className="fg-dim">· {loaded.length} sessions · aligned to {A.label.toLowerCase()}</span></div>}
          {!showSessions && <div className="fg-dim" style={{ fontSize: 11 }}>aligned to {A.label.toLowerCase()}</div>}
        </div>
        : <div className="fg-dim">No trials in this condition.</div>}
      <div className="fg-dim" style={{ fontSize: 11 }}>z-score: each unit's rate minus its mean rate in the baseline window, divided by that rate's SD across trials + 1 Hz; then averaged over the region's units (of every session, or of one).</div>

      <div className="fg-row" style={{ gap: 8, marginTop: 10 }}>
        <b style={{ fontSize: 12 }}>Sessions</b> <span className="fg-dim">· units here and the {cur?.label.toLowerCase()} test · click for the session, ↗ for its page</span>
        <span style={{ flex: 1 }} />
        <select value={sessSort} onChange={(e) => setSessSort(e.target.value as "units" | "frac")}><option value="units">most units first</option><option value="frac">most selective first</option></select>
      </div>
      <table className="fg-study-mini"><tbody>{sessions.map((r) => { const s = r.session, t = r.tests[test]; return (
        <tr key={r.index}>
          <td><a href="#" onClick={(e) => { e.preventDefault(); onSession(r.index); }}>{sessionName(s)}</a> <a href={x.url(s.id, { test, tab: "selectivity" })} target="_blank" rel="noopener" title="Its page, offering the trial analysis coloured by this test">↗</a></td>
          <td className="fg-dim">{[s.date, s.lab].filter(Boolean).join(" · ")}</td>
          <td className="num">{r.units} units</td><td className="num">{t.sig} selective</td>
          <td className="num">{pctTxt(t.frac)}</td><td className="fg-dim">({pctTxt(t.lo)}–{pctTxt(t.hi)})</td>
        </tr>); })}</tbody></table>

      <div style={{ marginTop: 10 }}><b style={{ fontSize: 12 }}>Most selective units</b> <span className="fg-dim">· {cur?.label}, lowest p first · opens the session offering the unit's trial raster</span></div>
      <table className="fg-study-mini"><tbody>{top.map((i) => { const u = I.unit(i); return (
        <tr key={i}>
          <td><a href={x.url(u.session.id, { unit: u.row, test, tab: "unit" })} target="_blank" rel="noopener">{sessionName(u.session)} · unit {u.row}</a></td>
          <td className="fg-dim">{u.beryl}</td>
          <td className="num">{E ? shortName(E) : ""} {u.auc[test].toFixed(2)}</td><td className="num">p {pTxt(u.p[test])}</td><td className="num fg-dim">{u.rate.toFixed(1)} Hz</td>
        </tr>); })}</tbody></table>
    </div>
  );
}

// ---------------------------------------------------------------------------------- population

/** a population measure across the sessions that have it */
type Population = {
  id: string; label: string; description?: string; chance: number; labels: string[]; colors: string[];
  items: { si: number; session: { id: string; subject?: string; date?: string }; accuracy: number[]; accuracySd: number[]; fano: number[]; perClass: number; nUnits: number; cov?: { median: number[]; lo: number[]; hi: number[] } }[];
  /** the per-trial value the conditions are described by (e.g. pupil), if any */
  covariate?: { label: string; unit?: string };
};
const num = (v: unknown) => (v == null ? NaN : Number(v));
const argmax = (v: number[]) => { let b = -1, bv = -Infinity; v.forEach((x, i) => { if (x === x && x > bv) { bv = x; b = i; } }); return b; };
function populationsOf(I: StudyIndex): Population[] {
  const by = new Map<string, Population>();
  I.meta.sessions.forEach((s, si) => {
    for (const r of s.population ?? []) {
      let P = by.get(r.id);
      if (!P) by.set(r.id, (P = { id: r.id, label: r.label, description: r.description, chance: r.chance, labels: r.conditions.map((c) => c.label), colors: r.conditions.map((c) => c.color), items: [] }));
      if (r.conditions.length !== P.labels.length) continue;
      if (r.covariate) P.covariate ??= { label: r.covariate.label, unit: r.covariate.unit };
      P.items.push({ si, session: s, accuracy: r.accuracy.map(num), accuracySd: r.accuracySd.map(num), fano: r.fano.map(num), perClass: r.perClass, nUnits: r.nUnits,
        cov: r.covariate ? { median: r.covariate.median.map(num), lo: r.covariate.lo.map(num), hi: r.covariate.hi.map(num) } : undefined });
    }
  });
  return [...by.values()].map((P) => ({ ...P, items: P.items.filter((it) => it.accuracy.some((v) => v === v)) }));
}
/** "middle vs low: higher in 10 of 15 sessions, signed-rank p = 0.04" for each pair of neighbouring conditions */
function pairs(P: Population, key: "accuracy" | "fano") {
  const out: { a: number; b: number; higher: number; n: number; p: number }[] = [];
  for (let i = 0; i + 1 < P.labels.length; i++) {
    const it = P.items.filter((x) => x[key][i] === x[key][i] && x[key][i + 1] === x[key][i + 1]);
    const r = signedRank(it.map((x) => x[key][i + 1]), it.map((x) => x[key][i]));
    out.push({ a: i + 1, b: i, higher: it.filter((x) => x[key][i + 1] > x[key][i]).length, n: it.length, p: r.p });
  }
  return out;
}
function PopulationTab({ x, pops, selected, onSelect }: { x: Ctx; pops: Population[]; selected: number | null; onSelect: (si: number) => void }) {
  return (
    <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "6px 8px", fontSize: 12.5 }}>
      {pops.map((P) => (
        <div key={P.id} style={{ marginBottom: 14 }}>
          <div><b>{P.label}</b> <span className="fg-dim">· {P.items.length} session{P.items.length === 1 ? "" : "s"}</span></div>
          {!P.items.length && <div className="fg-dim" style={{ fontSize: 11.5 }}>No session has enough trials in every condition (at least 10 per class).</div>}
          {P.description && <div className="fg-dim" style={{ fontSize: 11.5, lineHeight: 1.45, margin: "2px 0 6px" }}>{P.description}</div>}
          {(["accuracy", "fano"] as const).map((key) => {
            const st = pairs(P, key);
            return (
              <div key={key} style={{ marginTop: 6 }}>
                <div className="fg-row" style={{ gap: 8 }}>
                  <b style={{ fontSize: 12 }}>{key === "accuracy" ? "Decoding accuracy" : "Variability (Fano factor)"}</b>
                  <span className="fg-dim">{key === "accuracy" ? `cross-validated, equal trials per class in every condition (chance ${pctTxt(P.chance)}); each line a session, bold: mean ± SEM` : "variance ÷ mean of each unit's response count, per tone class; lower = less variable"}</span>
                </div>
                <PairedLines labels={P.labels} colors={P.colors} reference={key === "accuracy" ? { value: P.chance, label: "chance" } : undefined} fitReference={false}
                  items={P.items.map((it) => ({ id: it.si, values: it[key], title: `${sessionName(it.session)} ${it.session.date ?? ""}: ${it[key].map((v, i) => `${P.labels[i]} ${key === "accuracy" ? pctTxt(v) : v.toFixed(2)}`).join(", ")} (${it.nUnits} units, ${it.perClass} tones per class)` }))}
                  fmt={(v) => (key === "accuracy" ? `${Math.round(v * 100)}%` : v.toFixed(2))} highlight={selected} onPick={(id) => onSelect(Number(id))} />
                <div className="fg-dim" style={{ fontSize: 11.5 }}>
                  {st.map((r) => <div key={r.a}>{P.labels[r.a]} vs {P.labels[r.b]}: higher in <b style={{ color: "var(--fg-text)" }}>{r.higher} of {r.n}</b> sessions, signed-rank p = {pTxt(r.p)}</div>)}
                </div>
              </div>
            );
          })}
          {P.covariate && <CovariatePanel P={P} selected={selected} onSelect={onSelect} />}
          <table className="fg-study-mini" style={{ marginTop: 8 }}>
            <thead><tr><td className="fg-dim">session</td>{P.labels.map((l, i) => <td key={l} className="num" style={{ color: P.colors[i] }}>{l.replace(/ arousal$/, "")}</td>)}<td className="fg-dim num">Fano</td>{P.covariate && <td className="fg-dim num" title={`median ${P.covariate.label} per condition`}>{P.covariate.label}</td>}<td className="fg-dim num">units</td><td className="fg-dim num">per class</td></tr></thead>
            <tbody>{P.items.map((it) => (
              <tr key={it.si} style={{ cursor: "pointer", background: selected === it.si ? "rgba(127,178,255,0.14)" : undefined }} onClick={() => onSelect(it.si)}>
                <td>{sessionName(it.session)} <span className="fg-dim">{it.session.date}</span></td>
                {it.accuracy.map((v, i) => <td key={i} className="num" style={{ fontWeight: argmax(it.accuracy) === i ? 700 : 400 }}>{v === v ? pctTxt(v) : "–"}</td>)}
                <td className="num fg-dim">{it.fano.map((v) => (v === v ? v.toFixed(2) : "–")).join(" / ")}</td>
                {P.covariate && <td className="num fg-dim">{it.cov ? it.cov.median.map((v) => (v === v ? v.toFixed(0) : "–")).join(" / ") : ""}</td>}
                <td className="num fg-dim">{it.nUnits}</td><td className="num fg-dim">{it.perClass}</td>
              </tr>))}</tbody>
          </table>
        </div>
      ))}
      <div className="fg-dim" style={{ fontSize: 11 }}>Bold: the best-decoded condition of each session. Click a session for its details.</div>
    </div>
  );
}

/** Where each condition sits on the covariate (e.g. the pupil): each session's median per condition, and the mean of the medians. */
function CovariatePanel({ P, selected, onSelect }: { P: Population; selected: number | null; onSelect: (si: number) => void }) {
  const cv = P.covariate!, its = P.items.filter((it) => it.cov);
  const mean = P.labels.map((_, i) => { const xs = its.map((it) => it.cov!.median[i]).filter((v) => v === v); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN; });
  const u = cv.unit ? ` ${cv.unit}` : "";
  return (
    <div style={{ marginTop: 6 }}>
      <div className="fg-row" style={{ gap: 8 }}>
        <b style={{ fontSize: 12 }}>{cv.label[0].toUpperCase() + cv.label.slice(1)} in each condition</b>
        <span className="fg-dim">each session's median over the condition's trials; bold: mean of the medians</span>
      </div>
      <PairedLines labels={P.labels} colors={P.colors} items={its.map((it) => ({ id: it.si, values: it.cov!.median, title: `${sessionName(it.session)} ${it.session.date ?? ""}: ${it.cov!.median.map((v, i) => `${P.labels[i]} ${v.toFixed(0)}${u} (10–90%: ${it.cov!.lo[i].toFixed(0)}–${it.cov!.hi[i].toFixed(0)})`).join(", ")}` }))}
        fmt={(v) => v.toFixed(0)} unit={cv.unit} highlight={selected} onPick={(id) => onSelect(Number(id))} height={140} />
      <div className="fg-dim" style={{ fontSize: 11.5 }}>mean of the medians: {P.labels.map((l, i) => <span key={l}>{i ? " · " : ""}<span style={{ color: P.colors[i] }}>{l}</span> {mean[i] === mean[i] ? mean[i].toFixed(0) : "–"}{u}</span>)}</div>
    </div>
  );
}
