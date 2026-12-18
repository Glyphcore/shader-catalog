// glyphlab_core.js: pure core of the glyph lab (no DOM, runs in node). The twin of typeplug/construct.py.
// Same grammar, same box resolution, same signed-distance field. Parity: out/construct_core_test.mjs and out/construct_core_test.py
// both run out/construct_vectors.json (made by out/construct_vectors_make.py from the Python evaluator), tolerance 1e-6.
//
// Face file (see construct.py): { id, label, params:{name:{v,min,max,label,group?}}, glyphs:{ch:{adv, ops:[[op, box]...]} | {ref, rot?, scale?, adv?}}, presets? }
// box = { id, box:[x0,y0,x1,y1] | c:[cx,cy], h:[hx,hy], r:number|expr|[tl,tr,br,bl], rot }
// Differences from Python, on purpose: hex / binary / underscore number literals are not accepted (the editor never writes them);
// a leading space in an expression is an error here too (Python raises IndentationError), the editor trims before it stores.

export class ExprError extends Error {
  constructor(msg, at) { super(msg); this.name = "ExprError"; this.at = at ?? -1; }
}

// ---------------------------------------------------------------- expressions
const NUM = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*/;
const ARITY = { min: [2, 1e9], max: [2, 1e9], abs: [1, 1], clamp: [3, 3], hypot: [0, 1e9], atan2d: [2, 2], sqrt: [1, 1] };
export const FUNCTIONS = Object.keys(ARITY);
const FN = {
  min: (...a) => Math.min(...a), max: (...a) => Math.max(...a), abs: (a) => Math.abs(a),
  clamp: (v, a, b) => Math.max(a, Math.min(b, v)), hypot: (...a) => Math.hypot(...a),
  atan2d: (y, x) => Math.atan2(y, x) * 180 / Math.PI,
  sqrt: (a) => { if (a < 0) throw new ExprError("sqrt of a negative number"); return Math.sqrt(a); },
};

export function tokenize(src) {
  const out = [];
  let i = 0;
  if (/^[ \t]/.test(src)) throw new ExprError("an expression cannot start with a space", 0);
  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t") { i++; continue; }
    const rest = src.slice(i);
    let m;
    if ((m = NUM.exec(rest))) { out.push({ t: "num", s: m[0], i, j: i + m[0].length }); i += m[0].length; continue; }
    if ((m = IDENT.exec(rest))) { out.push({ t: "id", s: m[0], i, j: i + m[0].length }); i += m[0].length; continue; }
    if ("+-*/(),".includes(ch)) { out.push({ t: "op", s: ch, i, j: i + 1 }); i++; continue; }
    throw new ExprError("unexpected '" + ch + "'", i);
  }
  return out;
}

function parse(src) {
  const tk = tokenize(src);
  let p = 0;
  const peek = () => tk[p];
  const isOp = (s) => tk[p] && tk[p].t === "op" && tk[p].s === s;
  function expr() {
    let a = term();
    while (isOp("+") || isOp("-")) { const op = tk[p++].s; a = { k: "bin", op, a, b: term() }; }
    return a;
  }
  function term() {
    let a = unary();
    while (isOp("*") || isOp("/")) { const op = tk[p++].s; a = { k: "bin", op, a, b: unary() }; }
    return a;
  }
  function unary() {
    if (isOp("-") || isOp("+")) { const op = tk[p++].s; return { k: "un", op, a: unary() }; }
    return primary();
  }
  function primary() {
    const t = peek();
    if (!t) throw new ExprError("the expression ends too early", src.length);
    if (t.t === "num") { p++; return { k: "num", v: parseFloat(t.s) }; }
    if (t.t === "id") {
      p++;
      if (isOp("(")) {
        p++;
        if (!(t.s in ARITY)) throw new ExprError("unknown function '" + t.s + "'", t.i);
        const args = [];
        if (!isOp(")")) {
          args.push(expr());
          while (isOp(",")) { p++; args.push(expr()); }
        }
        if (!isOp(")")) throw new ExprError("missing )", tk[p] ? tk[p].i : src.length);
        p++;
        const [lo, hi] = ARITY[t.s];
        if (args.length < lo || args.length > hi) throw new ExprError(t.s + " takes " + (lo === hi ? lo : lo + (hi > 99 ? " or more" : " to " + hi)) + " arguments", t.i);
        return { k: "call", f: t.s, args };
      }
      return { k: "name", n: t.s, i: t.i };
    }
    if (isOp("(")) {
      p++;
      const e = expr();
      if (!isOp(")")) throw new ExprError("missing )", tk[p] ? tk[p].i : src.length);
      p++;
      return e;
    }
    throw new ExprError("unexpected '" + t.s + "'", t.i);
  }
  const ast = expr();
  if (p < tk.length) throw new ExprError("unexpected '" + tk[p].s + "'", tk[p].i);
  return ast;
}

function compile(ast) {
  switch (ast.k) {
    case "num": { const v = ast.v; return () => v; }
    case "name": { const n = ast.n; return (env) => { if (!Object.prototype.hasOwnProperty.call(env, n)) throw new ExprError("unknown name '" + n + "'", ast.i); return +env[n]; }; }
    case "un": { const a = compile(ast.a); return ast.op === "-" ? (e) => -a(e) : a; }
    case "bin": {
      const a = compile(ast.a), b = compile(ast.b);
      switch (ast.op) {
        case "+": return (e) => a(e) + b(e);
        case "-": return (e) => a(e) - b(e);
        case "*": return (e) => a(e) * b(e);
        default: return (e) => { const d = b(e); if (d === 0) throw new ExprError("division by zero"); return a(e) / d; };
      }
    }
    default: {
      const f = FN[ast.f], args = ast.args.map(compile);
      return (e) => f(...args.map((x) => x(e)));
    }
  }
}

const cache = new Map();
function compiled(src) {
  let c = cache.get(src);
  if (c === undefined) {
    try { c = { f: compile(parse(src)) }; } catch (e) { if (!(e instanceof ExprError)) throw e; c = { err: e }; }
    if (cache.size > 5000) cache.clear();
    cache.set(src, c);
  }
  if (c.err) throw c.err;
  return c.f;
}

/** A number or an expression string -> number. env: {name: number}. Throws ExprError. */
export function evaluate(expr, env) {
  if (typeof expr === "number") return expr;
  return compiled(String(expr))(env);
}

/** {ok:true, value} | {ok:false, error, at}: never throws. Trims the text first (the editor stores trimmed text). */
export function check(text, env) {
  const s = String(text).trim();
  if (s === "") return { ok: false, error: "empty", at: 0 };
  try {
    const v = evaluate(s, env);
    if (!Number.isFinite(v)) return { ok: false, error: "not a finite number", at: -1 };
    return { ok: true, value: v, text: s };
  } catch (e) {
    if (e instanceof ExprError) return { ok: false, error: e.message, at: e.at };
    return { ok: false, error: String(e && e.message || e), at: -1 };
  }
}

/** The params an expression refers to (each occurrence, in order). Function names are not params. [] if it does not parse. */
const namesCache = new Map();
export function exprNames(expr) {
  if (typeof expr !== "string") return [];
  let hit = namesCache.get(expr);
  if (!hit) { hit = exprNamesRaw(expr); if (namesCache.size > 8000) namesCache.clear(); namesCache.set(expr, hit); }
  return hit.slice();
}
function exprNamesRaw(expr) {
  try {
    const out = [];
    (function walk(n) {
      if (n.k === "name") out.push(n.n);
      else if (n.k === "un") walk(n.a);
      else if (n.k === "bin") { walk(n.a); walk(n.b); }
      else if (n.k === "call") n.args.forEach(walk);
    })(parse(expr.trim()));
    return out;
  } catch (e) { return []; }
}

/** Rename a param inside one expression (token based, so 1e3 and function names are safe). */
export function renameInExpr(src, from, to) {
  if (typeof src !== "string") return src;
  let tk;
  try { tk = tokenize(src); } catch (e) { return src; }
  let out = "", at = 0;
  tk.forEach((t, k) => {
    if (t.t === "id" && t.s === from && !(tk[k + 1] && tk[k + 1].t === "op" && tk[k + 1].s === "(")) { out += src.slice(at, t.i) + to; at = t.j; }
  });
  return out + src.slice(at);
}

export const isIdent = (s) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s);
export const isReserved = (s) => FUNCTIONS.includes(s);

// ---------------------------------------------------------------- faces
export const defaults = (face) => Object.fromEntries(Object.entries(face.params).map(([k, v]) => [k, v.v]));
export function envFor(face, overrides) {
  const env = defaults(face);
  for (const [k, v] of Object.entries(overrides || {})) if (Object.prototype.hasOwnProperty.call(env, k)) env[k] = +v;
  return env;
}

/** A polygon with corner radius r: the vertices move in by r along the offset edge lines (inset polygon); the shape is the inset
 *  polygon grown by r (distance + r), which rounds the convex corners. Twin of construct.poly_shape. */
export function polyShape(pts, r) {
  const n = pts.length;
  let area = 0, per = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    area += a[0] * b[1] - b[0] * a[1];
    per += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  area *= 0.5; per = per || 1;
  r = Math.min(r, 0.98 * 2 * Math.abs(area) / per);
  let inset = pts.map((p) => [p[0], p[1]]);
  if (r > 1e-9 && Math.abs(area) > 1e-12) {
    const sgn = area > 0 ? 1 : -1;
    const lines = pts.map((a, i) => {
      const b = pts[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], ln = Math.hypot(dx, dy) || 1;
      return [a[0] + (-dy / ln * sgn) * r, a[1] + (dx / ln * sgn) * r, dx, dy];
    });
    inset = pts.map((_, i) => {
      const [x1, y1, dx1, dy1] = lines[(i + n - 1) % n], [x2, y2, dx2, dy2] = lines[i];
      const den = dx1 * dy2 - dy1 * dx2;
      if (Math.abs(den) < 1e-12) return [x2, y2];
      const t = ((x2 - x1) * dy2 - (y2 - y1) * dx2) / den;
      return [x1 + t * dx1, y1 + t * dy1];
    });
  }
  const xs = inset.map((p) => p[0]), ys = inset.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return { poly: inset, pr: r, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hx: (x1 - x0) / 2 + r, hy: (y1 - y0) / 2 + r,
    r: [0, 0, 0, 0], rawR: [0, 0, 0, 0], rot: 0, _c: 1, _s: 0 };
}

/** Signed distance to a polygon, positive inside (nearest edge, even-odd crossing for the sign). */
export function sdPoly(x, y, pts) {
  const n = pts.length;
  let best = 1e18, inside = false;
  for (let i = 0; i < n; i++) {
    const ax = pts[i][0], ay = pts[i][1], bx = pts[(i + 1) % n][0], by = pts[(i + 1) % n][1];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-12;
    let t = ((x - ax) * dx + (y - ay) * dy) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = x - ax - t * dx, ey = y - ay - t * dy, d2 = ex * ex + ey * ey;
    if (d2 < best) best = d2;
    if ((ay > y) !== (by > y) && x < dx * (y - ay) / (by !== ay ? by - ay : 1e-12) + ax) inside = !inside;
  }
  const d = Math.sqrt(best);
  return inside ? d : -d;
}

export function resolveBox(b, env) {
  if ("poly" in b) return polyShape(b.poly.map((v) => v.map((e) => evaluate(e, env))), Math.max(0, evaluate("r" in b ? b.r : 0, env)));
  let cx, cy, hx, hy;
  if ("box" in b) {
    const [x0, y0, x1, y1] = b.box.map((e) => evaluate(e, env));
    cx = (x0 + x1) / 2; cy = (y0 + y1) / 2; hx = Math.abs(x1 - x0) / 2; hy = Math.abs(y1 - y0) / 2;
  } else {
    [cx, cy] = b.c.map((e) => evaluate(e, env));
    [hx, hy] = b.h.map((e) => Math.abs(evaluate(e, env)));
  }
  const r0 = "r" in b ? b.r : 0;
  const rr = (Array.isArray(r0) ? r0 : [r0, r0, r0, r0]).map((e) => evaluate(e, env));
  const m = Math.min(hx, hy);
  const r = rr.map((v) => Math.max(0, Math.min(v, m)));
  const rot = evaluate("rot" in b ? b.rot : 0, env);
  const a = -rot * Math.PI / 180;
  return { cx, cy, hx, hy, r, rot, rawR: rr, _c: Math.cos(a), _s: Math.sin(a) };
}

/** Signed distance (em, positive inside) of a rounded box with per-corner radii (tl, tr, br, bl), possibly rotated. */
export function sdBox(x, y, s) {
  if (s.poly) return sdPoly(x, y, s.poly) + s.pr;
  let px = x - s.cx, py = y - s.cy;
  if (s.rot) {
    const c = s._c !== undefined ? s._c : Math.cos(-s.rot * Math.PI / 180), sn = s._s !== undefined ? s._s : Math.sin(-s.rot * Math.PI / 180);
    const qx = c * px - sn * py; py = sn * px + c * py; px = qx;
  }
  const r = px > 0 ? (py > 0 ? s.r[1] : s.r[2]) : (py > 0 ? s.r[0] : s.r[3]);
  const dx = Math.abs(px) - s.hx + r, dy = Math.abs(py) - s.hy + r;
  // hypot(max(dx,0), max(dy,0)) without Math.hypot (slow in the per-pixel loop): a root only where both are outside
  const ox = dx > 0 ? dx : 0, oy = dy > 0 ? dy : 0, m = dx > dy ? dx : dy;
  return -((m < 0 ? m : 0) + (ox > 0 && oy > 0 ? Math.sqrt(ox * ox + oy * oy) : ox + oy) - r);
}

/** {adv, ops:[{op, box, id}], tf:{scale, rot, about:[x,y]}}: numbers resolved, a ref is followed. Throws on a bad glyph. */
export function glyphShapes(face, ch, env, depth = 0) {
  const g = face.glyphs[ch];
  if (!g) throw new ExprError("no glyph '" + ch + "'");
  if ("ref" in g) {
    if (depth > 4) throw new ExprError("ref loop at " + ch);
    const src = glyphShapes(face, g.ref, env, depth + 1);
    if (src.tf.scale !== 1 || src.tf.rot) throw new ExprError("a ref of a ref cannot be turned again: " + ch);
    const s = evaluate("scale" in g ? g.scale : 1, env);
    return {
      adv: "adv" in g ? evaluate(g.adv, env) : src.adv * s, ops: src.ops,
      tf: { scale: s, rot: evaluate("rot" in g ? g.rot : 0, env), about: [src.adv / 2, ("C" in env ? env.C : 0.72) / 2] },
    };
  }
  return { adv: evaluate(g.adv, env), ops: g.ops.map(([op, b]) => ({ op, box: resolveBox(b, env), id: b.id })), tf: { scale: 1, rot: 0, about: [0, 0] } };
}

/** A function (x, y) -> signed distance of the glyph (positive inside), same maths as construct.field. Throws if the glyph is bad.
 *  The box maths of sdBox is written out in the loop on flat arrays: this is the per-pixel path of every canvas in the lab. */
export function makeSampler(face, ch, env) {
  const sh = glyphShapes(face, ch, env);
  const { scale: sc, rot } = sh.tf;
  const turn = sc !== 1 || rot;
  const [ax, ay] = sh.tf.about;
  const a = -rot * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
  const n = sh.ops.length;
  const K = new Uint8Array(n), CX = new Float64Array(n), CY = new Float64Array(n), HX = new Float64Array(n), HY = new Float64Array(n);
  const R = new Float64Array(n * 4), CA = new Float64Array(n), SA = new Float64Array(n), TURN = new Uint8Array(n);
  const POLY = sh.ops.map((o) => o.box.poly || null), PR = sh.ops.map((o) => o.box.pr || 0);
  sh.ops.forEach((o, i) => {
    const b = o.box;
    K[i] = o.op === "add" ? 0 : o.op === "sub" ? 1 : 2;
    CX[i] = b.cx; CY[i] = b.cy; HX[i] = b.hx; HY[i] = b.hy; TURN[i] = b.rot ? 1 : 0; CA[i] = b._c; SA[i] = b._s;
    R.set(b.r, i * 4);
  });
  const f = (X, Y) => {
    let x = X, y = Y;
    if (turn) {
      x = X / sc; y = Y / sc;
      if (rot) { const ux = c * (x - ax) - sn * (y - ay) + ax; y = sn * (x - ax) + c * (y - ay) + ay; x = ux; }
    }
    let v = -9;
    for (let i = 0; i < n; i++) {
      if (POLY[i]) {
        const dp = sdPoly(x, y, POLY[i]) + PR[i], kp = K[i];
        v = kp === 0 ? (dp > v ? dp : v) : kp === 1 ? (-dp < v ? -dp : v) : (dp < v ? dp : v);
        continue;
      }
      let px = x - CX[i], py = y - CY[i];
      if (TURN[i] === 1) { const qx = CA[i] * px - SA[i] * py; py = SA[i] * px + CA[i] * py; px = qx; }
      const r = px > 0 ? (py > 0 ? R[i * 4 + 1] : R[i * 4 + 2]) : (py > 0 ? R[i * 4] : R[i * 4 + 3]);
      const dx = (px < 0 ? -px : px) - HX[i] + r, dy = (py < 0 ? -py : py) - HY[i] + r;
      const ox = dx > 0 ? dx : 0, oy = dy > 0 ? dy : 0, m = dx > dy ? dx : dy;
      const d = -((m < 0 ? m : 0) + (ox > 0 && oy > 0 ? Math.sqrt(ox * ox + oy * oy) : ox + oy) - r);
      const k = K[i];
      v = k === 0 ? (d > v ? d : v) : k === 1 ? (-d < v ? -d : v) : (d < v ? d : v);
    }
    return v * sc;
  };
  f.shape = sh;
  return f;
}

export const field = (face, ch, env, x, y) => makeSampler(face, ch, env)(x, y);

/** (x0, y0, x1, y1) of the ink of a glyph (em), from its add boxes. */
export function bounds(face, ch, env) {
  const sh = glyphShapes(face, ch, env);
  const xs = [0], ys = [0];
  for (const { op, box: b } of sh.ops) {
    if (op !== "add") continue;
    if (b.poly) { for (const [px, py] of b.poly) { xs.push(px - b.pr, px + b.pr); ys.push(py - b.pr, py + b.pr); } continue; }
    const a = b.rot * Math.PI / 180;
    const ex = Math.abs(b.hx * Math.cos(a)) + Math.abs(b.hy * Math.sin(a));
    const ey = Math.abs(b.hx * Math.sin(a)) + Math.abs(b.hy * Math.cos(a));
    xs.push(b.cx - ex, b.cx + ex); ys.push(b.cy - ey, b.cy + ey);
  }
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (sh.tf.rot) {
    const [ax, ay] = sh.tf.about;
    const a = sh.tf.rot * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
    const pts = [[x0, y0], [x0, y1], [x1, y0], [x1, y1]].map(([px, py]) => [ax + c * (px - ax) - sn * (py - ay), ay + sn * (px - ax) + c * (py - ay)]);
    x0 = Math.min(...pts.map((p) => p[0])); x1 = Math.max(...pts.map((p) => p[0]));
    y0 = Math.min(...pts.map((p) => p[1])); y1 = Math.max(...pts.map((p) => p[1]));
  }
  const s = sh.tf.scale;
  return [x0 * s, y0 * s, x1 * s, y1 * s];
}

// ---------------------------------------------------------------- bindings
const BOX_KEYS = ["box", "c", "h", "r", "poly"];

/** construct.bindings(): {param: [[glyph, box id (or op), key]]} for the box fields of every non-ref glyph. */
export function bindings(face) {
  const names = new Set(Object.keys(face.params));
  const out = Object.fromEntries([...names].map((k) => [k, []]));
  for (const [ch, g] of Object.entries(face.glyphs)) {
    if ("ref" in g) continue;
    for (const [op, b] of g.ops) for (const key of BOX_KEYS) {
      const v = b[key];
      for (const e of (Array.isArray(v) ? v : [v]).flat()) if (typeof e === "string") for (const n of exprNames(e)) if (names.has(n)) out[n].push([ch, "id" in b ? b.id : op, key]);
    }
  }
  return out;
}

/** The editor's fuller version: every expression of the face, including rot, adv and ref scale/rot (bindings() skips those).
 *  {param: [{glyph, bi (op index, -1 for the glyph itself), id, key, i (element, -1 = the whole field)}]} */
export function usage(face) {
  const names = new Set(Object.keys(face.params));
  const out = Object.fromEntries([...names].map((k) => [k, []]));
  const add = (e, rec) => { if (typeof e === "string") for (const n of exprNames(e)) if (names.has(n)) out[n].push({ ...rec }); };
  for (const [ch, g] of Object.entries(face.glyphs)) {
    add(g.adv, { glyph: ch, bi: -1, id: "", key: "adv", i: -1 });
    if ("ref" in g) { add(g.scale, { glyph: ch, bi: -1, id: "", key: "scale", i: -1 }); add(g.rot, { glyph: ch, bi: -1, id: "", key: "rot", i: -1 }); continue; }
    g.ops.forEach(([op, b], bi) => {
      const id = b.id || op;
      for (const key of BOX_KEYS) {
        const v = b[key];
        if (Array.isArray(v)) v.flat().forEach((e, i) => add(e, { glyph: ch, bi, id, key, i }));
        else add(v, { glyph: ch, bi, id, key, i: -1 });
      }
      add(b.rot, { glyph: ch, bi, id, key: "rot", i: -1 });
    });
  }
  return out;
}

/** Rewrite every expression of the face: param `from` becomes `to`. Returns the number of fields changed. */
export function renameParam(face, from, to) {
  let n = 0;
  const fix = (e) => { const r = renameInExpr(e, from, to); if (r !== e) n++; return r; };
  for (const g of Object.values(face.glyphs)) {
    for (const k of ["adv", "scale", "rot"]) if (typeof g[k] === "string") g[k] = fix(g[k]);
    if (!g.ops) continue;
    for (const [, b] of g.ops) {
      for (const key of ["box", "c", "h", "r", "poly"]) {
        if (key === "poly" && Array.isArray(b.poly)) b.poly = b.poly.map((v) => v.map(fix));
        else if (Array.isArray(b[key])) b[key] = b[key].map(fix);
        else if (typeof b[key] === "string") b[key] = fix(b[key]);
      }
      if (typeof b.rot === "string") b.rot = fix(b.rot);
    }
  }
  const P = {};
  for (const [k, v] of Object.entries(face.params)) P[k === from ? to : k] = v;
  face.params = P;
  for (const pr of Object.values(face.presets || {})) if (from in pr) { pr[to] = pr[from]; delete pr[from]; n++; }
  return n;
}

// ---------------------------------------------------------------- geometry for the editor
const RAD = Math.PI / 180;
/** local (relative to the box centre, y up, before the turn) -> world */
export function boxLocalToWorld(s, lx, ly) {
  const a = s.rot * RAD, c = Math.cos(a), sn = Math.sin(a);
  return [s.cx + c * lx - sn * ly, s.cy + sn * lx + c * ly];
}
export function boxWorldToLocal(s, x, y) {
  const a = -s.rot * RAD, c = Math.cos(a), sn = Math.sin(a), px = x - s.cx, py = y - s.cy;
  return [c * px - sn * py, sn * px + c * py];
}
export function boxCorners(s) {
  return { tl: boxLocalToWorld(s, -s.hx, s.hy), tr: boxLocalToWorld(s, s.hx, s.hy), br: boxLocalToWorld(s, s.hx, -s.hy), bl: boxLocalToWorld(s, -s.hx, -s.hy) };
}
export const CORNERS = ["tl", "tr", "br", "bl"];
export const CORNER_NAMES = { tl: "top left", tr: "top right", br: "bottom right", bl: "bottom left" };
/** Which stored field (0..3 of box:[x0,y0,x1,y1]) is the left / right / bottom / top edge. */
export function edgeField(vals, side) {
  const [x0, y0, x1, y1] = vals;
  switch (side) {
    case "L": return x0 <= x1 ? 0 : 2;
    case "R": return x0 <= x1 ? 2 : 0;
    case "B": return y0 <= y1 ? 1 : 3;
    default: return y0 <= y1 ? 3 : 1;
  }
}
/** Nearest point of the segment a-b to p: {d, t, x, y}. For hit tests and for inserting a polygon vertex. */
export function segPoint(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-12;
  let t = ((px - ax) * dx + (py - ay) * dy) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + t * dx, y = ay + t * dy;
  return { d: Math.hypot(px - x, py - y), t, x, y };
}
/** The inverse of edgeField: which side (L R B T) the stored field f is. */
export function fieldSide(vals, f) {
  const sides = f % 2 === 0 ? ["L", "R"] : ["B", "T"];
  return sides.find((s) => edgeField(vals, s) === f);
}

/** The value box[f] must take so that edge f lies on world point W; vals = the four numbers, rot in degrees.
 *  Solves it exactly: the turn is about the box centre, which moves when an edge moves. */
export function edgeFromPointer(vals, f, rot, W) {
  const [x0, y0, x1, y1] = vals;
  const a = rot * RAD, ca = Math.cos(a), sa = Math.sin(a);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  if (f % 2 === 0) {                      // an x edge: normal n = R(1,0)
    const nx = ca, ny = sa, other = f === 0 ? x1 : x0;
    if (1 + nx < 0.05) return null;
    return (nx * W[0] + ny * (W[1] - cy) - other * (nx - 1) / 2) * 2 / (1 + nx);
  }
  const mx = -sa, my = ca, other = f === 1 ? y1 : y0;   // a y edge: normal m = R(0,1)
  if (1 + my < 0.05) return null;
  return (my * W[1] + mx * (W[0] - cx) - other * (my - 1) / 2) * 2 / (1 + my);
}

/** world point of edge f (its midpoint) for the four numbers + rot, to check edgeFromPointer. */
export function edgeMid(vals, f, rot) {
  const [x0, y0, x1, y1] = vals;
  const s = { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, rot };
  if (f % 2 === 0) return boxLocalToWorld(s, (vals[f] - s.cx), 0);
  return boxLocalToWorld(s, 0, (vals[f] - s.cy));
}

// ---------------------------------------------------------------- expression suggestions (a dragged edge -> "s + g")
export const fmt = (n) => { const t = (+n).toFixed(4).replace(/\.?0+$/, ""); return t === "-0" || t === "" ? "0" : t; };
const simple = (e) => /^[A-Za-z_][A-Za-z0-9_]*$|^\d*\.?\d+$/.test(e.trim());
const wrap = (e) => (simple(e) ? e.trim() : "(" + e.trim() + ")");
export function offsetExpr(base, off) {
  if (Math.abs(off) < 0.0005) return base.trim();
  return wrap(base) + (off < 0 ? " - " : " + ") + fmt(Math.abs(off));
}
/** Expressions that land on value v: single params, p+q, p-q, 2*p, an edge E, E+p, E-p. cands = [{label, expr}] of known edges.
 *  Returns [{expr, value, label?}] sorted by simplicity. */
export function suggest(v, env, cands, tol = 0.0015, max = 8) {
  const out = [];
  const seen = new Set();
  const push = (expr, label) => {
    if (seen.has(expr)) return;
    try { const val = evaluate(expr, env); if (Math.abs(val - v) <= tol) { seen.add(expr); out.push({ expr, value: val, label }); } } catch (e) { /* skip */ }
  };
  const P = Object.keys(env);
  for (const p of P) push(p);
  for (const p of P) { push("2*" + p); push(p + " / 2"); }
  for (const c of cands) {
    push(wrap(c.expr), c.label);
    for (const p of P) { push(wrap(c.expr) + " + " + p, c.label); push(wrap(c.expr) + " - " + p, c.label); }
  }
  for (const p of P) for (const q of P) if (p !== q) { push(p + " + " + q); push(p + " - " + q); }
  out.sort((a, b) => a.expr.length - b.expr.length);
  return out.slice(0, max);
}

// ---------------------------------------------------------------- misc
export function uniqueId(base, taken) {
  const t = new Set(taken);
  if (!t.has(base)) return base;
  const m = /^(.*?)(\d+)$/.exec(base);
  const stem = m ? m[1] : base + "_";
  for (let n = m ? +m[2] + 1 : 2; ; n++) if (!t.has(stem + n)) return stem + n;
}

/** Default preset overrides from the face: thin counter / open take 10% / 60% of the range of g and ap. */
export function defaultPresets(face) {
  const at = (k, t) => { const p = face.params[k]; return p ? +(p.min + (p.max - p.min) * t).toFixed(4) : undefined; };
  const mk = (t) => { const o = {}; for (const k of ["g", "ap"]) { const v = at(k, t); if (v !== undefined) o[k] = v; } return o; };
  return { "thin counter": mk(0.1), "default": {}, "open": mk(0.6) };
}

/** Glyph keys in a calm order: capitals, lowercase, digits, the rest. */
export function glyphOrder(face) {
  const rank = (c) => (/[A-Z]/.test(c) ? 0 : /[a-z]/.test(c) ? 1 : /[0-9]/.test(c) ? 2 : 3);
  return Object.keys(face.glyphs).sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}
