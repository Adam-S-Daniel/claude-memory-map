// End-to-end tests for the map page (index.html): the two views, the one shared picker, the setup
// toggle, keyboard access, the constellation's DOM equivalent, chip evidence, phone layouts and the
// no-network guarantee. Same browser discovery and check() harness as tests_picker.js.
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const os = require('os');
const TARGET = 'file://' + path.resolve(__dirname, '../index.html');
const ROOT = path.resolve(__dirname, '..');
const MODEL = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/model.json'), 'utf8'));
const OBSERVED = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/observed-memory.json'), 'utf8'));

// Browser launch resolution (as tests_picker.js).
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

let failures = [], passes = 0;
function check(cond, name, detail){
  if (cond) { passes++; console.log('  PASS', name); }
  else { failures.push(name); console.log('  FAIL', name + (detail !== undefined ? '  -> ' + JSON.stringify(detail) : '')); }
}

// ---------- model-side helpers ----------
const PICK_IDS = MODEL.picker.groups.flatMap(g => g.rows.filter(r => r.id).map(r => r.id));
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
// a store kept by 4+ picked sessions but not by all of them: the sync summary must truncate its names
function truncationCase(){
  const sessions = MODEL.sessions.filter(s => s.stores.some(st => MODEL.scope[st]));
  const counts = {};
  sessions.forEach(s => s.stores.forEach(st => (counts[st] = counts[st] || []).push(s)));
  for (const [store, has] of Object.entries(counts)){
    if (has.length < 4) continue;
    const without = sessions.find(s => !s.stores.includes(store));
    if (!without) continue;
    const chosen = has.slice(0, 4).concat([without]);
    const picks = chosen.map(s => (s.picks || [s.id])[0]);
    // the picks may light other sessions too; the page names every session in model order
    const lit = MODEL.sessions.filter(s => (s.picks || [s.id]).some(p => picks.includes(p)));
    const names = lit.filter(s => s.stores.includes(store)).map(s => s.name);
    if (lit.every(s => s.stores.includes(store))) continue;
    return {store, picks, names};
  }
  return null;
}

(async () => {
  const opts = launchOptions();
  console.log(`Browser: ${path.basename(opts.executablePath)}  headless=${opts.headless}`);
  const browser = await puppeteer.launch(opts);
  const external = [], pageErrors = [];

  async function open({width = 1280, height = 900, query = '', hash = '', touch = false, reduce = false} = {}){
    const page = await browser.newPage();
    await page.setViewport({width, height, isMobile: touch, hasTouch: touch, deviceScaleFactor: 1});
    if (reduce) await page.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
    page.on('request', r => { if (!/^(file|data|about|blob):/.test(r.url())) external.push(r.url()); });
    page.on('pageerror', e => pageErrors.push(String(e.message || e)));
    await page.goto(TARGET + query + hash, {waitUntil: 'load'});
    await page.waitForFunction(() => document.body.dataset.ready === '1', {timeout: 10000});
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
  const graphNodes = page => page.evaluate(() => { MM.graph.settle(); return MM.graph.nodes(); });
  const settle = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const pause = ms => new Promise(r => setTimeout(r, ms));
  // no sideways scroll, and every visible control at least 44px tall and wide (inline text links excepted)
  const phoneAudit = page => page.evaluate(() => {
    const vw = window.innerWidth;
    const overflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - vw;
    const small = [];
    document.querySelectorAll('button, a[href], summary, select, label.prow, canvas, [role="button"]').forEach(el => {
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
    check(st.view === 'columns' && st.cols && !st.con && st.aria === 'true' && st.hash === '', 'A1 Columns is the default view, with no hash', st);
    await p.click('[data-view="constellation"]');
    const s2 = await p.evaluate(() => ({hash: location.hash, view: document.body.dataset.view,
      con: !document.getElementById('view-constellation').hidden, cols: !document.getElementById('view-columns').hidden}));
    check(s2.hash === '#view=constellation' && s2.view === 'constellation' && s2.con && !s2.cols, 'A2 switching to Constellation shows it and writes #view=constellation', s2);
    await p.click('[data-view="columns"]');
    const s3 = await p.evaluate(() => ({hash: location.hash, view: document.body.dataset.view}));
    check(s3.view === 'columns' && s3.hash === '', 'A3 switching back to Columns clears the view from the hash', s3);
    await p.close();
    const q = await open({hash: '#view=constellation', query: '?demo'});
    const s4 = await q.evaluate(() => ({view: document.body.dataset.view, nodes: MM.graph.nodes().length,
      aria: document.querySelector('[data-view="constellation"]').getAttribute('aria-checked')}));
    check(s4.view === 'constellation' && s4.aria === 'true' && s4.nodes > 0, 'A4 loading #view=constellation opens the Constellation with its nodes drawn', s4);
    await q.evaluate(() => { location.hash = 'view=columns'; });
    await q.waitForFunction(() => document.body.dataset.view === 'columns');
    check(true, 'A5 a hash change switches the view');
    await q.close();
    const r = await open({hash: '#view=nonsense'});
    check(await r.evaluate(() => document.body.dataset.view) === 'columns', 'A6 an unknown view in the hash falls back to Columns');
    await r.close();
  }

  // ================= B. one picker shared by both views =================
  console.log('\nB. One picker');
  {
    const p = await open();
    const dom = await p.evaluate(() => ({
      pickers: document.querySelectorAll('#picker').length,
      boxes: [...document.querySelectorAll('input[type="checkbox"]')].map(i => i.id),
      pickBoxes: document.querySelectorAll('input[data-pick]').length,
      heads: [...document.querySelectorAll('h1,h2,h3,h4')].filter(h => /ways do you use Claude/i.test(h.textContent)).length,
      tray: document.querySelectorAll('.tray, .chiptray, [data-tray], #tray').length,
    }));
    check(dom.pickers === 1 && dom.tray === 0 && dom.heads === 1, 'B1 exactly one picker, one heading, no chip tray', dom);
    check(dom.boxes.length === PICK_IDS.length && dom.pickBoxes === PICK_IDS.length
          && new Set(dom.boxes).size === dom.boxes.length && PICK_IDS.every(id => dom.boxes.includes(id)),
          'B2 one set of checkboxes: every model picker id once, nothing else', {n: dom.boxes.length, want: PICK_IDS.length});
    check(['subagents', 'win_app_rc_wsl', 'rc_phone', 'pj_thread_local'].every(id => !dom.boxes.includes(id))
          && ['duet', 'remote_control', 'pj_thread_local_wsl', 'pj_thread_local_win', 'wsl_scripted', 'routines'].every(id => dom.boxes.includes(id)),
          'B3 decision 10 rows: no subagents/RC-per-device/one-thread boxes; duet, remote_control, the two thread rows, scripted and routines present');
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
    const classic = await p.evaluate(() => document.querySelector('[data-row="ch_project"]').textContent);
    check(/stage/i.test(classic), 'B5 "Classic project chats" carries the stages note', classic);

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
    const duet = await p.evaluate(() => ['proj_duet_chat', 'proj_duet_own'].map(c => !!document.querySelector('.scard.on[data-card="' + c + '"]')));
    check(duet.every(Boolean), 'B9 one duet box lights both Duet cards', duet);
    await setPick(p, 'duet', false);
    await setPick(p, 'win_cli_native', true);
    const sub = await p.evaluate(() => ({win: !!document.querySelector('.scard.on[data-card="win_subagents"]'), wsl: !!document.querySelector('[data-card="wsl_subagents"]')}));
    check(sub.win && !sub.wsl, 'B10 the subagents card shows when a Code box for that side is picked, and only there', sub);
    await setPick(p, 'win_cli_native', false);
    await setPick(p, 'remote_control', true);
    const hint1 = await p.evaluate(() => document.getElementById('hints').textContent.trim());
    await setPick(p, 'win_cli_wsl', true);
    const hint2 = await p.evaluate(() => document.getElementById('hints').textContent.trim());
    check(hint1.length > 0 && hint2 === '', 'B11 Remote Control without a computer-side Code box shows a hint, which goes once one is picked', {hint1, hint2});

    // the picker folds into a rail once the reader turns to the map (desktop)
    await p.evaluate(() => { if (document.getElementById('picker-body').hidden) document.getElementById('picker-toggle').click(); });
    const box = await p.evaluate(() => { const r = document.getElementById('main').getBoundingClientRect(); return [r.left + 40, r.top + 40]; });
    await p.mouse.click(box[0], box[1]);
    const rail = await p.evaluate(() => ({exp: document.getElementById('picker-toggle').getAttribute('aria-expanded'),
      hidden: document.getElementById('picker-body').hidden, w: document.getElementById('picker').getBoundingClientRect().width}));
    check(rail.exp === 'false' && rail.hidden && rail.w < 120, 'B12 with picks, the picker collapses to a rail (aria-expanded=false)', rail);
    await p.click('#picker-toggle');
    check(await p.evaluate(() => document.getElementById('picker-toggle').getAttribute('aria-expanded') === 'true' && !document.getElementById('picker-body').hidden),
          'B13 the rail button opens the picker again');

    // scope lens: rows that remember nothing in this scope are disabled, a checked one stays operable
    await p.select('#scope', 'both');
    await setPick(p, 'code_web', true);
    await p.select('#scope', 'across');
    const sc = await p.evaluate(() => ({cw: document.getElementById('code_web').disabled, checked: document.getElementById('code_web').checked,
      routines: document.getElementById('routines').disabled, note: document.querySelector('[data-scopenote="routines"]').textContent}));
    check(!sc.cw && sc.checked && sc.routines && /nothing/.test(sc.note), 'B14 scope "across" disables rows that remember nothing across, with a note; a checked row stays operable', sc);
    await p.select('#scope', 'both');
    check(await p.evaluate(() => !document.getElementById('routines').disabled), 'B15 scope "both" enables every row again');
    await p.close();
  }

  // ================= C. setup toggle shared across views =================
  console.log('\nC. Setup toggle');
  {
    const p = await open({query: '?demo', reduce: true});
    const off = await p.evaluate(() => ({body: document.body.dataset.setup, setupChips: document.querySelectorAll('.chip.setup').length,
      row: document.getElementById('setuprow').hidden, aria: document.querySelector('[data-setup="0"]').getAttribute('aria-checked')}));
    check(off.body === 'off' && off.setupChips === 0 && off.row && off.aria === 'true', 'C1 "Claude as shipped" is the default: no pink chips, no setup row', off);
    await p.click('[data-setup="1"]');
    const on = await p.evaluate(() => ({setupChips: document.querySelectorAll('.chip.setup').length, row: !document.getElementById('setuprow').hidden,
      gear: [...document.querySelectorAll('.chip.setup')].every(c => c.textContent.includes('⚙'))}));
    check(on.setupChips > 0 && on.row && on.gear, 'C2 "With my setup" adds pink ⚙ chips and the setup row in Columns', on);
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
    await p.keyboard.press(' ');
    check(await p.evaluate(() => !document.getElementById('dossier').hidden), 'D6 Space also opens the dossier');
    await p.keyboard.press('Escape');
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
        linkIds: links.map(l => l.id).sort().join(), listIds: linkRows.map(li => li.dataset.link).sort().join()};
    });
    const tag = setup ? ' (with setup)' : '';
    check(r.sessions.length > 0 && r.sessions.join() === r.rows.join(), 'E1 the list has one row per session node' + tag, {s: r.sessions.length, rows: r.rows.length});
    check(r.links === r.linkRows && r.linkIds === r.listIds, 'E2 the list has one row per link, the same links' + tag, {links: r.links, rows: r.linkRows});
    check(r.stores.join() === r.listStores.join(), 'E3 the list names every store node the canvas draws' + tag, {canvas: r.stores.length, list: r.listStores.length});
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
    // every column, every pick: the whole map (scope "both" so no row is disabled)
    await p.select('#scope', 'both');
    await p.evaluate(ids => { ids.forEach(id => { const el = document.getElementById(id); if (!el.checked) el.click(); }); }, PICK_IDS);
    const chips = await p.evaluate(() => [...document.querySelectorAll('#view-columns .chip:not(.sample)')].map(c => ({col: c.dataset.col, chip: c.dataset.chip, kind: c.dataset.kind})));
    const place = (col, chip, kind) => {
      const c = MODEL.columns.list.find(x => x.id === col);
      return Object.values(c.chips).flat().find(p => p.chip === chip && p.kind === kind);
    };
    const teal = chips.filter(c => c.kind === 'seen');
    const badTeal = teal.filter(c => {
      const pl = place(c.col, c.chip, c.kind);
      return !pl || !pl.reach.some(r => (r.observed || []).some(observedResolves));
    }).map(c => c.col + '/' + c.chip);
    check(teal.length > 20 && badTeal.length === 0, 'F1 every teal chip on the page has an observed key that resolves in data/observed-memory.json', {teal: teal.length, badTeal});
    const badDoc = chips.filter(c => c.kind === 'doc').filter(c => {
      const pl = place(c.col, c.chip, c.kind);
      return !pl || pl.reach.some(r => r.observed && r.observed.length) || !pl.reach.every(r => (r.quote && r.quote.length) || r.inferred);
    }).map(c => c.col + '/' + c.chip);
    check(badDoc.length === 0, 'F2 every dashed chip claims no observation and cites a quote or says why it is inferred', badDoc);
    const macTeal = chips.filter(c => c.col === 'mac' && c.kind === 'seen').length;
    check(chips.some(c => c.col === 'mac') && macTeal === 0, 'F3 Mac chips stay dashed', macTeal);

    const first = teal[0];
    await p.click(`#view-columns .chip[data-col="${first.col}"][data-chip="${first.chip}"]`);
    const ev = await p.evaluate(() => ({cards: document.querySelectorAll('#dossier .evcard[data-evidence="observed"]').length,
      code: [...document.querySelectorAll('#dossier .evcard code')].map(c => c.textContent)}));
    check(ev.cards > 0 && ev.code.every(c => /@/.test(c)), 'F4 a teal chip\'s dossier shows the observed session group(s)', ev);
    await p.keyboard.press('Escape');

    const docChip = chips.find(c => c.kind === 'doc' && place(c.col, c.chip, c.kind).reach.some(r => r.quote));
    await p.click(`#view-columns .chip[data-col="${docChip.col}"][data-chip="${docChip.chip}"]`);
    const q = await p.evaluate(() => ({quotes: document.querySelectorAll('#dossier blockquote[data-quote]').length,
      links: [...document.querySelectorAll('#dossier blockquote a')].map(a => a.href)}));
    check(q.quotes > 0 && q.links.every(h => h.startsWith('https://')), 'F5 a dashed chip\'s dossier quotes the docs it rests on', q);
    await p.keyboard.press('Escape');

    const inferredChip = chips.find(c => place(c.col, c.chip, c.kind).reach.some(r => r.inferred));
    await p.click(`#view-columns .chip[data-col="${inferredChip.col}"][data-chip="${inferredChip.chip}"]`);
    const inf = await p.evaluate(() => ({ev: document.querySelectorAll('#dossier .evcard[data-evidence="inferred"]').length,
      text: document.getElementById('dossier').textContent.includes('Inferred.')}));
    check(inf.ev > 0 && inf.text, 'F6 an inferred link says "Inferred." with its reason (' + inferredChip.col + '/' + inferredChip.chip + ')', inf);
    await p.keyboard.press('Escape');

    await p.click('.scard.on[data-card="mac_cli"]');
    check(await p.evaluate(() => document.getElementById('dossier').textContent.includes('Inferred.')), 'F7 a Mac card says "Inferred." (no Mac session recorded)');
    await p.keyboard.press('Escape');

    await p.click('[data-setupitem="startup_hooks"]');
    check(await p.evaluate(() => document.getElementById('dossier').textContent.includes('Inferred.')), 'F8 "Stop hook checks" under Startup hooks is marked Inferred');
    await p.keyboard.press('Escape');

    await p.click('#agents-footnote').catch(() => {});
    const cfg = await p.evaluate(() => !!MM.data.quotes['memory-docs/config-project-instructions']);
    check(cfg, 'F9 the /config → Project instructions quote is in the page data');

    // top stores, footnote
    const tops = await p.evaluate(() => ({acct: (document.querySelector('#store-account .ss') || {}).textContent || '',
      proj: (document.querySelector('#store-project .ss') || {}).textContent || '', foot: !!document.getElementById('agents-footnote')}));
    check(/^Used by /.test(tops.acct) && /Used by /.test(tops.proj) && tops.foot, 'F10 top stores say "Used by …" in text; the AGENTS.md footnote is there', tops);
    await p.close();
  }

  // ================= G. Remote Control band =================
  console.log('\nG. Remote Control band');
  {
    const p = await open();
    const spans = async picks => {
      await p.evaluate(ids => {
        document.querySelectorAll('input[data-pick]').forEach(i => { if (i.checked) i.click(); });
        ids.forEach(id => document.getElementById(id).click());
      }, picks);
      return p.evaluate(() => [...document.querySelectorAll('.rcwrap')].map(w => w.dataset.rcSpan));
    };
    const s1 = await spans(['win_cli_wsl', 'cw_local_project', 'remote_control']);
    check(s1.join('|') === 'wsl', 'G1 the band spans only the checked computer column (WSL), not the Windows column a task lit', s1);
    const s2 = await spans(['win_cli_wsl', 'win_cli_native', 'remote_control']);
    check(s2.join('|') === 'wsl win', 'G2 with WSL and Windows Code picked, the band spans both', s2);
    const s3 = await spans(['win_cli_wsl', 'mac_cli', 'cw_local_project', 'remote_control']);
    check(s3.join('|') === 'wsl|mac', 'G3 a band never spans a column nobody checked a Code box in', s3);
    const s4 = await spans(['win_cli_wsl']);
    check(s4.length === 0, 'G4 no Remote Control box, no band', s4);
    await p.close();
  }

  // ================= H. sync summary =================
  console.log('\nH. Sync summary');
  {
    const tc = truncationCase();
    check(!!tc, 'H0 the model has a store kept by 4+ sessions but not all (truncation case)');
    const p = await open();
    await p.select('#scope', 'both');
    await p.evaluate(ids => ids.forEach(id => document.getElementById(id).click()), tc.picks);
    const who = await p.evaluate(s => { const li = document.querySelector('#sync .sep li[data-store="' + s + '"] .who'); return li ? li.textContent : null; }, tc.store);
    const want = `only in ${tc.names.length} sessions: ${tc.names[0]}, ${tc.names[1]} and ${tc.names.length - 2} more`;
    check(who === want, 'H1 past three names it reads "only in N sessions: A, B and N-2 more"', {who, want});
    const short = await p.evaluate(() => [MM.whoText(['A', 'B', 'C']), MM.whoText(['A', 'B', 'C', 'D'])]);
    check(short[0] === 'A, B, C' && short[1] === '4 sessions: A, B and 2 more', 'H2 three names are listed in full; four are truncated', short);
    const above = await p.evaluate(() => {
      const s = document.getElementById('sync'), c = document.getElementById('view-columns');
      return !s.hidden && (s.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) > 0
        && (s.compareDocumentPosition(document.getElementById('view-constellation')) & Node.DOCUMENT_POSITION_FOLLOWING) > 0;
    });
    check(above, 'H3 the sync summary sits above both views');
    await p.close();
  }

  // ================= I. phones =================
  console.log('\nI. Phones');
  for (const view of ['columns', 'constellation']){
    for (const setup of [false, true]){
      const p = await open({width: 390, height: 844, touch: true, reduce: true, query: setup ? '?demo=setup' : '?demo',
        hash: view === 'constellation' ? '#view=constellation' : ''});
      const a = await phoneAudit(p);
      const tag = `${view}, ${setup ? 'with my setup' : 'as shipped'}`;
      check(a.overflow <= 0, `I1 390x844 ${tag}: no sideways scroll`, a);
      check(a.small.length === 0, `I2 390x844 ${tag}: every tap target is at least 44px`, a.small);
      if (view === 'columns'){
        const st = await p.evaluate(() => ({layout: document.getElementById('view-columns').dataset.layout,
          secs: [...document.querySelectorAll('section.ssec')].map(s => s.querySelectorAll('h4.sband').length),
          font: Math.min(...[...document.querySelectorAll('#view-columns .chip:not(.sample)')].map(c => parseFloat(getComputedStyle(c).fontSize)))}));
        check(st.layout === 'stack' && st.secs.length > 0 && st.secs.every(n => n > 0), `I3 ${tag}: each column stacks with its own band labels`, st);
        check(st.font >= 14, `I4 ${tag}: chip text is at least 14px`, st.font);
      } else {
        const g = await p.evaluate(() => { const r = document.getElementById('graph').getBoundingClientRect(); return {w: r.width, vw: innerWidth, k: MM.graph.view().k}; });
        check(g.w <= g.vw && g.w > g.vw - 40, `I3 ${tag}: the graph fits the viewport width`, g);
      }
      await p.close();
    }
  }
  for (const [w, h] of [[393, 852], [360, 740]]){
    for (const view of ['columns', 'constellation']){
      const p = await open({width: w, height: h, touch: true, query: '?demo=setup', hash: view === 'constellation' ? '#view=constellation' : ''});
      const a = await phoneAudit(p);
      check(a.overflow <= 0, `I5 ${w}x${h} ${view}: no sideways scroll`, a);
      if (w === 360) check(a.small.length === 0, `I6 ${w}x${h} ${view}: tap targets at least 44px`, a.small);
      await p.close();
    }
  }
  {
    // the phone flows: picker sheet, pick, chip -> sheet -> close, node -> sheet -> close
    const p = await open({width: 390, height: 844, touch: true, reduce: true});
    const tapEl = async sel => {
      await p.evaluate(s => document.querySelector(s).scrollIntoView({block: 'center'}), sel);
      const r = await p.evaluate(s => { const b = document.querySelector(s).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }, sel);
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
    await tapEl('#picker-done');
    const closed = await p.evaluate(() => ({exp: document.getElementById('picker-toggle').getAttribute('aria-expanded'), hidden: document.getElementById('picker-body').hidden}));
    check(closed.exp === 'false' && closed.hidden, 'I10 phone: "Show the map" closes the picker sheet', closed);
    await tapEl('#picker-toggle');
    check(await visible(p, '#picker-body'), 'I11 phone: the picker toggle opens the sheet again');
    await tapEl('#picker-toggle');
    check(!(await visible(p, '#picker-body')), 'I12 phone: and closes it');
    const syncPos = await p.evaluate(() => getComputedStyle(document.getElementById('sync')).position);
    check(syncPos === 'sticky', 'I13 phone: the sync summary is sticky', syncPos);

    await tapEl('#view-columns .chip');
    const sheet = await p.evaluate(() => { const d = document.getElementById('dossier'), r = d.getBoundingClientRect(), c = d.querySelector('.closebtn').getBoundingClientRect();
      return {open: !d.hidden, w: r.width, vw: innerWidth, scrim: !document.getElementById('scrim').hidden, close: [c.width, c.height]}; });
    check(sheet.open && Math.abs(sheet.w - sheet.vw) <= 1 && sheet.scrim && sheet.close[0] >= 44 && sheet.close[1] >= 44,
          'I14 phone: tapping a chip opens a full-width sheet with a 44px Close button', sheet);
    await tapEl('#dossier .closebtn');
    check(await p.evaluate(() => document.getElementById('dossier').hidden), 'I15 phone: Close shuts the sheet');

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
    check(nd.open && nd.target === 'card|' + n.id && Math.abs(nd.w - 390) <= 1, 'I17 phone: tapping a node opens its dossier sheet', {nd, n: n.id});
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
    check(!/cdnjs|mermaid|fonts\.googleapis|<script[^>]+src=|<link[^>]+stylesheet/i.test(html), 'J1 index.html loads no external script, stylesheet or font');
    const p = await open({query: '?demo=setup'});
    await p.click('[data-view="constellation"]');
    await p.click('[data-view="columns"]');
    const fam = await p.evaluate(() => [...document.querySelectorAll('body, h1, .chip, code, button')].map(e => getComputedStyle(e).fontFamily).join(' | '));
    check(!/\b(Inter|Roboto|Arial|Helvetica|system-ui|-apple-system|BlinkMacSystemFont|Segoe UI)\b/.test(fam), 'J2 no Inter/Roboto/Arial/Helvetica/system font stacks', fam.slice(0, 200));
    const fonts = await p.evaluate(async () => { await document.fonts.ready; return ['MM Serif', 'MM Sans', 'MM Mono', 'MM Glyphs'].map(f => document.fonts.check('16px "' + f + '"')); });
    check(fonts.every(Boolean), 'J3 the self-hosted fonts load from the page itself', fonts);
    // WCAG AA text contrast on the map's text against its painted background
    const low = await p.evaluate(() => {
      const parse = s => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return {r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1}; };
      const lum = c => { const f = x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
      const blend = (top, under) => ({r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1});
      const bgOf = el => { const stack = []; for (let e = el; e; e = e.parentElement){ const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0){ stack.push(c); if (c.a >= 1) break; } }
        let acc = {r: 255, g: 255, b: 255, a: 1}; for (let i = stack.length - 1; i >= 0; i--) acc = blend(stack[i], acc); return acc; };
      const out = [];
      document.querySelectorAll('#view-columns .chip, #view-columns .scard, #view-columns .bandlabel, #view-columns .cs, #view-columns .ss, #view-columns .legend .li, #sync li, #sync .who, .prow .rl, .rn, .eyebrow, .count').forEach(el => {
        if (el.closest('[hidden]')) return;
        const st = getComputedStyle(el);
        const fg = parse(st.color); if (!fg) return;
        const bg = bgOf(el), f = blend(fg, bg);
        const L1 = lum(f), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        const size = parseFloat(st.fontSize), bold = Number(st.fontWeight) >= 700;
        const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
        if (ratio < need) out.push((el.className || el.tagName) + ' ' + ratio.toFixed(2));
      });
      return [...new Set(out)].slice(0, 10);
    });
    check(low.length === 0, 'J4 map text meets WCAG AA contrast', low);
    await p.close();
  }

  check(external.length === 0, 'Z1 no request left the page (only file: and data:)', external.slice(0, 5));
  check(pageErrors.length === 0, 'Z2 no page errors', pageErrors.slice(0, 5));

  await browser.close();
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length){ console.log('FAILED:', failures.join(' | ')); process.exit(1); }
})().catch(e => { console.error('HARNESS ERROR:', e.stack || e.message); process.exit(1); });
