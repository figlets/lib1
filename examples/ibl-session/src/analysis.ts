// The trial analysis for an IBL Brain-Wide Map session: PSTHs around stimulus onset, first wheel
// movement and feedback, split by the task's conditions, and selectivity tests in the response
// windows the Brain-Wide Map's single-cell analyses use. The mechanics (computing, caching, the
// panel) are in @figlets/lib1/ephys; this file only says what the IBL task's conditions are.
import type { TrialDesign, TrialGroup } from "@figlets/lib1/ephys";
import type { IblSession } from "./data";
import { COLORS } from "./lanes";

/**
 * The version of this design for the study-wide summaries (study.ts): summaries are keyed by it, not
 * by the session's trial data, so bump it whenever iblDesign() changes what it computes.
 */
export const IBL_DESIGN_VERSION = 1;

const CONTRASTS = [0, 0.0625, 0.125, 0.25, 1];
const pct = (c: number) => `${+(c * 100).toFixed(2)}%`;
/** a colour from dim (low contrast) to full */
const shade = (hex: string, f: number) => {
  const n = parseInt(hex.slice(1), 16), base = [70, 76, 88], c = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return `rgb(${c.map((v, k) => Math.round(base[k] + (v - base[k]) * f)).join(",")})`;
};
const LEVEL = [0.2, 0.4, 0.6, 0.8, 1];

export function iblDesign(S: IblSession): TrialDesign {
  const T = S.trials, c = T.cols, n = T.length, all = Array.from({ length: n }, (_, k) => k);
  const where = (f: (k: number) => boolean) => all.filter(f);
  const grp = (id: string, label: string, color: string, trials: number[]): TrialGroup => ({ id, label, color, trials });
  const near = (x: number, y: number) => Math.abs(x - y) < 1e-6;
  const left = (k: number) => c.side[k] < 0, right = (k: number) => c.side[k] > 0;
  const contrasts = CONTRASTS.filter((x) => all.some((k) => near(c.contrast[k], x)));

  // which wheel turn reports which side: read from the rewarded trials, not assumed
  const reports = (ch: number) => { let l = 0, r = 0; for (const k of all) if (c.rewarded[k] && c.choice[k] === ch) { if (left(k)) l++; else if (right(k)) r++; } return r > l ? "right" : l > r ? "left" : ""; };
  const turn = (ch: number) => { const side = reports(ch), dir = ch < 0 ? "clockwise" : "counter-clockwise"; return { label: side ? `reports ${side} (${dir})` : `${dir} turn`, side }; };
  const cw = turn(-1), ccw = turn(1);
  const choiceRight = ccw.side === "right" ? 1 : cw.side === "right" ? -1 : 1;   // the choice code that reports "right"
  const chR = where((k) => c.choice[k] === choiceRight), chL = where((k) => c.choice[k] === -choiceRight);
  const chLabel = (ch: number) => (ch === -1 ? cw.label : ccw.label);

  const sideG = [grp("left", "left stimulus", COLORS.left, where((k) => left(k) && c.contrast[k] > 0)), grp("right", "right stimulus", COLORS.right, where((k) => right(k) && c.contrast[k] > 0))];
  const blockG = [grp("pL80", "p(left) = 0.8 blocks", COLORS.left, where((k) => c.pLeft[k] > 0.6)), grp("pL20", "p(left) = 0.2 blocks", COLORS.right, where((k) => c.pLeft[k] < 0.4))];
  const choiceG = [grp("left", `choice: ${chLabel(-choiceRight)}`, COLORS.left, chL), grp("right", `choice: ${chLabel(choiceRight)}`, COLORS.right, chR)];
  const fbG = [grp("correct", "correct (reward)", COLORS.correct, where((k) => !!c.rewarded[k])), grp("error", "error (noise)", COLORS.error, where((k) => !c.rewarded[k]))];
  const W: [number, number] = [-0.5, 1.0];

  return {
    id: "ibl-task", nTrials: n, binS: 0.02, bounds: { start: T.start, stop: T.stop },
    alignments: [
      { id: "stim", label: "Stimulus onset", times: c.stimOn, window: W },
      { id: "move", label: "First wheel movement", times: c.moveOnset, window: W },
      { id: "feedback", label: "Feedback", times: c.feedback, window: W },
    ],
    splits: [
      { id: "stim-all", label: "All trials", align: "stim", groups: [grp("all", "all trials", "#c9d4e0", all)] },
      { id: "stim-side", label: "Stimulus side", align: "stim", groups: sideG, description: "Left vs right stimulus (trials with contrast above 0)" },
      { id: "stim-contrast", label: "Contrast", align: "stim", description: "Each stimulus contrast, both sides together",
        groups: contrasts.map((x) => grp(`c${pct(x)}`, pct(x), shade("#ffd36b", LEVEL[CONTRASTS.indexOf(x)] ?? 1), where((k) => near(c.contrast[k], x)))) },
      { id: "stim-side-contrast", label: "Side × contrast", align: "stim", description: "Each side and contrast (0% trials keep the side of the invisible stimulus)",
        groups: [-1, 1].flatMap((sd) => contrasts.map((x) => grp(`${sd < 0 ? "L" : "R"}${pct(x)}`, `${sd < 0 ? "left" : "right"} ${pct(x)}`, shade(sd < 0 ? COLORS.left : COLORS.right, LEVEL[CONTRASTS.indexOf(x)] ?? 1),
          where((k) => c.side[k] === sd && near(c.contrast[k], x))))) },
      { id: "block", label: "Block prior", align: "stim", groups: blockG, description: "Trials in blocks where the stimulus is more often on the left (p = 0.8) vs on the right (p = 0.2); the unbiased first block is left out" },
      { id: "move-all", label: "All trials", align: "move", groups: [grp("all", "all trials", "#c9d4e0", all)] },
      { id: "move-choice", label: "Choice", align: "move", groups: choiceG, description: "Which side the wheel turn reported (the mapping of turn direction to side is read from the rewarded trials)" },
      { id: "fb-all", label: "All trials", align: "feedback", groups: [grp("all", "all trials", "#c9d4e0", all)] },
      { id: "fb-outcome", label: "Outcome", align: "feedback", groups: fbG, description: "Correct (water reward) vs error (white noise and a timeout)" },
    ],
    // the response windows of the Brain-Wide Map's single-cell analyses
    windows: [
      { id: "pre", label: "before the stimulus", align: "stim", range: [-0.4, -0.1] },
      { id: "stim", label: "after the stimulus", align: "stim", range: [0, 0.1] },
      { id: "choice", label: "before the movement", align: "move", range: [-0.1, 0] },
      { id: "feedback", label: "after feedback", align: "feedback", range: [0, 0.2] },
    ],
    baseline: "pre",
    contrasts: [
      { id: "stim", label: "Stimulus side", window: "stim", a: sideG[1], b: sideG[0], description: "A simple two-group test: unlike the Brain-Wide Map's condition-combined test, it doesn't control for the choice, which is correlated with the side." },
      { id: "choice", label: "Choice", window: "choice", a: choiceG[1], b: choiceG[0], description: "Not controlled for the stimulus side (correlated with the choice)." },
      { id: "feedback", label: "Feedback", window: "feedback", a: fbG[0], b: fbG[1] },
      { id: "block", label: "Block prior", window: "pre", a: blockG[1], b: blockG[0], description: "In the quiescent period before the stimulus. Blocks last tens of trials, so slow drifts in a unit's firing over the session can look like block selectivity; the Brain-Wide Map controls for this with pseudo-sessions, which this simple test doesn't." },
    ],
  };
}
