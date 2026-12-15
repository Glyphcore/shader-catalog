// Browser version of viewer/inspector.py: stick rigs and fixtures in an orbit camera, per-performer lanes, marks.
// Reads the data web/pack.py writes. Music and marks files come from the person using it and stay in their browser.
import * as M from "./marks.js";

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
function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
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
const ui = { visible: [], groupOn: {}, chosen: new Set(), sel: [], target: null, anchor: null, targetT: 0, drag: null,
  dragMode: "select", placing: false, pathKind: 0, handles: [], lanes: {}, wideLanes: [], scrubStart: null };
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
  const found = ui.sel.map(itemPos).filter(Boolean);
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
function tag(g, x, y, text, color, centred) {
  const w = g.measureText(text).width;
  if (centred) x -= w / 2;
  g.fillStyle = "rgba(0,0,0,.65)"; g.fillRect(x - 3, y - 1, w + 6, 17);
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
const same = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const keyedJoint = (who, joint, t) => doc.joints.find((k) => k.who === who && k.joint === joint && Math.abs(k.t - t) < .5 / show.fps + 1e-3);
function fixtureAim(fix, i) {
  const len = Math.min(fix(i, 6), 8);
  const p = [0, 1, 2].map((a) => fix(i, a) + fix(i, a + 3) * len);
  return Number.isNaN(p[0] + p[1] + p[2]) ? null : p;
}
function itemPos(item) {
  if (item[0] === "joint") {
    const k = keyedJoint(show.performers[item[1]].id, show.joints[item[2]], app.t);
    return k ? [k.x, k.y, k.z] : show.joint(item[1], item[2], app.t);
  }
  if (item[0] === "point") { const q = doc.points[item[1]]; return q ? [q.x, q.y, q.z] : null; }
  const fix = show.fixturesAt(app.t);
  return fix ? fixtureAim(fix, item[1]) : null;
}
function place() {
  ui.targetT = app.t;
  const found = ui.sel.map(itemPos).filter(Boolean);
  ui.target = found.length ? mul(found.reduce(add, [0, 0, 0]), 1 / found.length) : null;
  ui.anchor = ui.target && [...ui.target];
}
function select(items) { ui.sel = items; place(); panels(); dirty(); }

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
  if (!ui.sel.length || !ui.target) return;
  const delta = sub(ui.target, ui.anchor || ui.target);
  for (const item of ui.sel) {
    const p = ui.sel.length === 1 ? ui.target : itemPos(item) && add(itemPos(item), delta);
    if (!p) continue;
    if (item[0] === "joint") keyJoint(item[1], item[2], p);
    else if (item[0] === "point") { const q = doc.points[item[1]]; [q.x, q.y, q.z] = p.map(round3); }
  }
  if (ui.sel.some((i) => i[0] !== "fixture")) { ui.anchor = [...ui.target]; changed(); }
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
function changed() {
  try { localStorage.setItem(store(show.id), M.dumps(withState(doc))); } catch (e) { status("could not keep marks: " + e.message); }
  lists(); dirty();
}
function download(name, text) {
  const a = el("a", { href: URL.createObjectURL(new Blob([text], { type: "text/plain" })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------------------------------------------------------------- picking
function fixturePoints() {                            // screen data of every fixture that is drawn this frame
  const fix = show.fixturesAt(app.t), out = [];
  if (!fix) return out;
  for (const [g, ids] of Object.entries(show.groups)) {
    if (!ui.groupOn[g]) continue;
    for (const i of ids) {
      const x = fix(i, 0), y = fix(i, 1), z = fix(i, 2);
      if (Number.isNaN(x + y + z)) continue;
      const rgb = [fix(i, 7), fix(i, 8), fix(i, 9)], peak = Math.max(...rgb) || 0;
      const lamp = show.isLamp[i], lit = peak > .004;
      if (!lit && !lamp) continue;
      const a = [x, y, z], len = fix(i, 6);
      out.push({ i, a, b: [x + fix(i, 3) * len, y + fix(i, 4) * len, z + fix(i, 5) * len], rgb, peak, lit, lamp });
    }
  }
  return out;
}
function pick(mx, my, reach = 12) {
  let best = null, dist = reach;
  const near = (p, item) => { if (p) { const d = Math.hypot(p[0] - mx, p[1] - my); if (d < dist) { best = item; dist = d; } } };
  show.performers.forEach((_, i) => {
    if (ui.visible[i]) show.joints.forEach((_, j) => { const v = show.joint(i, j, app.t); if (v) near(project(v), ["joint", i, j]); });
  });
  doc.points.forEach((q, n) => near(project([q.x, q.y, q.z]), ["point", n]));
  for (const f of fixturePoints()) near(project(f.a), ["fixture", f.i]);
  return best;
}
function boxItems(x0, y0, x1, y1, lampsOnly) {
  const inside = (p) => p && p[0] >= Math.min(x0, x1) && p[0] <= Math.max(x0, x1) && p[1] >= Math.min(y0, y1) && p[1] <= Math.max(y0, y1);
  const items = [];
  if (!lampsOnly) {
    show.performers.forEach((_, i) => {
      if (ui.visible[i]) show.joints.forEach((_, j) => { const v = show.joint(i, j, app.t); if (v && inside(project(v))) items.push(["joint", i, j]); });
    });
    doc.points.forEach((q, n) => { if (inside(project([q.x, q.y, q.z]))) items.push(["point", n]); });
  }
  if (items.length) return items;
  // a lamp is picked by its body, a drawn segment by its middle
  for (const f of fixturePoints()) if (inside(project(f.lamp ? f.a : mul(add(f.a, f.b), .5)))) items.push(["fixture", f.i]);
  return items;
}
function releaseBox(x0, y0, x1, y1, addTo, lampsOnly, reach) {
  if (Math.hypot(x1 - x0, y1 - y0) < 5) {             // a click
    const got = pick(x1, y1, reach);
    if (!addTo) select(got ? [got] : []);
    else if (got) select(ui.sel.some((s) => same(s, got)) ? ui.sel.filter((s) => !same(s, got)) : [...ui.sel, got]);
    return;
  }
  let items = boxItems(x0, y0, x1, y1, lampsOnly);
  if (addTo) items = ui.sel.concat(items.filter((i) => !ui.sel.some((s) => same(s, i))));
  select(items);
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
  const picked = new Set(ui.sel.filter((s) => s[0] === "fixture").map((s) => s[1]));
  for (const f of fixturePoints()) {
    const sel = picked.has(f.i);
    if (f.lit) {
      const c = sel ? "rgb(255,230,50)" : rgba(f.rgb.map((x) => clamp(x / f.peak, 0, 1)), Math.min(.85, .15 + Math.sqrt(f.peak) * .5));
      line(g, f.a, f.b, c, sel ? 3 : 1.3);
    }
    if (f.lamp) { const p = project(f.a); if (p) disc(g, p, sel ? 5 : 2, sel ? "rgb(255,230,50)" : "rgba(255,255,255,.3)"); }
  }
  const labels = [];
  show.performers.forEach((perf, i) => {
    if (!ui.visible[i]) return;
    const pose = show.joints.map((_, j) => show.joint(i, j, app.t));
    const c = rgba(perf.color, !ui.chosen.size || ui.chosen.has(i) ? 1 : .35);
    g.strokeStyle = c; g.lineWidth = 3; g.beginPath();
    for (const [a, b] of show.bones) if (pose[a] && pose[b]) segment(g, pose[a], pose[b]);
    g.stroke();
    pose.forEach((v, j) => {
      const p = v && project(v);
      if (!p) return;
      const rad = show.joints[j] === "head" ? 7 : 3;
      disc(g, p, rad, c);
      if (ui.sel.some((s) => s[0] === "joint" && s[1] === i && s[2] === j)) ring(g, p, rad + 4, "#fff");
    });
    const top = pose.filter(Boolean).sort((a, b) => b[1] - a[1])[0];
    const p = $("callouts").checked && top && project(add(top, [0, .35, 0]));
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
    if (ui.sel.length) tag(g, 10, 28, `${ui.sel.length} selected`, "#ffd832");
  }
  for (const s of ui.sel) if (s[0] === "point") { const q = doc.points[s[1]], p = q && project([q.x, q.y, q.z]); if (p) ring(g, p, 11, "#fff"); }
  drawGizmo(g);
  const d = ui.drag;
  if (d && d.kind === "box") {
    const x = Math.min(d.x0, d.x), y = Math.min(d.y0, d.y), bw = Math.abs(d.x - d.x0), bh = Math.abs(d.y - d.y0);
    g.fillStyle = "rgba(100,180,255,.12)"; g.fillRect(x, y, bw, bh);
    g.strokeStyle = "rgba(128,204,255,.9)"; g.lineWidth = 1; g.strokeRect(x, y, bw, bh);
  }
}
function drawMarks(g) {
  const t = app.t;
  for (const k of doc.joints) {
    if (Math.abs(k.t - t) > .6) continue;
    const want = [k.x, k.y, k.z], p = project(want);
    if (!p) continue;
    const a = 1 - Math.abs(k.t - t) / .6 * .7, c = `rgba(255,216,50,${a})`;
    ring(g, p, 7, c);
    const i = show.performers.findIndex((q) => q.id === k.who), j = show.joints.indexOf(k.joint);
    const now = i >= 0 && j >= 0 && show.joint(i, j, t);
    if (now) line(g, now, want, `rgba(255,216,50,${a * .6})`, 1.5);
    tag(g, p[0] + 10, p[1], `#${k.id} ${k.who}.${k.joint}`, c);
  }
  for (const q of doc.points) {
    const p = project([q.x, q.y, q.z]);
    if (!p) continue;
    g.strokeStyle = "rgb(76,242,255)"; g.lineWidth = 2; g.beginPath();
    g.moveTo(p[0], p[1] - 7); g.lineTo(p[0] + 7, p[1]); g.lineTo(p[0], p[1] + 7); g.lineTo(p[0] - 7, p[1]); g.closePath(); g.stroke();
    tag(g, p[0] + 10, p[1], q.name, "rgb(76,242,255)");
  }
  const tracks = new Map();
  for (const k of doc.paths) { const key = `${k.target} ${k.kind}`; if (!tracks.has(key)) tracks.set(key, []); tracks.get(key).push(k); }
  for (const [name, keys] of tracks) {
    keys.sort((a, b) => a.t - b.t);
    for (let n = 1; n < keys.length; n++)
      line(g, [keys[n - 1].x, keys[n - 1].y, keys[n - 1].z], [keys[n].x, keys[n].y, keys[n].z], "rgba(255,115,230,.8)", 2);
    for (const k of keys) {
      const p = project([k.x, k.y, k.z]);
      if (!p) continue;
      disc(g, p, 4, "rgb(255,115,230)");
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
scene.addEventListener("contextmenu", (e) => e.preventDefault());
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
        ui.placing = false; $("newpoint").classList.remove("on");
        select([["point", doc.points.length - 1]]); changed();
      }
      return;
    }
  }
  ui.drag = { kind, axis, about: kind === "orbit" ? orbitCentre() : null, x0: x, y0: y, x, y, id: e.pointerId, touch, far: 0 };
  dirty();
});
scene.addEventListener("pointermove", (e) => {
  const d = ui.drag;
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
  if (!show || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== "range" && e.target.type !== "checkbox") return;
  if (e.code === "Space") { e.preventDefault(); app.playing ? stop() : play(); }
  else if (e.code === "ArrowLeft" || e.code === "ArrowRight") { e.preventDefault(); stop(); seek(app.t + (e.code === "ArrowLeft" ? -1 : 1) / show.fps); }
  else if (e.code === "Escape") select([]);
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
  if (show && show.id === scene) { doc = M.loads(text, scene, show.clock()); select([]); lists(); } else await openShow(scene);
  status(`loaded ${f.name}`);
}
function fileList() {
  const rows = files.map((f) => {
    const drop = button("x", () => { files = files.filter((x) => x !== f); forget(f.key); if (f.url) URL.revokeObjectURL(f.url); useTrack(); fileList(); });
    const main = f.type === "audio"
      ? el("label", { className: "grow", title: f.name }, el("input", { type: "radio", name: "track", checked: audio.dataset.key === f.key, onclick: () => playTrack(f.key) }),
        f.duration > 0 ? `${f.name} (${Math.floor(f.duration / 60)}:${String(Math.floor(f.duration % 60)).padStart(2, "0")})` : f.name)
      : el("span", { className: "grow item", title: "load these marks", textContent: `marks: ${f.name}`, onclick: () => loadMarks(f) });
    return el("div", { className: "row" }, main, drop);
  });
  $("files").replaceChildren(...rows);
}
$("choose").onclick = () => $("picker").click();
$("picker").onchange = (e) => { addFiles([...e.target.files]); e.target.value = ""; };
addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("dragging"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
addEventListener("drop", (e) => { e.preventDefault(); document.body.classList.remove("dragging"); addFiles([...e.dataTransfer.files]); });

// ---------------------------------------------------------------- side panels
function sidebar() {
  $("performers").replaceChildren(...show.performers.map((p, i) => {
    const tick = el("input", { type: "checkbox", checked: ui.visible[i], onchange: (e) => { ui.visible[i] = e.target.checked; dirty(); } });
    const swatch = el("span", { className: "swatch" }); swatch.style.background = rgba(p.color);
    const name = button(p.name, () => { ui.chosen.has(i) ? ui.chosen.delete(i) : ui.chosen.add(i); name.classList.toggle("on", ui.chosen.has(i)); panels(); dirty(); });
    return el("div", { className: "row" }, tick, swatch, name);
  }));
  $("groups").replaceChildren(...Object.entries(show.groups).map(([g, ids]) =>
    el("label", {}, el("input", { type: "checkbox", checked: ui.groupOn[g], onchange: (e) => { ui.groupOn[g] = e.target.checked; dirty(); } }), `${g} (${ids.length})`)));
}
$("fxall").onclick = () => { for (const g in ui.groupOn) ui.groupOn[g] = true; sidebar(); dirty(); };
$("fxnone").onclick = () => { for (const g in ui.groupOn) ui.groupOn[g] = false; sidebar(); dirty(); };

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
function selectionPanel() {
  const box = $("selection"), sel = ui.sel, kids = [];
  if (!sel.length) kids.push(el("div", { className: "dim", textContent: "nothing selected" }));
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
        changed();
      })));
    } else if (s[0] === "point") {
      const q = doc.points[s[1]];
      target = q.name;
      for (const field of ["name", "surface"])
        kids.push(el("div", { className: "row" }, field, el("input", { type: "text", className: "grow", value: q[field], onchange: (e) => { q[field] = e.target.value; changed(); } })));
    } else {
      const f = show.fixtures[s[1]];
      target = f.id;
      kids.push(el("div", { textContent: `${f.id} (${f.group}, ${f.kind})` }));
    }
    if (ui.target) {
      kids.push(xyzInputs("xyz m"));
      if (s[0] === "joint") kids.push(button("key target at playhead", () => { keyJoint(s[1], s[2], ui.target); changed(); }));
      kids.push(el("div", { className: "row" }, pathSelect(), button("key path for " + target, () => { pathRow(target, ui.target); changed(); })));
    }
  } else {
    const joints = sel.filter((s) => s[0] === "joint"), fixtures = sel.filter((s) => s[0] === "fixture").map((s) => s[1]);
    const points = sel.length - joints.length - fixtures.length;
    kids.push(el("div", { textContent: `${sel.length} selected` }));
    for (const i of [...new Set(joints.map((s) => s[1]))]) {
      const d = el("div", { textContent: `${show.performers[i].name}: ${joints.filter((s) => s[1] === i).length} joints` });
      d.style.color = rgba(show.performers[i].color);
      kids.push(d);
    }
    if (points) kids.push(el("div", { textContent: `${points} points` }));
    if (fixtures.length) for (const [g, ids] of Object.entries(show.groups)) {
      const n = ids.filter((i) => fixtures.includes(i)).length;
      if (n) kids.push(el("div", { textContent: `${g}: ${n} of ${ids.length}` }));
    }
    if (ui.target) kids.push(xyzInputs("centre m"));
    if (joints.length) kids.push(button("key these poses at playhead", () => {
      for (const s of joints) { const p = itemPos(s); if (p) keyJoint(s[1], s[2], p); }
      status(`keyed ${joints.length} joints at bar ${show.bar(app.t).toFixed(2)}`); changed();
    }));
    if (fixtures.length && ui.target) kids.push(fixtures.length > 200
      ? el("div", { className: "dim", textContent: "over 200 fixtures: use a cue instead of paths" })
      : el("div", { className: "row" }, pathSelect(), button(`key paths for ${fixtures.length} fixtures`, () => {
        const delta = sub(ui.target, ui.anchor);
        for (const i of fixtures) { const p = itemPos(["fixture", i]); if (p) pathRow(show.fixtures[i].id, add(p, delta)); }
        changed();
      })));
  }
  box.replaceChildren(...kids);
}
function cueButton() {
  const w = who();
  setText($("addcue"), "add cue for " + (w.length < 30 ? w : `${w.split("+").length} targets`));
}
function panels() { selectionPanel(); cueButton(); }
function lists() {
  const names = { joints: "joint keys", points: "points", paths: "path keys", cues: "cues" }, kids = [];
  for (const [table, label] of Object.entries(names)) {
    const rows = doc[table];
    if (!rows.length) continue;
    kids.push(el("h3", { textContent: `${label} (${rows.length})` }));
    rows.forEach((r, n) => {
      const text = table === "joints" ? `#${r.id} ${r.who}.${r.joint} bar ${show.bar(r.t).toFixed(2)}`
        : table === "points" ? `${r.name} (${r.x.toFixed(1)} ${r.y.toFixed(1)} ${r.z.toFixed(1)}) ${r.surface}`
          : table === "paths" ? `${r.target} ${r.kind} bar ${show.bar(r.t).toFixed(2)}`
            : `#${r.id} ${r.who} bars ${r.bar0}-${r.bar1} ${r.category} ${r.note}`;
      kids.push(el("div", { className: "row" },
        button("x", () => { rows.splice(n, 1); select([]); changed(); }),
        el("span", { className: "grow item", textContent: text, onclick: () => {
          if (table === "points") select([["point", n]]);
          else { stop(); seek("t" in r ? r.t : show.timeOfBar(r.bar0)); }
        } })));
    });
  }
  $("lists").replaceChildren(...kids);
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
  doc.cues.push({ id: M.nextId(doc.cues), bar0: +$("bar0").value, bar1: +$("bar1").value, who: who(), category: $("category").value,
    quality: $("quality").value, note: $("note").value });
  changed(); status("cue added");
};
$("newpoint").onclick = () => { ui.placing = !ui.placing; $("newpoint").classList.toggle("on", ui.placing); };
$("save").onclick = () => download(`${show.id}.toon`, M.dumps(withState(doc)));
$("export").onclick = () => {
  const n = Math.round(+$("upto").value), cut = M.upTo(doc, show.timeOfBar(n + 1) - 1e-3);
  download(`${show.id}.upto_bar${n}.toon`, M.dumps(withState(cut)));
};
$("clear").onclick = () => {
  if (!confirm(`Remove every mark for ${show.title} from this browser? Save the file first to keep them.`)) return;
  localStorage.removeItem(store(show.id)); doc = M.newDoc(show.id, show.clock()); select([]); lists();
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
const lanes = $("lanes"), lanesBox = $("lanesbox"), ROW = 19, FXR = 15, LABEL = 110;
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
  const seconds = app.spanBars * 240 / show.bpm;
  const start = ui.scrubStart ?? Math.max(0, Math.min(app.t - seconds * .35, show.duration - seconds));
  return [start, seconds];
}
function drawLanes() {
  const rows = [["sections", null], ...ui.wideLanes.map((l) => [l, "lane:" + l])];
  if (show.act && $("fxlanes").checked) show.activity.forEach((a, g) => { if (a.on && ui.groupOn[a.name]) rows.push([`${a.name} x${a.n}`, "fx:" + g]); });
  show.performers.forEach((p, i) => { if (ui.visible[i] && (!ui.chosen.size || ui.chosen.has(i))) rows.push([p.name, p.id]); });
  const heights = rows.map(([, who]) => !who ? ROW : who.startsWith("fx:") ? FXR : ROW * ui.lanes[who][1]);
  const height = Math.max(heights.reduce((a, b) => a + b, 0) + ROW, lanesBox.clientHeight);
  lanes.style.height = height + "px";
  const [g, width] = fit(lanes, height);
  g.clearRect(0, 0, width, height);
  g.font = "12px system-ui, sans-serif";
  const [start, seconds] = span(), px = (t) => LABEL + (t - start) / seconds * (width - LABEL);
  g.save(); g.beginPath(); g.rect(LABEL, 0, width - LABEL, height); g.clip();
  for (let b = Math.floor(show.bar(start)); b <= Math.ceil(show.bar(start + seconds)); b++) {
    const x = px(show.timeOfBar(b)), major = (b - 1) % 4 === 0;
    g.fillStyle = `rgba(255,255,255,${major ? .3 : .1})`; g.fillRect(x, 0, 1, height);
    if (seconds < 80 || major) { g.fillStyle = "rgba(255,255,255,.4)"; g.fillText(String(b), x + 3, height - 6); }
  }
  const box = (y, t0, t1, c, text) => {
    if (t1 < start || t0 > start + seconds) return;
    const a = px(t0), b = Math.max(px(t1) - 1, a + 2), left = Math.max(a, LABEL);
    g.fillStyle = rgba(c, .35); g.fillRect(a, y + 1, b - a, ROW - 2);
    g.save(); g.beginPath(); g.rect(left, y, Math.max(0, b - left), ROW); g.clip();
    g.fillStyle = "rgba(255,255,255,.95)"; g.fillText(text, left + 3, y + 14); g.restore();
  };
  let y = 0;
  rows.forEach(([, who], n) => {
    if (who && who.startsWith("fx:")) {
      const gi = +who.slice(3), k0 = (t) => clamp(Math.round(t * show.fps), 0, show.frames - 1), wpx = width - LABEL, hmax = FXR - 3;
      g.fillStyle = "rgba(255,255,255,.06)"; g.fillRect(LABEL, y, wpx, FXR - 1);
      for (let xp = 0; xp < wpx; xp += 2) {
        const k = k0(start + (xp + 1) / wpx * seconds), frac = show.act1(gi, 0, k);
        if (frac > .002) {
          const r = show.act1(gi, 2, k), gr = show.act1(gi, 3, k), bl = show.act1(gi, 4, k), m = Math.max(r, gr, bl, 1e-3);
          g.fillStyle = `rgba(${Math.round(255 * r / m)},${Math.round(255 * gr / m)},${Math.round(255 * bl / m)},${.3 + .6 * Math.min(1, frac * 2)})`;
          const h = Math.max(2, Math.min(1, show.act1(gi, 1, k)) * hmax);
          g.fillRect(LABEL + xp, y + FXR - 2 - h, 2, h);
        }
        const mv = show.act1(gi, 5, k);
        if (mv > .2) { g.fillStyle = `rgba(255,255,255,${Math.min(.8, mv / 6)})`; g.fillRect(LABEL + xp, y, 2, 2); }
        if (show.act1(gi, 6, k) > .5) { g.fillStyle = "rgba(255,255,255,.85)"; g.fillRect(LABEL + xp, y + 2, 1, FXR - 4); }
      }
    } else if (who === null) for (const x of show.sections) box(y, show.timeOfBar(x.bar0), show.timeOfBar(x.bar1), [.6, .6, .7], x.name);
    else {
      if (!who.startsWith("fx:")) for (const [e, s] of ui.lanes[who][0]) box(y + s * ROW, e.t0, e.t1, LANE_COLORS[e.lane] || [1, 1, 1], e.name);
      if (!who.startsWith("lane:") && !who.startsWith("fx:")) {
        g.fillStyle = "rgba(255,255,255,.8)";
        for (const x of show.transitions) if (x.who === who && x.t1 >= start && x.t0 <= start + seconds)
          g.fillRect(px(x.t0), y + heights[n] - 4, Math.max(px(x.t1) - px(x.t0), 2), 3);
      }
      g.fillStyle = "rgba(255,255,255,.12)"; g.fillRect(LABEL, y, width - LABEL, 1);
    }
    y += heights[n];
  });
  g.fillStyle = "rgb(255,216,50)"; g.fillRect(px(app.t) - 1, 0, 2, height);
  g.restore();
  y = 0;
  rows.forEach(([label, who], n) => { g.fillStyle = "rgba(255,255,255,.8)"; g.fillText(label, 8, y + (who && who.startsWith("fx:") ? 12 : 14)); y += heights[n]; });
}
function scrub(e) {
  const r = lanes.getBoundingClientRect(), [start, seconds] = span();
  seek(start + (e.clientX - r.left - LABEL) / (r.width - LABEL) * seconds);
}
lanes.addEventListener("pointerdown", (e) => {
  if (!show || e.clientX - lanes.getBoundingClientRect().left < LABEL) return;
  stop(); lanes.setPointerCapture(e.pointerId);
  ui.scrubStart = span()[0];                           // the window follows the playhead, so hold it while scrubbing
  scrub(e);
});
lanes.addEventListener("pointermove", (e) => { if (ui.scrubStart !== null) scrub(e); });
for (const type of ["pointerup", "pointercancel"]) lanes.addEventListener(type, () => { ui.scrubStart = null; dirty(); });
lanesBox.addEventListener("scroll", dirty);

// ---------------------------------------------------------------- shows and the main loop
let shows = [], opening = 0;
async function openShow(id) {
  const ticket = ++opening, info = shows.find((s) => s.id === id);
  if (show) stop();
  setText($("barline"), `loading ${info.title}...`);
  const next = await Show.load(id, info.title);
  if (ticket !== opening) return;
  show = next;
  show.groups = {};
  show.fixtures.forEach((f, i) => (show.groups[f.group || f.kind] ||= []).push(i));
  show.isLamp = show.fixtures.map((f) => !f.id.includes("#"));
  ui.visible = show.performers.map(() => true);
  ui.groupOn = Object.fromEntries(Object.keys(show.groups).map((g) => [g, true]));
  ui.chosen = new Set(); ui.sel = []; ui.target = null; ui.drag = null; rightKey = "";
  const used = new Set(show.events.filter((e) => !e.who.length).map((e) => e.lane));
  ui.wideLanes = Object.keys(LANE_COLORS).filter((l) => used.has(l));
  ui.lanes = {};
  for (const p of show.performers) ui.lanes[p.id] = pack(show.events.filter((e) => e.who.includes(p.id)));
  for (const l of ui.wideLanes) ui.lanes["lane:" + l] = pack(show.events.filter((e) => !e.who.length && e.lane === l));
  const held = localStorage.getItem(store(id));
  doc = held ? M.loads(held, id, show.clock()) : M.newDoc(id, show.clock());
  app.t = 0;
  frameStage(); sidebar(); panels(); lists(); useTrack(); fileList();
  for (const b of $("shows").children) b.classList.toggle("on", b.dataset.id === id);
  location.hash = id;
  dirty();
}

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
    if (need) {
      need = false;
      if (!ui.drag && !app.playing && ui.sel.length && ui.targetT !== app.t) { place(); panels(); }
      if (!scrubbing) scrubBar.value = Math.round(app.t / show.duration * 10000);
      try { drawScene(); if (lanesBox.clientHeight) drawLanes(); rightPanel(); } catch (e) { status(e.message); console.error(e); }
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
start().catch((e) => { setText($("barline"), "could not load: " + e.message); console.error(e); });
window.choreo = { app, view, ui, get show() { return show; }, get doc() { return doc; }, select, project, dirty };
