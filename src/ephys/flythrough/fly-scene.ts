// The flythrough's geometry (ported from ephys-flythrough), built into a group so it can live in the
// shared stage: a translucent probe shank, electrode sites as a live heatmap, and one incoming line
// trace per channel that slides toward its electrode from behind as time approaches.
// Local units: 1 = 100 µm along the shank; depth runs along x (surface at −x, tip at +x).
import * as THREE from "three";
import { textSprite } from "../../scene3d/index";
import type { RawChannel } from "./raw-source";

export const LAT = 8;            // across-shank exaggeration
export const APPROACH = 40;      // depth (local units) covered by the lookahead window
export const RING = 4096;        // ring-buffer rows (µV values) on the GPU
export const NP = 2048;          // max points per incoming trace

// diverging colormap shared by JS and GLSL: negative = cyan/blue, positive = orange
export function divColor(x: number, out: number[]) {
  const a = Math.min(1, Math.abs(x)), k = 1 + 0.8 * a * a;
  if (x < 0) { out[0] = ((20 + 40 * a) / 255) * k; out[1] = ((22 + 170 * a) / 255) * k; out[2] = ((28 + 227 * a) / 255) * k; }
  else { out[0] = ((20 + 235 * a) / 255) * k; out[1] = ((22 + 120 * a) / 255) * k; out[2] = ((28 + 40 * a) / 255) * k; }
  return out;
}
const GLSL_DIV = `vec3 divColor(float x){ float a=min(1.0,abs(x)); float k=1.0+0.8*a*a;
  vec3 c = x<0.0 ? vec3(20.0+40.0*a, 22.0+170.0*a, 28.0+227.0*a) : vec3(20.0+235.0*a, 22.0+120.0*a, 28.0+40.0*a);
  return c/255.0*k; }`;

export type Geometry = {
  nch: number; siteX: Float32Array; siteY: Float32Array; ord: Float32Array; order: number[];
  X0: number; X1: number; HW: number; runs: { acr: string; x0: number; x1: number }[];
  /** local coordinates for a depth from the tip (µm) and a lateral position on the shank (µm) */
  xOfDepth: (relY: number) => number; yOfLateral: (relX: number) => number;
};

export function layout(ch: RawChannel[]): Geometry {
  // short shanks (e.g. 8 sites over 140 µm) are stretched along the shank to stay readable next to a
  // 3.8 mm Neuropixels; depths in µm are unchanged (xOfDepth maps them)
  const ys = ch.map((c) => c.y), ymax = Math.max(...ys), ymin = Math.min(...ys), k = Math.max(1, 1200 / Math.max(1, ymax - ymin)), span = ((ymax - ymin) * k) / 100;
  const xOf = (y: number) => ((ymax - y) * k) / 100 - span / 2;        // superficial at −x, tip at +x
  const xs = ch.map((c) => c.x), xmid = (Math.max(...xs) + Math.min(...xs)) / 2, lat = LAT * Math.min(k, 3);
  const siteX = Float32Array.from(ch, (c) => xOf(c.y)), siteY = Float32Array.from(ch, (c) => ((c.x - xmid) / 100) * lat);
  const order = ch.map((c) => c.index).sort((a, b) => ch[b].y - ch[a].y || ch[a].x - ch[b].x);
  const ord = new Float32Array(ch.length); order.forEach((c, j) => (ord[c] = j));
  const runs: Geometry["runs"] = [];
  for (const c of order) { const a = ch[c].beryl, x = siteX[c], last = runs.at(-1); if (last && last.acr === a) last.x1 = x; else runs.push({ acr: a, x0: x, x1: x }); }
  const width = Math.max(70, Math.max(...xs) - Math.min(...xs) + 22);
  return { nch: ch.length, siteX, siteY, ord, order, X0: xOf(ymax), X1: xOf(ymin), HW: ((width / 100) * lat) / 2, runs,
    xOfDepth: xOf, yOfLateral: (x) => ((x - xmid) / 100) * lat };
}

export class FlyGeometry {
  readonly group = new THREE.Group();
  private probeGroup = new THREE.Group();
  private timeGroup = new THREE.Group();
  ring = new Float32Array(0);
  ringTex: THREE.DataTexture | null = null;
  U = {
    uTex: { value: null as THREE.DataTexture | null }, uHeadF: { value: 0 }, uRows: { value: 1500 }, uLast: { value: -1 }, uMinRow: { value: 0 },
    uDz: { value: APPROACH / 1500 }, uScale: { value: 130 }, uAmp: { value: 0.9 }, uSign: { value: 1 }, uEvery: { value: 1 },
  };
  geo: Geometry | null = null;
  sites: THREE.InstancedMesh | null = null;
  shank: THREE.Mesh | null = null;
  private _c = [0, 0, 0];

  constructor(private renderer: THREE.WebGLRenderer, private regionColor: (acr: string) => string) {
    this.group.add(this.probeGroup, this.timeGroup);
  }

  build(ch: RawChannel[]) {
    this.probeGroup.traverse((o: any) => { o.geometry?.dispose?.(); o.material?.map?.dispose?.(); o.material?.dispose?.(); });
    this.probeGroup.clear();
    const g = (this.geo = layout(ch)), N = g.nch, { X0, X1, HW } = g;
    this.ringTex?.dispose();
    this.ring = new Float32Array(N * RING);
    const tex = new THREE.DataTexture(this.ring, N, RING, THREE.RedFormat, THREE.FloatType);
    tex.minFilter = tex.magFilter = THREE.NearestFilter; tex.needsUpdate = true;
    this.ringTex = tex; this.U.uTex.value = tex;
    this.renderer.initTexture(tex);

    // incoming traces: one polyline per channel
    const pos = new Float32Array(N * NP * 3), ck = new Float32Array(N * NP * 3), idx = new Uint32Array(N * (NP - 1) * 2);
    let q = 0;
    for (let c = 0; c < N; c++) for (let k = 0; k < NP; k++) {
      const v = c * NP + k;
      pos[v * 3] = g.siteX[c]; pos[v * 3 + 1] = g.siteY[c];
      ck[v * 3] = c; ck[v * 3 + 1] = k; ck[v * 3 + 2] = g.ord[c];
      if (k < NP - 1) { idx[q++] = v; idx[q++] = v + 1; }
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    lg.setAttribute("aCK", new THREE.BufferAttribute(ck, 3));
    lg.setIndex(new THREE.BufferAttribute(idx, 1));
    const mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms: this.U,
      vertexShader: `
        uniform highp sampler2D uTex; uniform float uHeadF, uRows, uLast, uMinRow, uDz, uScale, uAmp, uSign, uEvery;
        in vec3 aCK; out vec3 vColor; out float vValid;
        ${GLSL_DIV}
        void main(){
          float k = aCK.y, base = floor(uHeadF), r = base + k;
          bool ok = k <= uRows && r <= uLast && r >= uMinRow && mod(aCK.z, uEvery) < 0.5;
          float v = ok ? texelFetch(uTex, ivec2(int(aCK.x), int(mod(r, ${RING}.0))), 0).r : 0.0;
          float x = v / uScale;
          vec3 p = position;
          p.z = -max(k - (uHeadF - base), 0.0) * uDz;        // the row arriving "now" sits on the electrode (z = 0)
          p.y += uAmp * uSign * clamp(x, -2.5, 2.5);
          float far = clamp(k / uRows, 0.0, 1.0);
          vColor = (divColor(x) + vec3(0.10, 0.11, 0.13)) * (1.0 - 0.65 * far);
          vValid = ok ? 1.0 : 0.0;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: `
        in vec3 vColor; in float vValid; out vec4 fragColor;
        void main(){ if (vValid < 0.999) discard; fragColor = vec4(vColor, 1.0); }`,
    });
    const lines = new THREE.LineSegments(lg, mat); lines.frustumCulled = false;
    this.probeGroup.add(lines);

    // translucent shank (traces arriving from behind stay visible), outline, regions
    const s = new THREE.Shape(), L = X0 - 1.0, R = X1 + 0.2;
    s.moveTo(L, -HW); s.lineTo(R, -HW); s.lineTo(R + 2.4, 0); s.lineTo(R, HW); s.lineTo(L, HW); s.closePath();
    const sg = new THREE.ExtrudeGeometry(s, { depth: 0.24, bevelEnabled: false }); sg.translate(0, 0, -0.24);
    const shank = new THREE.Mesh(sg, new THREE.MeshStandardMaterial({ color: 0x5a6b80, metalness: 0.3, roughness: 0.4, transparent: true, opacity: 0.22, depthWrite: false }));
    shank.renderOrder = 2; this.probeGroup.add(shank); this.shank = shank;
    this.probeGroup.add(new THREE.LineSegments(new THREE.EdgesGeometry(sg), new THREE.LineBasicMaterial({ color: 0x6b7a8c, transparent: true, opacity: 0.7 })));
    for (const r of g.runs) {
      if (r.acr === "root" || r.acr === "void" || r.acr === "" || r.acr === "unknown") continue;   // nothing known to label
      const xa = r.x0 - 0.1, xb = r.x1 + 0.1, col = this.regionColor(r.acr);
      const b = new THREE.Mesh(new THREE.BoxGeometry(xb - xa, 0.3, 0.1), new THREE.MeshBasicMaterial({ color: col }));
      b.position.set((xa + xb) / 2, -HW - 0.35, 0); b.userData.beryl = r.acr; this.probeGroup.add(b);
      if (xb - xa > 1.0) { const sp = textSprite(r.acr, col, 0.9); sp.position.set((xa + xb) / 2, -HW - 1.2, 0); this.probeGroup.add(sp); }
    }
    const entry = textSprite("surface", "#8592a3", 0.6); entry.position.set(X0 - 1.0, -HW - 2.0, 0); this.probeGroup.add(entry);
    const tip = textSprite("tip", "#8592a3", 0.6); tip.position.set(X1 + 2.6, -0.9, 0); this.probeGroup.add(tip);

    // electrode sites
    const sites = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), N);
    sites.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3);
    sites.renderOrder = 3;
    const m = new THREE.Matrix4();
    for (let c = 0; c < N; c++) { m.makeScale(0.17, (12 / 100) * LAT, 0.05); m.setPosition(g.siteX[c], g.siteY[c], 0.03); sites.setMatrixAt(c, m); }
    this.sites = sites; this.probeGroup.add(sites);
  }

  timeLabels(winMs: number) {
    this.timeGroup.traverse((o: any) => { o.geometry?.dispose?.(); o.material?.map?.dispose?.(); o.material?.dispose?.(); });
    this.timeGroup.clear();
    if (!this.geo) return;
    const { X0, HW } = this.geo;
    const step = winMs <= 10 ? 2 : winMs <= 25 ? 5 : winMs <= 50 ? 10 : winMs <= 100 ? 20 : winMs <= 250 ? 50 : 100;
    for (let t = 0; t <= winMs + 1e-6; t += step) {
      const z = (-t / winMs) * APPROACH;
      const s = textSprite(t === 0 ? "now" : `+${t} ms`, "#8592a3", 0.6); s.position.set(X0 - 2.2, HW + 0.4, z); this.timeGroup.add(s);
      const lg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(X0 - 1.2, -HW, z), new THREE.Vector3(X0 - 1.2, HW, z)]);
      this.timeGroup.add(new THREE.Line(lg, new THREE.LineBasicMaterial({ color: 0x3a4552 })));
    }
  }

  clearRing() { this.ring.fill(0); if (this.ringTex) this.ringTex.needsUpdate = true; }

  /** Upload rows r0..r0+n-1 (absolute row indices) from the CPU mirror to the GPU. */
  uploadRows(r0: number, n: number) {
    if (!this.ringTex || !this.geo || n <= 0) return;
    const N = this.geo.nch;
    let done = 0;
    while (done < n) {
      const rr = (r0 + done) % RING, m = Math.min(n - done, RING - rr);
      const src = new THREE.DataTexture(this.ring.subarray(rr * N, (rr + m) * N), N, m, THREE.RedFormat, THREE.FloatType);
      this.renderer.copyTextureToTexture(src, this.ringTex, null, new THREE.Vector2(0, rr));
      done += m;
    }
  }

  setSiteValues(live: Float32Array, scale: number) {
    if (!this.sites) return;
    const c3 = this._c;
    for (let c = 0; c < live.length; c++) {
      divColor(live[c] / scale, c3);
      this.sites.instanceColor!.setXYZ(c, c3[0] * 1.5 + 0.04, c3[1] * 1.5 + 0.04, c3[2] * 1.5 + 0.04);
    }
    this.sites.instanceColor!.needsUpdate = true;
  }
}
