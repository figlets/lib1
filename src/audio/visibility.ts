// "Only what you can see makes a sound": helpers for checking that a sound source is actually shown.
import * as THREE from "three";

/** true if `obj` and all of its ancestors are visible (i.e. three.js would draw it) */
export function shown(obj: THREE.Object3D | null | undefined): boolean {
  for (let o: THREE.Object3D | null | undefined = obj; o; o = o.parent) if (!o.visible) return false;
  return !!obj;
}

/** Tests world points against the camera's view frustum (call `begin` once per frame). */
export class ViewTest {
  private frustum = new THREE.Frustum();
  private m = new THREE.Matrix4();
  begin(cam: THREE.Camera) {
    cam.updateMatrixWorld();
    this.m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m);
    return this;
  }
  /** is the world point on screen (with an optional margin in world units)? */
  sees(p: THREE.Vector3, margin = 0) {
    for (const pl of this.frustum.planes) if (pl.distanceToPoint(p) < -margin) return false;
    return true;
  }
}
