'use strict';
// Unit tests for scripts/check_sources.js. No network: pages are stubbed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { normalize, loadSources, missingQuotes, checkAll, report } = require('../scripts/check_sources.js');

const page = body => ({ ok: true, status: 200, text: async () => body });

test('normalize makes HTML, markdown and typographic variants comparable', () => {
  assert.strictEqual(normalize('<p>Cowork sessions don&rsquo;t&nbsp;use   <b>memory</b>.</p>'),
                     "Cowork sessions don't use memory.");
  assert.strictEqual(normalize('reads the index file `MEMORY.md` when it **starts**'),
                     'reads the index file MEMORY.md when it starts');
  assert.strictEqual(normalize('connected through [Remote Control](https://example.com/rc#start)'),
                     'connected through Remote Control');
  assert.strictEqual(normalize('turn off \u201cUse account memory\u201d &#39;now&#39; &#x2014; ok'),
                     'turn off "Use account memory" \'now\' \u2014 ok');
  assert.strictEqual(normalize('<script>var x = "Use account memory";</script>kept'), 'kept');
  assert.strictEqual(normalize('<SCRIPT type="x">a</script >kept<style media="all">b</style\n>too'), 'kept too');
});

test('missingQuotes reports only the sentences a page no longer has', () => {
  const quotes = [{ id: 'a', text: "don't use memory" }, { id: 'b', text: 'Memory is chat-only' }];
  const missing = missingQuotes('<p>Local sessions don&#39;t use memory.</p>', quotes);
  assert.deepStrictEqual(missing.map(q => q.id), ['b']);
});

test('checkAll separates a gone sentence from an unreachable page', async () => {
  const doc = { schema: 1, sources: [
    { id: 'kept', url: 'https://example.com/kept', quotes: [{ id: 'q', text: 'still here', backs: 'x', shown: false }] },
    { id: 'changed', url: 'https://example.com/changed', quotes: [{ id: 'q', text: 'old fact', backs: 'an edge', shown: false }] },
    { id: 'down', url: 'https://example.com/down', quotes: [{ id: 'q', text: 'anything', backs: 'x', shown: false }] },
    { id: 'throws', url: 'https://example.com/throws', quotes: [{ id: 'q', text: 'anything', backs: 'x', shown: false }] },
  ] };
  const fetchStub = async url => {
    if (url.endsWith('/kept')) return page('<p>it is still here</p>');
    if (url.endsWith('/changed')) return page('<p>a new fact</p>');
    if (url.endsWith('/down')) return { ok: false, status: 503, text: async () => '' };
    throw new Error('socket closed');
  };
  const results = await checkAll(doc, fetchStub);
  assert.deepStrictEqual(results.map(r => [r.source, r.error, r.missing.length]), [
    ['kept', null, 0], ['changed', null, 1], ['down', 'HTTP 503', 0], ['throws', 'fetch failed: socket closed', 0],
  ]);
  const { bad, text } = report(results);
  assert.strictEqual(bad, 3);
  assert.match(text, /GONE changed\/q: "old fact"/);
  assert.match(text, /backs: an edge/);
  assert.match(text, /UNREACHABLE down: HTTP 503/);
  assert.match(text, /^ok kept$/m);
});

test('data/sources.json is well formed and its pages are Anthropic pages', () => {
  const doc = loadSources();
  assert.ok(doc.sources.length >= 3);
  for (const src of doc.sources)
    assert.match(new URL(src.url).hostname, /(^|\.)claude\.com$/, `${src.id} cites a non-Anthropic host`);
});

test('loadSources rejects a quote without the fields the report needs', () => {
  const tmp = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'sources-')), 'sources.json');
  fs.writeFileSync(tmp, JSON.stringify({ schema: 1, sources: [
    { id: 's', url: 'https://example.com/', quotes: [{ id: 'q', text: 'no backs field', shown: true }] }] }));
  assert.throws(() => loadSources(tmp), /needs id, text, backs and shown/);
});

test('every quote marked shown appears on the built page, and the retired claim does not', () => {
  const built = normalize(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8'), { keepScripts: true });
  for (const src of loadSources().sources)
    for (const q of src.quotes.filter(x => x.shown))
      assert.ok(built.includes(normalize(q.text)), `index.html no longer shows ${src.id}/${q.id}`);
  assert.ok(!/memory is chat-only/i.test(built), 'index.html still carries the retired chat-only claim');
});

test('a quote is marked shown exactly when the built page carries it', () => {
  // the flag is what the weekly source report tells the reader ("the page shows this sentence"), so it may not drift
  // either way: a quote the map started citing in a link's details is shown, and one it stopped citing is not
  const built = normalize(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8'), { keepScripts: true });
  const wrong = [];
  for (const src of loadSources().sources)
    for (const q of src.quotes)
      if (built.includes(normalize(q.text)) !== q.shown) wrong.push(`${src.id}/${q.id} is ${q.shown ? '' : 'not '}marked shown`);
  assert.deepStrictEqual(wrong, []);
});

test('the page says "this computer" in its own words; only a quoted sentence says "your computer"', () => {
  const quote = /\u201c[^\u201d]*\u201d|&ldquo;[\s\S]*?&rdquo;|\\"[\s\S]*?\\"/g;
  const own = text => (text.replace(quote, ' ').match(/.{0,60}\byour computer\b.{0,30}/gi) || []);
  assert.deepStrictEqual(own('a thread on your computer; Anthropic: \u201cruns on your computer\u201d'), ['a thread on your computer; Anthropic:  ']);
  const root = path.join(__dirname, '..');
  const files = ['data/model.json', 'data/reach-sources.json', ...fs.readdirSync(path.join(root, 'src', 'page')).filter(f => /\.(js|html)$/.test(f)).map(f => 'src/page/' + f)];
  const bad = files.flatMap(f => fs.readFileSync(path.join(root, f), 'utf8').split('\n').flatMap(own).map(t => f + ': ' + t));
  assert.deepStrictEqual(bad, []);
});

test('no link in the built page reads as a page of the site that hosts it', () => {
  // adamdaniel.ai checks every built file for links to pages it never wrote, and it reads each file as text, scripts
  // included (cms-platform, e2e/site-link-crawler.spec.js: the pattern below is its own). A tag that a script puts
  // together around a variable reads to it as a link to a missing page, and the site then refuses the update.
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const anchor = /<a\b[^>]*?\bhref\s*=\s*("([^"]*)"|'([^']*)')/gi;
  const elsewhere = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
  const local = [];
  let found = 0;
  for (let m = anchor.exec(html); m !== null; m = anchor.exec(html)) {
    const href = m[2] !== undefined ? m[2] : m[3];
    found += 1;
    if (href && !href.startsWith('#') && !elsewhere.test(href)) local.push(href);
  }
  assert.ok(found > 0, 'the built page holds no links at all, so this check read nothing');
  assert.deepStrictEqual(local, []);
});
