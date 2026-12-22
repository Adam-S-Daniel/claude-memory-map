'use strict';
// Many selections, each set through the address alone, each held to an independent reading of the model.
//
//   node tests/tests_permutations.js            the standard run (part of npm test)
//   node tests/tests_permutations.js --deep     every way alone and every pair in more settings, and many more random states
//   options: --n <count> of random states, --seed <number> to repeat a run, --verbose for one line per state,
//            --only single|pair|random|source to run one family
//
// For every state, at the desktop and the phone size the project designs for, it checks that
//   - the address is rewritten in its one plain form and the controls say what it says, however the link was typed
//   - Columns shows the columns, cards, chips (lit or dim, evidence, write mark, scope), summary, top boxes and
//     Remote Control band that tests/oracle.js reads from data/model.json
//   - Constellation draws the same sessions, stores and links, and its list says the same words for each link
//   - the details of one session and of one chip or store, opened through the address, say who reads, who writes,
//     how each claim is backed and who shares the store
//   - every "seen" on the page rests on a record that data/observed-memory.json holds
//   - no text reads "undefined", "NaN" or "[object", and the page raises no error and asks the network for nothing
// and, along the way, that Back and Forward return to earlier states exactly, and that a fresh load of an
// address draws the same page as arriving at it by editing the address.
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const TARGET = 'file://' + path.join(ROOT, 'index.html');
const MODEL = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/model.json'), 'utf8'));
const OBSERVED = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/observed-memory.json'), 'utf8'));
const REACH = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/reach-sources.json'), 'utf8'));
const ORACLE = require('./oracle.js')(MODEL, REACH);
const RH = require('./reach_harness.js')(MODEL, REACH, ORACLE);
const {launchOptions, observedResolves, READ_PAGE, differences} = require('./harness.js')(MODEL, OBSERVED);

const ARGS = process.argv.slice(2);
const flag = name => ARGS.includes('--' + name);
function numberOpt(name, dflt){
  const i = ARGS.indexOf('--' + name);
  if (i < 0) return dflt;
  const v = Number(ARGS[i + 1]);
  if (!Number.isInteger(v) || v < 0) { console.error(`--${name} needs a whole number, got "${ARGS[i + 1]}"`); process.exit(2); }
  return v;
}
const DEEP = flag('deep'), VERBOSE = flag('verbose');
const SEED = numberOpt('seed', 20261221), N = numberOpt('n', DEEP ? 1500 : 150);
const N_SOURCE = Math.max(1, Math.round(N * 0.6));
const ONLY = ARGS.includes('--only') ? ARGS[ARGS.indexOf('--only') + 1] : null;
if (ONLY !== null && !['single', 'pair', 'random', 'source'].includes(ONLY)) { console.error('--only takes single, pair, random or source'); process.exit(2); }

// the two sizes the project designs for
const SIZES = [
  {name: 'desktop', width: 1920, height: 1080, touch: false},
  {name: 'phone', width: 393, height: 852, touch: true},
];

// ---------- a seeded random source, so a failing run can be repeated ----------
function mulberry32(a){
  return () => {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED);
const int = n => Math.floor(rng() * n);
const oneOf = xs => xs[int(xs.length)];
function shuffle(xs){
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = int(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const sample = (xs, n) => shuffle(xs).slice(0, n);

// ---------- the model's vocabulary ----------
const ALL = ORACLE.order, CLASSIC = ORACLE.classicRows, OFFERED = ALL.filter(id => !CLASSIC.includes(id));
const NEEDS = new Map(ORACLE.rows.filter(r => r.needs).map(r => [r.id, r.needs]));
const BAND_LABEL = Object.fromEntries(MODEL.columns.bands.map(b => [b.id, b.label]));
// the sentences a reader sees, written out here and not read from the page's code
const KIND_WORDS = {seen: 'Seen in a real session', doc: 'Documented, not seen yet', setup: 'Only with the example setup',
  mixed: 'Seen in some of these sessions, documented for the rest'};
const EV = {observed: 'seen', quote: 'documented', inferred: 'inferred'};
// how one link reads: a write the docs describe is told apart from one a real session made
function words(l, evidence){
  if (l.wk === 'doc' && l.ev === 'observed') return evidence ? 'reads · seen; writes · documented' : 'reads; writes (documented, not seen)';
  return (l.wk ? 'reads and writes' : 'reads') + (evidence ? ' · ' + EV[l.ev] : '');
}
const listWords = l => words(l, false) + ' · ' + BAND_LABEL[l.band].toLowerCase() + ' · ' + EV[l.ev]
  + (l.listNote ? ' · ' + l.listNote : '') + (l.kind === 'setup' ? ' · example setup' : '');
// who shares a store, as the details panel must put it
function sharedPhrase(want, store){
  const n = want.sessions.length;
  const item = [...want.summary.all, ...want.summary.some, ...want.summary.one].find(i => i.id === store);
  if (!item) return null;
  if (n === 1) return 'Used by the one kind of session you picked';
  if (item.who.length === n) return 'Shared by all ' + n + ' kinds of session you picked.';
  if (item.who.length === 1) return 'Used by one only:';
  return 'Shared by ' + item.who.length + ' of ' + n + ':';
}

// ---------- the states ----------
const isClassic = ids => ids.some(id => CLASSIC.includes(id));
function* singles(){
  for (const id of ALL) for (const setup of [false, true])
    for (const view of DEEP ? ['columns', 'constellation'] : ['columns'])
      for (const scope of DEEP ? ['both', 'across', 'within'] : ['both'])
        yield {picks: [id], classic: isClassic([id]), setup, scope, full: false, view};
}
function* pairs(){
  for (let i = 0; i < ALL.length; i++) for (let j = i + 1; j < ALL.length; j++)
    for (const setup of DEEP ? [false, true] : [false])
      yield {picks: [ALL[i], ALL[j]], classic: isClassic([ALL[i], ALL[j]]), setup, scope: 'both', full: false,
        view: (i + j) % 4 === 0 ? 'constellation' : 'columns'};
}
function randomState(){
  const classic = rng() < 0.3;
  const pool = classic ? ALL : OFFERED;
  const m = rng();
  let picks;
  if (m < 0.04) picks = [];
  else if (m < 0.34) picks = sample(pool, 1 + int(3));
  else if (m < 0.74) picks = sample(pool, 3 + int(6));
  else if (m < 0.95) picks = sample(pool, 8 + int(pool.length - 7));
  else picks = pool.slice();
  return {picks, classic, setup: rng() < 0.35, scope: oneOf(['both', 'both', 'both', 'across', 'within']),
    full: rng() < 0.25, view: rng() < 0.35 ? 'constellation' : 'columns'};
}
// The address a reader might type or paste for a state: rows in any order, a row that another brings along
// left out, a row that does not exist, a repeated row, defaults spelled out, parameters in any order.
function addressFor(st, messy){
  let rows = st.picks.slice(), classicParam = st.classic;
  const parts = [];
  if (messy) {
    rows = shuffle(rows);
    for (const [id, needs] of NEEDS) if (rows.includes(id) && rng() < 0.4) rows = rows.filter(x => !needs.includes(x));
    if (rng() < 0.15) rows.splice(int(rows.length + 1), 0, 'no_such_row');
    if (rows.length && rng() < 0.1) rows.push(rows[0]);
    if (st.classic && isClassic(st.picks) && rng() < 0.5) classicParam = false; // a classic row in a link turns the option on
  }
  if (rows.length) parts.push('use=' + rows.join('.'));
  if (st.view !== 'columns') parts.push('view=' + st.view); else if (messy && rng() < 0.1) parts.push('view=columns');
  if (st.scope !== 'both') parts.push('scope=' + st.scope); else if (messy && rng() < 0.05) parts.push('scope=everything');
  if (st.setup) parts.push('setup=1'); else if (messy && rng() < 0.1) parts.push('setup=0');
  if (st.full) parts.push('labels=full'); else if (messy && rng() < 0.05) parts.push('labels=brief');
  if (classicParam) parts.push('classic=1');
  if (messy && rng() < 0.1) parts.push('zz=1');
  return (messy ? shuffle(parts) : parts).join('&');
}

// The second way in: a selection of memory sources, with everything else a link can carry. Session picks
// travel in the address in this mode too, and play no part in what a source reaches.
const SOURCES_CLASSIC = ORACLE.reach({classic: true}).listed, SOURCES_PLAIN = ORACLE.reach({classic: false}).listed;
const CLASSIC_ONLY_SOURCES = SOURCES_CLASSIC.filter(id => !SOURCES_PLAIN.includes(id));
const MERGED_CHIPS = REACH.merged.flatMap(m => m.chips.filter(c => c !== m.id));
function randomSourceState(){
  const classic = rng() < 0.3;
  const pool = classic ? SOURCES_CLASSIC : SOURCES_PLAIN;
  const m = rng();
  let sources;
  if (m < 0.04) sources = [];
  else if (m < 0.5) sources = sample(pool, 1);
  else if (m < 0.85) sources = sample(pool, 2 + int(3));
  else if (m < 0.97) sources = sample(pool, 5 + int(8));
  else sources = pool.slice();
  const rows = classic ? ALL : OFFERED;
  return {sources, picks: rng() < 0.3 ? sample(rows, 1 + int(3)) : [], classic, setup: rng() < 0.4,
    scope: oneOf(['both', 'both', 'both', 'across', 'within']), full: rng() < 0.25, view: rng() < 0.4 ? 'constellation' : 'columns', mode: 'sources'};
}
// The address a reader might type for it: sources in any order, one that does not exist, a chip that is only
// part of a merged source (not a source by itself), a repeated one. None of those belongs in the tidied address.
function sourceAddressFor(st, messy){
  let ids = st.sources.slice();
  const parts = [];
  if (messy) {
    ids = shuffle(ids);
    if (rng() < 0.15) ids.splice(int(ids.length + 1), 0, 'no_such_source');
    if (MERGED_CHIPS.length && rng() < 0.12) ids.splice(int(ids.length + 1), 0, oneOf(MERGED_CHIPS));
    if (ids.length && rng() < 0.1) ids.push(ids[0]);
  }
  const rows = messy ? shuffle(st.picks) : st.picks.slice();
  if (rows.length) parts.push('use=' + rows.join('.'));
  if (st.view !== 'columns') parts.push('view=' + st.view); else if (messy && rng() < 0.1) parts.push('view=columns');
  if (st.scope !== 'both') parts.push('scope=' + st.scope);
  if (st.setup) parts.push('setup=1'); else if (messy && rng() < 0.1) parts.push('setup=0');
  if (st.full) parts.push('labels=full');
  // a source only classic projects have turns that option on, so its link may leave classic=1 out
  const implied = messy && ids.some(id => CLASSIC_ONLY_SOURCES.includes(id)) && rng() < 0.5;
  if (st.classic && !implied) parts.push('classic=1');
  parts.push('mode=sources');
  if (ids.length) parts.push('src=' + ids.join('.'));
  if (messy && rng() < 0.1) parts.push('zz=1');
  return (messy ? shuffle(parts) : parts).join('&');
}

// ---------- reading the page ----------
const UI_STATE = () => ({
  picks: [...document.querySelectorAll('input[data-pick]')].filter(i => i.checked).map(i => i.id),
  classic: document.getElementById('classic').checked,
  setup: document.querySelector('[data-setup="1"]').getAttribute('aria-checked') === 'true',
  scope: document.getElementById('scope').value,
  full: document.getElementById('labelmode').getAttribute('aria-pressed') === 'true',
  view: document.querySelector('#view-switch [aria-checked="true"]').dataset.view,
});
const READ_GRAPH = () => {
  MM.graph.settle();
  const ns = MM.graph.nodes();
  const kindOf = el => (el.className.match(/\bk-(\w+)/) || [])[1];
  return {
    sessions: ns.filter(n => n.kind === 'session').map(n => n.id).sort(),
    stores: ns.filter(n => n.kind === 'store').map(n => n.id).sort(),
    links: MM.graph.links().map(l => l.id + ' ' + l.kind + ' ' + l.ev).sort(),
    rows: [...document.querySelectorAll('#graph-list li[data-link]')].map(li => ({id: li.dataset.link,
      kind: kindOf(li.querySelector('button')), words: li.querySelector('.modes').textContent})),
  };
};
const READ_DETAILS = () => {
  const d = document.getElementById('dossier');
  if (d.hidden) return null;
  const dd = name => { const dt = [...d.querySelectorAll('dt')].find(x => x.textContent === name); return dt ? dt.nextElementSibling.textContent : null; };
  const kind = d.querySelector('.kind');
  return {
    title: d.querySelector('h2').textContent,
    kind: kind ? kind.textContent.replace('⚙', '').trim() : null,
    rows: [...d.querySelectorAll('.nodelinks li')].map(li => ({target: li.querySelector('button').dataset.target,
      kind: (li.querySelector('button').className.match(/\bk-(\w+)/) || [])[1], words: li.querySelector('.modes').textContent})),
    rw: dd('Read or written'), shared: dd('Shared?'),
    reached: [...d.querySelectorAll('.evcard h3 .modes')].map(x => x.textContent),
    text: d.innerText,
  };
};
const READ_TEXT = () => ['main', 'picker', 'dossier'].map(id => { const el = document.getElementById(id); return el && !el.hidden ? el.innerText : ''; }).join('\n');
const BROKEN = /undefined|NaN|\[object|\bnull\b/;

let failures = [], passes = 0, checksMade = 0;
const T0 = Date.now();

(async () => {
  const opts = launchOptions();
  console.log(`Browser: ${path.basename(opts.executablePath)}  headless=${opts.headless}`);
  console.log(`Permutations: seed ${SEED}, ${N} random states${DEEP ? ', deep run' : ''}`);
  const browser = await puppeteer.launch(opts);
  const external = [], pageErrors = [], consoleNoise = [];
  let where = 'start';

  async function open(size, hash){
    const page = await browser.newPage();
    await page.setViewport({width: size.width, height: size.height, isMobile: size.touch, hasTouch: size.touch, deviceScaleFactor: 1});
    page.on('request', r => { if (!/^(file|data|about|blob):/.test(r.url())) external.push(where + ': ' + r.url()); });
    page.on('pageerror', e => pageErrors.push(where + ': ' + String(e.message || e)));
    page.on('console', m => { if (['error', 'warning'].includes(m.type())) consoleNoise.push(where + ': ' + m.type() + ': ' + m.text()); });
    await page.goto(TARGET + (hash ? '#' + hash : ''), {waitUntil: 'load'});
    await page.waitForFunction(() => document.body.dataset.ready === '1', {timeout: 10000});
    return page;
  }
  const settle = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const hashOf = page => page.evaluate(() => location.hash.replace(/^#/, ''));
  const within = (promise, ms, what) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error(what + ' did not finish in ' + ms + ' ms')), ms))]);
  // edit the address as a reader would, and wait until the page has answered
  async function edit(page, hash){
    await within(page.evaluate(h => new Promise(res => {
      if (location.hash.replace(/^#/, '') === h) { res(); return; }
      addEventListener('hashchange', () => setTimeout(res, 0), {once: true});
      location.hash = h;
    }), hash), 5000, 'the address change');
    await settle(page);
  }
  async function step(page, dir){
    await within(page.evaluate(d => new Promise(res => {
      addEventListener('popstate', () => setTimeout(res, 0), {once: true});
      history[d]();
    }), dir), 5000, 'the ' + dir + ' step');
    await settle(page);
  }
  // everything a reader can see of a state, for comparing two arrivals at the same address
  async function snapshot(page, view){
    const got = await page.evaluate(READ_PAGE);
    const seen = view === 'columns' ? got : {hash: got.hash, boxes: got.boxes, sync: got.sync};
    return JSON.stringify({ui: await page.evaluate(UI_STATE), seen,
      graph: view === 'constellation' ? await page.evaluate(READ_GRAPH) : null,
      details: await page.evaluate(READ_DETAILS)});
  }
  const firstDifference = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return 'at ' + i + ': "' + a.slice(Math.max(0, i - 40), i + 60) + '" vs "' + b.slice(Math.max(0, i - 40), i + 60) + '"'; };

  const ctxs = [];
  for (const size of SIZES) ctxs.push({size, page: await open(size, ''), trail: [], at: ''});
  const verified = new Set(); // links whose "seen" has been held to the record
  const verifiedSource = new Set(); // links drawn in the second way in
  const stats = {states: 0, skipped: 0, details: 0, backs: 0, loads: 0, sourceLoads: 0, byFamily: {}};

  async function runState(ctx, st, family, messy){
    const want = ORACLE.read(st);
    if (want.hash === ctx.at) { stats.skipped++; return; } // already there: nothing to edit
    const page = ctx.page, problems = [];
    const addr = addressFor(st, messy);
    where = ctx.size.name + ' #' + addr;
    const say = (cond, text, detail) => { checksMade++; if (!cond) problems.push(text + (detail !== undefined ? ' ' + JSON.stringify(detail).slice(0, 400) : '')); };
    try {
      await page.bringToFront(); // a tab in the background gets no animation frames
      await edit(page, addr);
      // 1. the address and the controls
      say(await hashOf(page) === want.hash, 'the address is not in its plain form', {got: await hashOf(page), want: want.hash});
      const ui = await page.evaluate(UI_STATE);
      const wantUi = {picks: want.picks, classic: st.classic, setup: st.setup, scope: st.scope, full: st.full, view: st.view};
      say(JSON.stringify(ui) === JSON.stringify(wantUi), 'the controls differ from the link', {ui, wantUi});
      // 2. the page against the model
      const got = await page.evaluate(READ_PAGE);
      const diff = differences(got, want, {full: st.full, view: st.view});
      say(diff.length === 0, 'the page differs from the model:', diff.slice(0, 5));
      if (st.view === 'constellation') {
        const g = await page.evaluate(READ_GRAPH);
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        say(same(g.sessions, Object.keys(want.cards).filter(k => want.cards[k] === 'on').sort()), 'session nodes differ', g.sessions);
        say(same(g.stores, [...new Set(want.links.map(l => l.chip + '@' + l.home))].sort()), 'store nodes differ', g.stores);
        say(same(g.links, want.links.map(l => l.id + ' ' + l.kind + ' ' + l.ev).sort()), 'links differ');
        const key = r => r.id + ' | ' + r.kind + ' | ' + r.words;
        const gr = g.rows.map(key).sort(), wr = want.links.map(l => key({id: l.id, kind: l.kind, words: listWords(l)})).sort();
        say(same(gr, wr), 'the list rows differ', gr.filter(x => !wr.includes(x)).concat(wr.filter(x => !gr.includes(x)).map(x => 'missing: ' + x)).slice(0, 4));
      }
      // 3. every "seen" rests on a record
      for (const l of want.links) {
        if (verified.has(l.id + '/' + l.col)) continue;
        verified.add(l.id + '/' + l.col);
        if (l.ev === 'observed') say(l.observed.length > 0 && l.observed.every(observedResolves), 'a link is drawn as seen without a record', l.id);
        if (l.wk === 'seen') say(l.observed.some(k => /\.wrote$/.test(k) && observedResolves(k)), 'a write is drawn as seen without a record', l.id);
      }
      say(!BROKEN.test(await page.evaluate(READ_TEXT)), 'a broken word is on the page');
      ctx.trail.push({hash: want.hash, view: st.view, snap: await snapshot(page, st.view)});
      ctx.at = want.hash;

      // 4. details, opened through the address
      const on = Object.keys(want.cards).filter(k => want.cards[k] === 'on');
      const targets = [];
      if (on.length) targets.push({type: 'card', id: oneOf(on)});
      if (st.view === 'columns' && want.chips.length) targets.push({type: 'chip', chip: oneOf(want.chips)});
      if (st.view === 'constellation' && want.links.length) { const l = oneOf(want.links); targets.push({type: 'node', id: l.chip + '@' + l.home, chip: l.chip, home: l.home}); }
      for (const t of targets) {
        const open = t.type === 'card' ? 'card:' + t.id : t.type === 'chip' ? 'chip:' + t.chip.col + ':' + t.chip.chip : 'node:' + t.id;
        const h = (want.hash ? want.hash + '&' : '') + 'open=' + open;
        where = ctx.size.name + ' #' + h;
        await edit(page, h);
        const d = await page.evaluate(READ_DETAILS);
        stats.details++;
        say(await hashOf(page) === h, 'the address lost the open details', {got: await hashOf(page), want: h});
        if (!d) { say(false, 'the details did not open for ' + open); continue; }
        say(d.title && !BROKEN.test(d.text), 'the details of ' + open + ' hold a broken word');
        if (t.type === 'card') {
          const mine = MODEL.columns.bands.flatMap(b => want.links.filter(l => l.card === t.id && l.band === b.id));
          const wantRows = mine.map(l => 'node|' + l.chip + '@' + l.home + ' | ' + l.kind + ' | ' + words(l, true) + (l.listNote ? ' · ' + l.listNote : ''));
          const gotRows = d.rows.map(r => r.target + ' | ' + r.kind + ' | ' + r.words);
          say(JSON.stringify(gotRows) === JSON.stringify(wantRows), 'the session ' + t.id + ' lists other memory than the model gives it',
            gotRows.filter(x => !wantRows.includes(x)).concat(wantRows.filter(x => !gotRows.includes(x)).map(x => 'missing: ' + x)).slice(0, 4));
        } else {
          const chipId = t.type === 'chip' ? t.chip.chip : t.chip;
          let kind, live, store, lit;
          if (t.type === 'chip') {
            // who reads or writes it, over every column that shows this chip: the picked sessions, or all of them when none is picked
            const reach = want.chips.filter(c => c.chip === chipId).flatMap(c => c.reach);
            live = reach.some(r => r.on) ? reach.filter(r => r.on) : reach;
            kind = t.chip.kind; store = t.chip.store; lit = t.chip.lit;
          } else {
            live = want.links.filter(l => l.chip === t.chip && l.home === t.home);
            const ks = live.map(l => l.kind), seen = ks.filter(k => k === 'seen').length;
            kind = ks.every(k => k === 'setup') ? 'setup' : seen === ks.filter(k => k !== 'setup').length ? 'seen' : seen ? 'mixed' : 'doc';
            store = (want.chips.find(c => c.chip === t.chip && c.home === t.home) || {}).store; lit = true;
            const wantExtras = [...new Set(live.map(l => '· ' + BAND_LABEL[l.band].toLowerCase() + ' · ' + words(l, false)))].sort();
            say(JSON.stringify([...new Set(d.reached)].sort()) === JSON.stringify(wantExtras), 'the store ' + t.id + ' is reached in other ways than the model says', {got: d.reached, want: wantExtras});
          }
          say(d.kind === KIND_WORDS[kind], 'the evidence line of ' + open + ' is wrong', {got: d.kind, want: KIND_WORDS[kind]});
          if (t.type === 'chip') {
            const has = k => live.some(r => r.wk === k);
            const rw = d.rw || '';
            if (!has('seen') && !has('doc')) say(rw.startsWith('Read. No write was seen or documented.'), 'a chip nothing writes says otherwise', rw);
            say(rw.includes('the write was seen in a real session') === has('seen'), 'a seen write is ' + (has('seen') ? 'missing from' : 'claimed in') + ' the details of ' + open, rw);
            say(rw.includes('the write is documented, not seen yet') === has('doc'), 'a documented write is ' + (has('doc') ? 'missing from' : 'claimed in') + ' the details of ' + open, rw);
            say(rw.includes('no write seen or documented') === (has('') && (has('seen') || has('doc'))), 'the readers that do not write are told wrongly for ' + open, rw);
          }
          if (!store) say(d.shared === 'Not a shared store: each session gets its own.', 'a chip with no store claims a shared one', d.shared);
          else if (lit) {
            const phrase = sharedPhrase(want, store);
            say(phrase !== null, 'a lit store that no picked kind of session is counted as using: ' + store);
            if (phrase !== null) say((d.shared || '').includes(phrase), 'the sharing sentence of ' + open + ' is wrong', {got: d.shared, want: phrase});
          } else say(d.shared === null, 'a chip none of the picks reaches says who shares it', d.shared);
        }
        ctx.trail.push({hash: h, view: st.view, snap: await snapshot(page, st.view)});
        ctx.at = h;
      }

      // 5. Back and Forward return to earlier states exactly
      if (ctx.trail.length > 3 && rng() < 0.12) {
        const k = 1 + int(3), tip = ctx.trail.length - 1;
        stats.backs++;
        for (const [dir, seq] of [['back', Array.from({length: k}, (_, i) => tip - 1 - i)], ['forward', Array.from({length: k}, (_, i) => tip - k + 1 + i)]]) {
          for (const i of seq) {
            where = ctx.size.name + ' ' + dir + ' to #' + ctx.trail[i].hash;
            await step(page, dir);
            const e = ctx.trail[i];
            say(await hashOf(page) === e.hash, dir + ' did not land on the earlier address', {got: await hashOf(page), want: e.hash});
            const snap = await snapshot(page, e.view);
            say(snap === e.snap, dir + ' to #' + e.hash + ' shows a different page', snap === e.snap ? undefined : firstDifference(snap, e.snap));
          }
        }
      }
      // 6. a fresh load of the address draws the same page
      if (stats.states < 4 || rng() < 0.06) {
        const e = ctx.trail[ctx.trail.length - 1];
        stats.loads++;
        where = ctx.size.name + ' fresh load of #' + e.hash;
        const fresh = await open(ctx.size, e.hash);
        say(await hashOf(fresh) === e.hash, 'a fresh load changed the address', {got: await hashOf(fresh), want: e.hash});
        const snap = await snapshot(fresh, e.view);
        say(snap === e.snap, 'a fresh load of #' + e.hash + ' shows a different page', snap === e.snap ? undefined : firstDifference(snap, e.snap));
        await fresh.close();
        await page.bringToFront();
      }
    } catch (err) {
      problems.push('the check itself failed: ' + err.message);
      // start this size again from a clean page, so one failure does not spoil the states after it
      await ctx.page.close().catch(e => console.error('could not close the page: ' + e.message));
      ctx.page = await open(ctx.size, '');
      ctx.trail = []; ctx.at = '';
    }
    stats.states++;
    stats.byFamily[family] = (stats.byFamily[family] || 0) + 1;
    const name = `${family} ${ctx.size.name} #${addr}`;
    if (problems.length) { failures.push(name); console.log('  FAIL', name + '\n       ' + problems.slice(0, 6).join('\n       ')); }
    else { passes++; if (VERBOSE) console.log('  PASS', name); }
    if (stats.states % 200 === 0) console.log(`  … ${stats.states} states, ${failures.length} failed  [${Math.round((Date.now() - T0) / 1000)}s]`);
  }

  // The same walk for the second way in. tests/reach_harness.js reads the page and compares it with the
  // oracle's reach for the state: the list of sources, the summary and its numbers, the columns, cards and
  // chips, the graph and its list, the controls and the address.
  // Whether the list of sources is folded is the reader's own doing and not in the address: a link opens on
  // the result with the list folded, so that one field is left out of the comparison.
  // live is what the graph last announced to a screen reader: it follows where the keyboard has been, not the address
  const sourceSnapshot = async page => JSON.stringify({snap: Object.assign(await page.evaluate(RH.snapPage), {picker: null, live: null}),
    details: await page.evaluate(() => { const d = document.getElementById('dossier'); return d && !d.hidden ? d.innerText : null; })});
  async function runSourceState(ctx, st, messy){
    const want = RH.want(st);
    if (want.hash === ctx.at) { stats.skipped++; return; }
    const page = ctx.page, problems = [];
    const addr = sourceAddressFor(st, messy);
    where = ctx.size.name + ' #' + addr;
    const say = (cond, text, detail) => { checksMade++; if (!cond) problems.push(text + (detail !== undefined ? ' ' + JSON.stringify(detail).slice(0, 400) : '')); };
    try {
      await page.bringToFront();
      await edit(page, addr);
      say(await hashOf(page) === want.hash, 'the address is not in its plain form', {got: await hashOf(page), want: want.hash});
      const snap = await page.evaluate(RH.snapPage);
      const diff = RH.diffState(st, snap);
      say(diff.length === 0, 'the page differs from the model:', diff.slice(0, 5));
      want.links.forEach(l => verifiedSource.add(l.id));
      const text = await page.evaluate(READ_TEXT);
      say(!BROKEN.test(text), 'the page shows a value that was never filled in', (text.match(BROKEN) || [])[0]);
      // details through the address: the evidence for one picked source, or one kind of session it reaches
      const h = await hashOf(page);
      ctx.trail.push({hash: h, snap: await sourceSnapshot(page)});
      ctx.at = h;
      if (want.sources.length && rng() < 0.5) {
        const src = oneOf(want.sources);
        const target = src.reached.length && rng() < 0.5 ? 'card:' + oneOf(src.reached) : 'source:' + src.id;
        await edit(page, h + '&open=' + target);
        const d = await page.evaluate(() => { const el = document.getElementById('dossier'); return el && !el.hidden ? el.innerText : null; });
        stats.details++;
        const names = target.startsWith('source:') ? [src.label] : [RH.CARD[target.slice(5)].full, RH.CARD[target.slice(5)].label];
        say(d !== null && names.some(n => d.replace(/\s+/g, ' ').includes(RH.norm(n))), 'details for ' + target + ' did not open on it', d === null ? null : d.slice(0, 120));
        say(await hashOf(page) === h + '&open=' + target, 'the address lost the open details', {got: await hashOf(page), want: h + '&open=' + target});
        say(d === null || !BROKEN.test(d), 'the details show a value that was never filled in', d === null ? null : (d.match(BROKEN) || [])[0]);
        ctx.trail.push({hash: h + '&open=' + target, snap: await sourceSnapshot(page)});
        ctx.at = h + '&open=' + target;
      }
      if (ctx.trail.length > 3 && rng() < 0.12) {
        const n = 1 + int(3), tip = ctx.trail.length - 1;
        stats.backs++;
        for (const [dir, seq] of [['back', Array.from({length: n}, (_, i) => tip - 1 - i)], ['forward', Array.from({length: n}, (_, i) => tip - n + 1 + i)]]) {
          for (const i of seq) {
            where = ctx.size.name + ' ' + dir + ' to #' + ctx.trail[i].hash;
            await step(page, dir);
            const e = ctx.trail[i];
            say(await hashOf(page) === e.hash, dir + ' did not land on the earlier address', {got: await hashOf(page), want: e.hash});
            const again = await sourceSnapshot(page);
            say(again === e.snap, dir + ' to #' + e.hash + ' shows a different page', again === e.snap ? undefined : firstDifference(again, e.snap));
          }
        }
      }
      if (stats.sourceLoads < 3 || rng() < 0.06) {
        const e = ctx.trail[ctx.trail.length - 1];
        stats.loads++; stats.sourceLoads++;
        where = ctx.size.name + ' fresh load of #' + e.hash;
        const fresh = await open(ctx.size, e.hash);
        say(await hashOf(fresh) === e.hash, 'a fresh load changed the address', {got: await hashOf(fresh), want: e.hash});
        const again = await sourceSnapshot(fresh);
        say(again === e.snap, 'a fresh load of #' + e.hash + ' shows a different page', again === e.snap ? undefined : firstDifference(again, e.snap));
        await fresh.close();
        await page.bringToFront();
      }
    } catch (err) {
      problems.push('the check itself failed: ' + err.message);
      await ctx.page.close().catch(e => console.error('could not close the page: ' + e.message));
      ctx.page = await open(ctx.size, '');
      ctx.trail = []; ctx.at = '';
    }
    stats.states++;
    stats.byFamily.source = (stats.byFamily.source || 0) + 1;
    const name = `source ${ctx.size.name} #${addr}`;
    if (problems.length) { failures.push(name); console.log('  FAIL', name + '\n       ' + problems.slice(0, 6).join('\n       ')); }
    else { passes++; if (VERBOSE) console.log('  PASS', name); }
    if (stats.states % 200 === 0) console.log(`  … ${stats.states} states, ${failures.length} failed  [${Math.round((Date.now() - T0) / 1000)}s]`);
  }

  let k = 0;
  const runs = f => ONLY === null || ONLY === f;
  console.log('\nP1. Each way of using Claude alone');
  if (runs('single')) for (const st of singles()) await runState(ctxs[k++ % 2], st, 'single', false);
  console.log('\nP2. Every pair');
  if (runs('pair')) for (const st of pairs()) await runState(ctxs[k++ % 2], st, 'pair', k % 3 === 0);
  console.log('\nP3. Random selections, typed as a reader might');
  if (runs('random')) for (let i = 0; i < N; i++) await runState(ctxs[k++ % 2], randomState(), 'random', true);

  console.log('\nP3s. Start from a memory source, typed as a reader might');
  if (runs('source')) {
    for (const ctx of ctxs) ctx.trail = []; // Back and Forward walks below stay within this family's own steps
    // every source at once, each side of the setup switch, with and without classic projects: every link gets drawn
    for (const classic of [false, true]) for (const setup of [false, true])
      await runSourceState(ctxs[k++ % 2], {sources: classic ? SOURCES_CLASSIC : SOURCES_PLAIN, picks: [], classic, setup, scope: 'both', full: false, view: classic ? 'constellation' : 'columns', mode: 'sources'}, false);
    for (let i = 0; i < N_SOURCE; i++) await runSourceState(ctxs[k++ % 2], randomSourceState(), true);
  }

  console.log('\nP4. The whole run');
  where = 'end';
  const tally = (cond, name, detail) => { if (cond) { passes++; console.log('  PASS', name); } else { failures.push(name); console.log('  FAIL', name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); } };
  tally(pageErrors.length === 0, 'P4.1 no state raised a page error', pageErrors.slice(0, 3));
  tally(consoleNoise.length === 0, 'P4.2 no state wrote an error or a warning to the console', consoleNoise.slice(0, 3));
  tally(external.length === 0, 'P4.3 no state asked the network for anything', external.slice(0, 3));
  const drawable = new Set();
  for (const col of MODEL.columns.list) for (const b of MODEL.columns.bands) for (const p of col.chips[b.id] || []) for (const r of p.reach) drawable.add(r.card + '>' + p.chip + '@' + ORACLE.homeOf(col, p.chip) + '/' + col.id);
  const missed = [...drawable].filter(id => !verified.has(id));
  // a run of one family cannot promise the whole model
  if (ONLY === null) tally(missed.length === 0, `P4.4 every link the model can draw was drawn in some state (${drawable.size} links)`, missed.slice(0, 8));
  const reachable = new Set(ORACLE.reach({classic: true, setup: false}).all.concat(ORACLE.reach({classic: true, setup: true}).all).map(l => l.id));
  const missedSource = [...reachable].filter(id => !verifiedSource.has(id));
  if (ONLY === null || ONLY === 'source') tally(missedSource.length === 0, `P4.4s every link a source can show was shown in some state of the second way in (${reachable.size} links)`, missedSource.slice(0, 8));
  tally(stats.loads > 0 && stats.details > 0 && (stats.backs > 0 || stats.states < 40), 'P4.5 the run walked Back and Forward, loaded addresses afresh and opened details', stats);

  await browser.close();
  console.log(`\n${stats.states} states (${Object.entries(stats.byFamily).map(([f, n]) => n + ' ' + f).join(', ')}; ${stats.skipped} skipped as repeats), `
    + `${stats.details} details panels, ${stats.backs} Back and Forward walks, ${stats.loads} fresh loads, ${checksMade} comparisons, ${Math.round((Date.now() - T0) / 1000)}s`);
  console.log(`${passes} passed, ${failures.length} failed`);
  if (failures.length) { console.log('Repeat with: node tests/tests_permutations.js --seed ' + SEED + (DEEP ? ' --deep' : '') + ' --n ' + N); process.exit(1); }
})().catch(err => { console.error(err); process.exit(1); });
