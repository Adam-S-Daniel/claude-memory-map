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

const rows = model.picker.groups.flatMap(g => g.rows.filter(r => r.id));
const row = Object.fromEntries(rows.map(r => [r.id, r]));
const CLASSIC_ROWS = ['ch_project', 'cw_remote_project', 'cw_local_project'];

test('the picker lists 25 unique checkbox ids, with decision 10 applied', () => {
  assert.equal(model.schema, 2);
  assert.equal(ids.length, 25);
  assert.equal(new Set(ids).size, ids.length, 'duplicate checkbox ids');
  for (const gone of ['win_app_rc_wsl', 'rc_phone', 'pj_thread_local', 'pj_thread_cloud', 'subagents', 'duet_chat', 'duet_own'])
    assert.ok(!ids.includes(gone), `${gone} should not be a checkbox`);
  for (const id of ['duet', 'remote_control', 'pj_coord', 'pj_thread_local_wsl', 'pj_thread_local_win', 'wsl_scripted', 'routines', 'win_app_wsl'])
    assert.ok(ids.includes(id), `${id} is missing`);
  for (const r of rows) for (const n of r.needs || []) assert.ok(ids.includes(n), `${r.id} needs unknown row ${n}`);
});

test('classic projects are an option: exactly three rows are classic, and the two task rows stand alone without them', () => {
  assert.deepEqual(rows.filter(r => r.classic).map(r => r.id), CLASSIC_ROWS);
  assert.equal(model.picker.classic.label, 'Include classic projects');
  assert.ok(model.picker.classic.note.length > 20);
  // with classic off, "Outside a project" would be a lone child of a hidden heading: the row carries its own label for that
  for (const id of ['cw_remote_noproj', 'cw_local_noproj']) {
    assert.ok(row[id].solo && row[id].solo.label && row[id].solo.note && row[id].solo.indent === 0, `${id}: solo label`);
    assert.equal(model.sessions.find(s => s.id === id).solo, row[id].solo.label, `${id}: the summary uses the same solo name`);
  }
  assert.deepEqual(rows.filter(r => r.solo).map(r => r.id), ['cw_remote_noproj', 'cw_local_noproj']);
  // a heading that only groups a classic row and its sibling hides with the option
  for (const g of model.picker.groups) g.rows.forEach((r, i) => {
    if (!r.heading || !r.classic) return;
    const next = g.rows.slice(i + 1), end = next.findIndex(x => x.heading || x.platform);
    const under = (end < 0 ? next : next.slice(0, end)).filter(x => x.id);
    assert.ok(under.some(x => x.classic) && under.some(x => x.solo), `classic heading "${r.heading}" groups a classic row and a solo row`);
  });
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

// ---------- the Columns / Constellation model (schema 2) ----------
const cols = model.columns.list;
const cards = new Map(cols.flatMap(c => c.cards.map(k => [k.id, {col: c, card: k}])));
const groupIds = new Set(observedPublic.groups.map(g => `${g.surface}@${g.side}`));
const placements = cols.flatMap(c => Object.entries(c.chips).flatMap(([band, list]) =>
  list.map(p => ({col: c, band, p}))));
const homeOf = (col, chipId) => {
  const l = model.chips[chipId].lives;
  return l === 'local' ? col.home : (col.homes && col.homes[l]) || l;
};
const storeOf = (col, chipId) => {
  const st = model.chips[chipId].store;
  if (!st) return null;
  return typeof st === 'string' ? st : st[homeOf(col, chipId)] || null;
};
const chipStores = chip => (chip.store ? (typeof chip.store === 'string' ? [chip.store] : Object.values(chip.store)) : []);
const cardClassic = card => !card.auto && card.picks.every(p => row[p].classic);

function checkEvidence(where, ev, {allowObserved = true} = {}) {
  const kinds = ['observed', 'quote', 'inferred'].filter(k => ev[k] !== undefined);
  assert.ok(kinds.length >= 1, `${where}: no evidence`);
  assert.ok(!(ev.inferred !== undefined && kinds.length > 1), `${where}: inferred stands alone`);
  if (ev.inferred !== undefined) assert.ok(typeof ev.inferred === 'string' && ev.inferred.length > 20, `${where}: inferred needs a reason`);
  for (const k of ['observed', 'quote']) if (ev[k] !== undefined) assert.ok(Array.isArray(ev[k]) && ev[k].length > 0, `${where}: ${k} is a non-empty list`);
  for (const q of ev.quote || []) assert.ok(quoteIds.has(q), `${where}: missing quote ${q}`);
  for (const key of ev.observed || []) {
    assert.ok(allowObserved, `${where}: claims observed key ${key}`);
    assert.equal(observedInData(key), true, `${where}: ${key} is not observed in data/observed-memory.json`);
  }
}

test('stores: every store has labels and a scope, a chip stands for it, and one legend entry explains it', () => {
  const used = new Set(Object.values(model.chips).flatMap(chipStores));
  for (const [id, s] of Object.entries(model.stores)) {
    assert.ok(s.brief && s.full, `${id}: brief and full`);
    assert.ok(['across', 'within'].includes(s.scope), `${id}: scope`);
    assert.ok(used.has(id), `${id}: no chip stands for it`);
    if (s.top !== undefined) {
      assert.ok(model.topStores[s.top], `${id}: unknown top box ${s.top}`);
      assert.ok(s.topLabel, `${id}: topLabel`);
    }
    const entries = model.legend.filter(l => (l.stores || []).includes(id));
    assert.equal(entries.length, 1, `${id}: explained by ${entries.length} legend entries`);
    assert.equal(Boolean(entries[0].classic), Boolean(s.classic), `${id}: legend entry and store agree on classic`);
    // a classic store is reached only through classic chips, and the other way round
    const mine = Object.entries(model.chips).filter(([, c]) => chipStores(c).includes(id));
    assert.ok(mine.every(([, c]) => Boolean(c.classic) === Boolean(s.classic)), `${id}: classic flag differs from its chips`);
    // a store that only one session can ever reach needs no "share if" words; one several can reach in one place needs none either
    if (s.shareIf !== undefined) assert.equal(s.scope, 'within', `${id}: only a per-project store is shared "if"`);
  }
  for (const id of used) assert.ok(model.stores[id], `a chip names unknown store ${id}`);
  for (const l of model.legend) {
    assert.ok(l.term && l.html, 'legend entry missing term or html');
    for (const id of l.stores || []) assert.ok(model.stores[id], `legend names unknown store ${id}`);
  }
  for (const [id, t] of Object.entries(model.topStores)) {
    assert.ok(t.title && t.tint, `top box ${id}`);
    assert.ok(Object.values(model.stores).some(s => s.top === id), `top box ${id} lists no store`);
    assert.equal(t.title, model.homes[id].label, `top box ${id} is titled like its home`);
  }
});

test('sessions: every card and picker row is exactly one kind of session, and nothing else is', () => {
  assert.equal(new Set(model.sessions.map(s => s.id)).size, model.sessions.length, 'duplicate session ids');
  const seen = new Map();
  for (const s of model.sessions) {
    const hit = cards.get(s.card);
    assert.ok(hit && !hit.card.auto, `${s.id}: card ${s.card}`);
    assert.ok(s.name, `${s.id}: name`);
    assert.ok(s.picks.length > 0, `${s.id}: picks`);
    for (const p of s.picks) {
      assert.ok(hit.card.picks.includes(p), `${s.id}: ${p} is not a pick of ${s.card}`);
      const key = `${s.card} ${p}`;
      assert.ok(!seen.has(key), `${key} is covered by both ${seen.get(key)} and ${s.id}`);
      seen.set(key, s.id);
    }
  }
  for (const [id, {card}] of cards) if (!card.auto)
    for (const p of card.picks) assert.ok(seen.has(`${id} ${p}`), `no session for card ${id} with ${p}`);
  // every checkbox is some session, except Remote Control, which adds no memory of its own
  const covered = new Set(model.sessions.flatMap(s => s.picks));
  assert.deepEqual(ids.filter(i => !covered.has(i)), ['remote_control']);
  // a classic session is one whose rows are all classic rows
  for (const s of model.sessions)
    if (s.picks.every(p => row[p].classic)) assert.ok(/classic/i.test(s.name), `${s.id}: a classic session says so in its name`);
});

test('columns: seven columns in the settled order, cloud then computer', () => {
  assert.deepEqual(cols.map(c => c.id), ['chat', 'proj', 'duet', 'cloud', 'wsl', 'win', 'mac']);
  assert.deepEqual(cols.map(c => c.side), ['cloud', 'cloud', 'cloud', 'cloud', 'computer', 'computer', 'computer']);
  assert.deepEqual(model.columns.bands.map(b => b.id), ['start', 'during', 'after']);
  for (const c of cols) {
    assert.ok(model.homes[c.home], `${c.id}: unknown home ${c.home}`);
    for (const [from, to] of Object.entries(c.homes || {})) assert.ok(model.homes[to], `${c.id}: homes ${from} -> ${to}`);
    for (const band of Object.keys(c.chips)) assert.ok(['start', 'during', 'after'].includes(band));
    if (c.side === 'computer') {
      for (const p of c.codePicks) assert.ok(ids.includes(p), `${c.id}: codePick ${p}`);
      // the folder box under a computer column names stores that live on that computer
      assert.ok(c.dotbox && c.dotbox.title && c.dotbox.stores.length > 0, `${c.id}: dotbox`);
      for (const st of c.dotbox.stores) {
        assert.ok(model.stores[st] && model.stores[st].short, `${c.id}: dotbox store ${st} needs a short label`);
        assert.ok(placements.some(x => x.col === c && storeOf(c, x.p.chip) === st), `${c.id}: no chip in the column stands for ${st}`);
      }
    } else assert.equal(c.dotbox, undefined, `${c.id}: only computer columns have a folder box`);
  }
  // Duet keeps its own notes and files: its column maps the project home to the Duet home
  assert.deepEqual(cols.find(c => c.id === 'duet').homes, {project: 'duet'});
});

test('cards: unique ids, picks are checkbox ids, and evidence for every session card', () => {
  assert.equal(cards.size, cols.reduce((n, c) => n + c.cards.length, 0), 'duplicate card ids');
  const lit = new Set();
  for (const [id, {card}] of cards) {
    assert.ok(card.label && card.full, `${id}: label and full`);
    if (card.auto) assert.ok(card.picks === undefined, `${id}: auto cards have no picks`);
    else {
      assert.ok(card.picks.length > 0, `${id}: no picks`);
      for (const p of card.picks) { assert.ok(ids.includes(p), `${id}: ${p}`); lit.add(p); }
    }
    for (const g of card.observed || []) assert.ok(groupIds.has(g), `${id}: unknown observed group ${g}`);
    for (const q of card.quote || []) assert.ok(quoteIds.has(q), `${id}: missing quote ${q}`);
    assert.ok((card.observed || []).length > 0 || (card.quote || []).length > 0 || card.inferred, `${id}: no evidence`);
    if (card.inferred !== undefined) assert.ok(card.inferred.length > 20 && !card.observed, `${id}: inferred needs a reason and stands without data`);
  }
  // every checkbox but Remote Control lights a card, so a pick always changes the map
  assert.deepEqual(ids.filter(i => !lit.has(i)), ['remote_control']);
  // decision 10: one Duet box lights both Duet cards, in Duet's own column
  assert.deepEqual([...cards.values()].filter(x => (x.card.picks || []).includes('duet')).map(x => `${x.col.id}/${x.card.id}`),
    ['duet/proj_duet_chat', 'duet/proj_duet_own']);
  // one Projects box lights the project conversation and the cloud threads; the thread rows need that box
  assert.deepEqual([...cards.values()].filter(x => (x.card.picks || []).includes('pj_coord')).map(x => x.card.id),
    ['proj_conv', 'cloud_threads']);
  for (const id of ['pj_thread_local_wsl', 'pj_thread_local_win'])
    assert.deepEqual(row[id].needs, ['pj_coord'], `${id} needs the Projects box`);
  // the one all-classic card
  assert.deepEqual([...cards.values()].filter(x => cardClassic(x.card)).map(x => x.card.id), ['chat_classic']);
});

test('chips: every placement names a known chip, and its reach entries name cards of that column', () => {
  for (const {col, band, p} of placements) {
    const where = `${col.id}/${band}/${p.chip}`;
    assert.ok(model.chips[p.chip], `${where}: unknown chip`);
    assert.ok(p.kind === undefined || p.kind === 'setup', `${where}: kind ${p.kind}`);
    assert.ok(p.view === undefined || ['stock', 'setup'].includes(p.view), `${where}: view ${p.view}`);
    if (p.kind === 'setup') assert.equal(p.view, 'setup', `${where}: setup chips show only in the setup view`);
    assert.ok(p.reach.length > 0, `${where}: reaches no card`);
    assert.equal(new Set(p.reach.map(r => r.card)).size, p.reach.length, `${where}: a card is reached twice`);
    for (const r of p.reach) {
      const k = col.cards.find(c => c.id === r.card);
      assert.ok(k, `${where}: ${r.card} is not in ${col.id}`);
      for (const id of r.rows || []) assert.ok(!k.auto && k.picks.includes(id), `${where}: rows names ${id}, not a pick of ${r.card}`);
      if (r.rows) assert.ok(r.rows.length > 0 && r.rows.length < k.picks.length, `${where}: rows must narrow ${r.card}`);
    }
    // a chip appears once per band in a column, per view, so a target id is unique on the page
    const same = placements.filter(x => x.col === col && x.p.chip === p.chip && x.p !== p && x.band === band);
    for (const o of same) assert.ok(o.p.view && p.view && o.p.view !== p.view, `${where}: placed twice in one band and view`);
  }
  for (const [id, chip] of Object.entries(model.chips)) {
    assert.ok(chip.label && chip.full, `${id}: needs label and full`);
    assert.ok(['account', 'project', 'duet', 'repo', 'local', 'cwloc'].includes(chip.lives), `${id}: lives ${chip.lives}`);
    assert.ok(['across', 'within'].includes(chip.scope), `${id}: scope`);
    for (const q of chip.quotes || []) assert.ok(quoteIds.has(q), `${id}: missing quote ${q}`);
    assert.ok(placements.some(x => x.p.chip === id), `${id} is never placed`);
    // a chip that stands for one store everywhere has that store's scope
    if (typeof chip.store === 'string') assert.equal(chip.scope, model.stores[chip.store].scope, `${id}: scope differs from its store`);
    // a store map is keyed by home, and every key is a home the chip can land in
    if (chip.store && typeof chip.store !== 'string') {
      const landed = new Set(placements.filter(x => x.p.chip === id).map(x => homeOf(x.col, id)));
      for (const h of Object.keys(chip.store)) assert.ok(landed.has(h), `${id}: store map names home ${h}, where it is never placed`);
    }
    // a classic chip is on the map for the sake of a classic session (others may reach it too, once the option is on)
    if (chip.classic)
      assert.ok(placements.some(x => x.p.chip === id && x.p.reach.some(r => (r.rows || cards.get(r.card).card.picks).every(p => row[p].classic))),
        `${id}: classic chip that no classic session reaches`);
  }
});

test('evidence: every edge has an observed key or a quote; setup edges are observed or inferred; keys belong to the card', () => {
  for (const {col, band, p} of placements) {
    const where = `${col.id}/${band}/${p.chip}`;
    for (const r of p.reach) {
      checkEvidence(`${where} -> ${r.card}`, r);
      if (p.kind === 'setup') assert.ok(r.observed || r.inferred, `${where} -> ${r.card}: setup edge without data or a reason`);
      else assert.ok(r.observed || r.quote, `${where} -> ${r.card}: an edge outside the example setup needs data or a quote, not a guess`);
      // an observed key must come from one of the reached card's own groups
      const own = cards.get(r.card).card.observed || [];
      for (const key of r.observed || [])
        assert.ok(own.some(g => key.startsWith(`observed-memory:${g}:`)), `${where}: ${key} is not ${r.card}'s data`);
      if (r.note !== undefined) assert.ok(typeof r.note === 'string' && r.note.length > 20, `${where} -> ${r.card}: note`);
      // listNote is the few words shown beside the link in a session's list; the note behind it says the rest
      if (r.listNote !== undefined) assert.ok(typeof r.listNote === 'string' && r.listNote.length > 3 && r.listNote.length <= 40 && r.note,
        `${where} -> ${r.card}: listNote`);
      if (r.writes !== undefined) assert.equal(r.writes, true, `${where} -> ${r.card}: writes is true or absent`);
    }
    // a write is marked on the link it was seen or documented for, never on the chip for every session at once
    assert.equal(p.writes, undefined, `${where}: writes belongs on each reach entry`);
  }
});

test('evidence: "seen at start" means the app loaded it', () => {
  const mode = key => /:(flag|att)\./.test(key) ? 'flag' : key.slice(key.lastIndexOf('.') + 1);
  for (const {col, band, p} of placements) for (const r of p.reach) {
    if (!r.observed) continue;
    const where = `${col.id}/${band}/${p.chip} -> ${r.card}`;
    const modes = new Set(r.observed.map(mode));
    // a chip in the start band shows as seen only when the record shows the app loading it (or a flag for it)
    if (band === 'start') assert.ok(modes.has('loaded') || modes.has('flag'), `${where}: seen at start without a loaded key (${[...modes]})`);
  }
});

test('no link understates the record: one drawn as documented at start is not one the record shows its sessions loading, unless a note says why', () => {
  // which recorded store names stand for a chip: the ones its own observed keys cite, anywhere on the map
  const names = new Map();
  for (const {p} of placements) for (const r of p.reach) for (const key of r.observed || []) {
    const m = /^observed-memory:.+:([a-z0-9_]+)\.(loaded|read|wrote)$/.exec(key);
    if (m) names.set(p.chip, (names.get(p.chip) || new Set()).add(m[1]));
  }
  const group = new Map(observedPublic.groups.map(g => [`${g.surface}@${g.side}`, g]));
  let explained = 0;
  for (const {col, band, p} of placements) for (const r of p.reach) {
    if (r.observed || band !== 'start') continue;
    const loaded = [];
    for (const g of cards.get(r.card).card.observed || []) for (const s of names.get(p.chip) || [])
      if (((group.get(g) || {stores: {}}).stores[s] || {}).loaded === true) loaded.push(`${g}:${s}.loaded`);
    if (!loaded.length) continue;
    assert.ok(r.note, `${col.id}/${band}/${p.chip} -> ${r.card} is drawn as documented, but the record has ${loaded.join(', ')}: cite it or say in a note why it does not count`);
    explained++;
  }
  // today the one such link is a classic project chat's use of your memory: chats are recorded as one group
  assert.ok(explained <= 2, `${explained} links explain away a record; each needs a second look`);
});

test('write marks: a seen write is always marked, and a write that was not seen rests on a quote or a reason of its own', () => {
  let seenWrites = 0, documented = 0;
  for (const {col, band, p} of placements) for (const r of p.reach) {
    const where = `${col.id}/${band}/${p.chip} -> ${r.card}`;
    const wrote = (r.observed || []).some(k => k.endsWith('.wrote'));
    if (wrote) { assert.equal(r.writes, true, `${where}: a write was seen and the link is not marked`); seenWrites++; }
    if (r.writes && !wrote) {
      assert.ok(r.quote || r.inferred, `${where}: marks a write that was not seen and gives no quote or reason for it`);
      documented++;
    }
  }
  assert.ok(seenWrites > 30 && documented > 5, `${seenWrites} seen and ${documented} documented writes`);
  // what the 2026-12-21 audit took off the map stays off: none of these was ever loaded into a session
  for (const gone of ['memory_path_prefixes', 'task_memory_rules', 'repo_agents_md']) assert.equal(model.chips[gone], undefined, gone);
  // a subagent was seen reading auto memory files, never writing one
  for (const c of ['wsl_subagents', 'win_subagents']) {
    const r = placements.find(x => x.p.chip === 'auto_memory_files' && x.p.reach.some(y => y.card === c)).p.reach.find(y => y.card === c);
    assert.ok(!r.writes && r.observed.every(k => k.endsWith('.read')), `${c}: auto memory files are read only`);
  }
});

test('the 2026-12-21 audit: what real sessions contradicted is not drawn', () => {
  const at = (colId, chip) => placements.find(x => x.col.id === colId && x.p.chip === chip);
  const reach = (colId, chip, card) => { const x = at(colId, chip); return x && x.p.reach.find(r => r.card === card); };
  // tasks on your computer: no user CLAUDE.md of that computer, your memory read only
  assert.equal(reach('win', 'user_claude_md', 'win_tasks'), undefined);
  assert.equal(reach('win', 'fleet_guidance', 'win_tasks'), undefined);
  for (const chip of ['your_memory', 'memory_tool']) {
    const r = reach('win', chip, 'win_tasks');
    assert.ok(r && r.observed && !r.writes && r.listNote === 'read only', `win_tasks/${chip}: seen, read only`);
  }
  // a tool call for the recent chat is a call during the run, not a load at start
  assert.equal(at('duet', 'recent_chat').band, 'during');
  assert.ok(reach('duet', 'recent_chat', 'proj_duet_own').observed.every(k => /recent_chat_tool\.read$/.test(k)));
  // Duet and project sessions on a computer open a repository's instruction files with a tool; none loads at start
  assert.equal(at('duet', 'repo_claude_md'), undefined);
  for (const [col, card] of [['duet', 'proj_duet_chat'], ['duet', 'proj_duet_own'], ['wsl', 'wsl_thread'], ['win', 'win_thread']]) {
    assert.equal(at(col, 'repo_instructions_opened').band, 'during');
    assert.ok(reach(col, 'repo_instructions_opened', card).observed.length > 0, `${card}: opened with a tool`);
    assert.equal(reach(col, 'agents_md_imported', card), undefined, `${card}: no AGENTS.md import at start`);
  }
  // project files on a computer: read through the project's tool, not written
  for (const [col, card] of [['wsl', 'wsl_thread'], ['win', 'win_thread']]) {
    const r = reach(col, 'project_files', card);
    assert.ok(!r.writes && r.observed.every(k => k.endsWith('project_files.read')), `${card}: project files read only`);
    assert.equal(reach(col, 'team_memory', card), undefined, `${card}: the project memory folder is not on the computer`);
  }
  // auto memory is used only on a computer
  for (const x of placements.filter(y => ['auto_memory_index', 'auto_memory_files'].includes(y.p.chip)))
    assert.equal(x.col.side, 'computer', `${x.col.id}/${x.p.chip}`);
  // Instructions for Claude: seen wherever a prompt was recorded, and not drawn for cloud scheduled tasks or Claude Code on a computer
  const prefs = placements.filter(x => x.p.chip === 'instructions_for_claude').flatMap(x => x.p.reach.map(r => [r.card, Boolean(r.observed)]));
  assert.deepEqual(Object.fromEntries(prefs), {chat_standalone: false, chat_classic: false, chat_tasks: true, proj_conv: true,
    proj_duet_chat: true, proj_duet_own: true, cloud_web: true, cloud_threads: true, win_tasks: true});
  // Remote Control cites sessions that were steered or that the cloud listed on a computer, not every session that could be reached
  for (const k of model.remoteControl.observed)
    assert.ok(/flag\.(steered_by_remote_client|remote_control_spawn)$|@remote-control-device:/.test(k), `remoteControl: ${k}`);
});

test('observedLabels: every group a card cites has a plain name for its surface and its side', () => {
  const {surfaces, sides} = model.observedLabels;
  for (const [id, {card}] of cards) for (const g of card.observed || []) {
    const [surface, side] = g.split('@');
    assert.ok(surfaces[surface], `${id}: no plain name for ${surface}`);
    assert.ok(sides[side], `${id}: no plain name for ${side}`);
  }
  for (const k of model.remoteControl.observed) {
    const [, surface, side] = /^observed-memory:(.+)@([a-z-]+):/.exec(k);
    assert.ok(surfaces[surface] && sides[side], `remoteControl: ${surface}@${side}`);
  }
  // the second cloud runtime is named as what it is: seen, and on no Anthropic page
  assert.match(sides['cloud-ccs'], /no Anthropic page names/);
});

test('Mac sessions stay documented: no Mac session has been recorded', () => {
  const mac = placements.filter(x => x.col.id === 'mac');
  assert.ok(mac.length > 0);
  for (const {p} of mac) for (const r of p.reach) assert.equal(r.observed, undefined, `mac/${p.chip} -> ${r.card} claims data`);
  for (const k of cols.find(c => c.id === 'mac').cards) assert.equal(k.observed, undefined, `${k.id} claims data`);
});

test('links (the reach entries): each joins a card to a store at a known home', () => {
  let links = 0;
  for (const {col, p} of placements) {
    const home = homeOf(col, p.chip);
    assert.ok(model.homes[home], `${col.id}/${p.chip}: home ${home}`);
    links += p.reach.length;
  }
  assert.ok(links > 100, `only ${links} links`);
  for (const [id, h] of Object.entries(model.homes)) {
    assert.ok(h.label && h.short && h.tint && h.glyph && Array.isArray(h.anchor), `home ${id}`);
    assert.ok(placements.some(x => homeOf(x.col, x.p.chip) === id), `home ${id} holds nothing`);
  }
  // Duet's notes are Duet's own, not a project's: nothing in the Duet column lands in the project home
  for (const x of placements.filter(y => y.col.id === 'duet')) assert.notEqual(homeOf(x.col, x.p.chip), 'project', `duet/${x.p.chip}`);
});

test('setup items, Remote Control and footnotes carry evidence', () => {
  const setupChips = new Set(placements.filter(x => x.p.kind === 'setup').map(x => x.p.chip));
  const listed = new Set(model.setup.items.flatMap(i => i.chips));
  for (const item of model.setup.items) {
    assert.ok(item.name && item.sub, `${item.id}: name and sub`);
    for (const c of item.chips) {
      assert.ok(model.chips[c], `${item.id}: unknown chip ${c}`);
      assert.ok(setupChips.has(c), `${item.id}: ${c} is never placed as a setup chip`);
    }
    for (const [c, why] of Object.entries(item.inferred || {})) {
      assert.ok(item.chips.includes(c)); assert.ok(why.length > 20);
    }
  }
  // every pink chip on the map belongs to an item in the setup row
  assert.deepEqual([...setupChips].filter(c => !listed.has(c)), [], 'setup chips no setup item lists');
  assert.deepEqual(model.setup.items.map(i => i.name)[0], 'Git hooks', 'git hooks are listed first');
  assert.ok(/example/i.test(model.setup.title), 'the setup is presented as an example');
  checkEvidence('remoteControl', model.remoteControl);
  checkEvidence('footnotes.agents', model.footnotes.agents);
  assert.ok(model.footnotes.agents.quote.includes('memory-docs/config-project-instructions'));
});

test('the page model holds no session counts: observed data is presence only', () => {
  const text = JSON.stringify({columns: model.columns, chips: model.chips, remoteControl: model.remoteControl,
    sessions: model.sessions, stores: model.stores});
  assert.ok(!/"(count|sessions_seen|n_sessions|session_count)"/.test(text));
});

test('a thread on your computer is one session per machine, observed, and its card says the record does not say which of the project conversation or its threads started it', () => {
  assert.ok(!model.sessions.some(x => /handoff/.test(x.id)), 'no separate handoff session');
  // what a session reaches is read from the chips' reach entries, as the page does
  const reaches = cardId => new Set(placements.filter(x => x.p.view !== 'setup' && x.p.reach.some(r => r.card === cardId))
    .map(x => storeOf(x.col, x.p.chip)).filter(Boolean));
  for (const [id, group] of [['wsl_thread', 'project-session-on-device@wsl'], ['win_thread', 'project-session-on-device@windows']]) {
    const card = cards.get(id).card;
    assert.deepEqual(card.observed, [group]);
    assert.ok(/started from your project through Remote Control/.test(card.full)
      && /doesn.t say whether the project.s conversation or one of its threads started it/.test(card.caveat),
      `${id}: says it was started from the project, and that the record does not say whether its conversation or a thread did`);
    assert.ok(reaches(id).has('pjins'), `${id}: starts with the project's instructions`);
  }
  assert.ok(/Work locally/.test(model.remoteControl.text));
});

test('the summary notes name only rules the page still applies', () => {
  assert.deepEqual(Object.keys(model.syncNotes).sort(), ['ch_project', 'cw_any', 'duet', 'remote_control', 'thread_local']);
});

// ---------- "start from a memory source": data/reach-sources.json and the sources the build makes ----------
const reachSpec = JSON.parse(fs.readFileSync(path.join(root, 'data', 'reach-sources.json'), 'utf8'));
const oracle = require('./oracle.js')(model, reachSpec);
// the sources the built page offers: MM_DATA.sources in index.html, as src/build_map.py wrote them
function builtPageData() {
  const m = /const MM_DATA = (\{.*\});\n/.exec(fs.readFileSync(path.join(root, 'index.html'), 'utf8'));
  assert.ok(m, 'index.html holds no MM_DATA');
  return JSON.parse(m[1]);
}
const placedChips = [...new Set(placements.map(x => x.p.chip))];

test('source mode: nothing hand-written about it lives in the model', () => {
  assert.equal(model.sources, undefined, 'data/model.json has a sources table again: it belongs in data/reach-sources.json');
  assert.equal(model.sourceMode, undefined, 'data/model.json has sourceMode again: it belongs in data/reach-sources.json');
});

test('source mode: a merged source names only chips the model has, and no chip twice', () => {
  const owner = new Map();
  const seen = new Set();
  for (const m of reachSpec.merged) {
    assert.match(m.id, /^[a-z0-9_]+$/, `the merged source id '${m.id}' cannot travel in the address`);
    assert.ok(!seen.has(m.id), `two merged sources are called '${m.id}'`);
    seen.add(m.id);
    assert.ok(m.label, `the merged source '${m.id}' needs a label`);
    assert.equal(m.full, undefined, `the merged source '${m.id}' has a hand-written full text again: the build joins its chips' own`);
    assert.ok(m.chips.length > 1, `the merged source '${m.id}' merges nothing: it names ${m.chips.length} chip`);
    for (const c of m.chips) {
      assert.ok(model.chips[c], `the merged source '${m.id}' names the chip '${c}', which data/model.json does not have`);
      assert.ok(!owner.has(c), `the chip '${c}' is in two merged sources, '${owner.get(c)}' and '${m.id}'`);
      owner.set(c, m.id);
    }
  }
  for (const id of seen) assert.ok(!model.chips[id] || owner.get(id) === id, `the merged source '${id}' has the id of a chip it does not hold`);
});

test('source mode: every chip on the map belongs to exactly one source, and every source has a chip on the map', () => {
  const built = builtPageData().sources;
  for (const [name, table] of [['the built page (index.html)', built], ['the model read afresh', oracle.sourceTable()]]) {
    for (const chip of placedChips) {
      const holders = table.filter(s => s.chips.includes(chip)).map(s => s.id);
      assert.equal(holders.length, 1, `in ${name} the chip '${chip}' belongs to ${holders.length} sources (${holders.join(', ') || 'none'}): `
        + 'a reader cannot follow it in "start from a memory source". Run npm run build, or fix data/reach-sources.json');
    }
    for (const s of table) {
      assert.match(s.id, /^[a-z0-9_]+$/, `the source id '${s.id}' cannot travel in the address`);
      for (const chip of s.chips) assert.ok(model.chips[chip], `in ${name} the source '${s.id}' names the chip '${chip}', which data/model.json does not have`);
      assert.ok(s.chips.some(c => placedChips.includes(c)), `in ${name} the source '${s.id}' has no chip on the map, so it has no reach to show`);
    }
    assert.equal(new Set(table.map(s => s.id)).size, table.length, `in ${name} two sources share an id`);
  }
  // the build and this file's own reading of the two data files agree, source by source
  assert.deepEqual(built, oracle.sourceTable(), 'index.html does not hold the sources data/model.json and data/reach-sources.json give: run npm run build');
});

test('source mode: a chip that is one source by itself keeps the chip\'s own id and texts', () => {
  const merged = new Set(reachSpec.merged.flatMap(m => m.chips));
  for (const s of builtPageData().sources) {
    if (s.chips.length !== 1 || merged.has(s.chips[0])) continue;
    const chip = model.chips[s.chips[0]];
    assert.deepEqual({id: s.id, label: s.label, full: s.full}, {id: s.chips[0], label: chip.label, full: chip.full});
  }
});

test('source mode: a merged source says what its chips say, and nothing else', () => {
  for (const s of builtPageData().sources) {
    if (s.chips.length < 2) continue;
    assert.equal(s.full, s.chips.map(c => model.chips[c].full).join('; '), `the full text of the merged source '${s.id}' is not its chips' full texts`);
    assert.equal(s.label, reachSpec.merged.find(m => m.id === s.id).label);
  }
});

test('source mode: a write belongs to a reach entry, never to a placement', () => {
  for (const col of model.columns.list) for (const [band, ps] of Object.entries(col.chips)) for (const p of ps) {
    assert.equal(p.writes, undefined, `${col.id}/${band}/${p.chip} carries writes on the placement: source mode reads it from each reach entry`);
    for (const r of p.reach) assert.ok(r.writes === undefined || r.writes === true, `${col.id}/${band}/${p.chip} > ${r.card}: writes is true or absent`);
  }
});

test('source mode: a source points only to other sources that exist, and the sentence for it is there', () => {
  const sm = reachSpec.sourceMode;
  const ids = oracle.sourceTable().map(s => s.id);
  for (const [id, others] of Object.entries(sm.relatedSources)) {
    assert.ok(ids.includes(id), `sourceMode.relatedSources names '${id}', which is not a source`);
    assert.ok(others.length > 0, `sourceMode.relatedSources.${id} points nowhere`);
    for (const o of others) assert.ok(ids.includes(o) && o !== id, `sourceMode.relatedSources.${id} points to '${o}', which is not another source`);
  }
  // a chip that stands for more than one file of a repo is its own source; every source that shares its store points to it
  const pointed = new Set(Object.values(sm.relatedSources).flat());
  for (const t of pointed) {
    const got = oracle.reach({sources: [t], classic: true, setup: true}).sources[0];
    assert.ok(got && got.links.length, `the related source '${t}' has no reach on the map`);
  }
});

test('source mode: the build refuses to write the page when a merged source names a chip the model does not have', () => {
  const code = [
    'import json, pathlib, tempfile, build_map as b',
    'real = b.read_json',
    'def fake(p):',
    '    d = real(p)',
    "    if pathlib.Path(p).name == 'reach-sources.json':",
    "        d['merged'][0]['chips'].append('a_chip_the_model_lacks')",
    '    return d',
    'b.read_json = fake',
    "out = pathlib.Path(tempfile.mkdtemp()) / 'index.html'",
    'b.OUT = out',
    'code = b.main()',
    "print(json.dumps({'code': code, 'written': out.exists()}))",
  ].join('\n');
  const r = spawnSync('python3', ['-c', code], {cwd: path.join(root, 'src'), encoding: 'utf8'});
  assert.equal(r.status, 0, `python failed: ${r.stderr}`);
  const got = JSON.parse(r.stdout);
  assert.deepEqual(got, {code: 1, written: false}, 'the build went on with a merged source that names a missing chip');
  assert.match(r.stderr, /index\.html not written/);
  assert.ok(r.stderr.includes("'a_chip_the_model_lacks'") && r.stderr.includes(`'${reachSpec.merged[0].id}'`),
    `the message does not name the chip and the source: ${r.stderr}`);
});

test('source mode: its sentences are there, and they use the page\'s own words', () => {
  const sm = reachSpec.sourceMode;
  for (const key of ['lede', 'perPlace', 'notShared', 'absence', 'setupOnly', 'stockOnly', 'related'])
    assert.ok(typeof sm[key] === 'string' && sm[key].length > 20, `sourceMode.${key} is missing`);
  const template = fs.readFileSync(path.join(root, 'src', 'page', 'index.html'), 'utf8');
  const toggle = /id="setup-toggle"[\s\S]*?<\/div>/.exec(template)[0];
  const names = [...toggle.matchAll(/<span class="ph-hide">([^<]+)<\/span>/g)].map(m => m[1]);
  assert.equal(names.length, 2, 'the setup switch no longer has two named sides');
  // a sentence that names a side of the setup switch names it as the header does
  for (const key of ['setupOnly', 'stockOnly']) {
    const quoted = [...sm[key].matchAll(/“([^”]+)”/g)].map(m => m[1]);
    assert.ok(quoted.length > 0, `sourceMode.${key} names no side of the setup switch`);
    for (const q of quoted) assert.ok(names.includes(q), `sourceMode.${key} says “${q}”, which the setup switch does not: it says ${names.join(' / ')}`);
  }
  // the page says one thing about a chip with no shared store, in both modes
  const dossier = fs.readFileSync(path.join(root, 'src', 'page', 'dossier.js'), 'utf8');
  assert.ok(dossier.includes(sm.notShared), 'sourceMode.notShared is not the sentence the session dossiers use for a chip with no store');
  // absence is never stated as a fact
  for (const key of ['absence', 'perPlace', 'setupOnly', 'stockOnly'])
    assert.doesNotMatch(sm[key], /does not reach|doesn.t reach|never reaches/i, `sourceMode.${key} states an absence as a fact`);
});

test('source mode: the sources offered on the empty state exist and have reach with classic projects off, and footnotes name real chips', () => {
  const sm = reachSpec.sourceMode;
  const listed = oracle.reach({classic: false}).listed;
  for (const id of sm.starts) assert.ok(listed.includes(id), `sourceMode.starts names '${id}', which is not a source with reach on the default map`);
  for (const [note, chips] of Object.entries(sm.footnoteChips)) {
    assert.ok(model.footnotes[note], `sourceMode.footnoteChips names the footnote '${note}', which the model does not have`);
    for (const c of chips) assert.ok(model.chips[c], `sourceMode.footnoteChips.${note} names the chip '${c}', which the model does not have`);
  }
});

test('source mode: a place is called a store of its own only where the model names a different shared store at each place', () => {
  for (const classic of [false, true]) for (const setup of [false, true]) {
    const r = oracle.reach({sources: oracle.sourceTable().map(s => s.id), classic, setup});
    for (const s of r.sources) {
      if (!s.separate) continue;
      const named = s.places.map(pl => pl.stores);
      assert.ok(named.every(st => st.length > 0 && st.every(id => model.stores[id])), `'${s.id}' is called separate stores, but a place of it names no store of the model`);
      assert.equal(new Set(named.map(st => st.join(' '))).size, s.places.length, `'${s.id}' is called separate stores, but two of its places name the same store`);
    }
  }
});
