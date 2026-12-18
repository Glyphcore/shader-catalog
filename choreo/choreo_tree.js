// The hierarchy tree (left panel): a virtualised list over choreo_core's tree. It owns no state of its own except scroll
// and the pending press; selection, hover, flags and expansion live in the model that `api` reaches.
import * as C from "./choreo_core.js";
import * as CM from "./ctxmenu.js";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const TIPS = { S: "Solo: show only soloed items", M: "Hide from the scene (does not change the show or any export)", L: "Lock: cannot be picked or edited here" };
const LONG_PRESS = 500, TAP_SLOP = 8, DRAG_SLOP = 4, OVERSCAN = 6;

export function createTree(host, api) {
  host.innerHTML = `<div class="tspacer"></div>`;
  const spacer = host.firstChild, wrap = host.parentNode;
  const box = wrap.parentNode;
  const chipTop = box.querySelector(".tchip.top"), chipBot = box.querySelector(".tchip.bot");
  host.setAttribute("role", "tree"); host.setAttribute("aria-label", "Scene hierarchy"); host.tabIndex = 0;
  let rows = [], rowsKey = "", pool = [], H = 24, press = null, raf = 0, chipFor = null, held = false;

  const tall = () => api.coarse();
  function listRows() {
    const tree = api.tree();
    if (!tree) return [];
    const key = api.treeVersion() + "/" + api.expandedVersion();
    if (key !== rowsKey) { rows = C.visibleRows(tree, api.expanded()); rowsKey = key; }
    return rows;
  }
  const refsOrder = () => listRows().map((i) => api.tree().nodes[i].ref);
  const rowOf = (ref) => { const i = api.tree().index.get(ref); return i === undefined ? -1 : listRows().indexOf(i); };

  // ---------------------------------------------------------------- drawing
  function rowHtml(ni, ctx) {
    const { tree, sel, hover, flags, res, counts, ex } = ctx, n = tree.nodes[ni], ref = n.ref;
    const isSel = sel.has(ref), isHover = hover === ref, open = ex.has(ref), has = n.children.length > 0;
    const hidden = !res.nodeVisible[ni];
    const own = (l) => flags[l].has(ref);
    let anc = { S: false, M: false, L: false };
    for (let p = n.parent; p >= 0; p = tree.nodes[p].parent) { const r = tree.nodes[p].ref; for (const l of C.FLAG_LETTERS) if (flags[l].has(r)) anc[l] = true; }
    const c = counts[ref], badge = c ? (n.count > 1 || n.kind === "root" ? `${c}/${n.count}` : "") : (n.kind === "joint" || n.kind === "pt" || n.kind === "fx" ? "" : String(n.count));
    const cls = ["trow", n.kind === "root" && "root", isSel && "sel", ref === ctx.primary && "primary", isHover && "hov", hidden && "dim", ctx.near === ref && "near", isHover && api.unlit(ref) && "unlit"].filter(Boolean).join(" ");
    const btn = (l) => {
      const on = own(l), inh = !on && anc[l];
      return `<button tabindex="-1" class="sml ${l.toLowerCase()}${on ? " on" : ""}${inh ? " inh" : ""}" data-f="${l}" aria-pressed="${on}" data-tip="${TIPS[l]}" aria-label="${TIPS[l]}">${l}</button>`;
    };
    const color = n.color ? `<span class="tsw" style="background:rgb(${n.color.map((x) => Math.round(x * 255)).join(",")})"></span>` : "";
    const more = n.kind === "root" ? `<button tabindex="-1" class="tmore" data-more="1" data-tip="show all, hide all, expand, collapse" aria-label="menu for ${esc(n.label)}">&#8943;</button>` : "";
    // the markup below holds what does not change with hover or selection; the class and aria-selected are set on the live element (see render)
    const html = `<div class="trow" data-ref="${esc(ref)}" id="tr${ctx.at}" role="treeitem" aria-level="${n.depth + 1}"${has ? ` aria-expanded="${open}"` : ""} style="top:${ctx.y}px">`
      + `<span class="tind" style="width:${n.depth * 12}px"></span>`
      + `<span class="ttw${has ? (open ? " open" : "") : " none"}" data-tw="1"></span>${color}`
      + `<span class="tname" data-tip="${esc(n.id || n.label)}${n.kind === "grp" ? ` (${n.nRefs} references)` : ""}">${esc(n.label)}</span>`
      + `<span class="tcnt${c ? " has" : ""}">${badge}</span>${more}<span class="tsml">${btn("S")}${btn("M")}${btn("L")}</span></div>`;
    return { html, cls, sel: isSel };
  }
  function render() {
    const tree = api.tree();
    if (!tree) { spacer.style.height = "0px"; pool.forEach((p) => p.remove()); pool = []; return; }
    H = tall() ? 34 : 24;
    host.style.setProperty("--trow", H + "px"); host.style.setProperty("--tbtn", (tall() ? 32 : 18) + "px");
    const list = listRows(), view = host.clientHeight || 300;
    spacer.style.height = list.length * H + "px";
    const first = Math.max(0, Math.floor(host.scrollTop / H) - OVERSCAN), last = Math.min(list.length, Math.ceil((host.scrollTop + view) / H) + OVERSCAN);
    const res = api.resolved(), sel = new Set(api.sel().refs);
    const ctx = { tree, sel, hover: api.hover(), flags: C.flagSets(api.flags()), res, counts: api.counts(), ex: new Set(api.expanded()), primary: api.sel().primary, near: null, y: 0 };
    // a hovered thing whose own row is folded away lights its nearest open ancestor
    if (ctx.hover && tree.index.has(ctx.hover) && !list.includes(tree.index.get(ctx.hover))) {
      let p = tree.nodes[tree.index.get(ctx.hover)].parent;
      while (p >= 0 && !list.includes(p)) p = tree.nodes[p].parent;
      if (p >= 0) ctx.near = tree.nodes[p].ref;
    }
    const need = last - first;
    while (pool.length < need) { const d = document.createElement("div"); d.className = "tslot"; spacer.append(d); pool.push(d); }
    for (let k = 0; k < pool.length; k++) {
      const slot = pool[k], at = first + k;
      if (k >= need) { if (slot._k !== "") { slot._k = ""; slot.replaceChildren(); } continue; }
      ctx.y = at * H; ctx.at = at;
      const r = rowHtml(list[at], ctx);
      if (slot._k !== r.html) { slot._k = r.html; slot.innerHTML = r.html; }
      const row = slot.firstChild;                         // hover, selection and dimming only toggle classes: the element under a pointer is never replaced
      if (row.className !== r.cls) row.className = r.cls;
      const as = r.sel ? "true" : "false";
      if (row.getAttribute("aria-selected") !== as) row.setAttribute("aria-selected", as);
    }
    chips(list);
    const prim = api.sel().primary, pr = prim ? rowOf(prim) : -1;
    if (pr >= first && pr < last) host.setAttribute("aria-activedescendant", "tr" + pr); else host.removeAttribute("aria-activedescendant");
  }
  const later = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); };

  // the chip for a hovered thing that is scrolled out of the list
  function chips(list) {
    chipTop.hidden = chipBot.hidden = true;
    const hv = api.hover(), tree = api.tree();
    chipFor = null;
    if (!hv || !tree.index.has(hv)) return;
    let ni = tree.index.get(hv);
    while (ni >= 0 && !list.includes(ni)) ni = tree.nodes[ni].parent;
    if (ni < 0) return;
    const at = list.indexOf(ni) * H, top = host.scrollTop, view = host.clientHeight;
    if (at >= top && at + H <= top + view) return;
    const above = at < top, chip = above ? chipTop : chipBot, n = tree.nodes[tree.index.get(hv)];
    chipFor = hv;
    chip.textContent = `${above ? "↑" : "↓"} ${n.id || n.label}`;
    chip.hidden = false;
  }
  for (const chip of [chipTop, chipBot]) {
    chip.addEventListener("mouseenter", () => { held = true; api.holdHover(true); });
    chip.addEventListener("mouseleave", () => { held = false; api.holdHover(false); });
    chip.addEventListener("click", () => { const r = chipFor; if (r) reveal(r, true); });
  }

  // ---------------------------------------------------------------- scrolling
  function reveal(ref, centre = false) {
    const tree = api.tree();
    if (!tree || !tree.index.has(ref)) return;
    const need = C.revealExpand(tree, api.expanded(), ref);
    if (need.length !== api.expanded().length) api.setExpanded(need);
    const at = rowOf(ref);
    if (at < 0) return;
    const y = at * H, view = host.clientHeight;
    if (centre) host.scrollTop = Math.max(0, y - view / 2 + H / 2);
    else if (y < host.scrollTop) host.scrollTop = y;
    else if (y + H > host.scrollTop + view) host.scrollTop = y + H - view;
    render();
  }
  host.addEventListener("scroll", later, { passive: true });
  new ResizeObserver(later).observe(host);

  // ---------------------------------------------------------------- pointer
  const refAt = (e) => { const r = e.target.closest && e.target.closest(".trow"); return r ? r.dataset.ref : null; };
  const mods = (e) => ({ shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey });
  host.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".tsml, .ttw, .tmore")) return;
    const ref = refAt(e);
    if (!ref || e.button !== 0) return;
    host.focus({ preventScroll: true });
    press = { ref, x: e.clientX, y: e.clientY, id: e.pointerId, touch: e.pointerType === "touch", moved: false, long: false, deferred: false, timer: 0 };
    if (press.touch) {
      press.timer = setTimeout(() => { if (press && !press.moved) { press.long = true; api.setMulti(true); api.setSel(C.selToggle(api.sel(), ref), "tree"); } }, LONG_PRESS);
    } else {
      const r = C.selPress(api.sel(), ref, mods(e), refsOrder());
      press.deferred = r.deferred;
      if (!r.deferred) api.setSel(r.sel, "tree");
    }
  });
  host.addEventListener("pointermove", (e) => {
    if (!press || e.pointerId !== press.id) return;
    const d = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    if (d > (press.touch ? TAP_SLOP : DRAG_SLOP)) { press.moved = true; clearTimeout(press.timer); }
  });
  const end = (e, cancelled) => {
    const p = press;
    if (!p || e.pointerId !== p.id) return;
    press = null; clearTimeout(p.timer);
    if (cancelled) return;
    if (p.touch) {
      if (p.long || p.moved) return;
      api.setSel(api.multi() ? C.selToggle(api.sel(), p.ref) : C.selClick(api.sel(), p.ref), "tree");
    } else if (p.deferred) api.setSel(C.selRelease(api.sel(), p.ref, true, p.moved), "tree");
  };
  host.addEventListener("pointerup", (e) => end(e, false));
  host.addEventListener("pointercancel", (e) => end(e, true));
  host.addEventListener("click", (e) => {
    const b = e.target.closest("button.sml");
    if (b) { const ref = refAt(e); if (ref) api.flag(b.dataset.f, ref, mods(e)); return; }
    if (e.target.closest(".tsml")) return;
    const more = e.target.closest(".tmore");
    if (more) { openMenu(refAt(e), more); return; }
    const tw = e.target.closest(".ttw");
    if (tw && !tw.classList.contains("none")) {
      const ref = refAt(e), open = api.expanded().includes(ref);
      api.setExpanded(C.setExpanded(api.tree(), api.expanded(), ref, !open, e.altKey));
    }
  });
  host.addEventListener("dblclick", (e) => {
    if (e.target.closest(".tsml, .ttw, .tmore")) return;
    const ref = refAt(e);
    if (ref) api.frame(ref);
  });
  host.addEventListener("mouseover", (e) => { const ref = refAt(e); if (ref) api.setHover(ref, "tree"); });
  host.addEventListener("mouseleave", () => { if (!held) api.setHover(null, "tree"); });

  // the menu of a node: show all / hide all (what the old "all" and "none" buttons did), expand all, collapse all. Right-click on any row, or the
  // "..." button of the root, opens it through ctxmenu.js (the one contextmenu listener of the page); Menu / Shift+F10 opens it for the selected row.
  const menuItems = (ref) => [
    { id: "tree.showall", label: "show all", run: () => api.setFlags(C.showAll(api.tree(), api.flags(), ref), `show all ${ref}`) },
    { id: "tree.hideall", label: "hide all", run: () => api.setFlags(C.hideAll(api.tree(), api.flags(), ref), `hide all ${ref}`) },
    { id: "tree.expandall", label: "expand all", run: () => api.setExpanded(C.setExpanded(api.tree(), api.expanded(), ref, true, true)) },
    { id: "tree.collapseall", label: "collapse all", run: () => api.setExpanded(C.setExpanded(api.tree(), api.expanded(), ref, false, true)) },
  ];
  let menuOpen = false;
  CM.register(".trow", (el, ev) => (!ev.longpress && host.contains(el) && el.dataset.ref && api.tree() ? menuItems(el.dataset.ref) : null));   // a touch long press keeps its own meaning here (multi-select)
  CM.register("#tree", () => null, { keyTarget: (el) => host.querySelector(".trow.primary") || host.querySelector(".trow.sel") || host.querySelector(".trow") });
  function openMenu(ref, anchor) {
    const a = anchor.getBoundingClientRect();
    menuOpen = CM.open(menuItems(ref), a.right, a.bottom + 2, { align: "right", anchor, onClose: () => { menuOpen = false; } });
  }
  const closeMenu = () => { if (menuOpen) CM.close(); };

  // ---------------------------------------------------------------- keys (only while the tree has focus; returns true when used)
  function key(e) {
    const tree = api.tree();
    if (!tree) return false;
    const order = refsOrder(), sel = api.sel(), m = mods(e), k = e.key;
    const go = (next) => { api.setSel(next, "tree"); if (next.primary) reveal(next.primary); };
    if (k === "ArrowDown" || k === "ArrowUp") { go(C.selStep(sel, order, k === "ArrowDown" ? 1 : -1, e.shiftKey)); return true; }
    if (k === "Home" || k === "End") { go(C.selClick(sel, order[k === "Home" ? 0 : order.length - 1])); return true; }
    if (k === "ArrowRight" || k === "ArrowLeft") {
      if (!sel.primary) return true;
      const r = C.navKey(tree, api.expanded(), sel.primary, k === "ArrowRight" ? "Right" : "Left", e.altKey);
      api.setExpanded(r.expanded);
      if (r.target !== sel.primary) go(C.selClick(sel, r.target));
      return true;
    }
    if (k === "Enter") { if (sel.primary) api.frame(sel.primary); return true; }
    if ((m.ctrl) && (k === "a" || k === "A") && !e.altKey) {
      go(e.shiftKey ? C.selInvert(sel, C.scopeOf(tree, sel)) : C.selAll(sel, C.scopeOf(tree, sel)));
      return true;
    }
    if (m.ctrl && (k === "i" || k === "I")) { go(C.selInvert(sel, C.scopeOf(tree, sel))); return true; }
    return false;
  }
  return { render, later, reveal, key, closeMenu, owns: (el) => el instanceof Node && host.contains(el), rowHeight: () => H, listRows, rowOf, scrollTop: () => host.scrollTop };
}
