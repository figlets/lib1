// How the IBL task drives the rig: the Gabor follows the wheel in closed loop until the choice,
// go cues / rewards / errors sound where they happen, the passive phase replays stimuli, and each
// rig part's info describes the IBL setup.
import type { RigDriver, StimState } from "@figlets/lib1/apparatus";
import type { IblSession } from "./data";
import { PHASE_NAMES, trialStage } from "./tips";

const STIM_AZ = 35;

export function iblRigDriver(S: IblSession): RigDriver {
  const pupilNow = (t: number) => (S.pupil.ready ? S.pupil.value(t) : NaN);
  const lickRate = (t: number) => { if (!S.licks.ready) return null; const [a, b] = S.licks.range(t - 1, t); return b - a; };

  /** Gabor position/contrast at time t (task: closed loop with the wheel; passive: fixed). */
  const stimulus = (t: number): StimState => {
    const out: StimState = { visible: false, az: 0, contrast: 0, trial: -1, passive: false };
    if (S.trials.ready) {
      const i = S.trials.last(t), c = S.trials.cols;
      if (i >= 0) {
        out.trial = i;
        if (t >= c.stimOn[i] && t < (c.stimOff[i] || c.feedback[i] + 1)) {
          const s0 = c.side[i] * STIM_AZ, target = c.rewarded[i] ? 0 : 2 * s0;
          out.visible = true; out.contrast = c.contrast[i];
          if (t < c.choiceT[i]) {
            const w0 = S.wheel.value(c.stimOn[i]), w1 = S.wheel.value(c.choiceT[i]), w = S.wheel.value(t);
            const r = Math.abs(w1 - w0) > 1e-4 ? (w - w0) / (w1 - w0) : 0;
            out.az = r === r ? s0 + Math.max(-1, Math.min(1, r)) * (target - s0) : s0;
          } else out.az = target;
        }
      }
    }
    if (!out.visible && S.passiveGabor.ready) {
      const j = S.passiveGabor.at(t);
      if (j >= 0) { out.visible = true; out.passive = true; out.az = S.passiveGabor.cols.position[j]; out.contrast = S.passiveGabor.cols.contrast[j]; }
    }
    return out;
  };
  const phaseAt = (t: number) => { const ep = S.epochs.ready ? S.epochs.at(t) : -1; return ep >= 0 ? S.epochs.cols.type[ep] : ""; };

  return {
    resources: [S.trials, S.wheel, S.licks, S.pupil, S.passiveGabor, S.replay],
    // keep the wheel chunk around the playhead resident (and the next one while playing)
    prepare: (f) => S.wheel.want(f.t - 2, f.t + 3 + (f.playing ? 30 * f.rate : 0)),
    busy: (t) => {
      const w = S.wheel;
      if (w.state.status === "loading" || w.state.status === "idle") return true;
      return w.ready && !w.has(t) && t >= w.t0 && t <= w.t1;
    },
    wheel: (t) => S.wheel.value(t),
    stimulus,
    screenLevel: (t) => (phaseAt(t) === "spontaneousActivity" ? 0.55 : 1),
    pupil: (t) => { const p = pupilNow(t); return p === p ? (p - 8) / 22 : NaN; },
    licks: S.licks,
    events: (t0, t1, fx) => {
      if (S.trials.ready) {
        const c = S.trials.cols, n = S.trials.length;
        const i0 = Math.max(0, S.trials.last(t0) - 1), i1 = Math.min(n - 1, S.trials.last(t1) + 1);
        for (let i = i0; i <= i1; i++) {
          if (t0 < c.goCue[i] && c.goCue[i] <= t1) fx.cue(5000, 0.1);
          if (t0 < c.feedback[i] && c.feedback[i] <= t1) { if (c.rewarded[i]) fx.reward(); else fx.error(); }
        }
      }
      if (S.replay.ready) {
        const R = S.replay, i0 = Math.max(0, R.last(t0)), i1 = R.last(t1);
        for (let i = i0; i <= i1; i++) {
          if (!(t0 < R.start[i] && R.start[i] <= t1)) continue;
          const ty = R.cols.type[i], d = Math.max(0.05, R.stop[i] - R.start[i]);
          if (ty === "tone") fx.cue(5000, Math.min(0.2, d));
          else if (ty === "noise") fx.error(Math.min(0.6, d));
          else if (ty === "valve") fx.reward();
        }
      }
    },
    tips: {
      mouse: ({ frame: { t } }) => {
        const M = S.meta, rows: [string, string][] = [];
        if (M.sex) rows.push(["sex", M.sex]);
        if (M.species) rows.push(["species", M.species]);
        if (M.dob) rows.push(["born", M.dob.slice(0, 10)]);
        if (M.weight) rows.push(["weight", M.weight]);
        rows.push(["lab", M.lab]);
        const lr = lickRate(t); if (lr !== null) rows.push(["licks", `${lr} in the last second`]);
        const p = pupilNow(t); if (p === p) rows.push(["pupil", `${p.toFixed(1)} px`]);
        return { title: `Mouse sub-${M.subject}`, rows, note: "Head-fixed, with its front paws on the wheel. It turns the wheel to bring the stimulus on the screen to the centre." };
      },
      eye: ({ frame: { t } }) => {
        const p = pupilNow(t);
        return { title: "Eye / pupil", rows: p === p ? [["diameter", `${p.toFixed(1)} px (smoothed)`]] : [["diameter", S.pupil.ready ? "no estimate here" : "loading…"]],
          note: "Pupil diameter is estimated from four points on the pupil edge tracked in the left-camera video. The disc on the model scales with it." };
      },
      mouth: ({ frame: { t } }) => {
        const L = S.licks; if (!L.ready) return { title: "Tongue", note: "Lick times are loading…" };
        const j = L.range(0, t)[1];
        return { title: "Tongue / licks", rows: [["last second", `${lickRate(t)} licks`], ["so far", `${j} of ${L.times.length} licks`], ["last lick", L.since(t) < Infinity ? `${L.since(t).toFixed(2)} s ago` : "none yet"]],
          note: "Licks are detected from the tongue in the video; the model's tongue flicks out on each one." };
      },
      paws: () => ({ title: "Front paws", note: "The mouse turns the wheel with its front paws. (Tracked paw positions from pose estimation are not shown on the model yet.)" }),
      wheel: ({ frame: { t } }, rig) => {
        const W = S.wheel, a = W.value(t);
        const rows: [string, string][] = a === a
          ? [["angle", `${a.toFixed(3)} rad (${((a * 180) / Math.PI).toFixed(1)}°)`], ["velocity", `${rig.wheelSpeed.toFixed(2)} rad/s`]]
          : [["angle", "loading this part of the trace…"]];
        const M = S.wheelMoves; if (M.ready) { const j = M.at(t); rows.push(["moving", j >= 0 ? `yes · peak ${M.cols.amp[j].toFixed(2)} rad` : "no"]); }
        return { title: "Response wheel", rows, note: "6.2 cm LEGO wheel read by a rotary encoder. During the response window, turning it moves the stimulus: clockwise moves it right, counter-clockwise left." };
      },
      screen: ({ frame: { t } }, rig) => {
        const st = rig.stim, rows: [string, string][] = [];
        const ph = phaseAt(t); if (ph) rows.push(["phase", PHASE_NAMES[ph] ?? ph]);
        if (st.visible) {
          rows.push(["stimulus", `Gabor at ${st.az.toFixed(1)}° azimuth, ${Math.round(st.contrast * 1000) / 10}% contrast`]);
          if (!st.passive && st.trial >= 0) rows.push(["trial", `${st.trial + 1} · ${trialStage(S, st.trial, t)}`]);
          if (st.passive) rows.push(["", "passive presentation (no response required)"]);
        } else rows.push(["stimulus", "none (grey screen)"]);
        return { title: "Screen", rows, note: "Gabor patches (σ 7°, 0.1 cycles/°) appear at ±35°. In the task they follow the wheel until the choice: correct brings them to the centre, an error pushes them out to ±70°." };
      },
      spout: ({ frame: { t } }) => {
        if (!S.trials.ready) return { title: "Water spout" };
        const T = S.trials, c = T.cols, n = T.last(t);
        let rewards = 0, last = -1;
        for (let i = 0; i <= n; i++) if (c.rewarded[i] && c.feedback[i] <= t) { rewards++; last = c.feedback[i]; }
        return { title: "Water spout", rows: [["rewards so far", String(rewards)], ["last reward", last >= 0 ? `${(t - last).toFixed(1)} s ago` : "none yet"]],
          note: "A valve opens to deliver a drop of water after each correct choice. You hear the valve click and drip here." };
      },
      speaker: ({ frame: { t } }) => {
        const rows: [string, string][] = [];
        if (S.trials.ready) { const i = S.trials.last(t); if (i >= 0 && S.trials.cols.goCue[i] <= t) rows.push(["last go cue", `${(t - S.trials.cols.goCue[i]).toFixed(1)} s ago (trial ${i + 1})`]); }
        return { title: "Speaker", rows, note: "Plays the go cue (5 kHz tone, 100 ms) when the stimulus appears, and white noise after an error." };
      },
      leftCam: () => ({ title: "Left camera", rows: [["recording", "1280×1024 at 60 fps"]], note: "Films the face and front paws. Pose (paws, tongue, pupil), licks, pupil diameter and face motion energy are all extracted from this video." }),
      rightCam: () => ({ title: "Right camera", note: "Films the other side of the face at higher frame rate." }),
    },
  };
}
