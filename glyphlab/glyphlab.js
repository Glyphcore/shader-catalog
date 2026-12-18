// glyphlab.js: the glyph lab. A constructed face (typeplug/faces/<id>.json) edited in the browser: boxes, corners and edges bound to named params.
// Pure maths is in glyphlab_core.js (twin of typeplug/construct.py); canvas work in glyphlab_view.js; popovers in glyphlab_pop.js.
import * as G from "./glyphlab_core.js";
import { createView, paintGlyph, paintCompare, fitMap, glyphRegion } from "./glyphlab_view.js";
import { createPop } from "./glyphlab_pop.js";

const $ = (id) => document.getElementById(id);
const h = (tag, attrs, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") e.className = v; else if (k === "text") e.textContent = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "style") e.setAttribute("style", v); else if (v === true) e.setAttribute(k, ""); else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
};
const PIN = ["g", "ap", "ro", "rt", "ra", "ri", "s", "b"];
const METRICS = ["C", "X", "w", "sb", "mid"];
const FIELD_NAMES = { box: ["x0", "y0", "x1", "y1"], c: ["cx", "cy"], h: ["hx", "hy"], r: ["tl", "tr", "br", "bl"] };
const dpr = () => Math.min(2, window.devicePixelRatio || 1);

// ------------------------------------------------------------------ state
const S = {
  face: null, fileJson: "", fileFace: null, faceId: "block",
  glyph: "n", sel: { bi: -1, part: null }, hl: null, openParam: null,
  view: { ox: 0, oy: 0, ppm: 300, auto: true },
  show: { outlines: true, labels: true, lines: true },
  compare: { on: false, with: "thin counter" },
  text: "nOn HOLE 90", size: 56,
  perf: { q: 1, ms: 0 },
  undo: [], redo: [], gesture: null, ver: 0, restored: false,
};
const cache = { ver: -1, env: null, shapes: null, info: null, usage: null, ushapes: new Map() };
let liveFields = [], paramRows = [], textHits = [], saveTimer = 0, sharpenTimer = 0;
const lastHeavy = { grid: 0, text: 0 };
const dirty = new Set();
let view, pop;

// ------------------------------------------------------------------ caches
function fresh() {
  if (cache.ver === S.ver) return;
  cache.ver = S.ver; cache.usage = null; cache.shapes = undefined; cache.info = undefined;
  cache.env = S.face ? Object.fromEntries(Object.entries(S.face.params).map(([k, v]) => [k, +v.v])) : {};
}
const env = () => { fresh(); return cache.env; };
function info() {
  fresh();
  if (cache.info === undefined) {
    const g = S.face && S.face.glyphs[S.glyph];
    if (!g) cache.info = { err: "no glyph", adv: 0.5 };
    else try { const sh = G.glyphShapes(S.face, S.glyph, cache.env); cache.info = { adv: sh.adv, isRef: "ref" in g, sh }; } catch (e) { cache.info = { err: e.message, adv: 0.5, isRef: "ref" in g }; }
  }
  return cache.info;
}
const shapes = () => { const i = info(); return i.err || i.isRef ? null : i.sh; };
function sampler(ch, e) { try { return G.makeSampler(S.face, ch, e || env()); } catch (err) { return null; } }
function usage() { fresh(); if (!cache.usage) { cache.usage = G.usage(S.face); } return cache.usage; }
function hlRecords() { return S.hl && usage()[S.hl] ? usage()[S.hl].filter((r) => r.glyph === S.glyph) : []; }
function glyphsUsing(p) {
  const u = usage()[p] || [], set = new Set(u.map((r) => r.glyph));
  for (const [ch, g] of Object.entries(S.face.glyphs)) if ("ref" in g && set.has(g.ref)) set.add(ch);
  return set;
}
const presets = () => (S.face.presets && Object.keys(S.face.presets).length ? S.face.presets : G.defaultPresets(S.face));
const presetEnv = (name) => G.envFor(S.face, presets()[name] || {});
const hue = (name) => { let x = 0; for (const c of name) x = (x * 31 + c.charCodeAt(0)) >>> 0; return `hsl(${(x * 47) % 290} 68% 66%)`; };   // never in the pink range: that is the highlight
const gj = () => (S.face ? S.face.glyphs[S.glyph] : null);
const B = (bi) => { const g = gj(); return g && g.ops && g.ops[bi] ? g.ops[bi][1] : null; };
const clone = (o) => JSON.parse(JSON.stringify(o));

// ------------------------------------------------------------------ dirty flags and the frame loop
let frameQ = 0;
function invalidate(...flags) {
  for (const f of flags) dirty.add(f);
  if (!frameQ) frameQ = requestAnimationFrame(frame);
}
function frame() {
  frameQ = 0;
  const d = new Set(dirty); dirty.clear();
  const all = d.has("all"), T = {};
  const t = (k, f) => { const t0 = performance.now(); f(); T[k] = +(performance.now() - t0).toFixed(1); };
  if (all || d.has("params")) t("params", buildParams);
  if (all || d.has("where") || d.has("params")) t("where", buildWhere);
  if (all || d.has("insp")) t("insp", buildInspector);
  if (all || d.has("tb") || d.has("insp")) { updateToolbar(); stageMessage(); }
  if (all || d.has("gridbuild")) buildGrid();
  const now = performance.now(), busy = !!S.gesture;
  if ((all || d.has("grid") || d.has("gridbuild")) && !(busy && !all && now - lastHeavy.grid < 110)) { lastHeavy.grid = now; t("grid", drawGrid); } else if (d.has("grid")) { setTimeout(() => invalidate("grid"), 120); }
  if ((all || d.has("text")) && !(busy && !all && now - lastHeavy.text < 70)) { lastHeavy.text = now; t("text", drawText); } else if (d.has("text")) { setTimeout(() => invalidate("text"), 80); }
  if (all || d.has("rows")) t("rows", drawRows);
  if (d.has("vals")) t("vals", refreshVals);
  if (all || d.has("main")) t("main", () => view.draw());
  if (all || d.has("buttons")) updateButtons();
  S.perf.parts = T;
}
function refreshVals() { liveFields.forEach((f) => f.update()); paramRows.forEach((r) => r.sync()); }
function sharpenLater() {
  clearTimeout(sharpenTimer);
  sharpenTimer = setTimeout(() => { S.perf.q = 1; invalidate("main"); }, 160);
}

// ------------------------------------------------------------------ history
const snap = () => JSON.stringify(S.face);
function pushUndo(label, json) { S.undo.push({ label, json }); if (S.undo.length > 400) S.undo.shift(); S.redo.length = 0; }
function touch(...flags) {
  S.ver++;
  scheduleSave();
  invalidate("main", "grid", "text", "rows", "vals", "buttons", ...flags);
  if (S.hl) invalidate("where");
}
/** One undo step: fn mutates S.face. Returns true if something changed. */
function change(label, fn, ...flags) {
  endGesture();
  const before = snap();
  fn(S.face);
  if (snap() === before) return false;
  pushUndo(label, before);
  touch(...flags);
  return true;
}
function beginGesture(label) { if (!S.gesture) S.gesture = { label, json: snap() }; }
function endGesture() {
  const g = S.gesture;
  if (!g) return;
  S.gesture = null;
  if (snap() !== g.json) pushUndo(g.label, g.json);
  invalidate("buttons", "grid", "text", "rows");
}
function cancelGesture() {
  const g = S.gesture;
  if (!g) return;
  S.gesture = null;
  S.face = JSON.parse(g.json);
  S.ver++; scheduleSave(); invalidate("all");
}
function restore(json) {
  S.face = JSON.parse(json);
  if (!S.face.glyphs[S.glyph]) S.glyph = G.glyphOrder(S.face)[0];
  const n = (gj().ops || []).length;
  if (S.sel.bi >= n) S.sel = { bi: n - 1, part: null };
  if (S.hl && !(S.hl in S.face.params)) S.hl = null;
  S.ver++; scheduleSave(); invalidate("all");
}
function undo() { pop.close(true); endGesture(); const e = S.undo.pop(); if (!e) return; S.redo.push({ label: e.label, json: snap() }); restore(e.json); toast("Undid: " + e.label); }
function redo() { pop.close(true); endGesture(); const e = S.redo.pop(); if (!e) return; S.undo.push({ label: e.label, json: snap() }); restore(e.json); toast("Redid: " + e.label); }
function updateButtons() {
  const u = S.undo[S.undo.length - 1], r = S.redo[S.redo.length - 1];
  $("bUndo").disabled = !u; $("bRedo").disabled = !r;
  $("bUndo").title = u ? "Undo: " + u.label + " (Ctrl+Z)" : "Nothing to undo";
  $("bRedo").title = r ? "Redo: " + r.label + " (Ctrl+Shift+Z)" : "Nothing to redo";
  $("bRevert").hidden = !(S.face && S.fileJson && snap() !== S.fileJson);
}

// ------------------------------------------------------------------ persistence
const KEY = (id) => "glyphlab.face." + id;
function scheduleSave() {
  clearTimeout(saveTimer);
  $("saveState").textContent = "saving...";
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(KEY(S.faceId), JSON.stringify({ base: S.fileJson.length + ":" + hash(S.fileJson), t: Date.now(), face: S.face })); $("saveState").textContent = "saved in this browser " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
    catch (e) { $("saveState").textContent = "could not autosave (" + e.name + ")"; }
  }, 350);
}
const hash = (s) => { let x = 5381; for (let i = 0; i < s.length; i++) x = ((x * 33) ^ s.charCodeAt(i)) >>> 0; return x.toString(36); };
function saveUi() { try { localStorage.setItem("glyphlab.ui", JSON.stringify({ text: S.text, size: S.size, glyph: S.glyph, show: S.show, face: S.faceId })); } catch (e) { /* private mode */ } }
function loadUi() { try { return JSON.parse(localStorage.getItem("glyphlab.ui") || "{}"); } catch (e) { return {}; } }

function validateFace(f) {
  if (!f || typeof f !== "object" || !f.params || !f.glyphs) throw new Error("not a face file: needs params and glyphs");
  for (const [k, p] of Object.entries(f.params)) if (typeof p.v !== "number") throw new Error("param " + k + " has no numeric v");
  return f;
}
function setFace(face, { fromFile, label } = {}) {
  validateFace(face);
  if (fromFile) { S.fileJson = JSON.stringify(face); S.fileFace = clone(face); S.undo = []; S.redo = []; }
  S.face = face; S.faceId = face.id || S.faceId;
  if (!S.face.glyphs[S.glyph]) S.glyph = G.glyphOrder(face)[0];
  S.sel = { bi: firstBox(), part: null }; S.hl = null; S.openParam = null; S.view.auto = true; S.ver++;
  $("faceName").textContent = (face.id || "") + (face.label ? "  " + face.label : "");
  document.title = "Glyph lab: " + (face.id || "face");
  invalidate("all");
}
const firstBox = () => ((gj() && gj().ops && gj().ops.length) ? 0 : -1);

// ------------------------------------------------------------------ toast
function toast(msg, actionLabel, action, ms = 4200) {
  const t = h("div", { class: "toast" }, h("span", { text: msg }));
  if (actionLabel) t.append(h("button", { class: "pri", text: actionLabel, onclick: () => { t.remove(); action(); } }));
  $("toasts").append(t);
  while ($("toasts").children.length > 3) $("toasts").firstChild.remove();
  setTimeout(() => t.remove(), ms);
}

// ------------------------------------------------------------------ chips and expression fields
function chip(name) {
  const c = hue(name);
  return h("span", { class: "chip" + (S.hl === name ? " hl" : ""), style: `color:${c};border-color:${c}66`, title: `${name}: ${S.face.params[name].label || ""}\nClick to highlight where it is used`, text: name, onclick: (e) => { e.stopPropagation(); setHl(S.hl === name ? null : name); } });
}
const namesIn = (e) => [...new Set(G.exprNames(typeof e === "string" ? e : "").filter((n) => n in S.face.params))];

/** An expression field: live check, red on error with the last good value kept, chips for the params it uses. */
function exprField({ label, get, set, onBind, hlKey, curKey, title, clampNote, wide }) {
  const inp = h("input", { type: "text", class: "mono", spellcheck: "false", title: title || "an expression of the face params" });
  const sub = h("div", { class: "sub" });
  const bind = onBind ? h("button", { class: "bind ghost", text: "⛓", title: "Bind: a number, a param, an expression, a new param", onclick: (e) => onBind(e) }) : null;
  const root = h("div", { class: "fld" }, h("label", { text: label }), h("div", { class: "in" }, inp, sub, bind));
  let bad = "";
  const obj = {
    el: root,
    update() {
      const cur = get();
      if (document.activeElement !== inp) { inp.value = String(cur); bad = ""; }
      inp.classList.toggle("err", !!bad);
      const names = namesIn(String(cur));
      const c = G.check(String(cur), env());
      sub.classList.toggle("e", !!bad || !c.ok);
      sub.replaceChildren(...names.map(chip),
        bad ? h("span", { class: "msg", text: bad + " (kept " + String(cur) + ")" }) : h("span", { class: c.ok ? "" : "msg", text: c.ok ? "= " + G.fmt(c.value) + (clampNote ? clampNote() : "") : c.error }));
      root.classList.toggle("hlf", !!(S.hl && hlKey && hlKey()));
      root.classList.toggle("cur", !!(curKey && curKey()));
    },
  };
  inp.addEventListener("input", () => {
    const c = G.check(inp.value, env());
    if (!c.ok) { bad = c.error; obj.update(); return; }
    bad = "";
    beginGesture("edit " + label);
    set(c.text);
    touch();
  });
  inp.addEventListener("change", () => { endGesture(); if (bad) { bad = ""; inp.value = String(get()); } obj.update(); });
  inp.addEventListener("blur", () => { endGesture(); if (bad) { bad = ""; inp.value = String(get()); obj.update(); } });
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") inp.blur();
    else if (e.key === "Escape") { e.stopPropagation(); if (S.gesture) cancelGesture(); else { inp.value = String(get()); inp.blur(); } }
  });
  liveFields.push(obj);
  obj.update();
  return obj;
}

// ------------------------------------------------------------------ highlight (where used)
function setHl(p) {
  S.hl = p;
  paramRows.forEach((r) => r.row.classList.toggle("hl", r.name === p));      // no rebuild: a double-click on a name must keep its target
  invalidate("where", "main", "grid", "text", "insp");
}
const fieldName = (r) => r.key === "poly" && r.i >= 0 ? `v${r.i >> 1}.${r.i & 1 ? "y" : "x"}` : (r.key === "box" || r.key === "c" || r.key === "h" || r.key === "r") && r.i >= 0 ? `${r.key}.${FIELD_NAMES[r.key][r.i]}` : r.key;

function buildWhere() {
  const el = $("where");
  el.replaceChildren();
  if (!S.face) return;
  const p = S.hl;
  if (!p || !S.face.params[p]) { el.append(h("div", { class: "empty", style: "padding:8px 12px" }, "Click a param name or a chip to see and highlight everywhere it is used.")); return; }
  const recs = usage()[p] || [], P = S.face.params[p];
  const byGlyph = new Map();
  for (const r of recs) { if (!byGlyph.has(r.glyph)) byGlyph.set(r.glyph, []); byGlyph.get(r.glyph).push(r); }
  const via = [...glyphsUsing(p)].filter((ch) => !byGlyph.has(ch));
  el.append(h("div", { class: "wh" },
    h("div", { class: "row", style: "margin:0 0 4px" }, chip(p), h("span", { class: "dim", text: `${recs.length} field${recs.length === 1 ? "" : "s"} in ${byGlyph.size + via.length} glyph${byGlyph.size + via.length === 1 ? "" : "s"}` }), h("span", { style: "flex:1" }), h("button", { class: "ghost", text: "clear", title: "Esc", onclick: () => setHl(null) })),
    h("div", { class: "dim", style: "margin-bottom:4px;font-size:11.5px", text: P.label || "" }),
    recs.length === 0 && !via.length ? h("div", { class: "dim", text: "Not used yet. Bind a corner or an edge to it (click it in the glyph, or the chain button in the inspector)." }) : null,
    ...[...byGlyph.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([ch, rs]) => h("div", { class: "it", title: "Go to " + ch, onclick: () => goTo(ch, rs[0].bi) },
      h("span", { class: "g", text: ch }), h("span", { class: "dim", text: rs.map((r) => (r.id ? r.id + "." : "") + fieldName(r)).join("  ") }))),
    via.length ? h("div", { class: "dim", style: "margin-top:4px;font-size:11.5px", text: "via a ref: " + via.sort().join(" ") }) : null));
}
function goTo(ch, bi) { selectGlyph(ch, bi >= 0 ? bi : undefined); }

// ------------------------------------------------------------------ params panel
function groupOf(name) {
  const p = S.face.params[name];
  return p.group || (PIN.includes(name) ? "key" : METRICS.includes(name) ? "metrics" : "other");
}
const GROUP_TITLE = { key: "Key constraints", metrics: "Metrics", other: "Other" };
function buildParams() {
  const list = $("paramList");
  list.replaceChildren(); paramRows = [];
  if (!S.face) return;
  const names = Object.keys(S.face.params);
  const groups = {};
  for (const n of names) (groups[groupOf(n)] = groups[groupOf(n)] || []).push(n);
  const order = ["key", "metrics", "other", ...Object.keys(groups).filter((g) => !["key", "metrics", "other"].includes(g)).sort()].filter((g) => groups[g]);
  for (const gname of order) {
    list.append(h("div", { class: "pg", text: GROUP_TITLE[gname] || gname }));
    const ns = groups[gname].sort((a, b) => (PIN.includes(a) ? PIN.indexOf(a) : 99) - (PIN.includes(b) ? PIN.indexOf(b) : 99));
    for (const n of ns) list.append(...paramRow(n));
  }
  if (!names.length) list.append(h("div", { class: "empty" }, h("b", { text: "No params yet. " }), "Add one with + param, or bind an edge to a new param."));
  const open = list.querySelector(".pdet");
  if (open) open.scrollIntoView({ block: "nearest" });
}
function paramRow(n) {
  const P = S.face.params[n], c = hue(n);
  const nm = h("span", { class: "nm", style: `color:${c}`, title: `${n}: ${P.label || ""}\nClick: highlight where used. Double-click: edit.`, text: n, onclick: () => setHl(n), ondblclick: () => { S.openParam = S.openParam === n ? null : n; invalidate("params"); } });
  const step = Math.max(0.0005, (P.max - P.min) / 2000);
  const rng = h("input", { type: "range", min: P.min, max: P.max, step, value: P.v, "aria-label": n });
  const num = h("input", { type: "text", class: "num", value: G.fmt(P.v), inputmode: "decimal", title: "numeric entry; a number or a small expression" });
  const use = h("span", { class: "use", title: "fields that use it; click to highlight", onclick: () => setHl(n) });
  const more = h("button", { class: "ghost", style: "padding:0 4px", text: "⋯", title: "min, max, label, group, rename, delete", onclick: () => { S.openParam = S.openParam === n ? null : n; invalidate("params"); } });
  const row = h("div", { class: "pr" + (S.hl === n ? " hl" : "") + (P.v < P.min || P.v > P.max ? " odd" : "") }, nm, rng, num, use, more);
  const lab = h("div", { class: "lab", text: P.label || "" });
  const setV = (v) => { S.face.params[n].v = v; touch(); };
  rng.addEventListener("input", () => { beginGesture("param " + n); setV(+rng.value); num.value = G.fmt(+rng.value); });
  rng.addEventListener("change", endGesture);
  num.addEventListener("change", () => {
    const c2 = G.check(num.value, {});
    if (!c2.ok) { num.value = G.fmt(S.face.params[n].v); toast(n + ": " + c2.error); return; }
    change("param " + n, (f) => { f.params[n].v = c2.value; }, "params");
  });
  num.addEventListener("keydown", (e) => { if (e.key === "Enter") num.blur(); else if (e.key === "Escape") { num.value = G.fmt(S.face.params[n].v); num.blur(); } else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); const st = e.shiftKey ? 0.01 : 0.001; change("param " + n, (f) => { f.params[n].v = +(f.params[n].v + (e.key === "ArrowUp" ? st : -st)).toFixed(5); }); } });
  row.addEventListener("dblclick", (e) => { if (e.target === row) { S.openParam = S.openParam === n ? null : n; invalidate("params"); } });
  paramRows.push({
    name: n, row,
    sync() {
      const p = S.face.params[n]; if (!p) return;
      if (document.activeElement !== rng) rng.value = p.v;
      if (document.activeElement !== num) num.value = G.fmt(p.v);
      const u = (usage()[n] || []).length;
      use.textContent = u ? "×" + u : "";
      row.classList.toggle("odd", p.v < p.min || p.v > p.max);
      const f0 = S.fileFace && S.fileFace.params[n];
      row.title = f0 && f0.v !== p.v ? `file value ${G.fmt(f0.v)}` : "";
    },
  });
  paramRows[paramRows.length - 1].sync();
  const out = [row];
  if (S.openParam === n) out.push(paramDetail(n)); void lab;
  return out;
}
function paramDetail(n) {
  const P = S.face.params[n];
  const numIn = (key) => { const i = h("input", { type: "text", class: "mono", value: G.fmt(P[key]) }); i.addEventListener("change", () => { const c = G.check(i.value, {}); if (!c.ok) { i.value = G.fmt(P[key]); return; } change(`${n} ${key}`, (f) => { f.params[n][key] = c.value; }, "params"); }); return i; };
  const lab = h("input", { type: "text", value: P.label || "", class: "wide" }); lab.addEventListener("change", () => change(n + " label", (f) => { f.params[n].label = lab.value; }, "params"));
  const grp = h("input", { type: "text", value: groupOf(n), list: "groups", class: "wide", title: "key, metrics, other, or any name" }); grp.addEventListener("change", () => change(n + " group", (f) => { const g = grp.value.trim(); if (g) f.params[n].group = g; else delete f.params[n].group; }, "params"));
  const f0 = S.fileFace && S.fileFace.params[n];
  return h("div", { class: "pdet" },
    h("span", { class: "dim", text: "min" }), numIn("min"), h("span", { class: "dim", text: "max" }), numIn("max"),
    h("span", { class: "dim", text: "label" }), lab, h("span", { class: "dim", text: "group" }), grp,
    h("datalist", { id: "groups" }, ["key", "metrics", "other"].map((g) => h("option", { value: g }))),
    h("div", { class: "btns" },
      h("button", { text: "Rename…", title: "Rewrites every expression that uses it", onclick: (e) => renameDialog(n, e) }),
      h("button", { text: "Delete", title: "Refused while a field uses it", onclick: () => deleteParam(n) }),
      f0 && f0.v !== P.v ? h("button", { text: "Reset to file " + G.fmt(f0.v), onclick: () => change("reset " + n, (f) => { f.params[n].v = f0.v; }, "params") }) : null,
      h("button", { class: "ghost", text: "close", onclick: () => { S.openParam = null; invalidate("params"); } })));
}
function renameDialog(n, e) {
  const r = (e && e.target.getBoundingClientRect()) || { left: 600, top: 300 };
  pop.openPrompt({ x: r.left - 200, y: r.top, title: `Rename ${n}`, sub: "every expression that uses it is rewritten", okLabel: "Rename",
    fields: [{ key: "name", label: "new name", value: n }],
    validate: (v) => { const t = v.name.trim(); if (!t) return "name it"; if (t === n) return "same name"; if (!G.isIdent(t)) return "letters, digits and _ only"; if (G.isReserved(t)) return t + " is a function name"; if (t in S.face.params) return t + " exists already"; return ""; },
    onOk: (v) => {
      const t = v.name.trim(); let k = 0, grp = groupOf(n);
      change(`rename ${n} to ${t}`, (f) => { k = G.renameParam(f, n, t); if (!f.params[t].group && grp !== groupOf(t)) f.params[t].group = grp; }, "params");
      if (S.hl === n) S.hl = t; if (S.openParam === n) S.openParam = t;
      invalidate("all"); toast(`Renamed ${n} to ${t}: ${k} field${k === 1 ? "" : "s"} rewritten`);
    } });
}
function deleteParam(n) {
  const recs = usage()[n] || [];
  if (recs.length) {
    setHl(n);
    toast(`${n} is used by ${recs.length} field${recs.length === 1 ? "" : "s"} (${[...new Set(recs.map((r) => r.glyph))].slice(0, 8).join(" ")}${new Set(recs.map((r) => r.glyph)).size > 8 ? " ..." : ""}). Rebind them first; the list below shows where.`, null, null, 7000);
    return;
  }
  change("delete param " + n, (f) => { delete f.params[n]; for (const p of Object.values(f.presets || {})) delete p[n]; }, "params");
  if (S.hl === n) S.hl = null;
  S.openParam = null; invalidate("all"); toast("Deleted " + n);
}
function addParamDialog(e) {
  const r = e.target.getBoundingClientRect();
  pop.openPrompt({ x: r.left - 260, y: r.bottom, title: "New param", sub: "a number every glyph can use in an expression", okLabel: "Add",
    fields: [{ key: "name", label: "name", placeholder: "e.g. ga" }, { key: "v", label: "value", value: "0.1" }, { key: "min", label: "min", value: "0" }, { key: "max", label: "max", value: "0.5" }, { key: "label", label: "label", placeholder: "what it means" }],
    validate: (v) => { const t = v.name.trim(); if (!t) return "name it"; if (!G.isIdent(t)) return "letters, digits and _ only"; if (G.isReserved(t)) return t + " is a function name"; if (t in S.face.params) return t + " exists already"; for (const k of ["v", "min", "max"]) if (!G.check(v[k], {}).ok) return k + " is not a number"; return ""; },
    onOk: (v) => { const t = v.name.trim(); change("add param " + t, (f) => { f.params[t] = { v: G.check(v.v, {}).value, min: G.check(v.min, {}).value, max: G.check(v.max, {}).value, label: v.label || "", group: "custom" }; }, "params"); setHl(t); } });
}
function newParam(f, name, value) {
  const lo = value < 0 ? +(value * 2).toFixed(3) : 0, hi = Math.max(0.5, +(Math.abs(value) * 2).toFixed(2));
  f.params[name] = { v: +(+value).toFixed(4), min: lo, max: hi, label: "new param (bound in " + S.glyph + ")", group: "custom" };
}

// ------------------------------------------------------------------ inspector
function selBox() { return S.sel.bi >= 0 ? B(S.sel.bi) : null; }
function buildInspector() {
  const el = $("insp");
  liveFields = [];
  el.replaceChildren();
  if (!S.face) { el.append(h("div", { class: "empty" }, h("b", { text: "No face loaded. " }), "Use Load… or open the page with ?face=block.")); return; }
  const g = gj();
  if (!g) { el.append(h("div", { class: "empty" }, "No glyph selected.")); return; }
  el.append(glyphCard());
  if ("ref" in g) { el.append(refCard()); return; }
  el.append(opsCard());
  const b = selBox();
  el.append(b ? ("poly" in b ? polyCard(S.sel.bi, b) : boxCard(S.sel.bi, b)) : h("div", { class: "empty" }, h("b", { text: "No box selected. " }), "Click a box, an edge or a corner in the glyph, or pick one above. A corner opens its radius binding."));
  refreshVals();
  const target = S.sel.part && S.sel.part.t === "corner" ? el.querySelector(".cd") : S.sel.part && S.sel.part.t === "vertex" ? el.querySelector(".fld.cur") : S.sel.bi >= 0 ? el.querySelector(".card:last-child") : null;
  if (target) target.scrollIntoView({ block: "nearest" });
}
function glyphCard() {
  const g = gj(), i = info();
  const adv = exprField({ label: "adv", get: () => g.adv ?? "", set: (t) => { gj().adv = t; }, title: "advance width: an expression", hlKey: () => hlRecords().some((r) => r.key === "adv") });
  return h("div", { class: "card" },
    h("h3", {}, "Glyph ", h("b", { class: "mono", style: "color:var(--tx);font-size:13px;text-transform:none", text: JSON.stringify(S.glyph) }), h("span", { class: "sp" }),
      h("span", { class: "dim2", style: "text-transform:none;letter-spacing:0", text: i.err ? "error" : "ref" in g ? "ref of " + g.ref : (g.ops || []).length + " boxes" })),
    i.err ? h("div", { class: "fld" }, h("span"), h("span", { class: "msg", style: "color:var(--err)", text: i.err })) : null,
    adv.el,
    h("div", { class: "row" },
      h("button", { text: "Copy to…", title: "Copy this glyph to another character", onclick: (e) => copyGlyphDialog(e) }),
      "ref" in g ? null : h("button", { text: "Make ref…", title: "Replace the boxes by a ref to another glyph, turned or scaled", onclick: (e) => makeRefDialog(e) }),
      h("button", { text: "Delete", class: "ghost", title: "Delete this glyph (refused while another glyph refs it)", onclick: deleteGlyph })));
}
function refCard() {
  const g = gj();
  const rot = exprField({ label: "rot", get: () => g.rot ?? "0", set: (t) => { gj().rot = t; }, hlKey: () => hlRecords().some((r) => r.key === "rot") });
  const scale = exprField({ label: "scale", get: () => g.scale ?? "1", set: (t) => { gj().scale = t; }, hlKey: () => hlRecords().some((r) => r.key === "scale") });
  const srcSel = h("select", { onchange: (e) => change("ref source", (f) => { f.glyphs[S.glyph].ref = e.target.value; }, "insp") }, G.glyphOrder(S.face).filter((c) => c !== S.glyph).map((c) => h("option", { value: c, selected: c === g.ref, text: c })));
  return h("div", { class: "card" }, h("h3", {}, "Ref"),
    h("div", { class: "row" }, h("span", { class: "dim", text: "source" }), srcSel, h("button", { text: "Open " + g.ref, onclick: () => selectGlyph(g.ref) })),
    rot.el, scale.el,
    h("div", { class: "row" }, h("button", { text: "Turn +90", title: "rot + 90", onclick: () => change("turn ref", (f) => { const c = G.check(String(f.glyphs[S.glyph].rot ?? 0), env()); f.glyphs[S.glyph].rot = String(G.fmt((c.ok ? c.value : 0) + 90)); }) }),
      h("button", { text: "Unlink", title: "Copy the source boxes here (only for an unturned, unscaled ref)", onclick: unlinkRef })),
    h("div", { class: "dim", style: "margin-top:4px;font-size:11.5px", text: "The boxes of a ref are edited in its source glyph. A ref of a turned ref is not allowed." }));
}
function opsCard() {
  const g = gj(), ops = g.ops || [];
  const hlRecs = hlRecords();
  const list = h("div", { class: "ops" }, ops.map(([op, b], bi) => h("div", { class: "op" + (bi === S.sel.bi ? " sel" : ""), title: "select " + (b.id || op), onclick: () => select(bi, null) },
    h("span", { class: "t " + op, text: op }), h("span", { class: "nm", text: b.id || "(no id)" }),
    hlRecs.some((r) => r.bi === bi) ? h("span", { class: "u", text: "● " + S.hl }) : null,
    "poly" in b ? h("span", { class: "dim2 mono", text: "poly " + b.poly.length }) : null,
    b.rot && b.rot !== "0" && b.rot !== 0 ? h("span", { class: "dim2 mono", text: "rot" }) : null)));
  if (!ops.length) list.append(h("div", { class: "empty", style: "padding:8px" }, "No boxes. Add one with + box (A)."));
  const sel = S.sel.bi;
  return h("div", { class: "card" }, h("h3", {}, "Boxes", h("span", { class: "sp" }), h("span", { class: "dim2", style: "text-transform:none;letter-spacing:0", text: "drawn in order: add, then cut, then clip" })), list,
    h("div", { class: "row" },
      h("button", { text: "+ box", title: "Add a box (A)", onclick: () => addBox("add") }),
      h("button", { text: "+ cut", title: "Add a cut-out bound to g (S)", onclick: () => addBox("sub") }),
      h("button", { text: "+ poly", title: "Add a polygon (P)", onclick: () => addPoly("add") }),
      h("button", { text: "Duplicate", title: "Ctrl+D", disabled: sel < 0, onclick: dupBox }),
      h("button", { text: "▲", title: "Earlier in the order (Alt+Up)", disabled: sel <= 0, onclick: () => moveBox(-1) }),
      h("button", { text: "▼", title: "Later in the order (Alt+Down)", disabled: sel < 0 || sel >= ops.length - 1, onclick: () => moveBox(1) }),
      h("button", { text: "Delete", class: "ghost", title: "Delete (Del)", disabled: sel < 0, onclick: delBox })));
}

function boxCard(bi, b) {
  const g = gj(), op = g.ops[bi][0], isEdges = "box" in b;
  const idIn = h("input", { type: "text", class: "mono", value: b.id || "", placeholder: "id", style: "flex:1" });
  idIn.addEventListener("change", () => {
    const t = idIn.value.trim(); if (!t) { idIn.value = B(bi).id || ""; return; }
    const taken = gj().ops.map(([, x], i) => (i === bi ? null : x.id)).filter(Boolean);
    const nid = G.uniqueId(t, taken);
    change("rename box " + nid, (f) => { f.glyphs[S.glyph].ops[bi][1].id = nid; }, "insp");
  });
  idIn.addEventListener("keydown", (e) => { if (e.key === "Enter") idIn.blur(); e.stopPropagation(); });
  const seg = h("div", { class: "seg" }, ["add", "sub", "and"].map((o, k) => h("button", { class: op === o ? "on" : "", text: o, title: `${o} (${k + 1})`, onclick: () => setOp(o) })));
  const fields = [];
  const hlk = (key, i) => () => hlRecords().some((r) => r.bi === bi && r.key === key && (r.i === i || r.i === -1));
  const curEdge = (f) => () => { const p = S.sel.part, v = boxVals(b); return p && p.t === "edge" && v && G.edgeField(v, p.side) === f; };
  if (isEdges) {
    for (let f = 0; f < 4; f++) fields.push(exprField({ label: FIELD_NAMES.box[f], get: () => B(bi).box[f], set: (t) => { B(bi).box[f] = t; }, hlKey: hlk("box", f), curKey: curEdge(f), title: "edge " + FIELD_NAMES.box[f] + " (em)",
      onBind: (e) => openEdgeBind(bi, f, { x: e.clientX, y: e.clientY }) }));
  } else {
    [["c", 0], ["c", 1], ["h", 0], ["h", 1]].forEach(([key, i]) => fields.push(exprField({ label: FIELD_NAMES[key][i], get: () => B(bi)[key][i], set: (t) => { B(bi)[key][i] = t; }, hlKey: hlk(key, i), title: key === "c" ? "centre" : "half size" })));
  }
  const rotF = exprField({ label: "rot", get: () => B(bi).rot ?? "0", set: (t) => { B(bi).rot = t; }, hlKey: hlk("rot", -1), title: "degrees, about the centre of the box" });
  return h("div", { class: "card" }, h("h3", {}, "Box"),
    h("div", { class: "row" }, idIn, seg),
    ...fields.map((f) => f.el),
    h("div", { class: "row" }, h("button", { text: "Convert to polygon", title: "Write the box as four vertices (same shape) so its corners can be moved, added to and bound", onclick: () => convertToPoly(bi) })),
    !isEdges ? h("div", { class: "row" }, h("button", { text: "Convert to edges", title: "Write the box as x0 y0 x1 y1 expressions (same shape) so its edges can be dragged and bound", onclick: () => convertToEdges(bi) })) : null,
    rotF.el,
    h("div", { class: "row", style: "margin-top:0" }, h("button", { text: "↺ 90", title: "rot - 90", onclick: () => turnBox(-90) }), h("button", { text: "↻ 90", title: "rot + 90", onclick: () => turnBox(90) })),
    radiiCard(bi, b));
}
function polyCard(bi, b) {
  const g = gj(), op = g.ops[bi][0];
  const idIn = h("input", { type: "text", class: "mono", value: b.id || "", placeholder: "id", style: "flex:1" });
  idIn.addEventListener("change", () => {
    const t = idIn.value.trim(); if (!t) { idIn.value = B(bi).id || ""; return; }
    const nid = G.uniqueId(t, gj().ops.map(([, x], i) => (i === bi ? null : x.id)).filter(Boolean));
    change("rename polygon " + nid, (f) => { f.glyphs[S.glyph].ops[bi][1].id = nid; }, "insp");
  });
  idIn.addEventListener("keydown", (e) => { if (e.key === "Enter") idIn.blur(); e.stopPropagation(); });
  const seg = h("div", { class: "seg" }, ["add", "sub", "and"].map((o, k) => h("button", { class: op === o ? "on" : "", text: o, title: `${o} (${k + 1})`, onclick: () => setOp(o) })));
  const hlk = (key, i) => () => hlRecords().some((r) => r.bi === bi && r.key === key && (r.i === i || r.i === -1));
  const rF = exprField({ label: "r", get: () => B(bi).r ?? "0", set: (t) => { B(bi).r = t; }, hlKey: hlk("r", -1), title: "corner radius (em): rounds the convex corners; 0 = sharp",
    clampNote: () => { const s = shapes(); return s && s.ops[bi] && s.ops[bi].box.pr < polyRaw(bi) - 1e-9 ? "  (drawn " + G.fmt(s.ops[bi].box.pr) + ": fits the polygon)" : ""; },
    onBind: (e) => openPolyRBind(bi, { x: e.clientX, y: e.clientY }) });
  const vsel = S.sel.part && S.sel.part.t === "vertex" ? S.sel.part.i : -1;
  const rows = [];
  b.poly.forEach((_, i) => ["x", "y"].forEach((axis, a) => {
    const f = exprField({ label: `v${i}.${axis}`, get: () => (B(bi).poly[i] || ["", ""])[a], set: (t) => { B(bi).poly[i][a] = t; }, hlKey: hlk("poly", 2 * i + a), curKey: () => { const p = S.sel.part; return !!(p && p.t === "vertex" && p.i === i); },
      title: `vertex ${i} ${axis} (em)`, onBind: (e) => openVertexBind(bi, i, { x: e.clientX, y: e.clientY }, { axes: [axis] }) });
    const lab = f.el.querySelector("label"); lab.style.cursor = "pointer"; lab.title = "select vertex " + i; lab.onclick = () => select(bi, { t: "vertex", i });
    rows.push(f.el);
  }));
  const n = b.poly.length;
  return h("div", { class: "card" }, h("h3", {}, "Polygon", h("span", { class: "sp" }), h("span", { class: "dim2", style: "text-transform:none;letter-spacing:0", text: n + " vertices" })),
    h("div", { class: "row" }, idIn, seg),
    rF.el,
    ...rows,
    h("div", { class: "row" },
      h("button", { text: "+ vertex", title: "Insert a vertex after the selected one (or click on an edge of the selected polygon)", onclick: () => addVertexAfter(bi) }),
      h("button", { text: "− vertex", class: "ghost", title: "Delete the selected vertex (Del); a polygon keeps at least 3", disabled: vsel < 0 || n <= 3, onclick: () => delVertex(bi, vsel) }),
      h("button", { text: "Reverse", class: "ghost", title: "Reverse the vertex order (same shape)", onclick: () => reverseVertices(bi) })),
    h("div", { class: "dim", style: "margin-top:4px;font-size:11.5px", text: "The corner radius r rounds the convex corners; the cut-outs of a glyph are polygons with r too. Drag a vertex on the canvas, or bind each x and y here." }));
}
const polyRaw = (bi) => { try { return Math.max(0, G.evaluate(String(B(bi).r ?? 0), env())); } catch (e) { return 0; } };
function radiiCard(bi, b) {
  const sh = shapes(), s = sh && sh.ops[bi] ? sh.ops[bi].box : null;
  const rr = Array.isArray(b.r) ? b.r : [b.r ?? 0, b.r ?? 0, b.r ?? 0, b.r ?? 0];
  const m = s ? Math.min(s.hx, s.hy) : 1;
  const W2 = 176, H2 = 112, k = s && m > 0 ? Math.min(W2, H2) / 2 : 1;
  const r = s ? s.r.map((v) => Math.min(48, (v / (m || 1)) * 46)) : [0, 0, 0, 0];
  const d = `M${r[0]},0 H${W2 - r[1]} A${r[1]},${r[1]} 0 0 1 ${W2},${r[1]} V${H2 - r[2]} A${r[2]},${r[2]} 0 0 1 ${W2 - r[2]},${H2} H${r[3]} A${r[3]},${r[3]} 0 0 1 0,${H2 - r[3]} V${r[0]} A${r[0]},${r[0]} 0 0 1 ${r[0]},0 Z`;
  const svg = `<svg width="${W2}" height="${H2}" viewBox="0 0 ${W2} ${H2}"><path d="${d}" fill="rgba(110,168,254,.08)" stroke="#6ea8fe" stroke-width="1.6"/></svg>`;
  const wrap = h("div", { class: "cd" });
  wrap.innerHTML = svg;
  const upd = [];
  G.CORNERS.forEach((c, i) => {
    const btn = h("button", { class: "cr " + c, title: `${G.CORNER_NAMES[c]} corner radius: click to bind it (90 degrees, a param, a number, an expression)`, onclick: (e) => { select(bi, { t: "corner", c }, true); openCornerBind(bi, c, { x: e.clientX, y: e.clientY }); } });
    const fill = () => {
      const t = String(Array.isArray(B(bi).r) ? B(bi).r[i] : (B(bi).r ?? 0));
      const ns = namesIn(t);
      btn.replaceChildren(...(ns.length ? ns.map((n) => h("span", { style: `color:${hue(n)}`, text: n })) : [h("span", { class: "dim", text: t === "0" || t === "0.0" ? "90°" : G.fmt(+t) === t ? t : t })]));
      btn.classList.toggle("cur", !!(S.sel.part && S.sel.part.t === "corner" && S.sel.part.c === c));
      btn.classList.toggle("hlf", !!(S.hl && hlRecords().some((x) => x.bi === bi && x.key === "r" && (x.i === i || x.i === -1))));
    };
    fill(); wrap.append(btn); upd.push(fill);
  });
  const mid = h("small", { text: s ? `radii ${s.r.map((v) => G.fmt(v)).join(" ")}` : "" });
  wrap.append(mid);
  liveFields.push({ update() { upd.forEach((f) => f()); const s2 = shapes(); if (s2 && s2.ops[bi]) mid.textContent = "radii " + s2.ops[bi].box.r.map((v) => G.fmt(v)).join(" "); } });
  const clamped = s && s.rawR.some((v, i) => v > s.r[i] + 1e-9);
  return h("div", { style: "margin-top:6px" }, h("div", { class: "dim", style: "font-size:11px;text-transform:uppercase;letter-spacing:.08em", text: "Corner radii  (tl tr br bl)" }), wrap,
    clamped ? h("div", { class: "dim", style: "font-size:11.5px", text: "A radius never exceeds half the shorter side; the drawn corner is smaller than the value." }) : null);
}
const boxVals = (b) => { try { return b && b.box ? b.box.map((e) => G.evaluate(e, env())) : null; } catch (e) { return null; } };

// ------------------------------------------------------------------ selection and glyph switching
function select(bi, part, keepPop) {
  if (!keepPop) pop.close(true);
  S.sel = { bi, part };
  invalidate("insp", "main");
}
function selectGlyph(ch, bi) {
  if (!S.face || !S.face.glyphs[ch]) return;
  pop.close(true); endGesture();
  S.glyph = ch; S.view.auto = true; S.perf.q = 1;
  S.sel = { bi: bi !== undefined ? bi : firstBox(), part: null };
  saveUi(); invalidate("all");
}
function stepGlyph(d) { const o = G.glyphOrder(S.face), i = o.indexOf(S.glyph); selectGlyph(o[(i + d + o.length) % o.length]); }

// ------------------------------------------------------------------ box and glyph operations
function addBox(op) {
  const g = gj(); if (!g || "ref" in g) return;
  const P = S.face.params, up = /[a-z]/.test(S.glyph) && "X" in P ? "X" : "C" in P ? "C" : "0.7";
  const tall = "C" in P ? "C" : "0.7";
  let nb;
  const ids = g.ops.map(([, b]) => b.id).filter(Boolean);
  if (op === "sub" && "g" in P && "w" in P && "b" in P) nb = { id: G.uniqueId("cut", ids), box: ["(w-g)/2", "b", "(w+g)/2", `${up} - b`], r: "0" };
  else if (op === "sub") nb = { id: G.uniqueId("cut", ids), box: ["0.2", "0.1", "0.3", "0.4"], r: "0" };
  else nb = { id: G.uniqueId("box", ids), box: ["0", "0", "w" in P ? "w" : "0.5", up], r: "rt" in P ? "rt" : "0" };
  void tall;
  change("add " + (op === "sub" ? "cut" : "box"), (f) => { f.glyphs[S.glyph].ops.push([op, nb]); });
  select(gj().ops.length - 1, null); invalidate("all");
}
function addPoly(op) {
  const g = gj(); if (!g || "ref" in g) return;
  const P = S.face.params, up = /[a-z]/.test(S.glyph) && "X" in P ? "X" : "C" in P ? "C" : "0.7", wd = "w" in P ? "w" : "0.5", sl = "s" in P ? "s" : "0.1";
  const ids = g.ops.map(([, b]) => b.id).filter(Boolean);
  const nb = { id: G.uniqueId("poly", ids), poly: [["0", "0"], [sl, "0"], [wd, up], [`${wd} - ${sl}`, up]], r: "0" };
  change("add polygon", (f) => { f.glyphs[S.glyph].ops.push([op, nb]); });
  select(gj().ops.length - 1, null); invalidate("all");
}
function convertToPoly(bi) {
  const b = B(bi); if (!b || "poly" in b) return;
  const rot = G.check(String(b.rot ?? 0), env());
  if (!rot.ok || rot.value !== 0) { toast("Set rot to 0 first: a turned box cannot be written as bound vertices."); return; }
  const rr = Array.isArray(b.r) ? b.r.map(String) : [String(b.r ?? 0)];
  const same = rr.every((x) => x === rr[0]);
  if (!same) { toast("The four corner radii differ: a polygon has one radius. Make them equal first (or the largest is used)."); }
  const num = (e) => typeof e === "number" || /^-?\d*\.?\d+$/.test(String(e).trim());
  let x0, y0, x1, y1;
  if ("box" in b) [x0, y0, x1, y1] = b.box.map(String);
  else {
    const [cx, cy] = b.c, [hx, hy] = b.h;
    const lo = (c, hh) => (num(c) && num(hh) ? G.fmt(+c - Math.abs(+hh)) : `${c} - abs(${hh})`), hi = (c, hh) => (num(c) && num(hh) ? G.fmt(+c + Math.abs(+hh)) : `${c} + abs(${hh})`);
    x0 = lo(cx, hx); y0 = lo(cy, hy); x1 = hi(cx, hx); y1 = hi(cy, hy);
  }
  let r = rr[0];
  if (!same) { const sh = shapes(); const m = sh && sh.ops[bi] ? Math.max(...sh.ops[bi].box.r) : 0; r = rr.find((x) => { try { return G.evaluate(x, env()) >= m - 1e-9; } catch (e) { return false; } }) || "0"; }
  change("convert to polygon", (f) => {
    const nb = { id: b.id, poly: [[x0, y1], [x1, y1], [x1, y0], [x0, y0]], r };
    f.glyphs[S.glyph].ops[bi][1] = nb;
  });
  S.sel = { bi, part: null }; invalidate("all");
  toast("Stored as a polygon now: same shape, the vertices can be moved, added to and bound.");
}
function dupBox() {
  const bi = S.sel.bi, b = B(bi); if (!b) return;
  const ids = gj().ops.map(([, x]) => x.id).filter(Boolean), nb = clone(b);
  nb.id = G.uniqueId((b.id || "box") + "_copy", ids);
  const op = gj().ops[bi][0];
  change("duplicate box", (f) => { f.glyphs[S.glyph].ops.splice(bi + 1, 0, [op, nb]); });
  select(bi + 1, null); invalidate("all");
}
function delBox() {
  const bi = S.sel.bi; if (bi < 0 || !B(bi)) return;
  if (S.sel.part && S.sel.part.t === "vertex" && "poly" in B(bi)) { delVertex(bi, S.sel.part.i); return; }
  const id = B(bi).id || "box";
  change("delete " + id, (f) => { f.glyphs[S.glyph].ops.splice(bi, 1); });
  S.sel = { bi: Math.min(bi, gj().ops.length - 1), part: null }; invalidate("all");
}
// ---- polygon vertices
function polyVerts(bi) {
  const b = B(bi); if (!b || !b.poly) return null;
  try { const e = env(); return b.poly.map((v) => [G.evaluate(v[0], e), G.evaluate(v[1], e)]); } catch (er) { return null; }
}
const polyExprs = (bi, i) => { const b = B(bi); return b && b.poly && b.poly[i] ? b.poly[i].slice() : null; };
function setVertex(bi, i, ex) { const b = B(bi); if (b && b.poly && b.poly[i]) { b.poly[i] = ex.slice(); S.ver++; scheduleSave(); } }
function insertVertex(bi, i, x, y) {
  const b = B(bi); if (!b || !b.poly) return;
  const n = b.poly.length, a = b.poly[i], c = b.poly[(i + 1) % n];
  const same = (k) => String(a[k]).trim() === String(c[k]).trim();          // a vertical or horizontal edge keeps its (bound) line
  const nv = [same(0) ? String(a[0]) : G.fmt(Math.round(x * 1000) / 1000), same(1) ? String(a[1]) : G.fmt(Math.round(y * 1000) / 1000)];
  change("add vertex", (f) => { f.glyphs[S.glyph].ops[bi][1].poly.splice(i + 1, 0, nv); });
  S.sel = { bi, part: { t: "vertex", i: i + 1 } }; invalidate("all");
}
function addVertexAfter(bi) {
  const vs = polyVerts(bi); if (!vs) return;
  const i = S.sel.part && S.sel.part.t === "vertex" ? S.sel.part.i : vs.length - 1, j = (i + 1) % vs.length;
  insertVertex(bi, i, (vs[i][0] + vs[j][0]) / 2, (vs[i][1] + vs[j][1]) / 2);
}
function delVertex(bi, i) {
  const b = B(bi); if (!b || !b.poly || i < 0) return;
  if (b.poly.length <= 3) { toast("A polygon keeps at least 3 vertices."); return; }
  change("delete vertex v" + i, (f) => { f.glyphs[S.glyph].ops[bi][1].poly.splice(i, 1); });
  S.sel = { bi, part: { t: "vertex", i: Math.min(i, b.poly.length - 1) } }; invalidate("all");
}
function reverseVertices(bi) { change("reverse vertices", (f) => { f.glyphs[S.glyph].ops[bi][1].poly.reverse(); }); S.sel = { bi, part: null }; invalidate("all"); }
function moveBox(d) {
  const bi = S.sel.bi, n = gj().ops.length, to = bi + d;
  if (bi < 0 || to < 0 || to >= n) return;
  change("reorder box", (f) => { const o = f.glyphs[S.glyph].ops; [o[bi], o[to]] = [o[to], o[bi]]; });
  S.sel = { bi: to, part: S.sel.part }; invalidate("all");
}
function setOp(op) { const bi = S.sel.bi; if (bi < 0) return; change("op " + op, (f) => { f.glyphs[S.glyph].ops[bi][0] = op; }, "insp"); }
function turnBox(d) {
  const bi = S.sel.bi, b = B(bi); if (!b) return;
  const cur = G.check(String(b.rot ?? 0), env());
  if (!cur.ok) return;
  change("turn box", (f) => { f.glyphs[S.glyph].ops[bi][1].rot = String(G.fmt(cur.value + d)); }, "insp");
}
const wrapE = (e) => (/^[A-Za-z_][A-Za-z0-9_]*$|^\d*\.?\d+$/.test(String(e).trim()) ? String(e).trim() : "(" + String(e).trim() + ")");
function convertToEdges(bi) {
  const b = B(bi); if (!b || "box" in b) return;
  change("convert to edges", (f) => {
    const nb = f.glyphs[S.glyph].ops[bi][1], [cx, cy] = nb.c, [hx, hy] = nb.h;
    const num = (e) => typeof e === "number" || /^-?\d*\.?\d+$/.test(String(e).trim());
    const lo = (c, hh) => (num(c) && num(hh) ? G.fmt(+c - Math.abs(+hh)) : `${c} - abs(${hh})`), hi = (c, hh) => (num(c) && num(hh) ? G.fmt(+c + Math.abs(+hh)) : `${c} + abs(${hh})`);
    nb.box = [lo(cx, hx), lo(cy, hy), hi(cx, hx), hi(cy, hy)];
    delete nb.c; delete nb.h;
  }, "insp");
  toast("Stored as edges now: same shape, edges can be dragged and bound.");
}
function newGlyphDialog(e) {
  const r = e.target.getBoundingClientRect();
  pop.openPrompt({ x: r.right - 280, y: r.bottom, title: "New glyph", sub: "one character; it starts with a block box you can reshape", okLabel: "Create",
    fields: [{ key: "ch", label: "character", placeholder: "e.g. %" }],
    validate: (v) => { const c = [...v.ch]; if (c.length !== 1) return "one character"; if (c[0] in S.face.glyphs) return `'${c[0]}' exists already`; return ""; },
    onOk: (v) => { const ch = [...v.ch][0]; const P = S.face.params; change("new glyph " + ch, (f) => { f.glyphs[ch] = { adv: "w" in P && "sb" in P ? "w + 2*sb" : "0.6", ops: [["add", { id: "block", box: ["0", "0", "w" in P ? "w" : "0.5", "C" in P ? "C" : "0.7"], r: "rt" in P ? "rt" : "0" }]] }; }); selectGlyph(ch, 0); } });
}
function copyGlyphDialog(e) {
  const r = e.target.getBoundingClientRect();
  pop.openPrompt({ x: r.left, y: r.bottom, title: `Copy ${S.glyph} to`, sub: "a character that does not exist yet", okLabel: "Copy",
    fields: [{ key: "ch", label: "character" }],
    validate: (v) => { const c = [...v.ch]; if (c.length !== 1) return "one character"; if (c[0] in S.face.glyphs) return `'${c[0]}' exists already`; return ""; },
    onOk: (v) => { const ch = [...v.ch][0], src = S.glyph; change(`copy ${src} to ${ch}`, (f) => { f.glyphs[ch] = clone(f.glyphs[src]); }); selectGlyph(ch); } });
}
function makeRefDialog(e) {
  const r = e.target.getBoundingClientRect();
  const srcs = G.glyphOrder(S.face).filter((c) => c !== S.glyph && !("ref" in S.face.glyphs[c]));
  pop.openPrompt({ x: r.left, y: r.bottom, title: `Make ${S.glyph} a ref`, sub: "replaces its boxes (undo brings them back)", okLabel: "Make ref",
    fields: [{ key: "src", label: "source glyph", type: "select", value: srcs[0], options: srcs.map((c) => [c, c]) }, { key: "rot", label: "rot", value: "0", hint: "degrees" }, { key: "scale", label: "scale", value: "1", hint: "expression" }],
    validate: (v) => { for (const k of ["rot", "scale"]) if (!G.check(v[k], env()).ok) return k + ": " + G.check(v[k], env()).error; return ""; },
    onOk: (v) => { change("make ref of " + v.src, (f) => { const o = { ref: v.src }; if (v.rot.trim() !== "0") o.rot = v.rot.trim(); if (v.scale.trim() !== "1") o.scale = v.scale.trim(); f.glyphs[S.glyph] = o; }); S.sel = { bi: -1, part: null }; invalidate("all"); } });
}
function unlinkRef() {
  const g = gj(), rot = G.check(String(g.rot ?? 0), env()), sc = G.check(String(g.scale ?? 1), env());
  const src = S.face.glyphs[g.ref];
  if (!rot.ok || !sc.ok || rot.value !== 0 || sc.value !== 1 || !src || "ref" in src) { toast("Only an unturned, unscaled ref of a plain glyph can be unlinked. Use Copy to on the source instead."); return; }
  change("unlink ref", (f) => { f.glyphs[S.glyph] = { adv: g.adv ?? src.adv, ops: clone(src.ops) }; });
  S.sel = { bi: firstBox(), part: null }; invalidate("all");
}
function deleteGlyph() {
  const refs = Object.entries(S.face.glyphs).filter(([, g]) => g.ref === S.glyph).map(([c]) => c);
  if (refs.length) { toast(`${S.glyph} is the source of ${refs.join(" ")}. Unlink or delete those first.`); return; }
  if (Object.keys(S.face.glyphs).length < 2) return;
  const ch = S.glyph, o = G.glyphOrder(S.face), next = o[Math.max(0, o.indexOf(ch) - 1) === 0 && o.length > 1 && o[0] === ch ? 1 : Math.max(0, o.indexOf(ch) - 1)];
  change("delete glyph " + ch, (f) => { delete f.glyphs[ch]; });
  selectGlyph(next); toast("Deleted glyph " + ch + " (Ctrl+Z brings it back)");
}

// ------------------------------------------------------------------ edge candidates and binding flows
function edgeInfo(bi, side) {
  const b = B(bi); if (!b || !("box" in b)) return null;
  const vals = boxVals(b), sh = shapes(); if (!vals || !sh) return null;
  return { f: G.edgeField(vals, side), vals, rot: sh.ops[bi].box.rot };
}
function setEdge(bi, f, text) { const b = B(bi); if (b && b.box) b.box[f] = text; S.ver++; scheduleSave(); }
/** Known edge lines in this glyph for snapping and for "relative to another edge": [{label, expr, value, axis}] */
function edgeCands(bi, f) {
  const out = [], axis = f % 2 === 0 ? "x" : "y", g = gj(), e = env(), P = S.face.params;
  g.ops.forEach(([op, b], bj) => {
    const id = b.id || op;
    let vals = null, exprs = null;
    if ("box" in b) { vals = boxVals(b); exprs = b.box; }
    else if (b.c && b.h) {
      try { const [cx, cy] = b.c.map((x) => G.evaluate(x, e)), [hx, hy] = b.h.map((x) => Math.abs(G.evaluate(x, e))); vals = [cx - hx, cy - hy, cx + hx, cy + hy]; exprs = [`${b.c[0]} - abs(${b.h[0]})`, `${b.c[1]} - abs(${b.h[1]})`, `${b.c[0]} + abs(${b.h[0]})`, `${b.c[1]} + abs(${b.h[1]})`]; } catch (er) { /* skip */ }
    }
    if (!vals || (b.rot && b.rot !== "0" && b.rot !== 0)) return;
    for (const side of axis === "x" ? ["L", "R"] : ["B", "T"]) {
      const k = G.edgeField(vals, side);
      if (bj === bi && k === f) continue;
      out.push({ label: `${id}.${side}`, expr: String(exprs[k]), value: vals[k], axis });
    }
  });
  if (axis === "x") { out.push({ label: "origin", expr: "0", value: 0, axis }); try { out.push({ label: "advance", expr: String(g.adv), value: G.evaluate(g.adv, e), axis }); } catch (er) { /* skip */ } }
  else { out.push({ label: "baseline", expr: "0", value: 0, axis }); if ("X" in P) out.push({ label: "x-height", expr: "X", value: e.X, axis }); if ("C" in P) out.push({ label: "cap height", expr: "C", value: e.C, axis }); }
  return out;
}
/** Known lines (x or y) for snapping a vertex or binding it relative to something: box edges, other vertices, origin, advance, heights. */
function lineCands(axis, who) {
  const ai = who && who.ai !== undefined ? who.ai : axis === "x" ? 0 : 1;
  const out = edgeCands(-1, ai), e = env(), g = gj();
  g.ops.forEach(([op, b], bj) => {
    if (!b.poly) return;
    const id = b.id || op;
    b.poly.forEach((v, j) => {
      if (who && who.bi === bj && who.vi === j) return;
      try { out.push({ label: `${id}.v${j}.${axis}`, expr: String(v[ai]), value: G.evaluate(v[ai], e), axis }); } catch (er) { /* skip */ }
    });
  });
  return out;
}
const inferMode = (t) => (/^-?0*(\.0*)?$/.test(String(t)) ? "zero" : String(t) in S.face.params ? "param" : /^-?\d*\.?\d+$/.test(String(t)) ? "number" : "expr");

function openCornerBind(bi, c, at) {
  const b = B(bi); if (!b) return;
  const i = G.CORNERS.indexOf(c);
  const rr0 = Array.isArray(b.r) ? b.r.slice() : [b.r ?? 0, b.r ?? 0, b.r ?? 0, b.r ?? 0].map(String);
  const text = String(rr0[i]);
  beginGesture("radius " + c);
  const val = () => { const sh = shapes(); return sh && sh.ops[bi] ? sh.ops[bi].box.rawR[i] : 0; };
  pop.openBind({
    x: at.x, y: at.y, title: `${gj().ops[bi][1].id || "box"}: ${G.CORNER_NAMES[c]} corner`, sub: `glyph ${S.glyph} · radius of this corner`,
    modes: ["zero", "param", "number", "expr"], mode: inferMode(text), text, value: val, allCorners: true,
    clampNote: () => { const sh = shapes(), s = sh && sh.ops[bi] && sh.ops[bi].box; return s && s.rawR[i] > s.r[i] + 1e-9 ? "  (drawn " + G.fmt(s.r[i]) + ": fits half the shorter side)" : ""; },
    apply: (t, o) => { const arr = rr0.slice(); if (o && o.all) arr.fill(t); else arr[i] = t; const bb = B(bi); if (!bb) return; bb.r = arr.every((x) => String(x) === String(arr[0])) ? arr[0] : arr; S.ver++; scheduleSave(); },
    createParam: (name, value) => newParam(S.face, name, value),
    commit: () => { endGesture(); invalidate("all"); }, cancel: () => cancelGesture(),
  });
}
function openVertexBind(bi, i, at, o = {}) {
  const b = B(bi); if (!b || !b.poly || !b.poly[i]) return;
  const axes = (o.axes && o.axes.length ? o.axes : ["x"]).slice();
  const own = o.dragged === undefined;
  if (own) beginGesture(`bind v${i}`);
  const step = () => {
    const axis = axes.shift(), a = axis === "x" ? 0 : 1, bb = B(bi);
    if (!bb || !bb.poly[i]) { endGesture(); return; }
    const text = String(bb.poly[i][a]);
    const dragged = !own ? o.dragged[a] : (() => { try { return G.evaluate(text, env()); } catch (er) { return 0; } })();
    const cands = lineCands(axis, { bi, vi: i, ai: a }).filter((c) => c.value !== null);
    const sg = G.suggest(dragged, env(), cands.map((c) => ({ label: c.label, expr: c.expr })));
    const snap = !own && o.snap ? o.snap[axis] : null;
    const val = () => { const q = B(bi); try { return q ? G.evaluate(q.poly[i][a], env()) : 0; } catch (er) { return 0; } };
    pop.openBind({
      x: at.x, y: at.y, title: `${b.id || "polygon"}: vertex v${i} ${axis}`, sub: `glyph ${S.glyph} · now ${G.fmt(dragged)} em` + (!own && o.from ? `  (was ${G.fmt(o.from[a])})` : ""),
      modes: ["number", "param", "relative", "newparam", "expr"], mode: snap ? "relative" : own ? (inferMode(text) === "zero" ? "expr" : inferMode(text)) : "number",
      text, dragged, setParam: true, value: val, cands, snapCand: snap, suggestions: sg,
      apply: (t) => { const q = B(bi); if (!q) return; q.poly[i][a] = t; S.ver++; scheduleSave(); },
      createParam: (name, value) => newParam(S.face, name, value),
      commit: () => { if (axes.length) { at = { x: at.x, y: at.y + 30 }; step(); } else { endGesture(); invalidate("all"); } }, cancel: () => cancelGesture(),
    });
  };
  step();
}
function openPolyRBind(bi, at) {
  const b = B(bi); if (!b || !b.poly) return;
  const text = String(b.r ?? 0);
  beginGesture("polygon radius");
  const val = () => { const q = B(bi); try { return q ? G.evaluate(String(q.r ?? 0), env()) : 0; } catch (er) { return 0; } };
  pop.openBind({
    x: at.x, y: at.y, title: `${b.id || "polygon"}: corner radius`, sub: `glyph ${S.glyph} · rounds every convex corner`,
    modes: ["zero", "param", "number", "expr"], mode: inferMode(text), text, value: val,
    labels: { zero: { name: "sharp", hint: "no rounding, radius 0" } },
    clampNote: () => { const s = shapes(), p = polyRaw(bi); return s && s.ops[bi] && s.ops[bi].box.pr < p - 1e-9 ? "  (drawn " + G.fmt(s.ops[bi].box.pr) + ": fits the polygon)" : ""; },
    apply: (t) => { const q = B(bi); if (!q) return; q.r = t; S.ver++; scheduleSave(); },
    createParam: (name, value) => newParam(S.face, name, value),
    commit: () => { endGesture(); invalidate("all"); }, cancel: () => cancelGesture(),
  });
}
function openEdgeBind(bi, f, o) {
  const b = B(bi); if (!b || !("box" in b)) return;
  const vals0 = boxVals(b);
  const dragged = o.dragged !== undefined ? o.dragged : (vals0 ? vals0[f] : 0);
  const side = G.fieldSide(vals0 || [0, 0, 1, 1], f), nm = { L: "left", R: "right", B: "bottom", T: "top" }[side];
  const cands = edgeCands(bi, f).filter((c) => c.value !== null);
  const text = String(b.box[f]);
  if (o.dragged === undefined) beginGesture("bind edge " + FIELD_NAMES.box[f]);
  const val = () => { const bb = B(bi); try { return bb ? G.evaluate(bb.box[f], env()) : 0; } catch (e) { return 0; } };
  const sg = G.suggest(dragged, env(), cands.map((c) => ({ label: c.label, expr: c.expr })));
  pop.openBind({
    x: o.x, y: o.y, title: `${b.id || "box"}: ${nm} edge ${FIELD_NAMES.box[f]}`, sub: `glyph ${S.glyph} · now ${G.fmt(dragged)} em` + (o.from !== undefined && o.dragged !== undefined ? `  (was ${G.fmt(o.from)})` : ""),
    modes: ["number", "param", "relative", "newparam", "expr"], mode: o.snap ? "relative" : o.dragged === undefined ? inferMode(text) === "zero" ? "expr" : inferMode(text) : "number",
    text, dragged, setParam: true, value: val, cands, snapCand: o.snap, suggestions: sg,
    apply: (t) => { const bb = B(bi); if (!bb) return; bb.box[f] = t; S.ver++; scheduleSave(); },
    createParam: (name, value) => newParam(S.face, name, value),
    commit: () => { endGesture(); invalidate("all"); }, cancel: () => cancelGesture(),
  });
}

// ------------------------------------------------------------------ glyph grid
let gridCells = new Map();
function buildGrid() {
  const el = $("grid");
  el.replaceChildren(); gridCells = new Map();
  if (!S.face) return;
  const order = G.glyphOrder(S.face);
  $("gcount").textContent = order.length;
  for (const ch of order) {
    const cv = h("canvas", { width: 40 * dpr(), height: 50 * dpr() });
    const btn = h("button", { class: "gc", title: `${ch === " " ? "space" : ch}${"ref" in S.face.glyphs[ch] ? ": ref of " + S.face.glyphs[ch].ref : ""}`, onclick: () => selectGlyph(ch) },
      h("span", { class: "k", text: ch === " " ? "␣" : ch }), "ref" in S.face.glyphs[ch] ? h("span", { class: "rf", text: "↗" }) : null, cv);
    el.append(btn); gridCells.set(ch, { btn, cv, ctx: cv.getContext("2d") });
  }
}
function drawGrid() {
  if (!S.face) return;
  const e = env(), used = S.hl ? glyphsUsing(S.hl) : null, D = dpr();
  const gel = $("grid"), top = gel.scrollTop, bot = top + gel.clientHeight;
  for (const [ch, { btn, ctx }] of gridCells) {
    btn.classList.toggle("cur", ch === S.glyph);
    btn.classList.toggle("used", !!(used && used.has(ch)));
    if (btn.offsetTop + btn.offsetHeight < top - 4 || btn.offsetTop > bot + 4) continue;       // scrolled out of sight
    ctx.setTransform(D, 0, 0, D, 0, 0); ctx.clearRect(0, 0, 40, 50);
    const s = sampler(ch, e);
    btn.classList.toggle("bad", !s);
    if (!s) continue;
    const adv = s.shape.adv, ppm = Math.min(50 / 1.0, 38 / (adv + 0.06)), map = { ox: (40 - adv * ppm) / 2, oy: 50 * 0.88, ppm };
    paintGlyph(ctx, s, map, 0, 0, 40, 50, D, used && used.has(ch) ? [255, 94, 168] : ch === S.glyph ? [160, 200, 255] : [214, 216, 222], 1);
  }
}

// ------------------------------------------------------------------ the text line
function drawText() {
  const wrap = $("textWrap"), cv = $("textCv");
  if (!S.face) return;
  const D = dpr(), W = Math.max(120, wrap.clientWidth || 260), size = S.size, e = env(), used = S.hl ? glyphsUsing(S.hl) : null;
  const chars = [...S.text];
  let x = 8, line = 0;
  const lh = size * 1.3, items = [];
  for (const ch of chars) {
    const g = S.face.glyphs[ch], s = g ? sampler(ch, e) : null;
    const adv = s ? s.shape.adv : ch === " " ? 0.3 : 0.5;
    if (x + adv * size > W - 6 && x > 10) { x = 8; line++; }
    items.push({ ch, s, x, line, adv });
    x += adv * size;
  }
  const Hc = Math.max(1, line + 1) * lh + 8;
  cv.width = Math.round(W * D); cv.height = Math.round(Hc * D); cv.style.height = Hc + "px";
  const ctx = cv.getContext("2d");
  ctx.setTransform(D, 0, 0, D, 0, 0); ctx.clearRect(0, 0, W, Hc);
  textHits = [];
  for (const it of items) {
    const base = it.line * lh + size * 1.02 + 4, map = { ox: it.x, oy: base, ppm: size };
    const y0 = base - size * 1.05, h0 = size * 1.4;
    if (it.s) paintGlyph(ctx, it.s, map, it.x - 3, y0, it.adv * size + 6, h0, D, used && used.has(it.ch) ? [255, 94, 168] : [226, 228, 233], 1);
    else if (it.ch !== " ") { ctx.strokeStyle = "#5f6773"; ctx.setLineDash([3, 3]); ctx.strokeRect(it.x + 2, base - size * 0.6, it.adv * size - 4, size * 0.6); ctx.setLineDash([]); }
    if (it.ch === S.glyph) { ctx.fillStyle = "#6ea8fe"; ctx.fillRect(it.x, base + size * 0.14, it.adv * size, 2); }
    textHits.push({ x0: it.x, x1: it.x + it.adv * size, y0: it.line * lh, y1: (it.line + 1) * lh, ch: it.ch });
  }
}
$("textCv").addEventListener("click", (ev) => {
  const r = $("textCv").getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
  const hit = textHits.find((t) => x >= t.x0 && x < t.x1 && y >= t.y0 && y < t.y1);
  if (hit && S.face.glyphs[hit.ch]) selectGlyph(hit.ch);
});

// ------------------------------------------------------------------ preset rows
const cellMap = (cw, ch) => fitMap(glyphRegion(S.face, S.glyph, env(), 0.06), cw, ch, 6);
function parseOverrides(t) {
  const o = {};
  for (const part of t.split(/[,\s]+/).filter(Boolean)) {
    const m = /^([A-Za-z_]\w*)=(-?\d*\.?\d+)$/.exec(part);
    if (!m || !(m[1] in S.face.params)) return null;
    o[m[1]] = +m[2];
  }
  return o;
}
const overrideText = (o) => Object.entries(o).map(([k, v]) => `${k}=${G.fmt(v)}`).join(", ");
let rowCells = [];
function drawRows() {
  const el = $("rows");
  if (!S.face) { el.replaceChildren(); return; }
  const D = dpr(), CW = 178, CH = 150, P = presets(), names = Object.keys(P);
  const wantCells = names.length + (S.compare.on ? 1 : 0);
  const sig = names.join("|") + "|" + S.compare.on + "|" + S.glyph;
  if (rowCells.sig !== sig || el.children.length !== wantCells) {
    el.replaceChildren(); rowCells = []; rowCells.sig = sig;
    names.forEach((name) => {
      const cv = h("canvas", { width: CW * D, height: CH * D, title: "click to compare the glyph against this preset" });
      const inp = h("input", { type: "text", value: overrideText(P[name]), spellcheck: "false", title: "overrides on top of the sliders, e.g. g=0.02, ap=0.03; the default row is the sliders themselves", disabled: name === "default" });
      inp.addEventListener("change", () => {
        const o = parseOverrides(inp.value);
        if (!o) { inp.classList.add("bad"); toast("Use name=value pairs of face params, e.g. g=0.02, ap=0.03"); return; }
        inp.classList.remove("bad");
        change("preset " + name, (f) => { f.presets = clone(presets()); f.presets[name] = o; });
      });
      cv.addEventListener("click", () => { S.compare = { on: name !== S.compare.with || !S.compare.on, with: name }; updateToolbar(); invalidate("main", "rows"); });
      el.append(h("div", { class: "cell" }, h("div", { class: "hd" }, h("b", { text: name })), cv, inp));
      rowCells.push({ name, cv, inp });
    });
    if (S.compare.on) {
      const cv = h("canvas", { width: CW * D, height: CH * D });
      el.append(h("div", { class: "cell" }, h("div", { class: "hd" }, h("b", { text: "overlay" }), h("span", { class: "dim", text: "first (coral) vs last (blue)" })), cv));
      rowCells.push({ name: "__overlay", cv });
    }
  }
  const map = cellMap(CW, CH);
  for (const c of rowCells) {
    const ctx = c.cv.getContext("2d");
    ctx.setTransform(D, 0, 0, D, 0, 0); ctx.clearRect(0, 0, CW, CH);
    const base = map.oy;
    ctx.strokeStyle = "rgba(140,150,165,.22)"; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(0, base); ctx.lineTo(CW, base); ctx.stroke(); ctx.setLineDash([]);
    if (c.name === "__overlay") { const a = sampler(S.glyph, presetEnv(names[0])), b = sampler(S.glyph, presetEnv(names[names.length - 1])); if (a && b) paintCompare(ctx, a, b, map, 0, 0, CW, CH, D); continue; }
    const s = sampler(S.glyph, presetEnv(c.name));
    if (s) paintGlyph(ctx, s, map, 0, 0, CW, CH, D, [226, 228, 233], 1);
    if (document.activeElement !== c.inp) c.inp.value = overrideText(P[c.name]);
    c.cv.style.borderColor = S.compare.on && S.compare.with === c.name ? "#6ea8fe" : "";
  }
}

// ------------------------------------------------------------------ toolbar and stage message
function updateToolbar() {
  if (!S.face) return;
  $("curGlyph").textContent = S.glyph;
  const i = info();
  $("curAdv").textContent = i.err ? "" : "adv " + G.fmt(i.adv);
  $("tOut").classList.toggle("on", S.show.outlines); $("tIds").classList.toggle("on", S.show.labels); $("tRef").classList.toggle("on", S.show.lines); $("tCmp").classList.toggle("on", S.compare.on);
  const sel = $("cmpWith"), names = Object.keys(presets());
  sel.style.display = S.compare.on ? "" : "none";
  if (sel.options.length !== names.length || [...sel.options].some((o, k) => o.value !== names[k])) sel.replaceChildren(...names.map((n) => h("option", { value: n, text: "vs " + n })));
  sel.value = S.compare.with;
  const isRef = !!(gj() && "ref" in gj());
  for (const id of ["bAddBox", "bAddCut", "bAddPoly"]) $(id).disabled = isRef;
}
function stageMessage() {
  const m = $("stageMsg"), i = S.face ? info() : null;
  m.replaceChildren();
  if (!S.face) { m.append(h("div", {}, h("b", { text: "No face loaded" }), h("div", { class: "dim", text: "Load a face JSON, or open this page next to block.json." }), h("button", { class: "pri", text: "Load…", onclick: () => $("file").click() }))); return; }
  if (i.err) { m.append(h("div", {}, h("b", { style: "color:var(--err)", text: "This glyph cannot be drawn" }), h("div", { class: "dim", text: i.err }))); return; }
  if (i.isRef) { const g = gj(); m.append(h("div", { style: "margin-top:200px" }, h("div", { class: "dim", text: `ref of ${g.ref}${g.rot ? " turned " + g.rot : ""}${g.scale ? " scaled " + g.scale : ""}: its boxes live in ${g.ref}` }), h("button", { text: "Open " + g.ref, onclick: () => selectGlyph(g.ref) }))); return; }
  if (!(gj().ops || []).length) m.append(h("div", {}, h("b", { text: "No boxes yet" }), h("div", { class: "dim", text: "A glyph is boxes: add them, cut counters out, clip with an and." }), h("button", { class: "pri", text: "+ box", onclick: () => addBox("add") })));
}

// ------------------------------------------------------------------ file actions
const jsonText = () => JSON.stringify(S.face, null, 1) + "\n";
function saveJson() {
  const a = h("a", { href: URL.createObjectURL(new Blob([jsonText()], { type: "application/json" })), download: (S.face.id || "face") + ".json" });
  document.body.append(a); a.click(); a.remove();
  toast(`Downloaded ${S.face.id}.json. Copy it to typeplug/faces/${S.face.id}.json`);
}
async function copyJson() {
  const t = jsonText();
  try { await navigator.clipboard.writeText(t); }
  catch (e) { const ta = h("textarea", { style: "position:fixed;left:-999px" }); ta.value = t; document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove(); }
  toast(`Copied ${t.length} characters of JSON`);
}
function loadFile(file) {
  const rd = new FileReader();
  rd.onload = () => {
    try {
      const f = validateFace(JSON.parse(rd.result));
      endGesture();
      const prev = S.face ? snap() : null;
      setFace(f, { fromFile: true });
      if (prev) S.undo = [{ label: "load " + file.name, json: prev }];
      scheduleSave(); toast("Loaded " + file.name);
    } catch (e) { toast("Could not load: " + e.message, null, null, 7000); }
  };
  rd.readAsText(file);
}
function revertToFile() {
  if (!S.fileFace) return;
  endGesture(); pushUndo("revert to file", snap());
  S.face = clone(S.fileFace); if (!S.face.glyphs[S.glyph]) S.glyph = G.glyphOrder(S.face)[0];
  S.sel = { bi: firstBox(), part: null }; S.ver++; scheduleSave(); invalidate("all"); toast("Back to the file as loaded (Ctrl+Z to undo)");
}

// ------------------------------------------------------------------ wiring
const app = {
  S, env, shapes, info, sampler, presetEnv, hlRecords, glyphJson: gj, invalidate, toast, select, beginGesture, endGesture, cancelGesture,
  paramHue: hue, polyVerts, polyExprs, setVertex, insertVertex, lineCands, openVertexBind, openPolyRBind, edgeInfo, edgeCands, setEdge, openEdgeBind, openCornerBind, convertToEdges, stageMessage, sharpenLater,
  hoverChanged() {},
};
function wire() {
  pop = createPop(app); view = createView(app);
  $("bUndo").onclick = undo; $("bRedo").onclick = redo; $("bSave").onclick = saveJson; $("bCopy").onclick = copyJson; $("bRevert").onclick = revertToFile;
  $("bLoad").onclick = () => $("file").click(); $("file").onchange = (e) => { if (e.target.files[0]) loadFile(e.target.files[0]); e.target.value = ""; };
  $("bHelp").onclick = () => $("help").showModal(); $("helpClose").onclick = () => $("help").close();
  $("bAddParam").onclick = addParamDialog; $("bNewGlyph").onclick = newGlyphDialog;
  $("bAddPoly").onclick = () => addPoly("add"); $("bAddBox").onclick = () => addBox("add"); $("bAddCut").onclick = () => addBox("sub");
  $("bPrev").onclick = () => stepGlyph(-1); $("bNext").onclick = () => stepGlyph(1); $("bFit").onclick = () => { view.fit(); };
  const tg = (id, key) => { $(id).onclick = () => { S.show[key] = !S.show[key]; saveUi(); invalidate("tb", "main"); }; };
  tg("tOut", "outlines"); tg("tIds", "labels"); tg("tRef", "lines");
  $("tCmp").onclick = () => { S.compare.on = !S.compare.on; invalidate("tb", "main", "rows"); };
  $("cmpWith").onchange = (e) => { S.compare.with = e.target.value; invalidate("main", "rows"); };
  $("grid").addEventListener("scroll", () => invalidate("grid"));
  $("txt").value = S.text; $("size").value = S.size; $("sizeV").textContent = S.size;
  $("txt").oninput = (e) => { S.text = e.target.value; saveUi(); invalidate("text"); };
  $("size").oninput = (e) => { S.size = +e.target.value; $("sizeV").textContent = S.size; saveUi(); invalidate("text"); };
  new ResizeObserver(() => invalidate("text")).observe($("textWrap"));
  // splitter
  const split = $("split"), right = $("right");
  split.addEventListener("pointerdown", (e) => {
    split.setPointerCapture(e.pointerId); split.classList.add("drag");
    const top0 = right.getBoundingClientRect().top, hh = right.getBoundingClientRect().height;
    const mv = (ev) => { const y = Math.max(120, Math.min(hh - 126, ev.clientY - top0)); right.style.gridTemplateRows = `${y}px 6px 1fr`; };
    const up = () => { split.classList.remove("drag"); split.removeEventListener("pointermove", mv); split.removeEventListener("pointerup", up); };
    split.addEventListener("pointermove", mv); split.addEventListener("pointerup", up);
  });
  document.addEventListener("keydown", onKey);
  window.addEventListener("beforeunload", () => { try { if (S.face) localStorage.setItem(KEY(S.faceId), JSON.stringify({ base: S.fileJson.length + ":" + hash(S.fileJson), t: Date.now(), face: S.face })); } catch (e) { /* ignore */ } });
  window.addEventListener("resize", () => invalidate("text", "rows"));
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) loadFile(f); });
}
function onKey(e) {
  const t = e.target, typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");
  const mod = e.ctrlKey || e.metaKey;
  if ($("help").open) { if (e.key === "Escape") $("help").close(); return; }
  if (e.key === "Escape") {
    if (pop.isOpen()) { pop.close(false); e.preventDefault(); return; }
    if (S.gesture) { view.cancelDrag(); cancelGesture(); return; }
    if (typing) { t.blur(); return; }
    if (S.hl) setHl(null); else select(-1, null);
    return;
  }
  if (mod && !e.altKey && e.key.toLowerCase() === "z" && !typing) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === "y" && !typing) { e.preventDefault(); redo(); return; }
  if (typing) return;
  if (mod && e.key.toLowerCase() === "d") { e.preventDefault(); dupBox(); return; }
  if (mod || !S.face) return;
  const k = e.key;
  if (k === "?") { $("help").showModal(); e.preventDefault(); }
  else if (k === "Delete" || k === "Backspace") { delBox(); e.preventDefault(); }
  else if (e.altKey && k === "ArrowUp") { moveBox(-1); e.preventDefault(); }
  else if (e.altKey && k === "ArrowDown") { moveBox(1); e.preventDefault(); }
  else if (k === "ArrowLeft" || k === "PageUp") { stepGlyph(-1); e.preventDefault(); }
  else if (k === "ArrowRight" || k === "PageDown") { stepGlyph(1); e.preventDefault(); }
  else if (k === "Tab" && document.activeElement === $("main")) { const n = (gj().ops || []).length; if (n) { select((S.sel.bi + (e.shiftKey ? -1 : 1) + n) % n, null); e.preventDefault(); } }
  else if (k === "1") setOp("add"); else if (k === "2") setOp("sub"); else if (k === "3") setOp("and");
  else if (k === "p" || k === "P") addPoly("add"); else if (k === "a" || k === "A") addBox("add"); else if (k === "s" || k === "S") addBox("sub");
  else if (k === "o" || k === "O") { S.show.outlines = !S.show.outlines; invalidate("tb", "main"); }
  else if (k === "i" || k === "I") { S.show.labels = !S.show.labels; invalidate("tb", "main"); }
  else if (k === "l" || k === "L") { S.show.lines = !S.show.lines; invalidate("tb", "main"); }
  else if (k === "c" || k === "C") { S.compare.on = !S.compare.on; invalidate("tb", "main", "rows"); }
  else if (k === "f" || k === "F") view.fit();
}

async function boot() {
  const q = new URLSearchParams(location.search), ui = loadUi();
  Object.assign(S, { text: ui.text ?? S.text, size: ui.size ?? S.size });
  if (ui.show) Object.assign(S.show, ui.show);
  wire();
  const id = q.get("face") || ui.face || "block";
  S.faceId = id;
  try {
    const res = await fetch(`${id}.json`, { cache: "no-store" });
    if (!res.ok) throw new Error(res.status + " " + res.statusText);
    const file = await res.json();
    const fileJson = JSON.stringify(file);
    if (ui.glyph && file.glyphs[ui.glyph]) S.glyph = ui.glyph;
    setFace(clone(file), { fromFile: true });
    S.fileJson = fileJson;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY(S.faceId)) || "null"); } catch (e) { /* ignore */ }
    if (saved && !q.has("clean")) {
      if (saved.base === fileJson.length + ":" + hash(fileJson)) {
        if (JSON.stringify(saved.face) !== JSON.stringify(file)) { S.face = validateFace(saved.face); S.restored = true; S.ver++; S.sel = { bi: firstBox(), part: null }; invalidate("all"); toast("Restored your edits from this browser (" + new Date(saved.t).toLocaleString() + "). Revert to file is in the header.", null, null, 6000); }
      } else if (JSON.stringify(saved.face) !== JSON.stringify(file)) {
        try { localStorage.setItem(KEY(S.faceId) + ".old", JSON.stringify(saved)); } catch (e) { /* ignore */ }
        toast("The face file changed since your last edits here; the old browser copy was kept aside and the file is loaded.", null, null, 8000);
      }
    }
    // test hooks: ?glyph=O &sel=counter &g=0.02 &hl=g
    if (q.get("glyph") && S.face.glyphs[q.get("glyph")]) S.glyph = q.get("glyph");
    if (q.get("sel")) { const bi = (gj().ops || []).findIndex(([, b]) => b.id === q.get("sel")); if (bi >= 0) S.sel = { bi, part: null }; }
    else S.sel = { bi: firstBox(), part: null };
    for (const [k, v] of q) if (k in S.face.params && Number.isFinite(+v)) S.face.params[k].v = +v;
    if (q.get("hl") && q.get("hl") in S.face.params) S.hl = q.get("hl");
    S.ver++; invalidate("all");
  } catch (e) {
    S.face = null; invalidate("all");
    toast(`Could not fetch ${id}.json (${e.message}). Use Load…`, null, null, 8000);
  }
  updateButtons();
  window.glyphlab = { S, app, G, undo, redo, selectGlyph, setHl, select, openCornerBind, openEdgeBind, change, renameDialog };   // for the browser checks
}
boot();
