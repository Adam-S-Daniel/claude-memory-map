const { chromium } = require('playwright'); const fs=require('fs');
(async()=>{ const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1200,height:900}, deviceScaleFactor:2});
const css=`body{margin:10px;font-family:sans-serif;background:#fff}
.t{font-size:14px;fill:#222}.ts{font-size:12px;fill:#444}.th{font-size:14px;font-weight:500;fill:#222}
.arr{stroke:#888}
.c-blue rect,rect.c-blue{fill:#e6f0fb;stroke:#6a93c8}.c-purple rect,rect.c-purple{fill:#efe9fb;stroke:#8f78c8}
.c-green rect,rect.c-green{fill:#e7f5ea;stroke:#6aa877}.c-coral rect,rect.c-coral{fill:#fcebe4;stroke:#d08a6e}
.c-gray rect,rect.c-gray{fill:#f2f1ee;stroke:#aaa}.c-teal rect{fill:#dff3f0;stroke:#3c9c8e}.c-amber rect,rect.c-amber{fill:#fbf1dc;stroke:#c9a36b}
.c-red rect,rect.c-red{fill:#fbe3e1;stroke:#c25b52}.c-pink rect,rect.c-pink{fill:#fbe4ee;stroke:#c86b93}`;
await p.setContent(`<style>${css}</style>`+fs.readFileSync('layout.svg','utf8'));
await p.screenshot({path:'layout.png',fullPage:true}); await b.close();})();
