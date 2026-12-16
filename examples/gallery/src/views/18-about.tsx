// "About this experiment": a panel of sections. The app writes its own first (the experiment in
// plain words, what you see and hear, notes about the data: what was corrected, assumed, inferred
// or left out), then a link to Encore Science's record of the dataset (its content isn't copied),
// then the dataset's and session's metadata. AboutButton opens it (also key A).
import { useMemo, useState } from "react";
import { AboutButton, AboutPanel, dataNotes, encoreDataset, encoreAboutSections, type About } from "@figlets/lib1/about";

export const meta = { title: "About this experiment", pkg: "about", live: true, blurb: "Open the panel: example sections of each kind, then a link to Encore Science's record for DANDI:000061 (shown only when Encore has one; checked live in its public registry)." };

async function build(): Promise<About> {
  const encore = await encoreDataset("dandi", "000061").catch(() => null);
  return {
    title: "About this experiment", subtitle: "An example panel · DANDI:000061",
    sections: [
      { heading: "The experiment", text: ["Plain words: the question, the task, what was recorded.", "Numbers from this session where they are loaded (e.g. 748 trials, 82% correct)."] },
      { heading: "What you see and hear", rows: [["track", "the rat runs end to end; wells glow on rewards"], ["ripples", "each chirps from the rat's head"], ["keys", "Space plays · ← → phases · A this panel"]] },
      ...encoreAboutSections(encore),
      dataNotes([
        ["corrected", "The epochs table stores milliseconds; divided by 1,000 here."],
        ["assumed", "Probe site positions follow the probe's design; the file has none."],
        ["inferred", "The hippocampal shank is found from ripple-band power."],
        ["notShown", "Raw voltage is too heavy to stream here."],
        ["read", "A unit's shank is its electrode group (an object reference)."],
      ]),
      { heading: "Papers and resources", links: [{ label: "DANDI:000061", href: "https://dandiarchive.org/dandiset/000061", note: "the dataset" }, { label: "Encore Science", href: "https://encorescience.org", note: "reproductions of published claims" }] },
      { heading: "Cite", text: ["A citation, shown small."], small: true },
    ],
  };
}

export default function AboutView() {
  const about = useMemo(build, []);
  const [open, setOpen] = useState(false), [a, setA] = useState<About | null>(null);
  return (
    <div className="g-col" style={{ maxWidth: 680 }}>
      <div className="g-box"><h3>AboutButton (or press A)</h3><AboutButton about={about} /></div>
      <div className="g-box"><h3>AboutPanel, opened by your own control</h3>
        <button onClick={async () => { setA(await about); setOpen(true); }}>Open the panel</button>
        <AboutPanel about={a} open={open} onClose={() => setOpen(false)} /></div>
      <p className="g-note">Section kinds: paragraphs, label/value rows, links with notes, tags, marked items with details that open on click, a "more" link, and small print.</p>
    </div>
  );
}
