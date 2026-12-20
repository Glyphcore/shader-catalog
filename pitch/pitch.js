// Pitch workspace page. Talks to the local pitch server (127.0.0.1, token in the URL fragment). Nothing is stored on any public server.
"use strict";
const $ = (id) => document.getElementById(id);
const el = (tag, props, ...kids) => { const e = document.createElement(tag); Object.assign(e, props || {}); for (const k of kids) e.append(k); return e; };
const COLORS = ["#ff5a5a", "#ffd23f", "#5fcf8a", "#4cc9f0", "#c77dff", "#ffffff"];

const S = {
  conn: null, ok: false, seq: 0,
  list: [], cur: null, pitch: null, thread: null,
  t: 0, playing: false, loop: true, speed: 1, last: 0,
  view: { sx: 1, ox: 0, oy: 0 },            // px per unit, and the screen position of world (0,0)
  tool: "view", color: COLORS[0], strokes: [], draw: null, sel: null, hover: null, showEntry: null,
  tab: "pitch", catalog: [], mode3d: false, attachMine: false, ghost: true, labels: true, grid: true, hidden: new Set(), decision: "changes",
  draftText: "", draftKind: "note", details: "", filter: { s: "", open: true, sub: true, done: false },
};

// ---- connection ------------------------------------------------------------------------------------------------------------------
function loadConn() {
  const h = new URLSearchParams(location.hash.replace(/^#/, ""));
  if (h.get("token")) {
    S.conn = { port: +(h.get("port") || 8780), token: h.get("token") };
    try { localStorage.setItem("pitch.conn", JSON.stringify(S.conn)); } catch (e) { /* private mode */ }
    history.replaceState(null, "", location.pathname + location.search);   // the token leaves the address bar
  } else {
    try { S.conn = JSON.parse(localStorage.getItem("pitch.conn") || "null"); } catch (e) { S.conn = null; }
  }
}
async function api(method, path, body, signal) {
  const r = await fetch(`http://127.0.0.1:${S.conn.port}${path}`, {
    method, signal, headers: { "X-Pitch-Token": S.conn.token, "X-Pitch-Role": "owner", "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}
function setConn(ok, msg) {
  S.ok = ok; $("conn").className = ok ? "on" : ""; $("connmsg").textContent = msg;
  $("reconnect").textContent = ok ? "refresh" : "connect";
}
async function connect() {
  if (!S.conn) { showConnect(); setConn(false, "no server address yet"); return; }
  try {
    const h = await fetch(`http://127.0.0.1:${S.conn.port}/api/health`, { headers: { "X-Pitch-Token": S.conn.token } }).then((r) => r.json());
    if (!h.auth) { setConn(false, "server found, token refused"); showConnect("The server is up, but it did not accept this token. Open the link from `pitch.py link` again."); return; }
    setConn(true, "connected, port " + S.conn.port); S.seq = h.seq;
    await loadCatalog(); await refreshList(); if (!S.cur && S.list.length) select(S.list[S.list.length - 1].id); else if (S.cur) await loadPitch(S.cur);
    poll();
  } catch (e) {
    setConn(false, "no server on port " + S.conn.port);
    showConnect("Nothing answered on this computer. Start it with:  python pitch/pitch.py start  (in the catalog folder), allow the browser's local-network question if it asks, then press connect.");
  }
}
let pollAbort = null;
async function poll() {
  if (pollAbort) pollAbort.abort();
  pollAbort = new AbortController(); const sig = pollAbort.signal;
  while (S.ok && !sig.aborted) {
    try {
      const r = await api("GET", `/api/changes?since=${S.seq}&wait=25`, undefined, sig);
      S.seq = r.seq;
      if (r.events.some((e) => e.type === "catalog")) await loadCatalog();
      if (r.events.length) { await refreshList(); if (S.cur && r.events.some((e) => e.id === S.cur)) await loadPitch(S.cur, true); }
    } catch (e) { if (sig.aborted) return; setConn(false, "lost the server"); setTimeout(connect, 3000); return; }
  }
}
function showConnect(msg) {
  const rp = $("rp"); rp.textContent = "";
  const box = el("div", { id: "connect" });
  box.append(el("b", { textContent: "Connect to the pitch server" }), el("p", { className: "dim", textContent: msg || "The server runs on your computer; this page only talks to it (nothing is sent anywhere else)." }));
  const port = el("input", { type: "text", value: S.conn ? S.conn.port : 8780, placeholder: "port" });
  const tok = el("input", { type: "text", placeholder: "token (from the link printed by pitch.py start)" });
  const go = el("button", { className: "primary", textContent: "connect", onclick: () => { S.conn = { port: +port.value || 8780, token: tok.value.trim() || (S.conn && S.conn.token) || "" }; try { localStorage.setItem("pitch.conn", JSON.stringify(S.conn)); } catch (e) { /* ignore */ } connect(); } });
  box.append(port, el("div", { style: "height:6px" }), tok, el("div", { style: "height:6px" }), go);
  rp.append(box);
}

// ---- queue --------------------------------------------------------------------------------------------------------------------------
async function loadCatalog() { try { S.catalog = await api("GET", "/api/catalog"); } catch (e) { S.catalog = []; } P3.catalogChanged(); }
async function refreshList() { S.list = await api("GET", "/api/pitches"); renderQueue(); }
function renderQueue() {
  const q = $("queue"); q.textContent = "";
  const f = S.filter, s = f.s.toLowerCase();
  for (const p of [...S.list].reverse()) {
    const done = p.status === "closed" || p.status === "addressed";
    if ((p.status === "open" && !f.open) || (p.status === "submitted" && !f.sub) || (done && !f.done)) continue;
    if (s && !(p.id + " " + p.title + " " + (p.tags || []).join(" ") + " " + p.summary).toLowerCase().includes(s) && !(S.cur === p.id && S.pitch && elementsOf(S.pitch).some((e) => (e.id + " " + e.label).toLowerCase().includes(s)))) continue;
    const row = el("div", { className: "q" + (p.id === S.cur ? " sel" : "") });
    row.append(el("span", { className: "id", textContent: p.id }), el("span", { className: "badge " + p.status, textContent: p.status + (p.rev > 1 ? " r" + p.rev : "") }));
    if (p.n_drafts) row.append(el("span", { className: "badge wait", textContent: p.n_drafts + " draft" }));
    row.append(el("div", { className: "t", textContent: p.title }), el("div", { className: "dim", textContent: p.summary }));
    row.onclick = () => select(p.id); q.append(row);
  }
  if (!q.children.length) q.append(el("div", { className: "dim", style: "padding:12px", textContent: S.list.length ? "nothing matches" : "no pitches yet: Claude posts them here" }));
}
async function select(id) { S.cur = id; S.sel = null; S.strokes = []; S.showEntry = null; renderQueue(); await loadPitch(id); }
async function loadPitch(id, keep) {
  const r = await api("GET", "/api/pitches/" + id);
  const first = !keep || !S.pitch || S.pitch.id !== id;
  S.pitch = r.pitch; S.thread = r.thread;
  if (r.pitch.view && r.pitch.view.kind === "moves") { location.replace("moves.html#pitch=" + id); return; }
  if (first) { S.t = r.pitch.timeline.t0; S.hidden = new Set(r.pitch.layers.filter((l) => l.visible === false).map((l) => l.id)); S.mode3d = r.pitch.view.kind === "3d"; P3.reset(); P3.refreshEntity(); fit(); S.playing = false; $("play").textContent = "play"; sync3d(); }
  buildMarks(); renderRight(); renderQueue(); draw();
}

// ---- pitch data helpers ---------------------------------------------------------------------------------------------------------------
function elementsOf(P) { const out = []; for (const L of P.layers) for (const it of L.items) out.push({ id: it.id, layer: L.id, label: it.label || it.text || it.id, it, L }); return out; }
function pointAt(it, t) {                       // position of a moving item at time t, or null
  if (it.track && it.track.length) {
    const k = it.track; if (t <= k[0].t) return [k[0].x, k[0].y]; if (t >= k[k.length - 1].t) return [k[k.length - 1].x, k[k.length - 1].y];
    for (let i = 1; i < k.length; i++) if (t <= k[i].t) { const u = (t - k[i - 1].t) / (k[i].t - k[i - 1].t || 1); return [k[i - 1].x + (k[i].x - k[i - 1].x) * u, k[i - 1].y + (k[i].y - k[i - 1].y) * u]; }
  }
  if (it.pts && it.t) {
    const u = Math.max(0, Math.min(1, (t - it.t[0]) / (it.t[1] - it.t[0] || 1))); const lens = []; let tot = 0;
    for (let i = 1; i < it.pts.length; i++) { const l = Math.hypot(it.pts[i][0] - it.pts[i - 1][0], it.pts[i][1] - it.pts[i - 1][1]); lens.push(l); tot += l; }
    let d = u * tot; for (let i = 0; i < lens.length; i++) { if (d <= lens[i] || i === lens.length - 1) { const w = lens[i] ? d / lens[i] : 0; return [it.pts[i][0] + (it.pts[i + 1][0] - it.pts[i][0]) * w, it.pts[i][1] + (it.pts[i + 1][1] - it.pts[i][1]) * w]; } d -= lens[i]; }
  }
  return it.x !== undefined ? [it.x, it.y] : null;
}
const inT = (it, t) => !it.t || (t >= it.t[0] && t <= it.t[1]);

// ---- canvas -------------------------------------------------------------------------------------------------------------------------
const cv = $("cv"), ctx = cv.getContext("2d");
function size() { const r = cv.getBoundingClientRect(), d = devicePixelRatio || 1; cv.width = Math.max(1, r.width * d); cv.height = Math.max(1, r.height * d); draw(); }
const W2S = (x, y) => [S.view.ox + x * S.view.sx, S.view.oy - y * S.view.sx];
const S2W = (px, py) => [(px - S.view.ox) / S.view.sx, (S.view.oy - py) / S.view.sx];
function fit() {
  if (!S.pitch || S.mode3d) return; const r = cv.getBoundingClientRect(); const [x0, y0, x1, y1] = S.pitch.view.bounds;
  const sx = Math.min(r.width / (x1 - x0), r.height / (y1 - y0)) * 0.92; S.view.sx = sx;
  S.view.ox = r.width / 2 - ((x0 + x1) / 2) * sx; S.view.oy = r.height / 2 + ((y0 + y1) / 2) * sx;
}
function draw() { drawMain(); P3.drawEntity(); }
function drawMain() {
  const r = cv.getBoundingClientRect(), d = devicePixelRatio || 1; ctx.setTransform(d, 0, 0, d, 0, 0); ctx.clearRect(0, 0, r.width, r.height);
  ctx.fillStyle = "#0b0e14"; ctx.fillRect(0, 0, r.width, r.height);
  const P = S.pitch; if (!P) { ctx.fillStyle = "#8b93a3"; ctx.font = "14px system-ui"; ctx.fillText(S.ok ? "pick a pitch" : "not connected", 20, 30); return; }
  if (S.mode3d) { P3.draw(ctx, r); return; }
  if (S.grid) drawGrid(r);
  for (const L of P.layers) { if (S.hidden.has(L.id)) continue; for (const it of L.items) drawItem(it, L); }
  drawSketch(S.strokes, 1); if (S.draw) drawSketch([S.draw], 1);
  if (S.showEntry) { const e = S.thread.entries.find((x) => x.id === S.showEntry); if (e && e.sketch) drawSketch(e.sketch.strokes, 1, true); }
  else for (const e of S.thread.entries) if (e.sketch && e.submission === null) drawSketch(e.sketch.strokes, 0.9);
  ctx.fillStyle = "#8b93a3"; ctx.font = "11px system-ui"; ctx.fillText(`${P.view.kind} view, ${P.view.units || "m"}   t = ${S.t.toFixed(2)} s`, 10, r.height - 8);
}
function drawGrid(r) {
  const s = S.view.sx; let step = 1; while (step * s < 40) step *= 5; while (step * s > 220) step /= 5;
  const [wx0, wy1] = S2W(0, 0), [wx1, wy0] = S2W(r.width, r.height);
  ctx.lineWidth = 1; ctx.font = "10px system-ui"; ctx.fillStyle = "#4a5568";
  for (let x = Math.ceil(wx0 / step) * step; x <= wx1; x += step) { const [px] = W2S(x, 0); ctx.strokeStyle = Math.abs(x) < 1e-9 ? "#3b4658" : "#1a212d"; ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, r.height); ctx.stroke(); ctx.fillText(+x.toFixed(2), px + 2, r.height - 20); }
  for (let y = Math.ceil(wy0 / step) * step; y <= wy1; y += step) { const [, py] = W2S(0, y); ctx.strokeStyle = Math.abs(y) < 1e-9 ? "#3b4658" : "#1a212d"; ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(r.width, py); ctx.stroke(); ctx.fillText(+y.toFixed(2), 4, py - 2); }
}
function lab(text, x, y, col) { if (!S.labels || !text) return; ctx.font = "11px system-ui"; ctx.fillStyle = "#000a"; const w = ctx.measureText(text).width; ctx.fillRect(x - 2, y - 10, w + 4, 14); ctx.fillStyle = col || "#dfe5ef"; ctx.fillText(text, x, y); }
function drawItem(it, L) {
  const col = it.color || L.color, active = inT(it, S.t), sel = S.sel === it.id, hov = S.hover === it.id;
  const a = active ? 1 : (S.ghost ? 0.22 : 0); if (a === 0) return;
  ctx.globalAlpha = a; ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = (sel || hov ? 3.5 : 2); ctx.setLineDash(it.dash ? [6, 4] : []);
  const ty = it.type;
  if ((ty === "path" || ty === "line") && it.pts) {
    ctx.beginPath(); it.pts.forEach((p, i) => { const [x, y] = W2S(p[0], p[1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke();
    if (it.arrow || ty === "path") { const n = it.pts.length, [x1, y1] = W2S(...it.pts[n - 1]), [x0, y0] = W2S(...it.pts[n - 2] || it.pts[0]); arrowHead(x0, y0, x1, y1, 9); }
    if (it.t && ty === "path") {                  // the part travelled so far is brighter, and a marker rides it
      const u = Math.max(0, Math.min(1, (S.t - it.t[0]) / (it.t[1] - it.t[0] || 1))); ctx.globalAlpha = 1; ctx.lineWidth = 4;
      const cut = Math.floor(u * (it.pts.length - 1)); ctx.beginPath(); for (let i = 0; i <= cut; i++) { const [x, y] = W2S(...it.pts[i]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); } const m = pointAt(it, S.t); if (m) { const [x, y] = W2S(...m); ctx.lineTo(x, y); } ctx.stroke();
      if (m) { const [x, y] = W2S(...m); ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.stroke(); }
    }
    const [lx, ly] = W2S(...it.pts[0]); lab(it.label, lx + 6, ly - 6, col);
  } else if (ty === "point") {
    const p = pointAt(it, S.t); if (p) { const [x, y] = W2S(...p); ctx.beginPath(); ctx.arc(x, y, (it.r || 5) + (sel ? 2 : 0), 0, 7); ctx.fill(); if (it.track) { ctx.globalAlpha = 0.25; ctx.beginPath(); it.track.forEach((k, i) => { const [a2, b2] = W2S(k.x, k.y); i ? ctx.lineTo(a2, b2) : ctx.moveTo(a2, b2); }); ctx.stroke(); ctx.globalAlpha = a; } lab(it.label, x + 8, y - 8, col); }
  } else if (ty === "beam") {
    const f = it.from, to = pointAt({ ...it, x: it.to[0], y: it.to[1], track: it.toTrack }, S.t) || it.to; const [x0, y0] = W2S(...f), [x1, y1] = W2S(...to);
    const len = Math.hypot(x1 - x0, y1 - y0) || 1, nx = -(y1 - y0) / len, ny = (x1 - x0) / len, hw = (it.width ? it.width * S.view.sx : len * Math.tan(((it.spread || 8) * Math.PI) / 360)) ;
    ctx.globalAlpha = a * 0.28; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1 + nx * hw, y1 + ny * hw); ctx.lineTo(x1 - nx * hw, y1 - ny * hw); ctx.closePath(); ctx.fill();
    ctx.globalAlpha = a; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.beginPath(); ctx.arc(x0, y0, 4, 0, 7); ctx.fill(); lab(it.label, x0 + 6, y0 - 6, col);
  } else if (ty === "circle") { const [x, y] = W2S(it.x, it.y); ctx.beginPath(); ctx.arc(x, y, it.r * S.view.sx, 0, 7); ctx.stroke(); lab(it.label, x + 6, y - it.r * S.view.sx - 4, col); }
  else if (ty === "region" && it.pts) { ctx.beginPath(); it.pts.forEach((p, i) => { const [x, y] = W2S(...p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); ctx.globalAlpha = a * 0.14; ctx.fill(); ctx.globalAlpha = a; ctx.stroke(); const [lx, ly] = W2S(...it.pts[0]); lab(it.label, lx + 4, ly - 4, col); }
  else if (ty === "label") { const [x, y] = W2S(it.x, it.y); lab(it.text || it.label, x, y, col); }
  ctx.setLineDash([]); ctx.globalAlpha = 1;
}
function arrowHead(x0, y0, x1, y1, s) { const a = Math.atan2(y1 - y0, x1 - x0); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 - s * Math.cos(a - 0.4), y1 - s * Math.sin(a - 0.4)); ctx.lineTo(x1 - s * Math.cos(a + 0.4), y1 - s * Math.sin(a + 0.4)); ctx.closePath(); ctx.fill(); }
function drawSketch(strokes, alpha, emph) {
  for (const s of strokes) {
    ctx.globalAlpha = alpha * (s.t != null && Math.abs(s.t - S.t) > 1e9 ? 0.3 : 1); ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineWidth = (s.w || 2) + (emph ? 1 : 0); ctx.lineCap = "round"; ctx.lineJoin = "round";
    const p = s.pts.map((q) => W2S(q[0], q.length > 2 ? -q[2] : q[1]));
    if (s.tool === "text") { ctx.font = "bold 14px system-ui"; ctx.fillText(s.text || "", p[0][0], p[0][1]); continue; }
    if (s.tool === "circle" && p.length > 1) { const r2 = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]); ctx.beginPath(); ctx.arc(p[0][0], p[0][1], r2, 0, 7); ctx.stroke(); continue; }
    ctx.beginPath(); p.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.stroke();
    if (s.tool === "arrow" && p.length > 1) arrowHead(p[0][0], p[0][1], p[p.length - 1][0], p[p.length - 1][1], 11);
  }
  ctx.globalAlpha = 1;
}
function pick(px, py) {              // the item under the pointer (closest within 8 px)
  if (!S.pitch) return null; let best = null, bd = 9;
  const dseg = (ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1, u = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)); return Math.hypot(px - (ax + u * dx), py - (ay + u * dy)); };
  for (const L of S.pitch.layers) { if (S.hidden.has(L.id)) continue; for (const it of L.items) {
    if (!inT(it, S.t) && !S.ghost) continue; let d = 1e9;
    if (it.pts && (it.type === "path" || it.type === "line" || it.type === "region")) for (let i = 1; i < it.pts.length; i++) d = Math.min(d, dseg(...W2S(...it.pts[i - 1]), ...W2S(...it.pts[i])));
    else if (it.type === "beam") d = dseg(...W2S(...it.from), ...W2S(...it.to));
    else if (it.type === "circle") { const [x, y] = W2S(it.x, it.y); d = Math.abs(Math.hypot(px - x, py - y) - it.r * S.view.sx); }
    else { const p = pointAt(it, S.t); if (p) { const [x, y] = W2S(...p); d = Math.hypot(px - x, py - y) - 3; } }
    if (d < bd) { bd = d; best = it; } } }
  return best;
}

// pointer
let drag = null;
cv.addEventListener("pointerdown", (e) => {
  const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top; cv.setPointerCapture(e.pointerId);
  if (S.mode3d) {
    if (!S.pitch) return;
    if (["view", "pose", "light"].includes(S.tool) || e.button === 1 || e.button === 2 || e.altKey) { P3.down(e, px, py); return; }
    const w = P3.rayPoint(px, py); if (!w) return;
    if (S.tool === "text") { const text = prompt("Text on the picture:"); if (text) { S.strokes.push({ tool: "text", color: S.color, w: 2, text, pts: [w], t: +S.t.toFixed(2) }); renderRight(); draw(); } return; }
    if (S.tool === "erase") { erase3(px, py); return; }
    S.draw = { tool: S.tool, color: S.color, w: 3, pts: [w], t: +S.t.toFixed(2), plane: P3.M.plane }; return;
  }
  if (S.tool === "view" || e.button === 1) { drag = { px, py, ox: S.view.ox, oy: S.view.oy, moved: false }; return; }
  if (!S.pitch) return; const w = S2W(px, py);
  if (S.tool === "text") { const text = prompt("Text on the picture:"); if (text) { S.strokes.push({ tool: "text", color: S.color, w: 2, text, pts: [w], t: +S.t.toFixed(2) }); renderRight(); draw(); } return; }
  if (S.tool === "erase") { eraseAt(px, py); return; }
  S.draw = { tool: S.tool, color: S.color, w: 3, pts: [w], t: +S.t.toFixed(2) };
});
cv.addEventListener("pointermove", (e) => {
  const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top; if (S.mode3d) {
    if (P3.M.drag) { P3.move(e, px, py); return; }
    if (S.draw) { const q = P3.rayPoint(px, py); if (q) { if (S.draw.tool === "pen") S.draw.pts.push(q); else S.draw.pts[1] = q; draw(); } return; }
    const q = P3.rayPoint(px, py, "floor"); $("coord").textContent = q ? `${q[0].toFixed(2)}, ${q[2].toFixed(2)} (floor x, z)` : ""; return;
  }
  const w = S2W(px, py); $("coord").textContent = `${w[0].toFixed(2)}, ${w[1].toFixed(2)}`;
  if (drag) { const dx = px - drag.px, dy = py - drag.py; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; S.view.ox = drag.ox + dx; S.view.oy = drag.oy + dy; draw(); return; }
  if (S.draw) { if (S.draw.tool === "pen") S.draw.pts.push(w); else S.draw.pts[1] = w; draw(); return; }
  if (S.tool === "view") { const it = pick(px, py), id = it ? it.id : null; if (id !== S.hover) { S.hover = id; draw(); } const tip = $("tip"); if (it) { tip.style.display = "block"; tip.style.left = px + 14 + "px"; tip.style.top = py + 10 + "px"; tip.textContent = `${it.id}: ${it.label || it.text || it.type}${it.desc ? "\n" + it.desc : ""}`; tip.style.whiteSpace = "pre-wrap"; } else tip.style.display = "none"; }
});
cv.addEventListener("pointerup", (e) => {
  if (S.mode3d) {
    const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    if (P3.M.drag) { P3.up(e, px, py); return; }
    if (S.draw) { finish3(); } return;
  }
  if (drag) { const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top; if (!drag.moved) { const it = pick(px, py); S.sel = it ? it.id : null; if (it && it.t) { /* stay at the current time */ } renderRight(); draw(); } drag = null; return; }
  if (S.draw) { if (S.draw.pts.length > 1 || S.draw.tool === "pen") S.strokes.push(S.draw); S.draw = null; renderRight(); draw(); }
});
cv.addEventListener("contextmenu", (e) => { if (S.mode3d) e.preventDefault(); });
cv.addEventListener("wheel", (e) => { if (S.mode3d) { P3.wheel(e); return; } e.preventDefault(); const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, f = Math.exp(-e.deltaY * 0.0015); const w = S2W(px, py); S.view.sx *= f; S.view.ox = px - w[0] * S.view.sx; S.view.oy = py + w[1] * S.view.sx; draw(); }, { passive: false });
function erase3(px, py) {
  for (let i = S.strokes.length - 1; i >= 0; i--) { const s = S.strokes[i]; if (s.pts.some((q) => { const p = P3.proj(P3.g3(q)); return p && Math.hypot(p[0] - px, p[1] - py) < 10; })) { S.strokes.splice(i, 1); break; } }
  renderRight(); draw();
}
function finish3() {                              // a stroke drawn in 3D: a circle becomes a ring in the plane it was drawn on, so it can be orbited
  const d = S.draw; S.draw = null; if (d.pts.length < 2 && d.tool !== "pen") return;
  if (d.tool === "circle") {
    const V = P3.V, c = d.pts[0], rr = V.len(V.sub(d.pts[1], c)), floor = d.plane === "floor", a = floor ? [1, 0, 0] : P3.M.C.r, b = floor ? [0, 0, 1] : P3.M.C.u, ring = [];
    for (let i = 0; i <= 48; i++) { const th = i / 48 * 2 * Math.PI; ring.push(V.add(c, V.add(V.mul(a, Math.cos(th) * rr), V.mul(b, Math.sin(th) * rr)))); }
    d.pts = ring; d.tool = "pen"; d.closed = true;
  }
  S.strokes.push(d); renderRight(); draw();
}
function eraseAt(px, py) {
  const w = S2W(px, py), tol = 10 / S.view.sx;
  for (let i = S.strokes.length - 1; i >= 0; i--) { const s = S.strokes[i]; if (s.pts.some((p) => Math.hypot(p[0] - w[0], p[1] - w[1]) < tol) || (s.pts.length > 1 && s.tool !== "pen" && segNear(s.pts[0], s.pts[1], w, tol))) { S.strokes.splice(i, 1); break; } }
  renderRight(); draw();
}
function segNear(a, b, p, tol) { const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1, u = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)); return Math.hypot(p[0] - a[0] - u * dx, p[1] - a[1] - u * dy) < tol; }

// ---- time -----------------------------------------------------------------------------------------------------------------------------
function setT(t, fromSlider) {
  const T = S.pitch ? S.pitch.timeline : { t0: 0, t1: 1 }; S.t = Math.max(T.t0, Math.min(T.t1, t));
  if (!fromSlider) $("scrub").value = ((S.t - T.t0) / (T.t1 - T.t0 || 1)) * 1000; $("tt").value = S.t.toFixed(2) + " s"; draw();
}
function tick(ts) {
  if (S.playing && S.pitch) { const dt = (ts - S.last) / 1000 * S.speed; const T = S.pitch.timeline; let t = S.t + dt; if (t > T.t1) { if (S.loop) t = T.t0; else { t = T.t1; S.playing = false; $("play").textContent = "play"; } } setT(t); }
  S.last = ts; requestAnimationFrame(tick);
}
function buildMarks() {
  const m = $("marks"); m.textContent = ""; if (!S.pitch) return;
  for (const k of S.pitch.timeline.marks || []) m.append(el("span", { className: "mark", textContent: `${k.t}s ${k.label}`, onclick: () => setT(k.t) }), " ");
  for (const k of P3.keyMarks()) m.append(el("span", { className: "mark", style: "background:#4a3d12", textContent: `${k.t.toFixed(2)}s ${k.label}`, onclick: () => setT(k.t) }), " ");
  setT(S.t);
}

// ---- right panel ----------------------------------------------------------------------------------------------------------------------
function tabs() { for (const [id, n] of [["tabPitch", "pitch"], ["tabThread", "thread"], ["tabEntry", "entry"], ["tabRig", "rig"]]) $(id).className = S.tab === n ? "on" : ""; }
function renderRight() {
  tabs(); const rp = $("rp"); const keepScroll = rp.scrollTop; rp.textContent = ""; const P = S.pitch;
  if (!S.ok) { showConnect(); return; } if (!P) { rp.append(el("div", { className: "dim", style: "padding:12px", textContent: "No pitch selected." })); return; }
  if (S.tab === "pitch") renderPitchTab(rp, P); else if (S.tab === "thread") renderThread(rp, P); else if (S.tab === "rig") { if (!S.mode3d) set3d(true); P3.panel(rp, P); } else renderEntry(rp, P);
  rp.scrollTop = keepScroll;
}
function statusBanner(P) {
  const waiting = P.status === "open";
  const b = el("div", { id: "banner", className: P.status === "submitted" ? "ok" : (P.status === "addressed" ? "info" : "") });
  b.textContent = P.status === "open" ? "Waiting for you: look it over, sketch on it, add entries, then submit." : P.status === "submitted" ? "Submitted. Claude has it (the waiting session wakes on submit) and will reply or revise." : P.status === "addressed" ? "Claude has replied. Read the thread; add more and submit again if needed." : "Closed.";
  return b;
}
function renderPitchTab(rp, P) {
  rp.append(el("h3", { textContent: `${P.id}  rev ${P.rev}` }), el("div", { className: "row" }, el("b", { textContent: P.title })), statusBanner(P));
  if (P.summary) rp.append(el("div", { className: "row", textContent: P.summary }));
  if (P.rationale) rp.append(el("details", { open: true }, el("summary", { textContent: "why this" }), el("div", { className: "row", textContent: P.rationale, style: "white-space:pre-wrap" })));
  rp.append(el("h3", { textContent: "Layers (what to look at)" }));
  const lay = el("div", { id: "layers" });
  for (const L of P.layers) { const cb = el("input", { type: "checkbox", checked: !S.hidden.has(L.id), onchange: () => { cb.checked ? S.hidden.delete(L.id) : S.hidden.add(L.id); draw(); } }); lay.append(el("label", {}, cb, el("span", { className: "sw2", style: "background:" + L.color }), L.label || L.id, el("span", { className: "dim", textContent: ` (${L.items.length})` }))); if (L.desc) lay.append(el("div", { className: "dim", style: "padding:0 10px 2px 38px", textContent: L.desc })); }
  rp.append(lay);
  rp.append(el("h3", { textContent: "Elements (ids you can refer to)" }));
  const q = S.filter.s.toLowerCase();
  for (const e of elementsOf(P)) { if (q && !(e.id + " " + e.label).toLowerCase().includes(q)) continue; const row = el("div", { className: "el" + (S.sel === e.id ? " sel" : ""), title: e.it.desc || "" }, el("span", { className: "sw2", style: "background:" + (e.it.color || e.L.color) }), el("span", { textContent: e.label }), el("span", { className: "dim", textContent: e.id })); row.onclick = () => { S.sel = e.id; if (e.it.t) setT(e.it.t[0]); renderRight(); draw(); }; rp.append(row); }
  const tabs_ = Object.keys(P.data || {});
  if (tabs_.length) { rp.append(el("h3", { textContent: "Data this is built from" })); for (const k of tabs_) { const v = P.data[k]; const d = el("details", {}, el("summary", { textContent: k + (Array.isArray(v) ? ` (${v.length} rows)` : "") })); if (Array.isArray(v) && v.length && typeof v[0] === "object") { const cols = Object.keys(v[0]); const t = el("table"); t.append(el("tr", {}, ...cols.map((c) => el("th", { textContent: c })))); for (const row of v.slice(0, 80)) t.append(el("tr", {}, ...cols.map((c) => el("td", { textContent: String(row[c]) })))); d.append(t); } else d.append(el("pre", { className: "dim", style: "margin:4px 10px;white-space:pre-wrap", textContent: typeof v === "string" ? v : JSON.stringify(v, null, 1) })); rp.append(d); } }
}
function entryNode(e, P) {
  const n = el("div", { className: "entry" + (e.by === "claude" ? " claude" : "") + (e.submission === null && e.by === "owner" ? " draft" : "") });
  n.append(el("div", { className: "m" }, el("span", { className: "kind " + e.kind, textContent: (e.by === "claude" ? "Claude " : "") + e.kind }), ` · ${e.ts.replace("T", " ")} · rev ${e.rev}` + (e.element ? " · " + e.element : "") + (e.t != null ? ` · t ${e.t}s` : "") + (e.submission === null && e.by === "owner" ? " · DRAFT" : e.submission ? ` · sent #${e.submission}` : "")));
  if (e.text) n.append(el("div", { textContent: e.text, style: "white-space:pre-wrap" }));
  const row = el("div", { className: "row", style: "padding:4px 0 0" });
  if (e.sketch) row.append(el("button", { textContent: S.showEntry === e.id ? "hide sketch" : `show sketch (${e.sketch.strokes.length})`, onclick: () => { S.showEntry = S.showEntry === e.id ? null : e.id; if (e.t != null) setT(e.t); renderRight(); draw(); } }));
  if (e.pose || e.concept) row.append(el("span", { className: "dim", textContent: `with ${e.pose ? Object.values(e.pose.rigs || {}).reduce((a, k) => a + k.keys.length, 0) + " pose keys, " + (e.pose.own || []).length + " rigs" : ""}${e.concept ? ", " + (e.concept.fixtures || []).length + " fixtures" : ""}` }), el("button", { textContent: "load into the 3D view", onclick: () => { set3d(true); P3.loadFromEntry(e); if (e.t != null) setT(e.t); } }));
  if (e.element) row.append(el("button", { textContent: "go to element", onclick: () => { S.sel = e.element; renderRight(); draw(); } }));
  if (e.submission === null && e.by === "owner") row.append(el("button", { textContent: "delete", onclick: async () => { await api("DELETE", `/api/pitches/${P.id}/entries/${e.id}`); } }));
  if (row.children.length) n.append(row);
  return n;
}
function renderThread(rp, P) {
  rp.append(el("h3", { textContent: "Thread" }), statusBanner(P));
  const items = [...S.thread.entries.filter((e) => e.submission !== null || e.by !== "owner").map((e) => ({ ts: e.ts, e })), ...S.thread.replies.map((r) => ({ ts: r.ts, r })), ...S.thread.submissions.map((s) => ({ ts: s.ts, s }))].sort((a, b) => a.ts.localeCompare(b.ts));
  if (!items.length) rp.append(el("div", { className: "dim", style: "padding:10px", textContent: "Nothing yet." }));
  for (const it of items) {
    if (it.e) rp.append(entryNode(it.e, P));
    else if (it.r) rp.append(el("div", { className: "entry claude" }, el("div", { className: "m", textContent: `Claude · ${it.r.ts.replace("T", " ")} · rev ${it.r.rev} · ${it.r.status}` }), el("div", { textContent: it.r.text, style: "white-space:pre-wrap" })));
    else rp.append(el("div", { className: "entry", style: "border-color:#2f7a4c" }, el("div", { className: "m", textContent: `SUBMITTED #${it.s.n} · ${it.s.ts.replace("T", " ")} · on rev ${it.s.rev} · ${it.s.decision}` }), it.s.details ? el("div", { textContent: it.s.details, style: "white-space:pre-wrap" }) : ""));
  }
}
function renderEntry(rp, P) {
  rp.append(el("h3", { textContent: "Add to the pitch" }), statusBanner(P));
  const sel = S.sel ? elementsOf(P).find((x) => x.id === S.sel) : null;
  rp.append(el("div", { className: "row" }, el("span", { className: "dim", textContent: "about:" }), el("b", { textContent: sel ? `${sel.label} (${sel.id})` : "the whole pitch (click something in the picture, or in Elements)" }), sel ? el("button", { textContent: "x", onclick: () => { S.sel = null; renderRight(); draw(); } }) : ""));
  const kind = el("select", {}); for (const k of ["note", "adjust", "question"]) kind.append(el("option", { value: k, textContent: { note: "note", adjust: "adjust this (change request)", question: "question" }[k] })); kind.value = S.draftKind; kind.onchange = () => { S.draftKind = kind.value; };
  const ta = el("textarea", { placeholder: "what you want here, in your words (timing, where, how it should feel)...", value: S.draftText, oninput: () => { S.draftText = ta.value; } });
  const withSk = el("input", { type: "checkbox", checked: true }), withT = el("input", { type: "checkbox", checked: true });
  rp.append(el("div", { className: "row" }, kind), el("div", { className: "row" }, ta), el("div", { className: "row" }, el("label", {}, withSk, `include my sketch (${S.strokes.length} strokes)`), el("label", {}, withT, `at t = ${S.t.toFixed(2)} s`)));
  const n3 = P3.mineCount(), with3 = el("input", { type: "checkbox", checked: S.attachMine && n3 > 0, disabled: !n3, onchange: () => { S.attachMine = with3.checked; renderRight(); } });
  rp.append(el("div", { className: "row" }, el("label", {}, with3, n3 ? `include my rigs, pose keys and lights (${n3} items, from the Rigs & lights tab)` : "my rigs and lights: none yet (Rigs & lights tab)")));
  rp.append(el("div", { className: "row" }, el("button", { className: "primary", textContent: "add entry", disabled: !S.draftText.trim() && !(withSk.checked && S.strokes.length) && !(with3.checked && n3), onclick: async () => {
    await api("POST", `/api/pitches/${P.id}/entries`, { kind: S.draftKind, text: S.draftText, element: S.sel, t: withT.checked ? +S.t.toFixed(2) : null, sketch: withSk.checked && S.strokes.length ? { strokes: S.strokes, t: S.t } : null, ...(S.mode3d ? (with3.checked ? P3.entryExtras() : { cam: P3.entryExtras().cam }) : {}) });
    S.draftText = ""; if (withSk.checked) S.strokes = []; await loadPitch(P.id, true); } }), el("span", { className: "dim", textContent: "entries stay drafts until you submit" })));
  const drafts = S.thread.entries.filter((e) => e.submission === null && e.by === "owner");
  rp.append(el("h3", { textContent: `Drafts (${drafts.length})` })); for (const e of drafts) rp.append(entryNode(e, P));
  rp.append(el("h3", { textContent: "Submit" }));
  const dec = el("div", { className: "row" }); for (const [v, t] of [["approve", "looks right, go ahead"], ["changes", "changes needed (see entries)"], ["question", "I have questions"], ["reject", "not this"]]) { const rb = el("input", { type: "radio", name: "dec", value: v, checked: S.decision === v, onchange: () => { S.decision = v; } }); dec.append(el("label", { style: "width:100%" }, rb, " " + t)); } rp.append(dec);
  const det = el("textarea", { placeholder: "anything else (shown with the submission)", value: S.details, oninput: () => { det.value; S.details = det.value; } }); rp.append(el("div", { className: "row" }, det));
  rp.append(el("div", { className: "row" }, el("button", { className: "primary", textContent: "Submit to Claude", disabled: P.status === "closed", onclick: async () => { try { await api("POST", `/api/pitches/${P.id}/submit`, { decision: S.decision, details: S.details }); S.details = ""; S.tab = "thread"; await loadPitch(P.id, true); } catch (e) { alert(e.message); } } }), el("span", { className: "dim", textContent: "this is what wakes the session" })));
}

// ---- 3D mode ------------------------------------------------------------------------------------------------------------------------
function sync3d() { $("m3d").className = S.mode3d ? "on" : ""; $("m3d").textContent = S.mode3d ? "3D (orbit)" : "top view"; $("oGrid").parentElement.style.display = ""; }
function set3d(on) { S.mode3d = on; if (on) P3.fitCam(); else if (S.tool === "pose" || S.tool === "light") setTool("view"); sync3d(); fit(); buildMarks(); draw(); }
P3.init({ draw: () => draw(), right: () => renderRight(), marks: () => buildMarks(), setT: (t) => setT(t), inT, showEntity: () => togglePanel("entity", false), hideEntity: () => togglePanel("entity", true) });
// ---- wiring -------------------------------------------------------------------------------------------------------------------------------
const TOOLS = { tView: "view", tPose: "pose", tLight: "light", tPen: "pen", tLine: "line", tArrow: "arrow", tCircle: "circle", tText: "text", tErase: "erase" };
function setTool(t) { if ((t === "pose" || t === "light") && !S.mode3d) set3d(true); S.tool = t; for (const [id, n] of Object.entries(TOOLS)) $(id).className = n === t ? "on" : ""; cv.style.cursor = t === "view" ? "grab" : t === "pose" || t === "light" ? "pointer" : "crosshair"; }
for (const [id, n] of Object.entries(TOOLS)) $(id).onclick = () => setTool(n);
const sw = $("swatches"); for (const c of COLORS) { const b = el("button", { className: "sw" + (c === S.color ? " on" : ""), style: "background:" + c, onclick: () => { S.color = c; [...sw.children].forEach((x) => x.classList.toggle("on", x === b)); } }); sw.append(b); }
$("uUndo").onclick = () => { S.strokes.pop(); renderRight(); draw(); }; $("uClear").onclick = () => { S.strokes = []; renderRight(); draw(); };
$("vFit").onclick = () => { if (S.mode3d) P3.fitCam(); else fit(); draw(); }; $("m3d").onclick = () => set3d(!S.mode3d);
$("oGhost").onchange = (e) => { S.ghost = e.target.checked; draw(); }; $("oLabels").onchange = (e) => { S.labels = e.target.checked; draw(); }; $("oGrid").onchange = (e) => { S.grid = e.target.checked; draw(); };
$("play").onclick = () => { S.playing = !S.playing; $("play").textContent = S.playing ? "pause" : "play"; if (S.playing && S.pitch && S.t >= S.pitch.timeline.t1 - 0.01) setT(S.pitch.timeline.t0); };
$("loop").onclick = () => { S.loop = !S.loop; $("loop").className = S.loop ? "on" : ""; };
$("scrub").oninput = (e) => { const T = S.pitch ? S.pitch.timeline : { t0: 0, t1: 1 }; setT(T.t0 + (e.target.value / 1000) * (T.t1 - T.t0), true); };
$("tt").onchange = (e) => setT(parseFloat(e.target.value) || 0);
$("spd").onchange = (e) => { S.speed = +e.target.value; };
$("tabPitch").onclick = () => { S.tab = "pitch"; renderRight(); }; $("tabThread").onclick = () => { S.tab = "thread"; renderRight(); }; $("tabEntry").onclick = () => { S.tab = "entry"; renderRight(); }; $("tabRig").onclick = () => { S.tab = "rig"; renderRight(); };
$("search").oninput = (e) => { S.filter.s = e.target.value; renderQueue(); if (S.tab === "pitch") renderRight(); };
$("fopen").onchange = (e) => { S.filter.open = e.target.checked; renderQueue(); }; $("fsub").onchange = (e) => { S.filter.sub = e.target.checked; renderQueue(); }; $("fdone").onchange = (e) => { S.filter.done = e.target.checked; renderQueue(); };
$("reconnect").onclick = connect;
addEventListener("keydown", (e) => { if (/INPUT|TEXTAREA|SELECT/.test((e.target.tagName || ""))) return; const k = e.key.toLowerCase();
  if (k === "v") setTool("view"); else if (k === "d") setTool("pen"); else if (k === "l") setTool("line"); else if (k === "a") setTool("arrow"); else if (k === "o") setTool("circle"); else if (k === "t") setTool("text"); else if (k === "e") setTool("erase"); else if (k === "p") setTool("pose"); else if (k === "g") setTool("light"); else if (k === "3") set3d(!S.mode3d);
  else if (k === " ") { e.preventDefault(); $("play").click(); } else if (k === "f") { fit(); draw(); } else if (k === "z" && (e.ctrlKey || e.metaKey)) { S.strokes.pop(); renderRight(); draw(); } else if (k === "arrowleft") setT(S.t - 0.1); else if (k === "arrowright") setT(S.t + 0.1); });
// ---- panels: every panel can be hidden (button, hotkey, Escape) and the choice is remembered; hidden panels give their space back
const PANELS = { entity: { key: "n", cls: "h-entity" }, queue: { key: "q", cls: "h-queue" }, tools: { key: "h", cls: "h-tools" }, bar: { key: "b", cls: "h-bar" }, side: { key: "r", cls: "h-side" } };
const mobile = () => matchMedia("(max-width: 900px)").matches;
let hiddenP = {}; try { hiddenP = JSON.parse(localStorage.getItem("pitch.panels") || "{}"); } catch (e) { hiddenP = {}; }
function applyPanels() {
  for (const [n, p] of Object.entries(PANELS)) { document.body.classList.toggle(p.cls, !!hiddenP[n]); const b = document.querySelector(`[data-p="${n}"]`); if (b) b.classList.toggle("off", !!hiddenP[n]); }
  try { localStorage.setItem("pitch.panels", JSON.stringify(hiddenP)); } catch (e) { /* ignore */ }
  requestAnimationFrame(() => { size(); fit(); draw(); });
}
function togglePanel(n, to) { hiddenP[n] = to === undefined ? !hiddenP[n] : to; applyPanels(); if (n === "entity" && !hiddenP.entity) P3.refreshEntity(); }
document.querySelectorAll("[data-p]").forEach((b) => { b.onclick = () => togglePanel(b.dataset.p); });
const escOrder = ["entity", "side", "queue", "tools", "bar"];
addEventListener("keydown", (e) => {
  if (e.key === "Escape") { if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName || "")) { e.target.blur(); return; } const n = escOrder.find((x) => !hiddenP[x]); if (n) togglePanel(n, true); return; }
  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName || "") || e.ctrlKey || e.metaKey) return;
  const n = Object.keys(PANELS).find((x) => PANELS[x].key === e.key.toLowerCase()); if (n) togglePanel(n);
});
if (mobile() && hiddenP.queue === undefined) hiddenP.queue = true;
if (hiddenP.entity === undefined) hiddenP.entity = true;
P3.mountEntity($("epanel"));
applyPanels();
addEventListener("resize", size); new ResizeObserver(size).observe($("stage"));
window.__pitch = S;                     // for tests
loadConn(); setTool("view"); size(); connect(); requestAnimationFrame(tick);
