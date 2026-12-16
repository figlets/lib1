// A stylized, procedurally built rodent (a mouse by default; scale it for a rat), facing −z with its
// head at the origin. Shared by the scenes that show the animal: the head-fixed rig, the linear
// track. Units: centimetres, y up.
import * as THREE from "three";

/** Anatomy landmarks of the unscaled model (head-fixed rig coordinates). */
export const RODENT = {
  head: new THREE.Vector3(0, 0.4, 0),
  mouth: new THREE.Vector3(0, -0.25, -1.35),
  eyeR: new THREE.Vector3(0.84, 0.66, -0.5),
  eyeL: new THREE.Vector3(-0.84, 0.66, -0.5),
};

const mat = (color: string, o: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.05, flatShading: true, ...o });
function ellipsoid(rx: number, ry: number, rz: number, m: THREE.Material, detail = 2) {
  const g = new THREE.IcosahedronGeometry(1, detail); g.scale(rx, ry, rz);
  return new THREE.Mesh(g, m);
}

export type Rodent = {
  group: THREE.Group;
  eyes: THREE.Mesh[];
  /** discs on the eyes; scale them with pupil diameter */
  pupils: THREE.Mesh[];
  /** pivots at the mouth; scale.z 0.01 (in) to 1 (out) for a lick */
  tongue: THREE.Mesh;
  /** front paws and forearms */
  paws: THREE.Object3D[];
};

/** Build the rodent. `fur` colours the body (a rat: "#8a7f74"); `pupilColor` the pupil rim. */
export function buildRodent(o: { fur?: string; furDark?: string; pupilColor?: string } = {}): Rodent {
  const fur = mat(o.fur ?? "#a9a3b8"), furDark = mat(o.furDark ?? "#8f88a1"), pink = mat("#e7a3b0");
  const black = new THREE.MeshStandardMaterial({ color: "#050506", roughness: 0.15, metalness: 0.1 });
  const mouse = new THREE.Group(), eyes: THREE.Mesh[] = [], pupils: THREE.Mesh[] = [], paws: THREE.Object3D[] = [];
  const body = ellipsoid(1.55, 1.45, 3.1, fur); body.position.set(0, -0.55, 3.0); body.rotation.x = 0.12; mouse.add(body);
  const head = ellipsoid(1.05, 0.95, 1.35, fur); head.position.copy(RODENT.head); head.rotation.x = 0.18; mouse.add(head);
  const snout = new THREE.Mesh(new THREE.ConeGeometry(0.62, 1.3, 10), fur); snout.rotation.x = -Math.PI / 2 - 0.25; snout.position.set(0, 0.05, -1.2); mouse.add(snout);
  const nose = ellipsoid(0.17, 0.13, 0.13, pink, 1); nose.position.set(0, -0.12, -1.85); mouse.add(nose);
  for (const sx of [-1, 1]) {
    const ear = ellipsoid(0.62, 0.7, 0.16, pink, 1); ear.position.set(sx * 0.78, 1.2, 0.45); ear.rotation.set(-0.2, sx * 0.5, sx * 0.35); mouse.add(ear);
    const eye = ellipsoid(0.24, 0.24, 0.24, black, 2); eye.position.copy(sx > 0 ? RODENT.eyeR : RODENT.eyeL); mouse.add(eye); eyes.push(eye);
    // pupil: a disc on the eye surface, scaled by measured pupil diameter, with a faint rim
    const pupil = new THREE.Mesh(new THREE.CircleGeometry(1, 24), new THREE.MeshBasicMaterial({ color: "#7fd8ff" }));
    // the disc faces outward and a little forward, sitting on the eye's surface
    const n = new THREE.Vector3(sx, 0.1, -0.45).normalize();
    pupil.position.copy(eye.position).addScaledVector(n, 0.245);
    pupil.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    const core = new THREE.Mesh(new THREE.CircleGeometry(0.82, 24), new THREE.MeshBasicMaterial({ color: "#000000" }));
    core.position.z = 0.002; pupil.add(core);
    mouse.add(pupil); pupils.push(pupil);
    // front paw resting on the wheel; hind leg
    const paw = ellipsoid(0.28, 0.2, 0.4, pink, 1); paw.position.set(sx * 0.55, -1.1, -1.55); mouse.add(paw); paws.push(paw);
    const arm = ellipsoid(0.3, 0.75, 0.3, furDark, 1); arm.position.set(sx * 0.6, -0.75, -0.9); arm.rotation.x = 0.7; mouse.add(arm); paws.push(arm);
    const hind = ellipsoid(0.55, 0.45, 0.9, furDark, 1); hind.position.set(sx * 1.05, -1.7, 4.6); mouse.add(hind);
  }
  // whiskers
  const wm = new THREE.LineBasicMaterial({ color: "#d9d4e6", transparent: true, opacity: 0.5 });
  for (const sx of [-1, 1]) for (let k = 0; k < 4; k++) {
    const a = new THREE.Vector3(sx * 0.3, -0.05 - k * 0.07, -1.55), b = a.clone().add(new THREE.Vector3(sx * 1.8, 0.35 - k * 0.25, 0.35 + k * 0.1));
    mouse.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), wm));
  }
  // tail
  const tailCurve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, -1.2, 5.9), new THREE.Vector3(0.5, -2.2, 8), new THREE.Vector3(-0.8, -3.0, 10.5), new THREE.Vector3(0.6, -3.4, 13)]);
  mouse.add(new THREE.Mesh(new THREE.TubeGeometry(tailCurve, 40, 0.16, 6), pink));
  // tongue (pivots at the mouth, extends toward the spout)
  const tg = new THREE.CapsuleGeometry(0.13, 0.5, 4, 8); tg.rotateX(Math.PI / 2); tg.translate(0, 0, -0.32);
  const tongue = new THREE.Mesh(tg, mat("#ff6f8f", { emissive: "#ff2d5a", emissiveIntensity: 0.4 }));
  tongue.position.copy(RODENT.mouth); tongue.rotation.x = 0.35; tongue.scale.set(1, 1, 0.01); mouse.add(tongue);
  if (o.pupilColor) for (const p of pupils) (p.material as THREE.MeshBasicMaterial).color.set(o.pupilColor);
  return { group: mouse, eyes, pupils, tongue, paws };
}
