// A rodent linear track as a stylized scene: an elevated track with a reward well at each end, a
// sleep box (a flower pot, as in many sleep studies) beside it, and the animal. A TrackDriver says
// where the animal is (on the track, in the pot, or unknown) and which events happened (rewards,
// air puffs, ripples), which sound where they happen. Units: centimetres, y up, track along x.
import * as THREE from "three";
import type { Resource, Events } from "../core/index";
import { textSprite, type StageFrame as FrameContext, type Layer, type Stage, type HoverInfo } from "../scene3d/index";
import { NoiseVoice, ToneVoice, type SpatialSource } from "../audio/index";
import type { TipContent, TipAction } from "../layout/index";
import { buildRodent, type Rodent } from "./rodent";

export const TRACK = { length: 180, width: 8, height: 30, potPos: new THREE.Vector3(0, 0, 42) };
const ENDS = { left: new THREE.Vector3(-TRACK.length / 2 + 6, TRACK.height + 1.5, 0), right: new THREE.Vector3(TRACK.length / 2 - 6, TRACK.height + 1.5, 0) };

/** Where the animal is: on the track at x (−1 = left end, +1 = right end), in the pot, or not known. */
export type Whereabouts =
  | { place: "track"; x: number; facing: 1 | -1; /** the position is inferred, not measured (drawn fainter, said in its info) */ inferred?: boolean }
  | { place: "pot"; asleep?: boolean }
  | { place: "away" };

export type TrackEffects = {
  /** valve click and a glow at that end's well */
  reward(end: "left" | "right"): void;
  /** a puff of air at the animal (a hiss and a white burst) */
  puff(): void;
  /** a short chirp from the animal's head (e.g. a hippocampal ripple) */
  chirp(freq?: number, seconds?: number): void;
};
export type TrackPart = "track" | "leftWell" | "rightWell" | "pot" | "animal";
export type TrackDriver = {
  resources?: Resource[];
  /** where the animal is at t */
  where?(t: number): Whereabouts;
  /** events crossed in (t0, t1] while playing forward */
  events?(t0: number, t1: number, fx: TrackEffects): void;
  /** info for the parts */
  tips?: Partial<Record<TrackPart, (h: HoverInfo) => TipContent | null>>;
};

const mat = (color: string, o: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0.05, flatShading: true, ...o });

export class TrackLayer implements Layer {
  readonly id = "track";
  readonly label = "Linear track";
  readonly object = new THREE.Group();
  resources: Resource[];
  /** set by the app: buttons offered in a part's info */
  actionsFor: (part: TrackPart) => TipAction[] = () => [];
  private parts: Partial<Record<TrackPart, THREE.Object3D[]>> = {};
  private animal: Rodent;
  private animalRoot = new THREE.Group();
  private wells: Record<"left" | "right", { light: THREE.PointLight; cup: THREE.Mesh; src?: SpatialSource; glow: number }>;
  private mist: THREE.Mesh;
  private headSrc?: SpatialSource; private puffSrc?: SpatialSource;
  private pulse = { puff: 0 };
  private target = new THREE.Vector3(); private yaw = 0; private opacity = 1;
  readonly fx: TrackEffects = {
    reward: (end) => { const w = this.wells[end]; w.glow = 1; w.src?.click(900, 0.22, 0.012); },
    puff: () => { this.pulse.puff = 1; this.puffSrc?.noise(0.25, 0.18, { type: "highpass", freq: 2500, attack: 0.005 }); },
    chirp: (f = 180, d = 0.05) => { this.headSrc?.tone(f, d, 0.12, "sine"); },
  };

  constructor(private d: TrackDriver = {}, o: { fur?: string; scale?: number } = {}) {
    this.resources = d.resources ?? [];
    const G = this.object, tag = <T extends THREE.Object3D>(p: TrackPart, x: T) => { (this.parts[p] ??= []).push(x); return x; };
    // floor
    const floor = new THREE.Mesh(new THREE.CircleGeometry(150, 64), new THREE.MeshStandardMaterial({ color: "#0d1117", roughness: 1 }));
    floor.rotation.x = -Math.PI / 2; G.add(floor);
    const grid = new THREE.PolarGridHelper(150, 16, 10, 64, 0x1d2633, 0x161d27); grid.position.y = 0.02; G.add(grid);
    // track on legs
    const wood = mat("#4a4f5a");
    const plank = new THREE.Mesh(new THREE.BoxGeometry(TRACK.length, 1.5, TRACK.width), wood);
    plank.position.set(0, TRACK.height, 0); G.add(tag("track", plank));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(2, TRACK.height, 2), mat("#2a2f38"));
      leg.position.set(sx * (TRACK.length / 2 - 8), TRACK.height / 2, sz * (TRACK.width / 2 - 1)); G.add(tag("track", leg));
    }
    // reward wells
    const mk = (end: "left" | "right") => {
      const p = ENDS[end];
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.2, 1.6, 20), mat("#7d8796", { metalness: 0.5, roughness: 0.35 }));
      cup.position.copy(p).add(new THREE.Vector3(Math.sign(p.x) * 3, 0, 0)); G.add(tag(end === "left" ? "leftWell" : "rightWell", cup));
      const light = new THREE.PointLight("#57e389", 0, 14); light.position.copy(cup.position).add(new THREE.Vector3(0, 2, 0)); G.add(light);
      const lbl = textSprite(`${end} reward`, "#55657a", 2.2); lbl.position.copy(cup.position).add(new THREE.Vector3(0, 6, 0)); G.add(lbl);
      return { light, cup, glow: 0 };
    };
    this.wells = { left: mk("left"), right: mk("right") };
    // sleep box: a flower pot beside the track
    // low and wide enough for a curled-up rat to stay inside and be seen from above
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(21, 17, 11, 40, 1, true), mat("#8a5a3c", { side: THREE.DoubleSide }));
    pot.position.copy(TRACK.potPos).add(new THREE.Vector3(0, 5.5, 0)); G.add(tag("pot", pot));
    const potBase = new THREE.Mesh(new THREE.CircleGeometry(17, 40), mat("#6e4730")); potBase.rotation.x = -Math.PI / 2; potBase.position.copy(TRACK.potPos).add(new THREE.Vector3(0, 0.3, 0)); G.add(tag("pot", potBase));
    const potLbl = textSprite("sleep box", "#55657a", 2.2); potLbl.position.copy(TRACK.potPos).add(new THREE.Vector3(0, 17, 0)); G.add(potLbl);
    // the animal (a rat by default: the rodent model, larger and browner)
    this.animal = buildRodent({ fur: o.fur ?? "#8d8378", furDark: "#766d63" });
    this.animal.group.scale.setScalar(o.scale ?? 1.8);
    this.animalRoot.add(this.animal.group); G.add(tag("animal", this.animalRoot));
    // air-puff burst (shown at the animal)
    this.mist = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: "#e8f1ff", transparent: true, opacity: 0 }));
    G.add(this.mist);
    // lights
    G.add(new THREE.HemisphereLight("#bcd3ff", "#1a1410", 1.1));
    const key = new THREE.DirectionalLight("#ffffff", 1.4); key.position.set(40, 120, 60); G.add(key);
  }

  anchor = () => this.animalRoot.position.clone().add(new THREE.Vector3(0, 6, 0));

  attach(stage: Stage) {
    const A = stage.audio;
    for (const end of ["left", "right"] as const) this.wells[end].src = A.source(this.wells[end].cup.position, 1, "task");
    this.headSrc = A.source(new THREE.Vector3(), 1, "ripples");
    this.puffSrc = A.source(new THREE.Vector3(), 1, "task");
    const tips: Record<TrackPart, (h: HoverInfo) => TipContent | null> = {
      track: () => ({ title: "Linear track", note: "An elevated track; the animal runs back and forth between the reward wells at its ends." }),
      leftWell: () => ({ title: "Left reward well" }), rightWell: () => ({ title: "Right reward well" }),
      pot: () => ({ title: "Sleep box", note: "Where the animal rests and sleeps between the sessions on the track." }),
      animal: () => ({ title: "Animal" }),
      ...this.d.tips,
    } as Record<TrackPart, (h: HoverInfo) => TipContent | null>;
    for (const [name, objs] of Object.entries(this.parts) as [TrackPart, THREE.Object3D[]][]) {
      const f = tips[name]; if (!f) continue;
      const withActions = (h: HoverInfo) => { const c = f(h); if (c && typeof c !== "string") c.actions = this.actionsFor(name); return c; };
      objs.forEach((obj, i) => stage.hoverable(obj, withActions, true, 0, i === 0));
    }
  }

  update(f: FrameContext) {
    const t = f.t, dt = f.dt, D = this.d;
    const w = D.where?.(t) ?? { place: "away" as const };
    // where the animal goes, and how it sits
    let pos: THREE.Vector3, yaw = this.yaw, pitch = 0, visible = true, opacity = 1;
    if (w.place === "track") {
      pos = new THREE.Vector3(w.x * (TRACK.length / 2 - 12), TRACK.height + 1.5 + 2.2, 0);
      yaw = w.facing > 0 ? -Math.PI / 2 : Math.PI / 2;   // the model faces −z; turn it along the track
      opacity = w.inferred ? 0.55 : 1;
    } else if (w.place === "pot") {
      pos = TRACK.potPos.clone().add(new THREE.Vector3(0, 3.4, -2));
      yaw = 0.6; pitch = w.asleep ? 0.12 : 0;
    } else { pos = this.animalRoot.position.clone(); visible = false; }
    const jump = f.jumped || this.animalRoot.position.distanceTo(pos) > 80;
    const k = jump ? 1 : Math.min(1, dt * 2.5);
    this.animalRoot.position.lerp(pos, k);
    this.yaw += (yaw - this.yaw) * (jump ? 1 : Math.min(1, dt * 4));
    this.animalRoot.rotation.set(pitch, this.yaw, 0);
    this.animalRoot.visible = visible;
    if (opacity !== this.opacity) {
      this.opacity = opacity;
      this.animal.group.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m) { m.transparent = opacity < 1; m.opacity = opacity; } });
    }
    const head = this.animalRoot.position.clone().add(new THREE.Vector3(0, 2, 0));
    this.headSrc?.setPosition(head); this.puffSrc?.setPosition(head);

    if (f.playing && !f.jumped) D.events?.(f.prevT, t, this.fx);
    // decays (wall time)
    for (const end of ["left", "right"] as const) { const W = this.wells[end]; W.glow *= Math.exp(-dt / 0.4); W.light.intensity = W.glow * 60; }
    this.pulse.puff *= Math.exp(-dt / 0.3);
    const M = this.mist.material as THREE.MeshBasicMaterial;
    M.opacity = 0.6 * this.pulse.puff; this.mist.visible = this.pulse.puff > 0.02 && visible;
    this.mist.position.copy(head); this.mist.scale.setScalar(2 + 8 * (1 - this.pulse.puff));
  }
}
