// Moves pitch page: cards of moves with stills, a live stage to step through frame by frame, and marks that say what to reflect on or tweak.
// Talks only to the local pitch server (127.0.0.1, token from the link's # fragment, kept in localStorage 'pitch.conn').
"use strict";
const $ = (id) => document.getElementById(id);
const el = (tag, props, ...kids) => { const e = document.createElement(tag); Object.assign(e, props || {}); for (const k of kids) e.append(k); return e; };
const S = { conn: null, ok: false, seq: 0, list: [], pid: null, P: null, T: null, tab: "moves", data: {}, urls: {}, stage: null };

// ---- connection --------------------------------------------------------------------------------------------------------------------
function loadConn() {
  const h = new URLSearchParams(location.hash.replace(/^#/, ""));
  if (h.get("token")) {
    S.conn = { port: +(h.get("port") || 8780), token: h.get("token") };
    try { localStorage.setItem("pitch.conn", JSON.stringify(S.conn)); } catch (e) { /* private mode */ }
  } else { try { S.conn = JSON.parse(localStorage.getItem("pitch.conn") || "null"); } catch (e) { S.conn = null; } }
  if (h.get("pitch")) S.pid = h.get("pitch");
  history.replaceState(null, "", location.pathname + location.search);
}
async function api(method, path, body, signal) {
  const r = await fetch(`http://127.0.0.1:${S.conn.port}${path}`, { method, signal, headers: { "X-Pitch-Token": S.conn.token, "X-Pitch-Role": "owner", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}
async function blobUrl(kind, name) {
  const key = S.pid + "/" + kind + "/" + name;
  if (S.urls[key]) return S.urls[key];
  const r = await fetch(`http://127.0.0.1:${S.conn.port}/api/pitches/${S.pid}/${kind}/${name}`, { headers: { "X-Pitch-Token": S.conn.token } });
  if (!r.ok) throw new Error(name + ": " + r.status);
  return (S.urls[key] = URL.createObjectURL(await r.blob()));
}
function say(t) { const m = $("msg"); m.textContent = t; m.style.display = "block"; clearTimeout(say.t); say.t = setTimeout(() => (m.style.display = "none"), 3500); }
function showConnect(msg) {
  const m = $("main"); m.textContent = "";
  const box = el("div", { id: "connect" });
  const port = el("input", { value: S.conn ? S.conn.port : 8780, placeholder: "port" }), tok = el("input", { placeholder: "token (from the link printed by pitch.py start)", style: "width:100%;margin-top:8px" });
  box.append(el("b", { textContent: "Connect to the pitch server" }), el("p", { className: "dim", textContent: msg || "It runs on your computer; this page only talks to it." }), port, tok,
    el("div", { style: "margin-top:10px" }, el("button", { className: "primary", textContent: "connect", onclick: () => { S.conn = { port: +port.value || 8780, token: tok.value.trim() || (S.conn && S.conn.token) || "" }; try { localStorage.setItem("pitch.conn", JSON.stringify(S.conn)); } catch (e) { /* */ } start(); } })));
  m.append(box);
}
async function start() {
  if (!S.conn) return showConnect();
  try {
    const h = await fetch(`http://127.0.0.1:${S.conn.port}/api/health`, { headers: { "X-Pitch-Token": S.conn.token } }).then((r) => r.json());
    if (!h.auth) return showConnect("The server is up, but it did not accept this token.");
    S.ok = true; S.seq = h.seq; $("conn").className = "on";
    S.list = (await api("GET", "/api/pitches")).filter((p) => true);
    const sel = $("psel"); sel.textContent = "";
    for (const p of S.list) sel.append(el("option", { value: p.id, textContent: p.id + " r" + p.rev + " · " + p.title }));
    const moves = S.list.filter((p) => /moves/i.test(p.tags.join(" ")) || /move/i.test(p.title));
    if (!S.pid || !S.list.some((p) => p.id === S.pid)) S.pid = (moves[moves.length - 1] || S.list[S.list.length - 1] || {}).id;
    sel.value = S.pid; sel.onchange = () => { S.pid = sel.value; load(); };
    await load(); poll();
  } catch (e) { showConnect("Nothing answered on this computer. Start it with: python pitch/pitch.py start, then press connect."); }
}
async function load() {
  if (!S.pid) return;
  const r = await api("GET", "/api/pitches/" + S.pid);
  S.P = r.pitch; S.T = r.thread; S.data = {};
  if (!S.P.moves) { $("main").textContent = ""; $("main").append(el("p", { className: "dim", textContent: "This pitch has no move cards: open it in the editor page." }), el("a", { href: "index.html", textContent: "open the editor" })); return; }
  $("ttl").textContent = S.P.title; $("sub").textContent = S.P.summary || "";
  render(); sum();
}
async function poll() {
  for (;;) {
    try {
      const r = await api("GET", `/api/changes?since=${S.seq}&wait=25`); S.seq = r.seq;
      if (r.events.some((e) => e.id === S.pid)) { const x = await api("GET", "/api/pitches/" + S.pid); S.P = x.pitch; S.T = x.thread; sum(); if (S.stage) marksList(); }
    } catch (e) { await new Promise((r) => setTimeout(r, 3000)); }
  }
}

// ---- the card pages -----------------------------------------------------------------------------------------------------------------
const myMarks = (mid) => (S.T ? S.T.entries.filter((e) => e.by === "owner" && e.review && (!mid || e.review.move === mid)) : []);
function tags(arr, cls) { const f = document.createDocumentFragment(); for (const t of arr || []) f.append(el("span", { className: "tag " + cls, textContent: t })); return f; }
function render() {
  const m = $("main"); m.textContent = "";
  if (S.tab === "gists") return renderGists(m);
  const intro = el("div", { className: "gist" }); intro.append(el("div", { textContent: S.P.rationale || "" }), el("div", { className: "hint", textContent: "Skeleton previews to judge the movement (head ball with a yellow nose tick, blue = left, orange = right, props as wire boxes). Open a card, step frame by frame, and mark what to reflect on or tweak." }));
  m.append(intro);
  for (const c of S.P.concepts) {
    const sec = el("section", { className: "concept", id: "c-" + c.id });
    sec.append(el("h2", { textContent: c.title }), el("div", { className: "words", textContent: c.words }), tags(c.vibe, "vibe"), tags(c.affect, "aff"));
    const g = el("div", { className: "grid" });
    for (const mv of S.P.moves.filter((x) => x.concept === c.id)) g.append(card(mv));
    sec.append(g); m.append(sec);
  }
}
function card(mv) {
  const c = el("div", { className: "card" });
  const img = el("img", { className: "still", alt: mv.title, onclick: () => openStage(mv.id, 0) });
  blobUrl("media", mv.id + "_stills.png").then((u) => (img.src = u)).catch(() => (img.alt = "stills not found"));
  img.onclick = (ev) => { const r = img.getBoundingClientRect(); const st = mv.stills; const col = Math.floor((ev.clientX - r.left) / r.width * st.cols), row = Math.floor((ev.clientY - r.top) / r.height * st.rows); const k = row * st.cols + col; openStage(mv.id, st.frames[k] != null ? st.frames[k] : 0); };
  const b = el("div", { className: "body" });
  const n = myMarks(mv.id).length;
  b.append(el("h3", { textContent: mv.title }), el("div", { className: "dim", textContent: mv.desc }), tags(mv.vibe, "vibe"), tags(mv.affect, "aff"), tags(mv.focus, "focus"));
  const row = el("div", { className: "row" }, el("button", { className: "primary", textContent: "open and step", onclick: () => openStage(mv.id, 0) }), el("span", { className: "dim", textContent: mv.dur.toFixed(1) + " s" + (mv.loop ? " · loops" : "") }));
  if (n) row.append(el("span", { className: "badge", textContent: n + " mark" + (n > 1 ? "s" : "") }));
  b.append(row);
  const pr = el("div", { className: "row" });
  for (const p of mv.parts) pr.append(el("span", { className: "chip", textContent: p.name, title: p.t0.toFixed(1) + "-" + p.t1.toFixed(1) + " s", onclick: () => openStage(mv.id, Math.round(p.t0 * 30)) }));
  b.append(pr); c.append(img, b); return c;
}
function renderGists(m) {
  m.append(el("div", { className: "gist" }, el("b", { textContent: "Gists, as given" }), el("div", { className: "hint", textContent: "Each gist is in your words, with the vibe and affectations I read in it, and the moves that realise it. Combinations are the composites." })));
  for (const c of S.P.concepts) {
    const g = el("div", { className: "gist" });
    g.append(el("h3", { textContent: c.title, style: "margin:0" }), el("div", { className: "words", textContent: c.words }), tags(c.vibe, "vibe"), tags(c.affect, "aff"));
    const ul = el("div", { className: "row" });
    for (const id of c.moves) { const mv = S.P.moves.find((x) => x.id === id); if (mv) ul.append(el("span", { className: "chip", textContent: mv.title, onclick: () => openStage(id, 0) })); }
    g.append(ul); m.append(g);
  }
  m.append(el("h2", { textContent: "Combinations" }));
  for (const c of S.P.combos || []) {
    const g = el("div", { className: "gist" });
    g.append(el("h3", { textContent: c.title, style: "margin:0" }), el("div", { className: "words", textContent: c.words }), tags(c.vibe, "vibe"), tags(c.affect, "aff"));
    const ul = el("div", { className: "row" });
    for (const id of c.moves) { const mv = S.P.moves.find((x) => x.id === id); ul.append(el("span", { className: "chip", textContent: mv ? mv.title : id, onclick: () => mv && openStage(id, 0) })); }
    g.append(ul); m.append(g);
  }
}
function sum() {
  const all = myMarks(), n = all.length, mv = new Set(all.map((e) => e.review.move)).size;
  $("sum").textContent = n ? `${n} mark${n > 1 ? "s" : ""} on ${mv} move${mv > 1 ? "s" : ""} (drafts until you send)` : "no marks yet";
  if (S.P && S.P.moves) for (const c of document.querySelectorAll(".card")) { /* badges refresh on re-render */ }
}
$("tabMoves").onclick = () => { S.tab = "moves"; $("tabMoves").className = "on"; $("tabGists").className = ""; render(); };
$("tabGists").onclick = () => { S.tab = "gists"; $("tabGists").className = "on"; $("tabMoves").className = ""; render(); };
$("submit").onclick = async () => {
  try { await api("POST", `/api/pitches/${S.pid}/submit`, { decision: $("dec").value, details: $("det").value }); say("sent: the session will pick it up"); $("det").value = ""; const x = await api("GET", "/api/pitches/" + S.pid); S.P = x.pitch; S.T = x.thread; sum(); }
  catch (e) { say("not sent: " + e.message); }
};

// ---- the stage: live playback, frame stepping, marking ------------------------------------------------------------------------------------
const COL = { l: "#58c4ff", r: "#ff9654", c: "#ececec" };
const REGIONS = ["arms", "hands", "hips", "feet", "spine", "head", "timing", "feel", "prop", "path", "transition"];
const cam = { yaw: 0.56, pitch: 0.19, dist: 4.6, ortho: false, scale: 210, view: "3q", fov: 34 };
const V = { block: false, guide: true, ghost: false, focus: true, playing: false, speed: 0.5, loop: true, f: 0, verdict: "tweak", sel: [], regions: new Set(), hover: -1 };
let D = null, ST = null, raf = 0, lastT = 0;
const cvs = $("cv"), ctx = cvs.getContext("2d"), tl = $("tl"), tctx = tl.getContext("2d");
const jpos = (i, j, k) => (V.block ? D.blocking : D.pos)[i][j * 3 + k] / 1000;
const J3 = (i, j) => [jpos(i, j, 0), jpos(i, j, 1), jpos(i, j, 2)];
async function openStage(mid, frame) {
  const mv = S.P.moves.find((x) => x.id === mid); ST = mv;
  if (!S.data[mid]) { say("loading " + mv.title + "..."); S.data[mid] = await api("GET", `/api/pitches/${S.pid}/moves/${mid}.json`); }
  D = S.data[mid]; D.ji = {}; D.joints.forEach((n, i) => (D.ji[n] = i));
  D.ymax = 1.8; for (const p of D.pos) for (let k = 1; k < p.length; k += 3) if (p[k] / 1000 + 0.2 > D.ymax) D.ymax = p[k] / 1000 + 0.2; for (const pr of D.props) for (const sg of pr.segs) for (let k = 1; k < sg.length; k += 3) if (sg[k] / 1000 + 0.1 > D.ymax) D.ymax = sg[k] / 1000 + 0.1;
  V.f = Math.max(0, Math.min(D.n - 1, frame | 0)); V.playing = false; V.sel = []; V.regions = new Set(); $("bPlay").textContent = "play";
  $("stage").className = "on"; $("st").textContent = mv.title; document.body.style.overflow = "hidden";
  const e = $("regions"); e.textContent = ""; for (const r of REGIONS) e.append(el("button", { textContent: r, onclick: (ev) => { V.regions.has(r) ? V.regions.delete(r) : V.regions.add(r); ev.target.className = V.regions.has(r) ? "on" : ""; } }));
  setView("3q"); marksList(); resize(); tick(performance.now());
}
function closeStage() { $("stage").className = ""; document.body.style.overflow = ""; V.playing = false; cancelAnimationFrame(raf); ST = null; render(); }
function resize() { const w = $("cvw"), d = devicePixelRatio || 1; cvs.width = w.clientWidth * d; cvs.height = w.clientHeight * d; tl.width = tl.clientWidth * d; tl.height = tl.clientHeight * d; if (cam.ortho && cam.view !== "3q") fitOrtho(); draw(); }
addEventListener("resize", () => ST && resize());
function fitOrtho() { cam.scale = (cvs.clientHeight || 600) / (cam.view === "top" ? 3.0 : Math.max(2.3, D.ymax + 0.4)); }
function setView(v) {
  cam.view = v;
  if (v === "3q") Object.assign(cam, { yaw: 0.56, pitch: 0.19, dist: 4.6 * Math.max(1, D.ymax / 1.9), ortho: false });
  else { Object.assign(cam, { ortho: true, yaw: v === "side" ? Math.PI / 2 : 0, pitch: v === "top" ? Math.PI / 2 - 0.001 : 0 }); fitOrtho(); }
  for (const b of document.querySelectorAll("#sh [data-v]")) b.className = b.dataset.v === v ? "on" : "";
  draw();
}
for (const b of document.querySelectorAll("#sh [data-v]")) b.onclick = () => setView(b.dataset.v);
const tog = (id, key) => { $(id).onclick = () => { V[key] = !V[key]; $(id).className = V[key] ? "on" : ""; draw(); }; };
tog("bBlock", "block"); tog("bGuide", "guide"); tog("bGhost", "ghost"); tog("bFocus", "focus");
$("bClose").onclick = closeStage;
$("bClip").onclick = async () => { try { const v = $("clipv"); v.src = await blobUrl("media", ST.id + "_16x9.mp4"); $("clipwrap").style.display = "flex"; v.play(); } catch (e) { say("no clip: " + e.message); } };
$("clipX").onclick = () => { $("clipv").pause(); $("clipwrap").style.display = "none"; };

const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dt = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function camSetup(c, w, h) {
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  cam.dirv = [sy * cp, sp, cy * cp]; cam.right = [cy, 0, -sy]; cam.up = cr(cam.right, [-cam.dirv[0], -cam.dirv[1], -cam.dirv[2]]);
  cam.t = c; cam.w = w; cam.h = h; cam.f = h / (2 * Math.tan(cam.fov * Math.PI / 360));
}
function proj(p) {
  const d = [p[0] - cam.t[0], p[1] - cam.t[1], p[2] - cam.t[2]], x = dt(d, cam.right), y = dt(d, cam.up), z = dt(d, cam.dirv);
  if (cam.ortho) return [cam.w / 2 + x * cam.scale, cam.h / 2 - y * cam.scale, -z, cam.scale];
  const depth = Math.max(cam.dist - z, 0.2), k = cam.f / depth; return [cam.w / 2 + x * k, cam.h / 2 - y * k, depth, k];
}
function boneCol(a, b) {
  const na = D.joints[a], nb = D.joints[b];
  if (na === "neck" && nb.startsWith("l_")) return COL.l; if (na === "neck" && nb.startsWith("r_")) return COL.r;
  if (na.startsWith("l_") || nb.startsWith("l_")) return COL.l; if (na.startsWith("r_") || nb.startsWith("r_")) return COL.r; return COL.c;
}
function figure(i, alpha, shadow) {
  const prims = [];
  for (const [a, b] of D.bones) {
    const na = D.joints[a], nb = D.joints[b];
    let wd = (nb === "waist" || nb === "chest" || nb === "neck" || na === "hips") ? 0.045 : 0.032;
    if (/hand|thumb|toe/.test(nb)) wd = 0.02;
    const pa = proj(J3(i, a)), pb = proj(J3(i, b)); prims.push([(pa[2] + pb[2]) / 2, pa, pb, boneCol(a, b), wd, a, b]);
  }
  const hi = D.ji.head, ph = proj(J3(i, hi)), f = D.fwd[i], hp = J3(i, hi), nose = proj([hp[0] + f[0] / 1000 * 0.11, hp[1] + f[1] / 1000 * 0.11, hp[2] + f[2] / 1000 * 0.11]);
  prims.push([ph[2], ph, nose, "#ececec", 0.11, -1, -1]);
  prims.sort((p, q) => (cam.ortho ? p[0] - q[0] : q[0] - p[0]));
  ctx.globalAlpha = alpha;
  for (const [, pa, pb, col, wd, a] of prims) {
    if (a === -1) { const r = wd * pa[3]; ctx.beginPath(); ctx.arc(pa[0], pa[1], r, 0, 7); ctx.fillStyle = "#30343e"; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = col; ctx.stroke(); ctx.strokeStyle = "#ffdc5a"; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke(); continue; }
    ctx.strokeStyle = col; ctx.lineCap = "round"; ctx.lineWidth = Math.max(wd * pa[3], 2); ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
function segsDraw(arr, col, wd) { ctx.strokeStyle = col; ctx.lineWidth = wd; ctx.beginPath(); for (let k = 0; k + 5 < arr.length; k += 6) { const p = proj([arr[k] / 1000, arr[k + 1] / 1000, arr[k + 2] / 1000]), q = proj([arr[k + 3] / 1000, arr[k + 4] / 1000, arr[k + 5] / 1000]); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); } ctx.stroke(); }
function draw() {
  if (!D) return;
  const d = devicePixelRatio || 1, w = cvs.width / d, h = cvs.height / d; ctx.setTransform(d, 0, 0, d, 0, 0); ctx.fillStyle = "#16181f"; ctx.fillRect(0, 0, w, h);
  const i = Math.max(0, Math.min(D.n - 1, V.f | 0)), hp = J3(i, 0);
  camSetup([hp[0], cam.view === "top" ? 0 : Math.max(0.88, D.ymax / 2), hp[2]], w, h);
  ctx.lineWidth = 1;
  if (!(cam.ortho && cam.pitch === 0)) { ctx.strokeStyle = "#2f3441"; ctx.beginPath(); const gx = Math.round(hp[0] * 2) / 2, gz = Math.round(hp[2] * 2) / 2; for (let k = -8; k <= 8; k++) { let p = proj([gx + k * 0.5, 0, gz - 4]), q = proj([gx + k * 0.5, 0, gz + 4]); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); p = proj([gx - 4, 0, gz + k * 0.5]); q = proj([gx + 4, 0, gz + k * 0.5]); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); } ctx.stroke(); }
  else { const p = proj([hp[0] - 5, 0, hp[2]]), q = proj([hp[0] + 5, 0, hp[2]]); ctx.strokeStyle = "#5a6070"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke(); }
  // the path the root walks, with the spots on it
  ctx.strokeStyle = "#46705c"; ctx.lineWidth = 2; ctx.beginPath(); const st = Math.max(1, (D.n / 150) | 0);
  for (let k = 0; k < D.n; k += st) { const p = proj([jpos(k, 0, 0), 0, jpos(k, 0, 2)]); k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); } ctx.stroke();
  ctx.font = "11px sans-serif"; D.spots.forEach((f, n) => { const p = proj([jpos(f, 0, 0), 0, jpos(f, 0, 2)]); ctx.fillStyle = "#58c4ff"; ctx.beginPath(); ctx.arc(p[0], p[1], 4, 0, 7); ctx.fill(); ctx.fillStyle = "#9ad8ff"; ctx.fillText(String(n + 1), p[0] + 6, p[1] - 4); });
  // floor shadow
  ctx.strokeStyle = "#0b0c10"; ctx.lineWidth = 4; ctx.beginPath(); for (const [a, b] of D.bones) { const p = proj([jpos(i, a, 0), 0, jpos(i, a, 2)]), q = proj([jpos(i, b, 0), 0, jpos(i, b, 2)]); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); } ctx.stroke();
  if (V.ghost) for (const o of [-9, -5, 5, 9]) { const g = i + o; if (g >= 0 && g < D.n) figure(g, 0.16, false); }
  figure(i, 1, false);
  for (const p of D.props) segsDraw(p.segs[i], p.color, 2);
  if (V.guide) for (const g of D.guides) if (g.segs[i] && g.segs[i].length) segsDraw(g.segs[i], "#78ffc8", 1.5);
  const t = i / D.fps;
  if (V.focus) for (const f of D.focus) { let e = Math.min(t - f.t0 + 0.15, f.t1 - t + 0.15) / 0.3; if (e <= 0) continue; e = Math.min(e, 1); for (const jn of f.joints) { const p = proj(J3(i, D.ji[jn])); ctx.strokeStyle = `rgba(255,${(225 * e) | 0},80,${e})`; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(p[0], p[1], (0.075 + 0.02 * (1 - e)) * p[3], 0, 7); ctx.stroke(); } }
  for (const n of V.sel) { const p = proj(J3(i, D.ji[n])); ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p[0], p[1], 11, 0, 7); ctx.stroke(); ctx.fillStyle = "#fff"; ctx.font = "12px sans-serif"; ctx.fillText(n, p[0] + 14, p[1] + 4); }
  if (V.hover >= 0 && !V.sel.includes(D.joints[V.hover])) { const p = proj(J3(i, V.hover)); ctx.strokeStyle = "#ffffff88"; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(p[0], p[1], 9, 0, 7); ctx.stroke(); ctx.fillStyle = "#fffd"; ctx.font = "12px sans-serif"; ctx.fillText(D.joints[V.hover], p[0] + 12, p[1] - 6); }
  info(); drawTl();
}
function segAt(f) { const t = f / D.fps; let c = D.segs[0]; for (const s of D.segs) if (s.t0 <= t + 1e-6) c = s; return c; }
function info() {
  const i = V.f | 0, s = segAt(i), sp = D.spots.indexOf(i);
  $("fr").textContent = `frame ${i} / ${D.n - 1} · ${(i / D.fps).toFixed(2)} s`; $("sseg").textContent = s.name + (V.block ? "  (spots only)" : "");
  $("here").textContent = `${s.name}${sp >= 0 ? " · spot " + (sp + 1) : ""} · frame ${i} · ${(i / D.fps).toFixed(2)} s`;
  const j = $("jsel"); j.textContent = ""; for (const n of V.sel) j.append(el("span", { className: "tag", textContent: n + " ✕", style: "cursor:pointer", onclick: () => { V.sel = V.sel.filter((x) => x !== n); draw(); } }));
  if (!V.sel.length) j.append(el("span", { className: "hint", textContent: "no joint picked" }));
}
function drawTl() {
  const d = devicePixelRatio || 1, w = tl.width / d, h = tl.height / d; tctx.setTransform(d, 0, 0, d, 0, 0); tctx.fillStyle = "#0f1218"; tctx.fillRect(0, 0, w, h);
  const X = (f) => (f / (D.n - 1)) * (w - 2) + 1;
  D.segs.forEach((s, k) => { const a = X(s.t0 * D.fps), b = X(Math.min(s.t1 * D.fps, D.n - 1)); tctx.fillStyle = k % 2 ? "#1a2030" : "#202838"; tctx.fillRect(a, 16, b - a, 28); tctx.fillStyle = "#aab4c8"; tctx.font = "10px sans-serif"; tctx.save(); tctx.beginPath(); tctx.rect(a, 16, b - a - 2, 28); tctx.clip(); tctx.fillText(s.name, a + 3, 33); tctx.restore(); });
  tctx.fillStyle = "#ffd23f"; for (const f of D.focus) tctx.fillRect(X(f.t0 * D.fps), 4, Math.max(2, X(f.t1 * D.fps) - X(f.t0 * D.fps)), 4);
  tctx.fillStyle = "#58c4ff"; for (const f of D.spots) { const x = X(f); tctx.beginPath(); tctx.moveTo(x, 10); tctx.lineTo(x + 4, 14); tctx.lineTo(x, 18); tctx.lineTo(x - 4, 14); tctx.fill(); }
  tctx.fillStyle = "#e0a0ff"; for (const m of D.marks) { const x = X(m.t * D.fps); tctx.fillRect(x - 1, 44, 2, 6); }
  tctx.fillStyle = "#ff5a5a"; for (const e of myMarks(ST.id)) { const x = X(e.review.frame), x2 = e.review.end != null ? X(e.review.end) : x; tctx.fillRect(x, 50, Math.max(3, x2 - x), 6); }
  const px = X(V.f | 0); tctx.fillStyle = "#fff"; tctx.fillRect(px - 1, 0, 2, h);
}
function seek(f) { V.f = Math.max(0, Math.min(D.n - 1, Math.round(f))); draw(); }
tl.onpointerdown = (ev) => { tl.setPointerCapture(ev.pointerId); const mv = (e) => { const r = tl.getBoundingClientRect(); seek(((e.clientX - r.left) / r.width) * (D.n - 1)); }; mv(ev); tl.onpointermove = mv; tl.onpointerup = () => (tl.onpointermove = null); };
function play(on) { V.playing = on; $("bPlay").textContent = on ? "pause" : "play"; lastT = performance.now(); }
function tick(now) {
  raf = requestAnimationFrame(tick); if (!ST) return;
  if (V.playing) { V.f += ((now - lastT) / 1000) * D.fps * V.speed; if (V.f >= D.n - 1) { if (V.loop) V.f = 0; else { V.f = D.n - 1; play(false); } } draw(); }
  lastT = now;
}
$("bPlay").onclick = () => play(!V.playing);
const step = (n) => () => { play(false); seek((V.f | 0) + n); };
$("bP1").onclick = step(-1); $("bN1").onclick = step(1); $("bP10").onclick = step(-10); $("bN10").onclick = step(10);
const spotGo = (dir) => () => { play(false); const f = V.f | 0; const c = dir > 0 ? D.spots.find((s) => s > f) : [...D.spots].reverse().find((s) => s < f); if (c != null) seek(c); };
$("bPS").onclick = spotGo(-1); $("bNS").onclick = spotGo(1);
$("spd").onchange = () => (V.speed = +$("spd").value); $("loop").onchange = () => (V.loop = $("loop").checked);
addEventListener("keydown", (e) => {
  if (!ST || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  const k = e.key; let used = true;
  if (k === " ") play(!V.playing); else if (k === "ArrowRight") step(e.shiftKey ? 10 : 1)(); else if (k === "ArrowLeft") step(e.shiftKey ? -10 : -1)();
  else if (k === "]") spotGo(1)(); else if (k === "[") spotGo(-1)(); else if (k === "Escape") closeStage();
  else if (k >= "1" && k <= "4") setView(["3q", "front", "side", "top"][+k - 1]); else if (k === "b") $("bBlock").click(); else if (k === "g") $("bGuide").click(); else if (k === "o") $("bGhost").click(); else used = false;
  if (used) e.preventDefault();
});
// orbit, zoom, pick
let drag = null;
cvs.onpointerdown = (e) => { cvs.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, moved: false }; };
cvs.onpointermove = (e) => {
  if (drag) { const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; if (drag.moved) { if (cam.ortho) { cam.ortho = false; cam.dist = 4.6; for (const b of document.querySelectorAll("#sh [data-v]")) b.className = ""; } cam.yaw -= dx * 0.008; cam.pitch = Math.max(-0.2, Math.min(1.45, cam.pitch + dy * 0.006)); drag.x = e.clientX; drag.y = e.clientY; draw(); } return; }
  const j = pick(e); if (j !== V.hover) { V.hover = j; draw(); }
};
cvs.onpointerup = (e) => { if (drag && !drag.moved) { const j = pick(e); if (j >= 0) { const n = D.joints[j]; V.sel = V.sel.includes(n) ? V.sel.filter((x) => x !== n) : [...V.sel, n]; draw(); } } drag = null; };
cvs.onwheel = (e) => { e.preventDefault(); if (cam.ortho) cam.scale *= e.deltaY > 0 ? 0.92 : 1.09; else cam.dist = Math.max(1.5, Math.min(10, cam.dist * (e.deltaY > 0 ? 1.08 : 0.92))); draw(); };
function pick(e) { const r = cvs.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, i = V.f | 0; let best = -1, bd = 14; for (let j = 0; j < D.joints.length; j++) { const p = proj(J3(i, j)); const q = Math.hypot(p[0] - x, p[1] - y); if (q < bd) { bd = q; best = j; } } return best; }
// marks
for (const b of document.querySelectorAll("[data-vd]")) b.onclick = () => { V.verdict = b.dataset.vd; for (const o of document.querySelectorAll("[data-vd]")) o.classList.toggle("on", o === b); };
$("setEnd").onclick = () => { $("span").checked = true; $("endf").value = V.f | 0; };
$("addMark").onclick = async () => {
  const f = V.f | 0, end = $("span").checked && +$("endf").value > f ? +$("endf").value : null, s = segAt(f);
  const review = { move: ST.id, title: ST.title, frame: f, t: +(f / D.fps).toFixed(3), end, seg: s.name, spot: D.spots.indexOf(f) + 1 || null, joints: V.sel.slice(), aspects: [...V.regions], note: $("note").value, verdict: V.verdict, spots_only: V.block, view: cam.view };
  const txt = `${ST.title} @ ${s.name}, frame ${f} (${(f / D.fps).toFixed(2)} s): ${V.verdict}` + (V.sel.length ? " [" + V.sel.join(", ") + "]" : "") + (V.regions.size ? " {" + [...V.regions].join(", ") + "}" : "") + ($("note").value ? " - " + $("note").value : "");
  try { await api("POST", `/api/pitches/${S.pid}/entries`, { kind: V.verdict === "keep" ? "approve" : V.verdict === "drop" ? "reject" : "adjust", text: txt, element: ST.id, t: review.t, review }); const x = await api("GET", "/api/pitches/" + S.pid); S.T = x.thread; $("note").value = ""; $("span").checked = false; marksList(); sum(); draw(); say("marked"); }
  catch (e) { say("not saved: " + e.message); }
};
function marksList() {
  const m = $("marks"); m.textContent = ""; const L = myMarks(ST.id).sort((a, b) => a.review.frame - b.review.frame);
  if (!L.length) m.append(el("div", { className: "hint", textContent: "nothing marked on this move yet" }));
  for (const e of L) {
    const r = e.review, d = el("div", { className: "mk", onclick: () => { play(false); seek(r.frame); } });
    d.append(el("b", { textContent: `f${r.frame}${r.end != null ? "–" + r.end : ""} · ${r.verdict} ` }), el("span", { textContent: (r.joints.length ? "[" + r.joints.join(", ") + "] " : "") + (r.aspects.length ? "{" + r.aspects.join(", ") + "} " : "") + (r.note || "") }), el("span", { textContent: e.submission ? " (sent)" : "  ✕", style: "float:right;color:#ff8080", onclick: async (ev) => { ev.stopPropagation(); if (e.submission) return; try { await api("DELETE", `/api/pitches/${S.pid}/entries/${e.id}`); const x = await api("GET", "/api/pitches/" + S.pid); S.T = x.thread; marksList(); sum(); draw(); } catch (er) { say(er.message); } } }));
    m.append(d);
  }
}
loadConn(); start();
