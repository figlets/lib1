// A session page opened from the study view: the link asks for the trial analysis (a tab, a unit
// focused, the units coloured by a test). The page still opens in its default state, so nothing
// heavy loads by itself; a banner offers what the link asked for, and once the user takes it (or
// switches the analysis on), the unit is focused and the units coloured as the data arrives.
import { useEffect, useRef, useState } from "react";
import type { EphysData, TrialDesign, TrialPsth, UnitView } from "../ephys/index";

export type StudyLink = {
  /** the link asked for anything at all */
  active: boolean;
  /** the unit (NWB row) to focus */
  unit: number | null;
  /** the test (a contrast id) to colour the units by, and the selectivity test to show first */
  test: string | null;
  /** the trial analysis tab to open on */
  tab?: string;
};

/**
 * Read a study-view link (?analysis=1&unit=…&test=…&tab=…) from the address once, and drop those
 * parameters from it, so a reload starts afresh (choices here don't outlive the page).
 */
export function readStudyLink(): StudyLink {
  const p = new URL(location.href).searchParams, keys = ["analysis", "unit", "test", "tab"];
  const link: StudyLink = { active: keys.some((k) => p.has(k)), unit: p.has("unit") ? Number(p.get("unit")) : null, test: p.get("test"), tab: p.get("tab") ?? undefined };
  if (link.active) { const q = new URLSearchParams(p); for (const k of keys) q.delete(k); history.replaceState(null, "", `?${q}`); }
  return link;
}

/** "Opened from the study view: Show …" with the button that loads it (and ✕). */
export function StudyLinkBanner({ link, design, studyPage = "./study.html", onOpen, onDismiss }: { link: StudyLink; design?: TrialDesign | null; studyPage?: string; onOpen: () => void; onDismiss: () => void }) {
  const test = design?.contrasts?.find((c) => c.id === link.test);
  const what = link.unit != null ? `unit ${link.unit} in the trial analysis${link.tab === "unit" ? " (its trial raster)" : ""}${test ? `, units coloured by ${test.label.toLowerCase()}` : ""}`
    : `the trial analysis${test ? `, units coloured by ${test.label.toLowerCase()}` : ""}`;
  return (
    <div className="fg-card fg-row" style={{ gap: 10, flexWrap: "wrap", borderColor: "rgba(127,178,255,0.45)" }}>
      <span>Opened from the <a href={studyPage}>study view</a>.</span>
      <button className="on" onClick={onOpen} title="Switches on the spikes and the trial analysis">Show {what}</button>
      <span className="fg-dim">loads this session's spike times and trial PSTHs (from the shared cache where they are, tens of MB)</span>
      <span style={{ flex: 1 }} />
      <button onClick={onDismiss} title="Keep the session as it is">✕</button>
    </div>
  );
}

/**
 * The banner's state and what the link asks for, applied as the data arrives: the unit focused
 * once the units are known, the units coloured by the test once the PSTHs are in (then `onColoured`,
 * e.g. to show the brain). `analysisOn`: whether the analysis is on (the banner goes once it is).
 */
export function useStudyLink(link: StudyLink, o: { ephys: EphysData; view: UnitView; psth: TrialPsth; analysisOn: boolean; onColoured?: () => void }) {
  const [banner, setBanner] = useState(link.active);
  const ref = useRef(o); ref.current = o;
  const dismiss = () => { link.unit = null; link.test = null; link.tab = undefined; setBanner(false); };
  useEffect(() => { if (o.analysisOn) setBanner(false); }, [o.analysisOn]);
  // focus the unit once the units are known
  useEffect(() => {
    if (link.unit == null) return;
    const U = o.ephys.units;
    const go = () => { if (link.unit == null) return true; if (!U.ready) return false; const u = U.list.find((x) => x.row === link.unit); if (u) o.view.focus(u.index); link.unit = null; return true; };
    if (go()) return;
    const off = U.onChange(() => { if (go()) off(); }); return () => { off(); };
  }, [o.ephys]);
  // colour the units by the test once the PSTHs are in
  useEffect(() => {
    if (!link.test) return;
    const go = () => { if (!link.test) return true; if (!o.psth.ready) return false; const key = `m:auc_${link.test}`; link.test = null; setTimeout(() => { ref.current.view.settings.set("colorBy", key); ref.current.onColoured?.(); }, 50); return true; };
    if (go()) return;
    const off = o.psth.onChange(() => { if (go()) off(); }); return () => { off(); };
  }, [o.psth]);
  return { banner, dismiss, close: () => setBanner(false) };
}
