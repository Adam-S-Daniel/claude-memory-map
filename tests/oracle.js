'use strict';
// An independent reading of data/model.json: what the page must show for a selection.
// It is written from the model's own description (model.about), not from the page code, so a test can
// hold the page to it: the chips, the summary, the boxes at the top, the graph and the address.
// The second argument is data/reach-sources.json (the merged sources of "start from a memory source");
// only reach() needs it.
module.exports = function makeOracle(MODEL, REACH) {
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
    // the same test with the Show filter left out
    const shownBut = (p, col) => !(setup ? p.view === 'stock' : p.view === 'setup') && !(MODEL.chips[p.chip].classic && !classic) && p.reach.some(reachOffered);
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
    // what the Show filter alone keeps off the map, per column band: the page says so where a band is left empty
    const filtered = {};
    for (const col of active) for (const band of bands) {
      const n = scope === 'both' ? 0 : (col.chips[band] || []).filter(p => !shown(p, col) && shownBut(p, col)).length;
      if (n) filtered[col.id + '/' + band] = n;
    }
    // the box for the repo's files is the repo store drawn large: it follows the filter as that store does
    const repo = active.some(c => MODEL.columns.repo.columns.includes(c.id)) && (scope === 'both' || MODEL.stores[MODEL.columns.repo.store].scope === scope);
    return {picks: picked, columns: active.map(c => c.id), cards, chips, links, sessions, summary, top, scope, filtered, repo,
      rc: rc.map(r => r.cols.join(' ')), hash: hashParts.join('&')};
  }

  // ---------- the second way in: start from a memory source ----------
  // What a reader can pick there: every chip is one source by itself unless a merged source of
  // data/reach-sources.json holds it; a merged source stands where its first chip stands in model.chips,
  // and says what its chips say: their full texts, joined.
  // a write is the reach entry's own where it says; else the placement's
  const wr = (p, r) => (r.writes !== undefined ? Boolean(r.writes) : Boolean(p.writes));
  function sourceTable() {
    const owner = new Map();
    for (const m of REACH.merged) for (const c of m.chips) owner.set(c, m);
    const out = [];
    const placed = new Set();
    for (const [id, chip] of Object.entries(MODEL.chips)) {
      const m = owner.get(id);
      if (!m) out.push({id, label: chip.label, full: chip.full, chips: [id]});
      else if (!placed.has(m.id)) { placed.add(m.id); out.push({id: m.id, label: m.label, full: m.chips.map(c => MODEL.chips[c].full).join('; '), chips: m.chips.slice()}); }
    }
    return out;
  }
  const uniq = a => [...new Set(a)];
  // the kind a chip or a store node shows for the edges it stands for
  function kindOfEdges(ls) {
    if (ls.every(l => l.kind === 'setup')) return 'setup';
    const rest = ls.filter(l => l.kind !== 'setup');
    const seen = rest.filter(l => l.kind === 'seen').length;
    return seen === rest.length ? 'seen' : seen ? 'mixed' : 'doc';
  }

  // The reach of the picked sources. A source's reach is the reach entries of its chips and nothing else:
  // one edge per (column, band, placement, reach entry) that the classic option offers. An edge is on the
  // map when its placement belongs to this side of the setup switch and the Show filter lets its scope
  // through; the reader's session picks play no part. `picks` only travels in the address.
  function reach({sources: picked = [], classic = false, setup = false, scope = 'both', view = 'columns', full = false,
    picks = [], mode = 'sources'} = {}) {
    const table = sourceTable();
    const sourceOf = new Map(table.flatMap(s => s.chips.map(c => [c, s.id])));
    const rowOffered = id => classic || !rowById.get(id).classic;
    const cardOffered = k => Boolean(k.auto) || k.picks.some(rowOffered);
    const reachOffered = r => cardOffered(cardById.get(r.card)) && (!r.rows || r.rows.some(rowOffered));
    const all = [];
    for (const col of cols) for (const band of bands) for (const p of col.chips[band] || []) {
      if (MODEL.chips[p.chip].classic && !classic) continue;
      const home = homeOf(col, p.chip);
      for (const r of p.reach) {
        if (!reachOffered(r)) continue;
        const sc = scopeOf(col, p.chip);
        all.push({id: r.card + '>' + p.chip + '@' + home, card: r.card, col: col.id, chip: p.chip, home, node: p.chip + '@' + home, band,
          source: sourceOf.get(p.chip), kind: p.kind === 'setup' ? 'setup' : r.observed ? 'seen' : 'doc',
          ev: r.observed ? 'observed' : r.quote ? 'quote' : 'inferred',
          // a write is a reach entry's own; it is 'seen' when a real session wrote there, 'doc' when only a quote or a reason says so
          writes: wr(p, r), wk: !wr(p, r) ? '' : (r.observed || []).some(k => /\.wrote$/.test(k)) ? 'seen' : 'doc',
          rows: (r.rows || []).filter(rowOffered), allRows: cardById.get(r.card).auto ? [] : cardById.get(r.card).picks.filter(rowOffered),
          store: storeOf(col, p.chip), scope: sc, setupOnly: p.view === 'setup',
          thisSide: !(setup ? p.view === 'stock' : p.view === 'setup'), shown: scope === 'both' || sc === scope,
          quote: r.quote || [], observed: r.observed || [], inferred: r.inferred || null, note: r.note || null, listNote: r.listNote || null});
      }
    }
    const cards = cols.flatMap(c => c.cards.filter(cardOffered).map(k => ({col: c.id, id: k.id})));
    const homes = Object.keys(MODEL.homes);
    const listed = table.filter(s => all.some(l => l.source === s.id));
    const per = listed.filter(s => picked.includes(s.id)).map(s => {
      const mine = all.filter(l => l.source === s.id);
      const links = mine.filter(l => l.thisSide && l.shown);
      const hidden = mine.filter(l => l.thisSide && !l.shown); // only the Show filter keeps these off the map
      const reached = uniq(links.map(l => l.card));
      const filtered = uniq(hidden.map(l => l.card)).filter(c => !reached.includes(c));
      // reached only on the other side of the setup switch: the map has evidence for them
      const elsewhere = uniq(mine.filter(l => !l.thisSide).map(l => l.card)).filter(c => !reached.includes(c) && !filtered.includes(c));
      const places = homes.filter(h => links.some(l => l.home === h)).map(h => {
        const ls = links.filter(l => l.home === h);
        return {home: h, cards: cards.filter(c => ls.some(l => l.card === c.id)).map(c => c.id),
          stores: uniq(ls.filter(l => l.store).map(l => l.store)), loose: uniq(ls.filter(l => !l.store).map(l => l.chip))};
      });
      return {id: s.id, label: s.label, full: s.full, chips: s.chips, links, hidden, reached, filtered,
        // of the kinds of session it reaches, those some link of it was seen reaching in a real session
        seen: uniq(links.filter(l => l.ev === 'observed').map(l => l.card)).length,
        elsewhere: cards.map(c => c.id).filter(c => elsewhere.includes(c)),
        unreached: cards.map(c => c.id).filter(c => !reached.includes(c) && !filtered.includes(c) && !elsewhere.includes(c)),
        places,
        // some of its edges end in a shared store; and each of its places is a store of its own: the model
        // names a shared store at every one, and no two places name the same
        shared: links.some(l => l.store),
        separate: places.length > 1 && places.every(pl => pl.stores.length > 0)
          && new Set(places.map(pl => pl.stores.slice().sort().join(' '))).size === places.length,
        other: !links.length && !hidden.length, // on the map only on the other side of the setup switch
        scopeOnly: !links.length && hidden.length > 0,
        setupOnly: mine.every(l => l.setupOnly), homes: homes.filter(h => mine.some(l => l.home === h)),
        // the sources its summary points to: kept apart by the model, offered beside it
        related: (REACH.sourceMode.relatedSources[s.id] || []).filter(id => listed.some(x => x.id === id)),
        scopes: ['across', 'within'].filter(x => mine.some(l => l.scope === x))};
    });
    const links = per.flatMap(s => s.links);
    const columns = cols.filter(c => links.some(l => l.col === c.id)).map(c => c.id);
    const chipKeys = uniq(links.map(l => l.col + '|' + l.band + '|' + l.chip));
    const chips = chipKeys.map(key => {
      const ls = links.filter(l => l.col + '|' + l.band + '|' + l.chip === key);
      return {col: ls[0].col, band: ls[0].band, chip: ls[0].chip, kind: kindOfEdges(ls), writes: ls.some(l => l.writes),
        source: ls[0].source, scope: ls[0].scope};
    });
    const nodes = uniq(links.map(l => l.node)).map(n => {
      const ls = links.filter(l => l.node === n);
      return {id: n, chip: ls[0].chip, home: ls[0].home, kind: kindOfEdges(ls), source: ls[0].source};
    });
    const on = settle(picks, classic);
    const hashParts = [];
    if (on.length) hashParts.push('use=' + on.join('.'));
    if (view !== 'columns') hashParts.push('view=' + view);
    if (scope !== 'both') hashParts.push('scope=' + scope);
    if (setup) hashParts.push('setup=1');
    if (full) hashParts.push('labels=full');
    if (classic) hashParts.push('classic=1');
    // the two keys of this mode, after the page's own: mode only in source mode, the sources in table order
    if (mode === 'sources') hashParts.push('mode=sources');
    if (per.length) hashParts.push('src=' + per.map(s => s.id).join('.'));
    return {table, listed: listed.map(s => s.id), all, cards, total: cards.length, sources: per, links, columns,
      shownCards: cols.filter(c => columns.includes(c.id)).flatMap(c => c.cards.filter(cardOffered).map(k => ({col: c.id, id: k.id, reached: links.some(l => l.card === k.id)}))),
      chips, nodes, union: uniq(links.map(l => l.card)).length, hash: hashParts.join('&')};
  }

  return {read, reach, sourceTable, settle, rows, order, homeOf, storeOf, scopeOf,
    classicRows: rows.filter(r => r.classic).map(r => r.id)};
};
