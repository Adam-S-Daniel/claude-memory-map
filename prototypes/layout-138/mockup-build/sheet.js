const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path');
const dir = process.argv[2];
const files = fs.readdirSync(dir).filter(f => /^\d\d-.*\.png$/.test(f) && !f.startsWith('00-')).sort();
const css = `body{margin:0;background:#ECE7DC;font-family:'Caladea',serif;color:#3D3A34;padding:28px}
h1{font-weight:normal;font-size:26px;margin:0 0 4px}p{margin:0 0 20px;font:14px Carlito,sans-serif;color:#6B675E}
.g{display:grid;grid-template-columns:repeat(6,1fr);gap:18px}
figure{margin:0;background:#FDFBF7;border:1px solid #D6CFC0;padding:8px}
.im{height:420px;overflow:hidden;border:1px solid #E4DFD4;background:#fff}
img{width:100%;display:block}
.ph .im img{width:62%;margin:0 auto}
figcaption{font:13px Carlito,sans-serif;margin-top:6px}figcaption b{font-family:'JetBrains Mono',monospace;font-size:11.5px;font-weight:normal}`;
const html = `<style>${css}</style><h1>Claude Memory Map, redesigned: mockup shots (issue 138)</h1>
<p>Each tile is the top of a full-page shot in mockups/shots/. Scenario × stage; tiles 14–17 are the 390 px phone layout.</p><div class="g">` +
 files.map(f => `<figure class="${f.includes('-phone-') ? 'ph' : ''}"><div class="im"><img src="file://${path.resolve(dir, f)}"></div><figcaption><b>${f}</b></figcaption></figure>`).join('') + '</div>';
(async () => { const b = await chromium.launch(); const p = await b.newPage({viewport: {width: 1800, height: 900}, deviceScaleFactor: 2});
  const tmp = path.resolve(dir, '..', '_sheet.html'); fs.writeFileSync(tmp, html);
  await p.goto('file://' + tmp); await p.waitForLoadState('load');
  await p.screenshot({path: path.join(dir, '00-overview.png'), fullPage: true}); fs.unlinkSync(tmp); await b.close(); console.log('sheet', files.length); })();
