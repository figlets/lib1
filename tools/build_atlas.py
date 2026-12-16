"""Build compact Allen CCFv3 atlas assets for the browser.

Writes into <out> (default examples/ibl-session/public/atlas):
  structures.json        id, acronym, name, color, parent for every structure (Allen ontology 1)
  meshes/<id>.bin        decimated structure meshes in CCF µm (PIR axes: x=AP, y=DV, z=ML)

Mesh .bin layout (little endian): uint32 nVerts, uint32 nTris, float32[nVerts*3] positions,
uint32[nTris*3] indices.

Usage:
  .venv/bin/python tools/build_atlas.py                    # root (997) + ontology only
  .venv/bin/python tools/build_atlas.py MOs PL ILA ...     # plus these structures
"""
import json
import os
import struct
import sys

import numpy as np
import requests

MESH_URL = "http://download.alleninstitute.org/informatics-archive/current-release/mouse_ccf/annotation/ccf_2017/structure_meshes/{id}.obj"
ONTOLOGY_URL = "http://api.brain-map.org/api/v2/structure_graph_download/1.json"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_OUT = os.path.join(ROOT, "examples", "ibl-session", "public", "atlas")


def load_ontology(out):
    path = os.path.join(out, "structures.json")
    if os.path.exists(path):
        with open(path) as f:
            return json.load(f)
    tree = requests.get(ONTOLOGY_URL, timeout=60).json()["msg"][0]
    flat = []

    def walk(n, parent):
        flat.append({"id": n["id"], "acronym": n["acronym"], "name": n["name"], "color": "#" + n["color_hex_triplet"], "parent": parent})
        for c in n.get("children", []):
            walk(c, n["id"])

    walk(tree, None)
    os.makedirs(out, exist_ok=True)
    with open(path, "w") as f:
        json.dump(flat, f, separators=(",", ":"))
    print(f"wrote {path} ({len(flat)} structures)")
    return flat


def parse_obj(text):
    vs, fs = [], []
    for line in text.splitlines():
        if line.startswith("v "):
            vs.append([float(x) for x in line.split()[1:4]])
        elif line.startswith("f "):
            idx = [int(p.split("/")[0]) - 1 for p in line.split()[1:]]
            for k in range(1, len(idx) - 1):
                fs.append([idx[0], idx[k], idx[k + 1]])
    return np.asarray(vs, np.float64), np.asarray(fs, np.int64)


def decimate(v, f, cell):
    """Vertex clustering: snap vertices to a `cell`-µm grid, merge, drop degenerate faces."""
    key = np.floor(v / cell).astype(np.int64)
    _, inv, counts = np.unique(key, axis=0, return_inverse=True, return_counts=True)
    inv = inv.reshape(-1)
    nv = counts.shape[0]
    sums = np.zeros((nv, 3))
    np.add.at(sums, inv, v)
    nv_pos = sums / counts[:, None]
    nf = inv[f]
    ok = (nf[:, 0] != nf[:, 1]) & (nf[:, 1] != nf[:, 2]) & (nf[:, 0] != nf[:, 2])
    nf = nf[ok]
    nf = np.unique(np.sort(nf, axis=1), axis=0, return_index=True)[1]
    nf = inv[f][ok][np.sort(nf)]
    return nv_pos, nf


def build_mesh(sid, out, cell):
    path = os.path.join(out, "meshes", f"{sid}.bin")
    if os.path.exists(path):
        return path
    r = requests.get(MESH_URL.format(id=sid), timeout=120)
    if r.status_code != 200:
        print(f"  no mesh for {sid} ({r.status_code})")
        return None
    v, f = parse_obj(r.text)
    v2, f2 = decimate(v, f, cell)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(struct.pack("<II", len(v2), len(f2)))
        fh.write(v2.astype("<f4").tobytes())
        fh.write(f2.astype("<u4").tobytes())
    print(f"  mesh {sid}: {len(v)} → {len(v2)} verts, {len(f)} → {len(f2)} tris, {os.path.getsize(path) / 1e3:.0f} kB")
    return path


def build(acronyms, out=DEFAULT_OUT):
    onto = load_ontology(out)
    by_acr = {s["acronym"]: s for s in onto}
    build_mesh(997, out, cell=140)  # whole brain
    for a in acronyms:
        s = by_acr.get(a)
        if not s:
            print(f"  unknown acronym {a!r}")
            continue
        build_mesh(s["id"], out, cell=60)


if __name__ == "__main__":
    build(sys.argv[1:])
