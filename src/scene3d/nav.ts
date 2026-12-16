// Camera navigation that follows the pointer:
//   drag (left button / one finger)      pan: the point you grab stays under the pointer
//   wheel / trackpad pinch / two fingers  zoom toward the point under the pointer
//   right-drag, or Shift/Alt/Ctrl + drag  rotate around the point you grab (no roll)
//   double-click                          glide to centre the view on that point
// The camera always looks at `target`; rotating and zooming move camera and target together.
import * as THREE from "three";

export type PickFn = (ndc: THREE.Vector2) => THREE.Vector3 | null;

type Drag = {
  mode: "pan" | "rotate"; id: number; x: number; y: number;
  /** pan: the grabbed point and the plane (through it, facing the camera) it slides in */
  grab: THREE.Vector3; plane: THREE.Plane;
  /** rotate: the pivot */
  pivot: THREE.Vector3;
};

export class NavControls {
  readonly target = new THREE.Vector3();
  enabled = true;
  /** called when the user starts interacting (e.g. to cancel an animated camera move) */
  onStart: (() => void) | null = null;
  private ac = new AbortController();
  /** remove every listener */
  dispose() { this.ac.abort(); }
  /** radians of rotation per pixel dragged */
  rotateSpeed = 0.005;
  /** wheel sensitivity (zoom factor per wheel delta unit) */
  zoomSpeed = 0.0015;
  minDistance = 0.05;
  maxDistance = 1500;
  private drag: Drag | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private pinch: { d: number; mid: THREE.Vector2 } | null = null;
  private ray = new THREE.Raycaster();
  private glide: { from: THREE.Vector3; to: THREE.Vector3; fromPos: THREE.Vector3; toPos: THREE.Vector3; k: number } | null = null;

  constructor(readonly camera: THREE.PerspectiveCamera, readonly dom: HTMLElement, private pick: PickFn) {
    dom.style.touchAction = "none";
    const signal = this.ac.signal;
    dom.addEventListener("contextmenu", (e) => e.preventDefault(), { signal });
    dom.addEventListener("pointerdown", (e) => this.down(e), { signal });
    window.addEventListener("pointermove", (e) => this.move(e), { signal });
    window.addEventListener("pointerup", (e) => this.up(e), { signal });
    window.addEventListener("pointercancel", (e) => this.up(e), { signal });
    dom.addEventListener("wheel", (e) => this.wheel(e), { passive: false, signal });
    dom.addEventListener("dblclick", (e) => this.dbl(e), { signal });
  }

  /** Keep the camera aimed at the target; advance any glide. Call once per frame with elapsed seconds. */
  update(dt = 1 / 60) {
    if (this.glide) {
      const G = this.glide; G.k = Math.min(1, G.k + dt / 0.6);
      const e = 1 - Math.pow(1 - G.k, 3);
      this.target.lerpVectors(G.from, G.to, e); this.camera.position.lerpVectors(G.fromPos, G.toPos, e);
      if (G.k >= 1) this.glide = null;
    }
    this.camera.lookAt(this.target);
  }

  // ------------------------------------------------------------------ helpers
  private ndc(x: number, y: number) {
    const r = this.dom.getBoundingClientRect();
    return new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
  }
  /** The scene point under (x, y), or the point on that ray at the target's depth. */
  private pointAt(x: number, y: number): THREE.Vector3 {
    const n = this.ndc(x, y);
    const hit = this.pick(n);
    if (hit) return hit;
    this.ray.setFromCamera(n, this.camera);
    const fwd = this.camera.getWorldDirection(new THREE.Vector3());
    const depth = this.target.clone().sub(this.camera.position).dot(fwd);
    const cos = Math.max(0.2, this.ray.ray.direction.dot(fwd));
    return this.ray.ray.at(depth / cos, new THREE.Vector3());
  }
  private start() { this.glide = null; this.onStart?.(); }

  // ------------------------------------------------------------------ pointer
  private down(e: PointerEvent) {
    if (!this.enabled) return;
    if (e.pointerType === "touch") {
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size === 2) { this.drag = null; this.pinch = this.pinchState(); this.start(); return; }
    }
    const rotate = e.button === 2 || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey;
    if (e.button !== 0 && e.button !== 2) return;
    const p = this.pointAt(e.clientX, e.clientY);
    const fwd = this.camera.getWorldDirection(new THREE.Vector3());
    this.drag = {
      mode: rotate ? "rotate" : "pan", id: e.pointerId, x: e.clientX, y: e.clientY,
      grab: p, plane: new THREE.Plane().setFromNormalAndCoplanarPoint(fwd, p), pivot: p,
    };
    this.dom.style.cursor = rotate ? "move" : "grabbing";
    this.start();
  }
  private move(e: PointerEvent) {
    if (e.pointerType === "touch" && this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && this.touches.size === 2) { this.applyPinch(); return; }
    }
    const D = this.drag; if (!D || e.pointerId !== D.id) return;
    if (D.mode === "pan") {
      // slide camera + target so the grabbed point stays under the pointer
      this.ray.setFromCamera(this.ndc(e.clientX, e.clientY), this.camera);
      const q = this.ray.ray.intersectPlane(D.plane, new THREE.Vector3());
      if (q) { const delta = D.grab.clone().sub(q); this.camera.position.add(delta); this.target.add(delta); this.camera.lookAt(this.target); }
    } else {
      const dx = e.clientX - D.x, dy = e.clientY - D.y;
      D.x = e.clientX; D.y = e.clientY;
      this.rotateAround(D.pivot, -dx * this.rotateSpeed, -dy * this.rotateSpeed);
    }
  }
  private up(e: PointerEvent) {
    this.touches.delete(e.pointerId);
    if (this.touches.size < 2) this.pinch = null;
    if (this.drag && e.pointerId === this.drag.id) { this.drag = null; this.dom.style.cursor = ""; }
  }

  /** Orbit camera and target around `pivot`: yaw about world up, pitch about the camera's right axis. */
  rotateAround(pivot: THREE.Vector3, yaw: number, pitch: number) {
    const cam = this.camera, up = new THREE.Vector3(0, 1, 0);
    const fwd = this.target.clone().sub(cam.position).normalize();
    // keep the view from flipping over the poles
    const el = Math.asin(THREE.MathUtils.clamp(fwd.y, -1, 1));
    const lim = THREE.MathUtils.degToRad(87);
    pitch = THREE.MathUtils.clamp(el + pitch, -lim, lim) - el;
    const right = fwd.clone().cross(up).normalize();
    const q = new THREE.Quaternion().setFromAxisAngle(up, yaw).multiply(new THREE.Quaternion().setFromAxisAngle(right, pitch));
    for (const v of [cam.position, this.target]) v.sub(pivot).applyQuaternion(q).add(pivot);
    cam.lookAt(this.target);
  }

  // ------------------------------------------------------------------ zoom
  /** Move camera and target toward (factor < 1) or away from (> 1) the world point `p`. */
  zoomAt(p: THREE.Vector3, factor: number) {
    const cam = this.camera, d = cam.position.distanceTo(p);
    const nd = THREE.MathUtils.clamp(d * factor, this.minDistance, this.maxDistance);
    const f = nd / Math.max(1e-6, d);
    cam.position.sub(p).multiplyScalar(f).add(p);
    this.target.sub(p).multiplyScalar(f).add(p);
    cam.lookAt(this.target);
  }
  private wheel(e: WheelEvent) {
    if (!this.enabled) return;
    e.preventDefault();
    this.start();
    // line/page deltas → pixels; trackpad pinch arrives as ctrl+wheel with small deltas
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const amount = e.deltaY * k * (e.ctrlKey ? 4 : 1);
    this.zoomAt(this.pointAt(e.clientX, e.clientY), Math.exp(amount * this.zoomSpeed));
  }
  private pinchState() {
    const [a, b] = [...this.touches.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), mid: new THREE.Vector2((a.x + b.x) / 2, (a.y + b.y) / 2) };
  }
  private applyPinch() {
    const P = this.pinch!, now = this.pinchState();
    // pan with the midpoint, zoom with the spread
    const from = this.pointAt(P.mid.x, P.mid.y);
    const fwd = this.camera.getWorldDirection(new THREE.Vector3());
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(fwd, from);
    this.ray.setFromCamera(this.ndc(now.mid.x, now.mid.y), this.camera);
    const q = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (q) { const delta = from.clone().sub(q); this.camera.position.add(delta); this.target.add(delta); }
    if (now.d > 0 && P.d > 0) this.zoomAt(this.pointAt(now.mid.x, now.mid.y), P.d / now.d);
    this.pinch = now;
  }

  // ------------------------------------------------------------------ double-click: centre on a point
  private dbl(e: MouseEvent) {
    if (!this.enabled) return;
    const hit = this.pick(this.ndc(e.clientX, e.clientY)); if (!hit) return;
    this.start();
    const offset = this.camera.position.clone().sub(this.target);
    this.glide = { from: this.target.clone(), to: hit.clone(), fromPos: this.camera.position.clone(), toPos: hit.clone().add(offset), k: 0 };
  }
}
