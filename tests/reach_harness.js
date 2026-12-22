// What the source-first mode ("start from a memory source") should show for a state, and how to read
// what it does show. Shared by tests/tests_reach.js and tests/tests_permutations.js so both hold the
// page to the same reading of tests/oracle.js. setUI and snapPage run in the page; the rest run here.
'use strict';
module.exports = function makeReachHarness(MODEL, REACH, O) {
const SM = REACH.sourceMode;
// ======================= the expectation: tests/oracle.js =======================
const uniq = a => [...new Set(a)];
const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const DEF = {sources: [], classic: false, setup: false, scope: 'both', view: 'columns', full: false, picks: [], mode: 'sources'};
const want = st => O.reach(Object.assign({}, DEF, st));
const hashFor = st => { const h = want(st).hash; return h ? '#' + h : ''; };
const TABLE = O.sourceTable();
const SRC = Object.fromEntries(TABLE.map(s => [s.id, s]));
const EVERY = TABLE.map(s => s.id);
const CARD = Object.fromEntries(MODEL.columns.list.flatMap(c => c.cards.map(k => [k.id, k])));
const BAND = Object.fromEntries(MODEL.columns.bands.map(b => [b.id, b.label.toLowerCase()]));
const ROWS = Object.fromEntries(MODEL.picker.groups.flatMap(g => g.rows.filter(r => r.id)).map(r => [r.id, r]));
// A link in words, as the page's list of links says it: what the session does with the source, when, and
// what backs that. A write is the reach entry's own; one that only the docs describe, on a link a real
// session was seen reading, is said apart from the read.
const EV_WORD = {observed: 'seen', quote: 'documented', inferred: 'inferred'};
const rwWords = l => (l.wk === 'doc' && l.observed.length ? 'reads; writes (documented, not seen)' : l.writes ? 'reads and writes' : 'reads');
const linkPhrase = l => rwWords(l) + ' · ' + BAND[l.band] + ' · ' + EV_WORD[l.ev];
// a link that holds for some of a card's picker rows names the kinds of session those rows are
function rowNames(l, classic){
  if (!l.rows.length || l.rows.length >= l.allRows.length) return [];
  return uniq(l.rows.map(id => { const s = MODEL.sessions.find(x => x.card === l.card && x.picks.includes(id)); return norm(s ? ((!classic && s.solo) || s.name) : ROWS[id].label); }));
}
const observedGroups = l => uniq(l.observed.map(k => (/^observed-memory:(.+@[a-z0-9_-]+):[a-z0-9_]+\.[a-z0-9_]+$/.exec(k) || [])[1]).filter(Boolean));

// ======================= driving the page (these two run in the page) =======================
// put the controls where a state says, with the clicks a reader would make
function setUI(st){
  const q = s => document.querySelector(s);
  const mode = st.mode || 'sources';
  if (document.body.dataset.mode !== mode) q('#mode-switch [data-mode="' + mode + '"]').click();
  const cl = document.getElementById('classic');
  if (cl.checked !== !!st.classic) cl.click();
  const sc = document.getElementById('scope'), scope = st.scope || 'both';
  if (sc.value !== scope){ sc.value = scope; sc.dispatchEvent(new Event('change', {bubbles: true})); }
  if ((q('[data-setup="1"]').getAttribute('aria-checked') === 'true') !== !!st.setup) q('#setup-toggle [data-setup="' + (st.setup ? 1 : 0) + '"]').click();
  const lm = document.getElementById('labelmode');
  if ((lm.getAttribute('aria-pressed') === 'true') !== !!st.full) lm.click();
  const view = st.view || 'columns';
  if (document.body.dataset.view !== view) q('#view-switch [data-view="' + view + '"]').click();
  const ids = st.sources || [];
  [...document.querySelectorAll('#src-groups input[data-srcpick]')].forEach(el => {
    const now = document.getElementById(el.id); // the list is rebuilt when the classic option changes
    if (now && now.checked !== ids.includes(now.dataset.srcpick)) now.click();
  });
}
// what the page shows
function snapPage(){
  const T = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const A = (sel, root) => [...(root || document).querySelectorAll(sel)];
  const D = (el, k) => (el ? el.dataset[k] : undefined);
  const shown = el => !!el && !el.hidden && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
  const out = {mode: document.body.dataset.mode, view: document.body.dataset.view, hash: location.hash, picker: document.body.dataset.picker};
  out.ui = {
    picks: A('input[data-pick]').filter(i => i.checked).map(i => i.id),
    classic: document.getElementById('classic').checked,
    setup: document.querySelector('[data-setup="1"]').getAttribute('aria-checked') === 'true',
    scope: document.getElementById('scope').value,
    full: document.getElementById('labelmode').getAttribute('aria-pressed') === 'true',
    view: document.querySelector('#view-switch [aria-checked="true"]').dataset.view,
    mode: document.querySelector('#mode-switch [aria-checked="true"]').dataset.mode,
    sources: A('#src-groups input[data-srcpick]').filter(i => i.checked).map(i => i.dataset.srcpick),
  };
  out.srcRows = A('#src-groups *').length + A('#src-scopenote *').length;
  out.listed = A('#src-groups label[data-source]').map(l => l.dataset.source);
  const reach = document.getElementById('reach');
  out.reachShown = shown(reach);
  out.count = T(document.getElementById('reach-count'));
  out.sources = A('#reach-body .rsrc').map(el => ({
    id: el.dataset.source, reached: el.dataset.reached, total: el.dataset.total, hidden: el.dataset.hidden,
    name: T(el.querySelector('.rname')), num: T(el.querySelector('.rnum')), tag: T(el.querySelector('summary .scopetag')),
    full: T(el.querySelector('.rfull')), parts: el.querySelectorAll('.rfull.parts > li').length, text: T(el.querySelector('.rbody')),
    offer: D(el.querySelector('.rbody > .rnote [data-src-view]'), 'srcView') || null,
    scopeHidden: D(el.querySelector('.rbody > [data-scope-hidden]'), 'scopeHidden') || null,
    scopeReset: !!el.querySelector('.rbody > [data-scope-hidden] [data-scope-reset]'),
    separate: !!el.querySelector('.rbody > [data-separate]'), notShared: !!el.querySelector('.rbody > [data-notshared]'),
    places: A('.rplace', el).map(pl => ({home: pl.dataset.place, n: pl.dataset.reached, head: T(pl.querySelector('h4')),
      stores: A('.pstore [data-store]', pl).map(x => x.dataset.store), loose: !!pl.querySelector('.pstore [data-notshared]'), storeText: T(pl.querySelector('.pstore')),
      cards: A('.rcards > li[data-card]', pl).map(li => ({id: li.dataset.card, col: D(li.closest('[data-col]'), 'col'), name: T(li.querySelector('button')),
        // sessions told the same thing share one line: a card's links are the lines of its group
        links: A('[data-glink]', li.closest('.rgroup')).map(x => ({id: li.dataset.card + '>' + x.dataset.glink, band: x.dataset.band, kind: x.dataset.kind,
          ev: x.dataset.ev, writes: x.dataset.writes, wk: x.dataset.wk, chip: x.dataset.chip, text: T(x), words: T(x.querySelector('.modes')), chipText: T(x.querySelector('.chip'))}))}))})),
    none: A('.rnone [data-card]', el).map(x => ({id: x.dataset.card, name: T(x)})),
    noneText: T(el.querySelector('.rnone')),
    elsewhere: A('.relse [data-else-card]', el).map(x => ({id: x.dataset.elseCard, name: T(x)})), elseText: T(el.querySelector('.relse')),
    elseOffer: D(el.querySelector('.relse [data-src-view]'), 'srcView') || null,
    related: A('.rbody > [data-related]', el).map(x => ({id: x.dataset.related, text: T(x), add: D(x.querySelector('button[data-src-add]'), 'srcAdd') || null,
      addText: T(x.querySelector('button[data-src-add]')), full: T(x.querySelector('.relfull'))})),
  }));
  out.emptyShown = shown(document.getElementById('src-empty'));
  out.viewnote = shown(document.getElementById('src-viewnote')) ? T(document.getElementById('src-viewnote')) : '';
  const vc = document.getElementById('view-columns');
  if (out.view === 'columns'){
    out.cols = [...new Set(A('[data-column]', vc).map(x => x.dataset.column))];
    out.cards = A('.scard', vc).map(x => ({key: x.dataset.col + '|' + x.dataset.card + '|' + x.dataset.reached,
      id: x.dataset.card, reached: x.dataset.reached, text: T(x), aria: x.getAttribute('aria-label') || '', cls: x.className}));
    out.chips = A('.chip:not(.sample)', vc).map(x => ({col: x.dataset.col, band: D(x.closest('[data-band]'), 'band'), chip: x.dataset.chip,
      kind: x.dataset.kind, writes: x.dataset.writes, source: x.dataset.source, scope: x.dataset.scope, text: T(x), cls: x.className, aria: x.getAttribute('aria-label') || ''}));
    out.legend = T(vc.querySelector('.legend'));
    out.keyHomes = A('#mapkey [data-key-tint]', vc).map(x => x.dataset.keyTint);
    out.footnotes = A('.foot [data-footnote]', vc).map(x => x.dataset.footnote);
  } else {
    MM.graph.settle();
    out.nodes = MM.graph.nodes().map(n => ({id: n.id, kind: n.kind, store: n.store, label: n.label, group: n.group || null}));
    out.regions = MM.graph.regions().map(r => r.id);
    out.key = T(document.getElementById('graph-key'));
    out.keyHomes = A('#graph-key [data-key-tint]').map(x => x.dataset.keyTint);
    out.graphNone = shown(document.getElementById('graph-none'));
    out.live = T(document.getElementById('graph-live'));
    out.glinks = MM.graph.links().map(l => l.id + '|' + l.kind + '|' + l.ev);
    out.listNodes = A('#graph-list-body [data-node]').map(x => x.dataset.node);
    out.list = A('#graph-list-body [data-link]').map(x => ({id: x.dataset.link, card: x.dataset.card, band: x.dataset.band, kind: x.dataset.kind, ev: x.dataset.ev,
      writes: x.dataset.writes, wk: x.dataset.wk, node: D(x.closest('[data-node]'), 'node'), text: T(x), words: T(x.querySelector('.modes'))}));
    out.listText = T(document.getElementById('graph-list-body'));
  }
  // nothing unrendered anywhere a reader can look, and no control without a name
  const zones = ['header.top', '#picker', '#reach', '#src-empty', '#src-viewnote', '#view-columns', '#view-constellation', '#dossier'];
  out.bad = zones.filter(z => { const el = document.querySelector(z); return el && /undefined|NaN|\[object|\bnull\b/.test(el.textContent); });
  out.unnamed = zones.flatMap(z => A(z + ' button, ' + z + ' input, ' + z + ' summary').filter(el => !el.closest('[hidden]'))
    .filter(el => !(T(el) || el.getAttribute('aria-label') || (el.labels && el.labels.length) || el.getAttribute('aria-labelledby')))
    .map(el => z + ' ' + el.tagName + '#' + el.id + '.' + el.className)).slice(0, 5);
  return out;
}

// compare one state's snapshot with the oracle's reading; returns the list of differences
function diffState(st, snap){
  const exp = want(st), full = !!st.full, classic = !!st.classic, setup = !!st.setup;
  const bad = [];
  const eq = (a, b, what) => { const x = [...a].sort().join(' ; '), y = [...b].sort().join(' ; '); if (x !== y) bad.push(what + ': want [' + y.slice(0, 300) + '] got [' + x.slice(0, 300) + ']'); };
  const same = (a, b, what) => { if (String(a) !== String(b)) bad.push(what + ': want ' + b + ' got ' + a); };
  const has = (text, part, what) => { if (!String(text || '').includes(part)) bad.push(what + ': "' + String(text).slice(0, 140) + '" lacks "' + part + '"'); };
  const lacks = (text, part, what) => { if (String(text || '').includes(part)) bad.push(what + ': "' + String(text).slice(0, 140) + '" says "' + part + '"'); };
  const cardName = id => norm(full ? CARD[id].full : CARD[id].label);
  const chipName = id => norm(full ? MODEL.chips[id].full : MODEL.chips[id].label);
  const linkKey = l => [l.id, l.band, l.kind, l.ev, l.writes ? 1 : 0, l.wk].join('|');
  const linkText = (l, text, where) => {
    // the line opens with the link's own words: a write is said only of a session whose own reach entry carries it
    if (!String(text || '').startsWith(linkPhrase(l))) bad.push(where + ' wording: "' + String(text).slice(0, 120) + '" does not open with "' + linkPhrase(l) + '"');
    same(/ · example setup$/.test(text), l.kind === 'setup', where + ' example-setup mark');
    const names = rowNames(l, classic);
    if (names.length){ has(text, 'only: ', where + ' row qualifier'); names.forEach(n => has(text, n, where + ' row qualifier')); }
    else lacks(text, ' · only: ', where + ' row qualifier');
    if (l.listNote) has(text, norm(l.listNote), where + ' note');
  };

  same(snap.mode, 'sources', 'mode');
  same(snap.hash, exp.hash ? '#' + exp.hash : '', 'the address');
  eq(snap.listed, exp.listed, 'the sources the list offers');
  same(snap.reachShown, exp.sources.length > 0, 'reach summary shown');
  same(snap.emptyShown, exp.sources.length === 0, 'empty state shown');
  // ---- the reach summary ----
  same(snap.sources.map(s => s.id).join(','), exp.sources.map(s => s.id).join(','), 'summary sources in table order');
  // every count of kinds of session reached says how many of them were seen in a real session
  const backing = (seen, n) => (!n ? '' : seen === n ? (n === 1 ? 'seen in a real session' : 'all seen in real sessions')
    : !seen ? (n === 1 ? 'not seen in a real session yet' : 'none seen in a real session yet') : seen + ' seen in real sessions, ' + (n - seen) + ' not seen yet');
  const unionSeen = uniq(exp.links.filter(l => l.ev === 'observed').map(l => l.card)).length;
  if (exp.sources.length === 1){
    const e0 = exp.sources[0], tail = backing(e0.seen, e0.reached.length);
    has(snap.count, e0.reached.length + ' of ' + exp.total + ' kinds of session', 'headline');
    if (tail && !snap.count.endsWith(' · ' + tail)) bad.push('headline backing: "' + snap.count + '" does not end with "' + tail + '"');
    if (!tail && /seen/.test(snap.count)) bad.push('headline says seen with nothing reached: "' + snap.count + '"');
  }
  if (exp.sources.length > 1){
    has(snap.count, exp.sources.length + ' memory sources', 'headline source count'); has(snap.count, exp.union + ' of ' + exp.total + ' kinds of session', 'headline union');
    const tail = backing(unionSeen, exp.union);
    if (tail && !snap.count.endsWith(' · ' + tail)) bad.push('headline backing: "' + snap.count + '" does not end with "' + tail + '"');
  }
  exp.sources.forEach(es => {
    const ss = snap.sources.find(x => x.id === es.id);
    if (!ss) return;
    const w = 'summary ' + es.id;
    has(ss.name, norm(es.label), w + ' name');
    es.chips.forEach(c => has(ss.full, norm(MODEL.chips[c].full), w + ' full text of ' + c));
    same(ss.parts, es.chips.length > 1 ? es.chips.length : 0, w + ' lines of its description');
    { const tail = backing(es.seen, es.reached.length);
      if (tail && !ss.num.endsWith(' · ' + tail)) bad.push(w + ' backing: "' + ss.num + '" does not end with "' + tail + '"');
      if (!tail && /seen/.test(ss.num)) bad.push(w + ' says seen with nothing reached'); }
    same(ss.reached, es.reached.length, w + ' reached number');
    same(ss.total, exp.total, w + ' total number');
    same(ss.hidden, es.hidden.length, w + ' links the Show filter hides');
    has(ss.num, es.reached.length + ' of ' + exp.total, w + ' number text');
    same(/across projects/.test(ss.tag), es.scopes.includes('across'), w + ' tag: carries across');
    same(/one project or repo/.test(ss.tag), es.scopes.includes('within'), w + ' tag: stays within');
    same(ss.offer, es.other ? (setup ? '0' : '1') : null, w + ' offer to switch the setup view');
    if (es.other || es.scopeOnly){
      same(ss.places.length + ss.none.length + ss.elsewhere.length, 0, w + ' shows no lists while the map as set has nothing of it');
      if (es.other) has(ss.text, norm(setup ? SM.stockOnly : SM.setupOnly), w + ' other-view sentence');
      if (es.scopeOnly){ same(ss.scopeHidden, es.hidden.length, w + ' count of links the Show filter hides'); same(ss.scopeReset, true, w + ' offer to show everything'); }
      return;
    }
    same(ss.scopeHidden, es.hidden.length ? es.hidden.length : null, w + ' count of links the Show filter hides');
    same(ss.scopeReset, es.hidden.length > 0, w + ' offer to show everything');
    // what the places are: separate stores only where the model names a different store at each; no store at all said once
    same(ss.separate, es.separate, w + ' "each its own store" sentence');
    if (es.separate) has(ss.text, norm(SM.perPlace), w + ' per-place sentence');
    same(ss.notShared, !es.shared, w + ' "not a shared store" sentence');
    if (!es.shared) has(ss.text, norm(SM.notShared), w + ' not-shared sentence');
    same(ss.places.map(p => p.home).join(','), es.places.map(p => p.home).join(','), w + ' places');
    es.places.forEach(ep => {
      const sp = ss.places.find(p => p.home === ep.home);
      if (!sp) return;
      has(sp.head, norm(MODEL.homes[ep.home].label), w + ' place name');
      has(sp.head, 'reaches ' + ep.cards.length + (ep.cards.length === 1 ? ' kind of session' : ' kinds of session'), w + ' ' + ep.home + ' count text');
      same(sp.n, ep.cards.length, w + ' ' + ep.home + ' reached number');
      eq(sp.stores, es.shared ? ep.stores : [], w + ' ' + ep.home + ' stores named');
      same(sp.loose, es.shared && ep.loose.length > 0, w + ' ' + ep.home + ' says which part is not a shared store');
      ep.stores.forEach(id => { if (es.shared) has(sp.storeText, norm(full ? MODEL.stores[id].full : MODEL.stores[id].brief), w + ' ' + ep.home + ' store label'); });
      eq(sp.cards.map(c => c.id), ep.cards, w + ' ' + ep.home + ' cards');
      sp.cards.forEach(c => {
        if (CARD[c.id]) has(c.name, cardName(c.id), w + ' card name ' + c.id);
        const el = es.links.filter(l => l.card === c.id && l.home === ep.home);
        eq(c.links.map(x => [x.id, x.band, x.kind, x.ev, x.writes, x.wk].join('|')), el.map(linkKey), w + ' links of ' + c.id);
        el.forEach(l => {
          const x = c.links.find(y => y.id === l.id && y.band === l.band);
          if (!x) return;
          linkText(l, x.words, w + ' ' + l.id);
          has(x.text, chipName(l.chip), w + ' chip name');
          same(x.chip, l.chip, w + ' chip id');
          same(/✎/.test(x.chipText), l.writes, w + ' ' + l.id + ' write mark');
        });
      });
    });
    // "nothing on this map shows it reaching": the offered cards no link of this source reaches, less those only the Show filter hides
    eq(ss.none.map(x => x.id), es.unreached, w + ' nothing-shows-it-reaching list');
    // a session the map shows it reaching on the other side of the setup switch is listed as that, with the way there
    eq(ss.elsewhere.map(x => x.id), es.elsewhere, w + ' other-view list');
    ss.elsewhere.forEach(x => { if (CARD[x.id]) has(x.name, cardName(x.id), w + ' other-view name ' + x.id); });
    if (es.elsewhere.length){ has(ss.elseText, 'Shown only in “' + (setup ? 'Claude as shipped' : 'With an example setup') + '”', w + ' other-view wording'); same(ss.elseOffer, setup ? '0' : '1', w + ' other-view offer'); }
    ss.none.forEach(x => { if (CARD[x.id]) has(x.name, cardName(x.id), w + ' unreached name ' + x.id); });
    if (es.unreached.length){ has(norm(ss.noneText).toLowerCase(), 'nothing on this map shows it reaching', w + ' absence wording'); has(ss.noneText, norm(SM.absence), w + ' absence caveat'); }
    if (/does not reach|doesn.t reach|never reaches|not reached by/i.test(ss.text || '')) bad.push(w + ': states an absence as fact');
  });
  // a source the model keeps apart from another a reader may think of with it points to that one, by its own name and text
  exp.sources.forEach(es => {
    const ss = snap.sources.find(x => x.id === es.id);
    if (!ss) return;
    const w = 'summary ' + es.id + ' pointer';
    same(ss.related.map(r => r.id).join(','), es.related.join(','), w + 's');
    ss.related.forEach(r => {
      if (!SRC[r.id]) return;
      const picked = exp.sources.some(x => x.id === r.id);
      has(r.text, norm(SM.related), w + ' sentence');
      has(r.text, norm(SRC[r.id].label), w + ' names the source');
      has(r.full, norm(SRC[r.id].full), w + ' gives its full text');
      same(r.add, picked ? null : r.id, w + ' offers to add it only while it is not picked');
      same(/\(picked\)/.test(r.text), picked, w + ' says when it is picked');
    });
  });
  same(!!snap.viewnote, exp.sources.length > 0 && !exp.links.length, 'note over an empty map');
  if (snap.view === 'columns'){
    // ---- Columns ----
    same(snap.cols.join(','), exp.columns.join(','), 'columns shown');
    eq(snap.cards.map(c => c.key), exp.shownCards.map(c => c.col + '|' + c.id + '|' + (c.reached ? 1 : 0)), 'cards and whether they are reached');
    snap.cards.forEach(c => { if (CARD[c.id]) has(c.text, cardName(c.id), 'card text ' + c.id); });
    eq(snap.chips.map(c => [c.col, c.band, c.chip, c.kind, c.writes, c.source, c.scope].join('|')),
      exp.chips.map(c => [c.col, c.band, c.chip, c.kind, c.writes ? 1 : 0, c.source, c.scope].join('|')), 'chips in their bands');
    snap.chips.forEach(c => {
      if (!MODEL.chips[c.chip]) return;
      has(c.text, chipName(c.chip), 'chip text ' + c.chip);
      same(/✎/.test(c.text), c.writes === '1', 'chip ' + c.chip + ' write mark');
      same(/⚙/.test(c.text), c.kind === 'setup', 'chip ' + c.chip + ' setup mark');
      if (!c.cls.split(' ').includes(c.kind)) bad.push('chip ' + c.chip + ' is not drawn as ' + c.kind);
      if (c.cls.split(' ').includes('dim')) bad.push('chip ' + c.chip + ' is faded in source mode');
      // a chip that is one part of a source names the source; a chip that is the whole source needs no second name
      const owner = SRC[c.source];
      same(c.aria.includes('; part of ' + (owner ? owner.label : '?')), !!owner && owner.chips.length > 1, 'chip ' + c.chip + ' names the source it is part of');
      has(norm(c.aria), chipName(c.chip), 'chip ' + c.chip + ' accessible name');
      same(/; a session also writes it/.test(c.aria), c.writes === '1', 'chip ' + c.chip + ' accessible name says a write');
      same(/; no write seen or documented/.test(c.aria), c.writes !== '1', 'chip ' + c.chip + ' accessible name says no write');
    });
    if (exp.links.length){
      same(/only with the example setup/.test(snap.legend), setup, 'legend names the example setup only in that view');
      lacks(snap.legend, 'you picked reaches it', 'legend speaks of sessions as picked');
      // the color key names the places the chips on show are kept in, and the columns they sit in
      const tints = uniq(exp.links.map(l => MODEL.homes[l.home].tint).concat(exp.columns.map(c => MODEL.homes[MODEL.columns.list.find(x => x.id === c).home].tint)));
      eq(snap.keyHomes, tints, 'color key of the Columns');
      eq(snap.footnotes, Object.entries(SM.footnoteChips).filter(([, chips]) => exp.links.some(l => chips.includes(l.chip))).map(([k]) => k), 'footnotes of the chips on show');
    }
  } else {
    // ---- Constellation and its list ----
    eq(snap.nodes.filter(n => n.kind === 'store').map(n => n.id + '|' + n.store), exp.nodes.map(n => n.id + '|' + n.kind), 'store nodes');
    eq(snap.nodes.filter(n => n.kind === 'session').map(n => n.id), uniq(exp.links.map(l => l.card)), 'session nodes');
    // each store sits in the box of the place the model keeps it in
    eq(snap.regions, uniq(exp.nodes.map(n => n.home)), 'boxes: the places the stores are kept in');
    snap.nodes.filter(n => n.kind === 'store').forEach(n => { const e = exp.nodes.find(x => x.id === n.id); if (e && n.group !== e.home) bad.push('node ' + n.id + ' sits in the box ' + n.group + ', not ' + e.home); });
    same(snap.graphNone, false, 'the session-first "no session" line');
    if (exp.links.length){
      has(snap.key, 'a kind of session a source you picked reaches', 'graph key: rings');
      lacks(snap.key, 'session you picked', 'graph key speaks of sessions as picked');
      lacks(snap.key, 'your sessions', 'graph key speaks of the reader\'s sessions');
      eq(snap.keyHomes, uniq(exp.nodes.map(n => MODEL.homes[n.home].tint).concat(uniq(exp.links.map(l => l.card)).map(id => MODEL.homes[MODEL.columns.list.find(c => c.cards.some(k => k.id === id)).home].tint))), 'graph key: colors');
    } else same(snap.key, '', 'graph key over an empty graph');
    snap.nodes.forEach(n => {
      if (n.kind === 'store'){ const chip = n.id.split('@')[0]; if (MODEL.chips[chip]) has(n.label, chipName(chip), 'node label ' + n.id); }
      else if (CARD[n.id]) has(n.label, cardName(n.id), 'node label ' + n.id);
    });
    eq(uniq(snap.glinks.map(x => x.split('|')[0])), uniq(exp.links.map(l => l.id)), 'graph links');
    snap.glinks.forEach(x => { const [id, kind, ev] = x.split('|'); if (!exp.links.some(l => l.id === id && l.kind === kind && l.ev === ev)) bad.push('graph link ' + x + ' is not a link of the model'); });
    eq(snap.listNodes, exp.nodes.map(n => n.id), 'list: store nodes');
    eq(snap.list.map(x => [x.id, x.band, x.kind, x.ev, x.writes, x.wk].join('|')), exp.links.map(linkKey), 'list: links');
    exp.links.forEach(l => {
      const x = snap.list.find(y => y.id === l.id && y.band === l.band);
      if (!x) return;
      same(x.node, l.node, 'list: ' + l.id + ' sits under its store');
      same(x.card, l.card, 'list: ' + l.id + ' card');
      linkText(l, x.words, 'list ' + l.id);
      has(x.text, cardName(l.card), 'list ' + l.id + ' card name');
    });
    exp.sources.filter(s => s.links.length).forEach(s => has(snap.listText, norm(s.label), 'list names the source ' + s.id));
  }
  // the controls say what the state says
  same(JSON.stringify([snap.ui.mode, snap.ui.classic, snap.ui.setup, snap.ui.scope, snap.ui.full, snap.ui.view]),
    JSON.stringify(['sources', classic, setup, st.scope || 'both', full, st.view || 'columns']), 'controls');
  eq(snap.ui.sources, exp.sources.map(s => s.id), 'checked sources');
  if (snap.bad.length) bad.push('unrendered text in ' + snap.bad.join(', '));
  if (snap.unnamed.length) bad.push('controls without a name: ' + snap.unnamed.join(', '));
  return bad;
}

return {uniq, norm, DEF, want, hashFor, TABLE, SRC, EVERY, CARD, BAND, ROWS, EV_WORD, rwWords, linkPhrase, rowNames, observedGroups, setUI, snapPage, diffState};
};
