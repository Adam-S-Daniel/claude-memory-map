'use strict';
// What the browser suites share: how to launch the browser, how to read the Columns view from the DOM
// alone, and how to compare that reading with tests/oracle.js. Used by tests_map.js and tests_permutations.js.
const fs = require('fs');
const path = require('path');
const os = require('os');

// Browser launch resolution (as the retired tests_picker.js).
//   CI / serverless: CHROMIUM_PATH unset (or /tmp/chromium) -> @sparticuz/chromium args, headless shell.
//   Local: a Chrome-for-Testing under ~/.cache/puppeteer (or CHROMIUM_PATH) -> desktop args.
//   Claude Code web: a Playwright-managed Chromium under $PLAYWRIGHT_BROWSERS_PATH -> desktop args.
//   Debug knobs (local only): HEADED=1 visible window, DEVTOOLS=1 open devtools, SLOWMO=<ms> per-step delay.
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
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    headless: process.env.HEADED ? false : 'new',
    devtools: !!process.env.DEVTOOLS,
    slowMo: process.env.SLOWMO ? Number(process.env.SLOWMO) : 0,
  };
}

module.exports = function makeHarness(MODEL, OBSERVED){
  function observedResolves(key){
    const m = /^observed-memory:([a-z0-9:_-]+)@([a-z0-9_-]+):([a-z0-9_]+)\.([a-z0-9_]+)$/.exec(key);
    if (!m) return false;
    const [, surface, side, what, name] = m;
    const g = OBSERVED.groups.find(x => x.surface === surface && x.side === side);
    if (!g) return false;
    if (what === 'flag') return g.flags[name] === true;
    if (what === 'att') return g.attachment_types[name] === true;
    return Boolean(g.stores[what] && g.stores[what][name] === true);
  }

  // what the Columns view shows, read from the DOM alone
  const READ_PAGE = () => {
    const q = (s, el) => (el ? [...el.querySelectorAll(s)] : []);
    const sv = el => q('.sv[data-store]', el).map(x => x.dataset.store);
    const sync = document.getElementById('sync'), cols = document.getElementById('view-columns');
    const group = cls => sync.querySelector('.sg.' + cls);
    const one = group('one');
    return {
      hash: location.hash.replace(/^#/, ''),
      columns: q('[data-column]', cols).map(e => e.dataset.column),
      cards: Object.fromEntries(q('.scard', cols).map(e => [e.dataset.card, e.classList.contains('on') ? 'on' : 'off'])),
      chips: q('.chip:not(.sample)', cols).map(e => ({col: e.dataset.col, band: e.closest('[data-band]').dataset.band, chip: e.dataset.chip,
        lit: e.dataset.lit === '1', kind: e.dataset.kind, writes: e.dataset.writes === '1', scope: e.dataset.scope, text: e.textContent})),
      sync: sync.hidden ? null : {
        count: document.getElementById('sync-count').textContent,
        all: sv(group('all')),
        some: q('li[data-who]', group('some')).map(li => ({who: li.dataset.who.split(' '), stores: sv(li), text: li.textContent})),
        one: one ? (q('li[data-who]', one).length ? q('li[data-who]', one).map(li => ({who: li.dataset.who.split(' '), stores: sv(li), text: li.textContent}))
          : (sv(one).length ? [{who: null, stores: sv(one), text: one.textContent}] : [])) : [],
        dashed: q('.sv.doc[data-store]', sync).map(x => x.dataset.store),
        labels: q('.sv[data-store]', sync).map(x => [x.dataset.store, x.textContent, (x.querySelector('.if') || {}).textContent || '']),
        heads: q('h3', sync).map(h => h.textContent),
        notes: q('.syncnotes p', sync).map(p => p.textContent),
        text: sync.textContent,
      },
      top: Object.fromEntries(q('.tops .store', cols).map(e => [e.id.replace('store-', ''),
        q('.sl', e).map(l => ({stores: q('[data-store]', l).map(x => x.dataset.store), who: l.querySelector('.ss').textContent}))])),
      topTitles: Object.fromEntries(q('.tops .store', cols).map(e => [e.id.replace('store-', ''), e.querySelector('.st').textContent])),
      layout: cols.dataset.layout,
      // a band (on the phone, a whole column) left empty says whether the Show filter emptied it: [column, band or '', count or '']
      empties: q('[data-in] .nochips', cols).map(e => [e.closest('[data-in]').dataset.in, e.closest('[data-in]').dataset.band || '', e.dataset.filtered || '', e.textContent]),
      repo: q('.repoband', cols).length,
      rc: q('.rcwrap', cols).map(w => w.dataset.rcSpan),
      boxes: [...document.querySelectorAll('input[data-pick]')].filter(i => i.checked).map(i => i.id),
    };
  };
  // every way the page and the oracle disagree, as short strings ([] when they agree)
  const whoText = names => (names.length > 3 ? names.slice(0, 2).join(', ') + ' and ' + (names.length - 2) + ' more' : names.join(', '));
  // view 'constellation': the Columns view is hidden and not redrawn, so only the picks, the summary and the address are compared
  function differences(got, want, {hash = true, full = false, view = 'columns'} = {}){
    const out = [];
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (!same(got.boxes, want.picks)) out.push('picks ' + got.boxes + ' vs ' + want.picks);
    const drawn = view === 'columns';
    if (drawn && !same(got.columns, want.columns)) out.push('columns ' + got.columns + ' vs ' + want.columns);
    if (drawn && !same(got.cards, want.cards)) out.push('cards ' + JSON.stringify(got.cards) + ' vs ' + JSON.stringify(want.cards));
    const key = c => [c.col, c.band, c.chip, c.lit ? 'lit' : 'dim', c.kind, c.writes ? 'writes' : 'reads', c.scope].join('/');
    const g = drawn ? got.chips.map(key) : [], w = drawn ? want.chips.map(key) : [];
    w.filter(k => !g.includes(k)).forEach(k => out.push('missing chip ' + k));
    g.filter(k => !w.includes(k)).forEach(k => out.push('unexpected chip ' + k));
    // within one cell (a column's band) the chips keep the model's order; the grid lays cells out band by band
    const cells = list => { const m = {}; list.forEach(c => { (m[c.col + '/' + c.band] = m[c.col + '/' + c.band] || []).push(c.chip); }); return m; };
    if (drawn && !out.length && !same(Object.entries(cells(got.chips)).sort(), Object.entries(cells(want.chips)).sort())) out.push('chip order differs inside a cell');
    if (drawn) {
      // an empty band says why it is empty: the model has nothing there, or the Show filter hides what it has
      const bandIds = MODEL.columns.bands.map(b => b.id), wantEmpty = [];
      const has = (col, band) => want.chips.some(c => c.col === col && (!band || c.band === band));
      const word = n => [n ? String(n) : '', n ? 'hidden by the Show filter' : 'nothing on this map'];
      for (const col of want.columns) {
        if (got.layout === 'stack') { if (!has(col)) wantEmpty.push([col, '', ...word(bandIds.reduce((t, b) => t + (want.filtered[col + '/' + b] || 0), 0))]); }
        else for (const b of bandIds) if (!has(col, b)) wantEmpty.push([col, b, ...word(want.filtered[col + '/' + b] || 0)]);
      }
      if (!same(got.empties.map(String).sort(), wantEmpty.map(String).sort())) out.push('empty bands ' + JSON.stringify(got.empties) + ' vs ' + JSON.stringify(wantEmpty));
      if (Boolean(got.repo) !== want.repo || got.repo > 1) out.push('repo box ' + got.repo + ' vs ' + want.repo);
    }
    if (!want.sessions.length) { if (got.sync) out.push('summary shown with nothing picked'); }
    else if (!got.sync) out.push('summary hidden');
    else {
      const n = want.sessions.length, S = want.summary;
      if (n === 1) {
        const have = got.sync.one.flatMap(o => o.stores);
        if (!same(have, S.one.map(i => i.id))) out.push('one-session stores ' + have + ' vs ' + S.one.map(i => i.id));
        if (!got.sync.heads.includes('Used by ' + want.sessions[0].name)) out.push('one-session heading ' + got.sync.heads);
      } else {
        if (!same(got.sync.all, S.all.map(i => i.id))) out.push('shared by all ' + got.sync.all + ' vs ' + S.all.map(i => i.id));
        const groups = items => { const m = new Map(); items.forEach(i => { const k = i.who.join(' '); m.set(k, (m.get(k) || []).concat(i.id)); }); return [...m].map(([who, stores]) => who + ' => ' + stores); };
        const gs = got.sync.some.map(o => o.who.join(' ') + ' => ' + o.stores), ws = groups(S.some);
        if (!same(gs, ws)) out.push('shared by some ' + JSON.stringify(gs) + ' vs ' + JSON.stringify(ws));
        const go = got.sync.one.map(o => o.who.join(' ') + ' => ' + o.stores), wo = groups(S.one);
        if (!same(go, wo)) out.push('used by one ' + JSON.stringify(go) + ' vs ' + JSON.stringify(wo));
        const count = n + ' kinds of session · stores shared by all: ' + S.all.length + ' · by some: ' + S.some.length + ' · by one only: ' + S.one.length
          + (want.scope === 'both' ? '' : ' · under this filter');
        if (got.sync.count !== count) out.push('count line "' + got.sync.count + '" vs "' + count + '"');
      }
      if (n === 1) {
        const count = 'You picked 1 kind of session · it uses ' + S.one.length + (S.one.length === 1 ? ' store' : ' stores') + (want.scope === 'both' ? '' : ' under this filter');
        if (got.sync.count !== count) out.push('count line "' + got.sync.count + '" vs "' + count + '"');
      }
      const dashed = [...S.all, ...S.some, ...S.one].filter(i => !i.seen).map(i => i.id).sort();
      if (!same([...new Set(got.sync.dashed)].sort(), dashed)) out.push('dashed stores ' + got.sync.dashed + ' vs ' + dashed);
      // each store is named by its own label, and a store that is shared only on a condition says the condition
      const shared = new Map([...S.all, ...S.some, ...S.one].map(i => [i.id, i.who.length]));
      for (const [id, text, cond] of got.sync.labels){
        const st = MODEL.stores[id], name = full ? st.full : st.brief, wantCond = st.shareIf && shared.get(id) > 1 ? st.shareIf : '';
        if (text !== name + (wantCond ? ' ' + wantCond : '') || cond !== wantCond) out.push('store label "' + text + '" vs "' + name + (wantCond ? ' ' + wantCond : '') + '"');
      }
    }
    const wt = Object.fromEntries(Object.entries(want.top).map(([k, v]) => [k, v.map(l => ({stores: l.stores, who: 'Used by ' + whoText(l.who)}))]));
    if (drawn && !same(got.top, wt)) out.push('top boxes ' + JSON.stringify(got.top) + ' vs ' + JSON.stringify(wt));
    // on a phone each column carries its own band; on the grid one band spans neighbouring columns
    const rcWant = got.layout === 'stack' ? want.rc.flatMap(x => x.split(' ')) : want.rc;
    if (drawn && !same(got.rc, rcWant)) out.push('Remote Control band ' + JSON.stringify(got.rc) + ' vs ' + JSON.stringify(rcWant));
    if (hash && got.hash !== want.hash) out.push('address "' + got.hash + '" vs "' + want.hash + '"');
    return out;
  }

  return {launchOptions, observedResolves, READ_PAGE, whoText, differences};
};
