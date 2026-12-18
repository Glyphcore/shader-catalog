"""Render fx/line_fizzle to transparent frames and animated WebP.

The viewer draws opaque pictures, so transparency is made from two views of the same frame: `color` (straight colour) and `matte` (alpha).
They are joined into RGBA here. Nothing in the shader is baked to a backdrop, so the result lays over any picture.

  python render_webp.py OUTDIR                              466x586, 60 fps, the effect's own t0 + dur (0.5 s): PNG frames, line_fizzle.webp, top/bottom sprites
  python render_webp.py OUTDIR --name line_fizzle_sliced --set slice_w=14     the sliced version: every file is named line_fizzle_sliced*
  python render_webp.py OUTDIR --scale 2                    932x1172 (the design is 466x586 px; the padding stays 4 design px = 8 px)
  python render_webp.py OUTDIR --set dur=1.2 --set sparks=0.8
  python render_webp.py OUTDIR --backdrop some.png          also an mp4 of the effect laid over that picture (checking only)

Run with the viewer's Python (it needs wgpu, numpy, Pillow) and give absolute paths.
"""
import argparse
import json
import os
import subprocess
import sys

import numpy as np
from PIL import Image

CATALOG = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
sys.path.insert(0, CATALOG)
from viewer import host                                      # noqa: E402

DESIGN = (466, 586)
# the lines' own pixel boxes in the design frame (x0, y0, x1, y1, inclusive-exclusive); a sprite is the box plus `pad` on every side
LINES = {"top": (77, 70, 407, 83), "bottom": (63, 479, 394, 517)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--fps", type=int, default=60)
    ap.add_argument("--seconds", type=float, default=0.0, help="length of the clip (0 = the effect's t0 + dur)")
    ap.add_argument("--name", default="line_fizzle", help="base name of every file written")
    ap.add_argument("--scale", type=int, default=1)
    ap.add_argument("--set", action="append", default=[], metavar="k=v")
    ap.add_argument("--pad", type=float, default=4.0, help="sprite padding round each line (design px)")
    ap.add_argument("--loop", type=int, default=0, help="WebP loop count (0 = forever)")
    ap.add_argument("--backdrop", help="a picture (same aspect as 466x586) to lay the frames over for a checking mp4")
    ap.add_argument("--no-frames", action="store_true", help="skip the PNG sequence")
    a = ap.parse_args()
    size = (DESIGN[0] * a.scale, DESIGN[1] * a.scale)
    os.makedirs(a.out, exist_ok=True)
    fdir = os.path.join(a.out, "frames")
    os.makedirs(fdir, exist_ok=True)

    off = host.Offscreen("line_fizzle", size, host.open_device()[1])
    base = off.fx.defaults()
    for kv in a.set:
        k, v = kv.split("=", 1)
        base[k] = float(v)
    index = {v[0]: i + 1 for i, v in enumerate(off.fx.views)}
    mask = off.fx.layer_mask()
    n = int(round((a.seconds or base["t0"] + base["dur"]) * a.fps))
    frames = []
    for i in range(n):
        t = i / a.fps
        st = dict(bpm=120, time=t, frame=i, dt=1.0 / a.fps, layers=mask)
        col = np.frombuffer(bytes(off.frame(dict(st, view=index["color"]), base)), np.uint8).reshape(size[1], size[0], 4)
        mat = np.frombuffer(bytes(off.frame(dict(st, view=index["matte"]), base)), np.uint8).reshape(size[1], size[0], 4)
        rgba = np.dstack([col[..., :3], mat[..., 0]])
        im = Image.fromarray(rgba, "RGBA")
        frames.append(im)
        if not a.no_frames:
            im.save(os.path.join(fdir, "%s_%04d.png" % (a.name, i)))
    dur_ms = [int(round((i + 1) * 1000.0 / a.fps)) - int(round(i * 1000.0 / a.fps)) for i in range(n)]      # whole ms that add up to the clip length

    def webp(path, ims):
        ims[0].save(path, format="WEBP", save_all=True, append_images=ims[1:], duration=dur_ms[:len(ims)], loop=a.loop,
                    lossless=True, exact=True, method=6)

    webp(os.path.join(a.out, a.name + ".webp"), frames)
    sprites = {}
    for name, (x0, y0, x1, y1) in LINES.items():                       # one sprite sheet per line, cut with the padding
        p = int(np.ceil(a.pad * a.scale))
        box = (max(0, x0 * a.scale - p), max(0, y0 * a.scale - p), min(size[0], x1 * a.scale + p), min(size[1], y1 * a.scale + p))
        webp(os.path.join(a.out, "%s_%s.webp" % (a.name, name)), [f.crop(box) for f in frames])
        sprites[name] = dict(file="%s_%s.webp" % (a.name, name), x=box[0], y=box[1], w=box[2] - box[0], h=box[3] - box[1])
    with open(os.path.join(a.out, a.name + ".json"), "w", encoding="utf-8") as f:
        json.dump(dict(effect="line_fizzle", name=a.name, fps=a.fps, frames=n, duration_ms=int(sum(dur_ms)), size=list(size), design=list(DESIGN), scale=a.scale, pad_design_px=a.pad,
                       params={k: base[k] for k in sorted(base)}, canvas=a.name + ".webp", sprites=sprites,
                       note="Place a sprite at (x, y) on the frame it was cut from. The full-canvas file already has both lines in place."),
                  f, indent=1)
    if a.backdrop:
        bg = Image.open(a.backdrop).convert("RGB").resize(size, Image.LANCZOS)
        ff = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "%dx%d" % size, "-r", str(a.fps),
                               "-i", "-", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
                               os.path.join(a.out, a.name + "_preview_over_backdrop.mp4")], stdin=subprocess.PIPE)
        hold = [frames[0]] * int(0.4 * a.fps) + frames + [frames[-1]] * int(0.4 * a.fps)        # (held at both ends so a 0.5 s clip can be seen)
        for f in hold:
            c = bg.copy()
            c.paste(f, (0, 0), f)
            ff.stdin.write(c.tobytes())
        ff.stdin.close()
        ff.wait()
    print("%d frames %dx%d -> %s" % (n, size[0], size[1], a.out))


if __name__ == "__main__":
    main()
