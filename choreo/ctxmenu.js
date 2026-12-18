// The context menu of the whole editor: ONE `contextmenu` listener on the document, a registry of providers, and the renderer.
//
//   import * as CM from "./ctxmenu.js";
//   CM.register(selector, provider, opts?)     provider(el, ev) -> null | false | [item, ...] | { items, choose }
//   item = { id?, label, keys?, disabled?, checked?, danger?, swatch?, icon?, input?: { value }, items?: [item, ...], run?(arg) } | { sep: true, label? }
//
// On a right-click the listener walks up from event.target; every ancestor that matches a registered selector contributes a section (nearest
// first, separators between sections). `opts.stop` ends the walk at that match. An item with no `run` is handed to its section's `choose(item, arg)`
// (so plain data such as lanes_menu.menu() works as { items, choose }). An item with `input` opens a small inline text editor; `arg` is the text.
// `ev` is a plain object { type, target, clientX, clientY, pageX, pageY, shiftKey, ctrlKey, altKey, metaKey, pointerType, travel, synthetic,
// originalEvent, preventDefault() }: `synthetic` is true when the menu was opened by the keyboard (Menu key, Shift+F10, CM.openAt), with clientX/Y at the
// centre of the element; `travel` is how far the pointer moved while the right button was down (a right-drag that orbits is not a click: no menu).
// A canvas is just an element: its provider hit-tests ev.clientX / ev.clientY itself and returns the menu of what it found.
//
//   CM.open(items, x, y, { choose?, anchor?, align?: "right", onClose? }) -> bool   CM.close()   CM.isOpen()   CM.build(target, ev) -> merged items (no DOM)
//   CM.openAt(el?)  keyboard open for el (default: the focused element, else the last pressed one)   opts.keyTarget(el) on register: where a keyboard open really points
//   CM.fromLegacy(items)  the older { label, hint, fn, danger, swatch, sep } shape -> this one
// Keys while open: Up Down Home End move, Enter / Space run, Right opens a submenu, Left / Esc close it, Esc on the top level closes all, letters jump.
// Touch / pen: a 500 ms press (moved less than 8 px) fires `cm-longpress` on document, then a bubbling `contextmenu` MouseEvent on the target.
const regs = [];
let seq = 0;
const ZONES = "#lanes, #scene, #tree, #tracksbox";            // the browser's own menu is never wanted over these, even when nothing is registered

export function register(selector, provider, opts = {}) {
  const r = { selector, provider, stop: !!opts.stop, keyTarget: opts.keyTarget || null, id: ++seq };
  regs.push(r);
  return () => { const i = regs.indexOf(r); if (i >= 0) regs.splice(i, 1); };
}
export const registered = () => regs.length;
export function fromLegacy(items) {
  return items.map((it) => (it.sep ? { sep: true, label: it.label } : { label: it.label, keys: it.hint, run: it.fn, danger: it.danger, disabled: it.disabled, swatch: it.swatch }));
}

// ---------------------------------------------------------------- building (no DOM)
function bind(items, choose) {
  const out = [];
  for (const it of items) {
    if (!it) continue;
    const o = { ...it };
    if (!it.sep) {
      if (it.items) o.items = bind(it.items, choose);
      else if (!it.run && choose) o.run = (arg) => choose(it, arg);
    }
    out.push(o);
  }
  return out;
}
function tidy(items) {                                        // no separator first, last or twice in a row (a heading stays unless it is last)
  const out = [];
  for (const it of items) {
    if (it.sep && !it.label && (!out.length || out[out.length - 1].sep)) continue;
    out.push(it);
  }
  while (out.length && out[out.length - 1].sep) out.pop();
  return out;
}
function safeMatches(el, sel) { try { return el.matches(sel); } catch { return false; } }
export function build(target, ev = {}) {
  let el = target instanceof Element ? target : target && target.parentElement;
  const sections = [];
  walk: while (el && el.nodeType === 1) {
    for (const r of regs.slice()) {
      if (!safeMatches(el, r.selector)) continue;
      let res = null;
      try { res = r.provider(el, ev); } catch (e) { console.error(e); }
      const items = Array.isArray(res) ? res : res && Array.isArray(res.items) ? res.items : null;
      if (items && items.length) sections.push(bind(items, Array.isArray(res) ? null : res.choose || null));
      if (r.stop) break walk;
    }
    el = el.parentElement;
  }
  const merged = [];
  sections.forEach((s, i) => { if (i) merged.push({ sep: true }); merged.push(...s); });
  return tidy(merged);
}
export const hasProvider = (target) => { for (let el = target instanceof Element ? target : null; el; el = el.parentElement) for (const r of regs) if (safeMatches(el, r.selector)) return true; return false; };

// ---------------------------------------------------------------- the renderer
const CSS = `
.cmenu { position: fixed; z-index: 60; display: flex; flex-direction: column; min-width: 180px; max-width: min(340px, calc(100vw - 8px)); padding: 4px; overflow-y: auto; overscroll-behavior: contain;
  background: #151a26; border: 1px solid #39445e; border-radius: 6px; box-shadow: 0 6px 18px rgba(0,0,0,.5); color: #e6e9f0; font: 13px/1.25 system-ui, sans-serif; user-select: none; -webkit-user-select: none; }
.cm-item { display: flex; align-items: center; gap: 8px; width: 100%; box-sizing: border-box; text-align: left; border: 0; background: transparent; color: inherit; font: inherit; padding: 5px 8px; border-radius: 3px; cursor: pointer; }
.cm-item:hover, .cm-item:focus, .cm-item.open { background: #26324c; outline: none; }
.cm-item:focus-visible { outline: 2px solid #8fb3ff; outline-offset: -2px; }
.cm-item.danger { color: #f0a0a2; }
.cm-item[aria-disabled="true"] { opacity: .4; cursor: default; }
.cm-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cm-ck { width: 14px; flex: none; text-align: center; color: #8fb3ff; }
.cm-sw { width: 12px; height: 12px; flex: none; border-radius: 3px; border: 1px solid rgba(255,255,255,.3); }
.cm-keys { color: #7f8794; font-size: 11px; flex: none; padding-left: 12px; }
.cm-arrow { color: #9aa3b5; flex: none; }
.cm-sep { height: 1px; margin: 4px 6px; background: #2c3650; flex: none; }
.cm-sep.head { height: auto; background: none; margin: 4px 8px 1px; font-size: 10px; letter-spacing: .08em; text-transform: uppercase; color: #7f8794; }
.cm-edit { display: flex; gap: 6px; align-items: center; padding: 4px; }
.cm-edit span { color: #9aa3b5; font-size: 11px; flex: none; max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cm-input { flex: 1; min-width: 0; box-sizing: border-box; font: inherit; color: inherit; background: #0f121a; border: 1px solid #39445e; border-radius: 3px; padding: 4px 6px; }
.cm-input:focus { outline: 2px solid #8fb3ff; outline-offset: -1px; }
.cm-ok { border: 1px solid #39445e; background: #26324c; color: inherit; font: inherit; border-radius: 3px; padding: 4px 8px; cursor: pointer; flex: none; }
@media (pointer: coarse) { .cm-item { min-height: 44px; padding: 8px 10px; } .cm-input, .cm-ok { min-height: 40px; } .cmenu { font-size: 15px; } }
`;
let styled = false;
function style() {
  if (styled) return;
  styled = true;
  const s = document.createElement("style");
  s.id = "cm-style"; s.textContent = CSS;
  document.head.append(s);
}

let menus = [], opener = null, session = null;              // menus[0] is the root; deeper ones are submenus
const isOpenNow = () => menus.length > 0;
export const isOpen = isOpenNow;
export const menuElements = () => menus.slice();

function enabledItems(menu) { return [...menu.children].filter((c) => c.classList.contains("cm-item") && c.getAttribute("aria-disabled") !== "true" && !c.hidden); }
function vw() { return document.documentElement.clientWidth || innerWidth; }
function vh() { return document.documentElement.clientHeight || innerHeight; }

function makeMenu(items, level, parentItem) {
  const m = document.createElement("div");
  m.className = "cmenu"; m.setAttribute("role", "menu"); m._level = level; m._parentItem = parentItem || null;
  m.style.visibility = "hidden";
  const checks = items.some((x) => !x.sep && x.checked !== undefined);
  for (const it of items) {
    if (it.sep) {
      const s = document.createElement("div");
      s.className = "cm-sep" + (it.label ? " head" : ""); s.setAttribute("role", "separator");
      if (it.label) s.textContent = it.label;
      m.append(s);
      continue;
    }
    const b = document.createElement("button");
    b.type = "button"; b.className = "cm-item" + (it.danger ? " danger" : ""); b.setAttribute("role", "menuitem"); b.tabIndex = -1; b._item = it;
    if (it.id) b.dataset.id = it.id;
    if (it.items) { b.setAttribute("aria-haspopup", "menu"); b.setAttribute("aria-expanded", "false"); }
    if (it.checked !== undefined) b.setAttribute("aria-checked", String(!!it.checked));
    if (it.disabled) b.setAttribute("aria-disabled", "true");
    const add = (cls, text) => { const s = document.createElement("span"); s.className = cls; if (text !== undefined) s.textContent = text; b.append(s); return s; };
    if (checks) add("cm-ck", it.checked ? "✓" : "");
    if (it.swatch) { const s = add("cm-sw"); s.style.background = it.swatch; }
    if (it.icon) add("cm-ic", it.icon);
    add("cm-label", it.label);
    if (it.keys) add("cm-keys", it.keys);
    if (it.items) add("cm-arrow", "▸");
    b.addEventListener("click", (e) => { e.stopPropagation(); if (isOpenNow()) activate(b); });
    b.addEventListener("mouseenter", () => { if (!isOpenNow()) return; if (b.getAttribute("aria-disabled") !== "true") b.focus({ preventScroll: true }); hover(b); });
    m.append(b);
  }
  return m;
}
let hoverTimer = 0;
function hover(b) {                                           // moving over an item: its submenu opens after a moment, other submenus close
  clearTimeout(hoverTimer);
  const level = b.parentElement._level;
  if (b._item.items && b.getAttribute("aria-disabled") !== "true") hoverTimer = setTimeout(() => { if (isOpenNow() && b.isConnected) openSub(b, false); }, 140);
  else closeFrom(level + 1);
}
function closeFrom(level) {
  while (menus.length > level) {
    const m = menus.pop();
    if (m._parentItem) { m._parentItem.classList.remove("open"); m._parentItem.setAttribute("aria-expanded", "false"); }
    m.remove();
  }
}
function placeRoot(m, x, y, align) {
  const W = vw(), H = vh(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.maxHeight = H - 8 + "px";
  let left = align === "right" ? x - w : x;
  if (left + w > W - 4) left = align === "right" ? left : x - w;     // no room on the right: open to the left of the pointer
  left = Math.max(4, Math.min(left, W - w - 4));
  let top = y;
  if (top + h > H - 4) top = y - h >= 4 ? y - h : H - h - 4;
  m.style.left = left + "px"; m.style.top = Math.max(4, Math.min(top, H - Math.min(h, H - 8) - 4)) + "px";
}
function placeSub(m, item) {
  const W = vw(), H = vh(), r = item.getBoundingClientRect(), pr = item.parentElement.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.maxHeight = H - 8 + "px";
  let left = pr.right - 2;
  if (left + w > W - 4) left = pr.left - w + 2;
  left = Math.max(4, Math.min(left, W - w - 4));
  let top = r.top - 5;
  const hh = Math.min(h, H - 8);
  if (top + hh > H - 4) top = H - hh - 4;
  m.style.left = left + "px"; m.style.top = Math.max(4, top) + "px";
}
function openSub(b, focusFirst) {
  const level = b.parentElement._level;
  if (menus[level + 1] && menus[level + 1]._parentItem === b) { if (focusFirst) enabledItems(menus[level + 1])[0]?.focus({ preventScroll: true }); return; }
  closeFrom(level + 1);
  const sub = makeMenu(b._item.items, level + 1, b);
  document.body.append(sub);
  placeSub(sub, b);
  sub.style.visibility = "";
  menus.push(sub);
  b.classList.add("open"); b.setAttribute("aria-expanded", "true");
  if (focusFirst) enabledItems(sub)[0]?.focus({ preventScroll: true });
}
function activate(b) {
  const it = b._item;
  if (!it || b.getAttribute("aria-disabled") === "true") return;
  if (it.items) { openSub(b, true); return; }
  if (it.input) { edit(b); return; }
  closeAll(true);
  if (it.run) try { it.run(); } catch (e) { console.error(e); }
}
function edit(b) {                                            // a small text editor in place of the item: Enter delivers the text, Esc goes back
  const it = b._item, row = document.createElement("div");
  row.className = "cm-edit";
  const lab = document.createElement("span"); lab.textContent = it.label.replace(/\.{3}$/, "");
  const inp = document.createElement("input"); inp.type = "text"; inp.className = "cm-input"; inp.value = it.input.value ?? ""; inp.setAttribute("aria-label", it.label.replace(/\.{3}$/, ""));
  inp.autocomplete = "off"; inp.spellcheck = false;
  const ok = document.createElement("button"); ok.type = "button"; ok.className = "cm-ok"; ok.textContent = "OK";
  row.append(lab, inp, ok);
  b.hidden = true; b.after(row);
  const done = () => { const v = inp.value; closeAll(true); if (it.run) try { it.run(v); } catch (e) { console.error(e); } };
  const back = () => { row.remove(); b.hidden = false; b.focus({ preventScroll: true }); };
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); done(); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); back(); }
    else e.stopPropagation();
  });
  ok.addEventListener("click", (e) => { e.stopPropagation(); done(); });
  inp.focus({ preventScroll: true }); inp.select();
}
function closeAll(returnFocus) {
  clearTimeout(hoverTimer);
  const s = session;
  closeFrom(0);
  session = null;
  if (returnFocus && opener && opener.isConnected && opener !== document.body) try { opener.focus({ preventScroll: true }); } catch { /* gone */ }
  opener = null;
  if (s && s.onClose) try { s.onClose(); } catch (e) { console.error(e); }
}
export function close() { if (isOpenNow()) closeAll(true); }

export function open(items, x, y, opts = {}) {
  style();
  closeAll(false);
  const list = tidy(bind(items || [], opts.choose || null));
  if (!list.length) return false;
  opener = document.activeElement;
  session = { onClose: opts.onClose || null, at: performance.now() };
  const m = makeMenu(list, 0, null);
  document.body.append(m);
  placeRoot(m, x, y, opts.align);
  m.style.visibility = "";
  menus = [m];
  lastOpen = performance.now();
  enabledItems(m)[0]?.focus({ preventScroll: true });
  return true;
}

// ---------------------------------------------------------------- keys while a menu is open
function onKey(e) {
  if (!isOpenNow()) return false;
  const t = e.target;
  if (t && t.classList && t.classList.contains("cm-input")) return false;       // the inline editor has its own keys
  if (e.ctrlKey || e.metaKey) return false;
  const active = document.activeElement, am = active && active.closest && active.closest(".cmenu"), menu = am && menus.includes(am) ? am : menus[menus.length - 1];
  const items = enabledItems(menu), i = items.indexOf(active), k = e.key;
  const go = (n) => { if (items.length) items[(n + items.length) % items.length].focus({ preventScroll: false }); };
  if (k === "ArrowDown") go(i < 0 ? 0 : i + 1);
  else if (k === "ArrowUp") go(i < 0 ? items.length - 1 : i - 1);
  else if (k === "Home") go(0);
  else if (k === "End") go(items.length - 1);
  else if (k === "ArrowRight") { if (i >= 0 && items[i]._item.items) openSub(items[i], true); }
  else if (k === "ArrowLeft") { if (menu._level > 0) { const p = menu._parentItem; closeFrom(menu._level); p.focus({ preventScroll: true }); } }
  else if (k === "Enter" || k === " ") { if (i >= 0) activate(items[i]); }
  else if (k === "Escape") { if (menu._level > 0) { const p = menu._parentItem; closeFrom(menu._level); p.focus({ preventScroll: true }); } else closeAll(true); }
  else if (k === "Tab") closeAll(true);
  else if (k.length === 1 && /\S/.test(k)) {                                    // type-ahead: the next item that starts with the letter
    const n = items.length, from = i + 1;
    for (let d = 0; d < n; d++) { const c = items[(from + d) % n]; if (c.textContent.trim().replace(/^✓\s*/, "").toLowerCase().startsWith(k.toLowerCase())) { c.focus({ preventScroll: false }); break; } }
  }
  e.preventDefault(); e.stopImmediatePropagation();     // first in line: the panels' own window-level key handlers never see these keys
  return true;
}

// ---------------------------------------------------------------- opening: the one listener, keys, long press
let press = null, lastPress = null, pending = null, lp = null, lastOpen = 0, lastBy = "", swallowUntil = 0, lastTarget = null, lpMark = null;
function mkEvent(ev, over = {}) {
  return { type: "contextmenu", target: ev.target, clientX: ev.clientX, clientY: ev.clientY, pageX: ev.pageX, pageY: ev.pageY, shiftKey: !!ev.shiftKey, ctrlKey: !!ev.ctrlKey,
    altKey: !!ev.altKey, metaKey: !!ev.metaKey, pointerType: ev.pointerType || "mouse", travel: 0, synthetic: false, originalEvent: ev, preventDefault() {}, stopPropagation() {}, ...over };
}
function openFor(target, ev) {
  const items = build(target, ev);
  if (!items.length) return false;
  const by = ev.synthetic ? "key" : ev.longpress ? "lp" : "ctx";
  open(items, ev.clientX, ev.clientY);
  lastBy = by;
  return true;
}
function onContext(ev) {
  const now = performance.now(), target = ev.target;
  if (now - lastOpen < 450 && isOpenNow() && lastBy !== "ctx") { ev.preventDefault(); return; }       // a long press already opened it (the browser may add its own contextmenu)
  const zone = target instanceof Element && target.closest(ZONES), any = zone || hasProvider(target);
  const mine = lpMark;
  lpMark = null;
  const down = press && !press.up && press.type === "mouse" && !mine;
  if (down) {                                                                      // the button is still down (Mac, Linux): wait to see if it becomes a drag
    if (any) ev.preventDefault();
    pending = { ev, id: press.id };
    return;
  }
  let travel = 0, type = ev.pointerType || "mouse";
  if (mine) { type = mine.pointerType; }
  else if (lastPress && lastPress.button === 2 && ev.timeStamp - lastPress.upTime < 400) { travel = lastPress.travel; type = lastPress.type; }
  if (travel > 4) { if (zone) ev.preventDefault(); return; }
  if (isOpenNow()) closeAll(false);
  const e2 = mkEvent(ev, { travel, pointerType: type, longpress: !!mine });
  if (openFor(target, e2)) ev.preventDefault();
  else if (zone) ev.preventDefault();
}
document.addEventListener("contextmenu", onContext);

export function openAt(el = null) {
  let t = el instanceof Element ? el : document.activeElement;
  if (!t || t === document.body || t === document.documentElement) t = lastTarget && lastTarget.isConnected ? lastTarget : null;
  if (!t) return false;
  walk: for (let a = t; a; a = a.parentElement) for (const r of regs) if (r.keyTarget && safeMatches(a, r.selector)) { const k = r.keyTarget(a); if (k) { t = k; break walk; } }
  const rc = t.getBoundingClientRect(), x = rc.left + rc.width / 2, y = rc.top + Math.min(rc.height / 2, 120);
  const ev = { type: "contextmenu", target: t, clientX: x, clientY: y, pageX: x + scrollX, pageY: y + scrollY, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
    pointerType: "keyboard", travel: 0, synthetic: true, originalEvent: null, preventDefault() {}, stopPropagation() {} };
  if (isOpenNow()) closeAll(false);
  return openFor(t, ev);
}
const typing = (t) => t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName));
addEventListener("keydown", (e) => {
  if (onKey(e)) return;
  if ((e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) && !typing(e.target)) { if (openAt(null)) { e.preventDefault(); e.stopImmediatePropagation(); } }
}, true);

function cancelLP() { if (lp) { clearTimeout(lp.timer); lp = null; } }
document.addEventListener("pointerdown", (e) => {
  if (e.target instanceof Element && hasProvider(e.target)) lastTarget = e.target;
  if (isOpenNow() && !(e.target instanceof Element && e.target.closest(".cmenu"))) closeAll(false);
  cancelLP();
  press = { id: e.pointerId, x: e.clientX, y: e.clientY, travel: 0, type: e.pointerType || "mouse", button: e.button, up: false, upTime: 0 };
  if (e.pointerType !== "mouse" && e.isPrimary !== false) {
    const target = e.target, x = e.clientX, y = e.clientY, type = e.pointerType;
    lp = { timer: setTimeout(() => fireLP(target, x, y, type), 500) };
  }
}, true);
document.addEventListener("pointermove", (e) => {
  if (!press || press.id !== e.pointerId) return;
  press.travel = Math.max(press.travel, Math.hypot(e.clientX - press.x, e.clientY - press.y));
  if (lp && press.travel > 8) cancelLP();
}, true);
function endPress(e) {
  if (!press || press.id !== e.pointerId) return;
  press.up = true; press.upTime = e.timeStamp;
  lastPress = press;
  cancelLP();
  if (pending && pending.id === press.id) {                                         // the contextmenu that came with the press: open it now unless it was a drag
    const p = pending;
    pending = null;
    if (e.type === "pointerup" && press.travel <= 4) { const e2 = mkEvent(p.ev, { travel: press.travel, pointerType: press.type }); if (isOpenNow()) closeAll(false); openFor(p.ev.target, e2); }
  }
}
document.addEventListener("pointerup", endPress, true);
document.addEventListener("pointercancel", endPress, true);
function fireLP(target, x, y, type) {
  lp = null;
  const el = target && target.isConnected ? target : document.elementFromPoint(x, y);
  if (!el) return;
  document.dispatchEvent(new CustomEvent("cm-longpress", { detail: { target: el, x, y, pointerType: type } }));
  lpMark = { pointerType: type };
  swallowUntil = performance.now() + 700;
  const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2, view: window });
  el.dispatchEvent(ev);
  lpMark = null;
}
document.addEventListener("click", (e) => { if (performance.now() < swallowUntil && !(e.target instanceof Element && e.target.closest(".cmenu"))) { e.stopPropagation(); e.preventDefault(); } }, true);

// ---------------------------------------------------------------- closing
document.addEventListener("wheel", (e) => { if (isOpenNow() && !(e.target instanceof Element && e.target.closest(".cmenu"))) closeAll(false); }, { passive: true, capture: true });
// a scroll within 300 ms of opening is the opening itself (focus scrolling a panel), not a reason to close
document.addEventListener("scroll", (e) => { cancelLP(); if (isOpenNow() && performance.now() - lastOpen > 300 && !(e.target instanceof Element && e.target.closest && e.target.closest(".cmenu"))) closeAll(false); }, true);
addEventListener("resize", () => { if (isOpenNow()) closeAll(false); });
addEventListener("blur", () => { if (isOpenNow()) closeAll(false); });
