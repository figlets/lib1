// Sound follows the clock and the camera. An AudioBus has named mixer channels; a SpatialSource is
// a positioned emitter (the listener rides the camera, so what you fly close to is louder and
// panned). Events crossed while playing trigger one-shot sounds. Sound stays off until the person
// turns it on with SoundButton (also key M); the ▾ opens the mixer.
import { useMemo } from "react";
import * as THREE from "three";
import { useClockFrame } from "@figlets/lib1/core";
import { Transport } from "@figlets/lib1/timeline";
import { Scene3D, useStage, view } from "@figlets/lib1/scene3d";
import { AudioBus, SoundButton } from "@figlets/lib1/audio";
import { useSynthRange, stimOn, licks, trials } from "../synth";

const bus = new AudioBus();
bus.channel("stim", "Stimulus tones");
bus.channel("licks", "Licks");

export const meta = { title: "Spatial sound", pkg: "audio", blurb: "Turn sound on and play: the blue speaker (left) plays a tone at each stimulus onset, pitched by contrast; the pink box (right) ticks on each lick. Orbit or pan the camera and the sounds move with it. Mute either in the mixer (▾)." };

export default function SoundView() {
  useSynthRange();
  return (
    <div className="g-col">
      <Transport><SoundButton bus={bus} channels={["stim", "licks"]} /></Transport>
      <div className="g-fill">
        <Scene3D audio={bus} views={[view([0, 4, 12], [0, 1, 0], "Front")]} lights background="#07090d">
          <gridHelper args={[20, 20, "#2a3340", "#161c25"]} />
          <Emitters />
        </Scene3D>
      </div>
    </div>
  );
}

function Emitters() {
  const stage = useStage();
  const L = new THREE.Vector3(-4, 1, 0), R = new THREE.Vector3(4, 1, 0);
  const [speaker, mouth] = useMemo(() => [stage.audio.source(L, 1, "stim"), stage.audio.source(R, 1, "licks")], [stage]);
  useClockFrame((f) => {
    if (!f.playing || f.jumped || f.t - f.prevT > 0.5) return;   // only at listening speeds
    if (stimOn.ready) { const [a, b] = stimOn.crossed(f.prevT, f.t); for (let i = a; i < b; i++) { const k = trials.ready ? trials.last(stimOn.times[i]) : -1; speaker.tone(440 * 2 ** ((k >= 0 ? trials.cols.contrast[k] : 0.5) * 2), 0.15, 0.25); } }
    if (licks.ready) { const [a, b] = licks.crossed(f.prevT, f.t); for (let i = a; i < b; i++) mouth.click(2500, 0.25); }
  });
  useMemo(() => { stimOn.load(); licks.load(); trials.load(); }, []);
  return (
    <>
      <mesh position={L}><sphereGeometry args={[0.8, 32, 16]} /><meshStandardMaterial color="#5ec2ff" /></mesh>
      <mesh position={R}><boxGeometry args={[1.2, 1.2, 1.2]} /><meshStandardMaterial color="#ff7fa0" /></mesh>
    </>
  );
}
