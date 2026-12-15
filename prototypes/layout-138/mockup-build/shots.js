// usage: node shots.js <index.html> <outdir> [filter]
const { chromium } = require('playwright'); const path = require('path'); const fs = require('fs');
const [,, page_, outdir, filter] = process.argv;
const LIST = [
 ['01','first-visit','empty'],
 ['02','chat-only','assembled'], ['03','chat-only','chip-detail'],
 ['04','mac-dev','assembled'], ['05','mac-dev','chip-detail'],
 ['06','windows-wsl-dev','picking'], ['07','windows-wsl-dev','assembled'], ['08','windows-wsl-dev','chip-detail'], ['09','windows-wsl-dev','setup-on'],
 ['10','adam-everything','picking'], ['11','adam-everything','assembled'], ['12','adam-everything','chip-detail'], ['13','adam-everything','setup-on'],
 ['14','phone','picking'], ['15','phone','assembled'], ['16','phone','chip-detail'], ['17','phone','setup-on'],
];
(async () => {
  fs.mkdirSync(outdir, {recursive: true});
  const b = await chromium.launch();
  const report = [];
  for (const [nn, s, st] of LIST) {
    if (filter && !(`${nn}-${s}-${st}`).includes(filter)) continue;
    const phone = s === 'phone';
    const ctx = await b.newContext({viewport: {width: phone ? 390 : 1600, height: phone ? 844 : 1000}, deviceScaleFactor: 2,
                                    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce'});
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
    await p.goto('file://' + path.resolve(page_) + `#s=${s}&st=${st}&shot=1`);
    await p.waitForFunction(() => document.body.dataset.ready === '1');
    await p.waitForTimeout(250);
    const m = await p.evaluate(() => ({sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
      chips: document.querySelectorAll('.chip[data-chip]').length, lit: document.querySelectorAll('.chip[data-chip]:not(.dim)').length,
      small: [...document.querySelectorAll('.chip[data-chip],.prow,.scard,button,select')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.height < 44; }).length}));
    const file = path.join(outdir, `${nn}-${s}-${st}.png`);
    const sheet = phone && st === 'chip-detail';
    await p.screenshot({path: file, fullPage: !sheet});
    report.push(`${nn}-${s}-${st}: chips ${m.chips} lit ${m.lit} scrollW ${m.sw}/${m.cw}${phone ? ' under44 ' + m.small : ''}${errs.length ? ' ERR ' + errs.join(' | ') : ''}`);
    await ctx.close();
  }
  await b.close();
  console.log(report.join('\n'));
})();
