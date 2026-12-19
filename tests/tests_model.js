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
// the page's checkbox ids: model.picker, the one tree both views share
const ids = model.picker.groups.flatMap(g => g.rows.filter(r => r.id).map(r => r.id));
// the ids compose() (the static suite's Mermaid generator) understands; the page no longer uses it
const COMPOSE_IDS = ['ch_standalone', 'ch_project', 'duet', 'pj_coord', 'pj_thread_cloud', 'pj_thread_local',
  'mac_app_local', 'mac_app_web', 'mac_cli', 'mac_vscode', 'win_app_local', 'win_app_web', 'win_app_rc_wsl',
  'win_cli_native', 'win_cli_wsl', 'win_vscode_wsl', 'win_vscode_local', 'code_web',
  'cw_remote_project', 'cw_remote_noproj', 'cw_local_project', 'cw_local_noproj'];

const quoteIds = new Set();
for (const s of sources.sources) for (const q of s.quotes) quoteIds.add(`${s.id}/${q.id}`);

test('the picker lists 24 unique checkbox ids, with decision 10 applied', () => {
  assert.equal(ids.length, 24);
  assert.equal(new Set(ids).size, ids.length, 'duplicate checkbox ids');
  for (const gone of ['win_app_rc_wsl', 'rc_phone', 'pj_thread_local', 'pj_thread_cloud', 'subagents', 'duet_chat', 'duet_own'])
    assert.ok(!ids.includes(gone), `${gone} should not be a checkbox`);
  for (const id of ['duet', 'remote_control', 'pj_coord', 'pj_thread_local_wsl', 'pj_thread_local_win', 'wsl_scripted', 'routines'])
    assert.ok(ids.includes(id), `${id} is missing`);
});

const observedPublic = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'observed-memory.json'), 'utf8'));
// 'observed-memory:<surface>@<side>:<store>.<mode>', '...:flag.<flag>' or '...:att.<attachment>': true when the public file shows it
function observedInData(key) {
  const m = /^observed-memory:([a-z0-9:_-]+)@([a-z0-9_-]+):([a-z0-9_]+)\.([a-z0-9_]+)$/.exec(key);
  if (!m) return null;
  const [, surface, side, what, name] = m;
  const group = observedPublic.groups.find(g => g.surface === surface && g.side === side);
  if (!group) return false;
  if (what === 'flag') return group.flags[name] === true;
  if (what === 'att') return group.attachment_types[name] === true;
  return Boolean(group.stores[what] && group.stores[what][name] === true);
}

test('every edge has evidence: a quote or an inferred reason, and/or an observed key', () => {
  for (const [id, edge] of Object.entries(model.edges)) {
    assert.equal(typeof edge.text, 'string', `${id} has no text`);
    const ev = edge.evidence || {};
    const kinds = Object.keys(ev).sort();
    assert.ok(kinds.length >= 1 && kinds.every(k => ['quote', 'observed', 'inferred'].includes(k)), `${id}: evidence kinds ${kinds}`);
    assert.ok(!(ev.inferred !== undefined && kinds.length > 1), `${id}: inferred stands alone`);
    assert.ok(!(ev.quote !== undefined && ev.inferred !== undefined), `${id}: quote and inferred together`);
    for (const kind of kinds) {
      const values = kind === 'observed' && Array.isArray(ev.observed) ? ev.observed : [ev[kind]];
      assert.ok(values.length > 0, `${id}: empty ${kind} list`);
      for (const value of values)
        assert.ok(typeof value === 'string' && value.trim() !== '', `${id}: empty ${kind}`);
    }
    if (ev.quote !== undefined) assert.ok(quoteIds.has(ev.quote), `${id} names missing quote ${ev.quote}`);
    if (ev.observed !== undefined) assert.ok(edge.text.includes('(observed)'), `${id} is observed but its text lacks "(observed)"`);
  }
});

test('an edge that says "(observed)" carries observed evidence', () => {
  for (const [id, edge] of Object.entries(model.edges))
    if (edge.text.includes('(observed)')) assert.ok(edge.evidence.observed, `${id} says (observed) without observed evidence`);
});

test('every observed-memory key is shown by data/observed-memory.json', () => {
  for (const [id, edge] of Object.entries(model.edges)) {
    const keys = [].concat(edge.evidence.observed || []);
    for (const key of keys.filter(k => k.startsWith('observed-memory:')))
      assert.equal(observedInData(key), true, `${id}: ${key} is not observed in data/observed-memory.json`);
  }
  assert.equal(observedInData('observed-memory:duet@cloud-ccs:no_such_store.loaded'), false);
  assert.equal(observedInData('observed-memory:bad key'), null);
});

test('every node, edge and hint is used by compose() for some selection', () => {
  const used = {nodes: new Set(), edges: new Set(), hints: new Set(), nodeSuffixes: new Set()};
  const tracked = name => new Proxy(model[name], {
    get(target, key) { if (typeof key === 'string') used[name].add(key); return target[key]; },
  });
  const instrumented = {...model};
  for (const name of Object.keys(used)) instrumented[name] = tracked(name);
  const selections = [...COMPOSE_IDS.map(i => [i]), COMPOSE_IDS, ...suiteSelections];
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
  for (const s of model.sessions)
    for (const pick of s.picks || [s.id]) assert.ok(ids.includes(pick), `session ${s.id} names ${pick}, not a checkbox id`);
  // every checkbox is some session, except Remote Control, which adds no memory of its own
  const covered = new Set(model.sessions.flatMap(s => s.picks || [s.id]));
  assert.deepEqual(ids.filter(i => !covered.has(i)), ['remote_control']);
});

test('every legend entry has a term and html', () => {
  assert.ok(model.legend.length > 0);
  for (const l of model.legend) assert.ok(l.term && l.html, 'legend entry missing term or html');
});

// ---------- the Columns / Constellation model (issue 138, decision 11) ----------
const cols = model.columns.list;
const cards = new Map(cols.flatMap(c => c.cards.map(k => [k.id, {col: c, card: k}])));
const groupIds = new Set(observedPublic.groups.map(g => `${g.surface}@${g.side}`));
const placements = cols.flatMap(c => Object.entries(c.chips).flatMap(([band, list]) =>
  list.map(p => ({col: c, band, p}))));

function checkEvidence(where, ev, {allowObserved = true} = {}) {
  const kinds = ['observed', 'quote', 'inferred'].filter(k => ev[k] !== undefined);
  assert.ok(kinds.length >= 1, `${where}: no evidence`);
  assert.ok(!(ev.inferred !== undefined && kinds.length > 1), `${where}: inferred stands alone`);
  if (ev.inferred !== undefined) assert.ok(typeof ev.inferred === 'string' && ev.inferred.length > 20, `${where}: inferred needs a reason`);
  for (const q of ev.quote || []) assert.ok(quoteIds.has(q), `${where}: missing quote ${q}`);
  for (const key of ev.observed || []) {
    assert.ok(allowObserved, `${where}: claims observed key ${key}`);
    assert.equal(observedInData(key), true, `${where}: ${key} is not observed in data/observed-memory.json`);
  }
}

test('columns: six columns in the settled order, cloud then computer', () => {
  assert.deepEqual(cols.map(c => c.id), ['chat', 'proj', 'cloud', 'wsl', 'win', 'mac']);
  assert.deepEqual(cols.map(c => c.side), ['cloud', 'cloud', 'cloud', 'computer', 'computer', 'computer']);
  assert.deepEqual(model.columns.bands.map(b => b.id), ['start', 'during', 'after']);
  for (const c of cols) {
    assert.ok(model.homes[c.home], `${c.id}: unknown home ${c.home}`);
    for (const band of Object.keys(c.chips)) assert.ok(['start', 'during', 'after'].includes(band));
    if (c.side === 'computer') for (const p of c.codePicks) assert.ok(ids.includes(p), `${c.id}: codePick ${p}`);
  }
});

test('cards: unique ids, picks are checkbox ids, and evidence for every session card', () => {
  assert.equal(cards.size, cols.reduce((n, c) => n + c.cards.length, 0), 'duplicate card ids');
  const lit = new Set();
  for (const [id, {card}] of cards) {
    if (card.auto) assert.ok(card.picks === undefined, `${id}: auto cards have no picks`);
    else {
      assert.ok(card.picks.length > 0, `${id}: no picks`);
      for (const p of card.picks) { assert.ok(ids.includes(p), `${id}: ${p}`); lit.add(p); }
    }
    for (const g of card.observed || []) assert.ok(groupIds.has(g), `${id}: unknown observed group ${g}`);
    assert.ok((card.observed || []).length > 0 || card.inferred, `${id}: no evidence`);
  }
  // every checkbox lights a card, so a pick always changes the map
  assert.deepEqual(ids.filter(i => !lit.has(i)), []);
  // decision 10: one Duet box lights both Duet cards
  assert.deepEqual([...cards.values()].filter(x => (x.card.picks || []).includes('duet')).map(x => x.card.id),
    ['proj_duet_chat', 'proj_duet_own']);
  // one Projects box lights the project conversation and the cloud threads; the thread rows need that box
  assert.deepEqual([...cards.values()].filter(x => (x.card.picks || []).includes('pj_coord')).map(x => x.card.id),
    ['proj_conv', 'cloud_threads']);
  const rows = Object.fromEntries(model.picker.groups.flatMap(g => g.rows.filter(r => r.id).map(r => [r.id, r])));
  for (const id of ['pj_thread_local_wsl', 'pj_thread_local_win'])
    assert.deepEqual(rows[id].needs, ['pj_coord'], `${id} needs the Projects box`);
});

test('chips: every placement names a known chip, and its reach entries name cards of that column', () => {
  for (const {col, band, p} of placements) {
    const where = `${col.id}/${band}/${p.chip}`;
    assert.ok(model.chips[p.chip], `${where}: unknown chip`);
    assert.ok(['seen', 'doc', 'setup'].includes(p.kind), `${where}: kind ${p.kind}`);
    assert.ok(p.view === undefined || ['stock', 'setup'].includes(p.view), `${where}: view ${p.view}`);
    if (p.kind === 'setup') assert.equal(p.view, 'setup', `${where}: setup chips show only in the setup view`);
    assert.ok(p.reach.length > 0, `${where}: reaches no card`);
    for (const r of p.reach) assert.ok(col.cards.some(k => k.id === r.card), `${where}: ${r.card} is not in ${col.id}`);
  }
  for (const [id, chip] of Object.entries(model.chips)) {
    assert.ok(chip.label && chip.full, `${id}: needs label and full`);
    assert.ok(['account', 'project', 'repo', 'local', 'cwloc'].includes(chip.lives), `${id}: lives ${chip.lives}`);
    assert.ok(['across', 'within'].includes(chip.scope), `${id}: scope`);
    for (const q of chip.quotes || []) assert.ok(quoteIds.has(q), `${id}: missing quote ${q}`);
    assert.ok(placements.some(x => x.p.chip === id), `${id} is never placed`);
  }
});

test('evidence: teal chips resolve an observed key, dashed chips claim none, pink chips are observed or inferred', () => {
  for (const {col, band, p} of placements) {
    const where = `${col.id}/${band}/${p.chip}`;
    for (const r of p.reach) checkEvidence(`${where} -> ${r.card}`, r, {allowObserved: p.kind !== 'doc'});
    const observed = p.reach.flatMap(r => r.observed || []);
    if (p.kind === 'seen') assert.ok(observed.some(k => observedInData(k) === true), `${where}: teal without an observed key`);
    if (p.kind === 'doc') {
      assert.deepEqual(observed, [], `${where}: dashed chip claims an observed key`);
      assert.ok(p.reach.every(r => r.quote || r.inferred), `${where}: dashed chip without a quote or reason`);
    }
    if (p.kind === 'setup') assert.ok(p.reach.every(r => r.observed || r.inferred), `${where}: setup chip without evidence`);
    // an observed key must come from one of the reached card's own groups
    for (const r of p.reach) {
      const own = cards.get(r.card).card.observed || [];
      for (const key of r.observed || [])
        assert.ok(own.some(g => key.startsWith(`observed-memory:${g}:`)), `${where}: ${key} is not ${r.card}'s data`);
    }
  }
});

test('Mac chips stay dashed: no Mac session has been recorded', () => {
  const mac = placements.filter(x => x.col.id === 'mac');
  assert.ok(mac.length > 0);
  for (const {p} of mac) assert.equal(p.kind, 'doc', `mac/${p.chip} is not dashed`);
});

test('links (the reach entries): each joins a card to a store at a known home', () => {
  let links = 0;
  for (const {col, p} of placements) {
    const lives = model.chips[p.chip].lives;
    const home = lives === 'local' ? col.home : lives;
    assert.ok(model.homes[home], `${col.id}/${p.chip}: home ${home}`);
    links += p.reach.length;
  }
  assert.ok(links > 100, `only ${links} links`);
  for (const [id, h] of Object.entries(model.homes)) {
    assert.ok(h.label && h.tint && h.glyph && Array.isArray(h.anchor), `home ${id}`);
  }
});

test('setup items, Remote Control and footnotes carry evidence', () => {
  for (const item of model.setup.items) {
    for (const c of item.chips) assert.ok(model.chips[c], `${item.id}: unknown chip ${c}`);
    for (const [c, why] of Object.entries(item.inferred || {})) {
      assert.ok(item.chips.includes(c)); assert.ok(why.length > 20);
    }
  }
  assert.deepEqual(model.setup.items.map(i => i.name)[0], 'Git hooks', 'git hooks are listed first');
  checkEvidence('remoteControl', model.remoteControl);
  checkEvidence('footnotes.agents', model.footnotes.agents);
  assert.ok(model.footnotes.agents.quote.includes('memory-docs/config-project-instructions'));
});

test('the page model holds no session counts: observed data is presence only', () => {
  const text = JSON.stringify({columns: model.columns, chips: model.chips, remoteControl: model.remoteControl});
  assert.ok(!/"(count|sessions_seen|n_sessions|session_count)"/.test(text));
});

test('a thread on your computer is one session per machine, observed, and its card says the record does not say which of the project conversation or its threads started it', () => {
  const sess = Object.fromEntries(model.sessions.map(x => [x.id, x]));
  assert.ok(!model.sessions.some(x => /handoff/.test(x.id)), 'no separate handoff session');
  for (const id of ['pj_thread_local_wsl', 'pj_thread_local_win'])
    assert.ok(sess[id].stores.includes('pjins') && !sess[id].stores.includes('pjmem'), `${id}: project instructions yes, project memory no`);
  for (const [id, group] of [['wsl_thread', 'project-session-on-device@wsl'], ['win_thread', 'project-session-on-device@windows']]) {
    const card = cards.get(id).card;
    assert.deepEqual(card.observed, [group]);
    assert.ok(/its conversation or one of its threads/.test(card.full) && /doesn.t say whether/.test(card.caveat), `${id}: says the project's conversation or one of its threads started it, and that the record does not say which`);
  }
  assert.ok(/Work locally/.test(model.remoteControl.text));
});
