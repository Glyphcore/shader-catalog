// Browser version of viewer/inspector.py: stick rigs and fixtures in an orbit camera, per-performer lanes, marks.
// Reads the data web/pack.py writes. Music and marks files come from the person using it and stay in their browser.
import * as M from "./marks.js";
import * as C from "./choreo_core.js";
import { createTree } from "./choreo_tree.js";
import { initTips, tipFor } from "./choreo_tip.js";
import * as TK from "./tracks_ui.js";
import * as LS from "./lasso_ui.js";
import * as CM from "./ctxmenu.js";
import * as LN from "./lanes_ui.js";
import * as PN from "./panels.js";

const LANE_COLORS = { motif: [.35, .75, 1], pivot: [1, .6, .25], arm: [.55, 1, .55], drop: [1, .3, .3],
  formation: [.75, .6, 1], light: [1, .9, .35], screen: [.35, 1, .9], camera: [.8, .8, .8] };
const AXES = [[1, .3, .3], [.35, 1, .35], [.35, .55, 1]];
const CHAINS = { l_arm: ["l_shoulder", "l_elbow", "l_wrist", "l_hand"], r_arm: ["r_shoulder", "r_elbow", "r_wrist", "r_hand"],
  l_leg: ["l_hip", "l_knee", "l_ankle", "l_toe"], r_leg: ["r_hip", "r_knee", "r_ankle", "r_toe"],
  spine: ["hips", "chest", "neck", "head"] };

const $ = (id) => document.getElementById(id);
const rgba = (c, a = 1) => `rgba(${c[0] * 255 | 0},${c[1] * 255 | 0},${c[2] * 255 | 0},${a})`;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => mul(a, 1 / Math.max(1e-6, Math.hypot(...a)));
const round3 = (x) => Math.round(x * 1000) / 1000;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const SEL = "#ffd832";                                 // the selection colour everywhere: tree, scene, timeline
function el(tag, props = {}, ...kids) {
  const { tip, ...rest } = props, e = Object.assign(document.createElement(tag), rest);
  if (tip) e.dataset.tip = tip;                        // tooltips come from choreo_tip.js (400 ms, never on touch)
  e.append(...kids.filter((k) => k !== null && k !== undefined));
  return e;
}
const button = (label, fn) => el("button", { textContent: label, onclick: fn });
function setText(node, text) { if (node.textContent !== text) node.textContent = text; }

// ---------------------------------------------------------------- data
const F16 = new Float32Array(65536);
for (let i = 0; i < 65536; i++) {
  const s = i & 0x8000 ? -1 : 1, e = (i >> 10) & 31, m = i & 1023;
  F16[i] = e === 31 ? (m ? NaN : s * Infinity) : e === 0 ? s * m * 2 ** -24 : s * (1024 + m) * 2 ** (e - 25);
}
async function fetchHalf(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  let buf = await r.arrayBuffer();
  const head = new Uint8Array(buf, 0, 2);
  if (head[0] === 0x1f && head[1] === 0x8b) {
    buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }
  return new Uint16Array(buf);
}

class Show {
  static async load(id, title) {
    const s = new Show();
    const dir = `data/${id}/`;
    const meta = await (await fetch(dir + "meta.json")).json();
    Object.assign(s, meta, { id, title, dir, duration: meta.frames / meta.fps });
    [s.motion, s.cam, s.act] = await Promise.all([fetchHalf(dir + "motion.bin.gz"), fetchHalf(dir + "cam.bin.gz"),
      meta.activity ? fetchHalf(dir + "activity.bin.gz").catch(() => null) : null]);
    s.chunks = new Map();
    s.lastFix = null;
    await s.want(0);
    return s;
  }
  frameAt(t) { return clamp(Math.round(t * this.fps), 0, this.frames - 1); }
  joint(p, j, t) {
    const n = this.frames, o = ((p * this.joints.length + j) * 3) * n + this.frameAt(t);
    const v = [F16[this.motion[o]], F16[this.motion[o + n]], F16[this.motion[o + 2 * n]]];
    return Number.isNaN(v[0] + v[1] + v[2]) ? null : v;
  }
  // what fixture group g does at frame k: 0 lit share, 1 brightness, 2-4 colour, 5 aim speed, 6 onset
  act1(g, c, k) { return F16[this.act[(g * 7 + c) * this.frames + k]]; }
  camera(t) { const k = this.frameAt(t); return [0, 1, 2, 3, 4, 5, 6].map((i) => F16[this.cam[i * this.frames + k]]); }
  want(n) {                                           // fetch a 10 s block of fixtures, keeping the last few
    if (n < 0 || n * this.chunk >= this.frames) return null;
    let c = this.chunks.get(n);
    if (!c) {
      c = { data: null };
      c.done = fetchHalf(`${this.dir}fix_${String(n).padStart(3, "0")}.bin.gz`)
        .then((d) => { c.data = d; dirty(); }).catch((e) => { this.chunks.delete(n); status(e.message); });
      this.chunks.set(n, c);
      for (const key of this.chunks.keys()) if (this.chunks.size > 8 && key !== n) this.chunks.delete(key);
    }
    return c.done;
  }
  // the fixtures of the current frame: get(i, field); the previous frame stays up while a block is loading
  fixturesAt(t) {
    if (!this.fixtures.length) return null;
    const k = this.frameAt(t), n = Math.floor(k / this.chunk);
    this.want(n); this.want(n + 1);
    const c = this.chunks.get(n);
    if (!c || !c.data) return this.lastFix;
    const count = Math.min(this.chunk, this.frames - n * this.chunk), at = k - n * this.chunk, data = c.data;
    this.lastFix = (i, f) => F16[data[(i * 10 + f) * count + at]];
    return this.lastFix;
  }
  active(t, who) { return this.events.filter((e) => e.t0 <= t && t < e.t1 && (!who || !e.who.length || e.who.includes(who))); }
  state(t, who) {
    const x = this.transitions.find((x) => x.who === who && x.t0 <= t && t < x.t1);
    if (x) return `${x.from} > ${x.to} ${Math.floor(100 * (t - x.t0) / Math.max(1e-6, x.t1 - x.t0))}% ${x.how || ""}`;
    const names = this.active(t, who).filter((e) => e.who.length && !["light", "screen", "camera"].includes(e.lane))
      .map((e) => `${e.name} ${Math.floor(100 * (t - e.t0) / Math.max(1e-6, e.t1 - e.t0))}%`);
    return names.join(" + ") || "hold";
  }
  clock() { return { bpm: this.bpm, beat0: this.beat0, bar_times: this.bar_times }; }
  bar(t) { return M.barAt(this.clock(), t); }
  timeOfBar(b) { return M.timeAt(this.clock(), b); }
}

// ---------------------------------------------------------------- state
let show = null, doc = null;
const app = { t: 0, playing: false, speed: 1, spanBars: 8 };
const view = { yaw: 0, pitch: .12, dist: 14, fov: 40, pivot: [0, 1.5, 0], mode: "orbit" };
// The one model (choreo_core.js): selection, hover and the solo / hide / lock flags live here, once.
// ui.sel (the old tuples), ui.chosen, ui.visible and ui.groupOn are derived from it, never written to.
const mdl = { tree: null, sel: C.emptySel(), hover: null, flags: C.emptyFlags(), expanded: [], extra: {}, history: new C.History(200),
  multi: false, v: { tree: 0, flags: 0, sel: 0, ex: 0 }, res: null, resKey: "", leg: null, legKey: "", ptSig: "" };
const ui = { target: null, anchor: null, targetT: 0, drag: null,
  dragMode: "select", placing: false, pathKind: 0, handles: [], lanes: {}, wideLanes: [], scrubStart: null,
  hits: [], heads: [], markDrag: null, idOf: new Map(), byId: new Map(), evHover: null, press: null, marquee: null, scrubbing: false };
Object.defineProperties(ui, {
  sel: { get: () => legacy().items, set: (items) => select(items) },
  chosen: { get: () => legacy().chosen },
  visible: { get: () => resolved().perf },
  groupOn: { get: () => resolved().group },
  hover: { get: () => mdl.hover },
});
let need = true;
const dirty = () => { need = true; };
let statusTimer = 0;
function status(msg) { $("status").textContent = msg; clearTimeout(statusTimer); statusTimer = setTimeout(() => $("status").textContent = "", 5000); }

const phone = matchMedia("(max-width: 900px), (max-height: 500px) and (pointer: coarse)");

// ---------------------------------------------------------------- camera
let cam = null;
function makeCamera(w, h) {
  let eye, at, fov;
  if (view.mode === "cam") {
    const c = show.camera(app.t);
    eye = c.slice(0, 3); at = c.slice(3, 6); fov = c[6] || 40;
  } else {
    const cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
    eye = add(view.pivot, mul([Math.sin(view.yaw) * cp, sp, Math.cos(view.yaw) * cp], view.dist));
    at = view.pivot; fov = view.fov;
  }
  const f = unit(sub(at, eye));
  let r = cross(f, [0, 1, 0]);
  if (Math.hypot(...r) < 1e-5) r = [1, 0, 0];
  r = unit(r);
  cam = { eye, r, u: cross(r, f), f, focal: .5 * h / Math.tan(fov * Math.PI / 360), cx: w / 2, cy: h / 2 };
}
// the camera's right, up and forward for a given orbit angle
function axes(yaw, pitch) {
  const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
  return [[cy, 0, -sy], [-sy * sp, cp, -cy * sp], [-sy * cp, -sp, -cy * cp]];
}
// leaving the show camera: carry its pose over, so the first turn, pan or zoom does not jump
function adoptCam() {
  if (view.mode !== "cam") return;
  const c = show.camera(app.t), at = c.slice(3, 6), d = sub(c.slice(0, 3), at), far = Math.hypot(...d);
  view.mode = "orbit";
  if (!(far > .01)) return;
  view.pivot = at;
  view.yaw = Math.atan2(d[0], d[2]); view.pitch = Math.asin(clamp(d[1] / far, -1, 1));
  view.dist = clamp(far * Math.tan((c[6] || 40) * Math.PI / 360) / Math.tan(view.fov * Math.PI / 360), 1.5, 120);
}
// what a turn goes round: the middle of the selection, or with nothing selected the look-at point
function orbitCentre() {
  const fix = show.fixturesAt(app.t), found = ui.sel.map((s) => itemPos(s, fix)).filter(Boolean).concat(handleMarks().map(markPos));
  return found.length ? mul(found.reduce(add, [0, 0, 0]), 1 / found.length) : null;
}
// turning about a point swings camera and look-at together, so the point stays where it is on screen
function rotateView(dyaw, dpitch, about) {
  adoptCam();
  const before = about && axes(view.yaw, view.pitch), off = about && sub(view.pivot, about);
  const local = about && before.map((a) => dot(off, a));
  view.yaw += dyaw;
  view.pitch = clamp(view.pitch + dpitch, Math.min(-.2, view.pitch), Math.max(1.54, view.pitch));
  if (about) view.pivot = axes(view.yaw, view.pitch).reduce((p, a, i) => add(p, mul(a, local[i])), about);
}
const toView = (p) => { const d = sub(p, cam.eye); return [dot(d, cam.r), dot(d, cam.u), dot(d, cam.f)]; };
const toScreen = (v) => [cam.cx + v[0] * cam.focal / v[2], cam.cy - v[1] * cam.focal / v[2]];
const project = (p) => { const v = toView(p); return v[2] < .1 ? null : toScreen(v); };
function segment(g, a, b) {                           // a line in space, clipped at the near plane
  let va = toView(a), vb = toView(b);
  const near = .1;
  if (va[2] < near && vb[2] < near) return;
  if (va[2] < near) va = add(va, mul(sub(vb, va), (near - va[2]) / (vb[2] - va[2])));
  if (vb[2] < near) vb = add(vb, mul(sub(va, vb), (near - vb[2]) / (va[2] - vb[2])));
  g.moveTo(...toScreen(va)); g.lineTo(...toScreen(vb));
}
function line(g, a, b, color, width) { g.strokeStyle = color; g.lineWidth = width; g.beginPath(); segment(g, a, b); g.stroke(); }
function disc(g, p, r, color) { g.fillStyle = color; g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.fill(); }
function ring(g, p, r, color, w = 2) { g.strokeStyle = color; g.lineWidth = w; g.beginPath(); g.arc(p[0], p[1], r, 0, 7); g.stroke(); }
function tag(g, x, y, text, color, centred, back = .65) {
  const w = g.measureText(text).width;
  if (centred) x -= w / 2;
  g.fillStyle = `rgba(0,0,0,${back})`; g.fillRect(x - 3, y - 1, w + 6, 17);
  g.fillStyle = color; g.fillText(text, x, y + 12);
}

function frameStage() {
  const lo = [], hi = [], samples = [[], [], []];
  const step = Math.max(1, Math.floor(show.frames / 200)) / show.fps;
  for (let t = 0; t < show.duration; t += step)
    show.performers.forEach((_, p) => show.joints.forEach((_, j) => {
      const v = show.joint(p, j, t);
      if (v) for (let a = 0; a < 3; a++) samples[a].push(v[a]);
    }));
  for (let a = 0; a < 3; a++) {
    const s = samples[a].sort((x, y) => x - y);
    lo[a] = s.length ? s[Math.floor(s.length * .02)] : [-6, 0, -3][a];
    hi[a] = s.length ? s[Math.floor(s.length * .98)] : [6, 3, 3][a];
  }
  view.pivot = mul(add(lo, hi), .5);
  view.dist = Math.max(8, Math.hypot(...sub(hi, lo)) * 1.15);
  const aspect = scene.clientWidth / Math.max(1, scene.clientHeight);
  if (aspect < 1.3) view.dist = Math.min(120, Math.max(view.dist, ((hi[0] - lo[0]) / 2 + .6) / (Math.tan(view.fov * Math.PI / 360) * aspect)));
  view.yaw = 0; view.pitch = .12; view.mode = "orbit";
}

// ---------------------------------------------------------------- selection and marks
// ---- the model's derived views (cached by version counters, rebuilt only when the tree or the flags change)
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
function resolved() {
  const key = mdl.v.tree + "." + mdl.v.flags;
  if (mdl.res && mdl.resKey === key) return mdl.res;
  const t = mdl.tree, r = C.resolveAll(t, mdl.flags), P = show.performers.length, J = show.joints.length, N = show.fixtures.length;
  const joint = new Uint8Array(P * J), lockJoint = new Uint8Array(P * J), fx = new Uint8Array(N), lockFx = new Uint8Array(N);
  for (let k = 0; k < P * J; k++) { joint[k] = r.visible[t.jointNode[k]]; lockJoint[k] = r.locked[t.jointNode[k]]; }
  for (let i = 0; i < N; i++) { fx[i] = r.visible[t.fxNode[i]]; lockFx[i] = r.locked[t.fxNode[i]]; }
  const group = {};
  for (const n of t.nodes) if (n.kind === "grp") group[n.label] = !!r.visible[t.index.get(n.ref)];
  mdl.resKey = key;
  return mdl.res = { perf: show.performers.map((_, i) => !!r.visible[t.perfNode[i]]), lockPerf: show.performers.map((_, i) => !!r.locked[t.perfNode[i]]),
    joint, lockJoint, fx, lockFx, group, pt: Uint8Array.from(t.ptNode, (ni) => r.visible[ni]), lockPt: Uint8Array.from(t.ptNode, (ni) => r.locked[ni]),
    nodeVisible: r.visible, nodeLocked: r.locked, anySolo: r.anySolo };
}
function legacy() {                                    // the old selection tuples, derived from the refs (hidden things left out)
  if (!show || !mdl.tree) return { items: [], chosen: new Set(), joints: new Set(), fixtures: new Set(), points: new Set() };
  const key = mdl.v.tree + "." + mdl.v.flags + "." + mdl.v.sel;
  if (mdl.leg && mdl.legKey === key) return mdl.leg;
  const R = resolved(), J = show.joints.length, items = C.legacyOf(mdl.tree, mdl.sel.refs, R.nodeVisible);
  const joints = new Set(), fixtures = new Set(), points = new Set();
  for (const s of items) { if (s[0] === "joint") joints.add(s[1] * J + s[2]); else if (s[0] === "fixture") fixtures.add(s[1]); else points.add(s[1]); }
  mdl.legKey = key;
  return mdl.leg = { items, joints, fixtures, points, chosen: new Set(C.chosenOf(mdl.tree, mdl.sel.refs).filter((i) => R.perf[i])) };
}
function refOfItem(item) {                              // an old tuple as a ref
  if (item[0] === "mark") return item[1];
  const t = mdl.tree, J = show.joints.length;
  const ni = item[0] === "joint" ? t.jointNode[item[1] * J + item[2]] : item[0] === "point" ? t.ptNode[item[1]] : t.fxNode[item[1]];
  return ni === undefined ? null : t.nodes[ni].ref;
}
const lockedItem = (item) => { if (item[0] === "mark") return markLocked(item[1]); const R = resolved(); return !!(item[0] === "joint" ? R.lockJoint[item[1] * show.joints.length + item[2]] : item[0] === "point" ? R.lockPt[item[1]] : R.lockFx[item[1]]); };
const sameSel = (a, b) => a.primary === b.primary && a.anchor === b.anchor && a.refs.length === b.refs.length && a.refs.every((r, i) => r === b.refs[i]);
// every way of changing the selection ends here. source: "tree" | "scene" | "app" (the scene reveals its pick in the tree)
function setSel(next, source = "app") {
  if (sameSel(next, mdl.sel)) return;
  mdl.sel = next; mdl.v.sel++;
  if (!next.refs.length && mdl.multi) setMulti(false);
  place(); panels(); dirty(); treeUi.render(); treeMeta(); markRowsSel();
  if (source === "scene" && next.primary && next.refs.length < 3) treeUi.reveal(next.primary);
  announce(next.refs.length ? C.cardOf(mdl.tree, next.refs).title + (next.refs.length > 1 ? "" : ", selected") : "selection cleared");
}
function setMulti(on) { mdl.multi = on; $("multibar").classList.toggle("on", on); treeMeta(); }
function treeMeta() {
  const n = mdl.sel.refs.length;
  setText($("treemeta"), n ? `${n} selected` : "");
  setText($("multitext"), `${n} selected`);
}
const live = $("live");
function announce(text) { live.textContent = ""; setTimeout(() => { live.textContent = text; }); }

// ---- hover: one ref, written by the tree rows and by the scene, read by both (and, later, by the timeline)
const hoverListeners = [];
let hoverCache = null, hoverTimer = 0, hoverHeld = false;
function setHover(ref, source = "app") {
  clearTimeout(hoverTimer);
  if (ref === mdl.hover) return;
  mdl.hover = ref; hoverCache = null;
  if (hoverLit !== null) { hoverLit = null; setText($("treenote"), ""); }
  dirty(); treeUi.render();
  for (const f of hoverListeners) f(ref, source);
}
function hoverInfo() {
  if (!mdl.hover || !mdl.tree) return null;
  if (hoverCache && hoverCache.ref === mdl.hover && hoverCache.tv === mdl.v.tree) return hoverCache;
  const t = mdl.tree, ni = t.index.get(mdl.hover);
  if (ni === undefined) return null;
  const n = t.nodes[ni], rel = C.related(t, mdl.hover), mask = new Uint8Array(show.fixtures.length);
  for (const i of rel.fixtures) mask[i] = 1;
  const text = n.kind === "grp" ? `${n.label}  ${plural(n.count, "fixture")}` : n.kind === "ref" ? `${n.id}  ${plural(n.count, "segment")}` : n.kind === "fx" ? n.id
    : n.kind === "root" ? `${n.label}  ${n.count}` : n.label;
  return hoverCache = { ref: mdl.hover, tv: mdl.v.tree, node: n, perfs: new Set(rel.perfs), joint: rel.joint, points: new Set(rel.points), fixtures: rel.fixtures, mask, text, locked: !!resolved().nodeLocked[ni] };
}

const keyedJoint = (who, joint, t) => doc.joints.find((k) => k.who === who && k.joint === joint && Math.abs(k.t - t) < .5 / show.fps + 1e-3);
function fixtureAim(fix, i) {
  const len = Math.min(fix(i, 6), 8);
  const p = [0, 1, 2].map((a) => fix(i, a) + fix(i, a + 3) * len);
  return Number.isNaN(p[0] + p[1] + p[2]) ? null : p;
}
function itemPos(item, fixNow) {
  if (item[0] === "joint") {
    const k = keyedJoint(show.performers[item[1]].id, show.joints[item[2]], app.t);
    return k ? [k.x, k.y, k.z] : show.joint(item[1], item[2], app.t);
  }
  if (item[0] === "point") { const q = doc.points[item[1]]; return q ? [q.x, q.y, q.z] : null; }
  const fix = fixNow === undefined ? show.fixturesAt(app.t) : fixNow;
  return fix ? fixtureAim(fix, item[1]) : null;
}
// Marks with a place in space (joint keys, path keys) carry the handle too, whenever they are selected: a key does not lose it
// when it is retimed, because its ref is its id (key:joint:7), not its time, and the handle does not depend on the playhead.
const markPos = (m) => [m.row.x, m.row.y, m.row.z];
function handleMarks() {
  if (!doc) return [];
  return mdl.sel.refs.map(markOf).filter((m) => m && (m.table === "joints" || m.table === "paths") && !markLocked(m.ref) && !markHidden(m.ref));
}
function place() {                                    // the handle sits on the selection that can still be edited (not locked)
  ui.targetT = app.t;
  const free = ui.sel.filter((s) => !lockedItem(s)), fix = free.some((s) => s[0] === "fixture") ? show.fixturesAt(app.t) : null;
  const found = free.map((s) => itemPos(s, fix)).filter(Boolean).concat(handleMarks().map(markPos));
  ui.target = found.length ? mul(found.reduce(add, [0, 0, 0]), 1 / found.length) : null;
  ui.anchor = ui.target && [...ui.target];
}
function select(items) { setSel(C.selSet(items.map(refOfItem).filter(Boolean)), "scene"); }
function farKeyNote(ref) {                              // a key picked in the scene while the playhead is elsewhere: say where it is
  const m = ref && ref.startsWith("key:joint:") && markOf(ref);
  if (m && Math.abs(m.row.t - app.t) > .6) status(`that key is at bar ${show.bar(m.row.t).toFixed(1)}, away from the playhead: its diamond is in the marks track`);
}

function keyJoint(i, j, want) {
  const who = show.performers[i].id, joint = show.joints[j], t = round3(app.t), now = show.joint(i, j, app.t);
  if (!now) return;
  let k = keyedJoint(who, joint, t);
  if (!k) { k = { id: M.nextId(doc.joints), who, joint, t, note: $("note").value }; doc.joints.push(k); }
  [k.x, k.y, k.z] = want.map(round3);
  [k.ax, k.ay, k.az] = now.map(round3);
  doc.upto = Math.max(doc.upto, t);
  status(`keyed ${who}.${joint} at bar ${show.bar(t).toFixed(2)}`);
}
function moved() {                                    // the handle was dragged: write what it stands for
  const marks = handleMarks(), total = ui.sel.length + marks.length;
  if (!total || !ui.target) return;
  const delta = sub(ui.target, ui.anchor || ui.target);
  for (const m of marks) [m.row.x, m.row.y, m.row.z] = (total === 1 ? ui.target : add(markPos(m), delta)).map(round3);
  for (const item of ui.sel) {
    if (lockedItem(item)) continue;
    const p = ui.sel.length === 1 && !marks.length ? ui.target : itemPos(item) && add(itemPos(item), delta);
    if (!p) continue;
    if (item[0] === "joint") keyJoint(item[1], item[2], p);
    else if (item[0] === "point") { const q = doc.points[item[1]]; [q.x, q.y, q.z] = p.map(round3); }
  }
  if (marks.length || ui.sel.some((i) => i[0] !== "fixture")) {
    ui.anchor = [...ui.target];
    const one = ui.sel[0] || [], lbl = total > 1 ? `move ${total} items` : marks.length ? markLabel("move", marks)
      : one[0] === "joint" ? `move joint key ${show.performers[one[1]].id}.${show.joints[one[2]]} (bar ${(Math.round(show.bar(app.t) * 100) / 100)})` : `move point ${doc.points[one[1]].name}`;
    changed(lbl);
  }
}

function fixtureNames() {                             // a whole group is written as its name
  const picked = new Set(ui.sel.filter((s) => s[0] === "fixture").map((s) => s[1])), names = [];
  if (!picked.size) return names;
  for (const [g, ids] of Object.entries(show.groups))
    if (ids.every((i) => picked.has(i))) { names.push(g); ids.forEach((i) => picked.delete(i)); }
  return names.concat([...picked].sort((a, b) => a - b).map((i) => show.fixtures[i].id));
}
function who() {
  let ids = [...ui.chosen].sort().map((i) => show.performers[i].id);
  if (!ids.length) ids = [...new Set(ui.sel.filter((s) => s[0] === "joint").map((s) => s[1]))].sort().map((i) => show.performers[i].id);
  if (!ids.length) ids = fixtureNames();
  return ids.join("+") || "all";
}

function withState(d) {
  const rows = [], seen = new Set(), ids = show.performers.map((p) => p.id);
  const marked = d.joints.map((k) => [k.t, k.who]).concat(d.cues.map((c) => [show.timeOfBar(c.bar0), c.who]));
  for (const [t, w] of marked.sort((a, b) => a[0] - b[0]))
    for (const one of w === "all" ? ids : w.split("+")) {
      const key = `${t.toFixed(2)}|${one}`;
      if (!seen.has(key) && ids.includes(one)) {
        seen.add(key);
        rows.push({ t: round3(t), bar: Math.round(show.bar(t) * 100) / 100, who: one, now: show.state(t, one) });
      }
    }
  d.state = rows;
  return d;
}
const store = (id) => `choreo.marks.${id}`;
const uiKey = (id) => `choreo.ui.${id}`;
// what the tree remembers per show (folds, solo, hide, lock); selection is not kept, as before
let uiTimer = 0;
function saveUiSoon() { clearTimeout(uiTimer); uiTimer = setTimeout(saveUiNow, 250); }
function saveUiNow() {
  clearTimeout(uiTimer);
  if (!show || !mdl.tree) return;
  try { localStorage.setItem(uiKey(show.id), C.serializeUi({ expanded: mdl.expanded, flags: mdl.flags, extra: mdl.extra })); } catch { /* storage full or blocked */ }
}
addEventListener("pagehide", saveUiNow);
document.addEventListener("visibilitychange", () => { if (document.hidden) saveUiNow(); });
// Marks (joint keys, points, paths, cues) are history steps too: one snapshot of the four tables per gesture, taken when changed() runs.
const histories = new Map();
const MARK_TABLES = ["joints", "points", "paths", "cues", "strokes"];
const snapMarks = () => JSON.stringify([...MARK_TABLES.map((t) => doc[t]), doc.upto]);
let lastSnap = "";
function restoreMarks(text) {
  const parts = JSON.parse(text);
  MARK_TABLES.forEach((t, i) => { doc[t] = parts[i]; });
  doc.upto = parts[MARK_TABLES.length];
}
function keepMarks() { try { localStorage.setItem(store(show.id), M.dumps(withState(doc))); } catch (e) { status("could not keep marks: " + e.message); } }
function changed(label = "edit marks", key = null) {
  const now = snapMarks(), selBefore = mdl.sel.refs.slice();
  keepMarks();
  syncPoints(); pruneMarks(); place();
  if (now !== lastSnap) { mdl.history.push(label, { m: lastSnap }, { m: now }, key, { before: selBefore, after: mdl.sel.refs.slice() }); lastSnap = now; }
  lists(); panels(); histButtons(); dirty();
}
// ---- marks as selectable things: a ref for every row of the marks file (cue:2, key:joint:7, key:path:4, pt:3)
function markOf(ref) {
  const m = C.parseMarkRef(ref);
  if (!m) return null;
  const row = doc[m.table].find((r) => r.id === m.id);
  return row ? { ...m, row, ref } : null;
}
const markKind = { joints: "joint key", paths: "path key", cues: "cue", points: "point" };
const markName = (m) => (m.table === "cues" ? m.row.category || m.row.who : m.table === "joints" ? `${m.row.who}.${m.row.joint}` : m.table === "paths" ? m.row.target : m.row.name);
const markDesc = (m) => ({ kind: markKind[m.table], name: markName(m), bar: m.table === "points" ? null : show.bar(markTimeOf(m)) });
const markLabel = (verb, ms, to = null) => C.markLabel(verb, ms.map(markDesc), to);     // "move cue drop to bar 5.25", "delete joint key fuse.hips (bar 6.2)"
const markTimeOf = (m) => (m.table === "cues" ? show.timeOfBar(m.row.bar0) : m.row.t);
const aliveMarkRefs = () => ["joints", "paths", "cues"].flatMap((t) => doc[t].map((r) => C.markRef(t, r)));
function ownerRefOf(m) {                                // the tree node whose lock a mark inherits
  if (m.table === "joints") return `joint:${m.row.who}.${m.row.joint}`;
  if (m.table === "points") return "pt:" + m.row.id;
  if (m.table === "paths") return targetRef(m.row.target);
  return null;
}
function markLocked(ref) {
  const m = markOf(ref);
  if (!m) return false;
  if (mdl.flags.L.includes(ref)) return true;
  const o = ownerRefOf(m);
  return !!o && C.deleteBlocked(mdl.tree, mdl.flags, [o]).length > 0;
}
const markHidden = (ref) => mdl.flags.M.includes(ref);
// deleted marks leave the selection; their locks and hides go too (no ghost flags)
function pruneMarks() {
  if (!mdl.tree) return;
  const alive = new Set(aliveMarkRefs()), gone = mdl.sel.refs.filter((r) => C.isMarkRef(r) && !alive.has(r));
  if (gone.length) setSel(C.selDrop(mdl.sel, gone), "app");
  const kept = C.flagsKeep(mdl.flags, mdl.tree, alive);
  if (JSON.stringify(kept) !== JSON.stringify(mdl.flags)) { mdl.flags = kept; mdl.v.flags++; chip(); treeUi.render(); saveUiSoon(); }
}
function histButtons() {
  const h = mdl.history, u = $("undo"), r = $("redo");
  u.disabled = !h.canUndo; r.disabled = !h.canRedo;
  setText(u, h.canUndo ? "undo " + h.undoLabel : "undo"); setText(r, h.canRedo ? "redo " + h.redoLabel : "redo");
  u.dataset.tip = h.canUndo ? `Undo: ${h.undoLabel} (Ctrl+Z)` : "Nothing to undo"; r.dataset.tip = h.canRedo ? `Redo: ${h.redoLabel} (Ctrl+Shift+Z)` : "Nothing to redo";
}
// the tree lists the marks file's points: rebuild it when they come, go or are renamed (selection, flags and folds are by ref, so they stay)
const pointSig = () => doc.points.map((q) => `${q.id}:${q.name}`).join("|");
function buildModel(keepState) {
  mdl.tree = C.buildTree({ performers: show.performers, joints: show.joints, fixtures: show.fixtures, points: doc.points });
  mdl.ptSig = pointSig(); mdl.v.tree++; mdl.v.ex++;
  if (keepState) { mdl.flags = C.flagsKeep(mdl.flags, mdl.tree, aliveMarkRefs()); mdl.v.flags++; mdl.sel = C.selKeep(mdl.sel, mdl.tree); mdl.v.sel++; if (mdl.hover && !mdl.tree.index.has(mdl.hover)) mdl.hover = null; hoverCache = null; }
}
function syncPoints() {
  if (!mdl.tree || pointSig() === mdl.ptSig) return;
  buildModel(true); place(); panels(); treeUi.render(); chip(); dirty();
}
function download(name, text) {
  const a = el("a", { href: URL.createObjectURL(new Blob([text], { type: "text/plain" })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------------------------------------------------------------- picking
// Screen data of every fixture drawn this frame, built once per frame by drawScene and reused by every pick, hover and box
// (a hover pick must not project 2300 fixtures again). A pick that is not a hover rebuilds it when the time or the flags moved on.
let fxCache = { list: null, t: -1, ver: -1 };
const jpts = { data: new Float32Array(0), ver: -1 };       // projected joints of the last drawn frame (NaN = not drawn)
const modelVer = () => mdl.v.tree * 1e6 + mdl.v.flags;
function buildFixturePoints() {
  const fix = show.fixturesAt(app.t), out = [], R = resolved();
  fxCache = { list: out, t: app.t, ver: modelVer() };
  if (!fix) return out;
  for (const ids of Object.values(show.groups)) {
    for (const i of ids) {
      if (!R.fx[i]) continue;
      const x = fix(i, 0), y = fix(i, 1), z = fix(i, 2);
      if (Number.isNaN(x + y + z)) continue;
      const r = fix(i, 7), g = fix(i, 8), bl = fix(i, 9), peak = Math.max(r, g, bl) || 0;
      const lamp = show.isLamp[i], lit = peak > .004;
      if (!lit && !lamp) continue;
      const a = [x, y, z], len = fix(i, 6), b = [x + fix(i, 3) * len, y + fix(i, 4) * len, z + fix(i, 5) * len];
      out.push({ i, a, b, rgb: [r, g, bl], peak, lit, lamp, locked: !!R.lockFx[i], sa: project(a), sm: lamp ? null : project(mul(add(a, b), .5)) });
    }
  }
  return out;
}
function fixturePoints(strict = true) {
  const c = fxCache;
  if (c.list && c.ver === modelVer() && (!strict || c.t === app.t)) return c.list;
  return buildFixturePoints();
}
function pick(mx, my, reach = 12, hovering = false) {
  let best = null, dist = reach;
  const near = (p, item, penalty = 0) => { if (p) { const d = Math.hypot(p[0] - mx, p[1] - my) + penalty; if (d < dist) { best = item; dist = d; } } };
  const R = resolved(), J = show.joints.length;
  show.performers.forEach((_, i) => {
    if (!R.perf[i]) return;
    for (let j = 0; j < J; j++) {
      const k = i * J + j;
      if (!R.joint[k] || R.lockJoint[k]) continue;
      if (hovering && jpts.ver === modelVer()) { const x = jpts.data[k * 2]; if (x === x) near([x, jpts.data[k * 2 + 1]], ["joint", i, j]); }
      else if (!hovering) { const v = show.joint(i, j, app.t); if (v) near(project(v), ["joint", i, j]); }
    }
  });
  doc.points.forEach((q, n) => { if (R.pt[n] && !R.lockPt[n]) near(project([q.x, q.y, q.z]), ["point", n]); });
  if (!hovering) {                                      // marks drawn in the scene: the joint keys near the playhead and the path keys
    const pickedNow = new Set(mdl.sel.refs);              // a selected key stays pickable wherever it sits in time (a retimed key must not vanish from the scene)
    for (const k of doc.joints) {                       // a key away from the playhead is drawn small and dim; it can be picked too, a little less eagerly than a joint
      const ref = C.markRef("joints", k);
      if (!markHidden(ref) && !markLocked(ref)) near(project([k.x, k.y, k.z]), ["mark", ref], Math.abs(k.t - app.t) <= .6 || pickedNow.has(ref) ? 0 : 5);
    }
    for (const k of doc.paths) { const ref = C.markRef("paths", k); if (!markHidden(ref) && !markLocked(ref)) near(project([k.x, k.y, k.z]), ["mark", ref]); }
  }
  for (const f of fixturePoints(!hovering)) if (!f.locked) near(f.sa, ["fixture", f.i]);
  return best;
}
function boxItems(x0, y0, x1, y1, lampsOnly) {
  const inside = (p) => p && p[0] >= Math.min(x0, x1) && p[0] <= Math.max(x0, x1) && p[1] >= Math.min(y0, y1) && p[1] <= Math.max(y0, y1);
  const items = [], R = resolved(), J = show.joints.length;
  if (!lampsOnly) {
    show.performers.forEach((_, i) => {
      if (R.perf[i]) show.joints.forEach((_, j) => { if (R.joint[i * J + j] && !R.lockJoint[i * J + j]) { const v = show.joint(i, j, app.t); if (v && inside(project(v))) items.push(["joint", i, j]); } });
    });
    doc.points.forEach((q, n) => { if (R.pt[n] && !R.lockPt[n] && inside(project([q.x, q.y, q.z]))) items.push(["point", n]); });
    for (const k of doc.joints) { const ref = C.markRef("joints", k); if (Math.abs(k.t - app.t) <= .6 && !markHidden(ref) && !markLocked(ref) && inside(project([k.x, k.y, k.z]))) items.push(["mark", ref]); }
    for (const k of doc.paths) { const ref = C.markRef("paths", k); if (!markHidden(ref) && !markLocked(ref) && inside(project([k.x, k.y, k.z]))) items.push(["mark", ref]); }
  }
  if (items.length) return items;
  // a lamp is picked by its body, a drawn segment by its middle
  for (const f of fixturePoints()) if (!f.locked && inside(f.lamp ? f.sa : f.sm)) items.push(["fixture", f.i]);
  return items;
}
function releaseBox(x0, y0, x1, y1, addTo, lampsOnly, reach) {
  if (Math.hypot(x1 - x0, y1 - y0) < 5) {             // a click (Ctrl or Shift toggles)
    const got = pick(x1, y1, reach), ref = got && refOfItem(got);
    if (!addTo && !lampsOnly) setSel(got ? C.selClick(mdl.sel, ref) : C.emptySel(), "scene");
    else if (got) setSel(C.selToggle(mdl.sel, ref), "scene");
    farKeyNote(ref);
    return;
  }
  let refs = boxItems(x0, y0, x1, y1, lampsOnly).map(refOfItem);
  if (addTo) refs = [...mdl.sel.refs, ...refs];
  setSel(C.selSet(refs), "scene");
}

// ---------------------------------------------------------------- scene
const scene = $("scene");
function fit(canvas, height) {
  const r = window.devicePixelRatio || 1, w = canvas.clientWidth, h = height ?? canvas.clientHeight;
  const W = Math.round(w * r), H = Math.round(h * r);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const g = canvas.getContext("2d");
  g.setTransform(r, 0, 0, r, 0, 0);
  return [g, w, h];
}
function drawScene() {
  const [g, w, h] = fit(scene);
  makeCamera(w, h);
  g.fillStyle = "#040407"; g.fillRect(0, 0, w, h);
  g.font = "13px system-ui, sans-serif"; g.lineCap = "round";
  for (let i = -20; i <= 20; i += 2) {
    const c = `rgba(128,140,166,${i === 0 ? .25 : .1})`;
    line(g, [i, 0, -20], [i, 0, 20], c, 1); line(g, [-20, 0, i], [20, 0, i], c, 1);
  }
  const R = resolved(), L = legacy(), H = hoverInfo(), J = show.joints.length, picked = L.fixtures;
  for (const f of buildFixturePoints()) {
    const sel = picked.has(f.i);
    if (f.lit) {
      const c = sel ? SEL : rgba(f.rgb.map((x) => clamp(x / f.peak, 0, 1)), Math.min(.85, .15 + Math.sqrt(f.peak) * .5));
      line(g, f.a, f.b, c, sel ? 3 : 1.3);
    }
    if (f.lamp) { const p = project(f.a); if (p) disc(g, p, sel ? 5 : 2, sel ? SEL : "rgba(255,255,255,.3)"); }
  }
  if (H && H.fixtures.length) drawHover(g, H, R);
  const labels = [];
  if (jpts.data.length !== show.performers.length * J * 2) jpts.data = new Float32Array(show.performers.length * J * 2);
  jpts.data.fill(NaN); jpts.ver = modelVer();
  const chosen = L.chosen;
  show.performers.forEach((perf, i) => {
    if (!R.perf[i]) return;
    const hot = H && H.perfs.has(i);
    const pose = show.joints.map((_, j) => R.joint[i * J + j] ? show.joint(i, j, app.t) : null);
    const c = rgba(perf.color, !chosen.size || chosen.has(i) ? 1 : .35);
    g.strokeStyle = c; g.lineWidth = hot ? 5.1 : 3; g.beginPath();
    for (const [a, b] of show.bones) if (pose[a] && pose[b]) segment(g, pose[a], pose[b]);
    g.stroke();
    pose.forEach((v, j) => {
      const p = v && project(v);
      if (!p) return;
      jpts.data[(i * J + j) * 2] = p[0]; jpts.data[(i * J + j) * 2 + 1] = p[1];
      const rad = show.joints[j] === "head" ? 7 : 3;
      disc(g, p, hot ? rad + 1 : rad, c);
      if (L.joints.has(i * J + j)) ring(g, p, rad + 4, "#fff");
      else if (H && H.joint && H.joint[0] === i && H.joint[1] === j) ring(g, p, rad + 4, "rgba(255,255,255,.6)", 1.5);
    });
    const top = pose.filter(Boolean).sort((a, b) => b[1] - a[1])[0];
    const p = ($("callouts").checked || hot) && top && project(add(top, [0, .35, 0]));
    if (p) labels.push([p, `${perf.name}: ${show.state(app.t, perf.id)}`, c]);
  });
  const taken = [];
  for (const [[lx, ly], text, c] of labels.sort((a, b) => b[0][1] - a[0][1])) {
    const tw = g.measureText(text).width, box = [lx - tw / 2 - 4, ly - 2, lx + tw / 2 + 4, ly + 17];
    while (taken.some((o) => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1])) { box[1] -= 20; box[3] -= 20; }
    taken.push(box);
    if (box[1] + 2 < ly - 1) { g.strokeStyle = c; g.lineWidth = 1; g.beginPath(); g.moveTo(lx, box[3]); g.lineTo(lx, ly + 15); g.stroke(); }
    tag(g, lx, box[1] + 2, text, c, true);
  }
  drawMarks(g);
  const turning = ui.drag && ui.drag.kind === "orbit";
  if (turning) {                                      // show what the view is going round
    const p = project(ui.drag.about || view.pivot);
    if (p) { ring(g, p, 7, "#ffffff", 1.5); disc(g, p, 2, "#ffffff"); }
  }
  if (phone.matches) {
    const bar = show.bar(app.t), sec = show.sections.find((x) => x.bar0 <= bar && bar < x.bar1);
    tag(g, 10, 8, `${show.title}  bar ${Math.floor(bar)}${sec ? "  " + sec.name : ""}`, "#d8dbe2");
    if (mdl.sel.refs.length) tag(g, 10, 28, `${ui.sel.length || mdl.sel.refs.length} selected`, "#ffd832");
  }
  for (const n of L.points) { const q = doc.points[n], p = q && project([q.x, q.y, q.z]); if (p) ring(g, p, 11, "#fff"); }
  drawGizmo(g);
  const d = ui.drag;
  if (d && d.kind === "box") {
    const x = Math.min(d.x0, d.x), y = Math.min(d.y0, d.y), bw = Math.abs(d.x - d.x0), bh = Math.abs(d.y - d.y0);
    g.fillStyle = "rgba(100,180,255,.12)"; g.fillRect(x, y, bw, bh);
    g.strokeStyle = "rgba(128,204,255,.9)"; g.lineWidth = 1; g.strokeRect(x, y, bw, bh);
  }
  LS.draw(g, w, h);                                   // the draw tool: plane grid, strokes, what is inside (lasso_ui.js)
}
// the hovered group, reference or segment: every segment 2x wide in white, and a tag with its name and size
function drawHover(g, H, R) {
  const fix = show.fixturesAt(app.t);
  if (!fix) return;
  let sx = 0, sy = 0, n = 0, shown = 0;
  g.lineCap = "round";
  for (const i of H.fixtures) {
    if (!R.fx[i]) continue;
    shown++;
    const a = [fix(i, 0), fix(i, 1), fix(i, 2)];
    if (Number.isNaN(a[0] + a[1] + a[2])) continue;
    const len = fix(i, 6), b = [a[0] + fix(i, 3) * len, a[1] + fix(i, 4) * len, a[2] + fix(i, 5) * len];
    if (show.isLamp[i]) { const p = project(a); if (p) { disc(g, p, 5, "rgba(255,255,255,.55)"); sx += p[0]; sy += p[1]; n++; } }
    else {
      line(g, a, b, "rgba(255,255,255,.55)", 2.6);
      const p = project(mul(add(a, b), .5));
      if (p) { sx += p[0]; sy += p[1]; n++; }
    }
  }
  if (n) { g.font = "13px system-ui, sans-serif"; tag(g, sx / n + 12, sy / n - 8, H.text + (H.locked ? "  (locked)" : ""), "#fff"); }
  setLit(shown ? n > 0 : null);                          // something visible to hover, but nothing of it has a place at this time
}
// the tree says so when a hovered reference is not lit now (the scene has nothing to draw for it)
let hoverLit = null;
function setLit(v) {
  if (v === hoverLit) return;
  hoverLit = v;
  setText($("treenote"), v === false && mdl.hover ? `${(mdl.tree.nodes[mdl.tree.index.get(mdl.hover)] || {}).id || mdl.hover} is not lit at this time` : "");
  treeUi.later();
}
function drawMarks(g) {
  const t = app.t, chosen = new Set(mdl.sel.refs.filter(C.isMarkRef));
  for (const k of doc.joints) {
    const ref = C.markRef("joints", k), far = Math.abs(k.t - t) > .6;
    if (markHidden(ref)) continue;
    const want = [k.x, k.y, k.z], p = project(want);
    if (!p) continue;
    if (far && !chosen.has(ref)) { ring(g, p, 4, "rgba(255,216,50,.4)"); continue; }   // a key away from the playhead: a small dim ring (pickable); a selected one is drawn in full
    const a = far ? .8 : 1 - Math.abs(k.t - t) / .6 * .7, c = `rgba(255,216,50,${a})`;
    ring(g, p, 7, c);
    if (chosen.has(ref)) ring(g, p, 11, SEL, 2.5);
    const i = show.performers.findIndex((q) => q.id === k.who), j = show.joints.indexOf(k.joint);
    const now = !far && i >= 0 && j >= 0 && show.joint(i, j, t);
    if (now) line(g, now, want, `rgba(255,216,50,${a * .6})`, 1.5);
    tag(g, p[0] + 10, p[1], `#${k.id} ${k.who}.${k.joint}` + (far ? ` @ bar ${show.bar(k.t).toFixed(1)}` : ""), c, false, far ? .9 : .65);
  }
  const R = resolved(), hot = hoverInfo();
  doc.points.forEach((q, n) => {
    if (!R.pt[n]) return;
    const p = project([q.x, q.y, q.z]);
    if (!p) return;
    if (hot && hot.points.has(n)) ring(g, p, 13, "rgba(255,255,255,.6)", 2);
    g.strokeStyle = "rgb(76,242,255)"; g.lineWidth = 2; g.beginPath();
    g.moveTo(p[0], p[1] - 7); g.lineTo(p[0] + 7, p[1]); g.lineTo(p[0], p[1] + 7); g.lineTo(p[0] - 7, p[1]); g.closePath(); g.stroke();
    tag(g, p[0] + 10, p[1], q.name, "rgb(76,242,255)");
  });
  const tracks = new Map();
  for (const k of doc.paths) { const key = `${k.target} ${k.kind}`; if (!tracks.has(key)) tracks.set(key, []); tracks.get(key).push(k); }
  for (const [name, keys] of tracks) {
    keys.sort((a, b) => a.t - b.t);
    for (let n = 1; n < keys.length; n++)
      line(g, [keys[n - 1].x, keys[n - 1].y, keys[n - 1].z], [keys[n].x, keys[n].y, keys[n].z], "rgba(255,115,230,.8)", 2);
    for (const k of keys) {
      const ref = C.markRef("paths", k);
      if (markHidden(ref)) continue;
      const p = project([k.x, k.y, k.z]);
      if (!p) continue;
      disc(g, p, 4, "rgb(255,115,230)");
      if (chosen.has(ref)) ring(g, p, 9, SEL, 2.5);
      if (Math.abs(k.t - t) < .6) tag(g, p[0] + 8, p[1], name, "rgb(255,115,230)");
    }
  }
}
function drawGizmo(g) {
  ui.handles = [];
  const o = ui.target && project(ui.target);
  if (!o) return;
  const len = .09 * Math.hypot(...sub(cam.eye, ui.target));
  ui.handles.push([o, -1]);
  AXES.forEach((c, i) => {
    const tip = [...ui.target]; tip[i] += len;
    const p = project(tip);
    line(g, ui.target, tip, rgba(c), 2.5);
    if (p && Math.hypot(p[0] - o[0], p[1] - o[1]) > 24) { disc(g, p, 6, rgba(c)); ui.handles.push([p, i]); }
  });
  ring(g, o, 9, "#fff");
}

// ---------------------------------------------------------------- mouse and keys
const at = (e) => { const r = scene.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
// the scene's right-click menu goes through ctxmenu.js (the one contextmenu listener of the page). A right-drag orbits the view, so only a right-click
// that did not travel (ev.travel <= 4 px) gets a menu. Over a thing: select, solo / hide / lock it, frame it; anywhere: fit the view, deselect.
CM.register("#scene", (el, ev) => {
  if (!show || (ev.travel || 0) > 4) return null;
  const r = scene.getBoundingClientRect(), ref = ev.synthetic ? (mdl.sel.primary || null) : pickAt(ev.clientX - r.left, ev.clientY - r.top);
  const items = [];
  if (ref && mdl.tree.index.has(ref)) {
    const n = mdl.tree.nodes[mdl.tree.index.get(ref)], has = (l) => { const f = mdl.flags[l]; return f.has ? f.has(ref) : f.includes(ref); };
    items.push({ sep: true, label: n.id || n.label },
      { id: "scene.select", label: "Select", run: () => setSel(C.selClick(mdl.sel, ref), "scene") },
      { id: "scene.solo", label: "Solo", keys: "S", checked: has("S"), run: () => treeApi.flag("S", ref, {}) },
      { id: "scene.hide", label: "Hide", keys: "M", checked: has("M"), run: () => treeApi.flag("M", ref, {}) },
      { id: "scene.lock", label: "Lock", keys: "L", checked: has("L"), run: () => treeApi.flag("L", ref, {}) },
      { id: "scene.frame", label: "Frame", keys: "F", run: () => frameRefs([ref]) }, { sep: true });
  }
  items.push({ id: "scene.fit", label: "Fit view", run: () => frameStage() },
    { id: "scene.deselect", label: "Deselect all", keys: "Esc", disabled: !mdl.sel.refs.length, run: () => setSel(C.emptySel(), "scene") });
  return items;
});
const fingers = new Map();
const pinchNow = () => { const [a, b] = [...fingers.values()]; return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 }; };
function orbitBy(dx, dy, about) { rotateView(-dx * .006, dy * .005, about); }
// Two fingers slide the view and pinch to zoom, both at once. Only double tap and drag rotates.
function twoFingers(d) {
  const now = pinchNow();
  adoptCam();
  view.dist = clamp(view.dist * d.d / Math.max(1, now.d), 1.5, 120);
  panBy(now.x - d.x, now.y - d.y);
  Object.assign(d, now);
}
// a tap picks after a short wait, so that the first half of "double tap and drag" leaves the selection alone
let tapped = null;
function tap(x, y) {
  if (tapped) tapped.run();
  const run = () => { clearTimeout(tapped.timer); tapped = null; stop(); releaseBox(x, y, x, y, false, false, 24); dirty(); };
  tapped = { x, y, at: performance.now(), run, timer: setTimeout(run, 300) };
}
function secondTap(x, y) {
  if (!tapped || performance.now() - tapped.at > 300 || Math.hypot(x - tapped.x, y - tapped.y) > 40) return false;
  clearTimeout(tapped.timer); tapped = null;
  return true;
}
function panBy(dx, dy) { adoptCam(); view.pivot = sub(view.pivot, mul(sub(mul(cam.r, dx), mul(cam.u, dy)), view.dist / cam.focal)); }
scene.addEventListener("pointerdown", (e) => {
  if (!show) return;
  e.preventDefault();
  if (document.activeElement) document.activeElement.blur();
  try { scene.setPointerCapture(e.pointerId); } catch { /* the pointer has already gone */ }
  const [x, y] = at(e), touch = e.pointerType === "touch";
  hoverAt = null; setHover(null, "scene");
  if (touch) {
    document.body.dataset.sheet = document.body.dataset.sheet === "lanes" ? "lanes" : "";
    fingers.set(e.pointerId, [x, y]);
    if (fingers.size >= 2) {
      const d = ui.drag;
      if (d && (d.kind === "free" || d.kind === "axis") && d.far >= 8) { moved(); panels(); }
      if (tapped) { clearTimeout(tapped.timer); tapped = null; }
      ui.drag = { kind: "pinch", ...pinchNow() }; dirty(); return;
    }
    if (secondTap(x, y)) {
      ui.drag = { kind: "orbit", about: orbitCentre(), x0: x, y0: y, x, y, id: e.pointerId, touch, far: 0, second: true };
      dirty(); return;
    }
  }
  let kind = e.button === 1 ? "pan" : e.button === 2 ? (e.shiftKey ? "pan" : "orbit")
    : e.altKey ? "orbit" : ui.dragMode === "select" ? "box" : ui.dragMode;
  const reach = touch ? 24 : 11;
  let axis = null;
  if (e.button === 0) {
    if (!touch) stop();                               // moving the view by touch leaves the show playing
    const hit = ui.handles.find(([p]) => Math.hypot(p[0] - x, p[1] - y) < reach);
    if (hit && ui.target) { stop(); kind = hit[1] < 0 ? "free" : "axis"; axis = hit[1]; }
    else if (ui.placing) {
      stop();
      const d = add(add(mul(cam.f, cam.focal), mul(cam.r, x - cam.cx)), mul(cam.u, cam.cy - y));
      if (d[1] < -1e-3) {
        const p = add(cam.eye, mul(d, -cam.eye[1] / d[1])), n = M.nextId(doc.points);
        doc.points.push({ id: n, name: "p" + n, x: round3(p[0]), y: 0, z: round3(p[2]), surface: "floor" });
        syncPoints();                                   // the tree must know the point before it can be selected
        ui.placing = false; $("newpoint").classList.remove("on");
        select([["point", doc.points.length - 1]]); changed("new point p" + n);
      }
      return;
    }
  }
  ui.drag = { kind, axis, about: kind === "orbit" ? orbitCentre() : null, x0: x, y0: y, x, y, id: e.pointerId, touch, far: 0 };
  dirty();
});
// hover: remember where the pointer is; tick() picks once per frame, never while a drag is on
let hoverAt = null;
scene.addEventListener("pointerleave", (e) => {
  hoverAt = null;
  if (!ui.drag) { clearTimeout(hoverTimer); hoverTimer = setTimeout(() => { if (!hoverHeld) setHover(null, "scene"); }, 250); }
});
const hoverRefOf = (item) => {                        // a performer when a joint is under the pointer, a whole reference when a segment is
  const t = mdl.tree, r = refOfItem(item), n = t.nodes[t.index.get(r)];
  if (n.kind === "joint") return t.nodes[n.parent].ref;
  return n.kind === "fx" ? t.nodes[n.parent].ref : r;
};
scene.addEventListener("pointermove", (e) => {
  const d = ui.drag;
  if (!d && e.pointerType !== "touch") hoverAt = at(e);
  if (fingers.has(e.pointerId)) fingers.set(e.pointerId, at(e));
  if (d && d.kind === "pinch") {
    if (fingers.size < 2) return;
    twoFingers(d); dirty(); return;
  }
  if (!d || d.id !== e.pointerId) return;
  const [x, y] = at(e), dx = x - d.x, dy = y - d.y;
  d.x = x; d.y = y;
  d.far = Math.max(d.far, Math.hypot(x - d.x0, y - d.y0));
  if (d.kind === "orbit") {
    orbitBy(dx, dy, d.about);
  } else if (d.kind === "pan") {
    panBy(dx, dy);
  } else if (d.kind === "free" && ui.target) {
    const depth = Math.max(.1, dot(sub(ui.target, cam.eye), cam.f));
    ui.target = add(ui.target, mul(sub(mul(cam.r, dx), mul(cam.u, dy)), depth / cam.focal));
  } else if (d.kind === "axis" && ui.target) {
    const axis = [0, 0, 0]; axis[d.axis] = 1;
    const a = project(ui.target), b = project(add(ui.target, axis));
    if (a && b) {
      const sx = b[0] - a[0], sy = b[1] - a[1], n = sx * sx + sy * sy;
      if (n > 1) ui.target = add(ui.target, mul(axis, (dx * sx + dy * sy) / n));
    }
  }
  dirty();
});
function endDrag(e) {
  const d = ui.drag;
  fingers.delete(e.pointerId);
  if (d && d.kind === "pinch") { if (!fingers.size) ui.drag = null; return; }   // the last finger up ends it
  if (!d || d.id !== e.pointerId) return;
  ui.drag = null;
  if (e.type !== "pointercancel") {
    if (d.kind === "free" || d.kind === "axis") { moved(); panels(); }
    else if (d.touch && d.far < 8) { if (d.second) { stop(); releaseBox(d.x, d.y, d.x, d.y, false, false, 24); } else tap(d.x, d.y); }
    else if (d.kind === "box") releaseBox(d.x0, d.y0, d.x, d.y, e.shiftKey, e.ctrlKey || e.metaKey);
  }
  dirty();
}
scene.addEventListener("pointerup", endDrag);
scene.addEventListener("pointercancel", endDrag);
scene.addEventListener("wheel", (e) => {
  e.preventDefault();
  const notches = -e.deltaY * (e.deltaMode === 1 ? 33 : 1) / (e.ctrlKey ? 20 : 100);   // ctrlKey: a trackpad pinch
  if (show) adoptCam();
  view.dist = clamp(view.dist * .88 ** notches, 1.5, 120); dirty();
}, { passive: false });
// Safari on a Mac reports a trackpad pinch as gesture events, and would zoom the page
let pinchFrom = 14;
scene.addEventListener("gesturestart", (e) => { e.preventDefault(); pinchFrom = view.dist; });
scene.addEventListener("gesturechange", (e) => { e.preventDefault(); if (fingers.size) return; view.mode = "orbit"; view.dist = clamp(pinchFrom / e.scale, 1.5, 120); dirty(); });
addEventListener("keydown", (e) => {
  const tn = e.target.tagName, mod = e.ctrlKey || e.metaKey;
  const texty = tn === "TEXTAREA" || (tn === "INPUT" && !["range", "checkbox", "radio", "button"].includes(e.target.type));
  if (!show || texty) return;                              // typing in a field is the field's own
  if (tn === "SELECT" && !(mod && !e.altKey && (e.code === "KeyZ" || e.code === "KeyY"))) return;   // a select keeps its keys, except undo / redo
  if (treeUi.owns(e.target) && treeUi.key(e)) { e.preventDefault(); return; }
  if (mod && !e.altKey && e.code === "KeyA") {            // never the browser's select-all of the page text; the same as in the tree
    e.preventDefault();
    const scope = C.scopeOf(mdl.tree, mdl.sel);
    setSel(e.shiftKey ? C.selInvert(mdl.sel, scope) : C.selAll(mdl.sel, scope), "app");
    return;
  }
  if (mod && !e.altKey && (e.code === "KeyZ" || e.code === "KeyY")) { e.preventDefault(); (e.code === "KeyY" || e.shiftKey) ? redo() : undo(); }
  else if (!mod && ["KeyS", "KeyM", "KeyL"].includes(e.code)) { e.preventDefault(); flagKey(e.code[3], e.altKey); }
  else if (!mod && !e.altKey && e.code === "KeyT") { e.preventDefault(); setAtPlayhead(e.shiftKey || $("stackmarks").checked); }
  else if (!mod && !e.altKey && (e.code === "Delete" || e.code === "Backspace") && mdl.sel.refs.some((r) => markOf(r))) { e.preventDefault(); deleteMarks(); }
  else if (!mod && !e.altKey && e.code === "KeyF") { e.preventDefault(); e.shiftKey ? (frameStage(), dirty()) : frameSelection(); }
  else if (!mod && (e.key === "?" || (e.shiftKey && (e.key === "/" || e.code === "Slash")))) { e.preventDefault(); toggleSheet(); }
  else if (e.code === "Space") { e.preventDefault(); app.playing ? stop() : play(); }
  else if (e.code === "ArrowLeft" || e.code === "ArrowRight") { e.preventDefault(); stop(); seek(app.t + (e.code === "ArrowLeft" ? -1 : 1) / show.fps); }
  else if (e.code === "Escape") {
    if ($("keysheet").classList.contains("on")) { toggleSheet(false); return; }
    const idle = !mdl.sel.refs.length;                    // nothing to deselect: Escape closes the topmost panel
    treeUi.closeMenu(); setMulti(false); setHover(null, "app"); select([]);
    if (idle && !CM.isOpen()) PN.escape();
  }
});

// ---------------------------------------------------------------- transport and sound
const audio = new Audio();
audio.preservesPitch = true;
let last = performance.now();
const hasSound = () => !!audio.src && $("sound").checked;
audio.onloadedmetadata = () => { audio.currentTime = Math.min(app.t, audio.duration || app.t); };
function play() {
  if (app.t >= show.duration - .05) app.t = 0;
  app.playing = true; $("play").textContent = "pause";
  if (hasSound() && !(app.t >= audio.duration)) {
    if (audio.readyState > 0) audio.currentTime = app.t;
    audio.playbackRate = app.speed; audio.play().catch((e) => status("sound: " + e.message));
  } else if (!audio.src) status("no sound: choose a music file first, none comes with this page");
  else if (!$("sound").checked) status("no sound: the sound box is off");
  dirty();
}
function stop() { app.playing = false; $("play").textContent = "play"; audio.pause(); dirty(); }
function seek(t) { app.t = clamp(t, 0, show.duration); if (audio.src && audio.readyState > 0) audio.currentTime = Math.min(app.t, audio.duration || app.t); dirty(); }
$("play").onclick = () => app.playing ? stop() : play();
$("prevbar").onclick = () => seek(show.timeOfBar(Math.ceil(show.bar(app.t) - 1.001)));
$("nextbar").onclick = () => seek(show.timeOfBar(Math.floor(show.bar(app.t) + 1.001)));
$("speed").oninput = (e) => { app.speed = +e.target.value; audio.playbackRate = app.speed; $("speedv").textContent = app.speed.toFixed(2) + "x"; };
$("span").oninput = (e) => { app.spanBars = +e.target.value; $("spanv").textContent = e.target.value; dirty(); };
$("sound").onchange = () => { if (app.playing) { audio.pause(); play(); } };

const scrubBar = $("scrub");
let scrubbing = false;
scrubBar.addEventListener("pointerdown", () => { if (show) { scrubbing = true; stop(); } });
for (const type of ["pointerup", "pointercancel", "change"]) scrubBar.addEventListener(type, () => { scrubbing = false; });
scrubBar.oninput = () => { if (show) seek(scrubBar.value / 10000 * show.duration); };

// phones: one sheet at a time
function sheet(name) {
  document.body.dataset.sheet = document.body.dataset.sheet === name ? "" : name;
  if (document.body.dataset.sheet) PN.touch(name);
  PN.sync();
  document.body.style.setProperty("--bar", document.querySelector("footer").offsetHeight + "px");
  dirty();
}
for (const b of document.querySelectorAll("#mobilebar [data-sheet]")) b.onclick = () => sheet(b.dataset.sheet);
// on a phone the marks-file buttons live with the notes, leaving the timeline room
const fileBar = $("filebar"), fileBarHome = fileBar.parentNode;
function placeFileBar() { if (phone.matches) $("right").insertBefore(fileBar, $("lists")); else fileBarHome.appendChild(fileBar); }
function setMode(mode) {
  ui.dragMode = mode;
  for (const x of document.querySelectorAll("[data-mode]")) x.classList.toggle("on", x.dataset.mode === mode);
  $("touchmode").textContent = "drag: " + { select: "select", orbit: "rotate", pan: "move" }[mode];
  $("touchmode").classList.toggle("on", mode === "select");
}
$("touchmode").onclick = () => setMode(ui.dragMode === "pan" ? "select" : "pan");

// ---------------------------------------------------------------- your files (kept in IndexedDB)
let files = [];                                        // {key, name, type, blob, duration, url}
let db = null;
const request = (r) => new Promise((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
async function openDb() {
  try {
    const r = indexedDB.open("choreo", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files", { keyPath: "key" });
    db = await request(r);
    files = await request(db.transaction("files").objectStore("files").getAll());
  } catch (e) { db = null; }                           // private windows: files last until the page closes
}
const keep = (f) => db && request(db.transaction("files", "readwrite").objectStore("files").put({ ...f, url: undefined })).catch(() => status("too big to keep; it lasts until you close the page"));
const forget = (key) => db && request(db.transaction("files", "readwrite").objectStore("files").delete(key));
const chosenKey = () => `choreo.track.${show.id}`;
function durationOf(blob) {                               // seconds; -1 not known yet, 0 cannot be played
  return new Promise((ok) => {
    const a = new Audio(), url = URL.createObjectURL(blob);
    const done = (d) => { clearTimeout(timer); a.onloadedmetadata = a.onerror = null; URL.revokeObjectURL(url); ok(d); };
    const timer = setTimeout(() => done(-1), 3000);
    a.onloadedmetadata = () => done(a.duration || -1);
    a.onerror = () => done(0);
    a.preload = "metadata"; a.src = url; a.load();
  });
}
async function addFiles(list) {
  for (const file of list) {
    const isMarks = /\.toon$/i.test(file.name);
    if (!isMarks && !file.type.startsWith("audio/") && !/\.(wav|mp3|m4a|aac|flac|ogg|aiff?)$/i.test(file.name)) { status(`${file.name}: not music or a marks file`); continue; }
    const f = { key: `${file.name}|${file.size}`, name: file.name, type: isMarks ? "marks" : "audio", blob: file.slice(0, file.size, file.type),
      duration: isMarks ? 0 : await durationOf(file) };
    if (!isMarks && !f.duration) { status(`${file.name}: this browser cannot play it`); continue; }
    files = files.filter((x) => x.key !== f.key).concat(f);
    await keep(f);
    if (isMarks) await loadMarks(f);
  }
  useTrack(); fileList();
}
const plain = (x) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
const named = (id, name) => plain(name).includes(plain(id.split("_")[0]));   // "Minefield.mp3" is minefield_x
const lengthOff = (x) => x.duration > 0 ? Math.abs(x.duration - show.duration) : Infinity;
// a track was clicked: go to its show if this one is not it, and play
async function playTrack(key) {
  const f = files.find((x) => x.key === key);
  const other = !named(show.id, f.name) && !(lengthOff(f) < 3) && shows.find((s) => named(s.id, f.name));
  if (other) { localStorage.setItem(`choreo.track.${other.id}`, key); await openShow(other.id); }
  useTrack(key); fileList(); play();
}
// the track picked for this show, else one named for it, else the closest length
function useTrack(key) {
  if (!show) return;
  if (key) localStorage.setItem(chosenKey(), key);
  const tracks = files.filter((f) => f.type === "audio");
  const want = localStorage.getItem(chosenKey());
  const best = (list) => [...list].sort((a, b) => lengthOff(a) - lengthOff(b))[0];
  const f = tracks.find((x) => x.key === want) || best(tracks.filter((x) => named(show.id, x.name))) || best(tracks) || null;
  if ((f ? f.key : "") === audio.dataset.key) return;
  const wasPlaying = app.playing;
  stop();
  audio.dataset.key = f ? f.key : "";
  if (f) { f.url ||= URL.createObjectURL(f.blob); audio.src = f.url; } else { audio.removeAttribute("src"); audio.load(); }
  if (wasPlaying) play();
}
async function loadMarks(f) {
  const text = await f.blob.text(), scene = (text.match(/^scene:\s*(\S+)/m) || [])[1];
  if (!shows.some((s) => s.id === scene)) { status(`${f.name}: not marks for one of these shows`); return; }
  const has = localStorage.getItem(store(scene));
  if (has && !confirm(`Replace the marks this browser holds for ${scene} with ${f.name}?`)) return;
  localStorage.setItem(store(scene), text);
  if (show && show.id === scene) { doc = M.loads(text, scene, show.clock()); select([]); changed("load marks file"); } else await openShow(scene);
  status(`loaded ${f.name}`);
}
function fileList() {
  const rows = files.map((f) => {
    const drop = button("x", () => { files = files.filter((x) => x !== f); forget(f.key); if (f.url) URL.revokeObjectURL(f.url); useTrack(); fileList(); });
    const main = f.type === "audio"
      ? el("label", { className: "grow", tip: f.name }, el("input", { type: "radio", name: "track", checked: audio.dataset.key === f.key, onclick: () => playTrack(f.key) }),
        f.duration > 0 ? `${f.name} (${Math.floor(f.duration / 60)}:${String(Math.floor(f.duration % 60)).padStart(2, "0")})` : f.name)
      : el("span", { className: "grow item", tip: "load these marks", textContent: `marks: ${f.name}`, onclick: () => loadMarks(f) });
    return el("div", { className: "row" }, main, drop);
  });
  $("files").replaceChildren(...rows);
}
$("choose").onclick = () => $("picker").click();
$("picker").onchange = (e) => { addFiles([...e.target.files]); e.target.value = ""; };
addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("dragging"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
addEventListener("drop", (e) => { e.preventDefault(); document.body.classList.remove("dragging"); addFiles([...e.dataTransfer.files]); });

// ---------------------------------------------------------------- side panels: the hierarchy tree
const coarseMq = matchMedia("(pointer: coarse)");
let selCountKey = "", selCountVal = {};
function setExpandedList(list) { mdl.expanded = list; mdl.v.ex++; treeUi.render(); saveUiSoon(); }
function setFlags(next, label) {                       // solo / hide / lock: one undo step each
  if (C.flagsSame(next, mdl.flags)) return;               // the same state is not a step
  mdl.history.push(label, { f: mdl.flags }, { f: next });
  mdl.flags = next; afterFlags(); announce(label);
}
function afterFlags() { mdl.v.flags++; place(); panels(); lists(); dirty(); treeUi.render(); chip(); saveUiSoon(); histButtons(); }
function applyState(st, sel) {                         // a history step: solo / hide / lock (f) or the marks tables (m); sel = the selection the step carried
  if (st.ln !== undefined) LN.restore(st.ln);                 // the extra tracks, clips and folders (lanes_ui.js)
  if (st.tr !== undefined) TK.restore(st.tr);                 // the DAW tracks (tracks_ui.js)
  if (st.m !== undefined) {
    restoreMarks(st.m); lastSnap = st.m; keepMarks();
    syncPoints(); setSel(C.selKeep(sel ? C.selSet(sel) : mdl.sel, mdl.tree), "app"); lists(); fileList();
  }
  const alive = aliveMarkRefs();
  mdl.flags = C.flagsKeep(st.f !== undefined ? st.f : mdl.flags, mdl.tree, alive);
  setSel(C.selDrop(mdl.sel, mdl.sel.refs.filter((r) => C.isMarkRef(r) && !alive.includes(r))), "app");
  afterFlags();
}
function undo() { const r = mdl.history.undo(); if (!r) { status("nothing to undo"); return; } applyState(r.state, r.sel); status("undo: " + r.label); announce("undo " + r.label); }
function redo() { const r = mdl.history.redo(); if (!r) { status("nothing to redo"); return; } applyState(r.state, r.sel); status("redo: " + r.label); announce("redo " + r.label); }
$("undo").onclick = undo; $("redo").onclick = redo;
const FLAG_WORD = { S: "solo", M: "hide", L: "lock" };
function flagKey(letter, clear) {                      // S / M / L on the selection; Alt clears
  if (clear) { setFlags(C.clearFlags(mdl.flags, [letter]), `clear every ${FLAG_WORD[letter]}`); return; }
  if (!mdl.sel.refs.length) { status(`select something first, then ${letter} ${FLAG_WORD[letter]}s it`); return; }
  const refs = letter === "S" ? mdl.sel.refs.filter((r) => !C.isMarkRef(r)) : mdl.sel.refs;   // solo is for the tree; marks can be hidden and locked
  if (!refs.length) { status("solo applies to the tree, not to marks"); return; }
  const next = C.toggleOnSelection(mdl.tree, mdl.flags, letter, refs), on = next[letter].includes(refs[0]);
  setFlags(next, `${on ? "" : "un"}${FLAG_WORD[letter]} ${C.cardOf(mdl.tree, mdl.sel.refs).title}`);
}
function chip() {
  const n = mdl.tree ? C.flagCounts(mdl.tree, mdl.flags) : { S: 0, M: 0, L: 0 };
  $("solochip").classList.toggle("on", !!(n.S || n.M || n.L));
  setText($("chipS"), n.S ? `solo ${n.S}` : ""); setText($("chipM"), n.M ? `hidden ${n.M}` : ""); setText($("chipL"), n.L ? `locked ${n.L}` : "");
  $("chipclear").hidden = !(n.S || n.M); $("chiplock").hidden = !n.L;
}
$("chipclear").onclick = () => setFlags(C.clearFlags(mdl.flags, ["S", "M"]), "clear solo and hide");
$("chiplock").onclick = () => setFlags(C.clearFlags(mdl.flags, ["L"]), "unlock everything");
$("multidone").onclick = () => setMulti(false);
$("treehelp").onclick = () => toggleSheet();
const treeApi = {
  tree: () => mdl.tree, treeVersion: () => mdl.v.tree, expandedVersion: () => mdl.v.ex, expanded: () => mdl.expanded, setExpanded: setExpandedList,
  sel: () => mdl.sel, setSel, hover: () => mdl.hover, flags: () => mdl.flags, resolved, multi: () => mdl.multi, setMulti, setFlags,
  coarse: () => phone.matches || coarseMq.matches,
  unlit: (ref) => ref === mdl.hover && hoverLit === false,
  counts: () => {
    const key = mdl.v.tree + "." + mdl.v.sel;
    if (key !== selCountKey) { selCountKey = key; selCountVal = C.selCounts(mdl.tree, mdl.sel.refs); }
    return selCountVal;
  },
  setHover(ref) {                                      // a touch has no pointer to leave: let go after 3 s
    setHover(ref, "tree");
    if (ref && treeApi.coarse()) hoverTimer = setTimeout(() => setHover(null, "tree"), 3000);
  },
  holdHover(on) { hoverHeld = on; if (!on) setHover(null, "tree"); },
  flag(letter, ref, mods) {
    const next = C.toggleFlag(mdl.tree, mdl.flags, letter, ref, mods), n = mdl.tree.nodes[mdl.tree.index.get(ref)];
    setFlags(next, mods.alt ? `clear every ${FLAG_WORD[letter]}` : `${next[letter].includes(ref) ? "" : "un"}${FLAG_WORD[letter]} ${n.id || n.label}`);
  },
  frame: (ref) => frameRefs([ref]),
};
const treeUi = createTree($("tree"), treeApi);

// F: bring the view onto a selection (or a tree node on double-click)
function frameRefs(refs) {
  const t = mdl.tree, R = resolved(), fix = show.fixturesAt(app.t), pts = [], aims = [];
  const joint = (i, j) => { if (R.joint[i * show.joints.length + j]) { const v = show.joint(i, j, app.t); if (v) pts.push(v); } };
  for (const ref of refs) {
    const ni = t.index.get(ref);
    if (ni === undefined) continue;
    const n = t.nodes[ni];
    if (n.kind === "joint") joint(n.perf, n.joint);
    else if (n.kind === "perf") show.joints.forEach((_, j) => joint(n.perf, j));
    else if (ref === "root:perf") show.performers.forEach((_, i) => show.joints.forEach((__, j) => joint(i, j)));
    else if (n.kind === "pt") { const q = doc.points[n.pt]; if (q && R.pt[n.pt]) pts.push([q.x, q.y, q.z]); }
    else if (ref === "root:pt") doc.points.forEach((q, k) => { if (R.pt[k]) pts.push([q.x, q.y, q.z]); });
    else if (n.fix && fix) for (const i of n.fix) { if (!R.fx[i]) continue; const a = [fix(i, 0), fix(i, 1), fix(i, 2)]; if (!Number.isNaN(a[0] + a[1] + a[2])) { pts.push(a); const b = fixtureAim(fix, i); if (b) aims.push([a, b]); } }
  }
  if (!pts.length) { status("nothing visible to frame"); return; }
  const box = (list) => [[0, 1, 2].map((a) => Math.min(...list.map((p) => p[a]))), [0, 1, 2].map((a) => Math.max(...list.map((p) => p[a])))];
  // beams can be tens of metres long: the aim only counts (clipped to 3 m) when the positions are close together
  let [lo, hi] = box(pts);
  if (Math.hypot(...sub(hi, lo)) / 2 < 1.5 && aims.length) [lo, hi] = box(pts.concat(aims.map(([a, b]) => add(a, mul(unit(sub(b, a)), Math.min(3, Math.hypot(...sub(b, a))))))));
  const mid = mul(add(lo, hi), .5), radius = Math.max(.6, Math.hypot(...sub(hi, lo)) / 2);
  adoptCam();
  view.pivot = mid;
  view.dist = clamp(radius / Math.tan(view.fov * Math.PI / 360) * 1.25, Math.max(1.5, radius * 1.6), 120);   // never closer than the bounding sphere needs
  dirty();
}
const frameSelection = () => (mdl.sel.refs.length ? frameRefs(mdl.sel.refs) : status("nothing selected to frame"));

// the ? sheet, generated from the core's key table
function toggleSheet(on) {
  const sheet = $("keysheet"), open = on ?? !sheet.classList.contains("on");
  if (open) {
    const rows = [...C.KEYS, ...TK.KEYS, ...LN.KEYS, ...LS.KEYS, ...PN.KEYS].map((k) => `<tr><td>${k.keys}</td><td>${k.does}</td><td class="dim">${k.scope}</td></tr>`).join("");
    const mouse = "Scene: right drag or Option-drag orbits (round the selection, if there is one); middle or Shift + right drag pans; wheel or pinch zooms. Box: Shift adds, Ctrl or Cmd takes fixtures. Esc clears.";
    sheet.firstChild.innerHTML = `<h3>Shortcuts</h3><table>${rows}</table><p>${mouse}</p><p><b>Changed:</b> ${C.CHANGES.join(" ")}</p>`;
  }
  sheet.classList.toggle("on", open);
}
$("keysheet").onclick = () => toggleSheet(false);

function xyzInputs(label) {
  const inputs = [0, 1, 2].map((a) => el("input", { type: "number", step: "0.02", className: "grow", value: ui.target[a].toFixed(3),
    onchange: (e) => { if (e.target.value !== "") { ui.target[a] = +e.target.value; moved(); dirty(); } } }));
  return el("div", { className: "row" }, label, ...inputs);
}
function pathSelect() {
  const s = el("select", { onchange: (e) => { ui.pathKind = +e.target.value; panels(); } }, ...M.PATH_KINDS.map((k, i) => el("option", { value: i, textContent: k })));
  s.value = ui.pathKind;
  return s;
}
function pathRow(target, p) {
  const row = { id: M.nextId(doc.paths), target, kind: M.PATH_KINDS[ui.pathKind], t: round3(app.t), ease: "smooth" };
  [row.x, row.y, row.z] = p.map(round3);
  doc.paths.push(row);
  doc.upto = Math.max(doc.upto, row.t);
}
function markFields(m) {                               // one mark: each field is its own undo step
  const r = m.row, out = [];
  const num = (label, key, unit = "") => el("div", { className: "row" }, label, el("input", { type: "number", step: "any", className: "grow", value: r[key],
    onchange: (e) => { const v = +e.target.value; if (Number.isFinite(v)) { r[key] = round3(v); changed(markLabel(`edit ${label} of`, [m])); } } }), unit);
  const text = (label, key) => el("div", { className: "row" }, label, el("input", { type: "text", className: "grow", value: r[key] ?? "",
    onchange: (e) => { r[key] = e.target.value; changed(markLabel(`edit ${label} of`, [m])); } }));
  if (m.table === "cues") {
    out.push(num("bar0", "bar0"), num("bar1", "bar1"), text("who", "who"), text("category", "category"), text("quality", "quality"), text("note", "note"));
  } else {
    out.push(num("t", "t", "s"), num("x", "x", "m"), num("y", "y", "m"), num("z", "z", "m"));
    out.push(text(m.table === "joints" ? "note" : "ease", m.table === "joints" ? "note" : "ease"));
  }
  return out;
}
function selectionPanel() {
  const box = $("selection"), sel = ui.sel, kids = [];
  if (mdl.sel.refs.length) {                          // the live card: what the selection is, from the model
    const card = C.cardOf(mdl.tree, mdl.sel.refs), only = mdl.sel.refs.length === 1 && C.isEntryRef(mdl.sel.refs[0]) && ui.byId.get(mdl.sel.refs[0]);
    if (only) {                                         // one timeline entry: what it is and when
      card.title = only.name || only.lane;
      card.lines = [only.fx ? `fixture group, ${only.count} fixtures lit` : `${only.lane}${only.who.length ? ", " + only.who.join(" + ") : ""}`, `bars ${show.bar(only.t0).toFixed(1)} to ${show.bar(only.t1).toFixed(1)}, ${mmss(only.t0)} to ${mmss(only.t1)}`, "generated from the show: read-only"];
    }
    kids.push(el("div", { className: "card" }, el("b", { textContent: card.title }), ...card.lines.map((l) => el("div", { className: "dim", textContent: l }))));
  }
  const marks = mdl.sel.refs.map(markOf).filter((m) => m && m.table !== "points");
  if (marks.length) {                                   // marks of the file: their values, editable unless locked
    const lockedMarks = marks.filter((m) => markLocked(m.ref)).length;
    if (lockedMarks) kids.push(el("div", { className: "dim", textContent: lockedMarks === marks.length ? "locked: select it and press L to unlock" : `${lockedMarks} locked, skipped` }));
    if (marks.length === 1 && !lockedMarks) kids.push(...markFields(marks[0]));
  }
  const frozen = sel.length > 0 && sel.every(lockedItem), skipped = sel.filter(lockedItem).length;
  if (frozen) kids.push(el("div", { className: "dim", textContent: "locked: select it in the tree and press L to unlock" }));
  else if (skipped) kids.push(el("div", { className: "dim", textContent: `${skipped} locked, skipped` }));
  if (!sel.length) { if (!mdl.sel.refs.length) kids.push(el("div", { className: "dim", textContent: "nothing selected" })); }
  else if (frozen) { /* nothing to edit */ }
  else if (sel.length === 1) {
    const s = sel[0];
    let target;
    if (s[0] === "joint") {
      const joint = show.joints[s[2]], chain = Object.entries(CHAINS).find(([, js]) => js.includes(joint));
      target = `${show.performers[s[1]].id}.${joint}`;
      kids.push(el("div", { className: "row" }, `${show.performers[s[1]].name} . ${joint}`, chain && button("key whole " + chain[0], () => {
        for (const name of chain[1]) {
          const j = show.joints.indexOf(name), p = j >= 0 && itemPos(["joint", s[1], j]);
          if (p) keyJoint(s[1], j, p);
        }
        changed("key whole " + chain[0]);
      })));
    } else if (s[0] === "point") {
      const q = doc.points[s[1]];
      target = q.name;
      for (const field of ["name", "surface"])
        kids.push(el("div", { className: "row" }, field, el("input", { type: "text", className: "grow", value: q[field], onchange: (e) => { q[field] = e.target.value; changed(`edit point ${field}`); } })));
    } else {
      const f = show.fixtures[s[1]];
      target = f.id;
      kids.push(el("div", { textContent: `${f.id} (${f.group}, ${f.kind})` }));
    }
    if (ui.target) {
      kids.push(xyzInputs("xyz m"));
      if (s[0] === "joint") kids.push(button("key target at playhead", () => { keyJoint(s[1], s[2], ui.target); changed("key joint at playhead"); }));
      kids.push(el("div", { className: "row" }, pathSelect(), button("key path for " + target, () => { pathRow(target, ui.target); changed("key path"); })));
    }
  } else {
    const joints = sel.filter((s) => s[0] === "joint" && !lockedItem(s)), fixtures = sel.filter((s) => s[0] === "fixture" && !lockedItem(s)).map((s) => s[1]), fixSet = new Set(fixtures);
    const points = sel.filter((s) => s[0] === "point").length;
    kids.push(el("div", { textContent: `${sel.length} selected` }));
    for (const i of [...new Set(joints.map((s) => s[1]))]) {
      const d = el("div", { textContent: `${show.performers[i].name}: ${joints.filter((s) => s[1] === i).length} joints` });
      d.style.color = rgba(show.performers[i].color);
      kids.push(d);
    }
    if (points) kids.push(el("div", { textContent: `${points} points` }));
    if (fixtures.length) for (const [g, ids] of Object.entries(show.groups)) {
      const n = ids.filter((i) => fixSet.has(i)).length;
      if (n) kids.push(el("div", { textContent: `${g}: ${n} of ${ids.length}` }));
    }
    if (ui.target) kids.push(xyzInputs("centre m"));
    if (joints.length) kids.push(button("key these poses at playhead", () => {
      for (const s of joints) { const p = itemPos(s); if (p) keyJoint(s[1], s[2], p); }
      status(`keyed ${joints.length} joints at bar ${show.bar(app.t).toFixed(2)}`); changed(`key ${joints.length} joints`);
    }));
    if (fixtures.length && ui.target) kids.push(fixtures.length > 200
      ? el("div", { className: "dim", textContent: "over 200 fixtures: use a cue instead of paths" })
      : el("div", { className: "row" }, pathSelect(), button(`key paths for ${fixtures.length} fixtures`, () => {
        const delta = sub(ui.target, ui.anchor);
        for (const i of fixtures) { const p = itemPos(["fixture", i]); if (p) pathRow(show.fixtures[i].id, add(p, delta)); }
        changed(`key paths for ${fixtures.length} fixtures`);
      })));
  }
  box.replaceChildren(...kids);
  if (mdl.sel.refs.some(C.isMarkRef)) $("right").dataset.marksel = "1"; else delete $("right").dataset.marksel;   // phone: a selected mark's card goes first in the sheet
}
function cueButton() {
  const marks = movableMarks().filter((m) => m.table !== "points");
  const word = marks.length === 1 ? markKind[marks[0].table] : `${marks.length} marks`, key = TOUCH ? "" : " (T)";
  $("settime").disabled = !marks.length; setText($("settime"), marks.length ? `set ${word} at playhead${key}` : `set marks at playhead${key}`);
  const w = who();
  setText($("addcue"), "add cue for " + (w.length < 30 ? w : `${w.split("+").length} targets`));
}
function panels() { selectionPanel(); cueButton(); }
// the tree ref a marks row stands for (what a lock on it would be a lock on)
function targetRef(target) {
  const t = mdl.tree;
  for (const p of ["fx:", "ref:", "joint:", "grp:"]) if (t.index.has(p + target)) return p + target;
  const q = doc.points.find((x) => x.name === target);
  return q ? "pt:" + q.id : null;
}
function lists() {
  const names = { joints: "joint keys", points: "points", paths: "path keys", cues: "cues" }, kids = [];
  const order = Object.keys(names).flatMap((t) => doc[t].map((r) => C.markRef(t, r))), chosen = new Set(mdl.sel.refs);
  for (const [table, label] of Object.entries(names)) {
    const rows = doc[table];
    if (!rows.length) continue;
    kids.push(el("h3", { textContent: `${label} (${rows.length})` }));
    rows.forEach((r) => {
      const ref = C.markRef(table, r);
      const text = table === "joints" ? `#${r.id} ${r.who}.${r.joint} bar ${show.bar(r.t).toFixed(2)}`
        : table === "points" ? `${r.name} (${r.x.toFixed(1)} ${r.y.toFixed(1)} ${r.z.toFixed(1)}) ${r.surface}`
          : table === "paths" ? `${r.target} ${r.kind} bar ${show.bar(r.t).toFixed(2)}`
            : `#${r.id} ${r.who} bars ${r.bar0}-${r.bar1} ${r.category} ${r.note}`;
      const lockedRow = markLocked(ref), del = button("x", () => {
        if (lockedRow) { status("locked: unlock it first (L)"); return; }
        const lbl = markLabel("delete", [markOf(ref)]);
        doc[table] = doc[table].filter((q) => q !== r);
        changed(lbl);
      });
      if (lockedRow) { del.disabled = true; del.dataset.tip = "locked"; del.setAttribute("aria-label", "delete (locked)"); del.classList.add("off"); }
      const row = el("div", { className: "row" + (chosen.has(ref) ? " sel" : "") }, del,
        el("span", { className: "grow item", textContent: text + (lockedRow ? "  (locked)" : ""), onclick: (e) => {
          const mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
          setSel(mods.shift ? C.selRange(mdl.sel, ref, order, mods.ctrl) : mods.ctrl ? C.selToggle(mdl.sel, ref) : C.selClick(mdl.sel, ref), table === "points" ? "scene" : "app");
        } }),
        table === "points" ? null : el("button", { className: "go", textContent: "go", tip: "Move the playhead here", onclick: () => { stop(); seek("t" in r ? r.t : show.timeOfBar(r.bar0)); } }));
      row.dataset.ref = ref;
      kids.push(row);
    });
  }
  $("lists").replaceChildren(...kids);
}
function markRowsSel() {                                // the marks list follows the shared selection
  const chosen = new Set(mdl.sel.refs);
  for (const row of $("lists").children) if (row.dataset.ref) row.classList.toggle("sel", chosen.has(row.dataset.ref));
}
let block = null, rightKey = "";
function rightPanel() {
  const t = app.t, bar = show.bar(t);
  setText($("barline"), `bar ${Math.floor(bar)}  beat ${(((bar % 1) + 1) % 1 * 4 + 1).toFixed(1)}`);
  const sec = show.sections.find((x) => x.bar0 <= bar && bar < x.bar1);
  setText($("section"), sec ? sec.name : "");
  block = show.blocks.find((b) => b.bar0 <= bar && bar < b.bar1) || null;
  setText($("block"), block ? `bars ${block.bar0}-${block.bar1 - 1}: ${block.summary}` : "");
  const wide = show.active(t).filter((e) => !e.who.length);
  const key = show.id + wide.map((e) => e.lane + e.name).join("|");
  if (key !== rightKey) {
    rightKey = key;
    $("wide").replaceChildren(...wide.map((e) => { const d = el("div", { textContent: `${e.lane}: ${e.name}` }); d.style.color = rgba(LANE_COLORS[e.lane] || [1, 1, 1]); return d; }));
  }
  const now = $("now");
  if (now.childElementCount !== show.performers.length || now.dataset.show !== show.id) {
    now.dataset.show = show.id;
    now.replaceChildren(...show.performers.map((p) => { const d = el("div"); d.style.color = rgba(p.color); return d; }));
  }
  show.performers.forEach((p, i) => { now.children[i].hidden = !ui.visible[i]; setText(now.children[i], `${p.name}: ${show.state(t, p.id)}`); });
}
M.CATEGORIES.forEach((c) => $("category").append(el("option", { value: c, textContent: c })));
$("thisblock").onclick = () => { if (block) { $("bar0").value = block.bar0; $("bar1").value = block.bar1; } };
$("addcue").onclick = () => {
  const cue = { id: M.nextId(doc.cues), bar0: +$("bar0").value, bar1: +$("bar1").value, who: who(), category: $("category").value,
    quality: $("quality").value, note: $("note").value };
  doc.cues.push(cue);
  setSel(C.selSet([C.markRef("cues", cue)]), "app");     // a new cue is selected, like a new point
  changed(markLabel("add", [markOf(C.markRef("cues", cue))])); status("cue added");
};
$("newpoint").onclick = () => { ui.placing = !ui.placing; $("newpoint").classList.toggle("on", ui.placing); };
$("save").onclick = () => download(`${show.id}.toon`, M.dumps(withState(doc)));
$("export").onclick = () => {
  const n = Math.round(+$("upto").value), cut = M.upTo(doc, show.timeOfBar(n + 1) - 1e-3);
  download(`${show.id}.upto_bar${n}.toon`, M.dumps(withState(cut)));
};
$("clear").onclick = () => {
  if (!confirm(`Remove every mark for ${show.title} from this browser?\n\nYou can undo this (Ctrl+Z or the undo button). Save the file first to keep a copy on disk.`)) return;
  doc = M.newDoc(show.id, show.clock()); select([]); changed("clear marks");
};
for (const b of document.querySelectorAll("[data-view]")) b.onclick = () => {
  const v = b.dataset.view;
  if (v === "fit") frameStage();
  else if (v === "cam") view.mode = "cam";
  else { view.mode = "orbit"; [view.yaw, view.pitch] = { house: [0, .12], top: [0, 1.54], side: [Math.PI / 2, .1] }[v]; }
  dirty();
};
for (const b of document.querySelectorAll("[data-mode]")) b.onclick = () => setMode(b.dataset.mode);
$("callouts").onchange = dirty;
$("fxlanes").onchange = dirty;

// ---------------------------------------------------------------- timeline
const lanes = $("lanes"), ruler = $("ruler"), lanesBox = $("lanesbox"), ROW = 19, FXR = 15, LABEL = 110, STUB = 2;
function pack(events, deepest = 4) {                   // overlapping events of a row get their own sub-rows
  const ends = [], placed = [];
  for (const e of [...events].sort((a, b) => a.t0 - b.t0 || (a.lane !== "motif") - (b.lane !== "motif"))) {
    let n = ends.findIndex((end) => e.t0 >= end - .02);
    if (n < 0) n = ends.length < deepest ? ends.push(0) - 1 : ends.indexOf(Math.min(...ends));
    ends[n] = Math.max(ends[n], e.t1);
    placed.push([e, n]);
  }
  return [placed, Math.max(1, ends.length)];
}
function span() {
  const fixed = LN.viewWindow();                       // the Clip view fixes the window to a clip's range
  if (fixed) return fixed;
  const seconds = app.spanBars * 240 / show.bpm;
  const start = ui.scrubStart ?? Math.max(0, Math.min(app.t - seconds * .35, show.duration - seconds));
  return [start, seconds];
}
const TOUCH = matchMedia("(pointer: coarse)").matches;      // finger targets: at least 32 px
const RULER = TOUCH ? 32 : 22;
const capture = (node, id) => { try { node.setPointerCapture(id); } catch { /* the pointer is already gone */ } };
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
// the ruler strip: the only place that sets the position. It lives in #lanesbox with position: sticky, so rows scroll under it.
function drawRuler() {
  const [g, width] = fit(ruler, RULER), [start, seconds] = span(), px = (t) => LABEL + (t - start) / seconds * (width - LABEL);
  g.clearRect(0, 0, width, RULER);
  g.fillStyle = "#0f121a"; g.fillRect(0, 0, width, RULER);
  g.fillStyle = "rgba(255,255,255,.14)"; g.fillRect(0, RULER - 1, width, 1);
  g.font = "11px system-ui, sans-serif"; g.textBaseline = "alphabetic";
  g.fillStyle = "rgba(255,255,255,.75)"; g.fillText(`bar ${show.bar(app.t).toFixed(1)}`, 8, 10);
  g.fillStyle = "rgba(255,255,255,.45)"; g.fillText(mmss(app.t), 8, 20);
  g.save(); g.beginPath(); g.rect(LABEL, 0, width - LABEL, RULER); g.clip();
  const barPx = (width - LABEL) / (seconds * show.bpm / 240), every = seconds < 80 ? 1 : 4;
  let edge = -1e9;                                           // labels never closer than 4 px
  for (let b = Math.floor(show.bar(start)); b <= Math.ceil(show.bar(start + seconds)); b++) {
    const x = px(show.timeOfBar(b)), major = (b - 1) % 4 === 0;
    g.fillStyle = `rgba(255,255,255,${major ? .55 : .3})`; g.fillRect(Math.round(x), major ? 4 : 8, 1, RULER - (major ? 4 : 8));
    if (barPx >= 66) for (let k = 1; k < 4; k++) { g.fillStyle = "rgba(255,255,255,.2)"; g.fillRect(Math.round(x + barPx * k / 4), RULER - 6, 1, 5); }
    if ((b - 1) % every === 0 && x - 2 >= edge + 4) {
      g.fillStyle = "rgba(255,255,255,.8)"; g.fillText(String(b), x + 3, 10);
      const wd = g.measureText(String(b)).width; edge = x + 3 + wd;
      if (barPx * every >= 60) { g.fillStyle = "rgba(255,255,255,.4)"; g.fillText(mmss(show.timeOfBar(b)), x + 3, 20); }
    }
  }
  LN.rulerDraw(g, px, RULER, width);                         // clip bars and the windows of the loupe tracks
  const hx = px(app.t);
  if (ui.markDrag && ui.markDrag.guide !== undefined) { g.fillStyle = "#8fb3ff"; g.fillRect(Math.round(px(ui.markDrag.guide)), 0, 1, RULER); }
  g.fillStyle = SEL; g.fillRect(Math.round(hx) - 1, 0, 2, RULER);
  g.beginPath(); g.moveTo(hx - 5, RULER - 9); g.lineTo(hx + 5, RULER - 9); g.lineTo(hx, RULER - 1); g.closePath(); g.fill();   // the 10 px handle
  g.restore();
}
// what a fixture group does, painted once for three windows of the view (the one on screen and one either side) and blitted every frame;
// it is painted again only when the view leaves that range, the width or the span changes, or the set of visible groups does
const laneFx = { key: "", cv: null, cs: 0, rows: [] };
function paintFx(c, gi, y, t0, seconds, wpx, cols) {
  const k0 = (t) => clamp(Math.round(t * show.fps), 0, show.frames - 1), hmax = FXR - 3;
  c.fillStyle = "rgba(255,255,255,.06)"; c.fillRect(0, y, cols, FXR - 1);
  for (let xp = 0; xp < cols; xp += 2) {
    const k = k0(t0 + (xp + 1) / wpx * seconds), frac = show.act1(gi, 0, k);
    if (frac > .002) {
      const r = show.act1(gi, 2, k), gr = show.act1(gi, 3, k), bl = show.act1(gi, 4, k), m = Math.max(r, gr, bl, 1e-3);
      c.fillStyle = `rgba(${Math.round(255 * r / m)},${Math.round(255 * gr / m)},${Math.round(255 * bl / m)},${.3 + .6 * Math.min(1, frac * 2)})`;
      const h = Math.max(2, Math.min(1, show.act1(gi, 1, k)) * hmax);
      c.fillRect(xp, y + FXR - 2 - h, 2, h);
    }
    const mv = show.act1(gi, 5, k);
    if (mv > .2) { c.fillStyle = `rgba(255,255,255,${Math.min(.8, mv / 6)})`; c.fillRect(xp, y, 2, 2); }
    if (show.act1(gi, 6, k) > .5) { c.fillStyle = "rgba(255,255,255,.85)"; c.fillRect(xp, y + 2, 1, FXR - 4); }
  }
}
// a fixture group's runs: stretches where it is lit, merged across gaps under 0.2 s. They are the group's selectable entries in the lane
// (id ev:fx|<group>|t0|t1, like every other entry), found once per group and kept.
const fxRuns = new Map();
function runsOf(gi) {
  const key = show.id + "|" + gi;
  let out = fxRuns.get(key);
  if (out) return out;
  out = [];
  const name = show.activity[gi].name, gap = Math.max(1, Math.round(.2 * show.fps));
  let a = -1, last = -1;
  const close = () => {
    if (a < 0) return;
    const e = { lane: "fixtures", name, who: [], t0: a / show.fps, t1: (last + 1) / show.fps, fx: true, count: show.activity[gi].n };
    e.id = "ev:fx|" + name + "|" + e.t0.toFixed(3) + "|" + e.t1.toFixed(3);
    out.push(e); ui.byId.set(e.id, e); a = -1;
  };
  for (let k = 0; k < show.frames; k++) {
    if (show.act1(gi, 0, k) > .002) { if (a < 0) a = k; last = k; }
    else if (a >= 0 && k - last > gap) close();
  }
  close();
  fxRuns.set(key, out);
  return out;
}
function fxStrip(start, seconds, wpx, dpr) {
  const cs = Math.floor(start / seconds) * seconds - seconds, rows = laneFx.rows;
  const key = [show.id, rows.join(","), seconds.toFixed(4), wpx, dpr, cs.toFixed(3)].join("|");
  if (laneFx.key !== key) {
    const cv = laneFx.cv || (laneFx.cv = document.createElement("canvas")), cols = wpx * 3;
    cv.width = Math.max(1, Math.round(cols * dpr)); cv.height = Math.max(1, Math.round(rows.length * FXR * dpr));
    const c = cv.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, cols, rows.length * FXR);
    rows.forEach((gi, n) => paintFx(c, gi, n * FXR, cs, seconds, wpx, cols));
    laneFx.key = key; laneFx.cs = cs;
  }
  return laneFx;
}
function drawLanes() {
  if (LN.drawView()) return;                                 // the Clips view paints the whole canvas itself
  const R = resolved(), rows = [["sections", null], ...ui.wideLanes.map((l) => [l, "lane:" + l]), ["marks", "marks", false, [1, 1, 1], null]];
  LN.beginFrame(); rows.push(...LN.rows());                  // the extra tracks (annotation, loupe, folders) sit under the marks row
  if (show.act && $("fxlanes").checked) show.activity.forEach((a, g) => { if (a.on) rows.push([`${a.name} x${a.n}`, "fx:" + g, !R.group[a.name], [1, 1, 1], "grp:" + a.name]); });
  show.performers.forEach((p, i) => rows.push([p.name, p.id, !R.perf[i], p.color, "perf:" + p.id]));
  laneFx.rows = rows.filter(([, who, hidden]) => who && who.startsWith("fx:") && !hidden).map(([, who]) => +who.slice(3));
  const heights = rows.map(([, who, hidden]) => hidden ? STUB : !who ? ROW : who === "marks" ? ROW * 2 : LN.owns(who) ? LN.heightOf(who) : who.startsWith("fx:") ? FXR : ROW * ui.lanes[who][1]);
  const height = Math.max(heights.reduce((a, b) => a + b, 0) + 4, lanesBox.clientHeight - RULER);
  lanes.style.height = height + "px";
  const [g, width] = fit(lanes, height);
  g.clearRect(0, 0, width, height);
  g.font = "12px system-ui, sans-serif";
  const [start, seconds] = span(), px = (t) => LABEL + (t - start) / seconds * (width - LABEL);
  const chosen = new Set(mdl.sel.refs.filter((r) => C.isEntryRef(r) || C.isMarkRef(r))), hits = [], heads = [];
  g.save(); g.beginPath(); g.rect(LABEL, 0, width - LABEL, height); g.clip();
  for (let b = Math.floor(show.bar(start)); b <= Math.ceil(show.bar(start + seconds)); b++) {
    const x = px(show.timeOfBar(b)), major = (b - 1) % 4 === 0;
    g.fillStyle = `rgba(255,255,255,${major ? .3 : .1})`; g.fillRect(x, 0, 1, height);
  }
  const box = (y, e, t0, t1, c, text) => {
    if (t1 < start || t0 > start + seconds) return;
    const a = px(t0), b = Math.max(px(t1) - 1, a + 2), left = Math.max(a, LABEL), id = e && ui.idOf.get(e);
    const on = id && chosen.has(id), hot = id && id === ui.evHover;
    g.fillStyle = rgba(c, on ? .6 : .35); g.fillRect(a, y + 1, b - a, ROW - 2);
    if (on) { g.strokeStyle = SEL; g.lineWidth = 1.5; g.strokeRect(a + .75, y + 1.75, Math.max(1, b - a - 1.5), ROW - 3.5); }
    else if (hot) { g.strokeStyle = "rgba(255,255,255,.7)"; g.lineWidth = 1; g.strokeRect(a + .5, y + 1.5, Math.max(1, b - a - 1), ROW - 3); }
    g.save(); g.beginPath(); g.rect(left, y, Math.max(0, b - left), ROW); g.clip();
    g.fillStyle = "rgba(255,255,255,.95)"; g.fillText(text, left + 3, y + 14); g.restore();
    if (id) hits.push([id, Math.max(a, LABEL), y + 1, Math.max(b, Math.max(a, LABEL) + 2), y + ROW - 1]);
  };
  let y = 0;
  rows.forEach(([, who, hidden, color, ref], n) => {
    heads.push([y, y + heights[n], ref || null]);
    if (hidden) { g.fillStyle = rgba(color, .55); g.fillRect(LABEL, y, width - LABEL, 1); }
    else if (LN.owns(who)) LN.drawRow(g, who, y, heights[n], { width, start, seconds, px });
    else if (who && who.startsWith("fx:")) {            // the fixture activity lanes are a cached strip: only a blit per frame
      const wpx = width - LABEL, n = laneFx.rows.indexOf(+who.slice(3)), dpr = window.devicePixelRatio || 1;
      const strip = fxStrip(start, seconds, wpx, dpr);
      g.drawImage(strip.cv, Math.round((start - strip.cs) / seconds * wpx * dpr), n * FXR * dpr, Math.round(wpx * dpr), FXR * dpr, LABEL, y, wpx, FXR);
      for (const e of runsOf(+who.slice(3))) {            // each run is an entry: it selects, outlines on hover and when chosen
        if (e.t1 < start || e.t0 > start + seconds) continue;
        const a = Math.max(px(e.t0), LABEL), b = Math.max(px(e.t1), a + 3), on = chosen.has(e.id), hot = e.id === ui.evHover;
        if (on) { g.fillStyle = "rgba(255,216,50,.16)"; g.fillRect(a, y, b - a, FXR - 1); g.strokeStyle = SEL; g.lineWidth = 1.5; g.strokeRect(a + .75, y + .75, b - a - 1.5, FXR - 2.5); }
        else if (hot) { g.strokeStyle = "rgba(255,255,255,.7)"; g.lineWidth = 1; g.strokeRect(a + .5, y + .5, b - a - 1, FXR - 2); }
        hits.push([e.id, a, y, b, y + FXR - 1]);
      }
    } else if (who === "marks") {                         // the marks lane: cues as ranges on top, keys as diamonds below; editable
      g.fillStyle = "rgba(255,255,255,.12)"; g.fillRect(LABEL, y, width - LABEL, 1);
      const shape = (ref, x0, x1, yy, c, kind, text) => {
        const on = chosen.has(ref), hot = ref === ui.evHover, lock = markLocked(ref);
        const strokeW = on ? 1.5 : 1, stroke = on ? SEL : hot ? "rgba(255,255,255,.8)" : lock ? "rgba(154,163,181,.9)" : null;
        g.fillStyle = rgba(c, on ? .75 : lock ? .25 : .5);
        if (kind === "cue") {
          const a = Math.max(x0, LABEL - 1), b = Math.max(x1, x0 + 3);
          g.fillRect(x0, yy + 1, b - x0, ROW - 2);
          if (stroke) { g.strokeStyle = stroke; g.lineWidth = strokeW; if (lock && !on) g.setLineDash([3, 2]); g.strokeRect(x0 + .5, yy + 1.5, b - x0 - 1, ROW - 3); g.setLineDash([]); }
          g.save(); g.beginPath(); g.rect(Math.max(x0, LABEL), yy, Math.max(0, b - Math.max(x0, LABEL)), ROW); g.clip();
          g.fillStyle = "rgba(255,255,255,.95)"; g.fillText((lock ? "L " : "") + text, Math.max(x0, LABEL) + 3, yy + 14); g.restore();
          const px0 = Math.max(x0, LABEL), pw = TOUCH ? Math.max(0, 32 - (Math.max(b, px0 + 2) - px0)) / 2 : 0;   // on a touch screen every mark is at least 32 px square
          hits.push([ref, Math.max(px0 - pw, LABEL), yy + 1, Math.max(b, px0 + 2) + pw, TOUCH ? yy + 2 * ROW - 1 : yy + ROW - 1]); void a;
        } else {
          const cy = yy + ROW / 2, r = 6;
          g.beginPath(); g.moveTo(x0, cy - r); g.lineTo(x0 + r, cy); g.lineTo(x0, cy + r); g.lineTo(x0 - r, cy); g.closePath(); g.fill();
          if (stroke) { g.strokeStyle = stroke; g.lineWidth = strokeW; if (lock && !on) g.setLineDash([3, 2]); g.stroke(); g.setLineDash([]); }
          if (x0 >= LABEL - (TOUCH ? 16 : 0)) hits.push(TOUCH ? [ref, Math.max(x0 - 16, LABEL), yy - ROW + 1, x0 + 16, yy + ROW - 1] : [ref, x0 - r, yy + 1, x0 + r, yy + ROW - 1]);
        }
      };
      for (const c of doc.cues) {
        const ref = C.markRef("cues", c), t0 = show.timeOfBar(c.bar0), t1 = show.timeOfBar(c.bar1);
        if (markHidden(ref) || t1 < start || t0 > start + seconds) continue;
        shape(ref, px(t0), px(t1), y, [.55, .8, 1], "cue", `${c.who} ${c.category}`);
      }
      for (const [table, k] of [...doc.joints.map((r) => ["joints", r]), ...doc.paths.map((r) => ["paths", r])]) {
        const ref = C.markRef(table, k);
        if (markHidden(ref) || k.t < start || k.t > start + seconds) continue;
        const per = table === "joints" && show.performers.find((q) => q.id === k.who);
        shape(ref, px(k.t), px(k.t), y + ROW, table === "joints" ? (per ? per.color : [.9, .9, .9]) : [1, .45, .9], "key");
      }
      if (!doc.cues.length && !doc.joints.length && !doc.paths.length) { g.fillStyle = "rgba(255,255,255,.3)"; g.fillText("no marks yet: add a cue or key a joint", LABEL + 8, y + 14); }
    } else if (who === null) for (const x of show.sections) box(y, null, show.timeOfBar(x.bar0), show.timeOfBar(x.bar1), [.6, .6, .7], x.name);
    else {
      if (!who.startsWith("fx:")) for (const [e, s] of ui.lanes[who][0]) box(y + s * ROW, e, e.t0, e.t1, LANE_COLORS[e.lane] || [1, 1, 1], e.name);
      if (!who.startsWith("lane:") && !who.startsWith("fx:")) {
        g.fillStyle = "rgba(255,255,255,.8)";
        for (const x of show.transitions) if (x.who === who && x.t1 >= start && x.t0 <= start + seconds)
          g.fillRect(px(x.t0), y + heights[n] - 4, Math.max(px(x.t1) - px(x.t0), 2), 3);
      }
      g.fillStyle = "rgba(255,255,255,.12)"; g.fillRect(LABEL, y, width - LABEL, 1);
    }
    y += heights[n];
  });
  const gd = ui.markDrag && ui.markDrag.guide !== undefined ? ui.markDrag.guide : null;
  if (gd !== null) {                                        // the snap guide: a 1 px line at the snapped time, with its bar and time
    const gx = Math.round(px(gd));
    g.fillStyle = "#8fb3ff"; g.fillRect(gx, 0, 1, height);
    const txt = `bar ${show.bar(gd).toFixed(2)}  ${mmss(gd)}.${Math.floor(gd * 10 % 10)}`, tw = g.measureText(txt).width + 8, ty = lanesBox.scrollTop + 2;
    g.fillStyle = "rgba(15,18,26,.92)"; g.fillRect(Math.min(gx + 3, width - tw - 2), ty, tw, 16);
    g.fillStyle = "#8fb3ff"; g.fillText(txt, Math.min(gx + 3, width - tw - 2) + 4, ty + 12);
  }
  g.fillStyle = SEL; g.fillRect(px(app.t) - 1, 0, 2, height);
  if (ui.flash) {                                           // the playhead-set readout
    const txt = "set " + ui.flash.text, tw = g.measureText(txt).width + 8, fx = Math.min(px(ui.flash.t) + 6, width - tw - 2), ty = lanesBox.scrollTop + 20;
    g.fillStyle = "rgba(15,18,26,.92)"; g.fillRect(fx, ty, tw, 16); g.fillStyle = SEL; g.fillText(txt, fx + 4, ty + 12);
  }
  const m = ui.marquee;
  if (m) {                                                  // the marquee rectangle
    const r = lanes.getBoundingClientRect(), x0 = m.x0, y0 = m.y0, x1 = m.cx - r.left, y1 = m.cy - r.top;
    g.fillStyle = "rgba(143,179,255,.14)"; g.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    g.strokeStyle = "rgba(143,179,255,.9)"; g.lineWidth = 1; g.strokeRect(Math.min(x0, x1) + .5, Math.min(y0, y1) + .5, Math.abs(x1 - x0), Math.abs(y1 - y0));
  }
  g.restore();
  y = 0;
  rows.forEach(([label, who, hidden, , ref], n) => {
    if (!hidden) {
      const on = ref && mdl.sel.refs.includes(ref);
      if (on) { g.fillStyle = "rgba(255,216,50,.16)"; g.fillRect(0, y, LABEL - 2, heights[n]); }
      g.fillStyle = on ? SEL : "rgba(255,255,255,.8)"; g.fillText(label, 8, y + (who && who.startsWith("fx:") ? 12 : 14));
    }
    y += heights[n];
  });
  ui.hits = hits; ui.heads = heads;
  LN.decor(g, width);                                        // grips, names and resize edges of the extra tracks
}
// ---- the ruler scrubs; lanes select. Nothing in the lane area moves the playhead.
const scrubAt = (e) => {
  const r = ruler.getBoundingClientRect(), [start, seconds] = span();
  seek(start + (e.clientX - r.left - LABEL) / (r.width - LABEL) * seconds);
};
ruler.addEventListener("pointerdown", (e) => {
  if (!show || e.button > 0) return;
  stop(); capture(ruler, e.pointerId);
  ui.scrubStart = span()[0];                           // the window follows the playhead, so hold it while scrubbing
  ui.scrubbing = true; scrubAt(e);
});
ruler.addEventListener("pointermove", (e) => { if (ui.scrubbing) scrubAt(e); });
for (const type of ["pointerup", "pointercancel"]) ruler.addEventListener(type, () => { if (ui.scrubbing) { ui.scrubbing = false; ui.scrubStart = null; dirty(); } });

const rectOf = (m) => {                                 // the marquee in lane-canvas pixels
  const r = lanes.getBoundingClientRect();
  return [m.x0, m.y0, m.cx - r.left, m.cy - r.top];
};
const entryAt = (x, y) => { for (let k = ui.hits.length - 1; k >= 0; k--) { const h = ui.hits[k]; if (x >= h[1] && x <= h[3] && y >= h[2] && y <= h[4]) return h[0]; } return null; };
const laneMods = (e) => ({ shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey });
function applyMarquee(m) {
  setSel(C.marqueeSel(m.base, C.rectHits(ui.hits, rectOf(m)), m.add), "timeline");
}
lanes.addEventListener("pointerdown", (e) => {
  if (!show || e.button > 0) return;
  const r = lanes.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, mods = laneMods(e), touch = e.pointerType === "touch";
  ui.scrubStart = span()[0];                           // hold the window while a press is down, so rows do not slide under the pointer
  if (x < LABEL) {                                     // a row header selects the row's node
    const h = ui.heads.find((q) => y >= q[0] && y < q[1]);
    ui.press = { kind: "head", ref: h && h[2], touch, x: e.clientX, y: e.clientY, id: e.pointerId, moved: false, mods };
  } else {
    const id = entryAt(x, y);
    if (id) ui.press = { kind: "entry", ref: id, touch, x: e.clientX, y: e.clientY, id: e.pointerId, moved: false, mods, ...(touch ? { deferred: false } : C.selPress(mdl.sel, id, mods, [])) };
    else ui.press = { kind: "empty", touch, x: e.clientX, y: e.clientY, id: e.pointerId, moved: false, mods };
  }
  const p = ui.press;
  if (p.kind === "entry" && !touch && !p.deferred && !mods.shift) setSel(p.sel, "timeline");
  else if (p.kind === "entry" && !touch && mods.shift) shiftRange(p.ref, mods);
  if (!touch) capture(lanes, e.pointerId);
});
function shiftRange(ref, mods) {                        // the entries in the rectangle between the anchor and this one (rows x time)
  const a = mdl.sel.anchor && C.isEntryRef(mdl.sel.anchor) ? ui.hits.filter((h) => h[0] === mdl.sel.anchor) : [], b = ui.hits.filter((h) => h[0] === ref);
  if (!a.length || !b.length) { setSel(C.selClick(mdl.sel, ref), "timeline"); return; }
  const all = a.concat(b), box = [Math.min(...all.map((h) => h[1])), Math.min(...all.map((h) => h[2])), Math.max(...all.map((h) => h[3])), Math.max(...all.map((h) => h[4]))];
  const next = C.marqueeSel({ refs: mdl.sel.refs, primary: ref, anchor: mdl.sel.anchor }, C.rectHits(ui.hits, box), !!mods.ctrl);
  setSel({ ...next, primary: ref, anchor: mdl.sel.anchor }, "timeline");
}
lanes.addEventListener("pointermove", (e) => {
  const r = lanes.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, p = ui.press;
  if (!p) {
    if (e.pointerType !== "touch") { const id = x >= LABEL ? entryAt(x, y) : null; if (id !== ui.evHover) { ui.evHover = id; dirty(); } }
    return;
  }
  if (p.id !== e.pointerId) return;
  if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) > (p.touch ? 8 : 4)) {
    p.moved = true;
    if (p.kind === "empty" && !p.touch) {                // a drag in empty lane space is a marquee
      const base = mdl.sel;
      ui.marquee = { x0: p.x - r.left, y0: p.y - r.top, cx: e.clientX, cy: e.clientY, add: !!(p.mods.shift || p.mods.ctrl), base };
    } else if (p.kind === "entry" && !(C.isMarkRef(p.ref) && beginMarkDrag(p))) status("entries are generated from the show: they cannot be dragged");
  }
  if (ui.markDrag) moveMarkDrag(e);
  if (ui.marquee) { ui.marquee.cx = e.clientX; ui.marquee.cy = e.clientY; applyMarquee(ui.marquee); dirty(); }
});
function endPress(e, cancelled) {
  const p = ui.press;
  if (!p || e.pointerId !== p.id) return;
  ui.press = null; ui.scrubStart = null;
  if (ui.markDrag) { endMarkDrag(cancelled); dirty(); return; }
  const was = ui.marquee; ui.marquee = null; dirty();
  if (cancelled || was) return;
  if (p.moved) return;                                  // a drag on an entry or header does nothing; the playhead stays put
  if (p.kind === "entry") {
    if (p.touch) setSel(mdl.multi ? C.selToggle(mdl.sel, p.ref) : C.selClick(mdl.sel, p.ref), "timeline");
    else if (p.deferred) setSel(C.selRelease(mdl.sel, p.ref, true, false), "timeline");
  } else if (p.kind === "head") { if (p.ref) setSel(p.mods.ctrl ? C.selToggle(mdl.sel, p.ref) : C.selClick(mdl.sel, p.ref), "timeline"); }
  else if (!p.mods.shift && !p.mods.ctrl) setSel(C.emptySel(), "timeline");   // empty space: clear, never seek
}
// ---- retiming marks: drag them in the marks lane (snapped to the beat or bar; Alt bypasses), or set them at the playhead
const round3m = (x) => Math.round(x * 1000) / 1000;
function setMarkTimeRaw(m, orig, delta) {              // from the original values, so a drag never drifts
  if (m.table === "cues") {
    const b0 = round3m(show.bar(show.timeOfBar(orig.bar0) + delta));
    m.row.bar0 = b0; m.row.bar1 = round3m(b0 + (orig.bar1 - orig.bar0));
  } else m.row.t = round3m(orig.t + delta);
}
const origOf = (m) => (m.table === "cues" ? { bar0: m.row.bar0, bar1: m.row.bar1 } : { t: m.row.t });
const movableMarks = () => mdl.sel.refs.filter((r) => C.isMarkRef(r)).map(markOf).filter((m) => m && !markLocked(m.ref));
function beginMarkDrag(p) {
  const items = movableMarks();
  if (!items.some((m) => m.ref === p.ref)) { status(markLocked(p.ref) ? "locked: unlock it first (L)" : "select a mark to drag it"); return false; }
  const r = lanes.getBoundingClientRect(), [start, seconds] = span();
  ui.markDrag = { items, orig: items.map(origOf), times: items.map(markTimeOf), anchor: items.findIndex((m) => m.ref === p.ref), delta: 0,
    grabT: start + (p.x - r.left - LABEL) / (r.width - LABEL) * seconds, start, seconds, left: r.left, width: r.width };
  return true;
}
function moveMarkDrag(e) {
  const d = ui.markDrag, t = d.start + (e.clientX - d.left - LABEL) / (d.width - LABEL) * d.seconds, from = d.times[d.anchor];
  let want = from + (t - d.grabT);
  if (!e.altKey) want = show.timeOfBar(C.snapBar(show.bar(want), C.snapStep(app.spanBars)));
  d.delta = C.clampDelta(d.times, want - from, show.duration);
  d.guide = from + d.delta;                              // where the grabbed mark lands (after the snap): drawn as a guide with its time
  d.items.forEach((m, i) => setMarkTimeRaw(m, d.orig[i], d.delta));
  dirty();
}
function endMarkDrag(cancelled) {
  const d = ui.markDrag;
  ui.markDrag = null;
  if (cancelled) d.items.forEach((m, i) => setMarkTimeRaw(m, d.orig[i], 0));
  else if (d.delta) changed(markLabel("move", d.items, show.bar(markTimeOf(d.items[d.anchor]))));
  lists();
}
function setAtPlayhead(stack) {                        // T: the selected marks go to the playhead, keeping their offsets (Shift+T: all at one time)
  const items = movableMarks().filter((m) => m.table !== "points");
  if (!items.length) { status(mdl.sel.refs.some(C.isMarkRef) ? "the selected marks are locked" : "select marks first (a cue or a key), then T sets them at the playhead"); return; }
  const times = items.map(markTimeOf), next = C.retimeTimes(times, app.t, stack);
  items.forEach((m, i) => setMarkTimeRaw(m, origOf(m), next[i] - times[i]));
  const at = show.bar(app.t), said = `${items.length === 1 ? markKind[items[0].table] : items.length + " marks"} at bar ${at.toFixed(2)}  ${mmss(app.t)}.${Math.floor(app.t * 10 % 10)}`;
  changed(markLabel("set", items, at) + (stack && items.length > 1 ? " (stacked)" : ""));
  status("set " + said); ui.flash = { t: app.t, text: said, until: performance.now() + 1800 }; dirty();
}
function deleteMarks() {
  const items = mdl.sel.refs.map(markOf).filter(Boolean), free = items.filter((m) => !markLocked(m.ref));
  if (!items.length) return false;
  if (!free.length) { status("locked: unlock them first (L)"); return true; }
  const label = markLabel("delete", free), many = free.length === 1 ? markKind[free[0].table] : `${free.length} marks`;
  for (const m of free) doc[m.table] = doc[m.table].filter((r) => r !== m.row);
  changed(label);
  status(`deleted ${many}` + (items.length > free.length ? `, ${items.length - free.length} locked skipped` : ""));
  return true;
}
$("settime").onclick = () => setAtPlayhead($("stackmarks").checked);
lanes.addEventListener("pointerup", (e) => endPress(e, false));
lanes.addEventListener("pointercancel", (e) => endPress(e, true));
lanes.addEventListener("pointerleave", () => { if (ui.evHover) { ui.evHover = null; dirty(); } });
CM.register("body", (el, ev) => {                                              // the root: the panels, one checkbox each (not over a text field, which keeps the browser's own menu)
  const t = ev && ev.target;
  return t && t.closest && t.closest("input:not([type=range]):not([type=checkbox]):not([type=button]), textarea, [contenteditable]") ? null : PN.menuItems();
});
CM.register("#lanes", (el, ev) => LN.menuAt(ev));
CM.register("#ruler", (el, ev) => LN.menuAtRuler(ev));                      // clip bars and loupe windows in the ruler
CM.register("#tracksbox", (el, ev) => LN.menuNew(!!(ev && ev.target && ev.target.closest && ev.target.closest("#tkaddtrack"))));   // the audio tracks panel also offers the new-track section (above the selected track from its + track button, last from a right-click)            // the lanes canvas: lanes_ui.js hit-tests ev.clientX / clientY and returns the menu of what is there
lanesBox.addEventListener("scroll", dirty);
// the marquee scrolls the rows when the pointer sits at the top or bottom edge of the lane area (up to 600 px/s)
function marqueeScroll(dt) {
  const m = ui.marquee;
  if (!m) return;
  const r = lanesBox.getBoundingClientRect(), zone = 28;
  const d = m.cy < r.top + RULER + zone ? -(r.top + RULER + zone - m.cy) / zone : m.cy > r.bottom - zone ? (m.cy - (r.bottom - zone)) / zone : 0;
  if (d) { lanesBox.scrollTop += clamp(d, -1, 1) * 600 * dt; applyMarquee(m); dirty(); }
}
tipFor(lanes, (e) => {
  const own = LN.tip(e);
  if (own) return own;
  const r = lanes.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  if (ui.press || x < LABEL) return "";
  const id = entryAt(x, y), ev = id && ui.byId.get(id), mk = id && C.isMarkRef(id) && markOf(id);
  if (mk) {
    const r = mk.row, when = mk.table === "cues" ? `bars ${r.bar0} to ${r.bar1}` : `bar ${show.bar(r.t).toFixed(2)}, ${mmss(r.t)}`;
    return `${markKind[mk.table]} #${r.id}${mk.table === "cues" ? "  " + r.who + " " + r.category : mk.table === "joints" ? "  " + r.who + "." + r.joint : "  " + r.target}\n${when}${markLocked(id) ? "\nlocked" : ""}`;
  }
  return ev ? `${ev.name}\n${ev.fx ? "lit, " + ev.count + " fixtures" : ev.lane}${ev.who.length ? ", " + ev.who.join(" + ") : ""}\nbars ${show.bar(ev.t0).toFixed(1)} to ${show.bar(ev.t1).toFixed(1)}  ${mmss(ev.t0)} to ${mmss(ev.t1)}` : "";
});

// ---------------------------------------------------------------- shows and the main loop
let shows = [], opening = 0;
async function openShow(id) {
  const ticket = ++opening, info = shows.find((s) => s.id === id);
  if (show) stop();
  setText($("barline"), `loading ${info.title}...`);
  const next = await Show.load(id, info.title);
  if (ticket !== opening) return;
  saveUiNow(); clearTimeout(hoverTimer);                // the show we leave keeps its folds, solos, hides and locks
  show = next;
  show.groups = {};
  show.fixtures.forEach((f, i) => (show.groups[f.group || f.kind] ||= []).push(i));
  show.isLamp = show.fixtures.map((f) => !f.id.includes("#"));
  ui.target = null; ui.drag = null; rightKey = "";
  const used = new Set(show.events.filter((e) => !e.who.length).map((e) => e.lane));
  ui.wideLanes = Object.keys(LANE_COLORS).filter((l) => used.has(l));
  ui.lanes = {};
  for (const p of show.performers) ui.lanes[p.id] = pack(show.events.filter((e) => e.who.includes(p.id)));
  for (const l of ui.wideLanes) ui.lanes["lane:" + l] = pack(show.events.filter((e) => !e.who.length && e.lane === l));
  const ids = C.entryIds(show.events);                  // ev:<lane|t0|t1|who> for every generated entry
  ui.idOf = new Map(show.events.map((e, i) => [e, ids[i]])); ui.byId = new Map(show.events.map((e, i) => [ids[i], e])); ui.evHover = null; ui.press = null; ui.marquee = null; fxRuns.clear();
  const held = localStorage.getItem(store(id));
  doc = held ? M.loads(held, id, show.clock()) : M.newDoc(id, show.clock());
  LS.reset();
  buildModel(false);                                    // the model: tree, then what this show remembers, then nothing selected
  const kept = C.parseUi(localStorage.getItem(uiKey(id)) || "", mdl.tree);
  mdl.expanded = kept.expanded; mdl.flags = kept.flags; mdl.extra = kept.extra;
  mdl.sel = C.emptySel(); mdl.v.sel++; mdl.v.flags++; mdl.hover = null; hoverCache = null;
  mdl.history = histories.get(id) || histories.set(id, new C.History(200)).get(id);   // each show keeps its own undo steps for the session
  lastSnap = snapMarks(); histButtons(); fxCache = { list: null, t: -1, ver: -1 };
  setMulti(false); pruneMarks(); chip();
  app.t = 0;
  frameStage(); panels(); treeUi.render(); lists(); useTrack(); fileList();
  for (const b of $("shows").children) b.classList.toggle("on", b.dataset.id === id);
  location.hash = id;
  dirty();
}

const perf = { on: false, scene: [], lanes: [], frame: [] };       // for scripts: window.choreo.perf.on = true, then read the arrays
function tick(now) {
  const dt = Math.min(.1, (now - last) / 1000);
  last = now;
  if (show) {
    if (app.playing) {
      // the sound is the clock while it plays; past its end, or without it, count frames
      if (hasSound() && audio.readyState > 0 && !audio.paused && !audio.ended) app.t = audio.currentTime;
      else app.t += dt * app.speed;
      if (app.t >= show.duration) { app.t = show.duration; stop(); }
      dirty();
    }
    if (ui.marquee) marqueeScroll(dt);
    TK.frame(); LN.frame();                              // the extra audio tracks follow the playhead; the extra tracks read the marks doc
    if (ui.flash && performance.now() > ui.flash.until) { ui.flash = null; dirty(); }
    if (hoverAt && !ui.drag && fingers.size === 0) {   // one hover pick per frame, from the cached screen positions
      const it = pick(hoverAt[0], hoverAt[1], 11, true);
      hoverAt = null;
      setHover(it ? hoverRefOf(it) : null, "scene");
    }
    if (need) {
      need = false;
      if (!ui.drag && !app.playing && ui.sel.length && ui.targetT !== app.t) { place(); panels(); }
      if (!scrubbing) scrubBar.value = Math.round(app.t / show.duration * 10000);
      try {
        const t0 = performance.now();
        drawScene(); const t1 = performance.now();
        if (lanesBox.clientHeight) { drawRuler(); drawLanes(); }
        TK.draw();
        const t2 = performance.now();
        rightPanel();
        if (perf.on) { perf.scene.push(t1 - t0); perf.lanes.push(t2 - t1); perf.frame.push(performance.now() - t0); }
      } catch (e) { status(e.message); console.error(e); }
    }
  }
  requestAnimationFrame(tick);
}
addEventListener("resize", dirty);
new ResizeObserver(dirty).observe(scene);
placeFileBar();
phone.addEventListener("change", () => { document.body.dataset.sheet = ""; placeFileBar(); if (show) frameStage(); dirty(); });
if (phone.matches || matchMedia("(pointer: coarse)").matches) setMode("pan");
if (phone.matches) $("callouts").checked = false;
// iPhone file pickers grey out unfamiliar endings such as .toon, so let them offer any file
if (matchMedia("(pointer: coarse)").matches) $("picker").removeAttribute("accept");

async function start() {
  if (!("DecompressionStream" in window)) { setText($("barline"), "This browser is too old: use Safari 16.4 or later, or a current Chrome or Firefox."); return; }
  shows = await (await fetch("data/shows.json")).json();
  $("shows").replaceChildren(...shows.map((s) => { const b = button(s.title, async () => { if (!show || show.id !== s.id) await openShow(s.id); if (!app.playing) play(); }); b.dataset.id = s.id; return b; }));
  await openDb();
  requestAnimationFrame(tick);
  const wanted = location.hash.slice(1);
  await openShow(shows.some((s) => s.id === wanted) ? wanted : shows[0].id);
}
// the Back button and an edited address: load the show the hash names (openShow sets the hash itself, which fires this once more and is ignored)
addEventListener("hashchange", () => {
  const wanted = location.hash.slice(1);
  if (shows.length && wanted && (!show || show.id !== wanted) && shows.some((x) => x.id === wanted)) openShow(wanted).catch((e) => status(e.message));
});
start().catch((e) => { setText($("barline"), "could not load: " + e.message); console.error(e); });
// for scripts: where a hover would land, and what a hover pick costs per pointer event
function pickAt(x, y) { const it = pick(x, y, 11, true); return it && hoverRefOf(it); }
function measurePick(n = 300) {
  const w = scene.clientWidth, h = scene.clientHeight, ts = [];
  pick(w / 2, h / 2, 11, true);                          // (the first one may rebuild the cache)
  for (let k = 0; k < n; k++) {
    const x = w * (.1 + .8 * ((k * .618) % 1)), y = h * (.1 + .8 * ((k * .381) % 1)), t0 = performance.now();
    pick(x, y, 11, true); ts.push(performance.now() - t0);
  }
  ts.sort((a, b) => a - b);
  return { n, p50: ts[n >> 1], p95: ts[Math.floor(n * .95)], max: ts[n - 1] };
}
initTips();
PN.init({ status });
PN.register({ id: "left", title: "Show & files", els: $("left"), hotkey: { code: "Digit1", alt: true }, keys: "Alt+1", dock: "left", sheet: "left" });
PN.register({ id: "right", title: "Notes & marks", els: $("right"), hotkey: { code: "Digit2", alt: true }, keys: "Alt+2", dock: "right", sheet: "right" });
LS.init({ scene, get cam() { return cam; }, view, app, mdl, C, M, get show() { return show; }, get doc() { return doc; }, dirty, stop, changed, setSel, resolved });
LN.init({ show: () => show, getDoc: () => doc, app, span, LABEL, RULER, fit, dirty, status, announce, history: () => mdl.history, histButtons, keep: () => keepMarks(),
  lanes, ruler, lanesBox, seek, stop, ui, rgba, laneColor: (l) => LANE_COLORS[l] || [1, 1, 1] });
PN.register({ id: "lanes", title: "Timeline", els: [lanesBox, $("lanetabs")], head: $("lanetabs"), hotkey: { code: "Digit3", alt: true }, keys: "Alt+3", dock: "bottom", sheet: "lanes" });
TK.init({ show: () => show, getDoc: () => doc, app, audio, span, LABEL, fit, clock: () => show.clock(), dirty, status, announce, phone,
  history: () => mdl.history, histButtons, keep: () => keepMarks(), files: () => files, soundOn: () => $("sound").checked,
  songFile: () => files.find((f) => f.key === audio.dataset.key && f.type === "audio") || null }).catch((e) => console.error(e));
window.choreo = { app, view, ui, get show() { return show; }, get doc() { return doc; }, select, project, dirty,
  model: mdl, core: C, tree: treeUi, setSel, setHover, hoverListeners, setFlags, undo, redo, frameRefs, toggleSheet, pick, pickAt,
  measurePick, saveUiNow, perf, tracks: TK, lanes: LN, cm: CM, panels: PN };
