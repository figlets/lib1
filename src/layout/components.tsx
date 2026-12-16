// Layout primitives. Compose them with plain React: a Panel inside a SplitPane inside Tabs, a 3D
// stage with overlay slots and a bottom dock, a loading list, info/settings buttons. All are styled by
// theme.css (CSS variables, fg-* classes) and take className/style for custom tweaks.
import { Children, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { useResource, type Resource, type Settings } from "../core/index";
import { tooltip, bindDomTips, type TipContent } from "./tooltip";
import { settingsPanel } from "./settings-panel";

type Box = { className?: string; style?: CSSProperties };

/** A titled box; its body scrolls. `flush` drops the body padding (for canvases and tables). */
export function Panel({ title, actions, children, flush, className, style }: Box & { title?: ReactNode; actions?: ReactNode; children?: ReactNode; flush?: boolean }) {
  return (
    <div className={`fg-panel${flush ? " fg-flush" : ""}${className ? " " + className : ""}`} style={style}>
      {(title || actions) && <div className="fg-panel-hd">{title}<span className="fg-panel-actions">{actions}</span></div>}
      <div className="fg-panel-body">{children}</div>
    </div>
  );
}

/**
 * Panes side by side (`direction="row"`) or stacked ("column"), with draggable gutters. `sizes` are
 * the initial fractions (default equal); `storageKey` remembers the user's sizes in this browser.
 */
export function SplitPane({ direction = "row", sizes, min = 0.08, storageKey, children, className, style }: Box & {
  direction?: "row" | "column"; sizes?: number[]; min?: number; storageKey?: string; children: ReactNode;
}) {
  const kids = Children.toArray(children), n = kids.length;
  const [fr, setFr] = useState<number[]>(() => {
    try { const s = storageKey && JSON.parse(localStorage.getItem(`figlets-split:${storageKey}`) ?? "null"); if (Array.isArray(s) && s.length === n) return s; } catch { /* none */ }
    const f = sizes && sizes.length === n ? sizes : Array(n).fill(1 / n), sum = f.reduce((a, b) => a + b, 0);
    return f.map((x) => x / sum);
  });
  const box = useRef<HTMLDivElement>(null), row = direction === "row";
  const drag = (i: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    const el = box.current!, r = el.getBoundingClientRect(), total = row ? r.width : r.height, start = row ? e.clientX : e.clientY, f0 = fr.slice();
    const move = (ev: PointerEvent) => {
      const d = ((row ? ev.clientX : ev.clientY) - start) / total;
      const a = Math.max(min, Math.min(f0[i] + f0[i + 1] - min, f0[i] + d));
      const next = f0.slice(); next[i + 1] = f0[i] + f0[i + 1] - a; next[i] = a; setFr(next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      setFr((cur) => { try { if (storageKey) localStorage.setItem(`figlets-split:${storageKey}`, JSON.stringify(cur)); } catch { /* none */ } return cur; });
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };
  return (
    <div ref={box} className={`fg-split${row ? "" : " col"}${className ? " " + className : ""}`} style={style}>
      {kids.map((k, i) => [
        <div key={`p${i}`} className="fg-split-pane" style={{ flex: `${fr[i]} 1 0` }}>{k}</div>,
        i < n - 1 ? <div key={`g${i}`} className="fg-gutter" onPointerDown={drag(i)} /> : null,
      ])}
    </div>
  );
}

/** Tabs: only the active tab's content is mounted (so hidden plots don't draw). */
export function Tabs({ tabs, initial, className, style }: Box & { tabs: { id: string; label: ReactNode; content: ReactNode }[]; initial?: string }) {
  const [cur, setCur] = useState(initial ?? tabs[0]?.id);
  const t = tabs.find((x) => x.id === cur) ?? tabs[0];
  return (
    <div className={`fg-tabs${className ? " " + className : ""}`} style={style}>
      <div className="fg-tabbar">{tabs.map((x) => <button key={x.id} className={x.id === t?.id ? "on" : ""} onClick={() => setCur(x.id)}>{x.label}</button>)}</div>
      <div className="fg-tabbody">{t?.content}</div>
    </div>
  );
}

/**
 * A stage (usually a 3D canvas) filling its box, with overlay slots in the corners and a dock below
 * (timeline, transport). Put it in a `fullscreen` box for a whole-window app.
 */
export function StageWithOverlays({ stage, topLeft, topRight, bottomLeft, bottomRight, dock, fullscreen, className, style }: Box & {
  stage: ReactNode; topLeft?: ReactNode; topRight?: ReactNode; bottomLeft?: ReactNode; bottomRight?: ReactNode; dock?: ReactNode; fullscreen?: boolean;
}) {
  return (
    <div className={`fg-stagebox${fullscreen ? " fg-fullscreen" : ""}${className ? " " + className : ""}`} style={style}>
      <div className="fg-stage">
        {stage}
        {topLeft && <div className="fg-ov tl">{topLeft}</div>}
        {topRight && <div className="fg-ov tr">{topRight}</div>}
        {bottomLeft && <div className="fg-ov bl">{bottomLeft}</div>}
        {bottomRight && <div className="fg-ov br">{bottomRight}</div>}
      </div>
      {dock && <div className="fg-dock">{dock}</div>}
    </div>
  );
}

/** A translucent box for overlays (e.g. the session card). */
export const Card = ({ children, className, style }: Box & { children?: ReactNode }) => <div className={`fg-card${className ? " " + className : ""}`} style={style}>{children}</div>;

/** A "?" button that pins an info tip (title, rows, note, actions); `info` may be live (a function). */
export function InfoButton({ info, title = "About this" }: { info: TipContent | (() => TipContent); title?: string }) {
  return <button className="fg-info" title={title} onClick={(e) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    tooltip.show("info", r.right, r.bottom, typeof info === "function" ? info() : info, { onClose: () => {} });
  }}>?</button>;
}

/** A "⚙" button that opens a Settings' panel, with optional live info on top. */
export function SettingsButton({ settings, info }: { settings: Settings<any>; info?: () => TipContent | null }) {
  return <button className="fg-gear" title={`${settings.title} settings`} data-settings-toggle onClick={(e) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    settingsPanel.open(settings, { x: r.left, y: r.top }, info);
  }}>⚙</button>;
}

/** Use the styled tooltip for every `title`/`data-tip` under the document (call once, near the root). */
export function useDomTips() { useEffect(() => { bindDomTips(document.body); }, []); }

/** One row per Resource with its load state and progress; hides itself a moment after everything settles. */
export function LoadingList({ resources, className, style }: Box & { resources: Resource[] }) {
  const busy = resources.some((r) => r.state.status === "loading" || r.state.status === "idle");
  const [show, setShow] = useState(busy);
  useEffect(() => { if (busy) setShow(true); else { const h = setTimeout(() => setShow(false), 1800); return () => clearTimeout(h); } }, [busy]);
  return <div className={`fg-loading${show ? " show" : ""}${className ? " " + className : ""}`} style={style}>{resources.map((r) => <LoadingRow key={r.id} r={r} />)}</div>;
}
function LoadingRow({ r }: { r: Resource }) {
  const s = useResource(r, false);
  const pct = s.status === "ready" || s.status === "absent" ? 100 : Math.round((s.progress ?? 0) * 100);
  return (
    <div className="fg-loading-row" data-status={s.status} title={s.status === "error" ? s.error : s.status === "absent" ? r.absentNote ?? "not in this dataset" : s.status}>
      <span className="dot" /><span className="lbl">{r.detail ? `${r.label} · ${r.detail}` : r.label}</span><span className="bar"><i style={{ width: `${pct}%` }} /></span>
    </div>
  );
}

/** Re-render when any of these Resources changes state (e.g. to show "loading…" in custom UI). */
export function useResources(rs: Resource[]) {
  const sub = (f: () => void) => { const offs = rs.map((r) => r.onChange(f)); return () => offs.forEach((o) => o()); };
  const snap = () => rs.map((r) => r.state.status).join(",");
  return useSyncExternalStore(sub, snap, snap);
}
