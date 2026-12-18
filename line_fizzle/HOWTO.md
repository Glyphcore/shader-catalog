> Reference copy. These files are copies of the shader catalog's `fx/line_fizzle` (the effect, its exporter and this note). The renderer they run on (`python -m viewer`, the `math`/`noise` shader includes, `viewer.host`) is the catalog's own; run the commands from the catalog folder. `fx.wgsl` is the whole effect, `render_webp.py` is the whole export; the preview of the result is `line_fizzle.webp` and `sheet.png`.

# Making a transparent animated WebP from a shader effect

Example: `fx/line_fizzle` (two white "hockey stick" frame lines that dematerialise in place). The same recipe works for any effect that is drawn
on an empty background.

## What the effect does

- The two lines are the shapes of a reference graphic (466 x 586 px): a horizontal run plus a 45 degree arm each. All geometry is in that
  graphic's pixels, so "4 px of padding" means 4 px of the graphic at any output size (`--scale 2` makes it 8 output px).
- The dissolve is homogeneous: every point of both lines goes at the same moment. Across the stroke the middle goes first and the upper and
  lower edges last (`core`: 0 = pure grain everywhere, 1 = a clean thinning from the centre line out). No front travels along the lines.
- Edge pixels burn hot (`ember_a`), cool (`ember_b`) and go out. Sparks are thrown only into the padding (`pad`, default 4 px); nothing is
  ever drawn further out than that, so a sprite cut at line box + pad never clips it.
- Bloom: a soft glow (`bloom`, colour `bloom_col`) round the lines that swells while they break up and is gone with them. It lives inside the
  padding like the sparks, so its reach is `pad`: for a wider glow raise `pad` (and cut the sprites with the same `--pad`).
- Colour: unsaturated. Bloom, sparks and embers are neutral grey-white (`bloom_col` #d2d8dd, `ember_a` #fffdf8, `ember_b` #c8d0d6); the visible pixels differ by at most 24/255 between channels.
- Timing: 500 ms. Whole at `t0` (0), gone `dur` (0.5 s) later. `cycle` repeats it.
- Sliced version (`slice_w` > 0): both lines are cut into lateral slices along their length, each with its own start time and length inside the 500 ms. `slice_w` is the slice width in px (4.7 here, so about 3x as many slices as the 14 px first version), `slice_spread` (0.55) is how much of `dur` the starts are spread over, `slice_order` 0 = random order, 1 = left to right. Seams are ragged, and the top and bottom lines run on separate schedules. Each slice is a complete little fizzle of its own (burn, sparks, bloom follow its own time). Result: [line_fizzle_sliced.webp](https://glyphcore.github.io/shader-catalog/line_fizzle/line_fizzle_sliced.webp).

## Why the effect needs two views to make transparency

The viewer renders opaque pictures. Transparency is made from two renders of every frame:

1. view `color`: the straight (not premultiplied) colour of each pixel;
2. view `matte`: the alpha, as grey.

`render_webp.py` stacks them into RGBA (colour + alpha), so the result lies over any picture. Nothing is baked to a backdrop.
(The effect's default view and `preview` draw it over a sky-grey backdrop, for looking at only.)

## Make the frames and the WebP

From the catalog folder, with the viewer's Python (wgpu, numpy, Pillow):

```
python fx/line_fizzle/render_webp.py OUTDIR
python fx/line_fizzle/render_webp.py OUTDIR --scale 2                  # 932 x 1172
python fx/line_fizzle/render_webp.py OUTDIR --set dur=0.9 --set sparks=1 --set core=0.8        # (the clip is t0 + dur long unless --seconds)
python fx/line_fizzle/render_webp.py OUTDIR --name line_fizzle_sliced --set slice_w=4.7          # the sliced version: every file is named line_fizzle_sliced*
```

Writes into OUTDIR:

| file | what |
|---|---|
| `frames/line_fizzle_0000.png ...` | RGBA frames, full canvas, 60 fps (30 frames for 500 ms) |
| `line_fizzle.webp` | the animation, full canvas, lossless, with alpha, loops forever |
| `line_fizzle_top.webp`, `line_fizzle_bottom.webp` | one sprite per line, cut at the line's box + 4 px |
| `line_fizzle.json` | fps, frame count, canvas size, every parameter used, and each sprite's x, y, w, h on the canvas |
| `line_fizzle_preview_over_backdrop.mp4` | only with `--backdrop picture.png`: the effect over a picture, first and last frame held 0.4 s, for checking (a video, no alpha) |

## Without the script: frames to WebP with ffmpeg

```
ffmpeg -framerate 60 -i frames/line_fizzle_%04d.png -c:v libwebp_anim -lossless 1 -loop 0 line_fizzle.webp
```

`-lossless 1` keeps 1-pixel features clean. Lossy WebP is no smaller for this clip (about 355 KB at quality 85, 463 KB at 95, against 354 KB lossless: the grain is hard to compress) and it smears thin lines, so use lossless. Pillow does the same:
`frames[0].save("a.webp", save_all=True, append_images=frames[1:], duration=durations, loop=0, lossless=True)` where `durations` are whole ms that add up to 500 (a plain 1000/60 rounds to 17 ms per frame, 510 ms in all; the exporter spreads the rounding).
Identical neighbouring frames (the held start, the empty end) are merged into one frame with a longer duration; playback timing is unchanged.

## WebP, WebM or frames?

| format | alpha | one file | plays in | note |
|---|---|---|---|---|
| animated WebP (lossless) | yes | yes | `<img src>` in every current browser, no player code | a few hundred KB for this 0.5 s full-canvas clip |
| WebM VP9 | yes (`-pix_fmt yuva420p`) | yes | `<video>` only; Safari handles alpha WebM poorly | about 300 KB here, and lossy |
| APNG | yes | yes | `<img src>` | larger (about 460 KB) |
| PNG frames | yes | no | anything, frame by frame | about 790 KB here; best for a game engine or a compositor that wants frames |

For a web overlay use the animated WebP. To step frames from a script or an engine use the PNG sequence and `line_fizzle.json`.
A WebP needs no player: `<img src="line_fizzle.webp">` positioned over the picture at the same size (it is the same 466 x 586 canvas).
To pin it to an exact frame of the animation, use the PNG sequence.

## Checking it

```
python -c "from PIL import Image; im=Image.open('line_fizzle.webp'); print(im.mode, im.size, im.n_frames, im.info.get('loop'))"
```

Expect `RGBA (466, 586) ...`, loop 0 (forever). The alpha of the last frame should be all 0 (the lines are gone); the first, the two lines only.

## Using it in a show

A show lays the sprites (or the canvas WebP) over a plate at the sprite's x, y from `line_fizzle.json`. In the shader system the same effect can be
a layer directly: it is one pass drawing colour and alpha; the matte view is the alpha a compositor needs (`mv/compose.py` overlays take the `matte` view the same way).
