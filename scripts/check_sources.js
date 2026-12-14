#!/usr/bin/env node
// Checks that every sentence in data/sources.json still appears on the Anthropic page it
// cites. The map went four months saying "Memory is chat-only" after the product changed;
// this is the check that would have said so.
//
//   node scripts/check_sources.js            fetch every page, exit 1 if a sentence is gone
//   node scripts/check_sources.js --json     same, machine-readable result on stdout
'use strict';
const fs = require('fs');
const path = require('path');

const SOURCES_PATH = path.join(__dirname, '..', 'data', 'sources.json');

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', mdash: '\u2014', ndash: '\u2013',
  rarr: '\u2192', middot: '\u00b7', hellip: '\u2026',
};

// One comparable form for page text and quotes: no tags, no markdown links, emphasis or
// code ticks, straight quotes, single spaces, no space before punctuation.
// keepScripts: the built page holds its notes and legend in script strings, so a check of
// index.html itself keeps them; a fetched page's scripts are noise and are dropped.
// This makes text comparable; it is not a sanitizer, and nothing it returns is rendered.
function normalize(input, { keepScripts = false } = {}){
  let text = String(input);
  if (!keepScripts) text = text.replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, ' ');
  return text
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, name) => (name.toLowerCase() in ENTITIES ? ENTITIES[name.toLowerCase()] : m))
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1')   // markdown link -> its text
    .replace(/[`*]/g, '')
    .replace(/\\(["'])/g, '$1')
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/ ([.,;:!?])/g, '$1')
    .trim();
}

function loadSources(file = SOURCES_PATH){
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (doc.schema !== 1 || !Array.isArray(doc.sources))
    throw new Error(`${file}: expected {"schema": 1, "sources": [...]}`);
  const ids = new Set();
  for (const src of doc.sources){
    if (!src.id || !/^https:\/\//.test(src.url || '') || !Array.isArray(src.quotes) || !src.quotes.length)
      throw new Error(`${file}: source "${src.id}" needs an id, an https url and at least one quote`);
    for (const q of src.quotes){
      const key = `${src.id}/${q.id}`;
      if (!q.id || !q.text || !q.backs || typeof q.shown !== 'boolean')
        throw new Error(`${file}: quote "${key}" needs id, text, backs and shown`);
      if (ids.has(key)) throw new Error(`${file}: duplicate quote id "${key}"`);
      ids.add(key);
    }
  }
  return doc;
}

// Which quotes are missing from a page's text.
function missingQuotes(pageText, quotes){
  const hay = normalize(pageText);
  return quotes.filter(q => !hay.includes(normalize(q.text)));
}

async function checkAll(doc, fetchImpl){
  const results = [];
  for (const src of doc.sources){
    let res;
    try {
      res = await fetchImpl(src.url, { redirect: 'follow', headers: { 'user-agent': 'claude-memory-map source check' } });
    } catch (err){
      results.push({ source: src.id, url: src.url, error: `fetch failed: ${err.message}`, missing: [] });
      continue;
    }
    if (!res.ok){
      results.push({ source: src.id, url: src.url, error: `HTTP ${res.status}`, missing: [] });
      continue;
    }
    const missing = missingQuotes(await res.text(), src.quotes);
    results.push({ source: src.id, url: src.url, error: null,
                   missing: missing.map(q => ({ id: q.id, text: q.text, backs: q.backs })) });
  }
  return results;
}

function report(results){
  const lines = [];
  let bad = 0;
  for (const r of results){
    if (r.error){ bad++; lines.push(`UNREACHABLE ${r.source}: ${r.error} (${r.url})`); continue; }
    if (!r.missing.length){ lines.push(`ok ${r.source}`); continue; }
    for (const q of r.missing){
      bad++;
      lines.push(`GONE ${r.source}/${q.id}: "${q.text}"\n     backs: ${q.backs}\n     page:  ${r.url}`);
    }
  }
  return { bad, text: lines.join('\n') };
}

async function main(argv){
  const results = await checkAll(loadSources(), fetch);
  const { bad, text } = report(results);
  if (argv.includes('--json')) process.stdout.write(JSON.stringify(results, null, 2) + '\n');
  else process.stdout.write(text + '\n');
  if (bad){
    process.stderr.write(`\n${bad} cited sentence(s) could not be confirmed. Re-read the page, then fix the map or data/sources.json.\n`);
    process.exitCode = 1;
  }
}

module.exports = { normalize, loadSources, missingQuotes, checkAll, report };

if (require.main === module)
  main(process.argv.slice(2)).catch(err => { process.stderr.write(`${err.stack || err}\n`); process.exitCode = 2; });
