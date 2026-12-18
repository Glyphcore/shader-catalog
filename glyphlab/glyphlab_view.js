// glyphlab_view.js: field painting (shared by every canvas of the lab) and the big glyph canvas with its boxes, handles and drags.
import * as G from "./glyphlab_core.js";

// ------------------------------------------------------------ field painting
const scratch = { cv: null, ctx: null, img: null, w: 0, h: 0 };
function scratchFor(iw, ih) {
  if (!scratch.cv) { scratch.cv = document.createElement("canvas"); scratch.ctx = scratch.cv.getContext("2d", { willReadFrequently: false }); }
  if (scratch.w !== iw || scratch.h !== ih) { scratch.cv.width = iw; scratch.cv.height = ih; scratch.img = scratch.ctx.createImageData(iw, ih); scratch.w = iw; scratch.h = ih; }
  return scratch;
}

const TILE = 8;
/** Paint a glyph's field into rect (x, y, w, h) of tctx (css px). map = {ox, oy, ppm}: screen = (ox + x*ppm, oy - y*ppm). q = pixels per css px.
 *  Edge = clamp(0.5 + d * ppm / pixel), so it is one pixel wide and crisp at any zoom. rgb = [r,g,b]; alpha 0..1.
 *  The field is 1-Lipschitz (max / min of exact box distances), so a tile whose centre is farther from the edge than its half diagonal
 *  is wholly inside or outside and is filled without a per-pixel evaluation: only the tiles on the outline are computed. */
export function paintGlyph(tctx, sampler, map, x, y, w, h, q, rgb, alpha = 1) {
  const iw = Math.max(1, Math.ceil(w * q)), ih = Math.max(1, Math.ceil(h * q));
  const sc = scratchFor(iw, ih), d = sc.img.data;
  const sx = w / iw, sy = h / ih, k = map.ppm / sx, r = rgb[0], g = rgb[1], b = rgb[2], a255 = 255 * alpha;
  const reach = (TILE * 0.7072 + 1.2) * sx / map.ppm;          // half diagonal of a tile plus a pixel, em
  for (let ty = 0; ty < ih; ty += TILE) {
    const th = Math.min(TILE, ih - ty);
    for (let tx = 0; tx < iw; tx += TILE) {
      const tw = Math.min(TILE, iw - tx);
      const vc = sampler((x + (tx + tw / 2) * sx - map.ox) / map.ppm, (map.oy - (y + (ty + th / 2) * sy)) / map.ppm);
      if (vc > reach || vc < -reach) {
        const a = vc > 0 ? a255 : 0;
        for (let j = 0; j < th; j++) { let p = ((ty + j) * iw + tx) * 4; for (let i = 0; i < tw; i++, p += 4) { d[p] = r; d[p + 1] = g; d[p + 2] = b; d[p + 3] = a; } }
        continue;
      }
      for (let j = 0; j < th; j++) {
        const wy = (map.oy - (y + (ty + j + 0.5) * sy)) / map.ppm;
        let p = ((ty + j) * iw + tx) * 4;
        for (let i = 0; i < tw; i++, p += 4) {
          let a = 0.5 + sampler((x + (tx + i + 0.5) * sx - map.ox) / map.ppm, wy) * k;
          a = a < 0 ? 0 : a > 1 ? 1 : a;
          d[p] = r; d[p + 1] = g; d[p + 2] = b; d[p + 3] = a * a255;
        }
      }
    }
  }
  sc.ctx.putImageData(sc.img, 0, 0);
  tctx.imageSmoothingEnabled = true;
  tctx.drawImage(sc.cv, 0, 0, iw, ih, x, y, w, h);
}

/** Two glyphs overlaid: both = light, only A = coral, only B = blue. */
export function paintCompare(tctx, sa, sb, map, x, y, w, h, q) {
  const iw = Math.max(1, Math.ceil(w * q)), ih = Math.max(1, Math.ceil(h * q));
  const sc = scratchFor(iw, ih), d = sc.img.data;
  const sx = w / iw, sy = h / ih, k = map.ppm / sx;
  const reach = (TILE * 0.7072 + 1.2) * sx / map.ppm;
  for (let ty = 0; ty < ih; ty += TILE) {
    const th = Math.min(TILE, ih - ty);
    for (let tx = 0; tx < iw; tx += TILE) {
      const tw = Math.min(TILE, iw - tx);
      const cx = (x + (tx + tw / 2) * sx - map.ox) / map.ppm, cy = (map.oy - (y + (ty + th / 2) * sy)) / map.ppm;
      const va = sa(cx, cy), vb = sb(cx, cy);
      const fa = va > reach ? 1 : va < -reach ? 0 : -1, fb = vb > reach ? 1 : vb < -reach ? 0 : -1;
      if (fa >= 0 && fb >= 0) {
        const R = fa && fb ? 236 : fa ? 255 : 90, G2 = fa && fb ? 232 : fa ? 110 : 160, B2 = fa && fb ? 223 : fa ? 100 : 255, A = fa || fb ? 255 : 0;
        for (let j = 0; j < th; j++) { let p = ((ty + j) * iw + tx) * 4; for (let i = 0; i < tw; i++, p += 4) { d[p] = R; d[p + 1] = G2; d[p + 2] = B2; d[p + 3] = A; } }
        continue;
      }
      for (let j = 0; j < th; j++) {
        const wy = (map.oy - (y + (ty + j + 0.5) * sy)) / map.ppm;
        let p = ((ty + j) * iw + tx) * 4;
        for (let i = 0; i < tw; i++, p += 4) {
          const wx = (x + (tx + i + 0.5) * sx - map.ox) / map.ppm;
          let a = 0.5 + sa(wx, wy) * k, bb = 0.5 + sb(wx, wy) * k;
          a = a < 0 ? 0 : a > 1 ? 1 : a; bb = bb < 0 ? 0 : bb > 1 ? 1 : bb;
          const both = a < bb ? a : bb, onlyA = a - both, onlyB = bb - both, tot = both + onlyA + onlyB;
          if (tot <= 0) { d[p + 3] = 0; continue; }
          d[p] = (both * 236 + onlyA * 255 + onlyB * 90) / tot;
          d[p + 1] = (both * 232 + onlyA * 110 + onlyB * 160) / tot;
          d[p + 2] = (both * 223 + onlyA * 100 + onlyB * 255) / tot;
          d[p + 3] = (a > bb ? a : bb) * 255;
        }
      }
    }
  }
  sc.ctx.putImageData(sc.img, 0, 0);
  tctx.imageSmoothingEnabled = true;
  tctx.drawImage(sc.cv, 0, 0, iw, ih, x, y, w, h);
}

/** Fit a region (em) into a css box: {ox, oy, ppm}. */
export function fitMap(region, w, h, pad = 12) {
  const [x0, y0, x1, y1] = region;
  const ppm = Math.max(1, Math.min((w - 2 * pad) / (x1 - x0), (h - 2 * pad) / (y1 - y0)));
  return { ox: (w - (x1 - x0) * ppm) / 2 - x0 * ppm, oy: (h + (y1 - y0) * ppm) / 2 + y0 * ppm, ppm };
}

/** The em region worth showing for a glyph. */
export function glyphRegion(face, ch, env, pad = 0.1) {
  let x0 = 0, y0 = 0, x1 = 0.5, y1 = 0.72;
  try {
    const sh = G.glyphShapes(face, ch, env);
    const b = G.bounds(face, ch, env);
    x1 = Math.max(sh.adv, b[2]); x0 = Math.min(0, b[0]); y0 = Math.min(0, b[1]); y1 = Math.max(env.C || 0.72, b[3]);
  } catch (e) { /* keep the default */ }
  return [x0 - pad, y0 - pad * 1.2, x1 + pad, y1 + pad];
}

// ------------------------------------------------------------ the big canvas
const COL = { add: "#46c9a6", sub: "#ff7b72", and: "#f0b548" };
const HL = "#ff5ea8", ACC = "#6ea8fe";

function rrect(c, hx, hy, r) {          // local frame, y up: tl tr br bl
  const [tl, tr, br, bl] = r;
  c.moveTo(-hx + tl, hy); c.lineTo(hx - tr, hy); c.arcTo(hx, hy, hx, hy - tr, tr);
  c.lineTo(hx, -hy + br); c.arcTo(hx, -hy, hx - br, -hy, br);
  c.lineTo(-hx + bl, -hy); c.arcTo(-hx, -hy, -hx, -hy + bl, bl);
  c.lineTo(-hx, hy - tl); c.arcTo(-hx, hy, -hx + tl, hy, tl); c.closePath();
}

export function createView(app) {
  const S = app.S, V = S.view;
  const cv = document.getElementById("main"), ctx = cv.getContext("2d");
  const stage = document.getElementById("stage");
  let W = 0, H = 0, dpr = 1, hover = null, drag = null, space = false, guide = null, extraGuide = null, raf = 0;

  const toS = (x, y) => [V.ox + x * V.ppm, V.oy - y * V.ppm];
  const toW = (sx, sy) => [(sx - V.ox) / V.ppm, (V.oy - sy) / V.ppm];

  function resize() {
    const r = stage.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = Math.max(10, r.width); H = Math.max(10, r.height);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    if (V.auto) fit(true);
    app.invalidate("main");
  }
  function fit(silent) {
    const reg = glyphRegion(S.face, S.glyph, app.env(), 0.14);
    Object.assign(V, fitMap(reg, W, H, 18), { auto: true });
    if (!silent) app.invalidate("main");
  }
  function sizes() { return [W, H]; }

  // ---- hit testing
  const cornerLocal = (s, c) => ({ tl: [-s.hx, s.hy], tr: [s.hx, s.hy], br: [s.hx, -s.hy], bl: [-s.hx, -s.hy] }[c]);
  function hit(sx, sy) {
    const sh = app.shapes();
    if (!sh || !sh.ops.length) return null;
    const [wx, wy] = toW(sx, sy), tc = 9 / V.ppm, te = 6 / V.ppm;
    const idx = sh.ops.map((_, i) => i);
    const area = (i) => sh.ops[i].box.hx * sh.ops[i].box.hy;
    const others = idx.filter((i) => i !== S.sel.bi).sort((a, b) => area(a) - area(b));
    const order = (S.sel.bi >= 0 && S.sel.bi < idx.length ? [S.sel.bi] : []).concat(others);
    for (const bi of order) {
      const s = sh.ops[bi].box;
      if (s.poly) {                                   // a polygon: vertices first, then its edges
        const vs = app.polyVerts(bi);
        if (vs) {
          for (let i = 0; i < vs.length; i++) if (Math.hypot(wx - vs[i][0], wy - vs[i][1]) <= tc) return { bi, part: { t: "vertex", i } };
          for (let i = 0; i < vs.length; i++) { const a = vs[i], c = vs[(i + 1) % vs.length], q = G.segPoint(wx, wy, a[0], a[1], c[0], c[1]); if (q.d <= te) return { bi, part: { t: "pedge", i, x: q.x, y: q.y } }; }
        }
        continue;
      }
      const [lx, ly] = G.boxWorldToLocal(s, wx, wy);
      for (const c of G.CORNERS) { const [cx, cy] = cornerLocal(s, c); if (Math.hypot(lx - cx, ly - cy) <= tc) return { bi, part: { t: "corner", c } }; }
      if (Math.abs(ly) <= s.hy + te) {
        if (Math.abs(lx + s.hx) <= te) return { bi, part: { t: "edge", side: "L" } };
        if (Math.abs(lx - s.hx) <= te) return { bi, part: { t: "edge", side: "R" } };
      }
      if (Math.abs(lx) <= s.hx + te) {
        if (Math.abs(ly + s.hy) <= te) return { bi, part: { t: "edge", side: "B" } };
        if (Math.abs(ly - s.hy) <= te) return { bi, part: { t: "edge", side: "T" } };
      }
    }
    let best = -1, ba = 1e9;
    for (const bi of idx) { const s = sh.ops[bi].box; if (G.sdBox(wx, wy, s) >= 0 && s.hx * s.hy < ba) { ba = s.hx * s.hy; best = bi; } }
    return best >= 0 ? { bi: best, part: null } : null;
  }

  // ---- drawing
  function labelPill(text, x, y, color, align = "center") {
    ctx.font = "10.5px ui-monospace, Consolas, monospace";
    const w = ctx.measureText(text).width + 8;
    const x0 = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
    ctx.fillStyle = "rgba(14,16,19,.82)"; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x0, y - 8, w, 15, 4) : ctx.rect(x0, y - 8, w, 15); ctx.fill();
    ctx.fillStyle = color; ctx.textBaseline = "middle"; ctx.textAlign = "left"; ctx.fillText(text, x0 + 4, y);
  }
  function boxPath(s) {
    const [sx, sy] = toS(s.cx, s.cy);
    ctx.save(); ctx.translate(sx, sy); ctx.rotate(-s.rot * Math.PI / 180); ctx.scale(V.ppm, -V.ppm);
    ctx.beginPath(); rrect(ctx, s.hx, s.hy, s.r); ctx.restore();
  }
  function strokeBox(s, color, lw, dash, fill) {
    const [sx, sy] = toS(s.cx, s.cy);
    ctx.save(); ctx.translate(sx, sy); ctx.rotate(-s.rot * Math.PI / 180); ctx.scale(V.ppm, -V.ppm);
    ctx.beginPath(); rrect(ctx, s.hx, s.hy, s.r);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.lineWidth = lw / V.ppm; ctx.strokeStyle = color; ctx.setLineDash(dash ? dash.map((d) => d / V.ppm) : []); ctx.stroke();
    ctx.restore();
  }
  const wpt = (s, lx, ly) => toS(...G.boxLocalToWorld(s, lx, ly));
  function strokePoly(vs, color, lw, dash, fill) {
    ctx.beginPath();
    vs.forEach(([x, y], i) => { const [sx, sy] = toS(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.lineWidth = lw; ctx.strokeStyle = color; ctx.setLineDash(dash || []); ctx.stroke(); ctx.setLineDash([]);
  }
  function outline(bi, s, color, lw, dash, fill) {
    if (s.poly) { const vs = app.polyVerts(bi); if (vs) strokePoly(vs, color, lw, dash, fill); } else strokeBox(s, color, lw, dash, fill);
  }

  function drawRefLines(sh) {
    const env = app.env(), adv = sh.adv;
    ctx.save(); ctx.lineWidth = 1; ctx.font = "10px system-ui"; ctx.textBaseline = "bottom";
    const hline = (y, label) => { const [, sy] = toS(0, y); ctx.strokeStyle = "rgba(140,150,165,.28)"; ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(W, sy); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = "rgba(140,150,165,.6)"; ctx.textAlign = "left"; ctx.fillText(label, 6, sy - 2); };
    hline(0, "baseline");
    if (env.X) hline(env.X, "x-height " + G.fmt(env.X));
    if (env.C) hline(env.C, "cap " + G.fmt(env.C));
    const vline = (x, label) => { const [sx] = toS(x, 0); ctx.strokeStyle = "rgba(140,150,165,.28)"; ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, H); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = "rgba(140,150,165,.6)"; ctx.textAlign = "left"; ctx.textBaseline = "top"; ctx.fillText(label, sx + 3, 4); };
    vline(0, "0"); vline(adv, "advance " + G.fmt(adv));
    ctx.restore();
  }

  function usedBy(bi) {                      // records of the highlighted param in this glyph and box
    return S.hl ? app.hlRecords().filter((r) => r.bi === bi) : [];
  }

  function draw() {
    raf = 0;
    if (!W) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0e1013"; ctx.fillRect(0, 0, W, H);
    const sh = app.shapes(), inf = app.info();
    if (inf.err) { document.getElementById("zoomV").textContent = ""; return; }
    document.getElementById("zoomV").textContent = Math.round(V.ppm) + " px";
    if (S.show.lines) drawRefLines(inf);

    // the field, only where the glyph can be
    const reg = glyphRegion(S.face, S.glyph, app.env(), 0.2);
    const [ax, ay] = toS(reg[0], reg[3]), [bx, by] = toS(reg[2], reg[1]);
    const rx = Math.max(0, Math.floor(ax)), ry = Math.max(0, Math.floor(ay)), rw = Math.min(W, Math.ceil(bx)) - rx, rh = Math.min(H, Math.ceil(by)) - ry;
    if (rw > 2 && rh > 2) {
      const t0 = performance.now();
      const q = Math.min(dpr, S.perf.q);
      const sa = app.sampler(S.glyph, app.env());
      if (S.compare.on) {
        const sb = app.sampler(S.glyph, app.presetEnv(S.compare.with));
        if (sa && sb) paintCompare(ctx, sa, sb, V, rx, ry, rw, rh, q);
      } else if (sa) paintGlyph(ctx, sa, V, rx, ry, rw, rh, q, [236, 232, 223], 0.94);
      const ms = performance.now() - t0;
      if (!drag || drag.kind === "edge") { if (ms > 14) S.perf.q = Math.max(0.35, S.perf.q * 0.85); else if (ms < 6 && S.perf.q < 1) S.perf.q = Math.min(1, S.perf.q * 1.12); }
      S.perf.ms = ms;
      if (S.perf.q < 0.99 && !drag) app.sharpenLater();
    }

    if (S.show.outlines && sh) drawBoxes(sh);
    for (const gd of [guide, extraGuide]) if (gd) { ctx.save(); ctx.strokeStyle = HL; ctx.setLineDash([4, 3]); ctx.lineWidth = 1; ctx.beginPath();
      if (gd.axis === "x") { const [sx] = toS(gd.v, 0); ctx.moveTo(sx, 0); ctx.lineTo(sx, H); } else { const [, sy] = toS(0, gd.v); ctx.moveTo(0, sy); ctx.lineTo(W, sy); }
      ctx.stroke(); ctx.setLineDash([]); if (gd.label) labelPill(gd.label, 60, gd === guide ? 14 : 32, HL, "left"); ctx.restore(); }
  }

  function drawBoxes(sh) {
    const j = app.glyphJson();
    const sel = S.sel.bi;
    const order = sh.ops.map((_, i) => i).filter((i) => i !== sel).concat(sel >= 0 && sel < sh.ops.length ? [sel] : []);
    const hlRecs = S.hl ? app.hlRecords() : [];
    for (const bi of order) {
      const o = sh.ops[bi], s = o.box, isSel = bi === sel, col = COL[o.op] || "#fff";
      const used = S.hl ? hlRecs.some((r) => r.bi === bi) : false;
      const dim = S.hl && !used && !isSel;
      ctx.globalAlpha = dim ? 0.35 : 1;
      outline(bi, s, used ? HL : col, isSel ? 2.4 : used ? 2.2 : 1.3, o.op === "sub" ? [5, 3] : o.op === "and" ? [2, 3] : null,
        o.op === "sub" ? "rgba(255,123,114,.07)" : o.op === "and" ? "rgba(240,181,72,.05)" : null);
      if (used) { ctx.save(); ctx.shadowColor = HL; ctx.shadowBlur = 10; outline(bi, s, HL, 1.2); ctx.restore(); }
      ctx.globalAlpha = 1;
      const b = j && j.ops ? j.ops[bi] && j.ops[bi][1] : null;
      if (b) (s.poly ? drawPolyBindings : drawBindings)(bi, o, b, used, hlRecs.filter((r) => r.bi === bi), isSel);
      if (S.show.labels && (isSel || !dim)) {
        const [lx, ly] = s.poly ? toS(s.cx - s.hx, s.cy + s.hy) : wpt(s, -s.hx, s.hy);
        labelPill((o.id || o.op) + (isSel ? "" : ""), lx + 4, ly + 12, isSel ? "#fff" : col, "left");
      }
    }
    if (sel >= 0 && sel < sh.ops.length) (sh.ops[sel].box.poly ? drawPolyHandles : drawHandles)(sh.ops[sel].box, sel, j && j.ops[sel] ? j.ops[sel][1] : null);
  }

  function boxVals(b) { try { return b.box ? b.box.map((e) => G.evaluate(e, app.env())) : null; } catch (e) { return null; } }
  function paramsIn(e) { return G.exprNames(typeof e === "string" ? e : "").filter((n) => n in S.face.params); }

  function drawBindings(bi, o, b, used, recs, isSel) {
    const s = o.box, vals = boxVals(b);
    if (vals) for (let f = 0; f < 4; f++) {
      const ps = paramsIn(b.box[f]);
      if (!ps.length) continue;
      const side = G.fieldSide(vals, f), local = side === "L" ? [-s.hx, 0] : side === "R" ? [s.hx, 0] : side === "B" ? [0, -s.hy] : [0, s.hy];
      const [px, py] = wpt(s, ...local);
      const hot = recs.some((r) => r.key === "box" && r.i === f);
      ctx.fillStyle = app.paramHue(ps[0]); ctx.beginPath(); ctx.arc(px, py, hot ? 5.5 : 3.6, 0, 7); ctx.fill();
      if (hot) { ctx.strokeStyle = HL; ctx.lineWidth = 2; ctx.stroke(); }
      if (hot) { ctx.save(); ctx.strokeStyle = HL; ctx.lineWidth = 3; ctx.beginPath(); const a = wpt(s, side === "L" || side === "R" ? local[0] : -s.hx, side === "L" || side === "R" ? -s.hy : local[1]); const c2 = wpt(s, side === "L" || side === "R" ? local[0] : s.hx, side === "L" || side === "R" ? s.hy : local[1]); ctx.moveTo(...a); ctx.lineTo(...c2); ctx.stroke(); ctx.restore(); }
    }
    const rr = Array.isArray(b.r) ? b.r : [b.r, b.r, b.r, b.r];
    G.CORNERS.forEach((c, i) => {
      const ps = paramsIn(rr[i]);
      if (!ps.length) return;
      const [cx, cy] = cornerLocal(s, c), rad = Math.max(0.012, s.r[i]);
      const inx = -Math.sign(cx) * rad * (1 - Math.SQRT1_2), iny = -Math.sign(cy) * rad * (1 - Math.SQRT1_2);
      const [px, py] = wpt(s, cx + inx, cy + iny);
      const hot = recs.some((r) => r.key === "r" && (r.i === i || r.i === -1));
      ctx.fillStyle = app.paramHue(ps[0]); ctx.beginPath(); ctx.arc(px, py, hot ? 5.5 : 3.6, 0, 7); ctx.fill();
      if (hot) { ctx.strokeStyle = HL; ctx.lineWidth = 2; ctx.stroke(); }
    });
    if (used && recs.some((r) => r.key === "rot" || r.key === "c" || r.key === "h")) { const [px, py] = wpt(s, 0, 0); ctx.strokeStyle = HL; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(px, py, 6, 0, 7); ctx.stroke(); }
  }

  function drawPolyBindings(bi, o, b, used, recs) {
    const vs = app.polyVerts(bi);
    if (!vs) return;
    vs.forEach((v, i) => {
      const ps = [...paramsIn(b.poly[i][0]), ...paramsIn(b.poly[i][1])];
      const hot = recs.some((r) => r.key === "poly" && (r.i >> 1) === i);
      if (!ps.length && !hot) return;
      const [px, py] = toS(v[0], v[1]);
      if (ps.length) { ctx.fillStyle = app.paramHue(ps[0]); ctx.beginPath(); ctx.arc(px + 7, py - 7, hot ? 5.5 : 3.6, 0, 7); ctx.fill(); }
      if (hot) { ctx.strokeStyle = HL; ctx.lineWidth = 2.4; ctx.beginPath(); ctx.arc(px, py, 9, 0, 7); ctx.stroke(); }
    });
    if (recs.some((r) => r.key === "r")) { const [px, py] = toS(o.box.cx, o.box.cy); ctx.strokeStyle = HL; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(px, py, 6, 0, 7); ctx.stroke(); }
  }

  function drawPolyHandles(s, bi, b) {
    const vs = app.polyVerts(bi);
    if (!vs || !b) return;
    const part = S.sel.part, hv = hover && hover.bi === bi ? hover.part : null;
    const cx = vs.reduce((a, v) => a + v[0], 0) / vs.length, cy = vs.reduce((a, v) => a + v[1], 0) / vs.length;
    const hotEdge = (i) => (part && part.t === "pedge" && part.i === i) || (hv && hv.t === "pedge" && hv.i === i);
    vs.forEach((a, i) => {
      if (!hotEdge(i)) return;
      const c = vs[(i + 1) % vs.length];
      ctx.strokeStyle = ACC; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(...toS(a[0], a[1])); ctx.lineTo(...toS(c[0], c[1])); ctx.stroke();
      if (hv && hv.t === "pedge" && hv.i === i && part && part.t !== "pedge") labelPill("click to add a vertex", ...toS(hv.x, hv.y).map((v, k) => v + (k ? -16 : 0)), "#cfe2ff");
    });
    vs.forEach((v, i) => {
      const [px, py] = toS(v[0], v[1]);
      const on = part && part.t === "vertex" && part.i === i, hh = hv && hv.t === "vertex" && hv.i === i;
      const ps = [...paramsIn(b.poly[i][0]), ...paramsIn(b.poly[i][1])];
      ctx.fillStyle = on || hh ? "#fff" : ps.length ? app.paramHue(ps[0]) : "#0e1013"; ctx.strokeStyle = on ? "#fff" : ACC; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.rect(px - 4.5, py - 4.5, 9, 9); ctx.fill(); ctx.stroke();
      if (on || hh) { ctx.strokeStyle = ACC; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(px, py, 10, 0, 7); ctx.stroke(); }
      if (S.show.labels) {
        const [sx, sy] = toS(cx, cy), dx = px - sx, dy = py - sy, l = Math.hypot(dx, dy) || 1;
        labelPill(on ? `v${i}  ${b.poly[i][0]} , ${b.poly[i][1]}` : "v" + i, px + dx / l * 20, py + dy / l * 16, on ? "#fff" : "#aab2bf", dx >= 0 ? "left" : "right");
      }
    });
  }

  function drawHandles(s, bi, b) {
    const part = S.sel.part, hv = hover && hover.bi === bi ? hover.part : null;
    const vals = b ? boxVals(b) : null;
    const rr = b ? (Array.isArray(b.r) ? b.r : [b.r, b.r, b.r, b.r]) : [0, 0, 0, 0];
    for (const side of ["L", "R", "B", "T"]) {
      const horiz = side === "L" || side === "R";
      const a = wpt(s, horiz ? (side === "L" ? -s.hx : s.hx) : -s.hx, horiz ? -s.hy : (side === "B" ? -s.hy : s.hy));
      const c = wpt(s, horiz ? (side === "L" ? -s.hx : s.hx) : s.hx, horiz ? s.hy : (side === "B" ? -s.hy : s.hy));
      const on = (part && part.t === "edge" && part.side === side), hh = hv && hv.t === "edge" && hv.side === side;
      if (on || hh) { ctx.strokeStyle = on ? ACC : "rgba(110,168,254,.6)"; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...c); ctx.stroke(); }
      const m = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
      const ang = -s.rot * Math.PI / 180 + (horiz ? Math.PI / 2 : 0);
      ctx.save(); ctx.translate(m[0], m[1]); ctx.rotate(ang);
      ctx.fillStyle = on || hh ? ACC : "#0e1013"; ctx.strokeStyle = ACC; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(-8, -3, 16, 6, 3) : ctx.rect(-8, -3, 16, 6); ctx.fill(); ctx.stroke(); ctx.restore();
      if (b && S.show.labels && b.box && vals) {
        const f = G.edgeField(vals, side), t = String(b.box[f]);
        const nx = horiz ? (side === "L" ? -1 : 1) : 0, ny = horiz ? 0 : (side === "B" ? -1 : 1);
        const ca = Math.cos(s.rot * Math.PI / 180), sa = Math.sin(s.rot * Math.PI / 180);
        const wnx = ca * nx - sa * ny, wny = sa * nx + ca * ny;
        labelPill(t, m[0] + wnx * 22, m[1] - wny * 14, paramsIn(t).length ? app.paramHue(paramsIn(t)[0]) : "#aab2bf", horiz ? (side === "L" ? "right" : "left") : "center");
      }
    }
    G.CORNERS.forEach((c, i) => {
      const [cx, cy] = cornerLocal(s, c), [px, py] = wpt(s, cx, cy);
      const on = part && part.t === "corner" && part.c === c, hh = hv && hv.t === "corner" && hv.c === c;
      const ps = paramsIn(rr[i]);
      ctx.fillStyle = on || hh ? "#fff" : ps.length ? app.paramHue(ps[0]) : "#0e1013"; ctx.strokeStyle = on ? "#fff" : ACC; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.rect(px - 4.5, py - 4.5, 9, 9); ctx.fill(); ctx.stroke();
      if (on || hh) { ctx.strokeStyle = ACC; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(px, py, 10, 0, 7); ctx.stroke(); }
    });
  }

  function schedule() { if (!raf) raf = requestAnimationFrame(draw); }

  // ---- pointer
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function cursorFor(h) {
    if (!h || !h.part) return "default";
    if (h.part.t === "corner" || h.part.t === "vertex") return "pointer";
    if (h.part.t === "pedge") return S.sel.bi === h.bi ? "copy" : "default";
    return h.part.side === "L" || h.part.side === "R" ? "ew-resize" : "ns-resize";
  }
  cv.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    cv.focus({ preventScroll: true });
    const [sx, sy] = pos(e);
    cv.setPointerCapture(e.pointerId);
    if (e.button === 1 || space) { drag = { kind: "pan", x: sx, y: sy, ox: V.ox, oy: V.oy, moved: true }; cv.style.cursor = "grabbing"; e.preventDefault(); return; }
    const h = hit(sx, sy);
    if (!h) { drag = { kind: "pan", x: sx, y: sy, ox: V.ox, oy: V.oy, moved: false }; return; }
    const wasSel = S.sel.bi === h.bi;
    app.select(h.bi, h.part && h.part.t === "pedge" ? null : h.part);
    if (h.part && h.part.t === "vertex") drag = { kind: "vertex-pending", h, x: sx, y: sy, ex: e.clientX, ey: e.clientY };
    else if (h.part && h.part.t === "pedge") drag = { kind: "pedge", h, wasSel, x: sx, y: sy };
    else if (h.part && h.part.t === "corner") drag = { kind: "corner", h, x: sx, y: sy, ex: e.clientX, ey: e.clientY };
    else if (h.part) drag = { kind: "edge-pending", h, x: sx, y: sy, ex: e.clientX, ey: e.clientY };
    else drag = { kind: "body", h, x: sx, y: sy };
    schedule();
  });
  cv.addEventListener("pointermove", (e) => {
    const [sx, sy] = pos(e);
    if (!drag) {
      const h = hit(sx, sy);
      const same = (hover && h && hover.bi === h.bi && JSON.stringify(hover.part) === JSON.stringify(h.part)) || (!hover && !h);
      hover = h; cv.style.cursor = space ? "grab" : cursorFor(h);
      if (!same) { app.hoverChanged(h); schedule(); }
      return;
    }
    if (drag.kind === "pan") {
      if (!drag.moved && Math.hypot(sx - drag.x, sy - drag.y) < 3) return;
      drag.moved = true; V.ox = drag.ox + sx - drag.x; V.oy = drag.oy + sy - drag.y; V.auto = false; cv.style.cursor = "grabbing"; schedule();
    } else if (drag.kind === "edge-pending" && Math.hypot(sx - drag.x, sy - drag.y) > 3) {
      startEdgeDrag(e);
    } else if (drag.kind === "vertex-pending" && Math.hypot(sx - drag.x, sy - drag.y) > 3) {
      startVertexDrag(e);
    } else if (drag.kind === "pedge" && Math.hypot(sx - drag.x, sy - drag.y) > 3) drag.moved = true;
    if (drag && drag.kind === "edge") moveEdge(e, sx, sy);
    if (drag && drag.kind === "vertex") moveVertex(e, sx, sy);
  });
  function startVertexDrag(e) {
    const { bi, part } = drag.h, vs = app.polyVerts(bi), ex = app.polyExprs(bi, part.i);
    if (!vs || !ex) { drag = null; return; }
    app.beginGesture("drag vertex");
    drag = { kind: "vertex", bi, i: part.i, start: vs[part.i].slice(), orig: ex, p0: [drag.x, drag.y], last: vs[part.i].slice(), moved: { x: false, y: false }, snap: { x: null, y: null }, ex: drag.ex, ey: drag.ey };
  }
  function moveVertex(e, sx, sy) {
    const w = toW(sx, sy), out = [drag.start[0], drag.start[1]], guides = [];
    drag.snap = { x: null, y: null };
    ["x", "y"].forEach((axis, k) => {
      const dpx = Math.abs((k ? sy - drag.p0[1] : sx - drag.p0[0]));
      drag.moved[axis] = drag.moved[axis] || dpx > 3;                 // a small wobble on the other axis does not unbind it
      if (!drag.moved[axis]) return;
      let v = w[k];
      if (!e.altKey) {
        const tol = 6 / V.ppm;
        let best = null;
        for (const c of app.lineCands(axis, { bi: drag.bi, vi: drag.i, ai: k })) if (c.value !== null && Math.abs(c.value - v) < tol && (!best || Math.abs(c.value - v) < Math.abs(best.value - v))) best = c;
        if (best) { v = best.value; drag.snap[axis] = best; guides.push({ axis, v, label: best.label + " = " + best.expr }); }
      }
      if (!drag.snap[axis]) { const step = e.shiftKey ? 0.001 : 0.005; v = Math.round(v / step) * step; }
      out[k] = v;
    });
    guide = guides[0] || null; extraGuide = guides[1] || null;
    drag.last = out;
    app.setVertex(drag.bi, drag.i, [drag.moved.x ? G.fmt(out[0]) : drag.orig[0], drag.moved.y ? G.fmt(out[1]) : drag.orig[1]]);
    app.invalidate("main", "vals", "grid", "text", "rows");
  }
  function startEdgeDrag(e) {
    const { bi, part } = drag.h;
    const info = app.edgeInfo(bi, part.side);
    if (!info) { drag = null; app.toast("This box is stored as centre + half size. Convert it to edges to drag them.", "Convert", () => app.convertToEdges(bi)); return; }
    app.beginGesture("drag edge");
    drag = { kind: "edge", bi, side: part.side, f: info.f, vals: info.vals.slice(), rot: info.rot, start: info.vals[info.f], ex: drag.ex, ey: drag.ey, snap: null, last: info.vals[info.f] };
    cv.style.cursor = cursorFor({ part });
  }
  function moveEdge(e, sx, sy) {
    const W2 = toW(sx, sy);
    let v = G.edgeFromPointer(drag.vals, drag.f, drag.rot, W2);
    if (v === null || !Number.isFinite(v)) return;
    drag.snap = null; guide = null;
    const axis = drag.f % 2 === 0 ? "x" : "y";
    if (!e.altKey && !drag.rot) {
      const tol = 6 / V.ppm;
      let best = null;
      for (const c of app.edgeCands(drag.bi, drag.f)) if (c.axis === axis && c.value !== null && Math.abs(c.value - v) < tol && (!best || Math.abs(c.value - v) < Math.abs(best.value - v))) best = c;
      if (best) { v = best.value; drag.snap = best; guide = { axis, v, label: best.label + " = " + best.expr }; }
    }
    if (!drag.snap) { const step = e.shiftKey ? 0.001 : 0.005; v = Math.round(v / step) * step; }
    drag.last = v;
    app.setEdge(drag.bi, drag.f, G.fmt(v));
    app.invalidate("main", "vals", "grid", "text", "rows");
  }
  cv.addEventListener("pointerup", (e) => {
    const d = drag; drag = null; guide = null; extraGuide = null;
    if (!d) return;
    cv.style.cursor = space ? "grab" : cursorFor(hover);
    if (d.kind === "pan") { if (!d.moved) { app.select(-1, null); } schedule(); return; }
    if (d.kind === "corner") { app.openCornerBind(d.h.bi, d.h.part.c, { x: e.clientX, y: e.clientY }); schedule(); return; }
    if (d.kind === "vertex") { app.openVertexBind(d.bi, d.i, { x: e.clientX, y: e.clientY }, { axes: ["x", "y"].filter((a) => d.moved[a]), dragged: d.last, snap: d.snap, from: d.start }); schedule(); return; }
    if (d.kind === "pedge") { if (d.wasSel && !d.moved) app.insertVertex(d.h.bi, d.h.part.i, d.h.part.x, d.h.part.y); schedule(); return; }
    if (d.kind === "edge") { app.openEdgeBind(d.bi, d.f, { x: e.clientX, y: e.clientY, dragged: d.last, snap: d.snap, from: d.start }); schedule(); return; }
    schedule();
  });
  cv.addEventListener("pointercancel", () => { if (drag && (drag.kind === "edge" || drag.kind === "vertex")) app.cancelGesture(); drag = null; guide = null; extraGuide = null; schedule(); });
  cv.addEventListener("pointerleave", () => { if (!drag && hover) { hover = null; app.hoverChanged(null); schedule(); } });
  cv.addEventListener("dblclick", (e) => { const [sx, sy] = pos(e); if (!hit(sx, sy)) { fit(); } });
  cv.addEventListener("wheel", (e) => {
    e.preventDefault();
    const [sx, sy] = pos(e), k = Math.exp(-e.deltaY * 0.0015), [wx, wy] = toW(sx, sy);
    V.ppm = Math.max(40, Math.min(5000, V.ppm * k)); V.ox = sx - wx * V.ppm; V.oy = sy + wy * V.ppm; V.auto = false; schedule();
  }, { passive: false });
  window.addEventListener("keydown", (e) => { if (e.key === " " && document.activeElement === cv) { space = true; cv.style.cursor = "grab"; e.preventDefault(); } });
  window.addEventListener("keyup", (e) => { if (e.key === " ") { space = false; cv.style.cursor = cursorFor(hover); } });
  new ResizeObserver(() => resize()).observe(stage);

  return {
    draw: schedule, resize, fit, sizes, toS, toW,
    cancelDrag() { if (drag && (drag.kind === "edge" || drag.kind === "vertex")) { app.cancelGesture(); } drag = null; guide = null; extraGuide = null; schedule(); },
    dragging: () => !!drag,
  };
}
