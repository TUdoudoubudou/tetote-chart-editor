# -*- coding: utf-8 -*-
"""Export a shipped Tetote dance (Unity Timeline + AnimationClips) to the
editor's `tetote-motion/1` JSON, so the chart editor's 3D preview can show the
official dance instead of only something recorded by hand.

Why this works without Unity: the timeline bundle holds a TimelineAsset that
references AnimationPlayableAssets, and each of those references an
AnimationClip in a sibling `pack/graphics/anm/...` bundle.  A clip stores its
curves in the compact `StreamedClip` form - a flat stream of

    float time; int32 numKeys; (int32 curveIndex; float coeff[4]) * numKeys

followed by a `ConstantClip` array for the curves that never move.  The curve
order is `genericBindings` expanded per attribute (position 3, rotation 4,
scale 3) and each binding's `path` is the CRC32 of the bone path relative to the
animator root, which is how curves are mapped back to bone names.

The keyframe values are absolute local rotations, so a bone's rest pose is
simply its value at t=0 (verified: it equals Transform.m_LocalRotation).  The
editor applies `rest * delta`, therefore we emit
`delta = rest^-1 * clipRotation`, which retargets the dance onto any VRM rig
whose own rest pose differs - same idea as the MMD shadow rig.

The editor imports `export_motion()` from this file; the CLI is kept so the
same code can be run by hand:

    python dance_export.py --list
    python dance_export.py -s m_002_1_takingoff -o out.json
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import struct
import sys
import zlib

import UnityPy

try:
    import numpy as np
except Exception:                                    # numpy is optional
    np = None

GAME = os.environ.get("TETOTE_GAME", r"G:/Tetotev1.2.17/Tetotev1.2.17")
AB = os.path.join(GAME, "Vision_Data", "StreamingAssets", "AssetBundles")
TIMELINE_DIR = os.path.join(AB, "timelines")


def set_assetbundles(path):
    """Point the exporter at another install (the editor passes its own)."""
    global AB, TIMELINE_DIR
    if not path:
        return False
    AB = path
    TIMELINE_DIR = os.path.join(path, "timelines")
    return os.path.isdir(TIMELINE_DIR)

# game bone (Character_*) -> motion.json key the editor maps to VRM humanoid.
# Only bones the editor knows about: extra bones would just bloat the file.
BONE_MAP = {
    "Character_Hips": "Hips",
    "Character_Spine": "Spine",
    "Character_Spine1": "Chest",
    "Character_Spine2": "UpperChest",
    "Character_Neck": "Neck",
    "Character_Head": "Head",
    "Character_LeftShoulder": "LeftShoulder",
    "Character_LeftArm": "LeftArm",
    "Character_LeftForeArm": "LeftForeArm",
    "Character_LeftHand": "LeftHand",
    "Character_RightShoulder": "RightShoulder",
    "Character_RightArm": "RightArm",
    "Character_RightForeArm": "RightForeArm",
    "Character_RightHand": "RightHand",
    "Character_LeftUpLeg": "LeftUpLeg",
    "Character_LeftLeg": "LeftLeg",
    "Character_LeftFoot": "LeftFoot",
    "Character_LeftToeBase": "LeftToeBase",
    "Character_RightUpLeg": "RightUpLeg",
    "Character_RightLeg": "RightLeg",
    "Character_RightFoot": "RightFoot",
    "Character_RightToeBase": "RightToeBase",
}

# fingers are not part of the editor's humanoid map; enable only for tools
FINGERS = False


def _fingers():
    out = {}
    for side in ("Left", "Right"):
        for finger, parts in (("Thumb", (("1", "Thumb0"), ("2", "Thumb1"), ("3", "Thumb2"))),
                              ("Index", (("1", "Index1"), ("2", "Index2"), ("3", "Index3"))),
                              ("Middle", (("1", "Middle1"), ("2", "Middle2"), ("3", "Middle3"))),
                              ("Ring", (("1", "Ring1"), ("2", "Ring2"), ("3", "Ring3"))),
                              ("Pinky", (("1", "Pinky1"), ("2", "Pinky2"), ("3", "Pinky3")))):
            for src, dst in parts:
                out["Character_%sHand%s%s" % (side, finger, src)] = \
                    "%sHand%s" % (side, dst)
    return out


# --------------------------------------------------------------------------- #
# quaternion helpers (Unity order: x, y, z, w)
# --------------------------------------------------------------------------- #
def qmul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx,
            aw * bz + ax * by - ay * bx + az * bw,
            aw * bw - ax * bx - ay * by - az * bz)


def qconj(q):
    return (-q[0], -q[1], -q[2], q[3])


def qnorm(q):
    n = math.sqrt(sum(v * v for v in q)) or 1.0
    return tuple(v / n for v in q)


# --------------------------------------------------------------------------- #
# bundle access
# --------------------------------------------------------------------------- #
class Bundle:
    def __init__(self, rel):
        self.rel = rel
        self.env = UnityPy.load(os.path.join(AB, rel))


def bundle_for_dep(dep_line):
    """manifest Dependencies entry -> bundle path relative to AssetBundles."""
    p = dep_line.replace("\\", "/")
    low = p.lower()
    i = low.find("/assetbundles/")
    if i < 0:
        return None
    rel = p[i + len("/assetbundles/"):]
    return rel if os.path.exists(os.path.join(AB, rel)) else None


def timeline_deps(bundle_rel):
    man = os.path.join(AB, bundle_rel + ".manifest")
    deps = []
    if not os.path.isfile(man):
        return deps
    inside = False
    with open(man, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            s = line.strip()
            if s.startswith("Dependencies:"):
                inside = True
                continue
            if inside:
                if s.startswith("- "):
                    d = bundle_for_dep(s[2:].strip().strip('"'))
                    if d:
                        deps.append(d)
                elif s:
                    break
    return deps


# --------------------------------------------------------------------------- #
# streamed clip decoding
# --------------------------------------------------------------------------- #
def decode_streamed(sc, cubic=False):
    """-> dict curveIndex -> [(time, value)] or [(time, (a,b,c,d))] for cubic.

    The four floats of a key are the coefficients of the cubic segment that
    starts at that time (see Clip.curves_at), so the plain form keeps only the
    last one - the value exactly at the key.
    """
    data = sc.get("data") or []
    if not data:
        return {}
    buf = struct.pack("<%dI" % len(data), *data)
    off, n = 0, len(buf)
    out = {}
    while off + 8 <= n:
        (t,) = struct.unpack_from("<f", buf, off)
        off += 4
        (count,) = struct.unpack_from("<i", buf, off)
        off += 4
        if count < 0 or count > 4096 or off + count * 20 > n:
            break
        for _ in range(count):
            (idx,) = struct.unpack_from("<i", buf, off)
            off += 4
            c0, c1, c2, v = struct.unpack_from("<4f", buf, off)
            off += 16
            out.setdefault(idx, []).append((t, (c0, c1, c2, v) if cubic else v))
    for keys in out.values():
        keys.sort(key=lambda k: k[0])
    return out


class Clip:
    def __init__(self, name, data, rest, length):
        self.name = name
        self.length = length
        self.rest = rest
        mc = data["m_MuscleClip"]
        blob = mc["m_Clip"]["data"]
        self.raw = decode_streamed(blob["m_StreamedClip"] or {}, cubic=True)
        self.streamed = {i: [(t, co[3]) for t, co in ks] for i, ks in self.raw.items()}
        self.const = (blob.get("m_ConstantClip") or {}).get("data") or []
        self.curves = self._build(data["m_ClipBindingConstant"]["genericBindings"])
        self.start = float(mc.get("m_StartTime") or 0.0)
        self.stop = float(mc.get("m_StopTime") or length)

    def _build(self, bindings):
        curves = []
        for b in bindings:
            attr = b["attribute"]
            for k in range(4 if attr == 2 else 3):
                curves.append((b["path"], attr, k))
        return curves

    def curve_series(self, idx):
        """-> (times, values) with the "from -infinity" head pinned to a real time.

        Unity marks the leading constant segment with a key at -FLT_MAX (not
        -inf), so the test has to be a range test, otherwise that absurd time
        ends up as a keyframe in whatever we export.
        """
        keys = self.streamed.get(idx)
        if keys:
            # same reason as curves_at: the -inf placeholder is not a keyframe
            ts = [k[0] for k in keys if k[0] > -1e30]
            vs = [k[1] for k in keys if k[0] > -1e30]
            if not ts:
                return [self.start, max(self.stop, 0.001)], [keys[0][1]] * 2
            return ts, vs
        n = len(self.streamed)
        j = idx - n
        v = self.const[j] if 0 <= j < len(self.const) else 0.0
        return [0.0, max(self.stop, 0.001)], [v, v]

    def curves_at(self, idx):
        """-> [(t, a, b, c, d)] raw streamed segments for one curve.

        Each key carries a cubic valid from its own time to the next key, and
        it is expressed in *seconds* (not normalised u):

            value(t) = ((a*u + b)*u + c)*u + d,   u = t - t_key
            slope(t) =  (3a*u + 2b)*u + c

        Verified on real data: evaluating a segment at its end lands exactly on
        the next key's `d`, and its end slope equals the next key's `c`.
        """
        keys = self.raw.get(idx)
        if not keys:
            return []
        # Drop the "constant since -infinity" placeholder: it sits at
        # -FLT_MAX with all-zero coefficients, and once its time is clamped to
        # the clip start it sorts *before* the real key at t=0, so the
        # `t <= ks[0][0]` branch would hand back slope 0 for the opening
        # segment - which is exactly how a 1.5 s intro got bent out of shape.
        out = [(t, a, b, cc, d) for (t, (a, b, cc, d)) in keys if t > -1e30]
        if not out:
            # nothing but the placeholder: it *is* the whole curve
            t, (a, b, cc, d) = keys[0]
            out = [(self.start, a, b, cc, d)]
        out.sort(key=lambda k: k[0])
        return out

    def eval_at(self, idx, t):
        """-> (value, slope per second) at time t, exact for the streamed data."""
        ks = self.curves_at(idx)
        if not ks:
            v = self.const_val(idx)
            return v, 0.0
        if len(ks) == 1 or t <= ks[0][0]:
            a, b, c, d = ks[0][1], ks[0][2], ks[0][3], ks[0][4]
            u = max(0.0, t - ks[0][0]) if len(ks) == 1 else 0.0
        else:
            i = 0
            while i < len(ks) - 1 and ks[i + 1][0] <= t:
                i += 1
            a, b, c, d = ks[i][1], ks[i][2], ks[i][3], ks[i][4]
            u = t - ks[i][0]
        val = ((a * u + b) * u + c) * u + d
        slp = (3.0 * a * u + 2.0 * b) * u + c
        return val, slp

    def const_val(self, idx):
        n = len(self.streamed)
        j = idx - n
        return self.const[j] if 0 <= j < len(self.const) else 0.0

    def value(self, idx, t):
        ts, vs = self.curve_series(idx)
        return _interp(t, ts, vs)

    def local_rotations(self, t):
        """crc -> local rotation of every animated bone at time t."""
        acc = {}
        for idx, (h, attr, k) in enumerate(self.curves):
            if attr != 2:
                continue
            acc.setdefault(h, {})[k] = self.value(idx, t)
        return {h: qnorm((c[0], c[1], c[2], c[3]))
                for h, c in acc.items() if len(c) == 4}


# --------------------------------------------------------------------------- #
# skeleton helpers
# --------------------------------------------------------------------------- #
def skeleton(bundle):
    """-> (crc -> bone name, bone -> rest local quat, bone -> parent bone)"""
    tfs, gos = {}, {}
    for o in bundle.env.objects:
        if o.type.name == "Transform":
            tfs[o.path_id] = o.read_typetree()
        elif o.type.name == "GameObject":
            gos[o.path_id] = o.read_typetree().get("m_Name")
    children, roots = {}, []
    for pid, t in tfs.items():
        f = (t.get("m_Father") or {}).get("m_PathID", 0)
        if f and f in tfs:
            children.setdefault(f, []).append(pid)
        else:
            roots.append(pid)
    name_of = lambda pid: gos.get((tfs[pid].get("m_GameObject") or {}).get("m_PathID", 0), "")
    crc2bone, rest, parent_of = {}, {}, {}

    def walk(pid, prefix, parent_name):
        nm = name_of(pid)
        if not nm:
            return
        cur = nm if not prefix else prefix + "/" + nm
        rel = cur.split("/", 1)[1] if "/" in cur else cur
        crc2bone[zlib.crc32(rel.encode())] = nm
        q = tfs[pid].get("m_LocalRotation") or {}
        rest[nm] = (q.get("x", 0.0), q.get("y", 0.0), q.get("z", 0.0), q.get("w", 1.0))
        if parent_name:
            parent_of[nm] = parent_name
        for c in children.get(pid, []):
            walk(c, cur, nm)

    for r in roots:
        walk(r, "", "")
    return crc2bone, rest, parent_of


def load_clip(bundle_rel):
    b = Bundle(bundle_rel)
    crc2bone, rest, parent_of = skeleton(b)
    best = None
    for o in b.env.objects:
        if o.type.name != "AnimationClip":
            continue
        d = o.read_typetree()
        if (d.get("m_Name") or "").endswith("_ready"):
            continue
        length = float((d.get("m_MuscleClip") or {}).get("m_StopTime") or 0.0)
        if best is None or length > best[1]:
            best = (d, length)
    if best is None:
        raise SystemExit("no AnimationClip in " + bundle_rel)
    clip = Clip(best[0].get("m_Name"), best[0], rest, best[1])
    clip.crc2bone = crc2bone
    clip.parent_of = parent_of
    return clip


# --------------------------------------------------------------------------- #
# sampling
# --------------------------------------------------------------------------- #
def _needed_rot_curves(clip):
    """bone -> {component: curveIndex} for the rotations we actually emit.

    A clip carries 870 curves (87 bones x position/rotation/scale); sampling all
    of them just to keep 22 bones' rotations wastes most of the export time.
    """
    bone_map = dict(BONE_MAP)
    if FINGERS:
        bone_map.update(_fingers())
    per_bone = {}
    for idx, (h, attr, k) in enumerate(clip.curves):
        if attr != 2:                      # rotation only: the editor ignores
            continue                       # position/scale of keyframe motions
        bone = clip.crc2bone.get(h)
        if not bone or bone not in bone_map:
            continue
        per_bone.setdefault(bone, {})[k] = idx
    return {b: c for b, c in per_bone.items() if len(c) == 4}


def _interp(t, ts, vs):
    if t <= ts[0]:
        return vs[0]
    if t >= ts[-1]:
        return vs[-1]
    lo, hi = 0, len(ts) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if ts[mid] <= t:
            lo = mid
        else:
            hi = mid
    span = ts[hi] - ts[lo]
    u = 0.0 if span < 1e-9 else (t - ts[lo]) / span
    return vs[lo] + (vs[hi] - vs[lo]) * u


def _yaw_only(q):
    """Keep the rotation about the vertical axis, drop tilt/roll.

    The game rig's Hips rest rotation is a 148 deg axis-conversion (FBX Z-up ->
    Y-up), so its local delta lives in a different frame than a VRM rig's Hips.
    Applying it as-is tips the whole body over.  Turning (yaw) is the part that
    matters for dancing, so keep exactly that.
    """
    x, y, z, w = q
    yaw = math.atan2(2.0 * (w * y + x * z), 1.0 - 2.0 * (y * y + z * z))
    h = yaw * 0.5
    return (0.0, math.sin(h), 0.0, math.cos(h))


def _bone_order(clip, bones):
    """Parents before children, restricted to bones the clip's rig defines."""
    order, seen = [], set()

    def visit(b):
        if b in seen or b not in clip.rest:
            return
        seen.add(b)
        p = clip.parent_of.get(b)
        if p:
            visit(p)
        order.append(b)

    for b in bones:
        visit(b)
    return order


def _rest_world(clip, order):
    out = {}

    def wq(b):
        if b in out:
            return out[b]
        p = clip.parent_of.get(b)
        lq = qnorm(clip.rest.get(b, (0, 0, 0, 1)))
        out[b] = qnorm(qmul(wq(p), lq)) if p and p in clip.rest else lq
        return out[b]

    for b in order:
        wq(b)
    return out


def _chain_world(clip, cache, local):
    """World rotation of one bone; `local` maps bone -> current local quat."""
    def wq(b):
        if b in cache:
            return cache[b]
        p = clip.parent_of.get(b)
        lq = qnorm(local.get(b) or clip.rest.get(b, (0, 0, 0, 1)))
        cache[b] = qnorm(qmul(wq(p), lq)) if p and p in clip.rest else lq
        return cache[b]

    return wq


def build_motion(clip, fps=30.0, t0=0.0, t1=None, space="world"):
    """Sample the clip into keyframes for the editor.

    space="world" (default): each key is the bone's *world* rotation delta
        (rest^-1 * current).  The editor rebuilds the target rig from its own
        rest pose, so a rig whose local axes differ (the game rig carries FBX
        Z-up -> Y-up pre-rotations of up to 148 deg on Hips) still ends up
        standing upright.  Local deltas do not survive that difference: the
        chain of 24 deg pre-rotations tips the whole body over.
    space="local": the old rest^-1 * local form, kept for inspection.
    """
    t1 = clip.stop if t1 is None else t1
    n = max(2, int(round((t1 - t0) * fps)) + 1)
    tl = [t0 + i * (t1 - t0) / (n - 1) for i in range(n)]

    per_bone = _needed_rot_curves(clip)              # bone -> {component: idx}
    order = _bone_order(clip, list(per_bone))
    rest_world = _rest_world(clip, order)

    idxs = sorted({i for c in per_bone.values() for i in c.values()})
    vals = {}
    if np is not None:
        times = np.asarray(tl, dtype=float)
        for i in idxs:
            ts, vs = clip.curve_series(i)
            vals[i] = np.interp(times, np.asarray(ts, dtype=float),
                                np.asarray(vs, dtype=float))
    else:
        for i in idxs:
            ts, vs = clip.curve_series(i)
            vals[i] = [_interp(t, ts, vs) for t in tl]

    out = {BONE_MAP[b]: {"rot": []} for b in order if b in BONE_MAP}
    rest_out = {BONE_MAP[b]: [round(v, 5) for v in rest_world[b]]
                for b in order if b in BONE_MAP}
    prev = {}
    for step, t in enumerate(tl):
        local = {}
        for b, comps in per_bone.items():
            local[b] = qnorm((float(vals[comps[0]][step]), float(vals[comps[1]][step]),
                              float(vals[comps[2]][step]), float(vals[comps[3]][step])))
        cache = {}
        wq = _chain_world(clip, cache, local)
        for b in order:
            if b not in BONE_MAP:
                continue
            w = wq(b)
            if space == "world":
                # Delta measured in *world* axes: (current world) * (rest world)^-1.
                # The browser pre-multiplies it onto its own rest pose, i.e.
                # targetWorld = delta * vrmRest, so at t=0 it reproduces the rest
                # pose exactly and during the dance it turns the bone about the
                # same world axes the game rig turns about.
                #
                # Do NOT use rest^-1 * current here: the game rig hides the FBX
                # Z-up -> Y-up conversion in the bones themselves (Hips rest
                # world is tilted ~63 deg, Spine bends back to compensate), so a
                # delta taken in the bone's own frame tips the dancer over.
                d = qnorm(qmul(w, qconj(rest_world[b])))
            else:
                d = qnorm(qmul(qconj(qnorm(clip.rest.get(b, (0, 0, 0, 1)))), local[b]))
            # one hemisphere: keeps lerp/slerp on the short arc
            p = prev.get(b)
            if p is not None and sum(x * y for x, y in zip(p, d)) < 0:
                d = (-d[0], -d[1], -d[2], -d[3])
            prev[b] = d
            out[BONE_MAP[b]]["rot"].append([round(t, 3)] + [round(v, 5) for v in d])
    return out, n, rest_out


def list_timelines():
    return sorted(n for n in os.listdir(TIMELINE_DIR)
                  if not n.endswith(".manifest") and not n.endswith("_ready"))


def export(song, fps=30.0, out=None):
    deps = timeline_deps("timelines/" + song)
    dance = [d for d in deps if "/song/" in d and "/pose/" not in d]
    if not dance:
        raise SystemExit("no dance bundle among dependencies of " + song)
    clip = load_clip(dance[0])
    bones, n, rest_world = build_motion(clip, fps=fps)
    doc = {
        "format": "tetote-motion/1",
        "source": "official:" + song,
        "character": "game",
        # Keys are world-axis rotation deltas, not local ones: the editor
        # pre-multiplies them onto the VRM's own rest pose (see build_motion).
        "space": "world-delta",
        "length": round(clip.stop, 3),
        "loop": False,
        "euler": False,
        "bones": bones,
    }
    if out:
        raw = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if out.endswith(".gz"):
            with open(out, "wb") as f:
                f.write(gzip.compress(raw, 6))
        else:
            with open(out, "wb") as f:
                f.write(raw)
    return doc, n, clip


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("-s", "--song")
    ap.add_argument("-o", "--out")
    ap.add_argument("--fps", type=float, default=30.0)
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--info", action="store_true")
    args = ap.parse_args()

    if args.list:
        print("\n".join(list_timelines()))
        return
    if not args.song:
        ap.error("need -s <timeline>")

    if args.info:
        for dep in timeline_deps("timelines/" + args.song):
            b = Bundle(dep)
            for o in b.env.objects:
                if o.type.name != "AnimationClip":
                    continue
                d = o.read_typetree()
                print("  %-46s %8.2fs  %s" % (
                    d.get("m_Name"),
                    (d.get("m_MuscleClip") or {}).get("m_StopTime"), dep))
        return

    doc, n, clip = export(args.song, args.fps, args.out)
    print("clip %s  %.1fs  bones %d  frames %d%s" % (
        clip.name, clip.stop, len(doc["bones"]), n,
        "  -> %s (%.1f MB)" % (args.out, os.path.getsize(args.out) / 1e6) if args.out else ""))


if __name__ == "__main__":
    main()
