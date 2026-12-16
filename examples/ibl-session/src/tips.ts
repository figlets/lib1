// Tooltip content shared by the 3D scene and the timeline.
import { fmtTime } from "@figlets/lib1/core";
import type { TipContent } from "@figlets/lib1/layout";
import type { IblSession } from "./data";

export const C = { correct: "#57e389", error: "#ff6b6b", left: "#5ec2ff", right: "#ff9a5e", cue: "#ffd36b" };
export const ms = (s: number) => `${Math.round(s * 1000)} ms`;
export const ts = (s: number) => fmtTime(s, 2);
const sw = (c: string, s: string) => `<b style="color:${c}">${s}</b>`;
export const PHASE_NAMES: Record<string, string> = {
  task: "Task (biased-block visual decision task)",
  spontaneousActivity: "Passive: spontaneous activity (grey screen, no stimuli)",
  taskReplay: "Passive: task replay (Gabors, tones, noise and valve clicks without reward contingency)",
  passive: "Passive protocol",
};

export function trialTip(S: IblSession, i: number, t?: number): TipContent {
  const T = S.trials, c = T.cols;
  const side = c.side[i] < 0 ? sw(C.left, "left") : sw(C.right, "right");
  const pl = c.pLeft[i];
  const rows: [string, string][] = [
    ["stimulus", `${side}, ${Math.round(c.contrast[i] * 1000) / 10}% contrast`],
    ["block", `p(left) = ${pl.toFixed(1)}${pl === 0.5 ? " (unbiased)" : pl > 0.5 ? " (left block)" : " (right block)"}`],
    ["choice", `${c.choice[i] < 0 ? "clockwise" : c.choice[i] > 0 ? "counter-clockwise" : "none"} · RT ${ms(c.choiceT[i] - c.stimOn[i])}`],
    ["outcome", c.rewarded[i] ? sw(C.correct, "correct · rewarded") : sw(C.error, "error · noise + timeout")],
    ["timing", `start ${ts(T.start[i])} · stim on +${ms(c.stimOn[i] - T.start[i])}<br>` +
      (c.moveOnset[i] === c.moveOnset[i] ? `movement +${ms(c.moveOnset[i] - c.stimOn[i])} after stim · ` : "") +
      `feedback ${ts(c.feedback[i])}`],
  ];
  if (t !== undefined) rows.push(["now", trialStage(S, i, t)]);
  return { title: `Trial ${i + 1} of ${T.length}`, rows };
}

export function trialStage(S: IblSession, i: number, t: number) {
  const T = S.trials, c = T.cols;
  if (t < c.stimOn[i]) return "quiescence (wheel must be still)";
  if (t < c.choiceT[i]) return "stimulus on, mouse responding";
  if (t < c.feedback[i] + 0.01) return "choice registered";
  if (t < T.stop[i]) return c.rewarded[i] ? "reward / stimulus held at centre" : "error timeout";
  return "inter-trial interval";
}
