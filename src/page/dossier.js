// The links both views share, and the dossier panel's content. A link joins a picked session card
// to a chip's store at that column's home; it is one reach entry of data/model.json, with its evidence.
'use strict';
(function () {
  const {esc, GL, CARD, COL, COLS} = MM;
  const D = MM.data, S = MM.state;
  const BAND_WORD = Object.fromEntries(D.columns.bands.map(b => [b.id, b.label]));

  const homeShort = h => D.homes[h].short;
  // a chip found at more than one home anywhere in the model gets its home named on the node
  const multiHome = {};
  COLS.forEach(c => Object.values(c.chips).flat().forEach(p => {
    (multiHome[p.chip] = multiHome[p.chip] || new Set()).add(MM.homeOf(c, p.chip));
  }));
  function nodeLabel(chipId, home, full) {
    const c = D.chips[chipId];
    return (full ? c.full : c.label) + (multiHome[chipId].size > 1 ? ' · ' + homeShort(home) : '');
  }
  const cardLabel = (k, full) => {
    const t = full ? k.full : k.label, tag = CARD[k.id].col.tag;
    return tag && !t.toLowerCase().includes(tag.toLowerCase()) && !full ? t + ' (' + tag + ')' : t;
  };
  MM.nodeLabel = nodeLabel;
  MM.cardLabel = cardLabel;

  // ---------- the graph both views describe ----------
  // sessions: the picked cards. links: one per reach entry that is on for the current picks.
  // stores: the nodes those links end at, a chip at a home.
  MM.links = function () {
    const sessions = [], links = [], stores = new Map();
    MM.activeCols().forEach(col => {
      const placed = MM.placements(col);
      col.cards.forEach(card => {
        if (!MM.cardPicked(card, col)) return;
        sessions.push({id: card.id, col, card});
        placed.forEach(({band, p}) => p.reach.forEach(r => {
          if (r.card !== card.id || !MM.reachOn(r, col)) return;
          const home = MM.homeOf(col, p.chip);
          const node = p.chip + '@' + home;
          const l = {id: card.id + '>' + node, card: card.id, col: col.id, node, chip: p.chip, home, band, p, r,
            kind: MM.reachKind(p, r), ev: MM.evidenceKind(r), writes: MM.reachWrites(p, r), wk: MM.writeKind(p, r)};
          links.push(l);
          if (!stores.has(node)) stores.set(node, {id: node, chip: p.chip, home, store: MM.storeOf(col, p.chip), links: []});
          stores.get(node).links.push(l);
        }));
      });
    });
    stores.forEach(st => {
      const ks = st.links.map(l => l.kind), seen = ks.filter(k => k === 'seen').length;
      st.kind = ks.every(k => k === 'setup') ? 'setup' : seen === ks.filter(k => k !== 'setup').length ? 'seen' : seen ? 'mixed' : 'doc';
    });
    return {sessions, links, stores: [...stores.values()]};
  };

  const KIND_WORDS = {seen: 'Seen in a real session', doc: 'Documented, not seen yet', setup: 'Only with the example setup',
    mixed: 'Seen in some of these sessions, documented for the rest'};
  const EV_WORDS = MM.EV_WORDS;
  MM.KIND_WORDS = KIND_WORDS;
  // a swatch in the chip's own style, with no text of its own: the words beside it say what the style means
  const kindChip = kind => '<span class="kchip ' + kind + '" aria-hidden="true">' + (kind === 'setup' ? '<span class="g">⚙</span>' : '') + '</span>';
  const head = (title, sub) => '<h2 id="dossier-title" tabindex="-1">' + title + '</h2>' + (sub ? '<div class="kind">' + sub + '</div>' : '');
  const agentsNote = chipId => chipId.startsWith('agents_md')
    ? '<div class="fn">* ' + esc(D.footnotes.agents.text) + (S.setup ? ' ' + esc(D.footnotes.agents.setupText) : '')
      + D.footnotes.agents.quote.map(MM.quoteHTML).join('') + '</div>' : '';
  const and = xs => (xs.length > 1 ? xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1] : xs.join(''));

  // Evidence cards. Sessions backed by exactly the same evidence share one card, so a quote is shown once.
  // items: [{label, on, r, extra}] -> html
  function evidenceCards(items) {
    const groups = new Map();
    items.forEach(it => {
      const body = MM.evidenceHTML(it.r);
      const key = (it.on ? '1' : '0') + '|' + (it.extra || '') + '|' + body;
      if (!groups.has(key)) groups.set(key, {labels: [], on: it.on, extra: it.extra, body, ev: MM.evidenceKind(it.r)});
      groups.get(key).labels.push(it.label);
    });
    // the sessions the reader picked come first: their evidence is what the lines above rest on
    return [...groups.values()].sort((a, b) => (b.on ? 1 : 0) - (a.on ? 1 : 0)).map(g => '<div class="evcard' + (g.on ? '' : ' notpicked') + '" data-evidence="' + g.ev + '"><h3>'
      + GL(esc(g.labels.join(', '))) + (g.on ? '' : ' (not picked)')
      + (g.extra ? ' <span class="modes">· ' + esc(g.extra) + '</span>' : '') + '</h3>' + g.body + '</div>').join('');
  }
  const generalQuotes = (c, ev) => (c.quotes || []).filter(q => !ev.includes('data-quote="' + q + '"')).map(MM.quoteHTML).join('');
  // Who writes it, and how each write is backed. A write the docs describe is said apart from one a session made.
  function writesHTML(entries) {
    const names = k => GL(esc(and([...new Set(entries.filter(e => e.wk === k).map(e => e.label))])));
    const has = k => entries.some(e => e.wk === k);
    if (!has('seen') && !has('doc')) return 'Read. No write was seen or documented.';
    const one = new Set(entries.map(e => e.label)).size === 1;
    const parts = [];
    if (has('seen')) parts.push((one ? 'Read and written' : 'Read and written by ' + names('seen')) + ': the write was seen in a real session');
    if (has('doc')) parts.push((one ? 'Read and written' : 'Read and written by ' + names('doc')) + ': the write is documented, not seen yet');
    if (has('')) parts.push('Read by ' + names('') + ': no write seen or documented');
    return parts.join('. ') + '.';
  }

  // the same store, written through another chip: the memory tool beside the memory a session starts with
  function otherWriters(chipId, store) {
    const out = [];
    if (!store) return out;
    MM.activeCols().forEach(cc => MM.placements(cc).forEach(({p}) => {
      if (p.chip === chipId || MM.storeOf(cc, p.chip) !== store) return;
      if (p.reach.some(r => MM.reachOn(r, cc) && MM.writeKind(p, r))) out.push(D.chips[p.chip].label);
    }));
    return [...new Set(out)];
  }

  function chipDossier(colId, chipId) {
    const col = COL[colId];
    if (!col || !D.chips[chipId]) return '';
    const mine = MM.placements(col).find(x => x.p.chip === chipId);
    if (!mine || !MM.colActive(col)) return '';
    const p = mine.p, c = D.chips[chipId];
    const where = MM.activeCols().map(cc => ({cc, x: MM.placements(cc).find(y => y.p.chip === chipId)})).filter(o => o.x);
    const reachLis = where.map(({cc, x}) => {
      const rs = x.p.reach.filter(MM.reachOffered);
      const yes = rs.filter(r => MM.reachOn(r, cc)).map(r => CARD[r.card].card.label);
      const no = rs.filter(r => !MM.reachOn(r, cc)).map(r => CARD[r.card].card.label);
      const kind = MM.chipKind(cc, x.p);
      const other = cc !== col && kind !== MM.chipKind(col, p) ? ' <span class="notpicked">(' + KIND_WORDS[kind].toLowerCase() + ' there)</span>' : '';
      return '<li><span class="colname">' + esc(cc.title + ' ' + cc.subs[0]) + ':</span>' + other + ' '
        + (yes.length ? GL(esc(yes.join(', '))) : '<span class="notpicked">none of your picks</span>')
        + (no.length ? ' <span class="notpicked">· also ' + GL(esc(no.join(', '))) + ' (not picked)</span>' : '') + '</li>';
    }).join('');
    const whens = [...new Set(where.map(o => BAND_WORD[o.x.band]))];
    const homes = [...new Set(where.map(o => D.homes[MM.homeOf(o.cc, chipId)].label))];
    const entries = [];
    where.forEach(({cc, x}) => x.p.reach.filter(MM.reachOffered).forEach(r => {
      const k = CARD[r.card].card;
      entries.push({label: cardLabel(k), on: MM.reachOn(r, cc), r, writes: MM.reachWrites(x.p, r), wk: MM.writeKind(x.p, r)});
    }));
    const live = entries.some(e => e.on) ? entries.filter(e => e.on) : entries;
    const ev = evidenceCards(entries);
    const general = generalQuotes(c, ev);
    const kind = MM.chipKind(col, p);
    const store = MM.storeOf(col, chipId);
    const via = entries.some(e => e.on) ? otherWriters(chipId, store) : [];
    return head(GL(esc(MM.chipText(col, p, false))), kindChip(kind) + esc(KIND_WORDS[kind]))
      + '<p class="full">' + esc(c.full) + '</p>'
      + '<dl><dt>Reaches</dt><dd><ul>' + reachLis + '</ul></dd>'
      + '<dt>When</dt><dd>' + esc(whens.join('; ')) + '</dd>'
      + '<dt>Read or written</dt><dd>' + writesHTML(live)
        + (via.length && !live.some(e => e.wk) ? '<span class="caveat" data-via>Your sessions write the same store through ' + GL(esc(and(via))) + '.</span>' : '') + '</dd>'
      + '<dt>Lives in</dt><dd>' + esc(homes.join('; ')) + (c.where ? '<span class="caveat">' + esc(c.where) + '</span>' : '') + '</dd>'
      + (store && MM.chipLit(col, p) ? '<dt>Shared?</dt><dd>' + syncSentence(store) + '</dd>' : '')
      + (!store ? '<dt>Shared?</dt><dd>Not a shared store: each session gets its own.</dd>' : '')
      + '<dt>Evidence</dt><dd>' + ev + (general ? '<div class="evcard"><h3>Anthropic’s docs</h3>' + general + '</div>' : '') + '</dd></dl>'
      + agentsNote(chipId);
  }

  // one sentence on who, among the kinds of session the reader picked, shares a store
  function syncSentence(storeId) {
    const {ctxs, cover} = MM.syncCompute();
    const who = cover.get(storeId) || [], n = ctxs.length;
    const st = D.stores[storeId];
    const part = 'Part of <b>' + esc(st.brief) + '</b>. ';
    const cond = st.shareIf && who.length > 1 ? ' <span class="caveat">Shared only ' + esc(st.shareIf) + '.</span>' : '';
    if (!who.length) return part + 'None of the kinds of session you picked reaches it.';
    if (n === 1) return part + 'Used by the one kind of session you picked: ' + esc(who[0].name) + '.';
    if (who.length === n) return part + '<b class="ok">Shared by all ' + n + '</b> kinds of session you picked.' + cond;
    if (who.length === 1) return part + '<b class="no">Used by one only:</b> ' + esc(who[0].name) + ' (1 of ' + n + ' you picked).';
    return part + '<b class="some">Shared by ' + who.length + ' of ' + n + ':</b> ' + esc(and(who.map(c => c.name))) + '.' + cond;
  }
  MM.syncSentence = syncSentence;

  function cardDossier(cardId) {
    const {col, card} = CARD[cardId];
    if (!MM.cardPicked(card, col)) return '';
    const g = MM.links();
    const mine = g.links.filter(l => l.card === cardId);
    const byBand = D.columns.bands.map(b => {
      const ls = mine.filter(l => l.band === b.id);
      if (!ls.length) return '';
      return '<h3>' + esc(b.label) + '</h3><ul class="nodelinks">' + ls.map(l => '<li><button type="button" class="clink k-' + l.kind
        + '" data-target="node|' + esc(l.node) + '">' + GL(esc((l.kind === 'setup' ? '⚙ ' : '') + nodeLabel(l.chip, l.home, S.full)))
        + '</button> <span class="modes">' + MM.rwWords(l.p, l.r, true)
        + (l.r.listNote ? ' · ' + esc(l.r.listNote) : '') + '</span></li>').join('') + '</ul>';
    }).join('');
    const sub = '<span class="sw t-' + col.tint + '" aria-hidden="true"></span>' + esc(col.title + ' ' + col.subs.join(' · '));
    const yours = D.sessions.filter(s => s.card === cardId && s.picks.some(MM.picked)).map(s => (!S.classic && s.solo) || s.name);
    // the groups of real sessions by their plain names, each ahead of its id in the data, as the evidence lists give them
    const evid = (card.observed ? '<p>Seen in real sessions of this kind:</p><ul class="ev" data-card-groups>' + card.observed.map(x => '<li>' + MM.groupName(x) + '<code>' + esc(x) + '</code></li>').join('') + '</ul>' : '')
      + (card.quote || []).map(MM.quoteHTML).join('')
      + (card.inferred ? '<p class="inferred"><b>Inferred.</b> ' + esc(card.inferred) + '</p>' : '')
      + (card.caveat ? '<p class="caveat"><b>Caveat.</b> ' + esc(card.caveat) + '</p>' : '');
    return head(GL(esc(card.full)), sub)
      + '<dl>' + (yours.length ? '<dt>Your picks</dt><dd>' + esc(yours.join(', ')) + '</dd>'
        : card.auto ? '<dt>Why it is here</dt><dd>' + esc(card.auto) + '.</dd>' : '')
      + '<dt>Memory it touches</dt><dd>' + (byBand || '<p class="notpicked">Nothing on the map as it is filtered now.</p>') + '</dd>'
      + '<dt>Evidence</dt><dd>' + evid + '</dd></dl>';
  }

  function nodeDossier(nodeId) {
    const [chipId, home] = nodeId.split('@');
    const c = D.chips[chipId], h = D.homes[home];
    if (!c || !h) return '';
    const g = MM.links();
    const st = g.stores.find(s => s.id === nodeId);
    if (!st) return '';
    const links = st.links, kind = st.kind;
    const siblings = g.stores.filter(s => s.chip === chipId && s.id !== nodeId);
    const ev = evidenceCards(links.map(l => ({label: cardLabel(CARD[l.card].card), on: true, r: l.r,
      extra: BAND_WORD[l.band].toLowerCase() + ' · ' + MM.rwWords(l.p, l.r, false)})));
    const general = generalQuotes(c, ev);
    const sync = st.store ? syncSentence(st.store) : 'Not a shared store: each session gets its own.';
    return head(GL(esc((kind === 'setup' ? '⚙ ' : '') + nodeLabel(chipId, home, false))),
      kindChip(kind) + esc(KIND_WORDS[kind]))
      + '<p class="home"><span class="sw t-' + h.tint + '" aria-hidden="true"></span>' + esc(h.label) + (h.sub ? ' · ' + esc(h.sub) : '') + '</p>'
      + (c.where ? '<p class="caveat">' + esc(c.where) + '</p>' : '')
      + '<p class="scopetag">' + ((st.store ? D.stores[st.store].scope : c.scope) === 'across' ? 'Carries across projects and repos' : 'Stays in one project or repo') + '</p>'
      + '<p class="full">' + esc(c.full) + '</p>'
      + '<dl><dt>Shared?</dt><dd>' + sync + '</dd>'
      + (siblings.length ? '<dt>See also</dt><dd><p class="seehint">' + (st.store ? 'The same kind of thing, kept somewhere else: each is its own store.' : 'The same kind of thing in another place.') + '</p>'
        + siblings.map(s => '<button type="button" class="clink" data-target="node|' + esc(s.id) + '">' + esc(nodeLabel(s.chip, s.home, false)) + '</button>').join(' ') + '</dd>' : '')
      + '<dt>Reached by</dt><dd>' + ev + '</dd>'
      + (general ? '<dt>Docs</dt><dd>' + general + '</dd>' : '') + '</dl>' + agentsNote(chipId);
  }

  function setupDossier(id) {
    const it = D.setup.items.find(x => x.id === id);
    if (!it || !S.setup) return '';
    const cols = MM.activeCols();
    const lis = it.chips.map(chipId => {
      const inCols = cols.filter(c => MM.placements(c).some(x => x.p.chip === chipId));
      const when = [...new Set(inCols.flatMap(c => MM.placements(c).filter(x => x.p.chip === chipId).map(x => BAND_WORD[x.band].toLowerCase())))];
      const inf = it.inferred && it.inferred[chipId];
      return '<li><span class="chip setup sample" aria-hidden="true"><span class="g">⚙</span> ' + esc(D.chips[chipId].label) + '</span> '
        + (inCols.length ? esc(inCols.map(c => c.title + ' ' + c.subs[0]).join(', ')) + ' <span class="modes">· ' + esc(when.join(', ')) + '</span>'
          : '<span class="notpicked">none of your picks</span>')
        + (inf ? '<p class="inferred"><b>Inferred.</b> ' + esc(inf) + '</p>' : '') + '</li>';
    }).join('');
    return head(esc(it.name), kindChip('setup') + 'Part of the example setup: ' + esc(it.sub))
      + '<dl><dt>Adds</dt><dd><ul>' + lis + '</ul></dd>'
      + (it.names ? '<dt>In the author’s setup</dt><dd>' + esc(it.names) + '</dd>' : '')
      + '<dt>About</dt><dd>' + esc(D.setup.sub) + '</dd></dl>';
  }

  // a box above the columns: the stores kept in one place online, and which of your sessions share each
  function topDossier(gid) {
    const T = D.topStores[gid];
    if (!T) return '';
    const {cover} = MM.syncCompute();
    const ids = Object.keys(D.stores).filter(id => D.stores[id].top === gid && cover.has(id));
    if (!ids.length) return '';
    return head(esc(T.title), '<span class="sw t-' + T.tint + '" aria-hidden="true"></span>Where this memory is kept')
      + '<dl>' + ids.map(id => '<dt>' + esc(D.stores[id].brief) + '</dt><dd><p class="full">' + esc(D.stores[id].full) + '</p>' + syncSentence(id) + '</dd>').join('') + '</dl>';
  }

  function rcDossier() {
    const rc = D.remoteControl;
    const cols = MM.rcCols();
    if (!cols.length) return '';
    return head(esc(rc.title), 'Runs on this computer')
      + '<p>' + esc(rc.text) + '</p>'
      + '<dl><dt>Runs on</dt><dd>' + esc(cols.map(c => c.title + ' ' + c.subs[0]).join(', ')) + '</dd>'
      + '<dt>Evidence</dt><dd>' + MM.evidenceHTML({observed: rc.observed, quote: rc.quote, note: rc.note})
      + '</dd></dl>';
  }

  // '' when the target is not on the map as it stands (a stale link, a filter, a pick that is gone)
  MM.dossierHTML = function (target) {
    if (!target) return '';
    // source mode has its own dossiers (sources.js), and adds the target type source|<id>
    if (S.mode === 'sources') return MM.sources.dossierHTML(target);
    const [type, a, b] = target.split('|');
    // a chip or a store ends with the way into source mode: "see everything this source reaches"
    if (type === 'chip') return MM.sources.withBridge(chipDossier(a, b), b);
    if (type === 'card') return CARD[a] ? cardDossier(a) : '';
    if (type === 'node') return MM.sources.withBridge(nodeDossier(a), a.split('@')[0]);
    if (type === 'setup') return setupDossier(a);
    if (type === 'rc') return rcDossier();
    if (type === 'top') return topDossier(a);
    return '';
  };
})();
