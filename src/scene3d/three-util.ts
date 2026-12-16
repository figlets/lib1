import * as THREE from "three";

/** A camera-facing text label, `h` world units tall. */
export function textSprite(text: string, color = "#cfd8e3", h = 1, weight = 600) {
  const cv = document.createElement("canvas"), g = cv.getContext("2d")!, fs = 64;
  const font = `${weight} ${fs}px Inter, -apple-system, system-ui, sans-serif`;
  g.font = font;
  cv.width = Math.ceil(g.measureText(text).width) + 16; cv.height = fs + 20;
  g.font = font; g.fillStyle = color; g.textBaseline = "middle"; g.fillText(text, 8, cv.height / 2);
  const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace; tx.minFilter = THREE.LinearFilter;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tx, transparent: true, depthWrite: false }));
  sp.scale.set((h * cv.width) / cv.height, h, 1);
  return sp;
}
