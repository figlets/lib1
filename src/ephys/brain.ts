// The brain, shown enlarged beside the rig with a leader line to the mouse's head: the Allen CCF
// brain outline, the regions the probes pass through, and the probes placed by their
// histology-aligned channel coordinates. Units and spikes are a separate layer (spikes-layer.ts)
// that draws into this brain's frame and makes its regions glow with activity.
import * as THREE from "three";
import { textSprite, type StageFrame as FrameContext, type Layer, type Stage } from "../scene3d/index";
import { type TipContent, type TipAction } from "../layout/index";
import { AllenAtlas, ccfToSceneMatrix, rasToScene, type Structure } from "./atlas";
import type { Probes, Probe } from "./ephys";

/**
 * Inside the brain group, bregma is at the origin and 1 µm = 1e-4 local units (cm at true scale);
 * the group is placed at BRAIN_POS and scaled by BRAIN_SCALE.
 */
export const BREGMA = new THREE.Vector3(0, 0, 0);
export const UM = 1e-4;
export const BRAIN_POS = new THREE.Vector3(0, 19.5, 2);
export const BRAIN_SCALE = 11;
/** where the leader line touches the mouse (top of the head, near bregma) */
export const HEAD_TOP = new THREE.Vector3(0, 1.32, 0.1);
/** brain centre relative to bregma (local units) */
export const BRAIN_CENTER = new THREE.Vector3(0, -0.37, 0.13);
/** world position of a point given relative to bregma in local brain units */
export const brainWorld = (local: THREE.Vector3) => local.clone().multiplyScalar(BRAIN_SCALE).add(BRAIN_POS);

/**
 * Where the enlarged brain sits in the scene. The defaults suit the head-fixed mouse rig
 * (@session-stage/rig): above the rig, with a dashed leader line to the top of the mouse's head.
 * `headTop: null` drops the leader line (a scene without a mouse).
 */
export type BrainPlacement = { pos?: THREE.Vector3; scale?: number; headTop?: THREE.Vector3 | null };
/** drawn shank length beyond the top recording site (the real shank is 10 mm; this keeps the view compact) */
const SHANK_ABOVE_UM = 2500;

const fresnelVS = `
varying vec3 vN; varying vec3 vV;
void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`;
const fresnelFS = `
uniform vec3 uColor; uniform float uBase, uRim, uGlow;
varying vec3 vN; varying vec3 vV;
void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
  float a = uBase + uRim * f + uGlow * (0.25 + 0.75 * f);
  gl_FragColor = vec4(uColor * (1.0 + 1.5 * uGlow), clamp(a, 0.0, 1.0)); }`;
function fresnel(color: string, base: number, rim: number) {
  return new THREE.ShaderMaterial({
    vertexShader: fresnelVS, fragmentShader: fresnelFS, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uColor: { value: new THREE.Color(color) }, uBase: { value: base }, uRim: { value: rim }, uGlow: { value: 0 } },
  });
}

/** What the spikes layer tells the brain (for glow and for the probe/region info). */
export type SpikeInfo = {
  unitsOnProbe(probe: string): number;
  region(acr: string): { units: number; activity: number } | null;
};

export class BrainLayer implements Layer {
  readonly id = "brain";
  readonly label = "Brain";
  readonly object = new THREE.Group();      // world space: the enlarged brain + the leader line
  /** brain-local frame (bregma at origin), placed and scaled; other layers may add to it */
  readonly inner = new THREE.Group();
  resources;
  readonly atlas: AllenAtlas;
  private ccf = new THREE.Group();          // children in CCF µm, transformed into the brain frame
  private regionMeshes = new Map<string, THREE.Mesh>();
  private built = false;
  /** set each frame by the spikes layer (cleared after use, so glow fades when spikes are hidden) */
  glowTargets = new Map<string, number>();
  spikeInfo: SpikeInfo | null = null;
  /** hidden without losing its state */
  visible = true;
  /** set by the app: extra buttons in a probe's info */
  probeActions: (probe: string) => TipAction[] = () => [];

  readonly pos: THREE.Vector3;
  readonly scale: number;
  constructor(private probes: Probes, atlasBase: string, placement: BrainPlacement = {}) {
    this.pos = placement.pos ?? BRAIN_POS; this.scale = placement.scale ?? BRAIN_SCALE;
    const headTop = placement.headTop === undefined ? HEAD_TOP : placement.headTop;
    this.atlas = new AllenAtlas(atlasBase);
    this.resources = [probes];
    this.ccf.matrixAutoUpdate = false;
    this.ccf.matrix.copy(ccfToSceneMatrix(BREGMA, UM));
    this.inner.position.copy(this.pos); this.inner.scale.setScalar(this.scale);
    this.inner.add(this.ccf);
    this.object.add(this.inner);
    this.inner.updateMatrixWorld(true);
    // leader line: from the top of the head to the enlarged brain's surface
    if (headTop) {
      const c = this.world(BRAIN_CENTER), dir = headTop.clone().sub(c).normalize();
      const end = c.clone().addScaledVector(dir, 0.42 * this.scale);
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([headTop, end]),
        new THREE.LineDashedMaterial({ color: "#7fb2ff", dashSize: 0.6, gapSize: 0.4, transparent: true, opacity: 0.6 }));
      line.computeLineDistances(); this.object.add(line);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), new THREE.MeshBasicMaterial({ color: "#7fb2ff" }));
      dot.position.copy(headTop); this.object.add(dot);
    }
    const lbl = textSprite(`brain (×${this.scale})`, "#7f9ab8", 0.8); lbl.position.copy(this.world(new THREE.Vector3(0, -0.95, 0.15))); this.object.add(lbl);
  }

  /** brain-local (CCF scene units, before enlargement) → world */
  world(local: THREE.Vector3) { return local.clone().multiplyScalar(this.scale).add(this.pos); }
  /** the brain's centre in the world (camera views aim here) */
  center() { return this.world(BRAIN_CENTER); }
  anchor = () => this.center();
  busy = () => !this.built && (this.probes.state.status === "loading" || this.probes.state.status === "idle");

  attach(stage: Stage) {
    this.atlas.ready().then(async () => {
      const g = await this.atlas.mesh(997);
      if (!g) return;
      const root = new THREE.Mesh(g, fresnel("#a8c8ff", 0.035, 0.6));
      root.renderOrder = 2;
      this.ccf.add(root);
      stage.hoverable(root, ({ hit }) => this.pointTip(hit.point), false, -1, true);
    });
    Promise.all([this.probes.load(), this.atlas.ready()]).then(() => this.buildProbes(stage));
  }

  /** Allen colour of a region acronym (grey for unknown/root) */
  regionColor = (acr: string) => this.atlas.get(acr)?.color ?? "#6b7480";
  /** IBL-Bregma RAS (µm) → world position */
  rasToWorld(ras: [number, number, number]) { return rasToScene(...ras, BREGMA, UM).applyMatrix4(this.inner.matrixWorld); }

  private buildProbes(stage: Stage) {
    if (!this.probes.ready) return;
    const regions = new Set<string>();
    for (const p of this.probes.list) {
      const G = new THREE.Group(); G.name = p.name;
      const ch = p.channels; if (!ch.length) continue;
      const tip = rasToScene(...ch[0].ras, BREGMA, UM), top = rasToScene(...ch[ch.length - 1].ras, BREGMA, UM);
      const dir = top.clone().sub(tip).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const len = tip.distanceTo(top) + SHANK_ABOVE_UM * UM;
      // shank (exaggerated width so it stays visible), recording-site strip coloured by region, headstage
      const shank = new THREE.Mesh(new THREE.BoxGeometry(0.012, len, 0.004), new THREE.MeshStandardMaterial({ color: "#c9d2dc", metalness: 0.8, roughness: 0.3, emissive: "#22303f" }));
      shank.position.copy(tip).addScaledVector(dir, len / 2); shank.quaternion.copy(q); G.add(shank);
      for (const run of p.runs) {
        if (run.beryl === "root" || run.beryl === "void") continue;
        regions.add(run.beryl);
        const a = rasToScene(...ch[run.from].ras, BREGMA, UM), b = rasToScene(...ch[run.to].ras, BREGMA, UM);
        const l = Math.max(0.004, a.distanceTo(b) + 0.002);
        const seg = new THREE.Mesh(new THREE.BoxGeometry(0.02, l, 0.006), new THREE.MeshBasicMaterial({ color: this.regionColor(run.beryl), toneMapped: false }));
        seg.position.copy(a).lerp(b, 0.5); seg.quaternion.copy(q); seg.userData.beryl = run.beryl; G.add(seg);
      }
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.25, 0.05), new THREE.MeshStandardMaterial({ color: "#2b6e4f", roughness: 0.6, metalness: 0.2 }));
      head.position.copy(tip).addScaledVector(dir, len + 0.12); head.quaternion.copy(q); G.add(head);
      const lbl = textSprite(p.name, "#9fd8b5", 0.07); lbl.position.copy(tip).addScaledVector(dir, len + 0.32); G.add(lbl);
      this.inner.add(G);
      stage.hoverable(G, ({ hit }) => this.probeTip(p, hit.object.userData.beryl as string | undefined), true, 2);
    }
    // region meshes (from the atlas build), coloured with Allen colours
    for (const acr of regions) {
      const st = this.atlas.get(acr); if (!st) continue;
      this.atlas.mesh(st.id).then((g) => {
        if (!g) return;
        const m = new THREE.Mesh(g, fresnel(st.color, 0.1, 0.65));
        m.renderOrder = 3; m.userData.acr = acr;
        this.ccf.add(m); this.regionMeshes.set(acr, m);
        stage.hoverable(m, () => this.regionTip(st), false, 1);
      });
    }
    this.built = true;
  }

  update(f: FrameContext) {
    for (const [acr, m] of this.regionMeshes) {
      const u = (m.material as THREE.ShaderMaterial).uniforms.uGlow;
      u.value += ((this.glowTargets.get(acr) ?? 0) - u.value) * Math.min(1, f.dt * 10);
    }
    this.glowTargets.clear();
  }

  // ------------------------------------------------------------------ info
  private probeTip(p: Probe, beryl?: string): TipContent {
    const tr = p.trajectories.find((x) => /aligned/i.test(x.source)) ?? p.trajectories.at(-1);
    const seq = p.runs.map((r) => r.beryl).filter((b, i, a) => b !== "root" && b !== "void" && b !== a[i - 1]);
    const regs = seq.filter((b, i) => b !== seq[i - 1]).map((b) => `<span style="color:${this.regionColor(b)}">${b}</span>`);
    const rows: [string, string][] = [
      ["model", `${p.model || "Neuropixels"} · ${p.channels.length} channels`],
      ["regions", regs.reverse().join(" › ") + " (surface → tip)"],
    ];
    if (this.spikeInfo) { const n = this.spikeInfo.unitsOnProbe(p.name); rows.push(["units", n ? `${n} pass IBL quality control` : "none passed IBL quality control"]); }
    if (tr) rows.push(["insertion", `ML ${tr.ml.toFixed(0)}, AP ${tr.ap.toFixed(0)} µm · depth ${tr.depth.toFixed(0)} µm · θ ${tr.theta.toFixed(1)}°, φ ${tr.phi.toFixed(0)}° (${tr.source})`]);
    if (beryl) { const st = this.atlas.get(beryl); rows.unshift(["here", `<b style="color:${this.regionColor(beryl)}">${st?.name ?? beryl}</b> (${beryl})`]); }
    return { title: `${p.name}`, rows, note: "Placed from histology-aligned channel coordinates (IBL-Bregma). The coloured strip marks the recording sites, coloured by region.", actions: this.probeActions(p.name) };
  }
  private regionTip(st: Structure): TipContent {
    const path = this.atlas.path(st).slice(1).map((x) => x.acronym).join(" › ");
    const rows: [string, string][] = [["hierarchy", path]];
    const r = this.spikeInfo?.region(st.acronym);
    if (this.spikeInfo) rows.push(["units here", r && r.units ? `${r.units} · activity ${(r.activity * 100).toFixed(0)}%` : "none recorded"]);
    return { title: `${st.name} (${st.acronym})`, color: st.color, rows, note: "Allen CCFv3 region crossed by a probe. With spikes shown, it glows with the activity of the units recorded inside it." };
  }
  private pointTip(world: THREE.Vector3): TipContent {
    const p = this.inner.worldToLocal(world.clone());
    const ras = [(p.x - BREGMA.x) / UM, -(p.z - BREGMA.z) / UM, (p.y - BREGMA.y) / UM];
    return { title: "Brain (Allen CCFv3)", rows: [["surface point", `ML ${(ras[0] / 1000).toFixed(2)}, AP ${(ras[1] / 1000).toFixed(2)}, DV ${(ras[2] / 1000).toFixed(2)} mm from bregma`]], note: `Outline of the whole mouse brain from the Allen Mouse Brain Common Coordinate Framework, enlarged ${this.scale}×; the dashed line points to where it sits in the head.` };
  }
}
