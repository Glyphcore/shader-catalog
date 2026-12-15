// The tooltip layer: any element with data-tip gets a tip after 400 ms of mouse hover (never on touch). Canvas parts call tipAt().
const DELAY = 400;
let node = null, timer = 0, target = null;
function layer() {
  if (!node) { node = document.createElement("div"); node.id = "tip"; node.setAttribute("role", "tooltip"); node.hidden = true; document.body.append(node); }
  return node;
}
export function hideTip() { clearTimeout(timer); timer = 0; target = null; if (node) node.hidden = true; }
export function tipAt(text, x, y) {                      // client coordinates; place under the point, flipped inside the window
  const n = layer();
  n.textContent = text; n.hidden = false;
  const w = n.offsetWidth, h = n.offsetHeight;
  n.style.left = Math.max(4, Math.min(innerWidth - w - 4, x - w / 2)) + "px";
  n.style.top = (y + 18 + h > innerHeight - 4 ? Math.max(4, y - h - 10) : y + 18) + "px";
}
// for a canvas: ask for the text of what is under the pointer; the tip appears 400 ms after the pointer settles there
export function tipFor(canvas, textAt) {
  let last = "", at = [0, 0];
  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    const text = textAt(e) || "";
    at = [e.clientX, e.clientY];
    if (text === last && !node?.hidden) return;
    if (text !== last) hideTip();
    last = text;
    if (text) timer = setTimeout(() => tipAt(text, at[0], at[1]), DELAY);
  });
  for (const type of ["pointerleave", "pointerdown", "pointercancel"]) canvas.addEventListener(type, () => { last = ""; hideTip(); });
}
export function initTips(root = document) {
  root.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const el = e.target instanceof Element ? e.target.closest("[data-tip]") : null;
    if (el === target) return;
    hideTip();
    if (!el) return;
    target = el;
    timer = setTimeout(() => { const r = el.getBoundingClientRect(); tipAt(el.dataset.tip, r.left + r.width / 2, r.bottom - 14); }, DELAY);
  });
  for (const type of ["pointerdown", "keydown", "wheel", "scroll"]) root.addEventListener(type, hideTip, true);
  root.addEventListener("pointerleave", hideTip);
}
