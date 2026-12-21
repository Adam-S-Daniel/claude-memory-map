// Constellation view (issue 126): the picked sessions and the stores they reach, in a small
// force simulation. Stores are pulled to their home (account, project, sandbox, repo, each
// computer's ~/.claude), sessions to their column's place, so shared stores become hubs and
// per-computer stores drift into islands. Keyboard: Tab to the graph, arrows move between nodes,
// Enter or Space opens the dossier, Escape closes it. Touch: drag to pan, pinch to zoom, tap a node.
// #graph-list is the same graph as a DOM list for screen readers (and the "Show as a list" toggle).
'use strict';
(function () {
  const {$, esc, GL, CARD, COL} = MM;
  const D = MM.data, S = MM.state;
  const cv = $('#graph');
  const g = cv.getContext('2d');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W = 800, H = 600, DPR = 1;
  let SIM_R = 0; // width the docked dossier covers on the right (desktop)
  const view = {k: 1, x: 0, y: 0};
  const nodes = new Map(), edges = new Map();
  let alpha = 1, running = false, focusId = null, activeId = null, hoverId = null, graphData = null;
  let degree = new Map();

  // colors come from the page's CSS custom properties, so both views share one palette
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  let C = {};
  function readColors() {
    C = {ink: css('--ink'), paper: css('--paper'), muted: css('--muted'), seen: css('--seen'), doc: css('--doc'),
      setup: css('--setup'), line: css('--line2')};
    ['acct', 'plum', 'duet', 'web', 'wsl', 'win', 'mac', 'amber'].forEach(t => { C[t] = css('--' + t); });
  }
  function hexA(hex, a) {
    const h = hex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16), gg = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return 'rgba(' + r + ',' + gg + ',' + b + ',' + Math.max(0, Math.min(1, a)) + ')';
  }

  // deterministic layout
  let seed = 20261215;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) & 0x7fffffff; return seed / 0x7fffffff; };
  const phone = () => W < 560;
  const usableW = () => W - SIM_R;
  function anchorOf(n) {
    const a = n.kind === 'store' ? D.homes[n.home].anchor : COL[n.col].anchor;
    let fx = a[0];
    if (SIM_R) fx = fx * 0.96;
    return [24 + fx * (usableW() - 48), 28 + a[1] * (H - 56)];
  }
  const tintOf = n => C[n.kind === 'store' ? D.homes[n.home].tint : COL[n.col].tint];
  function radius(n) {
    if (n.kind === 'session') return 7 * n.scale;
    const d = degree.get(n.id) || 1;
    return (phone() ? 7 : 9) + Math.min(d, 6) * (phone() ? 1.3 : 1.9);
  }
  function labelOf(n) {
    return n.kind === 'store' ? (n.kindStore === 'setup' ? '⚙ ' : '') + MM.nodeLabel(n.chip, n.home, S.full)
      : MM.cardLabel(n.card, S.full);
  }

  // ---------- graph from the shared model ----------
  function rebuild() {
    graphData = MM.links();
    const want = new Set();
    graphData.sessions.forEach(s => want.add(s.id));
    graphData.stores.forEach(s => want.add(s.id));
    degree = new Map();
    graphData.links.forEach(l => degree.set(l.node, (degree.get(l.node) || 0) + 1));
    const homeCount = {};
    const add = (id, base) => {
      let n = nodes.get(id);
      if (!n) {
        n = Object.assign({id, x: 0, y: 0, vx: 0, vy: 0, scale: reduceMotion ? 1 : 0.05, alpha: reduceMotion ? 1 : 0}, base);
        const [ax, ay] = anchorOf(n);
        const key = n.kind === 'store' ? n.home : n.col;
        const i = homeCount[key] = (homeCount[key] || 0) + 1;
        const ang = i * 2.39996, rr = 18 + 9 * Math.sqrt(i);
        n.x = ax + Math.cos(ang) * rr + (rnd() - 0.5) * 6;
        n.y = ay + Math.sin(ang) * rr + (rnd() - 0.5) * 6;
        nodes.set(id, n);
      }
      Object.assign(n, base, {dying: false});
    };
    graphData.sessions.forEach(s => add(s.id, {kind: 'session', col: s.col.id, card: s.card}));
    graphData.stores.forEach(s => add(s.id, {kind: 'store', home: s.home, chip: s.chip, kindStore: s.kind}));
    nodes.forEach((n, id) => { if (!want.has(id)) n.dying = true; });
    const wantE = new Set();
    graphData.links.forEach(l => {
      wantE.add(l.id);
      const e = edges.get(l.id) || {a: l.card, b: l.node, alpha: reduceMotion ? 1 : 0};
      Object.assign(e, {kind: l.kind, ev: l.ev, want: true});
      edges.set(l.id, e);
    });
    edges.forEach((e, id) => { if (!wantE.has(id)) e.want = false; });
    if (focusId && !want.has(focusId)) focusId = null;
    alpha = 1;
    if (reduceMotion || !running) settle();
    renderList();
    kick();
  }
  function settle() {
    for (let i = 0; i < 320; i++) step(1);
    nodes.forEach((n, id) => { if (n.dying) nodes.delete(id); else { n.scale = 1; n.alpha = 1; } });
    edges.forEach((e, id) => { if (!e.want) edges.delete(id); else e.alpha = 1; });
    alpha = 0.02;
  }

  // ---------- physics (from prototypes/constellation.html) ----------
  function step(dt) {
    const arr = [...nodes.values()].filter(n => !n.dying);
    const many = arr.length > 40;
    const KREP = (phone() ? 2600 : 6200) * (many ? 0.7 : 1), REST = phone() ? 58 : (many ? 96 : 128);
    for (let i = 0; i < arr.length; i++) {
      const a = arr[i];
      for (let j = i + 1; j < arr.length; j++) {
        const b = arr[j];
        let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 < 0.01) { dx = rnd() - 0.5; dy = rnd() - 0.5; d2 = 0.5; }
        const d = Math.sqrt(d2), min = radius(a) + radius(b) + (phone() ? 10 : 16);
        let f = KREP / d2;
        if (d < min) f += (min - d) * 0.9;
        const fx = dx / d * f, fy = dy / d * f;
        a.vx += fx * dt; a.vy += fy * dt; b.vx -= fx * dt; b.vy -= fy * dt;
      }
    }
    edges.forEach(e => {
      if (!e.want) return;
      const a = nodes.get(e.a), b = nodes.get(e.b);
      if (!a || !b) return;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 0.01, f = (d - REST) * 0.012;
      a.vx += dx / d * f * dt; a.vy += dy / d * f * dt; b.vx -= dx / d * f * dt; b.vy -= dy / d * f * dt;
    });
    arr.forEach(n => {
      const [ax, ay] = anchorOf(n), kg = n.kind === 'store' ? 0.03 : 0.024;
      n.vx += (ax - n.x) * kg * dt; n.vy += (ay - n.y) * kg * dt;
    });
    const mx = phone() ? 20 : 60, my = 22;
    arr.forEach(n => {
      n.vx *= 0.85; n.vy *= 0.85;
      const sp = Math.hypot(n.vx, n.vy);
      if (sp > 7) { n.vx = n.vx / sp * 7; n.vy = n.vy / sp * 7; }
      n.x += n.vx * alpha * dt; n.y += n.vy * alpha * dt;
      n.x = Math.max(mx, Math.min(usableW() - mx, n.x));
      n.y = Math.max(my, Math.min(H - my - 14, n.y));
    });
  }

  // ---------- drawing ----------
  const toScreen = (x, y) => [x * view.k + view.x, y * view.k + view.y];
  function roundRect(x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function wrap(text, max) {
    const words = text.split(' '), lines = [];
    let cur = '';
    words.forEach(w => {
      const t = cur ? cur + ' ' + w : w;
      if (g.measureText(t).width > max && cur) { lines.push(cur); cur = w; } else cur = t;
    });
    if (cur) lines.push(cur);
    return lines.slice(0, 3);
  }
  function draw() {
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    g.clearRect(0, 0, W, H);
    edges.forEach(e => {
      const a = nodes.get(e.a), b = nodes.get(e.b);
      if (!a || !b || e.alpha < 0.01) return;
      const hot = activeId && (activeId === e.a || activeId === e.b) || focusId && (focusId === e.a || focusId === e.b);
      const col = e.kind === 'setup' ? C.setup : e.kind === 'doc' ? C.doc : tintOf(b);
      g.strokeStyle = hexA(col, e.alpha * (hot ? 0.95 : 0.42));
      g.lineWidth = hot ? 2.2 : 1.3;
      g.setLineDash(e.ev === 'inferred' ? [2, 4] : e.kind === 'doc' ? [5, 4] : []);
      const [x1, y1] = toScreen(a.x, a.y), [x2, y2] = toScreen(b.x, b.y);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    });
    g.setLineDash([]);
    const list = [...nodes.values()];
    list.filter(n => n.kind === 'store').forEach(drawStore);
    list.filter(n => n.kind === 'session').forEach(drawSession);
    drawLabels(list);
    const f = focusId && nodes.get(focusId);
    if (f && document.activeElement === cv) {
      const [x, y] = toScreen(f.x, f.y), r = radius(f) * (f.kind === 'store' ? view.k : 1) + 7;
      g.lineWidth = 4; g.strokeStyle = C.paper; g.beginPath(); g.arc(x, y, r + 2, 0, 7); g.stroke();
      g.lineWidth = 2.5; g.strokeStyle = C.ink; g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke();
    }
  }
  function drawStore(n) {
    if (n.alpha < 0.01) return;
    const col = n.kindStore === 'setup' ? C.setup : tintOf(n);
    const [x, y] = toScreen(n.x, n.y), r = radius(n) * n.scale * view.k;
    g.globalAlpha = n.alpha;
    if (n.kindStore === 'doc') {
      g.fillStyle = C.paper; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      g.setLineDash([3, 3]); g.lineWidth = 1.6; g.strokeStyle = col; g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke(); g.setLineDash([]);
    } else {
      const grad = g.createRadialGradient(x, y, r * 0.2, x, y, r * 2);
      grad.addColorStop(0, hexA(col, 0.32)); grad.addColorStop(1, hexA(col, 0));
      g.fillStyle = grad; g.beginPath(); g.arc(x, y, r * 2, 0, 7); g.fill();
      g.fillStyle = col; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      if (n.kindStore === 'setup') {
        g.fillStyle = C.paper; g.font = 'bold ' + Math.round(r * 1.1) + 'px "MM Glyphs"'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('⚙', x, y + 0.5);
      }
    }
    if (activeId === n.id) { g.lineWidth = 2.4; g.strokeStyle = C.ink; g.beginPath(); g.arc(x, y, r + 5, 0, 7); g.stroke(); }
    g.globalAlpha = 1;
  }
  function drawSession(n) {
    if (n.alpha < 0.01) return;
    const col = tintOf(n);
    const [x, y] = toScreen(n.x, n.y), r = radius(n);
    g.globalAlpha = n.alpha;
    g.fillStyle = C.paper; g.beginPath(); g.arc(x, y, r + 2, 0, 7); g.fill();
    g.strokeStyle = col; g.lineWidth = 3; g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke();
    g.fillStyle = col; g.beginPath(); g.arc(x, y, r * 0.42, 0, 7); g.fill();
    if (activeId === n.id) { g.lineWidth = 2.4; g.strokeStyle = C.ink; g.beginPath(); g.arc(x, y, r + 5, 0, 7); g.stroke(); }
    g.globalAlpha = 1;
  }
  // labels by priority; a label that would overlap one already drawn is skipped
  function drawLabels(list) {
    const size = phone() ? 14 : 13;
    const prio = n => (n.id === focusId || n.id === activeId ? 1000 : 0) + (n.id === hoverId ? 500 : 0)
      + (n.kind === 'session' ? 40 : 0) + (degree.get(n.id) || 0) * 10;
    const placed = [];
    list.filter(n => !n.dying && n.alpha > 0.5).sort((a, b) => prio(b) - prio(a)).forEach(n => {
      const must = n.id === focusId || n.id === activeId || n.id === hoverId;
      g.font = (n.kind === 'store' ? 'bold ' : '') + size + 'px "MM Sans", "MM Glyphs", serif';
      const lines = wrap(labelOf(n), phone() ? 150 : 170);
      const lh = size + 2, w = Math.max(...lines.map(l => g.measureText(l).width)) + 10, h = lines.length * lh + 6;
      const [x, y] = toScreen(n.x, n.y);
      const r = n.kind === 'store' ? radius(n) * view.k : radius(n);
      const box = {x: x - w / 2, y: y + r + 4, w, h};
      if (box.x < 2) box.x = 2;
      if (box.x + w > W - 2) box.x = W - 2 - w;
      if (!must && placed.some(p => box.x < p.x + p.w && p.x < box.x + box.w && box.y < p.y + p.h && p.y < box.y + box.h)) return;
      placed.push(box);
      g.fillStyle = hexA(C.paper, 0.94); roundRect(box.x, box.y, w, h, 5); g.fill();
      if (n.kind === 'store') { g.strokeStyle = hexA(n.kindStore === 'setup' ? C.setup : tintOf(n), 0.6); g.lineWidth = 1; roundRect(box.x, box.y, w, h, 5); g.stroke(); }
      g.fillStyle = C.ink; g.textAlign = 'center'; g.textBaseline = 'top';
      lines.forEach((l, i) => g.fillText(l, box.x + w / 2, box.y + 3 + i * lh));
    });
  }

  // ---------- animation ----------
  function tick() {
    let busy = false;
    nodes.forEach((n, id) => {
      const t = n.dying ? 0 : 1;
      n.scale += (t - n.scale) * 0.18; n.alpha += (t - n.alpha) * 0.18;
      if (Math.abs(t - n.alpha) > 0.01) busy = true;
      if (n.dying && n.alpha < 0.02) nodes.delete(id);
    });
    edges.forEach((e, id) => {
      const t = e.want ? 1 : 0;
      e.alpha += (t - e.alpha) * 0.18;
      if (Math.abs(t - e.alpha) > 0.01) busy = true;
      if (!e.want && e.alpha < 0.02) edges.delete(id);
    });
    if (alpha > 0.03) { step(1); alpha *= 0.97; busy = true; }
    draw();
    if (busy && !$('#view-constellation').hidden) requestAnimationFrame(tick); else running = false;
  }
  function kick() {
    if (reduceMotion) { draw(); return; }
    if (!running) { running = true; requestAnimationFrame(tick); }
  }

  // ---------- sizing ----------
  function resize() {
    const wrapEl = $('#graph-wrap');
    if (!wrapEl || wrapEl.offsetParent === null) return;
    readColors();
    const r = wrapEl.getBoundingClientRect();
    const oldW = W, oldH = H;
    W = Math.max(280, Math.round(r.width));
    H = Math.round(W < 560 ? Math.min(Math.max(420, window.innerHeight * 0.62), 600) : Math.min(Math.max(520, window.innerHeight * 0.72), 760));
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    reserve();
    if (Math.abs(W - oldW) > 30 || Math.abs(H - oldH) > 30) {
      nodes.forEach(n => { n.x = n.x * W / oldW; n.y = n.y * H / oldH; });
      alpha = 1; settle();
    }
    draw();
  }
  // the desktop dossier docks over the right of the page; keep the graph clear of it
  function reserve() {
    const d = $('#dossier');
    let r = 0;
    if (!d.hidden && !MM.isPhone()) {
      const cr = cv.getBoundingClientRect(), dr = d.getBoundingClientRect();
      r = Math.max(0, Math.min(W * 0.45, cr.right - dr.left + 12));
    }
    if (Math.abs(r - SIM_R) > 4) { SIM_R = r; alpha = Math.max(alpha, 0.6); if (reduceMotion) settle(); kick(); }
  }

  // ---------- hit testing, touch: pan, pinch and tap ----------
  function hit(sx, sy) {
    let best = null, bestD = Infinity;
    nodes.forEach(n => {
      if (n.dying) return;
      const [x, y] = toScreen(n.x, n.y);
      const r = Math.max((n.kind === 'store' ? radius(n) * view.k : radius(n)) + 6, 22); // 44px target
      const d = Math.hypot(sx - x, sy - y);
      if (d < r && d < bestD) { best = n; bestD = d; }
    });
    return best;
  }
  const pointers = new Map();
  let gesture = null;
  const pos = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, pos(e));
    if (pointers.size === 1) gesture = {type: 'tap', start: pos(e), view: {...view}};
    else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      gesture = {type: 'pinch', d: Math.hypot(a[0] - b[0], a[1] - b[1]), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], view: {...view}};
    }
  });
  cv.addEventListener('pointermove', e => {
    const p = pos(e);
    if (!pointers.has(e.pointerId)) {
      const n = hit(p[0], p[1]);
      const id = n ? n.id : null;
      if (id !== hoverId) { hoverId = id; cv.style.cursor = n ? 'pointer' : 'grab'; draw(); }
      return;
    }
    pointers.set(e.pointerId, p);
    if (!gesture) return;
    if (gesture.type === 'pinch' && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]), mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      zoomTo(gesture.view.k * d / gesture.d, gesture.mid, gesture.view, mid);
    } else if (gesture.type !== 'pinch') {
      const dx = p[0] - gesture.start[0], dy = p[1] - gesture.start[1];
      if (gesture.type === 'tap' && Math.hypot(dx, dy) > 6) gesture.type = 'pan';
      if (gesture.type === 'pan') { view.x = gesture.view.x + dx; view.y = gesture.view.y + dy; clampView(); draw(); }
    }
  });
  const endPointer = e => {
    const wasTap = gesture && gesture.type === 'tap' && pointers.size === 1;
    pointers.delete(e.pointerId);
    if (wasTap && e.type === 'pointerup') {
      const p = pos(e), n = hit(p[0], p[1]);
      if (n) { focusId = n.id; MM.openDossier(targetOf(n), cv); }
      else if (S.open) MM.closeDossier(false);
    }
    if (!pointers.size) gesture = null;
  };
  cv.addEventListener('pointerup', endPointer);
  cv.addEventListener('pointercancel', endPointer);
  function zoomTo(k, aroundScreen, from, toScreenPt) {
    from = from || {...view};
    toScreenPt = toScreenPt || aroundScreen;
    k = Math.max(0.6, Math.min(3, k));
    const wx = (aroundScreen[0] - from.x) / from.k, wy = (aroundScreen[1] - from.y) / from.k;
    view.k = k; view.x = toScreenPt[0] - wx * k; view.y = toScreenPt[1] - wy * k;
    clampView(); draw();
  }
  function clampView() {
    const slack = 0.6;
    view.x = Math.min(W * slack, Math.max(W - W * view.k - W * slack, view.x));
    view.y = Math.min(H * slack, Math.max(H - H * view.k - H * slack, view.y));
  }
  $('#zoom-in').addEventListener('click', () => zoomTo(view.k * 1.3, [W / 2, H / 2]));
  $('#zoom-out').addEventListener('click', () => zoomTo(view.k / 1.3, [W / 2, H / 2]));
  $('#zoom-reset').addEventListener('click', () => { view.k = 1; view.x = 0; view.y = 0; draw(); });

  // ---------- keyboard ----------
  const targetOf = n => (n.kind === 'session' ? 'card|' + n.id : 'node|' + n.id);
  function ordered() {
    return [...nodes.values()].filter(n => !n.dying).sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'session' ? -1 : 1) || a.y - b.y || a.x - b.x);
  }
  function moveFocus(dir) {
    const live = ordered();
    if (!live.length) return;
    const cur = nodes.get(focusId);
    if (!cur) { setFocus(live[0]); return; }
    const v = {ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1]}[dir];
    let best = null, score = Infinity;
    live.forEach(n => {
      if (n === cur) return;
      const dx = n.x - cur.x, dy = n.y - cur.y, along = dx * v[0] + dy * v[1];
      if (along <= 0) return;
      const across = Math.abs(dx * v[1] - dy * v[0]);
      const s = along + across * 2.2;
      if (s < score) { score = s; best = n; }
    });
    if (best) setFocus(best);
  }
  function setFocus(n) {
    focusId = n.id;
    // keep the focused node on screen when zoomed in
    const [x, y] = toScreen(n.x, n.y);
    if (x < 30 || x > W - 30 || y < 30 || y > H - 30) { view.x += W / 2 - x; view.y += H / 2 - y; clampView(); }
    draw();
    const links = graphData ? graphData.links.filter(l => l.card === n.id || l.node === n.id).length : 0;
    $('#graph-live').textContent = (n.kind === 'session' ? 'Session: ' : 'Store: ') + labelOf(n) + '. '
      + links + (links === 1 ? ' link' : ' links') + '. Press Enter for details.';
  }
  cv.addEventListener('keydown', e => {
    if (['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)) { e.preventDefault(); moveFocus(e.key); }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); const o = ordered(); if (o.length) setFocus(e.key === 'Home' ? o[0] : o[o.length - 1]); }
    else if ((e.key === 'Enter' || e.key === ' ') && focusId && nodes.get(focusId)) {
      e.preventDefault();
      MM.openDossier(targetOf(nodes.get(focusId)), cv);
    } else if (e.key === '+' || e.key === '=') zoomTo(view.k * 1.3, [W / 2, H / 2]);
    else if (e.key === '-') zoomTo(view.k / 1.3, [W / 2, H / 2]);
  });
  cv.addEventListener('focus', () => {
    if (!focusId || !nodes.get(focusId)) { const o = ordered(); if (o.length) setFocus(o[0]); else $('#graph-live').textContent = 'The graph is empty. Pick a way you use Claude first.'; }
    else setFocus(nodes.get(focusId));
  });
  cv.addEventListener('blur', () => draw());

  // ---------- the DOM equivalent: the same graph as a list ----------
  function renderList() {
    const el = $('#graph-list-body');
    if (!graphData || !graphData.sessions.length) { el.innerHTML = '<p>No sessions picked yet.</p>'; return; }
    el.innerHTML = '<ul class="glist">' + graphData.sessions.map(s => {
      const ls = graphData.links.filter(l => l.card === s.id);
      return '<li data-node="' + s.id + '"><button type="button" class="clink" data-target="card|' + s.id + '">'
        + GL(esc(MM.cardLabel(s.card, S.full))) + '</button> <span class="modes">' + esc(s.col.title + ' ' + s.col.subs[0]) + '</span>'
        + '<ul>' + ls.map(l => '<li data-link="' + esc(l.id) + '" data-store="' + esc(l.node) + '"><button type="button" class="clink k-' + l.kind
          + '" data-target="node|' + esc(l.node) + '">' + GL(esc((l.kind === 'setup' ? '⚙ ' : '') + MM.nodeLabel(l.chip, l.home, S.full))) + '</button> '
          + '<span class="modes">' + (l.writes ? 'reads and writes' : 'reads') + ' · ' + esc(MM.BAND[l.band].label.toLowerCase())
          + ' · ' + MM.EV_WORDS[l.ev] + (l.r && l.r.listNote ? ' · ' + esc(l.r.listNote) : '') + (l.kind === 'setup' ? ' · example setup' : '') + '</span></li>').join('') + '</ul></li>';
    }).join('') + '</ul>';
  }
  $('#graph-list-toggle').addEventListener('click', () => {
    S.listShown = !S.listShown;
    $('#graph-list-toggle').setAttribute('aria-expanded', String(S.listShown));
    $('#graph-list-toggle').textContent = S.listShown ? 'Hide the list' : 'Show as a list';
    $('#graph-list').classList.toggle('sr-only', !S.listShown);
  });

  MM.graph = {
    update() {
      if (!$('#graph-wrap').offsetParent) return;
      if (!C.ink) readColors();
      resize();
      rebuild();
      draw();
    },
    resize() { resize(); kick(); },
    onDossier(target) {
      activeId = target && /^(card|node)\|/.test(target) ? target.split('|')[1] : null;
      if (!$('#view-constellation').hidden) { reserve(); draw(); }
    },
    // for tests and the screenshot harness: node positions in CSS pixels relative to the canvas
    nodes() {
      return [...nodes.values()].filter(n => !n.dying).map(n => {
        const [x, y] = toScreen(n.x, n.y);
        return {id: n.id, kind: n.kind, store: n.kindStore || null, x, y, label: labelOf(n)};
      });
    },
    links() { return graphData ? graphData.links.map(l => ({id: l.id, card: l.card, node: l.node, kind: l.kind, ev: l.ev})) : []; },
    focused() { return focusId; },
    view() { return {...view}; },
    settle() { settle(); draw(); },
  };
  if (document.fonts) document.fonts.ready.then(() => { if (!$('#view-constellation').hidden) draw(); });
})();
