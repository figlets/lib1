// "Show more": optional parts of a dataset (a video, a signal, the brain…), listed with their download
// size and switched on by the person; nothing is fetched until then. In React the app simply mounts
// a widget when its element is on:
//
//   const els = createElements({ video: false, pupil: false, spikes: true });
//   <ShowMore elements={els} items={[{ id: "video", label: "Left camera video", size: "streamed" }, …]} />
//   {useElement(els, "video") && <VideoScreen … />}
import { useEffect, type ReactNode } from "react";
import { createStore, useStore, useResource, useSettings, type Store, type Resource, type Settings } from "../core/index";
import { tooltip, type TipContent } from "./tooltip";
import { SettingsButton } from "./components";

export type Elements = Store<Record<string, boolean>>;
/** The on/off state of a set of elements, with their initial values. */
export const createElements = (initial: Record<string, boolean>): Elements => createStore({ ...initial });
/** Whether one element is on (re-renders when it changes). */
export const useElement = (els: Elements, id: string) => useStore(els, (v) => !!v[id]);
export const setElement = (els: Elements, id: string, on: boolean) => els.set((v) => ({ ...v, [id]: on }));

/** a boolean setting offered as a quick toggle under an element */
export type QuickToggle = { key: string; label: string; hint?: string };
export type ElementItem = {
  id: string; label: string;
  /** what switching it on costs, e.g. "≈ 5 MB" or "streamed" */
  size?: string;
  /** what it is (shown from its ? or ⚙) */
  description?: string;
  /** why it can't be switched on in this dataset (greys it out) */
  unavailable?: string;
  /** its data: the row shows their loading progress */
  resources?: Resource[];
  /** its settings (⚙), and boolean settings to offer as quick toggles under the row while on */
  settings?: Settings<any>;
  quick?: QuickToggle[] | (() => QuickToggle[]);
  /** a note under the row while on (e.g. what's missing and a button to fix it) */
  note?: ReactNode;
};

export function ShowMore({ elements, items, title = "Show more", footer }: { elements: Elements; items: ElementItem[]; title?: string; footer?: ReactNode }) {
  const on = useStore(elements);
  return (
    <div className="fg-elements">
      <div className="hd">{title}</div>
      {items.map((it) => <Row key={it.id} it={it} on={!!on[it.id]} set={(v) => elements.set((s) => ({ ...s, [it.id]: v }))} />)}
      {footer && <div className="ft">{footer}</div>}
    </div>
  );
}

function Row({ it, on, set }: { it: ElementItem; on: boolean; set: (v: boolean) => void }) {
  const states = (it.resources ?? []).map((r) => r);
  const loading = useAnyLoading(states);
  // switching an element on starts loading its data (streamed resources fetch their index only)
  useEffect(() => { if (on && !it.unavailable) for (const r of states) r.load(); }, [on]);   // eslint-disable-line react-hooks/exhaustive-deps
  const info = (): TipContent => ({ title: it.label, note: it.description, rows: [
    ["status", it.unavailable ?? (on ? "shown" : `off${it.size ? ` · ${it.size} to load` : ""}`)],
    ...(it.resources ?? []).filter((r) => r.state.status !== "idle").map((r) => [r.label, r.state.status === "loading" ? `loading ${Math.round((r.state.progress ?? 0) * 100)}%` : r.state.status === "absent" ? r.absentNote ?? "not available" : r.state.status === "error" ? `error: ${r.state.error}` : r.detail ?? "loaded"] as [string, string]),
  ] });
  return (
    <>
      <label className={`fg-el${on ? " on" : ""}${loading ? " loading" : ""}${it.unavailable ? " unavailable" : ""}`} title={it.unavailable}>
        <input type="checkbox" checked={on} disabled={!!it.unavailable} onChange={(e) => set(e.target.checked)} />
        <span className="name">{it.label}</span>
        <span className="meta">{loading ? `${Math.round(loading * 100)}%` : it.size ?? ""}</span>
        {it.settings ? <SettingsButton settings={it.settings} info={info} />
          : <button className="gear q" title="About this" onClick={(e) => { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); tooltip.show("elements", r.left - 340, r.top - 8, info(), { onClose: () => {} }); }}>?</button>}
      </label>
      {on && (it.quick || it.note) ? <Sub it={it} /> : null}
    </>
  );
}
function Sub({ it }: { it: ElementItem }) {
  const v = it.settings ? useSettings(it.settings) : {};
  return (
    <div className="fg-el-sub show">
      {(typeof it.quick === "function" ? it.quick() : it.quick)?.map((q) => (
        <label key={q.key} className="q" title={q.hint}><input type="checkbox" checked={!!v[q.key]} onChange={(e) => it.settings!.set(q.key, e.target.checked)} />{q.label}</label>
      ))}
      {it.note && <div className="note">{it.note}</div>}
    </div>
  );
}
/** fraction loaded while any of these is loading (0 when none is) */
function useAnyLoading(rs: Resource[]) {
  const s = rs.map((r) => useResource(r, false));
  const l = s.filter((x) => x.status === "loading");
  return l.length ? Math.max(0.01, l.reduce((a, x) => a + (x.progress ?? 0), 0) / l.length) : 0;
}
