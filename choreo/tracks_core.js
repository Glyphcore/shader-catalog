// tracks.v1: the DAW-style tracks of a show. Pure functions, no DOM, no audio: the browser editor, node and (through the
// twin viewer/tracks_core.py, same rules, same vectors in out/tracks_vectors.json) the desktop program and the headless
// mixdown all use this one model.
//
// doc = { schema: "tracks.v1",
//   sources: [{ id, name, kind, file, dur, sha }],            file = the key the host finds the bytes by; dur in seconds (0 = unknown)
//   tracks:  [{ id, name, kind, gain_db, pan, mute, solo, lock, color,
//     clips: [{ id, src, t, in, dur, gain_db, fade_in, fade_out, rate, loop, pan, note }] }] }
// Times are seconds on the show clock. A clip plays source[in ...] from t for `dur` timeline seconds (null = to the end of the
// source), `rate` times faster (tape style: pitch follows), looping the source's [in, end) when `loop`. Fades are linear in
// amplitude, in timeline seconds. The pan law is the Web Audio StereoPanner's. The main song is the track "main": in the browser
// it is the <audio> element (master clock), so it is never scheduled there; headless, it is a clip like any other.

export const SCHEMA = "tracks.v1";
export const KINDS = ["song", "stinger", "voice", "fx", "ambience"];
export const COLORS = { song: "#6e9bff", stinger: "#ff9f5a", voice: "#e787ff", fx: "#4fd6b0", ambience: "#8fd96b" };
export const LIMITS = { gain_db: [-60, 24], pan: [-1, 1], rate: [0.25, 4], fade: [0, 600], dur: 0.01 };
const EPS = 1e-9;

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const numOr = (x, d) => (isNum(x) ? x : d);
const clone = (d) => JSON.parse(JSON.stringify(d));
export const dbToLin = (db) => 10 ** (db / 20);
export const roundHalfUp = (x) => Math.floor(x + 0.5);

// ---------------------------------------------------------------- the show clock (the same two functions as marks.js / marks.py)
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
// grid: "off" | "beat" | "bar"; edges = other times worth sticking to (clip edges, the playhead), taken when within tol seconds.
// The nearest candidate wins; a tie goes to the grid. Returns { t, by } with by = "beat" | "bar" | "edge" | null.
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

// ---------------------------------------------------------------- numbers and text, the one canonical form (both languages write the same bytes)
function numText(x) {
  const v = Math.floor(x * 1e6 + 0.5) / 1e6;
  if (v === 0) return "0";
  const s = v.toFixed(6);
  return s.replace(/0+$/, "").replace(/\.$/, "");
}
const SRC_KEYS = ["id", "name", "kind", "file", "dur", "sha"];
const TRACK_KEYS = ["id", "name", "kind", "gain_db", "pan", "mute", "solo", "lock", "color"];
const CLIP_KEYS = ["id", "src", "t", "in", "dur", "gain_db", "fade_in", "fade_out", "rate", "loop", "pan", "note"];
function valText(v) {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return numText(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  return JSON.stringify(String(v));
}
const objText = (o, keys) => "{" + keys.map((k) => `"${k}":${valText(o[k])}`).join(",") + "}";
// one line, fixed key order, numbers rounded to 6 decimals: what goes into the marks file's `tracks:` line
export function dumps(doc) {
  const srcs = doc.sources.map((s) => objText(s, SRC_KEYS)).join(",");
  const trs = doc.tracks.map((t) => objText(t, TRACK_KEYS).slice(0, -1) + `,"clips":[${t.clips.map((c) => objText(c, CLIP_KEYS)).join(",")}]}`).join(",");
  return `{"schema":"${SCHEMA}","sources":[${srcs}],"tracks":[${trs}]}`;
}

// ---------------------------------------------------------------- building and reading
const str = (x, d = "") => (typeof x === "string" ? x : x === null || x === undefined ? d : String(x));
export function newTrack(id, kind, name = null) {
  const k = KINDS.includes(kind) ? kind : "fx";
  return { id, name: name ?? (k === "song" ? "Song" : k[0].toUpperCase() + k.slice(1)), kind: k, gain_db: 0, pan: 0, mute: false, solo: false, lock: false, color: COLORS[k], clips: [] };
}
export function newDoc() { return { schema: SCHEMA, sources: [], tracks: [newTrack("main", "song", "Song")] }; }
function normSource(s) {
  return { id: str(s.id), name: str(s.name), kind: KINDS.includes(s.kind) ? s.kind : "fx", file: str(s.file), dur: Math.max(0, numOr(s.dur, 0)), sha: str(s.sha) };
}
function normClip(c) {
  return { id: str(c.id), src: str(c.src), t: Math.max(0, numOr(c.t, 0)), in: Math.max(0, numOr(c.in, 0)),
    dur: isNum(c.dur) && c.dur > 0 ? c.dur : null, gain_db: clamp(numOr(c.gain_db, 0), ...LIMITS.gain_db),
    fade_in: clamp(numOr(c.fade_in, 0), ...LIMITS.fade), fade_out: clamp(numOr(c.fade_out, 0), ...LIMITS.fade),
    rate: clamp(numOr(c.rate, 1), ...LIMITS.rate), loop: !!c.loop, pan: clamp(numOr(c.pan, 0), ...LIMITS.pan), note: str(c.note) };
}
function normTrack(t) {
  const kind = KINDS.includes(t.kind) ? t.kind : "fx";
  return { id: str(t.id), name: str(t.name, kind), kind, gain_db: clamp(numOr(t.gain_db, 0), ...LIMITS.gain_db), pan: clamp(numOr(t.pan, 0), ...LIMITS.pan),
    mute: !!t.mute, solo: !!t.solo, lock: !!t.lock, color: str(t.color, COLORS[kind]) || COLORS[kind], clips: (Array.isArray(t.clips) ? t.clips : []).map(normClip) };
}
// anything object-shaped in, a complete doc out (defaults filled, ranges held); a doc with no song track gets one
export function normalize(raw) {
  const d = raw && typeof raw === "object" ? raw : {};
  const doc = { schema: SCHEMA, sources: (Array.isArray(d.sources) ? d.sources : []).map(normSource), tracks: (Array.isArray(d.tracks) ? d.tracks : []).map(normTrack) };
  if (!doc.tracks.some((t) => t.kind === "song")) doc.tracks.unshift(newTrack("main", "song", "Song"));
  return doc;
}
export const loads = (text) => normalize(JSON.parse(text));

// the problems of a raw (not yet normalized) doc, as plain strings; [] = fine
export function validate(raw) {
  const out = [], d = raw;
  if (!d || typeof d !== "object" || Array.isArray(d)) return ["doc: not an object"];
  if (d.schema !== SCHEMA) out.push(`schema: expected ${SCHEMA}`);
  const srcs = Array.isArray(d.sources) ? d.sources : [], tracks = Array.isArray(d.tracks) ? d.tracks : [];
  if (!Array.isArray(d.sources)) out.push("sources: not a list");
  if (!Array.isArray(d.tracks)) out.push("tracks: not a list");
  const srcIds = new Map(), trIds = new Set(), clipIds = new Set();
  for (const s of srcs) {
    const id = s && typeof s.id === "string" ? s.id : "";
    if (!id) { out.push("source: missing id"); continue; }
    if (srcIds.has(id)) out.push(`source ${id}: duplicate id`);
    srcIds.set(id, isNum(s.dur) ? s.dur : 0);
    if (!KINDS.includes(s.kind)) out.push(`source ${id}: unknown kind ${JSON.stringify(s.kind ?? null)}`);
    if (!isNum(s.dur) || s.dur < 0) out.push(`source ${id}: dur must be a number >= 0`);
  }
  let songs = 0;
  for (const t of tracks) {
    const id = t && typeof t.id === "string" ? t.id : "";
    if (!id) { out.push("track: missing id"); continue; }
    if (trIds.has(id)) out.push(`track ${id}: duplicate id`);
    trIds.add(id);
    if (!KINDS.includes(t.kind)) out.push(`track ${id}: unknown kind ${JSON.stringify(t.kind ?? null)}`);
    if (t.kind === "song") songs++;
    if (!isNum(t.gain_db) || t.gain_db < LIMITS.gain_db[0] || t.gain_db > LIMITS.gain_db[1]) out.push(`track ${id}: gain_db out of range`);
    if (!isNum(t.pan) || t.pan < -1 || t.pan > 1) out.push(`track ${id}: pan out of range`);
    for (const c of Array.isArray(t.clips) ? t.clips : []) {
      const cid = c && typeof c.id === "string" ? c.id : "";
      if (!cid) { out.push(`track ${id}: clip missing id`); continue; }
      if (clipIds.has(cid)) out.push(`clip ${cid}: duplicate id`);
      clipIds.add(cid);
      if (!srcIds.has(c.src)) out.push(`clip ${cid}: unknown source ${JSON.stringify(c.src ?? null)}`);
      if (!isNum(c.t) || c.t < 0) out.push(`clip ${cid}: t must be a number >= 0`);
      if (!isNum(c.in) || c.in < 0) out.push(`clip ${cid}: in must be a number >= 0`);
      else if (srcIds.get(c.src) > 0 && c.in >= srcIds.get(c.src)) out.push(`clip ${cid}: in is past the end of the source`);
      if (c.dur !== null && c.dur !== undefined && !(isNum(c.dur) && c.dur > 0)) out.push(`clip ${cid}: dur must be null or > 0`);
      if (!isNum(c.rate) || c.rate < LIMITS.rate[0] || c.rate > LIMITS.rate[1]) out.push(`clip ${cid}: rate out of range`);
      if (!isNum(c.gain_db) || c.gain_db < LIMITS.gain_db[0] || c.gain_db > LIMITS.gain_db[1]) out.push(`clip ${cid}: gain_db out of range`);
      if (!isNum(c.fade_in) || c.fade_in < 0 || !isNum(c.fade_out) || c.fade_out < 0) out.push(`clip ${cid}: fades must be >= 0`);
      if (!isNum(c.pan) || c.pan < -1 || c.pan > 1) out.push(`clip ${cid}: pan out of range`);
    }
  }
  if (songs > 1) out.push("tracks: at most one song track");
  return out;
}

// ---------------------------------------------------------------- lookups
export function findClip(doc, id) {
  for (const track of doc.tracks) { const index = track.clips.findIndex((c) => c.id === id); if (index >= 0) return { track, clip: track.clips[index], index }; }
  return null;
}
export const findTrack = (doc, id) => doc.tracks.find((t) => t.id === id) || null;
export const sourceOf = (doc, id) => doc.sources.find((s) => s.id === id) || null;
export function nextId(doc, prefix) {
  const re = new RegExp(`^${prefix}(\\d+)$`);
  let n = 0;
  const seen = prefix === "c" ? doc.tracks.flatMap((t) => t.clips) : prefix === "t" ? doc.tracks : doc.sources;
  for (const x of seen) { const m = re.exec(x.id); if (m) n = Math.max(n, +m[1]); }
  return prefix + (n + 1);
}
// the song track with no clips of its own plays its source whole from 0 (that is how a headless mixdown finds the song)
export function clipsOf(doc, track) {
  if (track.kind === "song" && !track.clips.length) {
    const s = doc.sources.find((x) => x.kind === "song");
    if (s) return [{ id: "song", src: s.id, t: 0, in: 0, dur: null, gain_db: 0, fade_in: 0, fade_out: 0, rate: 1, loop: false, pan: 0, note: "" }];
  }
  return track.clips;
}
// how long a clip sounds, in timeline seconds (0 when it cannot be known)
export function clipLen(clip, srcDur) {
  const full = srcDur > 0 ? Math.max(0, (srcDur - clip.in) / clip.rate) : Infinity;
  let len;
  if (clip.dur === null || clip.dur === undefined) len = full;
  else len = clip.loop ? clip.dur : Math.min(clip.dur, full);
  return Number.isFinite(len) ? len : 0;
}
export const clipEnd = (clip, srcDur) => clip.t + clipLen(clip, srcDur);
// fade lengths held to the clip: the fade-in first, the fade-out gets what is left
export function fades(clip, len) {
  const fi = clamp(clip.fade_in, 0, len), fo = clamp(clip.fade_out, 0, len - fi);
  return [fi, fo];
}
// the fade envelope (0..1) at clip-local time u
export function envAt(clip, len, u) {
  const [fi, fo] = fades(clip, len);
  let g = 1;
  if (fi > 0 && u < fi) g = Math.min(g, u / fi);
  if (fo > 0 && u > len - fo) g = Math.min(g, (len - u) / fo);
  return clamp(g, 0, 1);
}

// ---------------------------------------------------------------- what is heard
// solo wins over mute: with any solo, exactly the soloed tracks sound; otherwise every track that is not muted
export function audible(doc) {
  const anySolo = doc.tracks.some((t) => t.solo);
  return doc.tracks.filter((t) => (anySolo ? t.solo : !t.mute)).map((t) => t.id);
}
export const isAudible = (doc, id) => audible(doc).includes(id);
export const panOf = (track, clip) => clamp(track.pan + clip.pan, -1, 1);

// the clips that sound inside [from_t, to_t) (to_t null = no end), each as one playable item. The browser starts one buffer source
// per item (`when` seconds after from_t, from source second `offset`, for `dur` timeline seconds); the mixdown renders the same items.
// env = [[seconds after the item starts, linear gain], ...] with the clip and track gain folded in; join the points with straight lines.
export function schedule(doc, from_t, to_t = null) {
  const hi = to_t === null || to_t === undefined ? Infinity : to_t, ok = new Set(audible(doc)), out = [];
  doc.tracks.forEach((track, ti) => {
    if (!ok.has(track.id)) return;
    for (const clip of clipsOf(doc, track)) {
      const src = sourceOf(doc, clip.src), sd = src ? src.dur : 0, len = clipLen(clip, sd), end = clip.t + len;
      if (!(len > EPS) || end <= from_t + EPS || clip.t >= hi - EPS) continue;
      const start = Math.max(clip.t, from_t), stop = Math.min(end, hi), a = start - clip.t, b = stop - clip.t;
      const base = dbToLin(clip.gain_db) * dbToLin(track.gain_db), [fi, fo] = fades(clip, len);
      const knots = [a];
      for (const k of [fi, len - fo]) if (k > a + EPS && k < b - EPS && !knots.some((x) => Math.abs(x - k) < EPS)) knots.push(k);
      knots.sort((x, y) => x - y);
      knots.push(b);
      let pos = clip.in + a * clip.rate;
      if (clip.loop && sd > clip.in) { const span = sd - clip.in, x = a * clip.rate; pos = clip.in + (x - Math.floor(x / span) * span); }
      out.push({ clip: clip.id, track: track.id, src: clip.src, kind: track.kind, ti, when: start - from_t, start_t: start, end_t: stop,
        offset: pos, dur: stop - start, rate: clip.rate, loop: clip.loop, loop_start: clip.in, loop_end: sd > 0 ? sd : null,
        gain: base, pan: panOf(track, clip), env: knots.map((k) => [k - a, base * envAt(clip, len, k)]) });
    }
  });
  out.sort((x, y) => x.start_t - y.start_t || x.ti - y.ti || (x.clip < y.clip ? -1 : x.clip > y.clip ? 1 : 0));
  return out;
}
// where the sound of the whole doc ends (clips, and the song's source)
export function endTime(doc) {
  let end = 0;
  for (const track of doc.tracks) for (const clip of clipsOf(doc, track)) { const s = sourceOf(doc, clip.src); end = Math.max(end, clipEnd(clip, s ? s.dur : 0)); }
  return end;
}

// ---------------------------------------------------------------- peaks
// one number per bin: the loudest sample (absolute value, any channel) in it. channels = [array-like, ...]
export function peaks(channels, bins) {
  const n = channels.length ? channels[0].length : 0, out = new Array(Math.max(0, bins)).fill(0);
  if (!n || bins <= 0) return out;
  for (let i = 0; i < bins; i++) {
    const a = Math.floor(i * n / bins), b = Math.max(a + 1, Math.floor((i + 1) * n / bins));
    let m = 0;
    for (const ch of channels) for (let k = a; k < b && k < n; k++) { const v = Math.abs(ch[k]); if (v > m) m = v; }
    out[i] = m;
  }
  return out;
}

// ---------------------------------------------------------------- editing: each returns a new doc, or the same object when nothing happened
const MINLEN = LIMITS.dur;
const writable = (track) => track && !track.lock;
function withClip(doc, id, fn) {
  const f = findClip(doc, id);
  if (!f || !writable(f.track)) return doc;
  const next = clone(doc), g = findClip(next, id);
  const r = fn(g.clip, g.track, next);
  return r === false ? doc : next;
}
export function addTrack(doc, kind, name = null) {
  if (kind === "song") return doc;
  const next = clone(doc), id = nextId(doc, "t"), n = next.tracks.filter((t) => t.kind === kind).length + 1;
  const t = newTrack(id, kind, name);
  if (name === null) t.name = `${t.name} ${n}`;
  next.tracks.push(t);
  return next;
}
export function removeTrack(doc, id) {
  const t = findTrack(doc, id);
  if (!t || t.kind === "song" || t.lock) return doc;
  const next = clone(doc);
  next.tracks = next.tracks.filter((x) => x.id !== id);
  return next;
}
const TRACK_FIELDS = { name: (v) => str(v), gain_db: (v) => clamp(numOr(v, 0), ...LIMITS.gain_db), pan: (v) => clamp(numOr(v, 0), ...LIMITS.pan),
  mute: (v) => !!v, solo: (v) => !!v, lock: (v) => !!v, color: (v) => str(v) };
export function setTrack(doc, id, patch) {
  const t = findTrack(doc, id);
  if (!t) return doc;
  const next = clone(doc), n = findTrack(next, id);
  let changed = false;
  for (const k of Object.keys(patch)) if (TRACK_FIELDS[k]) { const v = TRACK_FIELDS[k](patch[k]); if (n[k] !== v) { n[k] = v; changed = true; } }
  return changed ? next : doc;
}
// a source is added (or, with the same id, updated); the id is made when not given
export function addSource(doc, spec) {
  const next = clone(doc), id = spec.id || nextId(doc, "s"), s = normSource({ ...spec, id }), i = next.sources.findIndex((x) => x.id === id);
  if (i >= 0) next.sources[i] = s; else next.sources.push(s);
  return next;
}
export function addClip(doc, trackId, spec) {
  const t = findTrack(doc, trackId);
  if (!t || t.kind === "song" || t.lock) return doc;
  const next = clone(doc), id = spec.id || nextId(doc, "c");
  findTrack(next, trackId).clips.push(normClip({ ...spec, id }));
  return next;
}
export function setClip(doc, id, patch) {
  return withClip(doc, id, (c) => {
    const before = JSON.stringify(c), p = normClip({ ...c, ...patch, id: c.id });
    for (const k of Object.keys(patch)) if (k !== "id" && k in p) c[k] = p[k];
    return JSON.stringify(c) !== before;
  });
}
// every clip of ids moves by dt seconds (kept as a group: the earliest stops at 0) and dTrack tracks down (0 when any would land on the
// song track, past the ends, or on a locked track)
export function moveClips(doc, ids, dt, dTrack = 0) {
  const uniq = [...new Set(ids)];
  if (!uniq.some((i) => { const f = findClip(doc, i); return f && writable(f.track); }) || (!dt && !dTrack)) return doc;
  const next = clone(doc), list = uniq.map((i) => findClip(next, i)).filter((f) => f && writable(f.track));
  const d = Math.max(dt, -Math.min(...list.map((f) => f.clip.t)));
  const moves = list.map((f) => ({ clip: f.clip, from: f.track, to: dTrack ? next.tracks[next.tracks.indexOf(f.track) + dTrack] : f.track }));
  const shift = dTrack && moves.every((m) => m.to && m.to.kind !== "song" && !m.to.lock);
  if (!d && !shift) return doc;
  for (const m of moves) m.clip.t += d;
  if (shift) {
    for (const m of moves) if (m.to !== m.from) m.from.clips = m.from.clips.filter((c) => c !== m.clip);
    for (const m of moves) if (m.to !== m.from) m.to.clips.push(m.clip);
  }
  return next;
}
// trim one edge to timeline time t: "in" moves the start (the sound stays where it is on the timeline), "out" moves the end
export function trimClip(doc, id, edge, t) {
  return withClip(doc, id, (c) => {
    const src = sourceOf(doc, c.src), sd = src ? src.dur : 0, len = clipLen(c, sd), end = c.t + len;
    if (edge === "in") {
      let to = clamp(t, 0, end - MINLEN);
      if (!c.loop) to = Math.max(to, c.t - c.in / c.rate);                    // not earlier than the start of the source
      if (Math.abs(to - c.t) < EPS) return false;
      const shift = to - c.t;
      c.in = Math.max(0, c.in + shift * c.rate);
      if (c.loop && sd > 0 && c.in >= sd) c.in = c.in - Math.floor(c.in / sd) * sd;
      c.t = to; c.dur = end - to;
    } else {
      let to = Math.max(t, c.t + MINLEN);
      if (!c.loop && sd > 0) to = Math.min(to, c.t + Math.max(MINLEN, (sd - c.in) / c.rate));
      if (Math.abs(to - end) < EPS) return false;
      c.dur = to - c.t;
    }
    return true;
  });
}
// the two halves of a clip cut at timeline time t (strictly inside it): the right one is new
export function splitClip(doc, id, t) {
  const f = findClip(doc, id);
  if (!f || !writable(f.track)) return doc;
  const src = sourceOf(doc, f.clip.src), sd = src ? src.dur : 0, len = clipLen(f.clip, sd), end = f.clip.t + len;
  if (!(t > f.clip.t + MINLEN / 2 && t < end - MINLEN / 2)) return doc;
  const next = clone(doc), g = findClip(next, id), c = g.clip, rid = nextId(doc, "c"), right = clone(c);
  const cut = t - c.t;
  right.id = rid; right.t = t; right.dur = end - t; right.fade_in = 0;
  let pos = c.in + cut * c.rate;
  if (c.loop && sd > c.in) { const span = sd - c.in, x = cut * c.rate; pos = c.in + (x - Math.floor(x / span) * span); }
  right.in = pos;
  c.dur = cut; c.fade_out = 0;
  g.track.clips.splice(g.index + 1, 0, right);
  return next;
}
// split every listed clip that contains t
export function splitAt(doc, ids, t) {
  let cur = doc;
  for (const id of ids) cur = splitClip(cur, id, t);
  return cur;
}
// copies of the clips: dt later (null: just after the group), on the same tracks; the new clips are the ids not in doc before
export function duplicateClips(doc, ids, dt = null) {
  const found = ids.map((i) => findClip(doc, i)).filter((f) => f && writable(f.track));
  if (!found.length) return doc;
  const lo = Math.min(...found.map((f) => f.clip.t)), hi = Math.max(...found.map((f) => { const s = sourceOf(doc, f.clip.src); return clipEnd(f.clip, s ? s.dur : 0); }));
  const shift = dt === null || dt === undefined ? Math.max(MINLEN, hi - lo) : dt;
  const next = clone(doc);
  let n = +nextId(doc, "c").slice(1);
  for (const f of found) {
    const copy = clone(f.clip);
    copy.id = "c" + (n++); copy.t = Math.max(0, f.clip.t + shift);
    findTrack(next, f.track.id).clips.push(copy);
  }
  return next;
}
export function deleteClips(doc, ids) {
  const gone = new Set(ids.filter((i) => { const f = findClip(doc, i); return f && writable(f.track); }));
  if (!gone.size) return doc;
  const next = clone(doc);
  for (const t of next.tracks) t.clips = t.clips.filter((c) => !gone.has(c.id));
  return next;
}
