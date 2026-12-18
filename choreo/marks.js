// The marks file, the same format viewer/marks.py reads and writes.
export const TABLES = {
  marks: ["id", "t0", "t1", "kind", "x", "y", "w", "h", "tag", "note"],
  keys: ["t", "param", "value", "ease"],
  joints: ["id", "who", "joint", "t", "x", "y", "z", "ax", "ay", "az", "note"],
  points: ["id", "name", "x", "y", "z", "surface"],
  paths: ["id", "target", "kind", "t", "x", "y", "z", "ease"],
  cues: ["id", "bar0", "bar1", "who", "category", "quality", "note"],
  state: ["t", "bar", "who", "now"],
  strokes: ["id", "t", "kind", "json"],                  // lasso strokes (lasso_core.js compact records, one JSON cell each)
};
const NUMERIC = new Set(["id", "t0", "t1", "w", "h", "t", "x", "y", "z", "ax", "ay", "az", "bar", "bar0", "bar1"]);
export const CATEGORIES = ["move", "light", "fx", "camera", "screen"];
export const PATH_KINDS = ["pos", "lookat", "orbit", "path"];

export function newDoc(scene, clock) {
  const doc = { scene, upto: 0, ...clock };
  for (const t in TABLES) doc[t] = [];
  return doc;
}

export function barAt(doc, t) {
  const bt = doc.bar_times;
  if (!bt || bt.length < 2) return (t - doc.beat0) * doc.bpm / 240 + 1;
  let lo = 0, hi = bt.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (bt[m] <= t) lo = m + 1; else hi = m; }
  const i = Math.min(bt.length - 2, Math.max(0, lo - 1));
  return i + 1 + (t - bt[i]) / (bt[i + 1] - bt[i]);
}

export function timeAt(doc, bar) {
  const bt = doc.bar_times;
  if (!bt || bt.length < 2) return doc.beat0 + (bar - 1) * 240 / doc.bpm;
  const i = Math.min(bt.length - 2, Math.max(0, Math.floor(bar - 1)));
  return bt[i] + (bar - 1 - i) * (bt[i + 1] - bt[i]);
}

const num = (x) => typeof x !== "number" ? String(x)
  : Number.isInteger(x) ? String(x) : x.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
const cell = (v) => {
  const s = Array.isArray(v) ? v.map(num).join(" ") : num(v ?? "");
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""').replace(/[\r\n]+/g, " ") + '"' : s;
};

export function dumps(doc) {
  const out = [`scene: ${doc.scene}`, `bpm: ${num(doc.bpm)}`, `beat0: ${num(doc.beat0)}`,
    "# seconds and metres; bar = from the show's detected beats (meta.json bar_times). upto = every movement is closed up to here",
    `upto: ${num(doc.upto)}  # bar ${num(Math.round(barAt(doc, doc.upto) * 100) / 100)}`];
  for (const [name, cols] of Object.entries(TABLES)) {
    const rows = doc[name] || [];
    if (!rows.length) continue;
    out.push(`${name}[${rows.length}]{${cols.join(",")}}:`);
    for (const r of rows) out.push("  " + cols.map((c) => cell(r[c])).join(","));
  }
  if (doc.tracks) out.push("tracks: " + doc.tracks);        // the DAW tracks (tracks_core.js): one line of JSON, kept as text
  if (doc.lanes) out.push("lanes: " + doc.lanes);           // the extra timeline tracks, clips and folders (lanes_core.js): one line of JSON, kept as text
  return out.join("\n") + "\n";
}

function splitRow(line) {
  const cells = [""];
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch !== '"') cells[cells.length - 1] += ch;
      else if (line[i + 1] === '"') { cells[cells.length - 1] += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && cells[cells.length - 1] === "") quoted = true;
    else if (ch === ",") cells.push("");
    else cells[cells.length - 1] += ch;
  }
  return cells;
}

export function loads(text, scene, clock) {
  const doc = newDoc(scene, clock);
  let section = null, cols = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (line.startsWith("  ") && section) {
      const values = splitRow(line.trim()), row = {};
      cols.forEach((c, i) => {
        const s = values[i] ?? "";
        if (c === "value") row[c] = s.split(" ").length > 1 ? s.split(" ").map(Number) : Number(s);
        else row[c] = NUMERIC.has(c) ? Number(s) : s;
      });
      doc[section].push(row);
      continue;
    }
    const colon = line.indexOf(":"), key = line.slice(0, colon), val = line.slice(colon + 1);
    const table = key.split("[")[0];
    if (key.includes("[") && TABLES[table]) {
      section = table;
      cols = key.slice(key.indexOf("{") + 1, key.indexOf("}")).split(",");
    } else if (key === "tracks") { doc.tracks = val.trim(); section = null; }
    else if (key === "lanes") { doc.lanes = val.trim(); section = null; }
    else if (key === "upto") { doc.upto = Number(val.split("#")[0]); section = null; }
    else if (key === "scene") doc.from = val.trim();
  }
  return doc;
}

export const nextId = (rows) => 1 + Math.max(0, ...rows.map((r) => r.id));

// Everything that starts by tEnd; a movement under way then keeps its closing key.
export function upTo(doc, tEnd) {
  const out = newDoc(doc.scene, { bpm: doc.bpm, beat0: doc.beat0, bar_times: doc.bar_times });
  let last = tEnd;
  for (const [table, track] of [["keys", ["param"]], ["joints", ["who", "joint"]], ["paths", ["target", "kind"]]]) {
    const tracks = new Map();
    for (const r of doc[table]) {
      const k = track.map((c) => r[c]).join("|");
      if (!tracks.has(k)) tracks.set(k, []);
      tracks.get(k).push(r);
    }
    for (const rows of tracks.values()) {
      rows.sort((a, b) => a.t - b.t);
      const before = rows.filter((r) => r.t <= tEnd + 1e-6), after = rows.filter((r) => r.t > tEnd + 1e-6);
      if (before.length && after.length) { before.push(after[0]); last = Math.max(last, after[0].t); }
      out[table].push(...before);
    }
  }
  out.marks = doc.marks.filter((m) => m.t0 <= tEnd);
  out.cues = doc.cues.filter((c) => timeAt(doc, c.bar0) <= tEnd);
  out.points = [...doc.points];
  out.strokes = (doc.strokes || []).filter((s) => s.t <= tEnd);
  if (doc.tracks) out.tracks = doc.tracks;
  if (doc.lanes) out.lanes = doc.lanes;
  out.upto = Math.round(last * 1000) / 1000;
  return out;
}
