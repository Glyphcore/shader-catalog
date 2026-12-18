// glyphlab_pop.js: the binding popover (how a corner radius or an edge is stored) and a small prompt form.
import * as G from "./glyphlab_core.js";

const h = (tag, attrs, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") e.className = v; else if (k === "text") e.textContent = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, ""); else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
};

export function createPop(app) {
  const el = document.getElementById("pop");
  let cur = null;

  function place(x, y) {
    el.hidden = false;
    const r = el.getBoundingClientRect();
    const nx = Math.max(8, Math.min(innerWidth - r.width - 8, x + 14)), ny = Math.max(8, Math.min(innerHeight - r.height - 8, y - 20));
    el.style.left = nx + "px"; el.style.top = ny + "px";
  }
  function close(commit) {
    if (!cur) return;
    const c = cur; cur = null;
    el.hidden = true; el.replaceChildren();
    if (commit) c.finish(); else c.cancel();
  }
  document.addEventListener("pointerdown", (e) => { if (cur && !el.contains(e.target)) close(true); }, true);

  /** cfg: {x, y, title, sub, modes:[...], mode, text (the stored expression now), value():number, apply(text, opts), cands:[{label, expr, value}],
   *  suggestions:[{expr}], dragged (number|undefined), allCorners (bool), setParam (bool: offer to move the param), newParamValue,
   *  createParam(name, value), commit(), cancel(), clampNote():string|'' } */
  function openBind(cfg) {
    close(true);
    const env = () => app.env();
    const params = Object.keys(app.S.face.params);
    const st = { mode: cfg.mode, number: G.fmt(cfg.value()), param: params.includes(cfg.text) ? cfg.text : params[0], expr: cfg.text || "0", relCand: 0, relOff: "0",
      newName: "", newVal: G.fmt(cfg.newParamValue ?? cfg.value()), all: false, moveParam: false };
    if (/^-?\d*\.?\d+$/.test(String(cfg.text))) st.number = String(cfg.text);
    if (cfg.cands && cfg.cands.length) {
      const i = cfg.snapCand ? cfg.cands.findIndex((c) => c.label === cfg.snapCand.label) : -1;
      st.relCand = Math.max(0, i);
      const base = cfg.cands[st.relCand];
      st.relOff = cfg.dragged !== undefined && base.value !== null ? G.fmt(cfg.dragged - base.value) : "0";
    }
    const origParam = {};
    for (const p of params) origParam[p] = app.S.face.params[p].v;

    const msg = h("span", { class: "msg" });
    const res = h("span", { class: "res" });
    const ok = h("button", { class: "pri", text: "Apply", title: "Enter" });
    const body = h("div");
    let lastErr = "";

    function textFor(mode) {
      switch (mode) {
        case "zero": return "0";
        case "number": { const c = G.check(st.number, {}); return c.ok ? G.fmt(c.value) : (lastErr = "not a number", null); }
        case "param": return st.param;
        case "relative": {
          const c = cfg.cands[st.relCand], off = G.check(st.relOff, env());
          if (!c) return (lastErr = "no edge to relate to", null);
          if (!off.ok) return (lastErr = "offset: " + off.error, null);
          const t = off.text, num = /^-?\d*\.?\d+$/.test(t);
          if (num) return G.offsetExpr(c.expr, +t);
          return t.startsWith("-") ? `${wrapE(c.expr)} - ${t.slice(1)}` : `${wrapE(c.expr)} + ${t}`;
        }
        case "newparam": return st.newName && !G.check(st.newVal, {}).ok ? (lastErr = "value is not a number", null) : G.fmt(+G.check(st.newVal, {}).value);
        default: { const c = G.check(st.expr, env()); if (!c.ok) { lastErr = c.error; return null; } return c.text; }
      }
    }
    const wrapE = (e) => (/^[A-Za-z_][A-Za-z0-9_]*$|^\d*\.?\d+$/.test(e.trim()) ? e.trim() : "(" + e.trim() + ")");

    function validNew() {
      const n = st.newName.trim();
      if (!n) return "name the param";
      if (!G.isIdent(n)) return "a name is letters, digits and _";
      if (G.isReserved(n)) return n + " is a function name";
      if (n in app.S.face.params) return n + " exists already";
      if (!G.check(st.newVal, {}).ok) return "value is not a number";
      return "";
    }

    function refresh(live = true) {
      lastErr = "";
      let t = textFor(st.mode), err = "";
      if (st.mode === "newparam") { err = validNew(); if (err) t = null; }
      else if (t === null) err = lastErr;
      if (st.mode === "param" && cfg.setParam && st.moveParam) {
        app.S.face.params[st.param].v = +cfg.dragged;
      }
      for (const p of params) if (!(st.mode === "param" && st.moveParam && p === st.param)) app.S.face.params[p].v = origParam[p];
      if (t !== null && live) {
        try { cfg.apply(t, { all: st.all }); } catch (e) { err = String(e.message || e); t = null; }
        app.invalidate("main", "vals", "grid", "text", "rows");
      }
      msg.textContent = err; ok.disabled = t === null;
      res.textContent = t !== null ? "= " + G.fmt(cfg.value()) + " em" + (cfg.clampNote ? cfg.clampNote() : "") : "";
      st.text = t;
    }

    const modes = {
      zero: { name: "90 degrees", hint: "a square corner, radius 0" },
      param: { name: "a parameter", hint: "follows a face param, in every glyph that shares it" },
      number: { name: "a number", hint: "fixed, em units" },
      relative: { name: "relative to another edge", hint: "another edge plus an offset, e.g. s + g" },
      newparam: { name: "a new parameter", hint: "name it; its value starts here" },
      expr: { name: "an expression", hint: "+ - * / ( ) min max abs clamp hypot atan2d sqrt" },
    };
    if (cfg.labels) for (const [k, v] of Object.entries(cfg.labels)) modes[k] = { ...modes[k], ...v };
    const inputFor = {
      number: () => [h("input", { type: "text", value: st.number, spellcheck: "false", class: "mono", "data-f": "1", oninput: (e) => { st.number = e.target.value; refresh(); } })],
      param: () => {
        const sel = h("select", { "data-f": "1", onchange: (e) => { st.param = e.target.value; refresh(); } }, params.map((p) => h("option", { value: p, selected: p === st.param, text: `${p}   ${G.fmt(app.S.face.params[p].v)}   ${(app.S.face.params[p].label || "").slice(0, 34)}` })));
        const out = [sel];
        if (cfg.setParam) out.push(h("label", { class: "dim", style: "display:flex;gap:6px;align-items:center" }, h("input", { type: "checkbox", checked: st.moveParam, onchange: (e) => { st.moveParam = e.target.checked; refresh(); } }), "also move the param to the dragged value (all glyphs follow)"));
        return out;
      },
      relative: () => {
        const sel = h("select", { "data-f": "1", onchange: (e) => { st.relCand = +e.target.value; const c = cfg.cands[st.relCand]; if (cfg.dragged !== undefined && c.value !== null) { st.relOff = G.fmt(cfg.dragged - c.value); offIn.value = st.relOff; } refresh(); } },
          cfg.cands.map((c, i) => h("option", { value: i, selected: i === st.relCand, text: `${c.label}  =  ${c.expr}   (${G.fmt(c.value)})` })));
        const offIn = h("input", { type: "text", value: st.relOff, class: "mono", spellcheck: "false", title: "offset: a number or an expression such as g", oninput: (e) => { st.relOff = e.target.value; refresh(); } });
        return [sel, h("div", { class: "row", style: "margin:0" }, h("span", { class: "dim", text: "offset" }), offIn)];
      },
      newparam: () => {
        const nm = h("input", { type: "text", placeholder: "name, e.g. ga", value: st.newName, class: "mono", "data-f": "1", spellcheck: "false", oninput: (e) => { st.newName = e.target.value; refresh(); } });
        const vl = h("input", { type: "text", value: st.newVal, class: "mono", style: "width:90px", oninput: (e) => { st.newVal = e.target.value; refresh(); } });
        return [nm, h("div", { class: "row", style: "margin:0" }, h("span", { class: "dim", text: "starts at" }), vl)];
      },
      expr: () => [h("input", { type: "text", value: st.expr, class: "mono", spellcheck: "false", "data-f": "1", oninput: (e) => { st.expr = e.target.value; refresh(); } })],
    };

    function build() {
      body.replaceChildren();
      for (const m of cfg.modes) {
        const sel = st.mode === m;
        const opt = h("div", { class: "opt" + (sel ? " sel" : ""), "data-mode": m, onclick: (e) => { if (!sel) { st.mode = m; build(); const f = body.querySelector("[data-f]"); if (f) f.focus(); } } },
          h("div", { class: "hd" }, h("input", { type: "radio", name: "bm", checked: sel, tabindex: "-1" }), h("b", { text: modes[m].name })), h("div", { class: "hint", text: modes[m].hint }));
        if (sel && inputFor[m]) opt.append(h("div", { class: "bd" }, inputFor[m]()));
        body.append(opt);
      }
      if (cfg.suggestions && cfg.suggestions.length) {
        body.append(h("div", { class: "sub", style: "margin:6px 0 2px", text: "this position is also" }),
          h("div", { class: "chips" }, cfg.suggestions.map((s) => h("button", { class: "ghost", title: "use this expression", text: s.expr, onclick: () => { st.mode = "expr"; st.expr = s.expr; build(); const f = body.querySelector("[data-f]"); if (f) f.focus(); } }))));
      }
      if (cfg.allCorners) body.append(h("label", { class: "dim", style: "display:flex;gap:6px;align-items:center;margin-top:6px" }, h("input", { type: "checkbox", checked: st.all, onchange: (e) => { st.all = e.target.checked; refresh(); } }), "same for all four corners of this box"));
      refresh();
    }

    el.replaceChildren(
      h("h4", { text: cfg.title }), h("div", { class: "sub", text: cfg.sub || "" }), body, h("div", { class: "resrow" }, res),
      h("div", { class: "foot" }, msg, h("button", { text: "Cancel", title: "Esc", onclick: () => close(false) }), ok));
    ok.addEventListener("click", () => apply());
    el.onkeydown = (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.target.closest(".foot button")) { e.preventDefault(); apply(); }
      else if (e.key === "Escape") { e.stopPropagation(); close(false); }
    };
    function apply() {
      if (ok.disabled) return;
      if (st.mode === "newparam") cfg.createParam(st.newName.trim(), +G.check(st.newVal, {}).value);
      cfg.apply(st.mode === "newparam" ? st.newName.trim() : st.text, { all: st.all });
      close(true);
    }
    cur = {
      finish() {
        // the param moved by "also move the param" stays: it is part of the gesture
        cfg.commit();
      },
      cancel() { for (const p of params) app.S.face.params[p] && (app.S.face.params[p].v = origParam[p]); cfg.cancel(); },
    };
    // a newparam commit already applied the name; make finish() see it
    build();
    place(cfg.x, cfg.y);
    const first = body.querySelector("[data-f]");
    if (first) first.focus();
    return cur;
  }

  /** fields: [{key, label, type:'text'|'select', value, options:[[value,label]], placeholder, hint}] */
  function openPrompt({ x, y, title, sub, fields, okLabel = "OK", onOk, validate }) {
    close(true);
    const vals = Object.fromEntries(fields.map((f) => [f.key, f.value ?? ""]));
    const msg = h("span", { class: "msg" });
    const ok = h("button", { class: "pri", text: okLabel });
    const check = () => { const e = validate ? validate(vals) : ""; msg.textContent = e || ""; ok.disabled = !!e; };
    const rows = fields.map((f) => {
      const inp = f.type === "select"
        ? h("select", { onchange: (e) => { vals[f.key] = e.target.value; check(); } }, f.options.map(([v, l]) => h("option", { value: v, selected: v === f.value, text: l })))
        : h("input", { type: "text", value: vals[f.key], placeholder: f.placeholder || "", class: "mono", spellcheck: "false", oninput: (e) => { vals[f.key] = e.target.value; check(); } });
      if (f.type !== "select") inp.dataset.f = "1";
      return h("div", { class: "opt", style: "cursor:default" }, h("div", { class: "hd" }, h("b", { text: f.label }), f.hint ? h("span", { class: "dim", text: f.hint }) : null), inp);
    });
    el.replaceChildren(h("h4", { text: title }), h("div", { class: "sub", text: sub || "" }), ...rows, h("div", { class: "foot" }, msg, h("button", { text: "Cancel", onclick: () => close(false) }), ok));
    const go = () => { if (ok.disabled) return; const v = { ...vals }; close(true); onOk(v); };
    ok.addEventListener("click", go);
    el.onkeydown = (e) => { if (e.key === "Enter" && !e.target.closest(".foot button")) { e.preventDefault(); go(); } else if (e.key === "Escape") { e.stopPropagation(); close(false); } };
    cur = { finish() {}, cancel() {} };
    check();
    place(x, y);
    const f = el.querySelector("[data-f]") || el.querySelector("select");
    if (f) f.focus();
  }

  return { openBind, openPrompt, close, isOpen: () => !!cur };
}
