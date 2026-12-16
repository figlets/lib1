// Timeline lanes for an IBL session: the task-specific pictures (phases, block prior, trials,
// passive stimuli) plus core lanes (wheel, licks, pupil, face motion) with IBL descriptions.
import type { Lane, LaneView } from "@figlets/lib1/timeline";
import { fmtTime } from "@figlets/lib1/core";
import { visibleRange, nearest as near, secondsPerPixel as px, chunkedSeriesLane, eventsLane, seriesLane, intervalsLane } from "@figlets/lib1/timeline";
import type { IblSession } from "./data";
import { trialTip, ts, ms, PHASE_NAMES } from "./tips";

export const COLORS = {
  correct: "#57e389", error: "#ff6b6b", cue: "#ffd36b", left: "#5ec2ff", right: "#ff9a5e",
  task: "#2f5d8f", spontaneousActivity: "#5a4b96", taskReplay: "#8f6232", passive: "#8f6232",
  wheel: "#9cc2ff", licks: "#ff7fa0", pupil: "#7fd8ff", motion: "#c6a8ff",
} as Record<string, string>;
const blockColor = (p: number) => (p > 0.6 ? COLORS.left : p < 0.4 ? COLORS.right : "#6b7480");

export function makeLanes(S: IblSession): Lane[] {
  const T = S.trials;
  const lanes: Lane[] = [];

  const E = S.epochs;
  lanes.push(intervalsLane("phases", "Session phase", E, {
    height: 8, overviewHeight: 12, color: (i) => COLORS[E.cols.type[i]] ?? "#444",
    name: (i) => { const ty = E.cols.type[i]; return ty === "task" ? "task" : ty === "spontaneousActivity" ? "spontaneous" : ty === "taskReplay" ? "passive replay" : ty; },
  }));

  lanes.push({
    id: "block", label: "Block p(left)", height: 6, overviewHeight: 6, resources: [T],
    draw(g, v) {
      const c = T.cols, [i0, i1] = visibleRange(T.start, v);
      for (let i = i0; i < Math.min(i1 + 1, T.length); i++) {
        const x0 = v.x(T.start[i]), x1 = v.x(i + 1 < T.length ? T.start[i + 1] : T.stop[i]);
        g.fillStyle = blockColor(c.pLeft[i]); g.fillRect(x0, 1, Math.max(1, x1 - x0 + 0.5), v.h - 2);
      }
    },
  });

  lanes.push({
    id: "trials", label: "Trials", height: 40, overviewHeight: 30, resources: [T],
    draw(g, v) {
      const c = T.cols, [i0, i1] = visibleRange(T.start, v), mid = v.h / 2;
      if (v.mode === "overview") {
        g.fillStyle = "rgba(255,255,255,0.08)"; g.fillRect(0, mid, v.w, 1);
        for (let i = i0; i < Math.min(i1 + 1, T.length); i++) {
          const x = v.x(c.stimOn[i]), len = 2 + c.contrast[i] * (mid - 2);
          g.fillStyle = c.rewarded[i] ? COLORS.correct : COLORS.error;
          g.fillRect(x, c.side[i] > 0 ? mid - len : mid + 1, 1, len);
        }
        return;
      }
      for (let i = i0; i < Math.min(i1 + 1, T.length); i++) {
        const xs = v.x(T.start[i]), xe = v.x(T.stop[i]);
        g.fillStyle = "rgba(255,255,255,0.05)"; g.fillRect(xs, 2, xe - xs, v.h - 4);
        const x0 = v.x(c.stimOn[i]), x1 = v.x(c.stimOff[i] || c.feedback[i] + 1);
        const sideC = c.side[i] < 0 ? COLORS.left : COLORS.right;
        g.globalAlpha = 0.25 + 0.6 * Math.sqrt(c.contrast[i]); g.fillStyle = sideC; g.fillRect(x0, c.side[i] > 0 ? 4 : mid + 1, x1 - x0, mid - 5); g.globalAlpha = 1;
        const tick = (t: number, col: string, h0 = 2, h1 = v.h - 2) => { const x = Math.round(v.x(t)) + 0.5; g.strokeStyle = col; g.beginPath(); g.moveTo(x, h0); g.lineTo(x, h1); g.stroke(); };
        tick(c.goCue[i], COLORS.cue);
        if (c.moveOnset[i] === c.moveOnset[i]) tick(c.moveOnset[i], "rgba(156,194,255,0.7)", mid - 6, mid + 6);
        tick(c.choiceT[i], "#ffffff", 6, v.h - 6);
        const fx = v.x(c.feedback[i]); g.fillStyle = c.rewarded[i] ? COLORS.correct : COLORS.error; g.beginPath(); g.arc(fx, mid, 3.5, 0, Math.PI * 2); g.fill();
        if (xe - xs > 70) {
          g.fillStyle = "#cfd8e3"; g.font = "10px Inter, system-ui"; g.textAlign = "left"; g.textBaseline = "top";
          g.fillText(`#${i + 1} ${c.side[i] < 0 ? "L" : "R"} ${Math.round(c.contrast[i] * 1000) / 10}%`, Math.max(xs + 3, 3), 3);
        }
      }
    },
  });

  lanes.push(chunkedSeriesLane("wheel", "Wheel", S.wheel, { height: 46, overviewHeight: 16, color: COLORS.wheel, detrendOverview: true }));
  lanes.push(eventsLane("licks", "Licks", S.licks, { height: 16, overviewHeight: 10, color: COLORS.licks }));
  lanes.push(seriesLane("pupil", "Pupil diameter", S.pupil, { color: COLORS.pupil, height: 30, overviewHeight: 14 }));
  lanes.push(seriesLane("motion", "Face motion", S.motion, { color: COLORS.motion, height: 24, overviewHeight: 12 }));

  lanes.push({
    id: "passive", label: "Passive stimuli", height: 14, overviewHeight: 0, resources: [S.replay, S.passiveGabor],
    draw(g, v) {
      const R = S.replay, PG = S.passiveGabor;
      if (PG.ready) for (let i = 0; i < PG.length; i++) {
        const x0 = v.x(PG.start[i]), x1 = v.x(PG.stop[i]); if (x1 < 0 || x0 > v.w) continue;
        g.globalAlpha = 0.3 + 0.7 * Math.sqrt(PG.cols.contrast[i]); g.fillStyle = PG.cols.position[i] < 0 ? COLORS.left : COLORS.right;
        g.fillRect(x0, 2, Math.max(1, x1 - x0), v.h - 4); g.globalAlpha = 1;
      }
      if (R.ready) for (let i = 0; i < R.length; i++) {
        const x0 = v.x(R.start[i]), x1 = v.x(R.stop[i]); if (x1 < 0 || x0 > v.w) continue;
        const ty = R.cols.type[i]; g.fillStyle = ty === "tone" ? COLORS.cue : ty === "noise" ? COLORS.error : "#6fb6ff";
        g.fillRect(x0, 3, Math.max(2, x1 - x0), v.h - 6);
      }
    },
  });
  addTips(S, lanes);
  return lanes;
}

function addTips(S: IblSession, lanes: Lane[]) {
  const T = S.trials;
  const tips: Record<string, Pick<Lane, "description" | "tooltip">> = {
    phases: {
      description: "The session's phases: the task, then the passive protocol (spontaneous activity, task replay).",
      tooltip(t) {
        const E = S.epochs, i = E.at(t); if (i < 0) return null;
        const ty = E.cols.type[i];
        return { title: PHASE_NAMES[ty] ?? ty, rows: [["from", `${ts(E.start[i])} to ${ts(E.stop[i])}`], ["duration", fmtTime(E.stop[i] - E.start[i], 0)]] };
      },
    },
    block: {
      description: "Prior probability that the stimulus appears on the left. The first 90 trials are unbiased (0.5); then blocks alternate between 0.8 and 0.2.",
      tooltip(t) {
        const i = T.last(t); if (i < 0) return null;
        const c = T.cols, b = c.block[i];
        let a = i, z = i; while (a > 0 && c.block[a - 1] === b) a--; while (z < T.length - 1 && c.block[z + 1] === b) z++;
        const pl = c.pLeft[i];
        return { title: `Block ${b + 1}: p(left) = ${pl.toFixed(1)}`, color: blockColor(pl), rows: [["trials", `${a + 1}–${z + 1} (${z - a + 1} trials)`], ["time", `${ts(T.start[a])} to ${ts(T.stop[z])}`]] };
      },
    },
    trials: {
      description: "Each trial: a Gabor patch appears left or right at some contrast; the mouse turns the wheel to bring it to the centre. Overview: tick up = right, down = left, height = contrast, colour = outcome. Detail: shaded = stimulus visible, yellow = go cue, blue = movement onset, white = choice, dot = feedback.",
      tooltip(t, v) {
        const i = v.mode === "overview" ? near(T.cols.stimOn, t, 4 * px(v)) : T.last(t);
        if (i < 0) return null;
        if (v.mode === "detail" && t > T.stop[i]) return { title: "Inter-trial interval", rows: [["after", `trial ${i + 1}`]] };
        return trialTip(S, i, v.mode === "detail" ? t : undefined);
      },
    },
    wheel: {
      description: "Wheel angle (radians), smoothed at 1 kHz. The mouse's front paws turn it to move the stimulus. Overview shows per-segment excursions and fills in as chunks stream in.",
      tooltip(t, v) {
        const W = S.wheel, a = W.value(t);
        if (a !== a) return { title: "Wheel", note: "This part of the wheel trace has not been loaded yet. It loads around the playhead." };
        const b = W.value(t - 0.02), vel = (a - b) / 0.02;
        const rows: [string, string][] = [["time", ts(t)], ["angle", `${a.toFixed(3)} rad (${((a * 180) / Math.PI).toFixed(1)}°)`], ["velocity", `${vel.toFixed(2)} rad/s`]];
        const M = S.wheelMoves; if (M.ready) { const j = M.at(t); if (j >= 0) rows.push(["movement", `${ts(M.start[j])} to ${ts(M.stop[j])} · peak ${M.cols.amp[j].toFixed(2)} rad`]); }
        return { title: v.mode === "overview" ? "Wheel (segment)" : "Wheel", rows };
      },
    },
    licks: {
      description: "Lick times, detected from the tongue in the left-camera video (Lightning Pose).",
      tooltip(t, v) {
        const L = S.licks, win = v.mode === "overview" ? 2 * px(v) : 0.5;
        const [a, b] = L.range(t - win, t + win), j = near(L.times, t, Math.max(3 * px(v), 0.02));
        const rows: [string, string][] = [[v.mode === "overview" ? "in this bin" : "within ±0.5 s", `${b - a} licks`]];
        if (j >= 0) rows.unshift(["lick at", ts(L.times[j])]);
        return { title: "Licks", rows };
      },
    },
    pupil: {
      description: "Pupil diameter (pixels, smoothed), estimated from four points on the pupil edge in the left-camera video.",
      tooltip(t) { const p = S.pupil.value(t); return p === p ? { title: "Pupil diameter", rows: [["time", ts(t)], ["diameter", `${p.toFixed(1)} px`]] } : null; },
    },
    motion: {
      description: "Motion energy in a region of the left-camera video around the face/whiskers: summed absolute pixel change between frames.",
      tooltip(t) { const m = S.motion.value(t); return m === m ? { title: "Face motion energy", rows: [["time", ts(t)], ["energy", m.toFixed(1)]] } : null; },
    },
    passive: {
      description: "Passive-phase stimuli: Gabor patches (blue = left, orange = right), 5 kHz tones (yellow), white noise (red) and valve clicks (blue).",
      tooltip(t, v) {
        const tol = 3 * px(v), R = S.replay, PG = S.passiveGabor;
        if (PG.ready) { const j = PG.at(t); if (j >= 0) return { title: "Passive Gabor patch", rows: [["position", `${PG.cols.position[j]}° (${PG.cols.position[j] < 0 ? "left" : "right"})`], ["contrast", `${Math.round(PG.cols.contrast[j] * 1000) / 10}%`], ["time", `${ts(PG.start[j])}, ${ms(PG.stop[j] - PG.start[j])}`]] }; }
        if (R.ready) {
          const j = R.last(t + tol);
          if (j >= 0 && t <= R.stop[j] + tol) {
            const ty = R.cols.type[j];
            const name = ty === "tone" ? "Go-cue tone (5 kHz)" : ty === "noise" ? "White noise (error sound)" : ty === "valve" ? "Valve click (no water contingency)" : ty;
            return { title: name, rows: [["time", `${ts(R.start[j])}, ${ms(R.stop[j] - R.start[j])}`]] };
          }
        }
        return null;
      },
    },
  };
  for (const l of lanes) Object.assign(l, tips[l.id] ?? {});
}
