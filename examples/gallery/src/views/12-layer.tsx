// An imperative Layer: when building in three.js directly is simpler than JSX (procedural models,
// many objects), write a class with an `object`, its `resources`, and `update(f)` called every frame
// with the shared clock; mount it with <StageLayer>. While its data is loading (or `busy()`), a
// spinner floats at its `anchor`. This one is a gauge for the streamed wheel signal.
import { useMemo } from "react";
import * as THREE from "three";
import { Transport } from "@figlets/lib1/timeline";
import { Scene3D, StageLayer, textSprite, view, type Layer, type Stage, type StageFrame } from "@figlets/lib1/scene3d";
import { useSynthRange, wheel } from "../synth";

class WheelGauge implements Layer {
  readonly id = "gauge";
  readonly label = "Wheel gauge";
  readonly object = new THREE.Group();
  readonly resources = [wheel];
  private needle: THREE.Mesh;
  private readout = textSprite(" ", "#cfd8e3", 0.6);
  private t = 0;
  constructor() {
    const dial = new THREE.Mesh(new THREE.RingGeometry(2.6, 3, 64, 1, Math.PI * 0.1, Math.PI * 0.8), new THREE.MeshBasicMaterial({ color: "#2f5d8f", side: THREE.DoubleSide }));
    this.needle = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.7, 0.05), new THREE.MeshBasicMaterial({ color: "#ffd36b" }));
    this.needle.geometry.translate(0, 1.35, 0);
    this.readout.position.set(0, -0.7, 0);
    this.object.add(dial, this.needle, this.readout, textSprite("wheel speed", "#7f9ab8", 0.45).translateY(3.5));
  }
  anchor = () => new THREE.Vector3(0, 1.5, 0.5);
  /** busy while the chunk at the playhead hasn't arrived */
  busy = () => wheel.state.status !== "ready" || !wheel.has(this.t);
  attach(stage: Stage) {
    stage.hoverable(this.object, ({ frame }) => ({ title: "Wheel gauge", rows: [["speed", `${wheel.value(frame.t).toFixed(1)}`]], note: "A Layer drawn in three.js directly." }));
  }
  update(f: StageFrame) {
    this.t = f.t;
    wheel.want(f.t - 1, f.t + 2 + (f.playing ? 10 * f.rate : 0));   // keep the chunks around the playhead
    const v = wheel.value(f.t);
    if (v === v) this.needle.rotation.z = -Math.max(-1, Math.min(1, v / 25)) * Math.PI * 0.4;
    const txt = v === v ? v.toFixed(1) : "…";
    if (this.readout.userData.txt !== txt) {   // redraw the label only when it changes
      this.readout.userData.txt = txt;
      const next = textSprite(txt, "#cfd8e3", 0.6); (this.readout.material as THREE.SpriteMaterial).map = (next.material as THREE.SpriteMaterial).map; this.readout.scale.copy(next.scale);
    }
  }
}

export const meta = { title: "Imperative layers", pkg: "scene3d", blurb: "A gauge built in three.js as a Layer, reading a streamed signal every frame. Seek far away: the spinner shows while that chunk arrives. Hover the gauge for its info." };

export default function LayerView() {
  useSynthRange();
  const gauge = useMemo(() => new WheelGauge(), []);
  return (
    <div className="g-col">
      <Transport />
      <div className="g-fill"><Scene3D views={[view([0, 1.5, 9], [0, 1.5, 0], "Front")]} background="#07090d"><StageLayer layer={gauge} /></Scene3D></div>
    </div>
  );
}
