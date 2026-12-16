// Settings: typed options (select, toggle, range, button, headings) with conditional visibility,
// remembered in this browser unless persist: false. SettingsButton opens them; useSettings
// re-renders on change. Shared stores (createStore, createSelection) hold state several widgets use.
import { useMemo } from "react";
import { Settings, useSettings, createSelection, useStore } from "@figlets/lib1/core";
import { SettingsButton } from "@figlets/lib1/layout";
import { CanvasPlot } from "@figlets/lib1/plots";

type V = { shape: string; freq: number; amp: number; grid: boolean; color: string };

export const meta = { title: "Settings and shared stores", pkg: "core", blurb: "Open ⚙ and change the wave: the plot follows. Below, a selection shared by two lists: clicking in either focuses the same item; Shift-click adds a second for comparison." };

const selection = createSelection<number>(2);

export default function SettingsView() {
  const s = useMemo(() => new Settings<V>("gallery-wave", "Wave", [
    { type: "heading", key: "h1", label: "Shape" },
    { key: "shape", label: "Shape", type: "select", default: "sine", options: [{ value: "sine", label: "sine" }, { value: "square", label: "square" }, { value: "saw", label: "sawtooth" }] },
    { key: "freq", label: "Cycles", type: "range", min: 1, max: 12, step: 1, default: 3, format: (v) => `${v}` },
    { key: "amp", label: "Amplitude", type: "range", min: 0.1, max: 1, step: 0.05, default: 0.8, format: (v) => `${Math.round(v * 100)}%` },
    { type: "heading", key: "h2", label: "Look" },
    { key: "grid", label: "Grid", type: "toggle", default: true },
    { key: "color", label: "Colour", type: "select", default: "#7fb2ff", options: [{ value: "#7fb2ff", label: "blue" }, { value: "#57e389", label: "green" }, { value: "#ffd36b", label: "gold" }],
      showIf: (v) => v.shape !== "square", hint: "Square waves are always white (an example of showIf)." },
    { type: "button", key: "reset", label: "Reset to defaults", run: () => s.reset() },
  ]), []);
  const v = useSettings(s);
  const sel = useStore(selection);

  return (
    <div className="g-col">
      <div className="g-box">
        <h3 style={{ display: "flex", alignItems: "center", gap: 6 }}>Wave <SettingsButton settings={s} /></h3>
        <CanvasPlot height={150} deps={[v]} draw={(g, w, h) => {
          if (v.grid) { g.strokeStyle = "rgba(255,255,255,0.07)"; for (let x = 0; x < w; x += 40) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); } }
          g.strokeStyle = v.shape === "square" ? "#fff" : v.color; g.lineWidth = 2; g.beginPath();
          for (let x = 0; x < w; x++) {
            const p = ((x / w) * v.freq) % 1;
            const y = v.shape === "sine" ? Math.sin(2 * Math.PI * p) : v.shape === "square" ? (p < 0.5 ? 1 : -1) : 2 * p - 1;
            g.lineTo(x, h / 2 - y * v.amp * h * 0.42);
          }
          g.stroke();
        }} />
        <div className="g-note">useSettings → {JSON.stringify(v)}</div>
      </div>
      <div className="g-grid">
        {["List A", "List B"].map((name) => (
          <div className="g-box" key={name}><h3>{name} (same selection)</h3>
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} onClick={(e) => selection.toggle(i, e.shiftKey)} style={{ padding: "3px 6px", cursor: "pointer", borderRadius: 4,
                background: sel[0] === i ? "rgba(127,178,255,0.2)" : sel.includes(i) ? "rgba(255,211,107,0.15)" : "" }}>item {i}</div>
            ))}
          </div>
        ))}
        <div className="g-box"><h3>createSelection(2)</h3><div className="g-note">focused: {sel[0] ?? "none"} · compared: {sel[1] ?? "none"}</div>
          <button onClick={() => selection.clear()}>clear</button></div>
      </div>
    </div>
  );
}
