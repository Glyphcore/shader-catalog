//! title Line fizzle: the hockey-stick lines dematerialise in place
//! tags overlay, dissolve, sparks, alpha, frame-lines
//! include math noise
//! param t0 0 10 0.0 time "when the fizzle starts (s); before it the lines stand whole"
//! param dur 0.1 6 0.5 time "how long the whole animation takes, whole to gone (s)"
//! param core 0 1 0.6 look "how much the dissolve goes from the middle of the stroke out to its upper and lower edges (0 = pure grain everywhere at once, 1 = a clean thinning from the centre line out)"
//! param slice_w 0 120 0 time "lateral slices: their width along the line (px). 0 = the whole line goes at once; above 0 each slice has its own start time and length"
//! param slice_spread 0 0.9 0.55 time "slices: how much of dur their start times are spread over (the rest of it is one slice's own fizzle)"
//! param slice_order 0 1 0 time "slices: 0 = random order, 1 = left to right"
//! param cycle 0 30 0 time "repeat every N seconds, lines back whole at the start (0 = once, then they stay gone)"
//! param thick 1 12 4.6 look "stroke thickness (px)"
//! param pad 0 16 4 look "padding round the lines that sparks may use (px); nothing is ever drawn further out"
//! param grain 0.5 4 1.0 look "size of one dissolving grain (px)"
//! param clump 1 16 5 look "size of the clumps the grains gather in (px)"
//! param rim 0.02 0.8 0.3 look "width of the burning edge (share of progress)"
//! param sparks 0 1 0.85 look "density of sparks in the padding"
//! param rise 0 80 16 look "how fast sparks drift up (px/s)"
//! param ahead 0 1 0.2 look "shimmer on the lines just before the fizzle starts (share of dur)"
//! param bloom 0 2 0.8 look "bloom: glow round the lines, swelling as they break up; it lives inside the padding, so its reach is pad (0 = none)"
//! param seed 0 999 7 look "seed of the grain and the sparks"
//! color body #ffffff look "the line's colour (display colour)"
//! color bloom_col #d2d8dd look "bloom colour"
//! color ember_a #fffdf8 look "hot edge"
//! color ember_b #c8d0d6 look "cooling embers and sparks"
//! pass final
//! view color final "straight (not premultiplied) colour, for export"
//! view matte final "alpha, for export"
//! view sdf final "signed distance to the lines (blue inside, red outside)"
//! view core final "the order across the stroke: 0 the centre line (goes first) .. 1 the edges (go last)"
//! view preview final "colour over a backdrop (display colour, no tone map)"
//! note (500 ms by default; slice_w > 0 gives the sliced version: lateral slices, each its own start and length.) Two lines taken from the reference graphic (466x586 px): each a horizontal run and a 45 degree arm (the hockey stick). Every point of both lines dematerialises at the same moment: no front travels along them. Across the stroke the middle goes first and the upper and lower edges last; the line breaks into grains, burns at the edge and goes out, throwing sparks into a padding of pad px. Export with fx/line_fizzle/render_webp.py (colour and alpha views, assembled into RGBA).

const DW = 466.0;                 // the design frame (the reference graphic's pixels); everything below is in these units
const DH = 586.0;

fn obox(p: vec2f, a: vec2f, b: vec2f, hw: f32, ext_a: f32, ext_b: f32) -> f32 {      // a stroke from a to b, flat ends, each end optionally lengthened
  let d = b - a; let L = length(d); let u = d / L; let v = vec2f(-u.y, u.x);
  let c = (a + b) * 0.5 + u * (ext_b - ext_a) * 0.5;
  let hl = L * 0.5 + (ext_a + ext_b) * 0.5;
  let q = p - c;
  let e = vec2f(abs(dot(q, u)) - hl, abs(dot(q, v)) - hw);
  return length(max(e, vec2f(0.0))) + min(max(e.x, e.y), 0.0);
}

// signed distance to the two sticks (negative inside)
fn lines_sd(p: vec2f, hw: f32) -> f32 {
  let j = hw * 0.42;                                           // the bend's outer corner: both strokes run a little past the joint
  // top: a short arm falling away to the lower left, then the long run to the right
  let t1 = obox(p, vec2f(79.0, 83.0), vec2f(89.6, 72.4), hw, 0.0, j);
  let t2 = obox(p, vec2f(89.6, 72.4), vec2f(404.1, 72.4), hw, j, 0.0);
  // bottom: the long run, then the longer arm rising to the right
  let b1 = obox(p, vec2f(64.2, 513.85), vec2f(357.2, 513.85), hw, 0.0, j);
  let b2 = obox(p, vec2f(357.2, 513.85), vec2f(392.4, 478.5), hw, j, 0.0);
  return min(min(t1, t2), min(b1, b2));
}

struct R { rgb: vec3f, a: f32, e: f32, c: f32 };

fn fizzle(D: vec2f, px: f32) -> R {
  var r: R;
  r.rgb = vec3f(0.0); r.a = 0.0;
  let hw = P.thick * 0.5;
  let sd = lines_sd(D, hw);
  r.e = sd;
  r.c = sat(1.0 + sd / hw);                                              // across the stroke: 0 on the centre line, 1 at the upper and lower edges
  if (sd > P.pad + px) { return r; }                                    // outside the padding: nothing, ever
  var T = F.time;
  if (P.cycle > 0.01) { T = T % P.cycle; }
  let tn = (T - P.t0) / P.dur;
  var qt = tn;                                                           // 0 whole .. 1 gone: the same moment for every point of both lines...
  if (P.slice_w > 0.5) {                                                 // ...or, in slices along the line, each slice on its own schedule
    let jag = (h21(floor(D / P.grain) + vec2f(9.0, 4.0)) - 0.5) * P.slice_w * 0.3;      // a ragged seam, so neighbours overlap a little
    let si = floor((D.x + jag - 56.0) / P.slice_w);
    let ln_ = select(0.0, 1.0, D.y > 293.0);                             // the top and bottom lines each have their own schedule
    let hs = h21(vec2f(si, ln_ * 31.0 + P.seed * 2.0 + 0.5));
    let xn = sat((si * P.slice_w) / 340.0);
    let st = mix(hs, xn, P.slice_order) * P.slice_spread;                // when this slice starts (share of dur)
    let ln = max(1.0 - P.slice_spread, 0.08) * (0.75 + 0.5 * h21(vec2f(si, 77.0 + ln_)));   // how long it takes
    qt = (tn - st) / ln;
  }
  let q = sat(qt);
  let sd0 = vec2f(P.seed * 7.13, P.seed * 3.71);
  // the dissolve threshold field: single grains over soft clumps
  let g = floor(D / P.grain);
  var n = 0.55 * h21(g + sd0) + 0.45 * vnoise(D / P.clump + sd0 * 0.1);
  n = sat((n - 0.5) * 1.7 + 0.5);
  n = mix(n, r.c, P.core);                                               // low scores go first: the middle of the stroke, then toward its edges
  let th = q * (1.0 + P.rim);
  let cov = sat(0.5 - sd / px);                                          // the line's own anti-aliased coverage
  var ba = 0.0; var bc = P.body.rgb;
  if (cov > 0.0) {
    if (n > th) {                                                        // still solid; the edge of what remains runs hot
      ba = cov;
      let heat = sat(1.0 - (n - th) / (P.rim * 0.6)) * step(0.001, q);
      bc = mix(P.body.rgb, P.ember_a.rgb, heat);
    } else {                                                             // a burning remnant, cooling and fading
      let life = sat((n - (th - P.rim)) / P.rim);
      ba = cov * life * life;
      bc = mix(P.ember_b.rgb, P.ember_a.rgb, life);
    }
    // a flicker just before the fizzle: single grains light and go out, still whole underneath
    if (q <= 0.0 && P.ahead > 0.0) {
      let pre = sat(1.0 + tn / max(P.ahead, 0.001));
      let f = h21(g + vec2f(floor(T * 24.0), 5.0) + sd0);
      if (f < 0.10 * pre) { bc = P.ember_b.rgb; }
    }
  }
  // sparks: grains in the padding, born as the line starts to go, rising and twinkling, gone with it
  var sa = 0.0; var sc = P.ember_b.rgb;
  if (sd > 0.0 && sd < P.pad) {
    let k = floor(T * P.rise / P.grain);
    let cell = vec2f(g.x, g.y + k);
    let h = h21(cell + vec2f(floor(T * 8.0) * 13.0, 0.0) + sd0);
    let dens = P.sparks * pow(1.0 - sd / P.pad, 1.3);
    let life = smoothstep(0.0, 0.12, q) * (1.0 - smoothstep(0.7, 1.0, q));
    if (h < dens * life) {
      let tw = 0.45 + 0.55 * h21(cell + vec2f(floor(T * 24.0), 9.0));
      sa = tw * (1.0 - sd / P.pad);
      sc = mix(P.ember_b.rgb, P.ember_a.rgb, h21(cell + vec2f(3.0, 3.0)) * 0.7);
    }
  }
  // bloom: a soft halo of the line's light, strongest while it is breaking up, falling to nothing at the edge of the padding
  var ha = 0.0;
  if (P.bloom > 0.0) {
    let reach = 1.0 - sat(max(sd, 0.0) / max(P.pad, 0.5));
    let heat = 0.4 * (1.0 - q) + 0.9 * sin(PI * q);                      // a little while whole, most through the fizzle, none when gone
    let fl = 0.85 + 0.15 * h21(vec2f(floor(T * 24.0), P.seed));
    ha = sat(P.bloom * heat * reach * reach * fl * 0.55);
  }
  let fa = ba + sa * (1.0 - ba);                                         // the line and its sparks, over the halo
  r.a = fa + ha * (1.0 - fa);
  if (r.a > 0.0001) { r.rgb = (bc * ba + sc * sa * (1.0 - ba) + P.bloom_col.rgb * ha * (1.0 - fa)) / r.a; }
  return r;
}

@fragment fn fs_final(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = DW / F.res.x;                                                 // one output pixel in design pixels
  let D = pos.xy * px;
  let r = fizzle(D, px);
  if (F.view == V_color) { return vec4f(r.rgb, 1.0); }
  if (F.view == V_matte) { return vec4f(vec3f(r.a), 1.0); }
  if (F.view == V_sdf) {
    let s = clamp(r.e / max(P.pad, 1.0), -1.0, 1.0);
    return vec4f(max(s, 0.0), 0.15 * (1.0 - abs(s)), max(-s, 0.0), 1.0);
  }
  if (F.view == V_core) { return vec4f(vec3f(r.c) * select(0.0, 1.0, r.e < 0.0), 1.0); }
  // a backdrop the white lines read against (the reference graphic is a pale sky over a car park)
  let by = D.y / DH;
  var bg = mix(vec3f(0.46, 0.48, 0.52), vec3f(0.27, 0.25, 0.24), smoothstep(0.1, 0.9, by));
  bg *= 0.94 + 0.06 * vnoise(D / 9.0);
  let col = mix(bg, r.rgb, r.a);
  if (F.view == V_preview) { return vec4f(col, 1.0); }
  return vec4f(col * 1.5, 1.0);
}
