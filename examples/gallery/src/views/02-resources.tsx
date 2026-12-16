// Data is a Resource that loads only when asked. Its state is idle → loading → ready, or absent
// (this dataset doesn't have it: not an error) or error. Widgets show the state honestly.
import { useState } from "react";
import { Events, Series, useResource } from "@figlets/lib1/core";
import { LoadingList } from "@figlets/lib1/layout";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// four Resources: quick, slow with progress, absent, failing
const make = () => {
  const quick = new Events("quick", "Reward times", async () => { await wait(400); return Float64Array.from([1, 2, 3]); });
  const slow = new Series("slow", "Pupil diameter (slow)", async (r) => {
    for (let k = 1; k <= 10; k++) { await wait(250); r.setState({ progress: k / 10 }); }
    return { data: new Float32Array(1000), t0: 0, fs: 10 };
  });
  const absent = new Events("absent", "Lick times", async () => { await wait(600); return undefined; });   // undefined → absent
  absent.absentNote = "not recorded in this session";
  const broken = new Events("broken", "Air puffs", async () => { await wait(800); throw new Error("HTTP 403 from the server"); });
  return [quick, slow, absent, broken];
};

export const meta = { title: "Resources and load states", pkg: "core", blurb: "Nothing loads until asked. Load them and watch each reach its state; LoadingList shows progress and fades out when everything has arrived." };

export default function ResourcesView() {
  const [rs, setRs] = useState(make);
  return (
    <div className="g-col" style={{ maxWidth: 720 }}>
      <div><button onClick={() => rs.forEach((r) => r.load())}>Load all</button> <button onClick={() => setRs(make())}>Start over</button></div>
      {rs.map((r) => <Row key={r.id + rs.indexOf(r)} r={r} />)}
      <div className="g-box"><h3>LoadingList</h3><LoadingList resources={rs} /></div>
    </div>
  );
}

function Row({ r }: { r: Events | Series }) {
  const s = useResource(r, false);   // false: don't start loading just by rendering
  const color = { idle: "#8a97a8", loading: "#7fb2ff", ready: "#57e389", absent: "#ffd36b", error: "#ff6b6b" }[s.status];
  return (
    <div className="g-box" style={{ display: "flex", alignItems: "center", gap: 12 }}>
      <b style={{ width: 180 }}>{r.label}</b>
      <span style={{ color, width: 90 }}>{s.status}{s.status === "loading" && s.progress ? ` ${Math.round(s.progress * 100)}%` : ""}</span>
      <span className="g-note" style={{ flex: 1 }}>{s.status === "absent" ? r.absentNote : s.status === "error" ? s.error : s.ready ? "ready to draw" : ""}</span>
      <button onClick={() => r.load()} disabled={s.status !== "idle"}>load</button>
    </div>
  );
}
