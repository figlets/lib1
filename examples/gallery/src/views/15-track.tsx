// A linear track with reward wells and a sleep box. The driver says where the animal is at each
// moment (on the track at x from −1 to +1, in the box asleep or awake, or away) and which events
// happened (rewards at either end, air puffs, chirps for ripples). A position that is inferred
// rather than measured is drawn fainter (inferred: true), and its info should say so.
import { useState } from "react";
import { StageWithOverlays } from "@figlets/lib1/layout";
import { Transport } from "@figlets/lib1/timeline";
import { Scene3D, ViewButtons, view, type Stage } from "@figlets/lib1/scene3d";
import { AudioBus, SoundButton } from "@figlets/lib1/audio";
import { LinearTrack, type TrackDriver } from "@figlets/lib1/apparatus";
import { useTime } from "@figlets/lib1/core";
import { useSynthRange, blocks, ripples } from "../synth";

const bus = new AudioBus();
bus.channel("task", "Rewards"); bus.channel("ripples", "Ripples");
const VIEWS = [view([20, 120, 215], [0, 12, 12], "Track and box"), view([25, 60, 95], [0, 3, 42], "Sleep box")];
const LAP = 8;   // seconds per run from one end to the other

const driver: TrackDriver = {
  resources: [blocks, ripples],
  where: (t) => {
    if (!blocks.ready) { blocks.load(); ripples.load(); return { place: "away" }; }
    const i = blocks.at(t); if (i < 0) return { place: "away" };
    if (blocks.cols.kind[i] === "sleep") return { place: "pot", asleep: (t - blocks.start[i]) > 20 };
    const k = (t - blocks.start[i]) / LAP, lap = Math.floor(k), dir = lap % 2 ? -1 : 1, f = k - lap;
    return { place: "track", x: -dir + 2 * dir * Math.min(1, f * 1.3), facing: dir as 1 | -1, inferred: true };
  },
  events: (t0, t1, fx) => {
    if (!blocks.ready) return;
    const i = blocks.at(t1);
    if (i >= 0 && blocks.cols.kind[i] === "run") {
      // a reward at the end of each run (when the animal arrives)
      const arrive = (t: number) => Math.floor((t - blocks.start[i]) / LAP - 1 / 1.3);
      if (arrive(t1) > arrive(t0)) fx.reward(Math.floor((t1 - blocks.start[i]) / LAP) % 2 ? "right" : "left");
    }
    if (ripples.ready && t1 - t0 < 0.5) { const [a, b] = ripples.crossed(t0, t1); for (let k = a; k < b; k++) fx.chirp(190, 0.05); }
  },
  tips: {
    animal: () => ({ title: "Rat", note: "Its position here is made up (inferred: true), so it is drawn faintly." }),
    pot: () => ({ title: "Sleep box", note: "Ripples chirp from the rat's head during sleep blocks." }),
  },
};

export const meta = { title: "Linear track and sleep box", pkg: "apparatus", blurb: "Run blocks alternate with sleep blocks (every 2.5 minutes). Play at 2–4×: the rat runs laps and collects rewards, then sleeps in the box where ripples chirp. Turn sound on to hear them." };

export default function TrackView() {
  useSynthRange();
  const [stage, setStage] = useState<Stage | null>(null);
  const t = useTime(4);
  const i = blocks.ready ? blocks.at(t) : -1;
  return (
    <div className="g-col">
      <Transport><SoundButton bus={bus} channels={["task", "ripples"]} /></Transport>
      <div className="g-fill">
        <StageWithOverlays stage={<Scene3D audio={bus} views={VIEWS} onStage={setStage} far={4000}><LinearTrack driver={driver} scale={1.8} /></Scene3D>}
          topLeft={<div className="fg-card"><b>{i >= 0 ? blocks.cols.kind[i] : "…"}</b><div style={{ marginTop: 6 }}><ViewButtons stage={stage} views={VIEWS} /></div></div>} />
      </div>
    </div>
  );
}
