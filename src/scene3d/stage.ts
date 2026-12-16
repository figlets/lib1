// The stage's services on top of a react-three-fiber scene: camera controls, fly-to, hover info
// with "?" markers, loading spinners, imperative layers and the audio listener. r3f owns the
// renderer, scene, camera and the render loop; <Scene3D> runs Stage.frame() inside the shared
// clock's frame, so the 3D, the timeline and the plots all see the same time.
import * as THREE from "three";
import { Clock, type FrameContext, type Resource } from "../core/index";
import { AudioBus } from "../audio/index";
import { tooltip, type TipContent } from "../layout/index";
import { NavControls } from "./nav";

/** The shared frame, plus the stage (passed to layers). */
export type StageFrame = FrameContext & { stage: Stage };
/** Passed to hover handlers: the hit, plus the current frame so content can reflect clock time. */
export type HoverInfo = { hit: THREE.Intersection; frame: StageFrame };
export type HoverOptions = {
  /** outline the object while hovered (default true) */
  highlight?: boolean;
  /** a higher priority wins over a nearer object (e.g. a point inside a transparent shell) */
  priority?: number;
  /** show a "?" marker above it when the pointer is near (default: same as highlight) */
  marker?: boolean;
};
type Hover = {
  obj: THREE.Object3D; fn: (h: HoverInfo) => TipContent | null; highlight: boolean; priority: number;
  marker: boolean; anchor?: THREE.Vector3; el?: HTMLButtonElement;
};

/**
 * An imperative piece of the scene (procedural apparatus, a brain, probes, a video screen). Use it
 * when building in three.js directly is simpler than JSX; mount it with <StageLayer layer={…}/>.
 */
export interface Layer {
  readonly id: string;
  readonly label: string;
  /** root object added to the scene (optional: some layers only make sound) */
  object?: THREE.Object3D;
  /** data this layer depends on; a spinner floats at `anchor` while it loads */
  resources?: Resource[];
  anchor?: () => THREE.Vector3;
  /** override for "is this layer waiting for data right now" (default: any resource still loading) */
  busy?: () => boolean;
  attach?(stage: Stage): void;
  detach?(stage: Stage): void;
  update?(f: StageFrame): void;
  /** called after a seek so the layer can drop stale state */
  onSeek?(t: number): void;
  visible?: boolean;
}

/** A named camera position ("1", "2", … keys fly there). */
export type CameraView = { pos: THREE.Vector3; target: THREE.Vector3; label: string };

function spinnerTexture() {
  const cv = document.createElement("canvas"); cv.width = cv.height = 128;
  const g = cv.getContext("2d")!;
  g.lineCap = "round";
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    g.strokeStyle = `rgba(160,210,255,${0.15 + 0.85 * (i / 11)})`; g.lineWidth = 9;
    g.beginPath(); g.moveTo(64 + Math.cos(a) * 30, 64 + Math.sin(a) * 30); g.lineTo(64 + Math.cos(a) * 52, 64 + Math.sin(a) * 52); g.stroke();
  }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Stage {
  readonly controls: NavControls;
  readonly layers: Layer[] = [];
  private spinners = new Map<Layer, THREE.Sprite>();
  private spinTex = spinnerTexture();
  private fly: { from: THREE.Vector3; to: THREE.Vector3; tFrom: THREE.Vector3; tTo: THREE.Vector3; k: number; dur: number } | null = null;
  private hovers: Hover[] = [];
  private pointer: { x: number; y: number; cx: number; cy: number } | null = null;
  private dragging = false;
  /** used for hover/click picking; adjust params.Points/Line thresholds to the scene's scale */
  readonly ray = (() => { const r = new THREE.Raycaster(); r.params.Line = { threshold: 0.05 }; r.params.Points = { threshold: 0.01 }; return r; })();
  private hovered: Hover | null = null;
  private outline: THREE.BoxHelper | null = null;
  private down: { x: number; y: number; at: number; hv: Hover | null; hit: THREE.Intersection | null } | null = null;
  private pinned: { hv: Hover; hit: THREE.Intersection; cx: number; cy: number } | null = null;
  private lastClosed: { hv: Hover; at: number } | null = null;
  private ac = new AbortController();
  private markerLayer: HTMLDivElement;
  private mp: { cx: number; cy: number } | null = null;
  /** pointer distance (px) within which markers fade in */
  markerRadius = 150;
  readonly canvas: HTMLCanvasElement;

  constructor(
    readonly gl: THREE.WebGLRenderer,
    readonly scene: THREE.Scene,
    readonly camera: THREE.PerspectiveCamera,
    readonly audio: AudioBus = new AudioBus(),
    /** the shared clock (layers read and seek it) */
    readonly clock: Clock = new Clock(),
  ) {
    const canvas = (this.canvas = gl.domElement);
    this.controls = new NavControls(camera, canvas, (ndc) => this.pickPoint(ndc));
    this.controls.onStart = () => { this.fly = null; };
    const signal = this.ac.signal;
    const ndc = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * 2 - 1, y: -((e.clientY - r.top) / r.height) * 2 + 1 };
    };
    canvas.addEventListener("pointermove", (e) => { this.pointer = { ...ndc(e), cx: e.clientX, cy: e.clientY }; }, { signal });
    canvas.addEventListener("pointerleave", () => { this.pointer = null; }, { signal });
    canvas.addEventListener("pointerdown", (e) => {
      this.dragging = true;
      // remember what was under the pointer now: hover is suspended while the button is held
      const p = ndc(e), picked = this.pick(p.x, p.y);
      this.down = { x: e.clientX, y: e.clientY, at: performance.now(), hv: picked?.hv ?? null, hit: picked?.hit ?? null };
    }, { signal });
    window.addEventListener("pointerup", (e) => {
      this.dragging = false;
      const d = this.down; this.down = null;
      if (!d || e.target !== canvas || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;   // a drag, not a click
      if (!d.hv || !d.hit) return;
      // clicking the object whose info was just open toggles it closed
      if (this.lastClosed && this.lastClosed.hv === d.hv && this.lastClosed.at >= d.at - 1) return;
      this.pinned = { hv: d.hv, hit: d.hit, cx: e.clientX, cy: e.clientY };
    }, { signal });
    window.addEventListener("pointermove", (e) => {
      const r = canvas.getBoundingClientRect();
      this.mp = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom ? { cx: e.clientX, cy: e.clientY } : null;
    }, { signal });
    this.markerLayer = document.createElement("div"); this.markerLayer.className = "fg-markers";
    document.body.appendChild(this.markerLayer);
  }

  /** the WebGL renderer (alias of gl) */
  get renderer() { return this.gl; }

  dispose() {
    this.ac.abort();
    this.controls.dispose();
    for (const l of [...this.layers]) this.remove(l);
    this.markerLayer.remove();
    this.setHovered(null);
    if (this.pinned) tooltip.close();
  }

  // ------------------------------------------------------------------ layers
  add(layer: Layer) {
    this.layers.push(layer);
    if (layer.object) this.scene.add(layer.object);
    layer.attach?.(this);
    if ((layer.resources?.length || layer.busy) && layer.anchor) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.spinTex, transparent: true, depthTest: false, depthWrite: false }));
      sp.renderOrder = 999; sp.visible = false;
      this.scene.add(sp); this.spinners.set(layer, sp);
    }
    return layer;
  }
  remove(layer: Layer) {
    const i = this.layers.indexOf(layer); if (i < 0) return;
    this.layers.splice(i, 1);
    layer.detach?.(this);
    if (layer.object) { this.scene.remove(layer.object); this.unhoverWithin(layer.object); }
    const sp = this.spinners.get(layer);
    if (sp) { this.scene.remove(sp); sp.material.dispose(); this.spinners.delete(layer); }
  }
  /** called after a seek (by <Scene3D>) */
  seeked(t: number) { for (const l of this.layers) l.onSeek?.(t); }

  // ------------------------------------------------------------------ hover info
  /**
   * Give `obj` (and its descendants) an info tooltip. Hovering outlines it; clicking pins the
   * tooltip, and `fn` then runs every frame so the content tracks the clock. Returns an unregister.
   */
  hoverable(obj: THREE.Object3D, fn: (h: HoverInfo) => TipContent | null, o: HoverOptions | boolean = {}, priority = 0, marker?: boolean) {
    // (obj, fn, highlight, priority, marker) is also accepted, as in session-stage
    const opt: HoverOptions = typeof o === "boolean" ? { highlight: o, priority, marker } : o;
    const highlight = opt.highlight ?? true;
    const h: Hover = { obj, fn, highlight, priority: opt.priority ?? 0, marker: opt.marker ?? highlight };
    this.hovers.push(h);
    return () => this.dropHover(h);
  }
  private dropHover(h: Hover) {
    this.hovers = this.hovers.filter((x) => x !== h);
    h.el?.remove();
    if (this.hovered === h) this.setHovered(null);
    if (this.pinned?.hv === h) { this.pinned = null; tooltip.close(); }
  }
  private unhoverWithin(root: THREE.Object3D) {
    for (const h of [...this.hovers]) { let o: THREE.Object3D | null = h.obj; while (o && o !== root) o = o.parent; if (o) this.dropHover(h); }
  }

  private updateMarkers() {
    const r = this.canvas.getBoundingClientRect(), p = this.mp, R = this.markerRadius;
    const cands: { h: Hover; x: number; y: number; d: number }[] = [];
    const v = new THREE.Vector3();
    const hide = (el: HTMLElement) => { el.style.opacity = "0"; el.style.pointerEvents = "none"; };
    for (const h of this.hovers) {
      if (!h.marker) continue;
      if (!h.el) {
        const el = (h.el = document.createElement("button")); el.className = "fg-mark"; el.textContent = "?";
        el.addEventListener("pointerdown", (e) => e.stopPropagation());
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          const hit = { point: h.anchor!.clone(), object: h.obj, distance: 0 } as THREE.Intersection;
          tooltip.close();
          this.pinned = { hv: h, hit, cx: e.clientX, cy: e.clientY };
        });
        this.markerLayer.appendChild(el);
      }
      let shown = true; for (let o: THREE.Object3D | null = h.obj; o; o = o.parent) if (!o.visible) { shown = false; break; }
      if (!shown || !p || this.dragging || this.fly) { hide(h.el); continue; }
      if (!h.anchor) {
        const b = new THREE.Box3().setFromObject(h.obj);
        if (b.isEmpty()) continue;
        h.anchor = new THREE.Vector3((b.min.x + b.max.x) / 2, b.max.y + (b.max.y - b.min.y) * 0.04, (b.min.z + b.max.z) / 2);
      }
      v.copy(h.anchor).project(this.camera);
      if (v.z > 1 || Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1) { hide(h.el); continue; }
      const x = r.left + ((v.x + 1) / 2) * r.width, y = r.top + ((1 - v.y) / 2) * r.height;
      cands.push({ h, x, y, d: Math.hypot(x - p.cx, y - p.cy) });
    }
    // nearest first; skip markers that would overlap one already shown
    cands.sort((a, b) => a.d - b.d);
    const shown: { x: number; y: number }[] = [];
    for (const c of cands) {
      const el = c.h.el!;
      const o = Math.max(0, Math.min(1, (R - c.d) / (R * 0.45)));
      const clash = shown.some((s) => Math.hypot(s.x - c.x, s.y - c.y) < 22);
      const vis = o > 0.02 && !clash && this.pinned?.hv !== c.h;
      el.style.opacity = vis ? String(o) : "0";
      el.style.pointerEvents = vis && o > 0.3 ? "auto" : "none";
      el.style.transform = `translate(${c.x - 9}px, ${c.y - 9}px)`;
      if (vis) shown.push(c);
    }
  }

  private updateHover(f: StageFrame) {
    const P = this.pinned;
    if (P) {
      const content = P.hv.fn({ hit: P.hit, frame: f });
      if (content) tooltip.show("scene", P.cx, P.cy, content, { onClose: () => { this.lastClosed = { hv: P.hv, at: performance.now() }; this.pinned = null; } });
    }
    const p = this.pointer;
    if (!p || this.dragging || this.fly) { this.setHovered(null); return; }
    const picked = this.pick(p.x, p.y);
    this.setHovered(picked?.hv ?? null);
    if (picked) this.canvas.style.cursor = "pointer";
  }

  /** The info-bearing object under normalized device coords (x, y), if any. */
  private pick(x: number, y: number): { hv: Hover; hit: THREE.Intersection } | null {
    this.ray.setFromCamera(new THREE.Vector2(x, y), this.camera);
    const objs = this.hovers.filter((h) => h.obj.visible).map((h) => h.obj);
    let best: { hv: Hover; hit: THREE.Intersection } | null = null;
    for (const hit of this.ray.intersectObjects(objs, true)) {
      if (!hit.object.visible || (hit.object as THREE.Sprite).isSprite) continue;
      let o: THREE.Object3D | null = hit.object, hv: Hover | undefined;
      while (o && !(hv = this.hovers.find((h) => h.obj === o))) o = o.parent;
      if (hv && (!best || hv.priority > best.hv.priority)) best = { hv, hit };
    }
    return best;
  }
  private setHovered(h: Hover | null) {
    if (h === this.hovered) { if (h && this.outline) this.outline.update(); return; }
    this.hovered = h;
    if (this.outline) { this.scene.remove(this.outline); this.outline.dispose(); this.outline = null; }
    this.canvas.style.cursor = "";
    if (h?.highlight) {
      this.outline = new THREE.BoxHelper(h.obj, 0x7fb2ff);
      const m = this.outline.material as THREE.LineBasicMaterial; m.transparent = true; m.opacity = 0.45;
      this.scene.add(this.outline);
    }
  }

  private pickRay = new THREE.Raycaster();
  /** First visible mesh surface under normalized device coords (lines, points and sprites are skipped). */
  pickPoint(ndc: THREE.Vector2): THREE.Vector3 | null {
    const meshes: THREE.Object3D[] = [];
    this.scene.traverseVisible((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o); });
    this.pickRay.setFromCamera(ndc, this.camera);
    const hit = this.pickRay.intersectObjects(meshes, false)[0];
    return hit ? hit.point.clone() : null;
  }

  // ------------------------------------------------------------------ camera
  /** Smoothly move the camera to look at `target` from `position`. */
  flyTo(position: THREE.Vector3, target: THREE.Vector3, dur = 1.2) {
    this.fly = { from: this.camera.position.clone(), to: position.clone(), tFrom: this.controls.target.clone(), tTo: target.clone(), k: 0, dur };
  }
  /** Jump (no animation). */
  setView(position: THREE.Vector3, target: THREE.Vector3) {
    this.fly = null;
    this.camera.position.copy(position); this.controls.target.copy(target); this.camera.lookAt(target);
  }

  // ------------------------------------------------------------------ frame
  /** One frame of the shared clock (f.dt is real seconds since the last frame; ms the frame's timestamp). */
  frame(f: FrameContext, ms: number) {
    const wallDt = f.dt;
    const sf: StageFrame = { ...f, stage: this };
    if (this.fly) {
      const F = this.fly; F.k = Math.min(1, F.k + wallDt / F.dur);
      const e = F.k < 0.5 ? 4 * F.k ** 3 : 1 - (-2 * F.k + 2) ** 3 / 2;
      this.camera.position.lerpVectors(F.from, F.to, e); this.controls.target.lerpVectors(F.tFrom, F.tTo, e);
      if (F.k >= 1) this.fly = null;
    }
    this.controls.update(wallDt);
    for (const l of this.layers) {
      if (l.object) l.object.visible = l.visible !== false;
      if (l.visible === false) continue;
      try { l.update?.(sf); } catch (e) { console.error(`layer ${l.id}`, e); }
    }
    this.updateHover(sf);
    this.updateMarkers();
    for (const [l, sp] of this.spinners) {
      const busy = l.visible !== false && (l.busy ? l.busy() : l.resources!.some((r) => r.state.status === "loading" || r.state.status === "idle"));
      sp.visible = busy;
      if (busy) {
        sp.position.copy(l.anchor!());
        const s = sp.position.distanceTo(this.camera.position) * 0.05;
        sp.scale.set(s, s, 1);
        sp.material.rotation = -ms / 150;
      }
    }
    this.audio.updateListener(this.camera);
    return sf;
  }
}
