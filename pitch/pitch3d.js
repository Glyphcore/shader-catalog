// Pitch workspace, 3D part: an orbit camera, independent rigs you can pose joint by joint, and a small light concept (a few fixtures).
// Loaded before pitch.js and used by it (S, el, $ and the helpers below come from pitch.js at call time). Nothing here talks to a server by itself.
"use strict";
const P3 = (() => {
  const V = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len: (a) => Math.hypot(a[0], a[1], a[2]),
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    unit: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
    lerp: (a, b, u) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u],
  };
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const HUMAN = {
    joints: ["hips", "neck", "head", "l_elbow", "l_wrist", "l_knee", "l_ankle", "l_toe", "r_elbow", "r_wrist", "r_knee", "r_ankle", "r_toe"],
    bones: [[0, 1], [1, 2], [1, 3], [3, 4], [0, 5], [5, 6], [6, 7], [1, 8], [8, 9], [0, 10], [10, 11], [11, 12]],
    rest: [[0, 1, 0], [0, 1.5, 0], [0, 1.7, 0], [.38, 1.25, 0], [.4, .98, .05], [.12, .52, .04], [.12, .1, 0], [.12, .03, .14], [-.38, 1.25, 0], [-.4, .98, .05], [-.12, .52, .04], [-.12, .1, 0], [-.12, .03, .14]],
  };
  const OWN_COLORS = ["#ffffff", "#ffd23f", "#4cc9f0", "#c77dff", "#5fcf8a", "#ff9a2e"];
  const KINDS = { beam: { spread: 4, label: "beam (tight)" }, spot: { spread: 16, label: "spot" }, wash: { spread: 55, label: "wash (wide)" } };

  const M = {
    cam: { yaw: 0.55, pitch: 0.42, dist: 34, pivot: [0, 1.5, 0], fov: 40 },
    mine: { rigs: {}, own: [], fixtures: [] },
    sel: null,                  // {kind:"joint", rig, j} | {kind:"fix", id, part} | {kind:"rig", rig}
    rigSel: null, fixSel: null,
    useMine: true, only: false, plane: "floor", shadows: true, bones: true, win: 1.0,
    drag: null, C: null, wired: false,
  };

  // ---- camera ------------------------------------------------------------------------------------------------------------------------
  function mkcam(w, h) {
    const c = M.cam, cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
    const eye = V.add(c.pivot, V.mul([Math.sin(c.yaw) * cp, sp, Math.cos(c.yaw) * cp], c.dist));
    const f = V.unit(V.sub(c.pivot, eye)); let r = V.cross(f, [0, 1, 0]); if (V.len(r) < 1e-5) r = [1, 0, 0]; r = V.unit(r);
    M.C = { eye, r, u: V.cross(r, f), f, focal: .5 * h / Math.tan(c.fov * Math.PI / 360), cx: w / 2, cy: h / 2, w, h };
  }
  const toView = (p) => { const C = M.C, d = V.sub(p, C.eye); return [V.dot(d, C.r), V.dot(d, C.u), V.dot(d, C.f)]; };
  const toScr = (v) => [M.C.cx + v[0] * M.C.focal / v[2], M.C.cy - v[1] * M.C.focal / v[2]];
  const proj = (p) => { const v = toView(p); return v[2] < .1 ? null : toScr(v); };
  function clipSeg(a, b) {                       // two screen points for a line in space, clipped at the near plane (or null)
    let va = toView(a), vb = toView(b); const n = .1;
    if (va[2] < n && vb[2] < n) return null;
    if (va[2] < n) va = V.add(va, V.mul(V.sub(vb, va), (n - va[2]) / (vb[2] - va[2])));
    if (vb[2] < n) vb = V.add(vb, V.mul(V.sub(va, vb), (n - vb[2]) / (va[2] - vb[2])));
    return [toScr(va), toScr(vb)];
  }
  function ray(px, py) { const C = M.C; return { o: C.eye, d: V.unit(V.add(V.add(V.mul(C.r, (px - C.cx) / C.focal), V.mul(C.u, (C.cy - py) / C.focal)), C.f)) }; }
  function hitPlane(rayv, point, normal) { const dn = V.dot(rayv.d, normal); if (Math.abs(dn) < 1e-6) return null; const s = V.dot(V.sub(point, rayv.o), normal) / dn; return s > 0 ? V.add(rayv.o, V.mul(rayv.d, s)) : null; }
  function rayPoint(px, py, plane) {             // where a drawing stroke point goes: on the floor, or on the plane facing the camera through the pivot
    const rv = ray(px, py);
    if ((plane || M.plane) === "floor") { const q = hitPlane(rv, [0, 0, 0], [0, 1, 0]); if (q && V.len(V.sub(q, M.C.eye)) < 600) return q; }
    return hitPlane(rv, M.cam.pivot, M.C.f);
  }
  const g3 = (p) => (p.length > 2 ? [p[0], p[1], p[2]] : [p[0], 0, -p[1]]);          // 2D top-view points lie on the floor (y up, audience at +z)
  function fitCam() {
    const P = S.pitch; if (!P) return; const [x0, y0, x1, y1] = P.view.bounds;
    const cx = (x0 + x1) / 2, cz = -(y0 + y1) / 2, ext = Math.max(x1 - x0, y1 - y0, 6);
    Object.assign(M.cam, { pivot: [cx, 1.2, cz], dist: ext * 1.35, yaw: 0.5, pitch: 0.45 });
    if (P.view.cam3) Object.assign(M.cam, P.view.cam3);
  }
  function preset(n) {
    const P = S.pitch; if (!P) return; fitCam();
    if (n === "front") Object.assign(M.cam, { yaw: 0, pitch: 0.08 }); else if (n === "side") Object.assign(M.cam, { yaw: Math.PI / 2, pitch: 0.08 }); else if (n === "top") Object.assign(M.cam, { yaw: 0, pitch: 1.5 });
    H.draw();
  }

  // ---- rigs --------------------------------------------------------------------------------------------------------------------------
  const claudeRigs = () => (S.pitch && S.pitch.rigs) || [];
  const allRigs = () => [...claudeRigs().map((r) => Object.assign(r, { own: false })), ...M.mine.own.map((r) => Object.assign(r, { own: true }))];
  const rigById = (id) => allRigs().find((r) => r.id === id);
  function lerpPose(a, b, u) { return a.map((p, i) => V.lerp(p, b[i], u)); }
  function keyPose(keys, t, hold, gap) {           // interpolated pose from [{t, p}], or null when the rig is not on stage
    if (!keys || !keys.length) return null;
    if (t <= keys[0].t) return hold || keys[0].t - t < 0.5 ? keys[0].p : null;
    const n = keys.length - 1; if (t >= keys[n].t) return hold || t - keys[n].t < 0.5 ? keys[n].p : null;
    let lo = 0, hi = n; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (keys[m].t <= t) lo = m; else hi = m; }
    if (!hold && keys[hi].t - keys[lo].t > (gap || 1)) return null;
    return lerpPose(keys[lo].p, keys[hi].p, (t - keys[lo].t) / (keys[hi].t - keys[lo].t || 1));
  }
  const bump = (u) => (u >= 1 ? 0 : .5 * (1 + Math.cos(Math.PI * u)));
  function basePose(rig, t) { return rig.own ? keyPose(rig.keys, t, true) || rig.rest || HUMAN.rest : keyPose(rig.keys, t, false, rig.gap); }
  function poseAt(rig, t, useMine) {
    const base = basePose(rig, t); if (!base) return null;
    const mk = !rig.own && (useMine === undefined ? M.useMine : useMine) && M.mine.rigs[rig.id]; if (!mk || !mk.keys.length) return base;
    let out = base.map((p) => p.slice());
    for (const k of mk.keys) {
      const w = bump(Math.abs(t - k.t) / (k.win || M.win)); if (w <= 0) continue;
      const b = basePose(rig, k.t); if (!b) continue;
      out = out.map((p, i) => V.add(p, V.mul(V.sub(k.p[i], b[i]), w)));
    }
    return out;
  }
  function parents(rig) { const par = new Array(rig.joints.length).fill(-1), seen = new Set([0]), q = [0]; while (q.length) { const a = q.shift(); for (const [x, y] of rig.bones) { const o = x === a ? y : y === a ? x : -1; if (o >= 0 && !seen.has(o)) { seen.add(o); par[o] = a; q.push(o); } } } return par; }
  function kids(par) { const k = par.map(() => []); par.forEach((p, i) => { if (p >= 0) k[p].push(i); }); return k; }
  function descendants(k, j) { const out = []; const st = [...k[j]]; while (st.length) { const a = st.pop(); out.push(a); st.push(...k[a]); } return out; }
  function rotFromTo(v, a, b) {                    // rotate vector v by the rotation that takes unit a onto unit b
    const ax = V.cross(a, b), s = V.len(ax), c = V.dot(a, b); if (s < 1e-9) return c > 0 ? v : v;
    const k = V.mul(ax, 1 / s); return V.add(V.add(V.mul(v, c), V.mul(V.cross(k, v), s)), V.mul(k, V.dot(k, v) * (1 - c)));
  }
  function moveJoint(rig, pose, j, T) {            // drag joint j to T keeping bone lengths: the new pose
    const par = parents(rig), ch = kids(par), P = pose.map((p) => p.slice()); T = [T[0], Math.max(0, T[1]), T[2]];
    if (par[j] < 0) { const d = V.sub(T, P[0]); return P.map((p) => V.add(p, d)); }
    const desc = descendants(ch, j), isChain = (function chain(a) { return ch[a].length === 0 || (ch[a].length === 1 && chain(ch[a][0])); })(j);
    if (!isChain) {                                // a branching joint (the neck): the whole branch swings about its parent
      const a = V.unit(V.sub(P[j], P[par[j]])), b = V.unit(V.sub(T, P[par[j]])), len = V.len(V.sub(P[j], P[par[j]]));
      for (const d of [j, ...desc]) P[d] = V.add(P[par[j]], rotFromTo(V.sub(P[d], P[par[j]]), a, b));
      P[j] = V.add(P[par[j]], V.mul(b, len)); return P;
    }
    const chainIdx = [j]; let a = par[j]; chainIdx.unshift(a);                     // anchor: up to two bones above, stopping at a branch or the root
    for (let n = 1; n < 2 && par[a] >= 0 && ch[a].length === 1; n++) { a = par[a]; chainIdx.unshift(a); }
    const Q = chainIdx.map((i) => P[i].slice()), L = Q.slice(1).map((q, i) => V.len(V.sub(q, Q[i]))), anchor = Q[0].slice(), n = Q.length - 1, old = P[j].slice();
    for (let it = 0; it < 12; it++) {
      Q[n] = T.slice(); for (let i = n - 1; i >= 0; i--) Q[i] = V.add(Q[i + 1], V.mul(V.unit(V.sub(Q[i], Q[i + 1])), L[i]));
      Q[0] = anchor.slice(); for (let i = 1; i <= n; i++) Q[i] = V.add(Q[i - 1], V.mul(V.unit(V.sub(Q[i], Q[i - 1])), L[i - 1]));
    }
    chainIdx.forEach((idx, i) => { P[idx] = Q[i]; });
    const delta = V.sub(P[j], old); for (const d of desc) P[d] = V.add(P[d], delta);
    return P;
  }

  // ---- fixtures ------------------------------------------------------------------------------------------------------------------------
  const claudeFix = () => (S.pitch && S.pitch.fixtures) || [];
  const allFix = () => [...claudeFix().map((f) => Object.assign(f, { own: false })), ...M.mine.fixtures.map((f) => Object.assign(f, { own: true }))];
  const hex = (c) => { const m = /^#?([0-9a-f]{6})$/i.exec(c || ""); const n = m ? parseInt(m[1], 16) : 0xffffff; return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
  const toHex = (c) => "#" + c.map((x) => clamp(Math.round(x), 0, 255).toString(16).padStart(2, "0")).join("");
  function resolveKey(k, t) {                      // one key to concrete numbers at time t (the aim may follow a joint of a rig)
    let aim = k.aim; if (k.at) { const rig = rigById(k.at.rig); const pose = rig && poseAt(rig, t); if (pose && pose[k.at.joint]) aim = pose[k.at.joint]; }
    return { pos: k.pos, aim: aim || [k.pos[0], 0, k.pos[2]], c: k.c || "#ffffff", lv: k.lv == null ? 1 : k.lv };
  }
  function fixAt(f, t) {
    const ks = f.keys; if (!ks || !ks.length) return null;
    if (f.fade !== false && ks.length > 1 && (t < ks[0].t - 0.001 || t > ks[ks.length - 1].t + 0.001) && f.gone) return null;
    if (t <= ks[0].t) return resolveKey(ks[0], t); if (t >= ks[ks.length - 1].t) return resolveKey(ks[ks.length - 1], t);
    let lo = 0, hi = ks.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ks[m].t <= t) lo = m; else hi = m; }
    const u = (t - ks[lo].t) / (ks[hi].t - ks[lo].t || 1), a = resolveKey(ks[lo], t), b = resolveKey(ks[hi], t);
    return { pos: V.lerp(a.pos, b.pos, u), aim: V.lerp(a.aim, b.aim, u), c: toHex(V.lerp(hex(a.c), hex(b.c), u)), lv: a.lv + (b.lv - a.lv) * u };
  }
  function setKey(list, t, patch) {                // write a key at (about) time t, keeping the list sorted; returns the key
    t = Math.round(t * 100) / 100; let k = list.find((x) => Math.abs(x.t - t) < 0.02);
    if (!k) { k = { t }; list.push(k); list.sort((a, b) => a.t - b.t); }
    Object.assign(k, patch); return k;
  }

  // ---- state kept for the owner ----------------------------------------------------------------------------------------------------------
  const mkey = () => "pitch.mine." + (S.cur || "none");
  function loadMine() { try { M.mine = JSON.parse(localStorage.getItem(mkey()) || "null") || { rigs: {}, own: [], fixtures: [] }; } catch (e) { M.mine = { rigs: {}, own: [], fixtures: [] }; } M.mine.rigs = M.mine.rigs || {}; M.mine.own = M.mine.own || []; M.mine.fixtures = M.mine.fixtures || []; }
  function saveMine() { try { localStorage.setItem(mkey(), JSON.stringify(M.mine)); } catch (e) { /* ignore */ } }
  const mineCount = () => { let n = M.mine.own.length + M.mine.fixtures.length; for (const k of Object.values(M.mine.rigs)) n += k.keys.length; return n; };
  function changed() { saveMine(); H.marks(); H.right(); H.draw(); }

  // ---- drawing -------------------------------------------------------------------------------------------------------------------------------
  let g = null;
  function line3(a, b, col, w, alpha) { const s = clipSeg(a, b); if (!s) return; g.globalAlpha = alpha == null ? 1 : alpha; g.strokeStyle = col; g.lineWidth = w; g.beginPath(); g.moveTo(...s[0]); g.lineTo(...s[1]); g.stroke(); g.globalAlpha = 1; }
  function poly3(pts, col, w, alpha, close, fill) {
    const out = []; for (let i = 0; i < pts.length; i++) { const p = proj(pts[i]); if (p) out.push(p); }
    if (out.length < 2) return; g.globalAlpha = alpha == null ? 1 : alpha; g.beginPath(); out.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); if (close) g.closePath();
    if (fill) { g.fillStyle = col; g.fill(); } else { g.strokeStyle = col; g.lineWidth = w; g.stroke(); } g.globalAlpha = 1;
  }
  function dot(p, r, col, alpha) { const s = proj(p); if (!s) return null; g.globalAlpha = alpha == null ? 1 : alpha; g.fillStyle = col; g.beginPath(); g.arc(s[0], s[1], r, 0, 7); g.fill(); g.globalAlpha = 1; return s; }
  function text3(p, txt, col, dx, dy) { if (!S.labels || !txt) return; const s = proj(p); if (!s) return; g.font = "11px system-ui"; g.fillStyle = "#000a"; const w = g.measureText(txt).width; g.fillRect(s[0] + (dx || 6) - 2, s[1] + (dy || -6) - 10, w + 4, 14); g.fillStyle = col || "#dfe5ef"; g.fillText(txt, s[0] + (dx || 6), s[1] + (dy || -6)); }
  function circle3(c, r, n, plane) { const a = plane ? plane[0] : [1, 0, 0], b = plane ? plane[1] : [0, 0, 1], out = []; for (let i = 0; i <= n; i++) { const th = i / n * 2 * Math.PI; out.push(V.add(c, V.add(V.mul(a, Math.cos(th) * r), V.mul(b, Math.sin(th) * r)))); } return out; }

  function drawFloor(w, h) {
    const P = S.pitch, [x0, y0, x1, y1] = P.view.bounds, z0 = -y1, z1 = -y0;
    let step = 1; const span = Math.max(x1 - x0, z1 - z0); while (span / step > 40) step *= 2; if (step >= 2 && step < 3) step = 2;
    if (S.grid) {
      for (let x = Math.ceil(x0 / step) * step; x <= x1 + 1e-6; x += step) line3([x, 0, z0], [x, 0, z1], Math.abs(x) < 1e-9 ? "#3b4658" : "#1a212d", 1);
      for (let z = Math.ceil(z0 / step) * step; z <= z1 + 1e-6; z += step) line3([x0, 0, z], [x1, 0, z], Math.abs(z) < 1e-9 ? "#3b4658" : "#1a212d", 1);
    }
    poly3([[x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1]], "#4a5568", 1.5, 1, true);
    text3([(x0 + x1) / 2, 0, z1 + step], "AUDIENCE (+z)", "#6f7a8d", -40, 4); text3([(x0 + x1) / 2, 0, z0 - step * 0.2], "back", "#6f7a8d", -10, 4);
    // a small compass: x right, y up, z to the audience
    const o = [x0, 0, z1], k = Math.max(1, step);
    line3(o, V.add(o, [k, 0, 0]), "#e06c6c", 2); line3(o, V.add(o, [0, k, 0]), "#6ce08a", 2); line3(o, V.add(o, [0, 0, k]), "#6c9ee0", 2);
    text3(V.add(o, [k, 0, 0]), "x", "#e06c6c", 3, 3); text3(V.add(o, [0, k, 0]), "y", "#6ce08a", 3, 3); text3(V.add(o, [0, 0, k]), "z", "#6c9ee0", 3, 3);
  }
  function ptAt(it, t) {                           // moving position of an item in world space, or null
    const lerpN = (a, b, u) => a.map((x, i) => x + (b[i] - x) * u);
    if (it.track && it.track.length) {
      const k = it.track, v = (q) => (q.z != null ? [q.x, q.y, q.z] : [q.x, 0, -q.y]); if (t <= k[0].t) return v(k[0]); if (t >= k[k.length - 1].t) return v(k[k.length - 1]);
      for (let i = 1; i < k.length; i++) if (t <= k[i].t) return lerpN(v(k[i - 1]), v(k[i]), (t - k[i - 1].t) / (k[i].t - k[i - 1].t || 1));
    }
    if (it.pts && it.t) {
      const pts = it.pts.map(g3), u = clamp((t - it.t[0]) / (it.t[1] - it.t[0] || 1), 0, 1); let tot = 0; const lens = [];
      for (let i = 1; i < pts.length; i++) { const l = V.len(V.sub(pts[i], pts[i - 1])); lens.push(l); tot += l; }
      let d = u * tot; for (let i = 0; i < lens.length; i++) { if (d <= lens[i] || i === lens.length - 1) return V.lerp(pts[i], pts[i + 1], lens[i] ? d / lens[i] : 0); d -= lens[i]; }
    }
    return it.x !== undefined ? (it.z != null ? [it.x, it.y, it.z] : [it.x, 0, -it.y]) : null;
  }
  function drawItem(it, L) {
    const col = it.color || L.color, active = H.inT(it, S.t), sel = S.sel === it.id, hov = S.hover === it.id, a = active ? 1 : (S.ghost ? 0.22 : 0); if (a === 0) return;
    const w = sel || hov ? 3.5 : 2, ty = it.type;
    if ((ty === "path" || ty === "line") && it.pts) {
      const pts = it.pts.map(g3); poly3(pts, col, w, a);
      const n = pts.length, e = proj(pts[n - 1]), s0 = proj(pts[Math.max(0, n - 2)]);
      if (e && s0 && (it.arrow || ty === "path")) { g.globalAlpha = a; g.fillStyle = col; const an = Math.atan2(e[1] - s0[1], e[0] - s0[0]); g.beginPath(); g.moveTo(e[0], e[1]); g.lineTo(e[0] - 9 * Math.cos(an - .4), e[1] - 9 * Math.sin(an - .4)); g.lineTo(e[0] - 9 * Math.cos(an + .4), e[1] - 9 * Math.sin(an + .4)); g.closePath(); g.fill(); g.globalAlpha = 1; }
      if (it.t && ty === "path") { const m = ptAt(it, S.t); if (m) { dot(m, 6, col); line3(m, [m[0], 0, m[2]], col, 1, .4); } }
      text3(pts[0], it.label, col);
    } else if (ty === "point") { const p = ptAt(it, S.t); if (p) { if (p[1] > 0.02) line3(p, [p[0], 0, p[2]], col, 1, .4); dot(p, (it.r || 5) + (sel ? 2 : 0), col, a); if (it.track) poly3(it.track.map((k) => (k.z != null ? [k.x, k.y, k.z] : [k.x, 0, -k.y])), col, 1.5, .25); text3(p, it.label, col, 8, -8); } }
    else if (ty === "beam") { const f = g3(it.from), to = it.toTrack ? ptAt({ track: it.toTrack }, S.t) : g3(it.to); const d = V.sub(to, f); drawCone(f, to, it.spread || 8, col, a * 0.6, V.len(d)); text3(f, it.label, col); }
    else if (ty === "circle") { poly3(circle3([it.x, it.z != null ? it.y : 0, it.z != null ? it.z : -it.y], it.r, 48), col, w, a); text3([it.x, 0, -it.y], it.label, col); }
    else if (ty === "region" && it.pts) { const pts = it.pts.map(g3); poly3(pts, col, 1, a * 0.14, true, true); poly3(pts, col, w, a, true); text3(pts[0], it.label, col, 4, -4); }
    else if (ty === "label") text3(g3([it.x, it.y, ...(it.z != null ? [it.z] : [])]), it.text || it.label, col, 0, 0);
  }
  function drawCone(o, tg, spreadDeg, col, alpha, maxLen) {                // the light cone: apex, 12 edges and the ring where it ends (or lands on the floor)
    let d = V.unit(V.sub(tg, o)); if (!isFinite(d[0])) return;
    let s = d[1] < -1e-3 ? -o[1] / d[1] : (maxLen || 60); s = Math.min(s, maxLen || 60, 400); const end = V.add(o, V.mul(d, s)), r = s * Math.tan(spreadDeg * Math.PI / 360);
    let a = V.cross(d, [0, 1, 0]); if (V.len(a) < 1e-3) a = [1, 0, 0]; a = V.unit(a); const b = V.unit(V.cross(a, d)), ring = circle3(end, r, 28, [a, b]);
    poly3(ring, col, 1, alpha * 0.2, true, true);
    for (let i = 0; i < 28; i += 3) line3(o, ring[i], col, 1, alpha * 0.5);
    poly3(ring, col, 1.5, alpha); line3(o, end, col, 1.5, alpha);
  }
  function drawRig(rig, pose) {
    const col = rig.color || "#ffffff", sel = M.rigSel === rig.id;
    if (M.shadows) { for (const [x, y] of rig.bones) line3([pose[x][0], 0, pose[x][2]], [pose[y][0], 0, pose[y][2]], "#000", 3, .35); }
    for (const [x, y] of rig.bones) line3(pose[x], pose[y], col, sel ? 4 : 3);
    pose.forEach((p, j) => { const isSel = M.sel && M.sel.kind === "joint" && M.sel.rig === rig.id && M.sel.j === j; const s = dot(p, j === 2 ? 7 : isSel ? 6 : 3.5, isSel ? "#fff" : col); if (s && isSel) { g.strokeStyle = "#fff"; g.lineWidth = 2; g.beginPath(); g.arc(s[0], s[1], 10, 0, 7); g.stroke(); } });
    line3(pose[0], [pose[0][0], 0, pose[0][2]], col, 1, .35);
    text3(V.add(pose[2] || pose[0], [0, .25, 0]), (rig.own ? "(mine) " : "") + (rig.label || rig.id), col, -10, 0);
  }
  function drawFixture(f) {
    const st = fixAt(f, S.t); if (!st) return; const sel = M.fixSel === f.id, kind = KINDS[f.kind] ? f.kind : "spot", spread = f.spread || KINDS[kind].spread, col = st.c;
    const al = clamp(st.lv, 0, 1); if (al > 0) drawCone(st.pos, st.aim, spread, col, (sel ? 1 : .8) * (kind === "wash" ? .7 : 1) * (0.25 + 0.75 * al), f.len || 60);
    const s = dot(st.pos, sel ? 7 : 5, col); if (s) { g.strokeStyle = f.own ? "#fff" : "#000"; g.lineWidth = f.own ? 2 : 1; g.beginPath(); g.rect(s[0] - 6, s[1] - 6, 12, 12); g.stroke(); }
    if (f.own || sel) { const a = dot(st.aim, 4, "#fff", .8); if (a) { g.strokeStyle = col; g.lineWidth = 1.5; g.beginPath(); g.arc(a[0], a[1], 8, 0, 7); g.moveTo(a[0] - 11, a[1]); g.lineTo(a[0] + 11, a[1]); g.moveTo(a[0], a[1] - 11); g.lineTo(a[0], a[1] + 11); g.stroke(); } }
    text3(st.pos, (f.own ? "(mine) " : "") + (f.label || f.id), col, 8, -8);
  }
  function drawStrokes(strokes, alpha, emph) {
    for (const s of strokes) {
      const pts = s.pts.map(g3); if (!pts.length) continue; g.globalAlpha = alpha; const col = s.color, w = (s.w || 2) + (emph ? 1 : 0);
      if (s.tool === "text") { const p = proj(pts[0]); if (p) { g.font = "bold 14px system-ui"; g.fillStyle = col; g.fillText(s.text || "", p[0], p[1]); } g.globalAlpha = 1; continue; }
      poly3(pts, col, w, alpha, !!s.closed);
      if (s.tool === "arrow" && pts.length > 1) { const e = proj(pts[pts.length - 1]), b = proj(pts[0]); if (e && b) { const an = Math.atan2(e[1] - b[1], e[0] - b[0]); g.fillStyle = col; g.beginPath(); g.moveTo(e[0], e[1]); g.lineTo(e[0] - 11 * Math.cos(an - .4), e[1] - 11 * Math.sin(an - .4)); g.lineTo(e[0] - 11 * Math.cos(an + .4), e[1] - 11 * Math.sin(an + .4)); g.closePath(); g.fill(); } }
    }
    g.globalAlpha = 1;
  }
  function draw(ctx, r) {
    g = ctx; mkcam(r.width, r.height); const P = S.pitch; if (!P) return;
    drawFloor(r.width, r.height);
    if (!M.only) for (const L of P.layers) { if (S.hidden.has(L.id)) continue; for (const it of L.items) drawItem(it, L); }
    for (const rig of allRigs()) { if (S.hiddenRig && S.hiddenRig.has(rig.id)) continue; if (M.only && !rig.own) continue; const p = poseAt(rig, S.t); if (p) drawRig(rig, p); }
    for (const f of allFix()) { if (S.hiddenFix && S.hiddenFix.has(f.id)) continue; if (M.only && !f.own) continue; drawFixture(f); }
    drawStrokes(S.strokes, 1); if (S.draw) drawStrokes([S.draw], 1);
    if (S.showEntry) { const e = S.thread.entries.find((x) => x.id === S.showEntry); if (e && e.sketch) drawStrokes(e.sketch.strokes, 1, true); }
    else for (const e of S.thread.entries) if (e.sketch && e.submission === null) drawStrokes(e.sketch.strokes, 0.9);
    g.fillStyle = "#8b93a3"; g.font = "11px system-ui"; g.fillText(`3D view, ${P.view.units || "m"}   t = ${S.t.toFixed(2)} s   (drag: orbit, right drag or shift: pan, wheel: zoom)`, 10, r.height - 8);
  }

  // ---- picking ---------------------------------------------------------------------------------------------------------------------------------
  function near(px, py, pt, rad) { const s = proj(pt); return s && Math.hypot(s[0] - px, s[1] - py) < rad ? Math.hypot(s[0] - px, s[1] - py) : null; }
  function pickHandle(px, py, tool) {                // a joint (pose tool) or a fixture handle (light tool) under the pointer
    let best = null, bd = 14;
    if (tool === "pose") for (const rig of allRigs()) { if (S.hiddenRig && S.hiddenRig.has(rig.id)) continue; if (M.only && !rig.own) continue; const pose = poseAt(rig, S.t); if (!pose) continue; pose.forEach((p, j) => { const d = near(px, py, p, bd); if (d != null && d < bd) { bd = d; best = { kind: "joint", rig: rig.id, j }; } }); }
    if (tool === "light") for (const f of allFix()) { if (S.hiddenFix && S.hiddenFix.has(f.id)) continue; const st = fixAt(f, S.t); if (!st) continue; for (const part of ["pos", "aim"]) { const d = near(px, py, part === "pos" ? st.pos : st.aim, bd + (f.own ? 0 : -4)); if (d != null && d < bd) { bd = d; best = { kind: "fix", id: f.id, part }; } } }
    return best;
  }
  function pickItem(px, py) {
    const P = S.pitch; if (!P || M.only) return null; let best = null, bd = 9;
    const dseg = (a, b) => { const sa = proj(a), sb = proj(b); if (!sa || !sb) return 1e9; const dx = sb[0] - sa[0], dy = sb[1] - sa[1], l2 = dx * dx + dy * dy || 1, u = clamp(((px - sa[0]) * dx + (py - sa[1]) * dy) / l2, 0, 1); return Math.hypot(px - sa[0] - u * dx, py - sa[1] - u * dy); };
    for (const L of P.layers) { if (S.hidden.has(L.id)) continue; for (const it of L.items) {
      if (!H.inT(it, S.t) && !S.ghost) continue; let d = 1e9;
      if (it.pts && it.type !== "beam") { const pts = it.pts.map(g3); for (let i = 1; i < pts.length; i++) d = Math.min(d, dseg(pts[i - 1], pts[i])); }
      else if (it.type === "beam") d = dseg(g3(it.from), it.toTrack ? ptAt({ track: it.toTrack }, S.t) : g3(it.to));
      else if (it.type === "circle") { const c = circle3([it.x, 0, -it.y], it.r, 36); for (let i = 1; i < c.length; i++) d = Math.min(d, dseg(c[i - 1], c[i])); }
      else { const p = ptAt(it, S.t); if (p) { const s = proj(p); if (s) d = Math.hypot(px - s[0], py - s[1]) - 3; } }
      if (d < bd) { bd = d; best = it; } } }
    return best;
  }

  // ---- pointer ---------------------------------------------------------------------------------------------------------------------------------
  function dragPoint(px, py, start, shift) {         // where a handle goes: on the plane facing the camera through where it was, or at the same height on the floor with Shift
    const rv = ray(px, py); return hitPlane(rv, start, shift ? [0, 1, 0] : M.C.f);
  }
  function down(e, px, py) {                          // true when 3D took the pointer
    const tool = S.tool; M.C || mkcam(cv.clientWidth, cv.clientHeight);
    const pan = e.button === 2 || e.button === 1 || e.shiftKey && tool === "view";
    if (e.button === 0 && (tool === "pose" || tool === "light")) {
      const h = pickHandle(px, py, tool);
      if (h) {
        if (h.kind === "joint") {
          const rig = rigById(h.rig), pose = poseAt(rig, S.t); M.sel = h; M.rigSel = h.rig;
          M.drag = { kind: "joint", h, rig, start: pose.map((p) => p.slice()), grab: pose[h.j].slice() };
        } else {
          let f = allFix().find((x) => x.id === h.id); if (!f.own) { f = copyFixture(f); h.id = f.id; }
          M.sel = h; M.fixSel = f.id; const st = fixAt(f, S.t); M.drag = { kind: "fix", h, f, grab: (h.part === "pos" ? st.pos : st.aim).slice(), st };
        }
        H.right(); H.draw(); return true;
      }
    }
    if (tool === "view" || tool === "pose" || tool === "light" || pan || e.altKey) { M.drag = { kind: pan ? "pan" : "orbit", x: px, y: py, moved: false, was: { ...M.cam, pivot: M.cam.pivot.slice() } }; return true; }
    return false;
  }
  function move(e, px, py) {
    const d = M.drag; if (!d) return false;
    if (d.kind === "orbit" || d.kind === "pan") {
      const dx = px - d.x, dy = py - d.y; if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
      if (d.kind === "orbit") { M.cam.yaw = d.was.yaw - dx * 0.006; M.cam.pitch = clamp(d.was.pitch + dy * 0.005, -0.2, 1.54); }
      else { const sc = M.cam.dist / M.C.focal; M.cam.pivot = V.add(d.was.pivot, V.add(V.mul(M.C.r, -dx * sc), V.mul(M.C.u, dy * sc))); }
      H.draw(); return true;
    }
    if (d.kind === "joint") {
      const T = dragPoint(px, py, d.grab, e.shiftKey); if (!T) return true;
      const np = moveJoint(d.rig, d.start, d.h.j, T); d.pose = np; d.live = true;
      setRigKey(d.rig, np, true); H.draw(); return true;
    }
    if (d.kind === "fix") {
      const T = dragPoint(px, py, d.grab, e.shiftKey); if (!T) return true; const f = d.f, t = S.t, st = d.st;
      const key = setKey(f.keys, t, {});
      if (!key.pos) Object.assign(key, { pos: st.pos.map(r3), aim: st.aim.map(r3), c: st.c, lv: st.lv });
      if (!key.aim) key.aim = st.aim.map(r3);
      const P = [T[0], d.h.part === "pos" ? Math.max(0.2, T[1]) : Math.max(0, T[1]), T[2]].map(r3);
      if (d.h.part === "pos") key.pos = P; else { key.aim = P; delete key.at; }
      H.draw(); return true;
    }
    return false;
  }
  function up(e, px, py) {
    const d = M.drag; M.drag = null; if (!d) return false;
    if (d.kind === "orbit" && !d.moved) { const it = pickItem(px, py); S.sel = it ? it.id : null; H.right(); H.draw(); return true; }
    if (d.kind === "joint" || d.kind === "fix") changed();
    return true;
  }
  function wheel(e, px, py) { e.preventDefault(); const f = Math.exp(e.deltaY * 0.0015); M.cam.dist = clamp(M.cam.dist * f, 1.5, 400); H.draw(); }

  function setRigKey(rig, pose, live) {
    const P = pose.map((p) => p.map(r3));
    if (rig.own) { setKey(rig.keys, S.t, { p: P }); }
    else { const mk = (M.mine.rigs[rig.id] = M.mine.rigs[rig.id] || { keys: [] }); setKey(mk.keys, S.t, { p: P, win: M.win }); }
    if (!live) changed();
  }
  function copyFixture(f) {
    const id = "m." + (f.id || "fx") + "." + (M.mine.fixtures.length + 1), st = fixAt(f, S.t);
    const n = { id, label: (f.label || f.id) + " (mine)", kind: f.kind || "spot", spread: f.spread, len: f.len, from: f.id, keys: [{ t: Math.round(S.t * 100) / 100, pos: st.pos.map(r3), aim: st.aim.map(r3), c: st.c, lv: st.lv }] };
    M.mine.fixtures.push(n); saveMine(); return n;
  }
  function addFixture(kind) {
    const n = M.mine.fixtures.length, P = S.pitch, [x0, y0, x1, y1] = P.view.bounds, cx = (x0 + x1) / 2, cz = -(y0 + y1) / 2, spread = Math.max(6, (x1 - x0) * .12);
    const id = "m.light" + (n + 1), pos = [cx + (n % 2 ? 1 : -1) * spread, 7, cz - spread * .5];
    M.mine.fixtures.push({ id, label: "light " + (n + 1), kind, keys: [{ t: Math.round(S.t * 100) / 100, pos: pos.map(r3), aim: [cx, 0, cz], c: ["#ff5a5a", "#4cc9f0", "#ffd23f", "#c77dff"][n % 4], lv: 1 }] });
    M.fixSel = id; M.sel = { kind: "fix", id, part: "pos" }; changed();
  }
  function addRig() {
    const n = M.mine.own.length, P = S.pitch, [x0, y0, x1, y1] = P.view.bounds, cx = (x0 + x1) / 2, cz = -(y0 + y1) / 2;
    const off = [cx + (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 1.4, 0, cz], rest = HUMAN.rest.map((p) => V.add(p, off).map(r3));
    const id = "m.rig" + (n + 1); M.mine.own.push({ id, label: "my rig " + (n + 1), color: OWN_COLORS[n % OWN_COLORS.length], joints: HUMAN.joints, bones: HUMAN.bones, rest, keys: [{ t: 0, p: rest }] });
    M.rigSel = id; changed();
  }

  // ---- the panel ---------------------------------------------------------------------------------------------------------------------------------
  const chk = (label, get, set) => { const c = el("input", { type: "checkbox", checked: get(), onchange: () => { set(c.checked); H.draw(); H.right(); } }); return el("label", { style: "display:flex;gap:6px;padding:2px 10px" }, c, label); };
  const sec = (title) => el("h3", { textContent: title });
  const num = (v, on, w) => el("input", { type: "number", step: 0.05, value: r3(v), style: `width:${w || 62}px;background:#0b0f15;color:#dfe5ef;border:1px solid #262e3b;border-radius:4px;padding:3px`, onchange: (e) => on(parseFloat(e.target.value) || 0) });
  function panel(rp, P) {
    rp.append(sec("3D view"));
    rp.append(el("div", { className: "row" }, ...["front", "side", "top", "reset"].map((n) => el("button", { textContent: n, onclick: () => preset(n === "reset" ? "" : n) }))));
    rp.append(chk("my edits count in playback", () => M.useMine, (v) => { M.useMine = v; }), chk("only my concept (hide Claude's layers, rigs, lights)", () => M.only, (v) => { M.only = v; }), chk("floor shadows", () => M.shadows, (v) => { M.shadows = v; }));
    const pl = el("select", { onchange: () => { M.plane = pl.value; } }); for (const [v, t] of [["floor", "drawing lands on the floor"], ["screen", "drawing lands on the screen plane (in the air)"]]) pl.append(el("option", { value: v, textContent: t, selected: M.plane === v })); rp.append(el("div", { className: "row" }, pl));
    // rigs
    rp.append(sec("Rigs (pose tool: P)"));
    rp.append(el("div", { className: "dim", style: "padding:0 10px", textContent: "Pick the pose tool, drag a joint (shift: along the floor). It writes a key of yours at the current time; the rig blends into it over the window, so Claude's motion stays around it. Orbit to change depth, or type the numbers." }));
    S.hiddenRig = S.hiddenRig || new Set();
    for (const rig of allRigs()) {
      const eye = el("input", { type: "checkbox", checked: !S.hiddenRig.has(rig.id), onchange: () => { eye.checked ? S.hiddenRig.delete(rig.id) : S.hiddenRig.add(rig.id); H.draw(); } });
      const nk = rig.own ? rig.keys.length : (M.mine.rigs[rig.id] ? M.mine.rigs[rig.id].keys.length : 0);
      const row = el("div", { className: "el" + (M.rigSel === rig.id ? " sel" : "") }, eye, el("span", { className: "sw2", style: "background:" + (rig.color || "#fff") }), el("span", { textContent: (rig.own ? "(mine) " : "") + (rig.label || rig.id) }), el("span", { className: "dim", textContent: nk ? ` ${nk} key${nk > 1 ? "s" : ""} of mine` : "" }));
      row.onclick = (e) => { if (e.target === eye) return; M.rigSel = rig.id; const pose = poseAt(rig, S.t); if (pose) M.cam.pivot = pose[0].slice(); H.right(); H.draw(); }; rp.append(row);
    }
    rp.append(el("div", { className: "row" }, el("button", { textContent: "+ my rig (a rig of my own)", onclick: addRig }), M.mine.own.length ? el("button", { textContent: "remove selected mine", disabled: !M.mine.own.some((r) => r.id === M.rigSel), onclick: () => { M.mine.own = M.mine.own.filter((r) => r.id !== M.rigSel); M.rigSel = null; M.sel = null; changed(); } }) : ""));
    const rig = M.rigSel && rigById(M.rigSel);
    if (rig) {
      const pose = poseAt(rig, S.t), j = M.sel && M.sel.kind === "joint" && M.sel.rig === rig.id ? M.sel.j : null;
      rp.append(el("div", { className: "row" }, el("b", { textContent: rig.label || rig.id }), el("span", { className: "dim", textContent: pose ? "" : "not on stage at this time" })));
      if (pose) {
        const sj = el("select", { onchange: () => { M.sel = { kind: "joint", rig: rig.id, j: +sj.value }; H.right(); H.draw(); } }); sj.append(el("option", { value: "", textContent: "joint..." })); rig.joints.forEach((n, i) => sj.append(el("option", { value: i, textContent: n, selected: i === j })));
        rp.append(el("div", { className: "row" }, sj));
        if (j != null) rp.append(el("div", { className: "row" }, ...["x", "y", "z"].map((ax, k) => el("label", {}, ax + " ", num(pose[j][k], (v) => { const T = pose[j].slice(); T[k] = v; setRigKey(rig, moveJoint(rig, pose, j, T)); }))), el("span", { className: "dim", textContent: "m" })));
      }
      const keys = rig.own ? rig.keys : (M.mine.rigs[rig.id] ? M.mine.rigs[rig.id].keys : []);
      if (keys.length) {
        rp.append(el("div", { className: "dim", style: "padding:2px 10px", textContent: rig.own ? "my keys (the rig moves between them)" : "my keys (each blends in and out over its window)" }));
        for (const k of keys) rp.append(el("div", { className: "row" }, el("button", { textContent: `${k.t.toFixed(2)} s`, onclick: () => H.setT(k.t) }),
          rig.own ? "" : el("label", {}, "window ", num(k.win || M.win, (v) => { k.win = clamp(v, 0.1, 20); changed(); }, 48), " s"),
          el("button", { textContent: "x", title: "delete this key", onclick: () => { const arr = keys; arr.splice(arr.indexOf(k), 1); if (!rig.own && !arr.length) delete M.mine.rigs[rig.id]; changed(); } })));
        if (!rig.own) rp.append(el("div", { className: "row" }, el("button", { textContent: "clear all my edits of this rig", onclick: () => { delete M.mine.rigs[rig.id]; changed(); } })));
      }
    }
    // lights
    rp.append(sec("Light concept (light tool: G)"));
    rp.append(el("div", { className: "dim", style: "padding:0 10px", textContent: "Add a couple of fixtures, drag the square (where it hangs) and the cross (what it points at); at another time, drag again to add a key. Aim it at a rig's joint to follow it." }));
    const kind = el("select", {}); for (const k of Object.keys(KINDS)) kind.append(el("option", { value: k, textContent: KINDS[k].label, selected: k === "spot" }));
    rp.append(el("div", { className: "row" }, kind, el("button", { textContent: "+ fixture", onclick: () => addFixture(kind.value) })));
    S.hiddenFix = S.hiddenFix || new Set();
    for (const f of allFix()) {
      const eye = el("input", { type: "checkbox", checked: !S.hiddenFix.has(f.id), onchange: () => { eye.checked ? S.hiddenFix.delete(f.id) : S.hiddenFix.add(f.id); H.draw(); } });
      const st = fixAt(f, S.t);
      const row = el("div", { className: "el" + (M.fixSel === f.id ? " sel" : "") }, eye, el("span", { className: "sw2", style: "background:" + (st ? st.c : "#888") }), el("span", { textContent: (f.own ? "(mine) " : "") + (f.label || f.id) }), el("span", { className: "dim", textContent: ` ${f.kind || ""} ${f.keys.length} key${f.keys.length > 1 ? "s" : ""}` }));
      row.onclick = (e) => { if (e.target === eye) return; M.fixSel = f.id; M.sel = { kind: "fix", id: f.id, part: "pos" }; H.right(); H.draw(); }; rp.append(row);
    }
    const f = M.fixSel && allFix().find((x) => x.id === M.fixSel);
    if (f) {
      const st = fixAt(f, S.t);
      if (!f.own) rp.append(el("div", { className: "row" }, el("span", { className: "dim", textContent: "Claude's fixture: read only." }), el("button", { textContent: "copy to mine to adjust", onclick: () => { const n = copyFixture(f); M.fixSel = n.id; changed(); } })));
      else if (st) {
        const key = () => setKey(f.keys, S.t, { pos: st.pos.map(r3), aim: (f.keys.find((k) => Math.abs(k.t - S.t) < 0.02) || {}).aim || st.aim.map(r3), c: st.c, lv: st.lv });
        const col = el("input", { type: "color", value: st.c, onchange: () => { key().c = col.value; changed(); } });
        const sp = el("input", { type: "range", min: 2, max: 90, value: f.spread || KINDS[f.kind].spread, oninput: () => { f.spread = +sp.value; H.draw(); }, onchange: changed });
        const lv = el("input", { type: "range", min: 0, max: 100, value: Math.round(st.lv * 100), oninput: () => { key().lv = +lv.value / 100; H.draw(); }, onchange: changed });
        rp.append(el("div", { className: "row" }, el("label", {}, "colour ", col), el("label", {}, "spread ", sp), el("label", {}, "level ", lv)));
        const at = el("select", { onchange: () => { const k = key(); if (!at.value) delete k.at; else { const [r, jn] = at.value.split("|"); k.at = { rig: r, joint: +jn }; } changed(); } });
        at.append(el("option", { value: "", textContent: "aim: a point (drag the cross)" }));
        const cur = (f.keys.find((k) => Math.abs(k.t - S.t) < 0.02) || {}).at;
        for (const rg of allRigs()) rg.joints.forEach((jn, i) => { if (["hips", "head", "l_wrist", "r_wrist", "l_toe", "r_toe"].includes(jn)) at.append(el("option", { value: rg.id + "|" + i, textContent: `follow ${rg.label || rg.id}: ${jn}`, selected: !!cur && cur.rig === rg.id && cur.joint === i })); });
        rp.append(el("div", { className: "row" }, at));
        rp.append(el("div", { className: "row" }, ...["x", "y", "z"].map((ax, k) => el("label", {}, "at " + ax + " ", num(st.pos[k], (v) => { const kk = key(); kk.pos = kk.pos.slice(); kk.pos[k] = r3(v); changed(); }, 54))), el("span", { className: "dim", textContent: "m" })));
        for (const k of f.keys) rp.append(el("div", { className: "row" }, el("button", { textContent: `${k.t.toFixed(2)} s`, onclick: () => H.setT(k.t) }), el("span", { className: "dim", textContent: k.at ? "follows " + k.at.rig + " joint " + k.at.joint : "" }), f.keys.length > 1 ? el("button", { textContent: "x", onclick: () => { f.keys.splice(f.keys.indexOf(k), 1); changed(); } }) : ""));
        rp.append(el("div", { className: "row" }, el("button", { textContent: "remove this fixture", onclick: () => { M.mine.fixtures = M.mine.fixtures.filter((x) => x.id !== f.id); M.fixSel = null; M.sel = null; changed(); } })));
      }
    }
    rp.append(sec("Put it in the pitch"));
    rp.append(el("div", { className: "row" }, el("span", { textContent: `${M.mine.own.length} rig${M.mine.own.length === 1 ? "" : "s"}, ${Object.values(M.mine.rigs).reduce((a, k) => a + k.keys.length, 0)} pose keys, ${M.mine.fixtures.length} fixture${M.mine.fixtures.length === 1 ? "" : "s"} of mine`, className: "dim" })));
    rp.append(el("div", { className: "row" }, el("button", { className: "primary", textContent: "add them to my entry", disabled: !mineCount(), onclick: () => { S.attachMine = true; S.tab = "entry"; H.right(); } }), el("button", { textContent: "discard all of mine", disabled: !mineCount(), onclick: () => { if (confirm("Discard every pose key, rig and fixture of yours on this pitch?")) { M.mine = { rigs: {}, own: [], fixtures: [] }; M.sel = null; changed(); } } })));
  }

  // ---- what goes into an entry, and what an entry brings back -----------------------------------------------------------------------------------
  const camOut = () => ({ yaw: r3(M.cam.yaw), pitch: r3(M.cam.pitch), dist: r3(M.cam.dist), pivot: M.cam.pivot.map(r3) });
  function entryExtras() { return mineCount() ? { pose: { rigs: JSON.parse(JSON.stringify(M.mine.rigs)), own: JSON.parse(JSON.stringify(M.mine.own)) }, concept: { fixtures: JSON.parse(JSON.stringify(M.mine.fixtures)) }, cam: camOut() } : { cam: camOut() }; }
  function loadFromEntry(e) {
    if (e.pose || e.concept) { M.mine = { rigs: (e.pose && e.pose.rigs) || {}, own: (e.pose && e.pose.own) || [], fixtures: (e.concept && e.concept.fixtures) || [] }; saveMine(); }
    if (e.cam) Object.assign(M.cam, e.cam); H.marks(); H.right(); H.draw();
  }
  function keyMarks() {                           // diamonds on the time bar: the selected rig's and fixture's keys of mine
    const out = []; const rig = M.rigSel && rigById(M.rigSel); if (rig) for (const k of (rig.own ? rig.keys : (M.mine.rigs[rig.id] || { keys: [] }).keys)) out.push({ t: k.t, label: "◆ " + (rig.label || rig.id) });
    const f = M.fixSel && allFix().find((x) => x.id === M.fixSel); if (f && f.own) for (const k of f.keys) out.push({ t: k.t, label: "◇ " + (f.label || f.id) });
    return out;
  }
  function reset() { M.sel = null; M.rigSel = null; M.fixSel = null; S.hiddenRig = new Set(); S.hiddenFix = new Set(); loadMine(); fitCam(); }
  function init(helpers) { H = helpers; }
  let H = null;
  return { init, M, draw, down, move, up, wheel, panel, fitCam, preset, entryExtras, loadFromEntry, keyMarks, reset, rayPoint, mkcam, proj, g3, V, mineCount, saveMine, loadMine, poseAt, fixAt, allRigs, allFix };
})();
