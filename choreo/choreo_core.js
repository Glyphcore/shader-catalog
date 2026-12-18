// Choreo core: the one model behind the tree, the scene and (next slices) the timeline. Pure logic: no DOM, no canvas.
// viewer/choreo_core.py is its twin; out/choreo_core_vectors.json is the frozen test set both must pass.
//
// Ref strings (the shared names of things): root:perf root:fx root:pt  perf:hero  joint:hero.head  grp:lattice
//   ref:lattice.L965 (a reference: the fixture id before '#', one node for all its segments)  fx:lattice.L965#12  pt:3
// Selection  = { refs: [ref...] in click order, primary: last clicked, anchor: where a shift-range starts }
// Flags      = { S: [ref], M: [ref], L: [ref] }   solo (isolate), mute (hide from the scene), lock (cannot be picked or edited)
// Everything returns new values; nothing here mutates its arguments.

export const FLAG_LETTERS = ["S", "M", "L"];
export const UI_VERSION = 1;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (list) => [...list].sort(cmp);
const dedupe = (list) => { const seen = new Set(); return list.filter((x) => !seen.has(x) && seen.add(x)); };
const asSet = (x) => (x instanceof Set ? x : new Set(x || []));

export const referenceOf = (id) => { const k = id.indexOf("#"); return k < 0 ? id : id.slice(0, k); };

// ---------------------------------------------------------------- natural order (L9 before L10)
const chunks = (s) => s.match(/[0-9]+|[^0-9]+/g) || [];
const digits = (s) => /^[0-9]/.test(s);
export function naturalCompare(a, b) {
  const A = chunks(a), B = chunks(b);
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    const x = A[i], y = B[i], nx = digits(x), ny = digits(y);
    if (nx && ny) {
      const p = x.replace(/^0+(?=[0-9])/, ""), q = y.replace(/^0+(?=[0-9])/, "");
      if (p.length !== q.length) return p.length < q.length ? -1 : 1;
      if (p !== q) return cmp(p, q);
    } else if (nx !== ny) return nx ? -1 : 1;
    else if (x !== y) return cmp(x, y);
  }
  if (A.length !== B.length) return A.length < B.length ? -1 : 1;
  return cmp(a, b);
}

// ---------------------------------------------------------------- the hierarchy
// input: { performers: [{id, name}], joints: [name], fixtures: [{id, group, kind}], points: [{id, name}] }
export function buildTree(input) {
  const performers = input.performers || [], joints = input.joints || [], fixtures = input.fixtures || [], points = input.points || [];
  const nodes = [], index = new Map();
  const add = (ref, kind, label, parent, props = {}) => {
    let r = ref, n = 2;
    while (index.has(r)) r = `${ref}~${n++}`;
    const node = { ref: r, kind, label, parent, children: [], depth: parent < 0 ? 0 : nodes[parent].depth + 1, count: 0, ...props };
    index.set(r, nodes.length); nodes.push(node);
    if (parent >= 0) nodes[parent].children.push(nodes.length - 1);
    return nodes.length - 1;
  };
  const perfNode = [], jointNode = [], ptNode = [], fxNode = new Array(fixtures.length).fill(-1);
  const rp = add("root:perf", "root", "Performers", -1, { count: performers.length });
  performers.forEach((p, i) => {
    const pi = add("perf:" + p.id, "perf", p.name || p.id, rp, { count: joints.length, perf: i, color: p.color });
    perfNode.push(pi);
    joints.forEach((j, k) => jointNode.push(add(`joint:${p.id}.${j}`, "joint", j, pi, { count: 1, perf: i, joint: k })));
  });
  const rf = add("root:fx", "root", "Fixtures", -1, { count: fixtures.length, fix: fixtures.map((_, i) => i) });
  const groups = new Map();
  fixtures.forEach((f, i) => {
    const g = f.group || f.kind || "other", r = referenceOf(f.id);
    if (!groups.has(g)) groups.set(g, new Map());
    const m = groups.get(g);
    if (!m.has(r)) m.set(r, []);
    m.get(r).push(i);
  });
  for (const [g, refs] of groups) {
    const gi = add("grp:" + g, "grp", g, rf, { nRefs: refs.size });
    const entries = [...refs.entries()].map(([r, idxs], k) => ({ r, idxs, k }));
    entries.sort((a, b) => naturalCompare(a.r, b.r) || a.k - b.k);
    for (const { r, idxs } of entries) {
      const multi = idxs.some((i) => fixtures[i].id.includes("#"));
      const ri = add("ref:" + r, "ref", r.startsWith(g + ".") ? r.slice(g.length + 1) : r, gi, { fix: idxs.slice(), count: idxs.length, group: g, id: r });
      if (multi) {
        for (const i of idxs) {
          const id = fixtures[i].id, h = id.indexOf("#");
          fxNode[i] = add("fx:" + id, "fx", h < 0 ? id : "#" + id.slice(h + 1), ri, { fix: [i], count: 1, group: g, id, fixture: i });
        }
      } else {
        for (const i of idxs) fxNode[i] = ri;
        if (idxs.length === 1) nodes[ri].fixture = idxs[0];
      }
    }
    const all = [];
    for (const c of nodes[gi].children) all.push(...nodes[c].fix);
    nodes[gi].fix = all.sort((a, b) => a - b); nodes[gi].count = all.length;
  }
  const rt = add("root:pt", "root", "Points", -1, { count: points.length });
  points.forEach((q, n) => ptNode.push(add("pt:" + q.id, "pt", q.name || "p" + q.id, rt, { count: 1, pt: n })));
  return { nodes, index, roots: [rp, rf, rt], perfNode, jointNode, ptNode, fxNode, nJoints: joints.length };
}
export const describeTree = (tree) => tree.nodes.map((n) => [n.ref, n.kind, n.label, n.parent < 0 ? null : tree.nodes[n.parent].ref, n.count, n.depth]);
const nodeOf = (tree, ref) => { const i = tree.index.get(ref); return i === undefined ? null : tree.nodes[i]; };
export const siblingsOf = (tree, ref) => {
  const n = nodeOf(tree, ref);
  if (!n) return [];
  return (n.parent < 0 ? tree.roots : tree.nodes[n.parent].children).map((i) => tree.nodes[i].ref);
};

// ---------------------------------------------------------------- expansion
export function visibleRows(tree, expanded) {
  const ex = asSet(expanded), out = [];
  const walk = (i) => { out.push(i); if (ex.has(tree.nodes[i].ref)) for (const c of tree.nodes[i].children) walk(c); };
  for (const r of tree.roots) walk(r);
  return out;
}
export const visibleRefs = (tree, expanded) => visibleRows(tree, expanded).map((i) => tree.nodes[i].ref);
function descendants(tree, i, out = []) { for (const c of tree.nodes[i].children) { out.push(c); descendants(tree, c, out); } return out; }
export function setExpanded(tree, expanded, ref, on, deep = false) {
  const ex = new Set(expanded), i = tree.index.get(ref);
  if (i === undefined) return sorted(ex);
  const group = [i].concat(deep ? descendants(tree, i) : []).filter((k) => tree.nodes[k].children.length);
  for (const k of group) on ? ex.add(tree.nodes[k].ref) : ex.delete(tree.nodes[k].ref);
  return sorted(ex);
}
export function revealExpand(tree, expanded, ref) {
  const ex = new Set(expanded);
  let n = nodeOf(tree, ref);
  while (n && n.parent >= 0) { n = tree.nodes[n.parent]; ex.add(n.ref); }
  return sorted(ex);
}
// Left / Right in the tree: Right opens, then steps to the first child; Left closes, then steps to the parent. alt = whole subtree
export function navKey(tree, expanded, ref, key, alt = false) {
  const ex = new Set(expanded), n = nodeOf(tree, ref);
  if (!n) return { expanded: sorted(ex), target: ref };
  const has = n.children.length > 0;
  if (key === "Right") {
    if (has && !ex.has(ref)) return { expanded: setExpanded(tree, ex, ref, true, alt), target: ref };
    if (has) return { expanded: sorted(ex), target: tree.nodes[n.children[0]].ref };
  } else if (key === "Left") {
    if (has && ex.has(ref)) return { expanded: setExpanded(tree, ex, ref, false, alt), target: ref };
    if (n.parent >= 0) return { expanded: sorted(ex), target: tree.nodes[n.parent].ref };
  }
  return { expanded: sorted(ex), target: ref };
}

// ---------------------------------------------------------------- selection (Unity rules)
export const emptySel = () => ({ refs: [], primary: null, anchor: null });
export function selSet(refs) {
  const r = dedupe(refs), last = r.length ? r[r.length - 1] : null;
  return { refs: r, primary: last, anchor: last };
}
export const selClick = (sel, ref) => ({ refs: [ref], primary: ref, anchor: ref });
export function selToggle(sel, ref) {
  const has = sel.refs.includes(ref);
  const refs = has ? sel.refs.filter((r) => r !== ref) : [...sel.refs, ref];
  return { refs, primary: has ? (refs.length ? refs[refs.length - 1] : null) : ref,
    anchor: !refs.length ? null : sel.refs.length && sel.anchor ? sel.anchor : ref };
}
// range from the anchor to ref over the rows as they are listed (order); add keeps what was selected
export function selRange(sel, ref, order, add = false) {
  const to = order.indexOf(ref);
  if (to < 0) return selClick(sel, ref);
  let from = order.indexOf(sel.anchor === null ? ref : sel.anchor);
  if (from < 0) from = to;
  const span = order.slice(Math.min(from, to), Math.max(from, to) + 1);
  return { refs: add ? dedupe([...sel.refs, ...span]) : span, primary: ref, anchor: order[from] };
}
// a press: returns the new selection, and whether the decision waits for the release (a click on one of many selected)
export function selPress(sel, ref, mods, order) {
  if (mods.shift) return { sel: selRange(sel, ref, order, !!mods.ctrl), deferred: false };
  if (mods.ctrl) return { sel: selToggle(sel, ref), deferred: false };
  if (sel.refs.length > 1 && sel.refs.includes(ref)) return { sel, deferred: true };
  return { sel: selClick(sel, ref), deferred: false };
}
export const selRelease = (sel, ref, deferred, dragged) => (deferred && !dragged ? selClick(sel, ref) : sel);
export function selAll(sel, scope) {
  if (!scope.length) return sel;
  return { refs: [...scope], primary: scope.includes(sel.primary) ? sel.primary : scope[scope.length - 1],
    anchor: scope.includes(sel.anchor) ? sel.anchor : scope[0] };
}
export function selInvert(sel, scope) {
  const have = new Set(sel.refs), refs = scope.filter((r) => !have.has(r));
  return { refs, primary: refs.length ? refs[refs.length - 1] : null, anchor: refs.length ? refs[0] : null };
}
// Up / Down in the tree: move the primary one row (extend = shift: the range from the anchor follows)
export function selStep(sel, order, delta, extend = false) {
  if (!order.length) return sel;
  const at = sel.primary === null ? -1 : order.indexOf(sel.primary);
  const next = at < 0 ? (delta > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, at + delta));
  return extend ? selRange(sel, order[next], order, false) : selClick(sel, order[next]);
}
export function selDrop(sel, gone) {
  const drop = asSet(gone), refs = sel.refs.filter((r) => !drop.has(r));
  return { refs, primary: drop.has(sel.primary) ? (refs.length ? refs[refs.length - 1] : null) : sel.primary,
    anchor: drop.has(sel.anchor) ? (refs.length ? refs[0] : null) : sel.anchor };
}
// timeline entries (ev:...) and marks (cue:3, key:joint:7, key:path:2) are not tree nodes; they stay (the app drops the ones that were deleted)
export const isEntryRef = (ref) => typeof ref === "string" && ref.startsWith("ev:");
export const isMarkRef = (ref) => typeof ref === "string" && (ref.startsWith("cue:") || ref.startsWith("key:"));
export const selKeep = (sel, tree) => selDrop(sel, sel.refs.filter((r) => !tree.index.has(r) && !isEntryRef(r) && !isMarkRef(r)));
// the ref of a row of the marks file: table is joints | points | paths | cues
const MARK_PREFIX = { joints: "key:joint:", paths: "key:path:", cues: "cue:", points: "pt:" };
export const markRef = (table, row) => MARK_PREFIX[table] + row.id;
export function parseMarkRef(ref) {
  for (const table of Object.keys(MARK_PREFIX)) {
    const p = MARK_PREFIX[table];
    if (typeof ref === "string" && ref.startsWith(p) && /^[0-9]+$/.test(ref.slice(p.length))) return { table, id: Number(ref.slice(p.length)) };
  }
  return null;
}
// Ctrl+A: every sibling of the primary (every root when there is none); Ctrl+I: the others of the same siblings
export const scopeOf = (tree, sel) => (sel.primary === null || !tree.index.has(sel.primary)
  ? tree.roots.map((i) => tree.nodes[i].ref) : siblingsOf(tree, sel.primary));

// ---------------------------------------------------------------- leaves, and the old selection tuples as an adapter
// the leaf nodes a ref stands for: fixtures (through their reference or segment), joints, points. A performer stands for itself.
export function leafNodes(tree, refs) {
  const out = [], seen = new Set();
  const take = (ni) => { if (ni >= 0 && !seen.has(ni)) { seen.add(ni); out.push(ni); } };
  for (const ref of refs) {
    const ni = tree.index.get(ref);
    if (ni === undefined) continue;
    const n = tree.nodes[ni];
    if (n.kind === "joint") take(ni);
    else if (n.kind === "pt") take(ni);
    else if (n.kind === "root" && ref === "root:pt") n.children.forEach(take);
    else if (n.fix) n.fix.forEach((i) => take(tree.fxNode[i]));
  }
  return out;
}
export function leaves(tree, refs) {
  const out = new Set();
  for (const ref of refs) { const n = nodeOf(tree, ref); if (n && n.fix) n.fix.forEach((i) => out.add(i)); }
  return [...out].sort((a, b) => a - b);
}
// ["joint", performer, joint] | ["point", n] | ["fixture", i]; nodeVisible (by node index) drops what is hidden
export function legacyOf(tree, refs, nodeVisible = null) {
  const items = [], seenFix = new Set();
  for (const ref of refs) {
    const ni = tree.index.get(ref);
    if (ni === undefined) continue;
    const n = tree.nodes[ni];
    if (n.kind === "joint") { if (!nodeVisible || nodeVisible[ni]) items.push(["joint", n.perf, n.joint]); }
    else if (n.kind === "pt") { if (!nodeVisible || nodeVisible[ni]) items.push(["point", n.pt]); }
    else if (n.kind === "root" && ref === "root:pt") {
      for (const c of n.children) if (!nodeVisible || nodeVisible[c]) items.push(["point", tree.nodes[c].pt]);
    } else if (n.fix) {
      for (const i of n.fix) if (!seenFix.has(i)) { seenFix.add(i); if (!nodeVisible || nodeVisible[tree.fxNode[i]]) items.push(["fixture", i]); }
    }
  }
  return items;
}
export function chosenOf(tree, refs) {
  const out = new Set();
  for (const ref of refs) {
    const n = nodeOf(tree, ref);
    if (!n) continue;
    if (n.kind === "perf") out.add(n.perf);
    else if (ref === "root:perf") n.children.forEach((c) => out.add(tree.nodes[c].perf));
  }
  return [...out].sort((a, b) => a - b);
}
// how many leaves under each node are selected (the 37/1117 badge)
export function selCounts(tree, refs) {
  const counts = {};
  for (const li of leafNodes(tree, refs)) {
    let p = tree.nodes[li].parent;
    while (p >= 0) { const r = tree.nodes[p].ref; counts[r] = (counts[r] || 0) + 1; p = tree.nodes[p].parent; }
  }
  return counts;
}
// the line about a selection (the live card): { title, lines }
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
export function cardOf(tree, refs) {
  const nodes = refs.map((r) => nodeOf(tree, r)).filter(Boolean);
  const extra = { ev: new Set(), cue: new Set(), kj: new Set(), kp: new Set() };
  for (const r of refs) {
    if (isEntryRef(r)) extra.ev.add(r);
    else if (r.startsWith("cue:")) extra.cue.add(r);
    else if (r.startsWith("key:joint:")) extra.kj.add(r);
    else if (r.startsWith("key:path:")) extra.kp.add(r);
  }
  const kinds = [["ev", "entry", "entries", "timeline entries"], ["cue", "cue", "cues", "cues"], ["kj", "joint key", "joint keys", "joint keys"], ["kp", "path key", "path keys", "path keys"]];
  const present = kinds.filter(([k]) => extra[k].size), total = present.reduce((a, [k]) => a + extra[k].size, 0);
  if (!nodes.length && !total) return { title: "", lines: ["Nothing selected."] };
  if (!nodes.length) {
    if (present.length === 1) { const [k, one, many, line] = present[0]; return { title: plural(extra[k].size, one, many), lines: [line] }; }
    return { title: `${total} selected`, lines: present.map(([k, one, many]) => plural(extra[k].size, one, many)) };
  }
  if (nodes.length === 1 && !total) {
    const n = nodes[0];
    const up = n.parent >= 0 ? tree.nodes[n.parent] : null;
    if (n.kind === "root") return { title: n.label, lines: [plural(n.count, n.ref === "root:perf" ? "performer" : n.ref === "root:pt" ? "point" : "fixture")] };
    if (n.kind === "perf") return { title: n.label, lines: [`performer, ${plural(n.count, "joint")}`] };
    if (n.kind === "joint") return { title: `${n.label}`, lines: [`joint of ${up ? up.label : "?"}`] };
    if (n.kind === "grp") return { title: n.label, lines: [`group, ${plural(n.count, "fixture")}, ${plural(n.nRefs, "reference")}`] };
    if (n.kind === "ref") return { title: n.id, lines: [`reference, ${plural(n.count, "segment")}, group ${n.group}`] };
    if (n.kind === "fx") return { title: n.id, lines: [`segment, reference ${up ? up.id : "?"}, group ${n.group}`] };
    return { title: n.label, lines: ["point"] };
  }
  const by = {};
  for (const n of nodes) by[n.kind] = (by[n.kind] || 0) + 1;
  const names = { root: ["root", "roots"], perf: ["performer", "performers"], joint: ["joint", "joints"], grp: ["group", "groups"],
    ref: ["reference", "references"], fx: ["segment", "segments"], pt: ["point", "points"] };
  const lines = Object.keys(names).filter((k) => by[k]).map((k) => plural(by[k], ...names[k]));
  for (const [k, one, many] of present) lines.push(plural(extra[k].size, one, many));
  const fixtures = leaves(tree, refs).length;
  if (fixtures) lines.push(plural(fixtures, "fixture") + " in all");
  return { title: `${nodes.length + total} selected`, lines };
}

// what a hover stands for (slice 2 adds the timeline entries here)
export function related(tree, ref) {
  const n = nodeOf(tree, ref), out = { perfs: [], joint: null, fixtures: [], points: [] };
  if (!n) return out;
  if (n.kind === "perf") out.perfs = [n.perf];
  else if (n.kind === "joint") { out.perfs = [n.perf]; out.joint = [n.perf, n.joint]; }
  else if (n.kind === "pt") out.points = [n.pt];
  else if (ref === "root:perf") out.perfs = n.children.map((c) => tree.nodes[c].perf);
  else if (ref === "root:pt") out.points = n.children.map((c) => tree.nodes[c].pt);
  else if (n.fix) out.fixtures = n.fix.slice();
  return out;
}

// ---------------------------------------------------------------- solo / hide / lock
export const emptyFlags = () => ({ S: [], M: [], L: [] });
export const flagSets = (flags) => ({ S: asSet(flags.S), M: asSet(flags.M), L: asSet(flags.L) });
const packFlags = (sets) => ({ S: sorted(sets.S), M: sorted(sets.M), L: sorted(sets.L) });
const copySets = (flags) => ({ S: new Set(flags.S), M: new Set(flags.M), L: new Set(flags.L) });

// the nearest node carrying S or M decides (S wins on one node); with no decider a node shows unless something is soloed
export function visible(tree, flags, ref) {
  const f = flagSets(flags);
  let anySolo = false;
  for (const r of f.S) if (tree.index.has(r)) { anySolo = true; break; }
  let i = tree.index.get(ref);
  if (i === undefined) return false;
  while (i >= 0) {
    const r = tree.nodes[i].ref;
    if (f.S.has(r)) return true;
    if (f.M.has(r)) return false;
    i = tree.nodes[i].parent;
  }
  return !anySolo;
}
export function locked(tree, flags, ref) {
  const f = flagSets(flags);
  let i = tree.index.get(ref);
  if (i === undefined) return false;
  while (i >= 0) { if (f.L.has(tree.nodes[i].ref)) return true; i = tree.nodes[i].parent; }
  return false;
}
// the same rules for every node in one pass (parents come before children); Uint8Arrays by node index
export function resolveAll(tree, flags) {
  const f = flagSets(flags), n = tree.nodes.length;
  let anySolo = false;
  for (const r of f.S) if (tree.index.has(r)) { anySolo = true; break; }
  const vis = new Uint8Array(n), lock = new Uint8Array(n), decider = new Uint8Array(n);   // decider: 0 none, 1 solo, 2 hide
  for (let i = 0; i < n; i++) {
    const node = tree.nodes[i], p = node.parent;
    decider[i] = f.S.has(node.ref) ? 1 : f.M.has(node.ref) ? 2 : p >= 0 ? decider[p] : 0;
    vis[i] = decider[i] === 1 ? 1 : decider[i] === 2 ? 0 : anySolo ? 0 : 1;
    lock[i] = f.L.has(node.ref) || (p >= 0 && lock[p]) ? 1 : 0;
  }
  return { visible: vis, locked: lock, anySolo };
}
export const flagCounts = (tree, flags) => {
  const out = {};
  for (const l of FLAG_LETTERS) out[l] = (flags[l] || []).filter((r) => tree.index.has(r)).length;
  return out;
};
// flags without the refs the tree no longer has (a deleted point or path leaves no ghost lock behind)
// alive = refs outside the tree that still exist (marks); a lock or hide on a deleted mark goes with it
export function flagsKeep(flags, tree, alive = []) {
  const out = emptyFlags(), live = asSet(alive);
  for (const l of FLAG_LETTERS) out[l] = sorted(dedupe((flags[l] || []).filter((r) => tree.index.has(r) || live.has(r))));
  return out;
}
// two flag states are the same when every letter holds the same refs (order and repeats do not matter): setting one is not a history step
export const flagsSame = (a, b) => FLAG_LETTERS.every((l) => JSON.stringify(sorted(dedupe((a && a[l]) || []))) === JSON.stringify(sorted(dedupe((b && b[l]) || []))));
// which of these refs may not be deleted from a marks list: the locked ones (a ref the tree does not know is free)
export const deleteBlocked = (tree, flags, refs) => refs.filter((r) => locked(tree, flags, r));
export function setFlag(flags, letter, refs, on) {
  const s = copySets(flags);
  for (const r of refs) on ? s[letter].add(r) : s[letter].delete(r);
  return packFlags(s);
}
// a click on a row's S / M / L: plain toggles; shift = this node and its siblings; ctrl = only this one; alt = clear everywhere
export function toggleFlag(tree, flags, letter, ref, mods = {}) {
  if (!tree.index.has(ref)) return flags;
  if (mods.alt) return setFlag(flags, letter, flags[letter], false);
  const has = asSet(flags[letter]).has(ref);
  if (mods.ctrl) {
    const only = has && flags[letter].length === 1;
    return setFlag(setFlag(flags, letter, flags[letter], false), letter, only ? [] : [ref], true);
  }
  if (mods.shift) return setFlag(flags, letter, siblingsOf(tree, ref), !has);
  return setFlag(flags, letter, [ref], !has);
}
// the S / M / L keys: every selected node takes the new state of the first one
export function toggleOnSelection(tree, flags, letter, refs) {
  const mine = refs.filter((r) => tree.index.has(r) || isMarkRef(r));
  if (!mine.length) return flags;
  return setFlag(flags, letter, mine, !asSet(flags[letter]).has(mine[0]));
}
export function clearFlags(flags, letters = FLAG_LETTERS) {
  const out = { S: [...flags.S], M: [...flags.M], L: [...flags.L] };
  for (const l of letters) out[l] = [];
  return out;
}
export function subtreeRefs(tree, ref) {
  const i = tree.index.get(ref);
  return i === undefined ? [] : [tree.nodes[i].ref].concat(descendants(tree, i).map((k) => tree.nodes[k].ref));
}
// the root menu: show all = no M anywhere below; hide all = M on each child of the root (so one can be ticked back on)
export const showAll = (tree, flags, root) => setFlag(flags, "M", subtreeRefs(tree, root), false);
export function hideAll(tree, flags, root) {
  const i = tree.index.get(root);
  if (i === undefined) return flags;
  return setFlag(setFlag(flags, "M", [root], false), "M", tree.nodes[i].children.map((c) => tree.nodes[c].ref), true);
}

// ---------------------------------------------------------------- history (snapshots: undo gives back the "before", redo the "after")
export class History {
  constructor(limit = 200) { this.limit = limit; this.stack = []; this.pos = 0; }
  // sel = {before, after}: the selected refs on either side of the step, given back by undo / redo so a deleted mark comes back selected
  push(label, before, after, key = null, sel = null) {
    this.stack.length = this.pos;
    const last = this.stack[this.stack.length - 1];
    if (key !== null && last && last.key === key) { last.after = after; if (sel && last.sel) last.sel.after = sel.after; }
    else { this.stack.push({ label, before, after, key, sel }); if (this.stack.length > this.limit) this.stack.shift(); }
    this.pos = this.stack.length;
  }
  get canUndo() { return this.pos > 0; }
  get canRedo() { return this.pos < this.stack.length; }
  get undoLabel() { return this.canUndo ? this.stack[this.pos - 1].label : ""; }
  get redoLabel() { return this.canRedo ? this.stack[this.pos].label : ""; }
  undo() { if (!this.canUndo) return null; this.pos--; const e = this.stack[this.pos]; return { label: e.label, state: e.before, ...(e.sel ? { sel: e.sel.before } : {}) }; }
  redo() { if (!this.canRedo) return null; const e = this.stack[this.pos]; this.pos++; return { label: e.label, state: e.after, ...(e.sel ? { sel: e.sel.after } : {}) }; }
  clear() { this.stack = []; this.pos = 0; }
}

// ---------------------------------------------------------------- undo labels that say what and where
const fmtBar = (x) => String(Math.round(x * 100) / 100);
// verb + the marks it touched: items = [{kind, name, bar}]; one mark names itself and where it sits (or where it went: `to`), several are counted
export function markLabel(verb, items, to = null) {
  const where = to !== null && to !== undefined ? ` to bar ${fmtBar(to)}` : "";
  if (items.length !== 1) return `${verb} ${items.length} marks${where}`;
  const m = items[0], at = !where && m.bar !== null && m.bar !== undefined ? ` (bar ${fmtBar(m.bar)})` : "";
  return `${verb} ${m.kind}${m.name ? " " + m.name : ""}${where}${at}`;
}

// ---------------------------------------------------------------- remembered state (choreo.ui.<show>)
export function serializeUi(state) {
  const f = state.flags || emptyFlags();
  return JSON.stringify({ v: UI_VERSION, ...(state.extra || {}), expanded: sorted(state.expanded || []),
    flags: { S: sorted(f.S), M: sorted(f.M), L: sorted(f.L) } });
}
export function parseUi(text, tree) {
  const out = { expanded: [], flags: emptyFlags(), extra: {} };
  let d;
  try { d = JSON.parse(text); } catch { return out; }
  if (!d || typeof d !== "object" || Array.isArray(d) || d.v !== UI_VERSION) return out;
  const known = (list, marks = false) => (Array.isArray(list) ? list.filter((r) => typeof r === "string" && (tree.index.has(r) || (marks && isMarkRef(r)))) : []);
  out.expanded = sorted(dedupe(known(d.expanded)));
  const f = d.flags && typeof d.flags === "object" ? d.flags : {};
  for (const l of FLAG_LETTERS) out.flags[l] = sorted(dedupe(known(f[l], true)));
  for (const k of Object.keys(d)) if (!["v", "expanded", "flags"].includes(k)) out.extra[k] = d[k];
  return out;
}

// ---------------------------------------------------------------- timeline entries
// An entry's id: lane|t0|t1|who (3 decimals, name and note left out so web and desktop agree); a repeat gets #2, #3 ...
const dp3 = (x) => (Math.round(x * 1000) / 1000 + 0).toFixed(3);
export const entryId = (e) => `${e.lane}|${dp3(e.t0)}|${dp3(e.t1)}|${(e.who || []).join("+")}`;
export function entryIds(events) {
  const seen = new Map();
  return events.map((e) => {
    const id = entryId(e), k = (seen.get(id) || 0) + 1;
    seen.set(id, k);
    return "ev:" + (k === 1 ? id : `${id}#${k}`);
  });
}
// rects = [[ref, x0, y0, x1, y1], ...] (any order of corners); the refs whose rect touches the box, once each, in list order
export function rectHits(rects, box) {
  const x0 = Math.min(box[0], box[2]), x1 = Math.max(box[0], box[2]), y0 = Math.min(box[1], box[3]), y1 = Math.max(box[1], box[3]);
  const out = [], seen = new Set();
  for (const [ref, a, b, c, d] of rects) {
    if (Math.max(a, c) < x0 || Math.min(a, c) > x1 || Math.max(b, d) < y0 || Math.min(b, d) > y1 || seen.has(ref)) continue;
    seen.add(ref); out.push(ref);
  }
  return out;
}
// a marquee on the timeline: plain replaces the entries (and keeps what is not an entry only with add), Shift adds
export function marqueeSel(sel, refs, add) {
  const keep = add ? sel.refs : [];
  const all = dedupe([...keep, ...refs]);
  return { refs: all, primary: all.length ? all[all.length - 1] : null, anchor: all.length ? (sel.anchor !== null && add ? sel.anchor : all[0]) : null };
}

// ---------------------------------------------------------------- retiming marks
const r3 = (x) => Math.round(x * 1000) / 1000;
// set marks at one time: the earliest lands on target and the others keep their offsets (stack: all land on target)
export function retimeTimes(times, target, stack = false) {
  if (!times.length) return [];
  const first = Math.min(...times);
  return times.map((t) => r3(stack ? target : target + (t - first)));
}
// a drag by delta must not push any of them out of [0, duration]: the whole group stops together
export function clampDelta(times, delta, duration) {
  if (!times.length) return 0;
  return Math.max(-Math.min(...times), Math.min(duration - Math.max(...times), delta));
}
// bars are 1-based: the nearest line of the grid (step 1 = bar, .25 = beat); bypass leaves it alone
export const snapBar = (bar, step, bypass = false) => (bypass ? bar : r3(1 + Math.round((bar - 1) / step) * step));
// the grid for a window: a beat up to 8 bars across, a bar above
export const snapStep = (spanBars) => (spanBars <= 8 ? .25 : 1);

// ---------------------------------------------------------------- the key table (the ? sheet is generated from it)
// scope vocabulary: tree, scene, timeline, anywhere
export const KEYS = [
  { keys: "Click", does: "select; on one of several selected it resolves on release", scope: "tree, scene, timeline" },
  { keys: "Ctrl+click", does: "toggle one item (long-press on touch)", scope: "tree, scene, timeline" },
  { keys: "Shift+click", does: "range from the anchor over the visible rows", scope: "tree, timeline" },
  { keys: "Ctrl+Shift+click", does: "add a range", scope: "tree" },
  { keys: "Double-click", does: "frame the node in the scene", scope: "tree" },
  { keys: "Up / Down", does: "move the selection (Shift extends)", scope: "tree" },
  { keys: "Left / Right", does: "collapse / expand (Alt: the whole subtree)", scope: "tree" },
  { keys: "Ctrl+A", does: "select all siblings", scope: "tree" },
  { keys: "Ctrl+Shift+A, Ctrl+I", does: "invert among the siblings", scope: "tree" },
  { keys: "Esc", does: "close what is open, then clear the selection", scope: "anywhere" },
  { keys: "S", does: "solo: show only soloed items", scope: "anywhere" },
  { keys: "M", does: "hide from the scene (does not change the show or any export)", scope: "anywhere" },
  { keys: "L", does: "lock: cannot be picked or edited here", scope: "anywhere" },
  { keys: "Alt+S, Alt+M, Alt+L", does: "clear every solo / every hide / every lock", scope: "anywhere" },
  { keys: "Shift+click S / M / L button", does: "this item and its siblings", scope: "tree" },
  { keys: "Ctrl+click S / M / L button", does: "only this item", scope: "tree" },
  { keys: "Alt+click", does: "on an S / M / L button: clear that flag everywhere", scope: "tree" },
  { keys: "F", does: "frame the selection in the scene", scope: "anywhere" },
  { keys: "Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y", does: "undo / redo solo, hide and lock", scope: "anywhere" },
  { keys: "Click or drag on the ruler", does: "move the playhead (the only place that does)", scope: "timeline" },
  { keys: "Drag on empty track space", does: "marquee: select the entries it touches (Shift adds)", scope: "timeline" },
  { keys: "Click on empty track space", does: "clear the selection (the playhead stays)", scope: "timeline" },
  { keys: "Drag a mark in the marks track", does: "retime the selected marks, snapped to the beat or bar (Alt: no snap)", scope: "timeline" },
  { keys: "T", does: "set the selected marks at the playhead, keeping their offsets (Shift+T: all at one time)", scope: "anywhere" },
  { keys: "Delete", does: "delete the selected marks that are not locked", scope: "anywhere" },
  { keys: "Space, Left / Right", does: "play, step a frame (as before)", scope: "scene, timeline" },
  { keys: "?", does: "this sheet", scope: "anywhere" },
];
// the row that lists a key (one of the comma-separated alternatives), or null
export const keyRow = (name) => KEYS.find((r) => r.keys.split(", ").includes(name)) || null;
export const keyScopes = () => sorted(dedupe(KEYS.flatMap((r) => r.scope.split(", "))));
export const CHANGES = [
  "Choosing performers no longer filters the timeline rows. Solo (S) does: other performer rows collapse to a stub.",
  "Marks (cues, keys, points, paths) can be selected again, retimed and undone; every change to the marks file is an undo step.",
  "Clicking or dragging in the track area no longer moves the playhead. The ruler strip does; a click on a track selects, a drag makes a marquee.",
];
