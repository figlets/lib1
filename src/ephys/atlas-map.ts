// A brain map for many sessions at once: the Allen CCF brain outline with a point per unit (IBL-Bregma
// RAS µm), each with its own colour, e.g. every unit of a study coloured by a test or by its
// region's result. Hovering a point shows the app's info for it (with buttons, e.g. "open its
// session"). The brain sits at `pos`, `scale` scene units per cm, bregma at its origin.
import * as THREE from "three";
import type { Layer, Stage } from "../scene3d/index";
import type { TipContent } from "../layout/index";
import { AllenAtlas, ccfToSceneMatrix, rasToScene } from "./atlas";
import { BRAIN_CENTER, BREGMA, UM } from "./brain";

const outlineVS = `varying vec3 vN; varying vec3 vV;
void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`;
const outlineFS = `uniform vec3 uColor; varying vec3 vN; varying vec3 vV;
void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2); gl_FragColor = vec4(uColor, clamp(0.03 + 0.55 * f, 0.0, 1.0)); }`;

export class AtlasMapLayer implements Layer {
  readonly id = "atlas-map";
  readonly label = "Brain map";
  readonly object = new THREE.Group();
  readonly inner = new THREE.Group();
  readonly atlas: AllenAtlas;
  private ccf = new THREE.Group();
  private points: THREE.Points | null = null;
  private geo = new THREE.BufferGeometry();
  private mat = new THREE.PointsMaterial({ size: 3, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false });
  private stage: Stage | null = null;
  private offHover: (() => void) | null = null;
  /** info for point i (null: none) */
  pointTip: (i: number) => TipContent | null = () => null;
  /** which point indices can be hovered (e.g. not the greyed-out ones) */
  pickable: (i: number) => boolean = () => true;
  constructor(atlasBase: string | AllenAtlas, readonly pos = new THREE.Vector3(0, 0, 0), readonly scale = 10) {
    this.atlas = typeof atlasBase === "string" ? new AllenAtlas(atlasBase) : atlasBase;
    this.ccf.matrixAutoUpdate = false;
    this.ccf.matrix.copy(ccfToSceneMatrix(BREGMA, UM));
    this.inner.position.copy(pos); this.inner.scale.setScalar(scale);
    this.inner.add(this.ccf); this.object.add(this.inner);
    this.inner.updateMatrixWorld(true);
  }
  /** the brain's centre in the world (aim the camera here) */
  center() { return BRAIN_CENTER.clone().multiplyScalar(this.scale).add(this.pos); }

  attach(stage: Stage) {
    this.stage = stage;
    stage.ray.params.Points = { threshold: 0.012 * this.scale };
    this.atlas.ready().then(async () => {
      const g = await this.atlas.mesh(997); if (!g) return;
      const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: outlineVS, fragmentShader: outlineFS, transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { uColor: { value: new THREE.Color("#a8c8ff") } } }));
      m.renderOrder = 1; this.ccf.add(m);
    });
    this.bindHover();
  }
  detach() { this.offHover?.(); this.offHover = null; this.stage = null; }

  /**
   * Set the points: `ras` holds x, y, z (µm) per point, `colors` r, g, b (0–1) per point. Points with
   * NaN coordinates aren't drawn.
   */
  setPoints(ras: ArrayLike<number>, colors: ArrayLike<number>) {
    const n = Math.floor(ras.length / 3), p = new Float32Array(3 * n), v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const x = ras[3 * i], y = ras[3 * i + 1], z = ras[3 * i + 2];
      if (!(x === x && y === y && z === z)) { p[3 * i] = p[3 * i + 1] = p[3 * i + 2] = NaN; continue; }
      rasToScene(x, y, z, BREGMA, UM, v); p[3 * i] = v.x; p[3 * i + 1] = v.y; p[3 * i + 2] = v.z;
    }
    this.geo.dispose(); this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute("position", new THREE.BufferAttribute(p, 3));
    this.geo.setAttribute("color", new THREE.BufferAttribute(Float32Array.from(colors), 3));
    this.geo.computeBoundingSphere();
    if (this.points) this.inner.remove(this.points);
    this.points = new THREE.Points(this.geo, this.mat); this.points.renderOrder = 2;
    this.inner.add(this.points);
    this.bindHover();
  }
  /** recolour without moving the points */
  setColors(colors: ArrayLike<number>) {
    const a = this.geo.getAttribute("color") as THREE.BufferAttribute | undefined;
    if (!a || a.array.length !== colors.length) return;
    (a.array as Float32Array).set(colors); a.needsUpdate = true;
  }
  /** point size in pixels */
  setPointSize(px: number) { this.mat.size = px; }
  /** world position of point i */
  pointWorld(i: number): THREE.Vector3 | null {
    const a = this.geo.getAttribute("position") as THREE.BufferAttribute | undefined; if (!a || i >= a.count) return null;
    const v = new THREE.Vector3(a.getX(i), a.getY(i), a.getZ(i)); if (!(v.x === v.x)) return null;
    return v.applyMatrix4(this.inner.matrixWorld);
  }

  private bindHover() {
    this.offHover?.(); this.offHover = null;
    if (!this.stage || !this.points) return;
    this.offHover = this.stage.hoverable(this.points, ({ hit }) => (hit.index != null && this.pickable(hit.index) ? this.pointTip(hit.index) : null), { highlight: false, priority: 2, marker: false });
  }
}
