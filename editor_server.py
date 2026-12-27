"""Tetote chart editor local server.

Serves the static editor (like ``python -m http.server``) and adds a small
read/write API so the browser can create and update custom-song folders on
disk.  The song library lives in::

    <project>/Tetotev1.2.17/BepInEx/plugins/CustomSong/songs/

Run with::

    python editor_server.py [port]

All writes are restricted to that songs directory; folder/file names are
sanitised so a request can never escape it.
"""
from __future__ import annotations

import json
import mimetypes
import os
import posixpath
import re
import shutil
import struct
import subprocess
import sys
import threading
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(HERE)

# ---------------------------------------------------------------------------
# Where the custom songs live.
#
# The editor is shipped to other people, so the folder is NOT hard-coded to
# this machine's layout any more. Order:
#   1. editor_config.json next to this file (written by the 歌曲文件夹 button)
#   2. the layouts this project has used, if they exist
#   3. <editor folder>/songs
# The 歌曲文件夹 button in the toolbar calls /api/pick-folder, which opens the
# native folder picker and remembers the answer here.
# ---------------------------------------------------------------------------
CONFIG_PATH = os.path.join(HERE, "editor_config.json")


def _is_game_root(path: str) -> bool:
    return (os.path.isfile(os.path.join(path, "Vision.exe"))
            or os.path.isdir(os.path.join(path, "Vision_Data")))


def _game_roots():
    """Folders that look like the game install (Vision.exe / Vision_Data).

    The shipped pack may still be sitting in dist/TetoteModPack while the game
    is a sibling folder one level up. Look there too, otherwise the editor
    silently falls back to the pack's own EMPTY songs folder and reports
    "0 songs" even though the real library is right next to it.
    """
    roots = [PROJECT, HERE]
    # Walk upward: the shipped pack can be in <project>\dist\TetoteModPack
    # while the game is a sibling of <project>, two levels up.
    cur = PROJECT
    for _ in range(3):
        parent = os.path.dirname(cur)
        if not parent or parent == cur:
            break
        roots.append(parent)
        try:
            for name in os.listdir(parent):
                p = os.path.join(parent, name)
                if os.path.isdir(p):
                    roots.append(p)
        except OSError:
            pass
        cur = parent
    try:
        for name in os.listdir(PROJECT):
            p = os.path.join(PROJECT, name)
            if os.path.isdir(p):
                roots.append(p)
    except OSError:
        pass
    return [r for r in roots if _is_game_root(r)]


def _candidate_roots():
    env = os.environ.get("TETOTE_SONGS")
    cands = [env] if env else []
    for root in _game_roots():
        cands.append(os.path.join(root, "BepInEx", "plugins", "CustomSong", "songs"))
    # The pack ships the editor next to its own BepInEx (copy everything into
    # the game folder and the editor finds the game's songs by itself).
    beside = os.path.join(PROJECT, "BepInEx", "plugins", "CustomSong")
    if os.path.isdir(beside):
        cands.append(os.path.join(beside, "songs"))
    # Standalone (shipped) editor: no game next to it, so keep its own songs/
    # folder and let the 歌曲文件夹 button point it at the real game.
    cands.append(os.path.join(HERE, "songs"))
    return cands


def load_songs_root() -> str:
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            p = (json.load(f) or {}).get("songsRoot") or ""
        if p:
            return os.path.abspath(os.path.expanduser(p))
    except (OSError, ValueError):
        pass
    cands = _candidate_roots()
    for c in cands:
        if c and os.path.isdir(c):
            return os.path.abspath(c)
    return os.path.abspath(cands[-1])


def save_songs_root(path: str) -> None:
    try:
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump({"songsRoot": path}, f, ensure_ascii=False, indent=2)
    except OSError:
        pass


SONGS_ROOT = load_songs_root()


def is_configured() -> bool:
    """True only when a folder was actually chosen (and still exists).

    The shipped editor has no songs of its own, so "nothing chosen yet" must be
    visible to the page instead of looking like "this folder has no songs".
    """
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            p = (json.load(f) or {}).get("songsRoot") or ""
    except (OSError, ValueError):
        return False
    return bool(p) and os.path.isdir(p)


def detected_game_root() -> str:
    """The game install this editor can see, or '' when it is standalone."""
    roots = _game_roots()
    return roots[0] if roots else ""


def suggested_songs_dir() -> str:
    g = detected_game_root()
    if not g:
        return ""
    return os.path.join(g, "BepInEx", "plugins", "CustomSong", "songs")


def count_songs_in(path: str) -> int:
    """Count song folders under a directory (a song needs an info.json)."""
    if not path or not os.path.isdir(path):
        return 0
    n = 0
    try:
        for name in os.listdir(path):
            if not safe_folder(name):
                continue
            d = os.path.join(path, name)
            if os.path.isdir(d) and os.path.isfile(os.path.join(d, "info.json")):
                n += 1
    except OSError:
        pass
    return n


def wrong_folder(path: str) -> bool:
    """True when we selected an empty folder while the real library has songs.

    The pack carries its own empty songs/ folder, and the OS folder picker
    opens near it - picking that one looks exactly like "no songs found".
    """
    sugg = suggested_songs_dir()
    return bool(sugg and count_songs_in(sugg) > 0
                and os.path.normcase(os.path.abspath(path or ""))
                != os.path.normcase(os.path.abspath(sugg)))


def pick_payload(path: str) -> dict:
    """Common response for both folder-changing endpoints."""
    songs = list_songs()
    sugg = suggested_songs_dir()
    return {
        "ok": True,
        "songsRoot": path.replace("\\", "/"),
        "configured": True,
        "songs": len(songs),
        "count": len(songs),
        "suggested": sugg.replace("\\", "/"),
        "suggestedCount": count_songs_in(sugg),
        "wrongPick": len(songs) == 0 and wrong_folder(path),
    }


def pick_folder(initial: str) -> str:
    """Open the OS folder picker on the machine running this server.

    Windows goes through PowerShell's FolderBrowserDialog and writes the answer
    to a UTF-8 file, because the console codepage mangles CJK paths. tkinter is
    the fallback (and the only path on macOS / Linux). An empty string means the
    user cancelled - the caller keeps the current folder.
    """
    if os.name == "nt":
        import tempfile
        out_path = os.path.join(tempfile.gettempdir(), "tetote_songs_pick.txt")
        try:
            if os.path.exists(out_path):
                os.remove(out_path)
        except OSError:
            pass
        safe_initial = (initial or "").replace("'", "''")
        safe_out = out_path.replace("'", "''")
        script = (
            "Add-Type -AssemblyName System.Windows.Forms;"
            "$d = New-Object System.Windows.Forms.FolderBrowserDialog;"
            "$d.Description = '选择自定义歌曲文件夹';"
            "$d.ShowNewFolderButton = $true;"
            "$d.SelectedPath = '%s';"
            "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {"
            "  [IO.File]::WriteAllText('%s', $d.SelectedPath, [Text.Encoding]::UTF8)"
            "}" % (safe_initial, safe_out)
        )
        try:
            subprocess.run(["powershell", "-NoProfile", "-STA", "-Command", script],
                           capture_output=True, timeout=900)
            if os.path.isfile(out_path):
                with open(out_path, encoding="utf-8-sig") as f:
                    p = f.read().strip()
                try:
                    os.remove(out_path)
                except OSError:
                    pass
                if p:
                    return p
                return ""
        except Exception:
            pass
    try:
        import tkinter as tk
        from tkinter import filedialog
        root = tk.Tk()
        root.withdraw()
        try:
            root.attributes("-topmost", True)
        except Exception:
            pass
        p = filedialog.askdirectory(initialdir=initial or HERE,
                                    title="选择自定义歌曲文件夹")
        root.destroy()
        return p or ""
    except Exception:
        return ""
# Shipped dance/animation timelines: one AssetBundle per song + difficulty.
# A custom song can reuse any of them by writing its resource path into
# info.json ("motion": "Timelines/M_002_1_takingoff").
#
# The shipped pack lives in dist/TetoteModPack, so PROJECT is NOT the game
# folder there - probe the real install like the songs folder does.
def _timelines_root() -> str:
    rel = os.path.join("Vision_Data", "StreamingAssets", "AssetBundles", "timelines")
    game = detected_game_root()
    if game and _is_game_root(game):
        return os.path.join(game, rel)
    return os.path.join(PROJECT, "Tetotev1.2.17", rel)


TIMELINES_ROOT = _timelines_root()
DEFAULT_DIFFICULTIES = [
    {"key": "0", "name": "EASY", "level": 1},
    {"key": "1", "name": "NORMAL", "level": 3},
    {"key": "2", "name": "HARD", "level": 6},
    {"key": "3", "name": "MANIAC", "level": 12},
    {"key": "4", "name": "CONNECT", "level": 18},
]
# Folder names may contain CJK, spaces and common punctuation but no path parts.
SAFE_FOLDER = re.compile(r'^[^\\/:*?"<>|]+$')


def safe_folder(name: str) -> str | None:
    name = (name or "").strip()
    if not name or name in (".", "..") or not SAFE_FOLDER.match(name):
        return None
    return name


def song_dir(folder: str) -> str | None:
    folder = safe_folder(folder)
    if folder is None:
        return None
    return os.path.join(SONGS_ROOT, folder)


def read_info(folder: str) -> dict | None:
    d = song_dir(folder)
    if not d:
        return None
    try:
        with open(os.path.join(d, "info.json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write_json(path: str, obj) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")


def ensure_wav(d: str, name: str) -> None:
    """Convert music.mp3 / preview.mp3 to PCM WAV for the in-game AudioSource.

    Some MP3s decode to noise in this game's Unity version; WAV always works.
    ffmpeg is optional - when missing we simply keep the MP3.
    """
    if not shutil.which("ffmpeg"):
        return
    mp3 = os.path.join(d, name + ".mp3")
    wav = os.path.join(d, name + ".wav")
    if not os.path.isfile(mp3):
        return
    if os.path.isfile(wav) and os.path.getmtime(wav) >= os.path.getmtime(mp3):
        return
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-i", mp3,
             "-acodec", "pcm_s16le", "-ar", "44100", "-ac", "2", wav],
            timeout=120, check=True,
        )
    except (OSError, subprocess.SubprocessError):
        pass


# The game ships three image bundles per song. Their real texture sizes are:
#   jacket    256x256  (the one JacketLoader actually loads)
#   jacket_d  256x256  (legacy)
#   copyright 256x63   (legacy, wide banner)
# Keep every generated file at exactly the same size as the original so the
# UI lays them out identically for custom songs.
IMAGE_SIZES = {
    "jacket.png": (256, 256),
    "jacket_d.png": (256, 256),
    "copyright.png": (256, 63),
}


def _fit(im, size):
    """Letterbox to the exact target size without distorting the artwork."""
    from PIL import Image
    tw, th = size
    if im.size == (tw, th):
        return im
    im = im.copy()
    im.thumbnail((tw, th), Image.LANCZOS)
    canvas = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
    canvas.paste(im, ((tw - im.width) // 2, (th - im.height) // 2))
    return canvas


def normalize_png(d: str, name: str, size=None) -> None:
    """Save a user-supplied cover as a real PNG at the game's native size."""
    fp = os.path.join(d, name)
    tmp = os.path.join(d, name + ".tmp.png")
    target = size or IMAGE_SIZES.get(name)
    try:
        from PIL import Image
        with Image.open(fp) as im:
            out = im.convert("RGBA")
            if target:
                out = _fit(out, target)
            out.save(tmp, format="PNG")
        os.replace(tmp, fp)
        return
    except Exception:
        pass
    if shutil.which("ffmpeg"):
        try:
            filt = "scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2" % (
                target[0], target[1], target[0], target[1]) if target else None
            cmd = ["ffmpeg", "-y", "-v", "error", "-i", fp]
            if filt:
                cmd += ["-vf", filt]
            cmd += ["-f", "image2", "-c:v", "png", tmp]
            subprocess.run(cmd, timeout=30, check=True)
            os.replace(tmp, fp)
        except (OSError, subprocess.SubprocessError):
            pass
    if os.path.exists(tmp):
        os.remove(tmp)


def prepare_assets(d: str) -> None:
    """Generate every extra file the game needs after a song's assets change."""
    for name in ("music", "preview"):
        ensure_wav(d, name)
    jacket = os.path.join(d, "jacket.png")
    if not os.path.isfile(jacket):
        return
    normalize_png(d, "jacket.png")
    # Each slot gets its own file. If the user did not supply a separate
    # jacket_d / copyright, derive one from the main cover so all three
    # positions always have correctly sized artwork.
    for name, source in (("jacket_d.png", "jacket.png"),
                         ("copyright.png", "jacket.png")):
        target = os.path.join(d, name)
        if not os.path.isfile(target):
            try:
                from PIL import Image
                with Image.open(os.path.join(d, source)) as im:
                    _fit(im.convert("RGBA"), IMAGE_SIZES[name]).save(target, format="PNG")
            except Exception:
                with open(os.path.join(d, source), "rb") as fi, open(target, "wb") as fo:
                    fo.write(fi.read())
        normalize_png(d, name)


def list_motions() -> list[dict]:
    """Dance timelines shipped with the game, as resource paths the mod accepts.

    Bundle files are lower-case (m_002_1_takingoff) while the asset inside is
    capitalised (M_002_1_takingoff); the game's loader needs the latter, so the
    name returned here is already in the canonical "Timelines/M_..." form.
    """
    out = []
    if not os.path.isdir(TIMELINES_ROOT):
        return out
    for name in sorted(os.listdir(TIMELINES_ROOT)):
        if not name.lower().endswith(".manifest"):
            continue
        bundle = name[: -len(".manifest")]
        if not os.path.isfile(os.path.join(TIMELINES_ROOT, bundle)):
            continue
        asset = bundle[:1].upper() + bundle[1:]
        out.append({
            "bundle": bundle,
            "name": "Timelines/" + asset,
            "ready": bundle.lower().endswith("_ready"),
        })
    return out


# ---------------------------------------------------------------------------
# Official dance -> preview motion.
#
# The editor can already *assign* a shipped dance (info.json "motion"), but the
# 3D preview never showed it: a shipped dance lives inside AssetBundles and only
# the game (Unity + Timeline) can play that.  dance_export.py decodes the
# AnimationClip by hand and writes the same tetote-motion/1 document the VMD /
# keyframe path already uses, so one code path in the browser serves both.
# ---------------------------------------------------------------------------
DANCE_CACHE = os.path.join(HERE, "cache", "dance")
_DANCE_MEM: dict[str, tuple] = {}
_DANCE_LOCK = threading.Lock()


def _dance_bundle(song: str) -> str:
    """Timelines/M_002_1_takingoff -> <timelines>/m_002_1_takingoff (any case)."""
    if not song or not os.path.isdir(TIMELINES_ROOT):
        return ""
    want = song.lower()
    if not want.endswith(".manifest"):
        direct = os.path.join(TIMELINES_ROOT, want)
        if os.path.isfile(direct):
            return direct
    for name in os.listdir(TIMELINES_ROOT):
        if name.lower() == want and not name.lower().endswith(".manifest"):
            p = os.path.join(TIMELINES_ROOT, name)
            if os.path.isfile(p):
                return p
    return ""


def dance_motion_json(bundle_path: str) -> dict:
    """Decode one shipped dance and cache it (memory + disk) by bundle mtime."""
    key = os.path.basename(bundle_path).lower()
    st = os.stat(bundle_path)
    ck = (st.st_mtime, st.st_size)
    with _DANCE_LOCK:
        hit = _DANCE_MEM.get(key)
        if hit and hit[0] == ck:
            return hit[1]
        # v2: keys are world-axis deltas (rest^-1 * current tilted the dancer).
        # The suffix keeps the old cache files out of the way instead of
        # serving them with the broken formula.
        cache = os.path.join(DANCE_CACHE, key + ".v2.json")
        if os.path.isfile(cache) and os.path.getmtime(cache) >= st.st_mtime:
            try:
                with open(cache, encoding="utf-8") as f:
                    doc = json.load(f)
                if doc.get("space") == "world-delta":
                    _DANCE_MEM[key] = (ck, doc)
                    return doc
            except (OSError, ValueError):
                pass
        if HERE not in sys.path:
            sys.path.insert(0, HERE)
        try:
            import dance_export
        except Exception as e:            # UnityPy missing / broken install
            raise RuntimeError(
                "预览官方动作需要 UnityPy：在命令行执行 "
                "pip install UnityPy 后重启编辑器（%s）" % e)
        dance_export.set_assetbundles(
            os.path.dirname(os.path.dirname(os.path.abspath(bundle_path))))
        doc, _n, _clip = dance_export.export(key)
        try:
            os.makedirs(DANCE_CACHE, exist_ok=True)
            with open(cache, "w", encoding="utf-8") as f:
                json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        except OSError:
            pass
        _DANCE_MEM[key] = (ck, doc)
        return doc


MOTION_NAMES = ("motion.json", "motion.anim", "motion.vmd", "motion.bvh", "motion.glb", "motion.gltf")
MOTION_EXTS = (".json", ".vmd", ".bvh", ".glb", ".gltf", ".anim")


def _is_motion_file(path: str) -> bool:
    low = path.lower()
    if low.endswith((".anim", ".vmd", ".bvh", ".glb", ".gltf")):
        return True
    if low.endswith(".json"):
        # info.json and chart files must not be treated as dances
        try:
            with open(path, "rb") as f:
                head = f.read(4096).decode("utf-8", "ignore")
        except OSError:
            return False
        return '"bones"' in head
    return False


def _newest_motion(d: str) -> str:
    try:
        files = [os.path.join(d, f) for f in os.listdir(d)
                 if _is_motion_file(os.path.join(d, f))]
    except OSError:
        return ""
    if not files:
        return ""
    files.sort(key=lambda p: os.path.getmtime(p), reverse=True)
    return files[0]


# --- VRM preview helpers -------------------------------------------------
MODEL_EXTS = (".vrm", ".glb", ".gltf")

# (path, mtime, size) -> parsed motion doc; see /api/preview/motion.
_MOTION_CACHE = None

def preview_motion_json(path: str) -> dict:
    """Return a motion.json-compatible document for the browser preview.

    .json is already in that format. .bvh is converted with the same script the
    mod's docs recommend. .vmd is parsed here: only humanoid bone rotations are
    kept, sampled at 15 fps, so the preview stays light even for a 5-minute
    dance. It is an approximation of the in-game IK solve, not a replacement.
    """
    low = path.lower()
    if low.endswith(".json"):
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    if low.endswith(".anim"):
        # Unity Humanoid muscle clip (m_FloatCurves). Solved against the
        # compiled Avatar reference and emitted as world-space rotations for
        # the browser's per-model direction retarget.
        sys.path.insert(0, os.path.join(os.path.dirname(HERE), "chart_tools", "humanoid"))
        import anim_motion
        try:
            return anim_motion.convert(path, fps=30.0)
        except Exception as e:
            raise RuntimeError("ANIM 转换失败: %s" % e)
    if low.endswith(".bvh"):
        sys.path.insert(0, os.path.join(os.path.dirname(HERE), "chart_tools"))
        try:
            import bvh2motion
            args = type("A", (), {
                "bvh": path, "character": "buchou", "fps": 30.0,
                "scale": 0.01, "auto_scale": True, "no_pos": False,
                "yaw": 0.0, "loop": False, "tolerance": 0.35,
                "pos_tolerance": 0.002,
            })()
            doc, _ = bvh2motion.convert(args)
            return doc
        except Exception as e:
            raise RuntimeError("BVH 转换失败: %s" % e)
    if low.endswith(".vmd"):
        # Return the RAW MMD tracks with their bezier interpolation blocks and
        # IK on/off frames, untouched, so the browser can run the exact same
        # shadow-skeleton retarget + MmdMotion sampling that SBLS uses.
        #   * do NOT map bone names or negate quaternions here (that was the
        #     original broken approach; MMD rotations need the shadow skeleton)
        #   * do NOT downsample: bezier easing lives in per-key 64-byte blocks
        #     and SBLS reads the block of the interval's END key.
        # Key layout: [frame, px,py,pz, qx,qy,qz,qw, ip0..ip15]
        #   ip0..15 = for each of the 4 curves (X,Y,Z,R), bytes [0],[4],[8],[12]
        #             of that curve's 16-byte block, kept as 0..127 ints.
        with open(path, "rb") as f:
            d = f.read()
        if len(d) < 54:
            raise RuntimeError("VMD 文件太短")
        i = 50
        n = struct.unpack_from("<I", d, i)[0]
        i += 4
        tracks = {}
        last_frame = 0
        for _ in range(n):
            if i + 15 + 4 + 12 + 16 + 64 > len(d):
                break
            name = d[i:i + 15].split(b"\x00")[0].decode("shift_jis", "replace")
            i += 15
            frame = struct.unpack_from("<I", d, i)[0]
            i += 4
            px, py, pz = struct.unpack_from("<3f", d, i)
            i += 12
            qx, qy, qz, qw = struct.unpack_from("<4f", d, i)
            i += 16
            ip = d[i:i + 64]
            i += 64
            if not name:
                continue
            norm = (qx * qx + qy * qy + qz * qz + qw * qw) ** 0.5
            if norm < 1e-8:
                continue
            if frame > last_frame:
                last_frame = frame
            bez = [ip[c * 16 + o] for c in range(4) for o in (0, 4, 8, 12)]
            key = [round(frame / 30.0, 4), round(px, 5), round(py, 5), round(pz, 5),
                   round(qx / norm, 6), round(qy / norm, 6),
                   round(qz / norm, 6), round(qw / norm, 6)]
            key.extend(bez)
            tracks.setdefault(name, []).append(key)

        # VMD does not guarantee that bone keys are stored in frame order.
        # SBLS's VmdTrack.Add() inserts them sorted; the browser sampler uses a
        # binary search and therefore must receive the same sorted arrays.
        # Without this, a track like [0, 175, 35, ...] makes every sample jump
        # between distant frames (visible as stutter and wrong foot targets).
        for keys in tracks.values():
            keys.sort(key=lambda k: k[0])

        # Skip morph / camera / light / shadow, then read IK on/off frames.
        def _u32(off):
            return struct.unpack_from("<I", d, off)[0]
        def _skip(count_size):
            nonlocal i
            if i + 4 > len(d):
                return
            c = _u32(i)
            i += 4 + c * count_size
        _skip(23)   # morph
        _skip(61)   # camera
        _skip(32)   # light
        _skip(9)    # shadow
        ik = []
        if i + 4 <= len(d):
            cnt = _u32(i)
            i += 4
            for _ in range(cnt):
                if i + 9 > len(d):
                    break
                fr = _u32(i)
                i += 4 + 1  # frame + display flag
                m = _u32(i)
                i += 4
                items = []
                for _ in range(m):
                    if i + 21 > len(d):
                        break
                    nm = d[i:i + 20].split(b"\x00")[0].decode("shift_jis", "replace")
                    on = d[i + 20]
                    i += 21
                    if nm:
                        items.append([nm, int(on)])
                ik.append([fr, items])
        ik.sort(key=lambda f: f[0])

        duration = last_frame / 30.0
        return {"format": "mmd-shadow/1", "source": "vmd",
                "length": duration, "loop": True,
                "ik": ik, "tracks": tracks}
    raise RuntimeError("不支持的预览动作格式")



def find_motion(d: str, explicit: str = "") -> str:
    """Mirror of MotionIO.Find in the mod: which file will drive the rig."""
    if explicit:
        for base in (d, os.path.join(d, "motions")):
            p = os.path.join(base, explicit)
            if os.path.isfile(p):
                return p
    for name in MOTION_NAMES:
        p = os.path.join(d, name)
        if os.path.isfile(p):
            return p
    newest = _newest_motion(d)
    if newest:
        return newest
    sub = os.path.join(d, "motions")
    if os.path.isdir(sub):
        for name in MOTION_NAMES:
            p = os.path.join(sub, name)
            if os.path.isfile(p):
                return p
        newest = _newest_motion(sub)
        if newest:
            return newest
    return ""


def list_songs() -> list[dict]:
    out = []
    if not SONGS_ROOT or not os.path.isdir(SONGS_ROOT):
        # Never fabricate the folder: an empty list plus configured=false is the
        # signal the page uses to ask the user to pick one.
        return out
    for name in sorted(os.listdir(SONGS_ROOT)):
        folder = safe_folder(name)
        d = song_dir(folder) if folder else None
        if not d or not os.path.isdir(d):
            continue
        info = read_info(folder) or {}
        charts = []
        cdir = os.path.join(d, "charts")
        if os.path.isdir(cdir):
            charts = sorted(f for f in os.listdir(cdir) if f.lower().endswith(".json"))
        motion_file = find_motion(d, info.get("motionFile") or "")
        has_motion = bool(motion_file)
        out.append({
            "folder": folder,
            "id": info.get("id") or folder,
            "title": info.get("title") or folder,
            "artist": info.get("artist") or "",
            "bpm": info.get("bpm") or 120,
            "levels": info.get("levels") or {},
            "difficulties": info.get("difficulties") or [],
            "template": info.get("template") or "M115",
            "motion": info.get("motion") or "",
            "motionReady": info.get("motionReady") or "",
            "hasMotion": has_motion,
            "motionFile": os.path.basename(motion_file) if has_motion else "",
            "motionFormat": (os.path.splitext(motion_file)[1].lstrip(".").lower()
                             if has_motion else ""),
            "motionSize": os.path.getsize(motion_file) if has_motion else 0,
            "charts": charts,
            "music": "music.mp3" if os.path.isfile(os.path.join(d, "music.mp3")) else None,
            "musicWav": "music.wav" if os.path.isfile(os.path.join(d, "music.wav")) else None,
            "preview": "preview.mp3" if os.path.isfile(os.path.join(d, "preview.mp3")) else None,
            "previewWav": "preview.wav" if os.path.isfile(os.path.join(d, "preview.wav")) else None,
            "jacket": "jacket.png" if os.path.isfile(os.path.join(d, "jacket.png")) else None,
            "jacketD": "jacket_d.png" if os.path.isfile(os.path.join(d, "jacket_d.png")) else None,
            "copyright": "copyright.png" if os.path.isfile(os.path.join(d, "copyright.png")) else None,
            "info": info,
        })
    return out


def next_song_id() -> str:
    used = set()
    for s in list_songs():
        sid = str(s.get("id") or "")
        m = re.match(r"^C(\d+)$", sid, re.I)
        if m:
            used.add(int(m.group(1)))
    n = 1
    while n in used:
        n += 1
    return "C%03d" % n


_RE_HTML_ASSET = re.compile(r'(src|href)=(["\'])([^"\'?#]+?\.(?:js|css))\2')
_RE_JS_REL = re.compile(r'((?:from|import)\s*)(["\'])(\.{1,2}/[^"\'?#]+?\.js)\2')
_RE_JS_DYN = re.compile(r'(\bimport\s*\(\s*)(["\'])(\.{1,2}/[^"\'?#]+?\.js)\2')
_STAMP_MAX = 600 * 1024          # 只给编辑器自己的小脚本打版本号


def asset_mtime_token(url_path: str) -> str:
    """URL -> 磁盘文件的毫秒级修改时间，作为 ?v= 版本号。

    浏览器对「同一个 URL」的缓存不看内容、只看头；有些浏览器（尤其套壳
    Chromium）连 no-cache 都不严格遵守。把文件 mtime 拼进查询串后，文件一
    改 URL 就变，任何缓存策略都绕不过去——这正是用户常用浏览器「点了没反应」
    的根治办法。
    """
    rel = urllib.parse.unquote(str(url_path).split("?")[0]).lstrip("/")
    fs = os.path.join(HERE, rel.replace("/", os.sep))
    try:
        return str(int(os.path.getmtime(fs) * 1000))
    except OSError:
        return ""


def _stamp_ref(url: str, base_url_dir: str) -> str:
    if url.startswith(("http://", "https://", "//", "data:")):
        return url
    rel = url
    if base_url_dir and not url.startswith("/"):
        rel = posixpath.normpath(posixpath.join(base_url_dir, url))
    v = asset_mtime_token(rel)
    return "%s?v=%s" % (url, v) if v else url


def _stamp_html(html: str) -> str:
    def rep(m):
        return '%s=%s%s%s' % (m.group(1), m.group(2),
                              _stamp_ref(m.group(3), ""), m.group(2))
    return _RE_HTML_ASSET.sub(rep, html)


def _stamp_js(js: str, file_dir: str) -> str:
    base = "/" + os.path.relpath(file_dir, HERE).replace(os.sep, "/")
    if base == "/.":
        base = ""

    def rep(m):
        return '%s%s%s%s' % (m.group(1), m.group(2),
                             _stamp_ref(m.group(3), base), m.group(2))
    return _RE_JS_DYN.sub(rep, _RE_JS_REL.sub(rep, js))


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=HERE, **kwargs)

    def log_message(self, fmt, *args):
        # Keep the console readable but still expose API activity.
        if "/api/" in (self.path or ""):
            sys.stderr.write("  [api] %s %s\n" % (self.command, self.path))

    def end_headers(self):
        # 编辑器的 html/js/css 是改磁盘就地生效的，浏览器一旦拿缓存里的旧脚本，
        # 新加/新改的控件（比如「动作左右镜像」）就会表现为「点了没反应」。
        # 静态文件统一要求每次回源校验，API 自己已经发 no-store。
        if not (self.path or "").startswith("/api/") and not getattr(self, "_cc_done", False):
            self.send_header("Cache-Control", "no-cache, must-revalidate")
        super().end_headers()

    # ---------- 带版本号的静态文本（html / 自己的 js） ----------
    def _local_file(self, url_path: str) -> str | None:
        rel = urllib.parse.unquote(str(url_path))
        if rel in ("", "/", "/index.html"):
            rel = "/index.html"
        if rel.endswith("/"):
            return None
        fs = os.path.normpath(os.path.join(HERE, rel.lstrip("/").replace("/", os.sep)))
        if not fs.startswith(HERE) or not os.path.isfile(fs):
            return None
        return fs

    def _send_stamped(self, fs: str) -> bool:
        ext = os.path.splitext(fs)[1].lower()
        if ext not in (".html", ".htm", ".js"):
            return False
        if ext != ".html":
            if "vendor" in fs.replace("\\", "/").split("/"):
                return False                     # three.js 之类，体积大又不常改
            try:
                if os.path.getsize(fs) > _STAMP_MAX:
                    return False
            except OSError:
                return False
        try:
            # newline="" 保留原换行，服务端只加版本号，别顺手把 CRLF 改掉
            with open(fs, "r", encoding="utf-8", newline="") as f:
                text = f.read()
        except (OSError, UnicodeDecodeError):
            return False
        if ext in (".html", ".htm"):
            text = _stamp_html(text)
            ctype = "text/html; charset=utf-8"
        else:
            text = _stamp_js(text, os.path.dirname(fs))
            ctype = "application/javascript; charset=utf-8"
        body = text.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self._cc_done = True
        self.end_headers()
        self.wfile.write(body)
        return True

    def _headers(self, extra: dict | None = None):
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()

    def _json(self, obj, status: int = 200):
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def _body(self) -> bytes:
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        return self.rfile.read(n) if n > 0 else b""

    def _json_body(self) -> dict:
        try:
            return json.loads(self._body().decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return {}

    # ---------------- GET ----------------
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        path = u.path
        if path == "/api/status":
            songs = list_songs()
            sugg = suggested_songs_dir()
            self._json({
                "ok": True,
                "songsRoot": SONGS_ROOT.replace("\\", "/"),
                "exists": os.path.isdir(SONGS_ROOT),
                "configured": is_configured(),
                "songs": len(songs),
                "gameRoot": detected_game_root().replace("\\", "/"),
                "suggested": sugg.replace("\\", "/"),
                "suggestedCount": count_songs_in(sugg),
                "wrongFolder": len(songs) == 0 and wrong_folder(SONGS_ROOT),
            })
            return
        if path == "/api/songs":
            self._json({
                "songs": list_songs(),
                "songsRoot": SONGS_ROOT.replace("\\", "/"),
                "configured": is_configured(),
            })
            return
        if path == "/api/motions":
            self._json({"motions": list_motions()})
            return
        if path == "/api/preview/motion":
            folder = (q.get("folder") or [""])[0]
            name = (q.get("name") or [""])[0]
            d = song_dir(folder)
            base = os.path.basename(name)
            fp = os.path.join(d, base) if d else ""
            if not fp or not os.path.isfile(fp):
                self._json({"error": "not found"}, 404)
                return
            try:
                # VMD -> mmd-shadow/1 can be ~3.6 MB / 27k keys; cache by
                # (path, mtime, size) so scrubbing the timeline doesn't reparse.
                global _MOTION_CACHE
                st = os.stat(fp)
                ck = (fp, st.st_mtime, st.st_size)
                if not _MOTION_CACHE or _MOTION_CACHE[0] != ck:
                    _MOTION_CACHE = (ck, preview_motion_json(fp))
                self._json(_MOTION_CACHE[1])
            except Exception as e:
                self._json({"error": str(e)}, 500)
            return
        if path == "/api/preview/dance":
            # Longest tail, no thread pinning: the browser asks for a shipped
            # dance ("Timelines/M_...") and gets a tetote-motion/1 document.
            name = os.path.basename((q.get("name") or [""])[0].replace("\\", "/"))
            bundle = _dance_bundle(name)
            if not bundle:
                self._json({"error": "游戏里找不到这个官方动作（timelines 不可用）"}, 404)
                return
            try:
                self._json(dance_motion_json(bundle))
            except Exception as e:
                self._json({"error": str(e)}, 500)
            return
        if path == "/api/song/file":
            folder = (q.get("folder") or [""])[0]
            name = (q.get("name") or [""])[0]
            d = song_dir(folder)
            # Allow files at the root (music.mp3, jacket.png, ...) plus the
            # charts/ subfolder used by difficulty JSON files. Reject any other
            # subpath and any traversal attempt.
            norm = (name or "").replace("\\", "/")
            parts = [p for p in norm.split("/") if p not in ("", ".")]
            bad = (not d or not parts or len(parts) > 2 or
                   any(p == ".." for p in parts) or
                   (len(parts) == 2 and parts[0] != "charts"))
            if bad:
                self._json({"error": "invalid path"}, 400)
                return
            fp = os.path.join(d, *parts)
            if not os.path.isfile(fp):
                self._json({"error": "not found"}, 404)
                return
            self._send_file(fp)
            return
        fp = self._static_media()
        if fp:
            self._send_file(fp)
            return
        # 页面与自己的脚本在这里就地加 ?v=mtime 再发出去，浏览器换不了旧货。
        fs = self._local_file(path)
        if fs and self._send_stamped(fs):
            return
        return super().do_GET()

    # Extensions whose files must answer Range requests. Chrome's media stack
    # refuses to seek (seekable=0-0) and can report a bogus duration until the
    # WHOLE file has arrived, which made the timeline length look like it did
    # not match the source mp3 after switching songs.
    MEDIA_EXT = {".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac",
                 ".mp4", ".webm", ".mov", ".m4v"}

    def _static_media(self):
        """Map the URL to a media file under HERE, or None."""
        u = urllib.parse.urlparse(self.path)
        rel = urllib.parse.unquote(u.path).lstrip("/")
        parts = [p for p in rel.split("/") if p not in ("", ".")]
        if not parts or any(p == ".." for p in parts):
            return None
        fp = os.path.join(HERE, *parts)
        if os.path.isfile(fp) and os.path.splitext(fp)[1].lower() in self.MEDIA_EXT:
            return fp
        return None

    def do_HEAD(self):
        # <audio> probes the URL with HEAD before streaming; without this the
        # media element sees 501 and gives up (silent playback).
        if urllib.parse.urlparse(self.path).path == "/api/song/file":
            self.do_GET()
            return
        fp = self._static_media()
        if fp:
            # Report the real length + Accept-Ranges, otherwise Chrome treats a
            # 0-length answer as an empty stream and never becomes seekable.
            self._send_file(fp)
            return
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _send_file(self, fp):
        """Serve one song file with Range support.

        Chrome's media stack needs 206 responses to seek and to start playing
        without downloading the whole track. Serving a single 200 blob made
        seeking jump back to 0 and large WAVs look "silent" for a long time.
        """
        size = os.path.getsize(fp)
        ctype = self._sniff_type(fp) or mimetypes.guess_type(fp)[0] or "application/octet-stream"
        start, end, status = 0, size - 1, 200
        rng = self.headers.get("Range") or ""
        if rng.startswith("bytes="):
            m = re.match(r"bytes=(\d*)-(\d*)$", rng.split(",")[0].strip())
            if m:
                a, b = m.group(1), m.group(2)
                if a:
                    start = int(a)
                    end = int(b) if b else size - 1
                elif b:  # suffix range: last N bytes
                    start = max(0, size - int(b))
                    end = size - 1
                if start >= size or start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", "bytes */%d" % size)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                status = 206
        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == 206:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            with open(fp, "rb") as f:
                f.seek(start)
                left = length
                while left > 0:
                    chunk = f.read(min(262144, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass  # the player aborted the stream after seeking elsewhere

    # Files are named by the editor (music.mp3 / preview.mp3), but the bytes
    # may have been a WAV uploaded under an .mp3 name. Chrome trusts the
    # Content-Type for media, so a RIFF payload labelled audio/mpeg fails to
    # play while fetch()+decodeAudioData (the waveform) still works.
    AUDIO_EXT = (".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac")

    def _sniff_type(self, fp):
        if not fp.lower().endswith(self.AUDIO_EXT):
            return None
        try:
            with open(fp, "rb") as f:
                head = f.read(12)
        except OSError:
            return None
        if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
            return "audio/wav"
        if head[:4] == b"ID3" or (len(head) > 1 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0):
            return "audio/mpeg"
        if head[:4] == b"OggS":
            return "audio/ogg"
        if head[4:8] == b"ftyp":
            return "audio/mp4"
        if head[:4] == b"fLaC":
            return "audio/flac"
        return None

    # ---------------- POST ----------------
    def do_POST(self):
        global SONGS_ROOT, _MOTION_CACHE
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        path = u.path

        if path == "/api/songs-root":
            body = self._json_body()
            p = (body.get("path") or "").strip()
            if not p:
                self._json({"error": "path 为空"}, 400)
                return
            try:
                p = os.path.abspath(os.path.expanduser(p))
                os.makedirs(p, exist_ok=True)
            except OSError as e:
                self._json({"error": "无法使用这个文件夹：%s" % e}, 400)
                return
            SONGS_ROOT = p
            save_songs_root(p)
            self._json(pick_payload(p))
            return

        if path == "/api/pick-folder":
            # Open the picker on the real game library, not on the pack's own
            # empty songs/ folder (that was how the wrong folder got chosen).
            start = suggested_songs_dir()
            if not (start and os.path.isdir(start)):
                start = (SONGS_ROOT if os.path.isdir(SONGS_ROOT)
                         else (detected_game_root() or os.path.expanduser("~")))
            picked = pick_folder(start)
            if not picked:
                self._json({"ok": False, "cancelled": True,
                            "configured": is_configured(),
                            "songsRoot": SONGS_ROOT.replace("\\", "/")})
                return
            picked = os.path.abspath(picked)
            SONGS_ROOT = picked
            save_songs_root(picked)
            self._json(pick_payload(picked))
            return

        if path == "/api/song/model":
            folder = safe_folder(q.get("folder", [""])[0])
            d = song_dir(folder)
            if not d or not os.path.isdir(d):
                self._json({"error": "歌曲文件夹不存在"}, 404)
                return
            name = os.path.basename(q.get("name", ["model.vrm"])[0])
            ext = os.path.splitext(name)[1].lower()
            if ext not in MODEL_EXTS:
                self._json({"error": "只支持 .vrm / .glb / .gltf"}, 400)
                return
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > 256 * 1024 * 1024:
                self._json({"error": "文件为空或超过 256MB"}, 400)
                return
            data = self.rfile.read(length)
            target = os.path.join(d, "vrm_preview" + ext)
            with open(target, "wb") as fo:
                fo.write(data)
            info = read_info(folder) or {}
            info["vrmModel"] = "vrm_preview" + ext
            write_json(os.path.join(d, "info.json"), info)
            self._json({"ok": True, "file": "vrm_preview" + ext, "size": len(data)})
            return

        if path == "/api/song/preview-motion":
            folder = safe_folder(q.get("folder", [""])[0])
            d = song_dir(folder)
            if not d or not os.path.isdir(d):
                self._json({"error": "歌曲文件夹不存在"}, 404)
                return
            name = os.path.basename(q.get("name", ["motion.vmd"])[0])
            ext = os.path.splitext(name)[1].lower()
            if ext not in MOTION_EXTS:
                self._json({"error": "只支持 .json / .vmd / .bvh / .glb / .gltf / .anim"}, 400)
                return
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > 128 * 1024 * 1024:
                self._json({"error": "文件为空或超过 128MB"}, 400)
                return
            data = self.rfile.read(length)
            target = os.path.join(d, "preview_motion" + ext)
            with open(target, "wb") as fo:
                fo.write(data)
            # The preview cache keys on (path, mtime, size); an in-place
            # overwrite with the same size inside one mtime tick would keep
            # serving the previous dance, so drop it unconditionally.
            _MOTION_CACHE = None
            info = read_info(folder) or {}
            fname = "preview_motion" + ext
            info["vrmMotion"] = fname
            # 导入的动作同时是这首歌的游戏动作：两个入口（工具栏导入 / 歌曲信息
            # 里选动作文件）必须指向同一个文件，否则歌曲信息会显示旧动作名。
            info["motionFile"] = fname
            write_json(os.path.join(d, "info.json"), info)
            self._json({"ok": True, "file": fname, "size": len(data)})
            return

        if path == "/api/song/motion":
            # Raw body upload of a dance file; the browser cannot hand us a
            # path, so the file lands next to info.json as motion.<ext> and the
            # mod picks it up on the next launch.
            folder = safe_folder(q.get("folder", [""])[0])
            d = song_dir(folder)
            if not d or not os.path.isdir(d):
                self._json({"error": "歌曲文件夹不存在"}, 404)
                return
            name = os.path.basename(q.get("name", ["motion.bin"])[0])
            ext = os.path.splitext(name)[1].lower()
            if ext not in MOTION_EXTS:
                self._json({"error": "只支持 .json / .vmd / .bvh / .glb / .gltf / .anim"}, 400)
                return
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > 128 * 1024 * 1024:
                self._json({"error": "文件为空或超过 128MB"}, 400)
                return
            data = self.rfile.read(length)
            target = os.path.join(d, "motion" + ext)
            with open(target, "wb") as fo:
                fo.write(data)
            _MOTION_CACHE = None
            info = read_info(folder) or {}
            info["motionFile"] = "motion" + ext
            # The VRM preview plays info.vrmMotion; point it at the same file
            # so the preview, the song-info label and the game agree.
            info["vrmMotion"] = "motion" + ext
            write_json(os.path.join(d, "info.json"), info)
            self._json({"ok": True, "file": "motion" + ext, "size": len(data)})
            return

        if path == "/api/song/new":
            b = self._json_body()
            folder = safe_folder(b.get("folder") or b.get("title") or "")
            if not folder:
                self._json({"error": "无效的歌曲文件夹名"}, 400)
                return
            d = song_dir(folder)
            if os.path.exists(d):
                self._json({"error": "同名歌曲文件夹已存在：" + folder}, 409)
                return
            sid = str(b.get("id") or "").strip() or next_song_id()
            diffs = b.get("difficulties") or DEFAULT_DIFFICULTIES
            info = {
                "id": sid,
                "title": b.get("title") or folder,
                "artist": b.get("artist") or "",
                "reading": b.get("reading") or "",
                "bpm": float(b.get("bpm") or 120),
                "template": b.get("template") or "M115",
                "motion": b.get("motion") or "",
                # The fixed VMD path (rotation-only native rig, no template
                # dance competing) is selected by "sbls": true. Without it a
                # new song silently falls back to the old VmdDancer, whose
                # hands get pulled to the VRM hand position (stretched arms).
                "sbls": True,
                "difficulties": diffs,
                "levels": {str(x.get("key")): x.get("level") for x in diffs},
                "folder": folder,
            }
            os.makedirs(os.path.join(d, "charts"), exist_ok=True)
            write_json(os.path.join(d, "info.json"), info)
            self._json({"ok": True, "folder": folder, "id": sid, "info": info})
            return

        if path == "/api/song/difficulty":
            # Add a difficulty slot to an existing custom song and write its
            # (blank) chart. The editor then reloads that chart from disk.
            b = self._json_body()
            folder = b.get("folder")
            d = song_dir(folder)
            if not d or not os.path.isdir(d):
                self._json({"error": "歌曲文件夹不存在"}, 404)
                return
            key = str(b.get("key") or "")
            if key not in {str(i) for i in range(5)}:
                self._json({"error": "无效难度"}, 400)
                return
            info = read_info(folder) or {}
            diffs = info.get("difficulties") or []
            name = b.get("name") or (DEFAULT_DIFFICULTIES[int(key)]["name"])
            level = b.get("level") or 1
            entry = next((x for x in diffs if str(x.get("key")) == key), None)
            if entry is None:
                diffs.append({"key": key, "name": name, "level": level})
            else:
                entry["name"] = name
                entry["level"] = level
            diffs.sort(key=lambda x: int(x.get("key") or 0))
            info["difficulties"] = diffs
            info.setdefault("levels", {})[key] = level
            write_json(os.path.join(d, "info.json"), info)
            chart_name = b.get("chart") or "%s_%s.json" % (info.get("id") or folder, key)
            if not re.match(r'^[^\\/]+\.json$', chart_name):
                self._json({"error": "无效谱面文件名"}, 400)
                return
            write_json(os.path.join(d, "charts", chart_name), b.get("doc") or {})
            self._json({"ok": True, "folder": folder, "chart": chart_name, "info": info})
            return

        if path == "/api/song/difficulty/delete":
            # Remove an existing difficulty from a custom song: drop it from
            # info.json (difficulties + levels) and delete its chart JSON.
            # Refuse to remove the last remaining difficulty.
            b = self._json_body()
            folder = b.get("folder")
            d = song_dir(folder)
            if not d or not os.path.isdir(d):
                self._json({"error": "歌曲文件夹不存在"}, 404)
                return
            key = str(b.get("key") or "")
            if key not in {str(i) for i in range(5)}:
                self._json({"error": "无效难度"}, 400)
                return
            info = read_info(folder) or {}
            diffs = [x for x in (info.get("difficulties") or [])
                     if str(x.get("key")) != key]
            if len(diffs) >= 1 and len(diffs) == len(info.get("difficulties") or []):
                self._json({"error": "该难度不存在"}, 404)
                return
            if not diffs:
                self._json({"error": "至少要保留一个难度"}, 400)
                return
            info["difficulties"] = diffs
            levels = info.get("levels") or {}
            levels.pop(key, None)
            info["levels"] = levels
            write_json(os.path.join(d, "info.json"), info)
            sid = str(info.get("id") or folder)
            chart_name = "%s_%s.json" % (sid, key)
            # 谱面文件名不一定就是 <id>_<key>.json：导入的谱面、从官方曲派生
            # 的谱面都可能叫别的名字（如 M001_2.json）。前端找谱面用
            # /_(\d)\.json$/ 匹配，所以删除也要按这个规则把所有 _<key>.json
            # 一次删干净，否则重新新建时旧文件还在，谱面信息就「复活」了。
            # 同时把备份 / 临时副本一起清掉。
            deleted = []
            cdir = os.path.join(d, "charts")
            if os.path.isdir(cdir):
                pat = re.compile(r"_\d+\.json$", re.I)
                for fn in os.listdir(cdir):
                    if not pat.search(fn):
                        continue
                    mk = re.search(r"_(\d)\.json$", fn, re.I)
                    if not mk or mk.group(1) != key:
                        continue
                    try:
                        os.remove(os.path.join(cdir, fn))
                        deleted.append(fn)
                    except OSError:
                        pass
            self._json({"ok": True, "folder": folder, "key": key,
                        "chart": chart_name, "deleted": deleted, "info": info})
            return

        if path == "/api/song/derive":
            # Make an editable custom song from an official one so a missing
            # difficulty can be created without touching the game's assets.
            b = self._json_body()
            src_sid = safe_folder(b.get("song") or b.get("id") or "")
            src_rel = urllib.parse.unquote(str(b.get("sourceFolder") or ""))
            if not src_sid or not src_rel or "/" in src_rel or "\\" in src_rel or ".." in src_rel:
                self._json({"error": "无效的来源歌曲"}, 400)
                return
            src = os.path.abspath(os.path.join(PROJECT, "unpacked_songs", src_rel))
            root = os.path.abspath(os.path.join(PROJECT, "unpacked_songs"))
            if not src.startswith(root + os.sep) or not os.path.isdir(src):
                self._json({"error": "来源目录不存在：" + src_rel}, 404)
                return
            # The derived copy gets a fresh C### id: reusing M### would clash
            # with the official song already registered by the game.
            sid = next_song_id()
            base = safe_folder(b.get("folder") or (src_sid + " 自定义")) or src_sid
            folder, d = base, None
            for n in range(1, 100):
                cand = song_dir(base if n == 1 else "%s_%d" % (base, n))
                if cand and not os.path.exists(cand):
                    folder, d = (base if n == 1 else "%s_%d" % (base, n)), cand
                    break
            if not d:
                self._json({"error": "无法分配歌曲文件夹"}, 409)
                return
            key = str(b.get("key") or "0")
            if key not in {str(i) for i in range(5)}:
                self._json({"error": "无效难度"}, 400)
                return
            name = b.get("name") or DEFAULT_DIFFICULTIES[int(key)]["name"]
            level = b.get("level") or 1
            diffs = [{"key": key, "name": name, "level": level}]
            info = {
                "id": sid,
                "title": b.get("title") or src_sid,
                "artist": b.get("artist") or "",
                "reading": "",
                "bpm": float(b.get("bpm") or 120),
                "template": b.get("template") or "M115",
                "motion": b.get("motion") or "",
                "difficulties": diffs,
                "levels": {key: level},
                "folder": folder,
                "derivedFrom": src_rel,
            }
            os.makedirs(os.path.join(d, "charts"), exist_ok=True)
            write_json(os.path.join(d, "info.json"), info)
            for src_name, dst_name in (("music.mp3", "music.mp3"),
                                       ("jacket.png", "jacket.png")):
                sp = os.path.join(src, src_name)
                if os.path.isfile(sp):
                    with open(sp, "rb") as fi, open(os.path.join(d, dst_name), "wb") as fo:
                        fo.write(fi.read())
            # preview.mp3 / jacket_d.png / copyright.png mirror the primary files.
            for primary, mirror in (("music.mp3", "preview.mp3"),
                                    ("jacket.png", "jacket_d.png"),
                                    ("jacket.png", "copyright.png")):
                sp = os.path.join(d, primary)
                if os.path.isfile(sp):
                    with open(sp, "rb") as fi, open(os.path.join(d, mirror), "wb") as fo:
                        fo.write(fi.read())
            prepare_assets(d)
            chart_name = "%s_%s.json" % (sid, key)
            write_json(os.path.join(d, "charts", chart_name), b.get("doc") or {})
            self._json({"ok": True, "folder": folder, "chart": chart_name, "info": info})
            return

        if path == "/api/song/upload":
            folder = (q.get("folder") or [""])[0]
            name = (q.get("name") or [""])[0]
            d = song_dir(folder)
            if not d or not os.path.isdir(d):
                self._json({"error": "歌曲文件夹不存在"}, 404)
                return
            allowed = ("music.mp3", "preview.mp3", "music.wav", "preview.wav",
                       "jacket.png", "jacket_d.png", "copyright.png", "preview.mp4")
            ok = name in allowed or bool(re.match(r'^(?:charts/)?[^\\/]+\.json$', name or ""))
            if not ok:
                self._json({"error": "不允许的文件名：" + str(name)}, 400)
                return
            data = self._body()
            fp = os.path.join(d, name)
            os.makedirs(os.path.dirname(fp), exist_ok=True)
            with open(fp, "wb") as f:
                f.write(data)
            if name == "jacket.png":
                # A new main cover invalidates the derived variants; they will
                # be regenerated from it at the game's native sizes.
                for extra in ("jacket_d.png", "copyright.png"):
                    ep = os.path.join(d, extra)
                    if os.path.isfile(ep):
                        os.remove(ep)
            if name in ("music.mp3", "preview.mp3", "jacket.png",
                        "jacket_d.png", "copyright.png"):
                prepare_assets(d)
            self._json({"ok": True, "folder": folder, "name": name, "bytes": len(data)})
            return

        if path == "/api/song/save":
            b = self._json_body()
            folder = b.get("folder")
            d = song_dir(folder)
            if not d or not os.path.isdir(d):
                self._json({"error": "歌曲文件夹不存在"}, 404)
                return
            info = b.get("info")
            if isinstance(info, dict):
                old = read_info(folder) or {}
                old.update(info)
                write_json(os.path.join(d, "info.json"), old)
            charts = b.get("charts") or {}
            for name, doc in charts.items():
                if not isinstance(name, str) or not re.match(r'^[^\\/]+\.json$', name):
                    continue
                write_json(os.path.join(d, "charts", name), doc)
            # Saving always refreshes the derived audio/image files so every
            # artwork slot exists at the size the game expects.
            prepare_assets(d)
            self._json({"ok": True, "folder": folder, "savedCharts": list(charts)})
            return

        return super().do_POST()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8777
    # Do not create anything up-front: an unconfigured editor must show as
    # "no folder chosen", not as a freshly made empty songs folder.
    if is_configured():
        os.makedirs(SONGS_ROOT, exist_ok=True)
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print("Tetote editor  -> http://127.0.0.1:%d/index.html" % port)
    if is_configured():
        print("Custom songs   -> %s" % SONGS_ROOT)
    else:
        print("Custom songs   -> (not chosen yet; use the 歌曲文件夹 button)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()