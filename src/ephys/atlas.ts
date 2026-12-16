// Allen Mouse Brain CCFv3 assets built by tools/build_atlas.py: the structure ontology (names,
// acronyms, colours, hierarchy) and decimated structure meshes in CCF µm (PIR axes).
// Coordinates helpers convert between CCF and the IBL-Bregma RAS convention.
import * as THREE from "three";

export type Structure = { id: number; acronym: string; name: string; color: string; parent: number | null };

/** CCF position of bregma (µm), as used by IBL: AP, DV, ML. */
export const BREGMA_CCF = { ap: 5400, dv: 332, ml: 5739 };

/** IBL-Bregma RAS (µm: x right, y anterior, z up) → CCF PIR (µm: x posterior, y inferior, z right). */
export function rasToCcf(x: number, y: number, z: number): [number, number, number] {
  return [BREGMA_CCF.ap - y, BREGMA_CCF.dv - z, BREGMA_CCF.ml + x];
}
/** CCF PIR → IBL-Bregma RAS. */
export function ccfToRas(ap: number, dv: number, ml: number): [number, number, number] {
  return [ml - BREGMA_CCF.ml, BREGMA_CCF.ap - ap, BREGMA_CCF.dv - dv];
}

/**
 * The Allen CCF atlas assets (structures.json + meshes/), hosted with this library:
 * pass it wherever an atlas base is taken, e.g. `new AllenAtlas(ATLAS_URL)`.
 * (Apps may instead serve their own copy, e.g. "./atlas" from their public/ folder.)
 */
export const ATLAS_URL = "https://figlets.github.io/lib1/assets/atlas";

export class AllenAtlas {
  private structures: Promise<Structure[]> | null = null;
  private byId = new Map<number, Structure>();
  private byAcr = new Map<string, Structure>();
  private meshes = new Map<number, Promise<THREE.BufferGeometry | null>>();

  constructor(readonly base: string) {}
  /** Loads the ontology on first call (nothing is fetched before). */
  ready() {
    this.structures ??= fetch(`${this.base}/structures.json`).then((r) => r.json()).then((list: Structure[]) => {
      for (const s of list) { this.byId.set(s.id, s); this.byAcr.set(s.acronym, s); }
      return list;
    });
    return this.structures;
  }
  get(idOrAcronym: number | string): Structure | undefined {
    return typeof idOrAcronym === "number" ? this.byId.get(Math.abs(idOrAcronym)) : this.byAcr.get(idOrAcronym);
  }
  /** Ancestors from the root down to s (inclusive). */
  path(s: Structure): Structure[] {
    const out: Structure[] = [];
    for (let c: Structure | undefined = s; c; c = c.parent != null ? this.byId.get(c.parent) : undefined) out.unshift(c);
    return out;
  }
  /**
   * Mesh for a structure in CCF µm (PIR), or null if none was built. Positions are left in CCF;
   * place them with a transform (see `ccfToSceneMatrix`).
   */
  mesh(id: number): Promise<THREE.BufferGeometry | null> {
    let p = this.meshes.get(id);
    if (!p) {
      p = fetch(`${this.base}/meshes/${id}.bin`).then(async (r) => {
        if (!r.ok || (r.headers.get("content-type") ?? "").includes("html")) return null;
        const buf = await r.arrayBuffer(), dv = new DataView(buf);
        const nv = dv.getUint32(0, true), nt = dv.getUint32(4, true);
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(buf, 8, nv * 3), 3));
        g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, 8 + nv * 12, nt * 3), 1));
        g.computeVertexNormals();
        return g;
      }).catch(() => null);
      this.meshes.set(id, p);
    }
    return p;
  }
}

/**
 * Matrix taking CCF µm (PIR) to a scene frame where +x = animal's right, +y = up, −z = anterior,
 * `unit` scene units per µm, with bregma at `bregma` (scene coordinates).
 */
export function ccfToSceneMatrix(bregma: THREE.Vector3, unit: number): THREE.Matrix4 {
  // scene.x = (ml − bregma.ml), scene.y = (bregma.dv − dv), scene.z = (ap − bregma.ap)
  const m = new THREE.Matrix4().set(
    0, 0, unit, -BREGMA_CCF.ml * unit + bregma.x,
    0, -unit, 0, BREGMA_CCF.dv * unit + bregma.y,
    unit, 0, 0, -BREGMA_CCF.ap * unit + bregma.z,
    0, 0, 0, 1,
  );
  return m;
}
/** IBL-Bregma RAS µm → the same scene frame. */
export function rasToScene(x: number, y: number, z: number, bregma: THREE.Vector3, unit: number, out = new THREE.Vector3()) {
  return out.set(bregma.x + x * unit, bregma.y + z * unit, bregma.z - y * unit);
}
