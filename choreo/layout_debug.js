// Layout debug: open the editor with ?debug=layout (or call layoutDebug() / press Ctrl+Alt+D) and every region is covered with a flat colour,
// labelled with its name, size and whether its content is clipped, so a missing or squeezed part can be pinned down from one screenshot.
// Nothing is changed in the page itself: the colours are fixed overlays that do not take the mouse. window.layoutReport() returns the numbers.
(function () {
  // [selector, label, colour] — parents first, so the children paint over them
  const REGIONS = [
    ['#left', 'LEFT SIDEBAR', '#7a1f1f'],
    ['#leftscroll', 'LEFT TOP (show / files / view)', '#1f5f7a'],
    ['#showsec', 'show', '#2f8f9f'],
    ['#filesec', 'files + view', '#3f6fbf'],
    ['#treebox', 'TREE BOX', '#6a3f9f'],
    ['#treehead', 'tree head', '#9f3f8f'],
    ['#treewrap', 'tree list', '#3f9f5f'],
    ['#treefoot', 'tree foot', '#9f7f2f'],
    ['main', 'SCENE (main)', '#2a2a5a'],
    ['#right', 'RIGHT PANEL', '#7a4a1f'],
    ['#info', 'info', '#af6f2f'],
    ['#selection', 'selection', '#9f5f5f'],
    ['#nowbox', 'performers now', '#5f7f2f'],
    ['#lists', 'lists', '#4f4f7f'],
    ['#transport', 'TRANSPORT', '#1f6f4f'],
    ['#lanesbox', 'TIMELINE', '#5f5f1f'],
    ['#ruler', 'ruler', '#af9f2f'],
    ['#lanes', 'lanes', '#7f7f3f'],
  ];
  let layer = null, panel = null, on = false, raf = 0;

  function rect(e) { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }
  function visible(e) { const cs = getComputedStyle(e); return cs.display !== 'none' && cs.visibility !== 'hidden'; }

  // the numbers for every region: its box, whether it is on screen, and whether its content is cut (scroll height over client height)
  window.layoutReport = function () {
    const vw = innerWidth, vh = innerHeight, out = { viewport: vw + 'x' + vh, regions: [] };
    for (const [sel, label] of REGIONS) {
      const e = document.querySelector(sel);
      if (!e) { out.regions.push({ sel, label, missing: true }); continue; }
      const r = rect(e), shown = visible(e);
      const cutY = e.scrollHeight - e.clientHeight, cutX = e.scrollWidth - e.clientWidth;
      const inside = r.x >= 0 && r.y >= 0 && r.x + r.w <= vw + 1 && r.y + r.h <= vh + 1;
      out.regions.push({ sel, label, ...r, shown, onScreen: inside, scrolls: getComputedStyle(e).overflowY !== 'visible' && cutY > 1,
                         contentH: e.scrollHeight, clientH: e.clientHeight, hiddenPx: Math.max(0, cutY), hiddenPxX: Math.max(0, cutX),
                         zero: r.w < 2 || r.h < 2 });
    }
    return out;
  };

  function draw() {
    raf = 0;
    if (!on) return;
    const rep = window.layoutReport();
    layer.textContent = '';
    for (const g of rep.regions) {
      if (g.missing || !g.shown || g.zero) continue;
      const col = REGIONS.find(a => a[0] === g.sel)[2];
      const d = document.createElement('div');
      const bad = g.hiddenPx > 1 || !g.onScreen;
      d.style.cssText = `position:fixed;left:${g.x}px;top:${g.y}px;width:${g.w}px;height:${g.h}px;background:${col};opacity:.93;box-sizing:border-box;` +
        `border:${bad ? '3px dashed #ffeb3b' : '1px solid #fff8'};pointer-events:none;overflow:hidden;font:600 11px/13px system-ui,sans-serif;color:#fff;` +
        `padding:2px 4px;text-shadow:0 1px 1px #000;white-space:pre`;
      d.textContent = `${g.label}\n${g.w}x${g.h} @ ${g.x},${g.y}` + (g.hiddenPx > 1 ? `\nCLIPPED: ${g.hiddenPx}px of content hidden (scroll ${g.contentH} / box ${g.clientH})` : '') +
        (!g.onScreen ? '\nPARTLY OFF SCREEN' : '');
      layer.appendChild(d);
    }
    const bad = rep.regions.filter(g => !g.missing && g.shown && (g.hiddenPx > 1 || !g.onScreen));
    const miss = rep.regions.filter(g => g.missing || !g.shown || g.zero);
    panel.textContent = `layout debug ${rep.viewport}\n` + (bad.length ? bad.map(g => `! ${g.label}: ${g.hiddenPx > 1 ? g.hiddenPx + 'px clipped' : ''}${g.onScreen ? '' : ' off screen'}`).join('\n') : 'nothing clipped') +
      (miss.length ? '\nnot shown: ' + miss.map(g => g.label).join(', ') : '');
  }
  function schedule() { if (on && !raf) raf = requestAnimationFrame(draw); }

  window.layoutDebug = function (v) {
    on = v === undefined ? !on : !!v;
    if (on && !layer) {
      layer = document.createElement('div'); layer.id = 'layoutdebug';
      layer.style.cssText = 'position:fixed;inset:0;z-index:2147483000;pointer-events:none';
      panel = document.createElement('div');
      panel.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:2147483001;background:#000d;color:#fff;font:12px/15px monospace;padding:6px 8px;border:1px solid #fff6;pointer-events:none;white-space:pre;max-width:46vw';
      document.body.append(layer, panel);
      addEventListener('resize', schedule);
      new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
      setInterval(schedule, 700);
    }
    if (layer) { layer.style.display = on ? '' : 'none'; panel.style.display = on ? '' : 'none'; }
    schedule();
    return on;
  };
  addEventListener('keydown', ev => { if (ev.ctrlKey && ev.altKey && ev.key.toLowerCase() === 'd') { ev.preventDefault(); window.layoutDebug(); } });
  if (/[?&]debug=layout\b/.test(location.search)) window.layoutDebug(true);
})();
