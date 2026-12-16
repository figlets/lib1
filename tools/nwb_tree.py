"""Print the structure of a remote NWB file on DANDI: groups, datasets (shape, dtype, chunks),
neurodata types, and how each TimeSeries is sampled. Reads only metadata (no data arrays), so it
is quick even for multi-GB files. Use it first when building an app for a new dataset.

Usage:
  .venv/bin/python tools/nwb_tree.py <dandiset> [asset-path-glob] [--depth N] [--all]
    e.g. tools/nwb_tree.py 000409 '*ses-f99ac31f*desc-processed*'
  With no glob, lists the dandiset's first assets and prints the tree of the first .nwb.
  --all prints every member of large groups (default: the first 40).
"""
import argparse
import sys
import warnings

warnings.filterwarnings("ignore", message="urllib3 v2")
import h5py  # noqa: E402
import remfile  # noqa: E402
import requests  # noqa: E402

API = "https://api.dandiarchive.org/api"


def version(d):
    j = requests.get(f"{API}/dandisets/{d}/").json()
    return (j.get("most_recent_published_version") or j["draft_version"])["version"]


def assets(d, ver, glob=None, n=20):
    p = {"page_size": n}
    if glob:
        p["glob"] = glob
    return requests.get(f"{API}/dandisets/{d}/versions/{ver}/assets/", params=p).json()["results"]


def desc(o):
    a = o.attrs
    t = a.get("neurodata_type")
    t = t.decode() if isinstance(t, bytes) else t
    return f" <{t}>" if t else ""


def show(f, depth, show_all):
    def walk(g, path, level):
        keys = list(g.keys())
        lim = len(keys) if show_all else 40
        for k in keys[:lim]:
            o = g[k]
            pad = "  " * level
            if isinstance(o, h5py.Group):
                extra = ""
                if "data" in o and ("timestamps" in o or "starting_time" in o):
                    d = o["data"]
                    if "starting_time" in o:
                        rate = o["starting_time"].attrs.get("rate")
                        extra = f"  [TimeSeries {d.shape} @ {rate} Hz from t0]"
                    else:
                        extra = f"  [TimeSeries {d.shape}, timestamps]"
                elif "start_time" in o and "stop_time" in o:
                    extra = f"  [intervals: {o['start_time'].shape[0]} rows; cols: {', '.join(c for c in o.keys() if c not in ('id', 'start_time', 'stop_time'))[:160]}]"
                print(f"{pad}{k}/{desc(o)}{extra}")
                if level + 1 < depth:
                    walk(o, f"{path}/{k}", level + 1)
            else:
                try:
                    s = o.shape
                    dt = o.dtype
                    ch = o.chunks
                    val = ""
                    if s == () or (len(s) == 1 and s[0] <= 3 and dt.kind in "SOU"):
                        v = o[()]
                        val = f" = {v!r}"[:100]
                    print(f"{pad}{k}  {s} {dt}{' chunks=' + str(ch) if ch else ''}{desc(o)}{val}")
                except Exception as e:  # noqa: BLE001
                    print(f"{pad}{k}  ({type(e).__name__})")
        if len(keys) > lim:
            print(f"{'  ' * level}… {len(keys) - lim} more")

    walk(f, "", 0)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dandiset")
    ap.add_argument("glob", nargs="?")
    ap.add_argument("--depth", type=int, default=4)
    ap.add_argument("--all", action="store_true")
    a = ap.parse_args()
    ver = version(a.dandiset)
    found = assets(a.dandiset, ver, a.glob)
    if not a.glob:
        print(f"DANDI:{a.dandiset} {ver}, first assets:")
        for x in found:
            print(f"  {x['path']}  ({x['size'] / 1e6:.0f} MB)")
    nwb = [x for x in found if x["path"].endswith(".nwb")]
    if not nwb:
        sys.exit("no .nwb asset matched")
    x = nwb[0]
    print(f"\n{x['path']}  ({x['size'] / 1e6:.0f} MB, asset {x['asset_id']})\n")
    url = requests.head(f"{API}/assets/{x['asset_id']}/download/", allow_redirects=True).url
    with h5py.File(remfile.File(url), "r") as f:
        show(f, a.depth, a.all)


if __name__ == "__main__":
    main()
