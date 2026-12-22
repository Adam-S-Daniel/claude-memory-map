// Constellation view (issue 126): the picked sessions and the stores they reach, as a graph.
// The sessions you picked sit in one lane across the middle. Each store sits in a box for its home
// (your account, a project, the cloud sandbox, the repo, each computer's ~/.claude), above the lane or
// below it, near the sessions that reach it. On a phone the sessions stand in a column on the left and
// the boxes in a column on the right, so every line runs in the gap between them and crosses no text.
// A store several sessions share is a bigger dot with
// lines from each of them. The layout is fixed for a given set of picks and canvas width. On a wide
// screen the docked details panel narrows the page, so the graph lays out again beside it (the same
// boxes in the same order, nothing under the panel); on a narrower one the panel sits over the right
// of the graph and the view slides so the open node stays clear. Showing the list moves no node.
// Every node is labelled, and the key above the canvas names every shape, line and color in use.
// Keyboard: Tab to the graph, arrows move between nodes, Enter or Space opens the details, Escape
// closes them, + and - zoom. Touch: a swipe scrolls the page, a tap opens a node; when zoomed in, a
// drag or a tap on an empty spot moves the view, and two fingers pinch or move it.
// #graph-list is the same graph as a DOM list for screen readers (and the "Show as a list" toggle).
'use strict';
(function () {
  const {$, $$, esc, GL, COL} = MM;
  const D = MM.data, S = MM.state;
  const cv = $('#graph');
  const g = cv.getContext('2d');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W = 800, H = 400, DPR = 1, LW = 0; // LW: the width the current layout was made for
  const view = {k: 1, x: 0, y: 0};
  let dock = 0; // how far the view slides left to clear the docked details panel (desktop)
  let M = {nodes: new Map(), lane: [], groups: [], links: [], key: '', words: {}}; // what is drawn, laid out
  let graphData = null, focusId = null, activeId = null, hoverId = null, laidFor = '', running = false;
  const LANE = '@lane', LANE_WORDS = 'THE SESSIONS YOU PICKED';

  // colors come from the page's CSS custom properties, so both views share one palette
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  let C = {};
  function readColors() {
    C = {ink: css('--ink'), paper: css('--paper'), paper2: css('--paper2'), muted: css('--muted'), setup: css('--setup'),
      line: css('--line'), line2: css('--line2'), edge: css('--edge')};
  }
  const tint = t => C['t-' + t] || (C['t-' + t] = css('--' + t) || C.muted);
  function hexA(hex, a) {
    const h = hex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16), gg = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return 'rgba(' + r + ',' + gg + ',' + b + ',' + Math.max(0, Math.min(1, a)) + ')';
  }
  const phone = () => W < 560;

  // ---------- the model the graph draws ----------
  // lane: nodes in the middle lane; groups: boxes of nodes above or below it; links: lines between nodes.
  // A node: {id, kind, shape: ring|seen|doc|mixed|setup, tint, label, live (screen-reader words), weight, target, store}.
  // Another source of nodes (a "start from a memory source" mode) can draw through the same layout,
  // key and list with MM.graph.setModel(fn), where fn returns {lane, groups, links} in this shape.
  // Such a model may also carry data (what links() and the list read) and words (its own wording for
  // the lane caption, the ring and size lines of the key, and the empty graph).
  function sessionModel() {
    graphData = MM.links();
    const degree = new Map();
    graphData.links.forEach(l => degree.set(l.node, (degree.get(l.node) || 0) + 1));
    const lane = graphData.sessions.map(s => ({id: s.id, kind: 'session', shape: 'ring', tint: s.col.tint, home: s.col.home,
      label: MM.cardLabel(s.card, S.full), live: 'Session: ' + MM.cardLabel(s.card, S.full), target: 'card|' + s.id}));
    const groups = new Map();
    Object.keys(D.homes).forEach(h => groups.set(h, null));
    graphData.stores.forEach(s => {
      const h = D.homes[s.home];
      if (!groups.get(s.home)) groups.set(s.home, {id: s.home, label: h.label, tint: h.tint, side: h.anchor[1] < 0.5 ? 'top' : 'bottom', nodes: []});
      const label = (s.kind === 'setup' ? '⚙ ' : '') + MM.nodeLabel(s.chip, s.home, S.full);
      groups.get(s.home).nodes.push({id: s.id, kind: 'store', shape: s.kind, store: s.kind, tint: h.tint, home: s.home, label,
        live: 'Store: ' + label + ', ' + h.label.charAt(0).toLowerCase() + h.label.slice(1), weight: degree.get(s.id) || 1, target: 'node|' + s.id});
    });
    return {lane, groups: [...groups.values()].filter(Boolean),
      links: graphData.links.map(l => ({id: l.id, a: l.card, b: l.node, style: l.kind === 'setup' ? (l.ev === 'inferred' ? 'setup-inferred' : 'setup') : l.kind}))};
  }
  let modelOf = sessionModel;

  function rebuild() {
    const m = modelOf();
    if (m.data) graphData = m.data;
    const old = M.nodes;
    const nodes = new Map();
    const add = (n, group) => {
      const was = old.get(n.id);
      nodes.set(n.id, Object.assign(n, {group, x: 0, y: 0, alpha: was || reduceMotion ? 1 : 0}));
    };
    m.lane.forEach(n => add(n, LANE));
    m.groups.forEach(gr => gr.nodes.forEach(n => add(n, gr.id)));
    m.links.forEach(l => { const was = M.links.find(o => o.id === l.id); l.alpha = was || reduceMotion ? 1 : 0; });
    M = {nodes, lane: m.lane, groups: m.groups, links: m.links.filter(l => nodes.has(l.a) && nodes.has(l.b)), words: m.words || {}};
    if (focusId && !nodes.has(focusId)) focusId = null;
    if (hoverId && !nodes.has(hoverId)) hoverId = null;
    laidFor = '';
    renderKey();
    renderList();
  }

  // ---------- layout: fixed for a model and a width ----------
  const FONT = (size, bold) => (bold ? 'bold ' : '') + size + 'px "MM Sans", "MM Glyphs", serif';
  const sizes = () => (phone() ? {fs: 14, lh: 17, pad: 8, gap: 10, row: 44, slot: 116, rw: Math.floor((W - 16 - 10) / 2), rs: 8}
    : {fs: 13, lh: 16, pad: 16, gap: 18, row: 30, slot: 150, rw: S.full ? 300 : 240, rs: 8});
  function radius(n) {
    if (n.kind === 'session') return sizes().rs;
    return 4.5 + Math.min(n.weight || 1, 6) * 0.95;
  }
  // wrap to at most `max` lines; a cut line ends in an ellipsis
  function wrap(text, width, max) {
    const lines = [];
    let cur = '';
    // with no limit nothing is cut, so a word wider than the line (a long path) goes on in the next one
    const words = text.split(' ').flatMap(w => {
      const parts = [];
      while (max === Infinity && w.length > 1 && g.measureText(w).width > width) {
        let n = w.length - 1;
        while (n > 1 && g.measureText(w.slice(0, n)).width > width) n--;
        parts.push(w.slice(0, n)); w = w.slice(n);
      }
      return parts.concat(w);
    });
    words.forEach(w => {
      const t = cur ? cur + ' ' + w : w;
      if (g.measureText(t).width > width && cur) { lines.push(cur); cur = w; } else cur = t;
    });
    if (cur) lines.push(cur);
    const out = lines.slice(0, max).map(l => {
      while (g.measureText(l).width > width && l.length > 1) l = l.slice(0, -1);
      return l;
    });
    if (lines.length > max || out.some((l, i) => l !== lines[i])) {
      let last = out[out.length - 1];
      while (last.length > 1 && g.measureText(last + '…').width > width) last = last.slice(0, -1);
      out[out.length - 1] = last.replace(/\s+$/, '') + '…';
    }
    return out;
  }
  // a phone's layout: sessions left, boxes right, lines only in the gap between the two columns of dots
  function layoutSides() {
    const Z = sizes(), {pad, gap, lh} = Z, inner = 8, capLh = Z.fs + 2, rMax = 4.5 + 6 * 0.95;
    const lw = Math.floor((W - 2 * pad) * 0.38), rw = Math.floor((W - 2 * pad) * 0.46), maxLines = S.full ? Infinity : 4; // full labels are never cut
    const lane = M.lane, n = lane.length;
    g.font = FONT(11, true);
    M.laneCap = n ? wrap(M.words.lane || LANE_WORDS, lw - 2 * inner, 4) : [];
    g.font = FONT(Z.fs);
    lane.forEach(s => {
      s.lines = wrap(s.label, lw - inner - Z.rs * 2 - 14, maxLines);
      s.rowH = Math.max(Z.row, s.lines.length * lh + 10);
    });
    const capH = n ? 8 + M.laneCap.length * 14 + 6 : 0;
    const laneH = capH + lane.reduce((a, s) => a + s.rowH, 0) + (n ? 6 : 0);
    const labelX = inner + rMax * 2 + 6;
    M.groups.forEach(gr => {
      gr.w = rw; gr.x = W - pad - rw;
      g.font = FONT(12, true);
      gr.cap = wrap(gr.label, rw - 2 * inner, 3);
      g.font = FONT(Z.fs);
      let y = 8 + gr.cap.length * capLh + 6;
      gr.nodes.forEach(nd => {
        nd.lines = wrap(nd.label, rw - labelX - inner, maxLines);
        nd.rowY = y;
        nd.rowH = Math.max(Z.row, nd.lines.length * lh + 10);
        y += nd.rowH;
      });
      gr.h = y + 6;
    });
    const boxesH = M.groups.reduce((a, gr) => a + gr.h + gap, 0) - (M.groups.length ? gap : 0);
    const span = Math.max(laneH, boxesH);
    H = Math.max(200, Math.round(span + 2 * pad));
    const y0 = (H - span) / 2;
    // the sessions share out whatever height the boxes need beyond their own
    const spare = n ? (span - laneH) / n : 0;
    M.laneBox = {x: pad, y: y0, w: lw, h: span};
    let y = y0 + capH;
    lane.forEach(s => {
      s.rowH += spare;
      s.x = pad + lw - inner - Z.rs; s.y = y + s.rowH / 2;
      s.box = {x: pad + 2, y, w: lw - 4, h: s.rowH};
      y += s.rowH;
    });
    // each box as near the middle of its sessions as its neighbors allow
    M.groups.forEach(gr => {
      const ys = M.links.filter(l => M.nodes.get(l.b).group === gr.id).map(l => M.nodes.get(l.a).y);
      gr.want = ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : H / 2;
    });
    const boxes = M.groups.slice().sort((a, b) => a.want - b.want || a.id.localeCompare(b.id));
    let floor = y0;
    boxes.forEach(gr => { gr.y = Math.max(floor, gr.want - gr.h / 2); floor = gr.y + gr.h + gap; });
    let ceil = y0 + span;
    boxes.slice().reverse().forEach(gr => { gr.y = Math.min(gr.y, ceil - gr.h); ceil = gr.y - gap; });
    M.groups.forEach(gr => gr.nodes.forEach(nd => {
      nd.x = gr.x + inner + rMax; nd.y = gr.y + nd.rowY + nd.rowH / 2;
      nd.box = {x: gr.x + 2, y: gr.y + nd.rowY, w: rw - 4, h: nd.rowH};
      nd.tx = gr.x + labelX;
    }));
    LW = W;
  }
  function layout() {
    M.sides = phone();
    if (M.sides) { layoutSides(); return; }
    M.laneCap = [M.words.lane || LANE_WORDS];
    const Z = sizes(), {pad, gap, lh} = Z, inner = 10, capLh = Z.fs + 2;
    const maxLines = S.full ? Infinity : 3;
    // the lane: one slot per session, wrapping to more rows when the canvas is narrow
    const lane = M.lane, n = lane.length;
    const cols = Math.max(1, Math.min(n, Math.floor((W - 2 * pad) / Z.slot)));
    const slotW = Math.min((W - 2 * pad) / cols, phone() ? 999 : 240);
    g.font = FONT(Z.fs);
    lane.forEach(s => { s.lines = wrap(s.label, slotW - 14, maxLines); });
    const rowsN = Math.ceil(n / cols);
    const rowH = [];
    for (let r = 0; r < rowsN; r++) {
      const inRow = lane.slice(r * cols, r * cols + cols);
      rowH.push(Z.rs * 2 + 8 + Math.max(1, ...inRow.map(s => s.lines.length)) * lh + 10);
    }
    const laneCap = 22, laneH = n ? laneCap + rowH.reduce((a, b) => a + b, 0) + 4 : 0;
    // the boxes: rows of nodes with their labels to the right
    const rMax = 4.5 + 6 * 0.95;
    const labelX = inner + rMax * 2 + 8;
    M.groups.forEach(gr => {
      gr.w = Z.rw;
      g.font = FONT(12, true);
      gr.cap = wrap(gr.label, gr.w - 2 * inner, 2);
      g.font = FONT(Z.fs);
      let y = 8 + gr.cap.length * capLh + 6;
      gr.nodes.forEach(nd => {
        nd.lines = wrap(nd.label, gr.w - labelX - inner, maxLines);
        nd.rowY = y;
        nd.rowH = Math.max(Z.row, nd.lines.length * lh + 10);
        y += nd.rowH;
      });
      gr.h = y + 6;
    });
    // where each box wants to be: above or below the sessions that reach it
    const laneX = new Map();
    lane.forEach((s, i) => {
      const r = Math.floor(i / cols), inRow = Math.min(cols, n - r * cols);
      laneX.set(s.id, W / 2 + ((i % cols) - (inRow - 1) / 2) * slotW);
    });
    M.groups.forEach(gr => {
      const xs = [];
      M.links.forEach(l => { const nd = M.nodes.get(l.b); if (nd && nd.group === gr.id && laneX.has(l.a)) xs.push(laneX.get(l.a)); });
      gr.want = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : W / 2;
    });
    function place(list) {
      const fit = Math.max(1, Math.floor((W - 2 * pad + gap) / (Z.rw + gap)));
      list.sort((a, b) => a.want - b.want || a.id.localeCompare(b.id));
      if (list.length <= fit) {
        // one shelf: as near its sessions as the neighbors allow
        list.forEach(gr => { gr.x = Math.max(pad, Math.min(W - pad - gr.w, gr.want - gr.w / 2)); });
        for (let i = 1; i < list.length; i++) list[i].x = Math.max(list[i].x, list[i - 1].x + list[i - 1].w + gap);
        if (list.length) list[list.length - 1].x = Math.min(list[list.length - 1].x, W - pad - list[list.length - 1].w);
        for (let i = list.length - 2; i >= 0; i--) list[i].x = Math.min(list[i].x, list[i + 1].x - gap - list[i].w);
        list.forEach(gr => { gr.col = 0; gr.off = 0; gr.colH = undefined; });
        return list.length ? Math.max(...list.map(gr => gr.h)) : 0;
      }
      // more boxes than fit in a row: columns, each box into the shortest
      const span = fit * Z.rw + (fit - 1) * gap, x0 = (W - span) / 2, hs = new Array(fit).fill(0);
      list.forEach(gr => {
        const c = hs.indexOf(Math.min(...hs));
        gr.x = x0 + c * (Z.rw + gap); gr.col = c; gr.off = hs[c];
        hs[c] += gr.h + gap;
      });
      list.forEach(gr => { gr.colH = hs[gr.col] - gap; });
      return Math.max(...hs) - gap;
    }
    const top = M.groups.filter(gr => gr.side === 'top'), bottom = M.groups.filter(gr => gr.side !== 'top');
    const topH = place(top), bottomH = place(bottom);
    let y = pad;
    // the top boxes sit on the lane: bottom-aligned
    top.forEach(gr => { gr.y = y + (gr.colH !== undefined ? topH - gr.colH + gr.off : topH - gr.h); });
    y += topH + (topH ? gap : 0);
    M.laneBox = {x: pad, y, w: W - 2 * pad, h: laneH};
    let ry = y + laneCap;
    lane.forEach((s, i) => {
      const r = Math.floor(i / cols);
      if (i % cols === 0 && i) ry += rowH[r - 1];
      s.x = laneX.get(s.id); s.y = ry + Z.rs + 4;
      s.box = {x: s.x - slotW / 2 + 4, y: s.y - Z.rs - 4, w: slotW - 8, h: rowH[r] - 4};
    });
    y += laneH + (laneH && bottomH ? gap : 0);
    bottom.forEach(gr => { gr.y = y + (gr.off || 0); });
    y += bottomH;
    // a small graph sits in the middle of a canvas of at least the minimum height
    const ch = y + pad;
    H = Math.max(phone() ? 200 : 240, Math.round(ch));
    const dy = (H - ch) / 2;
    M.groups.forEach(gr => { gr.y += dy; });
    M.laneBox.y += dy;
    lane.forEach(s => { s.y += dy; s.box.y += dy; });
    // store nodes in their rows
    M.groups.forEach(gr => gr.nodes.forEach(nd => {
      nd.x = gr.x + inner + rMax; nd.y = gr.y + nd.rowY + nd.rowH / 2;
      nd.box = {x: gr.x + 2, y: gr.y + nd.rowY, w: gr.w - 4, h: nd.rowH};
      nd.tx = gr.x + labelX;
    }));
    LW = W;
  }

  // ---------- view: screen = layout * k + offset ----------
  const ox = () => (W - LW) / 2 + view.x - dock;
  const toScreen = (x, y) => [x * view.k + ox(), y * view.k + view.y];
  const rectToScreen = b => ({x: b.x * view.k + ox(), y: b.y * view.k + view.y, w: b.w * view.k, h: b.h * view.k});
  function clampView() {
    view.k = Math.max(1, Math.min(3, view.k));
    view.x = Math.min(0, Math.max(W - W * view.k, view.x));
    view.y = Math.min(0, Math.max(H - H * view.k, view.y));
  }
  function zoomTo(k, around) {
    const wx = (around[0] - ox()) / view.k, wy = (around[1] - view.y) / view.k;
    view.k = Math.max(1, Math.min(3, k));
    view.x = around[0] - wx * view.k - (W - LW) / 2 + dock; view.y = around[1] - wy * view.k;
    clampView(); draw();
  }
  // zoom around the node in focus or open
  function zoomAnchor() {
    const n = M.nodes.get(activeId) || M.nodes.get(focusId);
    const r = cv.getBoundingClientRect();
    if (n) {
      const [x, y] = toScreen(n.x, n.y);
      if (x >= 0 && x <= W && y >= 0 && y <= H && r.top + y >= 0 && r.top + y <= window.innerHeight) return [x, y];
    }
    // else around the node nearest the middle of the part of the canvas on screen, so it stays in view
    const top = Math.max(0, -r.top), bottom = Math.min(H, window.innerHeight - r.top);
    const mid = [W / 2, bottom > top ? (top + bottom) / 2 : H / 2];
    let best = null, bd = Infinity;
    M.nodes.forEach(m => { const [x, y] = toScreen(m.x, m.y), d = Math.hypot(x - mid[0], y - mid[1]); if (d < bd) { bd = d; best = [x, y]; } });
    return best || mid;
  }

  // ---------- drawing ----------
  function roundRect(x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  const hot = () => activeId || hoverId || (document.activeElement === cv ? focusId : null);
  // a line as the eight numbers of its cubic curve: start, two control points, end
  function curve(a, b) {
    const [x1, y1] = toScreen(a.x, a.y), [x2, y2] = toScreen(b.x, b.y);
    const tx = x2 - radius(b) - 1;
    if (M.sides) { const mid = (x1 + tx) / 2; return [x1, y1, mid, y1, mid, y2, tx, y2]; }
    return [x1, y1, x1, y1 + (y2 - y1) * 0.55, tx - Math.max(28, Math.abs(tx - x1) * 0.25), y2, tx, y2];
  }
  function draw() {
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!M.nodes.size) return;
    const h = hot();
    // the lane and the boxes
    if (M.lane.length) {
      const b = rectToScreen(M.laneBox);
      g.fillStyle = hexA(C.paper2, 0.7); roundRect(b.x, b.y, b.w, b.h, 6); g.fill();
    }
    M.groups.forEach(gr => {
      const b = rectToScreen(gr), col = tint(gr.tint);
      g.fillStyle = '#FFFFFF'; roundRect(b.x, b.y, b.w, b.h, 4); g.fill();
      g.fillStyle = hexA(col, 0.05); g.fill();
      g.strokeStyle = hexA(col, 0.45); g.lineWidth = 1; g.stroke();
      g.fillStyle = col; g.fillRect(b.x + 1, b.y, b.w - 2, 3);
      g.fillStyle = C.ink; g.font = FONT(12, true); g.textAlign = 'left'; g.textBaseline = 'top';
      gr.cap.forEach((l, i) => g.fillText(l, b.x + 10, b.y + 9 + i * 14));
    });
    // links, under the nodes
    M.links.forEach(l => {
      const a = M.nodes.get(l.a), b = M.nodes.get(l.b);
      if (!a || !b) return;
      const on = h && (l.a === h || l.b === h);
      const setup = l.style === 'setup' || l.style === 'setup-inferred';
      g.strokeStyle = hexA(setup ? C.setup : C.edge, l.alpha * (on ? 0.95 : h ? 0.14 : setup ? 0.55 : 0.4));
      g.lineWidth = on ? 2.2 : 1.3;
      g.setLineDash(l.style === 'setup-inferred' ? [2, 4] : l.style === 'doc' ? [6, 4] : []);
      const c = curve(a, b);
      g.beginPath(); g.moveTo(c[0], c[1]); g.bezierCurveTo(...c.slice(2)); g.stroke();
    });
    g.setLineDash([]);
    drawLaneCaption(); // over the lines, on its own ground, so none runs through its words
    M.nodes.forEach(n => drawNode(n, h));
    M.nodes.forEach(n => drawLabel(n, h));
    const f = focusId && M.nodes.get(focusId);
    if (f && document.activeElement === cv) {
      const b = rectToScreen(f.box);
      g.lineWidth = 4; g.strokeStyle = C.paper; roundRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4, 6); g.stroke();
      g.lineWidth = 2.5; g.strokeStyle = C.ink; roundRect(b.x - 1, b.y - 1, b.w + 2, b.h + 2, 5); g.stroke();
    }
  }
  function laneCaptionBox() {
    const b = rectToScreen(M.laneBox);
    g.font = FONT(11, true);
    return {x: b.x + 5, y: b.y + 4, w: Math.max(...M.laneCap.map(l => g.measureText(l).width)) + 6, h: M.laneCap.length * 14 + 2};
  }
  function drawLaneCaption() {
    if (!M.lane.length) return;
    const b = laneCaptionBox();
    g.fillStyle = C.paper2; roundRect(b.x, b.y, b.w, b.h, 3); g.fill();
    g.fillStyle = C.muted; g.textAlign = 'left'; g.textBaseline = 'top';
    M.laneCap.forEach((l, i) => g.fillText(l, b.x + 3, b.y + 2 + i * 14));
  }
  function drawNode(n, h) {
    if (n.alpha < 0.01) return;
    const [x, y] = toScreen(n.x, n.y), r = radius(n) * (0.4 + 0.6 * n.alpha), col = tint(n.tint);
    g.globalAlpha = n.alpha;
    g.fillStyle = C.paper; g.beginPath(); g.arc(x, y, r + 2, 0, 7); g.fill(); // a surface ring keeps touching marks apart
    if (n.shape === 'ring') {
      g.strokeStyle = col; g.lineWidth = 3; g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke();
      g.fillStyle = col; g.beginPath(); g.arc(x, y, r * 0.42, 0, 7); g.fill();
    } else if (n.shape === 'doc') {
      g.setLineDash([3, 2.5]); g.lineWidth = 1.8; g.strokeStyle = col; g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke(); g.setLineDash([]);
    } else if (n.shape === 'setup') {
      g.fillStyle = C.setup; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      g.fillStyle = C.paper; g.font = 'bold ' + Math.round(r * 1.25) + 'px "MM Glyphs"'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('⚙', x, y + 0.5);
    } else {
      g.fillStyle = col; g.beginPath(); g.arc(x, y, n.shape === 'mixed' ? r - 2.5 : r, 0, 7); g.fill();
      if (n.shape === 'mixed') { g.setLineDash([3, 2.5]); g.lineWidth = 1.6; g.strokeStyle = col; g.beginPath(); g.arc(x, y, r + 0.5, 0, 7); g.stroke(); g.setLineDash([]); }
    }
    if (activeId === n.id || h === n.id) { g.lineWidth = 2; g.strokeStyle = C.ink; g.beginPath(); g.arc(x, y, r + 4, 0, 7); g.stroke(); }
    g.globalAlpha = 1;
  }
  // every node keeps its label: in its row for a store, under it for a session
  function labelBox(n) {
    const Z = sizes(), lh = Z.lh;
    g.font = FONT(Z.fs, n.id === activeId);
    const w = Math.max(...n.lines.map(l => g.measureText(l).width)), hh = n.lines.length * lh;
    if (n.group === LANE) {
      const [x, y] = toScreen(n.x, n.y);
      if (M.sides) return {x: x - radius(n) - 6 - w - 6, y: y - hh / 2 - 1, w: w + 6, h: hh + 2, align: 'right'};
      return {x: x - w / 2 - 3, y: y + radius(n) + 5, w: w + 6, h: hh + 2, align: 'center'};
    }
    const [tx] = toScreen(n.tx, 0), [, y] = toScreen(0, n.y);
    return {x: tx - 3, y: y - hh / 2 - 1, w: w + 6, h: hh + 2, align: 'left'};
  }
  function drawLabel(n, h) {
    if (n.alpha < 0.01) return;
    const b = labelBox(n), lh = sizes().lh;
    g.globalAlpha = n.alpha;
    g.fillStyle = hexA(C.paper, 0.92); roundRect(b.x, b.y, b.w, b.h, 4); g.fill();
    if (h === n.id || activeId === n.id) { g.strokeStyle = C.ink; g.lineWidth = 1; g.stroke(); }
    g.fillStyle = C.ink; g.textBaseline = 'top'; g.textAlign = b.align;
    n.lines.forEach((l, i) => g.fillText(l, b.align === 'center' ? b.x + b.w / 2 : b.align === 'right' ? b.x + b.w - 3 : b.x + 3, b.y + 2 + i * lh));
    g.globalAlpha = 1;
  }

  // ---------- fading new nodes in (none with reduced motion) ----------
  function tick() {
    let busy = false;
    const step = x => { const v = x + (1 - x) * 0.2; if (1 - v > 0.01) { busy = true; return v; } return 1; };
    M.nodes.forEach(n => { if (n.alpha < 1) n.alpha = step(n.alpha); });
    M.links.forEach(l => { if (l.alpha < 1) l.alpha = step(l.alpha); });
    draw();
    if (busy && !$('#view-constellation').hidden) requestAnimationFrame(tick); else running = false;
  }
  function kick() {
    if (reduceMotion) { settle(); draw(); return; }
    if (!running) { running = true; requestAnimationFrame(tick); }
  }
  function settle() {
    M.nodes.forEach(n => { n.alpha = 1; });
    M.links.forEach(l => { l.alpha = 1; });
  }

  // ---------- sizing ----------
  function resize() {
    const wrapEl = $('#graph-wrap');
    if (!wrapEl || wrapEl.offsetParent === null) return;
    readColors();
    const w = Math.max(280, Math.round(wrapEl.getBoundingClientRect().width));
    const key = M.nodes.size + '|' + S.full;
    // a few pixels (a scrollbar coming or going) do not move anything; a real change of width lays out again
    if (laidFor !== key || Math.abs(w - LW) > 24) {
      W = w; layout(); laidFor = key;
      view.k = 1; view.x = 0; view.y = 0;
    } else W = w;
    const want = Math.min(window.devicePixelRatio || 1, 3);
    DPR = Math.max(1, Math.min(want, Math.sqrt(16e6 / (W * H)))); // sharp on a 3x phone, within a canvas's memory
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    clampView();
    reserve();
    draw();
  }
  // where the docked details panel still sits over the right of the graph (a screen too narrow to make room
  // beside it): slide the view so the open node stays clear of it
  function reserve() {
    const d = $('#dossier');
    let shift = 0;
    const n = activeId && M.nodes.get(activeId);
    if (n && !d.hidden && !MM.isPhone()) {
      const cr = cv.getBoundingClientRect(), dr = d.getBoundingClientRect();
      const b = n.box;
      dock = 0;
      const right = rectToScreen(b).x + rectToScreen(b).w;
      const clear = dr.left - cr.left - 16;
      if (dr.left < cr.right && right > clear) shift = Math.min(right - clear, Math.max(0, rectToScreen(b).x - 8));
    }
    dock = shift;
  }

  // ---------- hit testing, pointer: tap, drag and pinch ----------
  function hit(sx, sy) {
    let best = null;
    M.nodes.forEach(n => {
      const b = rectToScreen(n.box);
      if (sx >= b.x && sx <= b.x + b.w && sy >= b.y && sy <= b.y + b.h) best = n;
    });
    return best;
  }
  const pointers = new Map();
  let gesture = null;
  const pos = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  cv.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return; // only the main button picks or drags
    pointers.set(e.pointerId, pos(e));
    if (pointers.size === 1) gesture = {type: 'tap', start: pos(e), view: {...view}};
    else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      gesture = {type: 'pinch', d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], view: {...view}};
    }
  });
  cv.addEventListener('pointermove', e => {
    const p = pos(e);
    if (!pointers.has(e.pointerId)) {
      if (e.pointerType !== 'mouse') return;
      const n = hit(p[0], p[1]);
      const id = n ? n.id : null;
      if (id !== hoverId) { hoverId = id; cv.style.cursor = n ? 'pointer' : view.k > 1 ? 'grab' : 'default'; draw(); }
      return;
    }
    pointers.set(e.pointerId, p);
    if (!gesture) return;
    if (gesture.type === 'pinch' && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]), mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      Object.assign(view, gesture.view);
      zoomTo(gesture.view.k * d / gesture.d, gesture.mid);
      view.x += mid[0] - gesture.mid[0]; view.y += mid[1] - gesture.mid[1]; clampView(); draw();
    } else if (gesture.type !== 'pinch') {
      const dx = p[0] - gesture.start[0], dy = p[1] - gesture.start[1];
      if (gesture.type === 'tap' && Math.hypot(dx, dy) > 6) gesture.type = view.k > 1 ? 'pan' : 'none';
      if (gesture.type === 'pan') {
        if (!cv.hasPointerCapture(e.pointerId)) cv.setPointerCapture(e.pointerId);
        view.x = gesture.view.x + dx; view.y = gesture.view.y + dy; clampView(); draw();
      }
    }
  });
  const endPointer = e => {
    const wasTap = gesture && gesture.type === 'tap' && pointers.size === 1;
    pointers.delete(e.pointerId);
    if (wasTap && e.type === 'pointerup') {
      const p = pos(e), n = hit(p[0], p[1]);
      if (n) { focusId = n.id; MM.openDossier(n.target, cv); }
      else if (S.open) MM.closeDossier(false);
      else if (view.k > 1) { view.x += W / 2 - p[0]; view.y += H / 2 - p[1]; clampView(); draw(); } // a tap moves the view there: no drag needed
    }
    if (!pointers.size) gesture = null;
  };
  cv.addEventListener('pointerup', endPointer);
  cv.addEventListener('pointercancel', endPointer);
  cv.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && hoverId) { hoverId = null; draw(); } });
  $('#zoom-in').addEventListener('click', () => zoomTo(view.k * 1.3, zoomAnchor()));
  $('#zoom-out').addEventListener('click', () => zoomTo(view.k / 1.3, zoomAnchor()));
  $('#zoom-reset').addEventListener('click', () => { view.k = 1; view.x = 0; view.y = 0; draw(); });

  // ---------- keyboard ----------
  function ordered() {
    return [...M.nodes.values()].sort((a, b) => (a.group === b.group ? 0 : a.group === LANE ? -1 : b.group === LANE ? 1 : 0) || a.y - b.y || a.x - b.x);
  }
  function moveFocus(dir) {
    const live = ordered();
    if (!live.length) return;
    const cur = M.nodes.get(focusId);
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
  // move the page until the focused node's box is on screen, clear of the summary that sticks to the top on a phone
  function reveal(n) {
    const b = rectToScreen(n.box), top = cv.getBoundingClientRect().top + b.y, bottom = top + b.h, bar = $('#sync').getBoundingClientRect();
    const min = (bar.height && bar.top <= 1 && bar.bottom > 0 ? bar.bottom : 0) + 8, max = window.innerHeight - 8;
    if (top < min) window.scrollBy(0, top - min); else if (bottom > max) window.scrollBy(0, Math.min(bottom - max, top - min));
  }
  function setFocus(n) {
    focusId = n.id;
    // keep the focused node on screen when zoomed in
    const [x, y] = toScreen(n.x, n.y);
    if (x < 30 || x > W - 30 || y < 30 || y > H - 30) { view.x += W / 2 - x; view.y += H / 2 - y; clampView(); }
    draw();
    if (cv.matches(':focus-visible')) reveal(n); // a mouse or a finger is already on what it pressed
    const links = M.links.filter(l => l.a === n.id || l.b === n.id).length;
    $('#graph-live').textContent = n.live + '. ' + links + (links === 1 ? ' link' : ' links') + '. Press Enter for details.';
  }
  cv.addEventListener('keydown', e => {
    if (['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)) { e.preventDefault(); moveFocus(e.key); }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); const o = ordered(); if (o.length) setFocus(e.key === 'Home' ? o[0] : o[o.length - 1]); }
    else if ((e.key === 'Enter' || e.key === ' ') && focusId && M.nodes.get(focusId)) {
      e.preventDefault();
      MM.openDossier(M.nodes.get(focusId).target, cv);
    } else if (e.key === '+' || e.key === '=') zoomTo(view.k * 1.3, zoomAnchor());
    else if (e.key === '-') zoomTo(view.k / 1.3, zoomAnchor());
  });
  cv.addEventListener('focus', () => {
    if (!focusId || !M.nodes.get(focusId)) { const o = ordered(); if (o.length) setFocus(o[0]); else $('#graph-live').textContent = M.words.empty || 'The graph is empty. Pick a way you use Claude first.'; }
    else setFocus(M.nodes.get(focusId));
  });
  cv.addEventListener('blur', () => draw());

  // ---------- the key: every shape, line and color the graph draws right now ----------
  const SW = '<svg class="ks" viewBox="0 0 22 16" width="22" height="16" aria-hidden="true" focusable="false">';
  const shapeSVG = {
    ring: t => SW + '<circle cx="11" cy="8" r="5.5" fill="#FFF" stroke="var(--' + t + ')" stroke-width="2.6"/><circle cx="11" cy="8" r="2.2" fill="var(--' + t + ')"/></svg>',
    seen: t => SW + '<circle cx="11" cy="8" r="6" fill="var(--' + t + ')"/></svg>',
    doc: t => SW + '<circle cx="11" cy="8" r="6" fill="#FFF" stroke="var(--' + t + ')" stroke-width="1.6" stroke-dasharray="3 2.2"/></svg>',
    mixed: t => SW + '<circle cx="11" cy="8" r="4" fill="var(--' + t + ')"/><circle cx="11" cy="8" r="6.6" fill="none" stroke="var(--' + t + ')" stroke-width="1.4" stroke-dasharray="3 2.2"/></svg>',
    setup: () => SW + '<circle cx="11" cy="8" r="6.5" fill="var(--setup)"/><text x="11" y="11.5" text-anchor="middle" font-size="10" fill="#FFF" font-family="MM Glyphs">⚙</text></svg>',
  };
  const lineSVG = (color, dash) => SW + '<line x1="1" y1="8" x2="21" y2="8" stroke="' + color + '" stroke-width="2"' + (dash ? ' stroke-dasharray="' + dash + '"' : '') + '/></svg>';
  const sizeSVG = SW + '<circle cx="5" cy="8" r="3" fill="var(--muted)"/><circle cx="15" cy="8" r="6" fill="var(--muted)"/></svg>';
  const SHAPE_WORDS = {ring: 'a kind of session you picked', seen: 'a store seen in a real session', doc: 'documented, not seen yet',
    mixed: 'seen in some of these sessions, documented for the rest', setup: 'only with the example setup'};
  const LINE_WORDS = [['seen', 'var(--edge)', '', 'seen in a real session'], ['doc', 'var(--edge)', '5 3', 'documented, not seen yet'],
    ['setup', 'var(--setup)', '', 'only with the example setup'], ['setup-inferred', 'var(--setup)', '1.5 3', 'only with the example setup, inferred']];
  // homes -> one key entry per color, with the places that wear it
  function homeEntries(homeIds) {
    const byTint = new Map();
    homeIds.forEach(h => {
      const home = D.homes[h];
      if (!home) return;
      if (!byTint.has(home.tint)) byTint.set(home.tint, []);
      if (!byTint.get(home.tint).includes(home.label)) byTint.get(home.tint).push(home.label);
    });
    return [...byTint].map(([t, labels]) => '<span class="li" data-key-tint="' + esc(t) + '"><span class="kbar t-' + esc(t) + '" aria-hidden="true"></span>'
      + esc(labels.join('; ')) + '</span>');
  }
  function renderKey() {
    const el = $('#graph-key');
    if (!M.nodes.size) { el.innerHTML = ''; return; }
    const nodes = [...M.nodes.values()];
    const shapes = [...new Set(nodes.map(n => n.shape))].filter(s => SHAPE_WORDS[s]);
    const lines = new Set(M.links.map(l => l.style));
    const homes = [...new Set(nodes.map(n => n.home).filter(Boolean))];
    const tints = nodes.filter(n => n.shape !== 'setup').map(n => n.tint);
    const shapeTint = s => { const n = nodes.find(x => x.shape === s); return n ? n.tint : 'muted'; };
    el.innerHTML = '<div class="krow"><span class="kh">Dots</span>' + ['ring', 'seen', 'doc', 'mixed', 'setup'].filter(s => shapes.includes(s))
      .map(s => '<span class="li" data-key="' + s + '">' + shapeSVG[s](shapeTint(s)) + (M.words[s] || SHAPE_WORDS[s]) + '</span>').join('')
      + (nodes.some(n => n.kind === 'store') ? '<span class="li" data-key="size">' + sizeSVG + (M.words.size || 'bigger dot: more of your sessions use it') + '</span>' : '') + '</div>'
      + (lines.size ? '<div class="krow"><span class="kh">Lines</span>' + LINE_WORDS.filter(([s]) => lines.has(s))
        .map(([s, c, d, w]) => '<span class="li" data-key="line-' + s + '">' + lineSVG(c, d) + w + '</span>').join('') + '</div>' : '')
      + (tints.length ? '<div class="krow"><span class="kh">Color and box: where it is kept or runs</span>' + homeEntries(homes).join('') + '</div>' : '');
  }
  // the same color key for the Columns view's legend (colored column tops, boxes and picker ticks)
  MM.homeKeyHTML = cols => {
    const homes = new Set();
    cols.forEach(c => { homes.add(c.home); MM.placements(c).forEach(({p}) => homes.add(MM.homeOf(c, p.chip))); });
    return '<span class="li homekey"><span class="kh">Color: where it is kept or runs</span>' + homeEntries([...homes]).join('') + '</span>';
  };

  // ---------- the DOM equivalent: the same graph as a list ----------
  // While the list is folded away it is still read out by a screen reader (it is the graph's text equivalent),
  // but its buttons leave the Tab order: a sighted keyboard user would otherwise step through dozens of stops they cannot see.
  function listTabs() {
    $$('#graph-list button').forEach(b => { if (S.listShown) b.removeAttribute('tabindex'); else b.tabIndex = -1; });
  }
  function renderList() {
    drawList();
    listTabs();
  }
  function drawList() {
    const el = $('#graph-list-body');
    if (S.mode === 'sources') { MM.sources.renderList(el, graphData); return; } // source mode lists by source (sources.js)
    if (!graphData || !graphData.sessions.length) { el.innerHTML = '<p>No sessions picked yet.</p>'; return; }
    el.innerHTML = '<ul class="glist">' + graphData.sessions.map(s => {
      const ls = graphData.links.filter(l => l.card === s.id);
      return '<li data-node="' + s.id + '"><button type="button" class="clink" data-target="card|' + s.id + '">'
        + GL(esc(MM.cardLabel(s.card, S.full))) + '</button> <span class="modes">' + esc(s.col.title + ' ' + s.col.subs[0]) + '</span>'
        + '<ul>' + ls.map(l => '<li data-link="' + esc(l.id) + '" data-store="' + esc(l.node) + '"><button type="button" class="clink k-' + l.kind
          + '" data-target="node|' + esc(l.node) + '">' + GL(esc((l.kind === 'setup' ? '⚙ ' : '') + MM.nodeLabel(l.chip, l.home, S.full))) + '</button> '
          + '<span class="modes">' + esc(MM.rwWords(l.p, l.r, false)) + ' · ' + esc(MM.BAND[l.band].label.toLowerCase())
          + ' · ' + MM.EV_WORDS[l.ev] + (l.r && l.r.listNote ? ' · ' + esc(l.r.listNote) : '') + (l.kind === 'setup' ? ' · example setup' : '') + '</span></li>').join('') + '</ul></li>';
    }).join('') + '</ul>';
  }
  // the list takes the graph's place, and the graph comes back in the same place
  function showMode() {
    const vc = $('#view-constellation'), t = $('#graph-list-toggle');
    vc.classList.toggle('list-mode', !!S.listShown);
    t.setAttribute('aria-expanded', String(!!S.listShown));
    t.textContent = S.listShown ? 'Show as a graph' : 'Show as a list';
    $('#graph-list').classList.toggle('sr-only', !S.listShown);
    listTabs();
  }
  $('#graph-list-toggle').addEventListener('click', () => {
    S.listShown = !S.listShown;
    showMode();
    if (!S.listShown) MM.graph.update();
  });

  MM.graph = {
    update() {
      const vc = $('#view-constellation');
      if (vc.hidden) return;
      if (!C.ink) readColors();
      rebuild();
      vc.classList.toggle('is-empty', !M.nodes.size);
      $('#graph-none').hidden = !(S.picks.size && !M.nodes.size);
      showMode();
      if (!$('#graph-wrap').offsetParent) return;
      resize();
      kick();
    },
    resize() { resize(); kick(); },
    onDossier(target) {
      activeId = target && /^(card|node)\|/.test(target) ? target.split('|')[1] : null;
      // the panel may have just taken, or given back, its share of the page's width
      if (!$('#view-constellation').hidden && $('#graph-wrap').offsetParent) { resize(); reserve(); draw(); }
    },
    // for tests and the screenshot harness: node positions and label boxes in CSS pixels relative to the canvas
    focused: () => focusId,
    nodes() {
      return [...M.nodes.values()].map(n => {
        const [x, y] = toScreen(n.x, n.y), b = labelBox(n);
        return {id: n.id, kind: n.kind, store: n.store || null, x, y, r: radius(n), label: n.label, lines: n.lines.slice(),
          box: {x: b.x, y: b.y, w: b.w, h: b.h}, hit: rectToScreen(n.box), group: n.group};
      });
    },
    regions() { return M.groups.map(gr => Object.assign({id: gr.id, label: gr.label}, rectToScreen(gr))); },
    links() { return graphData ? graphData.links.map(l => ({id: l.id, card: l.card, node: l.node, kind: l.kind, ev: l.ev})) : []; },
    curves() { return M.links.map(l => ({id: l.id, c: curve(M.nodes.get(l.a), M.nodes.get(l.b))})); },
    laneCaption() { return M.lane.length ? laneCaptionBox() : null; },
    focused() { return focusId; },
    view() { return {...view, dock}; },
    settle() { settle(); draw(); },
    // another source of nodes for the same layout, key and list; null puts the sessions back
    setModel(fn) { modelOf = fn || sessionModel; },
  };
  if (document.fonts) {
    document.fonts.ready.then(() => { laidFor = ''; if (!$('#view-constellation').hidden) MM.graph.resize(); })
      .catch(err => console.warn('Memory map: the fonts did not load; the graph keeps its first layout.', err.name));
  }
})();
