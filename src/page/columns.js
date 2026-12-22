// Columns view: the chip grid. One column per kind of session the reader picked, its session
// cards, then chips banded by when they reach a session. DOM-native: every card and chip is a button.
'use strict';
(function () {
  const {$, esc, GL, COL} = MM;
  const D = MM.data, S = MM.state;

  const KIND_ARIA = {seen: 'seen in a real session', doc: 'documented, not seen yet', setup: 'only with the example setup',
    mixed: 'seen in some of these sessions, documented for the rest'};
  const BAND = Object.fromEntries(D.columns.bands.map(b => [b.id, b]));
  const colName = col => col.title + ' ' + col.subs[0];
  // a chip's name says its column and band, since the same chip stands in several columns
  function chipHTML(col, p, i, band) {
    const c = D.chips[p.chip];
    const lit = MM.chipLit(col, p);
    const kind = MM.chipKind(col, p), writes = MM.chipWrites(col, p);
    const target = 'chip|' + col.id + '|' + p.chip;
    const aria = (S.full ? c.full : c.label) + ' (' + colName(col) + ', ' + BAND[band].label.toLowerCase() + '): ' + KIND_ARIA[kind] + (writes ? '; a session also writes it' : '; no write seen or documented')
      + (lit ? '' : '; not reached by the sessions you picked');
    return '<button type="button" class="chip ' + kind + (lit ? '' : ' dim') + '" style="--i:' + i + '"'
      + ' data-target="' + esc(target) + '" data-col="' + col.id + '" data-chip="' + p.chip + '" data-kind="' + kind + '"'
      + ' data-lit="' + (lit ? 1 : 0) + '" data-writes="' + (writes ? 1 : 0) + '" data-scope="' + MM.scopeOf(col, p.chip) + '" aria-haspopup="dialog" aria-expanded="' + (S.open === target)
      + '" aria-label="' + esc(aria) + '">' + GL(esc(MM.chipText(col, p, S.full))) + '</button>';
  }
  function cardsHTML(col) {
    return col.cards.map(k => {
      const on = MM.cardPicked(k, col);
      if (!on && (k.auto || !MM.cardOffered(k))) return '';
      const label = S.full ? k.full : k.label;
      const inner = '<span class="ck" aria-hidden="true">' + (on ? '✓' : '+') + '</span><span class="sn">' + GL(esc(label))
        + (k.sub ? '<span class="sb">' + esc(k.sub) + '</span>' : '') + '</span>'
        + (k.isNew ? '<span class="newtag">NEW</span>' : '');
      if (on) return '<button type="button" class="scard on" data-card="' + k.id + '" data-target="card|' + k.id
        + '" aria-haspopup="dialog" aria-expanded="' + (S.open === 'card|' + k.id) + '">' + inner + '</button>';
      return '<button type="button" class="scard off" data-card="' + k.id + '" data-addpick="' + k.picks.find(MM.rowOffered)
        + '" aria-label="' + esc('Add to your picks: ' + k.full) + '">' + inner + '<span class="addpill" aria-hidden="true">Add</span></button>';
    }).join('');
  }
  function bandsFor(col) {
    const out = {};
    D.columns.bands.forEach(b => { out[b.id] = (col.chips[b.id] || []).filter(p => MM.viewOk(p, col)); });
    return out;
  }
  const RC_HTML = () => '<button type="button" class="rcband" data-target="rc" aria-haspopup="dialog" aria-expanded="'
    + (S.open === 'rc') + '"><b>' + esc(D.remoteControl.title) + ':</b> ' + esc(D.remoteControl.text) + '</button>';
  // the box under a computer column: the stores kept in that side's ~/.claude, with ✎ when a session there writes one
  function dotHTML(col) {
    const placed = MM.placements(col);
    return '<div class="dt">' + esc(col.dotbox.title) + '</div>' + col.dotbox.stores.map(id => {
      const mine = placed.filter(x => MM.storeOf(col, x.p.chip) === id);
      if (!mine.length) return '';
      const writes = mine.some(x => x.p.reach.some(r => MM.reachOffered(r) && MM.reachWrites(x.p, r)));
      return '<div data-store="' + esc(id) + '">' + esc(D.stores[id].short) + (writes ? ' <span class="g" aria-hidden="true">✎</span>' : '') + '</div>';
    }).join('');
  }
  // the box under the columns is the repo store drawn large, so the Show filter hides it when it hides that store
  const repoShown = () => S.scope === 'both' || S.scope === D.stores[D.columns.repo.store].scope;
  // an empty place on the map: empty because the model has nothing there, or because the Show filter hides what it has
  function emptyHTML(col, bandIds) {
    const n = bandIds.reduce((t, b) => t + MM.hiddenIn(col, b), 0);
    return n ? '<p class="nochips" data-filtered="' + n + '">hidden by the Show filter</p>' : '<p class="nochips">nothing on this map</p>';
  }
  function repoHTML() {
    const r = D.columns.repo;
    // the ✎ is read off the chips the columns on show carry, so the box and the chips above it never disagree
    const placed = MM.activeCols().filter(c => r.columns.includes(c.id)).flatMap(c => MM.placements(c));
    const writes = x => placed.some(({p}) => x.chips.includes(p.chip) && p.reach.some(e => MM.reachOffered(e) && MM.reachWrites(p, e)));
    return '<div class="rt">' + esc(r.title) + ': ' + r.items.map(x => esc(x.label) + (writes(x) ? ' <span class="g" aria-hidden="true">✎</span>' : '')).join(' · ')
      + '</div><div class="rs">' + esc(r.sub) + '</div>';
  }
  // the boxes above the columns: the stores kept online that your picked sessions use
  function topStoresHTML() {
    const {ctxs, cover} = MM.syncCompute();
    let h = '';
    Object.entries(D.topStores).forEach(([gid, T]) => {
      const ids = Object.keys(D.stores).filter(id => D.stores[id].top === gid && cover.has(id));
      if (!ids.length) return;
      // stores used by the same sessions share a line, so no line credits a session with a store it does not use
      const lines = new Map();
      ids.forEach(id => {
        const who = cover.get(id), key = who.map(c => c.id).join(' ');
        if (!lines.has(key)) lines.set(key, {who, ids: []});
        lines.get(key).ids.push(id);
      });
      // the box opens its own details: what is kept there and which of your sessions share it
      const target = 'top|' + gid;
      h += '<button type="button" class="store t-' + T.tint + '" id="store-' + gid + '" data-target="' + target + '" aria-haspopup="dialog" aria-expanded="' + (S.open === target) + '">'
        + '<span class="st">' + esc(T.title) + '</span>'
        + [...lines.values()].map(l => '<span class="sl"><span class="sn">' + l.ids.map(id => '<span data-store="' + esc(id) + '">' + esc(D.stores[id].topLabel) + '</span>').join(' · ')
          + '</span> <span class="ss">Used by ' + esc(MM.whoText(l.who.map(c => c.name))) + '</span></span>').join('') + '</button>';
    });
  return h ? '<div class="tops">' + h + '</div>' : '';
  }

  // contiguous runs of RC columns, so a band never spans a column nobody checked a session in
  function runs(cols, rc) {
    const out = [];
    let cur = null;
    cols.forEach((c, i) => {
      if (rc.includes(c)) { if (cur && cur.end === i - 1) cur.end = i; else out.push(cur = {start: i, end: i}); }
    });
    return out;
  }

  // Rows: 1 the sides, 2 the Remote Control band (under its side's heading, over the columns it applies to),
  // 3 column heads, 4 session cards, 5-10 the bands (label row, then chips), 11 the ~/.claude boxes, 12 the repo.
  // The DOM runs column by column, so Tab and a screen reader take one column at a time; the grid lays them out side by side.
  const COLW = 560; // a column never grows wider than this, so one or two columns do not stretch across the screen
  function gridHTML(cols) {
    const n = cols.length, idx = c => cols.indexOf(c) + 1;
    let h = '<div class="map" id="colmap" style="grid-template-columns:repeat(' + n + ',minmax(0,1fr));max-width:' + (n * COLW + (n - 1) * 10) + 'px">';
    const rcRuns = runs(cols, MM.rcCols());
    D.columns.sides.forEach(side => {
      const sc = cols.filter(c => c.side === side.id);
      if (sc.length) h += '<div class="split" style="grid-row:1;grid-column:' + idx(sc[0]) + '/' + (idx(sc[sc.length - 1]) + 1)
        + '"><b>' + esc(side.title) + '</b><span>' + esc(side.sub) + '</span></div>';
    });
    D.columns.bands.forEach((b, bi) => {
      h += '<div class="bandlabel" style="grid-row:' + (5 + bi * 2) + ';grid-column:1/-1" aria-hidden="true">' + esc(b.label) + (b.sub ? ' <i>· ' + esc(b.sub) + '</i>' : '') + '</div>';
    });
    const repoCols = repoShown() ? cols.filter(c => D.columns.repo.columns.includes(c.id)) : [];
    cols.forEach((c, ci) => {
      const i = idx(c), bands = bandsFor(c);
      rcRuns.filter(r => r.start === ci).forEach(r => {
        h += '<div class="rcwrap" style="grid-row:2;grid-column:' + (r.start + 1) + '/' + (r.end + 2) + '" data-rc-span="'
          + cols.slice(r.start, r.end + 1).map(x => x.id).join(' ') + '">' + RC_HTML() + '</div>';
      });
      h += '<div class="colbg t-' + c.tint + '" style="grid-column:' + i + ';grid-row:3/11" aria-hidden="true"></div>';
      h += '<div class="cell colhead t-' + c.tint + '" style="grid-column:' + i + ';grid-row:3" data-column="' + c.id + '">'
        + '<h3 class="ct">' + esc(c.title) + '</h3>' + c.subs.map(x => '<div class="cs">' + esc(x) + '</div>').join('') + '</div>';
      h += '<div class="cell cards t-' + c.tint + '" style="grid-column:' + i + ';grid-row:4">' + cardsHTML(c) + '</div>';
      D.columns.bands.forEach((b, bi) => {
        const items = bands[b.id];
        h += '<div class="cell" style="grid-column:' + i + ';grid-row:' + (6 + bi * 2) + '" data-band="' + b.id + '" data-in="' + c.id + '">'
          + '<h4 class="sr-only">' + esc(b.label + (b.sub ? ' · ' + b.sub : '')) + '</h4>'
          + (items.length ? '<div class="chips">' + items.map((p, k) => chipHTML(c, p, k + bi * 6, b.id)).join('') + '</div>'
            : emptyHTML(c, [b.id])) + '</div>';
      });
      if (c.dotbox || repoCols.includes(c)) {
        h += '<div class="cell under t-' + c.tint + '" style="grid-column:' + i + ';grid-row:11" aria-hidden="' + (c.dotbox ? 'false' : 'true') + '">'
          + (repoCols.includes(c) ? '<span class="vline"></span>' : '')
          + (c.dotbox ? '<div class="dotbox t-' + c.tint + '">' + dotHTML(c) + '</div>' : '') + '</div>';
      }
    });
    if (repoCols.length) h += '<div class="repoband" style="grid-row:12;grid-column:' + idx(repoCols[0]) + '/-1">' + repoHTML() + '</div>';
    return h + '</div>';
  }

  // phone: bands cannot line up across columns, so each column stacks with its own band labels
  function stackHTML(cols) {
    let h = '<div class="stack" id="colmap">', lastSide = null;
    const rc = MM.rcCols();
    cols.forEach(c => {
      if (c.side !== lastSide) {
        const side = D.columns.sides.find(s => s.id === c.side);
        h += '<div class="split"><b>' + esc(side.title) + '</b><span>' + esc(side.sub) + '</span></div>';
        lastSide = c.side;
      }
      const bands = bandsFor(c);
      h += '<section class="ssec t-' + c.tint + '" data-column="' + c.id + '" aria-labelledby="sh-' + c.id + '">'
        + '<h3 class="ct" id="sh-' + c.id + '">' + esc(c.title) + ' <span class="cs">' + esc(c.subs.join(' · ')) + '</span></h3>'
        + '<div class="cards">' + cardsHTML(c) + '</div>'
        + (rc.includes(c) ? '<div class="rcwrap" data-rc-span="' + c.id + '">' + RC_HTML() + '</div>' : '');
      // a column the filter (or the map) leaves with nothing still says which of the two it is
      if (D.columns.bands.every(b => !bands[b.id].length)) h += '<div data-in="' + c.id + '">' + emptyHTML(c, D.columns.bands.map(b => b.id)) + '</div>';
      D.columns.bands.forEach((b, bi) => {
        const items = bands[b.id];
        if (!items.length) return;
        h += '<h4 class="sband" data-band="' + b.id + '">' + esc(b.label) + '</h4><div class="chips" data-band="' + b.id + '" data-in="' + c.id + '">'
          + items.map((p, k) => chipHTML(c, p, k + bi * 6, b.id)).join('') + '</div>';
      });
      h += '</section>';
      if (c.dotbox) h += '<div class="dotbox t-' + c.tint + '">' + dotHTML(c) + '</div>';
    });
    if (repoShown() && cols.some(c => D.columns.repo.columns.includes(c.id))) h += '<div class="repoband">' + repoHTML() + '</div>';
    return h + '</div>';
  }

  let keyOpen = null; // null: open on a wide screen, folded on a phone, until the reader toggles it
  // a swatch in a chip's style; not a .chip itself, so nothing mistakes the key for the map
  const sw = cls => '<span class="kchip ' + cls + '" aria-hidden="true">' + (/setup/.test(cls) ? '<span class="g">⚙</span>' : '') + '</span>';
  function keyHTML(cols) {
    const kindsShown = new Set(cols.flatMap(c => MM.placements(c).map(x => MM.chipKind(c, x.p))));
    const open = keyOpen === null ? !MM.isPhone() : keyOpen;
    return '<details class="keybox" id="mapkey"' + (open ? ' open' : '') + '><summary>Key<span class="keyhint">' + sw('seen') + 'seen' + sw('doc') + 'documented, not seen yet</span></summary><div class="legend" aria-label="Legend">'
      + '<span class="li">' + sw('seen') + 'seen in a real session</span>'
      + '<span class="li">' + sw('doc') + 'documented, not seen yet</span>'
      + (kindsShown.has('mixed') ? '<span class="li">' + sw('mixed') + 'seen in some of these sessions, documented for the rest</span>' : '')
      + (S.setup ? '<span class="li">' + sw('setup') + 'only with the example setup</span>' : '')
      + '<span class="li">' + sw('seen dim') + 'faded: not reached by the sessions you picked</span>'
      + '<span class="li"><span class="g" aria-hidden="true">✎</span> a session also writes it; no mark: no write seen or documented</span>'
      + '<span class="li"><span class="g ck" aria-hidden="true">✓</span> a kind of session you picked: select it for details</span>'
      + '<span class="li"><span class="addpill" aria-hidden="true">Add</span> not picked yet: select it to add it</span>'
      + '<span class="li"><span class="newtag">NEW</span> new on the map in December 2026</span>' + (MM.homeKeyHTML ? MM.homeKeyHTML(cols) : '') + '</div></details>';
  }
  // star: an asterisk is on the map (AGENTS.md, as a chip or in the repo box), so the footnote it points to is too
  function footHTML(star) {
    const f = D.footnotes.agents;
    return '<div class="foot"><p>Select a chip to see which of your sessions it reaches and what backs it. “Seen” means seen in the author’s own sessions; the Notes below say how.</p>'
      + (star ? '<p id="agents-footnote">* ' + esc(f.text) + (S.setup ? ' ' + esc(f.setupText) : '') + '</p>' : '') + '</div>';
  }
  document.addEventListener('toggle', e => { if (e.target.id === 'mapkey') keyOpen = e.target.open; }, true);

  MM.columns = {
    render() {
      const el = $('#view-columns');
      if (S.mode === 'sources') { MM.sources.renderColumns(el); return; } // source mode draws its own columns (sources.js)
      if (!S.picks.size) { el.innerHTML = ''; delete el.dataset.layout; return; }
      const cols = MM.activeCols();
      const narrow = window.matchMedia('(max-width: 760px)').matches;
      const focusKey = document.activeElement && document.activeElement.closest && document.activeElement.closest('#view-columns [data-target],#view-columns [data-addpick]');
      const keep = focusKey ? (focusKey.dataset.target || 'add:' + focusKey.dataset.card) : null;
      const map = cols.length ? (narrow ? stackHTML(cols) : gridHTML(cols)) : '<p class="nochips">None of your picks has a column of its own yet.</p>';
      el.innerHTML = topStoresHTML() + keyHTML(cols) + map + footHTML(/AGENTS\.md \*/.test(map));
      el.dataset.layout = narrow ? 'stack' : 'grid';
      if (keep) {
        const again = keep.startsWith('add:') ? el.querySelector('[data-card="' + CSS.escape(keep.slice(4)) + '"]')
          : el.querySelector('[data-target="' + CSS.escape(keep) + '"]');
        if (again) again.focus({preventScroll: true});
      }
    },
    COL,
  };
})();
