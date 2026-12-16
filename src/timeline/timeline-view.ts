// Timeline: an overview of the whole session (click/drag to seek) above a detail strip that
// follows the playhead (drag to scrub, wheel to zoom). Layers contribute lanes; a lane whose
// data has not loaded yet is drawn as a shimmering placeholder with its progress.
import { fmtTime, type Clock, type Resource, type Settings } from "../core/index";
import { tooltip, settingsPanel, type TipContent } from "../layout/index";

export type LaneView = {
  mode: "overview" | "detail";
  t0: number; t1: number; now: number;
  x: (t: number) => number;     // time → px (in lane coords, gutter already applied)
  w: number; h: number;         // drawable size
};

export interface Lane {
  id: string;
  label: string;
  /** height in the detail strip (0 = not shown there) */
  height: number;
  /** height in the overview strip (0 = not shown there) */
  overviewHeight?: number;
  resources?: Resource[];
  /** lanes are drawn in ascending order (default 0; ties keep insertion order) */
  order?: number;
  /** hidden lanes take no space (e.g. an element that is switched off) */
  hidden?: boolean;
  /** shown in the info opened by clicking the lane's label */
  description?: string;
  /** display settings, offered from the lane's info */
  settings?: Settings<any>;
  /** a modified click (Shift/Alt/Ctrl/⌘) in the lane's detail strip; return true if handled (no seek) */
  onClick?(t: number, y: number, e: PointerEvent): boolean;
  draw(g: CanvasRenderingContext2D, v: LaneView): void;
  /** the lane's value at time t; shown (at the playhead) in the info opened from the lane's label */
  tooltip?(t: number, v: LaneView, y: number): TipContent | null;
}

const GUTTER = 92;
const GEAR_W = 13;
const AXIS = 16;

export class TimelineView {
  readonly el: HTMLDivElement;
  private cv: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  lanes: Lane[] = [];
  /** visible span of the detail strip (s) */
  span = 20;
  private drag: null | { mode: "overview" | "detail"; x0: number; t0: number; d0: number; moved: boolean } = null;
  /** start of the detail window (s). The window stays put; it only follows the playhead when the
   *  playhead reaches its right edge while playing, or leaves it (after a seek elsewhere). */
  private d0 = 0;
  /** false after the user panned the detail strip away; following resumes on the next seek or play */
  private follow = true;
  /** lane whose label the pointer is over (shows a "?"), and the lane whose info is pinned open */
  private hoverLabel: Lane | null = null;
  private pinnedLane: { lane: Lane; cx: number; cy: number } | null = null;
  private lastClosed: { lane: Lane; at: number } | null = null;
  private detailViews = new Map<Lane, LaneView>();
  private hoverT: number | null = null;
  /** pointer position in canvas px (x includes the gutter) + client coords, while over the canvas */
  private hoverPx: { x: number; y: number; cx: number; cy: number } | null = null;
  /** fraction of the detail strip left of the playhead */
  lead = 0.35;

  constructor(private clock: Clock, parent: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "fg-timeline";
    this.cv = document.createElement("canvas");
    this.el.appendChild(this.cv);
    parent.appendChild(this.el);
    this.g = this.cv.getContext("2d")!;
    this.cv.addEventListener("pointerdown", (e) => this.down(e));
    window.addEventListener("pointermove", this.onMove);
    window.addEventListener("pointerup", this.onUp);
    this.cv.addEventListener("pointerleave", () => { this.hoverT = null; this.hoverPx = null; this.hoverLabel = null; });
    this.cv.addEventListener("wheel", (e) => {
      e.preventDefault();
      const h = this.hit(e as unknown as PointerEvent);
      const span = Math.max(0.05, Math.min(1200, this.span * Math.exp(e.deltaY * 0.0015)));
      if (h.mode === "detail" && h.x >= 0) {
        // zoom about the time under the cursor (it stays under the cursor)
        const tc = this.d0 + (h.x / h.w) * this.span;
        this.d0 = tc - (h.x / h.w) * span;
      } else this.d0 = clock.t - (clock.t - this.d0) * (span / this.span);
      this.span = span;
    }, { passive: false });
    // a seek from anywhere else (overview, trial buttons, keys) brings the window back if needed
    this.offs.push(clock.onSeek(() => { if (!this.drag) { this.follow = true; this.reveal(); } }));
    this.offs.push(clock.onState((c) => { if (c.playing) { this.follow = true; this.reveal(); } }));
  }
  private onMove = (e: PointerEvent) => this.move(e);
  private onUp = (e: PointerEvent) => this.up(e);
  private offs: (() => void)[] = [];
  /** Remove listeners and the canvas (React unmount). */
  dispose() {
    window.removeEventListener("pointermove", this.onMove); window.removeEventListener("pointerup", this.onUp);
    for (const o of this.offs) o();
    this.el.remove();
    if (tooltip.currentOwner === "timeline") tooltip.close();
  }
  /** Replace the lanes (sorted by `order`, ties in the given order). */
  setLanes(lanes: Lane[]) { this.lanes = lanes.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); }

  /** Make sure the playhead is inside the detail window (re-centre only if it's outside). */
  reveal() {
    const t = this.clock.t;
    if (t < this.d0 || t > this.d0 + this.span) this.d0 = t - this.span * this.lead;
  }
  /** Follow the playhead while playing: once it passes 85% of the window, the window scrolls with it. */
  private track() {
    if (!this.follow) return;
    const t = this.clock.t;
    if (t > this.d0 + 0.85 * this.span) this.d0 = t - 0.85 * this.span;
    else if (t < this.d0) this.d0 = t - this.span * this.lead;
  }

  add(l: Lane) {
    if (this.lanes.includes(l)) return;
    this.lanes.push(l);
    this.lanes.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));   // stable: ties keep insertion order
  }
  private get shown() { return this.lanes.filter((l) => !l.hidden); }

  private get ovH() { return this.shown.reduce((s, l) => s + (l.overviewHeight ?? 0), 0) + AXIS; }
  private get dtH() { return this.shown.reduce((s, l) => s + l.height, 0) + AXIS; }
  get height() { return this.ovH + 8 + this.dtH; }

  private detailRange() { return [this.d0, this.d0 + this.span] as const; }
  private hit(e: PointerEvent) {
    const r = this.cv.getBoundingClientRect(), x = e.clientX - r.left - GUTTER, y = e.clientY - r.top;
    const w = r.width - GUTTER - 8;
    const mode: "overview" | "detail" = y < this.ovH + 4 ? "overview" : "detail";
    return { x, y, w, mode };
  }
  /** The lane row (overview or detail) at canvas y, if any. */
  private laneAt(yPx: number): Lane | null {
    let y = 0;
    for (const l of this.shown) { const h = l.overviewHeight ?? 0; if (h && yPx >= y && yPx < y + h) return l; y += h; }
    y += AXIS + 8;
    for (const l of this.shown) { if (l.height && yPx >= y && yPx < y + l.height) return l; y += l.height; }
    return null;
  }
  private down(e: PointerEvent) {
    const h = this.hit(e);
    if (h.x < 0) {
      const l = this.laneAt(h.y); if (!l) return;
      // a lane's name and its button: ⚙ opens its settings (with its info on top); ? opens its info
      if (l.settings) { settingsPanel.open(l.settings, { x: e.clientX + 290, y: Math.max(40, e.clientY - 200) }, () => this.labelInfo(l)); return; }
      if (this.lastClosed?.lane === l && performance.now() - this.lastClosed.at < 50) return;
      this.pinnedLane = { lane: l, cx: e.clientX, cy: e.clientY };
      return;
    }
    if (h.mode === "overview") {
      const c = this.clock;
      c.seek(c.t0 + (h.x / h.w) * (c.t1 - c.t0));
    }
    this.drag = { mode: h.mode, x0: e.clientX, t0: this.clock.t, d0: this.d0, moved: false };
  }
  private up(e: PointerEvent) {
    const d = this.drag; this.drag = null;
    if (!d || d.moved || d.mode !== "detail") return;
    // a click (no drag) in the detail strip moves the playhead there; the window stays put
    const h = this.hit(e); if (h.x < 0) return;
    const [a, b] = this.detailRange();
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) {
      // offer modified clicks to the lane under the pointer
      let y = this.ovH + 8;
      for (const l of this.shown) {
        if (!l.height) continue;
        if (h.y >= y && h.y < y + l.height && l.onClick?.(a + (h.x / h.w) * (b - a), h.y - y, e)) return;
        y += l.height;
      }
    }
    this.follow = true;
    this.clock.seek(a + (Math.max(0, Math.min(h.w, h.x)) / h.w) * (b - a));
  }
  private move(e: PointerEvent) {
    const r = this.cv.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    const h = this.hit(e), c = this.clock;
    this.hoverPx = inside ? { x: h.x + GUTTER, y: h.y, cx: e.clientX, cy: e.clientY } : null;
    if (inside && h.x >= 0) {
      if (h.mode === "overview") this.hoverT = c.t0 + (h.x / h.w) * (c.t1 - c.t0);
      else { const [a, b] = this.detailRange(); this.hoverT = a + (h.x / h.w) * (b - a); }
    } else this.hoverT = null;
    if (!this.drag) return;
    if (Math.abs(e.clientX - this.drag.x0) > 3) this.drag.moved = true;
    if (this.drag.mode === "overview") c.seek(c.t0 + (Math.max(0, Math.min(h.w, h.x)) / h.w) * (c.t1 - c.t0));
    else if (this.drag.moved) {
      // dragging the detail strip pans the window (the playhead stays where it is)
      this.d0 = this.drag.d0 - ((e.clientX - this.drag.x0) / h.w) * this.span;
      this.follow = false;
    }
  }

  draw() {
    const dpr = Math.min(2, devicePixelRatio), W = this.el.clientWidth, H = this.height;
    if (this.cv.width !== Math.round(W * dpr) || this.cv.height !== Math.round(H * dpr)) {
      this.cv.width = Math.round(W * dpr); this.cv.height = Math.round(H * dpr);
      this.cv.style.height = H + "px";
    }
    const g = this.g, c = this.clock;
    if (c.playing && !this.drag) this.track();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const w = W - GUTTER - 8;
    this.hoverLabel = null;
    // the detail strip moves under a still pointer, so recompute the hovered time every frame
    const hp = this.hoverPx;
    if (hp && hp.x >= GUTTER) {
      if (hp.y < this.ovH + 4) this.hoverT = c.t0 + ((hp.x - GUTTER) / w) * (c.t1 - c.t0);
      else { const [a, b] = this.detailRange(); this.hoverT = a + ((hp.x - GUTTER) / w) * (b - a); }
    }

    // ---------------- overview
    let y = 0;
    const ox = (t: number) => ((t - c.t0) / (c.t1 - c.t0)) * w;
    for (const l of this.shown) {
      const lh = l.overviewHeight ?? 0; if (!lh) continue;
      this.lane(l, { mode: "overview", t0: c.t0, t1: c.t1, now: c.t, x: ox, w, h: lh }, y);
      y += lh;
    }
    this.axis(c.t0, c.t1, ox, y, w);
    const [d0, d1] = this.detailRange();
    g.save(); g.translate(GUTTER, 0);
    g.fillStyle = "rgba(120,190,255,0.10)"; g.strokeStyle = "rgba(120,190,255,0.6)";
    const a = Math.max(0, ox(d0)), b = Math.min(w, Math.max(a + 2, ox(d1)));
    g.fillRect(a, 0, b - a, y); g.strokeRect(a + 0.5, 0.5, b - a - 1, y - 1);
    this.playhead(ox(c.t), y);
    if (this.hoverT !== null && this.drag === null) this.hover(ox, 0, y, w);
    g.restore();

    // ---------------- detail
    y += AXIS + 8;
    const top = y;
    const dx = (t: number) => ((t - d0) / (d1 - d0)) * w;
    for (const l of this.shown) {
      if (!l.height) continue;
      this.lane(l, { mode: "detail", t0: d0, t1: d1, now: c.t, x: dx, w, h: l.height }, y);
      y += l.height;
    }
    this.axis(d0, d1, dx, y, w);
    g.save(); g.translate(GUTTER, 0);
    this.playhead(dx(c.t), y, top);
    if (this.hoverT !== null && this.drag === null) this.hover(dx, top, y, w);
    g.restore();

    this.cv.style.cursor = hp && hp.x < GUTTER ? (this.laneAt(hp.y) ? "pointer" : "") : hp ? "crosshair" : "";
    const P = this.pinnedLane;
    if (P) tooltip.show("timeline", P.cx, P.cy, this.labelInfo(P.lane), { onClose: () => { this.lastClosed = { lane: P.lane, at: performance.now() }; this.pinnedLane = null; } });
  }

  /** What a lane's info shows: its description, load state, and its value at the playhead. */
  private labelInfo(l: Lane): TipContent {
    const rows: [string, string][] = [];
    const rs = l.resources ?? [];
    const pending = rs.filter((r) => r.state.status !== "ready");
    if (pending.length) rows.push(["data", pending.map((r) => `${r.label}: ${r.state.status === "loading" && r.state.progress ? `loading ${Math.round(r.state.progress * 100)}%` : r.state.status}`).join("<br>")]);
    const v = this.detailViews.get(l);
    if (l.tooltip && v && rs.some((r) => r.ready)) {
      try {
        const tip = l.tooltip(this.clock.t, v, v.h / 2);
        if (tip && typeof tip !== "string") { rows.push(["at playhead", `<b>${tip.title}</b> · ${fmtTime(this.clock.t, 2)}`]); rows.push(...(tip.rows ?? [])); }
        else if (tip) rows.push(["at playhead", tip]);
      } catch (e) { console.error(`lane info ${l.id}`, e); }
    }
    return { title: l.label, note: l.description, rows };
  }

  /** Over a lane's label: show the "?" that opens its info. */
  private laneTip(l: Lane, v: LaneView, y: number) {
    if (v.mode === "detail") this.detailViews.set(l, v);
    const hp = this.hoverPx;
    if (!hp || hp.y < y || hp.y >= y + v.h || hp.x >= GUTTER) return;
    this.hoverLabel = l;
  }

  private lane(l: Lane, v: LaneView, y: number) {
    const g = this.g;
    g.save();
    g.translate(0, y);
    g.fillStyle = "rgba(255,255,255,0.025)"; g.fillRect(GUTTER, 0, v.w, v.h - 1);
    g.fillStyle = "#8b97a8"; g.font = "11px Inter, system-ui, sans-serif"; g.textBaseline = "middle"; g.textAlign = "right";
    {
      // every lane has a button right of its name: ⚙ (settings, with its info) or ? (info)
      const hot = !!this.hoverPx && this.hoverPx.y >= y && this.hoverPx.y < y + v.h && this.hoverPx.x < GUTTER;
      if (hot) g.fillStyle = "#cfd8e3";
      g.fillText(l.label, GUTTER - GEAR_W - 6, v.h / 2);
      const cx = GUTTER - GEAR_W / 2 - 3, cy = v.h / 2;
      if (v.h < 9) { /* too thin for an icon; the name is still clickable */ }
      else if (l.settings) {
        g.fillStyle = hot ? "#e8eef6" : "#7f9ab8"; g.font = "13px system-ui, sans-serif"; g.textAlign = "center";
        g.fillText("⚙", cx, cy + 0.5);
      } else {
        const r = Math.min(5.5, v.h / 2 - 0.5);
        g.strokeStyle = hot ? "#e8eef6" : "#5f7590"; g.lineWidth = 1; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
        g.fillStyle = hot ? "#e8eef6" : "#7f9ab8"; g.font = `600 ${Math.max(7, Math.round(r * 1.6))}px Inter, system-ui, sans-serif`; g.textAlign = "center";
        g.fillText("?", cx, cy + 0.5);
      }
    }
    g.translate(GUTTER, 0);
    g.beginPath(); g.rect(0, 0, v.w, v.h); g.clip();
    const rs = l.resources ?? [];
    const notReady = rs.find((r) => r.state.status === "loading" || r.state.status === "idle");
    const failed = rs.find((r) => r.state.status === "error");
    const absent = rs.length && rs.every((r) => r.state.status === "absent");
    if (failed) this.note(v, `error: ${failed.state.error ?? ""}`, "#ff7a7a");
    else if (absent) this.note(v, rs.find((r) => r.absentNote)?.absentNote ?? "not recorded in this session", "#5d6878");
    else if (notReady && !rs.some((r) => r.ready)) this.shimmer(v, notReady);
    else { try { l.draw(g, v); } catch (e) { console.error(`lane ${l.id}`, e); } }
    g.restore();
    this.laneTip(l, v, y);
  }
  private shimmer(v: LaneView, r: Resource) {
    const g = this.g, ph = (performance.now() / 12) % 40;
    g.fillStyle = "rgba(120,170,230,0.06)";
    for (let x = -40 + ph; x < v.w + 40; x += 40) { g.beginPath(); g.moveTo(x, v.h); g.lineTo(x + 14, 0); g.lineTo(x + 28, 0); g.lineTo(x + 14, v.h); g.fill(); }
    const p = r.state.progress;
    this.note(v, `${r.detail ?? `loading ${r.label}`}${p && p < 1 ? ` · ${Math.round(p * 100)}%` : "…"}`, "#7f9ab8");
  }
  private note(v: LaneView, s: string, color: string) {
    const g = this.g;
    g.fillStyle = color; g.font = "10.5px Inter, system-ui, sans-serif"; g.textAlign = "left"; g.textBaseline = "middle";
    g.fillText(s, 8, v.h / 2);
  }
  private axis(t0: number, t1: number, x: (t: number) => number, y: number, w: number) {
    const g = this.g, span = t1 - t0;
    const steps = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
    const step = steps.find((s) => (s / span) * w > 70) ?? 3600;
    g.save(); g.translate(GUTTER, y);
    g.strokeStyle = "rgba(255,255,255,0.15)"; g.fillStyle = "#6f7b8c"; g.font = "10px Inter, system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "top";
    const digits = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;
    for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
      const px = Math.round(x(t)) + 0.5; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, 4); g.stroke();
      g.fillText(fmtTime(t, digits), px, 4);
    }
    g.restore();
  }
  private playhead(px: number, h: number, top = 0) {
    const g = this.g;
    g.strokeStyle = "#ffd36b"; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(px, top); g.lineTo(px, h); g.stroke(); g.lineWidth = 1;
  }
  private hover(x: (t: number) => number, top: number, bot: number, w: number) {
    const g = this.g, px = x(this.hoverT!);
    if (px < 0 || px > w) return;
    g.strokeStyle = "rgba(255,255,255,0.35)"; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(px, top); g.lineTo(px, bot); g.stroke(); g.setLineDash([]);
    g.fillStyle = "#cfd8e3"; g.font = "10px Inter, system-ui, sans-serif"; g.textAlign = px > w - 60 ? "right" : "left"; g.textBaseline = "top";
    g.fillText(fmtTime(this.hoverT!, 2), px + (px > w - 60 ? -4 : 4), top + 2);
  }
}
