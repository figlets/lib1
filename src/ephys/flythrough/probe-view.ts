// Probe view: the chosen probes stood upright beside the rig, side by side (surface on top, tip at
// the bottom), seen face-on, with time flowing toward them. What arrives is configurable:
//   spikes       every shown unit's spikes fly in from behind and land at the unit's position on
//                the shank at "now" (cheap: from the spike chunks)
//   raw voltage  every channel's raw AP trace slides in and lands on its electrode (streams the
//                raw file; holds the shared clock while data is on its way at ≤ 1×)
// The layout comes from the processed file's channel positions, so the view works without raw data.
import * as THREE from "three";
import { GrainSynth, shown, ViewTest } from "../../audio/index";
import { Settings, type SettingSpec } from "../../core/index";
import { textSprite, type StageFrame as FrameContext, type Layer, type Stage } from "../../scene3d/index";
import { type TipContent, type TipAction, type QuickToggle } from "../../layout/index";
import type { ChunkedSpikes } from "../spikes";
import { FlyGeometry, RING, NP, APPROACH } from "./fly-scene";
import { FlyAudio, type Shape, type Carrier, type Timbre } from "./fly-audio";
import { RawProbeSource, type RawChannel, type SignalSpec } from "./raw-source";
import type { Probes, Units } from "../ephys";
import { unitColor, type UnitView } from "../unit-view";

export const FLY_POS = new THREE.Vector3(38, 6, -8);
export const FLY_SCALE = 0.6;
/** spacing between probe panels (world units, along x) */
export const PANEL_GAP = 18;
const MAX_HOLD_RATE = 1;
const MAX_SPIKES = 40000;

export type ProbeViewV = {
  showSpikes: boolean; showRaw: boolean; windowMs: string; spikeSize: number; spikeColor: "unit" | "shared";
  hp: string; car: boolean; scale: number; traceHeight: number; every: string; voice: string;
};

const VOICES: Record<string, { label: string; shape: Shape; carrier: Carrier; timbre: Timbre }> = {
  "depth-pure": { label: "Pitch by depth", shape: "raw", carrier: "depth", timbre: "sine" },
  "depth-organ": { label: "Pitch by depth · organ", shape: "raw", carrier: "depth", timbre: "organ" },
  "depth-bells": { label: "Pitch by depth · bells", shape: "raw", carrier: "depth", timbre: "fm" },
  "depth-columns": { label: "Pitch by depth · 4 instruments", shape: "raw", carrier: "depth", timbre: "column" },
  "screen-pure": { label: "Pitch by screen position", shape: "raw", carrier: "visible", timbre: "sine" },
  "raw": { label: "Raw signal (unprocessed)", shape: "raw", carrier: "none", timbre: "sine" },
  "raw-sharp": { label: "Raw signal, sharpened", shape: "deriv", carrier: "none", timbre: "sine" },
};

// Spikes and unit marks are flat discs lying in the panel plane (local xy, normal +z), drawn as
// instanced quads: they foreshorten with the panel when it is seen at an angle, like marks printed on
// it. Incoming spikes travel toward the face as discs parallel to it; on arrival (iAge 0 → 1) the disc
// sits on the panel at the unit's position and fades out.
const discVS = `
attribute vec3 iOffset; attribute vec3 iColor; attribute float iSize; attribute float iAge;
varying vec3 vColor; varying float vAlpha; varying vec2 vUv;
void main(){ vUv = position.xy * 2.0; vColor = iColor;
  vAlpha = iAge < 0.0 ? 0.9 : 0.95 * (1.0 - iAge);
  vec3 p = iOffset + vec3(position.xy * iSize, 0.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`;
const spikeFS = `
varying vec3 vColor; varying float vAlpha; varying vec2 vUv;
void main(){ float r = length(vUv), w = fwidth(r);
  float a = 1.0 - smoothstep(1.0 - w, 1.0, r); if (a <= 0.0) discard;
  gl_FragColor = vec4(vColor, a * vAlpha); }`;
// unit positions on the panel face: thin outlined circles in the unit's colour
const unitMarkFS = `
varying vec3 vColor; varying vec2 vUv;
void main(){ float r = length(vUv), w = fwidth(r);
  float ring = smoothstep(0.78 - w, 0.78, r) * (1.0 - smoothstep(1.0 - w, 1.0, r)); if (ring <= 0.0) discard;
  gl_FragColor = vec4(vColor, 0.5 * ring); }`;
/** instanced unit quads; attributes iOffset/iColor/iSize/iAge with room for `n` instances */
function discGeometry(n: number) {
  const g = new THREE.InstancedBufferGeometry();
  const q = new THREE.PlaneGeometry(1, 1);
  g.index = q.index; g.setAttribute("position", q.getAttribute("position"));
  g.setAttribute("iOffset", new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute("iColor", new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute("iSize", new THREE.InstancedBufferAttribute(new Float32Array(n), 1));
  g.setAttribute("iAge", new THREE.InstancedBufferAttribute(new Float32Array(n), 1));
  g.instanceCount = 0;
  return g;
}
const discMaterial = (fs: string) => new THREE.ShaderMaterial({ vertexShader: discVS, fragmentShader: fs, transparent: true, depthWrite: false, side: THREE.DoubleSide });

/** Shared by the panels: data sources, settings, stage. */
type Ctx = {
  stage: Stage; settings: Settings<ProbeViewV>; probes: Probes; units: Units; spikes: ChunkedSpikes; view: UnitView;
  regionColor: (acr: string) => string; rawFor: (probe: string) => RawProbeSource; grains: GrainSynth; signal: SignalSpec; probeLabel: (probe: string) => string;
  winMs: () => number; rawWinMs: () => number; spikesSoundElsewhere: () => boolean; spikesStatus: () => string | null; unitActions: (u: number) => TipAction[];
};

/** One probe's panel: its shank, unit markers, incoming spikes and (optionally) raw voltage. */
class ProbePanel {
  readonly object = new THREE.Group();
  readonly fly: FlyGeometry;
  readonly raw: RawProbeSource;
  private audio: FlyAudio;
  private d = 1;
  private P = { head: 0, last: -1, prevRow: -1 };
  private live = new Float32Array(0);
  siteWorld: THREE.Vector3[] = [];
  private colOf = new Int32Array(0);
  private status: THREE.Sprite;
  private statusText = "";
  readonly link: THREE.Line;
  readonly pick = new THREE.Group();
  holding = false;
  private spikePts: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private unitMarks: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private marksKey = "";
  private unitXY = new Float32Array(0);
  private unitRGB = new Float32Array(0);
  private tmpC = new THREE.Color();
  private viewTest = new ViewTest();
  private label: THREE.Sprite;

  constructor(readonly probe: string, private c: Ctx) {
    this.raw = c.rawFor(probe);
    this.fly = new FlyGeometry(c.stage.renderer, c.regionColor);
    const g = this.fly.group;
    g.rotation.z = -Math.PI / 2; g.scale.setScalar(FLY_SCALE);
    this.object.add(g);
    this.status = textSprite(" ", "#9fb3c8", 1); this.object.add(this.status);
    this.label = textSprite(probe, "#9fd8b5", 1.2); this.object.add(this.label);   // the app's longer label is on its toggle and in its info
    this.link = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
      new THREE.LineDashedMaterial({ color: "#7fb2ff", dashSize: 0.8, gapSize: 0.5, transparent: true, opacity: 0.5 }));
    this.link.frustumCulled = false; this.link.visible = false;
    c.stage.scene.add(this.link);
    this.spikePts = new THREE.Mesh(discGeometry(MAX_SPIKES), discMaterial(spikeFS));
    this.spikePts.frustumCulled = false; this.spikePts.renderOrder = 6;
    this.unitMarks = new THREE.Mesh(discGeometry(0), discMaterial(unitMarkFS));
    this.unitMarks.frustumCulled = false; this.unitMarks.renderOrder = 5;
    g.add(this.unitMarks, this.spikePts, this.pick);
    this.audio = new FlyAudio(this.raw, c.stage.audio);
    this.build();
  }

  /** Build the shank from the processed file's channel positions. */
  private build() {
    const p = this.c.probes.get(this.probe); if (!p) return;
    const chans: RawChannel[] = p.channels.map((ch, i) => ({ index: i, row: ch.row, x: ch.relX, y: ch.relY, region: ch.region, beryl: ch.beryl }));
    this.fly.build(chans);
    this.live = new Float32Array(chans.length);
    const geo = this.fly.geo!;
    const top = (geo.X1 - geo.X0) * FLY_SCALE * 0.5;
    this.status.position.set(0, top + 3.5, 0);
    this.label.position.set(0, top + 2, 0);
    this.pick.clear();
    const box = new THREE.Mesh(new THREE.BoxGeometry(geo.X1 - geo.X0 + 4, 2 * geo.HW + 1, 0.6), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }));
    box.position.set((geo.X0 + geo.X1) / 2 + 0.5, 0, -0.1); this.pick.add(box);
    Object.assign(this.audio, VOICES[this.c.settings.v.voice] ?? VOICES["depth-pure"]);
    this.mapUnits();
    this.reconfigure();
  }
  /** after the panel moves (layout changed) */
  placed() {
    this.object.updateMatrixWorld(true);
    const geo = this.fly.geo; if (!geo) return;
    this.siteWorld = Array.from(geo.siteX, (x, ch) => new THREE.Vector3(x, geo.siteY[ch], 0.03).applyMatrix4(this.fly.group.matrixWorld));
  }
  mapUnits() {
    const geo = this.fly.geo, U = this.c.units; if (!geo || !U.ready) return;
    const L = U.list;
    this.unitXY = new Float32Array(L.length * 2).fill(NaN);
    this.unitRGB = new Float32Array(L.length * 3);
    L.forEach((u, i) => {
      this.tmpC.set(unitColor(i)); this.unitRGB.set([this.tmpC.r, this.tmpC.g, this.tmpC.b], 3 * i);
      // only units whose place on the shank is known get a mark (and catch their spikes)
      if (u.probe === this.probe && u.positioned !== false) { this.unitXY[2 * i] = geo.xOfDepth(u.depthFromTip); this.unitXY[2 * i + 1] = geo.yOfLateral(u.relX); }
    });
    this.marksKey = "";
  }
  private rebuildMarks() {
    const L = this.c.units.ready ? this.c.units.list : [], XY = this.unitXY, V = this.c.view, pos: number[] = [], col: number[] = [];
    L.forEach((_, u) => {
      const x = XY[2 * u]; if (x !== x || !V.shows(u)) return;
      pos.push(x, XY[2 * u + 1], 0.06);
      if (this.c.settings.v.spikeColor === "unit") col.push(this.unitRGB[3 * u], this.unitRGB[3 * u + 1], this.unitRGB[3 * u + 2]);
      else { this.tmpC.set(V.color[u] || "#ffffff"); col.push(this.tmpC.r, this.tmpC.g, this.tmpC.b); }
    });
    const n = pos.length / 3, g = discGeometry(n), size = this.c.settings.v.spikeSize * 0.75;
    (g.attributes.iOffset.array as Float32Array).set(pos); (g.attributes.iColor.array as Float32Array).set(col);
    (g.attributes.iSize.array as Float32Array).fill(size); (g.attributes.iAge.array as Float32Array).fill(-1);
    g.instanceCount = n;
    this.unitMarks.geometry.dispose(); this.unitMarks.geometry = g;
  }
  get nUnits() { let n = 0; for (let i = 0; i < this.unitXY.length; i += 2) if (this.unitXY[i] === this.unitXY[i]) n++; return n; }

  // ------------------------------------------------------------------ raw voltage
  /** Map the raw stream's columns onto the shank's sites (once the raw file is open). */
  syncRaw() {
    if (!this.raw.ready || !this.fly.geo) return;
    this.applyFilter();
    const p = this.c.probes.get(this.probe)!, byRow = new Map(this.raw.channels.map((ch) => [ch.row, ch.index]));
    this.colOf = Int32Array.from(p.channels, (ch, i) => byRow.get(ch.row) ?? i);
    this.audio.configure(p.channels.length, p.channels.map((ch) => ch.relX));
    this.reseek();
  }
  private applyFilter() {
    const v = this.c.settings.v, f = this.c.signal.filters?.find((x) => x.value === v.hp);
    this.raw.setFilter(f ? f.hp : Number(v.hp) || 0, !!this.c.signal.car && v.car, f?.lp ?? 0);
  }
  setFilter() { this.applyFilter(); this.reseek(); }
  setVoice() { Object.assign(this.audio, VOICES[this.c.settings.v.voice] ?? VOICES["depth-pure"]); }
  mute(m: boolean) { this.audio.mute(m); }
  clearRaw() { this.fly.clearRing(); }
  private chooseD(rate: number) {
    const win = (this.c.rawWinMs() / 1000) * this.raw.fs; let d = 1;
    while (d < 16 && (win / d > NP - 8 || (rate * this.raw.fs) / d > 16000)) d *= 2;
    return d;
  }
  reconfigure() {
    if (!this.fly.geo) return;
    this.d = this.chooseD(this.c.stage.clock.rate);
    const U = this.fly.U;
    U.uRows.value = ((this.c.rawWinMs() / 1000) * this.raw.fs) / this.d; U.uDz.value = (APPROACH * (this.c.rawWinMs() / this.c.winMs())) / U.uRows.value;
    this.fly.timeLabels(this.c.winMs());
    this.reseek();
  }
  private reseek() { this.seek(this.raw.ready ? this.raw.sampleAt(this.c.stage.clock.t) : 0); }
  private seek(sample: number) {
    const P = this.P;
    P.head = Math.max(0, Math.min(Math.max(0, this.raw.nSamples - 1), sample));
    const hr = Math.floor(P.head / this.d);
    this.fly.clearRing(); this.live.fill(0);
    P.last = hr - 1; P.prevRow = hr - 1; this.fly.U.uMinRow.value = hr;
    this.audio.reset(P.head);
  }
  private requestData(rate: number) {
    const R = this.raw.chunkRows, k0 = Math.floor(this.P.head / R);
    const horizon = (this.c.rawWinMs() / 1000) * this.raw.fs + Math.max(2 * R, Math.min(rate, 2) * this.raw.fs * 4);
    const ks: number[] = []; for (let k = k0; k <= Math.floor((this.P.head + horizon) / R); k++) ks.push(k);
    this.raw.want(ks);
  }
  private writeRow(r: number): boolean {
    const s = this.raw, C = s.nChannels, R = s.chunkRows, d = this.d, conv = s.uVPerCount, N = this.colOf.length, o = (r % RING) * N, ring = this.fly.ring, col = this.colOf;
    const s0 = r * d, s1 = Math.min(s.nSamples, s0 + d), k0 = Math.floor(s0 / R), k1 = Math.floor((s1 - 1) / R);
    const b0 = s.chunk(k0), b1 = k1 === k0 ? b0 : s.chunk(k1);
    if (!b0 || !b1) return false;
    if (d === 1) { const off = (s0 - k0 * R) * C; for (let ch = 0; ch < N; ch++) ring[o + ch] = b0[off + col[ch]] * conv; return true; }
    for (let ch = 0; ch < N; ch++) ring[o + ch] = 0;
    for (let x = s0; x < s1; x++) {
      const k = Math.floor(x / R), b = k === k0 ? b0 : b1, off = (x - k * R) * C;
      for (let ch = 0; ch < N; ch++) { const v = b[off + col[ch]] * conv; if (Math.abs(v) > Math.abs(ring[o + ch])) ring[o + ch] = v; }
    }
    return true;
  }
  private advance() {
    const P = this.P, hr = Math.floor(P.head / this.d), U = this.fly.U, total = Math.ceil(this.raw.nSamples / this.d);
    const target = Math.min(total - 1, hr + Math.ceil(U.uRows.value) + 4), r0 = P.last + 1; let n = 0;
    while (P.last < target && P.last - hr < RING - 16) { if (!this.writeRow(P.last + 1)) break; P.last++; n++; }
    this.fly.uploadRows(r0, n);
    const now = Math.min(hr, P.last), N = this.colOf.length, ring = this.fly.ring;
    if (now > P.prevRow) {
      const from = Math.max(P.prevRow + 1, now - RING + 16);
      for (let ch = 0; ch < N; ch++) { let m = 0; for (let r = from; r <= now; r++) { const v = ring[(r % RING) * N + ch]; if (Math.abs(v) > Math.abs(m)) m = v; } this.live[ch] = m; }
      P.prevRow = now;
    }
    return hr > P.last;
  }

  // ------------------------------------------------------------------ per frame
  /** Returns whether this panel is waiting for raw data at the playhead. */
  update(f: FrameContext, visible: boolean, linkTarget: THREE.Vector3 | null): boolean {
    if (!this.fly.geo) return false;
    const v = this.c.settings.v, clock = f.stage.clock, U = this.fly.U;
    U.uScale.value = v.scale; U.uAmp.value = v.traceHeight; U.uEvery.value = Number(v.every);
    let st = "", wait = false;
    const rawOn = v.showRaw && this.raw.ready && this.colOf.length > 0;
    if (rawOn) {
      if (this.chooseD(f.rate) !== this.d) this.reconfigure();
      const head = this.raw.sampleAt(f.t), inRange = head >= 0 && head < this.raw.nSamples;
      if (f.jumped || Math.abs(head - this.P.head) > (RING / 2) * this.d) this.seek(head);
      else this.P.head = Math.max(0, Math.min(this.raw.nSamples - 1, head));
      if (inRange) { this.requestData(f.rate); wait = this.advance() && clock.playing && f.rate <= MAX_HOLD_RATE; }
      U.uHeadF.value = this.P.head / this.d; U.uLast.value = this.P.last;
      const L = this.c.signal.label.toLowerCase();
      st = !inRange ? `no ${L} at this time` : wait ? `buffering ${L} · ${this.raw.throughputMBs().toFixed(1)} MB/s` : f.rate > 2 && clock.playing ? `${L} streams at ≤ 2× (slow down to see it)` : "";
      if (f.stage.audio.running) {
        this.audio.computeGains(f.stage.camera, this.siteWorld);
        this.audio.push(this.P.head, f.playing && inRange, f.rate, this.raw.fs, this.fly.geo.ord);
      }
    } else {
      U.uLast.value = -1;
      if (v.showRaw && this.raw.state.status === "loading") st = `opening the ${this.c.signal.label.toLowerCase()}…`;
      if (v.showRaw && this.raw.state.status === "absent") st = `no ${this.c.signal.label.toLowerCase()} for this probe in this session`;
    }
    this.fly.setSiteValues(rawOn ? this.live : this.live.fill(0), v.scale);
    this.updateSpikes(f, v);
    const S = this.c.spikes;
    if (!st && v.showSpikes && !S.ready) st = this.c.spikesStatus() ?? "loading spikes…";
    if (!st && v.showSpikes && S.ready && this.c.units.ready && !this.nUnits) st = "no units passed quality control on this probe";
    if (!st && !v.showSpikes && !v.showRaw) st = "choose Spikes and/or Raw voltage (under “Probe view”)";
    this.setStatus(st);
    this.link.visible = !!linkTarget && visible;
    if (linkTarget && this.siteWorld.length) {
      const top = this.siteWorld.reduce((a, b) => (b.y > a.y ? b : a), this.siteWorld[0]);
      const pos = this.link.geometry.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(0, linkTarget.x, linkTarget.y, linkTarget.z); pos.setXYZ(1, top.x, top.y + 1.5, top.z); pos.needsUpdate = true;
      this.link.computeLineDistances();
    }
    return wait;
  }

  private updateSpikes(f: FrameContext, v: ProbeViewV) {
    const g = this.spikePts.geometry, S = this.c.spikes, units = this.c.units;
    const on = v.showSpikes && S.ready && units.ready && this.unitXY.length > 0;
    this.unitMarks.visible = on;
    if (!on) { g.instanceCount = 0; return; }
    const key = `${this.c.view.version}|${v.spikeColor}|${this.unitXY.length}|${v.spikeSize}`;
    if (key !== this.marksKey) { this.marksKey = key; this.rebuildMarks(); }
    // a landed spike stays visible ~0.2 s of wall time (in session time that scales with the playback rate)
    const win = this.c.winMs() / 1000, t = f.t, impact = Math.min(0.5, Math.max(0.02, 0.2 * f.rate));
    S.want(t - impact, t + win + 1 + (f.playing ? 10 * f.rate : 0));
    const pos = g.attributes.iOffset.array as Float32Array, col = g.attributes.iColor.array as Float32Array, size = g.attributes.iSize.array as Float32Array, age = g.attributes.iAge.array as Float32Array;
    const V = this.c.view, XY = this.unitXY, base = 0.42 * v.spikeSize, RGB = this.unitRGB;
    let n = 0;
    S.forEach(t - impact, t + win, (ts, u) => {
      if (n >= MAX_SPIKES) return;
      const x = XY[2 * u]; if (x !== x || !V.shows(u)) return;
      pos[3 * n] = x; pos[3 * n + 1] = XY[2 * u + 1];
      if (ts <= t) { pos[3 * n + 2] = 0.09; age[n] = (t - ts) / impact; }        // landed: on the panel face
      else { pos[3 * n + 2] = -((ts - t) / win) * APPROACH; age[n] = -1; }      // still on its way
      if (v.spikeColor === "unit") { col[3 * n] = RGB[3 * u]; col[3 * n + 1] = RGB[3 * u + 1]; col[3 * n + 2] = RGB[3 * u + 2]; }
      else { this.tmpC.set(V.color[u] || "#ffffff"); col[3 * n] = this.tmpC.r; col[3 * n + 1] = this.tmpC.g; col[3 * n + 2] = this.tmpC.b; }
      size[n] = base * (V.isSelected(u) ? 1.8 : 1);
      n++;
    }, false);
    g.instanceCount = n;
    for (const k of ["iOffset", "iColor", "iSize", "iAge"]) g.attributes[k].needsUpdate = true;
    const cam = f.stage.camera;
    // spike sound here, unless the brain view already plays it or the raw voltage is sounding
    const G = this.c.grains;
    if (G.ready && !v.showRaw && shown(this.spikePts) && !this.c.spikesSoundElsewhere() && f.playing && !f.jumped && f.dt > 0) {
      const vt = this.viewTest.begin(cam), now = f.stage.audio.now + 0.04, inv = cam.matrixWorldInverse, tmp = new THREE.Vector3(), mw = this.fly.group.matrixWorld;
      let cnt = 0; S.forEach(f.prevT, t, (_ts, u) => { if (XY[2 * u] === XY[2 * u]) cnt++; });
      const p = Math.min(1, 260 / Math.max(1, cnt)), comp = 1 / Math.sqrt(p);
      S.forEach(f.prevT, t, (ts, u) => {
        const x = XY[2 * u]; if (x !== x || !V.shows(u) || (p < 1 && Math.random() > p)) return;
        tmp.set(x, XY[2 * u + 1], 0).applyMatrix4(mw);
        if (!vt.sees(tmp)) return;                                     // only spikes on screen are heard
        const gain = Math.min(1.6, 14 / Math.max(1, tmp.distanceTo(cam.position)));
        tmp.applyMatrix4(inv);
        const pan = Math.max(-1, Math.min(1, (tmp.x / Math.max(0.2, -tmp.z)) * 1.2));
        const depth = units.list[u].depthFromTip, pitch = 180 * Math.pow(2, (1 - Math.min(1, depth / 3840)) * 3 + 1);
        G.add(now + (ts - f.prevT) / f.rate, pitch, 0.05 * gain * comp * (V.isSelected(u) ? 2 : 1), pan, 0.005);
      });
    }
  }

  private setStatus(s: string) {
    if (s === this.statusText) return;
    this.statusText = s;
    const sp = textSprite(s || " ", "#9fb3c8", 1);
    this.status.material.map?.dispose(); this.status.material.map = sp.material.map; this.status.material.needsUpdate = true;
    this.status.scale.copy(sp.scale);
  }

  tip(world: THREE.Vector3): TipContent {
    const geo = this.fly.geo!, v = this.c.settings.v, local = this.fly.group.worldToLocal(world.clone());
    const p = this.c.probes.get(this.probe);
    let best = 0, bd = Infinity;
    for (let ch = 0; ch < geo.nch; ch++) { const dd = Math.abs(geo.siteX[ch] - local.x); if (dd < bd) { bd = dd; best = ch; } }
    const ch = p?.channels[best];
    const rows: [string, string][] = [
      ["here", ch ? `${[ch.beryl + (ch.region && ch.region !== ch.beryl ? ` (${ch.region})` : ""), `${Math.round(ch.relY)} µm from tip${p?.layoutNote ? " (assumed layout)" : ""}`].filter((x) => x.trim()).join(" · ")}` : "—"],
      ["showing", [v.showSpikes ? "spikes" : "", v.showRaw ? this.c.signal.label.toLowerCase() : ""].filter(Boolean).join(" + ") || "nothing (see the toggles under “Probe view”)"],
      ["look-ahead", `${this.c.winMs()} ms${v.showRaw && this.c.winMs() > this.c.rawWinMs() ? ` (${this.c.signal.label.toLowerCase()}: ${this.c.rawWinMs()} ms)` : ""}`],
    ];
    if (this.c.units.ready) rows.push(["units", `${this.nUnits} on this probe`]);
    // the shown unit nearest the click (within about two marker radii)
    let unit = -1, ud = (0.75 * v.spikeSize) ** 2 * 4;
    if (v.showSpikes && this.c.units.ready) {
      const XY = this.unitXY;
      for (let u = 0; u < XY.length / 2; u++) {
        const x = XY[2 * u]; if (x !== x || !this.c.view.shows(u)) continue;
        const d = (x - local.x) ** 2 + (XY[2 * u + 1] - local.y) ** 2; if (d < ud) { ud = d; unit = u; }
      }
    }
    if (unit >= 0) {
      const U = this.c.units.list[unit];
      rows.unshift(["unit", `<span style="color:${this.c.view.color[unit]}">unit ${U.row}</span> · ${U.beryl} · ${Math.round(U.depthFromTip)} µm from tip · ${U.firingRate.toFixed(1)} Hz`]);
      return { title: `Probe view · ${this.c.probeLabel(this.probe)}`, rows, actions: this.c.unitActions(unit) };
    }
    if (v.showRaw && this.raw.ready) {
      const s = this.raw, drift = (s.fs / s.nominalFs - 1) * 1e6, flt = this.c.signal.filters?.find((x) => x.value === v.hp);
      rows.push([this.c.signal.label.toLowerCase(), `${s.nominalFs} Hz · filter: ${flt?.label ?? v.hp}${this.c.signal.car && v.car ? " + common median reference" : ""} · ${s.throughputMBs().toFixed(1)} MB/s`]);
      rows.push(["clock", `aligned to the session (offset ${s.t0.toFixed(3)} s, drift ${drift.toFixed(1)} ppm)`]);
    }
    if (p?.layoutNote) rows.push(["sites", p.layoutNote]);
    return { title: `Probe view · ${this.c.probeLabel(this.probe)}`, rows, note: `Spikes and/or ${this.c.signal.label.toLowerCase()} arrive from behind and land on the shank at “now”. Choose probes and what to show under “Probe view”; ⚙ there for look-ahead, filtering and sound.` };
  }
}

/** The probe view: one panel per chosen probe, side by side. */
export class ProbeViewLayer implements Layer {
  readonly id = "probeview";
  readonly label = "Probe view";
  readonly object = new THREE.Group();
  resources;
  readonly settings: Settings<ProbeViewV>;
  private stage!: Stage;
  private ctx!: Ctx;
  private panels = new Map<string, ProbePanel>();
  private raws = new Map<string, RawProbeSource>();
  private holding = false;
  private _visible = true;
  /** set by the app */
  linkTarget: (probe: string) => THREE.Vector3 | null = () => null;
  spikesSoundElsewhere: () => boolean = () => false;
  /** called when a data source starts loading (so the app can track it) */
  onLoad: (r: { load(): Promise<void> }) => void = (r) => { r.load(); };
  /** set by the app: called when spikes are wanted here (loads them if they're precomputed) */
  wantSpikes: () => void = () => {};
  /** set by the app: what to say on the panels while spikes aren't available (null = nothing) */
  spikesStatus: () => string | null = () => null;
  /** set by the app: buttons in the info of a unit clicked on a panel */
  unitActions: (u: number) => TipAction[] = () => [];
  /** set by the app: how a probe is named on its toggle and panel (e.g. with a measured value) */
  probeLabel: (probe: string) => string = (p) => p;
  /** set by the app: which probes are shown at first (default: the first) */
  initialShown: (() => Promise<string[]>) | null = null;

  constructor(readonly signal: SignalSpec, private probes: Probes, private units: Units, private spikes: ChunkedSpikes, private view: UnitView,
    private regionColor: (acr: string) => string, private colorsReady: () => Promise<unknown>, storageKey = "ss") {
    this.resources = [probes];
    const S = signal, Lb = S.label;
    this.settings = new Settings<ProbeViewV>(`${storageKey}-probeview`, "Probe view", [
      { type: "heading", key: "h-probes", label: "Probes" },
      { key: "windowMs", label: "Look-ahead", type: "select", default: String(signal.display?.windowMs ?? 200),
        options: [20, 50, 100, 200, 500, 1000, 2000, 5000].map((ms) => ({ value: String(ms), label: `${ms} ms` })),
        hint: "How far ahead the incoming spikes/traces reach (raw voltage is limited to 1 s)." },
      { type: "heading", key: "h-sp", label: "Spikes" },
      { key: "showSpikes", label: "Show spikes", type: "toggle", default: false, persist: false, hint: "Each unit's spikes fly in and land at the unit's position on the shank (needs this session's spikes to be precomputed in the shared cache)." },
      { key: "spikeColor", label: "Colour", type: "select", default: "unit", showIf: (v) => v.showSpikes,
        options: [{ value: "unit", label: "Each unit its own" }, { value: "shared", label: "As in Spikes settings" }],
        hint: "Each unit its own colour makes individual units easy to follow; “as in Spikes settings” uses the shared colouring (region, probe, …)." },
      { key: "spikeSize", label: "Marker size", type: "range", min: 0.3, max: 3, step: 0.1, default: 1, format: (v) => `${v.toFixed(1)}×`, showIf: (v) => v.showSpikes },
      { type: "heading", key: "h-raw", label: Lb },
      { key: "showRaw", label: `Stream ${Lb.toLowerCase()}`, type: "toggle", default: false, persist: false, hint: `Streams the ${Lb.toLowerCase()} of every channel of each shown probe onto its sites. Best slowed down (it drops to ${S.playRate ?? 0.1}× when switched on).` },
      { key: "hp", label: S.filters?.some((f) => f.lp > 0) ? "Filter" : "High-pass", type: "select", default: S.defaultFilter ?? S.filters?.[0]?.value ?? "0", options: (S.filters ?? [{ value: "0", label: "off", hp: 0, lp: 0 }]).map((f) => ({ value: f.value, label: f.label })), showIf: (v) => v.showRaw },
      ...(S.car ? [{ key: "car", label: "Common median reference", type: "toggle", default: true, showIf: (v: ProbeViewV) => v.showRaw } as SettingSpec] : []),
      { key: "scale", label: "Colour scale", type: "range", min: 10, max: 1000, step: 10, default: S.display?.scale ?? 130, format: (v) => `${v} µV`, showIf: (v) => v.showRaw },
      { key: "traceHeight", label: "Trace height", type: "range", min: 0, max: 3, step: 0.1, default: S.display?.traceHeight ?? 0.9, format: (v) => v.toFixed(1), showIf: (v) => v.showRaw },
      { key: "every", label: "Channels drawn", type: "select", default: "1", options: [{ value: "1", label: "all" }, { value: "2", label: "every 2nd" }, { value: "4", label: "every 4th" }, { value: "8", label: "every 8th" }], showIf: (v) => v.showRaw },
      { key: "voice", label: "Sound", type: "select", default: "depth-pure", options: Object.entries(VOICES).map(([value, x]) => ({ value, label: x.label })), showIf: (v) => v.showRaw },
    ]);
    this.object.position.copy(FLY_POS);
  }

  get visible() { return this._visible; }
  set visible(v: boolean) {
    this._visible = v;
    for (const p of this.panels.values()) { if (!v) p.link.visible = false; p.mute(!v || !this.settings.v.showRaw); }
    if (!v && this.holding) { this.stage.clock.setStalled(false); this.holding = false; }
  }
  get winMs() { return Number(this.settings.v.windowMs); }
  get rawWinMs() { return Math.min(this.signal.maxWindowMs ?? 1000, this.winMs); }
  /** setting key for showing a probe */
  static key(probe: string) { return `show_${probe}`; }
  /** probes currently shown, in order */
  get shown(): string[] { return this.probes.ready ? this.probes.list.map((p) => p.name).filter((n) => this.settings.v[ProbeViewLayer.key(n) as keyof ProbeViewV]) : []; }
  /** quick toggles: one per probe (only when there's more than one) */
  probeToggles(): QuickToggle[] {
    if (!this.probes.ready || this.probes.list.length < 2) return [];
    return this.probes.list.map((p) => ({ key: ProbeViewLayer.key(p.name), label: this.probeLabel(p.name), hint: `Show ${p.name}` }));
  }
  /** world position of the panel for `probe` (centre of the face), if shown */
  panelCenter(probe: string) { const p = this.panels.get(probe); return p && this.shown.includes(probe) ? p.object.getWorldPosition(new THREE.Vector3()) : null; }
  /** spacing between panels: as for Neuropixels, or tighter for short shanks */
  gap = PANEL_GAP;
  /** length of the longest shown shank (local units; a Neuropixels shank is about 23) */
  shankLength = 23;
  /** Where the view stands and how big it is (default: beside the IBL rig, scale 1). */
  place(pos: THREE.Vector3, scale = 1) { this.object.position.copy(pos); this.object.scale.setScalar(scale); }
  get scale() { return this.object.scale.x; }
  /** centre of all shown panels (for framing a view) */
  center() {
    const n = this.shown.length;
    return this.object.position.clone().add(new THREE.Vector3((Math.max(0, n - 1) * this.gap * this.scale) / 2, 0, 0));
  }

  anchor = () => this.center().add(new THREE.Vector3(0, 10, 0));
  busy = () => this.probes.state.status === "loading" || (this.settings.v.showRaw && ([...this.raws.values()].some((r) => r.state.status === "loading") || this.holding));

  attach(stage: Stage) {
    this.stage = stage;
    const grains = new GrainSynth(stage.audio, "spikes");
    this.ctx = {
      stage, settings: this.settings, probes: this.probes, units: this.units, spikes: this.spikes, view: this.view, regionColor: this.regionColor,
      rawFor: (probe) => { let r = this.raws.get(probe); if (!r) { r = new RawProbeSource(this.signal, probe); this.raws.set(probe, r); } return r; },
      signal: this.signal, probeLabel: (p) => this.probeLabel(p),
      grains, winMs: () => this.winMs, rawWinMs: () => this.rawWinMs, spikesSoundElsewhere: () => this.spikesSoundElsewhere(), spikesStatus: () => this.spikesStatus(), unitActions: (u) => this.unitActions(u),
    };
    this.settings.onChange((k) => this.onSetting(k));
    this.units.onChange(() => { if (this.units.ready) for (const p of this.panels.values()) p.mapUnits(); });
    Promise.all([this.probes.load(), this.colorsReady()]).then(async () => {
      // one toggle per probe (by default the first is on, or the app's choice)
      const init = (await this.initialShown?.().catch(() => null)) ?? null;
      this.probes.list.forEach((p, i) => this.settings.addSpec({ key: ProbeViewLayer.key(p.name), label: `Show ${this.probeLabel(p.name)}`, type: "toggle", default: init ? init.includes(p.name) : i === 0, persist: false }, 1 + i));
      this.layout();
    });
  }

  private onSetting(k: string) {
    const v = this.settings.v;
    if (k.startsWith("show_")) this.layout();
    if (k === "showSpikes" && v.showSpikes) this.wantSpikes();
    if (k === "showRaw") {
      for (const p of this.panels.values()) { p.mute(!v.showRaw || !this._visible); p.clearRaw(); }
      if (v.showRaw) { this.startRaw(); const r = this.signal.playRate ?? 0.1; if (this.stage.clock.rate > r) this.stage.clock.setRate(r); }
      else if (this.holding) { this.stage.clock.setStalled(false); this.holding = false; }
    }
    if (k === "hp" || k === "car") for (const p of this.panels.values()) p.setFilter();
    if (k === "windowMs") for (const p of this.panels.values()) p.reconfigure();
    if (k === "voice") for (const p of this.panels.values()) p.setVoice();
  }
  /** open the raw stream for every shown probe */
  private startRaw() {
    for (const name of this.shown) {
      const p = this.panels.get(name); if (!p) continue;
      this.onLoad(p.raw);
      p.raw.load().then(() => p.syncRaw());
    }
  }
  /** create/show/hide panels for the chosen probes and space them side by side */
  private layout() {
    if (!this.probes.ready || !this.ctx) return;
    const shown = this.shown;
    for (const name of shown) if (!this.panels.has(name)) {
      const p = new ProbePanel(name, this.ctx);
      this.panels.set(name, p); this.object.add(p.object);
      this.stage.hoverable(p.pick, ({ hit }) => p.tip(hit.point));
    }
    const lens = shown.map((n) => { const g = this.panels.get(n)?.fly.geo; return g ? (g.X1 - g.X0) * FLY_SCALE : 23; });
    this.shankLength = Math.max(1, ...lens);
    this.gap = Math.min(PANEL_GAP, Math.max(8, this.shankLength * 0.9));
    for (const [name, p] of this.panels) {
      const i = shown.indexOf(name);
      p.object.visible = i >= 0;
      if (i < 0) { p.link.visible = false; p.mute(true); continue; }
      p.object.position.set(i * this.gap, 0, 0);
      p.placed();
      p.mute(!this.settings.v.showRaw || !this._visible);
    }
    if (this.settings.v.showRaw) this.startRaw();
  }

  update(f: FrameContext) {
    let wait = false;
    for (const name of this.shown) {
      const p = this.panels.get(name); if (!p) continue;
      if (p.update(f, this._visible, this.linkTarget(name))) wait = true;
    }
    if (wait !== this.holding) { f.stage.clock.setStalled(wait); this.holding = wait; }
    this.ctx?.grains.flush();
  }
}
