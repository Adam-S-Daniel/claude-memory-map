// End-to-end tests for "start from a memory source" (src/page/sources.js): the mode switch, the
// source list, the reach summary, both views, the dossiers, the bridges, the address (links, Back
// and Forward, Copy link, the site frame), the classic option, the keyboard and the two focus
// viewports. Same browser discovery and check() harness as tests_map.js.
//
// What the page must show is never taken from the page's own functions: it is the reach() reading
// of tests/oracle.js, written from data/model.json and data/reach-sources.json alone.
// Nothing below names a source id, a count or a label: they all come from those two files.
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const makeOracle = require('./oracle.js');
const ROOT = path.resolve(__dirname, '..');
const INDEX = path.join(ROOT, 'index.html');
const TARGET = 'file://' + INDEX;
const MODEL = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/model.json'), 'utf8'));
const REACH = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/reach-sources.json'), 'utf8'));
const O = makeOracle(MODEL, REACH);
const SM = REACH.sourceMode;

function detectLocalChrome(){
  const root = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome');
  try {
    for (const d of fs.readdirSync(root).filter(n => n.startsWith('linux-')).sort().reverse()){
      const exe = path.join(root, d, 'chrome-linux64', 'chrome');
      if (fs.existsSync(exe)) return exe;
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return null;
}
function detectPlaywrightChromium(){
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (!root) return null;
  const link = path.join(root, 'chromium');
  if (fs.existsSync(link)) return link;
  try {
    for (const d of fs.readdirSync(root).filter(n => /^chromium-\d+$/.test(n)).sort().reverse()){
      for (const exe of [path.join(root, d, 'chrome-linux64', 'chrome'),
                         path.join(root, d, 'chrome-linux', 'chrome')]){
        if (fs.existsSync(exe)) return exe;
      }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return null;
}
function launchOptions(){
  const exe = process.env.CHROMIUM_PATH || detectLocalChrome() || detectPlaywrightChromium();
  const serverless = !exe || exe === '/tmp/chromium';
  if (serverless){
    return { executablePath: exe || '/tmp/chromium',
      args: require('@sparticuz/chromium').default.args, headless: 'shell' };
  }
  return {
    executablePath: exe,
    // (the last two keep the browser itself from calling home: this suite makes no request beyond its own server)
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update'],
    headless: process.env.HEADED ? false : 'new',
    devtools: !!process.env.DEVTOOLS,
    slowMo: process.env.SLOWMO ? Number(process.env.SLOWMO) : 0,
  };
}

let failures = [], passes = 0;
function check(cond, name, detail){
  if (cond) { passes++; console.log('  PASS', name); }
  else { failures.push(name); console.log('  FAIL', name + (detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 900) : '')); }
}
// a section that throws is a failed check, not a dead harness
async function section(name, fn){
  try { await fn(); } catch (e) { check(false, name + ' ran to the end', String(e && e.message || e).split('\n')[0]); }
}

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
    full: T(el.querySelector('.rfull')), text: T(el.querySelector('.rbody')),
    offer: D(el.querySelector('[data-src-view]'), 'srcView') || null,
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
  if (exp.sources.length === 1) has(snap.count, exp.sources[0].reached.length + ' of ' + exp.total + ' kinds of session', 'headline');
  if (exp.sources.length > 1){ has(snap.count, exp.sources.length + ' memory sources', 'headline source count'); has(snap.count, exp.union + ' of ' + exp.total + ' kinds of session', 'headline union'); }
  exp.sources.forEach(es => {
    const ss = snap.sources.find(x => x.id === es.id);
    if (!ss) return;
    const w = 'summary ' + es.id;
    has(ss.name, norm(es.label), w + ' name');
    has(ss.full, norm(es.full), w + ' full text');
    same(ss.reached, es.reached.length, w + ' reached number');
    same(ss.total, exp.total, w + ' total number');
    same(ss.hidden, es.hidden.length, w + ' links the Show filter hides');
    has(ss.num, es.reached.length + ' of ' + exp.total, w + ' number text');
    same(/across projects/.test(ss.tag), es.scopes.includes('across'), w + ' tag: carries across');
    same(/one project or repo/.test(ss.tag), es.scopes.includes('within'), w + ' tag: stays within');
    same(ss.offer, es.other ? (setup ? '0' : '1') : null, w + ' offer to switch the setup view');
    if (es.other || es.scopeOnly){
      same(ss.places.length + ss.none.length, 0, w + ' shows no lists while the map as set has nothing of it');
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
      has(c.aria, MODEL.chips[c.chip].label, 'chip ' + c.chip + ' accessible name');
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

// seeded, so the "random" selections are the same on every run
function mulberry32(a){ return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

(async () => {
  const opts = launchOptions();
  console.log(`Browser: ${path.basename(opts.executablePath)}  headless=${opts.headless}`);
  const browser = await puppeteer.launch(opts);
  const external = [], pageErrors = [], consoleNoise = [];
  let SERVER = null, SERVER2 = null;
  const ours = u => (SERVER && u.startsWith(SERVER + '/')) || (SERVER2 && u.startsWith(SERVER2 + '/'));

  async function open({width = 1280, height = 900, query = '', hash = '', touch = false, reduce = true, dsf = 1, url = null} = {}){
    const page = await browser.newPage();
    await page.setViewport({width, height, isMobile: touch, hasTouch: touch, deviceScaleFactor: dsf});
    if (reduce) await page.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
    page.on('request', r => { if (!/^(file|data|about|blob):/.test(r.url()) && !ours(r.url())) external.push(r.url()); });
    page.on('pageerror', e => pageErrors.push(String(e.message || e)));
    page.on('console', m => { if (['error', 'warning'].includes(m.type())) consoleNoise.push(m.type() + ': ' + m.text()); });
    await page.goto(url || (TARGET + query + hash), {waitUntil: 'load'});
    if (!url) await page.waitForFunction(() => document.body.dataset.ready === '1', {timeout: 10000});
    return page;
  }
  const settle = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const snap = page => page.evaluate(snapPage);
  const hashOf = page => page.evaluate(() => location.hash);
  const setState = (page, st) => page.evaluate((st, src) => { new Function('return (' + src + ')')()(st); }, Object.assign({}, DEF, st), setUI.toString());
  // put the page in each state in turn, with the reader's own clicks, and read what it shows
  const walk = (page, states) => page.evaluate((states, setSrc, snapSrc) => {
    const set = new Function('return (' + setSrc + ')')(), read = new Function('return (' + snapSrc + ')')();
    return states.map(st => { set(st); return read(); });
  }, states.map(st => Object.assign({}, DEF, st)), setUI.toString(), snapPage.toString());
  const stateName = st => (st.classic ? 'classic/' : '') + (st.setup ? 'example setup' : 'as shipped') + '/' + (st.full ? 'Full' : 'Brief') + '/' + (st.view || 'columns') + (st.scope && st.scope !== 'both' ? '/' + st.scope : '');
  async function agrees(page, states, name){
    let snaps;
    try { snaps = await walk(page, states); } catch (e) { check(false, name, String(e.message).split('\n')[0]); return; }
    const bad = [];
    states.forEach((st, i) => diffState(st, snaps[i]).forEach(b => bad.push(stateName(st) + ': ' + b)));
    check(bad.length === 0, name, bad.slice(0, 4));
  }
  const VIEWS = ['columns', 'constellation'];
  const matrix = (sources, over = {}) => [false, true].flatMap(setup => [false, true].flatMap(full => VIEWS.map(view => Object.assign({sources, setup, full, view}, over))));
  // the address says what the controls say
  // (session-first has no control for the sources: there src= only travels, so it is left out of the comparison)
  const addressMatchesControls = async page => { const s = await snap(page);
    const h = s.hash.replace(/&?open=[^&]*/, '').replace(s.ui.mode === 'sessions' ? /&?src=[^&]*/ : /$^/, '').replace(/^#$/, '');
    return {ok: h === hashFor(s.ui), h: s.hash, ui: s.ui, snap: s}; };
  const go = async (page, dir) => { const before = await hashOf(page); await page.evaluate(d => history[d](), dir);
    await page.waitForFunction(b => location.hash !== b, {timeout: 3000}, before).catch(() => {}); await settle(page); };
  const visible = (page, sel) => page.evaluate(s => { const el = document.querySelector(s); if (!el || el.closest('[hidden]')) return false;
    const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none'; }, sel);
  const readDossier = page => page.evaluate(() => {
    const d = document.getElementById('dossier'), T = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
    return {open: !d.hidden, target: MM.state.open, title: T(document.getElementById('dossier-title')), text: T(d),
      ev: [...d.querySelectorAll('.evcard')].map(c => ({id: c.dataset.evlink, band: c.dataset.band, ev: c.dataset.evidence, writes: c.dataset.writes, wk: c.dataset.wk, here: c.dataset.here || '',
        head: T(c.querySelector('h3')), words: T(c.querySelector('h3 > .modes:last-child')), quotes: [...c.querySelectorAll('blockquote[data-quote]')].map(b => b.dataset.quote), groups: [...c.querySelectorAll('ul.ev li code')].map(x => x.textContent),
        inferred: T(c.querySelector('.inferred')), note: T(c.querySelector('[data-note]'))})),
      none: [...d.querySelectorAll('[data-none-card]')].map(x => x.dataset.noneCard), separate: !!d.querySelector('[data-separate]'), notShared: !!d.querySelector('p.caveat[data-notshared]'),
      loose: !!d.querySelector('.pstore [data-notshared]'),
      stores: [...d.querySelectorAll('.pstore [data-store]')].map(x => x.dataset.store), shared: d.querySelector('[data-shared]') ? d.querySelector('[data-shared]').dataset.shared : null,
      offer: !!d.querySelector('[data-src-view]'), targets: [...d.querySelectorAll('[data-target]')].map(x => x.dataset.target), role: d.getAttribute('role')};
  });
  const dossier = async (page, target) => { await page.evaluate(t => MM.openDossier(t, document.body), target); return readDossier(page); };
  const phoneAudit = page => page.evaluate(() => {
    const vw = window.innerWidth;
    const overflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - vw;
    const small = [];
    document.querySelectorAll('button, a[href], summary, select, label.prow, canvas, input[type="search"], [role="button"]').forEach(el => {
      if (el.closest('[hidden]') || el.closest('.sr-only')) return;
      if (el.matches('a') && el.closest('p, blockquote, li, dd')) return; // inline links in running text (WCAG 2.5.8 exception)
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') return;
      if (r.height < 43.5 || r.width < 43.5)
        small.push((el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + [...el.classList].join('.')) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    });
    const wide = [...document.querySelectorAll('body *')].filter(el => {
      if (el.closest('[hidden]') || el.closest('.sr-only')) return false;
      const r = el.getBoundingClientRect();
      return r.width && r.right > vw + 1;
    }).map(el => el.id || el.className).slice(0, 5);
    return {overflow, small: [...new Set(small)].slice(0, 12), wide};
  });
  const contrastAudit = (page, sel) => page.evaluate(sel => {
    const parse = s => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return {r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1}; };
    const lum = c => { const f = x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const blend = (top, under) => ({r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1});
    const bgOf = el => { const stack = []; for (let e = el; e; e = e.parentElement){ const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0){ stack.push(c); if (c.a >= 1) break; } }
      let acc = {r: 255, g: 255, b: 255, a: 1}; for (let i = stack.length - 1; i >= 0; i--) acc = blend(stack[i], acc); return acc; };
    const out = [];
    document.querySelectorAll(sel).forEach(el => {
      if (el.closest('[hidden]') || !el.getClientRects().length) return;
      if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return; // only elements that paint text of their own
      const st = getComputedStyle(el);
      const fg = parse(st.color); if (!fg) return;
      const bg = bgOf(el), f = blend(fg, bg);
      const L1 = lum(f), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const size = parseFloat(st.fontSize), bold = Number(st.fontWeight) >= 700;
      const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
      if (ratio < need) out.push((el.className || el.tagName) + ' ' + ratio.toFixed(2));
    });
    return [...new Set(out)].slice(0, 10);
  }, sel);

  // sources by shape, found in the two data files, never named
  const R0 = want({sources: EVERY});                    // the default map: classic projects off, Claude as shipped
  const R0S = want({sources: EVERY, setup: true});
  const R1 = want({sources: EVERY, classic: true});
  const LISTED = R0.listed, LISTED_CLASSIC = R1.listed;
  const CLASSIC_ONLY = LISTED_CLASSIC.filter(id => !LISTED.includes(id));
  const otherSide = R0.sources.filter(s => s.other);               // on the map only with the example setup
  const multiPlace = R0.sources.filter(s => s.places.length > 1);
  const separate = R0.sources.filter(s => s.separate);
  const notShared = R0.sources.filter(s => s.links.length && !s.shared);
  const oneReach = R0.sources.filter(s => s.reached.length === 1 && !s.hidden.length);
  const someSource = R0.sources.find(s => s.reached.length > 2 && s.places.length === 1 && s.unreached.length > 0) || R0.sources.find(s => s.links.length);
  const writer = R0.sources.find(s => s.links.some(l => l.writes) && s.links.some(l => !l.writes));

  // ================= A. the mode switch =================
  console.log('\nA. Mode switch');
  await section('A', async () => {
    const p = await open();
    const st = await p.evaluate(() => {
      const sw = document.getElementById('mode-switch');
      const vis = id => { const el = document.getElementById(id); return !!el && !el.hidden && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0; };
      return {mode: document.body.dataset.mode, hash: location.hash, role: sw && sw.getAttribute('role'), name: sw && sw.getAttribute('aria-label'),
        radios: [...sw.querySelectorAll('[role="radio"]')].map(b => b.dataset.mode + ':' + b.getAttribute('aria-checked')),
        sessionPicker: vis('picker-groups'), srcPicker: vis('src-picker'), reach: vis('reach'), srcEmpty: vis('src-empty'), empty: vis('empty'), heading: document.getElementById('picker-h').textContent};
    });
    check(st.mode === 'sessions' && st.hash === '' && st.sessionPicker && !st.srcPicker && !st.reach && !st.srcEmpty && st.empty,
      'A1 the page opens session-first, with nothing of source mode showing', st);
    check(await p.evaluate(() => document.querySelectorAll('#src-groups *, #src-scopenote *, #reach-body *').length) === 0, 'A1b session-first, the page holds no source row, note or summary at all');
    check(st.role === 'radiogroup' && !!st.name && st.radios.join() === 'sessions:true,sources:false', 'A2 the mode switch is a named radio group with two choices, the first checked', st);
    await p.click('#mode-switch [data-mode="sources"]');
    const s1 = await snap(p);
    const v1 = await p.evaluate(() => { const vis = id => { const el = document.getElementById(id); return !!el && !el.hidden && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0; };
      return {sessionPicker: vis('picker-groups'), srcPicker: vis('src-picker'), sync: vis('sync'), empty: vis('empty'), hints: vis('hints'), setuprow: vis('setuprow'), classicRow: vis('classic-row'),
        heading: document.getElementById('picker-h').textContent, lede: document.getElementById('src-lede').textContent, focus: document.activeElement && document.activeElement.dataset.mode,
        starts: [...document.querySelectorAll('#src-starts [data-src-start]')].map(b => b.dataset.srcStart)}; });
    check(s1.mode === 'sources' && s1.hash === '#mode=sources' && s1.ui.mode === 'sources' && v1.srcPicker && !v1.sessionPicker && !v1.sync && !v1.empty && !v1.hints && !v1.setuprow && s1.emptyShown && s1.picker === 'open',
      'A3 "A memory source" swaps the picker for the source list, shows the empty state and writes mode=sources', {hash: s1.hash, v1});
    check(v1.heading !== st.heading && v1.lede === SM.lede && v1.classicRow, 'A4 the list has its own heading and lede, and the classic projects option stays in reach', v1);
    check(v1.starts.join() === SM.starts.join() && v1.focus === 'sources', 'A5 the empty state offers the starting sources the data file names, and focus stays on the switch', v1);
    check(diffState({}, s1).length === 0, 'A6 with nothing picked the page shows no reach and no map', diffState({}, s1).slice(0, 3));
    await p.click('#mode-switch [data-mode="sessions"]');
    const back = await p.evaluate(() => ({mode: document.body.dataset.mode, hash: location.hash, heading: document.getElementById('picker-h').textContent, srcPicker: !document.getElementById('src-picker').hidden,
      reach: getComputedStyle(document.getElementById('reach')).display !== 'none' && !document.getElementById('reach').hidden}));
    check(back.mode === 'sessions' && back.hash === '' && back.heading === st.heading && !back.srcPicker && !back.reach, 'A7 switching back restores session-first mode and its address', back);
    await p.close();
  });

  // ================= B. the source list =================
  console.log('\nB. Source list');
  await section('B', async () => {
    const p = await open({hash: '#mode=sources', width: 1440, height: 900});
    const list = await p.evaluate(() => [...document.querySelectorAll('#src-groups details.srcgroup')].map(g => ({home: g.dataset.home, head: g.querySelector('summary .ph').textContent,
      rows: [...g.querySelectorAll('label[data-source]')].map(l => ({id: l.dataset.source, text: l.querySelector('[data-src-label]').textContent, setupOnly: l.dataset.setuponly === '1',
        mark: !l.querySelector('[data-src-setuponly]').hidden, places: (l.querySelector('.rn:not(.setuponly)') || {textContent: ''}).textContent, disabled: l.querySelector('input').disabled}))})));
    const rows = list.flatMap(g => g.rows.map(r => Object.assign({group: g.home}, r)));
    check(rows.map(r => r.id).sort().join() === LISTED.slice().sort().join() && rows.length === LISTED.length, 'B1 the list offers exactly the sources with reach on the map, each once', {got: rows.length, want: LISTED.length});
    const byId = Object.fromEntries(R0.sources.map(s => [s.id, s]));
    const badGroup = rows.filter(r => r.group !== (byId[r.id].homes.length === 1 ? byId[r.id].homes[0] : 'multi')).map(r => r.id);
    check(badGroup.length === 0, 'B2 each source sits under the place the model keeps it in, or under "more than one place"', badGroup);
    const heads = list.filter(g => g.home !== 'multi' && g.head !== MODEL.homes[g.home].label).map(g => g.home);
    check(heads.length === 0, 'B3 each group is headed with that place\'s own label', heads);
    const multi = rows.filter(r => r.group === 'multi' && !byId[r.id].homes.every(h => r.places.includes(MODEL.homes[h].short))).map(r => r.id);
    check(multi.length === 0, 'B4 a source kept in several places names each of them on its row', multi);
    check(rows.every(r => r.text === SRC[r.id].label), 'B5 each row shows the source\'s label', rows.filter(r => r.text !== SRC[r.id].label).map(r => r.id));
    const marks = rows.filter(r => r.setupOnly !== byId[r.id].setupOnly || r.mark !== byId[r.id].setupOnly).map(r => r.id);
    check(marks.length === 0 && rows.some(r => r.mark), 'B6 a source the map shows only with the example setup is marked so, and no other is', marks);
    check(rows.every(r => !r.disabled), 'B7 no row is disabled');

    // real clicks pick and unpick
    const a = someSource.id, b = LISTED.find(id => id !== a);
    await p.click('#src-groups label[data-source="' + a + '"]');
    let s = await snap(p);
    check(s.ui.sources.join() === a && s.hash === hashFor({sources: [a]}) && diffState({sources: [a]}, s).length === 0, 'B8 clicking a row picks that source: its reach appears and the address names it', diffState({sources: [a]}, s).slice(0, 3));
    const counts = await p.evaluate(() => ({count: document.getElementById('src-count').textContent, summary: document.getElementById('picker-summary').textContent, clear: !document.getElementById('src-clear').hidden,
      done: !document.getElementById('src-done').hidden && document.getElementById('src-done').textContent, group: [...document.querySelectorAll('[data-src-groupcount]')].map(x => x.textContent).filter(Boolean).join()}));
    check(/^1 picked/.test(counts.count) && /1 source picked/.test(counts.summary) && counts.clear && /Show its reach/.test(counts.done) && counts.group === '1 picked', 'B9 the list counts the pick in its bar, its heading and its group', counts);
    await p.click('#src-groups label[data-source="' + b + '"]');
    s = await snap(p);
    check(diffState({sources: [a, b]}, s).length === 0, 'B10 a second pick adds its reach beside the first', diffState({sources: [a, b]}, s).slice(0, 3));
    await p.click('#src-groups label[data-source="' + a + '"]');
    s = await snap(p);
    check(diffState({sources: [b]}, s).length === 0, 'B11 clicking a picked row unpicks it', diffState({sources: [b]}, s).slice(0, 3));
    await p.click('#src-clear');
    s = await snap(p);
    const afterClear = await p.evaluate(() => ({focus: document.activeElement.id, clear: document.getElementById('src-clear').hidden}));
    check(diffState({}, s).length === 0 && s.picker === 'open' && afterClear.focus === 'src-filter' && afterClear.clear, 'B12 "Clear all" empties the picks, keeps the list open and moves focus to the filter', afterClear);

    // the filter
    const word = norm(SRC[a].label).split(' ')[0];
    await p.focus('#src-filter');
    await p.keyboard.type(word);
    const f1 = await p.evaluate(() => ({shown: [...document.querySelectorAll('#src-groups label[data-source]')].filter(l => !l.hidden).map(l => l.dataset.source),
      status: document.getElementById('src-filter-status').textContent, emptyGroups: [...document.querySelectorAll('#src-groups details.srcgroup')].filter(g => !g.hidden && ![...g.querySelectorAll('label')].some(l => !l.hidden)).length}));
    const hay = id => { const sx = SRC[id], rs = byId[id]; return [sx.label, sx.full].concat(sx.chips.flatMap(c => [MODEL.chips[c].label, MODEL.chips[c].full]), rs.homes.flatMap(h => [MODEL.homes[h].label, MODEL.homes[h].short])).join(' ').toLowerCase(); };
    const wantShown = LISTED.filter(id => hay(id).includes(word.toLowerCase()));
    check(f1.shown.slice().sort().join() === wantShown.slice().sort().join() && f1.shown.includes(a) && f1.status.includes(wantShown.length + ' of ' + LISTED.length) && f1.emptyGroups === 0,
      'B13 typing in the filter keeps the sources whose names, parts or places match, says how many, and hides emptied groups', f1);
    await p.keyboard.down('Control'); await p.keyboard.press('KeyA'); await p.keyboard.up('Control'); await p.keyboard.press('Backspace');
    await p.keyboard.type('zzqx-no-such-source');
    const f2 = await p.evaluate(() => ({shown: [...document.querySelectorAll('#src-groups label[data-source]')].filter(l => !l.hidden).length, status: document.getElementById('src-filter-status').textContent,
      clear: !!document.querySelector('#src-filter-status [data-src-filterclear]'), role: document.getElementById('src-filter-status').getAttribute('role')}));
    check(f2.shown === 0 && /No source matches/.test(f2.status) && f2.clear && f2.role === 'status', 'B14 a filter that matches nothing says so in a status line and offers to clear it', f2);
    await p.click('[data-src-filterclear]');
    const f3 = await p.evaluate(() => ({shown: [...document.querySelectorAll('#src-groups label[data-source]')].filter(l => !l.hidden).length, value: document.getElementById('src-filter').value, focus: document.activeElement.id}));
    check(f3.shown === LISTED.length && f3.value === '' && f3.focus === 'src-filter', 'B15 clearing the filter brings every source back and returns focus to the box', f3);
    check((await hashOf(p)) === '#mode=sources', 'B16 the filter text is not part of the address', await hashOf(p));

    // the Show filter marks the sources it hides all of, and blocks none
    for (const scope of ['across', 'within']){
      await p.select('#scope', scope);
      const dim = await p.evaluate(() => ({dim: [...document.querySelectorAll('#src-groups label.showdim')].map(l => l.dataset.source), disabled: [...document.querySelectorAll('#src-groups input')].filter(i => i.disabled).length,
        note: document.getElementById('src-scopenote').textContent, reset: !!document.querySelector('#src-scopenote [data-scope-reset]')}));
      const wantDim = LISTED.filter(id => !R0.all.some(l => l.source === id && l.scope === scope)); // no link of it, in either setup view, has this scope
      check(dim.dim.slice().sort().join() === wantDim.slice().sort().join() && dim.disabled === 0 && (wantDim.length === 0 || (dim.reset && dim.note.length > 20)),
        `B17 Show "${scope}": the sources it hides all of are marked, none is disabled, and the list offers to show everything`, {got: dim.dim.length, want: wantDim.length});
    }
    await p.click('#src-scopenote [data-scope-reset]');
    check(await p.evaluate(() => document.getElementById('scope').value === 'both' && document.querySelectorAll('#src-groups label.showdim').length === 0), 'B18 "Show everything" lifts the Show filter');

    // the done button
    await p.click('#src-groups label[data-source="' + a + '"]');
    await p.click('#src-done');
    const done = await p.evaluate(() => ({picker: document.body.dataset.picker, focus: document.activeElement.closest('#view-switch') !== null}));
    check(done.picker === 'closed' && done.focus, 'B19 "Show its reach" folds the list and moves focus to the view switch', done);
    await p.close();

    // a start button on the empty state
    const q = await open({hash: '#mode=sources'});
    await q.click('#src-starts [data-src-start="' + SM.starts[0] + '"]');
    const s2 = await snap(q);
    const fo = await q.evaluate(() => ({picker: document.body.dataset.picker, focus: !!document.activeElement.closest('#reach')}));
    check(diffState({sources: [SM.starts[0]]}, s2).length === 0 && fo.picker === 'closed' && fo.focus, 'B20 a start button picks that source, folds the list and moves focus to its reach', {bad: diffState({sources: [SM.starts[0]]}, s2).slice(0, 2), fo});
    await q.close();
  });

  // ================= C. reach against the oracle =================
  console.log('\nC. Reach, recomputed from the model by tests/oracle.js');
  await section('C', async () => {
    check(LISTED.length > 10 && R0.links.length > 50 && R0.total > 5, 'C0 the model gives the oracle sources, links and kinds of session to check against', {sources: LISTED.length, links: R0.links.length, total: R0.total});
    const p = await open({hash: '#mode=sources', width: 1440, height: 900});
    // every source alone, in every combination of setup x labels x view
    const bad1 = [];
    for (const id of LISTED){
      const states = matrix([id]);
      const snaps = await walk(p, states);
      states.forEach((st, i) => diffState(st, snaps[i]).forEach(b => bad1.push(id + ' ' + stateName(st) + ': ' + b)));
    }
    check(bad1.length === 0, `C1 every source alone (${LISTED.length} sources x 8 states): the summary, both views and the list match the model`, bad1.slice(0, 5));
    await agrees(p, matrix(LISTED), 'C2 every source at once, in all 8 states');
    // pairs, triples and seeded random selections
    const rnd = mulberry32(20261221);
    const pick = n => { const pool = LISTED.slice(), out = []; while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]); return out; };
    const sels = [];
    for (let i = 0; i < 12; i++) sels.push(pick(2));
    for (let i = 0; i < 8; i++) sels.push(pick(3));
    for (let i = 0; i < 6; i++) sels.push(pick(2 + Math.floor(rnd() * 8)));
    const bad3 = [];
    for (const ids of sels){
      const states = matrix(ids).filter(() => rnd() < 0.5);
      if (!states.length) states.push({sources: ids});
      const snaps = await walk(p, states);
      states.forEach((st, i) => diffState(st, snaps[i]).forEach(b => bad3.push(ids.join('+') + ' ' + stateName(st) + ': ' + b)));
    }
    check(bad3.length === 0, `C3 ${sels.length} seeded selections of several sources match the model`, bad3.slice(0, 5));
    // the Show filter: every source alone and all at once, each side of it
    const bad4 = [];
    let hiddenSeen = 0, partial = 0, scopeOnly = 0;
    for (const scope of ['across', 'within']){
      for (const ids of LISTED.map(id => [id]).concat([LISTED])){
        const states = [{sources: ids, scope}, {sources: ids, scope, setup: true, view: 'constellation'}, {sources: ids, scope, setup: true, full: true}];
        const snaps = await walk(p, states);
        states.forEach((st, i) => {
          diffState(st, snaps[i]).forEach(b => bad4.push(ids.join('+') + ' ' + stateName(st) + ': ' + b));
          want(st).sources.forEach(s => { if (s.hidden.length) hiddenSeen++; if (s.scopeOnly) scopeOnly++; if (s.hidden.length && s.links.length) partial++; });
        });
      }
    }
    check(bad4.length === 0, 'C4 with the Show filter on, each source and all of them match the model: hidden links are counted, never shown as reach or as absence', bad4.slice(0, 5));
    // No source straddles the filter today (each is wholly "across" or wholly "within", since Duet's notes got
    // chips of their own). If one ever does, C4 above already holds its partly hidden reach to the oracle.
    check(hiddenSeen > 0 && scopeOnly > 0 && partial <= hiddenSeen, 'C5 the model gave that check sources the Show filter hides all of', {hiddenSeen, scopeOnly, partial});
    // classic projects on: more sources, one more kind of session, a link that holds for some rows only
    const bad6 = [];
    for (const id of LISTED_CLASSIC){
      const states = matrix([id], {classic: true}).filter((st, i) => CLASSIC_ONLY.includes(id) || i % 3 === 0);
      const snaps = await walk(p, states);
      states.forEach((st, i) => diffState(st, snaps[i]).forEach(b => bad6.push(id + ' ' + stateName(st) + ': ' + b)));
    }
    check(bad6.length === 0, `C6 with classic projects on, every source (${LISTED_CLASSIC.length}) matches the model`, bad6.slice(0, 5));
    await agrees(p, matrix(LISTED_CLASSIC, {classic: true}), 'C7 with classic projects on, every source at once, in all 8 states');
    await p.close();
    // a source whose links are told apart by read and write
    check(!!writer, 'C8 the model has a source some sessions write and others only read', writer && writer.id);
    if (writer){
      const q = await open({hash: hashFor({sources: [writer.id]})});
      const s = await snap(q);
      const lines = s.sources[0].places.flatMap(pl => pl.cards.flatMap(c => c.links));
      const wrong = lines.filter(x => { const l = writer.links.find(y => y.id === x.id && y.band === x.band); return !l || (x.writes === '1') !== l.writes || /writes/.test(x.words) !== l.writes || !x.words.startsWith(linkPhrase(l)); });
      check(lines.length === writer.links.length && wrong.length === 0 && lines.some(x => x.writes === '1') && lines.some(x => x.writes === '0'),
        'C9 a write is shown only for the sessions whose own reach entry carries it, on the same chip', wrong.slice(0, 3));
      await q.close();
    }
  });

  // ================= D. dossiers =================
  console.log('\nD. Dossiers: each link\'s own evidence');
  await section('D', async () => {
    const evDiff = (cards, links, where, classic) => {
      const bad = [];
      const key = x => [x.id, x.band, x.ev, String(x.writes), x.wk].join('|');
      const got = cards.map(key).sort().join(' ; '), exp = links.map(l => [l.id, l.band, l.ev, l.writes ? 1 : 0, l.wk].join('|')).sort().join(' ; ');
      if (got !== exp) bad.push(where + ': evidence cards want [' + exp.slice(0, 200) + '] got [' + got.slice(0, 200) + ']');
      links.forEach(l => {
        const c = cards.find(x => x.id === l.id && x.band === l.band);
        if (!c) return;
        if (c.quotes.slice().sort().join() !== l.quote.slice().sort().join()) bad.push(where + ' ' + l.id + ': quotes ' + c.quotes.join() + ' vs ' + l.quote.join());
        if (c.groups.slice().sort().join() !== observedGroups(l).sort().join()) bad.push(where + ' ' + l.id + ': observed groups ' + c.groups.join() + ' vs ' + observedGroups(l).join());
        if (l.inferred && !c.inferred.includes(norm(l.inferred))) bad.push(where + ' ' + l.id + ': inferred reason missing');
        if (!l.inferred && c.inferred) bad.push(where + ' ' + l.id + ': an inferred reason the model does not give');
        if (l.note && !c.note.includes(norm(l.note))) bad.push(where + ' ' + l.id + ': note missing');
        if (!c.words.startsWith('· ' + linkPhrase(l)) || / · example setup$/.test(c.words) !== (l.kind === 'setup')) bad.push(where + ' ' + l.id + ': heading "' + c.head.slice(0, 100) + '" lacks "' + linkPhrase(l) + '"');
        rowNames(l, classic).forEach(n => { if (!c.head.includes(n)) bad.push(where + ' ' + l.id + ': row qualifier ' + n); });
      });
      return bad;
    };
    for (const over of [{}, {setup: true}, {classic: true, setup: true}]){
      const name = stateName(over);
      const ids = over.classic ? LISTED_CLASSIC : LISTED;
      const p = await open({hash: hashFor(Object.assign({sources: []}, over)), width: 1440, height: 900});
      const bad = [];
      let seenCards = 0, seenNodes = 0, seenChips = 0, seenNone = 0;
      for (const id of ids){
        const st = Object.assign({sources: [id]}, over);
        await setState(p, st);
        const exp = want(st), es = exp.sources[0];
        const ds = await dossier(p, 'source|' + id);
        if (es.other){
          if (!ds.open || !ds.offer || ds.ev.length || !ds.text.includes(norm(over.setup ? SM.stockOnly : SM.setupOnly))) bad.push(id + ': other-view source dossier');
          continue;
        }
        if (!ds.open || ds.role !== 'dialog' || !ds.title.includes(norm(es.label)) || !ds.text.includes(norm(es.full))) bad.push(id + ': source dossier title or text');
        evDiff(ds.ev, es.links, id + ' source dossier', !!over.classic).forEach(b => bad.push(b));
        if (ds.none.slice().sort().join() !== es.unreached.slice().sort().join()) bad.push(id + ': source dossier "not shown" list');
        if (ds.separate !== es.separate || ds.notShared !== !es.shared) bad.push(id + ': source dossier store sentences');
        if (ds.loose !== (es.shared && es.places.some(pl => pl.loose.length > 0))) bad.push(id + ': source dossier says which place is no shared store');
        if (uniq(ds.stores).sort().join() !== uniq(es.places.flatMap(pl => (es.shared ? pl.stores : []))).sort().join()) bad.push(id + ': source dossier stores named');
        if (/does not reach|doesn.t reach|never reaches/i.test(ds.text)) bad.push(id + ': source dossier states an absence as fact');
        // one store of it, from the Constellation's side
        const l0 = es.links[0];
        const dn = await dossier(p, 'node|' + l0.node);
        const nl = es.links.filter(l => l.node === l0.node);
        evDiff(dn.ev, nl, id + ' store dossier', !!over.classic).forEach(b => bad.push(b));
        if (dn.shared !== (l0.store || '')) bad.push(id + ': store dossier names the store ' + dn.shared + ' vs ' + l0.store);
        if (!l0.store && !dn.text.includes(norm(SM.notShared))) bad.push(id + ': store dossier lacks the not-shared sentence');
        if (l0.store && !dn.text.includes(norm(MODEL.stores[l0.store].brief))) bad.push(id + ': store dossier lacks the store label');
        if (!dn.targets.includes('source|' + id)) bad.push(id + ': store dossier does not link back to the source');
        seenNodes++;
        // the same store from a chip in the Columns view: that column's sessions come first
        const dc = await dossier(p, 'chip|' + l0.col + '|' + l0.chip);
        evDiff(dc.ev, nl, id + ' chip dossier', !!over.classic).forEach(b => bad.push(b));
        const here = dc.ev.filter(e => e.here === '1').map(e => e.id).sort().join(), wantHere = nl.filter(l => l.col === l0.col).map(l => l.id).sort().join();
        if (here !== wantHere) bad.push(id + ': chip dossier marks this column\'s sessions');
        seenChips++;
        // a session it reaches, and one nothing shows it reaching
        const dk = await dossier(p, 'card|' + l0.card);
        evDiff(dk.ev, es.links.filter(l => l.card === l0.card), id + ' card dossier', !!over.classic).forEach(b => bad.push(b));
        if (!dk.title.includes(norm(CARD[l0.card].full))) bad.push(id + ': card dossier title');
        seenCards++;
        if (es.unreached.length){
          const du = await dossier(p, 'card|' + es.unreached[0]);
          if (du.ev.length || !/nothing on this map shows/i.test(du.text) || !du.text.includes(norm(SM.absence)) || /does not reach|doesn.t reach|never reaches/i.test(du.text)) bad.push(id + ': unreached card dossier wording');
          seenNone++;
        }
      }
      check(bad.length === 0, `D1 ${name}: every source's dossier, a store's, a chip's and a session's carry each link's own evidence (quotes, observed groups, inferred reasons, notes)`, bad.slice(0, 5));
      check(seenCards > 0 && seenNodes > 0 && seenChips > 0 && seenNone > 0, `D2 ${name}: session, store, chip and unreached-session dossiers were opened`, {seenCards, seenNodes, seenChips, seenNone});
      await p.close();
    }
    // a session the Show filter alone keeps a source from is not called unreached
    const sc = ['across', 'within'].map(scope => ({scope, s: want({sources: LISTED, scope}).sources.find(x => x.filtered.length)})).find(x => x.s);
    check(!!sc, 'D3 the model has a source the Show filter hides a whole kind of session of');
    if (sc){
      const p = await open({hash: hashFor({sources: [sc.s.id], scope: sc.scope})});
      const d = await dossier(p, 'card|' + sc.s.filtered[0]);
      const hid = await p.evaluate(() => ({n: (document.querySelector('#dossier [data-scope-hidden]') || {dataset: {}}).dataset.scopeHidden, reset: !!document.querySelector('#dossier [data-scope-reset]')}));
      check(d.open && d.ev.length === 0 && hid.n === '1' && hid.reset && !/nothing on this map shows/i.test(d.text), 'D4 its dossier says the Show filter hides the link, and offers to show everything, rather than saying nothing reaches it', {hid, text: d.text.slice(0, 160)});
      await p.click('#dossier [data-scope-reset]');
      const s = await snap(p);
      check(s.ui.scope === 'both' && s.sources[0] && s.sources[0].hidden === '0', 'D5 that offer lifts the Show filter', s.ui);
      await p.close();
    }
  });

  // ================= E. shapes of source: other view, places, groups, folds =================
  console.log('\nE. Setup-only sources, places and stores, shared lines');
  await section('E', async () => {
    check(otherSide.length > 0 && multiPlace.length > 0 && separate.length > 0 && notShared.length > 0, 'E0 the model has a setup-only source, sources kept in several places, some as separate stores, and one that is no shared store',
      {otherSide: otherSide.length, multiPlace: multiPlace.length, separate: separate.length, notShared: notShared.length});
    if (otherSide.length){
      const s = otherSide[0];
      const names = await (async () => { const t = await open(); const n = await t.evaluate(() => [0, 1].map(i => document.querySelector('#setup-toggle [data-setup="' + i + '"] .ph-hide').textContent)); await t.close(); return n; })();
      const p = await open({hash: hashFor({sources: [s.id]})});
      const s0 = await snap(p);
      const btn = await p.evaluate(() => { const b = document.querySelector('#reach-body [data-src-view]'); return b ? b.textContent.trim() : null; });
      check(s0.sources[0].text.includes(norm(SM.setupOnly)) && s0.sources[0].offer === '1' && !!btn && btn.includes(names[1]), 'E1 a setup-only source, with the example setup off, says so and offers that view by its own name', {btn});
      check(s0.cols.length === 0 && s0.viewnote.length > 20 && await p.evaluate(() => !!document.querySelector('#src-viewnote [data-src-view]')), 'E2 the Columns area explains why it is empty and repeats the offer', s0.viewnote.slice(0, 160));
      check(s0.sources[0].num.includes(names[0]) && s0.count.includes(names[0]), 'E3 with nothing to show in this view, the headline names the view rather than only saying 0', {num: s0.sources[0].num, count: s0.count});
      // the same offer inside the source's dossier: it turns the view and the dossier stays, now with the evidence
      const d0 = await dossier(p, 'source|' + s.id);
      await p.click('#dossier [data-src-view]');
      const d1 = await readDossier(p);
      const f1 = await p.evaluate(() => ({setup: document.querySelector('[data-setup="1"]').getAttribute('aria-checked'), focusIn: !!document.activeElement.closest('#dossier')}));
      check(d0.offer && d0.ev.length === 0 && d1.open && d1.target === 'source|' + s.id && f1.setup === 'true' && d1.ev.length > 0 && f1.focusIn,
        'E4 the offer inside the source\'s dossier turns the example setup on and the dossier stays open with the evidence', {d0: d0.offer, ev: d1.ev.length, f1});
      await p.keyboard.press('Escape'); await pause(150);
      await p.click('#setup-toggle [data-setup="0"]');
      await p.click('[data-view="constellation"]');
      const g = await snap(p);
      check(g.nodes.length === 0 && g.viewnote.length > 20, 'E5 the Constellation says the same over its empty canvas', {nodes: g.nodes.length, note: g.viewnote.slice(0, 80)});
      await p.click('#reach-body [data-src-view]');
      const s2 = await snap(p);
      check(diffState({sources: [s.id], setup: true, view: 'constellation'}, s2).length === 0 && s2.nodes.length > 0 && s2.viewnote === '', 'E6 the offer turns the example setup on and the source\'s reach appears', diffState({sources: [s.id], setup: true, view: 'constellation'}, s2).slice(0, 3));
      check(await p.evaluate(() => document.activeElement && document.activeElement !== document.body), 'E7 focus survives the offer button disappearing');
      await p.close();
    }
    {
      // places and stores: who is called a store of its own, who is not shared, and no session under the wrong place
      const p = await open({hash: '#mode=sources', width: 1440, height: 900});
      const bad = [];
      for (const setup of [false, true]){
        const exp = want({sources: LISTED, setup});
        const sn = (await walk(p, [{sources: LISTED, setup}]))[0];
        exp.sources.forEach(es => {
          const ss = sn.sources.find(x => x.id === es.id);
          if (!ss || es.other) return;
          ss.places.forEach(pl => pl.cards.forEach(c => c.links.forEach(l => { if (!l.id.endsWith('@' + pl.home)) bad.push(es.id + ': link ' + l.id + ' under ' + pl.home); })));
          if (ss.separate && !es.places.every(pl => pl.stores.length)) bad.push(es.id + ': called separate stores though a place names no store');
          if (ss.separate && uniq(es.places.map(pl => pl.stores.join())).length !== es.places.length) bad.push(es.id + ': called separate stores though two places name the same store');
          if (!ss.separate && ss.text.includes(norm(SM.perPlace))) bad.push(es.id + ': says each place is its own store without the model saying so');
          if (es.shared && ss.text.includes(norm(SM.notShared)) && !es.places.some(pl => pl.loose.length)) bad.push(es.id + ': says not shared though every link ends in a store');
        });
      }
      check(bad.length === 0, 'E8 a place is called a store of its own only where the model names a different shared store at every place, and no session is listed under another place', bad.slice(0, 4));
      // sessions told the same thing share one line in the summary
      const bad2 = [];
      let grouped = 0;
      for (const setup of [false, true]){
        const exp = want({sources: LISTED, setup});
        await setState(p, {sources: LISTED, setup});
        const dom = await p.evaluate(() => [...document.querySelectorAll('#reach-body .rgroup')].map(g => ({source: g.closest('.rsrc').dataset.source, place: g.closest('.rplace').dataset.place,
          cards: [...g.querySelectorAll('.rcards > li[data-card]')].map(li => li.dataset.card), lines: g.querySelectorAll('[data-glink]').length, eachShown: !!g.querySelector('.rlinks .each')})));
        const sig = (src, place, card) => exp.links.filter(l => l.source === src && l.home === place && l.card === card).map(l => [l.node, l.band, l.kind, l.ev, l.writes, l.rows.join('+'), l.listNote || ''].join('|')).join('||');
        dom.forEach(g => {
          if (!g.cards.length || !g.lines) bad2.push('empty group in ' + g.source);
          if (uniq(g.cards.map(c => sig(g.source, g.place, c))).length !== 1) bad2.push(g.source + '@' + g.place + ': sessions with different links share a line: ' + g.cards.join());
          if ((g.cards.length > 1) !== g.eachShown) bad2.push(g.source + '@' + g.place + ': "each" shown=' + g.eachShown + ' for ' + g.cards.length + ' sessions');
          if (g.cards.length > 1) grouped++;
        });
        const perPlace = {};
        dom.forEach(g => g.cards.forEach(c => { const k = g.source + '@' + g.place + '>' + c; perPlace[k] = (perPlace[k] || 0) + 1; }));
        Object.entries(perPlace).filter(([, n]) => n > 1).forEach(([k]) => bad2.push(k + ' is listed twice'));
      }
      check(bad2.length === 0 && grouped > 0, 'E9 in the summary a line shared by several sessions is true of each of them, and no session is listed twice', bad2.slice(0, 4));
      await p.close();
    }
    {
      // several sources at once: each block starts folded so the map stays in sight; a single source starts open
      const p = await open({width: 1920, height: 1080, hash: hashFor({sources: LISTED})});
      const folded = await p.evaluate(() => [...document.querySelectorAll('#reach-body details.rsrc')].map(d => d.open));
      await setState(p, {sources: LISTED.slice(0, 1)});
      const one = await p.evaluate(() => [...document.querySelectorAll('#reach-body details.rsrc')].map(d => d.open));
      check(folded.length === LISTED.length && folded.every(o => !o) && one.length === 1 && one[0], 'E10 with every source picked each block starts folded; a single source starts open', {folded: folded.filter(Boolean).length, one});
      await setState(p, {sources: LISTED});
      await p.click('#reach-body details.rsrc > summary');
      await p.click('#labelmode');
      const kept = await p.evaluate(() => [...document.querySelectorAll('#reach-body details.rsrc')].map(d => d.open));
      check(kept[0] && kept.slice(1).every(o => !o), 'E11 a block the reader opened stays open when the page redraws', kept.slice(0, 3));
      await p.close();
    }
    if (oneReach.length){
      const s = oneReach[0];
      const p = await open({width: 1920, height: 1080, hash: hashFor({sources: [s.id]})});
      const sn = await snap(p);
      check(sn.sources[0].reached === '1' && sn.cols.length === 1 && sn.cards.filter(c => c.reached === '1').length === 1 && sn.sources[0].none.length === R0.total - 1,
        'E12 a source with one reach lights one session in one column and lists every other kind of session as not shown', {reached: sn.sources[0].reached, cols: sn.cols});
      await p.close();
    }
  });

  // sessions a reader might have checked in the other mode: the model's demo picks, settled as the page settles them
  const PICKS = O.settle(MODEL.picker.demo, false);
  const setClassic = (page, on) => page.evaluate(on => { const el = document.getElementById('classic'); if (el.checked !== on) el.click(); }, on);
  const clickSource = async (page, id) => { await page.evaluate(id => { if (document.getElementById('picker-body').hidden) document.getElementById('picker-toggle').click();
    document.querySelector('#src-groups label[data-source="' + id + '"]').scrollIntoView({block: 'center'}); }, id); await page.click('#src-groups label[data-source="' + id + '"]'); };
  const spread = uniq([LISTED[0], LISTED[Math.floor(LISTED.length / 2)], LISTED[LISTED.length - 1]]);
  const partialScope = ['across', 'within'].map(scope => ({scope, s: want({sources: LISTED, scope}).sources.find(x => x.hidden.length && x.links.length)})).find(x => x.s);

  // ================= F. the address: links =================
  console.log('\nF. The address: every source-mode state from a fresh link');
  await section('F', async () => {
    const LINKS = [
      {sources: [someSource.id]},
      {sources: spread, view: 'constellation'},
      {sources: [multiPlace[0].id], setup: true, full: true},
      partialScope ? {sources: [partialScope.s.id], scope: partialScope.scope} : {sources: [someSource.id], scope: 'across'},
      {sources: [someSource.id], scope: 'within', view: 'constellation', setup: true},
      otherSide.length ? {sources: [otherSide[0].id]} : {sources: [someSource.id]},
      {sources: CLASSIC_ONLY.slice(0, 1).concat([someSource.id]), classic: true},
      {sources: spread.concat(multiPlace.slice(0, 2).map(s => s.id)), picks: PICKS.slice(0, 2), setup: true, scope: 'within', view: 'constellation', full: true, classic: true},
      {sources: LISTED, setup: true},
      {sources: LISTED_CLASSIC, classic: true, full: true},
      {},
      {view: 'constellation', setup: true, picks: PICKS.slice(0, 1)},
    ];
    for (const [i, st] of LINKS.entries()){
      const exp = want(st);
      const p = await open({hash: '#' + exp.hash, width: 1440, height: 900});
      const s = await snap(p);
      const bad = diffState(st, s);
      if (s.ui.picks.join() !== O.settle(st.picks || [], !!st.classic).join()) bad.push('session picks: ' + s.ui.picks.join());
      check(bad.length === 0, `F1.${i + 1} opening #${exp.hash.slice(0, 70)}${exp.hash.length > 70 ? '…' : ''} sets every control and shows that reach, and the address stays as it was`, bad.slice(0, 3));
      check(s.picker === (exp.sources.length ? 'closed' : 'open'), `F1.${i + 1}b ${exp.sources.length ? 'a link with sources opens on the map, the list folded' : 'a link with no source opens with the list open'}`, s.picker);
      await p.close();
    }
    // the sources travel in the address in session-first mode too, and come back with the switch
    {
      const st = {mode: 'sessions', sources: spread, picks: PICKS.slice(0, 2), setup: true};
      const p = await open({hash: hashFor(st)});
      const s = await snap(p);
      check(s.mode === 'sessions' && s.hash === hashFor(st) && s.hash.endsWith('src=' + want(st).sources.map(x => x.id).join('.')) && s.srcRows === 0 && !s.reachShown && !/mode=/.test(s.hash),
        'F2 a session-first link keeps the sources picked for later: mode= is absent, src= stays, and nothing of source mode shows', {hash: s.hash, mode: s.mode});
      await p.click('#mode-switch [data-mode="sources"]');
      const s2 = await snap(p);
      const st2 = Object.assign({}, st, {mode: 'sources'});
      check(diffState(st2, s2).length === 0, 'F3 switching to "A memory source" shows the reach of those sources at once', diffState(st2, s2).slice(0, 3));
      await p.close();
    }
    // hand-typed links are read leniently and written back in the one plain form
    const a = someSource.id, b = LISTED.find(id => id !== a);
    const [x, y] = LISTED.indexOf(a) < LISTED.indexOf(b) ? [a, b] : [b, a];
    const TIDY = [
      ['#src=' + y + '.' + x + '&mode=sources', {sources: [x, y]}, 'the sources are put in table order and the keys in the page\'s order'],
      ['#mode=sources&src=no_such_source.' + a + '.also-bad', {sources: [a]}, 'unknown source ids are dropped'],
      ['#mode=sources&src=' + a + '.' + a, {sources: [a]}, 'a source named twice is picked once'],
      ['#mode=nonsense&src=' + a, {mode: 'sessions', sources: [a]}, 'an unknown mode falls back to session-first'],
      ['#mode=sources&src=', {}, 'an empty src= is dropped'],
      ['#src=' + a + '&view=constellation&mode=sources&setup=1', {sources: [a], view: 'constellation', setup: true}, 'the page\'s own keys come first'],
      ['#mode=sources&src=' + a + '&open=source:no_such_source', {sources: [a]}, 'details of a source that does not exist are dropped'],
      ['#mode=sources&src=' + a + '&open=source:' + b, {sources: [a]}, 'details of a source that is not picked are dropped'],
    ].concat(CLASSIC_ONLY.length ? [['#mode=sources&src=' + CLASSIC_ONLY[0] + '.' + a, {sources: [a]}, 'a source only classic projects have is dropped while that option is off']] : []);
    for (const [i, [from, st, why]] of TIDY.entries()){
      const p = await open({hash: from});
      const m = await addressMatchesControls(p);
      const hid = await p.evaluate(() => document.getElementById('dossier').hidden);
      check(m.h === hashFor(st) && m.ok && hid, `F4.${i + 1} ${from.slice(0, 80)} is tidied to "${hashFor(st)}": ${why}`, {h: m.h, ui: m.ui});
      await p.close();
    }
    // details: each kind of target a source-mode link can name comes back from the address it wrote
    {
      const es = R0.sources.find(s => s.id === a), l0 = es.links[0];
      const targets = ['source|' + a, 'node|' + l0.node, 'chip|' + l0.col + '|' + l0.chip, 'card|' + l0.card];
      const p = await open({hash: hashFor({sources: [a]})});
      const bad = [];
      for (const t of targets){
        await p.evaluate(t => MM.openDossier(t, document.body), t);
        const h = await hashOf(p);
        if (!/[&#]open=/.test(h) || /\|/.test(h)) bad.push(t + ' wrote ' + h);
        const q = await open({hash: h});
        const d = await readDossier(q);
        const h2 = await hashOf(q);
        if (!d.open || d.target !== t || h2 !== h || d.ev.length === 0) bad.push(t + ': reopened as ' + d.target + ' at ' + h2);
        await q.close();
      }
      check(bad.length === 0, 'F5 details of a source, a store, a chip and a session each reopen from the address the page wrote for them, evidence and all', bad);
      check((await hashOf(p)).endsWith('&open=card:' + l0.card), 'F6 the address names the open details with ":" where the target has "|"', await hashOf(p));
      await p.close();
    }
    // an address typed while the page is open
    {
      const p = await open({hash: hashFor({sources: [a]})});
      await p.evaluate(h => { location.hash = h; }, hashFor({sources: [b], view: 'constellation', setup: true}));
      await p.waitForFunction(id => { const s = document.querySelectorAll('#reach-body .rsrc'); return s.length === 1 && s[0].dataset.source === id; }, {timeout: 5000}, b).catch(() => {});
      const s = await snap(p);
      check(diffState({sources: [b], view: 'constellation', setup: true}, s).length === 0, 'F7 editing the address by hand changes the sources, the view and the setup switch to match', diffState({sources: [b], view: 'constellation', setup: true}, s).slice(0, 3));
      await p.evaluate(() => { location.hash = ''; });
      await p.waitForFunction(() => document.body.dataset.mode === 'sessions', {timeout: 5000}).catch(() => {});
      const e = await snap(p);
      await p.click('#mode-switch [data-mode="sources"]');
      const e2 = await snap(p);
      check(e.mode === 'sessions' && !e.reachShown && e.hash === '' && e2.ui.sources.length === 0 && e2.hash === '#mode=sources', 'F8 an emptied address returns to session-first mode with no source picked', {mode: e.mode, hash: e.hash, sources: e2.ui.sources});
      await p.close();
    }
    // a walk of seeded changes: after every one the address says what the controls say
    {
      const p = await open({hash: '#mode=sources', width: 1440, height: 900});
      const rnd = mulberry32(138);
      const bad = [];
      for (let i = 0; i < 60; i++){
        const r = rnd();
        await p.evaluate((r, r2) => {
          const q = s => document.querySelector(s);
          const rows = [...document.querySelectorAll('#src-groups input[data-srcpick]')]; // none while the page is session-first
          if (r < 0.45 && rows.length) rows[Math.floor(r2 * rows.length)].click();
          else if (r < 0.45) q('#mode-switch [aria-checked="false"]').click();
          else if (r < 0.55) q('#setup-toggle [data-setup="' + (q('[data-setup="1"]').getAttribute('aria-checked') === 'true' ? 0 : 1) + '"]').click();
          else if (r < 0.65) q('#labelmode').click();
          else if (r < 0.75) q('#view-switch [aria-checked="false"]').click();
          else if (r < 0.85){ const sc = q('#scope'); sc.value = ['both', 'across', 'within'][Math.floor(r2 * 3)]; sc.dispatchEvent(new Event('change', {bubbles: true})); }
          else if (r < 0.93) q('#classic').click();
          else q('#mode-switch [aria-checked="false"]').click();
        }, r, rnd());
        const m = await addressMatchesControls(p);
        if (!m.ok) bad.push('step ' + i + ': "' + m.h + '" vs controls ' + JSON.stringify(m.ui));
        else if (m.ui.mode === 'sources'){ const d = diffState(m.ui, m.snap); if (d.length) bad.push('step ' + i + ' ' + m.h + ': ' + d[0]); }
      }
      check(bad.length === 0, 'F9 through 60 seeded changes (sources, setup, labels, view, Show, classic, mode) the address and the reach always say what the controls say', bad.slice(0, 3));
      await p.close();
    }
  });

  // ================= G. Back and Forward =================
  console.log('\nG. History: Back and Forward across modes, picks and details');
  await section('G', async () => {
    const a = someSource.id, b = multiPlace.length ? multiPlace[0].id : LISTED.find(id => id !== a);
    const p = await open({width: 1440, height: 900});
    const steps = [await hashOf(p)], states = [{mode: 'sessions'}];
    const act = async (fn, st) => { await fn(); await settle(p); steps.push(await hashOf(p)); states.push(st); };
    await act(() => p.click('#mode-switch [data-mode="sources"]'), {});
    await act(() => clickSource(p, a), {sources: [a]});
    await act(() => clickSource(p, b), {sources: [a, b]});
    await act(() => p.click('[data-setup="1"]'), {sources: [a, b], setup: true});
    await act(() => p.click('[data-view="constellation"]'), {sources: [a, b], setup: true, view: 'constellation'});
    await act(() => p.select('#scope', 'across'), {sources: [a, b], setup: true, view: 'constellation', scope: 'across'});
    await act(() => setClassic(p, true), {sources: [a, b], setup: true, view: 'constellation', scope: 'across', classic: true});
    await act(() => p.click('#labelmode'), {sources: [a, b], setup: true, view: 'constellation', scope: 'across', classic: true, full: true});
    await act(() => clickSource(p, a), {sources: [b], setup: true, view: 'constellation', scope: 'across', classic: true, full: true});
    await act(() => p.click('#mode-switch [data-mode="sessions"]'), {mode: 'sessions', sources: [b], setup: true, view: 'constellation', scope: 'across', classic: true, full: true});
    await act(() => p.click('#mode-switch [data-mode="sources"]'), {sources: [b], setup: true, view: 'constellation', scope: 'across', classic: true, full: true});
    const wrote = steps.map((h, i) => (h === hashFor(states[i]) ? 'ok' : `step ${i}: "${h}" vs "${hashFor(states[i])}"`));
    check(wrote.every(w => w === 'ok') && steps.every((h, i) => !i || h !== steps[i - 1]) && await p.evaluate(n => history.length >= n, steps.length),
      'G1 each change the reader makes in source mode writes a new address: the mode, each source, the setup switch, the view, Show, classic, labels', wrote.filter(w => w !== 'ok').slice(0, 3));
    const walked = [];
    for (let i = steps.length - 2; i >= 0; i--){
      await go(p, 'back');
      const m = await addressMatchesControls(p);
      const d = states[i].mode === 'sessions' ? [] : diffState(states[i], m.snap);
      walked.push(m.h === steps[i] && m.ok && !d.length ? 'ok' : `back to step ${i}: "${m.h}" vs "${steps[i]}" ${d[0] || ''}`);
    }
    check(walked.every(w => w === 'ok'), 'G2 Back walks through every change in turn, and after each step the controls, the address and the reach agree', walked.filter(w => w !== 'ok').slice(0, 3));
    const start = await p.evaluate(() => ({mode: document.body.dataset.mode, picker: document.body.dataset.picker, sessions: document.getElementById('picker-groups').getClientRects().length > 0,
      src: document.getElementById('src-picker').getClientRects().length > 0, empty: document.getElementById('empty').getClientRects().length > 0}));
    check(start.mode === 'sessions' && start.picker === 'open' && start.sessions && !start.src && start.empty, 'G3 Back to the start shows the session-first empty page with its own picker open', start);
    const fwd = [];
    for (let i = 1; i < steps.length; i++){
      await go(p, 'forward');
      const m = await addressMatchesControls(p);
      const d = states[i].mode === 'sessions' ? [] : diffState(states[i], m.snap);
      fwd.push(m.h === steps[i] && m.ok && !d.length ? 'ok' : `forward to step ${i}: "${m.h}" vs "${steps[i]}" ${d[0] || ''}`);
    }
    check(fwd.every(w => w === 'ok'), 'G4 Forward walks back up through the same steps', fwd.filter(w => w !== 'ok').slice(0, 3));
    // a new change after going Back starts a new branch, as in any browser
    await go(p, 'back'); await go(p, 'back'); await go(p, 'back');
    await clickSource(p, LISTED.find(id => id !== a && id !== b)); await settle(p);
    const m5 = await addressMatchesControls(p);
    check(m5.ok && m5.ui.sources.length === 3 && diffState(m5.ui, m5.snap).length === 0, 'G5 a change made after going Back is kept, and the address follows it', m5.h);
    await p.close();

    // Back or Forward to a mode with nothing picked opens that mode's picker
    const q = await open({width: 1440, height: 900});
    await q.click('#mode-switch [data-mode="sources"]');
    await q.click('#src-starts [data-src-start="' + SM.starts[0] + '"]');
    const pk = () => q.evaluate(() => ({mode: document.body.dataset.mode, picker: document.body.dataset.picker, src: document.getElementById('src-picker').getClientRects().length > 0,
      sessions: document.getElementById('picker-groups').getClientRects().length > 0, srcEmpty: document.getElementById('src-empty').getClientRects().length > 0,
      reach: document.getElementById('reach').getClientRects().length > 0, hash: location.hash}));
    const k0 = await pk();
    await go(q, 'back');
    const k1 = await pk();
    check(k0.picker === 'closed' && k1.hash === '#mode=sources' && k1.mode === 'sources' && k1.picker === 'open' && k1.src && !k1.sessions && k1.srcEmpty && !k1.reach,
      'G6 Back to source mode with nothing picked reopens the source list (it was folded) and shows the empty state', {k0, k1});
    await go(q, 'back');
    const k2 = await pk();
    check(k2.hash === '' && k2.mode === 'sessions' && k2.picker === 'open' && k2.sessions && !k2.src, 'G7 Back again lands session-first with nothing picked: the session picker is open, not the source list', k2);
    await go(q, 'forward'); await go(q, 'forward');
    const k3 = await pk();
    check(k3.mode === 'sources' && k3.reach && k3.hash === hashFor({sources: [SM.starts[0]]}), 'G8 Forward twice brings the picked source and its reach back', k3);
    await q.close();
    // the same when the reader had folded the list by turning to the map, and session picks exist
    const r = await open({width: 1440, height: 900, hash: hashFor({mode: 'sessions', picks: PICKS.slice(0, 2)})});
    const r0 = await r.evaluate(() => document.body.dataset.picker);
    await r.click('#mode-switch [data-mode="sources"]');
    const r1 = await r.evaluate(() => document.body.dataset.picker);
    await clickSource(r, a);
    await r.evaluate(() => document.querySelector('#view-columns .colhead').click()); await pause(60);
    const r2 = await r.evaluate(() => document.body.dataset.picker);
    await go(r, 'back');
    const r3 = await r.evaluate(() => ({picker: document.body.dataset.picker, hash: location.hash, src: document.getElementById('src-picker').getClientRects().length > 0}));
    check(r0 === 'closed' && r1 === 'open' && r2 === 'closed' && r3.picker === 'open' && r3.src && r3.hash === hashFor({picks: PICKS.slice(0, 2)}),
      'G9 with session picks in the address too: the list opens on entering source mode with no source, folds when the reader turns to the map, and reopens on Back to no source', {r0, r1, r2, r3});
    await r.close();

    // details are a step of their own: Back closes them, and closing them leaves no extra step behind
    const d = await open({width: 1440, height: 900, hash: '#mode=sources'});
    await d.click('#src-starts [data-src-start="' + SM.starts[0] + '"]'); await settle(d);
    const sid = SM.starts[0];
    const base = await hashOf(d), len0 = await d.evaluate(() => history.length);
    await d.click('#reach-body [data-target="source|' + sid + '"]');
    const o1 = await d.evaluate(() => ({hash: location.hash, open: MM.state.open, len: history.length, hidden: document.getElementById('dossier').hidden}));
    check(o1.open === 'source|' + sid && o1.hash === base + '&open=source:' + sid && o1.len === len0 + 1 && !o1.hidden, 'G10 opening a source\'s evidence adds open=source:… to the address as one new step', o1);
    await d.click('#view-columns .scard');
    const o2 = await d.evaluate(() => ({hash: location.hash, open: MM.state.open, len: history.length}));
    check(/^card\|/.test(o2.open) && o2.hash === base + '&open=' + o2.open.replace(/\|/g, ':') && o2.len === o1.len, 'G11 moving to a session\'s details replaces that step instead of adding one', o2);
    await d.keyboard.press('Escape');
    await d.waitForFunction(b => location.hash === b, {timeout: 3000}, base).catch(() => {});
    const o3 = await d.evaluate(() => ({hash: location.hash, hidden: document.getElementById('dossier').hidden, len: history.length}));
    check(o3.hash === base && o3.hidden && o3.len === o1.len, 'G12 Escape closes the details and steps back to the address from before they opened', o3);
    await pause(80);
    await go(d, 'back');
    check((await hashOf(d)) === '#mode=sources', 'G13 the next Back undoes the pick before it: closing details left no step in between', await hashOf(d));
    await go(d, 'forward'); await go(d, 'forward');
    await d.waitForFunction(() => /open=/.test(location.hash), {timeout: 3000}).catch(() => {});
    const o4 = await d.evaluate(() => ({open: MM.state.open, hidden: document.getElementById('dossier').hidden, hash: location.hash}));
    check(o4.open === o2.open && !o4.hidden, 'G14 Forward opens the same details again', o4);
    await go(d, 'back');
    const o5 = await d.evaluate(() => ({open: MM.state.open, hidden: document.getElementById('dossier').hidden, hash: location.hash}));
    check(o5.hidden && o5.hash === base, 'G15 and Back closes them', o5);
    await d.close();
    // a link straight to a source's details
    const l = await open({hash: hashFor({sources: [sid]}) + '&open=source:' + sid});
    const lo = await l.evaluate(id => ({open: MM.state.open, hidden: document.getElementById('dossier').hidden, title: (document.getElementById('dossier-title') || {}).textContent,
      exp: document.querySelector('#reach-body [data-target="source|' + id + '"]').getAttribute('aria-expanded'), ev: document.querySelectorAll('#dossier .evcard').length}), sid);
    check(lo.open === 'source|' + sid && !lo.hidden && lo.title.includes(SRC[sid].label) && lo.ev > 0, 'G16 a link with open=source:… opens on that source\'s evidence', lo);
    await l.keyboard.press('Escape'); await pause(250);
    check((await hashOf(l)) === hashFor({sources: [sid]}) && await l.evaluate(() => document.getElementById('dossier').hidden), 'G17 closing details that a link opened edits the address in place', await hashOf(l));
    await l.close();
  });

  // ================= H. Copy link =================
  console.log('\nH. Copy link in source mode');
  await section('H', async () => {
    const st = {sources: spread, setup: true, view: 'constellation'};
    const c = await open({hash: hashFor(st)});
    await c.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: t => { window.__copied = t; return Promise.resolve(); }}}));
    await c.click('#copylink'); await pause(60);
    const cp = await c.evaluate(() => ({copied: window.__copied, href: location.href, status: document.getElementById('copystatus').textContent, box: document.getElementById('linkbox').hidden}));
    check(cp.copied === cp.href && cp.copied.endsWith(hashFor(st)) && /mode=sources/.test(cp.copied) && /src=/.test(cp.copied) && cp.status === 'Link copied.' && cp.box,
      'H1 Copy link copies this page\'s full address, mode and sources included, and says "Link copied."', cp);
    // the copied link opens the same reach
    const o = await open({url: cp.copied});
    await o.waitForFunction(() => document.body.dataset.ready === '1', {timeout: 10000});
    const so = await snap(o);
    check(diffState(st, so).length === 0, 'H2 opening the copied link shows the same sources, view and reach', diffState(st, so).slice(0, 3));
    await o.close();
    const extra = LISTED.find(id => !spread.includes(id));
    await clickSource(c, extra); await settle(c);
    await c.click('#copylink'); await pause(60);
    const st2 = Object.assign({}, st, {sources: spread.concat([extra])});
    check(await c.evaluate(() => window.__copied === location.href) && (await c.evaluate(() => window.__copied)).endsWith(hashFor(st2)), 'H3 the copied link always reflects the latest pick', await c.evaluate(() => window.__copied));
    await c.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: () => Promise.reject(new DOMException('no', 'NotAllowedError'))}}));
    await c.click('#copylink'); await pause(60);
    const fb = await c.evaluate(() => { const f = document.getElementById('linkfield'); return {shown: !document.getElementById('linkbox').hidden, value: f.value, href: location.href, focus: document.activeElement === f}; });
    check(fb.shown && fb.value === fb.href && fb.focus && /mode=sources/.test(fb.value), 'H4 when the browser refuses the clipboard, the source-mode link is shown in a box, ready to copy by hand', fb);
    await c.close();
    // with details open, the link carries them too
    const d = await open({hash: hashFor({sources: [someSource.id]})});
    await d.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: t => { window.__copied = t; return Promise.resolve(); }}}));
    await d.click('#reach-body [data-target="source|' + someSource.id + '"]');
    await d.click('#copylink'); await pause(60);
    check((await d.evaluate(() => window.__copied)).endsWith(hashFor({sources: [someSource.id]}) + '&open=source:' + someSource.id), 'H5 with a source\'s evidence open, the copied link opens on it', await d.evaluate(() => window.__copied));
    await d.close();
  });

  // ================= I. the site frame =================
  console.log('\nI. Served over http and framed by a page of the same site');
  await section('I', async () => {
    const PAGE_HTML = fs.readFileSync(INDEX);
    const hostHTML = src => '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Host page</title></head><body><h1 id="about">A page that frames the map</h1>'
      + '<p><a href="#about">About</a></p><iframe id="tool" title="Claude Memory Map" src="' + src + '" style="width:1280px;height:900px;border:0"></iframe></body></html>';
    const server = http.createServer((req, res) => {
      const u = req.url.split('?')[0];
      const send = (code, body) => { res.writeHead(code, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'}); res.end(body); };
      if (u === '/tool/') send(200, PAGE_HTML);
      else if (u === '/host.html') send(200, hostHTML('/tool/'));
      else if (u === '/xhost.html') send(200, hostHTML(SERVER + '/tool/'));
      else if (u === '/favicon.ico') { res.writeHead(204); res.end(); }
      else send(404, 'not found');
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, resolve); });
    SERVER = 'http://127.0.0.1:' + server.address().port;
    SERVER2 = 'http://localhost:' + server.address().port;
    try {
      const toolFrame = async pg => { const el = await pg.waitForSelector('#tool'); const f = await el.contentFrame();
        await f.waitForFunction(() => document.body && document.body.dataset.ready === '1', {timeout: 10000}); return f; };
      const hostHash = pg => pg.evaluate(() => location.hash);
      const frameHash = f => f.evaluate(() => location.hash);
      const a = someSource.id, b = LISTED.find(id => id !== a);

      const s = await open({url: SERVER + '/tool/' + hashFor({sources: [a]})});
      await s.waitForFunction(() => document.body.dataset.ready === '1');
      const ss = await snap(s);
      check(diffState({sources: [a]}, ss).length === 0, 'I1 source mode works the same when the page is served over http', diffState({sources: [a]}, ss).slice(0, 3));
      await s.close();

      const h = await open({url: SERVER + '/host.html'});
      let f = await toolFrame(h);
      await f.click('#mode-switch [data-mode="sources"]');
      const m0 = {host: await hostHash(h), frame: await frameHash(f)};
      await f.click('#src-groups label[data-source="' + a + '"]');
      await f.click('#src-groups label[data-source="' + b + '"]');
      const m1 = {host: await hostHash(h), frame: await frameHash(f), share: await f.evaluate(() => MM.shareURL())};
      const both = hashFor({sources: [a, b]});
      check(m0.host === '#mode=sources' && m0.frame === m0.host && m1.host === both && m1.frame === both && m1.share === SERVER + '/host.html' + both,
        'I2 framed by a page of the same site, the map keeps that page\'s address in step with mode= and src=, and Copy link gives that page\'s address', {m0, m1});
      await h.evaluate(() => history.back());
      await f.waitForFunction(id => !document.getElementById('src-' + id).checked, {timeout: 3000}, b).catch(() => {});
      await pause(100);
      const m2 = {host: await hostHash(h), sources: (await f.evaluate(snapPage)).ui.sources.join()};
      check(m2.host === hashFor({sources: [a]}) && m2.sources === a, 'I3 Back in the framing page steps the map back one source, and the page\'s address follows', m2);
      await h.evaluate(() => history.back()); await pause(150);
      await h.evaluate(() => history.back()); await pause(150);
      const m3 = {host: await hostHash(h), mode: await f.evaluate(() => document.body.dataset.mode)};
      check(m3.host === '' && m3.mode === 'sessions', 'I4 Back twice more leaves source mode, in the frame and in the page\'s address', m3);
      await h.evaluate(() => history.forward()); await pause(150);
      await h.evaluate(() => history.forward()); await pause(150);
      await h.evaluate(() => history.forward()); await pause(150);
      const m4 = {host: await hostHash(h), snap: await f.evaluate(snapPage)};
      check(m4.host === both && diffState({sources: [a, b]}, m4.snap).length === 0, 'I5 and Forward steps it all the way forward again', {host: m4.host, bad: diffState({sources: [a, b]}, m4.snap).slice(0, 2)});
      await h.close();

      // a link to the framing page carries the mode and the sources into the map
      const [x, y] = LISTED.indexOf(a) < LISTED.indexOf(b) ? [a, b] : [b, a];
      const h2 = await open({url: SERVER + '/host.html#src=' + y + '.' + x + '&setup=1&mode=sources&view=constellation'});
      f = await toolFrame(h2);
      const st = {sources: [x, y], setup: true, view: 'constellation'};
      const s2 = await f.evaluate(snapPage);
      check(diffState(st, s2).length === 0 && await hostHash(h2) === hashFor(st), 'I6 a link to the framing page opens the map in that mode with those sources, and the address is written back in its plain form', {host: await hostHash(h2), bad: diffState(st, s2).slice(0, 2)});
      // the reader edits the framing page's address by hand
      await h2.evaluate(hh => { location.hash = hh; }, hashFor({sources: [a]}));
      await f.waitForFunction(() => document.querySelectorAll('#reach-body .rsrc').length === 1, {timeout: 3000}).catch(() => {});
      const s3 = await f.evaluate(snapPage);
      check(diffState({sources: [a]}, s3).length === 0, 'I7 editing the framing page\'s address changes the map to match', diffState({sources: [a]}, s3).slice(0, 2));
      // the framing page's own anchors are not the map's to overwrite
      await h2.evaluate(() => { location.hash = 'about'; });
      await pause(100);
      await f.evaluate(id => document.getElementById('src-' + id).click(), b);
      await pause(100);
      const an = {host: await hostHash(h2), frame: await frameHash(f), share: await f.evaluate(() => MM.shareURL())};
      check(an.host === '#about' && an.frame === both && an.share === SERVER + '/tool/' + both, 'I8 while the framing page sits on an anchor of its own, the map leaves that address alone and shares its own', an);
      await h2.close();

      // framed by another site: the map keeps to its own address and raises no error
      const xh = await open({url: SERVER2 + '/xhost.html'});
      f = await toolFrame(xh);
      await f.click('#mode-switch [data-mode="sources"]');
      await f.click('#src-groups label[data-source="' + a + '"]');
      await pause(100);
      const xo = {host: await hostHash(xh), frame: await frameHash(f), share: await f.evaluate(() => MM.shareURL())};
      check(xo.host === '' && xo.frame === hashFor({sources: [a]}) && xo.share === SERVER + '/tool/' + hashFor({sources: [a]}), 'I9 framed by a page of another site, the map uses its own address and does not touch the other page', xo);
      await xh.close();
    } finally {
      // the browser keeps its connections open: close them, or close() never calls back
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    }
  });

  // ================= J. bridges between the two modes =================
  console.log('\nJ. Bridges');
  await section('J', async () => {
    const srcOfChip = chip => TABLE.find(s => s.chips.includes(chip)).id;
    const p = await open({width: 1440, height: 900, hash: hashFor({mode: 'sessions', picks: PICKS})});
    const chip = await p.evaluate(() => { const c = document.querySelector('#view-columns .chip[data-lit="1"]'); c.click(); return c.dataset.chip; });
    const b1 = await p.evaluate(() => { const b = document.querySelector('#dossier [data-src-bridge]'); return b ? {id: b.dataset.srcBridge, text: b.textContent.trim()} : null; });
    check(b1 && b1.id === srcOfChip(chip) && b1.text.includes(SRC[b1.id].label), 'J1 a chip\'s details in session-first mode offer to show that source\'s whole reach, by name', {chip, b1});
    await p.click('#dossier [data-src-bridge]');
    const s1 = await snap(p);
    const st1 = await p.evaluate(() => ({dossier: document.getElementById('dossier').hidden, focus: document.activeElement && document.activeElement.closest('#reach') !== null, picker: document.body.dataset.picker}));
    const e1 = {sources: [srcOfChip(chip)], picks: PICKS};
    check(diffState(e1, s1).length === 0 && st1.dossier && st1.picker === 'closed', 'J2 the button switches to source mode with exactly that source picked, the session picks kept in the address', diffState(e1, s1).slice(0, 3));
    check(st1.focus, 'J3 focus lands on that source\'s reach');
    await go(p, 'back');
    const sb = await p.evaluate(() => ({mode: document.body.dataset.mode, hash: location.hash}));
    check(sb.mode === 'sessions' && /open=chip:/.test(sb.hash), 'J4 Back returns to session-first mode, on the details the reader came from', sb);
    // a store node's details in the Constellation
    await p.keyboard.press('Escape'); await pause(250);
    await p.click('[data-view="constellation"]');
    const node = await p.evaluate(() => { MM.graph.settle(); const n = MM.graph.nodes().find(x => x.kind === 'store'); MM.openDossier('node|' + n.id, document.getElementById('graph')); return n.id; });
    const b2 = await p.evaluate(() => { const b = document.querySelector('#dossier [data-src-bridge]'); return b ? b.dataset.srcBridge : null; });
    check(b2 === srcOfChip(node.split('@')[0]), 'J5 a store\'s details offer the same bridge', {node, b2});
    await p.click('#dossier [data-src-bridge]');
    const s2 = await snap(p);
    const e2 = {sources: [b2], picks: PICKS, view: 'constellation'};
    check(diffState(e2, s2).length === 0 && s2.nodes.length > 0, 'J6 and it keeps the reader in the Constellation', diffState(e2, s2).slice(0, 3));
    await p.click('[data-view="columns"]');

    // source mode -> add a session to the session-first picks
    const exp = want({sources: [b2], picks: PICKS});
    const on = new Set(PICKS);
    const col = id => MODEL.columns.list.find(c => c.cards.some(k => k.id === id));
    const picked = k => (k.auto ? (col(k.id).codePicks || []).some(id => on.has(id)) : k.picks.some(id => on.has(id)));
    const target = exp.shownCards.map(c => CARD[c.id]).find(k => !k.auto && !picked(k));
    check(!!target, 'J7 the map shows a session outside the reader\'s picks to add', exp.shownCards.length);
    if (target){
      await p.click('#view-columns .scard[data-card="' + target.id + '"]');
      const add = await p.evaluate(() => { const b = document.querySelector('#dossier [data-src-addpick]'); return b ? {row: b.dataset.srcAddpick, text: b.textContent.trim()} : null; });
      check(add && target.picks.includes(add.row) && /add/i.test(add.text), 'J8 a session\'s details in source mode offer to add that session to the session-first picks', {card: target.id, add});
      await p.click('#dossier [data-src-addpick]');
      const after = await p.evaluate(row => ({mode: document.body.dataset.mode, picked: document.getElementById(row).checked, open: !document.getElementById('dossier').hidden,
        again: !!document.querySelector('#dossier [data-src-addpick]'), go: !!document.querySelector('#dossier [data-src-gosessions]'),
        focus: document.activeElement && document.activeElement.closest('#dossier') !== null, text: document.getElementById('dossier').textContent, hash: location.hash}), add.row);
      const e3 = hashFor({sources: [b2], picks: PICKS.concat([add.row])});
      check(after.mode === 'sources' && after.picked && after.open && !after.again && after.go && /picks/i.test(after.text) && after.hash.startsWith(e3) && /open=card:/.test(after.hash),
        'J9 adding keeps the reader in source mode, ticks the row, writes it to the address and says it is now among the picks', {hash: after.hash, e3});
      check(after.focus, 'J10 focus stays in the details after the add button is replaced');
      await p.click('#dossier [data-src-gosessions]');
      const fin = await p.evaluate(id => ({mode: document.body.dataset.mode, on: !!document.querySelector('#view-columns .scard.on[data-card="' + id + '"]'), dossier: document.getElementById('dossier').hidden}), target.id);
      check(fin.mode === 'sessions' && fin.on && fin.dossier, 'J11 "See it in how I use Claude" switches back with that session on the map', fin);
      await p.click('#mode-switch [data-mode="sources"]');
    }
    // a session that follows other picks says why instead of offering a dead button
    const auto = Object.values(CARD).find(k => k.auto && R0.cards.some(c => c.id === k.id));
    if (auto){
      const a2 = await p.evaluate(id => { MM.openDossier('card|' + id, document.body); const d = document.getElementById('dossier'); return {open: !d.hidden, add: !!d.querySelector('[data-src-addpick]'), text: d.textContent}; }, auto.id);
      check(a2.open && !a2.add && a2.text.includes(auto.auto), 'J12 a session that follows other picks explains that instead of offering an add button', {open: a2.open, add: a2.add});
    }
    await p.close();
    // session-first cards gain nothing from source mode
    const q = await open({hash: hashFor({mode: 'sessions', picks: PICKS})});
    await q.click('#view-columns .scard.on');
    const card = await q.evaluate(() => ({bridge: !!document.querySelector('#dossier [data-src-bridge]'), add: !!document.querySelector('#dossier [data-src-addpick]')}));
    check(!card.bridge && !card.add, 'J13 a session\'s details in session-first mode gain nothing from source mode', card);
    await q.close();
  });

  // ================= K. keyboard =================
  console.log('\nK. Keyboard');
  await section('K', async () => {
    const p = await open({width: 1440, height: 900});
    await p.focus('#mode-switch [data-mode="sessions"]');
    await p.keyboard.press('ArrowRight');
    let st = await p.evaluate(() => ({mode: document.body.dataset.mode, focus: document.activeElement.dataset.mode, hash: location.hash}));
    check(st.mode === 'sources' && st.focus === 'sources' && st.hash === '#mode=sources', 'K1 Arrow Right on the mode switch moves to and selects "A memory source"', st);
    await p.keyboard.press('ArrowLeft');
    st = await p.evaluate(() => ({mode: document.body.dataset.mode, focus: document.activeElement.dataset.mode}));
    check(st.mode === 'sessions' && st.focus === 'sessions', 'K2 Arrow Left goes back', st);
    await p.focus('#mode-switch [data-mode="sources"]');
    await p.keyboard.press('Enter');
    check(await p.evaluate(() => document.body.dataset.mode) === 'sources', 'K3 Enter on a choice selects it');
    const ring = await p.evaluate(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2; });
    check(ring, 'K4 the focused choice shows a focus ring');
    const stops = await p.evaluate(() => [...document.querySelectorAll('#mode-switch [role="radio"]')].map(b => b.dataset.mode + ':' + b.tabIndex + ':' + b.getAttribute('aria-checked')).join());
    check(stops === 'sessions:-1:false,sources:0:true', 'K4b the mode switch is one Tab stop, on the checked choice', stops);
    // filter, then a row, all from the keyboard
    await p.focus('#src-filter');
    await p.keyboard.type(someSource.label);
    for (let i = 0; i < 60; i++){
      await p.keyboard.press('Tab');
      if (await p.evaluate(id => document.activeElement && document.activeElement.dataset.srcpick === id, someSource.id)) break;
    }
    const onRow = await p.evaluate(() => document.activeElement.dataset.srcpick || null);
    check(onRow === someSource.id, 'K5 Tab moves from the filter through the matching rows to a source checkbox', onRow);
    await p.keyboard.press('Space');
    st = await p.evaluate(() => ({picked: [...document.querySelectorAll('#src-groups input:checked')].map(i => i.dataset.srcpick), focus: document.activeElement.dataset.srcpick || null,
      ring: getComputedStyle(document.activeElement).outlineStyle, hash: location.hash}));
    check(st.picked.join() === onRow && st.focus === onRow && st.ring !== 'none' && st.hash === hashFor({sources: [onRow]}), 'K6 Space picks it, the address follows, and focus stays on the row, visibly', st);
    // a chip in the Columns view
    const chipSel = '#view-columns .chip:not(.sample)';
    await p.focus(chipSel);
    await p.keyboard.press('Enter');
    st = await p.evaluate(() => ({open: !document.getElementById('dossier').hidden, target: MM.state.open, focus: document.activeElement.id, role: document.getElementById('dossier').getAttribute('role')}));
    check(st.open && /^chip\|/.test(st.target) && st.focus === 'dossier-title' && st.role === 'dialog', 'K7 Enter on a chip opens its details and moves focus to the title', st);
    await p.keyboard.press('Escape'); await pause(250);
    st = await p.evaluate(sel => ({closed: document.getElementById('dossier').hidden, back: document.activeElement === document.querySelector(sel)}), chipSel);
    check(st.closed && st.back, 'K8 Escape closes them and returns focus to the chip', st);
    // a session card
    await p.focus('#view-columns .scard');
    await p.keyboard.press('Enter');
    st = await p.evaluate(() => ({open: !document.getElementById('dossier').hidden, target: MM.state.open}));
    check(st.open && /^card\|/.test(st.target), 'K9 Enter on a session opens its details', st);
    await p.keyboard.press('Escape'); await pause(250);
    // the summary's fold and its buttons
    await p.focus('#reach-toggle');
    await p.keyboard.press('Enter');
    check(await p.evaluate(() => document.getElementById('reach-toggle').getAttribute('aria-expanded') === 'false' && getComputedStyle(document.getElementById('reach-body')).display === 'none'), 'K10 Enter folds the reach summary');
    await p.keyboard.press('Enter');
    check(await p.evaluate(() => document.getElementById('reach-toggle').getAttribute('aria-expanded') === 'true'), 'K11 and unfolds it');
    await p.focus('#reach-body .rcards button');
    await p.keyboard.press('Enter');
    st = await p.evaluate(() => ({open: !document.getElementById('dossier').hidden, target: MM.state.open}));
    check(st.open && /^card\|/.test(st.target), 'K12 a session named in the summary opens its details from the keyboard', st);
    await p.keyboard.press('Escape'); await pause(250);
    // the Constellation
    await p.click('[data-view="constellation"]');
    await p.focus('#graph');
    const f0 = await p.evaluate(() => MM.graph.focused());
    await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    st = await p.evaluate(() => ({open: !document.getElementById('dossier').hidden, target: MM.state.open, focused: MM.graph.focused(), live: document.getElementById('graph-live').textContent,
      ev: document.querySelectorAll('#dossier .evcard[data-evlink]').length, name: document.getElementById('graph').getAttribute('aria-label')}));
    check(!!f0 && st.open && st.target.split('|')[1] === st.focused && st.live.length > 10 && st.ev > 0, 'K13 the graph takes the keyboard in source mode: arrows move, Enter opens source-mode details', st);
    check(/source/i.test(st.name), 'K14 the graph\'s accessible name speaks of sources in source mode', st.name);
    await p.keyboard.press('Escape'); await pause(250);
    check(await p.evaluate(() => document.getElementById('dossier').hidden && document.activeElement.id === 'graph'), 'K15 Escape returns to the graph');
    const listBtn = await p.evaluate(() => { document.getElementById('graph-list-toggle').click(); const h = document.querySelector('#graph-list h2'); return {shown: !document.getElementById('graph-list').classList.contains('sr-only'), h: h.textContent}; });
    check(listBtn.shown && /source/i.test(listBtn.h), 'K16 "Show as a list" shows the list, headed for source mode', listBtn);
    await p.close();
    // with motion allowed the graph still settles on the same reach
    const q = await open({hash: hashFor({sources: [someSource.id], view: 'constellation'}), reduce: false});
    await settle(q);
    const sn = await snap(q);
    check(sn.nodes.length > 0 && diffState({sources: [someSource.id], view: 'constellation'}, sn).length === 0, 'K17 with motion allowed the Constellation shows the same reach', diffState({sources: [someSource.id], view: 'constellation'}, sn).slice(0, 2));
    await q.close();
  });

  // ================= L. the classic projects option =================
  console.log('\nL. Classic projects: off by default, on by choice');
  await section('L', async () => {
    const classicCards = R1.cards.filter(c => !R0.cards.some(k => k.id === c.id)).map(c => c.id);
    const classicChips = uniq(R1.all.filter(l => !R0.all.some(k => k.chip === l.chip)).map(l => l.chip));
    check(CLASSIC_ONLY.length > 0 && classicCards.length > 0 && R1.total === R0.total + classicCards.length, 'L0 the model has sources and a kind of session that only classic projects have', {sources: CLASSIC_ONLY.length, cards: classicCards, off: R0.total, on: R1.total});
    const p = await open({hash: hashFor({sources: LISTED}), width: 1440, height: 900});
    const everywhere = () => p.evaluate((cards, chips, srcs) => { const q = s => document.querySelectorAll(s).length;
      return {cards: cards.reduce((n, id) => n + q('[data-card="' + id + '"]'), 0), chips: chips.reduce((n, id) => n + q('#main [data-chip="' + id + '"]'), 0) + srcs.reduce((n, id) => n + q('[data-source="' + id + '"]'), 0),
        totals: [...new Set([...document.querySelectorAll('#reach-body .rsrc')].map(e => e.dataset.total))].join(), count: document.getElementById('reach-count').textContent,
        box: document.getElementById('classic').checked, boxShown: document.getElementById('classic-row').getClientRects().length > 0}; }, classicCards, classicChips, CLASSIC_ONLY);
    let s = await snap(p), ev = await everywhere();
    await p.evaluate(() => MM.setPickerOpen(true));
    ev.boxShown = await p.evaluate(() => document.getElementById('classic-row').getClientRects().length > 0);
    check(!ev.box && ev.boxShown && ev.cards === 0 && ev.chips === 0 && ev.totals === String(R0.total) && ev.count.includes(' of ' + R0.total + ' kinds of session') && s.listed.length === LISTED.length,
      'L1 off by default: no classic session, chip or source anywhere in the list, the summary or the Columns, and every count is out of the kinds of session without it', ev);
    await p.click('[data-view="constellation"]');
    const gl = await p.evaluate(cards => ({nodes: MM.graph.nodes().filter(n => cards.includes(n.id)).length, list: cards.reduce((n, id) => n + document.querySelectorAll('#graph-list-body [data-card="' + id + '"]').length, 0)}), classicCards);
    check(gl.nodes === 0 && gl.list === 0, 'L2 off: nor in the Constellation or its list', gl);
    await p.click('[data-view="columns"]');
    const dn = await dossier(p, 'source|' + someSource.id);
    check(dn.open && !dn.none.some(id => classicCards.includes(id)) && !dn.ev.some(e => classicCards.includes(e.id.split('>')[0])), 'L3 off: nor in a source\'s details, reached or not', dn.none);
    await p.keyboard.press('Escape'); await pause(250);
    // turn it on from source mode
    await p.evaluate(() => MM.setPickerOpen(true));
    await p.click('#classic-row');
    s = await snap(p); ev = await everywhere();
    check(ev.box && s.hash === hashFor({sources: LISTED, classic: true}) && s.listed.slice().sort().join() === LISTED_CLASSIC.slice().sort().join() && ev.totals === String(R1.total) && ev.count.includes(' of ' + R1.total + ' kinds of session') && ev.cards > 0,
      'L4 turning the option on in source mode adds classic=1, the classic-only sources to the list, the classic session to the map, and one to every total', {hash: s.hash.slice(0, 60), listed: s.listed.length, totals: ev.totals});
    check(diffState({sources: LISTED, classic: true}, s).length === 0, 'L5 on: the summary and the Columns match the model with classic projects in it', diffState({sources: LISTED, classic: true}, s).slice(0, 3));
    // pick the classic-only sources too
    const withClassic = {sources: LISTED_CLASSIC, classic: true};
    await setState(p, withClassic);
    s = await snap(p);
    const cs = s.sources.filter(x => CLASSIC_ONLY.includes(x.id));
    check(diffState(withClassic, s).length === 0 && cs.length === CLASSIC_ONLY.length && cs.every(x => Number(x.reached) > 0), 'L6 on: a classic-only source can be picked and shows its reach', diffState(withClassic, s).slice(0, 3));
    // a link that holds for one of a session's rows only says which
    const narrow = R1.links.find(l => l.rows.length && l.rows.length < l.allRows.length);
    check(!!narrow, 'L7 with classic projects on, the model has a link that holds for some of a session\'s picker rows only');
    if (narrow){
      const line = s.sources.find(x => x.id === narrow.source).places.flatMap(pl => pl.cards).filter(c => c.id === narrow.card).flatMap(c => c.links).find(x => x.id === narrow.id && x.band === narrow.band);
      const names = rowNames(narrow, true);
      check(line && names.length > 0 && names.every(n => line.text.includes(n)) && /only: /.test(line.text), 'L8 its line names the kinds of session it holds for', line && line.text);
    }
    // chips say how many of the column's sessions they reach, out of the sessions on offer
    const chipCounts = await p.evaluate(() => [...document.querySelectorAll('#view-columns .chip:not(.sample)')].map(c => ({col: c.dataset.col, aria: c.getAttribute('aria-label')})));
    const perCol = id => R1.cards.filter(c => c.col === id).length;
    const wrongCount = chipCounts.filter(c => !new RegExp(' of ' + perCol(c.col) + ' kinds? of session in this column').test(c.aria));
    check(chipCounts.length > 0 && wrongCount.length === 0, 'L9 on: each chip\'s count is out of the sessions its column has with classic projects in it', wrongCount.slice(0, 2));
    // turn it off again: what only classic projects have goes, from the picks and the address too
    const before = await hashOf(p);
    await p.evaluate(() => MM.setPickerOpen(true));
    await p.click('#classic-row');
    s = await snap(p); ev = await everywhere();
    check(diffState({sources: LISTED}, s).length === 0 && ev.cards === 0 && ev.chips === 0 && !/classic/.test(s.hash) && !CLASSIC_ONLY.some(id => s.hash.includes(id)),
      'L10 turning it off drops the classic-only sources from the picks, the list, the summary and the address, and every count goes back', {hash: s.hash.slice(0, 80), bad: diffState({sources: LISTED}, s).slice(0, 2)});
    await go(p, 'back');
    s = await snap(p);
    check(s.hash === before && diffState(withClassic, s).length === 0, 'L11 Back brings the option and the classic-only sources back together', diffState(withClassic, s).slice(0, 2));
    await p.close();
    // in session-first mode too, the address does not keep a source the option no longer offers
    const q = await open({hash: hashFor({mode: 'sessions', picks: PICKS.slice(0, 1), sources: [CLASSIC_ONLY[0], someSource.id], classic: true})});
    const h0 = await hashOf(q);
    await q.evaluate(() => MM.setPickerOpen(true));
    await q.click('#classic-row');
    const h1 = await hashOf(q);
    check(h0.includes(CLASSIC_ONLY[0]) && h1 === hashFor({mode: 'sessions', picks: PICKS.slice(0, 1), sources: [someSource.id]}), 'L12 session-first mode: turning the option off takes a classic-only source out of src= as well', {h0, h1});
    await q.close();
  });

  // ================= M. the two focus viewports =================
  console.log('\nM. Viewports: 1920x1080 and iPhone 393x852');
  await section('M', async () => {
    // desktop: with one source picked the map is in view without scrolling, in both views, list folded or open
    {
      const p = await open({width: 1920, height: 1080, hash: hashFor({sources: [someSource.id]})});
      const bad = [];
      const measure = () => p.evaluate(() => {
        const R = el => el.getBoundingClientRect(), vh = innerHeight, vw = innerWidth;
        const out = {scrollY, vh, reach: R(document.getElementById('reach')).toJSON(), pageOverflow: document.documentElement.scrollWidth - vw};
        if (document.body.dataset.view === 'columns'){
          const map = document.getElementById('colmap');
          out.map = R(map).toJSON();
          out.heads = [...map.querySelectorAll('.colhead')].every(h => R(h).top >= 0 && R(h).bottom <= vh);
          out.cards = [...map.querySelectorAll('.scard')].every(c => R(c).top >= 0 && R(c).bottom <= vh);
          out.band = [...map.querySelectorAll('.bandlabel')].some(b => R(b).top >= 0 && R(b).bottom <= vh);
          out.chip = [...map.querySelectorAll('.chip')].some(c => R(c).top >= 0 && R(c).bottom <= vh);
        } else {
          out.map = R(document.getElementById('graph')).toJSON();
          MM.graph.settle();
          out.nodes = MM.graph.nodes().every(n => { const y = out.map.top + n.y; return y >= 0 && y <= vh; });
          const key = R(document.getElementById('graph-key'));
          out.key = key.height > 0 && key.top >= 0 && key.bottom <= vh;
        }
        return out;
      });
      for (const id of LISTED) for (const view of VIEWS) for (const setup of [false, true]){
        if (!want({sources: [id], setup}).links.length) continue;
        await setState(p, {sources: [id], view, setup});
        for (const pickerOpen of [false, true]){
          await p.evaluate(open => { MM.setPickerOpen(open); scrollTo(0, 0); }, pickerOpen);
          await settle(p);
          const m = await measure();
          const where = id + '/' + view + (setup ? '/setup' : '') + (pickerOpen ? '/list open' : '');
          if (m.scrollY !== 0) bad.push(where + ': the page is scrolled');
          if (m.pageOverflow > 0) bad.push(where + ': sideways scroll ' + m.pageOverflow);
          if (view === 'columns'){ if (!(m.heads && m.cards && m.band && m.chip)) bad.push(where + ': columns not in view ' + JSON.stringify({heads: m.heads, cards: m.cards, band: m.band, chip: m.chip, top: Math.round(m.map.top)})); }
          else if (!(m.map.top >= 0 && m.map.bottom <= m.vh + 1 && m.map.height >= 200 && m.nodes && m.key)) bad.push(where + ': graph not in view ' + JSON.stringify({top: Math.round(m.map.top), bottom: Math.round(m.map.bottom), nodes: m.nodes}));
          if (!(m.reach.right <= m.map.left + 1)) bad.push(where + ': the summary is not beside the map');
        }
      }
      check(bad.length === 0, `M1 1920x1080: with any one source picked (${LISTED.length} sources, both setup views) the Columns' sessions and first chips, or the whole Constellation with its key, are in view without scrolling, the summary beside them`, bad.slice(0, 4));
      await p.close();
    }
    const edge = {
      'nothing picked': {},
      'one source': {sources: [someSource.id]},
      'a source with one reach': {sources: [oneReach.length ? oneReach[0].id : LISTED[0]]},
      'a setup-only source, setup view off': {sources: [otherSide.length ? otherSide[0].id : LISTED[0]]},
      'separate stores': {sources: [separate.length ? separate[0].id : LISTED[0]], setup: true},
      'a source that points to another': {sources: [(R0.sources.find(s => s.related.length) || R0.sources[0]).id]},
      'the Show filter hiding part': partialScope ? {sources: [partialScope.s.id], scope: partialScope.scope} : {sources: [LISTED[0]], scope: 'across'},
      'every source, classic projects on': {sources: LISTED_CLASSIC, classic: true, full: true},
    };
    for (const [w, h, touch, dsf, name] of [[1920, 1080, false, 1, 'desktop 1920x1080'], [393, 852, true, 3, 'iPhone 393x852'], [360, 740, true, 2, 'narrow 360x740']]){
      for (const view of VIEWS){
        const p = await open({width: w, height: h, touch, dsf, hash: hashFor({view})});
        const over = [], small = [];
        for (const [label, st] of Object.entries(edge)){
          for (const pickerOpen of (touch ? [false, true] : [false])){
            await setState(p, Object.assign({view}, st));
            await p.evaluate(open => MM.setPickerOpen(open || !document.querySelector('#src-groups input:checked')), pickerOpen);
            if (touch) await p.evaluate(() => { const t = document.getElementById('reach-toggle'); if (t.getAttribute('aria-expanded') !== 'true' && !document.getElementById('reach').hidden) t.click();
              document.querySelectorAll('#reach-body details.rsrc').forEach((d, i) => { if (i < 2) d.open = true; }); });
            const a = await phoneAudit(p);
            if (a.overflow > 0) over.push([label, a.overflow, a.wide]);
            if (touch && a.small.length) small.push([label, a.small]);
          }
        }
        check(over.length === 0, `M2 ${name}, ${view}: no sideways scroll in any edge state`, over.slice(0, 3));
        if (touch) check(small.length === 0, `M3 ${name}, ${view}: every tap target is at least 44px in every edge state`, small.slice(0, 3));
        // details too
        await setState(p, {view, sources: [someSource.id]});
        await p.evaluate(id => MM.openDossier('source|' + id, document.body), someSource.id);
        const d = await phoneAudit(p);
        check(d.overflow <= 0 && (!touch || d.small.length === 0), `M4 ${name}, ${view}: a source's details fit and their controls are large enough`, d);
        if (touch){
          const sheet = await p.evaluate(() => { const r = document.getElementById('dossier').getBoundingClientRect(); return {w: r.width, vw: innerWidth, scrim: !document.getElementById('scrim').hidden}; });
          check(Math.abs(sheet.w - sheet.vw) <= 1 && sheet.scrim, `M5 ${name}, ${view}: the details are a full-width bottom sheet`, sheet);
        }
        await p.close();
      }
    }
    // phone layout specifics
    const p = await open({width: 393, height: 852, touch: true, dsf: 3, hash: hashFor({sources: [someSource.id]})});
    const st = await p.evaluate(() => ({layout: document.getElementById('view-columns').dataset.layout, secs: document.querySelectorAll('#view-columns section.ssec').length,
      bands: [...document.querySelectorAll('#view-columns section.ssec')].map(s => s.querySelectorAll('h4.sband').length),
      font: Math.min(...[...document.querySelectorAll('#view-columns .chip:not(.sample)')].map(c => parseFloat(getComputedStyle(c).fontSize))),
      picker: document.body.dataset.picker, sw: document.getElementById('mode-switch').getBoundingClientRect().width, vw: innerWidth,
      folded: document.getElementById('reach-toggle').getAttribute('aria-expanded'), reachTop: document.getElementById('reach').getBoundingClientRect().top, mapTop: document.getElementById('colmap').getBoundingClientRect().top,
      count: document.getElementById('reach-count').textContent}));
    check(st.layout === 'stack' && st.secs > 0 && st.bands.every(n => n > 0) && st.font >= 14, 'M6 phone: source-mode columns stack with their own band labels and 14px chips', st);
    check(st.picker === 'closed' && st.sw > st.vw * 0.6, 'M7 phone: a link with sources opens on the map, and the mode switch spans the header', st);
    check(st.folded === 'false' && st.reachTop < st.mapTop && st.mapTop < 852 && st.count.includes(someSource.reached.length + ' of ' + R0.total), 'M8 phone: the summary comes first, folded to its one-line count, with the map starting on the first screen', st);
    const tap = async sel => { await p.evaluate(s => document.querySelector(s).scrollIntoView({block: 'center'}), sel);
      const r = await p.evaluate(s => { const b = document.querySelector(s).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }, sel);
      await p.touchscreen.tap(r[0], r[1]); await settle(p); };
    await tap('#picker-toggle');
    const other = LISTED[LISTED.length - 1] === someSource.id ? LISTED[0] : LISTED[LISTED.length - 1];
    await tap('#src-groups label[data-source="' + other + '"]');
    check(await p.evaluate(id => document.getElementById('src-' + id).checked, other), 'M9 phone: tapping a source row picks it');
    await tap('#src-done');
    check(await p.evaluate(() => document.body.dataset.picker === 'closed' && document.querySelectorAll('#reach-body .rsrc').length === 2), 'M10 phone: the done button folds the list and the map shows both sources');
    await tap('#reach-toggle');
    check(await p.evaluate(() => document.getElementById('reach-toggle').getAttribute('aria-expanded') === 'true' && document.getElementById('reach-body').getClientRects().length > 0), 'M11 phone: tapping the summary\'s count unfolds it');
    await tap('#view-columns .chip:not(.sample)');
    check(await p.evaluate(() => !document.getElementById('dossier').hidden && /^chip\|/.test(MM.state.open)), 'M12 phone: tapping a chip opens its sheet');
    await tap('#dossier .closebtn'); await pause(300);
    await tap('#mode-switch [data-mode="sessions"]');
    check(await p.evaluate(() => document.body.dataset.mode === 'sessions'), 'M13 phone: the mode switch works by touch');
    await p.close();
    // contrast of the source-mode parts, both setup states, both label modes
    const q = await open({width: 1920, height: 1080, hash: hashFor({sources: LISTED, setup: true})});
    await q.evaluate(() => { MM.setPickerOpen(true); document.querySelectorAll('#reach-body details.rsrc').forEach(d => { d.open = true; }); });
    const sel = '#mode-switch button, .modelbl, #src-picker *, #reach *, #view-columns *, #src-empty *, #src-viewnote *';
    const low = await contrastAudit(q, sel);
    check(low.length === 0, 'M14 the source-mode text meets WCAG AA contrast (every source picked, example setup)', low);
    await q.select('#scope', 'within');
    await q.evaluate(() => { document.querySelectorAll('#reach-body details.rsrc').forEach(d => { d.open = true; }); });
    const low1 = await contrastAudit(q, sel);
    check(low1.length === 0, 'M15 and with the Show filter on, its notes and marked rows included', low1);
    await q.select('#scope', 'both');
    await setState(q, {});
    const low2 = await contrastAudit(q, sel);
    check(low2.length === 0, 'M16 and in the empty state, as shipped', low2);
    const fam = await q.evaluate(() => [...document.querySelectorAll('#mode-switch button, #src-picker label, #src-filter, #src-empty h2, #src-empty button')].map(e => getComputedStyle(e).fontFamily).join(' | '));
    check(!/\b(Inter|Roboto|Arial|Helvetica|system-ui|-apple-system|BlinkMacSystemFont|Segoe UI)\b/.test(fam) && /MM S/.test(fam), 'M17 the source-mode controls use the page\'s own fonts', fam.slice(0, 160));
    await q.close();
  });

  // ================= N. session-first mode is unchanged =================
  console.log('\nN. Session-first unchanged');
  await section('N', async () => {
    for (const view of VIEWS){
      const p = await open({width: 1440, height: 900, hash: hashFor({mode: 'sessions', picks: PICKS, setup: true, view})});
      const sig = () => p.evaluate(() => { if (document.body.dataset.view === 'constellation') MM.graph.settle();
        return JSON.stringify({cols: document.getElementById('view-columns').innerHTML, sync: document.getElementById('sync').innerHTML, hints: document.getElementById('hints').innerHTML,
          setuprow: document.getElementById('setuprow').innerHTML, picked: [...document.querySelectorAll('#picker-groups input:checked')].map(i => i.id),
          list: document.getElementById('graph-list-body').innerHTML, links: document.body.dataset.view === 'constellation' ? MM.graph.links() : null,
          nodes: document.body.dataset.view === 'constellation' ? MM.graph.nodes().map(n => n.id + n.label) : null, heading: document.getElementById('picker-h').textContent,
          summary: document.getElementById('picker-summary').textContent, key: document.getElementById('graph-key').innerHTML, none: document.getElementById('graph-none').hidden, live: document.getElementById('graph-live').textContent,
          srcList: document.getElementById('src-groups').innerHTML + document.getElementById('src-scopenote').innerHTML, regions: document.body.dataset.view === 'constellation' ? MM.graph.regions().map(r => r.id + r.label) : null, listHead: document.querySelector('#graph-list h2').textContent,
          canvas: document.getElementById('graph').getAttribute('aria-label'), hash: location.hash, shown: ['sync', 'hints', 'setuprow', 'picker-groups', 'reach', 'src-picker', 'src-empty', 'src-viewnote'].map(id => {
            const el = document.getElementById(id); return id + ':' + (!el.hidden && getComputedStyle(el).display !== 'none'); }).join()}); });
      const before = await sig();
      await p.click('#mode-switch [data-mode="sources"]');
      await setState(p, {sources: LISTED.slice(0, 3), picks: PICKS, setup: true, view});
      await setState(p, {sources: [], picks: PICKS, setup: true, view});
      await p.click('#mode-switch [data-mode="sessions"]');
      const after = await sig();
      check(before === after, `N1 ${view}: a visit to source mode leaves the session-first page exactly as it was`, (() => { const a = JSON.parse(before), b = JSON.parse(after); return Object.keys(a).filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k])); })());
      await p.close();
    }
  });

  // ================= O. sources the model keeps apart =================
  console.log('\nO. A source that points to another, and every chip of the model in one source');
  await section('O', async () => {
    const pointers = R0.sources.filter(s => s.related.length);
    check(pointers.length > 0 && pointers.every(s => s.related.every(id => LISTED.includes(id) && id !== s.id && !SRC[id].chips.some(c => s.chips.includes(c)))),
      'O0 the data file has sources that point to another source on the map, one that shares no chip with them', pointers.map(s => s.id));
    if (pointers.length){
      const from = pointers[0], to = from.related[0];
      const p = await open({width: 1920, height: 1080, hash: hashFor({sources: [from.id]})});
      let s = await snap(p);
      const r0 = s.sources[0].related.find(r => r.id === to);
      check(!!r0 && r0.add === to && r0.addText.includes(norm(SRC[to].label)) && r0.text.startsWith(norm(SM.related)) && r0.full === norm(SRC[to].full) && diffState({sources: [from.id]}, s).length === 0,
        'O1 its summary says the other source is on the map as a source of its own, gives that source\'s own text, and offers to add it by name', r0);
      const size = await p.evaluate(id => { const b = document.querySelector('#reach-body [data-src-add="' + id + '"]'), r = b.getBoundingClientRect(), st = getComputedStyle(b);
        return {inView: r.top >= 0 && r.bottom <= innerHeight, h: r.height, name: b.textContent.trim()}; }, to);
      await p.click('#reach-body [data-src-add="' + to + '"]');
      await settle(p);
      s = await snap(p);
      const both = {sources: [from.id, to]};
      const f = await p.evaluate(id => { const a = document.activeElement, d = a && a.parentElement; return {onSummary: !!a && a.tagName === 'SUMMARY' && d.dataset.source === id, open: !!d && d.open,
        ring: !!a && getComputedStyle(a).outlineStyle !== 'none'}; }, to);
      check(diffState(both, s).length === 0 && s.hash === hashFor(both), 'O2 the button adds that source to the picks: both reaches show and the address names both', diffState(both, s).slice(0, 3));
      check(f.onSummary && f.open, 'O3 focus moves to the added source\'s block, which is open', f);
      const r1 = s.sources.find(x => x.id === from.id).related.find(r => r.id === to);
      check(!!r1 && r1.add === null && /\(picked\)/.test(r1.text), 'O4 the pointer then says the other source is picked, and offers no button', r1);
      await go(p, 'back');
      s = await snap(p);
      check(diffState({sources: [from.id]}, s).length === 0, 'O5 Back undoes the addition', diffState({sources: [from.id]}, s).slice(0, 2));
      // the same from a link, in the Constellation, with the keyboard
      await p.click('[data-view="constellation"]');
      await p.focus('#reach-body [data-src-add="' + to + '"]');
      await p.keyboard.press('Enter');
      await settle(p);
      s = await snap(p);
      const st2 = Object.assign({view: 'constellation'}, both);
      check(diffState(st2, s).length === 0 && s.nodes.some(n => n.kind === 'store' && SRC[to].chips.includes(n.id.split('@')[0])), 'O6 from the keyboard, in the Constellation, the added source\'s stores join the graph', diffState(st2, s).slice(0, 2));
      await p.close();
    }
    // every chip the model places anywhere, with a reach entry, is one part of exactly one source the list offers
    const placed = uniq(MODEL.columns.list.flatMap(c => MODEL.columns.bands.flatMap(b => (c.chips[b.id] || []).filter(pl => pl.reach.length).map(pl => pl.chip))));
    const owners = chip => TABLE.filter(t => t.chips.includes(chip)).map(t => t.id);
    const stray = placed.filter(chip => owners(chip).length !== 1 || !LISTED_CLASSIC.includes(owners(chip)[0]) || !R1.all.some(l => l.chip === chip));
    check(placed.length > 20 && stray.length === 0, `O7 every chip the model places on the map (${placed.length}) is part of exactly one source the list offers, so checks C1 and C6 cover it`, stray);
    const unknown = TABLE.flatMap(t => t.chips).filter(c => !MODEL.chips[c]);
    check(unknown.length === 0, 'O8 no source names a chip the model does not have', unknown);
    // the Constellation's captions speak of sources, never of sessions the reader picked
    const q = await open({hash: hashFor({sources: LISTED.slice(0, 1), view: 'constellation', picks: PICKS})});
    const one = await q.evaluate(() => MM.sources.graphModel().words);
    await setState(q, {sources: LISTED.slice(0, 2), view: 'constellation', picks: PICKS});
    const two = await q.evaluate(() => ({words: MM.sources.graphModel().words, key: document.getElementById('graph-key').textContent, none: document.getElementById('graph-none').hidden}));
    check(one.lane !== two.words.lane && ![one.lane, two.words.lane, one.ring, one.size, two.key].some(t => /you picked reaches it|sessions you picked|your sessions/i.test(t)) && two.none,
      'O9 the Constellation\'s lane caption and key speak of the sources\' reach, one source or several, though sessions are picked in the other mode too', {one, two: two.words});
    await q.close();
  });

  const EXPECTED_NOISE = /clipboard write refused/;
  const noise = consoleNoise.filter(m => !EXPECTED_NOISE.test(m));
  check(external.length === 0, 'Z1 no request left the page (only file:, data: and this suite\'s own server)', external.slice(0, 5));
  check(pageErrors.length === 0, 'Z2 no page errors', pageErrors.slice(0, 5));
  check(noise.length === 0, 'Z3 no console errors or warnings', noise.slice(0, 5));

  await browser.close();
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length){ console.log('FAILED:', failures.slice(0, 60).join(' | ') + (failures.length > 60 ? ' | …' : '')); process.exit(1); }
})().catch(e => { console.error('HARNESS ERROR:', e.stack || e.message); process.exit(1); });
