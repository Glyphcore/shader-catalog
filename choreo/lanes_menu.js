// The context menus of the extra timeline tracks, as plain data, and what each item does to the lanes doc. No DOM: the browser (ctxmenu.js
// renders it), node and the desktop twin viewer/lanes_menu.py (same rules, same vectors in out/lanes_menu_vectors.json) share it.
//
// menu(doc, hit, ctx) -> [item | { sep: true }, ...]      item = { id, label, keys?, disabled?, checked?, danger?, swatch?, input?: { value }, items?: [item...] }
// apply(doc, hit, id, arg, ctx) -> { doc, label, effect? } | null        arg = the text typed for an item with `input`; label = the history step's name
//   effect: { open: clipId } (go to the Clip view), { edit: annotationId } (open its text editor), { retime: bool } (the re-time choice changed)
// hit = { kind, lane?, id?, t?, start? }:
//   "empty"      empty space of the lanes area (or the ruler): new tracks, clips, templates
//   "track"      a track's label (or a loupe window band): the track's own menu, then the new-track section
//   "slot"       empty space on a track: on an annotation track "Add annotation here" at hit.t (already snapped), then the track menu
//   "annotation" an annotation (hit.lane, hit.id)
//   "clip"       a clip bar or block (hit.id)
//   "folder"     a folder header (hit.id)
// ctx = { scope: where new tracks go ("global" | "clip:<id>"), range: [t0, t1] a new clip would cover, loop: [t0, t1] | null, beat: seconds per beat,
//         sections: [{ name, t0, t1 }], dur: the show's duration, retime: bool }
import * as L from "./lanes_core.js";

export const COLOR_NAMES = ["Blue", "Orange", "Violet", "Teal", "Green", "Yellow", "Pink", "Grey"];
export const LOUPE_SPANS = [2, 4, 8, 16, 32];
const sep = () => ({ sep: true });
const it = (id, label, extra = {}) => ({ id, label, ...extra });

function newSection(doc) {
  const temps = doc.templates.length ? doc.templates.map((t) => it("add.template." + t.id, t.name)) : [it("add.template.none", "(none saved)", { disabled: true })];
  return [
    it("add.annotation", "Add annotation track"),
    it("add.loupe", "Add loupe track", { items: LOUPE_SPANS.map((s) => it("add.loupe." + s, s + " s")) }),
    it("add.template", "Add from template", { items: temps }),
    it("clip.add", "Add clip...", { input: { value: `Clip ${doc.clips.length + 1}` } }),
    it("clips.sections", "Make clips from sections"),
  ];
}
function trackSection(doc, lane) {
  const peers = doc.lanes.filter((l) => l.scope === lane.scope).map((l) => l.id), p = peers.indexOf(lane.id);
  const out = [it("track.rename", "Rename...", { input: { value: lane.name } })];
  if (lane.kind === "annotation") out.push(it("track.color", "Colour", { items: L.COLORS.map((c, i) => it("track.color." + i, COLOR_NAMES[i], { swatch: c, checked: lane.color === i })) }));
  out.push(it("track.height", "Height", { items: [1, 2, 3, 4].map((h) => it("track.height." + h, h === 1 ? "1 row" : h + " rows", { checked: lane.h === h })) }));
  out.push(it("track.up", "Move up", { disabled: p <= 0 }), it("track.down", "Move down", { disabled: p >= peers.length - 1 }));
  if (lane.kind === "loupe") {
    out.push(sep(), it("loupe.follow", "Follow playhead", { checked: lane.mode === "follow" }), it("loupe.pin", "Pin window here", { checked: lane.mode === "pin" }),
      it("loupe.span", "Span", { items: LOUPE_SPANS.map((s) => it("loupe.span." + s, s + " s", { checked: lane.span === s })) }),
      it("loupe.src", "Source", { items: [["all", "All"], ["marks", "Marks"], ["annotations", "Annotations"]].map(([k, n]) => it("loupe.src." + k, n, { checked: lane.src === k })) }));
  }
  const clips = doc.clips.map((c) => it("scope.clip." + c.id, c.name, { checked: lane.scope === "clip:" + c.id }));
  out.push(sep(), it("track.collapse", lane.collapsed ? "Expand" : "Collapse"),
    it("track.scope", "Move to", { items: [it("scope.global", "Global", { checked: lane.scope === "global" }), ...clips, it("scope.newclip", "New clip from range...", { input: { value: `Clip ${doc.clips.length + 1}` } }),
      sep(), it("scope.retime", "Re-time annotations to the clip", { checked: false })] }),
    it("track.dup", "Duplicate to", { items: [it("dup.here", "Here"), it("dup.global", "Global"), ...doc.clips.map((c) => it("dup.clip." + c.id, c.name))] }),
    it("track.folder", "Folder", { items: [it("folder.new", "New folder...", { input: { value: `Folder ${doc.folders.length + 1}` } }),
      ...doc.folders.map((f) => it("folder.set." + f.id, f.name, { checked: lane.folder === f.id })), it("folder.none", "No folder", { disabled: !lane.folder })] }),
    it("track.template", "Save as template", { input: { value: lane.name } }),
    sep(), it("track.delete", "Delete track", { danger: true }));
  return out;
}
const withRetime = (items, retime) => items.map((x) => (x.items ? { ...x, items: withRetime(x.items, retime) } : x.id === "scope.retime" ? { ...x, checked: !!retime } : x));
export function menu(doc, hit, ctx = {}) {
  const lane = hit.lane ? L.findLane(doc, hit.lane) : null;
  let out;
  if (hit.kind === "annotation") {
    const f = L.findAnnotation(doc, hit.id);
    if (!f) return [];
    out = [it("annotation.edit", "Edit text...", { input: { value: f.item.text } }), it("annotation.duplicate", "Duplicate"), it("annotation.delete", "Delete annotation", { danger: true }), sep(), ...trackSection(doc, f.lane), sep(), ...newSection(doc)];
  } else if (hit.kind === "clip") {
    if (!L.findClip(doc, hit.id)) return [];
    const c = L.findClip(doc, hit.id).clip;
    out = [it("clip.rename", "Rename...", { input: { value: c.name } }), it("clip.color", "Colour", { items: L.COLORS.map((col, i) => it("clip.color." + i, COLOR_NAMES[i], { swatch: col, checked: c.color === i })) }),
      it("clip.fromloop", "Set range from loop", { disabled: !ctx.loop }), it("clip.open", "Open in Clip view"), sep(), it("clip.delete", "Delete clip (its tracks go global)", { danger: true })];
  } else if (hit.kind === "folder") {
    const f = L.findFolder(doc, hit.id);
    if (!f) return [];
    out = [it("folder.rename", "Rename...", { input: { value: f.folder.name } }), it("folder.collapse", f.folder.collapsed ? "Expand folder" : "Collapse folder"), sep(), it("folder.delete", "Delete folder (its tracks stay)", { danger: true })];
  } else if (hit.kind === "track" || hit.kind === "slot") {
    if (!lane) return [];
    out = [];
    if (hit.kind === "slot" && lane.lane.kind === "annotation") out.push(it("annotation.add", "Add annotation here"), sep());
    out.push(...trackSection(doc, lane.lane), sep(), ...newSection(doc));
  } else out = newSection(doc);
  return withRetime(out, ctx.retime);
}

// ---------------------------------------------------------------- what an item does
// Where a new track goes. A hit on a track (its label, a row, an event on it: hit.lane) or an explicit hit.above puts it immediately above that
// track, in its scope and folder; with no track under the click (the ruler, empty space) it goes last, in the view's scope.
export function placeFor(doc, hit, scope) {
  let id = hit.above || hit.lane || "";
  if (!id && hit.kind === "annotation" && hit.id) { const f = L.findAnnotation(doc, hit.id); id = f ? f.lane.id : ""; }
  const t = id ? L.findLane(doc, id) : null;
  return t ? { at: t.index, opts: { scope: t.lane.scope, folder: t.lane.folder || "" } } : { at: null, opts: { scope } };
}
const rename = (n) => `rename ${n}`;
export function apply(doc, hit, id, arg = "", ctx = {}) {
  const dur = ctx.dur ?? null, scope = ctx.scope || "global", laneId = hit.lane || "", retime = !!ctx.retime;
  const lane = laneId ? L.findLane(doc, laneId) : null, name = lane ? lane.lane.name : "";
  const ret = (next, label, effect) => (next === doc ? null : { doc: next, label, ...(effect ? { effect } : {}) });
  const num = (s) => +s.split(".").pop();
  const lastId = (d) => d.seq;
  if (id === "scope.retime") return { doc, label: "", effect: { retime: !retime } };
  if (id === "add.annotation") { const w = placeFor(doc, hit, scope); return ret(L.addLane(doc, "annotation", null, w.at, w.opts), "add annotation track"); }
  if (id.startsWith("add.loupe.")) { const w = placeFor(doc, hit, scope); return ret(L.addLane(doc, "loupe", null, w.at, { ...w.opts, span: num(id) }), "add loupe track"); }
  if (id.startsWith("add.template.") && id !== "add.template.none") { const w = placeFor(doc, hit, scope); return ret(L.addFromTemplate(doc, id.slice(13), w.opts.scope, w.at, w.opts.folder), "add track from template"); }
  if (id === "clip.add") return ret(L.addClip(doc, arg, ctx.range[0], ctx.range[1], null, dur), "add clip");
  if (id === "clips.sections") return ret(L.clipsFromSections(doc, ctx.sections || [], dur), "make clips from sections");
  if (id === "annotation.add" && lane) { const n = L.addAnnotation(doc, laneId, hit.t, hit.t + (ctx.beat || 0.5), "", dur); return ret(n, "add annotation", { edit: "a" + lastId(n) }); }
  if (id === "annotation.edit") return ret(L.editAnnotation(doc, hit.id, { text: arg }, dur), "edit annotation");
  if (id === "annotation.duplicate") { const n = L.duplicateAnnotation(doc, hit.id, null, dur); return ret(n, "duplicate annotation", { edit: "a" + lastId(n) }); }
  if (id === "annotation.delete") return ret(L.removeAnnotation(doc, hit.id), "delete annotation");
  if (id.startsWith("clip.")) {
    const c = L.findClip(doc, hit.id);
    if (!c) return null;
    if (id === "clip.rename") return ret(L.renameClip(doc, hit.id, arg), `rename clip ${c.clip.name}`);
    if (id.startsWith("clip.color.")) return ret(L.setClipColor(doc, hit.id, num(id)), `colour clip ${c.clip.name}`);
    if (id === "clip.fromloop" && ctx.loop) return ret(L.setClipRange(doc, hit.id, ctx.loop[0], ctx.loop[1], dur), `set clip ${c.clip.name} from loop`);
    if (id === "clip.open") return { doc, label: "", effect: { open: hit.id } };
    if (id === "clip.delete") return ret(L.removeClip(doc, hit.id), `delete clip ${c.clip.name}`);
  }
  if (id.startsWith("folder.") && !hit.lane) {
    const f = L.findFolder(doc, hit.id);
    if (!f) return null;
    if (id === "folder.rename") return ret(L.renameFolder(doc, hit.id, arg), `rename folder ${f.folder.name}`);
    if (id === "folder.collapse") return ret(L.collapseFolder(doc, hit.id), `${f.folder.collapsed ? "expand" : "collapse"} folder ${f.folder.name}`);
    if (id === "folder.delete") return ret(L.removeFolder(doc, hit.id), `delete folder ${f.folder.name}`);
  }
  if (!lane) return null;
  if (id === "track.rename") return ret(L.renameLane(doc, laneId, arg), rename(name));
  if (id.startsWith("track.color.")) return ret(L.setColor(doc, laneId, num(id)), `colour ${name}`);
  if (id.startsWith("track.height.")) return ret(L.setHeight(doc, laneId, num(id)), `height ${name}`);
  if (id === "track.up") return ret(L.moveLane(doc, laneId, -1), `move ${name} up`);
  if (id === "track.down") return ret(L.moveLane(doc, laneId, 1), `move ${name} down`);
  if (id === "loupe.follow") return ret(L.setLoupe(doc, laneId, { mode: "follow" }, dur), `${name}: follow playhead`);
  if (id === "loupe.pin") return ret(L.setLoupe(doc, laneId, { mode: "pin", t0: hit.start ?? lane.lane.t0 }, dur), `${name}: pin window`);
  if (id.startsWith("loupe.span.")) return ret(L.setLoupe(doc, laneId, { span: num(id) }, dur), `${name}: span ${num(id)} s`);
  if (id.startsWith("loupe.src.")) return ret(L.setLoupe(doc, laneId, { src: id.slice(10) }, dur), `${name}: source ${id.slice(10)}`);
  if (id === "track.collapse") return ret(L.collapseLane(doc, laneId), `${lane.lane.collapsed ? "expand" : "collapse"} ${name}`);
  if (id === "scope.global") return ret(L.moveLaneScope(doc, laneId, "global", retime, dur), `move ${name} to global`);
  if (id.startsWith("scope.clip.")) return ret(L.moveLaneScope(doc, laneId, "clip:" + id.slice(11), retime, dur), `move ${name} to clip`);
  if (id === "scope.newclip") {
    const made = L.addClip(doc, arg, ctx.range[0], ctx.range[1], null, dur);
    return made === doc ? null : ret(L.moveLaneScope(made, laneId, "clip:c" + made.seq, retime, dur), `move ${name} to new clip`);
  }
  if (id === "dup.here") return ret(L.duplicateLane(doc, laneId, null, retime, dur), `duplicate ${name}`);
  if (id === "dup.global") return ret(L.duplicateLane(doc, laneId, "global", retime, dur), `duplicate ${name} to global`);
  if (id.startsWith("dup.clip.")) return ret(L.duplicateLane(doc, laneId, "clip:" + id.slice(9), retime, dur), `duplicate ${name} to clip`);
  if (id === "folder.new") {
    const made = L.addFolder(doc, arg);
    return made === doc ? null : ret(L.setFolder(made, laneId, "f" + made.seq), `new folder for ${name}`);
  }
  if (id.startsWith("folder.set.")) return ret(L.setFolder(doc, laneId, id.slice(11)), `${name}: folder`);
  if (id === "folder.none") return ret(L.setFolder(doc, laneId, ""), `${name}: no folder`);
  if (id === "track.template") return ret(L.saveTemplate(doc, laneId, arg, true), `save template ${arg || name}`);
  if (id === "track.delete") return ret(L.removeLane(doc, laneId), `delete ${name}`);
  return null;
}
