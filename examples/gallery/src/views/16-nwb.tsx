// Reading NWB on DANDI in the browser: an NwbSession finds a session's files through the DANDI API
// and opens the main one with a pool of h5wasm workers making HTTP range requests, so only what is
// asked for is downloaded. Here: the session's metadata, and a browser of the file's groups and
// datasets (metadata only; nothing large is read).
import { useEffect, useState } from "react";
import { fmtTime } from "@figlets/lib1/core";
import { openLive, type LiveSession } from "../live";

export const meta = { title: "NWB on DANDI", pkg: "nwb", live: true, blurb: "Opens a real session of DANDI:000232 from the archive (a few hundred kB of metadata). Expand the groups to see what the file holds: neurodata types, shapes and descriptions." };

export default function NwbView() {
  const [S, setS] = useState<LiveSession | null>(null), [err, setErr] = useState("");
  useEffect(() => { openLive().then(setS, (e) => setErr(String(e?.message ?? e))); }, []);
  if (err) return <div className="g-note">Could not open the session: {err}</div>;
  if (!S) return <div className="g-note">Opening sub-EF0148 from DANDI:000232…</div>;
  const M = S.meta;
  return (
    <div className="g-col">
      <div className="g-box"><h3>session.meta</h3>
        <table className="g-note"><tbody>{([["subject", `sub-${M.subject} · ${M.species} · ${M.sex}`], ["lab", [M.lab, M.institution].filter(Boolean).join(", ")], ["recorded", M.start], ["length", fmtTime(M.duration, 0)], ["file", S.mainAsset.path], ["description", M.experimentDescription]] as [string, string][])
          .map(([k, v]) => <tr key={k}><td style={{ paddingRight: 14, verticalAlign: "top" }}>{k}</td><td style={{ color: "var(--fg-text)" }}>{v}</td></tr>)}</tbody></table></div>
      <div className="g-box" style={{ flex: 1, overflow: "auto" }}><h3>The file (click a group to open it)</h3><Node S={S} path="/" name="/" open /></div>
    </div>
  );
}

function Node({ S, path, name, open: open0 = false }: { S: LiveSession; path: string; name: string; open?: boolean }) {
  const [info, setInfo] = useState<Awaited<ReturnType<LiveSession["h5"]["info"]>>>(null);
  const [kids, setKids] = useState<string[] | null>(null), [open, setOpen] = useState(open0);
  useEffect(() => { S.h5.info(path, 1).then(setInfo); }, [path]);
  useEffect(() => { if (open && !kids) S.h5.keys(path, 1).then((k) => setKids(k.sort())); }, [open]);
  const group = info?.kind === "group" || path === "/";
  const type = info?.attrs?.neurodata_type, desc = info?.attrs?.description;
  return (
    <div style={{ marginLeft: path === "/" ? 0 : 14, fontSize: 12.5, lineHeight: 1.6 }}>
      <span onClick={() => group && setOpen(!open)} style={{ cursor: group ? "pointer" : "default" }}>
        {group ? (open ? "▾ " : "▸ ") : "· "}<b style={{ fontWeight: group ? 600 : 400 }}>{name}</b>
        {type && <span style={{ color: "#c6a8ff" }}> {String(type)}</span>}
        {info?.shape && <span className="g-note"> {info.dtype} [{info.shape.join(" × ")}]</span>}
        {desc && typeof desc === "string" && desc !== "no description" && <span className="g-note"> — {desc.slice(0, 120)}</span>}
      </span>
      {open && (kids ? kids.map((k) => <Node key={k} S={S} path={path === "/" ? k : `${path}/${k}`} name={k} />) : <div className="g-note" style={{ marginLeft: 14 }}>…</div>)}
    </div>
  );
}
