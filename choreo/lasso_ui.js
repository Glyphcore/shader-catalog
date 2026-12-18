// The draw tool of the choreo editor: lasso, path, rect and ellipse strokes on a working plane, with what lies under them.
// Every rule (planes, hits, placement) lives in lasso_core.js, the same code a script or an agent calls (lasso_query.mjs).
// app.js only hands over a `host` (see init) and calls draw(g) once per scene frame. Strokes are rows of the marks file
// (table `strokes`: id, t, kind, json) and go through the editor's undo history like every other mark.
import * as L from "./lasso_core.js";
import * as PN from "./panels.js";

export const KEYS = [
  { keys: "D", does: "show or hide the draw panel (showing it picks the draw tool up; hiding it leaves the tool as it was): drag in the scene to draw a lasso, path, rectangle or ellipse on the working plane", scope: "scene" },
  { keys: "Q", does: "draw tool: next shape (lasso, path, rect, ellipse)", scope: "draw tool" },
  { keys: "Tab, 1 2 3", does: "draw tool: working plane from the view: next role, or depth / height / length (Shift while a stroke starts: the next role for that stroke only)", scope: "draw tool" },
  { keys: "X, Y, Z", does: "draw tool: world plane with that axis constant; again returns to the view plane", scope: "draw tool" },
  { keys: "P", does: "draw tool: lock the plane so orbiting does not move it", scope: "draw tool" },
  { keys: "C", does: "draw tool: custom plane: click a point, drag the normal (Esc cancels). Also from selection, from last stroke, numbers", scope: "draw tool" },
  { keys: "Ctrl+wheel", does: "draw tool: move the plane offset (Shift: 0.5 m, Alt: 1 cm). The first point on an item snaps the offset to it (Ctrl: not this time)", scope: "draw tool" },
  { keys: "Alt+drag", does: "draw tool: inside the selected stroke it pulls a volume along the plane normal; elsewhere it draws without snapping the offset", scope: "draw tool" },
  { keys: "Enter", does: "draw tool: select what is inside the selected stroke (Shift+Enter: performers only)", scope: "draw tool" },
  { keys: "Delete", does: "draw tool: delete the selected stroke (undoable)", scope: "draw tool" },
  { keys: "Esc", does: "draw tool: cancel the stroke being drawn, then deselect the stroke", scope: "draw tool" },
];

const MARK = "154,209,255", HIT = "#6dffb0";
const ROLE_RGB = { depth: "106,168,255", height: "94,224,160", length: "255,168,96", free: "230,120,255" };
const SHAPES = ["lasso", "path", "rect", "ellipse"], ROLES = ["depth", "height", "length"], AXES = ["x", "y", "z"];
const SHAPE_TIP = { lasso: "Free outline, closes itself (Q cycles)", path: "Open line, simplified when you let go", rect: "Rectangle from corner to corner", ellipse: "Ellipse in its bounding box" };
const ROLE_TIP = { depth: "Plane facing the view, through the view target (1)", height: "Horizontal plane of the view (2)", length: "Plane along the view's right-hand side (3)" };

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => mul(a, 1 / Math.max(1e-9, Math.hypot(...a)));
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const fmt = (x) => (Math.abs(x) < 0.005 ? 0 : r2(x)).toFixed(2);

// ---------------------------------------------------------------- state
// tool state is the editor's own and is not undoable (the plane is a pen, not a document); strokes are rows of doc.strokes
const S = { on: false, shape: "lasso", mode: "view", role: "depth", axis: "y", locked: false, frozen: null, offset: null, custom: null,
  more: !matchMedia("(max-width: 900px), (max-height: 500px) and (pointer: coarse)").matches, picking: null, draw: null, pend: null, sel: null, hover: null, extrude: null, live: null, liveKey: "", liveAt: 0, note: "", noteAt: 0,
  ask: { op: "inside", dist: 40, unit: "px", axis: "height", value: 6, w: 2, h: 1, clearance: 0.25, next: 0 }, answer: "", answerData: null, sig: "" };
let H = null, root = null;
const el = {};                                          // the panel's nodes
const synth = new WeakSet();                            // events this module made itself
const touches = new Map();

// ---------------------------------------------------------------- the camera, the scene and the strokes, as the core wants them
function lcam() {
  const c = H.cam, v = H.view, s = H.show, shown = v.mode === "cam", sc = shown ? s.camera(H.app.t) : null;
  return L.makeCamera({ mode: shown ? "show" : "orbit", eye: c.eye, right: c.r, up: c.u, fwd: c.f, fov_deg: shown ? (sc[6] || 40) : v.fov,
    w: H.scene.clientWidth, h: H.scene.clientHeight, t: H.app.t, target: shown ? sc.slice(3, 6) : v.pivot });
}
function visibleRef(ref) {
  const t = H.mdl.tree, i = t && t.index.get(ref);
  return i === undefined ? true : !!H.resolved().nodeVisible[i];
}
function sceneAt(t = H.app.t) {
  const s = H.show, d = H.doc, C = H.C, marks = [];
  for (const k of d.joints) marks.push({ ref: C.markRef("joints", k), who: k.who, id: `#${k.id} ${k.joint}`, pos: [k.x, k.y, k.z] });
  for (const k of d.paths) marks.push({ ref: C.markRef("paths", k), who: k.target, id: `#${k.id} ${k.kind}`, pos: [k.x, k.y, k.z] });
  const src = { performers: s.performers, joints: s.joints, bones: s.bones, fixtures: s.fixtures, joint: (p, j, tt) => s.joint(p, j, tt),
    fixturesAt: (tt) => s.fixturesAt(tt), points: d.points, marks };
  return { t, items: (tt) => L.itemsFrom(src, tt ?? t).filter((it) => visibleRef(it.ref)) };
}
const strokes = () => (H && H.doc && H.doc.strokes) || [];
const cache = new Map();                                // json text -> payload without hits
function payloadOf(row) {
  let p = cache.get(row.json);
  if (!p) {
    try { const rec = JSON.parse(row.json); p = L.hydrate(rec, null); p.summary = rec.summary || {}; } catch { p = null; }
    cache.set(row.json, p);
    if (cache.size > 500) cache.delete(cache.keys().next().value);
  }
  return p;
}
const selectedRow = () => strokes().find((r) => r.id === S.sel) || null;

// ---------------------------------------------------------------- the working plane
function planeSpec(flip = false) {
  const off = S.offset === null ? {} : { offset: S.offset };
  if (S.mode === "custom" && S.custom) return { mode: "custom", normal: S.custom.normal, origin: S.custom.origin, offset: S.offset ?? dot(S.custom.normal, S.custom.origin) };
  if (S.mode === "world") return { mode: "world", axis: flip ? AXES[(AXES.indexOf(S.axis) + 1) % 3] : S.axis, ...off };
  if (flip) return { mode: "view", role: L.nextRole(S.role), ...off };
  if (S.locked && S.frozen) return { ...S.frozen, ...off, locked: true };
  return { mode: "view", role: S.role, ...off };
}
function plane(flip = false) { return L.resolvePlane(lcam(), planeSpec(flip)); }
function relock() { if (S.locked && S.mode === "view") S.frozen = L.freezePlane(lcam(), { mode: "view", role: S.role, ...(S.offset === null ? {} : { offset: S.offset }) }); }
function say(text, ms = 3200) { S.note = text; S.noteAt = performance.now() + ms; H.dirty(); }
const planeName = (pl) => (pl.mode === "custom" ? "custom plane" : `${pl.role}${pl.axis ? " " + pl.axis : ""}`);
const planeLabel = (pl) => `${planeName(pl)} = ${fmt(pl.offset)} m${pl.locked ? " (locked)" : ""}`;

// ---------------------------------------------------------------- the pen
const at = (e) => { const r = H.scene.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
function toView(p) { const c = H.cam, d = sub(p, c.eye); return [dot(d, c.r), dot(d, c.u), dot(d, c.f)]; }
function toScreen(v) { const c = H.cam; return [c.cx + v[0] * c.focal / v[2], c.cy - v[1] * c.focal / v[2]]; }
function proj(p) { const v = toView(p); return v[2] < 0.1 ? null : toScreen(v); }
function clipped(a, b) {                                 // a segment in space, clipped at the near plane, as two screen points
  let va = toView(a), vb = toView(b);
  if (va[2] < 0.1 && vb[2] < 0.1) return null;
  if (va[2] < 0.1) va = add(va, mul(sub(vb, va), (0.1 - va[2]) / (vb[2] - va[2])));
  if (vb[2] < 0.1) vb = add(vb, mul(sub(va, vb), (0.1 - vb[2]) / (va[2] - vb[2])));
  return [toScreen(va), toScreen(vb)];
}
function itemNear(x, y, reach = 12, kinds = ["joint", "fixture", "point", "mark"]) {
  let best = null, bd = reach;
  for (const it of sceneAt().items(H.app.t)) {
    if (!kinds.includes(it.kind) || (it.kind === "fixture" && !it.lamp)) continue;
    const p = proj(it.pos);
    if (!p) continue;
    const d = Math.hypot(p[0] - x, p[1] - y);
    if (d < bd || (d === bd && best && toView(it.pos)[2] < toView(best.pos)[2])) { bd = d; best = it; }
  }
  return best;
}
function snapOffset(x, y) {                              // the first point on a joint, point or mark puts the plane through it (lamps are too many to be a surprise-free target)
  const it = itemNear(x, y, 12, ["joint", "point", "mark"]);
  if (!it) return;
  const pl = plane(false);
  S.offset = r3(dot(pl.normal, it.pos));
  relock();
  say(`plane through ${it.ref}: ${planeName(pl)} = ${fmt(S.offset)} m (Ctrl while pressing: no snap)`);
}
function halt(e) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); }

function begin(x, y, e) {
  H.stop();
  try { H.scene.setPointerCapture(e.pointerId); } catch { /* gone already */ }
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  if (!(e.ctrlKey || e.metaKey) && e.pointerType !== "touch") snapOffset(x, y);
  const flip = e.shiftKey;
  S.draw = { id: e.pointerId, kind: S.shape, pts: [[x, y]], p0: [x, y], spec: planeSpec(flip), flip, touch: e.pointerType === "touch" };
  H.dirty();
}
function extend(x, y) {
  const d = S.draw, last = d.pts[d.pts.length - 1];
  if (d.kind === "rect" || d.kind === "ellipse") { d.pts = [d.p0, [x, y]]; H.dirty(); return; }
  if (Math.hypot(x - last[0], y - last[1]) >= 2) { d.pts.push([x, y]); H.dirty(); }
}
function finish() {
  const d = S.draw; S.draw = null;
  if (!d) return;
  let px = d.pts;
  const xs = px.map((p) => p[0]), ys = px.map((p) => p[1]), size = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  if (d.kind === "lasso" || d.kind === "path") px = L.simplify(px, 1.2);
  if (size < 8 || px.length < 2 || (d.kind === "lasso" && px.length < 3)) { say("too small to be a stroke: drag further"); H.dirty(); return; }
  commit(d.kind, px, d.spec);
}
function commit(kind, px, spec) {
  const id = H.M.nextId(strokes()), t = H.app.t, scene = sceneAt(t);
  const p = L.makePayload({ id: "s" + id, kind, px, t, bar: r3(H.show.bar(t)), show: H.show.id, source: "user" }, lcam(), spec, scene);
  H.doc.strokes.push({ id, t: r3(t), kind, json: JSON.stringify(L.compact(p)) });
  S.sel = id; S.live = null; S.liveKey = "";
  const c = p.under.counts, n = Object.values(c).reduce((a, b) => a + b, 0);
  H.changed(`draw ${kind} s${id}`);
  say(`s${id}: ${n} inside (${summary(c)}) on ${planeLabel(p.plane)}`);
  sync(true);
}
function cancelDraw(replay) {
  const d = S.draw; S.draw = null;
  if (replay && d && d.touch && S.pend) replayTouch(S.pend);
  H.dirty();
}
// a finger the app has been told to forget is handed back, so that a second finger makes a pinch of the two
function replayTouch(p) {
  const ev = new PointerEvent("pointerdown", { pointerId: p.id, pointerType: "touch", isPrimary: true, clientX: p.cx, clientY: p.cy, button: 0, buttons: 1, bubbles: true, cancelable: true });
  synth.add(ev); H.scene.dispatchEvent(ev);
}
function dropFromApp(p) {
  const ev = new PointerEvent("pointercancel", { pointerId: p.id, pointerType: "touch", isPrimary: true, clientX: p.cx, clientY: p.cy, bubbles: true });
  synth.add(ev); H.scene.dispatchEvent(ev);
}

// ---------------------------------------------------------------- the volume: pull a closed stroke along its plane normal
function inOutline(p, x, y) {
  const q = p.screen.px, n = q.length;
  if (n < 3 || !p.closed) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) if ((q[i][1] > y) !== (q[j][1] > y) && x < ((q[j][0] - q[i][0]) * (y - q[i][1])) / (q[j][1] - q[i][1]) + q[i][0]) inside = !inside;
  return inside;
}
function metresPerDrag(p, dx, dy) {                    // pixels dragged along the screen image of the normal, as metres
  const n = p.plane.normal, c = p.world.centroid, a = proj(c), b = proj(add(c, n));
  if (a && b) { const sx = b[0] - a[0], sy = b[1] - a[1], k = Math.hypot(sx, sy); if (k >= 8) return (dx * sx + dy * sy) / (k * k); }
  const depth = Math.max(0.5, toView(c)[2]);
  return (-dy * depth) / H.cam.focal;
}
function startExtrude(x, y, e, row) {
  H.stop();
  try { H.scene.setPointerCapture(e.pointerId); } catch { /* gone already */ }
  const p = payloadOf(row);
  S.extrude = { id: e.pointerId, row, p, x0: x, y0: y, m: 0, ex: p.plane.extent };
  H.dirty();
}
function extrudeTo(x, y, e) {
  const X = S.extrude, m = metresPerDrag(X.p, x - X.x0, y - X.y0), o = X.p.plane.offset, q = e.ctrlKey || e.metaKey ? 0.001 : 0.05;
  X.m = Math.round(m / q) * q;
  X.ex = Math.abs(X.m) < 0.01 ? null : { min: r3(o + Math.min(0, X.m)), max: r3(o + Math.max(0, X.m)) };
  H.dirty();
}
function setExtent(row, ex, label) {
  const rec = JSON.parse(row.json);
  rec.plane.extent = ex;
  const p = L.hydrate(rec, sceneAt(row.t), { radius_px: rec.summary?.radius_px });
  row.json = JSON.stringify(L.compact(p));
  S.live = null; S.liveKey = "";
  H.changed(label);
  sync(true);
}
function endExtrude(cancel) {
  const X = S.extrude; S.extrude = null;
  if (X && !cancel && JSON.stringify(X.ex) !== JSON.stringify(X.p.plane.extent)) setExtent(X.row, X.ex, X.ex ? `pull volume of s${X.row.id}` : `flatten s${X.row.id}`);
  H.dirty();
}

// ---------------------------------------------------------------- a custom plane
function pointFor(x, y) {                               // what a click means in space: an item, else where the ray meets the current plane
  const it = itemNear(x, y, 14);
  if (it) return it.pos;
  const c = lcam(), pl = L.resolvePlane(c, planeSpec(false));
  return L.unprojectToPlane(c, pl, [x, y]) || pl.origin;
}
function pickPlaneStart(x, y, e) {
  try { H.scene.setPointerCapture(e.pointerId); } catch { /* gone already */ }
  S.picking = { ...S.picking, id: e.pointerId, origin: pointFor(x, y), x0: x, y0: y, x, y };
  H.dirty();
}
function pickNormal(P) {
  const c = H.cam, dx = P.x - P.x0, dy = P.y - P.y0;
  if (Math.hypot(dx, dy) < 12) return unit(c.f);
  return unit(sub(mul(c.r, dx), mul(c.u, dy)));
}
function pickPlaneEnd(cancel) {
  const P = S.picking; S.picking = null;
  if (P && P.origin && !cancel) { setCustom(pickNormal(P), P.origin); say(`custom plane through (${P.origin.map(fmt).join(", ")}), normal (${S.custom.normal.map(fmt).join(", ")})`); }
  else if (cancel) say("custom plane cancelled");
  H.dirty();
}
function setCustom(normal, origin) {
  S.mode = "custom"; S.custom = { normal: unit(normal), origin }; S.offset = null; S.locked = false; S.frozen = null; sync(true); H.dirty();
}
function selectedPoints() {
  const refs = new Set(H.mdl.sel.refs), items = sceneAt().items(H.app.t);
  return items.filter((it) => refs.has(it.ref) || (it.kind === "joint" && refs.has("perf:" + it.who)) || (it.kind === "fixture" && refs.has("fx:" + it.id))).map((it) => it.pos);
}
function fromSelection() {
  const fit = L.fitPlane(selectedPoints());
  if (!fit) { say("select three or more things that do not lie on a line (a performer, a few lamps)"); return; }
  setCustom(fit.normal, fit.origin);
  say(`plane through the selection (off by ${fmt(fit.rms_m)} m rms)`);
}
function fromLastStroke() {
  const row = selectedRow() || strokes()[strokes().length - 1], p = row && payloadOf(row);
  if (!p) { say("no stroke to take a plane from"); return; }
  setCustom(p.plane.normal, p.plane.origin);
  S.offset = p.plane.offset;
  say(`plane of s${row.id}`);
}

// ---------------------------------------------------------------- hits, answers and the selection
const KIND_WORD = { performer: "performer", joint: "joint", fixture: "fixture", point: "point", mark: "mark", bone: "bone", floor: "floor" };
function summary(c) { return Object.entries(c).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${KIND_WORD[k] || k}${n === 1 ? "" : "s"}`).join(", ") || "nothing"; }
function liveHits() {                                    // what the selected stroke holds at the playhead (cheap: at most 8 times a second)
  const row = selectedRow();
  if (!row) { S.live = null; return null; }
  const key = `${row.id}.${row.json.length}.${Math.round(H.app.t * H.show.fps)}.${H.mdl.v.flags}.${H.doc.points.length}`, now = performance.now();
  if (S.live && S.liveKey === key) return S.live;
  if (S.live && S.live.id === row.id && now - S.liveAt < 120) return S.live;
  const p = payloadOf(row);
  if (!p) return null;
  const res = L.run({ op: "near", payload: p, px: p.under.radius_px ?? 14, t: H.app.t }, { scene: sceneAt() });
  S.live = { id: row.id, hits: res.ok ? res.result.hits : [], n: res.ok ? res.result.n : 0 };
  S.liveKey = key; S.liveAt = now;
  return S.live;
}
function selectHits(performersOnly = false) {
  const row = selectedRow();
  if (!row) { say("draw or choose a stroke first"); return; }
  const p = payloadOf(row), res = L.run({ op: "inside", payload: p, t: H.app.t }, { scene: sceneAt() });
  if (!res.ok) { say(res.error); return; }
  const tree = H.mdl.tree, hits = res.result.hits.filter((h) => (performersOnly ? h.kind === "performer" : h.kind !== "performer") && tree.index.has(h.ref));
  H.setSel(H.C.selSet(hits.map((h) => h.ref)), "scene");
  say(hits.length ? `selected ${hits.length} inside s${row.id}` : `nothing inside s${row.id} at this time`);
}
function removeStroke(id) {
  const d = H.doc, i = d.strokes.findIndex((r) => r.id === id);
  if (i < 0) return;
  d.strokes.splice(i, 1);
  if (S.sel === id) { S.sel = null; S.live = null; }
  H.changed(`delete stroke s${id}`);
  sync(true);
}
function chooseStroke(id) {
  S.sel = S.sel === id ? null : id; S.live = null; S.liveKey = "";
  const row = selectedRow();
  if (row && Math.abs(row.t - H.app.t) > 0.5 / H.show.fps) say(`s${row.id} was drawn at bar ${r2(H.show.bar(row.t))}; hits are shown for the playhead`);
  sync(true); H.dirty();
}
async function copyText(text, what) {
  try { await navigator.clipboard.writeText(text); say(`${what} copied`); }
  catch {
    const ta = Object.assign(document.createElement("textarea"), { value: text }); ta.style.cssText = "position:fixed;left:-999px"; document.body.append(ta); ta.select();
    try { document.execCommand("copy"); say(`${what} copied`); } catch { say("could not copy: use save"); }
    ta.remove();
  }
}
function fullPayload(row) { const p = payloadOf(row); return p && L.hydrate(JSON.parse(row.json), sceneAt(H.app.t)); }
function exportJson(save) {
  const row = selectedRow();
  if (!row) { say("choose a stroke first"); return; }
  const text = JSON.stringify(L.roundDeep(fullPayload(row), 4), null, 1);
  if (!save) { copyText(text, `s${row.id} payload (lasso.v1)`); return; }
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type: "application/json" })), download: `${H.show.id}_s${row.id}.lasso.json` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  say(`saved ${a.download}`);
}

// ---- the ask box: the same engine an agent calls
function ask() {
  const row = selectedRow();
  if (!row) { S.answer = "Choose or draw a stroke first, then ask."; S.answerData = null; sync(true); return; }
  const A = S.ask, p = payloadOf(row), t = H.app.t, q = { op: A.op, payload: p, t };
  if (A.op === "near") q[A.unit === "m" ? "m" : "px"] = A.dist;
  if (A.op === "place") {
    if (AXES.includes(A.axis)) q.axis = A.axis; else q.role = A.axis;
    Object.assign(q, { value: A.value, footprint: { w: A.w, h: A.h }, clearance_m: A.clearance });
    if (A.next > 0) q.window = { t0: t, t1: t + A.next, n: Math.min(24, Math.ceil(A.next / 0.5) + 1) };
  }
  const t0 = performance.now(), res = L.run(q, { scene: sceneAt(t) }), ms = performance.now() - t0;
  S.answerData = res;
  S.answer = res.ok ? describe(A.op, res.result, row, t) + `\n(${ms.toFixed(0)} ms, bar ${r2(H.show.bar(t))})` : "That did not work: " + res.error;
  sync(true);
}
function describe(op, r, row, t) {
  if (op === "place") {
    const head = r.ok ? `Yes: it fits at ${AXES.includes(S.ask.axis) ? S.ask.axis : S.ask.axis} = ${fmt(S.ask.value)} m.` : `No: ${r.conflicts_total} thing${r.conflicts_total === 1 ? "" : "s"} in the way.`;
    const lines = r.conflicts.slice(0, 6).map((c) => `  ${c.ref}${c.part && c.part !== c.kind ? " (" + c.part + ")" : ""}: ${fmt(c.d_m)} m${c.t !== undefined && r.times && r.times.length > 1 ? " at " + r2(c.t) + " s" : ""}`);
    const close = r.clearance_min_m === null ? "nothing within " + fmt(r.search_m) + " m" : `closest thing ${fmt(r.clearance_min_m)} m away (wanted ${fmt(r.clearance_m)} m)`;
    const nudge = r.nudge ? (r.nudge.delta ? `Nudge: move by (${r.nudge.delta.map(fmt).join(", ")}) m.` : `No small move helps: ${r.nudge.reason}`) : "";
    return [head, close, ...lines, nudge].filter(Boolean).join("\n");
  }
  const lines = r.hits.slice(0, 10).map((h) => `  ${h.ref}  ${h.inside ? "in" : fmt(h.d_px) + " px"}  ${fmt(h.depth_m)} m deep`);
  const more = r.n > 10 ? `\n  and ${r.n - 10} more` : "";
  return `${op === "near" ? "Near" : "Inside"} s${row.id} at ${r2(t)} s: ${r.n} (${summary(r.counts)})\n${lines.join("\n")}${more}`;
}

// ---------------------------------------------------------------- pointer, wheel and keys
function onDown(e) {
  if (!H || !H.show || e.target !== H.scene || synth.has(e)) return;
  const touch = e.pointerType === "touch", [x, y] = at(e);
  if (touch) {
    touches.set(e.pointerId, [x, y]);
    if (S.draw && touches.size >= 2) { cancelDraw(true); S.pend = null; return; }
    S.pend = S.on && touches.size === 1 ? { id: e.pointerId, x, y, cx: e.clientX, cy: e.clientY } : null;
    return;                                             // a finger is the app's until it moves: a tap still picks, two fingers still pinch
  }
  if (!S.on || e.button !== 0) return;
  if (S.picking) { halt(e); pickPlaneStart(x, y, e); return; }
  const row = selectedRow(), sp = row && payloadOf(row);
  if (e.altKey && sp && sp.closed && inOutline(sp, x, y)) { halt(e); startExtrude(x, y, e, row); return; }
  halt(e);
  begin(x, y, e);
}
function onMove(e) {
  if (!H || synth.has(e)) return;
  const [x, y] = at(e);
  if (e.pointerType === "touch") {
    if (touches.has(e.pointerId)) touches.set(e.pointerId, [x, y]);
    const p = S.pend;
    if (S.draw && S.draw.id === e.pointerId) { halt(e); extend(x, y); return; }
    if (p && p.id === e.pointerId && !S.draw && touches.size === 1 && Math.hypot(x - p.x, y - p.y) > 8) {   // the finger has become a pen
      halt(e); dropFromApp(p); S.pend = null;
      H.stop();
      S.draw = { id: e.pointerId, kind: S.shape, pts: [[p.x, p.y]], p0: [p.x, p.y], spec: planeSpec(false), flip: false, touch: true };
      S.pend = p; extend(x, y);
    }
    return;
  }
  if (S.draw && S.draw.id === e.pointerId) { halt(e); extend(x, y); }
  else if (S.extrude && S.extrude.id === e.pointerId) { halt(e); extrudeTo(x, y, e); }
  else if (S.picking && S.picking.id === e.pointerId) { halt(e); Object.assign(S.picking, { x, y }); H.dirty(); }
}
function onUp(e) {
  if (!H || synth.has(e)) return;
  const cancel = e.type === "pointercancel";
  if (e.pointerType === "touch") {
    touches.delete(e.pointerId);
    if (S.pend && S.pend.id === e.pointerId) { if (!S.draw) S.pend = null; }
    if (S.draw && S.draw.id === e.pointerId) { halt(e); S.pend = null; cancel ? cancelDraw(false) : finish(); }
    return;
  }
  if (S.draw && S.draw.id === e.pointerId) { halt(e); cancel ? cancelDraw(false) : finish(); }
  else if (S.extrude && S.extrude.id === e.pointerId) { halt(e); endExtrude(cancel); }
  else if (S.picking && S.picking.id === e.pointerId) { halt(e); pickPlaneEnd(cancel); }
}
function onWheel(e) {
  if (!H || !S.on || !(e.ctrlKey || e.metaKey) || e.target !== H.scene) return;
  halt(e);
  const notches = -Math.sign(e.deltaY) * Math.min(3, Math.max(1, Math.abs(e.deltaY) / (e.deltaMode === 1 ? 3 : 100)));
  setOffset(plane(false).offset + notches * (e.shiftKey ? 0.5 : e.altKey ? 0.01 : 0.1));
}
function setOffset(v) {
  S.offset = Math.round(v * 100) / 100; relock();
  sync(true); H.dirty();
}
function setRole(role) { S.mode = "view"; S.role = role; relock(); say(`${role} plane: ${ROLE_TIP[role]}`); sync(true); H.dirty(); }
function setAxis(axis) {
  if (S.mode === "world" && S.axis === axis) { S.mode = "view"; say("back to the view plane"); } else { S.mode = "world"; S.axis = axis; S.offset = null; say(`world plane ${axis} = constant`); }
  S.locked = false; S.frozen = null; sync(true); H.dirty();
}
function setLock(on) {
  S.locked = on;
  if (on) { S.frozen = null; relock(); say("plane locked: orbiting leaves it where it is"); } else { S.frozen = null; say("plane follows the view"); }
  sync(true); H.dirty();
}
function setShape(s) { S.shape = s; sync(true); H.dirty(); }
function setOn(on) {
  S.on = on; S.draw = null; S.pend = null; S.picking = null; S.extrude = null;
  H.scene.style.cursor = on ? "crosshair" : "";
  if (on && !strokes().length) say("drag in the scene to draw; Q changes the shape, Tab the plane");
  sync(true); H.dirty();
}
function startPick() { S.picking = { origin: null }; say("click a point, drag to set the normal (a click faces the view). Esc cancels"); sync(true); H.dirty(); }

const typing = (e) => { const tn = e.target.tagName; return tn === "TEXTAREA" || tn === "SELECT" || (tn === "INPUT" && !["range", "checkbox", "radio", "button"].includes(e.target.type)); };
function onKey(e) {
  if (!H || !H.show || typing(e)) return;
  const mod = e.ctrlKey || e.metaKey, code = e.code, free = !mod && !e.altKey;
  if (free && code === "KeyD") { halt(e); PN.toggle("draw"); return; }          // the panel; showing it also picks the tool up (onShow below), hiding it leaves the tool as it is
  if (!S.on) return;
  const here = e.target === document.body || e.target === H.scene;
  if (code === "Escape") {
    if (S.draw) { halt(e); cancelDraw(false); } else if (S.extrude) { halt(e); endExtrude(true); } else if (S.picking) { halt(e); pickPlaneEnd(true); }
    else if (S.sel !== null) { halt(e); chooseStroke(S.sel); }
    return;
  }
  if (free && code === "KeyQ") { halt(e); setShape(SHAPES[(SHAPES.indexOf(S.shape) + (e.shiftKey ? 3 : 1)) % 4]); say(`${S.shape}: ${SHAPE_TIP[S.shape]}`); return; }
  if (free && code === "Tab" && here) { halt(e); const i = ROLES.indexOf(S.mode === "view" ? S.role : "depth"); setRole(ROLES[(i + (e.shiftKey ? 2 : 1)) % 3]); return; }
  if (free && !e.shiftKey && /^Digit[123]$/.test(code)) { halt(e); setRole(ROLES[+code[5] - 1]); return; }
  if (free && !e.shiftKey && (code === "KeyX" || code === "KeyY" || code === "KeyZ")) { halt(e); setAxis(code[3].toLowerCase()); return; }
  if (free && code === "KeyP") { halt(e); setLock(!S.locked); return; }
  if (free && code === "KeyC") { halt(e); startPick(); return; }
  if (free && code === "Enter" && selectedRow() && here) { halt(e); selectHits(e.shiftKey); return; }
  if (free && (code === "Delete" || code === "Backspace") && selectedRow() && here && !H.mdl.sel.refs.some((r) => H.C.isMarkRef(r))) { halt(e); removeStroke(S.sel); }
}

// ---------------------------------------------------------------- drawing on the scene
function tagAt(g, x, y, text, color) {
  const w = g.measureText(text).width;
  g.fillStyle = "rgba(0,0,0,.62)"; g.fillRect(x - 3, y - 1, w + 6, 17);
  g.fillStyle = color; g.fillText(text, x, y + 12);
}
function polyPath(g, pts, closed) {
  let open = false;
  g.beginPath();
  pts.forEach((p, i) => { if (!p) { open = false; return; } if (!open) { g.moveTo(p[0], p[1]); open = true; } else g.lineTo(p[0], p[1]); void i; });
  if (closed) g.closePath();
}
function world3(g, pts, closed, stroke, width, fill) {   // a polygon in space, drawn segment by segment so that the near plane clips it
  const n = pts.length;
  if (fill && closed && pts.every(Boolean)) {
    const sp = pts.map(proj);
    if (sp.every(Boolean)) { polyPath(g, sp, true); g.fillStyle = fill; g.fill(); }
  }
  g.strokeStyle = stroke; g.lineWidth = width; g.beginPath();
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    if (!a || !b) continue;
    const s = clipped(a, b);
    if (s) { g.moveTo(s[0][0], s[0][1]); g.lineTo(s[1][0], s[1][1]); }
  }
  g.stroke();
}
const nice = (x) => [0.1, 0.25, 0.5, 1, 2, 5, 10, 20].find((s) => s >= x) || 20;
function drawPlane(g, w, h) {
  const c = lcam(), pl = L.resolvePlane(c, planeSpec(false)), f = L.planeFrame(pl.normal), rgb = ROLE_RGB[pl.role] || ROLE_RGB.free;
  const tgt = H.view.mode === "cam" ? c.target : H.view.pivot;
  const ctr = sub(tgt, mul(pl.normal, dot(pl.normal, tgt) - pl.offset));
  const step = nice(Math.hypot(...sub(c.eye, ctr)) / 12), A0 = Math.round(dot(ctr, f.e1) / step) * step, B0 = Math.round(dot(ctr, f.e2) / step) * step, N = 10;
  const P = (a, b) => add(mul(pl.normal, pl.offset), add(mul(f.e1, a), mul(f.e2, b)));
  g.lineCap = "butt";
  const corners = [P(A0 - N * step, B0 - N * step), P(A0 + N * step, B0 - N * step), P(A0 + N * step, B0 + N * step), P(A0 - N * step, B0 + N * step)].map(proj);
  if (corners.every(Boolean)) { polyPath(g, corners, true); g.fillStyle = `rgba(${rgb},.055)`; g.fill(); g.strokeStyle = `rgba(${rgb},.55)`; g.lineWidth = 1.5; g.stroke(); }
  for (let i = -N; i <= N; i++) {
    const major = Math.round(i + A0 / step) % 5 === 0, major2 = Math.round(i + B0 / step) % 5 === 0;
    for (const [a, b, mj] of [[P(A0 + i * step, B0 - N * step), P(A0 + i * step, B0 + N * step), major], [P(A0 - N * step, B0 + i * step), P(A0 + N * step, B0 + i * step), major2]]) {
      const fade = 1 - Math.abs(i) / (N + 1);
      g.strokeStyle = `rgba(${rgb},${(mj ? 0.55 : 0.26) * (0.4 + 0.6 * fade)})`; g.lineWidth = mj ? 1.2 : 1;
      const s = clipped(a, b);
      if (s) { g.beginPath(); g.moveTo(s[0][0], s[0][1]); g.lineTo(s[1][0], s[1][1]); g.stroke(); }
    }
  }
  g.lineCap = "round";
  const o = P(A0, B0), tip = add(o, mul(pl.normal, Math.max(0.5, step * 2)));      // the normal, so that a plane seen edge on still shows which way it faces
  const so = proj(o), st = proj(tip);
  if (so && st) { g.strokeStyle = `rgba(${rgb},.9)`; g.lineWidth = 2; g.beginPath(); g.moveTo(...so); g.lineTo(...st); g.stroke(); g.fillStyle = `rgba(${rgb},.95)`; g.beginPath(); g.arc(st[0], st[1], 3, 0, 7); g.fill(); }
  const lab = proj(P(A0 - N * step, B0 + N * step)) || so;
  if (lab) { g.font = "12px system-ui, sans-serif"; tagAt(g, clamp(lab[0] + 4, 6, w - 190), clamp(lab[1] - 8, 40, h - 70), `${planeLabel(pl)}  ${fmt(step)} m grid`, `rgb(${rgb})`); }
}
function drawStrokes(g) {
  const sel = S.sel;
  for (const row of strokes()) {
    const p = payloadOf(row);
    if (!p || (!S.on && row.id !== sel)) continue;
    const isSel = row.id === sel, hov = S.hover === row.id, near = Math.abs(row.t - H.app.t) < 0.6;
    const col = isSel ? "rgba(255,255,255,.95)" : `rgba(${MARK},${near ? 0.85 : 0.4})`, ex = S.extrude && S.extrude.row === row ? S.extrude.ex : p.plane.extent;
    g.setLineDash(p.closed ? [] : [7, 4]);
    world3(g, p.world.px, p.closed, col, isSel || hov ? 2.6 : 1.6, isSel ? "rgba(154,209,255,.10)" : null);
    g.setLineDash([]);
    if (ex && p.closed) {                                // the volume: the shape again at each end of the extent, with edges between
      const o = p.plane.offset, n = p.plane.normal, lo = p.world.px.map((q) => q && add(q, mul(n, ex.min - o))), hi = p.world.px.map((q) => q && add(q, mul(n, ex.max - o)));
      world3(g, lo, true, "rgba(154,209,255,.6)", 1.2); world3(g, hi, true, "rgba(154,209,255,.6)", 1.2);
      g.strokeStyle = "rgba(154,209,255,.45)"; g.lineWidth = 1; g.beginPath();
      const k = Math.max(1, Math.floor(lo.length / 12));
      for (let i = 0; i < lo.length; i += k) if (lo[i] && hi[i]) { const s = clipped(lo[i], hi[i]); if (s) { g.moveTo(...s[0]); g.lineTo(...s[1]); } }
      g.stroke();
    }
    if (isSel || hov) {
      const a = p.world.px.find(Boolean), q = a && proj(a);
      if (q) { g.font = "12px system-ui, sans-serif"; tagAt(g, q[0] + 6, q[1] - 20, `s${row.id}  ${p.kind}  ${summary((p.summary && p.summary.inside) || {})}`, "#fff"); }
    }
  }
}
function drawHits(g) {
  const lv = S.sel !== null && liveHits();
  if (!lv) return;
  for (const h of lv.hits) {
    if (h.kind === "performer") continue;
    const q = proj(h.pos);
    if (!q) continue;
    if (h.inside) { g.strokeStyle = HIT; g.lineWidth = 2; g.beginPath(); g.arc(q[0], q[1], h.kind === "fixture" && !h.ref.startsWith("ref:") ? 5 : 8, 0, 7); g.stroke(); g.fillStyle = "rgba(109,255,176,.16)"; g.fill(); }
    else { g.strokeStyle = "rgba(255,255,255,.4)"; g.lineWidth = 1.2; g.beginPath(); g.arc(q[0], q[1], 6, 0, 7); g.stroke(); }
  }
}
function drawPen(g) {
  const d = S.draw;
  if (d) {
    const pts = d.kind === "rect" && d.pts.length === 2 ? [d.pts[0], [d.pts[1][0], d.pts[0][1]], d.pts[1], [d.pts[0][0], d.pts[1][1]]] : d.kind === "ellipse" && d.pts.length === 2 ? L.strokeOutline({ kind: "ellipse", px: d.pts }) : d.pts;
    const closed = d.kind !== "path";
    polyPath(g, pts, closed);
    if (closed) { g.fillStyle = `rgba(${MARK},.12)`; g.fill(); }
    g.strokeStyle = `rgba(${MARK},.95)`; g.lineWidth = 2; g.setLineDash(closed ? [] : [7, 4]); g.stroke(); g.setLineDash([]);
    if (d.kind === "lasso" && d.pts.length > 2) { g.setLineDash([3, 4]); g.strokeStyle = `rgba(${MARK},.5)`; g.beginPath(); g.moveTo(...d.pts[d.pts.length - 1]); g.lineTo(...d.pts[0]); g.stroke(); g.setLineDash([]); }
    const pl = L.resolvePlane(lcam(), d.spec);
    g.font = "12px system-ui, sans-serif";
    const last = d.pts[d.pts.length - 1];
    tagAt(g, last[0] + 12, last[1] + 12, `${d.kind} on ${planeLabel(pl)}${d.flip ? "  (flipped)" : ""}`, `rgb(${MARK})`);
  }
  const X = S.extrude;
  if (X) { const q = proj(X.p.world.centroid); g.font = "12px system-ui, sans-serif"; if (q) tagAt(g, q[0] + 10, q[1] + 10, X.ex ? `volume ${fmt(X.ex.max - X.ex.min)} m  (${fmt(X.ex.min)} to ${fmt(X.ex.max)})` : "flat", "#fff"); }
  const P = S.picking;
  if (P && P.origin) {
    const o = proj(P.origin), n = pickNormal(P);
    if (o) {
      g.strokeStyle = `rgb(${ROLE_RGB.free})`; g.fillStyle = g.strokeStyle; g.lineWidth = 2;
      g.beginPath(); g.arc(o[0], o[1], 5, 0, 7); g.fill();
      const tip = proj(add(P.origin, mul(n, 1.2)));
      if (tip) { g.beginPath(); g.moveTo(...o); g.lineTo(...tip); g.stroke(); g.beginPath(); g.arc(tip[0], tip[1], 4, 0, 7); g.fill(); }
      g.font = "12px system-ui, sans-serif"; tagAt(g, o[0] + 10, o[1] + 8, `normal (${n.map(fmt).join(", ")})`, `rgb(${ROLE_RGB.free})`);
    }
  }
}

// called by app.js at the end of every scene frame
export function draw(g, w, h) {
  if (!H || !H.show || !H.doc) return;
  g.save();
  try {
    if (S.on) drawPlane(g, w, h);
    drawStrokes(g);
    if (S.on || S.sel !== null) drawHits(g);
    drawPen(g);
    if (S.on && w >= 700) {
      g.font = "12px system-ui, sans-serif";
      const text = S.picking ? "custom plane: click a point, drag the normal" : `draw: ${S.shape}  on ${planeLabel(plane(false))}`;
      tagAt(g, 10, h - 24, text, "#cfe6ff");
    }
    if (S.note && performance.now() < S.noteAt) {
      g.font = "13px system-ui, sans-serif";
      let text = S.note, n = text.length;
      while (n > 8 && g.measureText(text).width > w - 24) { n -= 2; text = S.note.slice(0, n).replace(/[ ,(]+$/, "") + "..."; }
      tagAt(g, Math.max(8, (w - g.measureText(text).width) / 2), w < 700 ? 50 : 10, text, "#e6e9ef");
    }
    else if (S.note) { S.note = ""; }
  } finally { g.restore(); }
  sync(false);
}

// ---------------------------------------------------------------- the panel
const CSS = `
#draw { position: absolute; top: 8px; left: 8px; z-index: 4; width: 292px; max-height: calc(100% - 16px); display: flex; flex-direction: column; gap: 6px; pointer-events: none; font-size: 12px; }
#draw > * { pointer-events: auto; }
#draw .lsbar { display: flex; gap: 6px; align-items: center; }
#draw button { min-height: 24px; padding: 0 8px; }
#draw button:hover { border-color: #5a6f9f; color: #fff; }
#draw button:focus-visible, #draw input:focus-visible, #draw select:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
#draw button.on { background: #35538f; border-color: #6d93e0; color: #fff; }
#draw #ls-toggle { background: rgba(14,17,26,.88); backdrop-filter: blur(6px); }
#draw #ls-toggle.on { background: #35538f; }
#draw kbd { font: inherit; font-size: 10px; padding: 0 4px; margin-left: 4px; border: 1px solid #3a4560; border-radius: 3px; color: #aab1c0; }
#draw .lscard { overflow-y: auto; overscroll-behavior: contain; padding: 8px 10px 10px; background: rgba(12,15,23,.9); backdrop-filter: blur(8px); border: 1px solid #2c3750; border-radius: 8px; box-shadow: 0 8px 24px rgba(0,0,0,.45); }
#draw .lscard[hidden] { display: none; }
#draw .lsrow { display: flex; gap: 4px; align-items: center; margin: 4px 0; flex-wrap: wrap; }
#draw .lsk { width: 38px; flex: none; color: var(--dim); font-size: 11px; }
#draw .lsseg { display: flex; } #draw .lsseg button { border-radius: 0; margin-left: -1px; } #draw .lsseg button:first-child { border-radius: 4px 0 0 4px; margin-left: 0; } #draw .lsseg button:last-child { border-radius: 0 4px 4px 0; }
#draw input[type=number] { width: 62px; min-height: 24px; padding: 0 4px; font-variant-numeric: tabular-nums; }
#draw select { min-height: 24px; padding: 0 4px; }
#draw h4 { margin: 10px 0 4px; font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--dim); display: flex; justify-content: space-between; }
#draw .lscard:not(.more) .lsmore { display: none; }
#draw .lsnote { min-height: 30px; color: #aab1c0; font-variant-numeric: tabular-nums; }
#draw .lsempty { color: var(--faint); padding: 6px 2px; line-height: 1.5; }
#draw .lslist { max-height: 168px; overflow-y: auto; margin: 0 -4px; padding: 0 4px; }
#draw .lsitem { display: flex; align-items: center; gap: 6px; min-height: 28px; padding: 0 4px; border-left: 2px solid transparent; border-radius: 3px; cursor: pointer; white-space: nowrap; transition: background-color .09s; }
#draw .lsitem:hover { background: var(--hover); }
#draw .lsitem.sel { background: rgba(154,209,255,.14); border-left-color: rgb(${MARK}); }
#draw .lsitem .id { color: rgb(${MARK}); font-weight: 600; min-width: 26px; }
#draw .lsitem .what { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
#draw .lsitem .when { color: var(--faint); font-variant-numeric: tabular-nums; }
#draw .lsitem .x { min-height: 20px; padding: 0 6px; border-color: transparent; background: transparent; color: #8b93a3; }
#draw .lsitem .x:hover { color: #fff; background: #3a2226; border-color: #6b3a40; }
#draw pre { margin: 6px 0 0; padding: 6px 8px; max-height: 180px; overflow: auto; white-space: pre-wrap; word-break: break-word; background: #0b0e15; border: 1px solid #202737; border-radius: 4px; font: 11.5px/1.45 ui-monospace, Menlo, Consolas, monospace; color: #cfd6e4; }
#draw pre:empty { display: none; }
#draw label { display: inline-flex; align-items: center; gap: 4px; }
@media (max-width: 900px), (max-height: 500px) and (pointer: coarse) {
  #draw { top: auto; bottom: 8px; width: auto; right: 8px; max-height: 50%; flex-direction: column-reverse; }
  #draw .lsnote, #draw kbd { display: none; }
  #draw .lscard { padding: 6px 8px 8px; } #draw .lsrow { margin: 3px 0; } #draw h4 { margin-top: 8px; }
  #draw button, #draw select, #draw input[type=number] { min-height: 34px; }
  #draw .lslist { max-height: 120px; }
}`;
const seg = (group, items, tips = {}) => `<div class="lsseg" data-group="${group}">${items.map((v) => `<button type="button" data-v="${v}" data-tip="${tips[v] || v}">${v}</button>`).join("")}</div>`;
function build(main) {
  const st = Object.assign(document.createElement("style"), { textContent: CSS });
  document.head.append(st);
  root = Object.assign(document.createElement("div"), { id: "draw" });
  root.innerHTML = `
  <div class="lsbar"><button id="ls-toggle" type="button" data-tip="Draw a lasso, path, rectangle or ellipse on a working plane; the card then says what is under it (D)">draw<kbd>D</kbd></button><button id="ls-more" type="button" hidden data-tip="Show or hide the rest of the card: world planes, offset, strokes, ask">more</button></div>
  <div class="lscard" hidden role="group" aria-label="draw tool">
    <div class="lsrow"><span class="lsk">shape</span>${seg("shape", SHAPES, SHAPE_TIP)}</div>
    <div class="lsrow"><span class="lsk">plane</span>${seg("role", ROLES, ROLE_TIP)}</div>
    <div class="lsmore">
    <div class="lsrow"><span class="lsk">world</span>${seg("axis", AXES, { x: "World plane, x constant (X)", y: "World plane, y constant: a floor or ceiling (Y)", z: "World plane, z constant (Z)" })}<button type="button" data-act="custom" data-tip="Click a point and drag the normal (C)">custom</button></div>
    <div class="lsrow"><span class="lsk"></span><button type="button" data-act="lock" data-tip="Keep this plane while orbiting (P)">lock</button>
      <label data-tip="Where the plane sits along its normal, in metres. Ctrl+wheel moves it"><span class="dim">offset</span><input id="ls-off" type="number" step="0.05" aria-label="plane offset in metres"></label>
      <button type="button" data-act="auto" data-tip="Put the plane back through the view target">auto</button></div>
    <div class="lsrow" id="ls-normal"><span class="lsk">normal</span><input type="number" step="0.05" data-n="0" aria-label="normal x"><input type="number" step="0.05" data-n="1" aria-label="normal y"><input type="number" step="0.05" data-n="2" aria-label="normal z"></div>
    <div class="lsrow"><span class="lsk"></span><button type="button" data-act="fromsel" data-tip="A plane through the selected performers, lamps or points">from selection</button><button type="button" data-act="fromstroke" data-tip="The plane of the chosen stroke (or the last one)">from stroke</button></div>
    </div>
    <div class="lsnote" id="ls-note" role="status"></div>
    <div class="lsmore">
    <h4><span>strokes</span><span id="ls-count"></span></h4>
    <div class="lslist" id="ls-list" role="listbox" aria-label="strokes"></div>
    </div>
    <div class="lsrow" id="ls-actions"><button type="button" data-act="hits" data-tip="Select what is inside the chosen stroke (Enter; Shift+Enter: performers only)">select hits<kbd>Enter</kbd></button><button type="button" data-act="copy" data-tip="Copy the lasso.v1 payload of the chosen stroke">copy json</button><button type="button" data-act="save" data-tip="Save the payload as a .json file">save</button></div>
    <div class="lsmore">
    <div class="lsrow" id="ls-vol"><span class="lsk">volume</span><input type="number" step="0.05" data-x="min" aria-label="volume from"><span class="dim">to</span><input type="number" step="0.05" data-x="max" aria-label="volume to"><button type="button" data-act="flat" data-tip="Back to a flat stroke">flat</button></div>
    <h4><span>ask</span><span class="dim">same as the agent API</span></h4>
    <div class="lsrow"><span class="lsk">what</span><select id="ls-op" aria-label="question"><option value="inside">what is inside</option><option value="near">what is near</option><option value="place">can I place</option></select>
      <span data-for="near"><input type="number" id="ls-dist" min="0" step="5" aria-label="distance"><select id="ls-unit" aria-label="distance unit"><option value="px">px</option><option value="m">m</option></select></span></div>
    <div class="lsrow" data-for="place"><span class="lsk">at</span><select id="ls-axis" aria-label="axis or role"><option value="height">height</option><option value="depth">depth</option><option value="length">length</option><option value="x">x</option><option value="y">y</option><option value="z">z</option></select><span class="dim">=</span><input type="number" id="ls-value" step="0.25" aria-label="value in metres"><span class="dim">m</span></div>
    <div class="lsrow" data-for="place"><span class="lsk">size</span><input type="number" id="ls-w" min="0.05" step="0.25" aria-label="width in metres"><span class="dim">x</span><input type="number" id="ls-h" min="0.05" step="0.25" aria-label="height in metres"><span class="dim">m</span></div>
    <div class="lsrow" data-for="place"><span class="lsk">clear</span><input type="number" id="ls-clear" min="0" step="0.05" aria-label="clearance in metres"><span class="dim">m, next</span><input type="number" id="ls-next" min="0" step="1" aria-label="seconds to look ahead"><span class="dim">s</span></div>
    <div class="lsrow"><button type="button" data-act="ask" id="ls-ask" data-tip="Ask the question about the chosen stroke, at the playhead (Ctrl+Enter)">ask</button><button type="button" data-act="copyans" data-tip="Copy the answer as JSON">copy answer</button></div>
    <pre id="ls-answer" aria-live="polite"></pre>
    </div>
  </div>`;
  main.append(root);
  PN.register({ id: "draw", title: "Draw", els: root, head: root.querySelector(".lsbar"), collapsible: true, keys: "D", dock: "float", defaultHidden: () => !PN.onPhone(),
    canClose: () => !S.draw && !S.extrude && !S.picking, onShow: (by) => { if (by !== "restore" && !S.on) setOn(true); } });
  for (const k of ["toggle", "more", "card", "note", "list", "count", "off", "normal", "actions", "vol", "op", "dist", "unit", "axis", "value", "w", "h", "clear", "next", "answer", "ask"]) el[k] = root.querySelector(k === "card" ? ".lscard" : "#ls-" + k);
  root.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const grp = b.closest("[data-group]"), act = b.dataset.act;
    if (b.id === "ls-toggle") return setOn(!S.on);
    if (b.id === "ls-more") { S.more = !S.more; sync(true); return; }
    if (grp) { const v = b.dataset.v; if (grp.dataset.group === "shape") setShape(v); else if (grp.dataset.group === "role") setRole(v); else setAxis(v); return; }
    if (act === "custom") startPick();
    else if (act === "lock") setLock(!S.locked);
    else if (act === "auto") { S.offset = null; relock(); sync(true); H.dirty(); }
    else if (act === "fromsel") fromSelection();
    else if (act === "fromstroke") fromLastStroke();
    else if (act === "hits") selectHits(false);
    else if (act === "copy") exportJson(false);
    else if (act === "save") exportJson(true);
    else if (act === "flat") { const r = selectedRow(); if (r) setExtent(r, null, `flatten s${r.id}`); }
    else if (act === "ask") ask();
    else if (act === "copyans") { if (S.answerData) copyText(JSON.stringify(L.roundDeep(S.answerData, 4), null, 1), "answer"); }
  });
  const num = (node, fn) => node.addEventListener("change", () => { const v = Number(node.value); if (Number.isFinite(v)) fn(v); });
  num(el.off, setOffset);
  root.querySelectorAll("[data-n]").forEach((n) => n.addEventListener("change", () => {
    const v = [...root.querySelectorAll("[data-n]")].map((q) => Number(q.value));
    if (v.every(Number.isFinite) && Math.hypot(...v) > 1e-6) { S.custom = { normal: unit(v), origin: S.custom ? S.custom.origin : plane(false).origin }; S.mode = "custom"; sync(true); H.dirty(); }
  }));
  root.querySelectorAll("[data-x]").forEach((n) => n.addEventListener("change", () => {
    const r = selectedRow(), p = r && payloadOf(r), v = Number(n.value);
    if (!p || !p.closed || !Number.isFinite(v)) return;
    const cur = p.plane.extent || { min: p.plane.offset, max: p.plane.offset };
    const ex = { ...cur, [n.dataset.x]: v };
    setExtent(r, ex.max - ex.min < 0.01 ? null : { min: Math.min(ex.min, ex.max), max: Math.max(ex.min, ex.max) }, `edit volume of s${r.id}`);
  }));
  el.op.addEventListener("change", () => { S.ask.op = el.op.value; sync(true); });
  el.unit.addEventListener("change", () => { S.ask.unit = el.unit.value; el.dist.value = S.ask.dist = S.ask.unit === "m" ? 1 : 40; });
  el.axis.addEventListener("change", () => { S.ask.axis = el.axis.value; });
  num(el.dist, (v) => { S.ask.dist = v; }); num(el.value, (v) => { S.ask.value = v; }); num(el.w, (v) => { S.ask.w = v; }); num(el.h, (v) => { S.ask.h = v; });
  num(el.clear, (v) => { S.ask.clearance = v; }); num(el.next, (v) => { S.ask.next = v; });
  root.addEventListener("keydown", (e) => {                 // a field keeps its keys; Enter in one asks
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") e.stopPropagation();
    if (e.key === "Enter" && e.target.tagName === "INPUT") { e.target.dispatchEvent(new Event("change")); if (e.ctrlKey || e.metaKey || e.target.closest("[data-for]")) ask(); }
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) ask();
    else if (e.key === "Escape") { e.target.blur(); }
  });
  el.list.addEventListener("click", (e) => {
    const item = e.target.closest(".lsitem");
    if (!item) return;
    const id = +item.dataset.id;
    if (e.target.closest(".x")) removeStroke(id); else chooseStroke(id);
  });
  el.list.addEventListener("pointerover", (e) => { const item = e.target.closest(".lsitem"), id = item ? +item.dataset.id : null; if (id !== S.hover) { S.hover = id; H.dirty(); } });
  el.list.addEventListener("pointerleave", () => { if (S.hover !== null) { S.hover = null; H.dirty(); } });
  el.list.addEventListener("dblclick", (e) => { const item = e.target.closest(".lsitem"); if (item) { S.sel = +item.dataset.id; selectHits(false); } });
}
function setVal(input, v) { if (document.activeElement !== input) { const s = String(v); if (input.value !== s) input.value = s; } }
function sync(force) {
  if (!root || !H || !H.doc) return;
  const rows = strokes(), pl = S.on && H.cam ? plane(false) : null;      // the camera exists after the first frame
  const sig = JSON.stringify([S.more, S.on, S.shape, S.mode, S.role, S.axis, S.locked, pl && [pl.role, r2(pl.offset), pl.normal.map(r2)], S.sel, rows.map((r) => [r.id, r.json.length]), S.ask.op, S.ask.unit, S.answer, !!S.picking,
    S.note && performance.now() < S.noteAt ? S.note : "", H.show.id, S.sel !== null && ((payloadOf(selectedRow() || { json: "" }) || { plane: {} }).plane.extent || 0)]);
  if (!force && sig === S.sig) return;
  S.sig = sig;
  el.toggle.classList.toggle("on", S.on);
  el.toggle.setAttribute("aria-pressed", String(S.on));
  el.card.hidden = !S.on && !(rows.length && S.sel !== null);
  el.more.hidden = el.card.hidden; el.more.textContent = S.more ? "less" : "more"; el.card.classList.toggle("more", S.more);
  if (el.card.hidden) return;
  const mode = S.mode;
  root.querySelectorAll('[data-group="shape"] button').forEach((b) => b.classList.toggle("on", b.dataset.v === S.shape));
  root.querySelectorAll('[data-group="role"] button').forEach((b) => b.classList.toggle("on", mode === "view" && b.dataset.v === S.role));
  root.querySelectorAll('[data-group="axis"] button').forEach((b) => b.classList.toggle("on", mode === "world" && b.dataset.v === S.axis));
  root.querySelector('[data-act="custom"]').classList.toggle("on", mode === "custom" || !!S.picking);
  const lock = root.querySelector('[data-act="lock"]');
  lock.classList.toggle("on", S.locked); lock.disabled = mode !== "view";
  root.querySelector('[data-act="auto"]').disabled = S.offset === null;
  if (pl) setVal(el.off, r2(pl.offset));
  el.normal.style.display = mode === "custom" ? "" : "none";
  if (pl && mode === "custom") root.querySelectorAll("[data-n]").forEach((n, i) => setVal(n, r2(pl.normal[i])));
  const row = selectedRow(), p = row && payloadOf(row);
  const sc = row && p && p.summary && p.summary.inside, sn = sc && Object.values(sc).reduce((x, y) => x + y, 0);
  el.note.textContent = S.note && performance.now() < S.noteAt ? S.note : row && sc ? `s${row.id}: ${sn} inside (${summary(sc)}) on ${planeLabel(p.plane)}` : S.on ? `${pl ? planeLabel(pl) : "plane"}. ${S.shape}: ${SHAPE_TIP[S.shape]}` : "";
  el.count.textContent = rows.length ? String(rows.length) : "";
  el.list.replaceChildren();
  if (!rows.length) el.list.append(Object.assign(document.createElement("div"), { className: "lsempty", textContent: "Nothing drawn yet. Drag in the scene to draw; a stroke lists what is under it here." }));
  for (const r of rows) {
    const q = payloadOf(r), counts = (q && q.summary && q.summary.inside) || {}, item = document.createElement("div");
    item.className = "lsitem" + (r.id === S.sel ? " sel" : ""); item.dataset.id = r.id; item.setAttribute("role", "option"); item.setAttribute("aria-selected", String(r.id === S.sel));
    const pn = q ? (q.plane.mode === "custom" ? "custom" : `${q.plane.role} ${q.plane.axis || ""}`.trim()) : "?";
    item.dataset.tip = q ? `s${r.id}: ${q.kind} on ${pn} = ${fmt(q.plane.offset)} m${q.plane.extent ? ", volume" : ""}. Inside: ${summary(counts)}` : "unreadable stroke";
    item.innerHTML = `<span class="id">s${r.id}</span><span class="what"></span><span class="when"></span><button class="x" type="button" aria-label="delete s${r.id}" data-tip="Delete this stroke (Del; undoable)">x</button>`;
    item.querySelector(".what").textContent = `${r.kind} ${pn} ${q ? fmt(q.plane.offset) : ""}  ${Object.values(counts).reduce((a, b) => a + b, 0)} in`;
    item.querySelector(".when").textContent = `bar ${r2(H.show.bar(r.t))}`;
    el.list.append(item);
  }
  el.actions.style.display = row ? "" : "none";
  el.vol.style.display = row && p && p.closed ? "" : "none";
  if (row && p && p.closed) { const ex = p.plane.extent; setVal(root.querySelector('[data-x="min"]'), r2(ex ? ex.min : p.plane.offset)); setVal(root.querySelector('[data-x="max"]'), r2(ex ? ex.max : p.plane.offset)); }
  const A = S.ask;
  setVal(el.op, A.op); setVal(el.dist, A.dist); setVal(el.unit, A.unit); setVal(el.axis, A.axis); setVal(el.value, A.value); setVal(el.w, A.w); setVal(el.h, A.h); setVal(el.clear, A.clearance); setVal(el.next, A.next);
  root.querySelectorAll("[data-for]").forEach((n) => { n.style.display = n.dataset.for === A.op ? "" : "none"; });
  el.ask.disabled = !row; el.ask.dataset.tip = row ? "Ask the question about the chosen stroke, at the playhead (Ctrl+Enter)" : "Choose a stroke first";
  if (el.answer.textContent !== S.answer) el.answer.textContent = S.answer;
}

// ---------------------------------------------------------------- hooks
export function init(host) {
  H = host;
  build(host.scene.parentElement);
  const main = host.scene.parentElement;
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) main.addEventListener(type, type === "pointerdown" ? onDown : type === "pointermove" ? onMove : onUp, true);
  main.addEventListener("wheel", onWheel, { capture: true, passive: false });
  addEventListener("keydown", onKey, true);
  window.lassoUi = { state: S, L, plane, payloadOf, sceneAt, lcam, ask, setOn, commit, selectHits, removeStroke, chooseStroke, setOffset, setRole, setAxis, setLock, setShape, startPick, fromSelection, fromLastStroke, setExtent,
    selectedRow, liveHits, sync };
}
// a new show was opened: the plane and the choice start afresh
export function reset() { S.sel = null; S.live = null; S.liveKey = ""; S.draw = null; S.extrude = null; S.picking = null; S.answer = ""; S.answerData = null; S.hover = null; cache.clear(); if (H) { sync(true); H.dirty(); } }
