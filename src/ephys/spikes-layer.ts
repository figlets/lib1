// Units and their spikes, drawn inside the brain layer's frame: every well-isolated unit is a
// point at its depth along the probe that flashes when it spikes, and each spike plays a short
// pluck (pitch by depth, panned and attenuated by where the unit is relative to the camera).
// It also drives the brain's region glow.
import * as THREE from "three";
import { GrainSynth, shown, ViewTest } from "../audio/index";
import { type StageFrame as FrameContext, type Layer, type Stage } from "../scene3d/index";
import { type TipContent, type TipAction } from "../layout/index";
import type { ChunkedSpikes } from "./spikes";
import { rasToScene } from "./atlas";
import type { Units, Unit } from "./ephys";
import type { UnitView } from "./unit-view";
import { BrainLayer, BREGMA, UM } from "./brain";

const unitVS = `
attribute float aSize; attribute float aAct; attribute vec3 aColor; attribute float aVis; attribute float aSel;
uniform float uScale, uSizeK; varying float vAct; varying vec3 vColor; varying float vSel;
void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0);
  float s = aSize * uSizeK * (1.0 + 0.8 * aAct) * (1.0 + 0.8 * aSel);
  gl_PointSize = aVis * max(2.0 + 4.0 * aSel, s * uScale / -mv.z);
  vAct = aAct; vColor = aColor; vSel = aSel; gl_Position = projectionMatrix * mv; }`;
const unitFS = `
varying float vAct; varying vec3 vColor; varying float vSel;
void main(){ vec2 p = gl_PointCoord * 2.0 - 1.0; float r = dot(p,p); if (r > 1.0) discard;
  float core = smoothstep(1.0, 0.0, r);
  vec3 c = mix(vColor * 0.55, vec3(1.0, 0.97, 0.9), vAct * 0.85);
  float ring = vSel * smoothstep(0.55, 0.75, r) * (1.0 - smoothstep(0.85, 1.0, r));
  gl_FragColor = vec4(c * (0.6 + 1.4 * vAct) + vec3(1.0, 0.83, 0.42) * ring * 2.0, max(core * (0.45 + 0.55 * vAct), ring)); }`;

export class SpikesLayer implements Layer {
  readonly id = "spikes";
  readonly label = "Spikes";
  /** the points live in the brain's frame; this layer's own object is just a toggle handle */
  readonly object = new THREE.Group();
  resources;
  private points: THREE.Points | null = null;
  private act = new Float32Array(0);
  private unitPos: THREE.Vector3[] = [];
  private unitPitch = new Float32Array(0);
  private unitGain = new Float32Array(0);
  private regionUnits = new Map<string, number[]>();
  private grains: GrainSynth | null = null;
  private tmp = new THREE.Vector3();
  /** multiplies spike pluck level */
  spikeVolume = 1;
  /** set by the app: whether these units are on screen (in the brain) and so should make sound */
  soundEnabled: () => boolean = () => true;
  /** true while this layer is shown and so plays the spike sound (the probe view then stays quiet) */
  audible = false;
  private viewTest = new ViewTest();
  private _visible = true;

  constructor(private brain: BrainLayer, private units: Units, private spikes: ChunkedSpikes, readonly view: UnitView) {
    this.resources = [units, spikes];
  }
  // the points are children of the brain, so mirror this layer's visibility onto them
  get visible() { return this._visible; }
  set visible(v: boolean) { this._visible = v; if (this.points) this.points.visible = v; this.brain.spikeInfo = v && this.points ? this.info : null; }

  anchor = () => this.brain.center().add(new THREE.Vector3(0, 2, 0));

  attach(stage: Stage) {
    this.grains = new GrainSynth(stage.audio, "spikes");
    stage.ray.params.Points = { threshold: 0.05 };
    Promise.all([this.units.load(), this.brain.atlas.ready()]).then(() => this.build(stage));
    // the units may arrive later (e.g. once an upload key lets the spikes be computed)
    // the unit list can also change later (e.g. the other units merged in): rebuild then
    this.units.onChange(() => { if (this.units.ready) this.brain.atlas.ready().then(() => this.build(stage)); });
  }

  private info = {
    unitsOnProbe: (probe: string) => this.units.list.filter((u) => u.probe === probe).length,
    region: (acr: string) => {
      const us = this.regionUnits.get(acr); if (!us) return null;
      let a = 0; for (const i of us) a += this.act[i];
      return { units: us.length, activity: a / us.length };
    },
  };

  private builtFor: Unit[] | null = null;
  private build(stage: Stage) {
    if (!this.units.ready || this.builtFor === this.units.list) return;
    const U = this.units.list, n = U.length, B = this.brain;
    this.builtFor = U; this.unitPos = []; this.regionUnits = new Map();
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n);
    this.act = new Float32Array(n);
    this.unitPitch = new Float32Array(n); this.unitGain = new Float32Array(n);
    const c = new THREE.Color();
    U.forEach((u, i) => {
      const p = rasToScene(...u.ras, BREGMA, UM);
      this.unitPos.push(B.rasToWorld(u.ras));
      pos.set([p.x, p.y, p.z], 3 * i);
      c.set(B.regionColor(u.beryl)); col.set([c.r, c.g, c.b], 3 * i);
      size[i] = 0.022 + 0.014 * Math.log10(1 + u.firingRate);   // 220–500 µm: exaggerated so single units are visible
      // pitch by depth below the brain surface: shallow = low, deep = high (as in the flythrough)
      const depth = Math.max(0, Math.min(6500, -u.ras[2]));
      this.unitPitch[i] = 180 * Math.pow(2, (depth / 6500) * 4.2);
      this.unitGain[i] = Math.sqrt(Math.max(20, Math.min(400, u.amplitude)) / 120);
      if (!this.regionUnits.has(u.beryl)) this.regionUnits.set(u.beryl, []);
      this.regionUnits.get(u.beryl)!.push(i);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
    g.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
    g.setAttribute("aAct", new THREE.BufferAttribute(this.act, 1));
    g.setAttribute("aVis", new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
    g.setAttribute("aSel", new THREE.BufferAttribute(new Float32Array(n), 1));
    if (this.points) { const old = this.points.geometry; this.points.geometry = g; old.dispose(); this.applyView(); this.applySel(); return; }
    const mat = new THREE.ShaderMaterial({ vertexShader: unitVS, fragmentShader: unitFS, uniforms: { uScale: { value: 500 }, uSizeK: { value: 1 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    this.points = new THREE.Points(g, mat);
    this.points.renderOrder = 5;
    this.points.visible = this._visible;
    B.inner.add(this.points);
    if (this._visible) B.spikeInfo = this.info;
    stage.hoverable(this.points, ({ hit, frame }) => (hit.index !== undefined && this.view.shows(hit.index) ? this.unitTip(this.units.list[hit.index], frame.t) : null), false, 3);
    // follow the shared unit view: visibility, colours, selection
    this.view.onChange(() => this.applyView()); this.view.onSelect(() => this.applySel());
    this.applyView(); this.applySel();
  }
  private applyView() {
    if (!this.points) return;
    const g = this.points.geometry, n = this.units.list.length, c = new THREE.Color();
    const vis = g.attributes.aVis as THREE.BufferAttribute, colA = g.attributes.aColor as THREE.BufferAttribute;
    if (vis.count !== n) return;
    for (let i = 0; i < n; i++) {
      vis.setX(i, this.view.shows(i) ? 1 : 0);
      if (this.view.color[i]) { c.set(this.view.color[i]); colA.setXYZ(i, c.r, c.g, c.b); }
    }
    vis.needsUpdate = true; colA.needsUpdate = true;
  }
  private applySel() {
    if (!this.points) return;
    const sel = this.points.geometry.attributes.aSel as THREE.BufferAttribute, n = sel.count;
    for (let i = 0; i < n; i++) sel.setX(i, this.view.isSelected(i) ? 1 : 0);
    sel.needsUpdate = true;
  }
  /** world position of unit i (null until built) */
  unitWorld(i: number) { return this.unitPos[i]?.clone() ?? null; }
  /** set by the app: extra buttons in a unit's info */
  unitActions: (u: Unit) => TipAction[] = () => [];

  update(f: FrameContext) {
    const S = this.spikes, t = f.t;
    this.audible = false;
    if (!S.ready || !this.points) return;
    // visual activity is a function of session time only (so it also works paused or scrubbing):
    // each spike adds a pulse that decays with time constant tau; tau grows with playback speed so
    // that flashes stay visible at high rates (and then read as firing rate).
    const tau = Math.min(3, Math.max(0.025, 0.06 * f.rate));
    S.want(t - Math.max(1, 5 * tau), t + 2 + (f.playing ? 15 * f.rate : 0));
    const act = this.act; act.fill(0);
    S.forEach(t - 5 * tau, t, (ts, u) => { act[u] += Math.exp(-(t - ts) / tau); });
    const k = 1 - Math.exp(-1);  // map summed pulses smoothly into 0..1
    for (let i = 0; i < act.length; i++) act[i] = 1 - Math.exp(-act[i] * k * 1.5);
    (this.points.geometry.attributes.aAct as THREE.BufferAttribute).needsUpdate = true;
    const cam = f.stage.camera, H = f.stage.renderer.domElement.clientHeight;
    const mu = (this.points.material as THREE.ShaderMaterial).uniforms;
    mu.uScale.value = H / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));
    mu.uSizeK.value = this.view.v.pointSize;

    // regions glow with the mean activity of their units
    for (const [acr, us] of this.regionUnits) {
      let a = 0; for (const i of us) if (this.view.shows(i)) a += act[i];
      this.brain.glowTargets.set(acr, Math.min(0.6, (a / Math.max(3, us.length)) * 0.8));
    }

    // sound: one pluck per spike crossed this frame, timed within the frame
    const G = this.grains;
    // only spikes you can see make a sound: the layer must be shown and the unit on screen
    const vt = this.viewTest.begin(cam);
    this.audible = this._visible && shown(this.points) && this.soundEnabled() && this.unitPos.some((P, u) => !!P && this.view.shows(u) && vt.sees(P));
    if (G?.ready && this.audible && f.playing && !f.jumped && f.dt > 0) {
      const now = f.stage.audio.now + 0.04;
      let n = 0; S.forEach(f.prevT, t, () => { n++; });
      const maxPerFrame = 260, p = Math.min(1, maxPerFrame / Math.max(1, n)), comp = 1 / Math.sqrt(p);
      const camPos = cam.position, inv = cam.matrixWorldInverse;
      S.forEach(f.prevT, t, (ts, u) => {
        if (!this.view.shows(u) || (p < 1 && Math.random() > p)) return;
        const P = this.unitPos[u]; if (!P || !vt.sees(P)) return;
        const gain = Math.min(1.6, 12 / Math.max(1, P.distanceTo(camPos)));
        if (gain < 0.02) return;
        this.tmp.copy(P).applyMatrix4(inv);
        const pan = Math.max(-1, Math.min(1, this.tmp.x / Math.max(0.2, -this.tmp.z) * 1.2));
        G.add(now + (ts - f.prevT) / f.rate, this.unitPitch[u], 0.05 * gain * this.unitGain[u] * comp * this.spikeVolume * (this.view.isSelected(u) ? 2 : 1), pan, 0.005);
      });
      G.flush();
    }
  }

  private unitTip(u: Unit, t: number): TipContent {
    let last = -Infinity, n1 = 0;
    this.spikes.forEach(t - 1, t, (ts, k) => { if (k === u.index) { n1++; last = ts; } });
    const B = this.brain, st = B.atlas.get(u.region) ?? B.atlas.get(u.beryl);
    return {
      title: `Unit ${u.row} · ${u.beryl}`, color: this.view.color[u.index] ?? B.regionColor(u.beryl),
      rows: [
        ["region", `${st?.name ?? u.region} (${u.region})`],
        ["probe", `${u.probe}, ${Math.round(u.depthFromTip)} µm from tip`],
        ["position", `ML ${(u.ras[0] / 1000).toFixed(2)}, AP ${(u.ras[1] / 1000).toFixed(2)}, DV ${(u.ras[2] / 1000).toFixed(2)} mm (from bregma)`],
        ["firing", `${u.firingRate.toFixed(1)} Hz mean · <b>${n1}</b> spikes in the last second`],
        ["last spike", last > -Infinity ? `${((t - last) * 1000).toFixed(0)} ms ago` : "not in the last second"],
        ["waveform", `${u.amplitude.toFixed(0)} µV median amplitude · ${u.ptt.toFixed(2)} ms peak-to-trough`],
        ["quality", `IBL quality ${u.quality.toFixed(2)} · Kilosort “${u.ksLabel}”`],
      ],
      note: "Brightness follows recent spiking; each spike also plays a pluck (higher = deeper).",
      actions: this.unitActions(u),
    };
  }
}
