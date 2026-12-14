'use strict';
// Tests for data/model.json: the model's data is complete, evidenced and not dead.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const root = path.resolve(__dirname, '..');
const model = JSON.parse(fs.readFileSync(path.join(root, 'data', 'model.json'), 'utf8'));
const sources = JSON.parse(fs.readFileSync(path.join(root, 'data', 'sources.json'), 'utf8'));

function python(code) {
  const r = spawnSync('python3', ['-c', code], {cwd: path.join(root, 'src'), encoding: 'utf8'});
  assert.equal(r.status, 0, `python failed: ${r.stderr}`);
  return r.stdout;
}
const generator = python('import build_picker2 as b; print(b.JS_GENERATOR)');
const suiteSelections = JSON.parse(python(
  'import json, generate_suite as g; print(json.dumps([ids for _, ids in g.SUITE.values()]))'));
// the 22 checkbox ids: a lexical token list in build_picker3.py
const pickerSource = fs.readFileSync(path.join(root, 'src', 'build_picker3.py'), 'utf8');
const ids = [...pickerSource.match(/const IDS = \[([^\]]*)\]/)[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]);

const quoteIds = new Set();
for (const s of sources.sources) for (const q of s.quotes) quoteIds.add(`${s.id}/${q.id}`);

test('the picker lists the 22 checkbox ids', () => {
  assert.equal(ids.length, 22);
});

test('every edge has evidence: a real quote, an observed key or an inferred reason', () => {
  for (const [id, edge] of Object.entries(model.edges)) {
    assert.equal(typeof edge.text, 'string', `${id} has no text`);
    const kinds = Object.keys(edge.evidence || {});
    assert.equal(kinds.length, 1, `${id} needs exactly one of quote, observed, inferred`);
    const [kind] = kinds;
    const value = edge.evidence[kind];
    assert.ok(['quote', 'observed', 'inferred'].includes(kind), `${id}: unknown evidence kind ${kind}`);
    assert.ok(typeof value === 'string' && value.trim() !== '', `${id}: empty ${kind}`);
    if (kind === 'quote') assert.ok(quoteIds.has(value), `${id} names missing quote ${value}`);
    if (kind === 'observed') assert.ok(edge.text.includes('(observed)'), `${id} is observed but its text lacks "(observed)"`);
  }
});

test('an edge that says "(observed)" carries observed evidence', () => {
  for (const [id, edge] of Object.entries(model.edges))
    if (edge.text.includes('(observed)')) assert.ok(edge.evidence.observed, `${id} says (observed) without observed evidence`);
});

test('every node, edge and hint is used by compose() for some selection', () => {
  const used = {nodes: new Set(), edges: new Set(), hints: new Set(), nodeSuffixes: new Set()};
  const tracked = name => new Proxy(model[name], {
    get(target, key) { if (typeof key === 'string') used[name].add(key); return target[key]; },
  });
  const instrumented = {...model};
  for (const name of Object.keys(used)) instrumented[name] = tracked(name);
  const selections = [...ids.map(i => [i]), ids, ...suiteSelections];
  const run = new Function('MODEL', 'sels',
    generator + '\nreturn sels.map(s => compose(Object.fromEntries(s.map(i => [i, true]))));');
  const results = run(instrumented, selections);
  assert.equal(results.length, selections.length);
  for (const name of Object.keys(used)) {
    const dead = Object.keys(model[name]).filter(k => !used[name].has(k));
    assert.deepEqual(dead, [], `model.${name} has entries compose() never uses`);
  }
  // group ids are read as a whole when styled, so check by name in the generator instead
  for (const id of Object.keys(model.subgraphs))
    assert.ok(new RegExp(`\\b${id}\\b`).test(generator), `subgraph ${id} is never drawn by compose()`);
});

test('node classes name real nodes, and every node has a class', () => {
  const classed = Object.values(model.nodeClass).flat();
  for (const n of classed) assert.ok(n in model.nodes, `nodeClass names unknown node ${n}`);
  assert.deepEqual(Object.keys(model.nodes).filter(n => !classed.includes(n)), [], 'nodes without a class');
});

test('every store a session lists has a brief label, a full label and a scope', () => {
  const stores = new Set(model.sessions.flatMap(s => s.stores));
  for (const store of stores) {
    assert.ok(model.storeBrief[store], `STORE_BRIEF lacks ${store}`);
    assert.ok(model.storeFull[store], `STORE_FULL lacks ${store}`);
    assert.ok(['across', 'within'].includes(model.scope[store]), `SCOPE_OF lacks ${store}`);
  }
  for (const table of ['storeBrief', 'storeFull', 'scope'])
    assert.deepEqual(Object.keys(model[table]).filter(k => !stores.has(k)), [], `${table} has stores no session lists`);
  for (const s of model.sessions) assert.ok(ids.includes(s.id), `session ${s.id} is not a checkbox id`);
});

test('every legend entry has a term and html', () => {
  assert.ok(model.legend.length > 0);
  for (const l of model.legend) assert.ok(l.term && l.html, 'legend entry missing term or html');
});
