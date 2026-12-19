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
    return tag && !t.includes('(' + tag + ')') && !full ? t + ' (' + tag + ')' : t;
  };
  MM.nodeLabel = nodeLabel;
  MM.cardLabel = cardLabel;

  // ---------- the graph both views describe ----------
  MM.links = function () {
    const sessions = [], links = [], stores = new Map();
    MM.activeCols().forEach(col => {
      const placed = MM.placements(col);
      col.cards.forEach(card => {
        if (!MM.cardPicked(card, col)) return;
        sessions.push({id: card.id, col, card});
        placed.forEach(({band, p}) => p.reach.forEach(r => {
          if (r.card !== card.id) return;
          const home = MM.homeOf(col, p.chip);
          const node = p.chip + '@' + home;
          const l = {id: card.id + '>' + node, card: card.id, col: col.id, node, chip: p.chip, home, band, p, r,
            kind: p.kind, ev: MM.evidenceKind(r), writes: !!p.writes};
          links.push(l);
          if (!stores.has(node)) stores.set(node, {id: node, chip: p.chip, home, kinds: new Set(), links: []});
          const st = stores.get(node);
          st.kinds.add(p.kind);
          st.links.push(l);
        }));
      });
    });
    stores.forEach(st => { st.kind = st.kinds.has('seen') ? 'seen' : st.kinds.has('setup') ? 'setup' : 'doc'; });
    return {sessions, links, stores: [...stores.values()]};
  };

  const KIND_WORDS = {seen: 'Seen in a real session', doc: 'Documented, not seen yet', setup: 'Only because of your setup'};
  const EV_WORDS = {observed: 'observed', quote: 'documented', inferred: 'inferred'};
  MM.EV_WORDS = EV_WORDS;
  const kindChip = kind => '<span class="chip ' + kind + ' sample" aria-hidden="true">' + (kind === 'setup' ? '<span class="g">⚙</span> ' : '') + 'chip</span>';
  const head = (title, sub) => '<h2 id="dossier-title" tabindex="-1">' + title + '</h2>' + (sub ? '<div class="kind">' + sub + '</div>' : '');
  const agentsNote = chipId => (chipId.startsWith('agents_md') || chipId === 'repo_agents_md')
    ? '<div class="fn">* ' + esc(D.footnotes.agents.text) + (S.setup ? ' ' + esc(D.footnotes.agents.setupText) : '')
      + D.footnotes.agents.quote.map(MM.quoteHTML).join('') + '</div>' : '';

  function chipDossier(colId, chipId) {
    const col = COL[colId];
    const mine = MM.placements(col).find(x => x.p.chip === chipId);
    if (!mine) return '';
    const p = mine.p, c = D.chips[chipId];
    const where = MM.activeCols().map(cc => ({cc, x: MM.placements(cc).find(y => y.p.chip === chipId)})).filter(o => o.x);
    if (!where.some(o => o.cc === col)) where.unshift({cc: col, x: mine});
    const reachLis = where.map(({cc, x}) => {
      const yes = x.p.reach.filter(r => MM.cardPicked(CARD[r.card].card, cc)).map(r => CARD[r.card].card.label);
      const no = x.p.reach.filter(r => !MM.cardPicked(CARD[r.card].card, cc)).map(r => CARD[r.card].card.label);
      const other = x.p.kind !== p.kind ? ' <span class="notpicked">(' + KIND_WORDS[x.p.kind].toLowerCase() + ' there)</span>' : '';
      return '<li><span class="colname">' + esc(cc.title + ' ' + cc.subs[0]) + ':</span>' + other + ' '
        + (yes.length ? GL(esc(yes.join(', '))) : '<span class="notpicked">none of your picks</span>')
        + (no.length ? ' <span class="notpicked">· also ' + GL(esc(no.join(', '))) + ' (not picked)</span>' : '') + '</li>';
    }).join('');
    const whens = [...new Set(where.map(o => BAND_WORD[o.x.band]))];
    const homes = [...new Set(where.map(o => D.homes[MM.homeOf(o.cc, chipId)].label))];
    let ev = '';
    where.forEach(({cc, x}) => x.p.reach.forEach(r => {
      const k = CARD[r.card].card;
      const on = MM.cardPicked(k, cc);
      ev += '<div class="evcard' + (on ? '' : ' notpicked') + '" data-evidence="' + MM.evidenceKind(r) + '"><h3>'
        + GL(esc(cardLabel(k))) + (on ? '' : ' (not picked)') + '</h3>' + MM.evidenceHTML(r) + '</div>';
    }));
    const general = (c.quotes || []).filter(q => !ev.includes('data-quote="' + q + '"')).map(MM.quoteHTML).join('');
    return head(GL(esc(MM.chipText(p, false))), kindChip(p.kind) + esc(KIND_WORDS[p.kind]))
      + '<p class="full">' + esc(c.full) + '</p>'
      + '<dl><dt>Reaches</dt><dd><ul>' + reachLis + '</ul></dd>'
      + '<dt>When</dt><dd>' + esc(whens.join('; ')) + '</dd>'
      + '<dt>Read or written</dt><dd>' + (p.writes ? 'Read, and the session also writes it' : 'Only read') + '</dd>'
      + '<dt>Lives in</dt><dd>' + esc(homes.join('; ')) + '</dd>'
      + '<dt>Evidence</dt><dd>' + ev + (general ? '<div class="evcard"><h3>Anthropic’s docs</h3>' + general + '</div>' : '') + '</dd></dl>'
      + agentsNote(chipId);
  }

  function cardDossier(cardId) {
    const {col, card} = CARD[cardId];
    const g = MM.links();
    const mine = g.links.filter(l => l.card === cardId);
    const byBand = D.columns.bands.map(b => {
      const ls = mine.filter(l => l.band === b.id);
      if (!ls.length) return '';
      return '<h3>' + esc(b.label) + '</h3><ul class="nodelinks">' + ls.map(l => '<li><button type="button" class="clink k-' + l.kind
        + '" data-target="node|' + esc(l.node) + '">' + GL(esc((l.kind === 'setup' ? '⚙ ' : '') + nodeLabel(l.chip, l.home, S.full)))
        + '</button> <span class="modes">' + (l.writes ? 'reads and writes' : 'reads') + ' · ' + EV_WORDS[l.ev] + '</span></li>').join('') + '</ul>';
    }).join('');
    const sub = '<span class="sw t-' + col.tint + '" aria-hidden="true"></span>' + esc(col.title + ' ' + col.subs.join(' · '));
    const evid = card.observed ? '<p>Observed sessions of this kind: ' + card.observed.map(x => '<code>' + esc(x) + '</code>').join(', ') + '.</p>'
      : '<p class="inferred"><b>Inferred.</b> ' + esc(card.inferred) + '</p>'
    const evid2 = evid + (card.caveat ? '<p class="caveat"><b>Caveat.</b> ' + esc(card.caveat) + '</p>' : '');
    return head(GL(esc(card.full)), sub)
      + (MM.cardPicked(card, col) ? '' : '<p class="notpicked">Not among your picks.</p>')
      + '<dl><dt>Memory it touches</dt><dd>' + (byBand || '<p class="notpicked">Nothing in the scope you picked.</p>') + '</dd>'
      + '<dt>Evidence</dt><dd>' + evid2 + '</dd></dl>';
  }

  function nodeDossier(nodeId) {
    const [chipId, home] = nodeId.split('@');
    const c = D.chips[chipId], h = D.homes[home];
    if (!c || !h) return '';
    const g = MM.links();
    const st = g.stores.find(s => s.id === nodeId);
    const links = st ? st.links : [];
    const kind = st ? st.kind : 'doc';
    const sessionsN = g.sessions.length, who = [...new Set(links.map(l => l.card))];
    let sync;
    if (!links.length) sync = 'None of the sessions you picked reaches it.';
    else if (sessionsN === 1) sync = 'Reached by your one picked session.';
    else if (who.length === sessionsN) sync = '<b class="ok">In sync across your selection:</b> every session you picked reaches the same store.';
    else sync = '<b class="no">Kept separate:</b> only in ' + esc(MM.whoText(who.map(id => cardLabel(CARD[id].card)))) + ' (' + who.length + ' of ' + sessionsN + ').';
    if (home === 'repo' && who.length > 1) sync += ' <span class="caveat">Counts as one store only when those sessions open the same repo.</span>';
    const siblings = g.stores.filter(s => s.chip === chipId && s.id !== nodeId);
    const ev = links.map(l => '<div class="evcard" data-evidence="' + l.ev + '"><h3>' + GL(esc(cardLabel(CARD[l.card].card)))
      + ' <span class="modes">· ' + esc(BAND_WORD[l.band].toLowerCase()) + ' · ' + (l.writes ? 'reads and writes' : 'reads') + '</span></h3>'
      + MM.evidenceHTML(l.r) + '</div>').join('');
    const general = (c.quotes || []).filter(q => !ev.includes('data-quote="' + q + '"')).map(MM.quoteHTML).join('');
    return head(GL(esc((kind === 'setup' ? '⚙ ' : '') + nodeLabel(chipId, home, false))),
      kindChip(kind) + esc(KIND_WORDS[kind]))
      + '<p class="home"><span class="sw t-' + h.tint + '" aria-hidden="true"></span>' + esc(h.label) + (h.sub ? ' · ' + esc(h.sub) : '') + '</p>'
      + '<p class="scopetag">' + (c.scope === 'across' ? 'Remembered across projects and repos' : 'Kept within one project or repo') + '</p>'
      + '<p class="full">' + esc(c.full) + '</p>'
      + '<dl><dt>Sync</dt><dd>' + sync + '</dd>'
      + (siblings.length ? '<dt>See for yourself</dt><dd><p class="seehint">The same kind of thing, kept somewhere else: each is its own store.</p>'
        + siblings.map(s => '<button type="button" class="clink" data-target="node|' + esc(s.id) + '">' + esc(nodeLabel(s.chip, s.home, false)) + '</button>').join(' ') + '</dd>' : '')
      + '<dt>Reached by</dt><dd>' + (ev || '<p class="notpicked">No session you picked.</p>') + '</dd>'
      + (general ? '<dt>Docs</dt><dd>' + general + '</dd>' : '') + '</dl>' + agentsNote(chipId);
  }

  function setupDossier(id) {
    const it = D.setup.items.find(x => x.id === id);
    if (!it) return '';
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
    return head(esc(it.name), kindChip('setup') + 'Part of your setup: ' + esc(it.sub))
      + '<dl><dt>Adds</dt><dd><ul>' + lis + '</ul></dd>'
      + '<dt>Kept by</dt><dd>' + esc(D.setup.sub) + '.</dd></dl>';
  }

  function rcDossier() {
    const rc = D.remoteControl;
    const cols = MM.rcCols();
    return head(esc(rc.title), 'Runs on your computer')
      + '<p>' + esc(rc.text) + '</p>'
      + '<dl><dt>Runs on</dt><dd>' + (cols.length ? esc(cols.map(c => c.title + ' ' + c.subs[0]).join(', ')) : '<span class="notpicked">none of your picks</span>') + '</dd>'
      + '<dt>Evidence</dt><dd>' + MM.evidenceHTML({observed: rc.observed}) + rc.quote.map(MM.quoteHTML).join('')
      + '</dd></dl>';
  }

  MM.dossierHTML = function (target) {
    if (!target) return '';
    const [type, a, b] = target.split('|');
    if (type === 'chip') return chipDossier(a, b);
    if (type === 'card') return CARD[a] ? cardDossier(a) : '';
    if (type === 'node') return nodeDossier(a);
    if (type === 'setup') return setupDossier(a);
    if (type === 'rc') return rcDossier();
    return '';
  };
})();
