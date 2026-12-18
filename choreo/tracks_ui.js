// The tracks panel of the choreo editor: one lane per audio track under the timeline, clips with waveforms, track headers,
// a clip inspector, drag / trim / split / duplicate / delete, all undoable through the editor's History. The model and every rule
// live in tracks_core.js; the sound in tracks_player.js. app.js only hands over a `host` (see init) and calls frame / draw / restore.
import * as T from "./tracks_core.js";
import { Player } from "./tracks_player.js";
import { tipFor } from "./choreo_tip.js";
import * as CM from "./ctxmenu.js";
import * as PN from "./panels.js";

const SEL = "#ffd832", SNAP = "#8fb3ff";
const TOUCH = matchMedia("(pointer: coarse)").matches;
const ROW = TOUCH ? 64 : 42, AXIS = 14, BAR = TOUCH ? 40 : 28, INSP = TOUCH ? 74 : 34, EDGE = TOUCH ? 16 : 6;
const MAX_ROWS = 4;
const KIND_HELP = { stinger: "hits, risers, one-shots", voice: "spoken lines", fx: "effects and foley", ambience: "beds and loops" };
export const KEYS = [
  { keys: "Alt+4", does: "show or hide the tracks panel", scope: "anywhere" },
  { keys: "Alt+A", does: "add audio at the playhead, on the selected track", scope: "anywhere" },
  { keys: "Drag a clip", does: "move it, along time and across tracks (Alt: no snap)", scope: "tracks" },
  { keys: "Drag a clip edge", does: "trim it; the top corners drag the fades (Alt: no snap)", scope: "tracks" },
  { keys: "Ctrl+E", does: "split the selected clips at the playhead", scope: "tracks" },
  { keys: "Ctrl+D", does: "duplicate the selected clips, just after themselves", scope: "tracks" },
  { keys: "Delete", does: "delete the selected clips", scope: "tracks" },
  { keys: "[  ]", does: "nudge the selected clips by a beat (Shift: a bar, Alt: 10 ms)", scope: "tracks" },
  { keys: "Up / Down", does: "previous / next track", scope: "tracks" },
  { keys: "S, M, L", does: "solo, mute, lock the selected track (while the tracks panel has the focus)", scope: "tracks" },
];

// ---------------------------------------------------------------- state
const S = { host: null, doc: T.newDoc(), text: "", docRef: null, showId: "", open: false, grid: "auto", sel: new Set(), primary: null, track: null, focused: false,
  drag: null, hover: null, menu: null, gesture: null, rev: 0, clipSig: "", player: null, drop: null, audition: null, heads: "", box: null, rows: 0, scroll: 0 };
const buffers = new Map();                                   // source id -> { key, state: loading | ready | missing | error, buf, pyr, dur }
let songEntry = { key: "", state: "none", pyr: null, dur: 0 };
const el = (tag, props = {}, ...kids) => {
  const { tip, ...rest } = props, e = document.createElement(tag);
  for (const k in rest) { if (k.startsWith("aria-")) e.setAttribute(k, rest[k]); else e[k] = rest[k]; }       // aria-* are attributes, not properties
  if (tip) e.dataset.tip = tip;
  e.append(...kids.filter((k) => k !== null && k !== undefined));
  return e;
};
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const r2 = (x) => Math.round(x * 100) / 100;
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
const stem = (name) => name.replace(/\.[a-z0-9]{1,5}$/i, "");
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

// ---------------------------------------------------------------- the files of the tracks, kept in this browser (IndexedDB, like the song's)
let db = null;
const req = (r) => new Promise((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
async function openDb() {
  try {
    const r = indexedDB.open("choreo_tracks", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("clips", { keyPath: "key" });
    db = await req(r);
  } catch { db = null; }
}
const dbGet = (key) => (db ? req(db.transaction("clips").objectStore("clips").get(key)).catch(() => null) : Promise.resolve(null));
const dbAll = () => (db ? req(db.transaction("clips").objectStore("clips").getAll()).catch(() => []) : Promise.resolve([]));
const dbPut = (rec) => (db ? req(db.transaction("clips", "readwrite").objectStore("clips").put(rec)).catch(() => S.host.status("too big to keep; it lasts until you close the page")) : null);
const memory = new Map();                                    // key -> blob, for private windows without IndexedDB

// ---------------------------------------------------------------- peaks: a pyramid of loudest-sample bins, so any zoom reads a handful of numbers
const BINS = 200;                                            // level 0: bins per second
function pyramid(buf) {
  const n = buf.length, per = buf.sampleRate / BINS, base = new Float32Array(Math.ceil(n / per)), chans = [];
  for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
  for (let i = 0; i < base.length; i++) {
    const a = Math.floor(i * per), b = Math.min(n, Math.floor((i + 1) * per));
    let m = 0;
    for (const ch of chans) for (let k = a; k < b; k++) { const v = ch[k] < 0 ? -ch[k] : ch[k]; if (v > m) m = v; }
    base[i] = m;
  }
  const levels = [base];
  while (levels[levels.length - 1].length > 8) {
    const prev = levels[levels.length - 1], next = new Float32Array(Math.ceil(prev.length / 4));
    for (let i = 0; i < prev.length; i++) { const j = i >> 2; if (prev[i] > next[j]) next[j] = prev[i]; }
    levels.push(next);
  }
  return levels;
}
function peakAt(levels, a, b) {                             // the loudest sample between source seconds a and b
  if (!levels) return 0;
  let L = 0;
  while (L + 1 < levels.length && (4 ** (L + 1)) / BINS <= Math.max(b - a, 1e-6)) L++;
  const lv = levels[L], size = 4 ** L / BINS, i0 = Math.max(0, Math.floor(a / size)), i1 = Math.min(lv.length, Math.max(i0 + 1, Math.ceil(b / size)));
  let m = 0;
  for (let i = i0; i < i1; i++) if (lv[i] > m) m = lv[i];
  return m;
}

// ---------------------------------------------------------------- buffers (decoded sources) and the song's peaks
function wantBuffer(src) {
  if (!src || src.kind === "song") return;
  const have = buffers.get(src.id);
  if (have && have.key === src.file && have.state !== "missing") return;
  const entry = { key: src.file, state: "loading", buf: null, pyr: null, dur: src.dur };
  buffers.set(src.id, entry);
  (async () => {
    const files = await dbAll();
    const rec = memory.has(src.file) ? { blob: memory.get(src.file) } : (await dbGet(src.file)) || files.find((f) => f.name === src.name || stem(f.name) === src.name);
    if (!rec) { entry.state = "missing"; S.host.dirty(); return; }
    try { await fill(entry, rec.blob); S.rev++; } catch { entry.state = "error"; }
    S.host.dirty();
  })();
}
async function fill(entry, blob) {
  const ctx = S.player.ensure();
  if (!ctx) throw new Error("no audio");
  const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  entry.buf = buf; entry.pyr = pyramid(buf); entry.dur = buf.duration; entry.state = "ready";
}
function songSync() {                                        // the main song: its peaks, from the file the editor is playing
  const f = S.host.songFile();
  const key = f ? f.key : "";
  if (key === songEntry.key) return;
  songEntry = { key, state: f ? "loading" : "none", pyr: null, dur: f ? f.duration : 0 };
  const mine = songEntry;
  if (!f || !S.open) { if (f) mine.state = "idle"; return; }
  decodeSong(mine, f);
}
function decodeSong(mine, f) {
  mine.state = "loading";
  (async () => {
    try { const ctx = S.player.ensure(), buf = await ctx.decodeAudioData(await f.blob.arrayBuffer()); mine.pyr = pyramid(buf); mine.dur = buf.duration; mine.state = "ready"; } catch { mine.state = "error"; }
    S.host.dirty();
  })();
}

// ---------------------------------------------------------------- the model, its text, and history
const isEmpty = (d) => d.tracks.length === 1 && !d.tracks[0].clips.length && d.sources.every((s) => s.kind === "song");
function setModel(next, { live = false } = {}) {
  S.doc = next;
  const sig = JSON.stringify([next.tracks.map((t) => t.clips), next.sources.map((s) => [s.id, s.dur, s.file])]);
  if (sig !== S.clipSig) { S.clipSig = sig; S.rev++; }
  for (const s of next.sources) wantBuffer(s);
  S.player.applyTracks();
  heads(); inspector(); sizeBox();
  S.host.dirty();
}
function store(text) {                                       // into the marks doc (the marks file and localStorage carry it)
  S.text = text;
  const d = S.host.getDoc();
  d.tracks = isEmpty(S.doc) ? "" : text;
  S.host.keep();
}
function commit(label, next) {
  const before = S.text, after = T.dumps(next);
  setModel(next);
  if (before === after) return false;
  S.host.history().push(label, { tr: before }, { tr: after });
  store(after);
  S.host.histButtons();
  S.host.announce(label);
  return true;
}
export function restore(text) {                              // undo / redo of a step
  stopAudition();
  try { setModel(T.loads(text)); } catch { return; }
  store(text);
  const ids = new Set(S.doc.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  for (const id of [...S.sel]) if (!ids.has(id)) S.sel.delete(id);
  if (S.primary && !ids.has(S.primary)) S.primary = [...S.sel][0] || null;
  if (S.track && !T.findTrack(S.doc, S.track)) S.track = null;
  inspector();
}
function sync() {                                            // another marks doc (a show, a loaded file): read its tracks block
  const d = S.host.getDoc();
  if (!d || d === S.docRef) return;
  S.docRef = d; S.sel.clear(); S.primary = null; S.track = null; stopAudition();
  let model;
  try { model = d.tracks ? T.loads(d.tracks) : T.newDoc(); } catch { model = T.newDoc(); S.host.status("the tracks block of this marks file could not be read; starting empty"); }
  S.player.stop();
  for (const e of buffers.values()) e.buf = null;
  buffers.clear();
  setModel(model);
  S.text = T.dumps(model);
  S.heads = "";
  heads(); sizeBox();
}
function ensureSong() {                                      // the song's source follows the file the editor plays (no history step: it is not an edit)
  const f = S.host.songFile();
  if (!f) return;
  const cur = T.sourceOf(S.doc, "song");
  const want = { id: "song", name: stem(f.name), kind: "song", file: f.key, dur: Math.round(f.duration * 1000) / 1000, sha: "" };
  if (cur && cur.file === want.file && cur.name === want.name && Math.abs(cur.dur - want.dur) < 1e-3) return;
  S.doc = T.addSource(S.doc, want);
  S.text = T.dumps(S.doc);
  if (!isEmpty(S.doc)) S.host.getDoc().tracks = S.text;
}

// ---------------------------------------------------------------- geometry
const cv = () => S.box.cv;
function geom() {
  const [start, seconds] = S.host.span(), W = cv().clientWidth, L = S.host.LABEL;
  return { start, seconds, W, L, px: (t) => L + (t - start) / seconds * (W - L), time: (x) => start + (x - L) / (W - L) * seconds, perPx: seconds / Math.max(1, W - L) };
}
const srcDur = (clip) => { const s = T.sourceOf(S.doc, clip.src); return s ? s.dur : 0; };
function clipBox(g, ti, clip) {
  const len = T.clipLen(clip, srcDur(clip));
  return { x0: g.px(clip.t), x1: g.px(clip.t + len), y0: ti * ROW + 3, y1: ti * ROW + ROW - 3, len };
}
function hitTest(x, y) {                                     // -> { ti, clip, zone: body | in | out | fadein | fadeout } | { ti } | null
  const g = geom(), ti = Math.floor(y / ROW), track = S.doc.tracks[ti];
  if (!track) return null;
  if (track.kind === "song" || x < g.L) return { ti };
  let best = null;
  for (let k = track.clips.length - 1; k >= 0; k--) {
    const c = track.clips[k], b = clipBox(g, ti, c);
    if (x < b.x0 - EDGE / 2 || x > b.x1 + EDGE / 2 || y < b.y0 || y > b.y1) continue;
    const [fi, fo] = T.fades(c, b.len), on = S.sel.has(c.id) || (S.hover && S.hover.clip === c.id), w = b.x1 - b.x0;
    let zone = "body";
    const top = y - b.y0 < (TOUCH ? 16 : 11);
    if (on && top && Math.abs(x - (b.x0 + fi / g.perPx)) < (TOUCH ? 14 : 8) && w > 24) zone = "fadein";
    else if (on && top && Math.abs(x - (b.x1 - fo / g.perPx)) < (TOUCH ? 14 : 8) && w > 24) zone = "fadeout";
    else if (x - b.x0 < EDGE && w > 3 * EDGE) zone = "in";
    else if (b.x1 - x < EDGE && w > 3 * EDGE) zone = "out";
    best = { ti, clip: c.id, zone };
    if (x >= b.x0 && x <= b.x1) break;
  }
  return best || { ti };
}
const gridMode = () => (S.grid === "auto" ? (S.host.app.spanBars <= 8 ? "beat" : "bar") : S.grid);
function snapped(t, e, ignore = null, tol = 6) {
  if (e.altKey || S.grid === "off") return { t, by: null };
  const g = geom(), edges = [S.host.app.t, 0];
  for (const tr of S.doc.tracks) for (const c of T.clipsOf(S.doc, tr)) if (!ignore || !ignore.has(c.id)) { edges.push(c.t, T.clipEnd(c, srcDur(c))); }
  return T.snapTime(t, S.host.clock(), gridMode(), edges, tol * g.perPx);
}

// ---------------------------------------------------------------- drawing
function draw() {
  if (!S.open || !S.box || !S.host.getDoc()) return;
  const b = S.box, g = geom(), host = S.host;
  const [c2, W, H] = host.fit(b.cv, S.doc.tracks.length * ROW + (S.doc.tracks.length < 3 ? ROW : 0));
  b.cv.style.height = H + "px";
  c2.clearRect(0, 0, W, H);
  const ok = new Set(T.audible(S.doc));
  c2.font = "11px system-ui, sans-serif"; c2.textBaseline = "alphabetic";
  c2.save(); c2.beginPath(); c2.rect(g.L, 0, W - g.L, H); c2.clip();
  S.doc.tracks.forEach((track, ti) => {
    const y = ti * ROW;
    c2.fillStyle = ti % 2 ? "rgba(255,255,255,.025)" : "rgba(255,255,255,.012)"; c2.fillRect(g.L, y, W - g.L, ROW);
  });
  for (let bar = Math.floor(host.show().bar(g.start)); bar <= Math.ceil(host.show().bar(g.start + g.seconds)); bar++) {
    const x = g.px(host.show().timeOfBar(bar)), major = (bar - 1) % 4 === 0;
    c2.fillStyle = `rgba(255,255,255,${major ? .3 : .1})`; c2.fillRect(Math.round(x), 0, 1, H);
  }
  S.doc.tracks.forEach((track, ti) => {
    const y = ti * ROW, live = ok.has(track.id);
    c2.fillStyle = "rgba(255,255,255,.12)"; c2.fillRect(g.L, y, W - g.L, 1);
    if (track.kind === "song") { drawSong(c2, g, ti, track, live); return; }
    for (const clip of track.clips) drawClip(c2, g, ti, track, clip, live);
    if (S.drop && S.drop.ti === ti) { c2.fillStyle = "rgba(143,179,255,.12)"; c2.fillRect(g.L, y, W - g.L, ROW); c2.strokeStyle = SNAP; c2.strokeRect(g.L + .5, y + .5, W - g.L - 1, ROW - 1); }
  });
  if (S.doc.tracks.length === 1) {                           // the empty state
    c2.fillStyle = "rgba(255,255,255,.4)";
    c2.fillText("No extra tracks yet. + track adds an audio track for stingers, voices, fx or ambience;", g.L + 12, ROW + 20);
    c2.fillText("add audio places a file at the playhead (or drop audio files here).", g.L + 12, ROW + 36);
  }
  const dr = S.drag;
  if (dr && dr.guide !== undefined && dr.guide !== null) {
    const x = Math.round(g.px(dr.guide));
    c2.fillStyle = SNAP; c2.fillRect(x, 0, 1, H);
    const txt = `bar ${host.show().bar(dr.guide).toFixed(2)}  ${mmss(dr.guide)}.${Math.floor(dr.guide * 10 % 10)}${dr.by ? "  " + dr.by : ""}`, tw = c2.measureText(txt).width + 8;
    const tx = Math.min(x + 3, W - tw - 2), ty = clamp(S.scroll + 2, 0, Math.max(0, H - 16));
    c2.fillStyle = "rgba(15,18,26,.92)"; c2.fillRect(tx, ty, tw, 16); c2.fillStyle = SNAP; c2.fillText(txt, tx + 4, ty + 12);
  }
  c2.fillStyle = SEL; c2.fillRect(Math.round(g.px(host.app.t)) - 1, 0, 2, H);
  c2.restore();
  // the label column background (the DOM headers sit on it)
  c2.fillStyle = "#0d1017"; c2.fillRect(0, 0, g.L - 1, H);
  c2.fillStyle = "rgba(255,255,255,.1)"; c2.fillRect(g.L - 1, 0, 1, H);
  drawAxis(g);
}
function drawAxis(g) {
  const a = S.box.axis, [c2, W] = S.host.fit(a, AXIS), host = S.host;
  c2.clearRect(0, 0, W, AXIS); c2.fillStyle = "#0f121a"; c2.fillRect(0, 0, W, AXIS);
  c2.fillStyle = "rgba(255,255,255,.12)"; c2.fillRect(0, AXIS - 1, W, 1);
  c2.font = "10px system-ui, sans-serif"; c2.fillStyle = "rgba(255,255,255,.5)";
  c2.fillText(`snap ${S.grid === "auto" ? gridMode() + " (auto)" : S.grid}`, 8, 10);
  c2.save(); c2.beginPath(); c2.rect(g.L, 0, W - g.L, AXIS); c2.clip();
  const barPx = (W - g.L) / (g.seconds * host.show().bpm / 240), every = g.seconds < 80 ? 1 : 4;
  for (let b = Math.floor(host.show().bar(g.start)); b <= Math.ceil(host.show().bar(g.start + g.seconds)); b++) {
    const x = g.px(host.show().timeOfBar(b)), major = (b - 1) % 4 === 0;
    c2.fillStyle = `rgba(255,255,255,${major ? .45 : .22})`; c2.fillRect(Math.round(x), major ? 3 : 8, 1, AXIS);
    if ((b - 1) % every === 0 && barPx * every >= 22) { c2.fillStyle = "rgba(255,255,255,.6)"; c2.fillText(String(b), x + 3, 10); }
  }
  c2.fillStyle = SEL; c2.fillRect(Math.round(g.px(host.app.t)) - 1, 0, 2, AXIS);
  c2.restore();
}
function wave(c2, g, x0, x1, y0, y1, levels, pos, gain, envFn, color) {   // mirrored peaks from x0 to x1 (pixels), pos(t) -> source seconds
  if (!levels) return;
  const mid = (y0 + y1) / 2, half = (y1 - y0) / 2 - 2, a = Math.max(x0, g.L), b = Math.min(x1, g.W);
  c2.fillStyle = color;
  for (let x = Math.floor(a); x < b; x++) {
    const t = g.time(x), s0 = pos(t), s1 = pos(t + g.perPx);
    const p = peakAt(levels, Math.min(s0, s1), Math.max(s0, s1, s0 + 1e-4)) * gain * (envFn ? envFn(t) : 1), h = Math.min(1, p) * half;
    c2.fillRect(x, mid - h, 1, Math.max(1, 2 * h));
  }
}
function drawSong(c2, g, ti, track, live) {
  const y = ti * ROW, dur = songEntry.dur || S.host.show().duration, x0 = g.px(0), x1 = g.px(dur);
  c2.globalAlpha = live ? 1 : .35;
  c2.fillStyle = rgba(track.color, .2); c2.fillRect(x0, y + 3, x1 - x0, ROW - 6);
  wave(c2, { ...g, time: g.time }, x0, x1, y + 3, y + ROW - 3, songEntry.pyr, (t) => clamp(t, 0, dur), 1, null, rgba(track.color, .75));
  c2.fillStyle = "rgba(255,255,255,.6)";
  const f = S.host.songFile();
  c2.fillText(f ? f.name : "no song: choose a music file (it plays from the left panel)", Math.max(x0, g.L) + 6, y + 14);
  c2.globalAlpha = 1;
}
function drawClip(c2, g, ti, track, clip, live) {
  const b = clipBox(g, ti, clip), src = T.sourceOf(S.doc, clip.src), buf = buffers.get(clip.src);
  if (b.x1 < g.L || b.x0 > g.W) return;
  const on = S.sel.has(clip.id), hot = S.hover && S.hover.clip === clip.id, w = Math.max(3, b.x1 - b.x0), h = b.y1 - b.y0;
  const missing = buf && (buf.state === "missing" || buf.state === "error");
  c2.save();
  c2.globalAlpha = live ? 1 : .4;
  c2.beginPath(); c2.roundRect(b.x0, b.y0, w, h, 4); c2.clip();
  c2.fillStyle = rgba(track.color, on ? .55 : .32); c2.fillRect(b.x0, b.y0, w, h);
  const sd = srcDur(clip), lin = T.dbToLin(clip.gain_db), [fi, fo] = T.fades(clip, b.len);
  const pos = (t) => { let u = (t - clip.t) * clip.rate; if (clip.loop && sd > clip.in) u = u - Math.floor(u / (sd - clip.in)) * (sd - clip.in); return clip.in + u; };
  if (buf && buf.pyr) wave(c2, g, b.x0, b.x1, b.y0, b.y1, buf.pyr, pos, lin, (t) => T.envAt(clip, b.len, t - clip.t), "rgba(255,255,255,.62)");
  else if (buf && buf.state === "loading") { c2.fillStyle = "rgba(255,255,255,.08)"; c2.fillRect(b.x0, b.y0 + h / 2 - 1, w, 2); }
  if (clip.loop && sd > clip.in) {                          // where the source starts again
    c2.fillStyle = "rgba(255,255,255,.35)";
    const span = (sd - clip.in) / clip.rate;
    for (let t = clip.t + span; t < clip.t + b.len - 1e-6; t += span) c2.fillRect(Math.round(g.px(t)), b.y0, 1, h);
  }
  if (fi > 0 || fo > 0) {                                    // the fades as slopes
    c2.fillStyle = "rgba(0,0,0,.28)";
    if (fi > 0) { const fx = fi / g.perPx; c2.beginPath(); c2.moveTo(b.x0, b.y0); c2.lineTo(b.x0 + fx, b.y0); c2.lineTo(b.x0, b.y1); c2.closePath(); c2.fill(); }
    if (fo > 0) { const fx = fo / g.perPx; c2.beginPath(); c2.moveTo(b.x1, b.y0); c2.lineTo(b.x1 - fx, b.y0); c2.lineTo(b.x1, b.y1); c2.closePath(); c2.fill(); }
  }
  if (track.lock) {                                          // hatch: not editable
    c2.strokeStyle = "rgba(154,163,181,.28)"; c2.lineWidth = 1; c2.beginPath();
    for (let x = b.x0 - h; x < b.x1; x += 8) { c2.moveTo(x, b.y1); c2.lineTo(x + h, b.y0); }
    c2.stroke();
  }
  if (missing) {
    c2.strokeStyle = "rgba(224,103,106,.5)"; c2.lineWidth = 1; c2.beginPath();
    for (let x = b.x0 - h; x < b.x1; x += 6) { c2.moveTo(x, b.y1); c2.lineTo(x + h, b.y0); }
    c2.stroke();
  }
  c2.beginPath(); c2.rect(Math.max(b.x0, g.L) + 1, b.y0, Math.max(0, Math.min(b.x1, g.W) - Math.max(b.x0, g.L) - 2), h); c2.clip();
  const bits = [src ? src.name : "?"];
  if (missing) bits.push("missing: add the file again");
  if (clip.gain_db) bits.push(`${clip.gain_db > 0 ? "+" : ""}${r2(clip.gain_db)} dB`);
  if (clip.rate !== 1) bits.push(`x${r2(clip.rate)}`);
  if (clip.loop) bits.push("loop");
  const text = bits.join("  "), tx = Math.max(b.x0, g.L) + 5;
  c2.fillStyle = "rgba(10,12,18,.55)"; c2.fillRect(tx - 3, b.y0 + 1, c2.measureText(text).width + 6, 14);
  c2.fillStyle = "rgba(255,255,255,.95)"; c2.fillText(text, tx, b.y0 + 12);
  c2.restore();
  c2.save();
  c2.beginPath(); c2.roundRect(b.x0 + .5, b.y0 + .5, w - 1, h - 1, 4);
  if (on) { c2.strokeStyle = SEL; c2.lineWidth = 1.5; c2.stroke(); } else if (hot) { c2.strokeStyle = "rgba(255,255,255,.75)"; c2.lineWidth = 1; c2.stroke(); }
  else { c2.strokeStyle = rgba(track.color, .8); c2.lineWidth = 1; c2.stroke(); }
  if ((on || hot) && !track.lock && w > 24) {                // fade handles
    for (const x of [b.x0 + fi / g.perPx, b.x1 - fo / g.perPx]) { c2.fillStyle = on ? SEL : "#fff"; c2.fillRect(Math.round(x) - 3, b.y0, 6, 6); }
  }
  c2.restore();
}

// ---------------------------------------------------------------- interaction
function row(y) { return Math.floor(y / ROW); }
function selectOnly(ids, primary = null) { S.sel = new Set(ids); S.primary = primary ?? (ids.length ? ids[ids.length - 1] : null); inspector(); S.host.dirty(); }
function pointerXY(e) { const r = cv().getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
const clipLabel = (verb, ids) => {
  const names = ids.map((i) => { const f = T.findClip(S.doc, i); const s = f && T.sourceOf(S.doc, f.clip.src); return s ? s.name : i; });
  return ids.length === 1 ? `${verb} ${names[0]}` : `${verb} ${ids.length} clips`;
};
function onDown(e) {
  if (e.button > 0) return;
  S.focused = true;
  closeMenu();
  const [x, y] = pointerXY(e), hit = hitTest(x, y), host = S.host;
  if (!hit) { selectOnly([]); return; }
  S.track = S.doc.tracks[hit.ti].id;
  if (!hit.clip) {                                           // empty space: the track is selected, the clips are not
    if (!(e.shiftKey || e.ctrlKey || e.metaKey)) selectOnly([]);
    heads(); inspector(); host.dirty(); return;
  }
  const mod = e.shiftKey || e.ctrlKey || e.metaKey;
  if (mod) { if (S.sel.has(hit.clip)) S.sel.delete(hit.clip); else S.sel.add(hit.clip); S.primary = hit.clip; inspector(); host.dirty(); if (S.sel.has(hit.clip) === false) return; }
  else if (!S.sel.has(hit.clip)) selectOnly([hit.clip]);
  else S.primary = hit.clip;
  const f = T.findClip(S.doc, hit.clip);
  if (f.track.lock) { host.status("this track is locked: unlock it (L) to edit its clips"); capture(e); S.drag = null; return; }
  const g = geom(), ids = [...S.sel];
  capture(e);
  S.drag = { mode: hit.zone, id: hit.clip, ids, doc0: S.doc, before: S.text, x0: x, y0: y, row0: hit.ti, moved: false, grab: g.time(x) - f.clip.t, len: T.clipLen(f.clip, srcDur(f.clip)), t0: f.clip.t, guide: null, by: null, touch: e.pointerType === "touch" };
  host.dirty();
}
function capture(e) { try { cv().setPointerCapture(e.pointerId); } catch { /* gone */ } }
function onMove(e) {
  const [x, y] = pointerXY(e), d = S.drag, g = geom();
  if (!d) {
    const hit = hitTest(x, y), was = S.hover;
    S.hover = hit && hit.clip ? { clip: hit.clip, zone: hit.zone } : null;
    const locked = hit && hit.clip && S.doc.tracks[hit.ti].lock;
    cv().style.cursor = !hit || !hit.clip ? "default" : locked ? "not-allowed" : hit.zone === "in" || hit.zone === "out" ? "ew-resize" : hit.zone.startsWith("fade") ? "pointer" : "grab";
    if ((was && was.clip) !== (S.hover && S.hover.clip) || (was && was.zone) !== (S.hover && S.hover.zone)) S.host.dirty();
    return;
  }
  if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 4) return;
  d.moved = true;
  cv().style.cursor = d.mode === "in" || d.mode === "out" ? "ew-resize" : "grabbing";
  const t = g.time(x), ignore = new Set(d.ids);
  let next = d.doc0;
  if (d.mode === "body") {
    const raw = t - d.grab, s0 = snapped(raw, e, ignore), s1 = snapped(raw + d.len, e, ignore);
    let start = raw, by = null, guide = null;
    if (s0.by && (!s1.by || Math.abs(s0.t - raw) <= Math.abs(s1.t - raw - d.len))) { start = s0.t; by = s0.by; guide = start; }
    else if (s1.by) { start = s1.t - d.len; by = s1.by; guide = s1.t; }
    d.guide = guide; d.by = by;
    next = T.moveClips(d.doc0, d.ids, Math.max(start, 0) - d.t0, clamp(row(y), 0, S.doc.tracks.length - 1) - d.row0);
  } else if (d.mode === "in" || d.mode === "out") {
    const s = snapped(t, e, ignore);
    d.guide = s.by ? s.t : null; d.by = s.by;
    next = T.trimClip(d.doc0, d.id, d.mode, s.t);
  } else {
    const f = T.findClip(d.doc0, d.id), len = T.clipLen(f.clip, srcDur(f.clip));
    d.guide = null; d.by = null;
    next = d.mode === "fadein" ? T.setClip(d.doc0, d.id, { fade_in: clamp(t - f.clip.t, 0, len) }) : T.setClip(d.doc0, d.id, { fade_out: clamp(f.clip.t + len - t, 0, len) });
  }
  setModel(next, { live: true });
}
function onUp() {
  const d = S.drag;
  if (!d) return;
  S.drag = null;
  cv().style.cursor = "default";
  if (d.moved) {
    const label = d.mode === "body" ? clipLabel("move", d.ids) : d.mode === "in" ? clipLabel("trim start of", [d.id]) : d.mode === "out" ? clipLabel("trim end of", [d.id]) : clipLabel(d.mode === "fadein" ? "fade in" : "fade out", [d.id]);
    const next = S.doc;
    S.doc = T.loads(d.before); S.text = d.before;                   // commit() compares against the text from before the gesture
    commit(label, next);
  }
  S.host.dirty();
}
function onDouble(e) {
  const [x, y] = pointerXY(e), hit = hitTest(x, y);
  if (hit && hit.clip) auditionClip(hit.clip);
}
// the menus of the tracks panel go through ctxmenu.js (the one contextmenu listener of the page): providers for a track header and for the canvas
function clipMenu(clip) {
  return CM.fromLegacy([{ label: "Play this clip", fn: () => auditionClip(clip) }, { label: "Split at playhead", hint: "Ctrl+E", fn: splitAtPlayhead },
    { label: "Duplicate", hint: "Ctrl+D", fn: duplicateSel }, { label: "Delete", hint: "Del", fn: deleteSel, danger: true }]);
}
function contextItems(ev) {
  S.focused = true;
  if (ev.synthetic) {                                          // opened by the keyboard: the selected clip, else the current track
    const id = S.primary && T.findClip(S.doc, S.primary) ? S.primary : null;
    if (id) return clipMenu(id);
    const tr = S.track && T.findTrack(S.doc, S.track);
    return tr ? CM.fromLegacy(trackMenu(tr)) : null;
  }
  const [x, y] = pointerXY(ev), hit = hitTest(x, y);
  if (hit && hit.clip) {
    if (!S.sel.has(hit.clip)) selectOnly([hit.clip]);
    S.track = S.doc.tracks[hit.ti].id;
    return clipMenu(hit.clip);
  }
  if (hit) { S.track = S.doc.tracks[hit.ti].id; heads(); return CM.fromLegacy(trackMenu(S.doc.tracks[hit.ti])); }
  return null;
}
function trackMenu(track) {
  const items = [{ label: "Add audio here", hint: "Alt+A", fn: () => addAudioMenu(null, track.id) }];
  if (track.kind !== "song") items.push({ label: "Rename", fn: () => renameTrack(track.id) }, { label: "Delete track", fn: () => commit(`delete track ${track.name}`, T.removeTrack(S.doc, track.id)), danger: true });
  return items;
}

// ---------------------------------------------------------------- commands
function targets() {                                         // the clips a command acts on: the selection
  return [...S.sel].filter((id) => T.findClip(S.doc, id));
}
function splitAtPlayhead() {
  const t = S.host.app.t;
  let ids = targets();
  const under = (c) => { const len = T.clipLen(c, srcDur(c)); return t > c.t + 0.005 && t < c.t + len - 0.005; };
  ids = ids.filter((i) => under(T.findClip(S.doc, i).clip));
  if (!ids.length && !S.sel.size) {
    const tr = S.track && T.findTrack(S.doc, S.track);
    const pool = tr && tr.kind !== "song" ? [tr] : S.doc.tracks.filter((x) => x.kind !== "song");
    ids = pool.filter((x) => !x.lock).flatMap((x) => x.clips.filter(under).map((c) => c.id));
  }
  if (!ids.length) { S.host.status("nothing to split under the playhead"); return; }
  const before = new Set(S.doc.tracks.flatMap((x) => x.clips.map((c) => c.id)));
  const next = T.splitAt(S.doc, ids, t);
  if (next === S.doc) { S.host.status("those clips are on a locked track"); return; }
  const added = next.tracks.flatMap((x) => x.clips.map((c) => c.id)).filter((i) => !before.has(i));
  const label = clipLabel("split", ids);
  if (commit(label, next)) selectOnly([...ids, ...added], added[added.length - 1]);
}
function duplicateSel() {
  const ids = targets();
  if (!ids.length) { S.host.status("select a clip first"); return; }
  const before = new Set(S.doc.tracks.flatMap((x) => x.clips.map((c) => c.id)));
  const next = T.duplicateClips(S.doc, ids);
  if (next === S.doc) { S.host.status("those clips are on a locked track"); return; }
  const added = next.tracks.flatMap((x) => x.clips.map((c) => c.id)).filter((i) => !before.has(i));
  if (commit(clipLabel("duplicate", ids), next)) selectOnly(added);
}
function deleteSel() {
  const ids = targets();
  if (!ids.length) return;
  const next = T.deleteClips(S.doc, ids);
  if (next === S.doc) { S.host.status("those clips are on a locked track"); return; }
  const label = clipLabel("delete", ids);
  commit(label, next); selectOnly([]);
}
function nudge(dir, e) {
  const ids = targets();
  if (!ids.length) return false;
  const f = T.findClip(S.doc, ids[0]), clock = S.host.clock(), bar = T.barAt(clock, f.clip.t);
  const dt = e.altKey ? 0.01 * dir : T.timeAt(clock, bar + (e.shiftKey ? 1 : 0.25) * dir) - f.clip.t;
  commit(clipLabel("nudge", ids), T.moveClips(S.doc, ids, dt, 0));
  return true;
}
function newTrack(kind) {
  const next = T.addTrack(S.doc, kind), t = next.tracks[next.tracks.length - 1];
  if (commit(`add track ${t.name}`, next)) { S.track = t.id; heads(); sizeBox(); scrollToTrack(t.id); }
}
function scrollToTrack(id) {
  const i = S.doc.tracks.findIndex((t) => t.id === id), sc = S.box.scroll;
  if (i < 0) return;
  if (i * ROW < sc.scrollTop) sc.scrollTop = i * ROW; else if ((i + 1) * ROW > sc.scrollTop + sc.clientHeight) sc.scrollTop = (i + 1) * ROW - sc.clientHeight;
}
function renameTrack(id) {
  const h = S.box.rowsEl.querySelector(`.tk-h[data-id="${id}"] .tk-name`);
  if (h) h.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
}
function auditionClip(id) {
  const f = T.findClip(S.doc, id), buf = f && buffers.get(f.clip.src);
  stopAudition();
  if (!buf || !buf.buf) { S.host.status("that clip has no sound loaded"); return; }
  const len = T.clipLen(f.clip, srcDur(f.clip)), stop = S.player.audition(buf.buf, f.clip.in, len, f.clip.gain_db + f.track.gain_db, f.clip.rate, T.panOf(f.track, f.clip));
  S.audition = { stop, until: performance.now() + len * 1000 };
  setTimeout(() => { if (S.audition && performance.now() >= S.audition.until) S.audition = null; }, len * 1000 + 50);
}
function stopAudition() { if (S.audition) { S.audition.stop(); S.audition = null; } }

// ---------------------------------------------------------------- adding audio
const AUDIO = /\.(wav|mp3|m4a|aac|flac|ogg|oga|opus|aiff?)$/i;
function pickTrack(ids = null) {                             // where new audio goes: the selected track, else the first free one, else a new fx track
  const sel = S.track && T.findTrack(S.doc, S.track);
  if (ids) return T.findTrack(S.doc, ids);
  if (sel && sel.kind !== "song" && !sel.lock) return sel;
  return S.doc.tracks.find((t) => t.kind !== "song" && !t.lock) || null;
}
async function addAudio(files, { t = null, trackId = null } = {}) {
  const host = S.host, list = [...files].filter((f) => f.type.startsWith("audio/") || AUDIO.test(f.name));
  if (!list.length) { host.status("not audio the browser can read"); return; }
  let doc = S.doc, track = pickTrack(trackId), at = t ?? host.app.t, ids = [], dropped = 0;
  if (!track) { doc = T.addTrack(doc, "fx"); track = doc.tracks[doc.tracks.length - 1]; }
  for (const file of list) {
    const key = `${file.name}|${file.size}`;
    let entry = { key, state: "loading", buf: null, pyr: null, dur: 0 };
    try { await fill(entry, file); } catch { host.status(`${file.name}: this browser cannot decode it`); dropped++; continue; }
    memory.set(key, file);
    await dbPut({ key, name: file.name, type: "audio", blob: file.slice(0, file.size, file.type), duration: entry.dur });
    let src = doc.sources.find((s) => s.kind !== "song" && (s.file === key || (stem(s.name) === stem(file.name) && buffers.get(s.id) && buffers.get(s.id).state === "missing")));
    if (!src) { doc = T.addSource(doc, { name: stem(file.name), kind: track.kind, file: key, dur: Math.round(entry.dur * 1000) / 1000 }); src = doc.sources[doc.sources.length - 1]; }
    else doc = T.addSource(doc, { ...src, file: key, dur: Math.round(entry.dur * 1000) / 1000 });
    entry.key = key; buffers.set(src.id, entry);
    const id = T.nextId(doc, "c");
    doc = T.addClip(doc, track.id, { src: src.id, t: at });
    ids.push(id);
    at += entry.dur;
  }
  if (!ids.length) return;
  const name = T.sourceOf(doc, T.findClip(doc, ids[0]).clip.src).name;
  if (commit(ids.length === 1 ? `add clip ${name}` : `add ${ids.length} clips`, doc)) { S.track = track.id; selectOnly(ids); heads(); scrollToTrack(track.id); open(true); }
  host.status(`added ${ids.length} clip${ids.length === 1 ? "" : "s"} to ${track.name}${dropped ? `, ${dropped} not readable` : ""}`);
}
function addAudioMenu(e, trackId = null) {
  const files = S.host.files().filter((f) => f.type === "audio"), items = [{ label: "Choose a file...", hint: "Alt+A", fn: () => { S.pendingTrack = trackId; S.box.picker.click(); } }];
  if (files.length) {
    items.push({ sep: true, label: "From your files" });
    for (const f of files.slice(0, 8)) items.push({ label: f.name, fn: () => addAudio([new File([f.blob], f.name, { type: f.blob.type })], { trackId }) });
  }
  const r = (e ? e.currentTarget : S.box.addBtn).getBoundingClientRect();
  menu(items, r.left, r.top, true);
}

// ---------------------------------------------------------------- menus
function closeMenu() { if (S.menu) { S.menu.remove(); S.menu = null; } }
function menu(items, x, y, above = false) {
  closeMenu();
  const m = el("div", { className: "tk-menu", role: "menu" });
  for (const it of items) {
    if (it.sep) { m.append(el("div", { className: "tk-sep", textContent: it.label || "" })); continue; }
    const b = el("button", { className: "tk-mi" + (it.danger ? " danger" : ""), role: "menuitem", disabled: !!it.disabled, onclick: () => { closeMenu(); it.fn(); } },
      el("span", { textContent: it.label }), el("span", { className: "tk-hint", textContent: it.hint || "" }));
    if (it.swatch) b.prepend(el("i", { className: "tk-sw", style: `background:${it.swatch}` }));
    m.append(b);
  }
  document.body.append(m);
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = clamp(x, 4, innerWidth - w - 4) + "px";
  m.style.top = clamp(above ? y - h - 4 : y, 4, innerHeight - h - 4) + "px";
  S.menu = m;
  m.querySelector("button:not(:disabled)")?.focus();
  m.addEventListener("keydown", (e) => {
    const bs = [...m.querySelectorAll("button:not(:disabled)")], i = bs.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); bs[(i + 1) % bs.length].focus(); } else if (e.key === "ArrowUp") { e.preventDefault(); bs[(i - 1 + bs.length) % bs.length].focus(); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeMenu(); }
  });
}
addEventListener("pointerdown", (e) => { if (S.menu && !S.menu.contains(e.target)) closeMenu(); }, true);

// ---------------------------------------------------------------- track headers (DOM, over the label column of the canvas)
function heads() {
  if (!S.box) return;
  const root = S.box.rowsEl, tracks = S.doc.tracks;
  const sig = JSON.stringify([tracks.map((t) => [t.id, t.name, t.kind, t.color]), ROW]);
  if (sig !== S.heads) {
    S.heads = sig;
    const act = document.activeElement, mine = act && root.contains(act) ? { id: act.closest(".tk-h")?.dataset.id, k: act.dataset.k } : null;
    root.querySelectorAll(".tk-h").forEach((n) => n.remove());
    tracks.forEach((t, i) => {
      const song = t.kind === "song";
      const flag = (letter, key, tip) => el("button", { className: `tk-ms ${letter.toLowerCase()}`, textContent: letter, tip, "aria-label": `${tip} ${t.name}`,
        onclick: (e) => { e.stopPropagation(); S.focused = true; toggleFlag(t.id, key); } });
      const mute = flag("M", "mute", "Mute"), solo = flag("S", "solo", "Solo"), lock = song ? null : flag("L", "lock", "Lock");
      mute.dataset.k = "mute"; solo.dataset.k = "solo"; if (lock) lock.dataset.k = "lock";
      const gain = el("input", { type: "range", min: -60, max: song ? 0 : 12, step: 0.5, value: 0, className: "tk-gain", "aria-label": `gain of ${t.name}` });
      gain.dataset.k = "gain";
      gain.oninput = () => { gestureBegin(); setModel(T.setTrack(S.doc, t.id, { gain_db: +gain.value }), { live: true }); gain.dataset.tip = gainTip(+gain.value); };
      gain.onchange = () => gestureEnd(`gain ${t.name} ${+gain.value > 0 ? "+" : ""}${gain.value} dB`);
      gain.ondblclick = () => { gestureBegin(); setModel(T.setTrack(S.doc, t.id, { gain_db: 0 }), { live: true }); gestureEnd(`gain ${t.name} 0 dB`); };
      const name = el("span", { className: "tk-name", textContent: t.name, tip: song ? "The song. It plays from the left panel; M, S and the gain here act on it" : `${t.name} (${t.kind}). Double-click to rename` });
      name.ondblclick = (e) => { e.stopPropagation(); if (!song) rename(name, t); };
      const del = song ? null : el("button", { className: "tk-x", textContent: "\u00d7", tip: "Delete this track (Ctrl+Z brings it back)", "aria-label": `delete track ${t.name}`,
        onclick: (e) => { e.stopPropagation(); commit(`delete track ${t.name}`, T.removeTrack(S.doc, t.id)); } });
      if (del) del.dataset.k = "x";
      const h = el("div", { className: "tk-h", style: `top:${i * ROW}px;height:${ROW}px`, tabIndex: -1 }, el("div", { className: "tk-l1" }, el("i", { className: "tk-sw", style: `background:${t.color}` }), name, del),
        el("div", { className: "tk-l2" }, mute, solo, lock, gain));
      h.dataset.id = t.id;
      h.addEventListener("pointerdown", () => { S.focused = true; if (S.track !== t.id) { S.track = t.id; heads(); inspector(); S.host.dirty(); } });
      root.append(h);
    });
    if (mine && mine.k) root.querySelector(`.tk-h[data-id="${mine.id}"] [data-k="${mine.k}"]`)?.focus();
  }
  const ok = new Set(T.audible(S.doc));
  root.querySelectorAll(".tk-h").forEach((h) => {                      // the state of each header, patched in place (focus and drags survive)
    const t = T.findTrack(S.doc, h.dataset.id);
    if (!t) return;
    h.classList.toggle("cur", t.id === S.track); h.classList.toggle("quiet", !ok.has(t.id));
    for (const b of h.querySelectorAll(".tk-ms")) { const on = !!t[b.dataset.k]; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
    const g = h.querySelector(".tk-gain");
    if (g && document.activeElement !== g && !S.gesture) { const v = Math.min(t.gain_db, +g.max); if (+g.value !== v) g.value = v; g.dataset.tip = gainTip(t.gain_db); }
  });
  root.style.height = Math.max(tracks.length + (tracks.length < 3 ? 1 : 0), 1) * ROW + "px";
}
const gainTip = (v) => `gain ${v > 0 ? "+" : ""}${v} dB (double-click: 0 dB)`;
function rename(node, t) {
  const input = el("input", { type: "text", value: t.name, className: "tk-rename", "aria-label": "track name" });
  node.replaceWith(input); input.focus(); input.select();
  const done = (ok) => { input.onblur = null; if (ok && input.value.trim() && input.value !== t.name) commit(`rename track ${t.name}`, T.setTrack(S.doc, t.id, { name: input.value.trim() })); else { S.heads = ""; heads(); } };
  input.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") done(true); else if (e.key === "Escape") done(false); };
  input.onblur = () => done(true);
}
function toggleFlag(id, key) {
  const t = T.findTrack(S.doc, id), v = !t[key];
  const word = { mute: v ? "mute" : "unmute", solo: v ? "solo" : "unsolo", lock: v ? "lock" : "unlock" }[key];
  commit(`${word} ${t.name}`, T.setTrack(S.doc, id, { [key]: v }));
  S.heads = ""; heads();
}
function gestureBegin() { if (!S.gesture) S.gesture = { before: S.text, doc: S.doc }; }
function gestureEnd(label) {
  const g = S.gesture;
  if (!g) return;
  S.gesture = null;
  const next = S.doc;
  S.doc = T.loads(g.before); S.text = g.before;
  commit(label, next);
}

// ---------------------------------------------------------------- the inspector strip
function inspector() {
  if (!S.box) return;
  const b = S.box.insp, ids = targets(), f = ids.length ? T.findClip(S.doc, S.primary && ids.includes(S.primary) ? S.primary : ids[ids.length - 1]) : null;
  const tr = !f && S.track ? T.findTrack(S.doc, S.track) : null;
  const key = f ? "c" + ids.join(",") : tr ? "t" + tr.id : "";
  if (b.dataset.key === key && b.childElementCount) { updateValues(f, tr, ids); return; }
  b.dataset.key = key;
  b.replaceChildren();
  if (!f && !tr) { b.append(el("span", { className: "tk-empty", textContent: "Select a clip to edit its gain, fades, rate and loop. Click a track name to set its gain and pan." })); return; }
  const num = (label, field, min, max, step, tip, unit = "") => {
    const input = el("input", { type: "number", min, max, step, className: "tk-n", "aria-label": label });
    input.oninput = () => { if (input.value === "" || !isFinite(+input.value)) return; gestureBegin(); applyField(field, +input.value, ids, tr); };
    input.onchange = () => { if (input.value === "") { updateValues(f, tr, ids); return; } applyField(field, +input.value, ids, tr); gestureEnd(`${label.toLowerCase()} ${f ? clipLabel("of", ids).slice(3) : tr.name}`); };
    input.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") input.blur(); if (e.key === "Escape") { updateValues(f, tr, ids); input.blur(); } };
    return el("label", { className: "tk-f", tip }, el("span", { textContent: label }), input, unit ? el("em", { textContent: unit }) : null);
  };
  if (f) {
    const s = T.sourceOf(S.doc, f.clip.src);
    b.append(el("span", { className: "tk-who", textContent: ids.length > 1 ? `${ids.length} clips` : s ? s.name : f.clip.id, tip: s ? `${s.name} (${r2(s.dur)} s)` : "" }),
      num("Gain", "gain_db", -60, 24, 0.5, "Clip gain in dB", "dB"), num("Fade in", "fade_in", 0, 600, 0.05, "Fade in, seconds", "s"), num("Fade out", "fade_out", 0, 600, 0.05, "Fade out, seconds", "s"),
      num("Rate", "rate", 0.25, 4, 0.05, "Speed: 2 plays it an octave up in half the time", "x"), num("Pan", "pan", -1, 1, 0.1, "-1 left, 0 centre, +1 right"));
    const loop = el("input", { type: "checkbox", className: "tk-loop", "aria-label": "loop" });
    loop.onchange = () => { const v = loop.checked; commit(clipLabel(v ? "loop" : "unloop", ids), ids.reduce((d, i) => T.setClip(d, i, { loop: v, ...(v && T.findClip(d, i).clip.dur === null ? { dur: T.clipLen(T.findClip(d, i).clip, srcDur(T.findClip(d, i).clip)) } : {}) }), S.doc)); };
    b.append(el("label", { className: "tk-f", tip: "Repeat the source to fill the clip: drag its right edge to make it longer" }, el("span", { textContent: "Loop" }), loop));
    const note = el("input", { type: "text", className: "tk-note", placeholder: "note", "aria-label": "note" });
    note.oninput = () => { gestureBegin(); applyField("note", note.value, ids, tr); };
    note.onchange = () => gestureEnd(clipLabel("note on", ids));
    note.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter" || e.key === "Escape") note.blur(); };
    const play = el("button", { className: "tk-btn", textContent: "play clip", tip: "Hear this clip on its own (double-click it on the track)", onclick: () => auditionClip(f.clip.id) });
    b.append(el("label", { className: "tk-f grow" }, note), play, el("span", { className: "tk-read" }));
  } else {
    b.append(el("span", { className: "tk-who", textContent: tr.name }), num("Gain", "gain_db", -60, tr.kind === "song" ? 0 : 24, 0.5, "Track gain in dB", "dB"), num("Pan", "pan", -1, 1, 0.1, "Track pan"));
    if (tr.kind === "song") b.lastChild.hidden = true;
    b.append(el("span", { className: "tk-read", textContent: `${tr.kind}${tr.kind === "song" ? " (plays from the <audio> element)" : ` - ${tr.clips.length} clip${tr.clips.length === 1 ? "" : "s"}`}` }));
  }
  updateValues(f, tr, ids);
}
function applyField(field, value, ids, tr) {
  let d = S.doc;
  if (ids.length && T.findClip(d, ids[0])) { for (const i of ids) d = T.setClip(d, i, { [field]: value }); }
  else if (tr) d = T.setTrack(d, tr.id, { [field]: value });
  setModel(d, { live: true });
  S.host.dirty();
}
function updateValues(f, tr, ids) {
  const b = S.box.insp, src = f ? f.clip : tr;
  if (!src) return;
  const vals = { Gain: src.gain_db, "Fade in": src.fade_in, "Fade out": src.fade_out, Rate: src.rate, Pan: src.pan };
  b.querySelectorAll("label.tk-f").forEach((l) => {
    const k = l.querySelector("span") && l.querySelector("span").textContent, i = l.querySelector("input[type=number]");
    if (i && k in vals && document.activeElement !== i) i.value = String(Math.round(vals[k] * 1000) / 1000);
  });
  const loop = b.querySelector(".tk-loop"), note = b.querySelector(".tk-note");
  if (loop && f) loop.checked = !!f.clip.loop;
  if (note && f && document.activeElement !== note) note.value = f.clip.note;
  const read = b.querySelector(".tk-read");
  if (read && f) {
    const sd = srcDur(f.clip), len = T.clipLen(f.clip, sd);
    read.textContent = `bar ${r2(S.host.show().bar(f.clip.t))}  ${r2(len)} s  ends bar ${r2(S.host.show().bar(f.clip.t + len))}`;
  }
}

// ---------------------------------------------------------------- the panel
function sizeBox() {
  if (!S.box) return;
  const rows = Math.min(MAX_ROWS, Math.max(2, S.doc.tracks.length + (S.doc.tracks.length < 3 ? 1 : 0)));
  const room = Math.max(1, Math.floor((innerHeight - 380) / ROW));          // a short window shows fewer rows
  const shown = Math.max(1, Math.min(rows, room));
  S.box.scroll.style.height = shown * ROW + "px";
  const h = BAR + AXIS + shown * ROW + INSP;
  S.box.root.style.setProperty("--tkh", h + "px");
  document.body.style.setProperty("--tracksh", S.open ? h + "px" : "0px");
  if (!S.host.phone.matches) document.body.style.gridTemplateRows = S.open ? `minmax(0, 1fr) ${300 + h}px` : "";
  else document.body.style.gridTemplateRows = "";
}
export function open(on = !S.open) {
  S.open = !!on;
  if (!S.box) return;
  S.box.root.hidden = !S.open;
  S.box.toggle.classList.toggle("on", S.open);
  S.box.toggle.setAttribute("aria-pressed", String(S.open));
  document.body.classList.toggle("tk-open", S.open);
  if (S.open) PN.touch("tracks");
  try { localStorage.setItem("choreo.tracks.open", S.open ? "1" : "0"); } catch { /* blocked */ }
  if (S.open) { songEntry.state === "idle" && decodeSong(songEntry, S.host.songFile()); S.heads = ""; heads(); inspector(); }
  sizeBox(); S.host.dirty();
}
const CSS = `
#tracksbox { display: flex; flex-direction: column; flex: none; min-height: 0; height: var(--tkh, 200px); border-top: 1px solid var(--line, #252a35); background: #0b0d12; font-size: 12px; position: relative; }
#tracksbox[hidden] { display: none; }
.tk-bar { display: flex; align-items: center; gap: 6px; height: ${BAR}px; padding: 0 8px; flex: none; background: #0f121a; border-bottom: 1px solid var(--line, #252a35); }
.tk-title { font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--dim, #8b93a3); margin-right: 4px; }
.tk-btn, .tk-bar select { min-height: ${TOUCH ? 32 : 22}px; padding: 0 9px; font-size: 12px; line-height: 1; background: #1b2333; border: 1px solid #2c3750; border-radius: 4px; color: inherit; cursor: pointer; transition: background-color .09s, border-color .09s; }
.tk-btn:hover, .tk-bar select:hover { background: #26324c; border-color: #44506b; }
.tk-btn:focus-visible, .tk-ms:focus-visible, .tk-mi:focus-visible, .tk-x:focus-visible { outline: 2px solid var(--focus, #8fb3ff); outline-offset: 1px; }
.tk-btn.on { background: #35538f; border-color: #6d93e0; }
.tk-sp { flex: 1; }
.tk-keys { color: var(--faint, #7f8794); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tk-axis { flex: none; height: ${AXIS}px; position: relative; }
.tk-axis canvas { height: ${AXIS}px; }
.tk-scroll { flex: none; overflow-y: auto; overflow-x: hidden; position: relative; overscroll-behavior: contain; scrollbar-width: thin; }
.tk-rows { position: relative; }
.tk-rows canvas { position: absolute; left: 0; top: 0; width: 100%; touch-action: pan-y; }
.tk-h { position: absolute; left: 0; width: ${TOUCH ? 126 : 110}px; padding: 3px 5px 2px 6px; display: flex; flex-direction: column; justify-content: space-between; border-top: 1px solid rgba(255,255,255,.1); outline: none; transition: background-color .09s; }
.tk-h:hover { background: rgba(255,255,255,.05); } .tk-h.cur { background: rgba(255,216,50,.1); box-shadow: inset 2px 0 0 var(--sel, #ffd832); } .tk-h.quiet .tk-name { opacity: .45; }
.tk-l1, .tk-l2 { display: flex; align-items: center; gap: 3px; min-width: 0; }
.tk-sw { display: inline-block; flex: none; width: 8px; height: 8px; margin: 0 4px 0 0; border-radius: 2px; font-style: normal; }
.tk-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; cursor: default; }
.tk-rename { flex: 1; min-width: 0; height: 18px; padding: 0 3px; font-size: 12px; }
.tk-x { flex: none; width: 16px; height: 16px; padding: 0; line-height: 1; border: 0; background: transparent; color: #8b93a3; border-radius: 3px; opacity: 0; cursor: pointer; font-size: 14px; }
.tk-h:hover .tk-x, .tk-h:focus-within .tk-x { opacity: .8; } .tk-x:hover { background: #3a2226; color: var(--hide, #e0676a); opacity: 1; }
.tk-ms { flex: none; width: ${TOUCH ? 28 : 18}px; height: ${TOUCH ? 28 : 18}px; padding: 0; font-size: 11px; font-weight: 700; line-height: 1; background: transparent; border: 1px solid #2c3750; color: #8b93a3; border-radius: 4px; cursor: pointer; transition: background-color .09s, color .09s; }
.tk-ms:hover { color: #fff; border-color: #44506b; background: #1b2333; }
.tk-ms.on.s { background: var(--solo, #35d0c0); border-color: var(--solo, #35d0c0); color: #04201d; }
.tk-ms.on.m { background: var(--hide, #e0676a); border-color: var(--hide, #e0676a); color: #2b0a0b; }
.tk-ms.on.l { background: var(--lock, #9aa3b5); border-color: var(--lock, #9aa3b5); color: #12151c; }
.tk-gain { flex: 1; min-width: 0; width: 100%; height: 14px; padding: 0; margin: 0 0 0 3px; background: transparent; border: 0; accent-color: #6d93e0; cursor: pointer; }
.tk-insp { flex: none; height: ${INSP}px; display: flex; align-items: center; gap: 8px; padding: 0 8px; border-top: 1px solid var(--line, #252a35); background: #0f121a; overflow-x: auto; overflow-y: hidden; white-space: nowrap; ${TOUCH ? "flex-wrap: wrap; align-content: center; white-space: normal;" : ""} }
.tk-empty { color: var(--faint, #7f8794); }
.tk-who { font-weight: 600; max-width: 140px; overflow: hidden; text-overflow: ellipsis; flex: none; }
.tk-f { display: inline-flex !important; align-items: center; gap: 4px; flex: none; min-height: 0 !important; color: var(--dim, #8b93a3); }
.tk-f.grow { flex: 1 1 100px; min-width: 80px; } .tk-f em { font-style: normal; color: #6b7384; font-size: 11px; }
.tk-n { width: 58px; height: ${TOUCH ? 30 : 22}px; padding: 0 4px; font-size: 12px; font-variant-numeric: tabular-nums; }
.tk-note { width: 100%; min-width: 0; height: ${TOUCH ? 30 : 22}px; padding: 0 6px; font-size: 12px; }
.tk-read { margin-left: auto; flex: none; color: var(--faint, #7f8794); font-variant-numeric: tabular-nums; }
.tk-menu { position: fixed; z-index: 40; min-width: 190px; padding: 4px; display: flex; flex-direction: column; background: #151a26; border: 1px solid #39445e; border-radius: 6px; box-shadow: 0 6px 18px rgba(0,0,0,.5); }
.tk-mi { display: flex; align-items: center; gap: 8px; justify-content: space-between; text-align: left; border: 0; background: transparent; padding: ${TOUCH ? 8 : 4}px 8px; border-radius: 3px; color: inherit; font: inherit; cursor: pointer; }
.tk-mi span:first-of-type { flex: 1; } .tk-hint { color: var(--faint, #7f8794); font-size: 11px; }
.tk-mi:hover, .tk-mi:focus-visible { background: #26324c; } .tk-mi.danger { color: #f0a0a2; } .tk-mi:disabled { opacity: .4; }
.tk-sep { padding: 4px 8px 2px; font-size: 10px; letter-spacing: .08em; text-transform: uppercase; color: var(--faint, #7f8794); }
body { transition: grid-template-rows .12s; }
@media (prefers-reduced-motion: reduce) { body { transition: none; } }
@media (max-width: 900px), (max-height: 500px) and (pointer: coarse) {
  #tracksbox { display: none; }
  body[data-sheet="lanes"] #tracksbox:not([hidden]) { display: flex; }
  body.tk-open[data-sheet="lanes"] #lanesbox { height: 22dvh; }
  .tk-keys { display: none; }
  .tk-bar { overflow-x: auto; scrollbar-width: none; --pn-bg: #0f121a; }
}`;
function build() {
  const host = S.host;
  document.head.append(el("style", { textContent: CSS }));
  const picker = el("input", { type: "file", multiple: true, hidden: true, accept: "audio/*,.wav,.mp3,.m4a,.aac,.flac,.ogg,.opus,.aif,.aiff" });
  if (TOUCH) picker.removeAttribute("accept");
  picker.onchange = () => { addAudio([...picker.files], { trackId: S.pendingTrack }); S.pendingTrack = null; picker.value = ""; };
  const grid = el("select", { "aria-label": "snap", tip: "What a dragged clip snaps to (Alt while dragging: nothing)" },
    ...[["auto", "snap: auto"], ["beat", "snap: beat"], ["bar", "snap: bar"], ["off", "snap: off"]].map(([v, l]) => el("option", { value: v, textContent: l })));
  grid.onchange = () => { S.grid = grid.value; try { localStorage.setItem("choreo.tracks.grid", S.grid); } catch { /* blocked */ } host.dirty(); };
  try { const g = localStorage.getItem("choreo.tracks.grid"); if (g && ["auto", "beat", "bar", "off"].includes(g)) { S.grid = g; grid.value = g; } } catch { /* blocked */ }
  const newBtn = el("button", { id: "tkaddtrack", className: "tk-btn", textContent: "+ track", tip: "Add a track above the selected one: an audio track (stinger, voice, fx, ambience), an annotation or loupe track, a clip, or a template", "aria-haspopup": "menu" });
  newBtn.onclick = (e) => { e.stopPropagation(); S.focused = true; CM.openAt(newBtn); };      // the one shared menu: this panel's section, then the new-track section
  const addBtn = el("button", { className: "tk-btn", textContent: "add audio", tip: "Place an audio file at the playhead on the selected track (Alt+A). Or drop files on this panel", "aria-haspopup": "menu" });
  addBtn.onclick = (e) => { e.stopPropagation(); S.focused = true; addAudioMenu(e); };
  const splitBtn = el("button", { className: "tk-btn", textContent: "split", tip: "Cut the selected clips at the playhead (Ctrl+E)", onclick: () => { S.focused = true; splitAtPlayhead(); } });
  const bar = el("div", { className: "tk-bar" }, el("span", { className: "tk-title", textContent: "Tracks" }), newBtn, addBtn, splitBtn, grid, el("span", { className: "tk-sp" }),
    el("span", { className: "tk-keys", textContent: "Ctrl+E split   Ctrl+D duplicate   Del delete   Alt: no snap" }));
  const axis = el("canvas", { "aria-hidden": "true" }), cvs = el("canvas", { tabIndex: 0, "aria-label": "audio tracks: arrow keys pick a track, Ctrl+E splits, Ctrl+D duplicates, Delete removes the selected clips" });
  const rowsEl = el("div", { className: "tk-rows" }, cvs), scroll = el("div", { className: "tk-scroll" }, rowsEl);
  const insp = el("div", { className: "tk-insp" });
  const root = el("div", { id: "tracksbox", hidden: true }, bar, el("div", { className: "tk-axis" }, axis), scroll, insp, picker);
  const footer = document.querySelector("footer");
  footer.insertBefore(root, document.getElementById("mobilebar"));
  const toggle = el("button", { id: "tracksbtn", textContent: "tracks", tip: "Show the audio tracks panel (Alt+4)", "aria-pressed": "false", onclick: () => PN.toggle("tracks") });
  const anchor = document.getElementById("fxlanes");
  (anchor ? anchor.closest("label") : document.querySelector("#transport .extra")).after(toggle);
  PN.register({ id: "tracks", title: "Audio tracks", els: root, head: bar, collapsible: true, keys: "Alt+4", dock: "bottom", ext: { get: () => S.open, set: (v) => open(v) } });
  S.box = { root, cv: cvs, axis, rowsEl, scroll, insp, picker, toggle, addBtn, grid };
  scroll.addEventListener("scroll", () => { S.scroll = scroll.scrollTop; host.dirty(); });
  cvs.addEventListener("pointerdown", onDown);
  cvs.addEventListener("pointermove", onMove);
  for (const type of ["pointerup", "pointercancel"]) cvs.addEventListener(type, onUp);
  cvs.addEventListener("dblclick", onDouble);
  CM.register("#tracksbox .tk-bar #tkaddtrack", () => ["stinger", "voice", "fx", "ambience"].map((k) => ({ label: `Add ${k} track`, keys: "", swatch: T.COLORS[k], run: () => newTrack(k) })));
  CM.register("#tracksbox .tk-rows > canvas", (el, ev) => contextItems(ev));
  CM.register("#tracksbox .tk-h", (el) => { const t = T.findTrack(S.doc, el.dataset.id); return t ? CM.fromLegacy(trackMenu(t)) : null; });
  cvs.addEventListener("pointerleave", () => { if (S.hover && !S.drag) { S.hover = null; host.dirty(); } });
  tipFor(cvs, (e) => {
    const [x, y] = pointerXY(e), hit = hitTest(x, y);
    if (!hit || !hit.clip) return "";
    const f = T.findClip(S.doc, hit.clip), s = T.sourceOf(S.doc, f.clip.src), len = T.clipLen(f.clip, srcDur(f.clip));
    const how = f.track.lock ? "locked" : hit.zone === "in" ? "drag to trim the start" : hit.zone === "out" ? "drag to trim the end" : hit.zone.startsWith("fade") ? "drag to set the fade" : "drag to move; double-click to hear it";
    return `${s ? s.name : f.clip.id}: ${how}\nbar ${r2(S.host.show().bar(f.clip.t))}, ${r2(len)} s${f.clip.note ? "\n" + f.clip.note : ""}`;
  });
  // drag files in
  root.addEventListener("dragover", (e) => {
    if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
    e.preventDefault(); e.stopPropagation();
    const r = cvs.getBoundingClientRect(), ti = row(e.clientY - r.top), tr = S.doc.tracks[ti];
    S.drop = tr && tr.kind !== "song" && !tr.lock ? { ti } : null; host.dirty();
  });
  root.addEventListener("dragleave", (e) => { if (!root.contains(e.relatedTarget)) { S.drop = null; host.dirty(); } });
  root.addEventListener("drop", (e) => {
    e.preventDefault(); e.stopPropagation();
    const r = cvs.getBoundingClientRect(), g = geom(), tr = S.doc.tracks[row(e.clientY - r.top)];
    const files = [...e.dataTransfer.files], t = e.clientX - r.left > g.L ? Math.max(0, snapped(g.time(e.clientX - r.left), e).t) : null;
    S.drop = null; host.dirty();
    addAudio(files, { t, trackId: tr && tr.kind !== "song" && !tr.lock ? tr.id : null });
  });
  root.addEventListener("pointerdown", () => { S.focused = true; }, true);
  addEventListener("pointerdown", (e) => { if (!root.contains(e.target) && !(S.menu && S.menu.contains(e.target))) S.focused = false; }, true);
  addEventListener("keydown", onKey, true);
  new ResizeObserver(() => { host.dirty(); sizeBox(); }).observe(root);
  addEventListener("resize", sizeBox);
}

// ---------------------------------------------------------------- keys (capture phase: before the editor's own handler)
function onKey(e) {
  if (!S.host || !S.host.show()) return;
  const tn = e.target.tagName, mod = e.ctrlKey || e.metaKey, code = e.code;
  const texty = tn === "TEXTAREA" || (tn === "INPUT" && !["range", "checkbox", "radio", "button"].includes(e.target.type));
  if (texty || tn === "SELECT") return;
  const take = () => { e.preventDefault(); e.stopImmediatePropagation(); return true; };
  if (e.altKey && !mod && code === "Digit4") { take(); PN.toggle("tracks", "key"); return; }
  if (e.altKey && !mod && code === "KeyA") { take(); open(true); addAudioMenu(null); return; }
  if (!S.open) return;
  if (S.menu) return;
  const have = S.sel.size > 0;
  if (mod && !e.altKey && code === "KeyE" && (S.focused || have)) { take(); splitAtPlayhead(); return; }
  if (mod && !e.altKey && code === "KeyD" && (S.focused || have)) { take(); duplicateSel(); return; }
  if (!mod && !e.altKey && (code === "Delete" || code === "Backspace") && have && S.focused) { take(); deleteSel(); return; }
  if (!mod && (code === "BracketLeft" || code === "BracketRight") && have && S.focused) { take(); nudge(code === "BracketLeft" ? -1 : 1, e); return; }
  if (code === "Escape" && S.focused && (have || S.drag)) {
    if (S.drag) { const d = S.drag; S.drag = null; S.doc = T.loads(d.before); setModel(S.doc, { live: true }); } else selectOnly([]);
    take(); return;
  }
  if (S.focused && !mod && !e.altKey && !e.shiftKey && (code === "ArrowUp" || code === "ArrowDown") && e.target === cv()) {
    take();
    const i = S.doc.tracks.findIndex((t) => t.id === S.track), j = clamp((i < 0 ? 0 : i) + (code === "ArrowDown" ? 1 : -1), 0, S.doc.tracks.length - 1);
    S.track = S.doc.tracks[j].id; S.heads = ""; heads(); inspector(); scrollToTrack(S.track); S.host.dirty(); return;
  }
  if (S.focused && !mod && !e.altKey && ["KeyS", "KeyM", "KeyL"].includes(code) && S.track) {
    const t = T.findTrack(S.doc, S.track);
    if (t && !(code === "KeyL" && t.kind === "song")) { take(); toggleFlag(t.id, { KeyS: "solo", KeyM: "mute", KeyL: "lock" }[code]); }
  }
}

// ---------------------------------------------------------------- what app.js calls
export async function init(host) {
  S.host = host;
  S.player = new Player({ audio: host.audio, getDoc: () => S.doc, buffer: (id) => { const b = buffers.get(id); return b && b.state === "ready" ? b.buf : null; }, rev: () => S.rev });
  S.text = T.dumps(S.doc);
  await openDb();
  build();
  host.audio.addEventListener("playing", () => { if (S.player) S.player.resync = true; });
  let want = false;
  try { want = localStorage.getItem("choreo.tracks.open") === "1"; } catch { /* blocked */ }
  sizeBox();
  if (want) open(true);
}
// the show clock, as precisely as it is known: the song element's own position while it plays (the rest of the page samples it once a frame)
function clockT() {
  const a = S.host.audio;
  return S.host.soundOn() && a.src && !a.paused && !a.ended && a.readyState > 0 ? a.currentTime : S.host.app.t;
}
export function frame() {                                    // every animation frame
  if (!S.host || !S.box) return;
  const host = S.host;
  if (!host.show()) return;
  sync(); ensureSong();
  if (S.open) songSync();
  S.player.frame(clockT(), host.app.playing, host.app.speed, host.soundOn());
  const main = S.doc.tracks.find((t) => t.kind === "song"), ok = main && T.isAudible(S.doc, main.id);
  const vol = ok ? Math.min(1, T.dbToLin(main.gain_db)) : 0;
  if (host.audio.volume !== vol) host.audio.volume = vol;
}
export { draw };
export const state = S;                                      // for scripts and checks
export const info = () => ({ open: S.open, tracks: S.doc.tracks.length, clips: S.doc.tracks.reduce((n, t) => n + t.clips.length, 0), selected: [...S.sel], track: S.track,
  player: S.player ? S.player.info(clockT()) : null, text: S.text, buffers: [...buffers].map(([id, b]) => [id, b.state]) });
export const api = { addAudio, splitAtPlayhead, duplicateSel, deleteSel, newTrack, commit, selectOnly, get doc() { return S.doc; }, core: T };
