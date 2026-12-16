// The floating settings panel: one at a time, opened beside a ⚙ button, with the item's info
// (live) above its controls. Controls come from a Settings' specs (@figlets/lib1/core).
import type { Settings, SettingSpec } from "../core/index";
import { renderTip, type TipContent } from "./tooltip";

/** One floating settings panel at a time. */
class SettingsPanelImpl {
  private el: HTMLDivElement | null = null;
  private cur: Settings<any> | null = null;
  private off: (() => void) | null = null;
  private info: (() => TipContent | null) | null = null;
  private infoTimer = 0;
  private lastInfo = "";

  /** Open `s` near a point; `info` (optional) is shown above the controls and refreshed while open. */
  open(s: Settings<any>, near?: { x: number; y: number }, info?: () => TipContent | null) {
    if (this.cur === s && this.el?.classList.contains("show")) { this.close(); return; }
    this.close();
    const el = (this.el ??= this.create());
    this.cur = s; this.info = info ?? null; this.lastInfo = "";
    this.render();
    this.refreshInfo();
    if (this.info) this.infoTimer = window.setInterval(() => this.refreshInfo(), 500);
    this.off = s.onChange(() => this.render(true));
    el.classList.add("show");
    const w = el.offsetWidth, h = el.offsetHeight;
    const x = Math.max(8, Math.min(innerWidth - w - 8, (near?.x ?? innerWidth - 260) - w - 12));
    const y = Math.max(8, Math.min(innerHeight - h - 8, near?.y ?? 60));
    el.style.left = `${x}px`; el.style.top = `${y}px`;
  }
  close() { clearInterval(this.infoTimer); this.off?.(); this.off = null; this.cur = null; this.info = null; this.el?.classList.remove("show"); }
  private refreshInfo() {
    const box = this.el?.querySelector<HTMLElement>(".info"); if (!box) return;
    const c = this.info?.() ?? null, html = c ? renderTip(c) : "";
    if (html !== this.lastInfo) { box.innerHTML = html; box.hidden = !html; this.lastInfo = html; }
  }

  private create() {
    const el = document.createElement("div");
    el.className = "fg-settings";
    document.body.appendChild(el);
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") this.close(); });
    window.addEventListener("pointerdown", (e) => {
      if (!this.cur || el.contains(e.target as Node)) return;
      if ((e.target as HTMLElement).closest?.("[data-settings-toggle]")) return;
      this.close();
    }, true);
    return el;
  }

  /** (Re)build the controls; `soft` keeps focus by only updating visibility and values. */
  private render(soft = false) {
    const s = this.cur!, el = this.el!;
    if (!soft) {
      el.innerHTML = `<div class="hd"><span>${s.title}</span><span class="x" title="Close">×</span></div><div class="info" hidden></div><div class="body"></div><div class="ft"><a href="#" class="reset">Reset to defaults</a></div>`;
      el.querySelector(".x")!.addEventListener("click", () => this.close());
      el.querySelector(".reset")!.addEventListener("click", (e) => { e.preventDefault(); s.reset(); });
      const body = el.querySelector(".body")!;
      for (const spec of s.specs) body.appendChild(this.control(s, spec));
    }
    for (const row of el.querySelectorAll<HTMLElement>("[data-key]")) {
      const spec = s.specs.find((x) => x.key === row.dataset.key)!;
      row.hidden = !!spec.showIf && !spec.showIf(s.v);
      const input = row.querySelector<HTMLInputElement | HTMLSelectElement>("input,select");
      const val = s.v[spec.key];
      if (!input || document.activeElement === input) continue;
      if (input instanceof HTMLInputElement && input.type === "checkbox") input.checked = !!val;
      else if (val !== undefined) input.value = String(val);
      const out = row.querySelector(".val");
      if (out && spec.type === "range") out.textContent = spec.format ? spec.format(val) : String(val);
    }
  }

  private control(s: Settings<any>, spec: SettingSpec): HTMLElement {
    const row = document.createElement("label");
    row.className = `row ${spec.type}`; row.dataset.key = spec.key;
    if (spec.hint) row.title = spec.hint;
    if (spec.type === "heading") { row.innerHTML = `<span class="h">${spec.label}</span>`; return row; }
    if (spec.type === "button") {
      const b = document.createElement("button"); b.textContent = spec.label; b.type = "button";
      b.onclick = (e) => { e.preventDefault(); spec.run(); };
      row.appendChild(b); return row;
    }
    const name = document.createElement("span"); name.className = "name"; name.textContent = spec.label; row.appendChild(name);
    if (spec.type === "toggle") {
      const i = document.createElement("input"); i.type = "checkbox"; i.checked = !!s.v[spec.key];
      i.onchange = () => s.set(spec.key, i.checked); row.prepend(i);
    } else if (spec.type === "select") {
      const sel = document.createElement("select");
      const opts = typeof spec.options === "function" ? spec.options() : spec.options;
      sel.innerHTML = opts.map((o) => `<option value="${o.value}">${o.label}</option>`).join("");
      sel.value = String(s.v[spec.key]);
      sel.onchange = () => s.set(spec.key, sel.value);
      row.appendChild(sel);
    } else if (spec.type === "range") {
      const i = document.createElement("input"); i.type = "range";
      i.min = String(spec.min); i.max = String(spec.max); i.step = String(spec.step); i.value = String(s.v[spec.key]);
      const out = document.createElement("span"); out.className = "val";
      out.textContent = spec.format ? spec.format(s.v[spec.key]) : String(s.v[spec.key]);
      i.oninput = () => { const v = Number(i.value); s.set(spec.key, v); out.textContent = spec.format ? spec.format(v) : String(v); };
      row.append(i, out);
    }
    return row;
  }
}

export const settingsPanel = new SettingsPanelImpl();
