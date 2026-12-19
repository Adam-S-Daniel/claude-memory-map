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
    await p.waitForFunction(() => document.getElementById('picker-toggle').getAttribute('aria-expanded') === 'false', {timeout: 2000}).catch(() => {});
    const rail = await p.evaluate(() => ({exp: document.getElementById('picker-toggle').getAttribute('aria-expanded'),
      hidden: document.getElementById('picker-body').hidden, w: document.getElementById('picker').getBoundingClientRect().width}));
    check(rail.exp === 'false' && rail.hidden && rail.w < 120, 'B12 with picks, the picker collapses to a rail (aria-expanded=false)', rail);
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

  // ================= K. ported from tests_picker.js =================
  // The Mermaid page's picker suite, re-expressed against the two-view page. IDs are "P:" + the old ID.
  // The old suite (tests/tests_picker.js) is gone; each name keeps its old ID so a check can be traced.
  console.log('\nK. Ported from tests_picker.js');
  const readDoc = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
  const readme = readDoc('README.md'), spec = readDoc('prototypes/SPEC.md'), portable = readDoc('docs/portable-memory.md');
  // choose exactly these picks (scope "both" so no row is disabled while choosing), then set the lens
  const setPicks = async (page, ids, scope = 'across') => {
    await page.select('#scope', 'both');
    await page.evaluate(ids => document.querySelectorAll('input[data-pick]').forEach(el => {
      if (el.checked !== ids.includes(el.id)) el.click();
    }), ids);
    await page.select('#scope', scope);
  };
  const syncOf = page => page.evaluate(() => {
    const t = sel => [...document.querySelectorAll(sel)].map(l => l.textContent);
    return {ins: t('#sync .ins li'), sep: t('#sync .sep li'), notes: t('#sync .notes p'),
      insText: (document.querySelector('#sync .ins') || {}).textContent || '', sepText: (document.querySelector('#sync .sep') || {}).textContent || '',
      all: (document.getElementById('sync') || {}).textContent || ''};
  });
  const cardOn = (page, id) => page.evaluate(id => !!document.querySelector('#view-columns .scard.on[data-card="' + id + '"]'), id);
  const chipLit = (page, col, chip) => page.evaluate((c, k) => { const el = document.querySelector('#view-columns .chip[data-col="' + c + '"][data-chip="' + k + '"]'); return !!el && el.dataset.lit === '1'; }, col, chip);
  const legendText = page => page.evaluate(() => (document.querySelector('details.mmlegend') || {}).textContent || '');
  const legendEntry = (page, term) => page.evaluate(t => { const dt = [...document.querySelectorAll('details.mmlegend dt')].find(d => d.textContent === t);
    const dd = dt && dt.nextElementSibling; return dd ? {text: dd.textContent, links: [...dd.querySelectorAll('a')].map(a => ({href: a.href, text: a.textContent}))} : null; }, term);
  const finePrint = page => page.$$eval('#notes .fine', els => els.map(e => e.textContent).join(' '));
  const PHONE_IPHONE17 = {width: 393, height: 852};

  // ---- live behaviour: no Show button, pick updates the map (old D1-D8)
  {
    const p = await open();
    check(await p.$('#go') === null && (await p.$$eval('button', bs => bs.every(b => !/show my map/i.test(b.textContent)))), 'P:D1 no Show-my-map button: rendering is live');
    check(await visible(p, '#picker-body') && await visible(p, '#empty'), 'P:D2 the picker and the map area are both visible at load');
    check(/check|pick/i.test(await p.$eval('#empty', e => e.textContent)), 'P:D2b the empty state invites action');
    await clickRow(p, 'ch_standalone');
    check(await cardOn(p, 'chat_standalone') && /standalone/i.test(await p.$eval('.scard.on[data-card="chat_standalone"]', e => e.textContent)), 'P:D3 a card appears after checking a box, with no button press, and reflects the selection');
    await clickRow(p, 'cw_remote_project');
    check(await cardOn(p, 'chat_tasks') && /Tasks in the cloud/.test(await p.$eval('.scard.on[data-card="chat_tasks"]', e => e.textContent)), 'P:D4 the map live-updates when another box is checked');
    await clickRow(p, 'ch_standalone');
    check(!(await cardOn(p, 'chat_standalone')) && await cardOn(p, 'chat_tasks'), 'P:D5 the map live-updates on uncheck: the standalone-chat card leaves, the cloud task stays');
    await p.close();
    const q = await open();
    await setPicks(q, ['cw_remote_project', 'ch_standalone']);
    const s = await syncOf(q);
    const lg = await legendEntry(q, 'One memory across chat, Duet and tasks in the cloud');
    check(s.ins.includes('Your memory') && !/chat-only/i.test(await q.evaluate(() => document.body.textContent)) && lg && /shared between Chat and Claude Cowork/.test(lg.text),
          'P:D6 chat + cloud task selection shows the shared memory in the sync summary and the legend (no chat-only wording)', {ins: s.ins});
    await q.close();
    const r = await open();
    await clickRow(r, 'ch_standalone'); await clickRow(r, 'cw_remote_project');
    const cnt = await r.$eval('#selcount', el => el.textContent);
    check(/2/.test(cnt) && await r.$eval('#picker-summary', e => /2/.test(e.textContent)), 'P:D8 the selection count shows 2', cnt);
    check(await r.$('#clearall') !== null && await visible(r, '#clearall'), 'P:D7a Clear all control exists once something is picked');
    await r.click('#clearall');
    check(await r.evaluate(() => ![...document.querySelectorAll('input[type=checkbox]')].some(c => c.checked)), 'P:D7b Clear all unchecks everything');
    check(/check|pick/i.test(await r.$eval('#empty', e => e.hidden ? '' : e.textContent)) && await visible(r, '#picker-body'), 'P:D7c the empty state and the open picker return after clearing');
    await r.close();
  }

  // ---- mobile (390x844): old M1-M5. M1 is I1/I8; the fit-width toggle (M5a/b) belongs to the retired SVG.
  {
    const p = await open({width: 390, height: 844, touch: true});
    const st = await p.evaluate(() => { const a = document.getElementById('picker').getBoundingClientRect(), b = document.getElementById('main').getBoundingClientRect();
      return {a: a.width, b: b.width, stacked: b.top >= a.top, vw: innerWidth}; });
    check(st.a > st.vw * 0.85 && st.b > st.vw * 0.85 && st.stacked, 'P:M2 the picker and the map stack full width on a phone', st);
    await p.evaluate(() => document.querySelectorAll('#picker details').forEach(d => { d.open = true; }));
    const rows = await p.evaluate(() => { const vis = [...document.querySelectorAll('label.prow')].filter(l => l.getBoundingClientRect().height > 0);
      return {n: vis.length, min: Math.min(...vis.map(l => l.getBoundingClientRect().height))}; });
    check(rows.n >= 20 && rows.min >= 40, 'P:M4 every visible checkbox row is a touch target of at least 40px', rows);
    await clickRow(p, 'ch_standalone');
    const done = await p.evaluate(() => { const b = document.getElementById('picker-done'), r = b.getBoundingClientRect();
      return {hidden: b.hidden, text: b.textContent, h: r.height}; });
    check(!done.hidden && /\(1 picked\)/.test(done.text), 'P:M3a the "Show the map (N picked)" button appears after the first selection', done);
    await p.evaluate(() => document.getElementById('picker-done').scrollIntoView({block: 'center'}));
    await p.tap('#picker-done'); await pause(400);
    const view = await p.evaluate(() => { const r = document.getElementById('main').getBoundingClientRect(); return {top: r.top, vh: innerHeight}; });
    check(view.top >= -20 && view.top < view.vh, 'P:M3b "Show the map" brings the map into view', view);
    const lm = await p.evaluate(async () => { const b = document.getElementById('labelmode'), r = b.getBoundingClientRect(), before = b.textContent;
      b.click(); await new Promise(res => setTimeout(res, 150));
      return {w: r.width, h: r.height, changed: document.getElementById('labelmode').textContent !== before}; });
    check(lm.w >= 44 && lm.h >= 44 && lm.changed, 'P:M5c the phone layout has a reachable brief/full labels toggle', lm);
    await p.close();
  }

  // ---- semantics regressions (old R1-R2c)
  {
    const p = await open();
    await setPicks(p, ['win_app_web', 'win_cli_wsl'], 'both');
    const a = await syncOf(p);
    await setPicks(p, ['remote_control', 'win_cli_wsl'], 'both');
    const b = await syncOf(p);
    check(a.all.includes('WSL home') && !a.all.includes('Windows home') && b.all.includes('WSL home') && !b.all.includes('Windows home'),
          'P:R1 a client-only launcher (desktop app to the cloud) and Remote Control keep the Windows home out', {a: a.sep.length, b: b.sep.length});
    await setPicks(p, ['cw_local_noproj', 'win_cli_native'], 'both');
    const c = await syncOf(p);
    check(c.all.includes('Folder instructions') && c.all.includes('CLAUDE.md') && !c.all.includes('repo/project folder'), 'P:R2 folder instructions plus the repo-only CLAUDE.md term', c.all.slice(0, 200));
    await p.evaluate(() => document.querySelectorAll('#picker details').forEach(d => { d.open = true; }));
    const grp = await p.evaluate(() => [...document.querySelectorAll('details[data-group="cw"] input[data-pick]')].map(i => i.id));
    await setPicks(p, grp, 'both');
    check(grp.length === 4 && await p.$eval('[data-count-group="cw"]', e => /4/.test(e.textContent)), 'P:R2c the Tasks group has four rows and counts 4 when all are picked', grp);
    await p.close();
  }

  // ---- Remote Control, tasks sub-groups, sync summary (old N1d, N2*, N3)
  {
    const p = await open();
    const heads = await p.$$eval('details[data-group="cw"] .psub', els => els.map(e => e.textContent));
    check(heads.some(t => t.includes('Tasks in the cloud')) && heads.some(t => t.includes('Tasks on your computer')), 'P:N1d the Tasks group has "Tasks in the cloud" and "Tasks on your computer" sub-groups', heads);
    await p.select('#scope', 'both');
    await setPick(p, 'win_cli_wsl', true); await setPick(p, 'win_vscode_wsl', true);
    let s = await syncOf(p);
    check(s.insText.includes('WSL home') && s.insText.includes('CLAUDE.md'), 'P:N2b two WSL sessions: the WSL home and the project notes are in sync', s.ins);
    await setPick(p, 'win_cli_native', true);
    s = await syncOf(p);
    check(s.insText.includes('CLAUDE.md') && !s.insText.includes('WSL home'), 'P:N2c adding native Windows: only the project notes stay in sync', s.ins);
    check(s.sepText.includes('WSL home') && s.sepText.includes('Windows home'), 'P:N2d both homes are listed as kept separate', s.sep);
    await setPick(p, 'ch_standalone', true);
    s = await syncOf(p);
    check(!s.ins.length && /nothing/i.test(s.insText), 'P:N2e chat + code: nothing spans the whole selection', s.insText);
    const brief = s.all;
    await p.click('#labelmode');
    const full = (await syncOf(p)).all;
    await p.click('#labelmode');
    check(s.sep.some(t => t.startsWith('Your memory')) && full.includes('used across your chats, Claude Duet and tasks in the cloud')
          && !brief.includes('Chat memory') && !/memory summary|memory edits|Memory from chat history/.test(brief + full),
          'P:N2f the official term "Your memory" with its cross-chat scope, and no legacy or invented store label');
    await p.close();
    // on a phone the picker is a sheet above the map ("Show the map" is the hand-off, I9-I10), so the
    // glance the old page gave beside the checkboxes now holds over the map: sticky, in view mid-scroll
    const q = await open({...PHONE_IPHONE17, touch: true, reduce: true, query: '?demo'});
    await q.evaluate(() => { if (!document.getElementById('picker-body').hidden) document.getElementById('picker-done').click(); });
    await q.evaluate(() => window.scrollTo(0, document.getElementById('main').getBoundingClientRect().top + scrollY + 400)); await pause(300);
    const glance = await q.evaluate(() => { const r = document.getElementById('sync').getBoundingClientRect();
      const vis = !document.getElementById('sync').hidden && r.top >= 0 && r.bottom <= innerHeight;
      const below = [...document.querySelectorAll('#view-columns .chip')].some(c => { const cr = c.getBoundingClientRect(); return cr.height > 0 && cr.top > r.bottom && cr.bottom < innerHeight; });
      return {vis, below, top: r.top, bottom: r.bottom}; });
    check(glance.vis && glance.below, 'P:N3 on an iPhone 17 viewport the sync summary stays in view above the map as you scroll it', glance);
    await q.close();
  }

  // ---- title, labels, legend (old Z1, L1-L5)
  {
    const p = await open();
    check((await p.title()).startsWith('Claude Memory Map'), 'P:Z1 the page title names the tool');
    await p.select('#scope', 'both');
    await setPick(p, 'win_cli_wsl', true); await setPick(p, 'win_vscode_wsl', true);
    const lay = await p.evaluate(() => { const it = [...document.querySelectorAll('#sync .ins li')];
      if (it.length !== 3) return {ok: false, n: it.length};
      const [a, b] = it.map(i => i.getBoundingClientRect()); return {ok: Math.abs(a.top - b.top) > 8, n: it.length}; });
    check(lay.ok, 'P:L1 in-sync items render one per line (3 stores)', lay);
    let s = await syncOf(p);
    const lg = await legendText(p);
    check(s.insText.includes('WSL home') && lg.includes('Auto memory'), 'P:L2a brief labels are the default and a legend exists', {legend: lg.length});
    check(lg.includes('auto memory') && lg.includes('~/.claude'), 'P:L2b the legend defines the jargon (auto memory, ~/.claude)');
    await p.click('#labelmode');
    s = await syncOf(p);
    check(s.insText.includes('WSL file system'), 'P:L3 full labels spell out the store', s.ins);
    await p.click('#labelmode');
    s = await syncOf(p);
    check(s.insText.includes('CLAUDE.md (repo; AGENTS.md fallback)'), 'P:L4a the repo fallback is in the brief label (code only)');
    await setPick(p, 'cw_local_project', true);
    s = await syncOf(p);
    const all = s.ins.concat(s.sep).join('|');
    check(all.includes('CLAUDE.md (repo; AGENTS.md fallback)') && !all.includes('CLAUDE.md (repo/project folder)') && all.includes('Folder instructions') && !all.includes('Cowork folder instructions'),
          'P:L4b adding tasks keeps the repo-only term and lists Folder instructions', all);
    await setPick(p, 'win_cli_native', true);
    await p.click('#labelmode');
    s = await syncOf(p);
    check(s.all.includes('C:\\Users\\you\\.claude') && !s.all.includes('C:\\\\Users'), 'P:L5 a Windows path renders with single backslashes in full labels');
    await p.close();
  }

  // ---- scope lens (old S1-S4, SC1-SC4b, CW4, PJ8)
  {
    const p = await open();
    const s1 = await p.evaluate(() => { const el = document.getElementById('scope'); return el && el.closest('header') ? el.value : null; });
    check(s1 === 'across', 'P:S1 the scope selector is in the header and defaults to across projects', s1);
    await setPick(p, 'win_cli_wsl', true); await setPick(p, 'win_vscode_wsl', true);
    let s = await syncOf(p);
    check(s.insText.includes('User CLAUDE.md'), 'P:S2a across: the user CLAUDE.md is in sync', s.ins);
    let items = s.ins.concat(s.sep).join('|');
    check(!items.includes('Auto memory') && !items.includes('CLAUDE.md (repo; AGENTS.md fallback)'), 'P:S2b across: per-project stores are filtered out of the lists', items);
    await p.select('#scope', 'within');
    s = await syncOf(p);
    check(s.insText.includes('Auto memory') && s.insText.includes('CLAUDE.md (repo; AGENTS.md fallback)'), 'P:S3a within: auto memory and the repo file are in sync', s.ins);
    check(!s.ins.concat(s.sep).join('|').includes('User CLAUDE.md'), 'P:S3b within: cross-project stores are filtered out of the lists');
    await p.select('#scope', 'both');
    s = await syncOf(p);
    check(s.all.includes('User CLAUDE.md') && s.all.includes('Auto memory'), 'P:S4 both: every store class is shown');
    await p.close();

    const q = await open();
    const rowState = id => q.evaluate(id => { const el = document.getElementById(id), row = el.closest('.prow');
      return {disabled: el.disabled, dim: row.classList.contains('scopedim'), note: row.querySelector('.scopenote').textContent}; }, id);
    const a = {web: await rowState('code_web'), appweb: await rowState('win_app_web'), chat: await rowState('ch_standalone')};
    check(a.web.disabled && a.appweb.disabled && !a.chat.disabled, 'P:SC1 across: only the sessions that remember nothing across are disabled', a);
    check(a.web.note.includes('across'), 'P:SC1b a disabled row says why', a.web.note);
    await q.select('#scope', 'within');
    const w = {web: await rowState('code_web'), chat: await rowState('ch_standalone')};
    check(!w.web.disabled && w.chat.disabled && w.chat.note.includes('project'), 'P:SC2 within: standalone chats are disabled with a note naming the gap (project-scoped)', w);
    await q.select('#scope', 'both');
    check(await q.evaluate(() => [...document.querySelectorAll('input[data-pick]')].every(i => !i.disabled)), 'P:SC3 both disables nothing');
    await setPick(q, 'code_web', true);
    await q.select('#scope', 'across');
    const c1 = await rowState('code_web');
    check(!c1.disabled && c1.dim, 'P:SC4 a checked box stays operable but dimmed when the scope turns against it', c1);
    await setPick(q, 'code_web', false);
    check((await rowState('code_web')).disabled, 'P:SC4b once unchecked it disables');
    await q.select('#scope', 'within');
    const cw4 = await q.evaluate(() => ({d: document.getElementById('cw_remote_noproj').disabled, n: document.querySelector('[data-scopenote="cw_remote_noproj"]').textContent}));
    check(cw4.d && cw4.n.length > 0, 'P:CW4a within: tasks in the cloud outside a project are disabled with a note', cw4);
    await q.select('#scope', 'across');
    check(await q.evaluate(() => ['cw_remote_project', 'cw_remote_noproj', 'cw_local_project', 'cw_local_noproj'].every(id => !document.getElementById(id).disabled)), 'P:CW4b across: every task row stays enabled');
    check(await q.evaluate(() => ['pj_coord', 'pj_thread_local_wsl', 'pj_thread_local_win', 'duet'].every(id => !document.getElementById(id).disabled)), 'P:PJ8a across: the Projects and Duet rows stay enabled');
    await setPick(q, 'pj_coord', true);
    const pa = (await syncOf(q));
    check(pa.all.includes('Instructions for Claude') && !pa.all.includes('Project memory files'), 'P:PJ8b across: the sync summary shows only what crosses projects', pa.ins);
    await q.close();
  }

  // ---- profile preferences, terminology (old P1-P3, T1-T2, E1-E3)
  {
    const p = await open();
    await clickRow(p, 'ch_standalone');
    let s = await syncOf(p);
    check(s.ins.concat(s.sep).join('|').includes('Instructions for Claude'), 'P:P1 a chat session surfaces Instructions for Claude under the across lens');
    check(await chipLit(p, 'chat', 'instructions_for_claude'), 'P:P3 the Columns view shows the Instructions-for-Claude chip, lit');
    const lg = await legendText(p);
    check(!s.all.includes('call you') && !lg.includes('call you') && lg.includes('keep these in mind'), 'P:E1 the legend quotes the official description; the profile fields are demoted');
    const foot = await finePrint(p);
    check(foot.includes('call you') && foot.includes('describes your work'), 'P:E1b the lightweight Profile fields live in the footnote');
    const cols = await p.$eval('#view-columns', e => e.textContent);
    check(cols.includes('Instructions for Claude') && !cols.includes('call you'), 'P:E2 the chip carries the shipping label only');
    await p.click('#labelmode');
    check((await syncOf(p)).all.includes('free-text'), 'P:E3 the full label mentions the free-text field');
    await p.close();
    const q = await open();
    await clickRow(q, 'cw_remote_noproj');
    s = await syncOf(q);
    const body = await q.evaluate(() => document.getElementById('sync').textContent);
    check(s.ins.concat(s.sep).join('|').includes('Instructions for Claude') && !body.includes('Cowork global instructions'), 'P:P2 tasks receive Instructions for Claude, which now holds the Cowork global instructions');
    const trm = await q.evaluate(() => ({h1: document.querySelector('h1').textContent, opts: [...document.querySelectorAll('#scope option')].map(o => o.textContent).join('|')}));
    check(trm.h1.includes('What Claude remembers'), 'P:T1 the heading uses the umbrella phrase, not generic memory', trm.h1);
    check(trm.opts.includes('remembered across') && trm.opts.includes('remembered within'), 'P:T2 the scope options use remembered-across/within phrasing', trm.opts);
    await q.close();
  }

  // ---- Tasks (Cowork) and shared account memory (old CW1-CW6, WM1-WM4, SETX)
  {
    const p = await open();
    await setPicks(p, ['ch_standalone', 'cw_remote_project']);
    let s = await syncOf(p);
    check(s.ins.includes('Your memory') && await chipLit(p, 'chat', 'your_memory') && await cardOn(p, 'chat_tasks'), 'P:CW1a chat + a cloud task in a project share one memory', s.ins);
    check(s.notes.some(n => n.includes('Memory is shared between Chat and Claude Cowork when Cowork runs in the cloud')) && !s.all.includes('Memory is chat-only'), 'P:CW1b the sync notes cite the shared-memory line, not the retired chat-only line', s.notes);
    check(s.insText.includes('Your memory') && s.insText.includes('Instructions for Claude'), 'P:CW1c standalone chat and cloud tasks share account memory and Instructions for Claude', s.ins);

    await setPicks(p, ['cw_remote_noproj']);
    s = await syncOf(p);
    const sides = await p.evaluate(() => [...document.querySelectorAll('.split b')].map(b => b.textContent));
    const legAll = await legendText(p);
    check(sides.some(t => t.includes('Anthropic’s cloud')) && /files Claude delivers/.test(legAll), 'P:CW2a a cloud task is drawn on Anthropic’s side, and the legend says the files Claude delivers are saved to your account', sides);
    check(s.ins.concat(s.sep).join('|').includes('Your memory') && !s.all.includes('Cowork global instructions'), 'P:CW2b cloud tasks outside a project list account memory and no separate Cowork global instructions');
    check(await chipLit(p, 'chat', 'your_memory') && !(await p.evaluate(() => document.body.textContent)).includes('Global instructions — Settings → Cowork'), 'P:CW2c cloud tasks alone bring the account memory chip, lit, and no separate Global instructions store');

    await setPicks(p, ['cw_local_project'], 'both');
    check(await cardOn(p, 'win_tasks') && await chipLit(p, 'win', 'task_memory_rules') && await p.evaluate(() => MM.COL.win.side === 'computer'
          && [...document.querySelectorAll('.split b')].some(b => b.textContent.includes('on your computer'))), 'P:CW3a tasks on your computer sit in the computer-side column with their memory rules');
    check((await syncOf(p)).all.includes('Memory kept with tasks on this computer'), 'P:CW3a2 their memory is listed as kept with those tasks');

    await setPicks(p, ['ch_project', 'cw_remote_project'], 'both');
    s = await syncOf(p);
    check(!(await p.$('[data-column="win"]')) && s.insText.includes('Project memory') && await cardOn(p, 'chat_classic') && await cardOn(p, 'chat_tasks'),
          'P:CW3b a classic project chat and a cloud task in a project share Project memory, and no computer-side column appears', s.ins);
    check(!/isn.t documented yet|not yet documented/.test(await p.evaluate(() => document.body.textContent)), 'P:CW3c the page no longer calls Cowork project memory undocumented');

    const lg = await legendEntry(p, 'One memory across chat, Duet and tasks in the cloud');
    check(!!lg && lg.text.includes('Memory is shared between Chat and Claude Cowork when Cowork runs in the cloud') && !lg.text.includes('chat-only'), 'P:CW5 the legend explains the one shared memory');

    await setPicks(p, ['ch_standalone', 'cw_local_noproj']);
    s = await syncOf(p);
    const tl = await legendEntry(p, 'Memory kept with tasks on this computer');
    check(tl && /not shared with chat/.test(tl.text) && s.notes.some(n => n.includes("Cowork sessions that run locally on your computer don’t use memory")),
          'P:CW6a tasks on your computer do not share account memory with chat: the legend and the sync note say so', s.notes);
    check(s.sep.some(t => /^Your memory.*only in Standalone chats/.test(t)), 'P:CW6b the sync summary keeps account memory with standalone chats only', s.sep);

    const side = await p.evaluate(() => MM.data.columns.sides[0].sub);
    check(/claude\.ai/.test(side) && /mobile/.test(side), 'P:WM1 the cloud side names the web and mobile surfaces', side);
    const foot = await finePrint(p);
    check(foot.includes('laptop closed') && foot.includes('no device online'), 'P:WM2 footnote: work continues with the laptop closed; scheduled tasks need no device online');
    check(foot.includes('projects and artifacts'), 'P:WM3 the shared home spans projects and artifacts');
    check(foot.includes('local files and browser') && foot.includes('single entry point') && !foot.includes('Max plan first') && !foot.includes('“Beta” button'),
          'P:WM4 the footnote describes the merged chat and Cowork experience, without the retired rollout notes');

    await setPicks(p, ['ch_standalone']);
    await p.click('#labelmode');
    s = await syncOf(p);
    const page = await p.evaluate(() => document.body.textContent);
    check(s.all.includes('Settings → Your Claude') && page.includes('Generate memory from chats') && !page.includes('Capabilities'),
          'P:SETX the chat-memory store points at Settings → Your Claude, not the legacy Capabilities page');
    await p.close();
  }

  // ---- Projects, Duet, past chats, classic project chats (old PJ1-PJ7, DU, CH1, CP)
  {
    const p = await open();
    await setPicks(p, ['pj_coord'], 'both');
    const lit = async (col, chip) => chipLit(p, col, chip);
    check(await lit('proj', 'project_memory') && await lit('proj', 'project_instructions') && await lit('cloud', 'project_memory') && await lit('cloud', 'project_instructions')
          && (await p.evaluate(() => MM.data.storeFull.pjmem)).includes('MEMORY.md'), 'P:PJ1 the coordinator and cloud threads reach project memory and project instructions (MEMORY.md index)');
    check(await lit('cloud', 'repo_claude_md') && await lit('cloud', 'project_files') && (await syncOf(p)).ins.includes('Instructions for Claude')
          && (await p.evaluate(() => MM.data.chips.project_files.full)).includes('Context tab'), 'P:PJ2 cloud threads also reach the repo CLAUDE.md, Instructions for Claude and project files (Context tab)');
    let s = await syncOf(p);
    check(s.insText.includes('Project memory files') && s.insText.includes('Project instructions') && s.insText.includes('Instructions for Claude')
          && /CLAUDE\.md.*only in Project threads \(cloud\)/.test(s.sepText), 'P:PJ3 coordinator and cloud threads share project memory and instructions; the repo file is threads-only', {ins: s.ins, sep: s.sep});
    check(await p.$eval('[data-count-group="proj"]', e => e.textContent.trim() === '1 picked'), 'P:PJ4 the Projects group counts one row picked, though that row turns on two sessions');
    check(await p.evaluate(() => document.getElementById('selcount').textContent === '1 picked' && /^1 way picked/.test(document.getElementById('picker-summary').textContent)
          && document.getElementById('picker-done').textContent === 'Show the map (1 picked)'), 'P:PJ4b the picker count, summary and Show-the-map button say 1 picked after only pj_coord');
    check(await p.evaluate(() => !document.getElementById('pj_thread_cloud') && !document.querySelector('[data-row="pj_thread_cloud"]')), 'P:PJ4c there is no separate cloud-threads checkbox: one row for the conversation and its cloud threads');
    check(await cardOn(p, 'proj_conv') && await cardOn(p, 'cloud_threads'), 'P:PJ4d pj_coord lights the Projects column\'s Project conversation card and the cloud column\'s Project threads (cloud) card');
    check(await p.evaluate(() => MM.contexts().map(c => c.id).sort().join() === 'pj_coord,pj_thread_cloud'), 'P:PJ4e the one row turns on both sessions in the sync summary');
    await p.click('[data-view="constellation"]');
    const pjNodes = (await graphNodes(p)).filter(n => n.kind === 'session').map(n => n.id).sort();
    check(pjNodes.join() === 'cloud_threads,proj_conv', 'P:PJ4f the constellation has both session nodes for the one row', pjNodes);
    await p.click('[data-view="columns"]');
    await setPick(p, 'pj_thread_local_wsl', true);
    s = await syncOf(p);
    check(await cardOn(p, 'wsl_thread') && !(await p.evaluate(() => !!document.querySelector('#view-columns [data-col="wsl"][data-chip="project_memory"]')))
          && s.notes.some(n => n.includes('but not with its memory files')), 'P:PJ5 a thread on your computer is a Claude Code session there: no project memory chip, and a sync note says it lacks the memory files', s.notes);
    check(/Project memory files[^|]*only in Project conversation \(coordinator\), Project threads \(cloud\)/.test(s.sep.join('|')), 'P:PJ6 project memory is kept separate from threads on your computer', s.sep);

    // the thread rows belong to a project: checking one checks pj_coord, unchecking pj_coord clears them
    const rowsOn = ids => p.evaluate(ids => ids.map(id => document.getElementById(id).checked), ids);
    const LOCAL = ['pj_thread_local_wsl', 'pj_thread_local_win'];
    await setPicks(p, [], 'both');
    await setPick(p, 'pj_thread_local_wsl', true);
    check((await rowsOn(['pj_coord', 'pj_thread_local_wsl'])).every(Boolean) && await cardOn(p, 'cloud_threads'),
          'P:PJ9a checking In WSL (a thread on your computer) checks pj_coord too, and the cloud threads light with it');
    check(await p.evaluate(() => document.querySelector('[data-count-group="proj"]').textContent.trim() === '2 picked'), 'P:PJ9b the group counts rows: pj_coord and In WSL make 2 picked');
    await setPick(p, 'pj_thread_local_win', true);
    await setPick(p, 'pj_coord', false);
    check((await rowsOn(['pj_coord', ...LOCAL])).every(on => !on) && await p.evaluate(() => MM.state.picks.size === 0),
          'P:PJ9c unchecking pj_coord unchecks both thread rows, and nothing is left picked');
    await setPick(p, 'pj_thread_local_win', true);
    check((await rowsOn(['pj_coord', 'pj_thread_local_win'])).every(Boolean), 'P:PJ9d checking On Windows checks pj_coord too');

    // one session kind per machine: its card says it was started from the project (its conversation or one of its threads), seen on that machine, and that the record does not say which
    await setPicks(p, ['pj_coord', 'pj_thread_local_wsl'], 'both');
    check(await cardOn(p, 'wsl_thread') && !(await cardOn(p, 'win_thread')), 'P:PJ10a the WSL row lights its card in the WSL column only');
    await p.evaluate(() => document.querySelector('#view-columns .scard.on[data-card="wsl_thread"]').click());
    const hc = await p.evaluate(() => ({text: document.getElementById('dossier').textContent, code: [...document.querySelectorAll('#dossier code')].map(c => c.textContent),
      caveat: document.querySelectorAll('#dossier .caveat').length}));
    check(hc.code.includes('project-session-on-device@wsl') && hc.caveat > 0 && /its conversation or one of its threads/.test(hc.text) && /Seen in real sessions on WSL and Windows/.test(hc.text) && /record doesn.t say whether the project.s conversation or one of its threads started it/.test(hc.text),
          'P:PJ10b the card\'s dossier shows its observed group, says the project\'s conversation or one of its threads started it, and that the record does not say which', hc);
    await p.keyboard.press('Escape');
    const rcb = await p.evaluate(() => ({spans: [...document.querySelectorAll('.rcwrap')].map(w => w.dataset.rcSpan), text: (document.querySelector('.rcband') || {}).textContent || ''}));
    check(rcb.spans.join() === 'wsl' && rcb.text.includes('Work locally'),
          'P:PJ10c the Remote Control band spans the row\'s computer column and names the Work locally start', rcb);
    await p.click('[data-view="constellation"]');
    await p.evaluate(() => MM.graph.settle());
    const hl = await p.evaluate(() => MM.graph.links().filter(l => l.card === 'wsl_thread').map(l => l.ev + ':' + l.node));
    check(hl.some(e => e.startsWith('observed:user_claude_md')) && (await graphNodes(p)).some(n => n.kind === 'session' && n.id === 'wsl_thread'),
          'P:PJ10d the constellation draws the thread session with observed (teal) links', hl);
    await p.click('[data-view="columns"]');

    // what each session gets, in the sync summary: the thread on your computer gets the project's instructions, not its memory files
    await setPicks(p, ['pj_coord', 'pj_thread_local_wsl'], 'both');
    const ctx = await p.evaluate(() => Object.fromEntries(MM.contexts().map(c => [c.id, c.st])));
    check(ctx.pj_thread_local_wsl.includes('pjins') && !ctx.pj_thread_local_wsl.includes('pjmem') && ctx.pj_thread_local_wsl.includes('wslumd') && ctx.pj_thread_local_wsl.includes('wslauto'),
          'P:PJ11a the session on your computer lists project instructions, its own computer\'s CLAUDE.md and auto memory, and not project memory', ctx);
    s = await syncOf(p);
    const pjMem = s.sep.find(t => t.startsWith('Project memory')) || '';
    check(s.ins.some(t => t.startsWith('Project instructions')) && pjMem.includes('only in Project conversation') && !pjMem.includes('Project thread in WSL')
          && s.notes.some(n => n.includes('but not with its memory files')),
          'P:PJ11b project instructions are in sync across the sessions; project memory stays with the cloud ones; a note says the thread lacks the memory files', {ins: s.ins, pjMem, notes: s.notes});

    // scope lens: the Projects rows keep project instructions, which are project-scoped, so none is disabled under "within"
    await setPicks(p, [], 'within');
    const wl = await p.evaluate(() => ['pj_coord', 'pj_thread_local_wsl', 'pj_thread_local_win'].map(id => document.getElementById(id).disabled));
    check(wl.every(d => !d), 'P:PJ12a within: the Projects rows stay enabled, since their sessions keep project instructions', wl);
    // the question's rows are read with their heading
    const aria = await p.evaluate(() => ['pj_thread_local_wsl', 'pj_thread_local_win'].map(id => {
      const d = document.getElementById(document.getElementById(id).getAttribute('aria-describedby')); return d ? d.textContent : ''; }));
    check(aria.every(t => /Remote Control/.test(t) && /its conversation or one of its threads/.test(t)), 'P:PJ12b each machine row points at the heading that says how threads reach it (aria-describedby)', aria);
    await p.close();

    const ph = await open({width: 390, height: 844, touch: true, reduce: true});
    const pa2 = await phoneAudit(ph);
    check(pa2.overflow <= 0 && pa2.small.length === 0 && await ph.evaluate(() => ['pj_coord', 'pj_thread_local_wsl', 'pj_thread_local_win'].every(id => document.querySelector('label[data-row="' + id + '"]').getBoundingClientRect().height >= 43.5)),
          'P:PJ13 phone 390px: the Projects rows are 44px targets and nothing scrolls sideways', pa2);
    await ph.close();

    const q = await open();
    await setPicks(q, ['duet', 'ch_standalone']);
    let d = await syncOf(q);
    check(await cardOn(q, 'proj_duet_chat') && await cardOn(q, 'proj_duet_own') && d.notes.some(n => n.includes('uses and adds to your memory')) && d.sepText.includes('Duet working notes'),
          'P:DU1 Duet shows its chat and its own work, uses and adds to your memory, and keeps working notes', d.notes);
    check(d.insText.includes('Your memory') && d.sepText.includes('Duet working notes'), 'P:DU2 Duet shares account memory with standalone chats; its working notes stay separate');
    // Ported from main's DU3: Duet starts with no working folder, so no CLAUDE.md or AGENTS.md loads at start
    const du3 = await q.evaluate(() => {
      const at = band => [...document.querySelectorAll('#view-columns [data-band="' + band + '"][data-in="proj"] .chip')].map(c => c.textContent);
      const repo = document.querySelector('#view-columns [data-band="during"][data-in="proj"] .chip[data-chip="repo_claude_md"]');
      return {start: at('start'), repoLit: !!repo && repo.dataset.lit === '1', writes: !!repo && repo.textContent.includes('✎')};
    });
    let du3Dossier = '';
    if (du3.repoLit) {
      await q.click('#view-columns .chip[data-col="proj"][data-chip="repo_claude_md"]');
      du3Dossier = await q.$eval('#dossier', el => el.textContent);
      await q.keyboard.press('Escape');
    }
    check(d.notes.some(n => n.includes('starts with no working folder') && n.includes('nor a user CLAUDE.md'))
          && du3.start.length > 0 && !du3.start.some(s => /CLAUDE\.md|AGENTS\.md/.test(s))
          && du3.repoLit && !du3.writes && /Not loaded at start/.test(du3Dossier) && /duet@cloud-ccs/.test(du3Dossier),
          'P:DU3 Duet loads no CLAUDE.md: a sync note always; no CLAUDE.md or AGENTS.md chip at start; the repo CLAUDE.md is read during the session, with "Not loaded at start" and its observed evidence', {du3, dossier: du3Dossier.slice(0, 200)});
    check(d.ins.includes('Past chats (searched when you ask)') && await chipLit(q, 'chat', 'past_chat_search'), 'P:CH1 standalone chat + Duet: past-chat search is a shared store, and the chat column shows it');
    await setPicks(q, ['ch_standalone', 'ch_project']);
    d = await syncOf(q);
    const pm = await legendEntry(q, 'Project memory');
    check(d.insText.includes('Your memory') && pm && pm.text.includes('Use account memory') && pm.text.includes('chats outside of projects'),
          'P:CP1 project chats use account memory alongside project memory, and the summary shares it');
    await setPicks(q, ['ch_project', 'cw_remote_project'], 'both');
    check((await syncOf(q)).insText.includes('Project memory'), 'P:CP2 a project chat and a cloud task in a project share Project memory');
    await q.close();
  }

  // ---- collapsible groups with counts (old C1-C5, O1-O2)
  {
    const p = await open();
    const c1 = await p.evaluate(() => ({mac: document.querySelector('details.plat[data-plat="On your Mac"]').open, win: document.querySelector('details.plat[data-plat="On your Windows computer"]').open,
      chat: document.getElementById('ch_standalone').checkVisibility(), macRow: !document.getElementById('mac_cli').checkVisibility()}));
    check(!c1.mac && !c1.win && c1.chat && c1.macRow, 'P:C1 the Mac and Windows groups start folded; the chat rows are visible', c1);
    const c2 = await p.$$eval('[data-count-plat]', els => els.map(e => e.textContent));
    check(c2.every(t => t === ''), 'P:C2 folded groups show no count while nothing is picked', c2);
    await p.click('details.plat[data-plat="On your Windows computer"] > summary');
    await clickRow(p, 'win_cli_wsl'); await clickRow(p, 'win_cli_native');
    await p.click('details.plat[data-plat="On your Windows computer"] > summary');
    const after = await p.evaluate(() => ({badge: document.querySelector('[data-count-plat="On your Windows computer"]').textContent,
      hidden: !document.getElementById('win_cli_wsl').checkVisibility(), code: document.querySelector('[data-count-group="code"]').textContent}));
    check(/2/.test(after.badge) && after.hidden, 'P:C3 a re-folded group still reports its 2 picks', after);
    check(/2/.test(after.code), 'P:C4 the Claude Code group rolls up 2 picked', after.code);
    const order = await p.$$eval('details.pgroup', ds => ds.map(d => d.dataset.group).join(','));
    check(order === 'chat,proj,cw,code', 'P:O1 group order is chat, projects, tasks, Claude Code', order);
    check(await p.evaluate(() => !document.getElementById('code_rc') && !document.getElementById('ch_incognito')), 'P:O2 the generic Remote Control and Incognito boxes are gone');
    await p.click('#clearall');
    check(await p.evaluate(() => [...document.querySelectorAll('[data-count-plat],[data-count-group]')].every(e => e.textContent === '')), 'P:C5 Clear all resets the counts');
    await p.close();
  }

  // ---- vendor-impact facts and terminology (old V30, V47, V48, V49)
  {
    const p = await open();
    const cloudNote = await p.evaluate(() => { const el = document.getElementById('cloud-memory-note'); return {text: el ? el.textContent : '', hook: el && el.querySelector('a') ? el.querySelector('a').href : ''}; });
    check(['does not inherit', 'SessionStart', 'before memory assembly', 'same session', 'only in the sandbox', 'not synced'].every(t => cloudNote.text.includes(t))
          && cloudNote.hook === 'https://github.com/Adam-S-Daniel/_agent-guidance/blob/main/.claude/hooks/fleet-memory.sh',
          'P:V30a the cloud footnote distinguishes laptop memory from same-session hook instructions', cloudNote);
    check([readme, spec].every(doc => doc.includes('before memory assembly') && doc.includes('same session') && doc.includes('not synced') && doc.includes('fleet-memory.sh')) && !spec.includes('reads **only the repo'),
          'P:V30b README and SPEC qualify the cloud defaults with the configured hook exception');
    const repoLegend = await legendEntry(p, 'CLAUDE.md (repo; AGENTS.md fallback)');
    const rb = repoLegend ? repoLegend.text : '';
    check(repoLegend && rb.includes('v2.1.277+') && rb.includes('no project CLAUDE.md or CLAUDE.local.md') && rb.includes('working directory or above'), 'P:V47a the repo legend identifies the precise default fallback');
    check(rb.includes('CLAUDE.md takes precedence') && rb.includes('not combined automatically') && rb.includes('Project instructions in /config can change this choice')
          && repoLegend.links.some(l => l.href === 'https://code.claude.com/docs/en/memory#agents-md'), 'P:V47b the repo legend states precedence and the configurable choice');
    check(['Amazon Bedrock', 'Google Vertex AI', 'Microsoft Foundry', 'LLM gateways', 'sessions with telemetry disabled'].every(t => rb.includes(t)) && rb.includes('v2.1.281+')
          && repoLegend.links.some(l => l.text === 'Claude Code changelog' && l.href === 'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21281'), 'P:V47c the repo legend covers the provider expansion');
    const suiteRepo = readDoc('suite/claude-code-all.mermaid');
    check(suiteRepo.includes('Project notes file — CLAUDE.md') && suiteRepo.includes('or AGENTS.md when no CLAUDE.md') && suiteRepo.includes('Claude Code v2.1.277+'), 'P:V47h the generated static suite repo block includes the fallback and the version');
    await p.select('#scope', 'both');
    await setPick(p, 'code_web', true);
    let s = await syncOf(p);
    const briefRepo = s.ins.concat(s.sep).find(t => t.startsWith('CLAUDE.md (repo'));
    await p.click('#labelmode');
    s = await syncOf(p);
    const fullRepo = s.ins.concat(s.sep).find(t => t.startsWith('Project notes file'));
    check(!!briefRepo && briefRepo.startsWith('CLAUDE.md (repo; AGENTS.md fallback)'), 'P:V47e1 the sync summary uses the repo brief label', briefRepo);
    check(!!fullRepo && fullRepo.startsWith('Project notes file — CLAUDE.md (or AGENTS.md when no CLAUDE.md, Claude Code v2.1.277+), saved in the repo') && s.notes.some(n => /same repo/.test(n)), 'P:V47e2 full labels spell out the fallback and version; the generic same-repo caveat is shown', fullRepo);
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
    check(spec.replace(/\s+/g, ' ').includes('One-off Cowork sessions **keep nothing afterward** (they still read CLAUDE.md and your Instructions).'), 'P:V47i SPEC preserves the original one-off Cowork behavior');
    check(['typical short-path example', 'not a guaranteed encoding algorithm', 'session directories for paths over 200 characters', 'does not establish a new auto-memory hash algorithm',
           'CLAUDE_CODE_PROJECT_DIR_NAME', 'CLAUDE_CONFIG_DIR', 'v2.1.234', 'same config directory and project key', 'Run `/memory` to find the active memory location'].every(t => portable.includes(t)),
          'P:V48a the portable guide qualifies path examples and documents config and project-key boundaries');
    check(['permissions.blockReadsOutsideWorkingDirectories', 'project or local settings', 'not loaded into the prompt, recalled, indexed', 'memory extraction, or written to',
           'even when the chosen directory is inside the repo', 'workspace trust does not override'].every(t => portable.includes(t)), 'P:V48b repository-chosen auto memory is blocked for reads and writes even inside trusted repos');
    check(['commit the memory files and `.claude/settings.json`', 'setting alone does not track or commit them', 'can read committed memory when the active settings and permissions allow it'].every(t => portable.includes(t)),
          'P:V48c portable memory requires committed files and permission-aware hosted loading');
    check(['200 lines or 25KB', 'whichever comes first', 'excludes frontmatter and HTML comments', 'write succeeds in saving the file but returns an explicit error', 'not loaded at the next startup',
           'topic files', 'reads on demand', 'where the cut starts'].every(t => portable.includes(t)), 'P:V48d the guide documents startup limits, saved over-limit writes and on-demand topic files');
    const auto = await legendEntry(p, 'Auto memory (Mac / Windows / WSL)');
    check(auto && ['permissions.blockReadsOutsideWorkingDirectories', 'even inside the repo', '200 lines or 25KB', 'topic files load on demand'].every(t => auto.text.includes(t))
          && auto.links.some(a => a.href.endsWith('/docs/portable-memory.md')), 'P:V48e the auto-memory legend surfaces the permission and index caveats with the detailed guide');
    const cloudName = 'Claude Code on the web';
    const rows = await p.evaluate(() => ['code_web', 'mac_app_web', 'win_app_web'].map(id => document.getElementById(id).closest('label').textContent));
    check(rows.every(t => t.includes(cloudName) && /cloud sessions/i.test(t)), 'P:V49a every cloud checkbox row shows both session names', rows);
    await setPick(p, 'ch_standalone', true);
    s = await syncOf(p);
    check(s.sepText.includes('Claude Code on the web (cloud sessions)'), 'P:V49c the sync summary uses both cloud session names', s.sep);
    check([readme, spec].every(doc => doc.includes('Claude Code on the web (cloud sessions)')) && !readme.includes('on the web actually read?') && !spec.includes('on the web sessions'),
          'P:V49d README and SPEC keep the recognizable web name alongside cloud sessions');
    await p.close();
  }

  check(external.length === 0, 'Z1 no request left the page (only file: and data:)', external.slice(0, 5));
  check(pageErrors.length === 0, 'Z2 no page errors', pageErrors.slice(0, 5));

  await browser.close();
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length){ console.log('FAILED:', failures.join(' | ')); process.exit(1); }
})().catch(e => { console.error('HARNESS ERROR:', e.stack || e.message); process.exit(1); });
