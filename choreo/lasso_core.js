// Lasso core: the geometry behind the draw tool. Pure functions, no DOM, no fs: runs in the browser and in node.
// viewer/lasso_core.py is its twin; out/lasso_vectors.json is the frozen test set both must pass (out/lasso_core_test.*).
// Spec: mv/DESIGN.md section 2, mv/LASSO_API.md (agent how-to).
//
// Conventions: metres, y up, camera looks along +fwd; screen px has y down, origin top left; plane = { p : normal . p = offset }.
// Frustum planes are [nx, ny, nz, d] with the normal pointing in: a point is inside when n . p + d >= 0.
// Refs are the choreo_core refs (joint:hero.head, perf:hero, ref:<fixture id>, fx:<segment id>, pt:3, key:joint:7, cue:2).
// A scene is { t, items(t) -> [Item] }; Item = { ref, kind: joint|bone|fixture|point|mark, who, id, pos, radius?, seg?, lamp?, lit?, idx? }.

export const SCHEMA = "lasso.v1";
export const ROLES = ["depth", "height", "length"];
export const DEFAULT_KINDS = ["performer", "joint", "fixture", "point", "mark"];
export const AXN = ["x", "y", "z"];
export const R = { bone: 0.06, joint: 0.05, head: 0.11, lamp: 0.15, beam: 0.03, point: 0.1, beamCap: 60 };

// ---------------------------------------------------------------- small vector helpers
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = len(a); return l < 1e-12 ? [0, 0, 0] : mul(a, 1 / l); };
const axisVec = (k) => [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0];
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const half = (x, k) => Math.floor(x * k + 0.5) / k;
export function roundDeep(x, dp = 4) {                 // for output and storage only; the core never rounds
  const k = 10 ** dp;
  if (typeof x === "number") return Number.isFinite(x) ? half(x, k) + 0 : null;
  if (Array.isArray(x)) return x.map((v) => roundDeep(v, dp));
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([key, v]) => [key, roundDeep(v, dp)]));
  return x;
}
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------- 2D helpers (screen space and plane space)
const d2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function pointInPoly(poly, p) {                         // even-odd
  let ins = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
function distPointSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  if (l2 < 1e-18) return d2(p, a);
  const u = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2, 0, 1);
  return Math.hypot(p[0] - a[0] - u * dx, p[1] - a[1] - u * dy);
}
const orient = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
function segsCross(a, b, c, d) {
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  return ((o1 > 0) !== (o2 > 0) && o1 !== 0 && o2 !== 0 && (o3 > 0) !== (o4 > 0) && o3 !== 0 && o4 !== 0);
}
function distSegSeg(a, b, c, d) {
  if (segsCross(a, b, c, d)) return 0;
  return Math.min(distPointSeg(a, c, d), distPointSeg(b, c, d), distPointSeg(c, a, b), distPointSeg(d, a, b));
}
function distToPolyline(poly, p, closed) {              // distance to the outline (closed adds the closing edge)
  const n = poly.length;
  if (n === 0) return Infinity;
  if (n === 1) return d2(p, poly[0]);
  let best = Infinity;
  for (let i = 0; i < (closed ? n : n - 1); i++) best = Math.min(best, distPointSeg(p, poly[i], poly[(i + 1) % n]));
  return best;
}
const shoelace = (poly) => { let s = 0; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };

// ---------------------------------------------------------------- camera
function frustumOf(c) {
  const hw = c.w / 2, hh = c.h / 2, F = c.focal_px, e = c.eye;
  const mk = (n) => { const u = unit(n); return [u[0], u[1], u[2], -dot(u, e)]; };
  const planes = [
    mk(add(mul(c.right, F), mul(c.fwd, hw))), mk(add(mul(c.right, -F), mul(c.fwd, hw))),
    mk(add(mul(c.up, F), mul(c.fwd, hh))), mk(add(mul(c.up, -F), mul(c.fwd, hh))),
    [c.fwd[0], c.fwd[1], c.fwd[2], -dot(c.fwd, e) - c.near], [-c.fwd[0], -c.fwd[1], -c.fwd[2], dot(c.fwd, e) + c.far]];
  const corners = [];
  for (const d of [c.near, c.far]) {
    const x = (d * hw) / F, y = (d * hh) / F, mid = add(e, mul(c.fwd, d));
    for (const [sx, sy] of [[-1, 1], [1, 1], [1, -1], [-1, -1]]) corners.push(add(mid, add(mul(c.right, sx * x), mul(c.up, sy * y))));
  }
  return { planes, corners };                           // planes: left right bottom top near far; corners: near TL TR BR BL, far TL TR BR BL
}
// spec: { eye, at | fwd, fov_deg, w, h, near, far, t, mode } or a full block (right / up / fwd present: used as given)
export function makeCamera(s) {
  const eye = s.eye.slice(), w = s.w ?? 1440, h = s.h ?? 900, fov = s.fov_deg ?? 40;
  let f, r, u;
  if (s.right && s.up && s.fwd) { f = unit(s.fwd); r = unit(s.right); u = unit(s.up); }
  else {
    f = s.fwd ? unit(s.fwd) : unit(sub(s.at ?? [0, 0, 0], eye));
    r = cross(f, [0, 1, 0]);
    r = len(r) < 1e-5 ? [1, 0, 0] : unit(r);
    u = cross(r, f);
  }
  const cam = { mode: s.mode ?? "orbit", eye, right: r, up: u, fwd: f, fov_deg: fov, focal_px: (0.5 * h) / Math.tan((fov * Math.PI) / 360),
    aspect: w / h, near: s.near ?? 0.1, far: s.far ?? 400, t: s.t ?? 0, w, h,
    target: s.target ? s.target.slice() : s.at ? s.at.slice() : add(eye, mul(f, s.dist ?? 10)) };
  cam.frustum = frustumOf(cam);
  return cam;
}
export const asCamera = (c) => (c && c.frustum && c.focal_px ? c : makeCamera(c));
// the editor's orbit camera: pivot, yaw, pitch, distance
export function orbitCamera(s) {
  const yaw = s.yaw ?? 0, pitch = s.pitch ?? 0.12, dist = s.dist ?? 14, pv = s.pivot ?? [0, 1.5, 0], cp = Math.cos(pitch);
  const eye = add(pv, mul([Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp], dist));
  return makeCamera({ ...s, eye, at: pv });
}
export function viewOf(cam, p) { const d = sub(p, cam.eye); return [dot(d, cam.right), dot(d, cam.up), dot(d, cam.fwd)]; }
const toScreen = (cam, v) => [cam.w / 2 + (v[0] * cam.focal_px) / v[2], cam.h / 2 - (v[1] * cam.focal_px) / v[2]];
export function projectPoint(cam, p) {                  // [x, y, depth] or null behind the near plane
  const v = viewOf(cam, p);
  return v[2] < cam.near ? null : [...toScreen(cam, v), v[2]];
}
export function rayThrough(cam, px) {
  return unit(sub(add(mul(cam.fwd, cam.focal_px), mul(cam.right, px[0] - cam.w / 2)), mul(cam.up, px[1] - cam.h / 2)));
}
function clipSeg(cam, a, b) {                           // view-space ends of a segment clipped at the near plane, or null
  let va = viewOf(cam, a), vb = viewOf(cam, b);
  if (va[2] < cam.near && vb[2] < cam.near) return null;
  if (va[2] < cam.near) va = add(va, mul(sub(vb, va), (cam.near - va[2]) / (vb[2] - va[2])));
  if (vb[2] < cam.near) vb = add(vb, mul(sub(va, vb), (cam.near - vb[2]) / (va[2] - vb[2])));
  return [va, vb];
}
export const inFrustum = (cam, p) => cam.frustum.planes.every((q) => q[0] * p[0] + q[1] * p[1] + q[2] * p[2] + q[3] >= -1e-9);

// ---------------------------------------------------------------- plane
const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
// the role -> world axis index map from the camera's look vector (depth = fwd, height = up, length = right); always three distinct axes
export function snapRoles(cam) {
  const D = [cam.fwd, cam.up, cam.right];
  let best = PERMS[0], bs = -1;
  for (const p of PERMS) { const s = Math.abs(D[0][p[0]]) + Math.abs(D[1][p[1]]) + Math.abs(D[2][p[2]]); if (s > bs + 1e-9) { bs = s; best = p; } }
  return { depth: best[0], height: best[1], length: best[2] };
}
const COS1 = Math.cos(Math.PI / 180);
export function nearAxis(n) { for (let k = 0; k < 3; k++) if (Math.abs(n[k]) >= COS1) return AXN[k]; return null; }
export const nextRole = (role, step = 1) => ROLES[(Math.max(0, ROLES.indexOf(role)) + step + 30) % 3];
// an orthonormal frame in the plane: e2 is "up" in the plane (world up, or -z on a floor plane), e1 = e2 x n
export function planeFrame(n) {
  const ref = Math.abs(n[1]) < 0.99 ? [0, 1, 0] : [0, 0, -1];
  const e2 = unit(sub(ref, mul(n, dot(ref, n)))), e1 = cross(e2, n);
  return { n, e1, e2 };
}
// spec: { mode: view|world|custom, role, axis, normal, offset, origin, snap, locked, frozen, extent }
export function resolvePlane(camera, spec = {}) {
  const cam = asCamera(camera), basis = { fwd: cam.fwd, right: cam.right, up: cam.up };
  const mode = spec.mode ?? "view", frozen = spec.locked && spec.frozen ? spec.frozen : null;
  let normal, role, axis, b = basis;
  if (frozen) { normal = unit(frozen.normal); role = frozen.role ?? "free"; axis = frozen.axis ?? nearAxis(normal); b = frozen.basis ?? basis; }
  else if (mode === "custom") { normal = unit(spec.normal ?? cam.fwd); role = "free"; axis = nearAxis(normal); }
  else {
    const roles = snapRoles(cam);
    if (mode === "world") { axis = spec.axis ?? "y"; const k = AXN.indexOf(axis); normal = axisVec(k); role = ROLES.find((q) => roles[q] === k) ?? "free"; }
    else {
      role = ROLES.includes(spec.role) ? spec.role : "depth";
      if (spec.snap === false) { normal = role === "depth" ? cam.fwd.slice() : role === "height" ? cam.up.slice() : cam.right.slice(); axis = nearAxis(normal); }
      else { const k = roles[role]; normal = axisVec(k); axis = AXN[k]; }
    }
  }
  const o0 = spec.origin ?? cam.target ?? [0, 0, 0], offset = spec.offset ?? dot(normal, o0);
  const origin = sub(o0, mul(normal, dot(normal, o0) - offset));
  const ex = spec.extent && Number.isFinite(spec.extent.min) && Number.isFinite(spec.extent.max)
    ? { min: Math.min(spec.extent.min, spec.extent.max), max: Math.max(spec.extent.min, spec.extent.max) } : null;
  return { mode, role, locked: !!spec.locked, normal, offset, origin, axis, basis: b, extent: ex };
}
// lock: the plane as resolved now stays, whatever the camera does afterwards
export function freezePlane(camera, spec = {}) {
  const p = resolvePlane(camera, { ...spec, locked: false });
  return { ...spec, locked: true, offset: p.offset, origin: p.origin, frozen: { normal: p.normal, axis: p.axis, role: p.role, basis: p.basis } };
}
export function unprojectToPlane(camera, plane, px) {
  const cam = asCamera(camera), d = rayThrough(cam, px), den = dot(plane.normal, d);
  if (Math.abs(den) < 1e-9) return null;
  const t = (plane.offset - dot(plane.normal, cam.eye)) / den;
  return t > 0 && t < 1e5 ? add(cam.eye, mul(d, t)) : null;
}

// the plane that best fits some points (least squares: the smallest axis of their spread); the normal's largest component is positive.
// null when there are fewer than 3 points or they lie on a line.
export function fitPlane(points) {
  const n = points.length;
  if (n < 3) return null;
  const c = mul(points.reduce(add, [0, 0, 0]), 1 / n), A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of points) { const d = sub(p, c); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A[i][j] += d[i] * d[j]; }
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 60; sweep++) {                 // Jacobi rotations on the symmetric 3 x 3
    let p0 = 0, q0 = 1, big = Math.abs(A[0][1]);
    if (Math.abs(A[0][2]) > big) { p0 = 0; q0 = 2; big = Math.abs(A[0][2]); }
    if (Math.abs(A[1][2]) > big) { p0 = 1; q0 = 2; big = Math.abs(A[1][2]); }
    if (big < 1e-15) break;
    const th = (A[q0][q0] - A[p0][p0]) / (2 * A[p0][q0]), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), cs = 1 / Math.sqrt(t * t + 1), sn = t * cs;
    for (let k = 0; k < 3; k++) { const akp = A[k][p0], akq = A[k][q0]; A[k][p0] = cs * akp - sn * akq; A[k][q0] = sn * akp + cs * akq; }
    for (let k = 0; k < 3; k++) { const apk = A[p0][k], aqk = A[q0][k]; A[p0][k] = cs * apk - sn * aqk; A[q0][k] = sn * apk + cs * aqk; }
    for (let k = 0; k < 3; k++) { const vkp = V[k][p0], vkq = V[k][q0]; V[k][p0] = cs * vkp - sn * vkq; V[k][q0] = sn * vkp + cs * vkq; }
  }
  const ev = [A[0][0], A[1][1], A[2][2]], order = [0, 1, 2].sort((a, b) => ev[a] - ev[b] || a - b);
  if (!(ev[order[1]] > 1e-12 * Math.max(1, ev[order[2]]))) return null;
  let nrm = unit([V[0][order[0]], V[1][order[0]], V[2][order[0]]]);
  let big = 0;
  for (let k = 1; k < 3; k++) if (Math.abs(nrm[k]) > Math.abs(nrm[big]) + 1e-12) big = k;
  if (nrm[big] < 0) nrm = mul(nrm, -1);
  return { normal: nrm, origin: c, offset: dot(nrm, c), rms_m: Math.sqrt(Math.max(0, ev[order[0]]) / n) };
}

// ---------------------------------------------------------------- strokes
// Ramer-Douglas-Peucker (iterative); closed keeps the ring
export function simplify(pts, eps = 1.2) {
  if (pts.length < 3) return pts.map((p) => [p[0], p[1]]);
  const keep = new Uint8Array(pts.length), stack = [[0, pts.length - 1]];
  keep[0] = keep[pts.length - 1] = 1;
  while (stack.length) {
    const [a, b] = stack.pop();
    let m = -1, md = eps;
    for (let i = a + 1; i < b; i++) { const d = distPointSeg(pts[i], pts[a], pts[b]); if (d > md) { md = d; m = i; } }
    if (m >= 0) { keep[m] = 1; stack.push([a, m], [m, b]); }
  }
  return pts.filter((_, i) => keep[i]).map((p) => [p[0], p[1]]);
}
export const isClosed = (s) => s.closed ?? ["lasso", "rect", "ellipse"].includes(s.kind);
// the polygon a stroke stands for: rect and ellipse are stored as two corners (a polygon of 4 / 48 points is taken as it is)
export function strokeOutline(s) {
  const p = s.px ?? [];
  if (s.kind === "rect" && p.length === 2) return [[p[0][0], p[0][1]], [p[1][0], p[0][1]], [p[1][0], p[1][1]], [p[0][0], p[1][1]]];
  if (s.kind === "ellipse" && p.length === 2) {
    const cx = (p[0][0] + p[1][0]) / 2, cy = (p[0][1] + p[1][1]) / 2, rx = Math.abs(p[1][0] - p[0][0]) / 2, ry = Math.abs(p[1][1] - p[0][1]) / 2, out = [];
    for (let i = 0; i < 48; i++) { const a = (2 * Math.PI * i) / 48; out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]); }
    return out;
  }
  return p.map((q) => [q[0], q[1]]);
}
const bbox2 = (pts) => (pts.length ? [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))] : [0, 0, 0, 0]);
function worldOf(plane, poly3, closed) {                // the stroke's shape on the plane, in metres
  const ok = poly3.length > 0 && poly3.every(Boolean);
  const pts = poly3.filter(Boolean);
  const out = { px: poly3, bbox: null, centroid: null, length_m: null, area_m2: null };
  if (!pts.length) return out;
  out.bbox = [0, 1, 2].map((a) => Math.min(...pts.map((p) => p[a]))).concat([0, 1, 2].map((a) => Math.max(...pts.map((p) => p[a]))));
  let c = mul(pts.reduce(add, [0, 0, 0]), 1 / pts.length);
  if (ok) {
    let l = 0;
    for (let i = 0; i < (closed ? pts.length : pts.length - 1); i++) l += len(sub(pts[(i + 1) % pts.length], pts[i]));
    out.length_m = l;
    if (closed && pts.length >= 3) {
      const f = planeFrame(plane.normal), q = pts.map((p) => [dot(p, f.e1), dot(p, f.e2)]), A = shoelace(q);
      out.area_m2 = Math.abs(A);
      if (Math.abs(A) > 1e-12) {                          // the area centroid, not the vertex mean
        let cx = 0, cy = 0;
        for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length], k = a[0] * b[1] - b[0] * a[1]; cx += (a[0] + b[0]) * k; cy += (a[1] + b[1]) * k; }
        const w = dot(pts[0], plane.normal);
        c = add(add(mul(f.e1, cx / (6 * A)), mul(f.e2, cy / (6 * A))), mul(plane.normal, w));
      }
    }
  }
  out.centroid = c;
  return out;
}
export function makePayload(stroke, camera, planeSpec, scene = null, o = {}) {
  const cam = asCamera(camera), plane = resolvePlane(cam, planeSpec ?? {});
  const poly = strokeOutline(stroke), closed = isClosed(stroke) && poly.length >= 3, w = cam.w, h = cam.h;
  const world = worldOf(plane, poly.map((p) => unprojectToPlane(cam, plane, p)), closed);
  let len_px = 0;
  for (let i = 0; i < (closed ? poly.length : poly.length - 1); i++) len_px += d2(poly[i], poly[(i + 1) % poly.length]);
  const p = { schema: SCHEMA, id: stroke.id ?? "s0", kind: stroke.kind ?? "lasso", closed, source: stroke.source ?? o.source ?? "user",
    t: stroke.t ?? o.t ?? cam.t, bar: stroke.bar ?? o.bar ?? null, show: stroke.show ?? o.show ?? null,
    screen: { w, h, px: poly, uv: poly.map((q) => [q[0] / w, q[1] / h]), bbox: bbox2(poly), area_px: closed ? Math.abs(shoelace(poly)) : 0, len_px },
    camera: cam, plane, world, under: { radius_px: o.radius_px ?? 14, inside: [], near: [], counts: zeroCounts(), near_counts: zeroCounts() }, view_hits: [] };
  if (scene && o.hits !== false) fillHits(p, scene, o);
  return p;
}
const zeroCounts = (kinds = DEFAULT_KINDS) => Object.fromEntries(kinds.map((k) => [k, 0]));
function countOf(hits, kinds) { const c = zeroCounts(kinds); for (const h of hits) c[h.kind] = (c[h.kind] ?? 0) + 1; return c; }
function fillHits(p, scene, o = {}) {
  const radius = o.radius_px ?? p.under.radius_px ?? 14, limit = o.limit ?? 500, all = collect(p, scene, { ...o, radius });
  const kinds = o.kinds ?? DEFAULT_KINDS, ins = all.filter((h) => h.inside), nr = all.filter((h) => !h.inside && h.d_px <= radius);
  p.under = { radius_px: radius, inside: ins.slice(0, limit), near: nr.slice(0, limit), counts: countOf(ins, kinds), near_counts: countOf(nr, kinds) };
  if (ins.length > limit || nr.length > limit) p.under.truncated = { inside: Math.max(0, ins.length - limit), near: Math.max(0, nr.length - limit) };
  p.view_hits = ins.concat(nr).filter((h) => viewVisible(p, h)).slice(0, limit);
  return p;
}
// a hit counts as in view when it is inside the frustum and on the camera's side of the plane (or inside the volume)
function viewVisible(p, h) {
  const cam = asCamera(p.camera), pl = p.plane;
  if (!inFrustum(cam, h.pos)) return false;
  const s = dot(pl.normal, h.pos), ex = pl.extent;
  if (ex) return s >= ex.min - 1e-9 && s <= ex.max + 1e-9;
  const side = (s - pl.offset) * (dot(pl.normal, cam.eye) - pl.offset);
  return side >= -1e-9;
}
// a payload as the editor stores it: no hits, no frustum, no world px (all rebuilt by hydrate)
export function compact(p) {
  const { frustum, ...cam } = asCamera(p.camera);
  void frustum;
  return roundDeep({ schema: SCHEMA, id: p.id, kind: p.kind, closed: p.closed, source: p.source, t: p.t, bar: p.bar, show: p.show,
    screen: { w: p.screen.w, h: p.screen.h, px: p.screen.px }, camera: cam, plane: p.plane,
    summary: { inside: p.under.counts, near: p.under.near_counts, radius_px: p.under.radius_px } }, 4);
}
// a stored record, or a bare { camera, plane, screen } query, back into a full payload (no hits unless a scene is given)
export function hydrate(rec, scene = null, o = {}) {
  const cam = asCamera(rec.camera), pl = rec.plane;
  const spec = { mode: pl.mode ?? "view", role: pl.role, axis: pl.axis, normal: pl.normal, offset: pl.offset, origin: pl.origin, extent: pl.extent, locked: true,
    frozen: { normal: pl.normal, axis: pl.axis, role: pl.role, basis: pl.basis } };
  const stroke = { id: rec.id, kind: rec.kind, closed: rec.closed, source: rec.source, t: rec.t, bar: rec.bar, show: rec.show, px: rec.screen.px };
  const p = makePayload(stroke, cam, spec, scene, { radius_px: rec.summary?.radius_px ?? rec.under?.radius_px, ...o });
  p.plane.locked = !!pl.locked;
  return p;
}

// ---------------------------------------------------------------- scene adapters
// src: { performers:[{id}], joints:[name], bones:[[a,b]], fixtures:[{id,group,kind}], joint(p,j,t)->[x,y,z]|null,
//        fixturesAt(t)->(i,field)=>number | null, points:[{id,name,x,y,z}], marks:[{ref,who,id,pos}] }   (fixture fields: origin, aim, length, r g b)
export function itemsFrom(src, t, o = {}) {
  const items = [], P = src.performers.length, J = src.joints.length, cap = o.beamCap ?? R.beamCap;
  const pose = [];
  for (let p = 0; p < P; p++) pose.push(src.joints.map((_, j) => src.joint(p, j, t)));
  src.performers.forEach((per, p) => src.joints.forEach((name, j) => {
    const v = pose[p][j];
    if (v) items.push({ ref: `joint:${per.id}.${name}`, kind: "joint", who: per.id, id: name, pos: v, radius: name === "head" ? R.head : R.joint, idx: [p, j] });
  }));
  src.performers.forEach((per, p) => (src.bones || []).forEach(([a, b]) => {
    const va = pose[p][a], vb = pose[p][b];
    if (va && vb) items.push({ ref: `bone:${per.id}.${src.joints[a]}-${src.joints[b]}`, kind: "bone", who: per.id, id: `${src.joints[a]}-${src.joints[b]}`, pos: mul(add(va, vb), 0.5), seg: [va, vb], radius: R.bone });
  }));
  const fix = src.fixtures.length ? src.fixturesAt(t) : null;
  if (fix) src.fixtures.forEach((f, i) => {
    const x = fix(i, 0), y = fix(i, 1), z = fix(i, 2);
    if (Number.isNaN(x + y + z)) return;
    const lamp = !f.id.includes("#"), peak = Math.max(fix(i, 7), fix(i, 8), fix(i, 9)) || 0, lit = peak > 0.004;
    if (!lit && !lamp) return;
    const a = [x, y, z], L = Math.min(fix(i, 6), cap), b = [x + fix(i, 3) * L, y + fix(i, 4) * L, z + fix(i, 5) * L];
    const it = { ref: (lamp ? "ref:" : "fx:") + f.id, kind: "fixture", who: f.group || f.kind || "other", id: f.id, pos: lamp ? a : mul(add(a, b), 0.5), lamp, lit, idx: i };
    if (lit && !Number.isNaN(b[0] + b[1] + b[2])) it.seg = [a, b];
    if (lamp) it.radius = R.lamp;
    items.push(it);
  });
  for (const q of src.points || []) items.push({ ref: "pt:" + q.id, kind: "point", who: "", id: q.name ?? String(q.id), pos: [q.x, q.y, q.z], radius: R.point });
  for (const m of src.marks || []) items.push({ ref: m.ref, kind: "mark", who: m.who ?? "", id: m.id ?? m.ref, pos: m.pos });
  return items;
}
export const sceneFrom = (src, t = 0) => ({ t, items: (tt) => itemsFrom(src, tt ?? t) });
// frozen test scenes: { items: [...] } or { byTime: { "0": [...], "2.5": [...] } } (the nearest key at or before t)
export function staticScene(spec) {
  return { t: spec.t ?? 0, items: (t) => {
    if (spec.items) return spec.items;
    const keys = Object.keys(spec.byTime).map(Number).sort((a, b) => a - b);
    let pick = keys[0];
    for (const k of keys) if (k <= (t ?? 0) + 1e-9) pick = k;
    return spec.byTime[String(pick)] ?? spec.byTime[pick];
  } };
}

// ---------------------------------------------------------------- hits
function stats(items) { const m = new Map(); for (const it of items) if (it.kind === "joint") { const e = m.get(it.who) ?? { sum: [0, 0, 0], n: 0 }; e.sum = add(e.sum, it.pos); e.n++; m.set(it.who, e); } return m; }
function volumeOf(p) {                                  // the prism of an expanded stroke, in plane coordinates, or null
  const pl = p.plane;
  if (!pl.extent || !p.closed || !p.world || !p.world.px.length || !p.world.px.every(Boolean)) return null;
  const f = planeFrame(pl.normal);
  return { f, poly: p.world.px.map((q) => [dot(q, f.e1), dot(q, f.e2)]), lo: pl.extent.min, hi: pl.extent.max };
}
const inVolume = (V, x) => { const w = dot(V.f.n, x); return w >= V.lo - 1e-9 && w <= V.hi + 1e-9 && pointInPoly(V.poly, [dot(x, V.f.e1), dot(x, V.f.e2)]); };
function strokeDist(poly, closed, a, b) {         // [inside, distance px] of a screen point (b null) or segment against the stroke
  const n = poly.length;
  if (!n) return [false, Infinity];
  if (!b) {
    if (n === 1 || !closed) return [false, distToPolyline(poly, a, false)];
    if (pointInPoly(poly, a)) return [true, 0];
    return [false, distToPolyline(poly, a, true)];
  }
  if (n === 1) return [false, distPointSeg(poly[0], a, b)];
  if (closed && (pointInPoly(poly, a) || pointInPoly(poly, b))) return [true, 0];
  let best = Infinity;
  for (let i = 0; i < (closed ? n : n - 1); i++) best = Math.min(best, distSegSeg(a, b, poly[i], poly[(i + 1) % n]));
  return closed && best === 0 ? [true, 0] : [false, best];
}
// every item as a Hit with its distance to the stroke; the caller decides what is inside, near, or in range
function collect(p, scene, o = {}) {
  const cam = asCamera(p.camera), plane = p.plane, poly = o.poly ?? p.screen.px, closed = o.closed ?? p.closed;
  const t = o.t ?? p.t ?? scene.t ?? 0, items = scene.items(t), kinds = new Set(o.kinds ?? DEFAULT_KINDS);
  const V = o.poly ? null : volumeOf(p), per = stats(items), hits = [], perf = new Map();
  const want = (k) => kinds.has(k) || (k === "joint" && kinds.has("performer"));
  for (const it of items) {
    if (!want(it.kind)) continue;
    let px, depth, ins, d;
    const pv = viewOf(cam, it.pos);
    if (it.seg) {
      const c = clipSeg(cam, it.seg[0], it.seg[1]);
      if (!c) continue;
      const sa = toScreen(cam, c[0]), sb = toScreen(cam, c[1]);
      [ins, d] = strokeDist(poly, closed, sa, sb);
      px = pv[2] >= cam.near ? toScreen(cam, pv) : sa; depth = pv[2] >= cam.near ? pv[2] : c[0][2];
    } else {
      if (pv[2] < cam.near) continue;
      px = toScreen(cam, pv); depth = pv[2];
      [ins, d] = strokeDist(poly, closed, px, null);
    }
    if (V) {
      ins = false;
      if (it.seg) { for (let i = 0; i <= 32 && !ins; i++) ins = inVolume(V, add(it.seg[0], mul(sub(it.seg[1], it.seg[0]), i / 32))); }
      else ins = inVolume(V, it.pos);
      if (ins) d = 0;
    }
    const hit = { ref: it.ref, kind: it.kind, who: it.who ?? "", id: it.id, pos: it.pos, px, depth_m: depth, d_px: d, d_plane_m: dot(plane.normal, it.pos) - plane.offset, inside: ins };
    if (it.idx !== undefined) hit.idx = it.idx;
    if (it.kind === "joint" && kinds.has("performer")) { const e = perf.get(it.who) ?? { n: 0, ins: false, d: Infinity, depth: Infinity }; e.n++; e.ins = e.ins || ins; e.d = Math.min(e.d, d); e.depth = Math.min(e.depth, depth); perf.set(it.who, e); }
    if (kinds.has(it.kind)) hits.push(hit);
  }
  for (const [who, e] of perf) {
    const s = per.get(who), pos = mul(s.sum, 1 / s.n), pv = viewOf(cam, pos);
    hits.push({ ref: "perf:" + who, kind: "performer", who, id: who, pos, px: pv[2] >= cam.near ? toScreen(cam, pv) : null, depth_m: e.depth, d_px: e.d,
      d_plane_m: dot(plane.normal, pos) - plane.offset, inside: e.ins, n_joints: e.n });
  }
  if (kinds.has("floor") && !o.poly) {
    const fl = { normal: [0, 1, 0], offset: 0 }, w = poly.map((q) => unprojectToPlane(cam, fl, q));
    if (w.length && w.every(Boolean)) {
      const c = mul(w.reduce(add, [0, 0, 0]), 1 / w.length), pv = viewOf(cam, c);
      hits.push({ ref: "floor", kind: "floor", who: "", id: "floor", pos: c, px: pv[2] >= cam.near ? toScreen(cam, pv) : null, depth_m: pv[2], d_px: 0, d_plane_m: dot(plane.normal, c) - plane.offset, inside: true });
    }
  }
  const out = hits;
  out.sort((a, b) => (Math.abs(a.d_px - b.d_px) > 1e-9 ? a.d_px - b.d_px : Math.abs(a.depth_m - b.depth_m) > 1e-9 ? a.depth_m - b.depth_m : cmpStr(a.ref, b.ref)));
  return out;
}
// n and counts are of everything found; the list is cut at limit (default 500) and says how many more there were
const withCounts = (hits, kinds, limit = 500) => ({ n: hits.length, counts: countOf(hits, kinds ?? DEFAULT_KINDS), hits: hits.length > limit ? hits.slice(0, limit) : hits, ...(hits.length > limit ? { truncated: hits.length - limit } : {}) });
const need = (scene) => { if (!scene || typeof scene.items !== "function") throw new Error("this op needs a scene (a show to look at): pass --show <data folder>"); return scene; };

// ---------------------------------------------------------------- queries
// what lies inside the stroke (screen space; the prism when the plane has an extent)
export function inside(payload, scene, o = {}) {
  const p = ensure(payload);
  const hits = collect(p, need(scene), o).filter((h) => h.inside);
  return { t: o.t ?? p.t, volume: !!p.plane.extent, ...withCounts(hits, o.kinds, o.limit) };
}
// what lies within px of the outline (inside ones too, with inside:true), or within m metres of the stroke's shape on the plane
export function near(payload, scene, o = {}) {
  const p = ensure(payload);
  if (o.m !== undefined && o.m !== null) {
    if (!p.world.px.length || !p.world.px.every(Boolean)) throw new Error("the stroke leaves the plane (it points at the sky): redraw it, or use px");
    const f = planeFrame(p.plane.normal), poly = p.world.px.map((q) => [dot(q, f.e1), dot(q, f.e2)]), closed = p.closed && poly.length >= 3;
    const kinds = new Set(o.kinds ?? DEFAULT_KINDS), items = need(scene).items(o.t ?? p.t ?? 0), counted = [];
    const dist3 = (x) => {
      const q = [dot(x, f.e1), dot(x, f.e2)], dw = dot(x, f.n) - p.plane.offset;
      const dxy = closed && pointInPoly(poly, q) ? 0 : distToPolyline(poly, q, closed);
      return Math.hypot(dxy, dw);
    };
    for (const it of items) {
      if (!kinds.has(it.kind) && !(it.kind === "joint" && kinds.has("performer"))) continue;
      let d;
      if (it.seg) { d = Infinity; for (let i = 0; i <= 24; i++) d = Math.min(d, dist3(add(it.seg[0], mul(sub(it.seg[1], it.seg[0]), i / 24)))); }
      else d = dist3(it.pos);
      if (d <= o.m) counted.push({ ref: it.ref, kind: it.kind, who: it.who ?? "", id: it.id, pos: it.pos, d_m: d, d_plane_m: dot(p.plane.normal, it.pos) - p.plane.offset, ...(it.idx !== undefined ? { idx: it.idx } : {}) });
    }
    if (kinds.has("performer")) {
      const byWho = new Map();
      for (const h of counted) if (h.kind === "joint") { const e = byWho.get(h.who) ?? { d: Infinity, n: 0 }; e.d = Math.min(e.d, h.d_m); e.n++; byWho.set(h.who, e); }
      for (const [who, e] of byWho) counted.push({ ref: "perf:" + who, kind: "performer", who, id: who, d_m: e.d, n_joints: e.n });
    }
    const keep = counted.filter((h) => kinds.has(h.kind));
    keep.sort((a, b) => (Math.abs(a.d_m - b.d_m) > 1e-9 ? a.d_m - b.d_m : cmpStr(a.ref, b.ref)));
    return { t: o.t ?? p.t, m: o.m, ...withCounts(keep, o.kinds, o.limit) };
  }
  const radius = o.px ?? p.under?.radius_px ?? 14;
  const hits = collect(p, need(scene), o).filter((h) => h.inside || h.d_px <= radius);
  return { t: o.t ?? p.t, px: radius, ...withCounts(hits, o.kinds, o.limit) };
}
// what is under one pixel (default: the stroke's first point), within radius_px
export function underPoint(payload, scene, px, o = {}) {
  const p = ensure(payload), at = px ?? p.screen.px[0], radius = o.radius_px ?? p.under?.radius_px ?? 14;
  const hits = collect(p, need(scene), { ...o, poly: [at], closed: false }).filter((h) => h.d_px <= radius);
  return { t: o.t ?? p.t, px: at, radius_px: radius, top: hits[0] ?? null, ...withCounts(hits, o.kinds, o.limit) };
}
// the closest thing to the stroke (inside counts as 0), or to a pixel
export function nearest(payload, scene, o = {}) {
  const p = ensure(payload);
  const hits = o.px ? collect(p, need(scene), { ...o, poly: [o.px], closed: false }) : collect(p, need(scene), o);
  const best = hits[0] ?? null;
  return { t: o.t ?? p.t, hit: best, d_px: best ? best.d_px : null };
}
export function extent(payload) {
  const p = ensure(payload), ex = p.plane.extent, w = p.world;
  const out = { extent: ex, thickness_m: ex ? ex.max - ex.min : null, plane: { mode: p.plane.mode, role: p.plane.role, axis: p.plane.axis, normal: p.plane.normal, offset: p.plane.offset },
    bbox: w.bbox, centroid: w.centroid, length_m: w.length_m, area_m2: w.area_m2, volume_m3: ex && w.area_m2 !== null ? w.area_m2 * (ex.max - ex.min) : null, bbox_volume: w.bbox };
  if (ex && w.bbox && p.plane.axis) { const k = AXN.indexOf(p.plane.axis), b = w.bbox.slice(); b[k] = ex.min; b[k + 3] = ex.max; out.bbox_volume = b; }
  return out;
}
// the stroke's world shape as another camera sees it (and, with a scene, what lies under it there)
export function reproject(payload, camera2, scene = null, o = {}) {
  const p = ensure(payload), cam = asCamera(camera2);
  if (!p.world.px.length || !p.world.px.every(Boolean)) throw new Error("the stroke has points off the plane (horizon): nothing to reproject");
  const pr = p.world.px.map((q) => projectPoint(cam, q)), px = pr.map((q) => (q ? [q[0], q[1]] : null)), ok = px.filter(Boolean);
  const vis = pr.map((q) => !!q && q[0] >= 0 && q[0] <= cam.w && q[1] >= 0 && q[1] <= cam.h);
  const out = { camera: cam, screen: { w: cam.w, h: cam.h, px, uv: px.map((q) => (q ? [q[0] / cam.w, q[1] / cam.h] : null)), bbox: bbox2(ok) },
    visible: vis, n_visible: vis.filter(Boolean).length, in_frustum: p.world.px.every((q) => inFrustum(cam, q)), under: null };
  if (scene && px.every(Boolean)) {
    const q = { ...p, camera: cam, screen: { ...p.screen, w: cam.w, h: cam.h, px, uv: out.screen.uv, bbox: out.screen.bbox } };
    const all = collect(q, scene, o), radius = o.radius_px ?? p.under?.radius_px ?? 14;
    out.under = { radius_px: radius, inside: all.filter((h) => h.inside), near: all.filter((h) => !h.inside && h.d_px <= radius) };
  }
  return out;
}
function ensure(payload) {                              // a payload from the editor, from makePayload, or a stored record
  if (payload && payload.world && payload.plane && payload.camera && payload.camera.frustum && payload.screen) return payload;
  if (payload && payload.screen && payload.camera && payload.plane) return hydrate(payload);
  throw new Error("not a lasso.v1 payload (needs screen, camera and plane)");
}

// ---------------------------------------------------------------- placement
const D6 = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]], D6N = ["+y", "-y", "+x", "-x", "+z", "-z"];
function rotMat(axis, deg) {
  const k = typeof axis === "string" ? axisVec(AXN.indexOf(axis)) : unit(axis), a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), C = 1 - c;
  return [[c + k[0] * k[0] * C, k[0] * k[1] * C - k[2] * s, k[0] * k[2] * C + k[1] * s],
    [k[1] * k[0] * C + k[2] * s, c + k[1] * k[1] * C, k[1] * k[2] * C - k[0] * s],
    [k[2] * k[0] * C - k[1] * s, k[2] * k[1] * C + k[0] * s, c + k[2] * k[2] * C]];
}
const matVec = (M, v) => [dot(M[0], v), dot(M[1], v), dot(M[2], v)];
// a solid: a polygon on a plane, thickened along the normal between the offsets lo and hi
function makeSolid(poly3, n, off, lo, hi) {
  const f = planeFrame(n), poly2 = poly3.map((q) => [dot(q, f.e1), dot(q, f.e2)]);
  return { poly3, n, off, lo, hi, f, poly2 };
}
const solidVerts = (S) => [S.lo, S.hi].flatMap((w) => S.poly3.map((q) => add(q, mul(S.n, w - S.off))));
function solidBox(S) { const V = solidVerts(S); return [0, 1, 2].map((a) => Math.min(...V.map((q) => q[a]))).concat([0, 1, 2].map((a) => Math.max(...V.map((q) => q[a])))); }
function shiftSolid(S, d) {
  const nd = dot(S.n, d), f = S.f;
  return { poly3: S.poly3.map((q) => add(q, d)), n: S.n, off: S.off + nd, lo: S.lo + nd, hi: S.hi + nd, f,
    poly2: S.poly2.map((q) => [q[0] + dot(d, f.e1), q[1] + dot(d, f.e2)]) };
}
function distPointSolid(S, x) {
  const q = [dot(x, S.f.e1), dot(x, S.f.e2)], w = dot(S.n, x);
  const dxy = pointInPoly(S.poly2, q) ? 0 : distToPolyline(S.poly2, q, true), dw = Math.max(S.lo - w, 0, w - S.hi);
  return Math.hypot(dxy, dw);
}
function distSegSolid(S, a, b) {                        // min over the segment: sampled every 5 cm, then refined around the best sample
  const L = len(sub(b, a)), N = clamp(Math.ceil(L / 0.05), 1, 400), at = (u) => add(a, mul(sub(b, a), u));
  let bi = 0, bd = Infinity;
  for (let i = 0; i <= N; i++) { const d = distPointSolid(S, at(i / N)); if (d < bd) { bd = d; bi = i; } }
  let lo = Math.max(0, bi - 1) / N, hi = Math.min(N, bi + 1) / N;
  for (let k = 0; k < 40; k++) {
    const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3, d1 = distPointSolid(S, at(m1)), d2_ = distPointSolid(S, at(m2));
    bd = Math.min(bd, d1, d2_);
    if (d1 < d2_) hi = m2; else lo = m1;
  }
  return bd;
}
// the obstacles of a scene at one time: spheres and capsules
function primsOf(items, kinds, ignore) {
  const out = [], ok = (it) => !ignore.some((g) => it.ref === g || it.ref.startsWith(g + ".") || it.who === g);
  const mk = (it, part, a, b, r) => out.push({ ref: it.ref, kind: it.kind, part, who: it.who ?? "", id: it.id, a, b, r,
    lo: [0, 1, 2].map((k) => Math.min(a[k], b[k]) - r), hi: [0, 1, 2].map((k) => Math.max(a[k], b[k]) + r) });
  for (const it of items) {
    if (!ok(it)) continue;
    if (it.kind === "joint" && kinds.has("joint")) mk(it, "joint", it.pos, it.pos, it.radius ?? R.joint);
    else if (it.kind === "bone" && kinds.has("bone")) mk(it, "bone", it.seg[0], it.seg[1], it.radius ?? R.bone);
    else if (it.kind === "point" && kinds.has("point")) mk(it, "point", it.pos, it.pos, it.radius ?? R.point);
    else if (it.kind === "fixture" && kinds.has("fixture")) {
      if (it.lamp) mk(it, "body", it.pos, it.pos, it.radius ?? R.lamp);
      if (it.seg) mk(it, "beam", it.seg[0], it.seg[1], R.beam);
    }
  }
  return out;
}
const sameP = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
// distances (surface clearance, negative = overlap) of every obstacle within `margin` of the solid, and the floor
function measure(S, sets, margin, floorOn) {
  const box = solidBox(S), res = [];
  sets.forEach(({ t, prims }) => {
    for (const q of prims) {
      let near_ = true;
      for (let k = 0; k < 3; k++) if (q.hi[k] < box[k] - margin || q.lo[k] > box[k + 3] + margin) { near_ = false; break; }
      if (!near_) continue;
      const d = (sameP(q.a, q.b) ? distPointSolid(S, q.a) : distSegSolid(S, q.a, q.b)) - q.r;
      res.push({ ref: q.ref, kind: q.kind, part: q.part, who: q.who, id: q.id, d_m: d, t });
    }
  });
  if (floorOn && box[1] <= margin) res.push({ ref: "floor", kind: "floor", part: "floor", who: "", id: "floor", d_m: box[1], t: sets[0].t });
  return res;
}
export function place(payload, scene, o = {}) {
  const p = ensure(payload), cam = asCamera(p.camera), pl = p.plane, n0 = pl.normal, off0 = pl.offset;
  const clearance = o.clearance_m ?? 0.25, search = o.search_m ?? Math.max(2, clearance * 4), maxNudge = o.max_nudge_m ?? 6;
  const times = (o.times && o.times.length ? o.times.slice(0, 64) : [o.t ?? p.t ?? scene.t ?? 0]);
  const f0 = planeFrame(n0);
  let poly;
  if (o.footprint) {
    const c = p.world.centroid ?? pl.origin, ctr = sub(c, mul(n0, dot(n0, c) - off0)), fw = o.footprint.w ?? o.footprint.width ?? 1, fh = o.footprint.h ?? o.footprint.l ?? o.footprint.height ?? fw;
    poly = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => add(ctr, add(mul(f0.e1, (a * fw) / 2), mul(f0.e2, (b * fh) / 2))));
  } else {
    if (!p.closed) throw new Error("an open path has no area: draw a closed shape, or give footprint {w, h} (metres)");
    if (!p.world.px.length || !p.world.px.every(Boolean)) throw new Error("the stroke leaves the plane (it points at the sky): redraw it, or give footprint {w, h}");
    poly = p.world.px.map((q) => q.slice());
  }
  const th = o.footprint?.d ?? o.thickness_m ?? 0.1;
  let S = makeSolid(poly, n0, off0, pl.extent ? pl.extent.min : off0 - th / 2, pl.extent ? pl.extent.max : off0 + th / 2);
  // move to the coordinate
  let delta = [0, 0, 0], axisIdx = null;
  if (o.axis) axisIdx = AXN.indexOf(o.axis); else if (o.role) axisIdx = snapRoles(cam)[o.role] ?? -1;
  if (axisIdx !== null && axisIdx < 0) throw new Error("axis must be x, y or z, role depth, height or length");
  if (o.value !== undefined && o.value !== null) {
    if (axisIdx !== null) {
      const V = solidVerts(S).map((q) => q[axisIdx]), mn = Math.min(...V), mx = Math.max(...V), anchor = o.anchor ?? "centre";
      const cur = anchor === "min" ? mn : anchor === "max" ? mx : (mn + mx) / 2;
      delta[axisIdx] = o.value - cur;
    } else delta = mul(n0, o.value - off0);
    S = shiftSolid(S, delta);
  }
  // the transform: scale about the shape's centre, rotate about it (or a point), then translate
  const tr = o.transform ?? {};
  if (tr.scale !== undefined || tr.rotate) {
    const box = solidBox(S), c = mul(add(box.slice(0, 3), box.slice(3)), 0.5);
    const sc = tr.scale === undefined ? [1, 1, 1] : Array.isArray(tr.scale) ? tr.scale : [tr.scale, tr.scale, tr.scale];
    const Rm = tr.rotate ? rotMat(tr.rotate.axis ?? "y", tr.rotate.deg ?? 0) : rotMat("y", 0), about = Array.isArray(tr.rotate?.about) ? tr.rotate.about : c;
    const move = (q) => { const w = [c[0] + (q[0] - c[0]) * sc[0], c[1] + (q[1] - c[1]) * sc[1], c[2] + (q[2] - c[2]) * sc[2]]; return add(matVec(Rm, sub(w, about)), about); };
    const m = matVec(Rm, [S.n[0] / sc[0], S.n[1] / sc[1], S.n[2] / sc[2]]), n1 = unit(m), k = 1 / len(m);
    const poly1 = S.poly3.map(move), off1 = dot(n1, poly1[0]);
    S = makeSolid(poly1, n1, off1, off1 + k * (S.lo - S.off), off1 + k * (S.hi - S.off));
  }
  if (tr.translate) S = shiftSolid(S, tr.translate);
  const kinds = new Set(o.kinds ?? ["joint", "bone", "fixture", "point", "floor"]), ignore = o.ignore ?? [];
  const sets = times.map((t) => ({ t, prims: primsOf(need(scene).items(t), kinds, ignore) })), floorOn = kinds.has("floor");
  const eval_ = (solid, margin) => measure(solid, sets, margin, floorOn);
  const all = eval_(S, search).filter((r) => r.d_m <= search);
  const seen = new Map();
  for (const r of all.filter((x) => x.d_m < clearance)) { const key = r.ref + "|" + r.part, was = seen.get(key); if (!was || r.d_m < was.d_m) seen.set(key, r); }
  const conflicts = [...seen.values()].sort((a, b) => (Math.abs(a.d_m - b.d_m) > 1e-9 ? a.d_m - b.d_m : cmpStr(a.ref + a.part, b.ref + b.part)));
  const ok = conflicts.length === 0, limit = o.limit ?? 50;
  let nudge = null;
  if (!ok) {
    nudge = { delta: null, dist_m: null, axis: null, reason: `no clear position within ${maxNudge} m along an axis` };
    outer: for (let s = 1; s * 0.05 <= maxNudge + 1e-9; s++) {
      const d = s * 0.05;
      for (let k = 0; k < 6; k++) {
        const dv = mul(D6[k], d), S2 = shiftSolid(S, dv);
        if (!eval_(S2, clearance).some((r) => r.d_m < clearance)) { nudge = { delta: dv, dist_m: d, axis: D6N[k] }; break outer; }
      }
    }
  }
  const box = solidBox(S);
  return { ok, conflicts: conflicts.slice(0, limit), conflicts_total: conflicts.length, clearance_min_m: all.length ? Math.min(...all.map((r) => r.d_m)) : null,
    clearance_m: clearance, search_m: search, nudge, times,
    placed: { delta, normal: S.n, offset: S.off, extent: { min: S.lo, max: S.hi }, bbox: box, polygon: S.poly3, axis: axisIdx === null ? null : AXN[axisIdx] } };
}

// ---------------------------------------------------------------- the one entry for an agent: JSON in, JSON out
export const OPS = {
  help: "list the ops",
  camera: "{camera} -> the full camera block with frustum planes and corners",
  plane: "{camera, plane} -> the resolved plane (mode view|world|custom, role depth|height|length, axis, normal, offset)",
  unproject: "{camera, plane, px:[x,y]} -> world point on the plane",
  payload: "{stroke, camera, plane, [radius_px, kinds, t, id, source]} -> lasso.v1 payload with what lies under it",
  inside: "{payload, [kinds, t]} -> what is inside the stroke (the prism when the plane has an extent)",
  near: "{payload, [px | m, kinds, t]} -> what is within px of the outline, or within m metres of the stroke's shape",
  under_point: "{payload, [px:[x,y], radius_px, kinds, t]} -> what is under one pixel",
  nearest: "{payload, [px, kinds, t]} -> the closest thing to the stroke",
  extent: "{payload} -> bbox, centroid, length, area, volume of the stroke's world shape",
  reproject: "{payload, camera, [scene: true]} -> the stroke as another camera sees it",
  place: "{payload, [axis x|y|z | role depth|height|length, value, anchor centre|min|max, footprint:{w,h,d}, thickness_m, clearance_m, transform:{translate,rotate:{axis,deg},scale}, times|window, ignore, kinds]} -> {ok, conflicts, clearance_min_m, nudge}",
};
function timesOf(w) {
  if (!w) return null;
  const n = clamp(Math.round(w.n ?? (w.t1 - w.t0) / (w.step ?? 0.5) + 1), 1, 64);
  return Array.from({ length: n }, (_, i) => (n === 1 ? w.t0 : w.t0 + ((w.t1 - w.t0) * i) / (n - 1)));
}
const okRes = (op, result) => ({ ok: true, op, result });
function cameraOf(spec, ctx, t) {
  if (!spec) throw new Error("camera missing");
  if (spec === "show" || spec.show) { if (!ctx.showCamera) throw new Error("this scene has no show camera"); return asCamera(ctx.showCamera(spec.t ?? t ?? 0, spec.w, spec.h)); }
  if (spec.orbit) return orbitCamera({ ...spec.orbit, w: spec.w ?? spec.orbit.w, h: spec.h ?? spec.orbit.h, t: spec.t ?? t });
  return asCamera({ ...spec });
}
export function run(q, ctx = {}) {
  const op = q.op, scene = ctx.scene;
  try {
    if (op === "help" || op === "ops") return okRes("help", OPS);
    const t = q.t ?? q.payload?.t ?? ctx.scene?.t ?? 0;
    const win = timesOf(q.window);
    const o = { ...q, t };
    delete o.op; delete o.payload; delete o.stroke; delete o.camera; delete o.plane;
    if (win) o.times = win;
    if (op === "camera") return okRes(op, cameraOf(q.camera, ctx, t));
    if (op === "plane") return okRes(op, resolvePlane(cameraOf(q.camera, ctx, t), q.plane ?? {}));
    if (op === "unproject") { const cam = cameraOf(q.camera, ctx, t); return okRes(op, { point: unprojectToPlane(cam, resolvePlane(cam, q.plane ?? {}), q.px) }); }
    let payload = q.payload ?? ctx.payload;
    if (op === "payload" || (!payload && q.stroke)) {
      if (!q.stroke) throw new Error("payload needs a stroke");
      payload = makePayload(q.stroke, cameraOf(q.camera ?? ctx.camera, ctx, t), q.plane ?? {}, scene && q.hits !== false ? scene : null, { ...o, t: q.stroke.t ?? t });
      if (op === "payload") return okRes(op, payload);
    }
    if (!payload) throw new Error("this op needs a payload (or a stroke with camera and plane)");
    payload = ensure(payload);
    switch (op) {
      case "inside": return okRes(op, inside(payload, scene, o));
      case "near": return okRes(op, near(payload, scene, o));
      case "under_point": return okRes(op, underPoint(payload, scene, q.px, o));
      case "nearest": return okRes(op, nearest(payload, scene, o));
      case "extent": return okRes(op, extent(payload));
      case "reproject": return okRes(op, reproject(payload, cameraOf(q.camera, ctx, t), q.scene ? scene : null, o));
      case "place": return okRes(op, place(payload, scene, o));
      default: throw new Error(`unknown op ${JSON.stringify(op)}; ops: ${Object.keys(OPS).join(", ")}`);
    }
  } catch (e) { return { ok: false, op, error: String(e && e.message ? e.message : e) }; }
}
