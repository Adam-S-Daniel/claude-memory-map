'use strict';
// An independent reading of data/model.json: what the page must show for a selection.
// It is written from the model's own description (model.about), not from the page code, so a test can
// hold the page to it: the chips, the summary, the boxes at the top, the graph and the address.
module.exports = function makeOracle(MODEL) {
  const rows = MODEL.picker.groups.flatMap(g => g.rows.filter(r => r.id));
  const rowById = new Map(rows.map(r => [r.id, r]));
  const order = rows.map(r => r.id);
  const cols = MODEL.columns.list;
  const bands = MODEL.columns.bands.map(b => b.id);
  const cardCol = new Map(cols.flatMap(c => c.cards.map(k => [k.id, c])));
  const cardById = new Map(cols.flatMap(c => c.cards.map(k => [k.id, k])));

  // the rows a reader ends up with: classic rows only with the option on, and a row brings the rows it needs
  function settle(picks, classic) {
    const want = new Set();
    const add = id => {
      const r = rowById.get(id);
      if (!r || want.has(id) || (r.classic && !classic)) return;
      want.add(id);
      (r.needs || []).forEach(add);
    };
    picks.forEach(add);
    return order.filter(id => want.has(id));
  }

  function homeOf(col, chipId) {
    const lives = MODEL.chips[chipId].lives;
    if (lives === 'local') return col.home;
    return (col.homes && col.homes[lives]) || lives;
  }
  function storeOf(col, chipId) {
    const st = MODEL.chips[chipId].store;
    if (st === undefined) return null;
    if (typeof st === 'string') return st;
    return st[homeOf(col, chipId)] || null;
  }
  function scopeOf(col, chipId) {
    const st = storeOf(col, chipId);
    return st ? MODEL.stores[st].scope : MODEL.chips[chipId].scope;
  }

  function read({picks = [], classic = false, setup = false, scope = 'both', view = 'columns', full = false} = {}) {
    const on = new Set(settle(picks, classic));
    const rowOffered = id => classic || !rowById.get(id).classic;
    const cardOffered = k => Boolean(k.auto) || k.picks.some(rowOffered);
    const cardPicked = (k, col) => (k.auto ? (col.codePicks || []).some(id => on.has(id)) : k.picks.some(id => on.has(id)));
    const reachOffered = r => cardOffered(cardById.get(r.card)) && (!r.rows || r.rows.some(rowOffered));
    const reachOn = (r, col) => reachOffered(r) && cardPicked(cardById.get(r.card), col) && (!r.rows || r.rows.some(id => on.has(id)));
    const shown = (p, col) => {
      if (setup ? p.view === 'stock' : p.view === 'setup') return false;
      if (MODEL.chips[p.chip].classic && !classic) return false;
      if (scope !== 'both' && scopeOf(col, p.chip) !== scope) return false;
      return p.reach.some(reachOffered);
    };
    const writesOf = (p, r) => (r.writes !== undefined ? Boolean(r.writes) : Boolean(p.writes));
    // how a write is backed: 'seen' when a real session was recorded writing it, 'doc' when only a page or a reason says so
    const wkOf = (p, r) => (!writesOf(p, r) ? '' : (r.observed || []).some(k => /\.wrote$/.test(k)) ? 'seen' : 'doc');
    const evOf = r => (r.observed ? 'observed' : r.quote ? 'quote' : 'inferred');

    const active = cols.filter(c => c.cards.some(k => !k.auto && k.picks.some(id => on.has(id))));
    const cards = {};
    const chips = [];
    const links = [];
    for (const col of active) {
      for (const k of col.cards) {
        if (cardPicked(k, col)) cards[k.id] = 'on';
        else if (!k.auto && cardOffered(k)) cards[k.id] = 'off';
      }
      for (const band of bands) for (const p of col.chips[band] || []) {
        if (!shown(p, col)) continue;
        const offered = p.reach.filter(reachOffered);
        const lit = offered.filter(r => reachOn(r, col));
        const live = lit.length ? lit : offered;
        const seen = live.filter(r => r.observed).length;
        const kind = p.kind === 'setup' ? 'setup' : seen === live.length ? 'seen' : seen ? 'mixed' : 'doc';
        chips.push({col: col.id, band, chip: p.chip, lit: lit.length > 0, kind, writes: live.some(r => writesOf(p, r)),
          scope: scopeOf(col, p.chip), store: storeOf(col, p.chip), home: homeOf(col, p.chip),
          reach: offered.map(r => ({card: r.card, on: reachOn(r, col), wk: wkOf(p, r), ev: evOf(r)}))});
        for (const r of lit) links.push({id: r.card + '>' + p.chip + '@' + homeOf(col, p.chip), card: r.card, chip: p.chip,
          home: homeOf(col, p.chip), kind: p.kind === 'setup' ? 'setup' : r.observed ? 'seen' : 'doc',
          ev: evOf(r), writes: writesOf(p, r), wk: wkOf(p, r), band, col: col.id, listNote: r.listNote || '', observed: r.observed || []});
      }
    }

    // one kind of session per model.sessions entry whose rows are picked; what it reaches comes from the same reach entries
    const sessions = MODEL.sessions.filter(s => s.picks.some(id => on.has(id))).map(s => {
      const col = cardCol.get(s.card);
      const mine = s.picks.filter(id => on.has(id));
      const stores = {};
      for (const band of bands) for (const p of col.chips[band] || []) {
        if (!shown(p, col)) continue;
        for (const r of p.reach) {
          if (r.card !== s.card || !reachOffered(r)) continue;
          if (r.rows && !r.rows.some(id => mine.includes(id))) continue;
          const id = storeOf(col, p.chip);
          if (!id) continue;
          const e = stores[id] || (stores[id] = {seen: false, writes: false});
          e.seen = e.seen || Boolean(r.observed);
          e.writes = e.writes || writesOf(p, r);
        }
      }
      return {id: s.id, card: s.card, col: col.id, name: (!classic && s.solo) || s.name, stores};
    });
    const cover = {};
    for (const s of sessions) for (const id of Object.keys(s.stores)) (cover[id] = cover[id] || []).push(s.id);
    const summary = {all: [], some: [], one: []};
    for (const id of Object.keys(MODEL.stores)) {
      if (!cover[id]) continue;
      const who = cover[id];
      const seen = who.some(sid => sessions.find(s => s.id === sid).stores[id].seen);
      const item = {id, who, seen};
      if (sessions.length > 1 && who.length === sessions.length) summary.all.push(item);
      else if (who.length > 1) summary.some.push(item);
      else summary.one.push(item);
    }
    const top = {};
    for (const [gid] of Object.entries(MODEL.topStores)) {
      const ids = Object.keys(MODEL.stores).filter(id => MODEL.stores[id].top === gid && cover[id]);
      if (!ids.length) continue;
      // one line per set of sessions: the stores those sessions use, in store order
      const lines = [];
      for (const id of ids) {
        const key = cover[id].join(' ');
        let line = lines.find(l => l.key === key);
        if (!line) lines.push(line = {key, stores: [], who: cover[id].map(sid => sessions.find(s => s.id === sid).name)});
        line.stores.push(id);
      }
      top[gid] = lines.map(l => ({stores: l.stores, who: l.who}));
    }

    // Remote Control: over each computer column where a Code session the reader checked can be steered
    const rcCols = active.filter(c => c.side === 'computer' && (
      (on.has('remote_control') && (c.codePicks || []).some(id => on.has(id)))
      || c.cards.some(k => /_thread$/.test(k.id) && cardPicked(k, c)))).map(c => c.id);
    const rc = [];
    active.forEach((c, i) => {
      if (!rcCols.includes(c.id)) return;
      const last = rc[rc.length - 1];
      if (last && last.end === i - 1) { last.end = i; last.cols.push(c.id); } else rc.push({end: i, cols: [c.id]});
    });

    const hashParts = [];
    const picked = order.filter(id => on.has(id));
    // the address: defaults are left out, rows in picker order
    if (picked.length) hashParts.push('use=' + picked.join('.'));
    if (view !== 'columns') hashParts.push('view=' + view);
    if (scope !== 'both') hashParts.push('scope=' + scope);
    if (setup) hashParts.push('setup=1');
    if (full) hashParts.push('labels=full');
    if (classic) hashParts.push('classic=1');
    return {picks: picked, columns: active.map(c => c.id), cards, chips, links, sessions, summary, top,
      rc: rc.map(r => r.cols.join(' ')), hash: hashParts.join('&')};
  }

  return {read, settle, rows, order, homeOf, storeOf, scopeOf,
    classicRows: rows.filter(r => r.classic).map(r => r.id)};
};
