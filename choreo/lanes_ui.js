// The extra tracks of the choreo editor's timeline: annotation tracks (labelled points and ranges), loupe tracks (a magnified window with its own scrub
// strip), clips (named time ranges), folders, and the four views (Timeline, Tracks, Clip, Clips). The model and every rule are in lanes_core.js, the menus
// (data and what each item does) in lanes_menu.js, the menu renderer in ctxmenu.js. app.js only hands over a `host` (see init) and calls the hooks:
//   rows() / owns(who) / heightOf(who) / drawRow() / decor()   the rows drawLanes lays out between the marks row and the fixture rows
//   down / move / up / dbl / wheel                             the pointer on the lanes canvas;  rulerDown / rulerMove / rulerUp / rulerDraw   on the ruler
//   viewWindow()   [start, seconds] when a view fixes the time window (the Clip view), else null
//   restore(text) / sync() / frame()   history and persistence
import * as L from "./lanes_core.js";
import * as LM from "./lanes_menu.js";
import * as CM from "./ctxmenu.js";

const SEL = "#ffd832", SNAP = "#8fb3ff";
const VIEWS = [["timeline", "Timeline"], ["tracks", "Tracks"], ["clip", "Clip"], ["clips", "Clips"]];
export const KEYS = [
  { keys: "Right-click", does: "a track's label or empty space: add annotation / loupe tracks, clips, folders, templates, scope", scope: "timeline" },
  { keys: "Double-click", does: "empty space on an annotation track adds an annotation and opens its text; a loupe label toggles follow / pin", scope: "timeline" },
  { keys: "Drag", does: "an annotation moves (Alt: no snap); its edges resize; the grip reorders a track; the bottom edge sets its height", scope: "timeline" },
  { keys: "Ctrl+wheel / Shift+wheel", does: "on a loupe: change its span / pan a pinned window (in the Clip view: zoom / pan the clip)", scope: "timeline" },
  { keys: "Delete", does: "delete the selected annotations", scope: "timeline" },
];

const S = { host: null, doc: L.newDoc(), text: "", docRef: null, view: "timeline", clip: "", sel: new Set(), hover: null, drag: null, hold: {}, rects: [], rowsInfo: [],
  retime: false, cw: null, tabs: null, edit: null, clipBlocks: [], lastHit: null, pressed: false, cur: "" };
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const COLORS = L.COLORS;
const rgbaHex = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const r2 = (x) => Math.round(x * 100) / 100;
const TOUCH = matchMedia("(pointer: coarse)").matches;
const GRIP = TOUCH ? 22 : 14, EDGE = TOUCH ? 16 : 10, FOLDER_H = TOUCH ? 22 : 16, KEY = "xl:";
const rowH = () => Math.round((TOUCH ? 26 : 19) * (S.view === "tracks" ? 1.5 : 1));
const dur = () => (S.host.show() ? S.host.show().duration : 0);

// ---------------------------------------------------------------- the model, its text and history
function store(text) {
  S.text = text;
  const d = S.host.getDoc();
  if (d) d.lanes = L.isEmpty(S.doc) ? "" : text;
  S.host.keep();
}
function setDoc(next) { S.doc = next; S.host.dirty(); syncTabs(); }
function commit(label, next, before = S.text) {              // one history step
  const after = L.dumps(next);
  setDoc(next);
  if (before === after) return false;
  S.host.history().push(label, { ln: before }, { ln: after });
  store(after);
  S.host.histButtons();
  S.host.announce(label);
  return true;
}
export function restore(text) {
  try { S.doc = L.loads(text); } catch { return; }
  store(text);
  for (const id of [...S.sel]) if (!L.findAnnotation(S.doc, id)) S.sel.delete(id);
  if (S.clip && !L.findClip(S.doc, S.clip)) { S.clip = ""; if (S.view === "clip") setView("timeline"); }
  S.host.dirty(); syncTabs();
}
export function sync() {                                      // another marks doc (a show, a loaded file): read its lanes line
  const d = S.host.getDoc();
  if (!d || d === S.docRef) return;
  S.docRef = d; S.sel.clear(); S.drag = null; S.hold = {}; S.clip = ""; S.cw = null;
  try { S.doc = d.lanes ? L.loads(d.lanes) : L.newDoc(); } catch { S.doc = L.newDoc(); S.host.status("the tracks block of this marks file could not be read; starting empty"); }
  S.text = d.lanes ? L.dumps(S.doc) : "";
  if (S.view === "clip") setView("timeline");
  syncTabs();
}
export function frame() { sync(); }
export const doc = () => S.doc;

// ---------------------------------------------------------------- views and tabs
export function setView(v, clip = null) {
  if (clip !== null) S.clip = clip;
  if (v === "clip" && !L.findClip(S.doc, S.clip)) S.clip = S.doc.clips.length ? S.doc.clips[0].id : "";
  S.view = v; S.cw = null; S.sel.clear(); S.drag = null;
  document.body.classList.toggle("ln-full", v === "tracks");
  document.body.classList.toggle("ln-clips", v === "clips");
  S.host.dirty(); syncTabs();
  S.host.announce(VIEWS.find((x) => x[0] === v)[1] + " view");
}
export const view = () => S.view;
function scopeNow() { return S.view === "clip" && L.findClip(S.doc, S.clip) ? "clip:" + S.clip : "global"; }
function buildTabs() {
  const h = S.host, bar = document.createElement("div");
  bar.id = "lanetabs"; bar.setAttribute("role", "tablist"); bar.setAttribute("aria-label", "timeline views");
  for (const [k, name] of VIEWS) {
    const b = document.createElement("button");
    b.type = "button"; b.setAttribute("role", "tab"); b.dataset.view = k; b.textContent = name;
    b.dataset.tip = { timeline: "The timeline as it is, with the global extra tracks", tracks: "The tracks as a full-height view with bigger rows",
      clip: "One clip: its time range fills the timeline; shows global tracks and the clip's own", clips: "Every clip as a block: reorder, resize, move tracks between them" }[k];
    b.onclick = () => setView(k);
    bar.append(b);
    if (k === "clip") {
      const sel = document.createElement("select");
      sel.id = "clippick"; sel.setAttribute("aria-label", "clip"); sel.onchange = () => setView("clip", sel.value);
      bar.append(sel);
    }
  }
  const add = document.createElement("button");
  add.type = "button"; add.id = "addtrack"; add.textContent = "+ track"; add.dataset.tip = "Add an annotation or loupe track, a clip, or a track from a template"; add.setAttribute("aria-haspopup", "menu");
  add.onclick = () => { const r = add.getBoundingClientRect(); openMenu({ kind: "empty", above: curLane() }, r.left, r.bottom + 2, scopeNow()); };
  const sp = document.createElement("span"); sp.className = "sp";
  const info = document.createElement("span"); info.id = "laneinfo";
  bar.append(sp, info, add);
  const st = document.createElement("style");
  st.textContent = `#lanetabs{display:flex;gap:2px;align-items:center;padding:2px 8px;border-top:1px solid #252a35;background:#0f121a;flex:none}
#lanetabs[hidden]{display:none}#lanetabs .sp{flex:1}#lanetabs button,#lanetabs select{padding:1px 10px;font-size:12px;border-radius:4px 4px 0 0}
#lanetabs button[aria-selected=true]{background:#35538f;border-color:#6d93e0}#lanetabs select{margin-right:4px;max-width:140px;padding:1px 4px}
#lanetabs #laneinfo{font-size:11px;color:#8b93a3;margin-right:8px}#lanetabs #addtrack{border-radius:4px}
body.ln-full footer{position:fixed;inset:0;z-index:15;background:#0b0c10}
body.ln-clips #ruler{display:none}body.ln-clips #lanesbox{overflow-y:auto}body.ln-full #lanesbox{display:block !important;flex:1 !important;height:auto !important}body.ln-full #tracksbox{display:none !important}
.ln-edit{position:fixed;z-index:60;background:#12161f;color:#e6e9ef;border:1px solid #8fb3ff;border-radius:3px;padding:2px 6px;font:12px system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.5)}
@media (pointer:coarse){#lanetabs button,#lanetabs select{min-height:34px}.ln-edit{font-size:16px;min-height:34px}}`;
  document.head.append(st);
  h.lanesBox.parentNode.insertBefore(bar, h.lanesBox);
  S.tabs = bar;
}
function syncTabs() {
  const bar = S.tabs;
  if (!bar) return;
  const pick = bar.querySelector("#clippick"), want = JSON.stringify(S.doc.clips.map((c) => [c.id, c.name]));
  if (pick.dataset.sig !== want) {
    pick.dataset.sig = want;
    pick.replaceChildren(...S.doc.clips.map((c) => { const o = document.createElement("option"); o.value = c.id; o.textContent = c.name; return o; }));
  }
  pick.value = S.clip || "";
  pick.hidden = !S.doc.clips.length || S.view !== "clip";
  for (const b of bar.querySelectorAll("[role=tab]")) b.setAttribute("aria-selected", String(b.dataset.view === S.view));
  const n = S.doc.lanes.length, c = S.doc.clips.length;
  bar.querySelector("#laneinfo").textContent = n || c ? `${n} track${n === 1 ? "" : "s"}, ${c} clip${c === 1 ? "" : "s"}` : "";
}

// ---------------------------------------------------------------- which rows, how tall
function visibleLanes() {
  const ids = L.lanesInView(S.doc, { kind: S.view === "tracks" ? "tracks" : S.view, clip: S.clip }), out = [];
  const by = new Map(S.doc.lanes.map((l) => [l.id, l]));
  let lastFolder = "";
  for (const id of ids) {
    const l = by.get(id), f = l.folder && L.findFolder(S.doc, l.folder);
    if (f && f.folder.collapsed) { if (lastFolder !== l.folder) { out.push({ folder: f.folder }); lastFolder = l.folder; } continue; }
    if (f && lastFolder !== l.folder) out.push({ folder: f.folder });
    lastFolder = l.folder;
    out.push({ lane: l });
  }
  return out;
}
export function rows() {                                       // entries for drawLanes: [label, who, hidden, color, ref]
  if (S.view === "clips") return [];
  return visibleLanes().map((e) => ["", KEY + (e.lane ? "L:" + e.lane.id : "F:" + e.folder.id), false, [1, 1, 1], null]);
}
export const owns = (who) => typeof who === "string" && who.startsWith(KEY);
export function heightOf(who) {
  const [k, id] = who.slice(3).split(":");
  if (k === "F") return FOLDER_H;
  const l = L.findLane(S.doc, id);
  if (!l) return FOLDER_H;
  return l.lane.collapsed ? FOLDER_H : rowH() * l.lane.h;
}

// ---------------------------------------------------------------- geometry
function geo() {
  const h = S.host, [start, seconds] = h.span(), W = h.lanes.clientWidth, Lb = h.LABEL;
  return { start, seconds, W, L: Lb, px: (t) => Lb + (t - start) / seconds * (W - Lb), time: (x) => start + (x - Lb) / (W - Lb) * seconds, perPx: seconds / Math.max(1, W - Lb) };
}
function winOf(lane) { return S.hold[lane.id] || L.windowOf(lane, S.host.app.t, dur()); }
function loupeGeo(lane) {
  const [ws, wsec] = winOf(lane), W = S.host.lanes.clientWidth, Lb = S.host.LABEL;
  return { ws, wsec, px: (t) => Lb + (t - ws) / wsec * (W - Lb), time: (x) => ws + (x - Lb) / (W - Lb) * wsec, perPx: wsec / Math.max(1, W - Lb) };
}
const beatLen = (t) => { const s = S.host.show(); return s ? s.timeOfBar(s.bar(t) + 0.25) - t : 0.5; };
const gridFor = (seconds) => { const s = S.host.show(); return seconds * s.bpm / 240 <= 8 ? "beat" : "bar"; };
function snapT(t, e, seconds, perPx, ignore = null) {
  if (e && e.altKey) return { t, by: null };
  const s = S.host.show(), edges = [S.host.app.t, 0, s.duration];
  for (const l of S.doc.lanes) if (l.kind === "annotation") for (const a of l.annotations) if (a.id !== ignore) edges.push(a.t0, a.t1);
  return L.snapTime(t, s.clock(), gridFor(seconds), edges, 6 * perPx);
}
const stripH = (h) => clamp(Math.round(h * 0.36), 11, 17);

// ---------------------------------------------------------------- drawing: tracks
const packCache = new WeakMap();
function packLane(lane) {                                      // annotations into sub-rows (greedy by start)
  const hit = packCache.get(lane);
  if (hit) return hit;
  const ends = [], out = [], n = lane.h;
  for (const a of lane.annotations) {
    let k = ends.findIndex((e) => a.t0 >= e - 1e-6);
    if (k < 0) k = ends.length < n ? ends.push(0) - 1 : ends.indexOf(Math.min(...ends));
    ends[k] = Math.max(ends[k], a.t1 > a.t0 ? a.t1 : a.t0 + 0.0001);
    out.push([a, k]);
  }
  packCache.set(lane, out);
  return out;
}
function textIn(g, text, x, y, maxW) {
  g.save(); g.beginPath(); g.rect(x, y - 14, Math.max(0, maxW), 20); g.clip(); g.fillText(text, x, y); g.restore();
}
function drawAnnotations(g, lane, y, h, geo, items, colorHex, ctx) {
  const rh = rowH(), W = ctx.width;
  g.font = "11px system-ui, sans-serif";
  for (const [a, k] of items) {
    if (a.t1 < geo.ws - 1e-9 || a.t0 > geo.ws + geo.wsec) continue;
    const yy = y + k * rh, on = S.sel.has(a.id), hot = S.hover && S.hover.id === a.id, x0 = geo.px(a.t0), x1 = geo.px(a.t1);
    if (yy + rh > y + h + 1) continue;
    if (a.t1 > a.t0) {
      const bx0 = Math.max(x0, S.host.LABEL - 6), bw = Math.max(6, x1 - x0);
      g.fillStyle = rgbaHex(colorHex, on ? 0.85 : hot ? 0.65 : 0.5); g.fillRect(x0, yy + 1, bw, rh - 2);
      g.strokeStyle = on ? SEL : hot ? "rgba(255,255,255,.8)" : rgbaHex(colorHex, 1); g.lineWidth = on ? 1.8 : 1; g.strokeRect(x0 + .5, yy + 1.5, bw - 1, rh - 3);
      g.fillStyle = "rgba(255,255,255,.96)"; textIn(g, a.text || "(empty)", Math.max(x0, S.host.LABEL) + (hot || on ? 9 : 4), yy + rh - 6, Math.min(x0 + bw, W) - Math.max(x0, S.host.LABEL) - 6);
      if (on || hot) {                                           // handles: the edges and a body grip
        g.fillStyle = on ? SEL : "rgba(255,255,255,.85)";
        g.fillRect(x0, yy + 3, 3, rh - 6); g.fillRect(x0 + bw - 3, yy + 3, 3, rh - 6);
        if (bw > 40) for (const d of [-3, 0, 3]) g.fillRect(x0 + 5, yy + rh / 2 + d - .5, 2, 1.5);
      }
      ctx.rects.push({ k: "ann", id: a.id, lane: lane.id, x0, x1: x0 + bw, y0: yy, y1: yy + rh, range: true, geo });
    } else {
      const cy = yy + rh / 2, r = rh * 0.32;
      g.beginPath(); g.moveTo(x0, cy - r); g.lineTo(x0 + r, cy); g.lineTo(x0, cy + r); g.lineTo(x0 - r, cy); g.closePath();
      g.fillStyle = rgbaHex(colorHex, on ? 1 : 0.8); g.fill();
      g.strokeStyle = on ? SEL : hot ? "#fff" : "rgba(0,0,0,.5)"; g.lineWidth = on ? 2 : 1; g.stroke();
      g.fillStyle = "rgba(255,255,255,.92)";
      const tw = Math.min(150, g.measureText(a.text || "(empty)").width + 2);
      textIn(g, a.text || "(empty)", x0 + r + 3, yy + rh - 6, tw);
      ctx.rects.push({ k: "ann", id: a.id, lane: lane.id, x0: x0 - r - 2, x1: x0 + r + 3 + tw, y0: yy, y1: yy + rh, range: false, geo, px0: x0 });
    }
  }
}
function drawLoupe(g, lane, y, h, ctx) {
  const lg = loupeGeo(lane), W = ctx.width, Lb = S.host.LABEL, sh = stripH(h), s = S.host.show(), hostDoc = S.host.getDoc();
  const col = "#8fb3ff";
  g.fillStyle = "rgba(143,179,255,.05)"; g.fillRect(Lb, y, W - Lb, h);
  g.fillStyle = "#0f121a"; g.fillRect(Lb, y, W - Lb, sh);
  g.fillStyle = "rgba(143,179,255,.45)"; g.fillRect(Lb, y + sh, W - Lb, 1);
  g.save(); g.beginPath(); g.rect(Lb, y, W - Lb, h); g.clip();
  g.font = "10px system-ui, sans-serif";
  // the strip: bars, beats, labels at the zoomed scale
  const barPx = (W - Lb) / (lg.wsec * s.bpm / 240);
  for (let b = Math.floor(s.bar(lg.ws)); b <= Math.ceil(s.bar(lg.ws + lg.wsec)); b++) {
    const x = Math.round(lg.px(s.timeOfBar(b))), major = (b - 1) % 4 === 0;
    g.fillStyle = `rgba(255,255,255,${major ? .55 : .35})`; g.fillRect(x, y + (major ? 1 : 3), 1, sh - (major ? 1 : 3));
    g.fillStyle = "rgba(255,255,255,.12)"; g.fillRect(x, y + sh, 1, h - sh);
    if (barPx >= 36) {
      for (let k = 1; k < 4; k++) {
        const bx = Math.round(lg.px(s.timeOfBar(b + k / 4)));
        g.fillStyle = "rgba(255,255,255,.28)"; g.fillRect(bx, y + sh - 5, 1, 5);
        if (barPx >= 120) { g.fillStyle = "rgba(255,255,255,.45)"; g.fillText(`${b}.${k + 1}`, bx + 2, y + sh - 2); }
      }
    }
    if (barPx >= 14 || major) { g.fillStyle = "rgba(255,255,255,.85)"; g.fillText(String(b), x + 3, y + 9); }
  }
  // the content of its source
  const rh = Math.max(7, Math.min(12, Math.floor((h - sh - 3) / 2))), nrows = Math.max(1, Math.floor((h - sh - 2) / rh)), y0 = y + sh + 2;
  const ends = [], lay = (t0, t1) => { let k = ends.findIndex((e) => t0 >= e - 1e-6); if (k < 0) k = ends.length < nrows ? ends.push(0) - 1 : ends.indexOf(Math.min(...ends)); ends[k] = Math.max(ends[k], t1 + 0.0001); return k; };
  const win0 = lg.ws, win1 = lg.ws + lg.wsec, src = lane.src;
  const box = (t0, t1, c, text, k) => {
    const x0 = lg.px(t0), x1 = Math.max(lg.px(t1), x0 + 2), yy = y0 + k * rh;
    g.fillStyle = c; g.fillRect(x0, yy, x1 - x0, rh - 1);
    if (text && x1 - x0 > 16) { g.fillStyle = "rgba(255,255,255,.95)"; textIn(g, text, Math.max(x0, Lb) + 2, yy + rh - 2.5, x1 - Math.max(x0, Lb) - 3); }
  };
  const diamond = (t, c, k) => { const x = lg.px(t), cy = y0 + k * rh + rh / 2, r = rh / 2; g.beginPath(); g.moveTo(x, cy - r); g.lineTo(x + r, cy); g.lineTo(x, cy + r); g.lineTo(x - r, cy); g.closePath(); g.fillStyle = c; g.fill(); };
  if (src === "all") for (const x of s.sections) { const a = s.timeOfBar(x.bar0), b = s.timeOfBar(x.bar1); if (b >= win0 && a <= win1) box(a, b, "rgba(153,153,178,.3)", x.name, 0); }
  if (src === "all") {
    const evs = s.events.filter((e) => e.t1 >= win0 && e.t0 <= win1 && !(e.who && e.who.length));
    for (const e of evs.sort((a, b) => a.t0 - b.t0)) { const c = S.host.laneColor(e.lane); box(e.t0, e.t1, S.host.rgba(c, .5), e.name, nrows > 1 ? 1 + lay(e.t0, e.t1) % (nrows - 1) : 0); }
  }
  if (src === "all" || src === "marks") {
    ends.length = 0;
    for (const c of hostDoc.cues || []) { const t0 = s.timeOfBar(c.bar0), t1 = s.timeOfBar(c.bar1); if (t1 >= win0 && t0 <= win1) box(t0, t1, "rgba(140,204,255,.5)", `${c.who} ${c.category}`, lay(t0, t1)); }
    for (const k of [...(hostDoc.joints || []), ...(hostDoc.paths || [])]) if (k.t >= win0 && k.t <= win1) diamond(k.t, k.joint !== undefined ? "rgba(255,217,51,.9)" : "rgba(255,115,230,.9)", nrows - 1);
  }
  if (src === "all" || src === "annotations") {
    ends.length = 0;
    for (const l of S.doc.lanes) if (l.kind === "annotation" && (l.scope === "global" || l.scope === lane.scope)) for (const a of l.annotations) {
      if (a.t1 < win0 || a.t0 > win1) continue;
      const c = COLORS[l.color], k = lay(a.t0, a.t1), on = S.sel.has(a.id);
      if (a.t1 > a.t0) box(a.t0, a.t1, rgbaHex(c, on ? .9 : .6), a.text, k); else diamond(a.t0, rgbaHex(c, .95), k);
      const x0 = lg.px(a.t0), x1 = Math.max(lg.px(a.t1), x0 + 6);
      ctx.rects.push({ k: "ann", id: a.id, lane: l.id, x0: x0 - 4, x1: x1 + 4, y0: y0 + k * rh, y1: y0 + (k + 1) * rh, range: a.t1 > a.t0, geo: { ws: lg.ws, wsec: lg.wsec, px: lg.px, time: lg.time, perPx: lg.perPx }, loupe: lane.id });
    }
  }
  // the playhead; a pinned window names its ends
  const hx = lg.px(S.host.app.t);
  if (hx >= Lb - 1 && hx <= W + 1) { g.fillStyle = SEL; g.fillRect(Math.round(hx) - 1, y, 2, h); g.beginPath(); g.moveTo(hx - 4, y + sh - 6); g.lineTo(hx + 4, y + sh - 6); g.lineTo(hx, y + sh); g.fill(); }
  if (lane.mode === "pin") {
    g.fillStyle = "rgba(15,18,26,.85)"; g.font = "10px system-ui, sans-serif";
    const a = `${mmss(lg.ws)}`, b = `${mmss(lg.ws + lg.wsec)}`;
    g.fillRect(Lb, y + sh + 1, g.measureText(a).width + 6, 11); g.fillRect(W - g.measureText(b).width - 6, y + sh + 1, g.measureText(b).width + 6, 11);
    g.fillStyle = col; g.fillText(a, Lb + 3, y + sh + 10); g.fillText(b, W - g.measureText(b).width - 3, y + sh + 10);
  }
  g.restore();
  ctx.rects.push({ k: "strip", lane: lane.id, x0: Lb, x1: W, y0: y, y1: y + sh }, { k: "loupebody", lane: lane.id, x0: Lb, x1: W, y0: y + sh, y1: y + h });
}
export function drawRow(g, who, y, h, ctx) {                    // ctx = { width, start, seconds, px }
  const [k, id] = who.slice(3).split(":");
  const info = { who, kind: k, id, y, h };
  S.rowsInfo.push(info);
  if (k === "F") return;
  const f = L.findLane(S.doc, id);
  if (!f) return;
  const lane = f.lane, W = ctx.width, Lb = S.host.LABEL;
  g.fillStyle = "rgba(255,255,255,.12)"; g.fillRect(Lb, y, W - Lb, 1);
  if (lane.collapsed) { g.fillStyle = "rgba(255,255,255,.04)"; g.fillRect(Lb, y, W - Lb, h); return; }
  const rects = ctx.rects = S.rects;
  if (lane.kind === "annotation") {
    g.fillStyle = rgbaHex(COLORS[lane.color], 0.07); g.fillRect(Lb, y + 1, W - Lb, h - 1);
    g.save(); g.beginPath(); g.rect(Lb, y, W - Lb, h); g.clip();
    const geoNow = { ws: ctx.start, wsec: ctx.seconds, px: ctx.px, time: (x) => ctx.start + (x - Lb) / (W - Lb) * ctx.seconds, perPx: ctx.seconds / Math.max(1, W - Lb) };
    drawAnnotations(g, lane, y, h, geoNow, packLane(lane), COLORS[lane.color], { width: W, rects });
    if (!lane.annotations.length) { g.font = "11px system-ui, sans-serif"; g.fillStyle = "rgba(255,255,255,.28)"; g.fillText("double-click to add an annotation; right-click for more", Lb + 10, y + rowH() - 6); }
    g.restore();
    rects.push({ k: "slot", lane: lane.id, x0: Lb, x1: W, y0: y, y1: y + h, geo: geoNow });
  } else drawLoupe(g, lane, y, h, { width: W, rects });
}
// the label column of every row of ours, drawn after the main label pass
export function decor(g, width) {
  const Lb = S.host.LABEL;
  g.font = "12px system-ui, sans-serif";
  for (const r of S.rowsInfo) {
    if (r.kind === "F") {
      const f = L.findFolder(S.doc, r.id);
      if (!f) continue;
      g.fillStyle = "rgba(255,255,255,.07)"; g.fillRect(0, r.y, width, r.h);
      g.fillStyle = "rgba(255,255,255,.75)"; g.beginPath();
      if (f.folder.collapsed) { g.moveTo(8, r.y + 4); g.lineTo(8, r.y + r.h - 4); g.lineTo(14, r.y + r.h / 2); } else { g.moveTo(6, r.y + 5); g.lineTo(14, r.y + 5); g.lineTo(10, r.y + r.h - 4); }
      g.fill();
      g.fillText(f.folder.name, 20, r.y + r.h - 4);
      const n = S.doc.lanes.filter((l) => l.folder === r.id).length;
      g.fillStyle = "rgba(255,255,255,.4)"; g.fillText(`${n}`, Lb - 20, r.y + r.h - 4);
      S.rects.push({ k: "folder", id: r.id, x0: 0, x1: Lb, y0: r.y, y1: r.y + r.h });
      continue;
    }
    const f = L.findLane(S.doc, r.id);
    if (!f) continue;
    const lane = f.lane, hot = S.hover && S.hover.k === "label" && S.hover.id === lane.id, col = lane.kind === "annotation" ? COLORS[lane.color] : "#8fb3ff", indent = lane.folder ? 6 : 0;
    g.fillStyle = "#12151d"; g.fillRect(0, r.y, Lb - 2, r.h);
    g.fillStyle = rgbaHex(col, hot ? 0.3 : 0.18); g.fillRect(0, r.y, Lb - 2, r.h);
    if (S.cur === lane.id) { g.strokeStyle = "rgba(143,179,255,.75)"; g.lineWidth = 1; g.strokeRect(0.5, r.y + 0.5, Lb - 3, r.h - 1); }
    g.fillStyle = col; g.fillRect(0, r.y, 3, r.h);
    if (lane.folder) { g.fillStyle = "rgba(255,255,255,.2)"; g.fillRect(3, r.y, 2, r.h); }
    g.fillStyle = hot ? "rgba(255,255,255,.9)" : "rgba(255,255,255,.45)";                 // the grip: reorder
    for (const dy of [-4, 0, 4]) for (const dx of [0, 4]) g.fillRect(6 + indent + dx, r.y + Math.min(r.h, 19) / 2 + dy - 1, 2, 2);
    g.fillStyle = "rgba(255,255,255,.92)";
    const tag = lane.kind === "loupe" ? (lane.mode === "pin" ? " (pin)" : " (follow)") : "";
    textIn(g, lane.name + tag, 18 + indent, r.y + (lane.collapsed ? r.h - 4 : 14), Lb - 22 - indent);
    if (!lane.collapsed) {
      const sub = lane.kind === "loupe" ? `loupe ${r2(lane.span)} s` : `${lane.annotations.length} annotation${lane.annotations.length === 1 ? "" : "s"}`;
      g.font = "10px system-ui, sans-serif"; g.fillStyle = "rgba(255,255,255,.4)"; if (r.h >= 30) textIn(g, sub + (lane.scope !== "global" ? " , " + (L.findClip(S.doc, L.clipOfScope(lane.scope)) || { clip: { name: "?" } }).clip.name : ""), 18 + indent, r.y + 28, Lb - 22);
      g.font = "12px system-ui, sans-serif";
      g.fillStyle = hot ? "#8fb3ff" : "rgba(255,255,255,.18)"; g.fillRect(8, r.y + r.h - 3, Lb - 18, 2);              // the edge: resize
    }
    S.rects.push({ k: "label", lane: lane.id, id: lane.id, x0: 0, x1: Lb, y0: r.y, y1: r.y + r.h }, { k: "grip", lane: lane.id, x0: 0, x1: GRIP, y0: r.y, y1: r.y + r.h - 5 },
      { k: "edge", lane: lane.id, x0: 0, x1: Lb, y0: r.y + r.h - 5, y1: r.y + r.h });
  }
  if (S.drag && S.drag.kind === "reorder" && S.drag.drop !== undefined) {                               // the drop line
    g.fillStyle = SNAP; g.fillRect(0, S.drag.dropY - 1, width, 2);
  }
  if (S.view === "clips") return;
}
export function beginFrame() { S.rects = []; S.rowsInfo = []; }

// ---------------------------------------------------------------- the main ruler: clip bars and loupe windows
function visibleLoupes() { return visibleLanes().filter((e) => e.lane && e.lane.kind === "loupe").map((e) => e.lane); }
export function rulerDraw(g, px, RULER, width) {
  const h = S.host, Lb = h.LABEL, s = h.show();
  S.rulerRects = [];
  if (S.view === "clips") return;
  g.font = "bold 8px system-ui, sans-serif";
  for (const c of S.doc.clips) {                                   // thin bars labelled by name: drag to move, edges to resize
    const x0 = px(c.t0), x1 = px(c.t1);
    if (x1 < Lb || x0 > width) continue;
    const a = Math.max(x0, Lb), hot = S.hover && S.hover.k === "rclip" && S.hover.id === c.id, on = S.view === "clip" && S.clip === c.id;
    g.fillStyle = rgbaHex(COLORS[c.color], hot || on ? 0.95 : 0.7); g.fillRect(a, 0, Math.max(2, x1 - a), 7);
    if (x1 - a > 34) { g.fillStyle = "rgba(0,0,0,.85)"; textIn(g, c.name, a + 3, 6.2, x1 - a - 4); }
    if (hot || on) { g.fillStyle = "#fff"; g.fillRect(x0, 0, 2, 7); g.fillRect(x1 - 2, 0, 2, 7); }
    S.rulerRects.push({ k: "rclip", id: c.id, x0: a, x1: Math.max(a + 3, x1), y0: 0, y1: 8, ex0: x0, ex1: x1 });
  }
  for (const lane of visibleLoupes()) {                            // a band where the loupe's window sits
    const [ws, wsec] = winOf(lane), x0 = px(ws), x1 = px(ws + wsec), a = Math.max(x0, Lb), b = Math.min(x1, width);
    if (b < Lb || a > width) continue;
    const hot = S.hover && S.hover.k === "rloupe" && S.hover.id === lane.id;
    g.fillStyle = hot ? "rgba(143,179,255,.38)" : "rgba(143,179,255,.22)"; g.fillRect(a, RULER - 9, Math.max(2, b - a), 8);
    g.strokeStyle = "rgba(143,179,255,.9)"; g.lineWidth = 1; g.strokeRect(a + .5, RULER - 8.5, Math.max(2, b - a) - 1, 7);
    g.fillStyle = "rgba(143,179,255,.95)"; g.fillRect(x0, RULER - 10, 3, 9); g.fillRect(x1 - 3, RULER - 10, 3, 9);
    if (b - a > 60) { g.font = "8px system-ui, sans-serif"; g.fillStyle = "rgba(255,255,255,.9)"; textIn(g, lane.name, a + 6, RULER - 2.5, b - a - 12); g.font = "bold 8px system-ui, sans-serif"; }
    S.rulerRects.push({ k: "rloupe", id: lane.id, x0: a, x1: Math.max(a + 3, b), y0: RULER - 11, y1: RULER, ex0: x0, ex1: x1 });
  }
  void s;
}
function rulerHit(e) {
  const r = S.host.ruler.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, E = TOUCH ? 14 : 6;
  for (const k of (S.rulerRects || []).slice().reverse()) {
    if (y < k.y0 || y > k.y1) continue;
    if (x >= k.x0 - E && x <= k.x1 + E) {
      const zone = Math.abs(x - k.ex0) < E && k.x1 - k.x0 > 2 * E ? "start" : Math.abs(x - k.ex1) < E && k.x1 - k.x0 > 2 * E ? "end" : "body";
      return { ...k, zone, x, y };
    }
  }
  return null;
}
export function rulerHover(e) {
  const h = rulerHit(e), key = h ? h.k + h.id + h.zone : "";
  if (key !== (S.hover ? S.hover.key : "")) { S.hover = h ? { ...h, key } : null; S.host.dirty(); }
  S.host.ruler.style.cursor = h ? (h.zone === "body" ? "grab" : "col-resize") : "";
}
export function rulerDown(e) {
  if (!S.host.show() || e.button > 0) return false;
  const h = rulerHit(e);
  if (!h) return false;
  const g = geo(), t = g.time(h.x);
  S.host.stop();
  S.host.ruler.setPointerCapture?.(e.pointerId);
  if (h.k === "rclip") { const c = L.findClip(S.doc, h.id).clip; S.drag = { kind: "rclip", id: h.id, zone: h.zone, t, t0: c.t0, t1: c.t1, before: S.text, start: g.start, pid: e.pointerId, moved: false, g }; }
  else { const lane = L.findLane(S.doc, h.id).lane, w = winOf(lane); S.drag = { kind: "rloupe", id: h.id, zone: h.zone, t, ws: w[0], wsec: w[1], before: S.text, pid: e.pointerId, moved: false, g }; S.hold[h.id] = [w[0], w[1]]; }
  S.host.ui.scrubStart = g.start;
  return true;
}
export function rulerMove(e) {
  const d = S.drag;
  if (!d || (d.kind !== "rclip" && d.kind !== "rloupe") || d.pid !== e.pointerId) { if (!d) rulerHover(e); return !!d && (d.kind === "rclip" || d.kind === "rloupe"); }
  const r = S.host.ruler.getBoundingClientRect(), t = d.g.time(e.clientX - r.left), dt = t - d.t, D = dur();
  d.moved = true;
  if (d.kind === "rclip") {
    const f = (v) => snapT(v, e, d.g.seconds, d.g.perPx).t;
    let next = S.doc;
    if (d.zone === "body") { const t0 = f(d.t0 + dt); next = L.moveClip(S.doc, d.id, t0 - d.t0, D); }
    else if (d.zone === "start") next = L.resizeClip(S.doc, d.id, "start", f(d.t0 + dt), D);
    else next = L.resizeClip(S.doc, d.id, "end", f(d.t1 + dt), D);
    S.drag.live = next; S.host.dirty(); applyLive(L.findClip(next, d.id) ? next : S.doc);
  } else {
    const lane = L.findLane(S.doc, d.id).lane;
    if (lane.mode !== "pin" && d.zone === "body") return true;                 // a follow window cannot be dragged: it follows
    let next;
    if (d.zone === "body") next = L.setLoupe(S.doc, d.id, { mode: "pin", t0: snapT(d.ws + dt, e, d.g.seconds, d.g.perPx).t }, D);
    else if (d.zone === "end") next = L.setLoupe(S.doc, d.id, { span: Math.max(1, d.wsec + dt) }, D);
    else { const t0 = Math.min(d.ws + d.wsec - 1, d.ws + dt); next = L.setLoupe(S.doc, d.id, { mode: "pin", t0, span: d.ws + d.wsec - t0 }, D); }
    applyLive(next); const l2 = L.findLane(next, d.id).lane; S.hold[d.id] = L.windowOf(l2, S.host.app.t, D);
  }
  return true;
}
function applyLive(next) { S.doc = next; S.host.dirty(); }
export function rulerUp(e) {
  const d = S.drag;
  if (!d || (d.kind !== "rclip" && d.kind !== "rloupe") || d.pid !== e.pointerId) return false;
  S.drag = null; S.host.ui.scrubStart = null; delete S.hold[d.id];
  if (d.moved) { const next = S.doc; S.doc = L.loads(d.before || L.dumps(L.newDoc())); commit(d.kind === "rclip" ? (d.zone === "body" ? "move clip" : "resize clip") : (d.zone === "body" ? "move loupe window" : "resize loupe window"), next, d.before); }
  else if (d.kind === "rclip") setView("clip", d.id);
  S.host.dirty();
  return true;
}

// ---------------------------------------------------------------- the pointer on the lanes canvas
const pt = (e) => { const r = S.host.lanes.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
function hitAt(x, y) {
  let best = null;
  for (let k = S.rects.length - 1; k >= 0; k--) {
    const r = S.rects[k];
    if (x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1) {
      if (r.k !== "slot" && r.k !== "strip" && r.k !== "loupebody" && r.k !== "cblock") return r;
      best = best || r;
    }
  }
  return best;
}
function annZone(r, x) {
  if (!r.range) return "body";
  const w = r.x1 - r.x0, E = Math.min(EDGE, w / 3);
  return x - r.x0 < E ? "start" : r.x1 - x < E ? "end" : "body";
}
function openEditor(x, y, w, value, onDone, title = "") {
  closeEditor();
  const inp = document.createElement("input");
  inp.type = "text"; inp.className = "ln-edit"; inp.value = value; inp.maxLength = 240; inp.setAttribute("aria-label", title || "edit");
  inp.style.left = clamp(x, 4, innerWidth - w - 4) + "px"; inp.style.top = clamp(y, 4, innerHeight - 40) + "px"; inp.style.width = w + "px";
  let done = false;
  const finish = (ok) => { if (done) return; done = true; const v = inp.value; inp.remove(); S.edit = null; if (ok) onDone(v); S.host.dirty(); };
  inp.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") finish(true); else if (e.key === "Escape") finish(false); });
  inp.addEventListener("blur", () => finish(true));
  document.body.append(inp);
  S.edit = { inp, finish };
  inp.focus(); inp.select();
}
function closeEditor() { if (S.edit) S.edit.finish(false); }
function editAnnotation(id) {
  const f = L.findAnnotation(S.doc, id);
  if (!f) return;
  const r = S.rects.find((q) => q.k === "ann" && q.id === id), c = S.host.lanes.getBoundingClientRect();
  const x = r ? c.left + r.x0 : c.left + S.host.LABEL + 20, y = r ? c.top + r.y1 + 2 : c.top + 30;
  openEditor(x, y, Math.max(220, r ? r.x1 - r.x0 : 220), f.item.text, (v) => commit("edit annotation", L.editAnnotation(S.doc, id, { text: v }, dur())), "annotation text");
}
function renameLaneUi(id) {
  const f = L.findLane(S.doc, id), c = S.host.lanes.getBoundingClientRect(), r = S.rects.find((q) => q.k === "label" && q.lane === id);
  if (!f || !r) return;
  openEditor(c.left + 6, c.top + r.y0 + 2, 200, f.lane.name, (v) => v.trim() && commit(`rename ${f.lane.name}`, L.renameLane(S.doc, id, v)), "track name");
}

export function down(e) {
  if (!S.host.show() || e.button > 0) return false;
  closeEditor();
  if (S.view === "clips") return clipsDown(e);
  const [x, y] = pt(e), r = hitAt(x, y);
  if (r && r.lane) S.cur = r.lane;                                      // the selected track: where "+ track" puts a new one (above it)
  const inRow = S.rowsInfo.some((q) => y >= q.y && y < q.y + q.h);
  if (!r || !inRow) { if (S.sel.size) { S.sel.clear(); S.host.dirty(); } return false; }
  const touch = e.pointerType === "touch";
  S.host.ui.scrubStart = S.host.span()[0];
  const cap = () => { S.host.lanes.setPointerCapture?.(e.pointerId); };
  S.pressed = true;
  const base = { pid: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, before: S.text, touch };
  if (r.k === "grip") { cap(); S.drag = { ...base, kind: "reorder", id: r.lane }; return true; }
  if (r.k === "edge") { const f = L.findLane(S.doc, r.lane); cap(); S.drag = { ...base, kind: "height", id: r.lane, h0: f.lane.h, y: y }; return true; }
  if (r.k === "folder") { S.drag = { ...base, kind: "folderclick", id: r.id }; return true; }
  if (r.k === "label") { S.drag = { ...base, kind: "labelclick", id: r.lane }; return true; }
  if (r.k === "strip") { const lane = L.findLane(S.doc, r.lane).lane, lg = loupeGeo(lane); cap(); S.host.stop(); S.hold[lane.id] = [lg.ws, lg.wsec]; S.drag = { ...base, kind: "scrub", id: lane.id, lg }; S.host.seek(lg.time(x)); return true; }
  if (r.k === "ann") {
    const zone = annZone(r, x), a = L.findAnnotation(S.doc, r.id).item;
    if (!S.sel.has(r.id) || !(e.shiftKey || e.ctrlKey)) { if (!(e.shiftKey || e.ctrlKey)) S.sel.clear(); S.sel.add(r.id); }
    else if (e.shiftKey || e.ctrlKey) S.sel.delete(r.id);
    cap(); S.hover = null;
    S.drag = { ...base, kind: "ann", id: r.id, zone, a0: a.t0, a1: a.t1, t: r.geo.time(x), geo: r.geo, lane: r.lane };
    S.host.dirty();
    return true;
  }
  if (r.k === "loupebody") {
    const lane = L.findLane(S.doc, r.lane).lane, lg = loupeGeo(lane);
    S.sel.clear();
    if (lane.mode === "pin") { cap(); S.hold[lane.id] = [lg.ws, lg.wsec]; S.drag = { ...base, kind: "pan", id: lane.id, ws: lg.ws, lg, t: lg.time(x) }; }
    else S.drag = { ...base, kind: "idle" };
    S.host.dirty();
    return true;
  }
  if (r.k === "slot") { S.sel.clear(); cap(); S.drag = { ...base, kind: "slotpress", id: r.lane, geo: r.geo }; S.host.dirty(); return true; }
  return false;
}
export function move(e) {
  const d = S.drag;
  if (!d) { hover(e); return false; }
  if (d.pid !== e.pointerId) return false;
  if (S.view === "clips" && d.clips) return clipsMove(e);
  const [x, y] = pt(e), D = dur();
  if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > (d.touch ? 8 : 3)) d.moved = true;
  if (!d.moved && d.kind !== "scrub") return true;
  if (d.kind === "scrub") { S.host.seek(d.lg.time(x)); return true; }
  if (d.kind === "pan") { const w = d.lg.wsec, t0 = d.ws - (d.lg.time(x) - d.t); const next = L.setLoupe(S.doc, d.id, { mode: "pin", t0 }, D); applyLive(next); S.hold[d.id] = [L.findLane(next, d.id).lane.t0, w]; return true; }
  if (d.kind === "ann") {
    const dtRaw = d.geo.time(x) - d.t;
    let next = S.doc;
    if (d.zone === "body") {
      const t0 = snapT(d.a0 + dtRaw, e, d.geo.wsec, d.geo.perPx, d.id).t;
      const delta = t0 - L.findAnnotation(S.doc, d.id).item.t0;
      for (const id of S.sel.has(d.id) ? S.sel : [d.id]) next = L.moveAnnotation(next, id, delta, D);
    } else if (d.zone === "start") next = L.resizeAnnotation(S.doc, d.id, "start", snapT(d.a0 + dtRaw, e, d.geo.wsec, d.geo.perPx, d.id).t, D);
    else next = L.resizeAnnotation(S.doc, d.id, "end", snapT(d.a1 + dtRaw, e, d.geo.wsec, d.geo.perPx, d.id).t, D);
    S.guide = next === S.doc ? null : (d.zone === "end" ? L.findAnnotation(next, d.id).item.t1 : L.findAnnotation(next, d.id).item.t0);
    applyLive(next);
    return true;
  }
  if (d.kind === "height") {
    const h = clamp(Math.round(d.h0 + (y - d.y) / rowH()), 1, 4);
    applyLive(L.setHeight(S.doc, d.id, h));
    return true;
  }
  if (d.kind === "reorder") {
    const rows = S.rowsInfo.filter((q) => q.kind === "L"), target = rows.find((q) => y >= q.y && y < q.y + q.h) || (y < (rows[0] ? rows[0].y : 0) ? rows[0] : rows[rows.length - 1]);
    if (target) { const before = y < target.y + target.h / 2; d.drop = target.id; d.dropY = before ? target.y : target.y + target.h; d.before = d.before; d.after = !before; }
    S.host.dirty();
    return true;
  }
  return true;
}
export function up(e) {
  const d = S.drag;
  if (!d || d.pid !== e.pointerId || d.kind === "rclip" || d.kind === "rloupe") return false;
  S.drag = null; S.pressed = false; S.host.ui.scrubStart = null; S.guide = null;
  const D = dur();
  if (S.view === "clips" && d.clips) return clipsUp(d, e);
  delete S.hold[d.id];
  const finish = (label) => { const next = S.doc; S.doc = L.loads(d.before || L.dumps(L.newDoc())); commit(label, next, d.before); };
  if (d.kind === "ann" && d.moved) finish(d.zone === "body" ? "move annotation" : "resize annotation");
  else if (d.kind === "height" && d.moved) finish(`height ${L.findLane(S.doc, d.id).lane.name}`);
  else if (d.kind === "pan" && d.moved) finish("move loupe window");
  else if (d.kind === "reorder" && d.moved && d.drop) {
    const to = L.findLane(S.doc, d.drop).index, from = L.findLane(S.doc, d.id).index;
    const idx = d.after ? (from < to ? to : to + 1) : (from < to ? to - 1 : to);
    const next = L.moveLaneTo(S.doc, d.id, clamp(idx, 0, S.doc.lanes.length - 1));
    commit(`reorder ${L.findLane(S.doc, d.id).lane.name}`, next, d.before);
  } else if (d.kind === "folderclick" && !d.moved) commit("toggle folder", L.collapseFolder(S.doc, d.id), d.before);
  else if (d.kind === "slotpress" && !d.moved) { /* a click on empty track space only clears the selection */ }
  S.host.dirty();
  void D;
  return true;
}
export function dbl(e) {
  if (!S.host.show()) return false;
  if (S.view === "clips") return clipsDbl(e);
  const [x, y] = pt(e), r = hitAt(x, y);
  if (!r) return false;
  if (r.k === "ann") { editAnnotation(r.id); return true; }
  if (r.k === "label") { const l = L.findLane(S.doc, r.lane).lane; if (l.kind === "loupe") { const w = winOf(l); commit(`${l.name}: ${l.mode === "pin" ? "follow playhead" : "pin window"}`, L.setLoupe(S.doc, l.id, l.mode === "pin" ? { mode: "follow" } : { mode: "pin", t0: w[0] }, dur())); } else renameLaneUi(l.id); return true; }
  if (r.k === "folder") { const f = L.findFolder(S.doc, r.id); if (f) { const c = S.host.lanes.getBoundingClientRect(); openEditor(c.left + 6, c.top + r.y0, 200, f.folder.name, (v) => v.trim() && commit("rename folder", L.renameFolder(S.doc, r.id, v)), "folder name"); } return true; }
  if (r.k === "slot") {
    const lane = L.findLane(S.doc, r.lane).lane, g = r.geo, t = snapT(g.time(x), e, g.wsec, g.perPx).t;
    const next = L.addAnnotation(S.doc, lane.id, t, t + beatLen(t), "", dur());
    if (commit("add annotation", next)) { S.sel.clear(); S.sel.add("a" + S.doc.seq); S.host.dirty(); requestAnimationFrame(() => requestAnimationFrame(() => editAnnotation("a" + S.doc.seq))); }
    return true;
  }
  if (r.k === "loupebody" || r.k === "strip") return true;
  return false;
}
export function hover(e) {
  if (S.view === "clips") { clipsHover(e); return; }
  const [x, y] = pt(e), r = S.drag ? null : hitAt(x, y);
  let h = null;
  if (r) h = r.k === "ann" ? { k: "ann", id: r.id, zone: annZone(r, x) } : r.k === "label" || r.k === "grip" || r.k === "edge" ? { k: "label", id: r.lane } : null;
  const key = h ? JSON.stringify(h) : "";
  if (key !== (S.hoverKey || "")) { S.hoverKey = key; S.hover = h; S.host.dirty(); }
  const cur = !r ? "" : r.k === "grip" ? "grab" : r.k === "edge" ? "ns-resize" : r.k === "ann" ? (annZone(r, x) === "body" ? "grab" : "col-resize") : r.k === "strip" ? "ew-resize" : r.k === "loupebody" ? "" : "";
  S.host.lanes.style.cursor = cur;
}
export function leave() { if (S.hover) { S.hover = null; S.hoverKey = ""; S.host.dirty(); } }

// ---------------------------------------------------------------- wheel: loupe span / pan; the Clip view zoom
export function wheel(e) {
  if (!S.host.show()) return;
  const [x, y] = pt(e), r = hitAt(x, y);
  const d = e.deltaY || e.deltaX;
  if (S.view === "clip" && (e.ctrlKey || e.shiftKey)) {
    const c = L.findClip(S.doc, S.clip);
    if (!c) return;
    const [a, sec] = S.host.span(), g = geo(), tAt = g.time(x), full = L.clipWindow(S.doc, S.clip, dur());
    if (e.ctrlKey) {
      const k = Math.exp(d * 0.0015), ns = clamp(sec * k, 1, full[1]), f = (tAt - a) / sec;
      S.cw = { start: clamp(tAt - f * ns, full[0], full[0] + full[1] - ns), seconds: ns };
    } else S.cw = { start: clamp(a + (d / 400) * sec, full[0], full[0] + full[1] - sec), seconds: sec };
    e.preventDefault(); S.host.dirty();
    return;
  }
  const lane = r && r.lane && L.findLane(S.doc, r.lane) && L.findLane(S.doc, r.lane).lane;
  if (!lane || lane.kind !== "loupe" || !(r.k === "loupebody" || r.k === "strip" || r.k === "label" || r.k === "ann" || r.k === "grip")) return;
  if (e.ctrlKey) {
    const k = Math.exp(d * 0.0015);
    commitSoon(L.setLoupe(S.doc, lane.id, { span: lane.span * k }, dur()), `${lane.name}: span`);
    e.preventDefault();
  } else if (e.shiftKey && lane.mode === "pin") {
    commitSoon(L.setLoupe(S.doc, lane.id, { t0: lane.t0 + (d / 400) * lane.span }, dur()), `${lane.name}: pan`);
    e.preventDefault();
  }
}
let soonTimer = 0, soonBefore = "";
function commitSoon(next, label) {                                // a wheel burst is one history step
  if (!soonTimer) soonBefore = S.text;
  applyLive(next);
  clearTimeout(soonTimer);
  soonTimer = setTimeout(() => { soonTimer = 0; const n = S.doc; S.doc = L.loads(soonBefore || L.dumps(L.newDoc())); commit(label, n, soonBefore); }, 350);
}

// ---------------------------------------------------------------- the Clip view's window, the keys
export function viewWindow() {
  if (S.view !== "clip" && S.view !== "clips") return null;
  if (S.view === "clips") return null;
  const w = L.clipWindow(S.doc, S.clip, dur());
  if (!w) return null;
  if (S.cw) { const full = w; const sec = clamp(S.cw.seconds, 1, full[1]); return [clamp(S.cw.start, full[0], full[0] + full[1] - sec), sec]; }
  return w;
}
function onKey(e) {
  if (!S.host.show() || (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) || CM.isOpen()) return;
  if ((e.key === "Delete" || e.key === "Backspace") && S.sel.size && !e.ctrlKey && !e.metaKey) {
    let next = S.doc;
    for (const id of S.sel) next = L.removeAnnotation(next, id);
    const n = S.sel.size;
    S.sel.clear();
    if (commit(n === 1 ? "delete annotation" : `delete ${n} annotations`, next)) { e.preventDefault(); e.stopImmediatePropagation(); }
  } else if (e.key === "Escape" && S.drag) { S.doc = L.loads(S.drag.before || L.dumps(L.newDoc())); S.drag = null; S.hold = {}; S.host.dirty(); e.stopImmediatePropagation(); }
}

// ---------------------------------------------------------------- context menus
function menuCtx() {
  const h = S.host, s = h.show(), t = h.app.t, bar0 = Math.floor(s.bar(t)), clip = S.view === "clip" && L.findClip(S.doc, S.clip);
  const range = clip ? [clip.clip.t0, clip.clip.t1] : [s.timeOfBar(bar0), Math.min(s.duration, s.timeOfBar(bar0 + 4))];
  return { scope: scopeNow(), range, loop: null, beat: beatLen(t), dur: s.duration, retime: S.retime,
    sections: s.sections.map((x) => ({ name: x.name, t0: s.timeOfBar(x.bar0), t1: s.timeOfBar(x.bar1) })) };
}
function runMenu(hit, item, arg) {
  const ctx = menuCtx();
  const res = LM.apply(S.doc, hit, item.id, arg || "", ctx);
  if (!res) return;
  if (res.effect && "retime" in res.effect) { S.retime = res.effect.retime; S.host.status(`re-time annotations to the clip: ${S.retime ? "on" : "off"}`); return; }
  if (res.doc !== S.doc) commit(res.label, res.doc);
  if (res.effect && res.effect.open) setView("clip", res.effect.open);
  if (res.effect && res.effect.edit) { S.sel.clear(); S.sel.add(res.effect.edit); S.host.dirty(); requestAnimationFrame(() => requestAnimationFrame(() => editAnnotation(res.effect.edit))); }
}
function openMenu(hit, x, y) {
  const items = LM.menu(S.doc, hit, menuCtx());
  return CM.open(items, x, y, { choose: (item, arg) => runMenu(hit, item, arg) });
}
const curLane = () => (S.cur && L.findLane(S.doc, S.cur) ? S.cur : "");
export function menuAt(ev) {                                        // the registry's provider for #lanes: hit-test, then the menu of what is there
  if (!S.host || !S.host.show()) return null;
  const c = S.host.lanes.getBoundingClientRect(), x = ev.clientX - c.left, y = ev.clientY - c.top;
  let hit = { kind: "empty" };
  if (S.view === "clips") hit = clipsHitFor(x, y);
  else {
    const r = hitAt(x, y);
    if (r) {
      if (r.k === "ann") { hit = { kind: "annotation", lane: r.lane, id: r.id }; if (!S.sel.has(r.id)) { S.sel.clear(); S.sel.add(r.id); S.host.dirty(); } }
      else if (r.k === "folder") hit = { kind: "folder", id: r.id };
      else if (r.k === "label" || r.k === "grip" || r.k === "edge") hit = { kind: "track", lane: r.lane };
      else if (r.k === "slot") { const g = r.geo; hit = { kind: "slot", lane: r.lane, t: Math.max(0, snapT(g.time(x), null, g.wsec, g.perPx).t) }; }
      else if (r.k === "strip" || r.k === "loupebody") hit = { kind: "track", lane: r.lane, start: winOf(L.findLane(S.doc, r.lane).lane)[0] };
    }
  }
  if (hit.lane && L.findLane(S.doc, hit.lane)) S.cur = hit.lane;
  const items = LM.menu(S.doc, hit, menuCtx());
  return { items, choose: (item, arg) => runMenu(hit, item, arg) };
}
export function menuAtRuler(ev) {                                   // right-click on the main ruler: a clip bar, a loupe window band, or the new-track section
  if (!S.host || !S.host.show()) return null;
  const h = rulerHit(ev);
  const hit = h && h.k === "rclip" ? { kind: "clip", id: h.id } : h && h.k === "rloupe" ? { kind: "track", lane: h.id, start: winOf(L.findLane(S.doc, h.id).lane)[0] } : { kind: "empty" };
  return { items: LM.menu(S.doc, hit, menuCtx()), choose: (item, arg) => runMenu(hit, item, arg) };
}
export function menuNew(aboveSelected = false) {                    // the new-track section, for other panels (the audio tracks panel) to offer too: above the selected track when asked, else last
  const hit = { kind: "empty", above: aboveSelected ? curLane() : "" };
  return { items: LM.menu(S.doc, hit, menuCtx()), choose: (item, arg) => runMenu(hit, item, arg) };
}
export function tip(e) {
  const [x, y] = pt(e), r = S.drag ? null : hitAt(x, y);
  if (S.view === "clips") return clipsTip(x, y);
  if (!r) return "";
  const s = S.host.show();
  if (r.k === "ann") { const a = L.findAnnotation(S.doc, r.id).item; return `${a.text || "(empty annotation)"}\n${a.t1 > a.t0 ? `bars ${r2(s.bar(a.t0))} to ${r2(s.bar(a.t1))}  ${mmss(a.t0)} to ${mmss(a.t1)}` : `bar ${r2(s.bar(a.t0))}  ${mmss(a.t0)}`}\ndrag to move, edges resize, double-click to edit`; }
  if (r.k === "grip") return "Drag to reorder this track";
  if (r.k === "edge") return "Drag to change this track's height";
  if (r.k === "strip") return "Click or drag to scrub at this scale";
  if (r.k === "label") { const l = L.findLane(S.doc, r.lane).lane; return `${l.name}\n${l.kind} track, scope ${l.scope === "global" ? "global" : L.findClip(S.doc, L.clipOfScope(l.scope)).clip.name}\nright-click for the menu`; }
  return "";
}

// ---------------------------------------------------------------- the Clips view: every clip a block, each with its own mini ruler
const HEAD = 20, MINI = 14, TR = 15;
function clipRows(c) { return S.doc.lanes.filter((l) => l.scope === "clip:" + c.id); }
function blocksLayout() {
  const out = [];
  let y = 4;
  const gl = S.doc.lanes.filter((l) => l.scope === "global");
  const add = (kind, clip, lanes, name, t0, t1) => { const h = HEAD + MINI + Math.max(1, lanes.length) * TR + 6; out.push({ kind, clip, lanes, name, t0, t1, y, h }); y += h + 6; };
  add("global", null, gl, "Global (every clip)", 0, dur());
  for (const c of S.doc.clips) add("clip", c, clipRows(c), c.name, c.t0, c.t1);
  return [out, y];
}
export function clipsHeight() { return blocksLayout()[1] + 8; }
export function drawView() {                                        // the Clips view owns the whole lanes canvas; true when it drew
  if (S.view !== "clips" || !S.host.show()) return false;
  const h = S.host, height = Math.max(clipsHeight(), h.lanesBox.clientHeight);
  h.lanes.style.height = height + "px";
  const [g, width] = h.fit(h.lanes, height);
  g.clearRect(0, 0, width, height);
  drawClips(g, width, height, h.lanesBox.scrollTop);
  h.ui.hits = []; h.ui.heads = [];
  return true;
}
export function drawClips(g, width, height, scrollTop) {
  const h = S.host, s = h.show(), Lb = h.LABEL, [blocks] = blocksLayout();
  S.rects = []; S.clipBlocks = blocks;
  g.font = "11px system-ui, sans-serif";
  if (!S.doc.clips.length) {
    g.fillStyle = "rgba(255,255,255,.55)"; g.fillText("No clips yet. Right-click for \"Add clip...\" or \"Make clips from sections\" (acts), then drag tracks between the blocks.", 12, 24);
  }
  for (const b of blocks) {
    const col = b.clip ? COLORS[b.clip.color] : "#9aa3b5", ws = b.t0, wsec = Math.max(0.1, b.t1 - b.t0), px = (t) => Lb + (t - ws) / wsec * (width - Lb - 6);
    const dragging = S.drag && S.drag.clips && S.drag.kind === "clipmove" && S.drag.id === (b.clip && b.clip.id);
    g.fillStyle = "rgba(255,255,255,.035)"; g.fillRect(4, b.y, width - 8, b.h);
    g.fillStyle = rgbaHex(col, dragging ? 0.55 : 0.3); g.fillRect(4, b.y, width - 8, HEAD);
    g.fillStyle = col; g.fillRect(4, b.y, 4, b.h);
    if (b.clip) {
      g.fillStyle = "rgba(255,255,255,.5)"; for (const dy of [-4, 0, 4]) for (const dx of [0, 4]) g.fillRect(14 + dx, b.y + HEAD / 2 + dy - 1, 2, 2);
      g.fillStyle = "rgba(255,255,255,.95)"; g.font = "bold 12px system-ui, sans-serif"; g.fillText((b.clip.act ? "Act: " : "") + b.name, 30, b.y + 14); g.font = "11px system-ui, sans-serif";
      g.fillStyle = "rgba(255,255,255,.55)"; g.fillText(`bars ${r2(s.bar(b.t0))} to ${r2(s.bar(b.t1))}   ${mmss(b.t0)} to ${mmss(b.t1)}   ${b.lanes.length} track${b.lanes.length === 1 ? "" : "s"}`, 30 + g.measureText((b.clip.act ? "Act: " : "") + b.name).width + 24, b.y + 14);
      S.rects.push({ k: "cgrip", id: b.clip.id, x0: 4, x1: 26, y0: b.y, y1: b.y + HEAD }, { k: "ctitle", id: b.clip.id, x0: 26, x1: width - 8, y0: b.y, y1: b.y + HEAD });
    } else { g.fillStyle = "rgba(255,255,255,.9)"; g.font = "bold 12px system-ui, sans-serif"; g.fillText(b.name, 14, b.y + 14); g.font = "11px system-ui, sans-serif"; }
    // the mini ruler, scaled to the clip
    const my = b.y + HEAD;
    g.fillStyle = "#0f121a"; g.fillRect(Lb, my, width - Lb - 6, MINI);
    g.save(); g.beginPath(); g.rect(Lb, my, width - Lb - 6, b.h - HEAD); g.clip();
    const barPx = (width - Lb - 6) / (wsec * s.bpm / 240);
    for (let bar = Math.floor(s.bar(ws)); bar <= Math.ceil(s.bar(ws + wsec)); bar++) {
      const x = Math.round(px(s.timeOfBar(bar))), major = (bar - 1) % 4 === 0;
      g.fillStyle = `rgba(255,255,255,${major ? .5 : .28})`; g.fillRect(x, my + (major ? 2 : 6), 1, MINI - (major ? 2 : 6));
      g.fillStyle = "rgba(255,255,255,.07)"; g.fillRect(x, my + MINI, 1, b.h - HEAD - MINI);
      if (barPx >= 16 || major) { g.fillStyle = "rgba(255,255,255,.75)"; g.font = "9px system-ui, sans-serif"; if (barPx >= 14 || major) g.fillText(String(bar), x + 2, my + 9); }
    }
    g.font = "11px system-ui, sans-serif";
    // its tracks, small
    b.lanes.forEach((l, i) => {
      const yy = my + MINI + i * TR;
      g.fillStyle = "rgba(255,255,255,.05)"; g.fillRect(Lb, yy, width - Lb - 6, TR - 1);
      if (l.kind === "annotation") for (const a of l.annotations) {
        if (a.t1 < ws || a.t0 > ws + wsec) continue;
        const x0 = px(a.t0), x1 = Math.max(px(a.t1), x0 + 3);
        g.fillStyle = rgbaHex(COLORS[l.color], .7); g.fillRect(x0, yy + 1, x1 - x0, TR - 3);
        if (x1 - x0 > 24) { g.fillStyle = "#fff"; g.font = "9px system-ui, sans-serif"; textIn(g, a.text, x0 + 2, yy + TR - 5, x1 - x0 - 3); g.font = "11px system-ui, sans-serif"; }
      } else { g.fillStyle = "rgba(143,179,255,.2)"; g.fillRect(Lb, yy + 1, width - Lb - 6, TR - 3); g.fillStyle = "rgba(143,179,255,.8)"; g.fillText(`loupe ${r2(l.span)} s, ${l.mode}`, Lb + 6, yy + TR - 4); }
    });
    if (!b.lanes.length) { g.fillStyle = "rgba(255,255,255,.3)"; g.fillText(b.kind === "global" ? "no global tracks" : "no tracks in this clip: drag one here or right-click > Add", Lb + 6, my + MINI + 11); }
    const hx = px(S.host.app.t);
    if (S.host.app.t >= ws && S.host.app.t <= ws + wsec) { g.fillStyle = SEL; g.fillRect(Math.round(hx) - 1, my, 2, b.h - HEAD); }
    g.restore();
    b.lanes.forEach((l, i) => {                                       // the labels, draggable between blocks
      const yy = my + MINI + i * TR, on = S.drag && S.drag.clips && S.drag.kind === "lanemove" && S.drag.id === l.id;
      g.fillStyle = on ? "rgba(143,179,255,.4)" : "#12151d"; g.fillRect(8, yy, Lb - 10, TR - 1);
      g.fillStyle = l.kind === "annotation" ? COLORS[l.color] : "#8fb3ff"; g.fillRect(8, yy, 3, TR - 1);
      g.fillStyle = "rgba(255,255,255,.9)"; g.font = "10px system-ui, sans-serif"; textIn(g, l.name, 14, yy + TR - 4, Lb - 22); g.font = "11px system-ui, sans-serif";
      S.rects.push({ k: "clane", lane: l.id, x0: 8, x1: Lb - 2, y0: yy, y1: yy + TR - 1 });
    });
    if (b.clip) S.rects.push({ k: "cedge", id: b.clip.id, zone: "start", x0: Lb - 2, x1: Lb + 8, y0: my, y1: my + MINI }, { k: "cedge", id: b.clip.id, zone: "end", x0: width - 14, x1: width - 2, y0: my, y1: my + MINI });
    if (b.clip) { g.fillStyle = "rgba(255,255,255,.75)"; g.fillRect(Lb, my, 3, MINI); g.fillRect(width - 9, my, 3, MINI); }
    S.rects.push({ k: "cblock", kind: b.kind, id: b.clip ? b.clip.id : "", x0: 4, x1: width - 4, y0: b.y, y1: b.y + b.h });
  }
  const dr = S.drag;
  if (dr && dr.clips && dr.kind === "clipmove" && dr.dropY !== undefined) { g.fillStyle = SNAP; g.fillRect(4, dr.dropY - 1, width - 8, 2); }
  if (dr && dr.clips && dr.kind === "lanemove" && dr.drop) {
    const b = blocks.find((q) => (q.clip ? q.clip.id : "") === dr.drop.id);
    if (b) { g.strokeStyle = SNAP; g.lineWidth = 2; g.strokeRect(5, b.y + 1, width - 10, b.h - 2); g.fillStyle = "rgba(15,18,26,.9)"; const m = (S.retime || dr.ctrl) ? "move and re-time" : "move"; g.fillText(`${m} to ${dr.drop.kind === "global" ? "global" : b.name}`, 40, b.y + b.h - 6); }
  }
  void height; void scrollTop;
}
function blockAt(y) { return S.clipBlocks.find((b) => y >= b.y && y < b.y + b.h) || null; }
function clipsHitFor(x, y) {
  const r = hitAt(x, y);
  if (r && (r.k === "ctitle" || r.k === "cgrip" || r.k === "cedge")) return { kind: "clip", id: r.id };
  if (r && r.k === "clane") return { kind: "track", lane: r.lane };
  const b = blockAt(y);
  return b && b.clip && y < b.y + HEAD ? { kind: "clip", id: b.clip.id } : { kind: "empty" };
}
function clipsDown(e) {
  const [x, y] = pt(e), r = hitAt(x, y), touch = e.pointerType === "touch";
  if (!r) return false;
  const base = { clips: true, pid: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, before: S.text, touch };
  const cap = () => S.host.lanes.setPointerCapture?.(e.pointerId);
  if (r.k === "cgrip" || r.k === "ctitle") { cap(); S.drag = { ...base, kind: "clipmove", id: r.id, grip: r.k === "cgrip" }; return true; }
  if (r.k === "cedge") { const c = L.findClip(S.doc, r.id).clip, b = S.clipBlocks.find((q) => q.clip && q.clip.id === r.id); cap(); S.drag = { ...base, kind: "clipedge", id: r.id, zone: r.zone, t0: c.t0, t1: c.t1, x, w: S.host.lanes.clientWidth - S.host.LABEL - 6, b }; return true; }
  if (r.k === "clane") { cap(); S.drag = { ...base, kind: "lanemove", id: r.lane, drop: null, ctrl: e.ctrlKey || e.metaKey }; return true; }
  return true;
}
function clipsMove(e) {
  const d = S.drag, [x, y] = pt(e);
  if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > (d.touch ? 8 : 3)) d.moved = true;
  if (!d.moved) return true;
  d.ctrl = e.ctrlKey || e.metaKey;
  if (d.kind === "clipmove") {
    const bs = S.clipBlocks.filter((b) => b.clip), t = bs.find((b) => y < b.y + b.h / 2) || null;
    d.dropY = t ? t.y : bs.length ? bs[bs.length - 1].y + bs[bs.length - 1].h : 0; d.dropBefore = t ? t.clip.id : null;
  } else if (d.kind === "clipedge") {
    const wsec = d.t1 - d.t0, dt = (x - d.x) / d.w * wsec, D = dur();
    const snap = (v) => snapT(v, e, wsec, wsec / d.w).t;
    const next = d.zone === "start" ? L.resizeClip(S.doc, d.id, "start", snap(d.t0 + dt), D) : L.resizeClip(S.doc, d.id, "end", snap(d.t1 + dt), D);
    applyLive(next);
  } else if (d.kind === "lanemove") {
    const b = blockAt(y);
    d.drop = b ? { kind: b.kind, id: b.clip ? b.clip.id : "" } : null;
  }
  S.host.dirty();
  return true;
}
function clipsUp(d, e) {
  const finish = (label) => { const next = S.doc; S.doc = L.loads(d.before || L.dumps(L.newDoc())); commit(label, next, d.before); };
  if (d.kind === "clipedge" && d.moved) finish("resize clip");
  else if (d.kind === "clipmove") {
    if (!d.moved) setView("clip", d.id);
    else {
      const from = L.findClip(S.doc, d.id).index, to = d.dropBefore ? L.findClip(S.doc, d.dropBefore).index : S.doc.clips.length;
      commit("reorder clips", L.moveClipTo(S.doc, d.id, to > from ? to - 1 : to));
    }
  } else if (d.kind === "lanemove" && d.moved && d.drop) {
    const scope = d.drop.kind === "global" ? "global" : "clip:" + d.drop.id, l = L.findLane(S.doc, d.id).lane;
    commit(`move ${l.name} to ${d.drop.kind === "global" ? "global" : L.findClip(S.doc, d.drop.id).clip.name}${(S.retime || d.ctrl) ? " (re-timed)" : ""}`, L.moveLaneScope(S.doc, d.id, scope, S.retime || d.ctrl, dur()));
  }
  S.host.dirty();
  return true;
}
function clipsDbl(e) {
  const [x, y] = pt(e), r = hitAt(x, y);
  if (r && r.k === "ctitle") { const c = L.findClip(S.doc, r.id).clip, cv = S.host.lanes.getBoundingClientRect(); openEditor(cv.left + 30, cv.top + r.y0, 220, c.name, (v) => v.trim() && commit("rename clip", L.renameClip(S.doc, r.id, v)), "clip name"); return true; }
  return false;
}
function clipsHover(e) {
  const [x, y] = pt(e), r = S.drag ? null : hitAt(x, y);
  S.host.lanes.style.cursor = !r ? "" : r.k === "cgrip" || r.k === "clane" ? "grab" : r.k === "cedge" ? "col-resize" : r.k === "ctitle" ? "pointer" : "";
}
function clipsTip(x, y) {
  const r = hitAt(x, y);
  if (!r) return "";
  if (r.k === "ctitle") return "Click to open this clip in the Clip view; drag to reorder; double-click to rename; right-click for more";
  if (r.k === "cgrip") return "Drag to reorder the clips";
  if (r.k === "cedge") return "Drag to change where the clip starts / ends";
  if (r.k === "clane") return "Drag to another block to change this track's scope (Ctrl: also re-time its annotations)";
  return "";
}

// ---------------------------------------------------------------- init
export function init(host) {
  S.host = host;
  buildTabs();
  syncTabs();
  const cv = host.lanes, ruler = host.ruler;
  // our pointer handling runs first (capture, at the target) and stops the editor's own handlers when it takes the press
  cv.addEventListener("pointerdown", (e) => { if (down(e)) e.stopImmediatePropagation(); }, true);
  cv.addEventListener("pointermove", (e) => { if (S.drag && S.drag.pid === e.pointerId && !S.drag.rect) { move(e); e.stopImmediatePropagation(); } else if (!S.drag) hover(e); }, true);
  for (const type of ["pointerup", "pointercancel"]) cv.addEventListener(type, (e) => { if (S.drag && S.drag.pid === e.pointerId && !/^r(clip|loupe)$/.test(S.drag.kind)) { if (type === "pointercancel") { S.doc = L.loads(S.drag.before || L.dumps(L.newDoc())); S.drag = null; S.hold = {}; S.host.dirty(); } else up(e); e.stopImmediatePropagation(); } }, true);
  cv.addEventListener("pointerleave", () => leave());
  ruler.addEventListener("pointerdown", (e) => { if (rulerDown(e)) e.stopImmediatePropagation(); }, true);
  for (const type of ["pointerup", "pointercancel"]) ruler.addEventListener(type, (e) => { if (rulerUp(e)) e.stopImmediatePropagation(); }, true);
  cv.addEventListener("wheel", (e) => { if (S.view === "clips" || e.ctrlKey || e.shiftKey) wheel(e); }, { passive: false });
  cv.addEventListener("dblclick", (e) => { if (dbl(e)) e.preventDefault(); });
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("cm-longpress", () => { if (S.drag && !S.drag.moved) { S.drag = null; S.host.ui.scrubStart = null; } });
  ruler.addEventListener("pointermove", (e) => { if (rulerMove(e) && S.drag) e.stopImmediatePropagation(); }, true);
  addEventListener("resize", () => host.dirty());
  setInterval(() => { if (S.tabs) S.tabs.hidden = !host.lanesBox.offsetParent && !document.body.classList.contains("ln-full"); }, 400);
}
export const state = S;
