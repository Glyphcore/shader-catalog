// The one helper every panel of the choreo editor goes through (the left and right side panels, the timeline, the audio tracks panel, the draw panel):
//   - a close button (x) in the header, and Escape closes the topmost panel when there is nothing else for Escape to do
//   - the panel's hotkey shows and hides it (the tool a panel belongs to stays as it was: hiding the draw panel does not turn the draw tool off)
//   - a collapse button where it makes sense: the panel shrinks to its title bar
//   - hidden and collapsed are remembered per panel in local storage (key "choreo.panels"), and come back on reload
//   - a "Panels" section for the root context menu (menuItems), one checkbox per panel, so a hidden panel can always be brought back
//   - a hidden panel gives its space back: the grid of the page drops its column or row (body classes pn-off-*, CSS variables --pnL --pnR --pnF)
// On a phone the side panels and the timeline are sheets (one at a time, opened from the bar at the bottom); x and Escape close the open sheet.
//
// register({ id, title, els, hotkey?, keys?, dock, sheet?, head?, collapsible?, keep?, defaultHidden?, ext?, canClose?, onShow?, onHide? })
//   els: the elements that hide with the panel (the first one carries the collapsed mark). head: an element of the panel that holds the buttons;
//   without it a title bar is made at the top of els[0]. hotkey: { code, alt?, shift? } handled here; a panel whose own code handles its key (the draw
//   tool, the tracks panel) passes `keys` only (the label shown in the Panels list) and calls toggle(id) itself.
//   dock: "left" | "right" | "bottom" | "float" (what to give back). sheet: the data-sheet name on a phone. ext: { get, set } when something else owns
//   the shown state (the tracks panel keeps its own); the helper then stores nothing for it but the collapsed mark.
//   canClose(): false stops Escape closing it now. onShow(by) / onHide(by): by is "user" for a click, key or menu, "restore" when loading.
const KEY = "choreo.panels";
export const PHONE = "(max-width: 900px), (max-height: 500px) and (pointer: coarse)";
const reg = new Map();
let stack = [];                                           // ids, the last one is the topmost
let store = {};
let status = () => {};
const listeners = new Set();
try { store = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch { store = {}; }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch { /* blocked */ } };
export const onPhone = () => matchMedia(PHONE).matches;
const isSheet = (p) => !!p.sheet && onPhone();

const CSS = `
body { grid-template-columns: var(--pnL, 272px) minmax(0, 1fr) var(--pnR, 320px) !important; grid-template-rows: minmax(0, 1fr) var(--pnF, 300px) !important; }
body.pn-off-left { --pnL: 0px; } body.pn-off-right { --pnR: 0px; } body.pn-off-lanes { --pnF: auto; }
#left { grid-column: 1; grid-row: 1; } main { grid-column: 2; grid-row: 1; } #right { grid-column: 3; grid-row: 1; } footer { grid-row: 2; }
.pn-hidden { display: none !important; }
[data-pn-collapsed] > :not(.pn-keep) { display: none !important; }
[data-pn-collapsed] { height: auto !important; min-height: 0 !important; }
.pn-head { display: flex; align-items: center; gap: 6px; margin: 0 0 6px; min-height: 22px; }
.pn-title { font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--dim, #8b93a3); }
.pn-btns { margin-left: auto; display: inline-flex; gap: 4px; flex: none; position: sticky; right: 0; padding-left: 4px; background: var(--pn-bg, transparent); }
.pn-btn { min-width: 24px; min-height: 22px; padding: 0 6px; line-height: 1; }
@media (max-width: 900px), (max-height: 500px) and (pointer: coarse) { .pn-btn { min-width: 40px; min-height: 34px; font-size: 18px; } }
`;
let styled = false;
function style() { if (styled) return; styled = true; document.head.append(Object.assign(document.createElement("style"), { textContent: CSS })); }

const mark = (id) => store[id] || (store[id] = {});
export function isShown(id) {
  const p = reg.get(id);
  if (!p) return false;
  if (p.ext) return !!p.ext.get();
  if (isSheet(p)) return document.body.dataset.sheet === p.sheet;
  return !mark(id).h;
}
export const isCollapsed = (id) => !!(reg.get(id) && mark(id).c);
function layout() {
  const phone = onPhone();
  for (const p of reg.values()) {
    const off = !p.ext && !isSheet(p) && !!mark(p.id).h;
    const closedSheet = isSheet(p) && !isShown(p.id);       // a sheet that is not open: the parts around its body (the timeline's tab bar) go too
    p.els.forEach((e, i) => e.classList.toggle("pn-hidden", off || (i > 0 && closedSheet)));
    document.body.classList.toggle("pn-off-" + p.id, off && !phone);
    p.els[0].toggleAttribute("data-pn-collapsed", !!mark(p.id).c);
    if (p.collapseBtn) { p.collapseBtn.textContent = mark(p.id).c ? "▸" : "▾"; p.collapseBtn.setAttribute("aria-expanded", String(!mark(p.id).c)); }
  }
  dispatchEvent(new Event("resize"));                      // the scene, the lanes and the tracks canvas measure themselves again
}
function changed(id, by) { layout(); for (const f of listeners) f(id, isShown(id), by); }
export const onChange = (f) => { listeners.add(f); return () => listeners.delete(f); };

export const sync = layout;
export function touch(id) { if (reg.has(id)) { stack = stack.filter((x) => x !== id); stack.push(id); } }
export function show(id, by = "user") {
  const p = reg.get(id);
  if (!p || isShown(id)) { if (p) touch(id); return false; }
  if (p.ext) p.ext.set(true);
  else if (isSheet(p)) { document.body.dataset.sheet = p.sheet; document.body.style.setProperty("--bar", document.querySelector("footer").offsetHeight + "px"); }
  else { mark(id).h = 0; save(); }
  touch(id);
  if (p.onShow) p.onShow(by);
  changed(id, by);
  return true;
}
export function hide(id, by = "user") {
  const p = reg.get(id);
  if (!p || !isShown(id)) return false;
  if (p.ext) p.ext.set(false);
  else if (isSheet(p)) { document.body.dataset.sheet = ""; document.body.style.setProperty("--bar", document.querySelector("footer").offsetHeight + "px"); }
  else { mark(id).h = 1; save(); }
  stack = stack.filter((x) => x !== id);
  if (p.onHide) p.onHide(by);
  changed(id, by);
  return true;
}
export const toggle = (id, by = "user") => (isShown(id) ? hide(id, by) : show(id, by));
export function collapse(id, on = !isCollapsed(id)) {
  const p = reg.get(id);
  if (!p || !p.collapsible) return false;
  if (on) mark(id).c = 1; else delete mark(id).c;
  save();
  changed(id, "user");
  return true;
}
// Escape: hide the topmost shown panel that lets itself be closed; true when one went
export function escape() {
  for (let i = stack.length - 1; i >= 0; i--) {
    const p = reg.get(stack[i]);
    if (!p || !isShown(p.id) || (p.canClose && !p.canClose())) continue;
    hide(p.id, "key");
    status(`closed ${p.title}: ${p.keys || "right-click > Panels"} brings it back`);
    return true;
  }
  return false;
}
export const list = () => [...reg.values()].map((p) => ({ id: p.id, title: p.title, shown: isShown(p.id), collapsed: isCollapsed(p.id), keys: p.keys || "" }));
// the root context menu's section (ctxmenu.js items): one checkbox per panel
export const config = { menu: true };                      // false: no Panels section in the root menu (the menu checks of ctxmenu_checks.mjs look at the sections they register)
export function menuItems() {
  if (!config.menu) return [];
  return [{ sep: true, label: "Panels" }, ...[...reg.values()].map((p) => ({ label: p.title, keys: p.keys || "", checked: isShown(p.id), run: () => toggle(p.id, "menu") }))];
}
export const KEYS = [
  { keys: "Esc", does: "closes the topmost panel when there is nothing left to deselect or cancel (right-click > Panels, or its key, brings it back)", scope: "anywhere" },
  { keys: "Alt+1, Alt+2, Alt+3", does: "show or hide the show & files panel, the notes & marks panel, the timeline", scope: "anywhere" },
];

function head(p) {
  const btns = document.createElement("span");
  btns.className = "pn-btns";
  if (p.collapsible) {
    p.collapseBtn = Object.assign(document.createElement("button"), { type: "button", className: "pn-btn pn-collapse", textContent: "▾" });
    p.collapseBtn.setAttribute("aria-label", `collapse ${p.title}`); p.collapseBtn.dataset.tip = `Collapse ${p.title} to its title bar`;
    p.collapseBtn.onclick = (e) => { e.stopPropagation(); collapse(p.id); };
    btns.append(p.collapseBtn);
  }
  const x = Object.assign(document.createElement("button"), { type: "button", className: "pn-btn pn-close", textContent: "×" });
  x.setAttribute("aria-label", `close ${p.title}`); x.dataset.tip = `Close ${p.title}${p.keys ? " (" + p.keys + ")" : ""}; right-click > Panels brings it back`;
  x.onclick = (e) => { e.stopPropagation(); hide(p.id, "user"); };
  btns.append(x);
  p.closeBtn = x;
  let host = p.head;
  if (!host) {
    host = Object.assign(document.createElement("div"), { className: "pn-head" });
    host.append(Object.assign(document.createElement("span"), { className: "pn-title", textContent: p.title }));
    p.els[0].prepend(host);
  }
  host.append(btns);
  if (p.els[0].contains(host)) {                         // what stays when the panel collapses: the child of the panel that holds the buttons
    let keep = host;
    while (keep.parentElement !== p.els[0]) keep = keep.parentElement;
    keep.classList.add("pn-keep");
  }
}
export function register(o) {
  style();
  const p = { collapsible: false, dock: "float", ...o, els: [].concat(o.els).filter(Boolean) };
  if (!p.id || !p.els.length || reg.has(p.id)) return false;
  reg.set(p.id, p);
  const m = mark(p.id);
  if (!("h" in m) && !p.ext && (typeof p.defaultHidden === "function" ? p.defaultHidden() : p.defaultHidden)) m.h = 1;   // not saved until the user changes it
  if (!p.collapsible) delete m.c;
  stack = [...stack.filter((x) => x !== p.id), p.id];
  stack.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  head(p);
  for (const e of p.els) e.addEventListener("pointerdown", () => touch(p.id), true);
  layout();
  if (p.onShow && isShown(p.id) && !p.ext) p.onShow("restore");
  return true;
}
const ORDER = ["left", "right", "lanes", "tracks", "draw"];     // before any use, the last is the topmost: Escape closes the draw panel first, the left panel last

function texty(e) { const tn = e.target.tagName; return tn === "TEXTAREA" || tn === "SELECT" || e.target.isContentEditable || (tn === "INPUT" && !["range", "checkbox", "radio", "button"].includes(e.target.type)); }
addEventListener("keydown", (e) => {
  if (e.defaultPrevented || texty(e) || e.ctrlKey || e.metaKey) return;
  for (const p of reg.values()) {
    const h = p.hotkey;
    if (h && e.code === h.code && !!e.altKey === !!h.alt && !!e.shiftKey === !!h.shift) { e.preventDefault(); e.stopImmediatePropagation(); toggle(p.id, "key"); return; }
  }
}, true);
matchMedia(PHONE).addEventListener("change", layout);
export const init = (o = {}) => { if (o.status) status = o.status; };
// a hidden panel's state is part of the page's state for scripts and checks
export const state = () => JSON.parse(JSON.stringify(store));
