// End-to-end tests for the map page (index.html): the two views, the one shared picker, the setup
// toggle, keyboard access, the constellation's DOM equivalent, chip evidence, phone layouts and the
// no-network guarantee. Same browser discovery and check() harness as the retired tests_picker.js, whose checks live on in section K.
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const os = require('os');
const TARGET = 'file://' + path.resolve(__dirname, '../index.html');
const ROOT = path.resolve(__dirname, '..');
const MODEL = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/model.json'), 'utf8'));
const OBSERVED = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/observed-memory.json'), 'utf8'));

// each section heading shows the seconds since the start, so a slow section is easy to find
const T0 = Date.now(), plainLog = console.log;
console.log = (...a) => { if (typeof a[0] === 'string' && a[0].startsWith('\n')) a[0] += '  [' + Math.round((Date.now() - T0) / 1000) + 's]'; plainLog(...a); };
let failures = [], passes = 0;
function check(cond, name, detail){
  if (cond) { passes++; console.log('  PASS', name); }
  else { failures.push(name); console.log('  FAIL', name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
}

// ---------- model-side helpers ----------
const ORACLE = require('./oracle.js')(MODEL);
const PICK_IDS = ORACLE.order;
const CLASSIC_IDS = ORACLE.classicRows;
const OFFERED_IDS = PICK_IDS.filter(id => !CLASSIC_IDS.includes(id));
const {launchOptions, observedResolves, READ_PAGE, whoText, differences} = require('./harness.js')(MODEL, OBSERVED);
const placementOf = (col, chip, band) => (MODEL.columns.list.find(x => x.id === col).chips[band] || []).find(p => p.chip === chip);

(async () => {
  const opts = launchOptions();
  console.log(`Browser: ${path.basename(opts.executablePath)}  headless=${opts.headless}`);
  const browser = await puppeteer.launch(opts);
  const external = [], pageErrors = [], consoleNoise = [];
  // section M serves the page over http from this process, to test Copy link and a page that frames the map
  let SERVER = null, SERVER2 = null;
  const ours = u => !!SERVER && (u.startsWith(SERVER) || u.startsWith(SERVER2));

  async function open({width = 1280, height = 900, query = '', hash = '', touch = false, reduce = false, url = null} = {}){
    const page = await browser.newPage();
    await page.setViewport({width, height, isMobile: touch, hasTouch: touch, deviceScaleFactor: 1});
    if (reduce) await page.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
    page.on('request', r => { if (!/^(file|data|about|blob):/.test(r.url()) && !ours(r.url())) external.push(r.url()); });
    page.on('pageerror', e => pageErrors.push(String(e.message || e)));
    page.on('console', m => { if (['error', 'warning'].includes(m.type())) consoleNoise.push(m.type() + ': ' + m.text()); });
    await page.goto(url || (TARGET + query + hash), {waitUntil: 'load'});
    if (!url) await page.waitForFunction(() => document.body.dataset.ready === '1', {timeout: 10000});
    return page;
  }
  const visible = (page, sel) => page.evaluate(s => {
    const el = document.querySelector(s);
    if (!el || el.hidden) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  }, sel);
  const setPick = (page, id, on) => page.evaluate((id, on) => {
    const el = document.getElementById(id);
    if (el.checked !== on) el.click();
  }, id, on);
  const setClassic = (page, on) => page.evaluate(on => { const el = document.getElementById('classic'); if (el.checked !== on) el.click(); }, on);
  // a real click on a picker row: open its collapsed platform group first, as a reader would
  async function clickRow(page, id){
    await page.evaluate(id => {
      if (document.getElementById('picker-body').hidden) document.getElementById('picker-toggle').click();
      const row = document.querySelector('label[data-row="' + id + '"]');
      for (let d = row.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
      row.scrollIntoView({block: 'center'});
    }, id);
    await page.click('label[data-row="' + id + '"]');
  }
  // choose exactly these rows with clicks on the checkboxes (classic first, so its rows exist), then the Show filter
  const setPicks = async (page, ids, {scope = 'both', classic = ids.some(id => CLASSIC_IDS.includes(id))} = {}) => {
    await setClassic(page, classic);
    await page.evaluate(ids => document.querySelectorAll('input[data-pick]').forEach(el => {
      if (el.checked !== ids.includes(el.id)) el.click();
    }), ids);
    await page.select('#scope', scope);
  };
  const readPage = page => page.evaluate(READ_PAGE);
  const hashOf = page => page.evaluate(() => location.hash.replace(/^#/, ''));
  const graphNodes = page => page.evaluate(() => { MM.graph.settle(); return MM.graph.nodes(); });
  const settle = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const cardOn = (page, id) => page.evaluate(id => !!document.querySelector('#view-columns .scard.on[data-card="' + id + '"]'), id);
  const chipLit = (page, col, chip) => page.evaluate((c, k) => { const el = document.querySelector('#view-columns .chip[data-col="' + c + '"][data-chip="' + k + '"]'); return !!el && el.dataset.lit === '1'; }, col, chip);
  const chipThere = (page, col, chip) => page.evaluate((c, k) => !!document.querySelector('#view-columns .chip[data-col="' + c + '"][data-chip="' + k + '"]'), col, chip);
  const dossierText = page => page.$eval('#dossier', el => (el.hidden ? '' : el.textContent));
  const legendText = page => page.evaluate(() => (document.querySelector('details.mmlegend') || {}).textContent || '');
  const legendEntry = (page, term) => page.evaluate(t => { const dt = [...document.querySelectorAll('details.mmlegend dt')].find(d => d.textContent === t);
    const dd = dt && dt.nextElementSibling; return dd ? {text: dd.textContent, shown: dd.getClientRects().length > 0 || !dd.closest('details').open, hiddenByClassic: getComputedStyle(dd).display === 'none',
      links: [...dd.querySelectorAll('a')].map(a => ({href: a.href, text: a.textContent}))} : null; }, term);
  // no sideways scroll, and every visible control at least 44px tall and wide (inline text links excepted)
  const phoneAudit = page => page.evaluate(() => {
    const vw = window.innerWidth;
    const overflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - vw;
    const small = [];
    document.querySelectorAll('button, a[href], summary, select, label.prow, canvas, [role="button"]').forEach(el => {
      if (el.closest('[hidden]') || el.closest('.sr-only')) return;
      if (el.matches('a, button.linkbtn') && el.closest('p, blockquote, li, dd')) return; // inline links in running text (WCAG 2.5.8 exception)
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
  // the page must agree with the independent reading of the model for this state
  async function agrees(page, state, name, opts = {}){
    const got = await readPage(page);
    const want = ORACLE.read(state);
    const diff = differences(got, want, Object.assign({full: !!state.full}, opts));
    check(diff.length === 0, name, diff.slice(0, 6));
    return {got, want};
  }
  // the same for the Constellation: its session nodes, store nodes, links and list rows
  async function graphAgrees(page, state, name){
    const want = ORACLE.read(state);
    const got = await page.evaluate(() => { MM.graph.settle(); const ns = MM.graph.nodes(); return {
      sessions: ns.filter(n => n.kind === 'session').map(n => n.id).sort(),
      stores: ns.filter(n => n.kind === 'store').map(n => n.id).sort(),
      links: MM.graph.links().map(l => l.id + ' ' + l.kind + ' ' + l.ev).sort(),
      rows: [...document.querySelectorAll('#graph-list li[data-link]')].map(li => li.dataset.link).sort(),
      hash: location.hash.replace(/^#/, '')}; });
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b), diff = [];
    const ws = Object.keys(want.cards).filter(k => want.cards[k] === 'on').sort();
    const wl = want.links.map(l => l.id + ' ' + l.kind + ' ' + l.ev).sort();
    const wn = [...new Set(want.links.map(l => l.chip + '@' + l.home))].sort();
    if (!same(got.sessions, ws)) diff.push('session nodes ' + got.sessions + ' vs ' + ws);
    if (!same(got.stores, wn)) diff.push('store nodes: ' + got.stores.filter(x => !wn.includes(x)).concat(wn.filter(x => !got.stores.includes(x)).map(x => '-' + x)));
    if (!same(got.links, wl)) diff.push('links: ' + got.links.filter(x => !wl.includes(x)).concat(wl.filter(x => !got.links.includes(x)).map(x => '-' + x)).slice(0, 6));
    if (!same(got.rows, want.links.map(l => l.id).sort())) diff.push('list rows differ from the links');
    if (got.hash !== want.hash) diff.push('address "' + got.hash + '" vs "' + want.hash + '"');
    check(diff.length === 0, name, diff.slice(0, 6));
    return {got, want};
  }
  // drive the controls to a state, as a reader would: the classic option, the boxes, Show, the setup switch, labels, the view
  async function setState(page, {picks = [], classic = picks.some(id => CLASSIC_IDS.includes(id)), setup = false, scope = 'both', full = false, view = 'columns'} = {}){
    await setPicks(page, picks, {scope, classic});
    await page.evaluate((setup, full, view) => {
      if ((document.body.dataset.setup === 'on') !== setup) document.querySelector('[data-setup="' + (setup ? 1 : 0) + '"]').click();
      if ((document.getElementById('labelmode').getAttribute('aria-pressed') === 'true') !== full) document.getElementById('labelmode').click();
      if (document.body.dataset.view !== view) document.querySelector('[data-view="' + view + '"]').click();
    }, setup, full, view);
  }
  // what the controls say, read from the DOM alone (not from the page's own state object)
  const uiState = page => page.evaluate(() => ({
    picks: [...document.querySelectorAll('input[data-pick]')].filter(i => i.checked).map(i => i.id),
    classic: document.getElementById('classic').checked,
    setup: document.querySelector('[data-setup="1"]').getAttribute('aria-checked') === 'true',
    scope: document.getElementById('scope').value,
    full: document.getElementById('labelmode').getAttribute('aria-pressed') === 'true',
    view: document.querySelector('#view-switch [aria-checked="true"]').dataset.view,
  }));
  // the address must say what the controls say
  const addressMatchesControls = async page => { const ui = await uiState(page), h = await hashOf(page); return {ok: ORACLE.read(ui).hash === h.replace(/&?open=[^&]*/, ''), ui, h}; };

  // ================= A. view switch =================
  console.log('\nA. View switch');
  {
    const p = await open();
    const st = await p.evaluate(() => ({
      view: document.body.dataset.view,
      cols: !document.getElementById('view-columns').hidden,
      con: !document.getElementById('view-constellation').hidden,
      aria: document.querySelector('[data-view="columns"]').getAttribute('aria-checked'),
      hash: location.hash,
    }));
    check(st.view === 'columns' && st.cols && !st.con && st.aria === 'true' && st.hash === '', 'A1 Columns is the default view, with a plain address', st);
    await p.click('[data-view="constellation"]');
    const s2 = await p.evaluate(() => ({hash: location.hash, view: document.body.dataset.view,
      con: !document.getElementById('view-constellation').hidden, cols: !document.getElementById('view-columns').hidden}));
    check(s2.hash === '#view=constellation' && s2.view === 'constellation' && s2.con && !s2.cols, 'A2 switching to Constellation shows it and writes #view=constellation', s2);
    await p.click('[data-view="columns"]');
    const s3 = await p.evaluate(() => ({hash: location.hash, view: document.body.dataset.view}));
    check(s3.view === 'columns' && s3.hash === '', 'A3 switching back to Columns clears the view from the address', s3);
    await p.close();
    const q = await open({hash: '#view=constellation', query: '?demo'});
    const s4 = await q.evaluate(() => ({view: document.body.dataset.view, nodes: MM.graph.nodes().length,
      aria: document.querySelector('[data-view="constellation"]').getAttribute('aria-checked')}));
    check(s4.view === 'constellation' && s4.aria === 'true' && s4.nodes > 0, 'A4 loading #view=constellation opens the Constellation with its nodes drawn', s4);
    await q.evaluate(() => { location.hash = 'view=columns'; });
    await q.waitForFunction(() => document.body.dataset.view === 'columns');
    check(true, 'A5 a typed address change switches the view');
    await q.close();
    const r = await open({hash: '#view=nonsense'});
    check(await r.evaluate(() => document.body.dataset.view === 'columns' && location.hash === ''), 'A6 an unknown view in the address falls back to Columns, and the address is tidied');
    await r.close();
  }

  // ================= B. one picker shared by both views =================
  console.log('\nB. One picker');
  {
    const p = await open();
    const dom = await p.evaluate(() => ({
      pickers: document.querySelectorAll('#picker').length,
      boxes: [...document.querySelectorAll('input[data-pick]')].map(i => i.id),
      others: [...document.querySelectorAll('input[type="checkbox"]:not([data-pick])')].map(i => i.id),
      heads: [...document.querySelectorAll('h1,h2,h3,h4')].filter(h => /ways do you use Claude/i.test(h.textContent)).length,
      tray: document.querySelectorAll('.tray, .chiptray, [data-tray], #tray').length,
    }));
    check(dom.pickers === 1 && dom.tray === 0 && dom.heads === 1, 'B1 exactly one picker, one heading, no chip tray', dom);
    check(JSON.stringify(dom.boxes) === JSON.stringify(OFFERED_IDS) && dom.others.join() === 'classic',
          'B2 one set of checkboxes: every row that is not about classic projects, in model order, plus the one "Include classic projects" option', {n: dom.boxes.length, want: OFFERED_IDS.length, others: dom.others});
    check(['subagents', 'win_app_rc_wsl', 'rc_phone', 'pj_thread_local'].every(id => !dom.boxes.includes(id))
          && ['duet', 'remote_control', 'pj_thread_local_wsl', 'pj_thread_local_win', 'wsl_scripted', 'routines', 'win_app_wsl'].every(id => dom.boxes.includes(id)),
          'B3 decision 10 rows: no subagents/RC-per-device/one-thread boxes; duet, remote_control, the two thread rows, scripted, routines and the desktop app in WSL present');
    // the machine is named in each computer-side row or its platform group
    const machine = {wsl: /WSL/, win: /Windows/, mac: /Mac/};
    const pairs = MODEL.columns.list.filter(c => machine[c.id]).flatMap(c => c.codePicks.map(id => [id, c.id]));
    const named = await p.evaluate(ids => ids.map(id => {
      const row = document.getElementById(id).closest('.prow');
      const plat = row.closest('details.plat');
      return row.textContent + ' ' + (plat ? plat.querySelector('summary').textContent : '');
    }), pairs.map(([id]) => id));
    const unnamed = pairs.filter(([, col], i) => !machine[col].test(named[i])).map(([id]) => id);
    check(unnamed.length === 0, 'B4 every computer-side row names its machine (In WSL / On Windows / On your Mac)', unnamed);
    const classic = await p.evaluate(() => document.getElementById('classic-row').textContent);
    check(/Include classic projects/.test(classic) && /stage/i.test(classic), 'B5 the classic projects option says what a classic project is and that projects are moving in stages', classic);

    // a pick changes both views
    await clickRow(p, 'win_cli_wsl');
    const lit = await p.evaluate(() => !!document.querySelector('#view-columns .scard.on[data-card="wsl_cli"]'));
    check(lit, 'B6 checking a box in Columns lights its session card');
    await p.click('[data-view="constellation"]');
    await settle(p);
    const inGraph = await p.evaluate(() => ({node: MM.graph.nodes().some(n => n.id === 'wsl_cli' && n.kind === 'session'),
      row: !!document.querySelector('#graph-list li[data-node="wsl_cli"]'), checked: document.getElementById('win_cli_wsl').checked}));
    check(inGraph.node && inGraph.row && inGraph.checked, 'B7 the same pick shows in Constellation: its node and its list row', inGraph);
    await clickRow(p, 'win_cli_wsl');
    const gone = await p.evaluate(() => ({node: MM.graph.nodes().some(n => n.id === 'wsl_cli'), row: !!document.querySelector('#graph-list li[data-node="wsl_cli"]')}));
    await p.click('[data-view="columns"]');
    const goneCols = await p.evaluate(() => !document.querySelector('#view-columns .scard.on[data-card="wsl_cli"]'));
    check(!gone.node && !gone.row && goneCols, 'B8 unchecking in Constellation removes it there and in Columns', {gone, goneCols});

    // decision 10 behaviors
    await setPick(p, 'duet', true);
    const duet = await p.evaluate(() => ({cards: ['proj_duet_chat', 'proj_duet_own'].map(c => !!document.querySelector('.scard.on[data-card="' + c + '"]')),
      cols: [...document.querySelectorAll('#view-columns [data-column]')].map(e => e.dataset.column),
      title: (document.querySelector('[data-column="duet"] .ct') || {}).textContent}));
    check(duet.cards.every(Boolean) && duet.cols.join() === 'duet' && duet.title === 'Claude Duet', 'B9 one Duet box lights both Duet cards, in a column of Duet’s own', duet);
    await setPick(p, 'duet', false);
    await setPick(p, 'win_cli_native', true);
    const sub = await p.evaluate(() => ({win: !!document.querySelector('.scard.on[data-card="win_subagents"]'), wsl: !!document.querySelector('[data-card="wsl_subagents"]')}));
    check(sub.win && !sub.wsl, 'B10 the subagents card shows when a Code box for that side is picked, and only there', sub);
    await setPick(p, 'win_cli_native', false);
    await setPick(p, 'remote_control', true);
    const hint1 = await p.evaluate(() => document.getElementById('hints').textContent.trim());
    const lone = await readPage(p);
    await setPick(p, 'win_cli_wsl', true);
    const hint2 = await p.evaluate(() => document.getElementById('hints').textContent.trim());
    check(hint1.length > 0 && hint2 === '' && lone.columns.length === 0 && lone.sync === null,
          'B11 Remote Control alone adds no column and no summary, and a hint says to pick a Code session on a computer; the hint goes once one is picked', {hint1, hint2});

    // the picker folds into a rail once the reader turns to the map (desktop)
    await p.evaluate(() => { if (document.getElementById('picker-body').hidden) document.getElementById('picker-toggle').click(); });
    const box = await p.evaluate(() => { const r = document.getElementById('main').getBoundingClientRect(); return [r.left + 40, r.top + 40]; });
    await p.mouse.click(box[0], box[1]);
    await p.waitForFunction(() => document.getElementById('picker-toggle').getAttribute('aria-expanded') === 'false', {timeout: 2000}).catch(() => {});
    const rail = await p.evaluate(() => { const r = document.getElementById('picker').getBoundingClientRect(); return {exp: document.getElementById('picker-toggle').getAttribute('aria-expanded'),
      hidden: document.getElementById('picker-body').hidden, h: r.height, above: r.bottom <= document.getElementById('main').getBoundingClientRect().top}; });
    check(rail.exp === 'false' && rail.hidden && rail.h < 80 && rail.above, 'B12 with picks, the picker folds to a one-line bar above the map (aria-expanded=false)', rail);
    await p.evaluate(() => { if (document.getElementById('picker-body').hidden) document.getElementById('picker-toggle').click(); });
    const litChip = await p.$('#view-columns .chip[data-lit="1"]');
    if (litChip) await litChip.click();
    const b12b = await p.evaluate(() => ({open: !!MM.state.open, folded: document.getElementById('picker-toggle').getAttribute('aria-expanded')}));
    await p.waitForFunction(() => document.getElementById('picker-toggle').getAttribute('aria-expanded') === 'false', {timeout: 2000}).catch(() => {});
    check(!!litChip && b12b.open, 'B12b the click that folds the picker still opens the chip it landed on', b12b);
    await p.keyboard.press('Escape');
    await p.click('#picker-toggle');
    check(await p.evaluate(() => document.getElementById('picker-toggle').getAttribute('aria-expanded') === 'true' && !document.getElementById('picker-body').hidden),
          'B13 the rail button opens the picker again');

    // the Show filter never disables a row: it only filters what the map shows
    await setPick(p, 'code_web', true);
    await p.select('#scope', 'across');
    const sc = await p.evaluate(() => ({disabled: [...document.querySelectorAll('input[data-pick]')].filter(i => i.disabled).map(i => i.id),
      dim: document.querySelectorAll('.prow.scopedim, .scopenote').length}));
    check(sc.disabled.length === 0 && sc.dim === 0, 'B14 the Show filter disables no picker row and adds no note to one', sc);
    await p.close();

    // presets on the empty page
    const e = await open();
    const presets = await e.evaluate(() => [...document.querySelectorAll('[data-preset]')].map(b => ({text: b.textContent, ids: b.dataset.preset.split(' ')})));
    check(presets.length === 3 && presets.every(x => x.ids.every(id => OFFERED_IDS.includes(id))), 'B15 the three starting points on the empty page name only rows that are on offer', presets);
    for (const [i, pr] of presets.entries()){
      const q = await open();
      await q.click('[data-preset="' + pr.ids.join(' ') + '"]');
      const after = await q.evaluate(() => ({folded: document.getElementById('picker-body').hidden, focus: document.activeElement.id, top: document.getElementById('main').getBoundingClientRect().top}));
      const {got} = await agrees(q, {picks: pr.ids}, `B16.${i + 1} "${pr.text}" picks exactly its rows, and the map matches the model`);
      check(after.folded && after.focus === 'main' && got.columns.length > 0, `B17.${i + 1} "${pr.text}" folds the picker and moves focus to the map`, after);
      await q.close();
    }
    await e.close();
  }

  // ================= C. setup toggle shared across views =================
  console.log('\nC. Setup toggle');
  {
    const p = await open({query: '?demo', reduce: true});
    const off = await p.evaluate(() => ({body: document.body.dataset.setup, setupChips: document.querySelectorAll('.chip.setup').length,
      row: document.getElementById('setuprow').hidden, aria: document.querySelector('[data-setup="0"]').getAttribute('aria-checked'),
      labels: [...document.querySelectorAll('#setup-toggle button')].map(b => b.textContent.replace(/\s+/g, ' ').trim())}));
    check(off.body === 'off' && off.setupChips === 0 && off.row && off.aria === 'true', 'C1 "Claude as shipped" is the default: no pink chips, no setup row', off);
    check(/With an example setup/.test(off.labels[1]) && !/my setup/i.test(off.labels.join(' ')), 'C1b the switch calls it an example setup, not "my setup"', off.labels);
    await p.click('[data-setup="1"]');
    const on = await p.evaluate(() => ({setupChips: document.querySelectorAll('.chip.setup:not(.sample)').length, row: !document.getElementById('setuprow').hidden,
      gear: [...document.querySelectorAll('.chip.setup')].every(c => c.textContent.includes('⚙')), added: document.getElementById('setup-added').textContent,
      title: document.querySelector('#setuprow h2').textContent, hash: location.hash}));
    check(on.setupChips > 0 && on.row && on.gear, 'C2 "With an example setup" adds pink ⚙ chips and the setup row in Columns', on);
    check(on.added.includes('It adds ' + on.setupChips + ' items') && /example setup/i.test(on.title) && /setup=1/.test(on.hash),
          'C2b the setup row counts the chips it added, says whose setup it is, and the address records the switch', on);
    await p.click('[data-view="constellation"]');
    const gn = (await graphNodes(p)).filter(n => n.store === 'setup');
    check(gn.length > 0 && gn.every(n => n.label.startsWith('⚙')), 'C3 the setup choice carries to Constellation: pink ⚙ nodes', gn.length);
    const lst = await p.evaluate(() => document.querySelectorAll('#graph-list .k-setup').length);
    check(lst > 0, 'C4 the setup links appear in the list equivalent too', lst);
    await p.click('[data-setup="0"]');
    const gn2 = (await graphNodes(p)).filter(n => n.store === 'setup').length;
    await p.click('[data-view="columns"]');
    const cols2 = await p.evaluate(() => document.querySelectorAll('.chip.setup').length);
    check(gn2 === 0 && cols2 === 0, 'C5 switching back to "as shipped" in Constellation removes pink from both views', {gn2, cols2});
    // a setup item's details open only while the setup is on
    await p.click('[data-setup="1"]');
    await p.click('[data-setupitem="git_hooks"]');
    const item = await p.evaluate(() => ({open: MM.state.open, text: document.getElementById('dossier').textContent}));
    check(item.open === 'setup|git_hooks' && /Part of the example setup/.test(item.text) && /In the author’s setup/.test(item.text), 'C6 a setup item opens its details, marked as part of the example setup', item.open);
    await p.click('[data-setup="0"]');
    check(await p.evaluate(() => MM.state.open === null && document.getElementById('dossier').hidden), 'C7 turning the setup off closes a setup item’s details');
    await p.close();
  }

  // ================= D. keyboard access =================
  console.log('\nD. Keyboard');
  {
    const p = await open({query: '?demo', hash: '#view=constellation', reduce: true});
    let reached = false;
    for (let i = 0; i < 80 && !reached; i++){
      await p.keyboard.press('Tab');
      reached = await p.evaluate(() => document.activeElement && document.activeElement.id === 'graph');
    }
    check(reached, 'D1 Tab reaches the constellation canvas');
    const f0 = await p.evaluate(() => ({f: MM.graph.focused(), live: document.getElementById('graph-live').textContent}));
    check(!!f0.f && /Enter/.test(f0.live), 'D2 focusing the canvas focuses a node and announces it', f0);
    const seen = new Set([f0.f]);
    for (const k of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown']){
      await p.keyboard.press(k);
      seen.add(await p.evaluate(() => MM.graph.focused()));
    }
    check(seen.size >= 3, 'D3 arrow keys move the focus between nodes', [...seen]);
    await p.keyboard.press('Enter');
    const d1 = await p.evaluate(() => ({open: !document.getElementById('dossier').hidden, target: MM.state.open,
      focusIn: document.getElementById('dossier').contains(document.activeElement)}));
    check(d1.open && /^(card|node)\|/.test(d1.target) && d1.focusIn, 'D4 Enter opens the node\'s dossier and moves focus into it', d1);
    await p.keyboard.press('Escape');
    const d2 = await p.evaluate(() => ({open: !document.getElementById('dossier').hidden, active: document.activeElement.id}));
    check(!d2.open && d2.active === 'graph', 'D5 Escape closes the dossier and returns focus to the canvas', d2);
    await pause(120);
    await p.keyboard.press(' ');
    check(await p.evaluate(() => !document.getElementById('dossier').hidden), 'D6 Space also opens the dossier');
    await p.keyboard.press('Escape');
    await pause(120);
    // reduced motion: nothing moves after a change
    const a = await p.evaluate(() => MM.graph.nodes());
    await pause(250);
    const b = await p.evaluate(() => MM.graph.nodes());
    const drift = Math.max(0, ...a.map(n => { const m = b.find(x => x.id === n.id); return m ? Math.hypot(m.x - n.x, m.y - n.y) : 0; }));
    check(drift < 0.5, 'D7 prefers-reduced-motion: the graph is laid out at once and stays still', drift);
    // the focus ring is drawn on the canvas: focused and unfocused frames differ
    const ring = await p.evaluate(() => {
      const cv = document.getElementById('graph');
      const before = cv.toDataURL();
      cv.blur();
      const after = cv.toDataURL();
      cv.focus();
      return before !== after;
    });
    check(ring, 'D8 a focus ring is drawn on the canvas while it has focus');
    await p.close();

    // Columns: chips by keyboard
    const q = await open({query: '?demo'});
    const tgt = await q.evaluate(() => { const c = document.querySelector('#view-columns .chip'); c.focus(); return c.dataset.target; });
    await q.keyboard.press('Enter');
    const c1 = await q.evaluate(t => ({open: !document.getElementById('dossier').hidden, target: MM.state.open,
      exp: document.querySelector('[data-target="' + CSS.escape(t) + '"]').getAttribute('aria-expanded')}), tgt);
    check(c1.open && c1.target === tgt && c1.exp === 'true', 'D9 Enter on a focused chip opens its dossier (aria-expanded=true)', c1);
    await q.keyboard.press('Escape');
    const c2 = await q.evaluate(() => ({open: !document.getElementById('dossier').hidden, active: document.activeElement.dataset.target}));
    check(!c2.open && c2.active === tgt, 'D10 Escape closes it and returns focus to the chip', c2);
    let chipByTab = false;
    for (let i = 0; i < 120 && !chipByTab; i++){
      await q.keyboard.press('Tab');
      chipByTab = await q.evaluate(() => !!(document.activeElement && document.activeElement.matches('#view-columns .chip')));
    }
    check(chipByTab, 'D11 chips are reachable with Tab');
    // the skip link moves focus to the map without rewriting the address
    const before = await hashOf(q);
    await q.evaluate(() => document.querySelector('a.skip').click());
    check(await q.evaluate(() => document.activeElement.id === 'main') && await hashOf(q) === before, 'D12 "Skip to the map" moves focus to the map and leaves the address alone');
    await q.close();
  }

  // ================= E. the DOM equivalent matches the canvas =================
  console.log('\nE. DOM equivalent');
  for (const setup of [false, true]){
    const p = await open({query: setup ? '?demo=setup' : '?demo', hash: '#view=constellation', reduce: true});
    const r = await p.evaluate(() => {
      MM.graph.settle();
      const nodes = MM.graph.nodes(), links = MM.graph.links();
      const sessions = nodes.filter(n => n.kind === 'session').map(n => n.id).sort();
      const stores = nodes.filter(n => n.kind === 'store').map(n => n.id).sort();
      const rows = [...document.querySelectorAll('#graph-list li[data-node]')].map(li => li.dataset.node).sort();
      const linkRows = [...document.querySelectorAll('#graph-list li[data-link]')];
      const listStores = [...new Set(linkRows.map(li => li.dataset.store))].sort();
      return {sessions, rows, stores, listStores, links: links.length, linkRows: linkRows.length,
        linkIds: links.map(l => l.id).sort().join(), listIds: linkRows.map(li => li.dataset.link).sort().join(), picks: [...MM.state.picks]};
    });
    const tag = setup ? ' (with the example setup)' : '';
    check(r.sessions.length > 0 && r.sessions.join() === r.rows.join(), 'E1 the list has one row per session node' + tag, {s: r.sessions.length, rows: r.rows.length});
    check(r.links === r.linkRows && r.linkIds === r.listIds, 'E2 the list has one row per link, the same links' + tag, {links: r.links, rows: r.linkRows});
    check(r.stores.join() === r.listStores.join(), 'E3 the list names every store node the canvas draws' + tag, {canvas: r.stores.length, list: r.listStores.length});
    const want = ORACLE.read({picks: r.picks, setup});
    check(new Set(r.linkIds.split(',')).size === r.links && r.linkIds === want.links.map(l => l.id).sort().join(),
          'E3b the graph draws exactly the links the model gives these picks, each once' + tag, {page: r.links, model: want.links.length});
    if (!setup){
      const t = await p.evaluate(() => ({sr: document.getElementById('graph-list').classList.contains('sr-only'),
        exp: document.getElementById('graph-list-toggle').getAttribute('aria-expanded')}));
      await p.click('#graph-list-toggle');
      const t2 = await p.evaluate(() => ({sr: document.getElementById('graph-list').classList.contains('sr-only'),
        exp: document.getElementById('graph-list-toggle').getAttribute('aria-expanded'),
        h: document.getElementById('graph-list').getBoundingClientRect().height}));
      check(t.sr && t.exp === 'false' && !t2.sr && t2.exp === 'true' && t2.h > 100, 'E4 "Show as a list" reveals the same element the screen reader gets', {t, t2});
      await p.click('#graph-list li[data-node] button');
      check(await p.evaluate(() => /^card\|/.test(MM.state.open || '')), 'E5 a list row opens the same dossier as its node');
    }
    await p.close();
  }

  // ================= F. chip evidence =================
  console.log('\nF. Evidence');
  {
    const p = await open({query: '?demo=setup'});
    // every column, every pick, classic projects included: the whole map
    await setPicks(p, PICK_IDS);
    await p.click('[data-setup="1"]').catch(() => {});
    const {got} = await agrees(p, {picks: PICK_IDS, classic: true, setup: true}, 'F0 with every row picked, classic projects on and the example setup, the whole map matches the model');
    const chips = got.chips;
    const reachOf = c => placementOf(c.col, c.chip, c.band).reach;
    const teal = chips.filter(c => c.kind === 'seen');
    const badTeal = teal.filter(c => !reachOf(c).every(r => (r.observed || []).length && r.observed.every(observedResolves))).map(c => c.col + '/' + c.chip);
    check(teal.length > 20 && badTeal.length === 0, 'F1 every teal chip: each session it reaches has observed keys, and each key resolves in data/observed-memory.json', {teal: teal.length, badTeal});
    const badDoc = chips.filter(c => c.kind === 'doc').filter(c => reachOf(c).some(r => r.observed) || !reachOf(c).every(r => r.quote && r.quote.length)).map(c => c.col + '/' + c.chip);
    check(chips.some(c => c.kind === 'doc') && badDoc.length === 0, 'F2 every dashed chip claims no observation and cites a quote for each session it reaches', badDoc);
    const mixed = chips.filter(c => c.kind === 'mixed');
    const badMixed = mixed.filter(c => { const rs = reachOf(c); return !(rs.some(r => r.observed) && rs.some(r => !r.observed)); }).map(c => c.col + '/' + c.chip);
    const legendMixed = await p.evaluate(() => [...document.querySelectorAll('#view-columns .legend .li')].some(li => /seen in some of these sessions, documented for the rest/.test(li.textContent)));
    check(mixed.length > 0 && badMixed.length === 0 && legendMixed, 'F2b a chip seen for some sessions and documented for others is drawn as mixed, and the legend explains it', {mixed: mixed.length, badMixed, legendMixed});
    const macTeal = chips.filter(c => c.col === 'mac' && c.kind !== 'doc').length;
    check(chips.some(c => c.col === 'mac') && macTeal === 0, 'F3 Mac chips stay dashed', macTeal);

    const first = teal[0];
    await p.click(`#view-columns .chip[data-col="${first.col}"][data-chip="${first.chip}"]`);
    const ev = await p.evaluate(() => ({cards: document.querySelectorAll('#dossier .evcard[data-evidence="observed"]').length,
      code: [...document.querySelectorAll('#dossier .evcard code')].map(c => c.textContent)}));
    check(ev.cards > 0 && ev.code.every(c => /@/.test(c)), 'F4 a teal chip\'s dossier shows the observed session group(s)', ev);
    await p.keyboard.press('Escape'); await pause(120);

    const docChip = chips.find(c => c.kind === 'doc');
    await p.click(`#view-columns .chip[data-col="${docChip.col}"][data-chip="${docChip.chip}"]`);
    const q = await p.evaluate(() => ({quotes: document.querySelectorAll('#dossier blockquote[data-quote]').length,
      links: [...document.querySelectorAll('#dossier blockquote a')].map(a => a.href)}));
    check(q.quotes > 0 && q.links.every(h => h.startsWith('https://')), 'F5 a dashed chip\'s dossier quotes the docs it rests on', q);
    await p.keyboard.press('Escape'); await pause(120);

    const inferredChip = chips.find(c => reachOf(c).some(r => r.inferred));
    await p.click(`#view-columns .chip[data-col="${inferredChip.col}"][data-chip="${inferredChip.chip}"]`);
    const inf = await p.evaluate(() => ({ev: document.querySelectorAll('#dossier .evcard[data-evidence="inferred"]').length,
      text: document.getElementById('dossier').textContent.includes('Inferred.')}));
    check(inferredChip.kind === 'setup' && inf.ev > 0 && inf.text, 'F6 an inferred link is a setup link, and says "Inferred." with its reason (' + inferredChip.col + '/' + inferredChip.chip + ')', inf);
    await p.keyboard.press('Escape'); await pause(120);

    await p.click('.scard.on[data-card="mac_cli"]');
    check(await p.evaluate(() => document.getElementById('dossier').textContent.includes('Inferred.')), 'F7 a Mac card says "Inferred." (no Mac session recorded)');
    await p.keyboard.press('Escape'); await pause(120);

    await p.click('[data-setupitem="startup_hooks"]');
    check(await p.evaluate(() => document.getElementById('dossier').textContent.includes('Inferred.')), 'F8 "Stop hook checks" under Startup hooks is marked Inferred');
    await p.keyboard.press('Escape'); await pause(120);

    const cfg = await p.evaluate(() => !!MM.data.quotes['memory-docs/config-project-instructions']);
    check(cfg, 'F9 the /config → Project instructions quote is in the page data');

    // top stores, footnote
    const tops = await p.evaluate(() => ({who: [...document.querySelectorAll('.tops .store .ss')].map(e => e.textContent),
      duet: [...document.querySelectorAll('#store-duet .sl')].map(e => e.textContent), titles: [...document.querySelectorAll('.tops .store .st')].map(e => e.textContent),
      foot: !!document.getElementById('agents-footnote')}));
    check(tops.who.length >= 3 && tops.who.every(t => /^Used by /.test(t)) && tops.duet.length === 1 && /Used by Your chat with Duet, Duet working on its own$/.test(tops.duet[0])
          && tops.titles.join('|') === 'On your account|Kept by Claude Duet|Kept with a project on claude.ai' && tops.foot,
          'F10 the boxes at the top say who uses each store, in words; Duet has its own box; the AGENTS.md footnote is there', tops);

    // every chip, card, setup item and the Remote Control band opens details that name it, with no blank or broken text
    const targets = await p.evaluate(() => [...new Set([...document.querySelectorAll('#view-columns [data-target], #setuprow [data-setupitem]')]
      .map(b => b.dataset.target || 'setup|' + b.dataset.setupitem))]);
    const broken = await p.evaluate(ts => ts.filter(t => { const h = MM.dossierHTML(t); return !h || /undefined|NaN|\[object/.test(h) || !/<h2/.test(h); }), targets);
    check(targets.length > 80 && broken.length === 0, 'F11 every chip, session card, setup item and the Remote Control band opens details with real text', {n: targets.length, broken: broken.slice(0, 5)});
    await p.close();
  }

  // ================= G. Remote Control band =================
  console.log('\nG. Remote Control band');
  {
    const p = await open();
    const spans = async picks => {
      await setPicks(p, picks);
      return p.evaluate(() => [...document.querySelectorAll('.rcwrap')].map(w => w.dataset.rcSpan));
    };
    const s1 = await spans(['win_cli_wsl', 'cw_local_noproj', 'remote_control']);
    check(s1.join('|') === 'wsl', 'G1 the band spans only the checked computer column (WSL), not the Windows column a task lit', s1);
    const s2 = await spans(['win_cli_wsl', 'win_cli_native', 'remote_control']);
    check(s2.join('|') === 'wsl win', 'G2 with WSL and Windows Code picked, the band spans both', s2);
    const s3 = await spans(['win_cli_wsl', 'mac_cli', 'cw_local_noproj', 'remote_control']);
    check(s3.join('|') === 'wsl|mac', 'G3 a band never spans a column nobody checked a Code box in', s3);
    const s4 = await spans(['win_cli_wsl']);
    check(s4.length === 0, 'G4 no Remote Control box, no band', s4);
    const s5 = await spans(['win_cli_wsl', 'remote_control']);
    await p.click('.rcband');
    const rc = await p.evaluate(() => ({open: MM.state.open, text: document.getElementById('dossier').textContent, quotes: document.querySelectorAll('#dossier blockquote[data-quote]').length,
      hash: location.hash}));
    check(s5.join() === 'wsl' && rc.open === 'rc' && /Runs on this computer/.test(rc.text) && rc.quotes > 0 && /open=rc/.test(rc.hash), 'G5 the band opens details that say where it runs, with Anthropic’s words', rc.open);
    await p.close();
  }
  // ================= H. what your picks share: the summary, the top boxes, the chips =================
  console.log('\nH. What your picks share');
  {
    const p = await open();
    // H1: the page against the independent reading of the model, for selections chosen to cover every column,
    // every kind of session, the classic option, the setup switch, the Show filter and full labels
    const CASES = [
      ['chat alone', {picks: ['ch_standalone']}],
      ['chat and a task in the cloud', {picks: ['ch_standalone', 'cw_remote_noproj']}],
      ['chat and a task on this computer', {picks: ['ch_standalone', 'cw_local_noproj']}],
      ['two Claude Code sessions in WSL', {picks: ['win_cli_wsl', 'win_vscode_wsl']}],
      ['WSL and native Windows', {picks: ['win_cli_wsl', 'win_vscode_wsl', 'win_cli_native']}],
      ['chat and Claude Code in WSL', {picks: ['ch_standalone', 'win_cli_wsl']}],
      ['a project', {picks: ['pj_coord']}],
      ['a project with a thread on this computer', {picks: ['pj_coord', 'pj_thread_local_wsl']}],
      ['a project with threads on both sides of Windows', {picks: ['pj_coord', 'pj_thread_local_wsl', 'pj_thread_local_win']}],
      ['Duet and chat', {picks: ['duet', 'ch_standalone']}],
      ['Duet and a project', {picks: ['duet', 'pj_coord']}],
      ['classic project chat and chat', {picks: ['ch_standalone', 'ch_project'], classic: true}],
      ['classic project chat and a task in that project', {picks: ['ch_project', 'cw_remote_project'], classic: true}],
      ['tasks on this computer, in and outside a classic project', {picks: ['cw_local_noproj', 'cw_local_project', 'win_cli_native'], classic: true}],
      ['a cloud session', {picks: ['code_web']}],
      ['a cloud session, example setup', {picks: ['code_web'], setup: true}],
      ['cloud session and a cloud scheduled task', {picks: ['routines', 'code_web']}],
      ['the desktop app’s cloud sessions from Mac and Windows', {picks: ['mac_app_web', 'win_app_web']}],
      ['a Mac', {picks: ['mac_cli', 'mac_vscode', 'mac_app_local']}],
      ['the desktop app in WSL and the CLI in WSL', {picks: ['win_app_wsl', 'win_cli_wsl']}],
      ['scripted CLI and the CLI in WSL', {picks: ['wsl_scripted', 'win_cli_wsl']}],
      ['Remote Control with WSL and Windows', {picks: ['remote_control', 'win_cli_wsl', 'win_app_local']}],
      ['the demo picks', {picks: MODEL.picker.demo}],
      ['the demo picks, example setup', {picks: MODEL.picker.demo, setup: true}],
      ['the demo picks, across only', {picks: MODEL.picker.demo, scope: 'across'}],
      ['the demo picks, within only, example setup', {picks: MODEL.picker.demo, scope: 'within', setup: true}],
      ['the demo picks, full labels', {picks: MODEL.picker.demo, full: true}],
      ['every row on offer', {picks: OFFERED_IDS}],
      ['every row on offer, example setup, across only', {picks: OFFERED_IDS, setup: true, scope: 'across'}],
      ['every row, classic projects on, within only', {picks: PICK_IDS, classic: true, scope: 'within'}],
      ['nothing picked', {picks: []}],
    ];
    for (const [i, [name, st]] of CASES.entries()){
      await setState(p, st);
      await agrees(p, st, `H1.${i + 1} ${name}: chips, cards, summary, top boxes, Remote Control band and address match the model`);
      await p.click('[data-view="constellation"]');
      await graphAgrees(p, Object.assign({view: 'constellation'}, st), `H1.${i + 1}g ${name}: the Constellation draws the same sessions, stores and links`);
      await p.click('[data-view="columns"]');
    }

    // H2..: the claims a reader takes away, written out by hand (not read back from the model)
    const sum = async st => { await setState(p, st); return (await readPage(p)).sync; };
    const ids = list => list.map(o => o.who.join('+') + ':' + o.stores.join(',')).join(' | ');
    let s = await sum({picks: ['ch_standalone', 'cw_remote_noproj']});
    check(s.all.join() === 'chatmem,chatsearch,prefs' && s.heads.includes('Shared by all 2'),
          'H2 chat and a task in the cloud share Your memory, the search of past chats and Instructions for Claude', s.all);
    s = await sum({picks: ['win_cli_wsl', 'win_vscode_wsl']});
    check(s.all.join() === 'repo,wslumd,wsllocal,wslauto' && /WSL: user CLAUDE\.md/.test(s.text) && /WSL: auto memory/.test(s.text) && s.some.length === 0 && s.one.length === 0,
          'H3 the CLI and VS Code in WSL share everything: the repo file, the WSL user CLAUDE.md, CLAUDE.local.md and auto memory', s.all);
    s = await sum({picks: ['win_cli_wsl', 'win_vscode_wsl', 'win_cli_native']});
    check(s.all.join() === 'repo' && ids(s.some) === 'win_cli_wsl+win_vscode_wsl:wslumd,wsllocal,wslauto' && ids(s.one) === 'win_cli_native:winumd,winlocal,winauto',
          'H4 add native Windows: only the repo file is shared by all three; each side of the computer keeps its own user CLAUDE.md, CLAUDE.local.md and auto memory', {all: s.all, some: ids(s.some), one: ids(s.one)});
    check(/when they open the same repo/.test(s.text), 'H4b the repo file is shared only "when they open the same repo", and the summary says so');
    s = await sum({picks: ['ch_standalone', 'win_cli_wsl']});
    check(s.all.length === 0 && /No store reaches all 2 kinds of session you picked\./.test(s.text) && s.some.length === 0,
          'H5 chat and Claude Code share no store, and the summary says so in words', s.text.slice(0, 160));
    s = await sum({picks: ['pj_coord', 'pj_thread_local_wsl']});
    const pjmemWho = (s.some.find(o => o.stores.includes('pjmem')) || {who: []}).who.join('+');
    check(s.all.join() === 'pjins,pjfiles' && pjmemWho === 'pj_coord+pj_thread_cloud' && s.notes.some(n => n.includes('Anthropic says it starts without the project’s memory files')),
          'H6 a project with a thread in WSL: instructions and files reach all three; project memory stays with the cloud sessions, since no WSL session was seen with it; a note gives Anthropic’s account, which says the same', {all: s.all, pjmemWho});
    s = await sum({picks: ['pj_coord', 'pj_thread_local_win']});
    const pjmemWin = (s.some.find(o => o.stores.includes('pjmem')) || {who: []}).who.join('+');
    check(s.all.join() === 'pjins,pjfiles' && pjmemWin === 'pj_coord+pj_thread_cloud',
          'H6w a project with a thread on Windows: instructions and files reach all three; project memory stays with the cloud sessions, since no Windows session was seen with it', {all: s.all, pjmemWin});
    s = await sum({picks: ['duet', 'ch_standalone']});
    check(s.all.join() === 'chatmem,chatsearch,prefs' && ids(s.some) === 'duet_chat+duet_own:duetrules,duetnotes,duetfiles,repo' && s.notes.some(n => n.includes('uses and adds to your memory') && n.includes('opens one only with a tool')),
          'H7 Duet and chat share Your memory, the search of past chats and Instructions for Claude; Duet’s rules, working notes and files stay with Duet, and it opens a repo’s instruction files only with a tool', {all: s.all, some: ids(s.some)});
    s = await sum({picks: ['ch_standalone', 'cw_local_noproj']});
    check(s.all.join() === 'chatmem,prefs' && ids(s.one) === 'ch_standalone:chatsearch | cw_local_noproj:cwmem,cwfi'
          && s.notes.some(n => n.includes('don\'t use memory') && n.includes('a tool read it') && n.includes('no task there was seen writing it')),
          'H8 a task on this computer was seen with Your memory and Instructions for Claude, keeps its own memory besides, does not search your past chats, and the note gives Anthropic’s sentence beside what was seen', {all: s.all, one: ids(s.one)});
    s = await sum({picks: ['ch_standalone']});
    const cnt = await p.$eval('#sync-count', e => e.textContent);
    check(cnt === 'You picked 1 kind of session · it uses 3 stores' && s.heads.join() === 'Used by Chats' && /Pick a second way you use Claude/.test(s.text),
          'H9 one pick: the summary says what that one kind of session uses and invites a second pick', {cnt, heads: s.heads});
    s = await sum({picks: ['code_web']});
    check(s.one.length === 1 && s.one[0].stores.join() === 'prefs,repo' && !/when they open the same repo/.test(s.text),
          'H10 a cloud session alone reaches two stores, Instructions for Claude and the repo file, with no "shared when" condition since nothing shares them yet', s.text.slice(0, 200));

    // who-lists: three names in full, four shortened
    const short = await p.evaluate(() => [MM.whoText(['A', 'B', 'C']), MM.whoText(['A', 'B', 'C', 'D'])]);
    check(short[0] === 'A, B, C' && short[1] === 'A, B and 2 more', 'H11 three names are listed in full; four read "A, B and 2 more"', short);
    const four = {picks: ['win_cli_wsl', 'win_vscode_wsl', 'win_app_wsl', 'wsl_scripted', 'ch_standalone']};
    await setState(p, four);
    const want4 = ORACLE.read(four);
    const item = want4.summary.some.find(i => i.who.length >= 4);
    const names4 = item ? item.who.map(id => want4.sessions.find(x => x.id === id).name) : [];
    const whoShown = item ? await p.evaluate(w => { const li = document.querySelector('#sync .sg.some li[data-who="' + w + '"] .who'); return li ? li.textContent : null; }, item.who.join(' ')) : null;
    check(!!item && whoShown === names4[0] + ', ' + names4[1] + ' and ' + (names4.length - 2) + ' more', 'H12 a store shared by four of five sessions names two and counts the rest', {whoShown, names4});

    // the top boxes never credit a session with a store it does not use
    await setState(p, {picks: ['ch_standalone', 'cw_local_noproj']});
    const top1 = (await readPage(p)).top;
    const line = (box, id) => ((box || []).find(l => l.stores.includes(id)) || {}).who;
    check(line(top1.account, 'chatmem') === 'Used by Chats, Tasks on this computer' && line(top1.account, 'chatsearch') === 'Used by Chats',
          'H13 the account box gives the search of past chats to chats alone, not to a task on this computer', top1.account);
    await setState(p, {picks: ['pj_coord', 'pj_thread_local_wsl']});
    const top2 = (await readPage(p)).top;
    const all3 = side => 'Used by Project conversation (coordinator), Project threads (cloud), Project thread on this computer (' + side + ')';
    check(line(top2.project, 'pjins') === all3('WSL') && line(top2.project, 'pjfiles') === all3('WSL')
          && line(top2.project, 'pjmem') === 'Used by Project conversation (coordinator), Project threads (cloud)',
          'H14 the project box gives a thread in WSL the instructions and the files; project memory stays with the cloud sessions', top2.project);
    await setState(p, {picks: ['pj_coord', 'pj_thread_local_win']});
    const top3 = (await readPage(p)).top;
    check(line(top3.project, 'pjins') === all3('Windows') && line(top3.project, 'pjfiles') === all3('Windows')
          && line(top3.project, 'pjmem') === 'Used by Project conversation (coordinator), Project threads (cloud)',
          'H14w the project box gives a thread on Windows the instructions and the files; project memory stays with the cloud sessions', top3.project);

    // dashed means documented only, and the summary explains the dash whenever it shows one
    await setState(p, {picks: ['mac_cli', 'mac_vscode']});
    const mac = (await readPage(p)).sync;
    check(mac.dashed.length === 4 && /Dashed: documented by Anthropic, not yet seen in a real session\./.test(mac.text), 'H15 every Mac store is dashed in the summary, and the summary says what dashed means', mac.dashed);
    await setState(p, {picks: ['code_web', 'routines']});
    const cloud = (await readPage(p)).sync;
    check(cloud.dashed.length === 0 && !/Dashed:/.test(cloud.text), 'H16 with nothing dashed the note about dashes is left out', cloud.dashed);

    const above = await p.evaluate(() => {
      const el = document.getElementById('sync'), c = document.getElementById('view-columns');
      return !el.hidden && (el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) > 0
        && (el.compareDocumentPosition(document.getElementById('view-constellation')) & Node.DOCUMENT_POSITION_FOLLOWING) > 0;
    });
    check(above, 'H17 the summary sits above both views');
    const syncNow = () => p.evaluate(() => ({exp: document.getElementById('sync-toggle').getAttribute('aria-expanded'), h: document.getElementById('sync-body').getBoundingClientRect().height}));
    const fresh = await open({width: 1920, height: 1080, hash: '#use=code_web.routines'});
    const first = await fresh.evaluate(() => ({exp: document.getElementById('sync-toggle').getAttribute('aria-expanded'), h: document.getElementById('sync-body').getBoundingClientRect().height,
      count: document.getElementById('sync-count').textContent, mapTop: Math.round(document.getElementById('view-columns').getBoundingClientRect().top), vh: innerHeight}));
    await fresh.close();
    check(first.exp === 'false' && first.h === 0 && /kinds of session/.test(first.count) && first.mapTop < first.vh * 0.6,
          'H18a a page that has just loaded shows the summary as its one line of counts, so the map starts on the first screen', first);
    if ((await syncNow()).exp === 'true') await p.click('#sync-toggle');
    await p.click('#sync-toggle');
    const opened = await syncNow();
    await setState(p, {picks: ['code_web', 'routines', 'ch_standalone']});
    const kept = await syncNow();
    await p.click('#sync-toggle');
    const folded = await syncNow();
    check(opened.exp === 'true' && opened.h > 0 && kept.exp === 'true' && folded.exp === 'false' && folded.h === 0,
          'H18 the summary opens from its one-line count, stays open while the picks change, and folds again', {opened, kept, folded});

    // no state leaves a blank or broken word on the page
    let broken = [];
    for (const st of [{picks: PICK_IDS, classic: true, setup: true, full: true}, {picks: OFFERED_IDS, full: true}, {picks: MODEL.picker.demo, setup: true}]){
      await setState(p, st);
      const text = await p.evaluate(() => document.getElementById('main').innerText + ' ' + document.getElementById('picker').innerText);
      const bad = text.match(/undefined|NaN|\[object|null\b/g);
      if (bad) broken = broken.concat(bad);
      await p.click('[data-view="constellation"]');
      const t2 = await p.evaluate(() => document.getElementById('graph-list').innerText);
      if (/undefined|NaN|\[object/.test(t2)) broken.push('list');
      await p.click('[data-view="columns"]');
    }
    check(broken.length === 0, 'H19 no "undefined", "NaN" or "[object" anywhere on the page, in the fullest states', broken.slice(0, 5));
    await p.close();
  }

  // ================= I. phones =================
  console.log('\nI. Phones');
  const PHONE = {width: 393, height: 852}; // iPhone 15/16/17: the one phone size the project designs for
  for (const view of ['columns', 'constellation']){
    for (const setup of [false, true]){
      const p = await open({...PHONE, touch: true, reduce: true, query: setup ? '?demo=setup' : '?demo',
        hash: view === 'constellation' ? '#view=constellation' : ''});
      const a = await phoneAudit(p);
      const tag = `${view}, ${setup ? 'with the example setup' : 'as shipped'}`;
      check(a.overflow <= 0, `I1 393x852 ${tag}: no sideways scroll`, a);
      check(a.small.length === 0, `I2 393x852 ${tag}: every tap target is at least 44px`, a.small);
      if (view === 'columns'){
        const st = await p.evaluate(() => ({layout: document.getElementById('view-columns').dataset.layout,
          secs: [...document.querySelectorAll('section.ssec')].map(sec => sec.querySelectorAll('h4.sband').length),
          font: Math.min(...[...document.querySelectorAll('#view-columns .chip:not(.sample)')].map(c => parseFloat(getComputedStyle(c).fontSize)))}));
        check(st.layout === 'stack' && st.secs.length > 0 && st.secs.every(n => n > 0), `I3 ${tag}: each column stacks with its own band labels`, st);
        check(st.font >= 14, `I4 ${tag}: chip text is at least 14px`, st.font);
        await agrees(p, {picks: MODEL.picker.demo, setup}, `I4b ${tag}: the stacked phone layout shows the same map as the model`, {hash: false});
      } else {
        const g = await p.evaluate(() => { const r = document.getElementById('graph').getBoundingClientRect(); return {w: r.width, vw: innerWidth, k: MM.graph.view().k}; });
        check(g.w <= g.vw && g.w > g.vw - 40, `I3 ${tag}: the graph fits the viewport width`, g);
      }
      await p.close();
    }
  }
  for (const [w, h] of [[390, 844], [360, 740], [430, 932]]){
    for (const view of ['columns', 'constellation']){
      const p = await open({width: w, height: h, touch: true, query: '?demo=setup', hash: view === 'constellation' ? '#view=constellation' : ''});
      const a = await phoneAudit(p);
      check(a.overflow <= 0, `I5 ${w}x${h} ${view}: no sideways scroll`, a);
      check(a.small.length === 0, `I6 ${w}x${h} ${view}: tap targets at least 44px`, a.small);
      await p.close();
    }
  }
  {
    // the phone flows: picker sheet, pick, chip -> sheet -> close, node -> sheet -> close
    const p = await open({...PHONE, touch: true, reduce: true});
    const tapEl = async sel => {
      await p.evaluate(sl => document.querySelector(sl).scrollIntoView({block: 'center'}), sel);
      const r = await p.evaluate(sl => { const b = document.querySelector(sl).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }, sel);
      await p.touchscreen.tap(r[0], r[1]);
      await settle(p);
    };
    check(await visible(p, '#picker-body'), 'I7 phone: with nothing picked the picker is open');
    const pa = await phoneAudit(p);
    check(pa.overflow <= 0 && pa.small.length === 0, 'I8 phone: the open picker has no sideways scroll and 44px rows', pa);
    // the Windows platform group starts folded: tap it open, as a reader would
    if (!(await p.evaluate(() => document.querySelector('label[data-row="win_cli_wsl"]').closest('details.plat').open)))
      await tapEl('details.plat[data-plat="On your Windows computer"] > summary');
    await tapEl('label[data-row="win_cli_wsl"]');
    await tapEl('label[data-row="ch_standalone"]');
    check(await p.evaluate(() => document.getElementById('win_cli_wsl').checked && document.getElementById('ch_standalone').checked), 'I9 phone: tapping a row picks it');
    await tapEl('#classic-row');
    check(await p.evaluate(() => document.getElementById('classic').checked && !!document.getElementById('ch_project')), 'I9b phone: tapping "Include classic projects" adds the classic rows');
    await tapEl('#classic-row');
    await tapEl('#picker-done');
    const closed = await p.evaluate(() => ({exp: document.getElementById('picker-toggle').getAttribute('aria-expanded'), hidden: document.getElementById('picker-body').hidden}));
    check(closed.exp === 'false' && closed.hidden, 'I10 phone: "Show the map" closes the picker sheet', closed);
    await tapEl('#picker-toggle');
    check(await visible(p, '#picker-body'), 'I11 phone: the picker toggle opens the sheet again');
    await tapEl('#picker-toggle');
    check(!(await visible(p, '#picker-body')), 'I12 phone: and closes it');
    const syncPos = await p.evaluate(() => getComputedStyle(document.getElementById('sync')).position);
    check(syncPos === 'sticky', 'I13 phone: the summary is sticky', syncPos);

    await tapEl('#view-columns .chip');
    const sheet = await p.evaluate(() => { const d = document.getElementById('dossier'), r = d.getBoundingClientRect(), c = d.querySelector('.closebtn').getBoundingClientRect();
      return {open: !d.hidden, w: r.width, vw: innerWidth, scrim: !document.getElementById('scrim').hidden, close: [c.width, c.height], hash: location.hash}; });
    check(sheet.open && Math.abs(sheet.w - sheet.vw) <= 1 && sheet.scrim && sheet.close[0] >= 44 && sheet.close[1] >= 44 && /open=chip:/.test(sheet.hash),
          'I14 phone: tapping a chip opens a full-width sheet with a 44px Close button, and the address records it', sheet);
    await tapEl('#dossier .closebtn');
    await p.waitForFunction(() => !/open=/.test(location.hash), {timeout: 2000}).catch(() => {});
    check(await p.evaluate(() => document.getElementById('dossier').hidden && !/open=/.test(location.hash)), 'I15 phone: Close shuts the sheet and clears it from the address');
    // the phone's own Back gesture closes an open sheet instead of leaving the page
    await tapEl('#view-columns .chip');
    await p.evaluate(() => history.back());
    await p.waitForFunction(() => document.getElementById('dossier').hidden, {timeout: 2000}).catch(() => {});
    check(await p.evaluate(() => document.getElementById('dossier').hidden && /use=/.test(location.hash)), 'I15b phone: Back closes an open sheet and keeps the picks');

    await tapEl('[data-view="constellation"]');
    const lt = await p.evaluate(() => { const r = document.getElementById('graph-list-toggle').getBoundingClientRect(); return [r.width, r.height, r.top >= 0]; });
    check(lt[0] >= 44 && lt[1] >= 44, 'I16 phone: the list toggle is a 44px target', lt);
    const nodes = await graphNodes(p);
    const n = nodes.find(x => x.kind === 'session') || nodes[0];
    await p.evaluate(() => document.getElementById('graph').scrollIntoView({block: 'center'}));
    const cr = await p.evaluate(() => { const r = document.getElementById('graph').getBoundingClientRect(); return [r.left, r.top]; });
    await p.touchscreen.tap(cr[0] + n.x, cr[1] + n.y);
    await settle(p);
    const nd = await p.evaluate(() => ({open: !document.getElementById('dossier').hidden, target: MM.state.open, w: document.getElementById('dossier').getBoundingClientRect().width}));
    check(nd.open && nd.target === 'card|' + n.id && Math.abs(nd.w - PHONE.width) <= 1, 'I17 phone: tapping a node opens its dossier sheet', {nd, n: n.id});
    await tapEl('#dossier .closebtn');
    check(await p.evaluate(() => document.getElementById('dossier').hidden), 'I18 phone: and Close shuts it');
    const na = await phoneAudit(p);
    check(na.overflow <= 0, 'I19 phone: Constellation after picks has no sideways scroll', na);
    await p.close();
  }

  // ================= J. self-contained page, look =================
  console.log('\nJ. Self-contained');
  {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    check(!/cdnjs|fonts\.googleapis|<script[^>]+src=|<link[^>]+stylesheet/i.test(html), 'J1 index.html loads no external script, stylesheet or font');
    const p = await open({query: '?demo=setup'});
    await p.click('[data-view="constellation"]');
    await p.click('[data-view="columns"]');
    const fam = await p.evaluate(() => [...document.querySelectorAll('body, h1, .chip, code, button, select, input')].map(e => getComputedStyle(e).fontFamily).join(' | '));
    check(!/\b(Inter|Roboto|Arial|Helvetica|system-ui|-apple-system|BlinkMacSystemFont|Segoe UI)\b/.test(fam), 'J2 no Inter/Roboto/Arial/Helvetica/system font stacks', fam.slice(0, 200));
    const fonts = await p.evaluate(async () => { await document.fonts.ready; return ['MM Serif', 'MM Sans', 'MM Mono', 'MM Glyphs'].map(f => document.fonts.check('16px "' + f + '"')); });
    check(fonts.every(Boolean), 'J3 the self-hosted fonts load from the page itself', fonts);
    // WCAG AA text contrast on the map's text against its painted background
    const contrast = () => {
      const parse = c => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return {r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1}; };
      const lum = c => { const f = x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
      const blend = (top, under) => ({r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1});
      const bgOf = el => { const stack = []; for (let e = el; e; e = e.parentElement){ const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0){ stack.push(c); if (c.a >= 1) break; } }
        let acc = {r: 255, g: 255, b: 255, a: 1}; for (let i = stack.length - 1; i >= 0; i--) acc = blend(stack[i], acc); return acc; };
      const out = [];
      document.querySelectorAll('#view-columns .chip, #view-columns .scard, #view-columns .bandlabel, #view-columns .cs, #view-columns .ss, #view-columns .legend .li, #view-columns .nochips, #sync li, #sync .who, #sync .sv, #sync .if, #sync .sgnote, #sync h3, #sync-count, .lensnote, .hint, .prow .rl, .rn, .psub, .eyebrow, .count, #setuprow .ss, .setupitem span, #notes .fine, #notes dd, #empty p, .startbtn, .smallbtn, .seg button, #dossier dd, #dossier .modes, #dossier .caveat, #dossier blockquote').forEach(el => {
        if (el.closest('[hidden]')) return;
        const st = getComputedStyle(el);
        if (st.display === 'none' || !el.getClientRects().length) return;
        const fg = parse(st.color); if (!fg) return;
        const bg = bgOf(el), f = blend(fg, bg);
        const L1 = lum(f), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        const size = parseFloat(st.fontSize), bold = Number(st.fontWeight) >= 700;
        const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
        if (ratio < need) out.push((el.id ? '#' + el.id : el.className || el.tagName) + ' ' + ratio.toFixed(2));
      });
      return [...new Set(out)].slice(0, 10);
    };
    const low = await p.evaluate(contrast);
    check(low.length === 0, 'J4 map text meets WCAG AA contrast (example setup, all chip kinds)', low);
    await p.click('#view-columns .chip.doc, #view-columns .chip.seen');
    const low2 = await p.evaluate(contrast);
    check(low2.length === 0, 'J4b the open details panel meets WCAG AA contrast', low2);
    await p.keyboard.press('Escape');
    await p.select('#scope', 'across');
    const low3 = await p.evaluate(contrast);
    check(low3.length === 0, 'J4c the Show-filter note meets WCAG AA contrast', low3);
    await p.close();
    const e = await open();
    const low4 = await e.evaluate(contrast);
    check(low4.length === 0, 'J4d the empty page and the picker meet WCAG AA contrast', low4);
    await e.close();
  }
  // ================= K. what the page says: picker, wording, legend, docs =================
  // Checks carried over from the old picker suite keep their old id after "P:" so each can be traced.
  console.log('\nK. Wording and content');
  const readDoc = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
  const readme = readDoc('README.md'), spec = readDoc('prototypes/SPEC.md'), portable = readDoc('docs/portable-memory.md');
  const notesText = page => page.$eval('#notes', el => el.textContent);
  {
    const p = await open();
    check(await p.$('#go') === null && (await p.$$eval('button', bs => bs.every(b => !/show my map/i.test(b.textContent)))), 'P:D1 no Show-my-map button: rendering is live');
    check(await visible(p, '#picker-body') && await visible(p, '#empty'), 'P:D2 the picker and the map area are both visible at load');
    check(/check|pick/i.test(await p.$eval('#empty', e => e.textContent)), 'P:D2b the empty state invites action');
    check((await p.title()).startsWith('Claude Memory Map'), 'P:Z1 the page title names the tool');
    const trm = await p.evaluate(() => ({h1: document.querySelector('h1').textContent, opts: [...document.querySelectorAll('#scope option')].map(o => o.textContent),
      scope: document.getElementById('scope').value, inHeader: !!document.getElementById('scope').closest('header')}));
    check(trm.h1.includes('What Claude remembers'), 'P:T1 the heading uses the umbrella phrase, not generic memory', trm.h1);
    check(trm.inHeader && trm.scope === 'both' && trm.opts.join('|') === 'everything|only what carries across projects|only what stays in one project or repo',
          'K1 the Show filter sits in the header, starts on "everything", and names its two narrower choices in plain words', trm);
    await clickRow(p, 'ch_standalone');
    check(await cardOn(p, 'chat_standalone') && /^✓?\s*Chats/.test(await p.$eval('.scard.on[data-card="chat_standalone"]', e => e.textContent)), 'P:D3 a card appears after checking a box, with no button press');
    await clickRow(p, 'cw_remote_noproj');
    check(await cardOn(p, 'chat_tasks') && /Tasks in the cloud/.test(await p.$eval('.scard.on[data-card="chat_tasks"]', e => e.textContent)), 'P:D4 the map updates when another box is checked');
    const cnt = await p.evaluate(() => [document.getElementById('selcount').textContent, document.getElementById('picker-summary').textContent, document.getElementById('picker-done').textContent]);
    check(cnt.join('|') === '2 picked|2 ways picked|Show the map (2 picked)', 'P:D8 the picker counts 2 picked in all three places', cnt);
    await clickRow(p, 'ch_standalone');
    check(!(await cardOn(p, 'chat_standalone')) && await cardOn(p, 'chat_tasks'), 'P:D5 the map updates on uncheck: the chat card leaves, the cloud task stays');
    check(await visible(p, '#clearall'), 'P:D7a Clear all shows once something is picked');
    await p.click('#clearall');
    check(await p.evaluate(() => ![...document.querySelectorAll('input[data-pick]')].some(c => c.checked) && location.hash === ''), 'P:D7b Clear all unchecks everything and empties the address');
    check(await visible(p, '#empty') && await visible(p, '#picker-body'), 'P:D7c the empty state and the open picker return after clearing');
    await p.close();
  }
  {
    // collapsible groups with counts
    const p = await open();
    const c1 = await p.evaluate(() => ({mac: document.querySelector('details.plat[data-plat="On your Mac"]').open, win: document.querySelector('details.plat[data-plat="On your Windows computer"]').open,
      chat: document.getElementById('ch_standalone').checkVisibility(), macRow: !document.getElementById('mac_cli').checkVisibility()}));
    check(!c1.mac && !c1.win && c1.chat && c1.macRow, 'P:C1 the Mac and Windows groups start folded; the chat rows are visible', c1);
    check((await p.$$eval('[data-count-plat]', els => els.map(e => e.textContent))).every(t => t === ''), 'P:C2 folded groups show no count while nothing is picked');
    await p.click('details.plat[data-plat="On your Windows computer"] > summary');
    await clickRow(p, 'win_cli_wsl'); await clickRow(p, 'win_cli_native');
    await p.click('details.plat[data-plat="On your Windows computer"] > summary');
    const after = await p.evaluate(() => ({badge: document.querySelector('[data-count-plat="On your Windows computer"]').textContent,
      hidden: !document.getElementById('win_cli_wsl').checkVisibility(), code: document.querySelector('[data-count-group="code"]').textContent}));
    check(/2/.test(after.badge) && after.hidden, 'P:C3 a re-folded group still reports its 2 picks', after);
    check(/2/.test(after.code), 'P:C4 the Claude Code group rolls up 2 picked', after.code);
    check(await p.$$eval('details.pgroup', ds => ds.map(d => d.dataset.group).join(',')) === 'chat,proj,cw,code', 'P:O1 group order is chat, projects, tasks, Claude Code');
    await p.click('#clearall');
    check(await p.evaluate(() => [...document.querySelectorAll('[data-count-plat],[data-count-group]')].every(e => e.textContent === '')), 'P:C5 Clear all resets the counts');

    // projects: one row for the conversation and its cloud threads; a thread on this computer belongs to a project
    await setPicks(p, ['pj_coord']);
    check(await p.evaluate(() => document.querySelector('[data-count-group="proj"]').textContent.trim() === '1 picked' && document.getElementById('selcount').textContent === '1 picked'),
          'P:PJ4 the Projects group counts one row picked, though that row turns on two sessions');
    check(await cardOn(p, 'proj_conv') && await cardOn(p, 'cloud_threads') && await p.evaluate(() => MM.contexts().map(c => c.id).sort().join() === 'pj_coord,pj_thread_cloud'),
          'P:PJ4d the one row lights the Project conversation card and the Project threads (cloud) card, and both are in the summary');
    const rowsOn = list => p.evaluate(l => l.map(id => document.getElementById(id).checked), list);
    await setPicks(p, []);
    await setPick(p, 'pj_thread_local_wsl', true);
    check((await rowsOn(['pj_coord', 'pj_thread_local_wsl'])).every(Boolean) && await cardOn(p, 'cloud_threads') && await hashOf(p) === 'use=pj_coord.pj_thread_local_wsl',
          'P:PJ9a checking "In WSL" (a thread on this computer) checks the project row too, and the address names both');
    await setPick(p, 'pj_thread_local_win', true);
    await setPick(p, 'pj_coord', false);
    check((await rowsOn(['pj_coord', 'pj_thread_local_wsl', 'pj_thread_local_win'])).every(on => !on) && await hashOf(p) === '',
          'P:PJ9c unchecking the project row unchecks both thread rows, and nothing is left picked');
    const aria = await p.evaluate(() => ['pj_thread_local_wsl', 'pj_thread_local_win'].map(id => {
      const d = document.getElementById(document.getElementById(id).getAttribute('aria-describedby')); return d ? d.textContent : ''; }));
    check(aria.every(t => /Remote Control/.test(t) && /its conversation or one of its threads/.test(t)), 'P:PJ12b each machine row points at the heading that says how threads reach it (aria-describedby)', aria);

    // a thread on this computer
    await setPicks(p, ['pj_coord', 'pj_thread_local_wsl']);
    check(await cardOn(p, 'wsl_thread') && !(await cardOn(p, 'win_thread')) && await chipLit(p, 'wsl', 'project_instructions') && !(await chipThere(p, 'wsl', 'project_memory'))
          && await chipLit(p, 'wsl', 'repo_instructions_opened') && !(await chipThere(p, 'wsl', 'team_memory')) && !(await chipLit(p, 'wsl', 'agents_md_imported')),
          'P:PJ5 a thread on this computer is a Claude Code session on that side: its card is in the WSL column only; it starts with the project’s instructions and without the project’s memory (no project memory chip), opens a repo’s instruction files with a tool, and has no project memory folder');
    await p.click('#view-columns .chip[data-col="wsl"][data-chip="project_instructions"]');
    const piText = await dossierText(p);
    await p.keyboard.press('Escape'); await pause(150);
    check(/but not with its memory files loaded/.test(piText) && /project-session-on-device@wsl/.test(piText),
          'P:PJ5b the project instructions chip in WSL shows the session group it was seen in and quotes Anthropic’s page, which says a thread there starts without the project’s memory files', piText.slice(0, 200));
    await setPicks(p, ['pj_coord', 'pj_thread_local_win']);
    check(await cardOn(p, 'win_thread') && !(await chipThere(p, 'win', 'project_memory')) && await chipLit(p, 'win', 'project_files'),
          'P:PJ5w a thread on Windows was not seen with the project memory index either, so neither computer column has a project memory chip; project files are read there');
    await setPicks(p, ['pj_coord', 'pj_thread_local_wsl']);
    await p.click('#view-columns .scard.on[data-card="wsl_thread"]');
    const hc = await p.evaluate(() => ({text: document.getElementById('dossier').textContent, code: [...document.querySelectorAll('#dossier code')].map(c => c.textContent),
      caveat: document.querySelectorAll('#dossier .caveat').length}));
    check(hc.code.includes('project-session-on-device@wsl') && hc.caveat > 0 && /started from your project through Remote Control/.test(hc.text) && /record doesn.t say whether/.test(hc.text),
          'P:PJ10b the thread card’s details show its observed group, say it was started from the project through Remote Control, and that the record does not say what started it', hc.code);
    await p.keyboard.press('Escape'); await pause(150);
    const rcb = await p.evaluate(() => ({spans: [...document.querySelectorAll('.rcwrap')].map(w => w.dataset.rcSpan), text: (document.querySelector('.rcband') || {}).textContent || ''}));
    check(rcb.spans.join() === 'wsl' && rcb.text.includes('Work locally'), 'P:PJ10c the Remote Control band spans the thread’s computer column and names the Work locally start', rcb);

    // Duet
    await setPicks(p, ['duet']);
    const du = await p.evaluate(() => {
      const at = band => [...document.querySelectorAll('#view-columns [data-band="' + band + '"][data-in="duet"] .chip')].map(c => c.textContent);
      const repo = document.querySelector('#view-columns .chip[data-col="duet"][data-chip="repo_instructions_opened"]');
      return {start: at('start'), band: repo && repo.closest('[data-band]').dataset.band, lit: !!repo && repo.dataset.lit === '1',
        old: !!document.querySelector('#view-columns .chip[data-col="duet"][data-chip="repo_claude_md"]')};
    });
    await p.click('#view-columns .chip[data-col="duet"][data-chip="repo_instructions_opened"]');
    const duText = await dossierText(p);
    await p.keyboard.press('Escape'); await pause(150);
    check(du.start.length > 0 && !du.start.some(t => /CLAUDE\.md|AGENTS\.md/.test(t)) && du.band === 'during' && du.lit && !du.old && /Not loaded at start/.test(duText) && /duet@cloud-ccs/.test(duText),
          'P:DU3 Duet loads no CLAUDE.md at start: no such chip at start; a repo’s CLAUDE.md or AGENTS.md is opened with a tool during the session, with "Not loaded at start" and its observed evidence', du);

    // Instructions for Claude
    await setPicks(p, ['ch_standalone']);
    const cols = await p.$eval('#view-columns', e => e.textContent);
    check(await chipLit(p, 'chat', 'instructions_for_claude') && cols.includes('Instructions for Claude') && !cols.includes('call you'), 'P:E2 a chat shows the Instructions for Claude chip, lit, under its shipping name only');
    await p.click('#labelmode');
    const fullSync = (await readPage(p)).sync.text;
    await p.click('#labelmode');
    check(fullSync.includes('Instructions for Claude (Settings → Your Claude): preferences that apply to every conversation'), 'P:E3 full labels say where Instructions for Claude is set and what it covers', fullSync.slice(0, 300));
    check(fullSync.includes('Not seen in cloud scheduled tasks or in Claude Code on a computer'), 'P:E3b the full label also says where real sessions did not carry them');
    const body = await p.evaluate(() => document.body.textContent);
    check(!body.includes('Capabilities') && !/Cowork global instructions/.test(body) && !/Chat memory|memory summary|memory edits|Memory from chat history/.test(body),
          'P:SETX no retired name is on the page: no Capabilities page, no separate Cowork global instructions, no legacy memory labels');
    check(!/isn.t documented yet|not yet documented/.test(body), 'P:CW3c the page does not call Cowork project memory undocumented');

    // sides and cloud rows
    const sides = await p.evaluate(() => MM.data.columns.sides.map(sd => sd.title + ' | ' + sd.sub));
    check(/Anthropic’s cloud/.test(sides[0]) && /claude\.ai/.test(sides[0]) && /mobile/.test(sides[0]) && /on this computer/.test(sides[1]), 'P:WM1 the two sides are named: Anthropic’s cloud (reached from claude.ai, the apps or the CLI) and your computer', sides);
    await p.evaluate(() => document.querySelectorAll('#picker details').forEach(d => { d.open = true; }));
    const rows = await p.evaluate(() => ['code_web', 'mac_app_web', 'win_app_web'].map(id => document.getElementById(id).closest('label').textContent));
    check(rows.every(t => /cloud session/i.test(t)) && rows[0].includes('Claude Code on the web'), 'P:V49a every cloud row says it is a cloud session; the web row keeps its familiar name', rows);
    const grp = await p.evaluate(() => [...document.querySelectorAll('details[data-group="cw"] input[data-pick]')].map(i => i.id));
    check(grp.join() === 'cw_remote_noproj,cw_local_noproj', 'K2 with classic projects off the Tasks group has two rows: in the cloud and on this computer', grp);
    await p.close();
  }
  {
    // legend and notes
    const p = await open();
    const lg = await legendText(p);
    check(lg.includes('auto memory') && lg.includes('~/.claude'), 'P:L2b the legend defines the jargon (auto memory, ~/.claude)');
    const ins = await legendEntry(p, 'Instructions for Claude');
    check(ins && ins.text.includes('keep these in mind') && !lg.includes('call you'), 'P:E1 the legend quotes the official description of Instructions for Claude');
    const one = await legendEntry(p, 'One memory across chat, Duet and tasks in the cloud');
    check(one && one.text.includes('Memory is shared between Chat and Claude Cowork when Cowork runs in the cloud') && !one.text.includes('chat-only'), 'P:CW5 the legend explains the one shared memory in Anthropic’s words');
    const tl = await legendEntry(p, 'Memory kept with tasks on this computer');
    check(tl && /not shared with chat/.test(tl.text), 'P:CW6a the legend says the memory of tasks on this computer is not shared with chat');
    const files = await legendEntry(p, 'Tasks & delivered files');
    check(files && /files Claude delivers/.test(files.text) && /not memory Claude recalls/.test(files.text), 'P:CW2a the legend says delivered files are saved to your account, and are not memory');
    const repoLegend = await legendEntry(p, 'CLAUDE.md (repo; AGENTS.md fallback)');
    const rb = repoLegend ? repoLegend.text : '';
    check(repoLegend && rb.includes('v2.1.277+') && rb.includes('no project CLAUDE.md or CLAUDE.local.md') && rb.includes('working directory or above'), 'P:V47a the repo legend identifies the precise default fallback');
    check(rb.includes('CLAUDE.md takes precedence') && rb.includes('not combined automatically') && rb.includes('Project instructions in /config can change this choice')
          && repoLegend.links.some(l => l.href === 'https://code.claude.com/docs/en/memory#agents-md'), 'P:V47b the repo legend states precedence and the configurable choice');
    check(['Amazon Bedrock', 'Google Vertex AI', 'Microsoft Foundry', 'LLM gateways', 'sessions with telemetry disabled'].every(t => rb.includes(t)) && rb.includes('v2.1.281+')
          && repoLegend.links.some(l => l.text === 'Claude Code changelog' && l.href === 'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21281'), 'P:V47c the repo legend covers the provider expansion');
    const auto = await legendEntry(p, 'Auto memory (Mac / Windows / WSL)');
    check(auto && ['permissions.blockReadsOutsideWorkingDirectories', 'even inside the repo', '200 lines or 25KB', 'topic files load on demand'].every(t => auto.text.includes(t))
          && auto.links.some(a => a.href.endsWith('/docs/portable-memory.md')), 'P:V48e the auto-memory legend surfaces the permission and index caveats with the detailed guide');
    check(auto && /used only on a computer: no cloud session loaded, read or wrote it/.test(auto.text), 'K3 the auto-memory legend says it is used only on a computer: no cloud session loaded, read or wrote it');
    const everyStore = Object.keys(MODEL.stores).filter(id => !MODEL.legend.some(e => (e.stores || []).includes(id)));
    check(everyStore.length === 0, 'K4 every store the summary can name has a legend entry', everyStore);

    const cloudNote = await p.evaluate(() => { const el = document.getElementById('cloud-memory-note'); return {text: el ? el.textContent : '', hook: el && el.querySelector('a[href*="fleet-memory"]') ? el.querySelector('a[href*="fleet-memory"]').href : ''}; });
    check(['does not inherit', 'before memory assembly', 'same session', 'only in the sandbox', 'not synced'].every(t => cloudNote.text.includes(t))
          && cloudNote.hook === 'https://github.com/Adam-S-Daniel/_agent-guidance/blob/main/.claude/hooks/fleet-memory.sh',
          'P:V30a the cloud note separates your laptop’s memory from what a setup can write into that one session', cloudNote);
    const notes = await notesText(p);
    check(notes.includes('call you') && notes.includes('describes your work'), 'P:E1b the lightweight Profile fields live in the notes');
    check(notes.includes('laptop closed') && notes.includes('no device online'), 'P:WM2 notes: work continues with the laptop closed; scheduled tasks need no device online');
    check(notes.includes('Generate memory from chats') && notes.includes('Search and reference chats'), 'K5 the notes name the two memory settings as the app does');
    const noteHeads = await p.$$eval('#notes h3', hs => hs.map(h => h.textContent));
    const longest = await p.$$eval('#notes p', ps => Math.max(...ps.map(x => x.textContent.length)));
    check(noteHeads.length >= 5 && longest <= 900, 'K6 the notes are split under headings, with no wall of text', {heads: noteHeads.length, longest});
    const badLinks = await p.$$eval('#notes a[href], details.mmlegend a[href]', as => as.map(a => a.getAttribute('href')).filter(h => !/^https:\/\//.test(h)));
    check(badLinks.length === 0, 'K7 every link in the notes and the legend is an https link', badLinks);
    await p.close();
  }
  {
    // the docs that ship beside the page
    check([readme, spec].every(doc => doc.includes('before memory assembly') && doc.includes('same session') && doc.includes('not synced') && doc.includes('fleet-memory.sh')) && !spec.includes('reads **only the repo'),
          'P:V30b README and SPEC qualify the cloud defaults with the configured hook exception');
    const readmeRepo = (readme.split('The repo store shows')[1] || '').split('## Repository layout')[0];
    const specRepo = (spec.split('The repo node shows')[1] || '').split('### Sync semantics')[0];
    check(readmeRepo.includes('CLAUDE.md (repo; AGENTS.md fallback)') && spec.includes('Project notes file — CLAUDE.md (or AGENTS.md when no CLAUDE.md, Claude Code v2.1.277+)')
          && [readmeRepo, specRepo].every(doc => doc.includes('CLAUDE.local.md') && doc.includes('working directory or above') && doc.includes('/config')
            && doc.replace(/\s+/g, ' ').includes('CLAUDE.md` takes precedence') && doc.includes('https://code.claude.com/docs/en/memory#agents-md')
            && doc.includes('https://code.claude.com/docs/en/memory#when-agents-md-support-is-unavailable')), 'P:V47f README and SPEC describe the fallback, precedence and the choice');
    check((readme.match(/https:\/\/github.com\/anthropics\/claude-code\/releases\/tag\/v2\.1\.277/g) || []).length === 1
          && (readme.match(/https:\/\/github.com\/anthropics\/claude-code\/blob\/main\/CHANGELOG\.md#21281/g) || []).length === 1
          && !readme.includes('releases/tag/v2.1.281') && !spec.includes('github.com/anthropics/claude-code/releases/tag/')
          && [readmeRepo, specRepo].every(doc => doc.includes('v2.1.281') && ['Amazon Bedrock', 'Google Vertex AI', 'Microsoft Foundry', 'LLM gateways', 'sessions with telemetry disabled'].every(t => doc.includes(t))
            && doc.includes('https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21281')) && !spec.includes('owner naming'),
          'P:V47g the v2.1.277 release link and the v2.1.281 changelog attribution are correct');
    check(['typical short-path example', 'not a guaranteed encoding algorithm', 'session directories for paths over 200 characters', 'does not establish a new auto-memory hash algorithm',
           'CLAUDE_CODE_PROJECT_DIR_NAME', 'CLAUDE_CONFIG_DIR', 'v2.1.234', 'same config directory and project key', 'Run `/memory` to find the active memory location'].every(t => portable.includes(t)),
          'P:V48a the portable guide qualifies path examples and documents config and project-key boundaries');
    check(['permissions.blockReadsOutsideWorkingDirectories', 'project or local settings', 'not loaded into the prompt, recalled, indexed', 'memory extraction, or written to',
           'even when the chosen directory is inside the repo', 'workspace trust does not override'].every(t => portable.includes(t)), 'P:V48b repository-chosen auto memory is blocked for reads and writes even inside trusted repos');
    check(['commit the memory files and `.claude/settings.json`', 'setting alone does not track or commit them', 'can read committed memory when the active settings and permissions allow it'].every(t => portable.includes(t)),
          'P:V48c portable memory requires committed files and permission-aware hosted loading');
    check(['200 lines or 25KB', 'whichever comes first', 'excludes frontmatter and HTML comments', 'write succeeds in saving the file but returns an explicit error', 'not loaded at the next startup',
           'topic files', 'reads on demand', 'where the cut starts'].every(t => portable.includes(t)), 'P:V48d the guide documents startup limits, saved over-limit writes and on-demand topic files');
    check([readme, spec].every(doc => doc.includes('Claude Code on the web (cloud sessions)')), 'P:V49d README and SPEC keep the recognizable web name alongside cloud sessions');
    check(/classic=1/.test(readme) && /use=/.test(readme) && /Include classic projects/.test(readme), 'K8 the README documents the link format and the classic projects option');
  }

  // ================= L. classic projects: an option, off by default =================
  console.log('\nL. Classic projects option');
  {
    const p = await open();
    const off = await p.evaluate(ids => ({checked: document.getElementById('classic').checked, body: document.body.dataset.classic,
      rows: ids.filter(id => document.getElementById(id) || document.querySelector('[data-row="' + id + '"]')),
      heads: [...document.querySelectorAll('.psub')].map(h => h.textContent),
      legendShown: [...document.querySelectorAll('details.mmlegend [data-classic]')].filter(e => getComputedStyle(e).display !== 'none').length,
      legendAll: document.querySelectorAll('details.mmlegend dt[data-classic]').length}), CLASSIC_IDS);
    check(!off.checked && off.body === 'off' && off.rows.length === 0 && !off.heads.some(h => /^Tasks (in the cloud|on this computer):/.test(h)),
          'L1 classic projects are off by default: no classic row and no classic sub-heading is on the page', off);
    check(off.legendAll === 2 && off.legendShown === 0, 'L2 with the option off the legend hides its two classic-project entries', off);
    const solo = await p.evaluate(() => ['cw_remote_noproj', 'cw_local_noproj'].map(id => document.querySelector('[data-row="' + id + '"] .rl').textContent));
    check(/^Tasks in the cloud/.test(solo[0]) && /^Tasks on this computer/.test(solo[1]) && !solo.some(t => /Outside a project/.test(t)),
          'L3 with the option off the two task rows read "Tasks in the cloud" and "Tasks on this computer", not "Outside a project"', solo);
    await setState(p, {picks: OFFERED_IDS});
    const {got: g0} = await agrees(p, {picks: OFFERED_IDS}, 'L4 with every row picked and the option off, the map matches the model with classic projects left out');
    const classicChips = g0.chips.filter(c => MODEL.chips[c.chip].classic).map(c => c.col + '/' + c.chip);
    const classicWords = await p.evaluate(() => ['sync', 'hints', 'setuprow', 'view-columns'].reduce((n, id) => n + (document.getElementById(id).innerText.match(/classic/gi) || []).length, 0));
    check(classicChips.length === 0 && !('chat_classic' in g0.cards) && classicWords === 0, 'L5 with the option off nothing in the map area mentions a classic project: no chip, no card, no store', {classicChips, classicWords});

    await setPicks(p, []);
    await p.evaluate(() => document.getElementById('classic-row').scrollIntoView({block: 'center'}));
    await p.click('#classic-row');
    const on = await p.evaluate(ids => ({checked: document.getElementById('classic').checked, body: document.body.dataset.classic, hash: location.hash,
      rows: ids.filter(id => !!document.getElementById(id)), heads: [...document.querySelectorAll('details[data-group="cw"] .psub')].map(h => h.textContent),
      legendShown: [...document.querySelectorAll('details.mmlegend dt[data-classic]')].filter(e => getComputedStyle(e).display !== 'none').length,
      labels: ['cw_remote_noproj', 'cw_local_noproj'].map(id => document.querySelector('[data-row="' + id + '"] .rl').textContent)}), CLASSIC_IDS);
    check(on.checked && on.body === 'on' && on.hash === '#classic=1' && on.rows.length === CLASSIC_IDS.length, 'L6 turning the option on adds the three classic rows and writes classic=1 to the address', on);
    check(on.heads.some(h => h.includes('Tasks in the cloud')) && on.heads.some(h => h.includes('Tasks on this computer')) && on.labels.every(t => /^Outside a project/.test(t)) && on.legendShown === 2,
          'L7 with the option on the Tasks group splits into "Outside a project" and "Inside a classic project", and the legend shows its classic entries', on);
    await setPicks(p, ['ch_project', 'cw_remote_project', 'cw_remote_noproj'], {classic: true});
    const {got: g1} = await agrees(p, {picks: ['ch_project', 'cw_remote_project', 'cw_remote_noproj'], classic: true}, 'L8 classic picks: the map matches the model');
    const pm = g1.sync.some.find(o => o.stores.includes('projmem'));
    check(g1.cards.chat_classic === 'on' && pm && pm.who.join('+') === 'ch_project+cw_remote_project' && g1.sync.notes.some(n => n.includes('Use account memory')) && /in the same classic project/.test(g1.sync.text),
          'L9 a classic project chat and a task in that project share the classic project’s memory "in the same classic project", with the note about "Use account memory"', {some: g1.sync.some.map(o => o.who.join('+') + ':' + o.stores)});
    const names = await p.evaluate(() => MM.contexts().map(c => c.name));
    check(names.includes('Tasks in the cloud, outside a project') && names.includes('Tasks in the cloud, in a classic project'), 'L10 with the option on the summary tells the two kinds of cloud task apart by name', names);
    await p.click('#view-columns .scard.on[data-card="chat_classic"]');
    const cav = await dossierText(p);
    await p.keyboard.press('Escape'); await pause(150);
    check(/cannot tell a classic project chat from any other chat/.test(cav), 'L11 the classic project chat card says the real data cannot tell it from any other chat');

    // turning the option off drops the classic picks and nothing else
    await setClassic(p, false);
    const dropped = await uiState(p);
    check(dropped.picks.join() === 'cw_remote_noproj' && !dropped.classic && await hashOf(p) === 'use=cw_remote_noproj', 'L12 turning the option off drops the classic picks and keeps the rest', dropped);
    await agrees(p, {picks: ['cw_remote_noproj']}, 'L13 and the map matches the model again');
    await p.close();

    // a link that names a classic row turns the option on
    const q = await open({hash: '#use=ch_project.ch_standalone'});
    const st = await uiState(q);
    check(st.classic && st.picks.join() === 'ch_standalone,ch_project' && await hashOf(q) === 'use=ch_standalone.ch_project&classic=1', 'L14 a link that names a classic row turns the option on and is written back in full', st);
    await q.close();
    const r = await open({hash: '#classic=1&view=constellation'});
    const st2 = await uiState(r);
    check(st2.classic && st2.view === 'constellation' && st2.picks.length === 0 && await visible(r, '#empty'), 'L15 a link can carry the option alone, with nothing picked', st2);
    await r.close();
  }

  // ================= M. the address, Back and Forward, Copy link =================
  console.log('\nM. Address, history and Copy link');
  {
    // a link restores the whole view
    const LINKS = [
      {picks: ['ch_standalone', 'win_cli_wsl'], scope: 'across', setup: true, full: true},
      {picks: ['pj_coord', 'pj_thread_local_wsl', 'remote_control'], view: 'constellation'},
      {picks: ['ch_project', 'cw_remote_project'], classic: true, scope: 'within'},
      {picks: OFFERED_IDS, setup: true},
      {picks: ['duet', 'code_web'], view: 'constellation', setup: true, scope: 'across', full: true},
    ];
    for (const [i, st] of LINKS.entries()){
      const want = ORACLE.read(st);
      const p = await open({hash: '#' + want.hash});
      const ui = await uiState(p);
      const full = Object.assign({classic: false, setup: false, scope: 'both', full: false, view: 'columns'}, st, {picks: want.picks});
      check(JSON.stringify(ui) === JSON.stringify({picks: full.picks, classic: full.classic, setup: full.setup, scope: full.scope, full: full.full, view: full.view}) && await hashOf(p) === want.hash,
            `M1.${i + 1} opening #${want.hash.slice(0, 60)}${want.hash.length > 60 ? '…' : ''} sets every control, and the address stays as it was`, ui);
      if (full.view === 'columns') await agrees(p, st, `M2.${i + 1} and the map it draws matches the model`);
      else await graphAgrees(p, st, `M2.${i + 1} and the graph it draws matches the model`);
      const folded = await p.evaluate(() => document.getElementById('picker-body').hidden);
      check(folded, `M2.${i + 1}b a link with picks opens on the map, with the picker folded`);
      await p.close();
    }
    // hand-typed and old links are read leniently and written back in the one plain form
    const TIDY = [
      ['#use=win_cli_wsl.ch_standalone.nonsense&scope=bogus&view=columns', 'use=ch_standalone.win_cli_wsl'],
      ['#use=pj_thread_local_wsl', 'use=pj_coord.pj_thread_local_wsl'],
      ['#setup=0&labels=brief&use=code_web', 'use=code_web'],
      ['#use=', ''],
      ['#labels=full&setup=1', 'setup=1&labels=full'],
      ['#use=ch_standalone&open=chip:wsl:user_claude_md', 'use=ch_standalone'],
      ['#use=ch_standalone&open=nonsense', 'use=ch_standalone'],
    ];
    for (const [i, [from, to]] of TIDY.entries()){
      const p = await open({hash: from});
      const h = await hashOf(p);
      const m = await addressMatchesControls(p);
      check(h === to && m.ok && await p.evaluate(() => document.getElementById('dossier').hidden), `M3.${i + 1} ${from} is tidied to "${to}", and the controls agree with it`, {h, ui: m.ui});
      await p.close();
    }

    // the same when the address is edited in a page that is already open: tidied in place, as the one step the edit made
    {
      const e = await open({hash: '#use=ch_standalone'});
      const len0 = await e.evaluate(() => history.length);
      await e.evaluate(() => { location.hash = 'zz=1&use=win_cli_wsl.ch_standalone.nonsense&view=columns'; });
      await e.waitForFunction(() => location.hash === '#use=ch_standalone.win_cli_wsl', {timeout: 3000}).catch(() => {});
      const m = await addressMatchesControls(e), len1 = await e.evaluate(() => history.length);
      check(m.h === 'use=ch_standalone.win_cli_wsl' && m.ok && len1 === len0 + 1, 'M3b an address edited in the open page is read the same way and tidied in place, as one step', {h: m.h, len0, len1});
      await e.evaluate(() => history.back());
      await e.waitForFunction(() => location.hash === '#use=ch_standalone', {timeout: 3000}).catch(() => {});
      const b = await addressMatchesControls(e);
      check(b.h === 'use=ch_standalone' && b.ok, 'M3c and Back from it returns to the address before the edit', b.h);
      await e.close();
    }

    // every change is one step back
    const p = await open();
    const steps = [await hashOf(p)];
    const act = async fn => { await fn(); await settle(p); steps.push(await hashOf(p)); };
    await act(() => clickRow(p, 'ch_standalone'));
    await act(() => clickRow(p, 'win_cli_wsl'));
    await act(() => p.click('[data-setup="1"]'));
    await act(() => p.select('#scope', 'across'));
    await act(() => p.click('#labelmode'));
    await act(() => p.click('[data-view="constellation"]'));
    await act(() => setClassic(p, true));
    await act(() => p.click('[data-view="columns"]'));
    check(new Set(steps).size === steps.length && steps[steps.length - 1] === 'use=ch_standalone.win_cli_wsl&scope=across&setup=1&labels=full&classic=1',
          'M4 each change the reader makes writes a new address: picks, the setup switch, Show, labels, the view, the classic option', steps);
    const go = async dir => { const before = await hashOf(p); await p.evaluate(d => history[d](), dir);
      await p.waitForFunction(b => location.hash.replace(/^#/, '') !== b, {timeout: 3000}, before).catch(() => {}); await settle(p); };
    const walk = [];
    for (let i = steps.length - 2; i >= 0; i--){
      await go('back');
      const m = await addressMatchesControls(p);
      walk.push((m.h === steps[i] && m.ok) ? 'ok' : `back to step ${i}: "${m.h}" vs "${steps[i]}" controls ${JSON.stringify(m.ui)}`);
    }
    check(walk.every(w => w === 'ok'), 'M5 Back walks through every change in turn, and after each step the controls and the address agree', walk.filter(w => w !== 'ok').slice(0, 3));
    check(await visible(p, '#empty') && await p.evaluate(() => !document.getElementById('picker-body').hidden), 'M5b Back to the start shows the empty page with the picker open');
    const fwd = [];
    for (let i = 1; i < steps.length; i++){
      await go('forward');
      const m = await addressMatchesControls(p);
      fwd.push((m.h === steps[i] && m.ok) ? 'ok' : `forward to step ${i}: "${m.h}" vs "${steps[i]}"`);
    }
    check(fwd.every(w => w === 'ok'), 'M6 Forward walks back up through the same steps', fwd.filter(w => w !== 'ok').slice(0, 3));
    await agrees(p, {picks: ['ch_standalone', 'win_cli_wsl'], scope: 'across', setup: true, full: true, classic: true}, 'M6b and the map at the end of the walk matches the model');
    // a new change after going Back starts a new branch, as in any browser
    await go('back'); await go('back');
    await clickRow(p, 'code_web'); await settle(p);
    const m7 = await addressMatchesControls(p);
    check(m7.ok && /code_web/.test(m7.h), 'M7 a change made after going Back is kept, and the address follows it', m7.h);
    await p.close();

    // details are a step of their own: Back closes them, and closing them leaves no extra step behind
    const d = await open({hash: '#use=ch_standalone.win_cli_wsl'});
    await clickRow(d, 'code_web'); await settle(d);
    await d.evaluate(() => document.getElementById('main').click()); await pause(60);
    const base = await hashOf(d), len0 = await d.evaluate(() => history.length);
    await d.click('#view-columns .chip[data-col="wsl"][data-lit="1"]');
    const o1 = await d.evaluate(() => ({hash: location.hash.replace(/^#/, ''), open: MM.state.open, len: history.length}));
    check(o1.hash === base + '&open=' + o1.open.replace(/\|/g, ':') && o1.len === len0 + 1, 'M8 opening a chip’s details adds open=… to the address as one new step', o1);
    await d.click('#view-columns .chip[data-col="chat"][data-lit="1"]');
    const o2 = await d.evaluate(() => ({hash: location.hash.replace(/^#/, ''), open: MM.state.open, len: history.length}));
    check(o2.open !== o1.open && o2.hash === base + '&open=' + o2.open.replace(/\|/g, ':') && o2.len === o1.len, 'M9 moving from one item’s details to another replaces that step instead of adding one', o2);
    await d.keyboard.press('Escape');
    await d.waitForFunction(b => location.hash.replace(/^#/, '') === b, {timeout: 3000}, base).catch(() => {});
    const o3 = await d.evaluate(() => ({hash: location.hash.replace(/^#/, ''), hidden: document.getElementById('dossier').hidden, len: history.length}));
    check(o3.hash === base && o3.hidden && o3.len === o1.len, 'M10 Escape closes the details and steps back to the address from before they opened', o3);
    await d.evaluate(() => history.back());
    await d.waitForFunction(() => !/code_web/.test(location.hash), {timeout: 3000}).catch(() => {});
    check(await hashOf(d) === 'use=ch_standalone.win_cli_wsl', 'M11 the next Back undoes the pick before it: closing details left no step in between', await hashOf(d));
    await d.evaluate(() => history.forward());
    await d.waitForFunction(() => /code_web/.test(location.hash), {timeout: 3000}).catch(() => {});
    await d.evaluate(() => history.forward());
    await d.waitForFunction(() => /open=/.test(location.hash), {timeout: 3000}).catch(() => {});
    const o4 = await d.evaluate(() => ({open: MM.state.open, hidden: document.getElementById('dossier').hidden}));
    check(o4.open === o2.open && !o4.hidden, 'M12 Forward opens the same details again', o4);
    // a link straight to an item's details
    await d.close();
    const l = await open({hash: '#use=ch_standalone.win_cli_wsl&open=card:wsl_cli'});
    const lo = await l.evaluate(() => ({open: MM.state.open, hidden: document.getElementById('dossier').hidden, title: (document.getElementById('dossier-title') || {}).textContent,
      exp: document.querySelector('[data-target="card|wsl_cli"]').getAttribute('aria-expanded')}));
    check(lo.open === 'card|wsl_cli' && !lo.hidden && /CLI/.test(lo.title) && lo.exp === 'true', 'M13 a link with open=card:wsl_cli opens on that card’s details', lo);
    await l.keyboard.press('Escape'); await pause(200);
    check(await hashOf(l) === 'use=ch_standalone.win_cli_wsl' && await l.evaluate(() => document.getElementById('dossier').hidden), 'M14 closing details that a link opened edits the address in place');
    await l.close();

    // Copy link
    const c = await open({hash: '#use=ch_standalone.win_cli_wsl&setup=1'});
    await c.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: t => { window.__copied = t; return Promise.resolve(); }}}));
    await c.click('#copylink'); await pause(60);
    const cp = await c.evaluate(() => ({copied: window.__copied, href: location.href, status: document.getElementById('copystatus').textContent, box: document.getElementById('linkbox').hidden}));
    check(cp.copied === cp.href && /#use=ch_standalone\.win_cli_wsl&setup=1$/.test(cp.copied) && cp.status === 'Link copied.' && cp.box, 'M15 Copy link copies this page’s full address and says "Link copied."', cp);
    await c.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: () => Promise.reject(new DOMException('no', 'NotAllowedError'))}}));
    await c.click('#copylink'); await pause(60);
    const fb = await c.evaluate(() => { const f = document.getElementById('linkfield'); return {shown: !document.getElementById('linkbox').hidden, value: f.value, href: location.href,
      selected: f.selectionStart === 0 && f.selectionEnd === f.value.length, focus: document.activeElement === f, status: document.getElementById('copystatus').textContent}; });
    check(fb.shown && fb.value === fb.href && fb.selected && fb.focus && fb.status === 'Copy the link from the box.', 'M16 when the browser refuses the clipboard, the link is shown in a box, selected, ready to copy by hand', fb);
    await c.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: undefined}));
    await c.evaluate(() => { document.getElementById('linkbox').hidden = true; });
    await c.click('#copylink'); await pause(60);
    check(await c.evaluate(() => !document.getElementById('linkbox').hidden && document.getElementById('linkfield').value === location.href), 'M17 a browser with no clipboard at all gets the same box');
    await clickRow(c, 'code_web'); await settle(c);
    await c.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: t => { window.__copied = t; return Promise.resolve(); }}}));
    await c.click('#copylink'); await pause(60);
    check(await c.evaluate(() => window.__copied === location.href && /code_web/.test(window.__copied)), 'M18 the copied link always reflects the latest change');
    await c.close();
  }
  {
    // served over http, and framed by a page of the same site: the tool page on adamdaniel.ai frames the map this way
    const http = require('http');
    const PAGE_HTML = fs.readFileSync(path.join(ROOT, 'index.html'));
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
      const hostHash = pg => pg.evaluate(() => location.hash.replace(/^#/, ''));

      const s = await open({url: SERVER + '/tool/#use=ch_standalone'});
      await s.waitForFunction(() => document.body.dataset.ready === '1');
      check(await hashOf(s) === 'use=ch_standalone' && await cardOn(s, 'chat_standalone'), 'M19 the page works the same when served over http');
      await s.close();

      const h = await open({url: SERVER + '/host.html'});
      let f = await toolFrame(h);
      await f.evaluate(() => { document.querySelectorAll('#picker details').forEach(x => { x.open = true; }); });
      await f.click('label[data-row="win_cli_wsl"]');
      await f.click('label[data-row="ch_standalone"]');
      const a = {host: await hostHash(h), frame: await f.evaluate(() => location.hash.replace(/^#/, '')), share: await f.evaluate(() => MM.shareURL())};
      check(a.host === 'use=ch_standalone.win_cli_wsl' && a.frame === a.host && a.share === SERVER + '/host.html#use=ch_standalone.win_cli_wsl',
            'M20 framed by a page of the same site, the map keeps that page’s address in step, and Copy link gives that page’s address', a);
      await h.evaluate(() => history.back());
      await f.waitForFunction(() => !/ch_standalone/.test(location.hash), {timeout: 3000}).catch(() => {});
      await pause(100);
      const b = {host: await hostHash(h), boxes: await f.evaluate(() => [...document.querySelectorAll('input[data-pick]')].filter(i => i.checked).map(i => i.id).join())};
      check(b.host === 'use=win_cli_wsl' && b.boxes === 'win_cli_wsl', 'M21 Back in the framing page steps the map back, and the page’s address follows', b);
      await h.evaluate(() => history.forward());
      await f.waitForFunction(() => /ch_standalone/.test(location.hash), {timeout: 3000}).catch(() => {});
      await pause(100);
      check(await hostHash(h) === 'use=ch_standalone.win_cli_wsl', 'M22 and Forward steps it forward again', await hostHash(h));
      await h.close();

      // a link to the framing page carries the state into the map
      const h2 = await open({url: SERVER + '/host.html#use=ch_standalone.code_web&setup=1&view=constellation'});
      f = await toolFrame(h2);
      const st = await uiState(f);
      check(st.picks.join() === 'ch_standalone,code_web' && st.setup && st.view === 'constellation' && await hostHash(h2) === 'use=ch_standalone.code_web&view=constellation&setup=1',
            'M23 a link to the framing page opens the map in that state, and the address is written back in its plain form', st);
      // the reader edits the framing page's address by hand
      await h2.evaluate(() => { location.hash = 'use=duet'; });
      await f.waitForFunction(() => document.getElementById('duet').checked, {timeout: 3000}).catch(() => {});
      const st3 = await uiState(f);
      check(st3.picks.join() === 'duet' && st3.view === 'columns' && !st3.setup, 'M24 editing the framing page’s address changes the map to match', st3);
      // the framing page's own anchors are not the map's to overwrite
      await h2.evaluate(() => { location.hash = 'about'; });
      await pause(100);
      await f.evaluate(() => document.getElementById('ch_standalone').click());
      await pause(100);
      const an = {host: await hostHash(h2), frame: await f.evaluate(() => location.hash.replace(/^#/, '')), share: await f.evaluate(() => MM.shareURL())};
      check(an.host === 'about' && an.frame === 'use=ch_standalone.duet' && an.share === SERVER + '/tool/#use=ch_standalone.duet',
            'M25 while the framing page sits on an anchor of its own, the map leaves that address alone and shares its own', an);
      await h2.close();

      // framed by another site: the map keeps to its own address and raises no error
      const x = await open({url: SERVER2 + '/xhost.html'});
      f = await toolFrame(x);
      await f.evaluate(() => document.getElementById('ch_standalone').click());
      await pause(100);
      const xo = {host: await hostHash(x), frame: await f.evaluate(() => location.hash.replace(/^#/, '')), share: await f.evaluate(() => MM.shareURL())};
      check(xo.host === '' && xo.frame === 'use=ch_standalone' && xo.share === SERVER + '/tool/#use=ch_standalone', 'M26 framed by a page of another site, the map uses its own address and does not touch the other page', xo);
      await x.close();
    } finally {
      // the browser keeps its connections open: close them, or close() never calls back
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    }
  }

  // ================= N. the Show filter =================
  console.log('\nN. Show filter');
  {
    const p = await open();
    const picks = ['ch_standalone', 'pj_coord', 'win_cli_wsl', 'code_web'];
    await setState(p, {picks});
    const all = ORACLE.read({picks}).chips.length;
    check(await p.evaluate(() => !document.getElementById('lensnote')), 'N1 with "everything" shown there is no note about hidden items');
    for (const scope of ['across', 'within']){
      await p.select('#scope', scope);
      const {got, want} = await agrees(p, {picks, scope}, `N2 ${scope}: the map shows only the chips and stores of that kind, as the model has them`);
      const note = await p.evaluate(() => (document.getElementById('lensnote') || {}).textContent || '');
      const hidden = all - want.chips.length;
      const words = scope === 'across' ? 'what carries across projects and repos' : 'what stays in one project or repo';
      check(note.startsWith('Showing only ' + words + '. ' + hidden + ' items are hidden.') && hidden > 0, `N3 ${scope}: a note says what is shown and counts the ${hidden} items it hides`, note);
      check(got.chips.every(c => c.scope === scope) && [...got.sync.all, ...got.sync.some.flatMap(o => o.stores), ...got.sync.one.flatMap(o => o.stores)].every(id => MODEL.stores[id].scope === scope),
            `N4 ${scope}: every chip and every store in the summary is of that kind`);
    }
    await p.click('[data-scope-reset]');
    const reset = await p.evaluate(() => ({scope: document.getElementById('scope').value, note: !!document.getElementById('lensnote'), focus: document.activeElement.id, hash: location.hash}));
    check(reset.scope === 'both' && !reset.note && reset.focus === 'scope' && !/scope=/.test(reset.hash), 'N5 "Show everything" in the note resets the filter and puts focus on it', reset);
    // Duet's notes tool and the project memory tool are two chips: the first carries across, the second does not
    await setState(p, {picks: ['duet', 'pj_coord'], scope: 'across'});
    const mm = (await readPage(p)).chips.filter(c => c.chip === 'duet_notes_tool' || c.chip === 'memory_mcp_server').map(c => c.col + ':' + c.chip);
    check(mm.join() === 'duet:duet_notes_tool', 'N6 under "across" the Duet notes tool stays in the Duet column (Duet’s notes carry across) and the project memory tool leaves the Projects column (project memory does not)', mm);
    check(Object.values(MODEL.columns.list.find(c => c.id === 'duet').chips).flat().every(pl => !/project memory/i.test(MODEL.chips[pl.chip].label + ' ' + MODEL.chips[pl.chip].full)),
          'N6b nothing in the Duet column is called project memory: Duet keeps working notes of its own');
    // a column left with nothing still shows, and says so
    await setState(p, {picks: ['routines'], scope: 'across'});
    const emptyCol = await p.evaluate(() => ({cols: [...document.querySelectorAll('#view-columns [data-column]')].map(e => e.dataset.column),
      nothing: [...document.querySelectorAll('#view-columns .nochips')].map(e => e.textContent), repo: document.querySelectorAll('#view-columns .repoband').length,
      count: document.getElementById('sync-count').textContent, sync: document.getElementById('sync').textContent}));
    const wantEmpty = ORACLE.read({picks: ['routines'], scope: 'across'});
    check(emptyCol.cols.join() === 'cloud' && wantEmpty.sessions[0] && Object.keys(wantEmpty.sessions[0].stores).length === 0 && /No shared store on this map under this filter\./.test(emptyCol.sync)
          && emptyCol.count === 'You picked 1 kind of session · it uses 0 stores under this filter',
          'N7 a cloud scheduled task under "across" keeps its column, and the summary says the count of none is under this filter', emptyCol);
    const byFilter = Object.keys(wantEmpty.filtered).filter(k => !wantEmpty.chips.some(c => c.col + '/' + c.band === k)).length;
    check(byFilter > 0 && emptyCol.nothing.filter(t => t === 'hidden by the Show filter').length === byFilter && emptyCol.nothing.every(t => /^(hidden by the Show filter|nothing on this map)$/.test(t))
          && emptyCol.repo === 0 && differences(await readPage(p), wantEmpty).length === 0,
          'N7a every band the filter emptied says "hidden by the Show filter", a band the model leaves empty still says "nothing on this map", and the box for the repo’s files (they stay in one project) is hidden with them', emptyCol);
    await setState(p, {picks: ['routines'], scope: 'within'});
    const withinRepo = await p.evaluate(() => document.querySelectorAll('#view-columns .repoband').length);
    await setState(p, {picks: ['routines']});
    const bothRepo = await p.evaluate(() => ({repo: document.querySelectorAll('#view-columns .repoband').length, filtered: document.querySelectorAll('#view-columns .nochips[data-filtered]').length}));
    check(withinRepo === 1 && bothRepo.repo === 1 && bothRepo.filtered === 0, 'N7a2 the repo box is back under "one project or folder" and with the filter off, where no band blames the filter', {withinRepo, bothRepo});
    // the AGENTS.md footnote shows exactly when its asterisk is on the map
    const stars = [];
    for (const st of [{picks: ['routines']}, {picks: ['routines'], scope: 'across'}, {picks: ['ch_standalone']}, {picks: ['duet']}, {picks: ['win_cli_wsl'], full: true}, {picks: MODEL.picker.demo, scope: 'within'}]){
      await setState(p, st);
      stars.push(await p.evaluate(() => ({star: /AGENTS\.md \*/.test(document.getElementById('colmap') ? document.getElementById('colmap').textContent : ''), foot: !!document.getElementById('agents-footnote')})));
    }
    check(stars.every(s => s.star === s.foot) && stars.some(s => s.foot) && stars.some(s => !s.foot), 'N7a3 the footnote about AGENTS.md is under the map exactly when an asterisk on the map points to it', stars);
    // a thing that is no shared store is never called one, also where the same kind of thing exists in another place
    await setState(p, {picks: ['win_cli_wsl', 'win_cli_native'], view: 'constellation'});
    const seeAlso = await p.evaluate(() => {
      const text = target => { const d = document.createElement('div'); d.innerHTML = MM.dossierHTML(target); return d.textContent.replace(/\s+/g, ' '); };
      return {loose: text('node|skills_listing@wslfs'), store: text('node|user_claude_md@wslfs')};
    });
    check(/Not a shared store: each session gets its own\./.test(seeAlso.loose) && /See also ?The same kind of thing in another place\./.test(seeAlso.loose) && !/its own store/.test(seeAlso.loose)
          && /See also ?The same kind of thing, kept somewhere else: each is its own store\./.test(seeAlso.store),
          'N7b details for a thing that is no shared store point to its like in another place without calling either a store; a store’s details still say each is its own', seeAlso.loose.slice(0, 300));
    // the evidence of the sessions the reader picked comes before that of sessions not picked
    await setState(p, {picks: ['ch_standalone'], classic: true});
    const order = await p.evaluate(() => {
      const d = document.createElement('div'); d.innerHTML = MM.dossierHTML('chip|chat|classic_project_memory');
      return [...d.querySelectorAll('.evcard')].map(c => ({head: c.querySelector('h3').textContent, picked: !c.classList.contains('notpicked'), text: c.textContent.replace(/\s+/g, ' ')}));
    });
    const perSession = order.filter(c => c.head !== 'Anthropic’s docs'); // the chip's own general sentences close the list
    check(perSession.length === 3 && perSession[0].picked && perSession[0].head === 'Chats' && /outside of projects too/.test(perSession[0].text) && /Read only from outside the project/.test(perSession[0].text)
          && perSession.slice(1).every(c => !c.picked && / \(not picked\)$/.test(c.head)),
          'N7c a chip’s details give the picked session’s own evidence first (Chats and classic project memory: Anthropic’s sentence about chats outside projects), then the sessions not picked', order.map(c => c.head));
    await setState(p, {picks: []});
    await p.select('#scope', 'within');
    check(await p.evaluate(() => !document.getElementById('lensnote') && location.hash === '#scope=within'), 'N8 with nothing picked the filter shows no note, and the address still records it');
    await p.close();
  }

  // ----- W. how a write is backed, and plain names for the groups of real sessions -----
  console.log('\nW. Write evidence and session group names');
  {
    const p = await open({width: 1920, height: 1080});
    const linkWords = (card, chip) => p.evaluate((card, chip) => {
      const b = [...document.querySelectorAll('#dossier .nodelinks .clink')].find(x => x.dataset.target.startsWith('node|' + chip + '@'));
      return b ? b.closest('li').querySelector('.modes').textContent : null;
    }, card, chip);
    // the desktop app in WSL: its user CLAUDE.md was seen loaded; the write rests on Anthropic's page alone
    await setPicks(p, ['win_app_wsl']);
    await p.click('#view-columns .scard.on[data-card="wsl_desktop"]');
    const w1 = await linkWords('wsl_desktop', 'user_claude_md');
    check(/^reads · seen; writes · documented/.test(w1 || ''), 'W1 a link whose read was seen and whose write is only documented says the two apart', w1);
    await p.keyboard.press('Escape'); await pause(150);
    await p.click('#view-columns .chip[data-col="wsl"][data-chip="user_claude_md"]');
    const w1b = await p.evaluate(() => [...document.querySelectorAll('#dossier dt')].filter(d => d.textContent === 'Read or written').map(d => d.nextElementSibling.textContent).join(''));
    check(/the write is documented, not seen yet/.test(w1b) && !/seen in a real session/.test(w1b), 'W1b the chip’s details say the write is documented, not seen yet', w1b);
    await p.keyboard.press('Escape'); await pause(150);
    // a chat: the memory tool was seen writing
    await setPicks(p, ['ch_standalone']);
    await p.click('#view-columns .scard.on[data-card="chat_standalone"]');
    const w2 = await linkWords('chat_standalone', 'memory_tool');
    const w2r = await linkWords('chat_standalone', 'your_memory');
    check(/^reads and writes · seen/.test(w2 || '') && /^reads · seen/.test(w2r || ''), 'W2 a write a real session made reads “reads and writes · seen”; a store no session wrote reads “reads · seen”', [w2, w2r]);
    await p.keyboard.press('Escape'); await pause(150);
    await p.click('#view-columns .chip[data-col="chat"][data-chip="memory_tool"]');
    const w2b = await dossierText(p);
    check(/the write was seen in a real session/.test(w2b), 'W2b the chip’s details say the write was seen in a real session', w2b.slice(0, 160));
    await p.keyboard.press('Escape'); await pause(150);
    await p.click('#view-columns .chip[data-col="chat"][data-chip="your_memory"]');
    const w3 = await dossierText(p);
    check(/Read\. No write was seen or documented\./.test(w3) && !/Only read/.test(w3), 'W3 a store with no write says so without claiming it can only be read', w3.slice(0, 160));
    const via = await p.evaluate(() => (document.querySelector('#dossier [data-via]') || {}).textContent || '');
    check(/write the same store through/.test(via) && /memory read\/edit tool/.test(via), 'W3c where another chip writes the same store, the details name it, so “no write” is not read as “never written”', via);
    const aria = await p.$eval('#view-columns .chip[data-col="chat"][data-chip="your_memory"]', e => e.getAttribute('aria-label') || '');
    const key = await p.$eval('#mapkey', e => e.textContent);
    check(/no write seen or documented/.test(aria) && /no mark: no write seen or documented/.test(key) && !/only read/.test(aria + key), 'W3b the chip’s name for screen readers and the key use the same words', [aria, key.slice(0, 80)]);
    await p.keyboard.press('Escape'); await pause(150);
    // plain names: every group id in an evidence list is led by its name in words
    await setPicks(p, ['pj_coord']);
    await p.click('#view-columns .chip[data-col="proj"][data-chip="project_instructions"]');
    const g = await p.evaluate(() => [...document.querySelectorAll('#dossier .ev li')].map(li => ({who: (li.querySelector('.who') || {}).textContent || '', code: li.querySelector('code').textContent,
      first: li.firstElementChild.className})));
    check(g.length > 0 && g.every(x => x.who && x.first === 'who') && g.some(x => x.code === 'project-coordinator@cloud-ccs' && /second cloud runtime/.test(x.who) && /no Anthropic page names/.test(x.who)),
          'W4 each group of real sessions is named in plain words ahead of its id, and the second cloud runtime is said to be one no Anthropic page names', g);
    await p.keyboard.press('Escape'); await pause(150);
    const all = await p.evaluate(() => {
      const D = window.MM.D || null; const out = [];
      document.querySelectorAll('#view-columns .chip, #view-columns .scard.on').forEach(el => {
        el.click();
        document.querySelectorAll('#dossier .ev li').forEach(li => { if (!li.querySelector('.who')) out.push(li.querySelector('code').textContent); });
      });
      return [...new Set(out)];
    });
    check(all.length === 0, 'W4b no evidence list on this selection shows a bare group id', all);
    await p.keyboard.press('Escape'); await pause(150);
    // Remote Control: what was seen is said in words
    await setPicks(p, ['pj_coord', 'pj_thread_local_wsl']);
    await p.click('.rcband');
    const rc = await p.evaluate(() => ({text: document.getElementById('dossier').textContent, notes: document.querySelectorAll('#dossier [data-note]').length,
      quotes: document.querySelectorAll('#dossier blockquote').length}));
    check(rc.notes === 1 && rc.quotes >= 2 && /steered from another device/.test(rc.text) && /no recorded prompt of theirs held Instructions for Claude/.test(rc.text),
          'W5 the Remote Control details say in words what was seen, under the groups and the quotes', rc.text.slice(0, 200));
    await p.close();
  }

  // ===== UX-LAYOUT begin =====
  // Usability findings on layout, the picker, the details panel and the notes, each measured at the size it was
  // reported for: desktop 1920x1080 (d-F..) and the iPhone 393x852 with touch (p-F..).
  console.log('\nUX. Layout, picker, details panel and notes');
  {
    const DESK = {width: 1920, height: 1080, reduce: true};
    const PH = {width: 393, height: 852, touch: true, reduce: true};
    const rectOf = (page, sel) => page.evaluate(s => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return {l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height}; }, sel);
    const overlap = (a, b) => !!a && !!b && !(a.r <= b.l || a.l >= b.r || a.b <= b.t || a.t >= b.b);
    const tap = async (page, sel) => {
      await page.evaluate(s => document.querySelector(s).scrollIntoView({block: 'center'}), sel);
      const r = await rectOf(page, sel);
      await page.touchscreen.tap(r.l + r.w / 2, r.t + r.h / 2);
      await settle(page);
    };
    const picksNow = page => page.evaluate(() => [...document.querySelectorAll('input[data-pick]:checked')].map(i => i.id).join(' '));

    // d-F10: the details panel docks at the right; it covers neither the header's controls nor the columns
    {
      const p = await open({...DESK, query: '?demo=setup'});
      await p.evaluate(() => { const c = [...document.querySelectorAll('#view-columns .chip')].pop(); c.focus({preventScroll: true}); window.scrollTo(0, 0); });
      await p.keyboard.press('Enter');
      await settle(p);
      const inView = await p.evaluate(() => { const o = document.querySelector('#view-columns .chip[aria-expanded="true"]').getBoundingClientRect(); return o.top >= 0 && o.bottom <= innerHeight + 1; });
      await p.evaluate(() => window.scrollTo(0, 0));
      const r = await p.evaluate(() => {
        const d = document.getElementById('dossier').getBoundingClientRect();
        const under = sel => { const b = document.querySelector(sel).getBoundingClientRect(); const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!(at && at.closest('#dossier')); };
        const right = Math.max(...[...document.querySelectorAll('#view-columns .colbg, #view-columns .store')].map(c => c.getBoundingClientRect().right));
        return {open: !document.getElementById('dossier').hidden, covered: ['#scope', '#labelmode', '#copylink', '#view-switch [data-view="constellation"]'].filter(under),
          mapRight: Math.round(right), panelLeft: Math.round(d.left)};
      });
      r.openerInView = inView;
      check(r.open && r.covered.length === 0 && r.mapRight <= r.panelLeft && r.openerInView, 'UXL d-F10 1920: the open details cover no header control and no column, and the chip that opened them stays in view', r);
      await p.keyboard.press('Escape');
      await pause(150);
      // d-F11: Close has a row of its own; the kind swatch carries no stray word
      await p.click('.setupitem');
      await settle(p);
      const c = await rectOf(p, '#dossier .closebtn'), h = await rectOf(p, '#dossier h2'), k = await rectOf(p, '#dossier .kind');
      const kindText = await p.$eval('#dossier .kind', e => e.textContent);
      check(!overlap(c, h) && !overlap(c, k) && !/\bchip\b/.test(kindText), 'UXL d-F11 1920: the Close button overlaps neither the title nor its subtitle, and the subtitle has no stray "chip"', {c, h, k, kindText});
      // d-F17: Tab goes from the title to Close, and from Close back to what opened the panel
      const opener = await p.evaluate(() => document.querySelector('.setupitem').dataset.setupitem);
      const seq = [];
      for (let i = 0; i < 2; i++){ await p.keyboard.press('Tab'); seq.push(await p.evaluate(() => (document.activeElement.classList.contains('closebtn') ? 'close' : document.activeElement.dataset.setupitem || document.activeElement.tagName))); }
      check(seq[0] === 'close' && seq[1] === opener, 'UXL d-F17 1920: Tab reaches Close after the content, then returns to the item that opened the panel (not to the top of the page)', seq);
      await p.keyboard.press('Escape');
      await pause(150);
      await p.close();
    }

    // d-F12, d-F28: the open picker is not a second scroll box, the starting points are on the first screen, Claude Code is one click away; ticks line up
    {
      const p = await open(DESK);
      const r = await p.evaluate(() => { const pk = document.getElementById('picker'), cs = getComputedStyle(pk);
        return {overflow: cs.overflowY, inner: pk.scrollHeight - pk.clientHeight, starts: document.querySelector('[data-preset]').getBoundingClientRect().bottom, vh: innerHeight}; });
      check(r.overflow === 'visible' && r.inner <= 1 && r.starts < r.vh, 'UXL d-F12 1920: the open picker scrolls with the page (no nested scroll) and the starting points are on the first screen', r);
      await p.click('[data-jump="code"]');
      await settle(p);
      const row = await p.evaluate(() => { const l = document.querySelector('.pgroup[data-group="code"] label.prow'); const b = l.getBoundingClientRect(); return {top: b.top, bottom: b.bottom, vh: innerHeight, shown: l.checkVisibility()}; });
      check(row.shown && row.top >= 0 && row.bottom <= row.vh, 'UXL d-F12b 1920: "Go to: Claude Code" brings a Claude Code row on screen in one click', row);
      await p.evaluate(() => document.querySelectorAll('details.plat').forEach(d => { d.open = true; }));
      const xs = await p.evaluate(() => [...new Set([...document.querySelectorAll('.platbody input[data-pick]')].map(i => Math.round(i.getBoundingClientRect().left)))]);
      check(xs.length === 1, 'UXL d-F28 1920: every checkbox in the Mac, Windows and anywhere groups sits at the same x', xs);
      // d-F21: a starting point says what it picked, and offers to change it
      await p.click('[data-preset="win_cli_wsl win_vscode_wsl code_web"]');
      await settle(p);
      const note = await p.evaluate(() => { const n = document.getElementById('picknote'); return n ? {text: n.textContent, shown: n.checkVisibility()} : null; });
      const names = await p.evaluate(() => ['win_cli_wsl', 'win_vscode_wsl', 'code_web'].map(id => document.querySelector('label[data-row="' + id + '"] .rl').firstChild.textContent.trim()));
      check(!!note && note.shown && note.text.startsWith('Picked 3 ways: ') && names.every(n => note.text.includes(n)), 'UXL d-F21 1920: after a starting point a note lists the 3 ways it picked', {note, names});
      await p.click('#picknote [data-reopen]');
      const re = await p.evaluate(() => ({open: !document.getElementById('picker-body').hidden, focus: document.activeElement.checked === true && !!document.activeElement.dataset.pick}));
      check(re.open && re.focus, 'UXL d-F21b "Change your picks" in the note opens the picker on a picked row', re);
      await p.click('[data-pick="ch_standalone"]');
      check(await p.evaluate(() => !document.getElementById('picknote')), 'UXL d-F21c the note goes once the picks change');
      await p.close();
    }

    // d-F13, d-F14, d-F16, d-F18, d-F23, d-F24, d-F25 on the demo
    {
      const p = await open({...DESK, query: '?demo'});
      const before = await picksNow(p);
      const add = await p.evaluate(() => { const b = document.querySelector('.scard.off'), a = b.querySelector('.addpill'), r = a.getBoundingClientRect();
        return {card: b.dataset.card, row: b.dataset.addpick, pill: a.textContent, cs: getComputedStyle(a, '::before').content, w: r.width, legend: document.querySelector('#view-columns .legend').textContent}; });
      check(add.pill === 'Add' && add.w > 20 && /select it to add it/.test(add.legend) && /select it for details/.test(add.legend), 'UXL d-F13 1920: a + row shows a visible Add pill, and the key explains ✓ and Add', add);
      await p.click('.scard.off[data-card="' + add.card + '"]');
      await settle(p);
      const t = await p.evaluate(() => document.getElementById('toast').textContent);
      const after = await picksNow(p);
      check(after.split(' ').includes(add.row) && /^Added to your picks: .+\. Undo$/.test(t), 'UXL d-F13b adding from a + row confirms it, with Undo', {t, after});
      await p.click('#toast-undo');
      await settle(p);
      check(await picksNow(p) === before && await hashOf(p) === ORACLE.read({picks: before.split(' ')}).hash && await p.evaluate(() => document.getElementById('toast').textContent === ''), 'UXL d-F13c Undo puts the picks and the address back as they were', {now: await picksNow(p), before});
      // d-F14: the home boxes open their details
      await p.click('#store-account');
      await settle(p);
      const home = await p.evaluate(() => ({open: MM.state.open, hash: location.hash, text: document.getElementById('dossier').textContent, exp: document.getElementById('store-account').getAttribute('aria-expanded')}));
      const brief = Object.values(MODEL.stores).filter(s => s.top === 'account').map(s => s.brief);
      check(home.open === 'top|account' && /open=top:account/.test(home.hash) && home.exp === 'true' && brief.some(b => home.text.includes(b)) && /Shared by|Used by/.test(home.text),
            'UXL d-F14 1920: the "On your account" box opens details on what is kept there and who shares it, with its own address', home.open);
      await p.keyboard.press('Escape');
      await settle(p);
      check(await p.evaluate(() => document.activeElement.id === 'store-account'), 'UXL d-F14b Escape returns focus to the box');
      // d-F18: each chip's name says its column and band, and the chips run column by column
      const ch = await p.evaluate(() => { const cs = [...document.querySelectorAll('#view-columns .chip')], names = cs.map(c => c.getAttribute('aria-label'));
        const order = cs.map(c => c.dataset.col).filter((c, i, a) => i === 0 || a[i - 1] !== c);
        return {n: names.length, unique: new Set(names).size, runs: order.length, cols: new Set(order).size, sample: names[0]}; });
      check(ch.n > 20 && ch.unique === ch.n && ch.runs === ch.cols && / \(.+, at start\): /.test(ch.sample), 'UXL d-F18 1920: every chip has a distinct name with its column and band, and Tab takes one column at a time', ch);
      // d-F23: the Remote Control band sits under its side's heading, above the columns, edge to edge with them
      const rc = await p.evaluate(() => { const w = document.querySelector('.rcwrap'), b = w.querySelector('.rcband').getBoundingClientRect();
        const ids = w.dataset.rcSpan.split(' '), heads = ids.map(id => document.querySelector('.colhead[data-column="' + id + '"]').getBoundingClientRect());
        const bgs = ids.map(id => document.querySelector('.colhead[data-column="' + id + '"]').previousElementSibling.getBoundingClientRect());
        return {above: heads.every(h => b.bottom <= h.top), left: Math.round(b.left - bgs[0].left), right: Math.round(bgs[bgs.length - 1].right - b.right)}; });
      check(rc.above && Math.abs(rc.left) <= 1 && Math.abs(rc.right) <= 1, 'UXL d-F23 1920: the Remote Control band sits above the columns it applies to, flush with their outer edges', rc);
      // d-F24: the summary's toggle sits by its count and says what it does
      const tg = async () => p.evaluate(() => { const c = document.getElementById('sync-count').getBoundingClientRect(), t = document.querySelector('#sync-toggle .tw').getBoundingClientRect();
        return {gap: Math.round(t.left - c.right), word: [...document.querySelectorAll('#sync-toggle .tw > :not(.chev)')].filter(e => e.checkVisibility()).map(e => e.textContent).join('|')}; });
      const t1 = await tg();
      await p.click('#sync-toggle');
      const t2 = await tg();
      await p.click('#sync-toggle');
      const words = [t1.word, t2.word].sort().join('|');
      check(t1.gap >= 0 && t1.gap < 40 && words === 'Hide details|Show details', 'UXL d-F24 1920: the summary toggle sits next to its count and reads Show details / Hide details', {t1, t2});
      // d-F25: folded, the picker is a horizontal bar above the map
      const bar = await p.evaluate(() => { const b = document.getElementById('picker-toggle'), r = b.getBoundingClientRect(), pk = document.getElementById('picker').getBoundingClientRect();
        return {mode: getComputedStyle(b).writingMode, w: r.width, h: r.height, pickerH: pk.height, above: pk.bottom <= document.getElementById('main').getBoundingClientRect().top}; });
      check(bar.mode === 'horizontal-tb' && bar.w > bar.h && bar.pickerH < 80 && bar.above, 'UXL d-F25 1920: the folded picker is a short horizontal bar above the map, not rotated text', bar);
      // d-F16: the switches are radio groups: one Tab stop each, arrows choose
      await p.focus('#view-switch [data-view="columns"]');
      await p.keyboard.press('ArrowRight');
      await settle(p);
      const rd = await p.evaluate(() => ({focus: document.activeElement.dataset.view, view: document.body.dataset.view, hash: location.hash,
        tab: [...document.querySelectorAll('#view-switch [role=radio]')].map(b => b.tabIndex)}));
      await p.keyboard.press('ArrowLeft');
      await settle(p);
      const rd2 = await p.evaluate(() => ({focus: document.activeElement.dataset.view, view: document.body.dataset.view}));
      check(rd.focus === 'constellation' && rd.view === 'constellation' && /view=constellation/.test(rd.hash) && rd.tab.join() === '-1,0' && rd2.view === 'columns' && rd2.focus === 'columns',
            'UXL d-F16 1920: arrow keys move the view switch (and the address), and only the chosen option is a Tab stop', {rd, rd2});
      await p.close();
    }

    // d-F27, d-F19: one column is not stretched across the screen; the notes have a readable measure
    {
      const p = await open({...DESK, hash: '#use=ch_standalone'});
      const w = await p.evaluate(() => document.querySelector('#view-columns .colbg').getBoundingClientRect().width);
      check(w <= 561, 'UXL d-F27 1920: a single column is at most 560px wide', w);
      const nt = await p.evaluate(() => {
        const n = document.getElementById('notes'), sec = document.createElement('section');
        sec.className = 'note'; sec.innerHTML = '<h3>Heading</h3>'; n.appendChild(sec);
        const f = n.querySelector('.fine'), cs = getComputedStyle(f), ctx = document.createElement('canvas').getContext('2d');
        ctx.font = cs.fontStyle + ' ' + cs.fontSize + ' ' + cs.fontFamily;
        const perChar = ctx.measureText('the quick brown fox jumps over a lazy dog ').width / 42;
        const out = {size: parseFloat(cs.fontSize), style: cs.fontStyle, lh: parseFloat(cs.lineHeight) / parseFloat(cs.fontSize), chars: Math.round(f.getBoundingClientRect().width / perChar),
          h3: parseFloat(getComputedStyle(sec.querySelector('h3')).fontSize)};
        sec.remove();
        return out;
      });
      check(nt.size >= 15 && nt.style === 'normal' && nt.lh >= 1.5 && nt.chars <= 85 && nt.h3 >= 18, 'UXL d-F19 1920: notes are upright, 15px or more, with line height 1.5 or more, at most 85 characters a line, under 18px+ headings', nt);
      await p.close();
    }

    // ---------- iPhone 393x852 ----------
    {
      const p = await open(PH);
      const r = await p.evaluate(() => ({start: document.querySelector('[data-preset]').getBoundingClientRect().bottom, vh: innerHeight,
        select: parseFloat(getComputedStyle(document.getElementById('scope')).fontSize), marker: getComputedStyle(document.querySelector('.pgroup>summary'), '::before').content}));
      check(r.start <= r.vh, 'UXL p-F17 393: the starting points are on the first screen', r);
      check(r.select >= 16, 'UXL p-F24 393: the Show select is 16px or more, so iOS does not zoom on focus', r.select);
      check(r.marker !== 'none' && r.marker !== 'normal', 'UXL p-F15 393: the top-level picker groups show a disclosure marker', r.marker);
      // p-F16: the first ticks do not move the list; Show the map stays at hand
      await p.evaluate(() => document.querySelector('label[data-row="ch_standalone"]').scrollIntoView({block: 'center'}));
      const y0 = await p.evaluate(() => ['ch_standalone', 'pj_coord'].map(id => document.querySelector('label[data-row="' + id + '"]').getBoundingClientRect().top));
      await tap(p, 'label[data-row="ch_standalone"]');
      const y1 = await p.evaluate(() => ['ch_standalone', 'pj_coord'].map(id => document.querySelector('label[data-row="' + id + '"]').getBoundingClientRect().top));
      await p.evaluate(() => document.querySelector('label[data-row="cw_remote_noproj"]').scrollIntoView({block: 'center'}));
      const done = await p.evaluate(() => { const d = document.getElementById('picker-done').getBoundingClientRect(); return {top: d.top, bottom: d.bottom, vh: innerHeight}; });
      check(Math.abs(y1[0] - y0[0]) <= 1 && Math.abs(y1[1] - y0[1]) <= 1 && done.top >= 0 && done.bottom <= done.vh, 'UXL p-F16 393: the first tick moves no row, and "Show the map" stays on screen while the list scrolls', {y0, y1, done});
      // p-F22, p-F27: notes text size and link targets
      const nt = await p.evaluate(() => { const f = document.querySelector('#notes .fine'), cs = getComputedStyle(f);
        return {size: parseFloat(cs.fontSize), style: cs.fontStyle, links: [...document.querySelectorAll('#notes .fine a')].map(a => Math.round(a.getBoundingClientRect().height))}; });
      check(nt.size >= 15 && nt.style === 'normal', 'UXL p-F22 393: notes are upright and 15px or more', nt);
      check(nt.links.length > 0 && Math.min(...nt.links) >= 44, 'UXL p-F27 393: every link in the notes has a hit area at least 44px tall', nt.links.slice(0, 6));
      await p.close();
    }
    {
      const p = await open({...PH, query: '?demo'});
      const k = await p.evaluate(() => { const key = document.getElementById('mapkey'), chip = document.querySelector('#view-columns .chip');
        return {key: key.getBoundingClientRect().top, chip: chip.getBoundingClientRect().top, open: key.open, gap: parseFloat(getComputedStyle(document.querySelector('#view-columns .chips')).rowGap),
          pill: (document.querySelector('.scard.off .addpill') || {getBoundingClientRect: () => ({width: 0})}).getBoundingClientRect().width}; });
      check(k.key < k.chip && k.key < 1000 && !k.open, 'UXL p-F09 393: the key comes before the first chip, folded to one line', k);
      check(k.gap >= 8, 'UXL p-F26 393: chips are 8px apart', k.gap);
      check(k.pill > 20, 'UXL p-F13 393: a + row shows its Add pill', k.pill);
      await tap(p, '#mapkey > summary');
      check(await p.evaluate(() => document.querySelector('#mapkey .legend .li').checkVisibility()), 'UXL p-F09b one tap opens the key');
      // p-F14: the labels button keeps its name; aria-pressed carries the state
      await tap(p, '#labelmode');
      const lb = await p.evaluate(() => [document.getElementById('labelmode').textContent, document.getElementById('labelmode').getAttribute('aria-pressed')]);
      await tap(p, '#labelmode');
      check(lb[0] === 'Full labels' && lb[1] === 'true', 'UXL p-F14 393: with full labels on, the button still reads "Full labels", pressed', lb);
      // p-F06: the open summary folds once the reader scrolls on
      await p.evaluate(() => window.scrollTo(0, 0));
      await tap(p, '#sync-toggle');
      for (let i = 0; i < 8; i++){ await p.evaluate(() => window.scrollBy(0, 120)); await pause(30); }
      const sy = await p.evaluate(() => ({exp: document.getElementById('sync-toggle').getAttribute('aria-expanded'), h: document.getElementById('sync').getBoundingClientRect().height}));
      check(sy.exp === 'false' && sy.h < 100, 'UXL p-F06 393: the summary, opened and then scrolled past, folds back to its one line', sy);
      // p-F25: deep in the map a button brings back the view options
      await p.evaluate(() => window.scrollTo(0, 2500));
      await pause(150);
      const down = await visible(p, '#tocontrols');
      await p.evaluate(() => window.scrollBy(0, -60));
      await pause(150);
      const tc = await rectOf(p, '#tocontrols');
      const shown = await visible(p, '#tocontrols');
      const left = await p.evaluate(() => scrollY);
      await p.touchscreen.tap(tc.l + tc.w / 2, tc.t + tc.h / 2);
      await pause(250);
      const back = await p.evaluate(() => ({header: document.querySelector('header.top').getBoundingClientRect().bottom > 0, focus: !!document.activeElement.closest('header.top .controls'),
        word: document.getElementById('tocontrols').textContent, shown: !document.getElementById('tocontrols').hidden}));
      check(!down && shown && tc.b <= 852 && tc.h >= 44 && back.header && back.focus, 'UXL p-F25 393: the "View options" button stays away while the reader scrolls down, comes back on a scroll up, is 44px tall, and brings the header controls back with focus on them', {down, tc, back});
      const tb = await rectOf(p, '#tocontrols');
      await p.touchscreen.tap(tb.l + tb.w / 2, tb.t + tb.h / 2);
      await pause(250);
      const ret = await p.evaluate(() => ({y: scrollY, shown: !document.getElementById('tocontrols').hidden}));
      check(back.shown && back.word === 'Back to the map' && Math.abs(ret.y - left) <= 2 && !ret.shown, 'UXL p-F25b 393: at the options the same button reads "Back to the map", and a tap returns the reader to the place they left', {back, left, ret});
      await p.evaluate(() => window.scrollBy(0, -60));
      await pause(150);
      const again = await p.evaluate(() => ({word: document.getElementById('tocontrols').textContent, shown: !document.getElementById('tocontrols').hidden}));
      check(again.shown && again.word === 'View options', 'UXL p-F25c 393: back in the map, a scroll up offers "View options" again', again);
      // p-F04, p-F05, p-F18: the sheet holds the page still, keeps Close at hand, traps Tab, and closes with a swipe down
      await tap(p, '#view-columns .chip[data-chip^="agents_md"], #view-columns .chip[data-chip="repo_agents_md"]');
      const ys = await p.evaluate(() => scrollY);
      const t = await p.touchscreen.touchStart(200, 120);
      for (let y = 110; y >= 20; y -= 10) await t.move(200, y);
      await t.end();
      await pause(250);
      const lock = await p.evaluate(() => ({y: scrollY, overflow: getComputedStyle(document.documentElement).overflowY}));
      check(lock.y === ys && lock.overflow === 'hidden', 'UXL p-F04 393: a drag on the dimmed page does not scroll it while the sheet is open', {ys, lock});
      await p.evaluate(() => { document.getElementById('dossier').scrollTop = 400; });
      await settle(p);
      const cl = await p.evaluate(() => { const c = document.querySelector('#dossier .closebtn').getBoundingClientRect(), d = document.getElementById('dossier').getBoundingClientRect(); return {close: c.top, sheet: d.top, h: c.height}; });
      check(cl.close >= cl.sheet && cl.close < cl.sheet + 60 && cl.h >= 44, 'UXL p-F05 393: scrolled 400px into a long sheet, Close is still at its top', cl);
      const inside = [];
      for (let i = 0; i < 14; i++){ await p.keyboard.press('Tab'); inside.push(await p.evaluate(() => document.getElementById('dossier').contains(document.activeElement))); }
      const modal = await p.evaluate(() => ({aria: document.getElementById('dossier').getAttribute('aria-modal'), inert: document.querySelector('.layout').inert}));
      check(inside.every(Boolean) && modal.aria === 'true' && modal.inert, 'UXL p-F18 393: the sheet is modal: Tab stays inside it and the page behind is inert', {inside, modal});
      const hd = await rectOf(p, '#dossier .dhead');
      const sw = await p.touchscreen.touchStart(hd.l + 60, hd.t + 12);
      for (let y = hd.t + 30; y <= hd.t + 200; y += 30) await sw.move(hd.l + 60, y);
      await sw.end();
      await p.waitForFunction(() => document.getElementById('dossier').hidden && !/open=/.test(location.hash), {timeout: 2000}).catch(() => {});
      const gone = await p.evaluate(() => ({hidden: document.getElementById('dossier').hidden, hash: location.hash, y: scrollY, overflow: getComputedStyle(document.documentElement).overflowY, inert: document.querySelector('.layout').inert}));
      check(gone.hidden && !/open=/.test(gone.hash) && gone.y === ys && gone.overflow !== 'hidden' && !gone.inert, 'UXL p-F05b 393: a swipe down on the sheet\'s top closes it, clears it from the address and leaves the page where it was', gone);
      await p.close();
    }
    {
      // p-F11: a faded setup chip keeps a pink outline, unlike an ordinary faded chip
      // the desktop app in WSL was not seen with this setup's shared rules, so their chip is there and faded
      const p = await open({...PH, hash: '#use=win_app_wsl&setup=1'});
      const b = await p.evaluate(() => { const bc = s => { const e = document.querySelector(s); return e && getComputedStyle(e).borderTopColor; }; return [bc('#view-columns .chip.setup.dim'), bc('#view-columns .chip.dim:not(.setup)'), bc('#view-columns .chip.setup:not(.dim)')]; });
      check(!!b[0] && !!b[1] && b[0] !== b[1], 'UXL p-F11 393: a faded setup chip has a pink outline, not the plain faded one', b);
      await p.close();
    }
  }
  // ===== UX-LAYOUT end =====

  // ===== UX-CONSTELLATION begin =====
  // The Constellation usability findings (desktop review at 1920x1080, iPhone review at 393x852), each
  // checked at the size it was reported for. UXC-<finding> names the finding a check covers.
  console.log('\nUXC. Constellation usability');
  {
    const DESK = {width: 1920, height: 1080};
    const CHAT = '#use=ch_standalone.cw_remote_noproj&view=constellation';
    const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    // the drawn extent of the graph: every node and every label box, in canvas pixels
    const extent = page => page.evaluate(() => {
      MM.graph.settle();
      const ns = MM.graph.nodes(), cv = document.getElementById('graph').getBoundingClientRect();
      const xs = ns.flatMap(n => [n.x - n.r, n.x + n.r, n.box.x, n.box.x + n.box.w]), ys = ns.flatMap(n => [n.y - n.r, n.y + n.r, n.box.y, n.box.y + n.box.h]);
      return {W: cv.width, H: cv.height, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), n: ns.length,
        inside: ns.filter(n => n.x >= 0 && n.x <= cv.width && n.y >= 0 && n.y <= cv.height).length};
    });
    // labels: every node has one, no two overlap, none covers another node's dot, all inside the canvas
    const labelAudit = page => page.evaluate(() => {
      MM.graph.settle();
      const ns = MM.graph.nodes(), cv = document.getElementById('graph').getBoundingClientRect(), bad = [];
      const ov = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      ns.forEach((n, i) => {
        if (!n.lines.length || !n.lines.join('').trim() || n.box.w <= 0) bad.push('no label: ' + n.id);
        if (n.box.x < 0 || n.box.y < 0 || n.box.x + n.box.w > cv.width + 0.5 || n.box.y + n.box.h > cv.height + 0.5) bad.push('outside: ' + n.id);
        ns.forEach((m, j) => {
          if (j > i && ov(n.box, m.box)) bad.push('labels overlap: ' + n.id + ' / ' + m.id);
          if (j !== i && ov(n.box, {x: m.x - m.r, y: m.y - m.r, w: 2 * m.r, h: 2 * m.r})) bad.push('label covers a dot: ' + n.id + ' / ' + m.id);
        });
      });
      return {n: ns.length, bad: bad.slice(0, 6)};
    });

    // no line runs through the lane's caption; on a phone none runs through any label or any box's title either.
    // Each line's cubic curve is sampled at 60 points; a label's own line may touch the edge next to its dot.
    const lineAudit = page => page.evaluate(() => {
      MM.graph.settle();
      const ns = MM.graph.nodes(), cap = MM.graph.laneCaption(), heads = MM.graph.regions().map(r => ({x: r.x, y: r.y, w: r.w, h: 26}));
      const at = (c, t) => { const u = 1 - t, f = i => u * u * u * c[i] + 3 * u * u * t * c[i + 2] + 3 * u * t * t * c[i + 4] + t * t * t * c[i + 6]; return [f(0), f(1)]; };
      const inside = (p, b) => p[0] > b.x && p[0] < b.x + b.w && p[1] > b.y && p[1] < b.y + b.h;
      const cs = MM.graph.curves(), bad = [];
      cs.forEach(({id, c}) => {
        const pts = Array.from({length: 61}, (_, i) => at(c, i / 60));
        if (cap && pts.some(p => inside(p, cap))) bad.push(id + ' crosses the caption');
        ns.forEach(n => { if (pts.some(p => inside(p, n.box))) bad.push(id + ' crosses ' + n.id); });
        heads.forEach((b, i) => { if (pts.some(p => inside(p, b))) bad.push(id + ' crosses title ' + i); });
      });
      return {n: cs.length, bad: bad.length, first: bad.slice(0, 5)};
    });
    for (const [st, tag] of [
      [{hash: '#view=constellation&mode=sources&src=your_memory.instructions_for_claude.project_instructions'}, 'three memory sources'],
      [{query: '?demo=setup', hash: '#view=constellation'}, 'the demo picks with the example setup'],
      [{hash: CHAT}, 'two picks'],
    ]){
      const p = await open(Object.assign({...PHONE, touch: true, reduce: true}, st));
      const l = await lineAudit(p);
      check(l.n > 3 && l.bad === 0, `UXC-L1 393x852 ${tag}: none of the ${l.n} lines runs through a label, a box title or the caption`, l);
      await p.close();
    }

    // F03: the settled graph is centered and fills its canvas; zoom keeps nodes in view; Fit to view fits; same picks, same layout
    for (const [size, tag] of [[DESK, '1920x1080'], [PHONE, '393x852']]){
      const p = await open({...size, touch: size === PHONE, hash: CHAT});
      const e = await extent(p);
      const cx = (e.x0 + e.x1) / 2, fillH = (e.y1 - e.y0) / e.H;
      check(Math.abs(cx - e.W / 2) <= e.W * 0.05 && fillH >= 0.7 && e.inside === e.n,
            `UXC-F03a ${tag}: the "I chat on claude.ai" graph is centered across its canvas and fills at least 70% of its height`, {cx: Math.round(cx), W: e.W, fillH: fillH.toFixed(2)});
      await p.click('#zoom-in'); await p.click('#zoom-in');
      const z = await extent(p);
      check(z.inside >= (size === DESK ? Math.ceil(z.n / 2) : 1), `UXC-F03b ${tag}: two zoom-in clicks leave nodes on the canvas`, {inside: z.inside, n: z.n});
      await p.click('#zoom-reset');
      const r = await extent(p);
      const v = await p.evaluate(() => MM.graph.view());
      check(v.k === 1 && r.x0 >= 0 && r.y0 >= 0 && r.x1 <= r.W && r.y1 <= r.H && r.inside === r.n, `UXC-F03c ${tag}: Fit to view shows every node and label again`, {v, r});
      await p.close();
    }
    {
      const a = await open({...DESK, query: '?demo', hash: '#view=constellation'});
      const b = await open({...DESK, query: '?demo', hash: '#view=constellation'});
      const pa = await graphNodes(a), pb = await graphNodes(b);
      const diff = Math.max(...pa.map(n => { const m = pb.find(x => x.id === n.id); return m ? Math.hypot(m.x - n.x, m.y - n.y) : 1e9; }));
      check(pa.length === pb.length && diff < 0.5, 'UXC-F03d 1920x1080: the same picks give the same layout on two loads', {n: pa.length, diff});
      await a.close(); await b.close();
    }

    // F04: on a wide screen the docked panel takes its share of the width and the graph lays out beside it, nothing under
    // the panel; closing it puts every node back. Below 1400px the panel sits over the graph and the view slides instead.
    {
      const p = await open({...DESK, query: '?demo', hash: '#view=constellation'});
      await p.evaluate(() => document.getElementById('graph').scrollIntoView({block: 'center'}));
      const before = await graphNodes(p);
      const right = before.filter(n => n.kind === 'store').sort((a, b) => b.x - a.x)[0];
      const cr = await p.evaluate(() => { const r = document.getElementById('graph').getBoundingClientRect(); return [r.left, r.top]; });
      await p.mouse.click(cr[0] + right.x, cr[1] + right.y);
      await settle(p);
      const mid = await graphNodes(p);
      const d = await p.evaluate(id => { const n = MM.graph.nodes().find(x => x.id === id), cv = document.getElementById('graph').getBoundingClientRect(),
        dr = document.getElementById('dossier').getBoundingClientRect(); return {open: MM.state.open, hitRight: cv.left + n.hit.x + n.hit.w, dossierLeft: dr.left}; }, right.id);
      const beside = await p.evaluate(() => { const cv = document.getElementById('graph').getBoundingClientRect(), dr = document.getElementById('dossier').getBoundingClientRect();
        return {canvasRight: Math.round(cv.right), dossierLeft: Math.round(dr.left), dock: MM.graph.view().dock,
          under: MM.graph.nodes().filter(n => cv.left + Math.max(n.hit.x + n.hit.w, n.box.x + n.box.w) > dr.left).map(n => n.id)}; });
      const order = list => list.filter(n => n.kind !== 'store').sort((a, b) => a.x - b.x).map(n => n.id).join();
      const groups = list => list.filter(n => n.kind === 'store').map(n => n.id + '@' + n.group).sort().join();
      check(d.open === 'node|' + right.id && d.hitRight <= d.dossierLeft && beside.canvasRight <= beside.dossierLeft && beside.under.length === 0 && beside.dock === 0
            && order(mid) === order(before) && groups(mid) === groups(before) && mid.length === before.length,
            'UXC-F04a 1920x1080: with details open the graph lays out beside the docked panel: no node or label under it, the sessions in the same order and every store in the same box', {d, beside});
      await p.keyboard.press('Escape');
      await pause(150);
      const after = await graphNodes(p);
      const moved = Math.max(...before.map(n => { const m = after.find(x => x.id === n.id); return m ? Math.hypot(m.x - n.x, m.y - n.y) : 1e9; }));
      check(moved < 0.5, 'UXC-F04b 1920x1080: closing the details puts every node back where it was', moved);
      await p.focus('#graph');
      await p.keyboard.press('Enter');
      await settle(p);
      await p.keyboard.press('Escape');
      await p.click('#graph-list-toggle'); await settle(p);
      await p.click('#graph-list-toggle'); await settle(p);
      const again = await graphNodes(p);
      const moved2 = Math.max(...before.map(n => { const m = again.find(x => x.id === n.id); return m ? Math.hypot(m.x - n.x, m.y - n.y) : 1e9; }));
      check(moved2 < 0.5, 'UXC-F04c 1920x1080: opening and closing details from the keyboard, then showing the list and the graph again, leave every node where it was', moved2);
      await p.close();
      // a screen too narrow to make room beside the panel: the panel sits over the graph, and the view slides to keep the open node clear
      const q = await open({width: 1366, height: 768, query: '?demo', hash: '#view=constellation'});
      await q.evaluate(() => document.getElementById('graph').scrollIntoView({block: 'center'}));
      const qb = await graphNodes(q);
      const qr = qb.filter(n => n.kind === 'store').sort((a, b) => b.x - a.x)[0];
      const qc = await q.evaluate(() => { const r = document.getElementById('graph').getBoundingClientRect(); return [r.left, r.top]; });
      await q.mouse.click(qc[0] + qr.x, qc[1] + qr.y);
      await settle(q);
      const qm = await graphNodes(q);
      const qd = await q.evaluate(id => { const n = MM.graph.nodes().find(x => x.id === id), cv = document.getElementById('graph').getBoundingClientRect(),
        dr = document.getElementById('dossier').getBoundingClientRect(); return {open: MM.state.open, hitRight: cv.left + n.hit.x + n.hit.w, dossierLeft: dr.left, over: dr.left < cv.right}; }, qr.id);
      const shifts = qm.map(n => { const m = qb.find(x => x.id === n.id); return [Math.round((n.x - m.x) * 10) / 10, Math.round((n.y - m.y) * 10) / 10]; });
      const one = new Set(shifts.map(s => s.join())).size === 1 && shifts[0][1] === 0 && shifts[0][0] < 0;
      check(qd.open === 'node|' + qr.id && qd.over && one && qd.hitRight <= qd.dossierLeft, 'UXC-F04d 1366x768: the panel sits over the graph, and opening details for a node under it slides the whole graph, every node by the same amount, and clears it', {qd, shift: shifts[0], same: one});
      await q.keyboard.press('Escape');
      await pause(150);
      const qa = await graphNodes(q);
      const qmoved = Math.max(...qb.map(n => { const m = qa.find(x => x.id === n.id); return m ? Math.hypot(m.x - n.x, m.y - n.y) : 1e9; }));
      check(qmoved < 0.5, 'UXC-F04e 1366x768: closing the details slides every node back where it was', qmoved);
      await q.close();
    }

    // F05 and F06: every node labelled without overlaps, stores boxed by home, a key above the canvas that names what is drawn
    for (const [q, tag] of [['?demo', 'as shipped'], ['?demo=setup', 'with the example setup']]){
      const p = await open({...DESK, query: q, hash: '#view=constellation'});
      const la = await labelAudit(p);
      check(la.n > 30 && la.bad.length === 0, `UXC-F05a 1920x1080 ${tag}: every one of the ${la.n} nodes has its label, and no label overlaps another label or dot`, la.bad);
      const boxes = await p.evaluate(() => {
        const rs = MM.graph.regions(), ns = MM.graph.nodes().filter(n => n.kind === 'store'), bad = [];
        ns.forEach(n => { const r = rs.find(x => x.id === n.group); if (!r || n.x < r.x || n.x > r.x + r.w || n.y < r.y || n.y > r.y + r.h) bad.push(n.id); });
        return {bad, regions: rs.map(r => r.id + ':' + r.label), labels: rs.every(r => r.label === MM.data.homes[r.id].label)};
      });
      check(boxes.bad.length === 0 && boxes.labels, `UXC-F05b 1920x1080 ${tag}: each store sits in the box for its home, and each box is captioned with that home`, boxes);
      const key = await p.evaluate(() => {
        MM.graph.settle();
        const k = document.getElementById('graph-key'), r = k.getBoundingClientRect(), cv = document.getElementById('graph').getBoundingClientRect();
        const ns = MM.graph.nodes(), ls = MM.graph.links();
        const shapes = new Set(ns.map(n => (n.kind === 'session' ? 'ring' : n.store)));
        const lines = new Set(ls.map(l => (l.kind === 'setup' ? (l.ev === 'inferred' ? 'setup-inferred' : 'setup') : l.kind)));
        const has = sel => !!k.querySelector(sel);
        const homes = [...new Set(ns.filter(n => n.kind === 'store').map(n => n.group))];
        return {top: r.top, bottom: r.bottom, above: r.bottom <= cv.top, vh: innerHeight, missing: [
          ...[...shapes].filter(s => !has('[data-key="' + s + '"]')), ...[...lines].filter(s => !has('[data-key="line-' + s + '"]')),
          ...homes.filter(h => !k.textContent.includes(MM.data.homes[h].label)), ...(has('[data-key="size"]') ? [] : ['size'])],
          extra: [...k.querySelectorAll('[data-key]')].map(e => e.dataset.key).filter(s => !shapes.has(s) && !lines.has(s.replace(/^line-/, '')) && s !== 'size')};
      });
      check(key.above && key.top >= 0 && key.bottom <= key.vh && key.missing.length === 0 && key.extra.length === 0,
            `UXC-F05c 1920x1080 ${tag}: the key sits above the canvas, in the first screen, and names every shape, line and home drawn, and nothing else`, key);
      await p.close();
    }
    {
      const p = await open({...DESK, query: '?demo'});
      const ck = await p.evaluate(() => {
        const k = document.querySelector('#view-columns .legend .homekey');
        const cols = MM.activeCols().map(c => MM.data.homes[c.home].label);
        return {there: !!k, missing: k ? cols.filter(l => !k.textContent.includes(l)) : cols,
          swatches: k ? [...k.querySelectorAll('.kbar')].every(s => getComputedStyle(s).backgroundColor !== 'rgba(0, 0, 0, 0)') : false};
      });
      check(ck.there && ck.missing.length === 0 && ck.swatches, 'UXC-F06 1920x1080: the Columns legend has a color key that names the home of every column shown', ck);
      await p.close();
    }

    // F15: the list takes the graph's place, right under its button, and the button names what it shows next
    {
      const p = await open({...DESK, query: '?demo', hash: '#view=constellation'});
      await p.evaluate(() => document.getElementById('graph-list-toggle').scrollIntoView({block: 'start'}));
      await p.click('#graph-list-toggle');
      const l = await p.evaluate(() => ({text: document.getElementById('graph-list-toggle').textContent, picker: document.getElementById('picker-toggle-label').textContent,
        top: document.querySelector('#graph-list h2').getBoundingClientRect().top, vh: innerHeight, canvas: !!document.getElementById('graph').offsetParent}));
      check(l.text === 'Show as a graph' && l.top > 0 && l.top < l.vh * 0.5 && !l.canvas && l.text !== l.picker,
            'UXC-F15 1920x1080: "Show as a list" puts the list where the graph was, in view, and the button then reads "Show as a graph"', l);
      await p.close();
    }

    // F20: the empty Constellation shows no canvas or controls, the ghost labels are readable, and the picker counts once
    {
      const p = await open({...DESK, hash: '#view=constellation'});
      const em = await p.evaluate(() => {
        const lum = c => { const v = c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
        const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
        const bg = getComputedStyle(document.getElementById('empty')).backgroundColor;
        const shown = s => { const el = document.querySelector(s); return !!el && el.getClientRects().length > 0; };
        return {canvas: shown('#graph'), zoom: shown('#zoom-in'), key: shown('#graph-key'), list: shown('#graph-list-toggle'),
          ghost: Math.min(...[...document.querySelectorAll('.ghost .gs, .ghost .gb')].map(e => ratio(getComputedStyle(e).color, bg))),
          counts: [document.getElementById('selcount').textContent, document.getElementById('picker-summary').textContent]};
      });
      check(!em.canvas && !em.zoom && !em.key && !em.list, 'UXC-F20a 1920x1080: with nothing picked the Constellation shows no empty canvas, zoom buttons or key', em);
      check(em.ghost >= 4.5, 'UXC-F20b 1920x1080: the sample headings in the empty map are at least 4.5:1', em.ghost.toFixed(2));
      check(em.counts[0] === '' && em.counts[1] === 'nothing picked yet', 'UXC-F20c 1920x1080: with nothing picked the picker says so once, not also "0 picked"', em.counts);
      await p.close();
    }

    // iPhone F07: a swipe that starts on the graph scrolls the page and leaves the graph alone
    {
      const p = await open({...PHONE, touch: true, query: '?demo', hash: '#view=constellation'});
      await p.evaluate(() => { document.getElementById('graph').scrollIntoView({block: 'start'}); window.scrollBy(0, -100); });
      await pause(100);
      const y0 = await p.evaluate(() => scrollY);
      const pt = await p.evaluate(() => { const r = document.getElementById('graph').getBoundingClientRect(); return [r.left + r.width / 2, r.top + 260]; });
      await p.touchscreen.touchStart(pt[0], pt[1]);
      for (let i = 1; i <= 10; i++){ await p.touchscreen.touchMove(pt[0], pt[1] - i * 30); await pause(16); }
      await p.touchscreen.touchEnd();
      await pause(400);
      const sw = await p.evaluate(() => ({y: scrollY, view: MM.graph.view(), ta: getComputedStyle(document.getElementById('graph')).touchAction, open: MM.state.open}));
      check(sw.ta === 'pan-y' && sw.y - y0 > 150 && sw.view.x === 0 && sw.view.y === 0 && !sw.open,
            'UXC-F07 393x852: a one-finger swipe on the graph scrolls the page; the graph neither pans nor opens a node', {y0, ...sw});
      await p.close();
    }

    // iPhone F08: every node labelled without overlaps, 44px tap targets that do not overlap, cut labels end in an ellipsis
    for (const [st, tag] of [[{q: '?demo'}, 'the demo picks'], [{q: '?demo=setup'}, 'the demo picks with the example setup'], [{all: true}, 'everything picked, Full labels']]){
      const p = await open({...PHONE, touch: true, reduce: true, query: st.q || '', hash: '#view=constellation'});
      if (st.all) await setState(p, {picks: PICK_IDS, setup: true, full: true, view: 'constellation'});
      const la = await labelAudit(p);
      check(la.n > 30 && la.bad.length === 0, `UXC-F08a 393x852 ${tag}: all ${la.n} nodes are labelled and no label overlaps another label or dot`, la.bad);
      const t = await p.evaluate(() => {
        const ns = MM.graph.nodes(), bad = [];
        const ov = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
        ns.forEach((n, i) => {
          if (n.hit.w < 44 || n.hit.h < 44) bad.push('small: ' + n.id + ' ' + Math.round(n.hit.w) + 'x' + Math.round(n.hit.h));
          ns.forEach((m, j) => { if (j > i && ov(n.hit, m.hit)) bad.push('targets overlap: ' + n.id + ' / ' + m.id); });
        });
        const bare = x => x.replace(/ /g, '');
        const cut = ns.filter(n => bare(n.lines.join('')) !== bare(n.label) && !n.lines[n.lines.length - 1].endsWith('…')).map(n => n.id);
        return {bad: bad.slice(0, 6), cut};
      });
      check(t.bad.length === 0, `UXC-F08b 393x852 ${tag}: every node's tap target is at least 44x44 and no two overlap`, t.bad);
      check(t.cut.length === 0, `UXC-F08c 393x852 ${tag}: a label that does not fit ends in an ellipsis`, t.cut);
      await p.close();
    }

    // iPhone F12: the list and the session sheet draw a store like its chip in the Columns view
    {
      const p = await open({...PHONE, touch: true, reduce: true, query: '?demo=setup'});
      const chip = await p.evaluate(() => { const out = {}; ['seen', 'doc', 'setup'].forEach(k => { const c = document.querySelector('#view-columns .chip.' + k + ':not(.dim):not(.mixed)');
        if (c) { const s = getComputedStyle(c); out[k] = [s.backgroundColor, s.borderTopColor, s.borderTopStyle, s.color].join(' '); } }); return out; });
      await p.click('[data-view="constellation"]');
      const look = sel => p.evaluate(s => { const out = {}; ['seen', 'doc', 'setup'].forEach(k => { const c = document.querySelector(s + ' .clink.k-' + k);
        if (c) { const st = getComputedStyle(c); out[k] = [st.backgroundColor, st.borderTopColor, st.borderTopStyle, st.color].join(' '); } }); return out; }, sel);
      const list = await look('#graph-list');
      const sheetFor = await p.evaluate(() => document.querySelector('#graph-list li[data-node] button').dataset.target);
      await p.evaluate(t => MM.openDossier(t), sheetFor);
      const sheet = await look('#dossier');
      const same = o => ['seen', 'doc', 'setup'].filter(k => o[k]).every(k => o[k] === chip[k]) && Object.keys(o).length > 0;
      check(Object.keys(chip).length === 3 && same(list) && same(sheet), 'UXC-F12 393x852: a store in the list and in a session’s sheet looks like its chip: teal seen, dashed documented, pink setup', {chip, list, sheet});
      await p.close();
    }

    // iPhone F23: the home tints, read from the page, as the palette validator's gates: color, not gray; apart for full color vision
    // in the Columns order; at least 3:1 on the paper; the Mac and your-account tints, and the sandbox and documented gray, far apart
    {
      const p = await open({...PHONE, touch: true});
      const pal = await p.evaluate(() => {
        const v = n => getComputedStyle(document.documentElement).getPropertyValue('--' + n).trim();
        const lin = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        const lab = h => { const [r, g, b] = lin(h);
          const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
          return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s]; };
        const dE = (a, b) => { const x = lab(a), y = lab(b); return 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
        const lum = h => { const [r, g, b] = lin(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const order = ['acct', 'plum', 'duet', 'web', 'wsl', 'win', 'mac', 'amber'], hex = order.map(v), paper = v('paper');
        return {hex, chroma: Math.min(...hex.map(h => { const [, a, b] = lab(h); return Math.hypot(a, b); })),
          adjacent: Math.min(...hex.slice(1).map((h, i) => dE(h, hex[i]))), contrast: Math.min(...hex.map(h => (lum(paper) + 0.05) / (lum(h) + 0.05))),
          macAcct: dE(v('mac'), v('acct')), webDoc: dE(v('web'), v('doc'))};
      });
      check(pal.chroma >= 0.1 && pal.adjacent >= 15 && pal.contrast >= 3 && pal.macAcct >= 15,
            'UXC-F23 393x852: every home tint is a color (OKLCH chroma at least 0.10, so the sandbox is no longer a gray), Columns neighbors are at least 15 OKLab ΔE apart, each is 3:1 on the paper, and Mac is far from your account',
            {chroma: pal.chroma.toFixed(3), adjacent: pal.adjacent.toFixed(1), contrast: pal.contrast.toFixed(2), macAcct: pal.macAcct.toFixed(1), webDoc: pal.webDoc.toFixed(1)});
      await p.close();
    }

    // iPhone F28: the canvas is drawn at the phone's full 3x density
    {
      const p = await open({...PHONE, touch: true, query: '?demo', hash: '#view=constellation'});
      await p.setViewport({...PHONE, isMobile: true, hasTouch: true, deviceScaleFactor: 3});
      await p.evaluate(() => MM.graph.resize());
      const d = await p.evaluate(() => { const c = document.getElementById('graph'); return {px: c.width, css: c.getBoundingClientRect().width, dpr: devicePixelRatio}; });
      check(d.dpr === 3 && Math.abs(d.px - 3 * d.css) <= 1, 'UXC-F28 393x852 at 3x: the graph canvas has three device pixels per CSS pixel', d);
      await p.close();
    }
  }
  // ===== UX-CONSTELLATION end =====

  // ===== UX2: the second usability review, at 1920x1080 and iPhone 393x852 =====
  {
    const WIDE = {width: 1920, height: 1080}, IPHONE = {width: 393, height: 852, touch: true};
    // the first screen holds the map itself
    let p = await open({...WIDE, query: '?demo'});
    const firstCols = await p.evaluate(() => ({chip: Math.round(document.querySelector('#view-columns .chip').getBoundingClientRect().top), vh: innerHeight, y: scrollY}));
    check(firstCols.y === 0 && firstCols.chip < firstCols.vh, 'UX2-F4a 1920x1080: the Columns view has its first chips on the first screen', firstCols);
    // the tick on a picked row is in the text color, as the key shows it, at a readable size
    const tick = await p.evaluate(() => { const t = getComputedStyle(document.querySelector('#view-columns .scard.on .ck')); return {color: t.color, body: getComputedStyle(document.body).color, size: parseFloat(t.fontSize)}; });
    check(tick.color === tick.body && tick.size >= 12, 'UX2-F16 the tick on a picked session is drawn in the text color at 12px or more', tick);
    // a pressed toggle looks pressed
    const before = await p.evaluate(() => getComputedStyle(document.getElementById('labelmode')).backgroundColor);
    await p.click('#labelmode');
    const pressed = await p.evaluate(() => ({bg: getComputedStyle(document.getElementById('labelmode')).backgroundColor, aria: document.getElementById('labelmode').getAttribute('aria-pressed')}));
    await p.click('#labelmode');
    check(pressed.aria === 'true' && pressed.bg !== before, 'UX2-F13 "Full labels" changes its look when it is on', {before, pressed});
    // no place name points at a computer nobody has named
    const keyText = await p.evaluate(() => document.getElementById('mapkey').textContent + ' ' + [...document.querySelectorAll('#sync .sv, .tops .st')].map(e => e.textContent).join(' '));
    check(!/that computer/.test(keyText) && !/that computer/.test(Object.values(MODEL.homes).map(h => h.label + ' ' + h.short).join(' ') + Object.values(MODEL.stores).map(s => s.brief).join(' ')),
          'UX2-F10 no place or store is named after "that computer": each name stands alone');
    await p.close();
    p = await open({...WIDE, query: '?demo', hash: '#view=constellation'});
    const firstGraph = await p.evaluate(() => ({bottom: Math.round(document.getElementById('graph-wrap').getBoundingClientRect().bottom), vh: innerHeight, y: scrollY}));
    check(firstGraph.y === 0 && firstGraph.bottom <= firstGraph.vh, 'UX2-F4b 1920x1080: the whole Constellation is on the first screen', firstGraph);
    // the folded list is still there for a screen reader, and is no Tab stop
    const folded = await p.evaluate(() => { const bs = [...document.querySelectorAll('#graph-list button')]; return {n: bs.length, tab: bs.filter(b => b.tabIndex >= 0).length}; });
    await p.focus('#graph');
    await p.keyboard.press('Tab');
    const after = await p.evaluate(() => !!document.activeElement.closest('#graph-list'));
    await p.click('#graph-list-toggle');
    const listed = await p.evaluate(() => [...document.querySelectorAll('#graph-list button')].filter(b => b.tabIndex >= 0).length);
    await p.click('#graph-list-toggle');
    const refolded = await p.evaluate(() => [...document.querySelectorAll('#graph-list button')].filter(b => b.tabIndex >= 0).length);
    check(folded.n > 20 && folded.tab === 0 && !after && listed === folded.n && refolded === 0,
          'UX2-F3 the Constellation’s folded list takes no Tab stop (Tab from the graph does not land in it), and every row is a Tab stop once the list is shown', {folded, after, listed, refolded});
    await p.close();
    // a session's details name the groups of real sessions in plain words, each ahead of its id
    p = await open({...WIDE, hash: '#use=win_cli_wsl&open=card:wsl_cli'});
    const groups = await p.evaluate(() => [...document.querySelectorAll('#dossier [data-card-groups] li')].map(li => [(li.querySelector('.who') || {textContent: ''}).textContent.trim(), li.querySelector('code').textContent]));
    const card = MODEL.columns.list.flatMap(c => c.cards).find(k => k.id === 'wsl_cli');
    check(groups.length === card.observed.length && groups.every(([who, id]) => who.length > 5 && card.observed.includes(id)),
          'UX2-F8 a session’s details give each group of real sessions a plain name ahead of its id in the data', groups);
    await p.close();
    // the example setup is described without the author's shorthand
    p = await open({...WIDE, query: '?demo=setup', hash: '#open=setup:fleet_guidance'});
    const setupText = await p.evaluate(() => document.getElementById('dossier').textContent);
    check(/The author tests each piece/.test(setupText) && !/A separate system/.test(setupText) && /one file of rules/.test(setupText), 'UX2-F15 a setup item’s details say what the piece is in plain words', setupText.slice(0, 200));
    await p.close();
    // phone: the Show menu keeps its label, and the folded key still says what solid and dashed mean
    p = await open({...IPHONE, query: '?demo'});
    const ph = await p.evaluate(() => { const l = document.querySelector('.scopelbl').getBoundingClientRect(), k = document.getElementById('mapkey'), h = k.querySelector('.keyhint'), s = k.querySelector('summary').getBoundingClientRect();
      return {label: document.querySelector('.scopelbl').textContent, w: Math.round(l.width), h: Math.round(l.height), open: k.open, hint: h.checkVisibility() ? h.textContent : '', sumH: Math.round(s.height), wide: document.documentElement.scrollWidth}; });
    check(ph.label === 'Show' && ph.w > 20 && ph.h > 10, 'UX2-F9 393: the Show menu has its label beside it', ph);
    check(!ph.open && /seen/.test(ph.hint) && /documented, not seen yet/.test(ph.hint) && ph.sumH <= 48 && ph.wide <= 393, 'UX2-F14 393: the folded key still says what a solid and a dashed chip mean, on one line', ph);
    await p.evaluate(() => document.querySelector('#mapkey > summary').click());
    const hintOpen = await p.evaluate(() => document.querySelector('#mapkey .keyhint').checkVisibility());
    check(!hintOpen, 'UX2-F14b the hint gives way to the full key once the key is open');
    await p.close();
  }
  // ===== UX2 end =====

  // ===== REV: the independent pre-merge review =====
  {
    // an id in the address that names something every object inherits finds nothing, and the page still starts
    const NAMES = /constructor|toString|__proto__|hasOwnProperty|valueOf/;
    for (const hash of ['#use=mac_cli&open=card:constructor', '#use=mac_cli&open=chip:toString:toString', '#use=mac_cli&open=chip:mac:constructor',
      '#use=mac_cli&open=node:constructor@toString', '#use=mac_cli&open=top:__proto__', '#use=__proto__.constructor.mac_cli',
      '#mode=sources&open=card:constructor', '#mode=sources&src=constructor.agents_md&open=source:hasOwnProperty', '#mode=sources&src=agents_md&open=chip:constructor:valueOf']) {
      const before = pageErrors.length;
      let st = null;
      try {
        const p = await open({width: 1920, height: 1080, hash});
        st = await p.evaluate(() => ({ready: document.body.dataset.ready, open: !document.querySelector('#dossier').hidden, hash: location.hash}));
        await p.close();
      } catch (e) {
        st = {error: String(e.message || e)};
      }
      check(st.ready === '1' && !st.open && pageErrors.length === before && !NAMES.test(st.hash),
        'REV-1 ' + hash + ': the page starts, opens nothing and drops the name from its address', {st, errors: pageErrors.slice(before)});
    }
  }
  {
    // details opened on a phone-sized screen stop being a modal sheet when the screen widens, and become one again when it narrows
    const p = await open({width: 393, height: 852, hash: '#use=mac_cli'});
    await p.evaluate(() => document.querySelector('#view-columns [data-target^="chip|"]').click());
    const sheet = () => p.evaluate(() => ({open: !document.querySelector('#dossier').hidden, modal: document.querySelector('#dossier').getAttribute('aria-modal'),
      scrim: !document.querySelector('#scrim').hidden, inert: document.querySelector('body > .layout').inert,
      lock: document.documentElement.classList.contains('sheet-lock')}));
    const a = await sheet();
    await p.setViewport({width: 1300, height: 852, deviceScaleFactor: 1});
    await p.waitForFunction(() => !document.querySelector('body > .layout').inert, {timeout: 3000}).catch(e => failures.push('REV-2 wait (wide): ' + e.message));
    const b = await sheet();
    await p.setViewport({width: 393, height: 852, deviceScaleFactor: 1});
    await p.waitForFunction(() => document.querySelector('body > .layout').inert, {timeout: 3000}).catch(e => failures.push('REV-2 wait (narrow): ' + e.message));
    const c = await sheet();
    check(a.open && a.modal === 'true' && a.scrim && a.inert && a.lock, 'REV-2a 393: the details open as a modal sheet', a);
    check(b.open && b.modal === null && !b.scrim && !b.inert && !b.lock, 'REV-2b widened to 1300: the panel docks and no longer blocks the page behind it', b);
    check(c.open && c.modal === 'true' && c.scrim && c.inert && c.lock, 'REV-2c narrowed again: the details are a modal sheet again', c);
    await p.close();
  }
  {
    // the repo box and the chips above it say the same thing about writes, in both views
    for (const [use, setup] of [['win_cli_wsl.code_web', false], ['win_cli_wsl.code_web', true], ['mac_cli', false], ['mac_cli', true]]){
      const p = await open({width: 1440, height: 900, hash: '#use=' + use + (setup ? '&setup=1' : '')});
      const r = await p.evaluate(items => {
        const parts = document.querySelector('.rt').textContent.replace(/^[^:]*:/, '').split('·').map(x => /✎/.test(x));
        const chips = [...document.querySelectorAll('#view-columns .chip')];
        return items.map((it, i) => ({label: it.label, box: parts[i], chips: chips.some(c => it.chips.includes(c.dataset.chip) && c.dataset.writes === '1')}));
      }, MODEL.columns.repo.items);
      check(r.length === MODEL.columns.repo.items.length && r.every(x => x.box === x.chips), `REV-3 ${use} ${setup ? 'example setup' : 'as shipped'}: the repo box marks ✎ exactly where a chip on the map does`, r);
      await p.close();
    }
  }
  {
    // the keyboard and leftovers: nothing stale after a step back, and focus never falls to the page's body
    const p = await open({width: 1440, height: 900, hash: '#use=win_cli_wsl'});
    const at = () => p.evaluate(() => { const a = document.activeElement; return {tag: a.tagName, pick: a.dataset.pick || '', add: a.dataset.addpick || '', target: a.dataset.target || ''}; });
    const back = async () => { const h = await hashOf(p); await p.goBack(); await p.waitForFunction(x => location.hash !== x, {timeout: 3000}, h); };
    const row = await p.evaluate(() => { const b = document.querySelector('#view-columns [data-addpick]'); b.click(); return b.dataset.addpick; });
    const toast = () => p.evaluate(() => document.getElementById('toast').textContent);
    const shown = await toast();
    await back();
    check(/Undo/.test(shown) && await toast() === '', 'REV-4a Back takes the "Added to your picks" note and its Undo away', shown);
    await p.evaluate(r => document.querySelector('#view-columns [data-addpick="' + r + '"]').click(), row);
    await p.focus('#toast-undo'); await p.keyboard.press('Enter');
    const u = await at();
    check(u.add === row, 'REV-4b Undo puts the keyboard on the row it took back', u);
    await p.evaluate(() => { const c = document.querySelector('#view-columns .chip'); c.focus(); c.click(); });
    const t = await p.evaluate(() => MM.state.open);
    await back();
    const b = await at();
    check(!!t && b.target === t, 'REV-4c Back from open details puts the keyboard on what opened them', {t, b});
    await p.evaluate(() => { Object.defineProperty(navigator, 'clipboard', {configurable: true, value: undefined}); document.getElementById('copylink').click(); });
    const box = () => p.evaluate(() => !document.getElementById('linkbox').hidden);
    const before = await box();
    await p.evaluate(() => document.querySelector('[data-setup="1"]').click());
    check(before && !(await box()), 'REV-4d a change to the map takes away the box with the old link');
    await p.evaluate(() => { const c = document.getElementById('clearall'); c.focus(); c.click(); });
    const c = await at();
    check(c.pick !== '' || c.tag === 'SUMMARY', 'REV-4e Clear all puts the keyboard on the first row to pick', c);
    await p.close();
  }
  {
    // in the graph view, Back after following a link inside the details returns to the graph, not to the screen-reader list
    const p = await open({width: 1440, height: 900, hash: '#use=ch_standalone&view=constellation'});
    await p.focus('#graph'); await p.keyboard.press('Enter');
    await p.evaluate(() => { const b = document.querySelector('#dossier-body [data-target]'); b.focus(); b.click(); });
    await p.goBack(); await p.waitForFunction(() => document.getElementById('dossier').hidden, {timeout: 3000});
    const id = await p.evaluate(() => document.activeElement.id);
    check(id === 'graph', 'REV-4f Back from details opened inside other details returns the keyboard to the graph', id);
    await p.close();
  }
  {
    // on the graph: the right button opens nothing, full labels are never cut, and the arrow keys keep their node on screen
    const p = await open({width: 1440, height: 900, query: '?demo', hash: '#view=constellation'});
    const spot = await p.evaluate(() => { document.getElementById('graph').scrollIntoView({block: 'start'}); MM.graph.settle(); const n = MM.graph.nodes()[0], r = document.getElementById('graph').getBoundingClientRect(); return [r.left + n.x, r.top + n.y]; });
    await p.mouse.click(spot[0], spot[1], {button: 'right'});
    const right = await p.evaluate(() => MM.state.open);
    await p.mouse.click(spot[0], spot[1]);
    const left = await p.evaluate(() => MM.state.open);
    check(!right && !!left, 'REV-5a a right click on the graph opens no details; a click does', {right, left});
    await p.close();
    for (const size of [{width: 1440, height: 900}, {width: 393, height: 852}]){
      const q = await open({...size, reduce: true, query: '?demo=setup', hash: '#view=constellation&labels=full'});
      const cut = await q.evaluate(() => { MM.graph.settle(); return MM.graph.nodes().filter(n => n.lines.join('').replace(/ /g, '') !== n.label.replace(/ /g, '')).map(n => n.id); });
      check(cut.length === 0, `REV-5b ${size.width}: with full labels on, no label in the graph is cut`, cut.slice(0, 5));
      await q.focus('#graph');
      const off = [];
      for (const key of ['End', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'Home', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown']){
        await q.keyboard.press(key);
        const s = await q.evaluate(() => { const id = MM.graph.focused(), n = MM.graph.nodes().find(x => x.id === id), top = document.getElementById('graph').getBoundingClientRect().top;
          return {id, y: Math.round(top + n.y), h: innerHeight}; });
        if (s.y < 0 || s.y > s.h) off.push(key + ' ' + s.id + ' ' + s.y);
      }
      check(off.length === 0, `REV-5c ${size.width}: moving through the graph with the keyboard keeps the focused node on screen`, off);
      await q.close();
    }
  }
  // ===== REV end =====

  const EXPECTED_NOISE = /clipboard write refused/;
  const noise = consoleNoise.filter(t => !EXPECTED_NOISE.test(t));
  check(external.length === 0, 'Z1 no request left the page (only file:, data: and this test’s own local server)', external.slice(0, 5));
  check(pageErrors.length === 0, 'Z2 no page errors', pageErrors.slice(0, 5));
  check(noise.length === 0, 'Z3 no console errors or warnings', noise.slice(0, 5));

  await browser.close();
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length){ console.log('FAILED:', failures.join(' | ')); process.exit(1); }
})().catch(e => { console.error('HARNESS ERROR:', e.stack || e.message); process.exit(1); });
