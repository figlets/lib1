// A procedural head-fixed rig driven by session data. The driver maps time to the scene: the wheel
// turns with the wheel signal, the Gabor on the screen follows the trial (it moves to the centre on
// a correct choice), the pupil scales, the tongue flicks on licks, and task events (cue, reward,
// error) sound where they happen. Every driver method is optional; `hide` removes parts.
import { useState } from "react";
import { StageWithOverlays } from "@figlets/lib1/layout";
import { Transport } from "@figlets/lib1/timeline";
import { Scene3D, ViewButtons, view, type Stage } from "@figlets/lib1/scene3d";
import { AudioBus, SoundButton } from "@figlets/lib1/audio";
import { HeadFixedRig, NO_STIM, type RigDriver } from "@figlets/lib1/apparatus";
import { useSynthRange, trials, wheel, pupil, licks } from "../synth";

const bus = new AudioBus();
for (const [id, label] of [["task", "Cue, reward, error"], ["stimulus", "Stimulus tone"], ["wheel", "Wheel"], ["licks", "Licks"]]) bus.channel(id, label);
const VIEWS = [view([30, 16, 34], [-3, -1, -4], "Rig"), view([5.5, 1.6, -6.5], [0, -0.3, -0.8], "Face and paws"), view([0, 1.6, 0.6], [0, 1.2, -11], "The mouse's view")];

const driver: RigDriver = {
  resources: [trials, wheel, pupil, licks],
  prepare: (f) => { for (const r of [trials, pupil, licks, wheel]) r.load(); wheel.want(f.t - 2, f.t + 4 + (f.playing ? 20 * f.rate : 0)); },
  busy: (t) => wheel.state.status === "loading" || (wheel.ready && !wheel.has(t)),
  wheelVelocity: (t) => wheel.value(t) / 3,
  pupil: (t) => (pupil.ready ? pupil.value(t) : NaN),
  licks,
  stimulus: (t) => {
    if (!trials.ready) return NO_STIM;
    const i = trials.last(t), c = trials.cols;
    if (i < 0 || t < c.stimOn[i] || t > c.feedback[i] + 1) return NO_STIM;
    const k = Math.min(1, (t - c.stimOn[i]) / (c.feedback[i] - c.stimOn[i]));   // progress toward the choice
    const az = c.side[i] * 35 * (c.correct[i] ? 1 - k : 1 + k);
    return { visible: true, az, contrast: Math.max(0.05, c.contrast[i]), trial: i, passive: false };
  },
  events: (t0, t1, fx) => {
    if (!trials.ready) return;
    const c = trials.cols;
    for (let i = Math.max(0, trials.last(t0)); i <= trials.last(t1) && i < trials.length; i++) {
      if (t0 < c.stimOn[i] && c.stimOn[i] <= t1) fx.cue(5000, 0.1);
      if (t0 < c.feedback[i] && c.feedback[i] <= t1) (c.correct[i] ? fx.reward() : fx.error(0.5));
    }
  },
  tips: {
    mouse: () => ({ title: "Mouse", note: "A synthetic session: the mouse turns the wheel to bring the stimulus to the centre." }),
    wheel: ({ frame }) => ({ title: "Wheel", rows: [["speed", `${wheel.value(frame.t).toFixed(1)}`]] }),
    screen: ({ frame }) => { const i = trials.ready ? trials.last(frame.t) : -1; return { title: "Screen", rows: i >= 0 ? [["trial", String(i + 1)], ["contrast", `${trials.cols.contrast[i] * 100}%`]] : [] }; },
  },
};

export const meta = { title: "Head-fixed rig", pkg: "apparatus", blurb: "Play at 1×: each trial the Gabor appears with a go cue, the mouse turns the wheel, and it gets water (click and drip) or an error (noise and a red flash). Turn sound on to hear it; hover parts for their info." };

export default function RigView() {
  useSynthRange();
  const [stage, setStage] = useState<Stage | null>(null);
  return (
    <div className="g-col">
      <Transport><SoundButton bus={bus} channels={["task", "stimulus", "wheel", "licks"]} /></Transport>
      <div className="g-fill">
        <StageWithOverlays stage={<Scene3D audio={bus} views={VIEWS} onStage={setStage}><HeadFixedRig driver={driver} /></Scene3D>}
          topLeft={<div className="fg-card"><ViewButtons stage={stage} views={VIEWS} /></div>} />
      </div>
    </div>
  );
}
