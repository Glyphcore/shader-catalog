// lanes.v1: the extra tracks of a show's timeline, added by the user from the UI. Pure functions, no DOM: the browser editor, node and (through
// the twin viewer/lanes_core.py, same rules, same vectors in out/lanes_vectors.json) the desktop program all use this one model.
//
// Words (the owner's nomenclature): a "track" is a row of the timeline; this model keeps the file / doc names `lanes` from before the rename
// (tracks_core.js is the audio-track model). Kinds of track here:
//   annotation track  { id, kind:"annotation", ..., color (index into COLORS), h (rows 1..4), annotations:[{ id, t0, t1, text }] }
//                     t1 == t0 is a point annotation, t1 > t0 a range; text up to 240 characters; sorted by t0 then id.
//   loupe track       { id, kind:"loupe", ..., span (seconds 1..120), mode:"follow"|"pin", t0 (window start when pinned),
//                       src:"all"|"marks"|"annotations", h }    a magnified window of the timeline with its own scrub strip
// Every track also carries name, scope ("global" | "clip:<id>"), folder ("" | folder id) and collapsed (bool), in that key order.
// doc = { v:1, lanes:[... drawing order ...], clips:[{ id, name, t0, t1, color, act, section }, ... arrangement order ...],
//         folders:[{ id, name, collapsed }], templates:[{ id, name, lane }], seq }
// seq = the last number handed out for any id; ids are l1 (track), a2 (annotation), c3 (clip), f4 (folder), p5 (template).
// A clip is any named time range; an act is a clip made from a show section (act true, section = its name). Views (timeline / tracks / clip /
// clips) are session state, not saved; the arrangement of the Clips view is the order of doc.clips.
// Ops are functional: they return a new doc, or the SAME object when refused or nothing changed. Times are seconds on the show clock, held to
// 6 decimals. `dur` (the show duration, optional) clamps times to [0, dur].

export const SCHEMA_V = 1;
export const COLORS = ["#6e9bff", "#ff9f5a", "#e787ff", "#4fd6b0", "#8fd96b", "#ffd832", "#ff6b81", "#9aa3b5"];
export const KINDS = ["annotation", "loupe"];
export const MODES = ["follow", "pin"];
export const SRCS = ["all", "marks", "annotations"];
export const LIMITS = { span: [1, 120], h: [1, 4], text: 240, name: 60, lanes: 24, annotations: 500, clips: 64, folders: 16, templates: 16 };
export const DEFAULT_SPAN = 8;
export const MIN_CLIP = 0.1;

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const numOr = (x, d) => (isNum(x) ? x : d);
export const roundHalfUp = (x) => Math.floor(x + 0.5);
export const r6 = (x) => Math.floor(x * 1e6 + 0.5) / 1e6;
const toInt = (x, lo, hi, d) => (isNum(x) ? clamp(roundHalfUp(x), lo, hi) : d);
const hiOf = (dur) => (isNum(dur) && dur > 0 ? dur : Infinity);
const isStr = (x) => typeof x === "string";
const pick = (o, k, d) => (o && k in o ? o[k] : d);
const CTRL = /[\u0000-\u001f\u007f]/g;
const cps = (s, n) => Array.from(s).slice(0, n).join("");
const textOf = (x) => cps((isStr(x) ? x : "").replace(CTRL, " "), LIMITS.text);
const nameOf = (x, d = "") => {
  let s = (isStr(x) ? x : "").replace(CTRL, " ").replace(/^ +| +$/g, "");
  s = cps(s, LIMITS.name).replace(/^ +| +$/g, "");
  return s || d;
};
const ID_RE = /^[lacfp](\d+)$/;
const idNum = (i) => { const m = ID_RE.exec(isStr(i) ? i : ""); return m ? +m[1] : 2 ** 60; };
const idSeq = (i) => { const n = idNum(i); return n < 2 ** 60 ? n : 0; };

// ---------------------------------------------------------------- the show clock (the same as tracks_core / marks)
export function barAt(clock, t) {
  const bt = clock.bar_times;
  if (!bt || bt.length < 2) return (t - clock.beat0) * clock.bpm / 240 + 1;
  let lo = 0, hi = bt.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (bt[m] <= t) lo = m + 1; else hi = m; }
  const i = Math.min(bt.length - 2, Math.max(0, lo - 1));
  return i + 1 + (t - bt[i]) / (bt[i + 1] - bt[i]);
}
export function timeAt(clock, bar) {
  const bt = clock.bar_times;
  if (!bt || bt.length < 2) return clock.beat0 + (bar - 1) * 240 / clock.bpm;
  const i = Math.min(bt.length - 2, Math.max(0, Math.floor(bar - 1)));
  return bt[i] + (bar - 1 - i) * (bt[i + 1] - bt[i]);
}
// grid: "off" | "beat" | "bar"; edges = other times worth sticking to, taken when within tol seconds. -> { t, by }
export function snapTime(t, clock, grid = "beat", edges = [], tol = 0) {
  let best = { t, by: null }, d = Infinity;
  if (grid === "beat" || grid === "bar") {
    const step = grid === "bar" ? 1 : 0.25, bar = 1 + roundHalfUp((barAt(clock, t) - 1) / step) * step, g = timeAt(clock, bar);
    best = { t: g, by: grid }; d = Math.abs(g - t);
  }
  for (const e of edges) {
    const de = Math.abs(e - t);
    if (de <= tol && de < d) { best = { t: e, by: "edge" }; d = de; }
  }
  return best;
}

// ---------------------------------------------------------------- the canonical text (both languages write the same bytes)
export function numText(x) {
  const v = Math.floor(x * 1e6 + 0.5) / 1e6;
  if (v === 0) return "0";
  return v.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}
function jstr(s) {
  let out = '"';
  for (const ch of s) {
    const o = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (o < 0x20 || (o >= 0x7f && o <= 0x9f) || o === 0x2028 || o === 0x2029) out += "\\u" + o.toString(16).padStart(4, "0");
    else out += ch;
  }
  return out + '"';
}
const bool = (x) => (x ? "true" : "false");
function laneText(l) {
  const head = `{"id":${jstr(l.id)},"kind":${jstr(l.kind)},"name":${jstr(l.name)},"scope":${jstr(l.scope)},"folder":${jstr(l.folder)},"collapsed":${bool(l.collapsed)},`;
  if (l.kind === "annotation") {
    const items = l.annotations.map((i) => `{"id":${jstr(i.id)},"t0":${numText(i.t0)},"t1":${numText(i.t1)},"text":${jstr(i.text)}}`).join(",");
    return head + `"color":${numText(l.color)},"h":${numText(l.h)},"annotations":[${items}]}`;
  }
  return head + `"span":${numText(l.span)},"mode":${jstr(l.mode)},"t0":${numText(l.t0)},"src":${jstr(l.src)},"h":${numText(l.h)}}`;
}
// one line, fixed key order, numbers held to 6 decimals: what goes into the marks file's `lanes:` line
export function dumps(doc) {
  const clips = doc.clips.map((c) => `{"id":${jstr(c.id)},"name":${jstr(c.name)},"t0":${numText(c.t0)},"t1":${numText(c.t1)},"color":${numText(c.color)},"act":${bool(c.act)},"section":${jstr(c.section)}}`).join(",");
  const folders = doc.folders.map((f) => `{"id":${jstr(f.id)},"name":${jstr(f.name)},"collapsed":${bool(f.collapsed)}}`).join(",");
  const temps = doc.templates.map((t) => `{"id":${jstr(t.id)},"name":${jstr(t.name)},"lane":${laneText(t.lane)}}`).join(",");
  return `{"v":${SCHEMA_V},"lanes":[${doc.lanes.map(laneText).join(",")}],"clips":[${clips}],"folders":[${folders}],"templates":[${temps}],"seq":${doc.seq}}`;
}

// ---------------------------------------------------------------- building and reading
export const newDoc = () => ({ v: SCHEMA_V, lanes: [], clips: [], folders: [], templates: [], seq: 0 });
export const isEmpty = (doc) => !(doc.lanes.length || doc.clips.length || doc.folders.length || doc.templates.length);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const itemCmp = (a, b) => cmp(a.t0, b.t0) || cmp(idNum(a.id), idNum(b.id)) || cmp(a.id, b.id);
function normItem(raw, dur = null) {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}, hi = hiOf(dur);
  const t0 = r6(clamp(numOr(r.t0, 0), 0, hi)), t1 = r6(clamp(Math.max(numOr(r.t1, t0), t0), 0, hi));
  return { id: isStr(r.id) ? r.id : "", t0, t1: Math.max(t0, t1), text: textOf(r.text) };
}
function normLoupeFields(l, dur = null) {
  const hi = hiOf(dur);
  l.span = r6(clamp(numOr(l.span, DEFAULT_SPAN), ...LIMITS.span));
  l.mode = MODES.includes(l.mode) ? l.mode : "follow";
  l.src = SRCS.includes(l.src) ? l.src : "all";
  const room = hi !== Infinity ? Math.max(0, hi - Math.min(l.span, hi)) : Infinity;
  l.t0 = r6(clamp(numOr(l.t0, 0), 0, room));
  return l;
}
// clips / folders = Sets of the ids that exist; null (a template's track) forces global and no folder
function normLane(raw, dur = null, clips = null, folders = null) {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}, kind = r.kind;
  if (!KINDS.includes(kind)) return null;
  let scope = isStr(r.scope) ? r.scope : "global";
  if (clips === null || !(scope.startsWith("clip:") && clips.has(scope.slice(5)))) scope = "global";
  let folder = isStr(r.folder) ? r.folder : "";
  if (folders === null || !folders.has(folder)) folder = "";
  const l = { id: isStr(r.id) ? r.id : "", kind, name: nameOf(r.name, kind === "annotation" ? "Annotations" : "Loupe"), scope, folder, collapsed: r.collapsed === true };
  if (kind === "annotation") {
    l.color = toInt(r.color, 0, COLORS.length - 1, 0);
    l.h = toInt(r.h, ...LIMITS.h, 2);
    l.annotations = (Array.isArray(r.annotations) ? r.annotations : []).map((i) => normItem(i, dur)).sort(itemCmp);
  } else {
    l.span = r.span; l.mode = r.mode; l.t0 = r.t0; l.src = r.src;
    normLoupeFields(l, dur);
    l.h = toInt(r.h, ...LIMITS.h, 3);
  }
  return l;
}
// a clip's range: inside [0, dur], t0 < t1, at least MIN_CLIP long
function clipRange(t0, t1, dur = null) {
  const hi = hiOf(dur);
  let a = clamp(t0, 0, hi), b = clamp(t1, 0, hi);
  if (b < a) [a, b] = [b, a];
  if (b - a < MIN_CLIP) {
    b = a + MIN_CLIP;
    if (b > hi) { b = hi; a = Math.max(0, b - MIN_CLIP); }
  }
  return [r6(a), r6(b)];
}
function normClip(raw, dur = null) {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const [a, b] = clipRange(numOr(r.t0, 0), numOr(r.t1, 0), dur);
  return { id: isStr(r.id) ? r.id : "", name: nameOf(r.name, "Clip"), t0: a, t1: b, color: toInt(r.color, 0, COLORS.length - 1, 0), act: r.act === true, section: nameOf(r.section) };
}
const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
// anything object-shaped in, a complete doc out (defaults filled, ranges held, ids unique, annotations sorted)
export function normalize(raw) {
  const d = obj(raw), seen = new Set(), clips = [], folders = [], temps = [], lanes = [];
  let seq = Math.max(0, toInt(d.seq, 0, 2 ** 40, 0));
  const take = (i) => { if (!i || seen.has(i)) return false; seen.add(i); seq = Math.max(seq, idSeq(i)); return true; };
  for (const r of (Array.isArray(d.clips) ? d.clips : []).slice(0, LIMITS.clips)) { const c = normClip(r); if (take(c.id)) clips.push(c); }
  for (const r of (Array.isArray(d.folders) ? d.folders : []).slice(0, LIMITS.folders)) {
    const o = obj(r), f = { id: isStr(o.id) ? o.id : "", name: nameOf(o.name, "Folder"), collapsed: o.collapsed === true };
    if (take(f.id)) folders.push(f);
  }
  for (const r of (Array.isArray(d.templates) ? d.templates : []).slice(0, LIMITS.templates)) {
    const t = obj(r), lane = normLane(t.lane);
    if (lane && take(isStr(t.id) ? t.id : "")) { lane.id = ""; temps.push({ id: t.id, name: nameOf(t.name, lane.name), lane }); }
  }
  const cids = new Set(clips.map((c) => c.id)), fids = new Set(folders.map((f) => f.id));
  for (const r of (Array.isArray(d.lanes) ? d.lanes : []).slice(0, LIMITS.lanes)) {
    const lane = normLane(r, null, cids, fids);
    if (!lane || !take(lane.id)) continue;
    if (lane.kind === "annotation") lane.annotations = lane.annotations.filter((it) => take(it.id)).slice(0, LIMITS.annotations);
    lanes.push(lane);
  }
  return { v: SCHEMA_V, lanes, clips, folders, templates: temps, seq };
}
export const loads = (text) => normalize(JSON.parse(text));

// the problems of a raw (not yet normalized) doc, as plain strings; [] = fine
export function validate(raw) {
  const out = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ["doc: not an object"];
  if (raw.v !== SCHEMA_V) out.push(`v: expected ${SCHEMA_V}`);
  if (!Array.isArray(raw.lanes)) return out.concat(["lanes: not a list"]);
  const ids = new Set(), clips = Array.isArray(raw.clips) ? raw.clips : [], folders = Array.isArray(raw.folders) ? raw.folders : [];
  for (const c of clips) {
    const k = c && isStr(c.id) ? c.id : "";
    if (!k) { out.push("clip: missing id"); continue; }
    if (ids.has(k)) out.push(`clip ${k}: duplicate id`);
    ids.add(k);
    if (!isNum(c.t0) || !isNum(c.t1) || c.t0 < 0 || c.t1 <= c.t0) out.push(`clip ${k}: needs 0 <= t0 < t1`);
  }
  for (const f of folders) {
    const k = f && isStr(f.id) ? f.id : "";
    if (!k) { out.push("folder: missing id"); continue; }
    if (ids.has(k)) out.push(`folder ${k}: duplicate id`);
    ids.add(k);
  }
  const clipIds = new Set(clips.filter((c) => c && typeof c === "object").map((c) => c.id)), folderIds = new Set(folders.filter((f) => f && typeof f === "object").map((f) => f.id));
  for (const l of raw.lanes) {
    const i = l && typeof l === "object" && isStr(l.id) ? l.id : "";
    if (!i) { out.push("track: missing id"); continue; }
    if (ids.has(i)) out.push(`track ${i}: duplicate id`);
    ids.add(i);
    if (!KINDS.includes(l.kind)) { out.push(`track ${i}: unknown kind ${JSON.stringify(l.kind === undefined ? null : l.kind)}`); continue; }
    if (!isStr(l.name) || !l.name.trim()) out.push(`track ${i}: name must be text`);
    if (!isNum(l.h) || l.h < LIMITS.h[0] || l.h > LIMITS.h[1]) out.push(`track ${i}: h out of range`);
    const sc = l.scope;
    if (sc !== "global" && !(isStr(sc) && sc.startsWith("clip:") && clipIds.has(sc.slice(5)))) out.push(`track ${i}: scope names no clip`);
    if (l.folder !== "" && !folderIds.has(l.folder)) out.push(`track ${i}: folder not found`);
    if (l.kind === "annotation") {
      if (!isNum(l.color) || l.color < 0 || l.color >= COLORS.length) out.push(`track ${i}: color out of range`);
      for (const it of Array.isArray(l.annotations) ? l.annotations : []) {
        const k = it && isStr(it.id) ? it.id : "";
        if (!k) { out.push(`track ${i}: annotation missing id`); continue; }
        if (ids.has(k)) out.push(`annotation ${k}: duplicate id`);
        ids.add(k);
        if (!isNum(it.t0) || it.t0 < 0 || !isNum(it.t1) || it.t1 < it.t0) out.push(`annotation ${k}: needs 0 <= t0 <= t1`);
        if (!isStr(it.text) || Array.from(it.text).length > LIMITS.text) out.push(`annotation ${k}: text too long`);
      }
    } else {
      if (!isNum(l.span) || l.span < LIMITS.span[0] || l.span > LIMITS.span[1]) out.push(`track ${i}: span out of range`);
      if (!MODES.includes(l.mode)) out.push(`track ${i}: unknown mode`);
      if (!SRCS.includes(l.src)) out.push(`track ${i}: unknown src`);
    }
  }
  if (!Number.isInteger(raw.seq) || raw.seq < 0) out.push("seq: must be an integer >= 0");
  return out;
}

// ---------------------------------------------------------------- lookups
export function findLane(doc, id) { const index = doc.lanes.findIndex((l) => l.id === id); return index < 0 ? null : { lane: doc.lanes[index], index }; }
export function findAnnotation(doc, id) {
  for (const lane of doc.lanes) if (lane.kind === "annotation") { const index = lane.annotations.findIndex((i) => i.id === id); if (index >= 0) return { lane, item: lane.annotations[index], index }; }
  return null;
}
export function findClip(doc, id) { const index = doc.clips.findIndex((c) => c.id === id); return index < 0 ? null : { clip: doc.clips[index], index }; }
export function findFolder(doc, id) { const index = doc.folders.findIndex((f) => f.id === id); return index < 0 ? null : { folder: doc.folders[index], index }; }
// the clip id a scope names ("" for global)
export const clipOfScope = (scope) => (isStr(scope) && scope.startsWith("clip:") ? scope.slice(5) : "");
const clone = (d) => JSON.parse(JSON.stringify(d));
const done = (doc, next) => (dumps(next) === dumps(doc) ? doc : next);
const laneIn = (next, id) => next.lanes.find((l) => l.id === id);
const scopeStart = (doc, scope) => { const c = findClip(doc, clipOfScope(scope)); return c ? c.clip.t0 : 0; };

// ---------------------------------------------------------------- tracks: each op returns a new doc, or the same object when nothing happened
export function addLane(doc, kind, name = null, at = null, opts = null) {
  if (!KINDS.includes(kind) || doc.lanes.length >= LIMITS.lanes) return doc;
  const o = opts && typeof opts === "object" ? opts : {}, next = clone(doc);
  next.seq += 1;
  const same = doc.lanes.filter((l) => l.kind === kind).length;
  const raw = { id: "l" + next.seq, kind, scope: pick(o, "scope", "global"), folder: pick(o, "folder", ""),
    name: nameOf(name) ? name : kind === "annotation" ? `Annotations ${same + 1}` : `Loupe ${same + 1}` };
  if (kind === "annotation") Object.assign(raw, { color: pick(o, "color", same % COLORS.length), h: pick(o, "h", 2), annotations: [] });
  else Object.assign(raw, { span: pick(o, "span", DEFAULT_SPAN), mode: pick(o, "mode", "follow"), t0: pick(o, "t0", 0), src: pick(o, "src", "all"), h: pick(o, "h", 3) });
  const lane = normLane(raw, null, new Set(doc.clips.map((c) => c.id)), new Set(doc.folders.map((f) => f.id))), n = next.lanes.length;
  next.lanes.splice(!isNum(at) ? n : clamp(roundHalfUp(at), 0, n), 0, lane);
  return next;
}
export function removeLane(doc, id) {
  if (!findLane(doc, id)) return doc;
  const next = clone(doc);
  next.lanes = next.lanes.filter((l) => l.id !== id);
  return next;
}
export function renameLane(doc, id, name) {
  const nm = nameOf(name);
  if (!findLane(doc, id) || !nm) return doc;
  const next = clone(doc);
  laneIn(next, id).name = nm;
  return done(doc, next);
}
export function setColor(doc, id, index) {
  const f = findLane(doc, id);
  if (!f || f.lane.kind !== "annotation" || !isNum(index)) return doc;
  const next = clone(doc);
  laneIn(next, id).color = toInt(index, 0, COLORS.length - 1, 0);
  return done(doc, next);
}
export function setHeight(doc, id, h) {
  if (!findLane(doc, id) || !isNum(h)) return doc;
  const next = clone(doc);
  laneIn(next, id).h = toInt(h, ...LIMITS.h, 2);
  return done(doc, next);
}
// collapsed null toggles
export function collapseLane(doc, id, collapsed = null) {
  const f = findLane(doc, id);
  if (!f) return doc;
  const next = clone(doc);
  laneIn(next, id).collapsed = collapsed === null || collapsed === undefined ? !f.lane.collapsed : collapsed === true;
  return done(doc, next);
}
// up / down among the tracks of the same scope (delta -1 = one place up); the others keep their places
export function moveLane(doc, id, delta) {
  const f = findLane(doc, id);
  if (!f || !isNum(delta)) return doc;
  const peers = doc.lanes.filter((l) => l.scope === f.lane.scope).map((l) => l.id), p = peers.indexOf(id), q = clamp(p + roundHalfUp(delta), 0, peers.length - 1);
  return q === p ? doc : moveLaneTo(doc, id, findLane(doc, peers[q]).index);
}
// to a place in the doc order (the drop of a grip drag)
export function moveLaneTo(doc, id, index) {
  const f = findLane(doc, id);
  if (!f || !isNum(index)) return doc;
  const to = clamp(roundHalfUp(index), 0, doc.lanes.length - 1);
  if (to === f.index) return doc;
  const next = clone(doc), [lane] = next.lanes.splice(f.index, 1);
  next.lanes.splice(to, 0, lane);
  return next;
}
export function setLoupe(doc, id, patch, dur = null) {
  const f = findLane(doc, id);
  if (!f || f.lane.kind !== "loupe" || !patch || typeof patch !== "object") return doc;
  const next = clone(doc), lane = laneIn(next, id);
  for (const k of ["span", "mode", "t0", "src"]) {
    if (!(k in patch)) continue;
    if (k === "span" || k === "t0") { if (isNum(patch[k])) lane[k] = patch[k]; }
    else if ((k === "mode" ? MODES : SRCS).includes(patch[k])) lane[k] = patch[k];
  }
  normLoupeFields(lane, dur);
  return done(doc, next);
}

// ---------------------------------------------------------------- annotations
export function addAnnotation(doc, laneId, t0, t1, text, dur = null) {
  const f = findLane(doc, laneId);
  if (!f || f.lane.kind !== "annotation" || f.lane.annotations.length >= LIMITS.annotations || !isNum(t0)) return doc;
  const next = clone(doc);
  next.seq += 1;
  const lane = laneIn(next, laneId);
  lane.annotations.push(normItem({ id: "a" + next.seq, t0, t1: isNum(t1) ? t1 : t0, text }, dur));
  lane.annotations.sort(itemCmp);
  return next;
}
function withItem(doc, id, fn) {
  if (!findAnnotation(doc, id)) return doc;
  const next = clone(doc), g = findAnnotation(next, id);
  fn(g.item);
  g.lane.annotations.sort(itemCmp);
  return done(doc, next);
}
export function editAnnotation(doc, id, patch, dur = null) {
  if (!patch || typeof patch !== "object") return doc;
  return withItem(doc, id, (it) => {
    const raw = { ...it };
    for (const k of ["text", "t0", "t1"]) if (k in patch) raw[k] = patch[k];
    if ("t0" in patch && !("t1" in patch) && isNum(patch.t0)) raw.t1 = Math.max(it.t1, patch.t0);
    Object.assign(it, normItem(raw, dur));
  });
}
export function moveAnnotation(doc, id, dt, dur = null) {
  if (!isNum(dt)) return doc;
  return withItem(doc, id, (it) => {
    const len = it.t1 - it.t0, t0 = r6(clamp(it.t0 + dt, 0, Math.max(0, hiOf(dur) - len)));
    it.t0 = t0; it.t1 = r6(t0 + len);
  });
}
// edge "start" | "end", t = the new time of that edge
export function resizeAnnotation(doc, id, edge, t, dur = null) {
  if ((edge !== "start" && edge !== "end") || !isNum(t)) return doc;
  return withItem(doc, id, (it) => {
    if (edge === "start") it.t0 = r6(clamp(t, 0, it.t1));
    else it.t1 = r6(clamp(t, it.t0, hiOf(dur)));
  });
}
export function removeAnnotation(doc, id) {
  if (!findAnnotation(doc, id)) return doc;
  const next = clone(doc), g = findAnnotation(next, id);
  g.lane.annotations.splice(g.index, 1);
  return next;
}
export function duplicateAnnotation(doc, id, dt = null, dur = null) {
  const f = findAnnotation(doc, id);
  if (!f || f.lane.annotations.length >= LIMITS.annotations) return doc;
  const it = f.item, len = it.t1 - it.t0, shift = isNum(dt) ? dt : len > 0 ? len : 1;
  const next = clone(doc);
  next.seq += 1;
  const g = laneIn(next, f.lane.id), t0 = r6(clamp(it.t0 + shift, 0, Math.max(0, hiOf(dur) - len)));
  g.annotations.push(normItem({ id: "a" + next.seq, t0, t1: t0 + len, text: it.text }, dur));
  g.annotations.sort(itemCmp);
  return next;
}

// ---------------------------------------------------------------- clips (named time ranges; the order of doc.clips is the Clips view's arrangement)
export function addClip(doc, name, t0, t1, opts = null, dur = null) {
  if (doc.clips.length >= LIMITS.clips || !isNum(t0) || !isNum(t1)) return doc;
  const o = opts && typeof opts === "object" ? opts : {}, next = clone(doc);
  next.seq += 1;
  next.clips.push(normClip({ id: "c" + next.seq, name: nameOf(name) ? name : `Clip ${doc.clips.length + 1}`, t0, t1,
    color: pick(o, "color", doc.clips.length % COLORS.length), act: pick(o, "act", false), section: pick(o, "section", "") }, dur));
  return next;
}
// one act (a clip with act true) per show section [{ name, t0, t1 }], skipping the ones already made
export function clipsFromSections(doc, sections, dur = null) {
  let cur = doc;
  for (const s of Array.isArray(sections) ? sections : []) {
    if (!s || typeof s !== "object" || !isNum(s.t0) || !isNum(s.t1)) continue;
    const [a, b] = clipRange(s.t0, s.t1, dur), nm = nameOf(s.name, "Act");
    if (cur.clips.some((c) => c.act && c.section === nm && c.t0 === a && c.t1 === b)) continue;
    cur = addClip(cur, nm, a, b, { act: true, section: nm }, dur);
  }
  return cur;
}
function withClip(doc, id, fn) {
  if (!findClip(doc, id)) return doc;
  const next = clone(doc);
  fn(findClip(next, id).clip);
  return done(doc, next);
}
export function renameClip(doc, id, name) {
  const nm = nameOf(name);
  return nm ? withClip(doc, id, (c) => { c.name = nm; }) : doc;
}
export function setClipColor(doc, id, index) {
  return isNum(index) ? withClip(doc, id, (c) => { c.color = toInt(index, 0, COLORS.length - 1, 0); }) : doc;
}
export function setClipRange(doc, id, t0, t1, dur = null) {
  return isNum(t0) && isNum(t1) ? withClip(doc, id, (c) => { [c.t0, c.t1] = clipRange(t0, t1, dur); }) : doc;
}
export function moveClip(doc, id, dt, dur = null) {
  if (!isNum(dt)) return doc;
  return withClip(doc, id, (c) => { const len = c.t1 - c.t0, a = r6(clamp(c.t0 + dt, 0, Math.max(0, hiOf(dur) - len))); c.t0 = a; c.t1 = r6(a + len); });
}
export function resizeClip(doc, id, edge, t, dur = null) {
  if ((edge !== "start" && edge !== "end") || !isNum(t)) return doc;
  return withClip(doc, id, (c) => {
    if (edge === "start") c.t0 = r6(clamp(t, 0, c.t1 - MIN_CLIP));
    else c.t1 = r6(clamp(t, c.t0 + MIN_CLIP, hiOf(dur)));
  });
}
// the arrangement: to a place in doc.clips
export function moveClipTo(doc, id, index) {
  const f = findClip(doc, id);
  if (!f || !isNum(index)) return doc;
  const to = clamp(roundHalfUp(index), 0, doc.clips.length - 1);
  if (to === f.index) return doc;
  const next = clone(doc);
  next.clips.splice(to, 0, next.clips.splice(f.index, 1)[0]);
  return next;
}
// the tracks of the clip become global; nothing else is lost
export function removeClip(doc, id) {
  if (!findClip(doc, id)) return doc;
  const next = clone(doc);
  next.clips = next.clips.filter((c) => c.id !== id);
  for (const l of next.lanes) if (l.scope === "clip:" + id) l.scope = "global";
  return next;
}

// ---------------------------------------------------------------- scope: where a track lives
function shiftLane(lane, shift, dur) {            // move a track's times by shift seconds as a group (held inside [0, dur])
  const hi = hiOf(dur);
  if (lane.kind === "annotation") {
    const its = lane.annotations;
    if (its.length) shift = clamp(shift, -Math.min(...its.map((i) => i.t0)), hi !== Infinity ? Math.max(0, hi - Math.max(...its.map((i) => i.t1))) : Infinity);
    for (const i of its) { i.t0 = r6(i.t0 + shift); i.t1 = r6(i.t1 + shift); }
    its.sort(itemCmp);
  } else { lane.t0 = r6(Math.max(0, lane.t0 + shift)); normLoupeFields(lane, dur); }
}
export function moveLaneScope(doc, id, scope, retime = false, dur = null) {
  const f = findLane(doc, id);
  if (!f || !isStr(scope) || (scope !== "global" && !findClip(doc, clipOfScope(scope))) || f.lane.scope === scope) return doc;
  const next = clone(doc), lane = laneIn(next, id), shift = scopeStart(doc, scope) - scopeStart(doc, lane.scope);
  lane.scope = scope;
  if (retime && shift !== 0) shiftLane(lane, shift, dur);
  return next;
}
// a copy right after the original, in `scope` (default: the same); annotations get new ids and, with retime, move by the clips' offset
export function duplicateLane(doc, id, scope = null, retime = true, dur = null) {
  const f = findLane(doc, id);
  if (!f || doc.lanes.length >= LIMITS.lanes) return doc;
  const to = scope === null || scope === undefined ? f.lane.scope : scope;
  if (!isStr(to) || (to !== "global" && !findClip(doc, clipOfScope(to)))) return doc;
  const next = clone(doc), lane = clone(f.lane);
  next.seq += 1;
  lane.id = "l" + next.seq;
  if (to === f.lane.scope) lane.name = nameOf(lane.name + " copy");
  if (lane.kind === "annotation") for (const it of lane.annotations) { next.seq += 1; it.id = "a" + next.seq; }
  const shift = scopeStart(doc, to) - scopeStart(doc, f.lane.scope);
  lane.scope = to;
  if (retime && shift !== 0) shiftLane(lane, shift, dur);
  next.lanes.splice(f.index + 1, 0, lane);
  return next;
}

// ---------------------------------------------------------------- folders: tracks that collapse and move together
export function addFolder(doc, name = null) {
  if (doc.folders.length >= LIMITS.folders) return doc;
  const next = clone(doc);
  next.seq += 1;
  next.folders.push({ id: "f" + next.seq, name: nameOf(name, `Folder ${doc.folders.length + 1}`), collapsed: false });
  return next;
}
export function renameFolder(doc, id, name) {
  const nm = nameOf(name);
  if (!findFolder(doc, id) || !nm) return doc;
  const next = clone(doc);
  findFolder(next, id).folder.name = nm;
  return done(doc, next);
}
export function collapseFolder(doc, id, collapsed = null) {
  const f = findFolder(doc, id);
  if (!f) return doc;
  const next = clone(doc);
  findFolder(next, id).folder.collapsed = collapsed === null || collapsed === undefined ? !f.folder.collapsed : collapsed === true;
  return done(doc, next);
}
// its tracks stay, out of any folder
export function removeFolder(doc, id) {
  if (!findFolder(doc, id)) return doc;
  const next = clone(doc);
  next.folders = next.folders.filter((f) => f.id !== id);
  for (const l of next.lanes) if (l.folder === id) l.folder = "";
  return next;
}
// put a track in a folder ("" takes it out); it moves to sit right after the folder's last track
export function setFolder(doc, laneId, folderId) {
  const f = findLane(doc, laneId);
  if (!f || !isStr(folderId) || (folderId && !findFolder(doc, folderId)) || f.lane.folder === folderId) return doc;
  const next = clone(doc), lane = laneIn(next, laneId);
  lane.folder = folderId;
  if (folderId) {
    const rest = next.lanes.filter((l) => l !== lane);
    let last = -1;
    rest.forEach((l, i) => { if (l.folder === folderId) last = i; });
    if (last >= 0) next.lanes = [...rest.slice(0, last + 1), lane, ...rest.slice(last + 1)];
  }
  return next;
}

// ---------------------------------------------------------------- templates
export function saveTemplate(doc, laneId, name = null, withAnnotations = false) {
  const f = findLane(doc, laneId);
  if (!f || doc.templates.length >= LIMITS.templates) return doc;
  const next = clone(doc), lane = clone(f.lane);
  next.seq += 1;
  Object.assign(lane, { id: "", scope: "global", folder: "", collapsed: false });
  if (lane.kind === "annotation" && !withAnnotations) lane.annotations = [];
  next.templates.push({ id: "p" + next.seq, name: nameOf(name, lane.name), lane });
  return next;
}
export function removeTemplate(doc, id) {
  if (!doc.templates.some((t) => t.id === id)) return doc;
  const next = clone(doc);
  next.templates = next.templates.filter((t) => t.id !== id);
  return next;
}
export function addFromTemplate(doc, templateId, scope = "global", at = null, folder = "") {
  const t = doc.templates.find((x) => x.id === templateId);
  if (!t || doc.lanes.length >= LIMITS.lanes || !isStr(scope) || (scope !== "global" && !findClip(doc, clipOfScope(scope)))) return doc;
  const next = clone(doc), lane = clone(t.lane);
  next.seq += 1;
  lane.id = "l" + next.seq; lane.scope = scope;
  lane.folder = isStr(folder) && doc.folders.some((f) => f.id === folder) ? folder : "";
  if (lane.kind === "annotation") for (const it of lane.annotations) { next.seq += 1; it.id = "a" + next.seq; }
  const n = next.lanes.length;
  next.lanes.splice(!isNum(at) ? n : clamp(roundHalfUp(at), 0, n), 0, lane);
  return next;
}

// ---------------------------------------------------------------- what a view or a track shows
// ids, in order, of the tracks a view lists. view = { kind: "timeline" | "tracks" | "clip" | "clips", clip? }: global tracks are always there;
// a clip's tracks only in its Clip view; the Clips view lists every track.
export function lanesInView(doc, view) {
  const v = view && typeof view === "object" ? view : {};
  if (v.kind === "clips") return doc.lanes.map((l) => l.id);
  if (v.kind === "clip") return doc.lanes.filter((l) => l.scope === "global" || l.scope === `clip:${v.clip}`).map((l) => l.id);
  return doc.lanes.filter((l) => l.scope === "global").map((l) => l.id);
}
// [start, seconds] of the time a clip covers (held inside the show); null for no such clip
export function clipWindow(doc, id, duration = null) {
  const f = findClip(doc, id);
  if (!f) return null;
  const hi = hiOf(duration), a = clamp(f.clip.t0, 0, hi), b = clamp(f.clip.t1, a, hi);
  return [a, Math.max(b - a, MIN_CLIP)];
}
// ids of the clips whose range holds time t, in arrangement order
export const clipsAt = (doc, t) => doc.clips.filter((c) => c.t0 <= t && t <= c.t1).map((c) => c.id);
// [start, seconds] of a loupe track's window. Follow centres it on the playhead; pin holds t0; both are held inside [0, duration].
export function windowOf(lane, playhead, duration = null) {
  const hi = hiOf(duration), seconds = Math.min(lane.span, hi), room = hi !== Infinity ? Math.max(0, hi - seconds) : Infinity;
  const start = lane.mode === "follow" ? clamp(playhead - seconds / 2, 0, room) : clamp(lane.t0, 0, room);
  return [start, seconds];
}
// id of the annotation under time t (within tol seconds): the shortest wins, a later one on a tie; null for nothing
export function annotationAt(lane, t, tol = 0) {
  if (lane.kind !== "annotation") return null;
  let best = null;
  for (const it of lane.annotations) if (it.t0 - tol <= t && t <= it.t1 + tol && (best === null || it.t1 - it.t0 <= best.t1 - best.t0)) best = it;
  return best ? best.id : null;
}
// The annotations that overlap [t0, t1] (points count when inside), in track order then time order: what is annotated here.
export function queryRange(doc, t0, t1) {
  const [a, b] = t0 <= t1 ? [t0, t1] : [t1, t0], out = [];
  for (const l of doc.lanes) if (l.kind === "annotation") for (const it of l.annotations) if (it.t1 >= a && it.t0 <= b) out.push({ lane: l.id, name: l.name, scope: l.scope, id: it.id, t0: it.t0, t1: it.t1, text: it.text });
  return out;
}
