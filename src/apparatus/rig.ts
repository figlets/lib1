// A head-fixed mouse rig as a stylized, procedurally built scene: the mouse with its front paws on
// a wheel, a screen showing a Gabor patch, a water spout, a speaker and two cameras. It knows
// nothing about any dataset: a RigDriver (written by the app) says, for each moment, where the
// wheel is, what the screen shows, how dilated the pupil is, which task events happened (they
// make sound where they happen) and what each part's info says.
// Units: centimetres. y is up; the mouse faces −z (toward the screen).
import * as THREE from "three";
import { buildRodent, RODENT } from "./rodent";
import type { Resource, Events } from "../core/index";
import { textSprite, type StageFrame as FrameContext, type Layer, type Stage, type HoverInfo } from "../scene3d/index";
import { NoiseVoice, ToneVoice, type SpatialSource } from "../audio/index";
import type { TipContent, TipAction } from "../layout/index";

export const POS = {
  head: RODENT.head,
  mouth: RODENT.mouth,
  spoutTip: new THREE.Vector3(0, -0.45, -1.75),
  wheel: new THREE.Vector3(0, -4.3, -2.4),
  screen: new THREE.Vector3(0, 1.2, -11),
  speaker: new THREE.Vector3(0, -6.6, -10.6),
  eyeR: RODENT.eyeR,
  eyeL: RODENT.eyeL,
  leftCam: new THREE.Vector3(-10, 0.4, -0.8),
  rightCam: new THREE.Vector3(10, 0.4, -0.8),
};
export const SCREEN = { w: 24, h: 16, dist: 11 };
const WHEEL_R = 3.1;
const STIM_AZ = 35;

const mat = (color: string, o: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.05, flatShading: true, ...o });


// ------------------------------------------------------------------ screen shader (Gabor)
const screenVS = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`;
const screenFS = `
precision highp float;
varying vec2 vUv;
uniform float uAz, uContrast, uVis, uPhase, uOn, uDist, uW, uH, uSigma, uSf;
uniform vec3 uFlash; uniform float uFlashAmt;
void main(){
  float x = (vUv.x - 0.5) * uW, y = (vUv.y - 0.5) * uH;
  float az = degrees(atan(x, uDist)), el = degrees(atan(y, length(vec2(x, uDist))));
  float dx = az - uAz;
  float env = exp(-(dx*dx + el*el) / (2.0*uSigma*uSigma));
  float lum = 0.5 + 0.5 * uContrast * uVis * env * cos(6.2831853 * uSf * dx + uPhase);
  vec3 c = vec3(lum) * mix(0.18, 1.0, uOn);
  // feedback flash on the bezel edge
  float edge = 1.0 - smoothstep(0.0, 0.045, min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y)));
  c = mix(c, uFlash, uFlashAmt * edge);
  gl_FragColor = vec4(pow(c, vec3(1.0/2.2)), 1.0);
}`;

export type StimState = { visible: boolean; az: number; contrast: number; trial: number; passive: boolean };
export const NO_STIM: StimState = { visible: false, az: 0, contrast: 0, trial: -1, passive: false };

/** What the rig can be asked to do when a task event is crossed (see RigDriver.events). */
export type RigEffects = {
  /** a tone from the speaker (go cue) */
  cue(freq?: number, seconds?: number): void;
  /** valve click + drip at the spout, glow and a droplet */
  reward(): void;
  /** white noise from the speaker and a red flash on the screen edge */
  error(seconds?: number): void;
};

/**
 * Supplies the rig's behaviour from session data. Every method is optional; a missing one leaves
 * that part still (no wheel motion, grey screen, …).
 */
export type RigDriver = {
  /** the data the rig depends on (shown in its info) */
  resources?: Resource[];
  /** called each frame first: keep chunked data resident around t (e.g. wheel.want(...)) */
  prepare?(f: FrameContext): void;
  /** true while data the rig needs right now is still arriving (shows a spinner) */
  busy?(t: number): boolean;
  /** wheel angle in radians at t (NaN when unknown) */
  wheel?(t: number): number;
  /** or: wheel angular velocity in rad/s at t (e.g. from a running-speed trace); the rig integrates it */
  wheelVelocity?(t: number): number;
  /** the Gabor on the screen at t */
  stimulus?(t: number): StimState;
  /** screen brightness level at t (1 = task, lower = dimmed), eased toward */
  screenLevel?(t: number): number;
  /** pupil dilation 0..1 at t (NaN when unknown) */
  pupil?(t: number): number;
  /** lick times: the tongue flicks (and clicks while playing) on each */
  licks?: Events;
  /** task events crossed in (t0, t1] while playing forward: call fx.cue / fx.reward / fx.error */
  events?(t0: number, t1: number, fx: RigEffects): void;
  /** info for parts (mouse, eye, mouth, paws, wheel, screen, spout, speaker, leftCam, rightCam, fixation) */
  tips?: Partial<Record<RigPart, (h: HoverInfo, rig: RigLayer) => TipContent | null>>;
};
export type RigPart = "mouse" | "eye" | "mouth" | "paws" | "wheel" | "screen" | "spout" | "speaker" | "leftCam" | "rightCam" | "fixation";

export class RigLayer implements Layer {
  readonly id = "rig";
  readonly label = "Rig";
  readonly object = new THREE.Group();
  resources;

  private wheel = new THREE.Group();
  private tongue!: THREE.Mesh;
  private pupils: THREE.Mesh[] = [];
  private droplet!: THREE.Mesh;
  /** named groups of objects that get a hover tooltip */
  private parts: Record<string, THREE.Object3D[]> = {};
  private tag<T extends THREE.Object3D>(name: string, o: T): T { (this.parts[name] ??= []).push(o); return o; }
  /** set by the app: extra buttons offered in a part's info (e.g. "Show the video") */
  actionsFor: (part: string) => TipAction[] = () => [];
  private spoutGlow!: THREE.PointLight;
  private speakerCone!: THREE.Mesh;
  private screenU!: Record<string, THREE.IUniform>;
  private stimSrc!: SpatialSource; private speakerSrc!: SpatialSource; private spoutSrc!: SpatialSource;
  private mouthSrc!: SpatialSource; private wheelSrc!: SpatialSource;
  private wheelNoise!: NoiseVoice; private stimTone!: ToneVoice;
  private pulse = { lick: 0, reward: 0, error: 0, cue: 0, drop: 1 };
  private lastWheel = NaN;
  stim: StimState = { visible: false, az: 0, contrast: 0, trial: -1, passive: false };
  /** wheel speed (rad/s, session time) at the playhead */
  wheelSpeed = 0;

  readonly fx: RigEffects = { cue: (f = 5000, d = 0.1) => { this.speakerSrc.tone(f, d, 0.18); this.pulse.cue = 1; }, reward: () => this.reward(), error: (d = 0.5) => this.error(d) };

  /**
   * `hide`: parts this setup doesn't have (e.g. ["screen", "spout"] for a mouse running on a wheel
   * while hearing sounds); they aren't drawn and have no info.
   */
  constructor(private d: RigDriver = {}, o: { hide?: RigPart[] } = {}) {
    this.resources = d.resources ?? [];
    this.build();
    for (const p of o.hide ?? []) { for (const obj of [...this.parts[p] ?? [], ...this.extras[p] ?? []]) obj.visible = false; delete this.parts[p]; }
  }
  /** non-interactive pieces that belong to a part (hidden with it) */
  private extras: Partial<Record<RigPart, THREE.Object3D[]>> = {};
  private angle = 0;

  anchor = () => POS.wheel.clone().add(new THREE.Vector3(0, 0, 0));
  busy = () => this.d.busy?.(this.t) ?? false;
  private t = 0;

  private build() {
    const G = this.object;
    const metal = mat("#9aa6b2", { metalness: 0.7, roughness: 0.35 });

    // floor / table
    const table = new THREE.Mesh(new THREE.CircleGeometry(40, 64), new THREE.MeshStandardMaterial({ color: "#0d1117", roughness: 1 }));
    table.rotation.x = -Math.PI / 2; table.position.y = -8.6; G.add(table);
    const grid = new THREE.PolarGridHelper(40, 16, 8, 64, 0x1d2633, 0x161d27); grid.position.y = -8.58; G.add(grid);

    // ---- mouse (the shared procedural rodent; its parts are tagged for info)
    const R = buildRodent();
    const mouse = this.tag("mouse", R.group); G.add(mouse);
    for (const e of R.eyes) this.tag("eye", e);
    for (const p of R.pupils) { this.tag("eye", p); this.pupils.push(p); }
    for (const p of R.paws) this.tag("paws", p);
    this.tongue = this.tag("mouth", R.tongue);

    // body tube + head bar
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(2.0, 2.0, 7, 32, 1, true, Math.PI * 0.15, Math.PI * 1.7),
      new THREE.MeshStandardMaterial({ color: "#8fb7d9", transparent: true, opacity: 0.13, side: THREE.DoubleSide, roughness: 0.2 }));
    tube.rotation.set(Math.PI / 2, 0, Math.PI); tube.position.set(0, -0.6, 3.8); G.add(this.tag("fixation", tube));
    const bar = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.18, 0.5), metal); bar.position.set(0, 1.35, 0.6); G.add(this.tag("fixation", bar));
    for (const sx of [-1, 1]) { const post = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 9.9, 10), metal); post.position.set(sx * 2.6, -3.6, 0.6); G.add(this.tag("fixation", post)); }

    // ---- wheel (rotates about x)
    this.wheel.position.copy(POS.wheel); G.add(this.tag("wheel", this.wheel));
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 2.6, 48, 1, false), mat("#3d4a5c", { roughness: 0.6 }));
    rim.rotation.z = Math.PI / 2; this.wheel.add(rim);
    const treadM = mat("#c9d4e2", { emissive: "#5f7ea6", emissiveIntensity: 0.25 });
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2, tr = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.14, 0.32), k % 6 === 0 ? mat("#ffd36b", { emissive: "#ffb000", emissiveIntensity: 0.6 }) : treadM);
      tr.position.set(0, Math.cos(a) * (WHEEL_R + 0.02), Math.sin(a) * (WHEEL_R + 0.02)); tr.rotation.x = -a; this.wheel.add(tr);
    }
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 7, 10), metal); axle.rotation.z = Math.PI / 2; this.wheel.add(axle);
    for (const sx of [-1, 1]) { const st = new THREE.Mesh(new THREE.BoxGeometry(0.4, 4.4, 0.8), metal); st.position.set(POS.wheel.x + sx * 3.5, POS.wheel.y - 2.2, POS.wheel.z); G.add(this.tag("wheel", st)); }

    // ---- water spout + droplet
    const spoutDir = new THREE.Vector3(0, 0.12, 1).normalize();
    const spout = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 6, 8), metal);
    spout.position.copy(POS.spoutTip).addScaledVector(spoutDir, -3); spout.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), spoutDir); G.add(this.tag("spout", spout));
    this.droplet = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 8), new THREE.MeshStandardMaterial({ color: "#7fd0ff", emissive: "#2aa8ff", emissiveIntensity: 1.2, transparent: true, opacity: 0.9, roughness: 0.1 }));
    this.droplet.position.copy(POS.spoutTip); this.droplet.visible = false; G.add(this.tag("spout", this.droplet));
    this.spoutGlow = new THREE.PointLight("#57e389", 0, 6); this.spoutGlow.position.copy(POS.spoutTip); G.add(this.spoutGlow);

    // ---- screen
    this.screenU = {
      uAz: { value: 0 }, uContrast: { value: 0 }, uVis: { value: 0 }, uPhase: { value: 0 }, uOn: { value: 1 },
      uDist: { value: SCREEN.dist }, uW: { value: SCREEN.w }, uH: { value: SCREEN.h }, uSigma: { value: 7 }, uSf: { value: 0.1 },
      uFlash: { value: new THREE.Color("#ff4d4d") }, uFlashAmt: { value: 0 },
    };
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN.w, SCREEN.h), new THREE.ShaderMaterial({ vertexShader: screenVS, fragmentShader: screenFS, uniforms: this.screenU, toneMapped: false }));
    scr.position.copy(POS.screen); G.add(this.tag("screen", scr));
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(SCREEN.w + 1, SCREEN.h + 1, 0.6), mat("#1a1f27", { roughness: 0.5 }));
    bezel.position.copy(POS.screen).add(new THREE.Vector3(0, 0, -0.5)); G.add(this.tag("screen", bezel));
    const stand = new THREE.Mesh(new THREE.BoxGeometry(1.2, 8, 0.8), mat("#1a1f27")); stand.position.set(0, -6, POS.screen.z - 0.5); G.add(stand);
    const lbl = textSprite("screen", "#55657a", 0.9); lbl.position.copy(POS.screen).add(new THREE.Vector3(0, SCREEN.h / 2 + 1.2, 0)); G.add(lbl);
    this.extras.screen = [stand, lbl];

    // ---- speaker
    const spk = new THREE.Mesh(new THREE.BoxGeometry(3, 2, 1.2), mat("#20262f")); spk.position.copy(POS.speaker); G.add(this.tag("speaker", spk));
    this.speakerCone = new THREE.Mesh(new THREE.CircleGeometry(0.75, 24), new THREE.MeshStandardMaterial({ color: "#333b47", emissive: "#ffd36b", emissiveIntensity: 0 }));
    this.speakerCone.position.copy(POS.speaker).add(new THREE.Vector3(0, 0, 0.62)); G.add(this.tag("speaker", this.speakerCone));

    // ---- the rig's cameras (their recordings appear when the video element is switched on)
    for (const [name, p] of [["leftCam", POS.leftCam], ["rightCam", POS.rightCam]] as const) {
      const body = new THREE.Group();
      const box = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 1.8), mat("#2b323d", { roughness: 0.5, metalness: 0.3, flatShading: false }));
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.5, 0.7, 16), mat("#111111", { roughness: 0.2, metalness: 0.6, flatShading: false }));
      lens.rotation.x = Math.PI / 2; lens.position.z = -1.2; body.add(box, lens);
      body.position.copy(p); body.lookAt(POS.head); body.rotateY(Math.PI);
      G.add(this.tag(name, body));
    }

    // lights
    G.add(new THREE.HemisphereLight("#bcd3ff", "#1a1410", 1.1));
    const key = new THREE.DirectionalLight("#ffffff", 1.6); key.position.set(10, 18, 12); G.add(key);
    const rimL = new THREE.DirectionalLight("#7fb2ff", 0.8); rimL.position.set(-14, 6, -10); G.add(rimL);
  }

  attach(stage: Stage) {
    const A = stage.audio;
    this.speakerSrc = A.source(POS.speaker, 1, "task");
    this.spoutSrc = A.source(POS.spoutTip, 1, "task");
    this.mouthSrc = A.source(POS.mouth, 1, "licks");
    this.wheelSrc = A.source(POS.wheel, 1, "wheel");
    this.stimSrc = A.source(POS.screen, 1, "stimulus");
    this.wheelNoise = new NoiseVoice(this.wheelSrc, "bandpass", 600, 2.5);
    this.stimTone = new ToneVoice(this.stimSrc, [{ ratio: 1, level: 0.6 }, { ratio: 2.005, level: 0.25 }, { ratio: 3.01, level: 0.1 }], 392);
    this.registerTips(stage);
  }

  private registerTips(stage: Stage) {
    const reg = (name: RigPart, fn: (h: HoverInfo) => TipContent | null) => {
      const withActions = (h: HoverInfo) => { const c = fn(h); if (c && typeof c !== "string") c.actions = this.actionsFor(name); return c; };
      // one "?" marker per part (on its first object), however many pieces it has
      (this.parts[name] ?? []).forEach((o, i) => stage.hoverable(o, withActions, true, 0, i === 0));
    };
    const tips = { ...DEFAULT_TIPS, ...this.d.tips };
    for (const name of Object.keys(this.parts) as RigPart[]) {
      const f = tips[name]; if (f) reg(name, (h) => f(h, this));
    }
  }

  onSeek() { this.lastWheel = NaN; }

  update(f: FrameContext) {
    const D = this.d, t = f.t, dt = f.dt;
    this.t = t;
    const live = f.playing && !f.jumped;   // only trigger sounds while playing forward continuously
    D.prepare?.(f);

    // ---- wheel
    const w = D.wheel?.(t) ?? NaN;
    if (w === w) {
      this.wheel.rotation.x = -w;
      const w2 = D.wheel!(t - 0.03);
      this.wheelSpeed = w2 === w2 ? (w - w2) / 0.03 : 0;
      this.lastWheel = w;
    } else if (D.wheelVelocity) {
      const v = D.wheelVelocity(t);
      this.wheelSpeed = v === v ? v : 0;
      if (!f.jumped) this.angle += this.wheelSpeed * (t - f.prevT);
      this.wheel.rotation.x = -this.angle;
    } else this.wheelSpeed = 0;
    const sp = Math.min(1, Math.abs(this.wheelSpeed) / 6);
    this.wheelNoise.set(f.playing ? 0.5 * sp * sp + 0.12 * sp : 0, 250 + 1800 * sp);

    // ---- stimulus
    this.stim = D.stimulus?.(t) ?? NO_STIM;
    const U = this.screenU;
    U.uVis.value = this.stim.visible ? 1 : 0; U.uAz.value = this.stim.az; U.uContrast.value = this.stim.contrast;
    U.uOn.value += ((D.screenLevel?.(t) ?? 1) - U.uOn.value) * Math.min(1, dt * 4);
    const x = Math.tan((this.stim.az * Math.PI) / 180) * SCREEN.dist;
    this.stimSrc.setPosition(new THREE.Vector3(Math.max(-SCREEN.w / 2, Math.min(SCREEN.w / 2, x)), POS.screen.y, POS.screen.z + 0.5));
    this.stimTone.set(this.stim.visible && f.playing ? 0.1 * Math.sqrt(this.stim.contrast) : 0, 392);

    // ---- events crossed this frame → sounds + visual pulses (visual decay runs in wall time)
    if (live) D.events?.(f.prevT, t, this.fx);
    const L = D.licks;
    if (L) {
      if (live && L.ready && f.rate <= 8) {
        const [a, b] = L.crossed(f.prevT, t);
        if (b > a) { this.pulse.lick = 1; this.mouthSrc.click(2600 + Math.random() * 600, 0.06, 0.008); }
      } else if (L.ready && L.since(t) < 0.08) this.pulse.lick = Math.max(this.pulse.lick, 0.6);
    }

    // ---- pupil
    const pr0 = D.pupil?.(t) ?? NaN, pr = pr0 === pr0 ? THREE.MathUtils.clamp(pr0, 0.05, 1) : 0.35;
    for (const p of this.pupils) { const r = 0.06 + 0.15 * pr; p.scale.set(r, r, 1); }

    // ---- visual decays
    const P = this.pulse, k = Math.exp(-dt / 0.09);
    P.lick *= k; P.cue *= Math.exp(-dt / 0.15);
    P.reward *= Math.exp(-dt / 0.35); P.error *= Math.exp(-dt / 0.35);
    this.tongue.scale.z = 0.01 + P.lick;
    this.spoutGlow.intensity = P.reward * 40;
    U.uFlashAmt.value = P.error;
    (this.speakerCone.material as THREE.MeshStandardMaterial).emissiveIntensity = P.cue * 2.5;
    if (P.drop < 1) {
      P.drop = Math.min(1, P.drop + dt / 0.6);
      this.droplet.visible = true;
      this.droplet.position.copy(POS.spoutTip).lerp(POS.mouth, Math.min(1, P.drop * 1.6));
      const s = 1 - Math.max(0, P.drop - 0.6) / 0.4; this.droplet.scale.setScalar(Math.max(0.01, s));
    } else this.droplet.visible = false;
  }

  private reward() {
    this.pulse.reward = 1; this.pulse.drop = 0;
    this.spoutSrc.click(900, 0.22, 0.012);                                     // valve
    const a = this.spoutSrc.bus.now + 0.03;                                     // drip
    if (this.spoutSrc.ready) {
      const ctx = this.spoutSrc.bus.ctx!, o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.setValueAtTime(1400, a); o.frequency.exponentialRampToValueAtTime(500, a + 0.09);
      g.gain.setValueAtTime(0.15, a); g.gain.exponentialRampToValueAtTime(1e-4, a + 0.12);
      o.connect(g).connect(this.spoutSrc.input); o.start(a); o.stop(a + 0.15);
    }
  }
  private error(d = 0.5) { this.pulse.error = 1; this.speakerSrc.noise(d, 0.12); }
}

/** Generic info for the rig's parts; a driver's `tips` override these. */
const DEFAULT_TIPS: RigDriver["tips"] = {
  mouse: () => ({ title: "Mouse", note: "Head-fixed, with its front paws on the wheel." }),
  paws: () => ({ title: "Front paws", note: "The mouse turns the wheel with its front paws." }),
  wheel: (_h, rig) => ({ title: "Response wheel", rows: [["velocity", `${rig.wheelSpeed.toFixed(2)} rad/s`]] }),
  screen: (_h, rig) => ({ title: "Screen", rows: [["stimulus", rig.stim.visible ? `Gabor at ${rig.stim.az.toFixed(1)}° azimuth, ${Math.round(rig.stim.contrast * 1000) / 10}% contrast` : "none (grey screen)"]] }),
  spout: () => ({ title: "Water spout" }),
  speaker: () => ({ title: "Speaker" }),
  leftCam: () => ({ title: "Left camera" }),
  rightCam: () => ({ title: "Right camera" }),
  fixation: () => ({ title: "Head-fixation", note: "A head bar implanted on the skull is clamped to these posts so the head stays still for recording. The body rests in a tube." }),
};
