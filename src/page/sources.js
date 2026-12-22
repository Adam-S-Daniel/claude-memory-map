// Start from a memory source: the page's second way in. The reader picks memory sources
// (MM_DATA.sources: each one is a set of chips) and both views show their reach: every kind of
// session a source's chips reach, whatever the reader ticked in the session-first picker.
//
// Nothing here is a table of facts. A source's reach IS the reach entries of its chips in
// data/model.json: one link per (column, band, chip placement, reach entry), with that entry's own
// evidence, and what is on the map is asked of core.js (viewOk, chipOffered, reachOffered, ...).
// Sentences that say something about Claude come from data/reach-sources.json (MM_DATA.sourceMode).
//
// How this file joins the page: core.js draws through MM.columns.render() or MM.graph.update() on
// every change, so this file's own parts (the source list, the reach summary, the notes) are drawn
// just before either (see "joining core's render" below); columns.js and dossier.js hand over to
// renderColumns and dossierHTML while S.mode is 'sources'; the Constellation draws this mode's
// graph through MM.graph.setModel(graphModel) and lists it with renderList; the address keys mode= and src= are one entry in MM.urlHooks; and every change the
// reader makes here goes through MM.changed(), as every change in core.js does.
'use strict';
(function () {
  const {$, $$, esc, GL, COLS, COL, CARD, ROW} = MM;
  const D = MM.data, S = MM.state;
  const SM = D.sourceMode;
  const SOURCES = D.sources;
  const SRC = MM.table(Object.fromEntries(SOURCES.map(s => [s.id, s])));
  const SRC_OF = MM.table({});
  SOURCES.forEach(s => s.chips.forEach(c => { SRC_OF[c] = s; }));
  const HOMES = Object.keys(D.homes);
  const BANDS = D.columns.bands;
  // which way in the reader chose and the sources they picked (both in the address), and what is
  // not in the address: the filter text, and which summary blocks the reader folded
  Object.assign(S, {mode: 'sessions', sources: new Set(), srcFilter: '', srcFold: new Map()});

  // ---------- what is on the map ----------
  // core.js answers "is this placement on the map" for the state as it is. To ask the same of another
  // state (no Show filter, the other side of the setup switch) the state is changed for the one call.
  function probe(over, fn) {
    const was = {};
    Object.keys(over).forEach(k => { was[k] = S[k]; S[k] = over[k]; });
    try { return fn(); } finally { Object.assign(S, was); }
  }
  // Every link of the sources: one per reach entry the classic option offers. where says how the map,
  // as it is set, treats it: 'on' (drawn), 'scope' (only the Show filter hides it), 'other' (it is on
  // the map only on the other side of the setup switch).
  function allLinks() {
    const out = [];
    COLS.forEach(col => BANDS.forEach(b => (col.chips[b.id] || []).forEach(p => {
      const src = SRC_OF[p.chip];
      if (!src || !MM.chipOffered(p.chip)) return;
      const where = MM.viewOk(p, col) ? 'on' : probe({scope: 'both'}, () => MM.viewOk(p, col)) ? 'scope' : 'other';
      const home = MM.homeOf(col, p.chip), node = p.chip + '@' + home;
      p.reach.forEach(r => {
        if (!CARD[r.card] || !MM.reachOffered(r)) return;
        out.push({id: r.card + '>' + node, card: r.card, col: col.id, node, chip: p.chip, home, band: b.id, p, r, source: src.id, where,
          kind: MM.reachKind(p, r), ev: MM.evidenceKind(r), writes: MM.reachWrites(p, r), wk: MM.writeKind(p, r), rows: (r.rows || []).filter(MM.rowOffered),
          store: MM.storeOf(col, p.chip), scope: MM.scopeOf(col, p.chip)});
      });
    })));
    return out;
  }
  // what one place holds: the shared stores its links end in, and the chips there that are no shared store
  function storesAt(ls) {
    const stores = [], loose = [];
    ls.forEach(l => {
      if (l.store) { if (!stores.includes(l.store)) stores.push(l.store); } else if (!loose.includes(l.chip)) loose.push(l.chip);
    });
    return {stores, loose};
  }
  // one source's reach on the map as it is set
  function reachOf(s, all, cards) {
    const mine = all.filter(l => l.source === s.id);
    const links = mine.filter(l => l.where === 'on');
    const scoped = mine.filter(l => l.where === 'scope');
    const reached = new Set(links.map(l => l.card));
    // kinds of session the Show filter alone keeps out of sight: listed neither as reached nor as not shown reached
    const filtered = new Set(scoped.map(l => l.card).filter(c => !reached.has(c)));
    // and those the map shows it reaching only on the other side of the setup switch: the map has evidence for them
    const across = new Set(mine.filter(l => l.where === 'other').map(l => l.card).filter(c => !reached.has(c) && !filtered.has(c)));
    const places = HOMES.filter(h => links.some(l => l.home === h)).map(h => {
      const ls = links.filter(l => l.home === h);
      return Object.assign({home: h, links: ls, cards: cards.filter(c => ls.some(l => l.card === c.card.id))}, storesAt(ls));
    });
    const kept = storesAt(links);
    // the places are separate stores only when the model names a shared store at every place and no two places name the same
    const separate = places.length > 1 && places.every(pl => pl.stores.length > 0)
      && new Set(places.map(pl => pl.stores.slice().sort().join(' '))).size === places.length;
    return {source: s, mine, links, scoped, reached, filtered, across, places, kept, separate,
      elsewhere: cards.filter(c => across.has(c.card.id)),
      unreached: cards.filter(c => !reached.has(c.card.id) && !filtered.has(c.card.id) && !across.has(c.card.id)),
      otherView: !links.length && !scoped.length && mine.length > 0, scopeOnly: !links.length && scoped.length > 0};
  }
  // everything one render needs, computed from the reach data each time
  function compute() {
    const all = allLinks();
    const listed = SOURCES.filter(s => all.some(l => l.source === s.id));
    const cards = COLS.flatMap(col => col.cards.filter(MM.cardOffered).map(card => ({col, card})));
    const picked = listed.filter(s => S.sources.has(s.id));
    const per = picked.map(s => reachOf(s, all, cards));
    const links = per.flatMap(r => r.links);
    return {all, listed, cards, picked, per, links, total: cards.length};
  }
  const homesOf = (s, all) => HOMES.filter(h => all.some(l => l.source === s.id && l.home === h));

  // ---------- words ----------
  const KIND_WORDS = Object.fromEntries(Object.entries(MM.KIND_WORDS).map(([k, v]) => [k, v.charAt(0).toLowerCase() + v.slice(1)]));
  const bandWord = id => MM.BAND[id].label.toLowerCase();
  const colName = col => col.title + ' · ' + col.subs[0];
  // The headings the reach summary lists sessions under: a family of data/reach-sources.json (a project's
  // conversation and its threads, which run in different columns) stands where its first session stands;
  // every other session stays under its column.
  const FAMILY = MM.table({});
  SM.families.forEach(f => f.cards.forEach(c => { FAMILY[c] = f; }));
  function sections(cs) {
    const out = new Map();
    COLS.forEach(col => cs.filter(c => c.col === col).forEach(c => {
      const f = FAMILY[c.card.id], id = f ? f.id : col.id;
      if (!out.has(id)) out.set(id, {id, tint: f ? f.tint : col.tint, name: f ? f.title : colName(col), cards: []});
      out.get(id).cards.push(c);
    }));
    return [...out.values()];
  }
  // in a family the label also says where the session runs, as it does in the graph
  const nameOf = card => FAMILY[card.id] && !S.full ? MM.cardLabel(card, false) : S.full ? card.full : card.label;
  // a link that holds for some of a card's picker rows only names the kinds of session those rows are
  function rowsNote(l) {
    if (!l.rows.length || l.rows.length >= CARD[l.card].card.picks.filter(MM.rowOffered).length) return '';
    const names = l.rows.map(id => {
      const s = D.sessions.find(x => x.card === l.card && x.picks.includes(id));
      return s ? (!S.classic && s.solo) || s.name : ROW[id].label;
    });
    return ' · only: ' + [...new Set(names)].join('; ');
  }
  // one link in words: MM.rwWords says a write that was seen apart from one only the docs describe; the rest follows
  // the session-first list of links (constellation.js), so the two modes say the same link the same way
  const linkWords = l => MM.rwWords(l.p, l.r, false) + ' · ' + bandWord(l.band) + ' · ' + MM.EV_WORDS[l.ev] + rowsNote(l)
    + (l.r.listNote ? ' · ' + l.r.listNote : '') + (l.kind === 'setup' ? ' · example setup' : '');
  const kinds = n => n + (n === 1 ? ' kind of session' : ' kinds of session');
  // A count of kinds of session reached says nothing of how well each is backed, and a source can reach many on
  // paper and none in practice. So every such count is followed by how many were seen in a real session.
  const seenIn = links => new Set(links.filter(l => l.ev === 'observed').map(l => l.card)).size;
  const backing = (seen, n) => (!n ? '' : seen === n ? (n === 1 ? 'seen in a real session' : 'all seen in real sessions')
    : !seen ? (n === 1 ? 'not seen in a real session yet' : 'none seen in a real session yet')
      : seen + ' seen in real sessions, ' + (n - seen) + ' not seen yet');
  const backed = (links, n) => (n ? ' · ' + backing(seenIn(links), n) : '');
  // what a source is, in words: a source made of several chips says each on a line of its own
  const fullHTML = (s, cls) => (s.chips.length > 1 ? '<ul class="' + cls + ' parts">' + s.chips.map(c => '<li>' + esc(D.chips[c].full) + '</li>').join('') + '</ul>'
    : '<p class="' + cls + '">' + esc(s.full) + '</p>');
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const SCOPE_WORDS = {across: 'Carries across projects and repos', within: 'Stays in one project or repo'};
  const scopesOf = mine => ['across', 'within'].filter(x => mine.some(l => l.scope === x));
  const scopeTag = mine => '<span class="scopetag">' + esc(scopesOf(mine).map(x => SCOPE_WORDS[x]).join(' · ')) + '</span>';
  // the kind a chip or a store shows for the links it stands for, as core.js and dossier.js work it out
  function kindOf(ls) {
    if (ls.every(l => l.kind === 'setup')) return 'setup';
    const rest = ls.filter(l => l.kind !== 'setup'), seen = rest.filter(l => l.kind === 'seen').length;
    return seen === rest.length ? 'seen' : seen ? 'mixed' : 'doc';
  }
  // the header's own names for the two sides of the setup switch, and for the Show filter's choice
  const VIEW_NAME = {1: $('#setup-toggle [data-setup="1"] .ph-hide').textContent, 0: $('#setup-toggle [data-setup="0"] .ph-hide').textContent};
  const showName = () => 'Show: ' + $('#scope').selectedOptions[0].textContent;
  // A chip's text for the links it stands for here. MM.chipText marks ✎ from the sessions ticked in the
  // other mode; here every session counts, so the mark comes from these links' own reach entries.
  const chipLabel = (p, writes) => (p.kind === 'setup' ? '⚙ ' : '') + (S.full ? D.chips[p.chip].full : D.chips[p.chip].label) + (writes ? ' ✎' : '');
  // a chip drawn small beside a link, in that link's own kind
  const miniChip = l => '<span class="chip ' + l.kind + ' sample">' + GL(esc(chipLabel(l.p, l.writes))) + '</span>';
  // the footnotes the chips on show carry (sourceMode.footnoteChips)
  function footnotes(chips) {
    return Object.entries(SM.footnoteChips).filter(([, list]) => list.some(c => chips.includes(c))).map(([key]) => {
      const f = D.footnotes[key];
      return {key, f, text: '* ' + f.text + (S.setup && f.setupText ? ' ' + f.setupText : '')};
    });
  }
  // the offer to switch to the other side of the setup switch, and the one to lift the Show filter (core.js handles that button)
  const viewOffer = () => '<button type="button" class="smallbtn" data-src-view="' + (S.setup ? 0 : 1) + '">'
    + GL(esc((S.setup ? 'Show “' : '⚙ Show “') + VIEW_NAME[S.setup ? 0 : 1] + '”')) + '</button>';
  const scopeOffer = () => '<button type="button" class="linkbtn" data-scope-reset>Show everything</button>';
  const otherViewText = () => (S.setup ? SM.stockOnly : SM.setupOnly);
  // what the model says a place's links end in: a shared store by name, or no shared store
  function storeLine(pl) {
    const parts = [];
    const named = pl.stores.length + (pl.loose.length ? 1 : 0) > 1; // more than one answer at this place: say which chips each is about
    const chipsOf = pred => [...new Set(pl.links.filter(pred).map(l => D.chips[l.chip].label))].join(', ');
    pl.stores.forEach(id => {
      const st = D.stores[id];
      parts.push('<span data-store="' + esc(id) + '">' + (named ? GL(esc(chipsOf(l => l.store === id))) + ': part' : 'Part') + ' of <b>' + esc(MM.storeLabel(id)) + '</b>'
        + (st.shareIf ? ', shared only ' + esc(st.shareIf) : '') + '.</span>');
    });
    if (pl.loose.length) parts.push('<span data-notshared>' + (named ? GL(esc(chipsOf(l => !l.store))) + ': ' + esc(SM.notShared.charAt(0).toLowerCase() + SM.notShared.slice(1)) : esc(SM.notShared)) + '</span>');
    return parts.join(' ');
  }

  // ---------- mode and picks: every change goes through MM.changed() (close the details, draw, write the address) ----------
  const count = () => compute().picked.length;
  function focusLater(sel) {
    const el = typeof sel === 'string' ? $(sel) : sel;
    if (el) el.focus({preventScroll: true});
  }
  function setMode(mode) {
    mode = mode === 'sources' ? 'sources' : 'sessions';
    if (S.mode === mode) return;
    S.mode = mode;
    // with nothing picked in the mode the reader lands in, the list they pick from is open
    if (!(mode === 'sources' ? count() : S.picks.size)) MM.setPickerOpen(true);
    MM.changed();
  }
  function set(ids) {
    S.sources = new Set(ids.filter(id => SRC[id]));
    MM.changed();
  }

  // ---------- the address: mode= and src= ----------
  // mode=sources only in source mode; src=<picked sources in model order, joined by dots> whenever any is picked
  const inOrder = has => SOURCES.map(s => s.id).filter(has);
  // set by apply, read by the next draw: an address was applied (a link, Back or Forward), and how the picker stood before
  let applied = 0, afterApply = null;
  MM.urlHooks.push({
    decode(p) {
      const named = (p.get('src') || '').split('.');
      return {mode: p.get('mode') === 'sources' ? 'sources' : 'sessions', src: inOrder(id => named.includes(id))};
    },
    // a link to a source that only the classic option offers turns that option on, as a link to a classic row does
    classic: v => v.src.some(id => !SRC[id].chips.some(c => probe({classic: false}, () => MM.chipOffered(c)))),
    snapshot: () => ({mode: S.mode, src: inOrder(id => S.sources.has(id))}),
    apply(v) {
      afterApply = {initial: !applied++, pickerWas: S.pickerOpen};
      S.mode = v.mode;
      S.sources = new Set(v.src);
    },
    encode: v => (v.mode === 'sources' ? [['mode', 'sources']] : []).concat(v.src.length ? [['src', v.src.join('.')]] : []),
  });

  // ---------- the source list (in the picker's place) ----------
  let listKey = null;
  const groupOpen = new Map(); // which groups of the list the reader folded
  document.addEventListener('toggle', e => {
    if (e.target.matches && e.target.matches('#src-groups details.srcgroup')) groupOpen.set(e.target.dataset.home, e.target.open);
  }, true);
  function buildList(M) {
    const groups = new Map();
    M.listed.forEach(s => {
      const hs = homesOf(s, M.all);
      const key = hs.length === 1 ? hs[0] : 'multi';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({s, hs});
    });
    const order = HOMES.filter(h => groups.has(h)).concat(groups.has('multi') ? ['multi'] : []);
    $('#src-groups').innerHTML = order.map(key => {
      const h = D.homes[key];
      const rows = groups.get(key).map(({s, hs}) => {
        const tick = hs.length === 1 ? '<span class="tick" aria-hidden="true"></span>'
          : '<span class="tick multi" aria-hidden="true">' + hs.map(x => '<i class="t-' + D.homes[x].tint + '"></i>').join('') + '</span>';
        return '<label class="prow srow' + (hs.length === 1 ? ' t-' + D.homes[hs[0]].tint : '') + '" data-source="' + s.id + '">'
          + '<input type="checkbox" id="src-' + s.id + '" data-srcpick="' + s.id + '">' + tick
          + '<span class="rl"><span data-src-label></span>'
          + (hs.length > 1 ? '<span class="rn">' + esc(hs.map(x => D.homes[x].short).join(' · ')) + '</span>' : '')
          + '<span class="rn setuponly" data-src-setuponly hidden>' + GL(esc('⚙ ' + KIND_WORDS.setup)) + '</span>'
          + '<span class="shownote" data-src-scopenote></span></span></label>';
      }).join('');
      return '<details class="pgroup srcgroup"' + (groupOpen.get(key) === false ? '' : ' open') + ' data-home="' + key + '"><summary><span class="ph">'
        + esc(h ? h.label : 'Kept in more than one place') + '</span><span class="pc" data-src-groupcount></span>'
        + '<span class="ps">' + esc(h ? h.sub : 'each place is named under the source') + '</span></summary>' + rows + '</details>';
    }).join('');
  }
  function haystack(s, M) {
    return [s.label, s.full].concat(s.chips.flatMap(c => [D.chips[c].label, D.chips[c].full]),
      homesOf(s, M.all).flatMap(h => [D.homes[h].label, D.homes[h].short])).join(' ').toLowerCase();
  }
  function syncList(M) {
    const key = M.listed.map(s => s.id + ':' + homesOf(s, M.all).join('+')).join(',');
    if (key !== listKey) { buildList(M); listKey = key; }
    const tokens = S.srcFilter.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0, dimmed = 0;
    M.listed.forEach(s => {
      const row = $('#src-groups label[data-source="' + s.id + '"]');
      const mine = M.all.filter(l => l.source === s.id);
      row.querySelector('input').checked = S.sources.has(s.id);
      row.querySelector('[data-src-label]').textContent = S.full ? s.full : s.label;
      const setupOnly = mine.every(l => l.p.view === 'setup');
      row.querySelector('[data-src-setuponly]').hidden = !setupOnly;
      if (setupOnly) row.dataset.setuponly = '1'; else delete row.dataset.setuponly;
      // the Show filter marks a source it hides all of; it never blocks a pick
      const outside = S.scope !== 'both' && !mine.some(l => l.scope === S.scope);
      row.classList.toggle('showdim', outside);
      row.querySelector('[data-src-scopenote]').textContent = outside ? ' — hidden by the Show filter' : '';
      if (outside) dimmed++;
      const match = tokens.every(t => haystack(s, M).includes(t));
      row.hidden = !match;
      if (match) shown++;
    });
    $$('#src-groups details.srcgroup').forEach(g => {
      const rows = $$('label[data-source]', g);
      g.hidden = rows.every(r => r.hidden);
      const n = rows.filter(r => r.querySelector('input').checked).length;
      g.querySelector('[data-src-groupcount]').textContent = n ? n + ' picked' : '';
    });
    const n = M.picked.length;
    $('#src-count').textContent = n + ' picked';
    $('#src-clear').hidden = !n;
    $('#src-done').hidden = !n;
    $('#src-done').textContent = (n === 1 ? 'Show its reach' : 'Show their reach') + ' (' + n + ' picked)';
    $('#src-filter-status').innerHTML = !tokens.length ? ''
      : shown ? esc(shown + ' of ' + M.listed.length + ' sources match')
        : 'No source matches “' + esc(S.srcFilter.trim()) + '”. <button type="button" class="linkbtn" data-src-filterclear>Clear the filter</button>';
    $('#src-scopenote').innerHTML = !dimmed ? ''
      : 'Dimmed sources are hidden by “' + esc(showName()) + '”. You can still pick them. ' + scopeOffer();
    if ($('#src-filter').value !== S.srcFilter) $('#src-filter').value = S.srcFilter;
  }

  // ---------- the reach summary (in the sync summary's place) ----------
  // one place a source is kept. Within a column, sessions whose links say the same thing share one
  // line, so "five kinds of session, each reads it at start" is said once, not five times.
  function placeHTML(pl, r) {
    const h = D.homes[pl.home], multi = r.places.length > 1;
    let body = '';
    sections(pl.cards).forEach(sec => {
      const groups = new Map();
      sec.cards.forEach(({card}) => {
        const ls = pl.links.filter(l => l.card === card.id);
        const sig = ls.map(l => [l.node, l.band, l.kind, l.ev, l.wk, rowsNote(l), l.r.listNote || ''].join('|')).join('||');
        if (!groups.has(sig)) groups.set(sig, {cards: [], ls});
        groups.get(sig).cards.push(card);
      });
      body += '<div class="rcol t-' + sec.tint + '" data-col="' + sec.id + '"><h5 class="colname"><span class="inlinetick" aria-hidden="true"></span>' + esc(sec.name) + '</h5>'
        + [...groups.values()].map(g => '<div class="rgroup"><ul class="rcards">'
          + g.cards.map(card => '<li data-card="' + card.id + '"><button type="button" class="clink" data-target="card|' + card.id + '" aria-haspopup="dialog">'
            + GL(esc(nameOf(card))) + '</button></li>').join('') + '</ul>'
          + '<ul class="rlinks"' + (g.cards.length > 1 ? ' aria-label="Each of these ' + g.cards.length + '"' : '') + '>'
          + g.ls.map((l, i) => '<li data-glink="' + esc(l.node) + '" data-band="' + l.band + '" data-kind="' + l.kind
            + '" data-ev="' + l.ev + '" data-writes="' + (l.writes ? 1 : 0) + '" data-wk="' + l.wk + '" data-chip="' + l.chip + '">'
            + (g.cards.length > 1 && !i ? '<span class="each">each: </span>' : '') + miniChip(l)
            + ' <span class="modes">' + esc(linkWords(l)) + '</span></li>').join('') + '</ul></div>').join('') + '</div>';
    });
    // a source with no shared store anywhere says so once, above its places; otherwise each place names what it holds
    const store = r.kept.stores.length ? '<p class="pstore">' + storeLine(pl) + '</p>' : '';
    return '<section class="rplace t-' + h.tint + '" data-place="' + pl.home + '" data-reached="' + pl.cards.length + '">'
      + '<h4><span class="pn">' + esc(h.label) + '</span> <span class="who">'
      + esc((h.sub ? h.sub + ' · ' : '') + (multi ? 'this one reaches ' : 'reaches ') + kinds(pl.cards.length)) + '</span></h4>'
      + store + '<div class="rcols">' + body + '</div></section>';
  }
  function cardListHTML(cs, attr) {
    return '<ul class="rnonelist">' + sections(cs).map(sec => '<li data-col="' + sec.id + '"><span class="colname">' + esc(sec.name) + ':</span> '
      + sec.cards.map(c => '<span ' + attr + '="' + c.card.id + '">' + GL(esc(nameOf(c.card))) + '</span>').join(', ') + '</li>').join('') + '</ul>';
  }
  // the kinds of session the map shows this source reaching only on the other side of the setup switch
  const elsewhereWords = () => 'Shown only in “' + VIEW_NAME[S.setup ? 0 : 1] + '”';
  function noneHTML(r, attr) {
    if (!r.unreached.length) return '<p class="none">' + (r.filtered.size || r.across.size ? 'Every other kind of session on this map is shown reached.' : 'Every kind of session on this map is shown reached.') + '</p>';
    return cardListHTML(r.unreached, attr) + '<p class="absence">' + esc(SM.absence) + '</p>';
  }
  // what the Show filter keeps out of sight for one source, with the way to lift it
  function scopeNote(r) {
    if (!r.scoped.length) return '';
    const n = r.scoped.length, m = r.filtered.size;
    const what = r.scopeOnly ? 'everything the map shows this source reaching: ' + plural(n, 'link', 'links') + ' to ' + kinds(m)
      : plural(n, 'more link', 'more links') + ' of this source' + (m ? ', and with ' + (n === 1 ? 'it ' : 'them ') + plural(m, 'more kind of session', 'more kinds of session') : '');
    return '<p class="rnote" data-scope-hidden="' + n + '">“' + esc(showName()) + '” hides ' + what + '. ' + scopeOffer() + '</p>';
  }
  // sources the model keeps apart from this one though a reader may think of them together (sourceMode.relatedSources)
  function relatedHTML(s, M) {
    const rel = (SM.relatedSources[s.id] || []).filter(id => M.listed.some(x => x.id === id));
    return rel.map(id => '<p class="rnote" data-related="' + id + '">' + esc(SM.related) + ' ' + (S.sources.has(id)
      ? '<b>' + esc(SRC[id].label) + '</b> (picked).'
      : '<button type="button" class="smallbtn" data-src-add="' + id + '">Add ' + esc(SRC[id].label) + '</button>') + ' <span class="relfull">' + esc(SRC[id].full) + '</span></p>').join('');
  }
  function sourceBlock(r, M, open) {
    const s = r.source, n = r.reached.size, multi = r.places.length > 1;
    const num = r.otherView ? 'in “' + esc(VIEW_NAME[S.setup ? 1 : 0]) + '” the map shows it reaching <b>' + n + ' of ' + M.total + '</b> kinds of session'
      : r.scopeOnly ? 'with “' + esc(showName()) + '” the map shows it reaching <b>' + n + ' of ' + M.total + '</b> kinds of session'
        : (multi ? 'kept in ' + r.places.length + ' places · between them they reach ' : 'reaches ')
          + '<b>' + n + ' of ' + M.total + '</b> kinds of session on this map' + esc(backed(r.links, n));
    let body = fullHTML(s, 'rfull');
    if (r.otherView) body += '<p class="rnote">' + esc(otherViewText()) + ' ' + viewOffer() + '</p>';
    else if (r.scopeOnly) body += scopeNote(r);
    else {
      body += scopeNote(r);
      if (r.separate) body += '<p class="rnote" data-separate>' + esc(SM.perPlace) + '</p>';
      if (!r.kept.stores.length) body += '<p class="rnote" data-notshared>' + esc(SM.notShared) + '</p>';
      body += '<div class="rgrid"><div class="rreach"><h4 class="rlabel">Reaches</h4>' + r.places.map(pl => placeHTML(pl, r)).join('') + '</div>'
        + '<div class="rnone">' + (r.elsewhere.length ? '<div class="relse"><h4 class="rlabel">' + esc(elsewhereWords()) + '</h4>'
          + cardListHTML(r.elsewhere, 'data-else-card') + '<p>' + viewOffer() + '</p></div>' : '')
        + '<h4 class="rlabel">Nothing on this map shows it reaching</h4>' + noneHTML(r, 'data-card') + '</div></div>'
        + '<p class="rmore"><button type="button" class="clink" data-target="source|' + s.id + '" aria-haspopup="dialog">The evidence for every link</button></p>';
    }
    body += relatedHTML(s, M);
    return '<details class="rsrc" data-source="' + s.id + '" data-reached="' + n + '" data-total="' + M.total + '" data-hidden="' + r.scoped.length + '"' + (open ? ' open' : '') + '>'
      + '<summary><span class="rname">' + esc(s.label) + '</span><span class="rnum">' + num + '</span>' + scopeTag(r.mine) + '</summary>'
      + '<div class="rbody">' + body + '</div></details>';
  }
  function renderSummary(M) {
    const el = $('#reach');
    el.hidden = !M.picked.length;
    document.body.dataset.reach = el.hidden ? 'off' : 'on';
    if (el.hidden) { $('#reach-body').innerHTML = ''; $('#reach-count').textContent = ''; return; }
    const union = new Set(M.links.map(l => l.card)).size;
    const one = M.per[0];
    $('#reach-count').innerHTML = '<span class="rk-label">Reach</span> ' + (M.per.length === 1
      ? esc(one.source.label + ': ' + one.reached.size + ' of ' + M.total + ' kinds of session'
        + (one.otherView ? ' in “' + VIEW_NAME[S.setup ? 1 : 0] + '”' : one.scopeOnly ? ' with “' + showName() + '”' : '') + backed(one.links, one.reached.size))
      : esc(M.per.length + ' memory sources · ' + union + ' of ' + M.total + ' kinds of session reached by at least one' + backed(M.links, union)));
    // one picked source starts open; several start folded so the map stays in sight. What the reader folds or opens is kept
    const active = document.activeElement;
    const keep = active && active.closest && active.closest('#reach-body') ? (active.dataset.target ? 't:' + active.dataset.target
      : active.matches('summary') ? 's:' + active.parentElement.dataset.source : null) : null;
    $('#reach-body').innerHTML = M.per.map(r => sourceBlock(r, M,
      S.srcFold.has(r.source.id) ? S.srcFold.get(r.source.id) : M.per.length === 1)).join('');
    if (keep) {
      const again = keep.startsWith('t:') ? $('#reach-body [data-target="' + CSS.escape(keep.slice(2)) + '"]')
        : $('#reach-body .rsrc[data-source="' + CSS.escape(keep.slice(2)) + '"] > summary');
      if (again) again.focus({preventScroll: true});
    }
  }

  // ---------- chrome shared with session-first mode: put back exactly when the reader leaves ----------
  const ORIG = {heading: $('#picker-h').textContent, canvas: $('#graph').getAttribute('aria-label'), listHead: $('#graph-list h2').textContent};
  function render() {
    const on = S.mode === 'sources';
    const after = afterApply;
    afterApply = null;
    document.body.dataset.mode = S.mode;
    $$('#mode-switch [data-mode]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.mode === S.mode)));
    $('#src-picker').hidden = !on;
    $('#picker-h').textContent = on ? 'Which memory sources?' : ORIG.heading;
    $('#graph').setAttribute('aria-label', on ? 'Constellation of the memory sources you picked and the kinds of session they reach' : ORIG.canvas);
    $('#graph-list h2').textContent = on ? 'The memory sources you picked and the sessions they reach' : ORIG.listHead;
    MM.graph.setModel(on ? graphModel : null);
    // a picked source the classic option no longer offers is dropped, in either mode, as core.js drops a classic row
    let M = compute();
    if (S.sources.size !== M.picked.length) {
      S.sources = new Set(M.picked.map(s => s.id));
      M = compute();
    }
    if (!on) {
      // session-first: nothing of the source list is in the page, so the session picker is the only set of rows there
      $('#src-groups').innerHTML = '';
      $('#src-scopenote').innerHTML = '';
      listKey = null;
      $('#reach').hidden = true;
      document.body.dataset.reach = 'off';
      $('#src-empty').hidden = true;
      $('#src-viewnote').hidden = true;
      $('#src-done').hidden = true;
      return;
    }
    syncList(M);
    const n = M.picked.length;
    // An address was just applied (a link, Back or Forward). core.js opens or folds the picker by the
    // session picks; in this mode what counts is the sources: open with none picked, folded on a link
    // that names some, and otherwise as the reader left it.
    if (after) {
      const want = n ? (after.initial ? false : after.pickerWas) : true;
      if (S.pickerOpen !== want) MM.setPickerOpen(want);
    }
    $('#picker-summary').textContent = n ? n + (n === 1 ? ' source' : ' sources') + ' picked' : 'nothing picked yet';
    renderSummary(M);
    $('#src-empty').hidden = n > 0;
    // sources are picked, but the map as it is set has nothing of theirs to draw
    const note = $('#src-viewnote');
    note.hidden = !(n > 0 && !M.links.length);
    note.innerHTML = note.hidden ? '' : '<p class="hint">Nothing to draw here: the map as it is set shows nothing of '
      + (n === 1 ? 'the source you picked' : 'the sources you picked') + '. '
      + (M.per.some(r => r.otherView) ? viewOffer() + ' ' : '') + (M.per.some(r => r.scoped.length) ? scopeOffer() : '') + '</p>';
  }
  function buildOnce() {
    $('#src-lede').textContent = SM.lede;
    $('#src-starts').innerHTML = '<span>Or start from one of these:</span>' + SM.starts.filter(id => SRC[id]).map(id =>
      '<button type="button" class="startbtn" data-src-start="' + id + '">' + esc(SRC[id].label) + '</button>').join('');
    if (SM.starts.length && SRC[SM.starts[0]]) $('#src-filter').placeholder = 'for example ' + SRC[SM.starts[0]].label;
    if (MM.isPhone()) { $('#reach-toggle').setAttribute('aria-expanded', 'false'); $('#reach').classList.add('collapsed'); }
  }
  buildOnce();

  // ---------- joining core's render ----------
  // core.js ends every draw in MM.columns.render() or MM.graph.update(): a pick, the setup switch, the
  // Show filter, the classic option, labels, a view change, an applied address. This mode's own parts are
  // drawn first each time, so they never lag behind the state.
  const drawColumns = MM.columns.render.bind(MM.columns), updateGraph = MM.graph.update.bind(MM.graph);
  MM.columns.render = () => { render(); drawColumns(); };
  // (the graph's own "none of your picks has a session" line is about the session picks: this mode has its own note)
  MM.graph.update = () => { render(); updateGraph(); if (S.mode === 'sources') $('#graph-none').hidden = true; };

  // ---------- Columns view in source mode ----------
  function cardBtn(col, card, M) {
    const by = M.per.filter(r => r.reached.has(card.id)).map(r => r.source.label);
    const on = by.length > 0, target = 'card|' + card.id;
    const aria = (S.full ? card.full : card.label) + (on ? ': reached by ' + by.join(', ') : ': nothing on this map shows the sources you picked reaching it');
    return '<button type="button" class="scard src ' + (on ? 'on' : 'off') + '" data-card="' + card.id + '" data-col="' + col.id + '" data-reached="' + (on ? 1 : 0)
      + '" data-target="' + target + '" aria-haspopup="dialog" aria-expanded="' + (S.open === target) + '" aria-label="' + esc(aria) + '">'
      + '<span class="rk' + (on ? ' on' : '') + '" aria-hidden="true"></span><span class="sn">' + GL(esc(S.full ? card.full : card.label))
      + (card.sub ? '<span class="sb">' + esc(card.sub) + '</span>' : '') + '</span></button>';
  }
  const cardsOf = (col, M) => M.cards.filter(c => c.col === col).map(c => cardBtn(col, c.card, M)).join('');
  // the picked sources' chips of one column, by band: a placement shows when one of its reach entries is a link
  function bandsFor(col, M) {
    const out = {};
    BANDS.forEach(b => {
      out[b.id] = (col.chips[b.id] || []).map(p => ({p, ls: M.links.filter(l => l.p === p)})).filter(x => x.ls.length);
    });
    return out;
  }
  function chipBtn(col, {p, ls}, i, M, band) {
    const c = D.chips[p.chip], kind = kindOf(ls), writes = ls.some(l => l.writes), target = 'chip|' + col.id + '|' + p.chip;
    const reached = new Set(ls.map(l => l.card)).size, of = M.cards.filter(x => x.col === col).length, src = SRC_OF[p.chip];
    const aria = (S.full ? c.full : c.label) + ' (' + col.title + ' ' + col.subs[0] + ', ' + bandWord(band) + '): ' + KIND_WORDS[kind]
      + (writes ? '; a session also writes it' : '; no write seen or documented')
      + (src.chips.length > 1 ? '; part of ' + src.label : '') + '; reaches ' + reached + ' of ' + of + ' kinds of session in this column';
    return '<button type="button" class="chip ' + kind + '" style="--i:' + i + '" data-target="' + esc(target) + '" data-col="' + col.id + '" data-chip="' + p.chip
      + '" data-kind="' + kind + '" data-writes="' + (writes ? 1 : 0) + '" data-source="' + SRC_OF[p.chip].id + '" data-scope="' + ls[0].scope
      + '" aria-haspopup="dialog" aria-expanded="' + (S.open === target) + '" aria-label="' + esc(aria) + '">' + GL(esc(chipLabel(p, writes))) + '</button>';
  }
  const NOCHIPS = '<p class="nochips">nothing from the sources you picked</p>';
  const COLW = 560; // the widest a column grows, as in columns.js, so one or two columns do not stretch across the screen
  function gridHTML(cols, M) {
    const idx = c => cols.indexOf(c) + 1;
    let h = '<div class="map srcmap" id="colmap" style="grid-template-columns:repeat(' + cols.length + ',minmax(0,1fr));max-width:'
      + (cols.length * COLW + (cols.length - 1) * 10) + 'px">';
    D.columns.sides.forEach(side => {
      const sc = cols.filter(c => c.side === side.id);
      if (sc.length) h += '<div class="split" style="grid-row:1;grid-column:' + idx(sc[0]) + '/' + (idx(sc[sc.length - 1]) + 1)
        + '"><b>' + esc(side.title) + '</b><span>' + esc(side.sub) + '</span></div>';
    });
    cols.forEach(c => {
      const i = idx(c);
      h += '<div class="colbg t-' + c.tint + '" style="grid-column:' + i + ';grid-row:2/' + (5 + BANDS.length * 2) + '" aria-hidden="true"></div>'
        + '<div class="cell colhead t-' + c.tint + '" style="grid-column:' + i + ';grid-row:2" data-column="' + c.id + '">'
        + '<h3 class="ct">' + esc(c.title) + '</h3>' + c.subs.map(s => '<div class="cs">' + esc(s) + '</div>').join('') + '</div>'
        + '<div class="cell cards t-' + c.tint + '" style="grid-column:' + i + ';grid-row:3">' + cardsOf(c, M) + '</div>';
    });
    const bands = Object.fromEntries(cols.map(c => [c.id, bandsFor(c, M)]));
    BANDS.filter(b => cols.some(c => bands[c.id][b.id].length)).forEach((b, bi) => {
      const row = 5 + bi * 2;
      h += '<div class="bandlabel" style="grid-row:' + row + ';grid-column:1/-1">' + esc(b.label) + (b.sub ? ' <i>· ' + esc(b.sub) + '</i>' : '') + '</div>';
      cols.forEach(c => {
        const items = bands[c.id][b.id];
        h += '<div class="cell" style="grid-column:' + idx(c) + ';grid-row:' + (row + 1) + '" data-band="' + b.id + '" data-in="' + c.id + '">'
          + (items.length ? '<div class="chips">' + items.map((x, k) => chipBtn(c, x, k + bi * 6, M, b.id)).join('') + '</div>' : NOCHIPS) + '</div>';
      });
    });
    return h + '</div>';
  }
  // phone: each column stacks with its own band labels, as in session-first mode
  function stackHTML(cols, M) {
    let h = '<div class="stack srcmap" id="colmap">', lastSide = null;
    cols.forEach(c => {
      if (c.side !== lastSide) {
        const side = D.columns.sides.find(s => s.id === c.side);
        h += '<div class="split"><b>' + esc(side.title) + '</b><span>' + esc(side.sub) + '</span></div>';
        lastSide = c.side;
      }
      const bands = bandsFor(c, M);
      h += '<section class="ssec t-' + c.tint + '" data-column="' + c.id + '" aria-labelledby="sh-' + c.id + '">'
        + '<h3 class="ct" id="sh-' + c.id + '">' + esc(c.title) + ' <span class="cs">' + esc(c.subs.join(' · ')) + '</span></h3>'
        + '<div class="cards">' + cardsOf(c, M) + '</div>';
      BANDS.forEach((b, bi) => {
        const items = bands[b.id];
        if (!items.length) return;
        h += '<h4 class="sband" data-band="' + b.id + '">' + esc(b.label) + '</h4><div class="chips" data-band="' + b.id + '" data-in="' + c.id + '">'
          + items.map((x, k) => chipBtn(c, x, k + bi * 6, M, b.id)).join('') + '</div>';
      });
      h += '</section>';
    });
    return h + '</div>';
  }
  // The key, in the shape columns.js gives it: a folding box of swatches. It stays as the reader left it.
  const sw = cls => '<span class="kchip ' + cls + '" aria-hidden="true">' + (/setup/.test(cls) ? '<span class="g">⚙</span>' : '') + '</span>';
  function keyHTML(M, cols) {
    const was = $('#mapkey'), open = was ? was.open : !MM.isPhone();
    const mixed = cols.some(c => Object.values(bandsFor(c, M)).flat().some(x => kindOf(x.ls) === 'mixed'));
    // the color key speaks only of the chips on show: each column, cut down to the picked sources' placements
    const shown = cols.map(c => Object.assign({}, c, {chips: Object.fromEntries(BANDS.map(b => [b.id, (c.chips[b.id] || []).filter(p => M.links.some(l => l.p === p))]))}));
    return '<details class="keybox" id="mapkey"' + (open ? ' open' : '') + '><summary>Key</summary><div class="legend" aria-label="Legend">'
      + '<span class="li"><span class="rk on" aria-hidden="true"></span>a kind of session a source you picked reaches: select it for details</span>'
      + '<span class="li"><span class="rk" aria-hidden="true"></span>nothing on this map shows them reaching it</span>'
      + '<span class="li">' + sw('seen') + esc(KIND_WORDS.seen) + '</span>'
      + '<span class="li">' + sw('doc') + esc(KIND_WORDS.doc) + '</span>'
      + (mixed ? '<span class="li">' + sw('mixed') + esc(KIND_WORDS.mixed) + '</span>' : '')
      + (S.setup ? '<span class="li">' + sw('setup') + esc(KIND_WORDS.setup) + '</span>' : '')
      + '<span class="li"><span class="g" aria-hidden="true">✎</span> a session also writes it; no mark: no write seen or documented</span>'
      + (MM.homeKeyHTML ? MM.homeKeyHTML(shown) : '') + '</div></details>';
  }
  function colFootHTML(M) {
    const notes = footnotes(M.links.map(l => l.chip));
    return '<div class="foot"><p>A column is here because a source you picked reaches a session in it, and it lists every kind of session it holds. A chip is one part of a source, placed at the moment it reaches a session. Select a chip or a session to see what backs it. “Seen” means seen in the author’s own sessions; the Notes below say how.</p>'
      + notes.map(n => '<p data-footnote="' + n.key + '">' + esc(n.text) + '</p>').join('') + '</div>';
  }
  function renderColumns(el) {
    const M = compute();
    if (!M.links.length) { el.innerHTML = ''; return; }
    const cols = COLS.filter(c => M.links.some(l => l.col === c.id));
    const narrow = window.matchMedia('(max-width: 760px)').matches;
    const active = document.activeElement;
    const keep = active && active.closest && active.closest('#view-columns [data-target]') ? active.dataset.target : null;
    el.innerHTML = keyHTML(M, cols) + (narrow ? stackHTML(cols, M) : gridHTML(cols, M)) + colFootHTML(M);
    el.dataset.layout = narrow ? 'stack' : 'grid';
    if (keep) {
      const again = el.querySelector('[data-target="' + CSS.escape(keep) + '"]');
      if (again) again.focus({preventScroll: true});
    }
  }

  // ---------- Constellation in source mode ----------
  // the same {sessions, links, stores} shape as MM.links(): the picked sources' links, whatever sessions are ticked
  function links() {
    const M = compute();
    const stores = new Map();
    M.links.forEach(l => {
      if (!stores.has(l.node)) stores.set(l.node, {id: l.node, chip: l.chip, home: l.home, store: l.store, source: l.source, links: []});
      stores.get(l.node).links.push(l);
    });
    stores.forEach(st => { st.kind = kindOf(st.links); });
    const reached = new Set(M.links.map(l => l.card));
    return {sessions: M.cards.filter(c => reached.has(c.card.id)).map(c => ({id: c.card.id, col: c.col, card: c.card})),
      links: M.links, stores: [...stores.values()], picked: M.picked.length};
  }
  // That graph as constellation.js draws one (MM.graph.setModel): the reached kinds of session in the lane, each
  // store in the box of the place it is kept. data is what the list and MM.graph.links() read; words replace the
  // lines of the key and the captions that speak of "the sessions you picked".
  function graphModel() {
    const g = links();
    const lane = g.sessions.map(s => ({id: s.id, kind: 'session', shape: 'ring', tint: s.col.tint, home: s.col.home,
      label: MM.cardLabel(s.card, S.full), live: 'Session: ' + MM.cardLabel(s.card, S.full), target: 'card|' + s.id}));
    const groups = new Map(HOMES.map(h => [h, null]));
    g.stores.forEach(st => {
      const h = D.homes[st.home];
      if (!groups.get(st.home)) groups.set(st.home, {id: st.home, label: h.label, tint: h.tint, side: h.anchor[1] < 0.5 ? 'top' : 'bottom', nodes: []});
      const label = (st.kind === 'setup' ? '⚙ ' : '') + MM.nodeLabel(st.chip, st.home, S.full);
      groups.get(st.home).nodes.push({id: st.id, kind: 'store', shape: st.kind, store: st.kind, tint: h.tint, home: st.home, label,
        live: 'Store: ' + label + ', ' + h.label.charAt(0).toLowerCase() + h.label.slice(1) + ', part of ' + SRC[st.source].label,
        weight: new Set(st.links.map(l => l.card)).size, target: 'node|' + st.id});
    });
    const one = g.picked === 1;
    return {lane, groups: [...groups.values()].filter(Boolean), data: g,
      links: g.links.map(l => ({id: l.id, a: l.card, b: l.node, style: l.kind === 'setup' ? (l.ev === 'inferred' ? 'setup-inferred' : 'setup') : l.kind})),
      words: {lane: one ? 'KINDS OF SESSION THIS SOURCE REACHES' : 'KINDS OF SESSION THESE SOURCES REACH',
        ring: 'a kind of session a source you picked reaches', size: 'bigger dot: more of these kinds of session use it',
        empty: g.picked ? 'The graph is empty. The map as it is set shows nothing of the sources you picked.' : 'The graph is empty. Pick a memory source first.'}};
  }
  // the DOM equivalent: each picked source, its stores, and under each store the sessions it reaches
  function renderList(el, g) {
    if (!g || !g.stores.length) {
      el.innerHTML = '<p>' + (count() ? 'The map as it is set shows nothing of the sources you picked.' : 'No memory source picked yet.') + '</p>';
      return;
    }
    el.innerHTML = SOURCES.filter(s => g.stores.some(st => st.source === s.id)).map(s => '<h3 class="gsrc">' + esc(s.label) + '</h3><ul class="glist">'
      + g.stores.filter(st => st.source === s.id).map(st => '<li data-node="' + esc(st.id) + '"><button type="button" class="clink k-' + st.kind
        + '" data-target="node|' + esc(st.id) + '">' + GL(esc((st.kind === 'setup' ? '⚙ ' : '') + MM.nodeLabel(st.chip, st.home, S.full))) + '</button> <span class="modes">'
        + esc(D.homes[st.home].label) + '</span><ul>' + st.links.map(l => '<li data-link="' + esc(l.id) + '" data-card="' + l.card + '" data-band="' + l.band
          + '" data-kind="' + l.kind + '" data-ev="' + l.ev + '" data-writes="' + (l.writes ? 1 : 0) + '" data-wk="' + l.wk + '"><button type="button" class="clink" data-target="card|' + l.card + '">'
          + GL(esc(MM.cardLabel(CARD[l.card].card, S.full))) + '</button> <span class="modes">' + esc(linkWords(l)) + '</span></li>').join('') + '</ul></li>').join('')
      + '</ul>').join('');
  }

  // ---------- dossiers in source mode ----------
  const head = (title, sub) => '<h2 id="dossier-title" tabindex="-1">' + title + '</h2>' + (sub ? '<div class="kind">' + sub + '</div>' : '');
  const kindChip = kind => sw(kind);
  // one link with its own evidence, as the session-first dossiers show it
  function evcard(l, title, here) {
    return '<div class="evcard" data-evlink="' + esc(l.id) + '" data-band="' + l.band + '" data-evidence="' + l.ev + '" data-writes="' + (l.writes ? 1 : 0) + '" data-wk="' + l.wk + '"' + (here ? ' data-here="1"' : '') + '><h3>'
      + title + ' <span class="modes">· ' + esc(linkWords(l)) + '</span></h3>' + MM.evidenceHTML(l.r) + '</div>';
  }
  const cardTitle = l => GL(esc(MM.cardLabel(CARD[l.card].card, false)));
  const storeTitle = l => GL(esc((l.kind === 'setup' ? '⚙ ' : '') + MM.nodeLabel(l.chip, l.home, false)));
  function docsHTML(chips, shown) {
    const qs = [...new Set(chips.flatMap(c => D.chips[c].quotes || []))].filter(q => !shown.includes('data-quote="' + q + '"'));
    return qs.length ? '<dt>Docs</dt><dd>' + qs.map(MM.quoteHTML).join('') + '</dd>' : '';
  }
  const footHTML = chips => footnotes(chips).map(n => '<div class="fn">' + esc(n.text) + (n.f.quote || []).map(MM.quoteHTML).join('') + '</div>').join('');
  const placeLine = home => '<p class="home"><span class="sw t-' + D.homes[home].tint + '" aria-hidden="true"></span>' + esc(D.homes[home].label)
    + (D.homes[home].sub ? ' · ' + esc(D.homes[home].sub) : '') + '</p>';

  function sourceDossier(id) {
    const M = compute();
    const r = M.per.find(x => x.source.id === id);
    if (!r) return '';
    const s = r.source, multi = r.places.length > 1;
    let h = head(esc(s.label), 'A memory source ' + scopeTag(r.mine)) + fullHTML(s, 'full');
    if (r.otherView) return h + '<p class="rnote">' + esc(otherViewText()) + '</p><p>' + viewOffer() + '</p>';
    if (r.scopeOnly) return h + scopeNote(r);
    const ev = r.places.map(pl => (multi ? '<h3 class="evplace"><span class="sw t-' + D.homes[pl.home].tint + '" aria-hidden="true"></span>' + esc(D.homes[pl.home].label) + '</h3>' : '')
      + pl.links.map(l => evcard(l, cardTitle(l) + (s.chips.length > 1 ? ' <span class="modes">· ' + GL(esc(D.chips[l.chip].label)) + '</span>' : ''))).join('')).join('');
    h += scopeNote(r) + '<dl><dt>Kept in</dt><dd>' + r.places.map(pl => placeLine(pl.home) + (r.kept.stores.length ? '<p class="pstore">' + storeLine(pl) + '</p>' : '')).join('')
      + (r.separate ? '<p class="caveat" data-separate>' + esc(SM.perPlace) + '</p>' : '')
      + (!r.kept.stores.length ? '<p class="caveat" data-notshared>' + esc(SM.notShared) + '</p>' : '') + '</dd>'
      + '<dt>Reaches</dt><dd><p>' + r.reached.size + ' of ' + M.total + ' kinds of session on this map' + esc(backed(r.links, r.reached.size)) + '.</p>' + ev + '</dd>'
      + (r.elsewhere.length ? '<dt>Other view</dt><dd class="relse"><p>' + esc(elsewhereWords()) + ':</p>' + cardListHTML(r.elsewhere, 'data-else-card')
        + '<p>' + viewOffer() + '</p></dd>' : '')
      + '<dt>Not shown</dt><dd><p>Nothing on this map shows it reaching:</p>' + noneHTML(r, 'data-none-card') + '</dd>'
      + docsHTML(s.chips, ev) + '</dl>';
    return h + footHTML(r.links.map(l => l.chip));
  }
  // a store (one chip at one place); from a chip in the Columns view, that column's sessions come first
  function storeDossier(nodeId, colId) {
    const M = compute();
    const ls = M.links.filter(l => l.node === nodeId);
    if (!ls.length) return '';
    const {chip, home, source, store, scope} = ls[0], c = D.chips[chip], s = SRC[source], kind = kindOf(ls);
    const here = colId ? ls.filter(l => l.col === colId) : [], rest = colId ? ls.filter(l => l.col !== colId) : ls;
    const ev = (here.length ? '<h3 class="evplace">In this column: ' + esc(colName(COL[colId])) + '</h3>' + here.map(l => evcard(l, cardTitle(l), true)).join('') : '')
      + (here.length && rest.length ? '<h3 class="evplace">The same store, in other columns</h3>' : '') + rest.map(l => evcard(l, cardTitle(l))).join('');
    const siblings = [...new Set(M.links.filter(l => l.chip === chip && l.node !== nodeId).map(l => l.node))];
    const sibStores = new Set(M.links.filter(l => l.chip === chip).map(l => l.store || ''));
    const shared = store ? 'Part of <b>' + esc(MM.storeLabel(store)) + '</b>' + (D.stores[store].shareIf ? ', shared only ' + esc(D.stores[store].shareIf) : '') + '.' : esc(SM.notShared);
    return head(GL(esc((kind === 'setup' ? '⚙ ' : '') + MM.nodeLabel(chip, home, false))), kindChip(kind) + esc(MM.KIND_WORDS[kind]))
      + placeLine(home) + (c.where ? '<p class="caveat">' + esc(c.where) + '</p>' : '')
      + '<p class="scopetag">' + esc(SCOPE_WORDS[scope]) + '</p><p class="full">' + esc(c.full) + '</p>'
      + '<dl><dt>Part of</dt><dd><button type="button" class="clink" data-target="source|' + s.id + '">' + esc(s.label) + '</button> <span class="modes">the source you picked</span></dd>'
      + '<dt>Shared?</dt><dd data-shared="' + esc(store || '') + '">' + shared + '</dd>'
      + '<dt>Reaches</dt><dd><p>' + kinds(new Set(ls.map(l => l.card)).size) + ' on this map.</p>' + ev + '</dd>'
      + (siblings.length ? '<dt>Also kept</dt><dd>' + (sibStores.size === siblings.length + 1 && !sibStores.has('') ? '<p class="seehint">' + esc(SM.perPlace) + '</p>' : '')
        + siblings.map(n => '<button type="button" class="clink" data-target="node|' + esc(n) + '">'
          + esc(MM.nodeLabel(chip, n.split('@')[1], false)) + '</button>').join(' ') + '</dd>' : '')
      + docsHTML([chip], ev) + '</dl>' + footHTML([chip]);
  }
  // the way from a session card back to session-first mode: add it to the reader's picks
  function pickBridge(col, card) {
    if (card.auto) return '<p class="notpicked">' + esc(card.auto) + '.</p>';
    const rows = (card.picks || []).filter(MM.rowOffered);
    const go = '<button type="button" class="smallbtn" data-src-gosessions>See it in “how I use Claude”</button>';
    if (MM.cardPicked(card, col)) return '<p><span class="g" aria-hidden="true">✓</span> Among your picks in “how I use Claude”.</p>' + go;
    if (!rows.length) return '';
    return '<button type="button" class="smallbtn" data-src-addpick="' + rows[0] + '">Add this session to my picks</button>'
      + '<p class="seehint">It gets ticked for “how I use Claude”. You stay here.</p>';
  }
  function cardDossier(cardId) {
    if (!CARD[cardId] || !MM.cardOffered(CARD[cardId].card)) return '';
    const {col, card} = CARD[cardId];
    const M = compute();
    if (!M.picked.length) return '';
    const by = M.per.map(r => ({r, ls: r.links.filter(l => l.card === cardId)})).filter(x => x.ls.length);
    const ev = by.map(({r, ls}) => '<h3 class="evplace">' + esc(r.source.label) + '</h3>' + ls.map(l => evcard(l, '<button type="button" class="clink k-' + l.kind
      + '" data-target="node|' + esc(l.node) + '">' + storeTitle(l) + '</button>')).join('')).join('');
    // a kind of session the Show filter alone keeps a picked source from is not said to be unreached
    const hidden = M.per.filter(r => r.filtered.has(cardId)).length;
    // nor is one the map shows it reaching on the other side of the setup switch
    const across = M.per.filter(r => r.across.has(cardId));
    const bridge = pickBridge(col, card);
    const own = (card.observed ? '<p>Seen in real sessions of this kind: ' + card.observed.map(x => '<code>' + esc(x) + '</code>').join(', ') + '.</p>' : '')
      + (card.quote || []).map(MM.quoteHTML).join('')
      + (card.inferred ? '<p class="inferred"><b>Inferred.</b> ' + esc(card.inferred) + '</p>' : '')
      + (card.caveat ? '<p class="caveat"><b>Caveat.</b> ' + esc(card.caveat) + '</p>' : '');
    const none = hidden ? '<p class="notpicked" data-scope-hidden="' + hidden + '">“' + esc(showName()) + '” hides what the map shows reaching this kind of session from '
      + (M.picked.length === 1 ? 'the source you picked' : plural(hidden, 'source', 'sources') + ' you picked') + '. ' + scopeOffer() + '</p>'
      : across.length ? '<p class="notpicked" data-other-view="' + across.length + '">' + esc(elsewhereWords() + ': ' + across.map(r => r.source.label).join(', ')) + '. '
        + viewOffer() + '</p>'
      : '<p class="notpicked">Nothing on this map shows the ' + (M.picked.length === 1 ? 'source' : 'sources')
        + ' you picked reaching this kind of session.</p><p class="caveat">' + esc(SM.absence) + '</p>';
    return head(GL(esc(card.full)), '<span class="sw t-' + col.tint + '" aria-hidden="true"></span>' + esc(col.title + ' ' + col.subs.join(' · ')))
      + '<dl><dt>Reached by</dt><dd>' + (ev || none) + '</dd>'
      + (bridge ? '<dt>Your picks</dt><dd class="bridge">' + bridge + '</dd>' : '')
      + (own ? '<dt>This session</dt><dd>' + own + '</dd>' : '')
      + '</dl>' + footHTML(by.flatMap(x => x.ls.map(l => l.chip)));
  }
  // dossier targets in source mode: source|<source id>, node|<chip>@<home>, chip|<column id>|<chip id>, card|<card id>
  function dossierHTML(target) {
    const [type, a, b] = target.split('|');
    if (type === 'source') return sourceDossier(a);
    if (type === 'node') return storeDossier(a, null);
    if (type === 'chip') return COL[a] && D.chips[b] ? storeDossier(b + '@' + MM.homeOf(COL[a], b), a) : '';
    if (type === 'card') return cardDossier(a);
    return '';
  }
  // session-first dossiers of a chip or a store end with the way into source mode
  function withBridge(html, chipId) {
    const s = SRC_OF[chipId];
    if (!html || !s || !allLinks().some(l => l.source === s.id)) return html;
    return html + '<div class="bridge"><button type="button" class="smallbtn" data-src-bridge="' + s.id + '">See everything ' + esc(s.label) + ' reaches</button>'
      + '<p class="seehint">Opens “start from a memory source” with it picked.</p></div>';
  }

  // ---------- events ----------
  const sumOf = id => $('#reach-body .rsrc[data-source="' + CSS.escape(id) + '"] > summary');
  document.addEventListener('click', e => {
    // remember which summary blocks the reader folds or opens (the click comes before the toggle)
    const sum = e.target.closest('#reach-body .rsrc > summary');
    if (sum) { S.srcFold.set(sum.parentElement.dataset.source, !sum.parentElement.open); return; }
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.mode && t.closest('#mode-switch')) { setMode(t.dataset.mode); return; }
    if (t.id === 'src-clear') { MM.setPickerOpen(true); set([]); focusLater('#src-filter'); return; }
    if (t.id === 'src-done') {
      MM.setPickerOpen(false);
      $('#main').scrollIntoView({block: 'start'});
      focusLater('#view-switch [aria-checked="true"]');
      return;
    }
    if (t.id === 'reach-toggle') {
      const open = t.getAttribute('aria-expanded') !== 'true';
      t.setAttribute('aria-expanded', String(open));
      $('#reach').classList.toggle('collapsed', !open);
      return;
    }
    if (t.dataset.srcFilterclear !== undefined) { S.srcFilter = ''; syncList(compute()); focusLater('#src-filter'); return; }
    if (t.dataset.srcStart) { MM.setPickerOpen(false); set([t.dataset.srcStart]); focusLater(sumOf(t.dataset.srcStart) || '#reach-toggle'); return; }
    if (t.dataset.srcAdd) {
      const id = t.dataset.srcAdd;
      S.srcFold.set(id, true);
      set([...S.sources, id]);
      focusLater(sumOf(id) || '#reach-toggle');
      return;
    }
    if (t.dataset.srcView !== undefined) {
      // the offer presses the header's own switch, so whatever that switch does (redraw, address) happens once, there
      const block = t.closest('.rsrc'), target = t.closest('#dossier') ? S.open : null, opener = S.opener;
      $('#setup-toggle [data-setup="' + (t.dataset.srcView === '1' ? 1 : 0) + '"]').click();
      if (target) MM.openDossier(target, opener);
      else focusLater((block && sumOf(block.dataset.source)) || '#reach-toggle');
      return;
    }
    if (t.dataset.srcBridge) {
      S.sources = new Set([t.dataset.srcBridge]);
      S.srcFold.delete(t.dataset.srcBridge);
      MM.setPickerOpen(false);
      setMode('sources');
      const sum2 = sumOf(t.dataset.srcBridge);
      if (sum2) { if (MM.isPhone() && $('#reach').classList.contains('collapsed')) $('#reach-toggle').click(); sum2.focus(); }
      return;
    }
    if (t.dataset.srcAddpick) {
      const target = S.open, opener = S.opener;
      MM.setPick(t.dataset.srcAddpick, true); // closes the details, as any change of picks does
      MM.openDossier(target, opener);
      focusLater('#dossier [data-src-gosessions]');
      return;
    }
    if (t.dataset.srcGosessions !== undefined) { setMode('sessions'); focusLater('#mode-switch [aria-checked="true"]'); }
  });
  document.addEventListener('change', e => {
    const id = e.target.dataset && e.target.dataset.srcpick;
    if (!id) return;
    const next = new Set(S.sources);
    if (e.target.checked) next.add(id); else next.delete(id);
    set([...next]);
  });
  $('#src-filter').addEventListener('input', e => { S.srcFilter = e.target.value; if (S.mode === 'sources') syncList(compute()); });
  // Once sources are picked and the reader turns to the map, the list folds into its rail, as the picker
  // does in the other mode. core.js decides that by the session picks, so in this mode the answer is
  // set here, after core's own: folded with sources picked, otherwise left as it was.
  $('#main').addEventListener('click', e => {
    if (S.mode !== 'sources' || MM.isPhone() || e.target.closest('#dossier')) return;
    const was = S.pickerOpen;
    setTimeout(() => {
      const want = count() ? false : was;
      if (S.mode === 'sources' && S.pickerOpen !== want) MM.setPickerOpen(want);
    }, 0);
  });

  MM.sources = {render, renderColumns, links, graphModel, renderList, dossierHTML, withBridge, set, setMode, count};
})();
