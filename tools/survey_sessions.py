"""Survey every IBL Brain-Wide Map session (DANDI:000409) for the data the app reads.

A template: copy it for another dataset and change the checks to what your app reads.

The app was built against one session; sessions differ (missing epochs, no passive protocol, one
or three probes, missing videos...). This opens each session's processed NWB file (and, with
--raw, its raw file) remotely, reads only the structure and a few small arrays, and records which
of the app's inputs are present, and anything unusual about them.

Output (in survey/ by default):
  sessions.jsonl   one JSON record per session (appended as sessions finish, so a rerun resumes)
  report.md        counts per check and the sessions behind each unusual case

Usage: .venv/bin/python tools/survey_sessions.py [--jobs 8] [--raw] [--limit N] [--out survey] [--report-only]
"""
import argparse
import warnings
import json
import os
import sys
import time
import traceback
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed

warnings.filterwarnings("ignore", message="urllib3 v2")
import requests  # noqa: E402

API = "https://api.dandiarchive.org/api"
DANDISET = "000409"
CACHE = "https://derived-data.neurosift.app"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

P = "processing"
TRIAL_COLS = ["start_time", "stop_time", "gabor_stimulus_onset_time", "gabor_stimulus_offset_time", "auditory_cue_time",
              "choice_registration_time", "feedback_time", "wheel_movement_onset_time", "gabor_stimulus_contrast", "gabor_stimulus_side",
              "mouse_wheel_choice", "is_mouse_rewarded", "probability_left", "block_index"]
UNIT_COLS = ["probe_name", "distance_from_probe_tip_um", "max_electrode", "firing_rate", "median_spike_amplitude_uV",
             "peak_to_trough_duration_ms", "ibl_quality_score", "kilosort2_label", "spike_times", "spike_times_index"]
LOC = "general/localization/ElectrodesIBLBregma"
ELEC = "general/extracellular_ephys/electrodes"


# ------------------------------------------------------------------ listing

def list_sessions():
    ver = requests.get(f"{API}/dandisets/{DANDISET}/").json()["most_recent_published_version"]["version"]
    url = f"{API}/dandisets/{DANDISET}/versions/{ver}/assets/?page_size=1000"
    by = defaultdict(dict)
    while url:
        r = requests.get(url).json()
        for a in r["results"]:
            p = a["path"]
            sid = p.split("_ses-")[1].split("_")[0] if "_ses-" in p else None
            if not sid:
                continue
            kind = ("processed" if "desc-processed" in p else "raw" if "desc-raw" in p else
                    "videoLeft" if p.endswith("VideoLeftCamera.mp4") else "videoRight" if p.endswith("VideoRightCamera.mp4") else
                    "videoBody" if p.endswith("VideoBodyCamera.mp4") else "other")
            rec = by[sid]
            rec.setdefault("subject", p.split("/")[0].replace("sub-", ""))
            if kind == "other":
                rec.setdefault("other", []).append(p)
            else:
                rec[kind] = {"asset_id": a["asset_id"], "size": a["size"], "path": p}
        url = r.get("next")
    return ver, dict(by)


# ------------------------------------------------------------------ per-session checks

def dec(v):
    return v.decode() if isinstance(v, bytes) else str(v)


def survey_processed(f, out):
    import numpy as np

    def has(p):
        return p in f

    def shape(p):
        return list(f[p].shape) if p in f and hasattr(f[p], "shape") else None

    def arr(p):
        return f[p][()] if p in f else None

    out["meta"] = {k: dec(arr(p)) if has(p) else None for k, p in
                   [("lab", "general/lab"), ("start", "session_start_time"), ("protocol", "general/protocol")]}
    out["processing"] = sorted(f[P].keys()) if has(P) else []
    out["intervals"] = sorted(f["intervals"].keys()) if has("intervals") else []

    # epochs / session phases
    if has("intervals/epochs/start_time"):
        ty = arr("intervals/epochs/protocol_type")
        out["epochs"] = {"n": len(arr("intervals/epochs/start_time")),
                         "types": sorted({dec(t) for t in ty}) if ty is not None else None,
                         "end": float(np.max(arr("intervals/epochs/stop_time")))}
    else:
        out["epochs"] = None

    # trials
    T = "intervals/trials"
    if has(f"{T}/start_time"):
        st = arr(f"{T}/stop_time")
        out["trials"] = {"n": int(len(st)), "missing": [c for c in TRIAL_COLS if not has(f"{T}/{c}")],
                         "extra": sorted(set(f[T].keys()) - set(TRIAL_COLS) - {"id"}),
                         "end": float(np.nanmax(st)) if len(st) else None,
                         "start": float(np.nanmin(arr(f"{T}/start_time"))) if len(st) else None}
        side = arr(f"{T}/gabor_stimulus_side")
        if side is not None:
            out["trials"]["side_values"] = sorted({dec(s) for s in side})
        ch = arr(f"{T}/mouse_wheel_choice")
        if ch is not None:
            out["trials"]["choice_values"] = sorted({dec(s) for s in ch})
    else:
        out["trials"] = None

    # passive protocol
    pp = f"{P}/passive_protocol"
    out["passive"] = {k: has(f"{pp}/{k}/start_time") for k in ("passive_intervals", "gabor_table", "passive_task_replay")} if has(pp) else None

    # licks, wheel
    out["licks"] = shape(f"{P}/lick_times/EventsLickTimes/timestamps")
    W = f"{P}/wheel/WheelPositionSmoothed"
    if has(f"{W}/data"):
        n = f[f"{W}/data"].shape[0]
        t0 = float(arr(f"{W}/starting_time")) if has(f"{W}/starting_time") else None
        rate = f[f"{W}/starting_time"].attrs.get("rate") if has(f"{W}/starting_time") else None
        out["wheel"] = {"n": n, "t0": t0, "rate": float(rate) if rate is not None else None, "timestamps": has(f"{W}/timestamps"),
                        "end": (t0 or 0) + n / float(rate) if rate else None}
    else:
        out["wheel"] = None
    out["wheel_moves"] = has(f"{P}/wheel/WheelMovementIntervals/start_time")

    # camera-time based series (pupil and motion use the left camera's frame times)
    cam = f"{P}/pose_estimation/LeftCamera/PoseEstimationSeriesNoseTip/timestamps"
    out["cam_times"] = shape(cam)
    out["pose_cameras"] = sorted(k for k in f[f"{P}/pose_estimation"].keys() if k != "Skeletons") if has(f"{P}/pose_estimation") else []
    pu = f"{P}/pupil/LeftPupilDiameterSmoothed"
    out["pupil"] = {"data": shape(f"{pu}/data"), "timestamps": shape(f"{pu}/timestamps")} if has(pu) else None
    me = f"{P}/motion_energy/LeftCameraMotionEnergy"
    out["motion"] = {"data": shape(f"{me}/data"), "timestamps": shape(f"{me}/timestamps"),
                     "starting_time": has(f"{me}/starting_time")} if has(me) else None

    # probes: localization, electrodes, devices, trajectories
    if has(f"{LOC}/x"):
        x = arr(f"{LOC}/x")
        pn = np.array([dec(p) for p in arr(f"{LOC}/probe_name")])
        br = arr(f"{LOC}/beryl_location")
        probes = {}
        for p in sorted(set(pn)):
            ix = np.where(pn == p)[0]
            regions = [dec(b) for b in br[ix]] if br is not None else []
            probes[p] = {"channels": int(len(ix)), "nan_xyz": int(np.isnan(x[ix]).sum()),
                         "root_or_void": int(sum(r in ("root", "void", "") for r in regions)),
                         "n_regions": len(set(regions))}
        out["localization"] = {"n": int(len(x)), "probes": probes,
                               "missing": [k for k in ("y", "z", "brain_region", "beryl_location", "atlas_id") if not has(f"{LOC}/{k}")]}
    else:
        out["localization"] = None
    out["electrodes"] = {"n": shape(f"{ELEC}/id"), "rel_xy": has(f"{ELEC}/rel_x") and has(f"{ELEC}/rel_y")} if has(ELEC) else None
    devs = {}
    if has("general/devices"):
        for d in f["general/devices"].keys():
            desc = dec(f[f"general/devices/{d}"].attrs.get("description", ""))
            devs[d] = desc[:120]
    out["devices"] = devs
    tr = "general/ibl_probe_insertion_trajectories"
    out["trajectories"] = {p: [dec(s) for s in arr(f"{tr}/{p}/trajectory_source")] if has(f"{tr}/{p}/trajectory_source") else None
                           for p in f[tr].keys()} if has(tr) else None

    # units
    if has("units/id"):
        q = arr("units/ibl_quality_score")
        upn = [dec(p) for p in arr("units/probe_name")] if has("units/probe_name") else []
        out["units"] = {"n": int(f["units/id"].shape[0]), "good": int((q == 1).sum()) if q is not None else None,
                        "missing": [c for c in UNIT_COLS if not has(f"units/{c}")],
                        "by_probe": dict(Counter(upn)),
                        "spikes": shape("units/spike_times")}
    else:
        out["units"] = None


def survey_raw(f, out):
    acq = sorted(f["acquisition"].keys()) if "acquisition" in f else []
    ap = {}
    for k in acq:
        if k.startswith("ElectricalSeries") and k.endswith("AP"):
            s = f[f"acquisition/{k}"]
            ap[k[len("ElectricalSeries"):-2]] = {"shape": list(s["data"].shape), "chunks": list(s["data"].chunks or []),
                                                 "timestamps": "timestamps" in s, "electrodes": "electrodes" in s}
    out["raw"] = {"acquisition": acq, "ap": ap}


def asset_url(asset_id):
    return requests.head(f"{API}/assets/{asset_id}/download/", allow_redirects=True, timeout=60).url


def survey_one(sid, rec, ver, do_raw):
    import h5py
    import remfile

    out = {"session": sid, "subject": rec.get("subject"), "assets": {k: (rec[k]["size"] if k in rec else None)
                                                                    for k in ("processed", "raw", "videoLeft", "videoRight", "videoBody")},
           "other_assets": rec.get("other", []), "t": time.time()}
    t0 = time.time()
    try:
        pa = rec.get("processed")
        if pa:
            out["processed_asset"] = pa["asset_id"]
            with h5py.File(remfile.File(asset_url(pa["asset_id"])), "r") as f:
                survey_processed(f, out)
            prefix = f"dandi/{DANDISET}/{ver}/{pa['asset_id']}"
            out["cache"] = {w: requests.get(f"{CACHE}/{prefix}/{t}@1/_set.json", timeout=30).status_code == 200
                            for w, t in (("good", "spikes-by-time"), ("other", "spikes-by-time-other"))}
        if do_raw and rec.get("raw"):
            with h5py.File(remfile.File(asset_url(rec["raw"]["asset_id"])), "r") as f:
                survey_raw(f, out)
    except Exception as e:  # noqa: BLE001
        out["error"] = f"{type(e).__name__}: {e}"
        out["traceback"] = traceback.format_exc()[-1500:]
    out["seconds"] = round(time.time() - t0, 1)
    return out


# ------------------------------------------------------------------ report

def duration(r):
    if r.get("epochs"):
        return r["epochs"]["end"], "epochs"
    cands = [(r.get("trials") or {}).get("end") or 0, (r.get("wheel") or {}).get("end") or 0]
    return max(cands), "fallback"


def report(rows, path):
    n = len(rows)
    L = [f"# Session survey (DANDI:{DANDISET})", "", f"{n} sessions surveyed, {time.strftime('%Y-%m-%d')}.", ""]
    issues = defaultdict(list)  # check -> [(session, detail)]

    def flag(check, r, detail=""):
        issues[check].append((r["session"], r.get("subject"), detail))

    counts = Counter()
    for r in rows:
        if r.get("error"):
            flag("survey error", r, r["error"][:160])
            continue
        a = r["assets"]
        for k in ("processed", "raw", "videoLeft", "videoRight", "videoBody"):
            counts[f"asset: {k}"] += a.get(k) is not None
        if not a.get("processed"):
            flag("no processed file (not in the session picker)", r)
            continue
        if not a.get("videoLeft"):
            flag("no left camera video", r)
        if not a.get("raw"):
            flag("no raw ephys file (no raw voltage)", r)
        counts["epochs"] += bool(r.get("epochs"))
        if not r.get("epochs"):
            flag("no epochs table (phases absent; duration from fallback)", r)
        elif r["epochs"]["types"] and set(r["epochs"]["types"]) - {"task", "spontaneousActivity", "taskReplay", "passive"}:
            flag("unexpected epoch types", r, ", ".join(r["epochs"]["types"]))
        t = r.get("trials")
        counts["trials"] += bool(t)
        if not t:
            flag("no trials table", r)
        else:
            if t["missing"]:
                flag("trials columns missing", r, ", ".join(t["missing"]))
            if t.get("side_values") and set(t["side_values"]) - {"left", "right"}:
                flag("unexpected stimulus side values", r, ", ".join(t["side_values"]))
            if t.get("choice_values") and set(t["choice_values"]) - {"clockwise", "counter_clockwise", "none"}:
                flag("unexpected choice values", r, ", ".join(t["choice_values"]))
        ps = r.get("passive")
        counts["passive protocol"] += bool(ps)
        if not ps:
            flag("no passive protocol", r)
        elif not all(ps.values()):
            flag("passive protocol incomplete", r, ", ".join(k for k, v in ps.items() if not v))
        counts["licks"] += r.get("licks") is not None
        if r.get("licks") is None:
            flag("no licks", r)
        w = r.get("wheel")
        counts["wheel"] += bool(w)
        if not w:
            flag("no wheel position", r)
        elif not w.get("rate"):
            flag("wheel has no starting_time rate (app assumes 1 kHz)", r, f"timestamps={w['timestamps']}")
        elif abs(w["rate"] - 1000) > 1e-6:
            flag("wheel rate not 1 kHz", r, str(w["rate"]))
        if not r.get("wheel_moves"):
            flag("no wheel movement intervals", r)
        cam = r.get("cam_times")
        counts["left camera times"] += cam is not None
        if cam is None:
            flag("no left camera frame times (pupil, motion, video can't sync)", r, "pose: " + ", ".join(r.get("pose_cameras") or []))
        pu, me = r.get("pupil"), r.get("motion")
        counts["pupil"] += bool(pu)
        counts["motion"] += bool(me)
        # the app pairs pupil and motion samples with the left camera frame times (NoseTip timestamps)
        if not pu:
            flag("no left pupil", r)
        elif cam is not None and pu["data"] and pu["data"][0] != cam[0]:
            flag("pupil length differs from camera frame times", r, f"{pu['data'][0]} vs {cam[0]}")
        if not me:
            flag("no left motion energy", r)
        elif cam is not None and me["data"] and me["data"][0] != cam[0]:
            flag("motion energy length differs from camera frame times", r, f"{me['data'][0]} vs {cam[0]}")
        loc = r.get("localization")
        counts["localization"] += bool(loc)
        nprobes = len(loc["probes"]) if loc else 0
        counts[f"probes: {nprobes}"] += 1
        if not loc:
            flag("no channel localization (no brain/probes)", r)
        else:
            for p, v in loc["probes"].items():
                if v["nan_xyz"]:
                    flag("channels with NaN coordinates", r, f"{p}: {v['nan_xyz']}/{v['channels']}")
                if v["channels"] != 384:
                    flag("probe without 384 channels", r, f"{p}: {v['channels']}")
                if v["root_or_void"] == v["channels"]:
                    flag("probe entirely outside the brain (root/void)", r, p)
            if loc["missing"]:
                flag("localization columns missing", r, ", ".join(loc["missing"]))
        e = r.get("electrodes")
        if not e or not e["rel_xy"]:
            flag("electrodes without rel_x/rel_y", r)
        for d, desc in (r.get("devices") or {}).items():
            if "probe" in desc and not __import__("re").search(r"A (\S+) probe", desc):
                flag("device description doesn't name the probe model", r, f"{d}: {desc[:60]}")
        tr = r.get("trajectories") or {}
        if loc:
            for p in loc["probes"]:
                if not tr.get(p):
                    flag("probe without insertion trajectories", r, p)
        u = r.get("units")
        counts["units"] += bool(u)
        if not u:
            flag("no units", r)
        else:
            if u["missing"]:
                flag("unit columns missing", r, ", ".join(u["missing"]))
            if u.get("good") == 0:
                flag("no good units (spikes view empty by default)", r, f"{u['n']} units")
            if loc and set(u["by_probe"]) - set(loc["probes"]):
                flag("units on probes without localization", r, ", ".join(sorted(set(u["by_probe"]) - set(loc["probes"]))))
        c = r.get("cache") or {}
        counts["cache: good spikes"] += bool(c.get("good"))
        counts["cache: other spikes"] += bool(c.get("other"))
        d, src = duration(r)
        if d <= 0:
            flag("duration 0 (timeline broken)", r)
        if r.get("epochs") and t and t["end"] and t["end"] > r["epochs"]["end"] + 1:
            flag("trials end after the last epoch", r, f"{t['end']:.0f} > {r['epochs']['end']:.0f}")
        raw = r.get("raw")
        if raw is not None:
            counts["raw: AP series"] += bool(raw["ap"])
            if not raw["ap"]:
                flag("raw file without AP series", r, ", ".join(raw["acquisition"][:6]))
            elif loc and set(raw["ap"]) != set(loc["probes"]):
                flag("raw AP probes differ from localized probes", r, f"raw {sorted(raw['ap'])} vs loc {sorted(loc['probes'])}")
            for p, v in raw["ap"].items():
                if not v["timestamps"]:
                    flag("raw AP without timestamps (app assumes 30 kHz from 0)", r, p)
        if r.get("other_assets"):
            flag("other asset kinds", r, ", ".join(os.path.basename(x) for x in r["other_assets"][:3]))

    L += ["## Coverage", "", "| check | sessions |", "|---|---|"]
    for k in sorted(counts):
        L.append(f"| {k} | {counts[k]} |")
    L += ["", "## Unusual cases", ""]
    if not issues:
        L.append("None.")
    for check, items in sorted(issues.items(), key=lambda kv: -len(kv[1])):
        L += [f"### {check} ({len(items)})", ""]
        for sid, subj, det in items[:40]:
            L.append(f"- `{sid}` {subj}{' — ' + det if det else ''}")
        if len(items) > 40:
            L.append(f"- … and {len(items) - 40} more")
        L.append("")
    with open(path, "w") as fh:
        fh.write("\n".join(L) + "\n")
    return issues, counts


# ------------------------------------------------------------------ main

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--jobs", type=int, default=8)
    ap.add_argument("--raw", action="store_true", help="also open each raw ephys file (slower)")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--out", default=os.path.join(ROOT, "survey"))
    ap.add_argument("--report-only", action="store_true")
    ap.add_argument("--retry-errors", action="store_true")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    jl = os.path.join(a.out, "sessions.jsonl")
    done = {}
    if os.path.exists(jl):
        for line in open(jl):
            r = json.loads(line)
            done[r["session"]] = r
    if not a.report_only:
        ver, sessions = list_sessions()
        print(f"version {ver}: {len(sessions)} sessions, {len(done)} already surveyed", flush=True)
        todo = [s for s in sorted(sessions) if s not in done or (a.retry_errors and done[s].get("error"))]
        if a.limit:
            todo = todo[:a.limit]
        with open(jl, "a") as fh, ProcessPoolExecutor(a.jobs) as ex:
            futs = {ex.submit(survey_one, s, sessions[s], ver, a.raw): s for s in todo}
            for i, fu in enumerate(as_completed(futs), 1):
                r = fu.result()
                done[r["session"]] = r
                fh.write(json.dumps(r) + "\n")
                fh.flush()
                print(f"[{i}/{len(todo)}] {r['session']} {r.get('subject')} {r['seconds']}s{' ERROR ' + r['error'][:100] if r.get('error') else ''}", flush=True)
    rows = sorted(done.values(), key=lambda r: (r.get("subject") or "", r["session"]))
    issues, counts = report(rows, os.path.join(a.out, "report.md"))
    print(f"\n{len(rows)} sessions; report: {os.path.join(a.out, 'report.md')}")
    for check, items in sorted(issues.items(), key=lambda kv: -len(kv[1])):
        print(f"  {len(items):4d}  {check}")


if __name__ == "__main__":
    sys.exit(main())
