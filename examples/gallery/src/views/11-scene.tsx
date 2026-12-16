// A 3D scene is an r3f <Canvas> whose render loop steps the shared clock, so JSX objects can follow
// session time with useClockFrame. useHoverInfo gives an object an info tip (hover outlines it,
// click pins it, and pinned content updates with the clock). Views are camera presets (keys 1–9).
// Controls: drag to pan, right-drag to orbit, scroll to zoom toward the pointer, double-click to focus.
import { useRef, useState } from "react";
import * as THREE from "three";
import { useClockFrame, bisectRight } from "@figlets/lib1/core";
import { StageWithOverlays } from "@figlets/lib1/layout";
import { Transport } from "@figlets/lib1/timeline";
import { Scene3D, ViewButtons, useHoverInfo, view, type Stage } from "@figlets/lib1/scene3d";
import { useSynthRange, units, type SynthUnit } from "../synth";

export const meta = { title: "3D scene driven by the clock", pkg: "scene3d", blurb: "One pillar per unit, flashing and jumping each time it spikes. Press play (try 0.25×), hover a pillar for its info, click to pin it (it keeps counting), and use the view buttons or keys 1–3." };

const VIEWS = [view([0, 9, 14], [0, 1, 0], "Overview"), view([0, 18, 0.01], [0, 0, 0], "From above"), view([7, 2, 3], [0, 1.5, 0], "Close up")];

export default function SceneView() {
  useSynthRange();
  const [stage, setStage] = useState<Stage | null>(null);
  return (
    <div className="g-col">
      <Transport />
      <div className="g-fill">
        <StageWithOverlays
          stage={<Scene3D views={VIEWS} onStage={setStage} lights background="#07090d">
            <gridHelper args={[20, 20, "#2a3340", "#161c25"]} />
            {units.map((u, i) => <Pillar key={u.id} u={u} angle={(i / units.length) * Math.PI * 2} />)}
          </Scene3D>}
          topLeft={<div className="fg-card"><ViewButtons stage={stage} views={VIEWS} /></div>}
        />
      </div>
    </div>
  );
}

function Pillar({ u, angle }: { u: SynthUnit; angle: number }) {
  const mesh = useRef<THREE.Mesh>(null), mat = useRef<THREE.MeshStandardMaterial>(null), glow = useRef(0);
  useClockFrame((f) => {
    // spikes crossed since the last frame (none after a jump, so seeking doesn't flash everything)
    const n = f.jumped || !f.playing ? 0 : bisectRight(u.spikes, f.t) - bisectRight(u.spikes, f.prevT);
    glow.current = Math.min(1, glow.current * Math.exp(-f.dt * 8) + n);
    if (mesh.current) mesh.current.scale.y = 1 + glow.current * 0.6;
    if (mat.current) mat.current.emissiveIntensity = 0.1 + glow.current * 1.5;
  });
  useHoverInfo(mesh, ({ frame }) => ({
    title: u.name, color: u.color,
    rows: [["kind", u.kind], ["mean rate", `${u.rate.toFixed(1)} Hz`], ["spikes so far", String(bisectRight(u.spikes, frame.t) + 1)]],
    note: "Synthetic data. The count updates while this info is pinned.",
  }));
  return (
    <mesh ref={mesh} position={[Math.cos(angle) * 4, 1, Math.sin(angle) * 4]}>
      <boxGeometry args={[0.6, 2, 0.6]} />
      <meshStandardMaterial ref={mat} color={u.color} emissive={u.color} emissiveIntensity={0.1} />
    </mesh>
  );
}
