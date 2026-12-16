// Test suite for picker v3: live rendering, redesigned selection UI, mobile friendliness.
// Run BEFORE implementation (red) and AFTER (green).
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const {spawnSync} = require('child_process');
const TARGET = 'file://' + path.resolve(__dirname, '../index.html');
const MERMAID_BUNDLE = path.resolve(__dirname, '../node_modules/mermaid/dist/mermaid.min.js');

// Browser launch resolution.
//   CI / serverless: CHROMIUM_PATH unset (or /tmp/chromium) -> @sparticuz/chromium args, headless shell.
//   Local: auto-detect a Chrome-for-Testing under ~/.cache/puppeteer (or CHROMIUM_PATH) -> desktop args.
//   Claude Code web: a Playwright-managed Chromium under $PLAYWRIGHT_BROWSERS_PATH
//   (/opt/pw-browsers there) -> desktop args, same as local.
//   Debug knobs (local only): HEADED=1 visible window, DEVTOOLS=1 open devtools, SLOWMO=<ms> per-step delay.
function detectLocalChrome(){
  const root = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome');
  try {
    for (const d of fs.readdirSync(root).filter(n => n.startsWith('linux-')).sort().reverse()){
      const exe = path.join(root, d, 'chrome-linux64', 'chrome');
      if (fs.existsSync(exe)) return exe;
    }
  } catch {}
  return null;
}
function detectPlaywrightChromium(){
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (!root) return null;
  const link = path.join(root, 'chromium');            // env-provided symlink, if any
  if (fs.existsSync(link)) return link;
  try {
    for (const d of fs.readdirSync(root).filter(n => /^chromium-\d+$/.test(n)).sort().reverse()){
      for (const exe of [path.join(root, d, 'chrome-linux64', 'chrome'),
                         path.join(root, d, 'chrome-linux', 'chrome')]){
        if (fs.existsSync(exe)) return exe;
      }
    }
  } catch {}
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
function check(cond, name){
  if (cond) { passes++; console.log('  PASS', name); }
  else { failures.push(name); console.log('  FAIL', name); }
}

(async () => {
  const opts = launchOptions();
  console.log(`Browser: ${path.basename(opts.executablePath)}  headless=${opts.headless}` +
    `${opts.devtools ? ' +devtools' : ''}${opts.slowMo ? ` slowMo=${opts.slowMo}ms` : ''}`);
  const browser = await puppeteer.launch(opts);

  async function freshPage(viewport, blockCdn=false, expandAll=true){
    const page = await browser.newPage();
    await page.setViewport(viewport);
    await page.setRequestInterception(true);
    page.on('request', r => {
      if (!r.url().includes('cdnjs')) return r.continue();
      if (blockCdn) return r.abort();
      // The page loads Mermaid with crossorigin="anonymous" and an SRI hash, so the
      // stand-in response needs a CORS header and must be byte-identical to cdnjs's file.
      r.respond({contentType:'application/javascript',
        headers:{'Access-Control-Allow-Origin':'*'},
        body: fs.readFileSync(MERMAID_BUNDLE)});
    });
    await page.goto(TARGET);
    if (expandAll) await page.evaluate(() =>
      document.querySelectorAll('#panel details').forEach(d => d.open = true));
    return page;
  }
  const DESKTOP = {width:1400, height:900};
  const MOBILE  = {width:390, height:844};
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function waitSvg(page, ms=3000){
    try { await page.waitForSelector('#diagram svg', {timeout: ms}); return true; }
    catch { return false; }
  }
  const diagText = page => page.$eval('#diagram', el => el.textContent).catch(()=> '');
  const setScope = async (page, v) => { try { await page.select('#scope', v); await sleep(250); } catch {} };

  // ---------- Mermaid pin: page URL, SRI hash and served bundle agree ----------
  // The page pins a cdnjs URL plus an integrity hash; the tests stand in for cdnjs with
  // node_modules/mermaid. All three (and package.json's devDependency) must move together.
  console.log('P1: Mermaid pin agreement');
  const pinPage = await freshPage(DESKTOP, true, false);
  const pin = await pinPage.evaluate(() => [...document.querySelectorAll('script[src]')]
    .filter(s => new URL(s.src).hostname === 'cdnjs.cloudflare.com')
    .map(s => ({path: new URL(s.src).pathname.split('/'), integrity: s.integrity,
                crossOrigin: s.crossOrigin})));
  await pinPage.close();
  const pinVersion = pin.length === 1 && pin[0].path.length === 6
    && pin[0].path.slice(0, 4).join('/') === '/ajax/libs/mermaid'
    && pin[0].path[5] === 'mermaid.min.js' ? pin[0].path[4] : null;
  const servedSri = 'sha384-' + crypto.createHash('sha384')
    .update(fs.readFileSync(MERMAID_BUNDLE)).digest('base64');
  const installed = JSON.parse(fs.readFileSync(
    path.resolve(__dirname, '../node_modules/mermaid/package.json'), 'utf8')).version;
  const declared = JSON.parse(fs.readFileSync(
    path.resolve(__dirname, '../package.json'), 'utf8')).devDependencies.mermaid;
  check(pinVersion !== null, 'P1a page loads exactly one cdnjs script, mermaid.min.js by version');
  check(pin.length === 1 && pin[0].integrity === servedSri && pin[0].crossOrigin === 'anonymous',
        `P1b page integrity matches the served bundle (${servedSri}) with crossorigin=anonymous`);
  check(pinVersion === installed && declared === installed,
        `P1c page version (${pinVersion}), devDependency (${declared}) and installed (${installed}) agree`);

  // ---------- DESKTOP: live behavior ----------
  console.log('D1-D2: live layout at load');
  let p = await freshPage(DESKTOP);
  check(await p.$('#go') === null, 'D1 no Show-my-map button (rendering is live)');
  const bothVisible = await p.evaluate(() => {
    const vis = el => el && el.offsetParent !== null;
    return vis(document.getElementById('panel')) && vis(document.getElementById('diagram'));
  });
  check(bothVisible, 'D2 selection panel and diagram area visible together at load');
  const emptyState = await diagText(p);
  check(/check|select/i.test(emptyState), 'D2b empty state invites action');

  console.log('D3-D5: live re-render on change');
  await p.click('#ch_standalone');
  check(await waitSvg(p), 'D3 svg appears after checking a box (no button press)');
  let t = await diagText(p);
  check(t.includes('standalone'), 'D3b chart reflects selection');
  await p.click('#cw_remote_project');
  await sleep(900);
  t = await diagText(p);
  check(t.includes('Cowork'), 'D4 chart live-updates when another box is checked');
  await p.click('#ch_standalone');  // uncheck
  await sleep(900);
  t = await diagText(p);
  check(!t.includes('Chats not inside a Project') && t.includes('Tasks in the cloud'),
        'D5 chart live-updates on uncheck: standalone chat leaves, the remote task stays');

  console.log('D6: live cowork/chat interplay');
  await p.close(); p = await freshPage(DESKTOP);
  await p.click('#cw_remote_project'); await p.click('#ch_standalone');
  await sleep(900);
  t = await diagText(p);
  check(/one memory across chat and tasks in the cloud/i.test(t) && !/chat-only/i.test(t) && !t.includes('Could not render'),
        'D6 chat+remote-cowork selection renders the shared-memory flow (no render error)');

  console.log('D7-D8: clear-all and live count');
  await p.close(); p = await freshPage(DESKTOP);
  await p.click('#ch_standalone'); await p.click('#cw_remote_project');
  await sleep(900);
  const countTxt = await p.$eval('#selcount', el => el.textContent).catch(()=> '');
  check(/2/.test(countTxt), 'D8 selection count shows 2');
  const clearBtn = await p.$('#clearall');
  check(clearBtn !== null, 'D7a Clear-all control exists');
  if (clearBtn){
    await p.click('#clearall'); await sleep(900);
    const anyChecked = await p.evaluate(() =>
      [...document.querySelectorAll('input[type=checkbox]')].some(c => c.checked));
    check(!anyChecked, 'D7b Clear-all unchecks everything');
    check(/check|select/i.test(await diagText(p)), 'D7c empty state returns after clear');
  } else { failures.push('D7b (skipped)', 'D7c (skipped)'); }
  await p.close();

  // ---------- MOBILE ----------
  console.log('M1-M5: mobile (390x844)');
  p = await freshPage(MOBILE);
  const noOverflow = await p.evaluate(() =>
    document.scrollingElement.scrollWidth <= window.innerWidth + 1);
  check(noOverflow, 'M1 no horizontal page overflow');
  const stacked = await p.evaluate(() => {
    const a = document.getElementById('panel').getBoundingClientRect();
    const cEl = document.getElementById("canvas"); if (!cEl) return false; const b = cEl.getBoundingClientRect();
    return b.top >= a.top && a.width > window.innerWidth * 0.85 && b.width > window.innerWidth * 0.85;
  });
  check(stacked, 'M2 panel and map stack full-width on mobile');
  const rowOk = await p.evaluate(() => {
    const vis = [...document.querySelectorAll('label')].filter(l => l.getBoundingClientRect().height > 0);
    return vis.length >= 8 && vis.every(l => l.getBoundingClientRect().height >= 40);
  });
  check(rowOk, 'M4 every visible checkbox row is a >=40px touch target');
  await p.click('#ch_standalone');
  await sleep(1200);
  const barVisible = await p.evaluate(() => {
    const el = document.getElementById('mobilebar');
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return getComputedStyle(el).display !== 'none' && r.height > 0 && r.bottom <= window.innerHeight + 1;
  });
  check(barVisible, 'M3a sticky bottom bar appears after first selection');
  if (barVisible){
    await p.click('#viewmap'); await sleep(700);
    const inView = await p.evaluate(() => {
      const r = document.getElementById('diagram').getBoundingClientRect();
      return r.top >= -20 && r.top < window.innerHeight;
    });
    check(inView, 'M3b View-map scrolls the chart into view');
  } else failures.push('M3b (skipped)');
  const fitDefault = await p.evaluate(() => {
    const svg = document.querySelector('#diagram svg'); if (!svg) return false;
    return svg.getBoundingClientRect().width <= document.getElementById('diagram').clientWidth + 2
      && document.getElementById('fitbtn').textContent.includes('Actual');
  });
  check(fitDefault, 'M5a mobile defaults to fit-width (overview first)');
  const toggleWorks = await p.evaluate(async () => {
    document.getElementById('fitbtn').click();
    await new Promise(r => setTimeout(r, 300));
    return document.getElementById('fitbtn').textContent.includes('Fit');
  });
  check(toggleWorks, 'M5b toggle switches to actual size');
  const mobLabel = await p.evaluate(async () => {
    const btn = document.querySelector('#syncmob .labelmode-m');
    if (!btn) return false;
    const before = btn.textContent;
    btn.click();
    await new Promise(r => setTimeout(r, 300));
    return document.querySelector('#syncmob .labelmode-m').textContent !== before;
  });
  check(mobLabel, 'M5c phone layout has a reachable brief/full labels toggle');
  await p.close();

  // ---------- regressions (must hold in v3) ----------
  console.log('R: semantics regressions');
  p = await freshPage(DESKTOP);
  await p.click('#win_app_rc_wsl'); await sleep(900);
  t = await diagText(p);
  check(t.includes('CLI in WSL') && !t.includes('User CLAUDE.md — Windows'),
        'R1 client-only desktop app keeps Windows home out');
  await p.close();
  p = await freshPage(DESKTOP);
  await p.click('#cw_local_noproj'); await p.click('#win_cli_native');
  await sleep(900); t = await diagText(p);
  check(t.includes('Folder instructions') && t.includes('CLAUDE.md') && !t.includes('repo/project folder'),
        'R2 folder instructions + repo-only CLAUDE.md term');
  check(await p.evaluate(() => !document.getElementById('cw_desktop') && !document.getElementById('cw_standalone')),
        'R2b old Cowork checkboxes removed');
  check((await p.$eval('.cnt[data-grp="cw"]', el => el.textContent)).includes('of 4'),
        'R2c Cowork badge counts 4');
  await p.close();
  p = await freshPage(DESKTOP, true);
  await p.click('#ch_standalone'); await sleep(1500);
  t = await diagText(p);
  check(t.includes('failed to load') && t.includes('flowchart LR'),
        'R3 CDN failure falls back to banner + source');
  await p.close();

  // ---------- N: RC propagation + sync summary + iPhone 17 viewport ----------
  console.log('N1: remote-control checkbox propagation');
  p = await freshPage(DESKTOP);
  await p.click('#win_app_rc_wsl'); await sleep(300);
  check(await p.$eval('#win_cli_wsl', el => el.checked), 'N1a checking RC-WSL checks the WSL CLI box');
  await p.click('#win_cli_wsl'); await sleep(300);
  check(await p.$eval('#win_app_rc_wsl', el => !el.checked), 'N1b unchecking the host unchecks dependent RC box');
  const gone = await p.evaluate(() => !document.getElementById('mac_app_rc'));
  check(gone, 'N1c Mac remote-control checkbox removed');
  const cwSubgrps = await p.evaluate(() =>
    [...document.querySelectorAll('.card[data-tint="cw"] .subgrp')].map(el => el.textContent));
  check(cwSubgrps.some(t => t.includes('Tasks in the cloud')) && cwSubgrps.some(t => t.includes('Tasks on your computer')),
        'N1d Tasks card has Tasks in the cloud and Tasks on your computer subgroups');
  await p.close();

  console.log('N2: live sync summary above the chart');
  p = await freshPage(DESKTOP);
  await setScope(p, 'both');
  const syncAboveChart = await p.evaluate(() => {
    const s = document.getElementById('syncdesk'), d = document.getElementById('diagram');
    return s && d && s.getBoundingClientRect().top < d.getBoundingClientRect().top;
  });
  check(syncAboveChart, 'N2a sync panel exists above the chart');
  await p.click('#win_cli_wsl'); await p.click('#win_vscode_wsl'); await sleep(900);
  let sync = await p.$eval('#syncdesk', el => el.textContent);
  check(sync.includes('WSL home') && sync.includes('CLAUDE.md'),
        'N2b two WSL contexts: WSL home + project notes in sync');
  await p.click('#win_cli_native'); await sleep(900);
  sync = await p.$eval('#syncdesk', el => el.textContent);
  const inSyncPart = await p.$eval('#syncdesk .insync', el => el.textContent);
  const notSyncPart = await p.$eval('#syncdesk .notsync', el => el.textContent);
  check(inSyncPart.includes('CLAUDE.md') && !inSyncPart.includes('WSL home'),
        'N2c adding native Windows: only project notes stay fully in sync');
  check(notSyncPart.includes('WSL home') && notSyncPart.includes('Windows home'),
        'N2d homes listed as not shared');
  await p.click('#ch_standalone'); await sleep(900);
  check((await p.$eval('#syncdesk .insync', el => el.textContent)).toLowerCase().includes('none'),
        'N2e chat + code: nothing spans the whole selection');
  sync = await p.$eval('#syncdesk', el => el.textContent);
  const n2fItems = await p.$$eval('#syncdesk .syncitem', els => els.map(e => e.textContent).join('|'));
  await p.click('#labelmode'); await sleep(400);
  const n2fFull = await p.$eval('#syncdesk', el => el.textContent);
  await p.click('#labelmode'); await sleep(400);
  check(n2fItems.includes('Your memory') && n2fFull.includes('used across your chats, Claude Duet and tasks in the cloud')
        && !sync.includes('Chat memory')
        && !/memory summary|memory edits|Memory from chat history/.test(n2fItems),
        'N2f official term "Your memory" with cross-chat scope, no legacy or invented store label');
  await p.close();

  console.log('Z: full-screen title and centered actual-size map');
  p = await freshPage(DESKTOP);
  check((await p.title()).startsWith('Claude Memory Map'), 'Z1 page title names the tool');
  await p.click('#ch_standalone'); await p.click('#ch_project'); await sleep(1500);
  const centered = await p.evaluate(() => {
    const d = document.getElementById('diagram');
    const mx = d.scrollWidth - d.clientWidth, my = d.scrollHeight - d.clientHeight;
    return { fit: d.classList.contains('fit'), mx, my, sl: d.scrollLeft, st: d.scrollTop };
  });
  check(!centered.fit && (centered.mx <= 2 || Math.abs(centered.sl - centered.mx / 2) <= 2)
        && (centered.my <= 2 || Math.abs(centered.st - centered.my / 2) <= 2),
        'Z2 desktop opens at actual size scrolled to the map center');
  await p.close();

  console.log('L: one-item-per-line + brief/full label modes');
  p = await freshPage(DESKTOP);
  await setScope(p, 'both');
  await p.click('#win_cli_wsl'); await p.click('#win_vscode_wsl'); await sleep(900);
  const lineLayout = await p.evaluate(() => {
    const items = [...document.querySelectorAll('#syncdesk .insync .syncitem')];
    if (items.length !== 3) return {ok:false, n:items.length};
    const [a,b] = items.map(i => i.getBoundingClientRect());
    return {ok: Math.abs(a.top - b.top) > 8, n:items.length};
  });
  check(lineLayout.ok, 'L1 in-sync items render one per line (3 split stores)');
  let txt = await p.$eval('#syncdesk', el => el.textContent);
  check(txt.includes('WSL home') && txt.includes('Legend'),
        'L2a brief mode is default and a legend exists');
  check(txt.includes('auto memory') && txt.includes('~/.claude'),
        'L2b legend defines the jargon (auto memory, ~/.claude)');
  await p.click('#labelmode'); await sleep(400);
  txt = await p.$eval('#syncdesk', el => el.textContent);
  check(txt.includes('WSL file system'), 'L3 full mode spells out the store');
  await p.click('#labelmode'); await sleep(400);
  txt = await p.$eval('#syncdesk .insync', el => el.textContent);
  check(txt.includes('CLAUDE.md (repo; AGENTS.md fallback)'), 'L4a repo fallback in brief label (code-only)');
  await p.click('#cw_local_project'); await sleep(900);
  txt = await p.$$eval('#syncdesk .syncitem', els => els.map(el => el.textContent).join('|'));
  check(txt.includes('CLAUDE.md (repo; AGENTS.md fallback)') && !txt.includes('CLAUDE.md (repo/project folder)')
        && txt.includes('Folder instructions') && !txt.includes('Cowork folder instructions'),
        'L4b adding tasks keeps the repo-only term and lists Folder instructions');
  await p.click('#win_cli_native'); await sleep(900);   // a Windows-home context so winhome is listed
  await p.click('#labelmode'); await sleep(300);
  txt = await p.$eval('#syncdesk', el => el.textContent);
  check(txt.includes('C:\\Users\\you\\.claude') && !txt.includes('C:\\\\Users'),
        'L5 Windows path renders with single backslashes in full labels');
  await p.close();

  console.log('N3: iPhone 17 — sync summary stays in viewport during selection');
  p = await freshPage({width:393, height:852});
  await p.click('#ch_standalone'); await sleep(900);
  await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight * 0.4));
  await sleep(400);
  const glanceable = await p.evaluate(() => {
    const s = document.getElementById('syncmob');
    if (!s) return false;
    const r = s.getBoundingClientRect();
    const visible = getComputedStyle(s).display !== 'none' && r.top >= 0 && r.bottom <= window.innerHeight;
    const someRow = [...document.querySelectorAll('label')].some(l => {
      const lr = l.getBoundingClientRect();
      return lr.top > r.bottom && lr.bottom < window.innerHeight;
    });
    return visible && someRow;
  });
  check(glanceable, 'N3 sync summary and checkbox rows share the iPhone 17 viewport mid-scroll');
  await p.close();

  console.log('S: I\u2019m-interested-in scope selector');
  p = await freshPage(DESKTOP);
  const s1 = await p.evaluate(() => {
    const el = document.getElementById('scope');
    return el && el.closest('header') !== null ? el.value : null;
  });
  check(s1 === 'across', 'S1 selector exists in header, defaults to across-projects');
  await p.click('#win_cli_wsl'); await p.click('#win_vscode_wsl'); await sleep(900);
  let stxt = await p.$eval('#syncdesk', el => el.textContent);
  let sin = await p.$eval('#syncdesk .insync', el => el.textContent);
  check(sin.includes('User CLAUDE.md'), 'S2a across: user CLAUDE.md in sync');
  let sitems = await p.$$eval('#syncdesk .syncitem', els => els.map(e => e.textContent).join('|'));
  check(!sitems.includes('Auto memory') && !sitems.includes('CLAUDE.md (repo; AGENTS.md fallback)'),
        'S2b across: per-project stores filtered out of the lists');
  await setScope(p, 'within');
  sin = await p.$eval('#syncdesk .insync', el => el.textContent);
  stxt = await p.$eval('#syncdesk', el => el.textContent);
  check(sin.includes('Auto memory') && sin.includes('CLAUDE.md (repo; AGENTS.md fallback)'),
        'S3a within: auto memory + repo fallback in sync');
  sitems = await p.$$eval('#syncdesk .syncitem', els => els.map(e => e.textContent).join('|'));
  check(!sitems.includes('User CLAUDE.md'), 'S3b within: cross-project stores filtered out of the lists');
  await setScope(p, 'both');
  stxt = await p.$eval('#syncdesk', el => el.textContent);
  check(stxt.includes('User CLAUDE.md') && stxt.includes('Auto memory'),
        'S4 both: every store class shown');
  await p.close();

  console.log('P/T: profile preferences + umbrella terminology');
  p = await freshPage(DESKTOP);
  await p.click('#ch_standalone'); await sleep(900);
  let pitems = await p.$$eval('#syncdesk .syncitem', els => els.map(e => e.textContent).join('|'));
  check(pitems.includes('Instructions for Claude'), 'P1 chat context surfaces Instructions for Claude under across-lens');
  let ptxt = await diagText(p);
  check(ptxt.includes('Instructions for Claude'), 'P3 chart shows the Instructions-for-Claude store');
  await p.close();
  p = await freshPage(DESKTOP);
  await p.click('#cw_remote_noproj'); await sleep(900);
  pitems = await p.$$eval('#syncdesk .syncitem', els => els.map(e => e.textContent).join('|'));
  check(pitems.includes('Instructions for Claude') && !pitems.includes('Cowork global instructions'),
        'P2 Cowork sessions receive Instructions for Claude, which now holds Cowork global instructions');
  const trm = await p.evaluate(() => ({
    h2: document.querySelector('.canvasbar h2').textContent,
    opts: [...document.querySelectorAll('#scope option')].map(o => o.textContent).join('|'),
  }));
  check(trm.h2.includes('What Claude remembers'), 'T1 heading uses the umbrella phrase, not generic memory');
  check(trm.opts.includes('remembered across') && trm.opts.includes('remembered within'),
        'T2 scope options use remembered-across/within phrasing');
  await p.close();

  console.log('E: profile-preferences field elaboration');
  p = await freshPage(DESKTOP);
  await p.click('#ch_standalone'); await sleep(900);
  let etxt = await p.$eval('#syncdesk', el => el.textContent);
  check(!etxt.includes('call you') && etxt.includes('keep these in mind'),
        'E1 legend quotes the official description, fields demoted');
  const foot = await p.$$eval('.fine', els => els.map(e => e.textContent).join(' '));
  check(foot.includes('call you') && foot.includes('describes your work'),
        'E1b lightweight Profile fields live in the footnote');
  let echart = await diagText(p);
  check(echart.includes('Instructions for Claude') && !echart.includes('call you'),
        'E2 chart node carries the shipping label only');
  await p.evaluate(() => document.getElementById('labelmode').click()); await sleep(300);
  etxt = await p.$$eval('#syncdesk .syncitem', els => els.map(e => e.textContent).join('|'));
  check(etxt.includes('free-text'), 'E3 full label mentions the free-text field');
  await p.close();

  console.log('SC: scope-dependent checkbox disabling');
  const rowOf = id => { const el = document.getElementById(id); return el ? el.closest('label') : null; };
  p = await freshPage(DESKTOP);
  let sc = await p.evaluate(() => ({
    web: document.getElementById('code_web').disabled,
    appweb: document.getElementById('win_app_web').disabled,
    chat: document.getElementById('ch_standalone').disabled,
    note: (document.getElementById('code_web')?.closest('label')?.querySelector('.scopenote')?.textContent) || '',
  }));
  check(sc.web && sc.appweb && !sc.chat, 'SC1 across-lens disables web sessions only');
  check(sc.note.includes('across'), 'SC1b disabled row explains why');
  await setScope(p, 'within');
  sc = await p.evaluate(() => ({
    web: document.getElementById('code_web').disabled,
    chat: document.getElementById('ch_standalone').disabled,
    note: (document.getElementById('ch_standalone')?.closest('label')?.querySelector('.scopenote')?.textContent) || '',
  }));
  check(!sc.web && sc.chat, 'SC2 within-lens disables standalone chats only');
  check(sc.note.includes('project'), 'SC2b note explains the within gap');
  await setScope(p, 'both');
  sc = await p.evaluate(() =>
    ['code_web','win_app_web','mac_app_web','ch_standalone'].every(i => !document.getElementById(i).disabled));
  check(sc, 'SC3 both-lens disables nothing');
  await p.click('#code_web'); await sleep(400);
  await setScope(p, 'across');
  sc = await p.evaluate(() => ({
    disabled: document.getElementById('code_web').disabled,
    dimmed: !!document.getElementById('code_web')?.closest('label')?.classList.contains('scopedim'),
  }));
  check(!sc.disabled && sc.dimmed, 'SC4 a checked box stays operable when scope turns against it');
  await p.click('#code_web'); await sleep(400);
  check(await p.$eval('#code_web', el => el.disabled), 'SC4b once unchecked it disables');
  await p.close();

  console.log('CW: Cowork remote/local split + shared account memory');
  p = await freshPage(DESKTOP);
  await p.click('#ch_standalone'); await p.click('#cw_remote_project'); await sleep(900);
  t = await diagText(p);
  check(/one memory across chat and tasks in the cloud/i.test(t) && !/chat-only/i.test(t),
        'CW1a chat + remote Cowork project draws one memory across chat and cloud Cowork');
  let cwSync = await p.$eval('#syncdesk', el => el.textContent);
  check(cwSync.includes('Memory is shared between Chat and Claude Cowork when Cowork runs in the cloud')
        && !cwSync.includes('Memory is chat-only'),
        'CW1b sync notes cite the shared-memory line, not the retired chat-only line');
  const cwIn = await p.$eval('#syncdesk .insync', el => el.textContent);
  check(cwIn.includes('Your memory') && cwIn.includes('Instructions for Claude'),
        'CW1c standalone chat and remote Cowork share account memory and Instructions for Claude');
  await p.close();

  p = await freshPage(DESKTOP);
  await p.click('#cw_remote_noproj'); await sleep(900);
  t = await diagText(p);
  check(t.includes("Anthropic's servers") && t.includes('files Claude delivers'),
        'CW2a remote-noproj diagram names Anthropic’s servers and delivered files');
  let cwItems = await p.$$eval('#syncdesk .syncitem', els => els.map(e => e.textContent).join('|'));
  check(cwItems.includes('Your memory') && !cwItems.includes('Cowork global instructions'),
        'CW2b remote-noproj sync lists account memory and no separate Cowork global instructions');
  check(t.includes('Your memory — topics Claude saves as you chat') && !t.includes('Global instructions — Settings → Cowork'),
        'CW2c remote Cowork alone brings the account memory store into the diagram');
  await p.close();

  p = await freshPage(DESKTOP);
  await p.click('#cw_local_project'); await sleep(900);
  t = await diagText(p);
  check(t.includes('On one computer — tasks there'), 'CW3a local project memory sits in the on-one-computer group');
  await p.close();
  p = await freshPage(DESKTOP);
  await p.click('#ch_project'); await p.click('#cw_remote_project'); await sleep(900);
  t = await diagText(p);
  const cw3Page = await p.evaluate(() => document.body.textContent);
  const cw3Code = await p.evaluate(() => compose({ch_project:true, cw_remote_project:true}).code);
  check(!t.includes('On one computer — tasks there') && t.includes('Project memory — one per project')
        && /C6R <--.*--> S3/.test(cw3Code) && /C2 <--.*--> S3/.test(cw3Code) && !/\bS7\b/.test(cw3Code),
        'CW3b adding a remote project draws project memory S3 shared with project chats, and no S7');
  check(!/isn.t documented yet|not yet documented/.test(cw3Page),
        'CW3c page no longer calls Cowork project memory undocumented');
  await p.close();

  p = await freshPage(DESKTOP);
  await setScope(p, 'within');
  const cw4 = await p.evaluate(() => ({
    disabled: document.getElementById('cw_remote_noproj').disabled,
    note: document.getElementById('cw_remote_noproj').closest('label').querySelector('.scopenote').textContent,
  }));
  check(cw4.disabled && cw4.note.length > 0, 'CW4a within-scope disables remote-noproj with a scopenote');
  await setScope(p, 'across');
  const cw4b = await p.evaluate(() => ['cw_remote_project','cw_remote_noproj','cw_local_project','cw_local_noproj']
    .every(id => !document.getElementById(id).disabled));
  check(cw4b, 'CW4b across-scope leaves all cw contexts enabled');
  await p.close();

  p = await freshPage(DESKTOP);
  await p.click('#ch_standalone'); await p.click('#cw_remote_noproj'); await sleep(900);
  const cwLegend = await p.$eval('#syncdesk', el => el.textContent);
  check(cwLegend.includes('One memory across chat, Duet and tasks in the cloud') && !cwLegend.includes('chat-only'),
        'CW5 legend explains the one shared memory');
  await p.close();

  p = await freshPage(DESKTOP);
  await p.click('#ch_standalone'); await p.click('#cw_local_noproj'); await sleep(900);
  t = await diagText(p);
  const cwLocalItems = await p.$$eval('#syncdesk .notsync .syncitem', els => els.map(e => e.textContent).join('|'));
  check(t.includes('NOT SHARED — memory from tasks that ran only on your computer stays with those tasks') && !t.includes('Could not render'),
        'CW6a local Cowork draws the no-memory edge from account memory');
  check(/Your memory.*only in: Standalone chats/.test(cwLocalItems),
        'CW6b local Cowork does not share account memory in the sync summary');
  await p.close();

  console.log('PJ: Claude Projects with a coordinator and threads');
  p = await freshPage(DESKTOP);
  await setScope(p, 'both');
  await p.click('#pj_coord'); await p.click('#pj_thread_cloud'); await sleep(900);
  t = await diagText(p);
  check(t.includes('Project coordinator') && t.includes('Threads in the cloud') && t.includes('MEMORY.md')
        && t.includes('Project instructions') && !t.includes('Could not render'),
        'PJ1 coordinator + cloud threads render project memory and instructions');
  check(t.includes('CLAUDE.md') && t.includes('Instructions for Claude') && t.includes('Context tab'),
        'PJ2 cloud threads also reach the repo CLAUDE.md, Instructions for Claude and project files');
  const pjIn = await p.$eval('#syncdesk .insync', el => el.textContent);
  const pjOut = await p.$eval('#syncdesk .notsync', el => el.textContent);
  check(pjIn.includes('Project memory files') && pjIn.includes('Project instructions')
        && pjIn.includes('Instructions for Claude') && pjOut.includes('CLAUDE.md') && pjOut.includes('only in: Project threads (cloud)'),
        'PJ3 coordinator and cloud threads share project memory and instructions; the repo file is threads-only');
  check((await p.$eval('.cnt[data-grp="proj"]', el => el.textContent)).includes('2 of 3'),
        'PJ4 Projects badge counts 2 of 3');
  await p.click('#pj_thread_local'); await sleep(900);
  t = await diagText(p);
  const pjHints = await p.$eval('#hints', el => el.textContent);
  const pjSync = await p.$eval('#syncdesk', el => el.textContent);
  check(t.includes('NOT LOADED') && pjHints.includes('Claude Code session in a folder there')
        && pjSync.includes('but not with its memory files'),
        'PJ5 a thread on your computer shows project memory as not loaded, with a hint and a sync note');
  check(/Project memory files[^|]*only in: Project conversation \(coordinator\), Project threads \(cloud\)/.test(
          await p.$$eval('#syncdesk .notsync .syncitem', els => els.map(e => e.textContent).join('|'))),
        'PJ6 project memory is kept separate from threads on your computer');
  await p.click('#win_cli_wsl'); await sleep(900);
  t = await diagText(p);
  check(t.includes('when it runs here') && !(await p.$eval('#hints', el => el.textContent)).includes('folder there'),
        'PJ7 with a local side selected, the local thread links to that side instead of hinting');
  await p.close();

  p = await freshPage(DESKTOP);
  await setScope(p, 'across');
  const pjScope = await p.evaluate(() => ['pj_coord','pj_thread_cloud','pj_thread_local','duet']
    .every(id => !document.getElementById(id).disabled));
  await p.click('#pj_thread_cloud'); await sleep(400);
  const pjAcross = await p.$$eval('#syncdesk .syncitem', els => els.map(e => e.textContent).join('|'));
  check(pjScope && pjAcross.includes('Instructions for Claude') && !pjAcross.includes('Project memory files'),
        'PJ8 across-scope keeps Projects rows enabled and shows only what crosses projects');
  await p.close();

  console.log('DU: Claude Duet');
  p = await freshPage(DESKTOP);
  await p.click('#duet'); await p.click('#ch_standalone'); await sleep(900);
  t = await diagText(p);
  check(t.includes('Claude Duet') && t.includes('uses and adds to your memory') && t.includes('working notes')
        && !t.includes('Could not render'),
        'DU1 Duet renders with the shared memory and its working notes');
  const duIn = await p.$eval('#syncdesk .insync', el => el.textContent);
  const duOut = await p.$eval('#syncdesk .notsync', el => el.textContent);
  check(duIn.includes('Your memory') && duOut.includes('Duet working notes'),
        'DU2 Duet shares account memory with standalone chats; its working notes stay separate');
  const duNote = await p.$$eval('#syncdesk .syncnote', els => els.map(e => e.textContent).join(' '));
  const duAlone = await p.evaluate(() => compose({duet:true}).code);
  const duRepo = await p.evaluate(() => compose({duet:true, code_web:true}).code);
  check(duNote.includes('starts with no working folder') && !/\bS4\b/.test(duAlone)
        && /^S4 x-\. "✕ NOT LOADED — Duet starts with no working folder[^\n]*\(observed\)" \.-x DU$/m.test(duRepo),
        'DU3 Duet loads no CLAUDE.md: a sync note always, and a no-flow edge from the repo CLAUDE.md when it is on the map');
  await p.close();

  console.log('CH: past-chat search node');
  p = await freshPage(DESKTOP);
  await p.click('#ch_standalone'); await p.click('#duet'); await sleep(900);
  const chCode = await p.evaluate(() => compose({ch_standalone:true, duet:true}).code);
  t = await diagText(p);
  check(/^\s*CH\["Your past chats/m.test(chCode) && /\bDU -\.[^\n]*\.-> CH\b/.test(chCode)
        && t.includes('Your past chats — searched when you ask') && !t.includes('Could not render'),
        'CH1 standalone chat + Duet draws node CH and an edge from DU to CH');
  await p.close();

  console.log('CP: classic project chats use account memory alongside project memory');
  p = await freshPage(DESKTOP);
  await p.click('#ch_standalone'); await p.click('#ch_project'); await sleep(900);
  t = await diagText(p);
  const cpIn = await p.$eval('#syncdesk .insync', el => el.textContent);
  check(t.includes('Use account memory') && t.includes('chats outside of projects') && cpIn.includes('Your memory'),
        'CP1 project chats draw account memory alongside project memory, and the summary shares it');
  await p.close();

  p = await freshPage(DESKTOP);
  await setScope(p, 'both');
  await p.click('#ch_project'); await p.click('#cw_remote_project'); await sleep(900);
  const cpmIn = await p.$eval('#syncdesk .insync', el => el.textContent);
  check(cpmIn.includes('Project memory'),
        'CP2 project chat + remote task in a project share Project memory (In sync across your selection)');
  await p.close();

  console.log('WM: Cowork web + mobile remote-session notes');
  p = await freshPage(DESKTOP);
  const wmSub = await p.$eval('.card[data-tint="cw"] .cardsub', el => el.textContent);
  check(wmSub.includes('claude.ai') && wmSub.includes('mobile app'),
        'WM1 Cowork card names the web and mobile surfaces');
  const wmFoot = await p.$$eval('.fine', els => els.map(e => e.textContent).join(' '));
  check(wmFoot.includes('laptop closed') && wmFoot.includes('no device online'),
        'WM2 footnote: work continues laptop-closed, scheduled tasks need no device online');
  check(wmFoot.includes('projects and artifacts'),
        'WM3 shared home spans projects and artifacts');
  check(wmFoot.includes('local files and browser') && wmFoot.includes('single entry point')
        && !wmFoot.includes('Max plan first') && !wmFoot.includes('“Beta” button'),
        'WM4 footnote describes the merged chat and Cowork experience, without the retired rollout notes');
  await p.close();

  console.log('SETX: chat memory Settings node correction');
  p = await freshPage(DESKTOP);
  await p.click('#ch_standalone'); await sleep(900);
  t = await diagText(p);
  check(t.includes('Settings → Your Claude') && t.includes('Generate memory from chats') && !t.includes('Capabilities'),
        'SETX chat-memory Settings node points at Settings → Your Claude, not the legacy Capabilities page');
  await p.close();

  console.log('C: collapsible sections with X-of-Y badges');
  p = await freshPage(DESKTOP, false, false);   // keep natural collapsed state
  const c1 = await p.evaluate(() => ({
    macHidden: document.getElementById('mac_cli').getBoundingClientRect().height === 0,
    winHidden: document.getElementById('win_cli_wsl').getBoundingClientRect().height === 0,
    chatVisible: document.getElementById('ch_standalone').getBoundingClientRect().height > 0,
  }));
  check(c1.macHidden && c1.winHidden && c1.chatVisible,
        'C1 Mac and Windows groups collapsed by default; chat leaves visible');
  const badges = await p.evaluate(() => ({
    mac: document.querySelector('.cnt[data-grp="mac"]').textContent,
    win: document.querySelector('.cnt[data-grp="win"]').textContent,
  }));
  check(badges.mac.includes('0 of 4') && badges.win.includes('0 of 7'),
        'C2 collapsed groups show 0-of-Y indicators');
  await p.click('summary.plat[data-grp="win"]'); await sleep(300);
  await p.click('#win_cli_wsl'); await p.click('#win_cli_native'); await sleep(400);
  await p.click('summary.plat[data-grp="win"]'); await sleep(300);
  const after = await p.evaluate(() => ({
    badge: document.querySelector('.cnt[data-grp="win"]').textContent,
    hidden: document.getElementById('win_cli_wsl').getBoundingClientRect().height === 0,
    codeBadge: document.querySelector('.cnt[data-grp="code"]').textContent,
  }));
  check(after.badge.includes('2 of 7') && after.hidden,
        'C3 re-collapsed group still reports 2 of 7');
  check(after.codeBadge.includes('2 of 12'), 'C4 product card rolls up 2 of 12');
  const order = await p.evaluate(() => {
    const cards = [...document.querySelectorAll('#panel details.card')].map(d => d.dataset.tint);
    return { cards: cards.join(','), noRc: !document.getElementById('code_rc'),
             noIncog: !document.getElementById('ch_incognito') };
  });
  check(order.cards === 'chat,proj,cw,code', 'O1 card order is chat, projects, cowork, code');
  check(order.noRc && order.noIncog, 'O2 generic Remote Control and Incognito boxes removed');
  await p.click('#clearall'); await sleep(400);
  check((await p.$eval('.cnt[data-grp="win"]', el => el.textContent)).includes('0 of 7'),
        'C5 Clear all resets badges');
  await p.close();

  // Vendor-impact checks use the DOM and Mermaid parser with a local bundle, without rendering or timers.
  console.log('V30/V47/V48/V49: vendor-impact facts and terminology');
  p = await freshPage(DESKTOP);
  const readDoc = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
  const readme = readDoc('README.md');
  const spec = readDoc('prototypes/SPEC.md');
  const portable = readDoc('docs/portable-memory.md');
  const cloudNote = await p.evaluate(() => {
    const el = document.getElementById('cloud-memory-note');
    return {text: el?.textContent || '', hook: el?.querySelector('a')?.href};
  });
  check(cloudNote.text.includes('does not inherit') && cloudNote.text.includes('SessionStart')
        && cloudNote.text.includes('before memory assembly') && cloudNote.text.includes('same session')
        && cloudNote.text.includes('only in the sandbox') && cloudNote.text.includes('not synced')
        && cloudNote.hook === 'https://github.com/Adam-S-Daniel/_agent-guidance/blob/main/.claude/hooks/fleet-memory.sh',
        'V30a cloud footnote distinguishes laptop memory from same-session hook instructions');
  check([readme, spec].every(doc => doc.includes('before memory assembly')
        && doc.includes('same session') && doc.includes('not synced') && doc.includes('fleet-memory.sh'))
        && !spec.includes('reads **only the repo'),
        'V30b README and SPEC qualify cloud defaults with the configured hook exception');

  const repoLegend = await p.$eval('#syncdesk .legend', el => {
    const dt = [...el.querySelectorAll('dt')].find(term => term.textContent === 'CLAUDE.md (repo; AGENTS.md fallback)');
    const dd = dt?.nextElementSibling;
    return {title: dt?.textContent || '', body: dt?.nextElementSibling?.textContent || '',
      docs: dd?.querySelector('a')?.href || '',
      changelog: [...(dd?.querySelectorAll('a') || [])].find(link => link.textContent === 'Claude Code changelog')?.href || ''};
  });
  check(repoLegend.title === 'CLAUDE.md (repo; AGENTS.md fallback)'
        && repoLegend.body.includes('v2.1.277+')
        && repoLegend.body.includes('no project CLAUDE.md or CLAUDE.local.md')
        && repoLegend.body.includes('working directory or above'),
        'V47a repo legend identifies precise default fallback');
  check(repoLegend.body.includes('CLAUDE.md takes precedence')
        && repoLegend.body.includes('not combined automatically')
        && repoLegend.body.includes('Project instructions in /config can change this choice')
        && repoLegend.docs === 'https://code.claude.com/docs/en/memory#agents-md',
        'V47b repo legend states precedence and configurable choice');
  check(['Amazon Bedrock', 'Google Vertex AI', 'Microsoft Foundry', 'LLM gateways',
         'sessions with telemetry disabled'].every(provider => repoLegend.body.includes(provider))
        && repoLegend.body.includes('v2.1.281+')
        && repoLegend.changelog === 'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21281',
        'V47c repo legend covers provider expansion');
  const repoDiagram = await p.evaluate(async () => {
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(compose({code_web:true}).code);
    const vertices = diagram.db.getVertices();
    const repo = vertices instanceof Map ? vertices.get('S4') : vertices.S4;
    return repo.text;
  });
  check(repoDiagram.includes('Project notes file — CLAUDE.md')
        && repoDiagram.includes('or AGENTS.md when no CLAUDE.md')
        && repoDiagram.includes('Claude Code v2.1.277+'),
        'V47d parsed repo diagram node shows fallback and version');
  const suiteRepoText = fs.readFileSync(path.resolve(__dirname, '../suite/claude-code-all.mermaid'), 'utf8');
  check(suiteRepoText.includes('Project notes file — CLAUDE.md')
        && suiteRepoText.includes('or AGENTS.md when no CLAUDE.md')
        && suiteRepoText.includes('Claude Code v2.1.277+'),
        'V47h generated static suite repo block includes fallback and version');

  const repoLabels = await p.evaluate(() => {
    document.getElementById('code_web').checked = true;
    document.getElementById('scope').value = 'both';
    labelMode = 'brief'; updateSync();
    const get = id => [...document.querySelectorAll('#' + id + ' .syncitem')]
      .map(el => el.textContent).find(text => text.includes('CLAUDE.md (repo') || text.startsWith('Project notes file —'));
    const brief = [get('syncdesk'), get('syncmob')];
    labelMode = 'full'; updateSync();
    return {brief, full: [get('syncdesk'), get('syncmob')],
      notes: [...document.querySelectorAll('#syncdesk .syncnote')].map(el => el.textContent)};
  });
  check(repoLabels.brief.every(label => label === 'CLAUDE.md (repo; AGENTS.md fallback)')
        && repoLabels.full.every(label => label ===
          'Project notes file — CLAUDE.md (or AGENTS.md when no CLAUDE.md, Claude Code v2.1.277+), saved in the repo')
        && repoLabels.notes.some(note => note.includes('Repo instruction sync assumes')),
        'V47e desktop and mobile sync use repo brief/full labels and generic caveat');
  const readmeRepo = readme.split('The repo store shows')[1]?.split('## Repository layout')[0] || '';
  const specRepo = spec.split('The repo node shows')[1]?.split('### Sync semantics')[0] || '';
  check(readmeRepo.includes('CLAUDE.md (repo; AGENTS.md fallback)')
        && spec.includes('Project notes file — CLAUDE.md (or AGENTS.md when no CLAUDE.md, Claude Code v2.1.277+)')
        && [readmeRepo, specRepo].every(doc => doc.includes('CLAUDE.local.md')
          && doc.includes('working directory or above') && doc.includes('/config')
          && doc.replace(/\s+/g, ' ').includes('CLAUDE.md` takes precedence')
          && doc.includes('https://code.claude.com/docs/en/memory#agents-md')
          && doc.includes('https://code.claude.com/docs/en/memory#when-agents-md-support-is-unavailable')),
        'V47f README and SPEC describe fallback, precedence, and choice');
  check((readme.match(/https:\/\/github.com\/anthropics\/claude-code\/releases\/tag\/v2\.1\.277/g) || []).length === 1
        && (readme.match(/https:\/\/github.com\/anthropics\/claude-code\/blob\/main\/CHANGELOG\.md#21281/g) || []).length === 1
        && !readme.includes('releases/tag/v2.1.281')
        && !spec.includes('github.com/anthropics/claude-code/releases/tag/')
        && [readmeRepo, specRepo].every(doc => doc.includes('v2.1.281')
          && ['Amazon Bedrock', 'Google Vertex AI', 'Microsoft Foundry', 'LLM gateways',
              'sessions with telemetry disabled'].every(provider => doc.includes(provider))
          && doc.includes('https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21281'))
        && !spec.includes('owner naming'),
        'V47g v2.1.277 release link and v2.1.281 changelog attribution are correct');
  check(spec.replace(/\s+/g, ' ').includes('One-off Cowork sessions **keep nothing afterward** (they still read CLAUDE.md and your Instructions).'),
        'V47i SPEC preserves the original one-off Cowork behavior');

  check(portable.includes('typical short-path example') && portable.includes('not a guaranteed encoding algorithm')
        && portable.includes('session directories for paths over 200 characters')
        && portable.includes('does not establish a new auto-memory hash algorithm')
        && portable.includes('CLAUDE_CODE_PROJECT_DIR_NAME') && portable.includes('CLAUDE_CONFIG_DIR')
        && portable.includes('v2.1.234') && portable.includes('same config directory and project key')
        && portable.includes('Run `/memory` to find the active memory location'),
        'V48a portable guide qualifies path examples and documents config and project-key boundaries');
  check(portable.includes('permissions.blockReadsOutsideWorkingDirectories')
        && portable.includes('project or local settings') && portable.includes('not loaded into the prompt, recalled, indexed')
        && portable.includes('memory extraction, or written to')
        && portable.includes('even when the chosen directory is inside the repo')
        && portable.includes('workspace trust does not override'),
        'V48b repository-chosen auto memory is blocked for reads and writes even inside trusted repos');
  check(portable.includes('commit the memory files and `.claude/settings.json`')
        && portable.includes('setting alone does not track or commit them')
        && portable.includes('can read committed memory when the active settings and permissions allow it'),
        'V48c portable memory requires committed files and permission-aware hosted loading');
  check(portable.includes('200 lines or 25KB') && portable.includes('whichever comes first')
        && portable.includes('excludes frontmatter and HTML comments')
        && portable.includes('write succeeds in saving the file but returns an explicit error')
        && portable.includes('not loaded at the next startup') && portable.includes('topic files')
        && portable.includes('reads on demand') && portable.includes('where the cut starts'),
        'V48d guide documents startup limits, saved over-limit writes, and on-demand topic files');
  await p.evaluate(() => { labelMode = 'brief'; updateSync(); });
  const legend = await p.$eval('#syncdesk .legend', el => el.textContent);
  check(legend.includes('permissions.blockReadsOutsideWorkingDirectories') && legend.includes('even inside the repo')
        && legend.includes('200 lines or 25KB') && legend.includes('topic files load on demand')
        && await p.$eval('#syncdesk .legend', el => [...el.querySelectorAll('a')]
          .some(a => a.href.endsWith('/docs/portable-memory.md'))),
        'V48e auto-memory legend surfaces permission and index caveats with the detailed guide');

  const cloudName = 'Claude Code on the web (cloud sessions)';
  check(await p.evaluate(name => ['code_web','mac_app_web','win_app_web'].every(id =>
    document.getElementById(id).closest('label').textContent.includes(name)), cloudName),
    'V49a all cloud checkbox rows show both session names');
  const cloudDiagram = await p.evaluate(async () => {
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(
      compose({mac_app_web:true,win_app_web:true}).code);
    const vertices = diagram.db.getVertices();
    const cloud = vertices instanceof Map ? vertices.get('C5') : vertices.C5;
    return {cloud: cloud.text, edges: diagram.db.getEdges().map(({start,end,text}) => ({start,end,text}))};
  });
  check(cloudDiagram.cloud.includes(cloudName) && ['MAPP','WAPP'].every(start =>
        cloudDiagram.edges.some(edge => edge.start === start && edge.end === 'C5'
          && edge.text.includes(cloudName))),
        'V49b runtime diagram node and both desktop launch edges show both names');
  const cloudSync = await p.evaluate(() => {
    document.getElementById('scope').value = 'both';
    document.getElementById('code_web').checked = true;
    document.getElementById('ch_standalone').checked = true;
    updateSync();
    return document.getElementById('syncdesk').querySelector('.notsync').textContent;
  });
  check(cloudSync.includes(cloudName), 'V49c sync summary uses both cloud session names');
  check([readme, spec].every(doc => doc.includes(cloudName))
        && !readme.includes('on the web actually read?') && !spec.includes('on the web sessions'),
        'V49d README and SPEC keep the recognizable web name alongside cloud sessions');
  await p.close();

  await browser.close();
  console.log(`\n${passes} passed, ${failures.length} failed`);
  if (failures.length){ console.log('FAILED:', failures.join(' | ')); process.exit(1); }
})().catch(e => { console.error('HARNESS ERROR:', e.message); process.exit(1); });
