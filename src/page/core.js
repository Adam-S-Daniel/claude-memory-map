// Claude Memory Map: shared state, the one picker, the summary of what is shared, hints, the setup
// row, the view switch, the link (the whole state lives in the URL hash) and the dossier panel.
// columns.js and constellation.js draw the two views.
// All text comes from MM_DATA, which src/build_map.py inlines from data/model.json.
'use strict';
const MM = (window.MM = {});
(function () {
  const D = MM_DATA;
  MM.data = D;
  // Ids arrive from the address (use=, src=, open=), so every table that is looked up by id has no prototype:
  // a name every object inherits, such as "constructor", then finds nothing instead of a function.
  const table = o => Object.assign(Object.create(null), o);
  ['chips', 'stores', 'homes', 'topStores'].forEach(k => { D[k] = table(D[k]); });
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => [...(el || document).querySelectorAll(s)];
  const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  // the symbol glyphs come from the small Glyphs font
  const GL = s => s.replace(/([✎⚙↳✓])/g, '<span class="g" aria-hidden="true">$1</span>');
  Object.assign(MM, {$, $$, esc, GL, table});

  // ---------- state: ONE state for both views; the URL hash is its written form ----------
  const VIEWS = ['columns', 'constellation'];
  const SCOPES = ['both', 'across', 'within'];
  const S = (MM.state = {picks: new Set(), scope: 'both', full: false, setup: false, classic: false, view: 'columns',
    pickerOpen: true, open: null, opener: null, listShown: false});

  // ---------- model lookups ----------
  const COLS = D.columns.list;
  const COL = table(Object.fromEntries(COLS.map(c => [c.id, c])));
  const CARD = table({});
  COLS.forEach(c => c.cards.forEach(k => { CARD[k.id] = {col: c, card: k}; }));
  const ROWS = D.picker.groups.flatMap(g => g.rows.filter(r => r.id));
  const ROW = table(Object.fromEntries(ROWS.map(r => [r.id, r])));
  const BAND = table(Object.fromEntries(D.columns.bands.map(b => [b.id, b])));
  Object.assign(MM, {COLS, COL, CARD, ROWS, ROW, BAND});

  // ---------- what is on offer: classic projects are an option, off by default ----------
  const rowOffered = id => !ROW[id].classic || S.classic;
  const cardOffered = card => !!card.auto || card.picks.some(rowOffered);
  const chipOffered = chipId => !D.chips[chipId].classic || S.classic;
  const reachOffered = r => cardOffered(CARD[r.card].card) && (!r.rows || r.rows.some(rowOffered));

  // ---------- what is picked ----------
  const picked = id => S.picks.has(id);
  const colCodePicked = col => (col.codePicks || []).some(picked);
  // a column shows when one of its own session cards is picked
  const colActive = col => col.cards.some(k => !k.auto && k.picks.some(picked));
  function cardPicked(card, col) {
    col = col || CARD[card.id].col;
    return card.auto ? colCodePicked(col) : card.picks.some(picked);
  }
  const activeCols = () => COLS.filter(colActive);
  function homeOf(col, chipId) {
    const l = D.chips[chipId].lives;
    return l === 'local' ? col.home : (col.homes && col.homes[l]) || l;
  }
  // the shared store a chip stands for in this column; null when each session gets its own (not a store)
  function storeOf(col, chipId) {
    const st = D.chips[chipId].store;
    if (!st) return null;
    return typeof st === 'string' ? st : st[homeOf(col, chipId)] || null;
  }
  // across projects or within one: the store's own scope where the chip stands for a store in this column
  function scopeOf(col, chipId) {
    const st = storeOf(col, chipId);
    return st ? D.stores[st].scope : D.chips[chipId].scope;
  }
  const inScope = (col, chipId) => S.scope === 'both' || scopeOf(col, chipId) === S.scope;
  // a placement is on the map when the setup switch, the classic option and the Show filter all allow it
  const viewOk = (p, col) => (S.setup ? p.view !== 'stock' : p.view !== 'setup') && chipOffered(p.chip) && inScope(col, p.chip)
    && p.reach.some(reachOffered);
  function placements(col) {
    const out = [];
    D.columns.bands.forEach(b => (col.chips[b.id] || []).forEach(p => { if (viewOk(p, col)) out.push({band: b.id, p}); }));
    return out;
  }
  // one reach entry is one edge: that session card reaches that chip, sometimes only for some of the card's picker rows
  const reachOn = (r, col) => reachOffered(r) && cardPicked(CARD[r.card].card, col) && (!r.rows || r.rows.some(picked));
  const chipLit = (col, p) => p.reach.some(r => reachOn(r, col));
  const reachKind = (p, r) => (p.kind === 'setup' ? 'setup' : r.observed ? 'seen' : 'doc');
  const reachWrites = (p, r) => (r.writes !== undefined ? !!r.writes : !!p.writes);
  // how a drawn write is backed: 'seen' when a real session wrote it, 'doc' when only a quote or a stated reason
  // says so, '' when the map draws no write for this link
  const writeKind = (p, r) => (!reachWrites(p, r) ? '' : (r.observed || []).some(k => /\.wrote$/.test(k)) ? 'seen' : 'doc');
  // the reach entries a chip stands for right now: the lit ones, or every offered one when none is lit
  function liveReach(col, p) {
    const offered = p.reach.filter(reachOffered);
    const lit = offered.filter(r => reachOn(r, col));
    return lit.length ? lit : offered;
  }
  function chipKind(col, p) {
    if (p.kind === 'setup') return 'setup';
    const rs = liveReach(col, p), seen = rs.filter(r => r.observed).length;
    return seen === rs.length ? 'seen' : seen ? 'mixed' : 'doc';
  }
  const chipWrites = (col, p) => liveReach(col, p).some(r => reachWrites(p, r));
  const chipText = (col, p, full) => {
    const c = D.chips[p.chip];
    return (p.kind === 'setup' ? '⚙ ' : '') + (full ? c.full : c.label) + (chipWrites(col, p) ? ' ✎' : '');
  };
  // RC band: over the computer columns where a Claude Code session the reader checked can be steered
  function rcCols() {
    return COLS.filter(c => c.side === 'computer' && colActive(c) && (
      (picked('remote_control') && colCodePicked(c)) ||
      c.cards.some(k => /_thread$/.test(k.id) && cardPicked(k, c))));
  }
  Object.assign(MM, {picked, colActive, cardPicked, activeCols, placements, chipLit, homeOf, storeOf, scopeOf, chipText, inScope, rcCols,
    viewOk, rowOffered, cardOffered, chipOffered, reachOffered, reachOn, reachKind, reachWrites, writeKind, chipKind, chipWrites});

  // ---------- evidence helpers ----------
  const KEY_RE = /^observed-memory:(.+@[a-z0-9_-]+):([a-z0-9_]+)\.([a-z0-9_]+)$/;
  function parseKey(k) {
    const m = KEY_RE.exec(k);
    if (!m) return null;
    const [, group, what, name] = m;
    return {group, what, name, mode: what === 'flag' || what === 'att' ? 'seen' : name};
  }
  const MODEW = {loaded: 'loaded by the app', read: 'read by a tool call', wrote: 'written by a tool call', seen: 'seen'};
  function evidenceKind(r) { return r.observed ? 'observed' : r.quote ? 'quote' : 'inferred'; }
  const EV_WORDS = {observed: 'seen', quote: 'documented', inferred: 'inferred'};
  // one link in words. A read that was seen and a write that only the docs describe are said apart:
  // "reads · seen; writes · documented". With evidence false the reader already sees how the link is backed.
  function rwWords(p, r, evidence) {
    const wk = writeKind(p, r), ev = EV_WORDS[evidenceKind(r)];
    if (wk === 'doc' && r.observed) return evidence ? 'reads · seen; writes · documented' : 'reads; writes (documented, not seen)';
    return (wk ? 'reads and writes' : 'reads') + (evidence ? ' · ' + ev : '');
  }
  // a group of real sessions in plain words, ahead of its id in the data: "Project threads, in a cloud sandbox"
  function groupName(g) {
    const L = D.observedLabels || {}, i = g.lastIndexOf('@');
    const who = (L.surfaces || {})[g.slice(0, i)], where = (L.sides || {})[g.slice(i + 1)];
    if (!who || !where) return '';
    return '<span class="who">' + esc(who.charAt(0).toUpperCase() + who.slice(1) + ', ' + where) + '</span> ';
  }
  // one reach entry -> html: observed groups and modes, quotes, or "Inferred"
  function evidenceHTML(r) {
    let h = '';
    if (r.observed) {
      const by = {};
      r.observed.map(parseKey).filter(Boolean).forEach(k => { (by[k.group] = by[k.group] || new Set()).add(k.mode); });
      h += '<ul class="ev">' + Object.entries(by).map(([g, ms]) => '<li>' + groupName(g) + '<code>' + esc(g) + '</code> <span class="modes">'
        + esc([...ms].map(m => MODEW[m]).join(', ')) + '</span></li>').join('') + '</ul>';
    }
    (r.quote || []).forEach(q => { h += quoteHTML(q); });
    if (r.inferred) h += '<p class="inferred"><b>Inferred.</b> ' + esc(r.inferred) + '</p>';
    if (r.note) h += '<p class="caveat" data-note>' + esc(r.note) + '</p>';
    return h;
  }
  // An attribute whose value is worked out here. The site that hosts this page checks every built file for links
  // to pages it never wrote, and it reads the file as text, this script included: a tag spelled out around a
  // variable would read to it as a link to a missing page. So a link's address is always set through this.
  const attr = (name, value) => ' ' + name + '="' + esc(value) + '"';
  function quoteHTML(q) {
    const Q = D.quotes[q];
    if (!Q) return '';
    return '<blockquote data-quote="' + esc(q) + '">“' + esc(Q.text) + '”<a' + attr('href', Q.url) + ' rel="noopener">'
      + esc(Q.url.replace(/^https:\/\//, '')) + '</a></blockquote>';
  }
  Object.assign(MM, {parseKey, evidenceHTML, evidenceKind, groupName, quoteHTML, MODEW, EV_WORDS, rwWords});

  // ---------- the summary: which stores your picked kinds of session share ----------
  // One context per kind of session the reader picked. What it reaches is read from the chips'
  // reach entries, the same entries the chips, the graph and the dossiers draw: there is no second table.
  function contexts() {
    return D.sessions.filter(s => s.picks.some(picked)).map(s => {
      const {col} = CARD[s.card];
      const mine = s.picks.filter(picked);
      const stores = new Map();
      placements(col).forEach(({p}) => p.reach.forEach(r => {
        if (r.card !== s.card || !reachOffered(r)) return;
        if (r.rows && !r.rows.some(id => mine.includes(id))) return;
        const id = storeOf(col, p.chip);
        if (!id) return;
        const e = stores.get(id) || {writes: false, seen: false};
        e.writes = e.writes || reachWrites(p, r);
        e.seen = e.seen || !!r.observed;
        stores.set(id, e);
      }));
      return {id: s.id, card: s.card, col: col.id, name: (!S.classic && s.solo) || s.name, stores};
    });
  }
  const storeLabel = s => (S.full ? D.stores[s].full : D.stores[s].brief);
  function whoText(who) {
    return who.length > 3 ? who.slice(0, 2).join(', ') + ' and ' + (who.length - 2) + ' more' : who.join(', ');
  }
  function syncCompute() {
    const ctxs = contexts();
    const cover = new Map();
    ctxs.forEach(c => c.stores.forEach((e, id) => { if (!cover.has(id)) cover.set(id, []); cover.get(id).push(c); }));
    const all = [], some = [], one = [];
    Object.keys(D.stores).filter(id => cover.has(id)).forEach(id => {
      const who = cover.get(id);
      const item = {id, who, seen: who.some(c => c.stores.get(id).seen), writes: who.some(c => c.stores.get(id).writes)};
      (ctxs.length > 1 && who.length === ctxs.length ? all : who.length > 1 ? some : one).push(item);
    });
    return {ctxs, cover, all, some, one};
  }
  Object.assign(MM, {whoText, syncCompute, contexts, storeLabel});
  const storeSpan = it => '<span class="sv' + (it.seen ? '' : ' doc') + '" data-store="' + esc(it.id) + '">' + esc(storeLabel(it.id))
    + (D.stores[it.id].shareIf && it.who.length > 1 ? ' <span class="if">' + esc(D.stores[it.id].shareIf) + '</span>' : '') + '</span>';
  // items that the same sessions share are listed on one line, under those sessions' names
  function byWho(items) {
    const groups = new Map();
    items.forEach(it => {
      const key = it.who.map(c => c.id).join(' ');
      if (!groups.has(key)) groups.set(key, {who: it.who, items: []});
      groups.get(key).items.push(it);
    });
    return [...groups.values()];
  }
  const kinds = n => n + (n === 1 ? ' kind of session' : ' kinds of session');
  function renderSync() {
    const el = $('#sync');
    const {ctxs, all, some, one} = syncCompute();
    if (!ctxs.length) { el.hidden = true; return; }
    el.hidden = false;
    const n = ctxs.length;
    const N = D.syncNotes, notes = [];
    if (picked('remote_control')) notes.push(N.remote_control);
    if (picked('ch_project')) notes.push(N.ch_project);
    if (picked('pj_thread_local_wsl') || picked('pj_thread_local_win')) notes.push(N.thread_local);
    if (picked('duet')) notes.push(N.duet);
    if (['cw_remote_project', 'cw_remote_noproj', 'cw_local_project', 'cw_local_noproj'].some(picked)) notes.push(N.cw_any);
    const list = items => items.map(storeSpan).join('<span class="sepdot" aria-hidden="true"> · </span>');
    // with the Show filter on, the counts are of what the filter lets through, and say so
    const filtered = S.scope === 'both' ? '' : ' under this filter';
    let h;
    if (n === 1) {
      $('#sync-count').textContent = 'You picked ' + kinds(1) + ' · it uses ' + one.length + (one.length === 1 ? ' store' : ' stores') + filtered;
      h = '<div class="sg one"><h3>Used by ' + esc(ctxs[0].name) + '</h3>'
        + (one.length ? '<p class="svs">' + list(one) + '</p>' : '<p class="none">No shared store on this map' + filtered + '.</p>')
        + '<p class="sgnote">Pick a second way you use Claude to see what the two share.</p></div>';
    } else {
      $('#sync-count').textContent = kinds(n) + ' · stores shared by all: ' + all.length + ' · by some: ' + some.length + ' · by one only: ' + one.length + (filtered ? ' ·' + filtered : '');
      h = '<div class="sg all"><h3>Shared by all ' + n + '</h3>'
        + (all.length ? '<p class="svs">' + list(all) + '</p>' : '<p class="none">No store reaches all ' + n + ' kinds of session you picked.</p>') + '</div>';
      if (some.length) h += '<div class="sg some"><h3>Shared by some</h3><ul>' + byWho(some).map(g => '<li data-who="' + esc(g.who.map(c => c.id).join(' '))
        + '"><span class="who">' + esc(whoText(g.who.map(c => c.name))) + '</span> <span class="svs">' + list(g.items) + '</span></li>').join('') + '</ul></div>';
      if (one.length) h += '<div class="sg one"><h3>Used by one only</h3><ul>' + byWho(one).map(g => '<li data-who="' + esc(g.who[0].id)
        + '"><span class="who">' + esc(g.who[0].name) + '</span> <span class="svs">' + list(g.items) + '</span></li>').join('') + '</ul></div>';
    }
    if ([...all, ...some, ...one].some(it => !it.seen)) h += '<p class="sgnote docnote"><span class="sv doc">Dashed</span>: documented by Anthropic, not yet seen in a real session.</p>';
    if (notes.length) h += '<details class="syncnotes"><summary>Notes on your picks (' + notes.length + ')</summary>'
      + notes.map(t => '<p>' + esc(t) + '</p>').join('') + '</details>';
    $('#sync-body').innerHTML = h;
  }

  // ---------- picker: rebuilt when the classic option changes, then kept in step ----------
  function buildPicker() {
    const body = $('#picker-groups');
    const wasOpen = Object.fromEntries($$('details', body).map(d => [d.dataset.group || 'plat:' + d.dataset.plat, d.open]));
    body.innerHTML = D.picker.groups.map(g => {
      let inPlat = false, h = '', n = 0, describes = '';
      g.rows.forEach(r => {
        if (r.platform) {
          h += (inPlat ? '</div></details>' : '') + '<details class="plat" data-plat="' + esc(r.platform) + '"><summary>'
            + '<span class="pt">' + esc(r.platform) + '</span><span class="pc" data-count-plat="' + esc(r.platform) + '"></span></summary><div class="platbody">';
          inPlat = true;
          return;
        }
        if (r.heading) {
          if (r.classic && !S.classic) return;
          // a heading marked "describes" names the rows under it: the rows point at it, so "In WSL" is read with its question
          const hid = 'psub-' + g.id + '-' + (n++);
          if (r.describes) describes = hid; else if (r.level === 1) describes = '';
          h += '<div class="psub' + (r.level ? ' l' + r.level : '') + '" id="' + hid + '">' + esc(r.heading) + '</div>';
          return;
        }
        if (!rowOffered(r.id)) return;
        // with classic projects off, a row that only made sense beside its classic twin shows its stand-alone label
        const v = !S.classic && r.solo ? Object.assign({}, r, r.solo) : r;
        h += '<label class="prow t-' + v.tick + (v.indent ? ' i' + v.indent : '') + '" data-row="' + v.id + '">'
          + '<input type="checkbox" id="' + v.id + '" data-pick="' + v.id + '"' + (describes && v.needs ? ' aria-describedby="' + describes + '"' : '') + '><span class="tick" aria-hidden="true"></span>'
          + '<span class="rl">' + esc(v.label) + (v.isNew ? ' <span class="newtag">NEW</span>' : '')
          + (v.note ? '<span class="rn">' + esc(v.note) + '</span>' : '') + '</span></label>';
      });
      if (inPlat) h += '</div></details>';
      return '<details class="pgroup" open data-group="' + g.id + '"><summary><span class="ph">' + esc(g.head) + '</span>'
        + '<span class="pc" data-count-group="' + g.id + '"></span>'
        + (g.sub ? '<span class="ps">' + esc(g.sub) + '</span>' : '') + '</summary>' + h + '</details>';
    }).join('');
    $$('details', body).forEach(d => {
      const key = d.dataset.group || 'plat:' + d.dataset.plat;
      if (key in wasOpen) d.open = wasOpen[key];
    });
    // one link per group, so the Claude Code rows are a click away from the top of the list
    $('#picker-jump').innerHTML = '<span class="pjl">Go to:</span> ' + D.picker.groups.map(g => '<button type="button" class="linkbtn" data-jump="' + g.id + '">'
      + esc(g.head) + '</button>').join('<span class="sepdot" aria-hidden="true"> · </span>');
    const c = D.picker.classic;
    $('#classic-row').innerHTML = '<input type="checkbox" id="classic"' + (S.classic ? ' checked' : '') + '><span class="tick" aria-hidden="true"></span>'
      + '<span class="rl">' + esc(c.label) + '<span class="rn">' + esc(c.note) + '</span></span>';
  }
  function syncPicker() {
    ROWS.forEach(r => {
      const el = document.getElementById(r.id);
      if (el) el.checked = picked(r.id);
    });
    $('#classic').checked = S.classic;
    D.picker.groups.forEach(g => {
      const n = g.rows.filter(r => r.id && picked(r.id)).length;
      $('[data-count-group="' + g.id + '"]').textContent = n ? n + ' picked' : '';
    });
    $$('details.plat').forEach(d => {
      const n = $$('input[data-pick]:checked', d).length;
      d.querySelector('[data-count-plat]').textContent = n ? String(n) : '';
      if (n) d.open = true;
    });
    const n = S.picks.size;
    $('#selcount').textContent = n ? n + ' picked' : ''; // with nothing picked the heading already says so
    $('#picker-summary').textContent = n ? n + (n === 1 ? ' way' : ' ways') + ' picked' : 'nothing picked yet';
    $('#clearall').classList.toggle('idle', !n);
    $('#clearall').disabled = !n;
    $('#picker-done').hidden = !n;
    $('#picker-done').textContent = 'Show the map (' + n + ' picked)';
  }
  function setPickerOpen(open) {
    S.pickerOpen = open;
    document.body.dataset.picker = open ? 'open' : 'closed';
    $('#picker-toggle').setAttribute('aria-expanded', String(open));
    $('#picker-toggle-label').textContent = open ? 'Hide the list' : 'Change your picks';
    $('#picker-body').hidden = !open;
    if (S.view === 'constellation' && MM.graph) MM.graph.resize();
    const a = S.open && S.opener && S.opener.isConnected ? S.opener : document.activeElement;
    if (a && a !== document.body && a.closest('#main') && a.id !== 'main') a.scrollIntoView({block: 'nearest'});
  }
  MM.setPickerOpen = setPickerOpen;

  // ---------- hints, and the note that says the Show filter is hiding things ----------
  const SCOPE_WORDS = {across: 'what carries across projects and repos', within: 'what stays in one project or repo'};
  function hiddenByScope() {
    if (S.scope === 'both') return 0;
    const was = S.scope;
    S.scope = 'both';
    const all = activeCols().reduce((n, c) => n + placements(c).length, 0);
    S.scope = was;
    return all - activeCols().reduce((n, c) => n + placements(c).length, 0);
  }
  // in one band of one column: how many items only the Show filter keeps off the map
  function hiddenIn(col, bandId) {
    if (S.scope === 'both') return 0;
    const shown = (col.chips[bandId] || []).filter(p => viewOk(p, col)).length;
    const was = S.scope;
    S.scope = 'both';
    const all = (col.chips[bandId] || []).filter(p => viewOk(p, col)).length;
    S.scope = was;
    return all - shown;
  }
  MM.hiddenIn = hiddenIn;
  // the rows a starting point picked, while the picks are still exactly those
  let presetNote = null;
  const sameSet = (a, b) => a.size === b.size && [...a].every(x => b.has(x));
  function renderHints() {
    let h = '';
    if (presetNote && sameSet(presetNote, S.picks)) {
      const names = ROWS.filter(r => S.picks.has(r.id)).map(r => (!S.classic && r.solo && r.solo.label) || r.label);
      h += '<p class="picknote" id="picknote">Picked ' + names.length + (names.length === 1 ? ' way: ' : ' ways: ') + esc(names.join(', ')) + '. '
        + '<button type="button" class="linkbtn" data-reopen>Change your picks</button></p>';
    } else presetNote = null;
    const anyComputerCode = COLS.some(c => c.side === 'computer' && colCodePicked(c));
    if (picked('remote_control') && !anyComputerCode) h += '<p class="hint">' + esc(D.pageHints.remote_control_needs_computer) + '</p>';
    if (S.scope !== 'both' && S.picks.size) {
      const n = hiddenByScope();
      h += '<p class="lensnote" id="lensnote">Showing only ' + SCOPE_WORDS[S.scope] + '. ' + n + (n === 1 ? ' item is' : ' items are')
        + ' hidden. <button type="button" class="linkbtn" data-scope-reset>Show everything</button></p>';
    }
    $('#hints').innerHTML = h;
  }

  // ---------- setup row (only "With an example setup") ----------
  function renderSetupRow() {
    const el = $('#setuprow');
    el.hidden = !S.setup || !S.picks.size;
    if (el.hidden) return;
    const st = D.setup;
    const added = activeCols().reduce((n, c) => n + placements(c).filter(x => x.p.kind === 'setup').length, 0);
    el.innerHTML = '<h2 class="st"><span class="g" aria-hidden="true">⚙</span> ' + esc(st.title) + '</h2><p class="ss">' + esc(st.sub) + '</p>'
      + '<p class="ss" id="setup-added">' + (added ? 'It adds ' + added + (added === 1 ? ' item' : ' items') + ' marked <span class="g" aria-hidden="true">⚙</span> to the columns you picked.'
        : 'It adds nothing to the columns you picked.') + '</p>'
      + '<div class="setupitems">' + st.items.map(it => '<button type="button" class="setupitem" data-setupitem="' + it.id
        + '" aria-haspopup="dialog"><b>' + esc(it.name) + '</b><span>' + esc(it.sub) + '</span></button>').join('') + '</div>';
  }

  // ---------- the link: the whole state, written to and read from the URL hash ----------
  // use=<picked rows joined by dots> view= scope= setup=1 labels=full classic=1 open=<dossier target, ":" for "|">
  // Defaults are left out, so the plain address is the empty map. ?demo (the screenshot and test hook)
  // stands for the demo picks when the hash names none.
  const DEMO = new URLSearchParams(location.search).get('demo');
  const enc = v => encodeURIComponent(v).replace(/%3A/gi, ':').replace(/%40/g, '@');
  MM.urlHooks = []; // other modules add {decode(params) -> value, snapshot() -> value, apply(value), encode(value) -> [[key, text]]}
  function decode(hash) {
    const p = new URLSearchParams(hash);
    const st = {picks: [], view: 'columns', scope: 'both', setup: false, full: false, classic: false, open: null, extra: []};
    const use = p.get('use');
    if (use !== null) st.picks = use.split('.').filter(id => ROW[id]);
    else if (DEMO !== null) { st.picks = D.demo.slice(); st.setup = DEMO === 'setup'; }
    // a row that needs another brings it along, as a click on it would
    const seen = new Set();
    const add = id => { if (seen.has(id)) return; seen.add(id); (ROW[id].needs || []).forEach(add); };
    st.picks.forEach(add);
    st.picks = ROWS.map(r => r.id).filter(id => seen.has(id));
    st.classic = p.get('classic') === '1' || st.picks.some(id => ROW[id].classic); // a link that names a classic row turns the option on
    if (VIEWS.includes(p.get('view'))) st.view = p.get('view');
    if (SCOPES.includes(p.get('scope'))) st.scope = p.get('scope');
    if (p.has('setup')) st.setup = p.get('setup') === '1';
    st.full = p.get('labels') === 'full';
    if (p.get('open')) st.open = p.get('open').replace(/:/g, '|');
    st.extra = MM.urlHooks.map(hk => hk.decode(p));
    if (MM.urlHooks.some((hk, i) => hk.classic && hk.classic(st.extra[i]))) st.classic = true;
    return st;
  }
  const snapshot = () => ({picks: ROWS.map(r => r.id).filter(picked), view: S.view, scope: S.scope, setup: S.setup, full: S.full,
    classic: S.classic, open: S.open, extra: MM.urlHooks.map(hk => hk.snapshot())});
  function encodeOf(st) {
    const parts = [];
    if (st.picks.length || DEMO !== null) parts.push('use=' + st.picks.join('.'));
    if (st.view !== 'columns') parts.push('view=' + st.view);
    if (st.scope !== 'both') parts.push('scope=' + st.scope);
    if (st.setup) parts.push('setup=1');
    if (st.full) parts.push('labels=full');
    if (st.classic) parts.push('classic=1');
    MM.urlHooks.forEach((hk, i) => hk.encode(st.extra[i]).forEach(([k, v]) => parts.push(k + '=' + enc(v))));
    if (st.open) parts.push('open=' + enc(st.open.replace(/\|/g, ':')));
    return parts.join('&');
  }
  const encode = () => encodeOf(snapshot());
  const canon = hash => encodeOf(decode(hash));
  const curHash = () => location.hash.replace(/^#/, '');
  const urlFor = h => location.pathname + location.search + (h ? '#' + h : '');
  const OURS = /(^|&)(use|view|scope|setup|labels|classic|open|mode|src)=/;

  // When a page of the same site frames the map (the tool page on adamdaniel.ai), that page's address is
  // the one a reader copies. So the map reads its state from that address when its own has none, and keeps
  // that address in step. Any other framing, and file://, throws here and the map keeps to its own address.
  let host = null, mirrored = false;
  try {
    if (window.parent !== window && window.parent.location.origin === location.origin && window.parent.history) host = window.parent;
  } catch (err) {
    host = null; // a cross-origin parent: its address is not ours to read or write
  }
  const hostHash = () => host.location.hash.replace(/^#/, '');
  function mirror() {
    if (!host) return;
    try {
      const h = encode(), cur = hostHash();
      if (cur && !OURS.test(cur)) { mirrored = false; return; } // the host's own anchor: leave it alone
      if (cur !== h) host.history.replaceState(host.history.state, '', host.location.pathname + host.location.search + (h ? '#' + h : ''));
      mirrored = true;
    } catch (err) {
      console.warn('Memory map: the framing page’s address could not be updated; using this frame’s own address.', err.name);
      host = null;
      mirrored = false;
    }
  }
  const shareURL = () => (host && mirrored ? host.location.href : location.href);
  MM.shareURL = shareURL;

  // Every change the reader makes is one step in the browser's history, so Back and Forward walk through them.
  let pendingBack = false, backTimer = null;
  function commit(mode, state) {
    if (pendingBack) return; // a Back step is on its way; the address catches up when it lands
    const h = encode();
    if (h !== canon(curHash())) {
      $('#linkbox').hidden = true; // the link in it is to the map as it was
      if (mode === 'replace') history.replaceState(history.state, '', urlFor(h));
      else history.pushState(state || {mm: 1}, '', urlFor(h));
    }
    mirror();
  }
  function onURL() {
    if (pendingBack) {
      pendingBack = false;
      clearTimeout(backTimer);
      if (encode() !== canon(curHash())) history.pushState({mm: 1}, '', urlFor(encode()));
      mirror();
      return;
    }
    const h = curHash();
    if (h && !h.includes('=')) return; // an in-page anchor, not a state
    if (canon(h) !== encode()) applyState(decode(h), false);
    // an address typed or pasted into the open page is written back in its plain form, as it is on load
    if ((h || DEMO === null) && encode() !== curHash()) history.replaceState(history.state, '', urlFor(encode()));
    mirror();
  }
  window.addEventListener('popstate', onURL);
  window.addEventListener('hashchange', onURL);
  function applyState(st, initial) {
    // Back from open details: the keyboard goes back to what opened them, once the map is drawn again
    const open = S.open, opener = S.opener, inDetails = !!open && dossier().contains(document.activeElement);
    closeDossierUI(false);
    hideToast(); // its Undo is about the step the reader just left
    $('#linkbox').hidden = true;
    const classicWas = S.classic;
    S.classic = st.classic;
    S.picks = new Set(st.picks);
    S.view = st.view; S.scope = st.scope; S.setup = st.setup; S.full = st.full;
    MM.urlHooks.forEach((hk, i) => hk.apply(st.extra[i]));
    if (initial || classicWas !== S.classic) buildPicker();
    applyView();
    if (!S.picks.size) setPickerOpen(true); else if (initial) setPickerOpen(false);
    render();
    if (st.open) openDossierUI(st.open, null, !initial);
    else if (inDetails) focusOpener(opener, open);
  }
  function copyLink() {
    const url = shareURL();
    const status = $('#copystatus');
    const fallback = () => {
      const box = $('#linkbox'), field = $('#linkfield');
      box.hidden = false;
      field.value = url;
      field.focus();
      field.select();
      status.textContent = 'Copy the link from the box.';
    };
    const done = () => {
      $('#linkbox').hidden = true;
      status.textContent = 'Link copied.';
      $('#copylink').classList.add('done');
      setTimeout(() => { status.textContent = ''; $('#copylink').classList.remove('done'); }, 2400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done, err => { console.warn('Memory map: clipboard write refused.', err.name); fallback(); });
    } else fallback();
  }

  // ---------- the view switch ----------
  function applyView() {
    document.body.dataset.view = S.view;
    $$('[data-view]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.view === S.view)));
    $('#view-columns').hidden = S.view !== 'columns';
    $('#view-constellation').hidden = S.view !== 'constellation';
  }
  function setView(v) {
    if (!VIEWS.includes(v) || v === S.view) return;
    closeDossierUI(false);
    S.view = v;
    applyView();
    renderView();
    commit();
  }
  MM.setView = setView;

  // ---------- render ----------
  function renderView() {
    $('#empty').hidden = S.picks.size > 0;
    if (S.view === 'columns') MM.columns.render(); else MM.graph.update();
  }
  function render() {
    syncPicker();
    renderSync();
    renderHints();
    renderSetupRow();
    $$('[data-setup]').forEach(b => b.setAttribute('aria-checked', String((b.dataset.setup === '1') === S.setup)));
    document.body.dataset.setup = S.setup ? 'on' : 'off';
    document.body.dataset.classic = S.classic ? 'on' : 'off';
    $('#scope').value = S.scope;
    $('#labelmode').textContent = 'Full labels';
    $('#labelmode').setAttribute('aria-pressed', String(S.full));
    renderView();
    if (S.open) refreshDossier();
  }
  MM.render = render;

  // ---------- dossier: one panel for chips, cards, nodes, setup items, Remote Control ----------
  const dossier = () => $('#dossier');
  // the panel itself, with no change to the address
  function openDossierUI(target, opener, focus = true) {
    const html = MM.dossierHTML(target);
    if (!html) return false;
    S.open = target;
    S.opener = opener || null;
    const d = dossier();
    $('#dossier-body').innerHTML = html;
    d.hidden = false;
    document.body.classList.add('dossier-open');
    sheetMode(isPhone());
    $$('[aria-expanded][data-target]').forEach(b => b.setAttribute('aria-expanded', String(b.dataset.target === target)));
    d.scrollTop = 0;
    const h = $('#dossier-body h2');
    if (h && focus) h.focus({preventScroll: true});
    if (MM.graph) MM.graph.onDossier(target);
    // on a wide screen the panel docks beside the columns and the map narrows: keep the item that opened it in view
    if (S.opener && S.opener.isConnected && S.opener.closest('#view-columns')) S.opener.scrollIntoView({block: 'nearest'});
    return true;
  }
  // On a phone the details are a modal bottom sheet: the page behind it neither scrolls nor takes focus.
  const BEHIND = () => $$('body > .skip, body > header.top, body > .layout, #tocontrols');
  function sheetMode(on) {
    const d = dossier();
    $('#scrim').hidden = !on;
    if (on) d.setAttribute('aria-modal', 'true'); else d.removeAttribute('aria-modal');
    document.documentElement.classList.toggle('sheet-lock', on);
    BEHIND().forEach(el => { el.inert = on; });
  }
  function closeDossierUI(restore) {
    if (!S.open) return;
    const opener = S.opener;
    S.open = null;
    S.opener = null;
    dossier().hidden = true;
    sheetMode(false);
    dossier().style.transform = '';
    document.body.classList.remove('dossier-open');
    $$('[aria-expanded][data-target]').forEach(b => b.setAttribute('aria-expanded', 'false'));
    if (MM.graph) MM.graph.onDossier(null);
    if (restore && opener) focusOpener(opener);
  }
  // back to what opened the details: the element itself or the one drawn in its place; failing both, when a
  // target is given, whatever opens that target, or the map
  function focusOpener(opener, target) {
    const key = (opener && opener.dataset && opener.dataset.target) || target;
    const el = opener && opener !== document.body && document.contains(opener) ? opener
      : key && document.querySelector('[data-target="' + CSS.escape(key) + '"]:not(#dossier *, .sr-only *)');
    if (el) el.focus({preventScroll: true});
    else if (target) $($('#graph').getClientRects().length ? '#graph' : '#main').focus({preventScroll: true});
  }
  // Opening details is a history step, so Back closes them; moving from one to another replaces that step.
  function openDossier(target, opener) {
    const was = S.open, before = encodeOf(Object.assign(snapshot(), {open: null}));
    if (!openDossierUI(target, opener || document.activeElement)) return;
    if (was) commit('replace'); else commit('push', {mm: 1, opened: before});
  }
  function refreshDossier() {
    const html = MM.dossierHTML(S.open);
    if (!html) { closeDossierUI(false); return; }
    $('#dossier-body').innerHTML = html;
  }
  // Closing steps Back over the step that opened the details, when this page made that step; otherwise it edits the address in place.
  function closeDossier(restore = true) {
    if (!S.open) return;
    closeDossierUI(restore);
    const st = history.state;
    if (!pendingBack && st && st.mm && st.opened === encode()) {
      pendingBack = true;
      backTimer = setTimeout(() => { pendingBack = false; commit('replace'); }, 500);
      history.back();
    } else commit('replace');
  }
  Object.assign(MM, {openDossier, closeDossier});
  const isPhone = () => window.matchMedia('(max-width: 640px)').matches;
  MM.isPhone = isPhone;

  // ---------- events ----------
  // a row that "needs" another (a thread on this computer belongs to a project) checks it too;
  // unchecking a row unchecks every row that needs it
  function addRow(id) {
    if (!ROW[id] || !rowOffered(id)) return;
    S.picks.add(id);
    (ROW[id].needs || []).forEach(n => { if (!S.picks.has(n)) addRow(n); });
  }
  function dropRow(id) {
    S.picks.delete(id);
    ROWS.forEach(r => { if ((r.needs || []).includes(id) && S.picks.has(r.id)) dropRow(r.id); });
  }
  const setPicks = ids => { S.picks = new Set(); ids.forEach(addRow); };
  // every change the reader makes goes through here: close the details, draw, write the address
  function changed() {
    if (undoPicks && !document.activeElement.closest('#toast')) hideToast();
    closeDossierUI(false);
    render();
    commit();
  }
  function onPickChange(id, on) {
    if (on) addRow(id); else dropRow(id);
    changed();
  }
  MM.setPick = onPickChange;
  MM.changed = changed; // source mode (sources.js) reports its own changes through this
  function setClassic(on) {
    S.classic = !!on;
    if (!S.classic) [...S.picks].forEach(id => { if (!rowOffered(id)) dropRow(id); });
    buildPicker();
    changed();
  }
  Object.assign(MM, {setClassic, setPicks: ids => { setPicks(ids); changed(); }});
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset && t.dataset.pick) onPickChange(t.dataset.pick, t.checked);
    else if (t.id === 'classic') setClassic(t.checked);
    else if (t.id === 'scope') { S.scope = SCOPES.includes(t.value) ? t.value : 'both'; changed(); }
  });
  document.addEventListener('click', e => {
    const t = e.target.closest('button,[data-target],a.skip');
    if (!t) return;
    if (t.classList.contains('skip')) { e.preventDefault(); $('#main').focus(); $('#main').scrollIntoView({block: 'start'}); return; }
    if (t.dataset.view) { setView(t.dataset.view); return; }
    if (t.dataset.setup !== undefined) { const on = t.dataset.setup === '1'; if (on !== S.setup) { S.setup = on; changed(); } return; }
    if (t.dataset.scopeReset !== undefined) { S.scope = 'both'; changed(); $('#scope').focus({preventScroll: true}); return; }
    if (t.id === 'labelmode') { S.full = !S.full; render(); commit(); return; }
    if (t.id === 'copylink') { copyLink(); return; }
    if (t.id === 'clearall') { S.picks.clear(); setPickerOpen(true); changed(); focusFirstRow(); return; }
    if (t.id === 'picker-toggle') { setPickerOpen(!S.pickerOpen); return; }
    if (t.id === 'picker-done') {
      setPickerOpen(false);
      $('#main').scrollIntoView({block: 'start'});
      $('#view-switch [aria-checked="true"]').focus({preventScroll: true});
      return;
    }
    if (t.id === 'sync-toggle') { setSyncOpen(t.getAttribute('aria-expanded') !== 'true'); return; }
    if (t.dataset.close !== undefined) { closeDossier(); return; }
    if (t.dataset.addpick) {
      const before = [...S.picks], row = ROW[t.dataset.addpick];
      onPickChange(t.dataset.addpick, true);
      toast('Added to your picks: ' + ((!S.classic && row.solo && row.solo.label) || row.label) + '.', before, t.dataset.addpick);
      return;
    }
    if (t.dataset.preset) {
      setPicks(t.dataset.preset.split(' '));
      setPickerOpen(false);
      changed();
      presetNote = new Set(S.picks);
      renderHints();
      $('#main').scrollIntoView({block: 'start'});
      $('#main').focus({preventScroll: true});
      return;
    }
    if (t.dataset.reopen !== undefined) { openPickerAtPicks(); return; }
    if (t.dataset.jump) { jumpTo(t.dataset.jump); return; }
    if (t.id === 'toast-undo') { const was = undoPicks, row = undoRow; hideToast(); if (was) { MM.setPicks(was); focusAdder(row); } return; }
    if (t.id === 'tocontrols') {
      // a second tap takes the reader back to the place the first one took them from
      if (t.dataset.back === '1') { MM.toControls.back(); return; }
      MM.toControls.leave();
      $('header.top').scrollIntoView({block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth'});
      const first = $$('header.top .controls button, header.top .controls select').find(el => el.getClientRects().length && (el.tabIndex >= 0));
      if (first) first.focus({preventScroll: true});
      return;
    }
    if (t.dataset.setupitem) { openDossier('setup|' + t.dataset.setupitem, t); return; }
    if (t.dataset.target) {
      if (S.open === t.dataset.target) closeDossier(); else openDossier(t.dataset.target, t);
    }
  });
  $('#scrim').addEventListener('click', () => closeDossier());
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && S.open) { e.preventDefault(); closeDossier(); return; }
    if (e.key === 'Tab' && S.open && dossier().contains(document.activeElement)) dossierTab(e);
    const r = e.target.closest && e.target.closest('[role=radio]');
    if (r && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) radioArrow(e, r);
  });

  // ---------- small UI helpers: the picker, the summary, radios, the details panel, the toast ----------
  // the button just pressed goes away when the picks change, so the keyboard moves to what the reader would use next
  function focusFirstRow() {
    const el = $$('#picker-groups input[data-pick], #picker-groups summary').find(x => x.getClientRects().length);
    if (el) el.focus({preventScroll: true});
  }
  function focusAdder(row) {
    const el = $$('[data-addpick="' + CSS.escape(row) + '"]').find(x => x.getClientRects().length) || $('#main');
    el.focus({preventScroll: true});
  }
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function openPickerAtPicks() {
    setPickerOpen(true);
    const first = $$('#picker-groups input[data-pick]:checked')[0] || $('#picker-groups input[data-pick]');
    if (first) { first.closest('label').scrollIntoView({block: 'center'}); first.focus({preventScroll: true}); }
  }
  function jumpTo(gid) {
    const g = $('details.pgroup[data-group="' + gid + '"]');
    if (!g) return;
    g.open = true;
    // a group made only of platform groups opens the first one, so a row shows at once
    const plat = $('details.plat', g);
    if (plat && !$$('details.plat', g).some(d => d.open)) plat.open = true;
    g.scrollIntoView({block: 'start'});
    $('summary', g).focus({preventScroll: true});
  }
  function setSyncOpen(open) {
    $('#sync-toggle').setAttribute('aria-expanded', String(open));
    $('#sync').classList.toggle('collapsed', !open);
    syncScrolled = 0;
  }
  // On a phone the summary sticks to the top. Opened while stuck, it folds again once the reader scrolls on,
  // so it never covers half of the map for long.
  let syncScrolled = 0, lastY = window.scrollY;
  window.addEventListener('scroll', () => {
    const dy = window.scrollY - lastY;
    lastY = window.scrollY;
    const el = $('#sync');
    if (!isPhone() || el.hidden || el.classList.contains('collapsed') || S.open) return;
    const stuck = el.getBoundingClientRect().top <= 1 && $('#main').getBoundingClientRect().top < 0;
    syncScrolled = stuck ? syncScrolled + Math.abs(dy) : 0;
    if (syncScrolled > 80) setSyncOpen(false);
  }, {passive: true});
  // the view and setup switches are radio groups: one Tab stop each, arrows move the choice
  function rove() {
    $$('[role=radiogroup]').forEach(g => {
      const rs = $$('[role=radio]', g);
      const on = rs.find(r => r.getAttribute('aria-checked') === 'true') || rs[0];
      rs.forEach(r => { r.tabIndex = r === on ? 0 : -1; });
    });
  }
  function radioArrow(e, r) {
    const g = r.closest('[role=radiogroup]');
    if (!g) return;
    const rs = $$('[role=radio]', g).filter(x => !x.disabled);
    const step = /Right|Down/.test(e.key) ? 1 : -1;
    const next = rs[(rs.indexOf(r) + step + rs.length) % rs.length];
    e.preventDefault();
    next.click();
    next.focus();
  }
  new MutationObserver(rove).observe(document.body, {subtree: true, attributes: true, attributeFilter: ['aria-checked']});
  rove();
  // Tab inside the details: on a phone (a modal sheet) it stays inside; on a wide screen, leaving it goes back to what opened it
  function dossierTab(e) {
    const d = dossier();
    const tabbable = $$('a[href], button, input, select, summary, [tabindex="0"]', d).filter(el => !el.disabled && el.getClientRects().length);
    if (!tabbable.length) return;
    const first = tabbable[0], last = tabbable[tabbable.length - 1], a = document.activeElement;
    const atStart = a === first || a.id === 'dossier-title', atEnd = a === last;
    if (!(e.shiftKey ? atStart : atEnd)) return;
    if (d.getAttribute('aria-modal') === 'true') { e.preventDefault(); (e.shiftKey ? last : first).focus(); return; }
    const opener = S.opener && document.contains(S.opener) ? S.opener
      : S.open && document.querySelector('[data-target="' + CSS.escape(S.open) + '"]:not(#dossier *)');
    if (opener) { e.preventDefault(); opener.focus(); }
  }
  // the sheet's handle: a swipe down closes it
  (function swipe() {
    const bar = $('#dossier .dhead');
    let y0 = null, dy = 0;
    bar.addEventListener('touchstart', e => { if (!isPhone() || e.touches.length !== 1) return; y0 = e.touches[0].clientY; dy = 0; }, {passive: true});
    bar.addEventListener('touchmove', e => {
      if (y0 === null) return;
      dy = Math.max(0, e.touches[0].clientY - y0);
      if (!reduceMotion()) dossier().style.transform = 'translateY(' + dy + 'px)';
    }, {passive: true});
    const end = () => {
      if (y0 === null) return;
      y0 = null;
      dossier().style.transform = '';
      if (dy > 70) closeDossier();
    };
    bar.addEventListener('touchend', end);
    bar.addEventListener('touchcancel', () => { y0 = null; dossier().style.transform = ''; });
  })();
  // a short confirmation, with Undo, after a + row in a column adds a kind of session
  let undoPicks = null, undoRow = null, toastTimer = null;
  function hideToast() { clearTimeout(toastTimer); undoPicks = null; $('#toast').textContent = ''; }
  function toast(text, before, row) {
    const el = $('#toast');
    undoPicks = before;
    undoRow = row;
    el.innerHTML = '<span>' + esc(text) + '</span> <button type="button" class="linkbtn" id="toast-undo">Undo</button>';
    clearTimeout(toastTimer);
    const later = () => { toastTimer = setTimeout(() => { if (el.contains(document.activeElement) || el.matches(':hover')) later(); else hideToast(); }, 8000); };
    later();
  }
  // On a phone, a button that brings back the view options once the header has scrolled away. It floats over the
  // map, so it stays out of the way while the reader scrolls on down and comes back when they scroll up. Once it has
  // taken the reader to the options it becomes the way back to the place they left.
  MM.toControls = {leave() {}, back() {}};
  if ('IntersectionObserver' in window) {
    let headerOut = false, pickerIn = false, up = false, lastY = window.scrollY, leaving = null, backTo = null;
    const btn = $('#tocontrols');
    const show = () => {
      const back = backTo !== null && !headerOut;
      btn.hidden = !(isPhone() && (back || (headerOut && !pickerIn && up)));
      btn.textContent = back ? 'Back to the map' : 'View options';
      btn.dataset.back = back ? '1' : '0';
    };
    new IntersectionObserver(es => {
      es.forEach(x => { headerOut = !x.isIntersecting; });
      if (!headerOut && leaving !== null) { backTo = leaving; leaving = null; } // arrived at the options
      else if (headerOut && leaving === null) backTo = null; // the reader scrolled on by themselves
      show();
    }).observe($('header.top'));
    new IntersectionObserver(es => { es.forEach(x => { pickerIn = x.isIntersecting && !$('#picker-body').hidden; }); show(); }).observe($('#picker-body'));
    window.addEventListener('scroll', () => {
      const y = window.scrollY;
      if (Math.abs(y - lastY) < 6) return;
      up = y < lastY;
      lastY = y;
      show();
    }, {passive: true});
    window.addEventListener('resize', show);
    MM.toControls = {
      leave() { leaving = window.scrollY; },
      back() {
        const y = backTo;
        backTo = null;
        window.scrollTo({top: y, behavior: reduceMotion() ? 'auto' : 'smooth'});
        show();
      },
    };
  }
  // once something is picked and the reader turns to the map, the picker folds into a rail
  // on click, after the target's own handler, so the click that folds the picker still lands on what was clicked
  $('#main').addEventListener('click', e => {
    if (S.picks.size && S.pickerOpen && !isPhone() && !e.target.closest('#dossier')) setTimeout(() => setPickerOpen(false), 0);
  });
  let rt = null;
  window.addEventListener('resize', () => {
    // a turned phone or a resized window: the open details are a modal sheet only while the screen is phone-sized
    if (S.open) sheetMode(isPhone());
    clearTimeout(rt); rt = setTimeout(() => { if (S.view === 'columns') MM.columns.render(); else MM.graph.resize(); }, 120);
  });

  // ---------- boot ----------
  MM.boot = function () {
    let h0 = curHash();
    if (h0 && !h0.includes('=')) h0 = ''; // an anchor, not a state
    if (!h0 && host) {
      try {
        if (OURS.test(hostHash())) h0 = hostHash();
        // the reader can also edit the framing page's address by hand
        const onHost = () => { if (OURS.test(hostHash()) && canon(hostHash()) !== encode()) { applyState(decode(hostHash()), false); commit('replace'); } };
        host.addEventListener('hashchange', onHost);
        window.addEventListener('pagehide', () => { try { host.removeEventListener('hashchange', onHost); } catch (err) { console.warn('Memory map: could not detach from the framing page.', err.name); } });
      } catch (err) {
        console.warn('Memory map: the framing page’s address could not be read; using this frame’s own address.', err.name);
        host = null;
      }
    }
    applyState(decode(h0), true);
    // write the address in its plain form, so an old or hand-typed link is normalized (a bare ?demo address stays as it is)
    if ((h0 || DEMO === null) && encode() !== curHash()) history.replaceState(history.state, '', urlFor(encode()));
    mirror();
    // the summary opens folded to its one line of counts, so the map itself is on the first screen
    $('#sync-toggle').setAttribute('aria-expanded', 'false');
    $('#sync').classList.add('collapsed');
    document.body.dataset.ready = '1';
  };
})();
