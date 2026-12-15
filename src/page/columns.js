// Columns view: the chip grid. One column per kind of session the reader picked, its session
// cards, then chips banded by when they reach a session. DOM-native: every card and chip is a button.
'use strict';
(function () {
  const {$, esc, GL, COL} = MM;
  const D = MM.data, S = MM.state;

  function chipHTML(col, p, i) {
    const c = D.chips[p.chip];
    const lit = MM.chipLit(col, p);
    const target = 'chip|' + col.id + '|' + p.chip;
    const kindWords = {seen: 'seen in a real session', doc: 'documented, not seen yet', setup: 'only because of your setup'}[p.kind];
    const aria = c.label + ': ' + kindWords + (p.writes ? '; the session also writes it' : '; only read')
      + (lit ? '' : '; not reached by the sessions you picked');
    return '<button type="button" class="chip ' + p.kind + (lit ? '' : ' dim') + '" style="--i:' + i + '"'
      + ' data-target="' + esc(target) + '" data-col="' + col.id + '" data-chip="' + p.chip + '" data-kind="' + p.kind + '"'
      + ' data-lit="' + (lit ? 1 : 0) + '" data-scope="' + c.scope + '" aria-haspopup="dialog" aria-expanded="' + (S.open === target)
      + '" aria-label="' + esc(aria) + '">' + GL(esc(MM.chipText(p, S.full))) + '</button>';
  }
  function cardsHTML(col) {
    return col.cards.map(k => {
      const on = MM.cardPicked(k, col);
      if (!on && k.auto) return '';
      const label = S.full ? k.full : k.label;
      const inner = '<span class="ck" aria-hidden="true">' + (on ? '✓' : '+') + '</span><span class="sn">' + GL(esc(label))
        + (k.sub ? '<span class="sb">' + esc(k.sub) + '</span>' : '') + '</span>'
        + (k.isNew ? '<span class="newtag">NEW</span>' : '');
      if (on) return '<button type="button" class="scard on" data-card="' + k.id + '" data-target="card|' + k.id
        + '" aria-haspopup="dialog" aria-expanded="' + (S.open === 'card|' + k.id) + '">' + inner + '</button>';
      return '<button type="button" class="scard off" data-card="' + k.id + '" data-addpick="' + k.picks[0]
        + '" aria-label="' + esc('Add to your picks: ' + k.full) + '">' + inner + '</button>';
    }).join('');
  }
  function bandsFor(col) {
    const out = {};
    D.columns.bands.forEach(b => { out[b.id] = (col.chips[b.id] || []).filter(MM.viewOk); });
    return out;
  }
  const RC_HTML = () => '<button type="button" class="rcband" data-target="rc" aria-haspopup="dialog" aria-expanded="'
    + (S.open === 'rc') + '"><b>' + esc(D.remoteControl.title) + ':</b> ' + esc(D.remoteControl.text) + '</button>';
  function dotHTML(col) {
    return '<div class="dt">~/.claude</div>' + col.dotbox.map(x => '<div>' + esc(x.label) + (x.writes ? ' <span class="g" aria-hidden="true">✎</span>' : '') + '</div>').join('');
  }
  function repoHTML() {
    const r = D.columns.repo;
    return '<div class="rt">' + esc(r.title) + ': ' + r.items.map(x => esc(x.label) + (x.writes ? ' <span class="g" aria-hidden="true">✎</span>' : '')).join(' · ')
      + '</div><div class="rs">' + esc(r.sub) + '</div>';
  }
  function topStoresHTML() {
    const ctxs = MM.syncCompute().ctxs;
    const used = new Set(ctxs.flatMap(c => c.st));
    const usersOf = keys => MM.whoText(ctxs.filter(c => c.st.some(s => keys.includes(s))).map(c => c.name));
    const T = D.topStores;
    let h = '';
    const acct = T.account.items.filter(([k]) => used.has(k));
    if (acct.length) h += '<div class="store t-acct" id="store-account"><div class="st">' + esc(T.account.title) + ': '
      + acct.map(a => esc(a[1])).join(' · ') + '</div><div class="ss">Used by ' + esc(usersOf(T.account.items.map(a => a[0]))) + '</div></div>';
    if (T.project.stores.some(k => used.has(k))) {
      const classic = MM.picked('ch_project') || MM.picked('cw_remote_project');
      h += '<div class="store t-plum" id="store-project"><div class="st">' + esc(T.project.title) + ': ' + esc(T.project.text) + '</div>'
        + '<div class="ss">' + esc(T.project.base) + (classic ? '; ' + esc(T.project.classic) : '') + '. Used by '
        + esc(usersOf(T.project.stores)) + '</div></div>';
    }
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

  function gridHTML(cols) {
    const n = cols.length, idx = c => cols.indexOf(c) + 1;
    let h = '<div class="map" id="colmap" style="grid-template-columns:repeat(' + n + ',minmax(0,1fr))">';
    D.columns.sides.forEach(side => {
      const sc = cols.filter(c => c.side === side.id);
      if (sc.length) h += '<div class="split" style="grid-row:1;grid-column:' + idx(sc[0]) + '/' + (idx(sc[sc.length - 1]) + 1)
        + '"><b>' + esc(side.title) + '</b><span>' + esc(side.sub) + '</span></div>';
    });
    cols.forEach(c => {
      const i = idx(c);
      h += '<div class="colbg t-' + c.tint + '" style="grid-column:' + i + ';grid-row:2/11" aria-hidden="true"></div>';
      h += '<div class="cell colhead t-' + c.tint + '" style="grid-column:' + i + ';grid-row:2" data-column="' + c.id + '">'
        + '<h3 class="ct">' + esc(c.title) + '</h3>' + c.subs.map(s => '<div class="cs">' + esc(s) + '</div>').join('') + '</div>';
      h += '<div class="cell cards t-' + c.tint + '" style="grid-column:' + i + ';grid-row:3">' + cardsHTML(c) + '</div>';
    });
    runs(cols, MM.rcCols()).forEach(r => {
      h += '<div class="rcwrap" style="grid-row:4;grid-column:' + (r.start + 1) + '/' + (r.end + 2) + '" data-rc-span="'
        + cols.slice(r.start, r.end + 1).map(c => c.id).join(' ') + '">' + RC_HTML() + '</div>';
    });
    const bands = Object.fromEntries(cols.map(c => [c.id, bandsFor(c)]));
    D.columns.bands.forEach((b, bi) => {
      const row = 5 + bi * 2;
      h += '<div class="bandlabel" style="grid-row:' + row + ';grid-column:1/-1">' + esc(b.label) + (b.sub ? ' <i>· ' + esc(b.sub) + '</i>' : '') + '</div>';
      cols.forEach(c => {
        const items = bands[c.id][b.id];
        h += '<div class="cell" style="grid-column:' + idx(c) + ';grid-row:' + (row + 1) + '" data-band="' + b.id + '" data-in="' + c.id + '">'
          + (items.length ? '<div class="chips">' + items.map((p, k) => chipHTML(c, p, k + bi * 6)).join('') + '</div>'
            : '<p class="nochips">nothing on this map</p>') + '</div>';
      });
    });
    const repoCols = cols.filter(c => D.columns.repo.columns.includes(c.id));
    cols.forEach(c => {
      if (!c.dotbox && !repoCols.includes(c)) return;
      h += '<div class="cell under t-' + c.tint + '" style="grid-column:' + idx(c) + ';grid-row:11" aria-hidden="' + (c.dotbox ? 'false' : 'true') + '">'
        + (repoCols.includes(c) ? '<span class="vline"></span>' : '')
        + (c.dotbox ? '<div class="dotbox t-' + c.tint + '">' + dotHTML(c) + '</div>' : '') + '</div>';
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
      D.columns.bands.forEach((b, bi) => {
        const items = bands[b.id];
        if (!items.length) return;
        h += '<h4 class="sband" data-band="' + b.id + '">' + esc(b.label) + '</h4><div class="chips" data-band="' + b.id + '" data-in="' + c.id + '">'
          + items.map((p, k) => chipHTML(c, p, k + bi * 6)).join('') + '</div>';
      });
      h += '</section>';
      if (c.dotbox) h += '<div class="dotbox t-' + c.tint + '">' + dotHTML(c) + '</div>';
    });
    if (cols.some(c => D.columns.repo.columns.includes(c.id))) h += '<div class="repoband">' + repoHTML() + '</div>';
    return h + '</div>';
  }

  function legendHTML() {
    const f = D.footnotes.agents;
    return '<div class="legend" aria-label="Legend">'
      + '<span class="li"><span class="chip seen sample" aria-hidden="true">chip</span>seen in a real session</span>'
      + '<span class="li"><span class="chip doc sample" aria-hidden="true">chip</span>documented, not seen yet</span>'
      + (S.setup ? '<span class="li"><span class="chip setup sample" aria-hidden="true"><span class="g">⚙</span> chip</span>only because of your setup</span>' : '')
      + '<span class="li"><span class="chip seen dim sample" aria-hidden="true">chip</span>faded: not reached by the sessions you picked</span>'
      + '<span class="li"><span class="g" aria-hidden="true">✎</span> the session also writes it; no mark: only read</span>'
      + '<span class="li"><span class="newtag">NEW</span> new on the map in December 2026</span></div>'
      + '<div class="foot"><p>Lines join a column to the stores its sessions use. Chips draw no arrows. Tap a chip to see which of your sessions it reaches and what backs it.</p>'
      + '<p id="agents-footnote">* ' + esc(f.text) + (S.setup ? ' ' + esc(f.setupText) : '') + '</p></div>';
  }

  MM.columns = {
    render() {
      const el = $('#view-columns');
      if (!S.picks.size) { el.innerHTML = ''; return; }
      const cols = MM.activeCols();
      const narrow = window.matchMedia('(max-width: 760px)').matches;
      const focusKey = document.activeElement && document.activeElement.closest && document.activeElement.closest('#view-columns [data-target],#view-columns [data-addpick]');
      const keep = focusKey ? (focusKey.dataset.target || 'add:' + focusKey.dataset.card) : null;
      el.innerHTML = topStoresHTML()
        + (cols.length ? (narrow ? stackHTML(cols) : gridHTML(cols)) : '<p class="nochips">None of your picks has a column of its own yet.</p>')
        + legendHTML();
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
