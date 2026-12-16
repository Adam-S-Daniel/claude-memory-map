// Claude Memory Map: shared state, the one picker, the sync summary, hints, the setup row,
// the view switch and the dossier panel. columns.js and constellation.js draw the two views.
// All text comes from MM_DATA, which src/build_map.py inlines from data/model.json.
'use strict';
const MM = (window.MM = {});
(function () {
  const D = MM_DATA;
  MM.data = D;
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => [...(el || document).querySelectorAll(s)];
  const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  // the symbol glyphs come from the small Glyphs font
  const GL = s => s.replace(/([✎⚙↳✓])/g, '<span class="g" aria-hidden="true">$1</span>');
  Object.assign(MM, {$, $$, esc, GL});

  // ---------- state: ONE state for both views ----------
  const VIEWS = ['columns', 'constellation'];
  const S = (MM.state = {picks: new Set(), scope: 'across', full: false, setup: false, view: 'columns',
    pickerOpen: true, open: null, opener: null, listShown: false});

  // ---------- model lookups ----------
  const COLS = D.columns.list;
  const COL = Object.fromEntries(COLS.map(c => [c.id, c]));
  const CARD = {};
  COLS.forEach(c => c.cards.forEach(k => { CARD[k.id] = {col: c, card: k}; }));
  const ROWS = D.picker.groups.flatMap(g => g.rows.filter(r => r.id));
  const ROW = Object.fromEntries(ROWS.map(r => [r.id, r]));
  const BAND = Object.fromEntries(D.columns.bands.map(b => [b.id, b]));
  Object.assign(MM, {COLS, COL, CARD, ROWS, ROW, BAND});

  const picked = id => S.picks.has(id);
  const colCodePicked = col => (col.codePicks || []).some(picked);
  // a column shows when one of its own session cards is picked
  const colActive = col => col.cards.some(k => !k.auto && !k.needsColumn && k.picks.some(picked));
  function cardPicked(card, col) {
    col = col || CARD[card.id].col;
    if (card.auto) return colCodePicked(col);
    if (!card.picks.some(picked)) return false;
    return !card.needsColumn || colActive(col);
  }
  const activeCols = () => COLS.filter(colActive);
  const viewOk = p => (S.setup ? p.view !== 'stock' : p.view !== 'setup');
  const inScope = chipId => S.scope === 'both' || D.chips[chipId].scope === S.scope;
  function placements(col) {
    const out = [];
    D.columns.bands.forEach(b => (col.chips[b.id] || []).forEach(p => { if (viewOk(p)) out.push({band: b.id, p}); }));
    return out;
  }
  const chipLit = (col, p) => p.reach.some(r => cardPicked(CARD[r.card].card, col));
  const homeOf = (col, chipId) => { const l = D.chips[chipId].lives; return l === 'local' ? col.home : l; };
  const chipText = (p, full) => {
    const c = D.chips[p.chip];
    return (p.kind === 'setup' ? '⚙ ' : '') + (full ? c.full : c.label) + (p.writes ? ' ✎' : '');
  };
  // RC band: over the computer columns where a Claude Code session the reader checked can be steered
  function rcCols() {
    return COLS.filter(c => c.side === 'computer' && colActive(c) && (
      (picked('remote_control') && colCodePicked(c)) ||
      c.cards.some(k => /_thread$/.test(k.id) && cardPicked(k, c))));
  }
  Object.assign(MM, {picked, colActive, cardPicked, activeCols, placements, chipLit, homeOf, chipText, inScope, rcCols, viewOk});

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
  // one reach entry -> html: observed groups and modes, quotes, or "Inferred"
  function evidenceHTML(r) {
    let h = '';
    if (r.observed) {
      const by = {};
      r.observed.map(parseKey).filter(Boolean).forEach(k => { (by[k.group] = by[k.group] || new Set()).add(k.mode); });
      h += '<ul class="ev">' + Object.entries(by).map(([g, ms]) => '<li><code>' + esc(g) + '</code> <span class="modes">'
        + esc([...ms].map(m => MODEW[m]).join(', ')) + '</span></li>').join('') + '</ul>';
    }
    (r.quote || []).forEach(q => { h += quoteHTML(q); });
    if (r.inferred) h += '<p class="inferred"><b>Inferred.</b> ' + esc(r.inferred) + '</p>';
    if (r.note) h += '<p class="caveat" data-note>' + esc(r.note) + '</p>';
    return h;
  }
  function quoteHTML(q) {
    const Q = D.quotes[q];
    if (!Q) return '';
    return '<blockquote data-quote="' + esc(q) + '">“' + esc(Q.text) + '”<a href="' + esc(Q.url) + '" rel="noopener">'
      + esc(Q.url.replace(/^https:\/\//, '')) + '</a></blockquote>';
  }
  Object.assign(MM, {parseKey, evidenceHTML, evidenceKind, quoteHTML, MODEW});

  // ---------- sessions for the sync summary (from model.sessions, as before) ----------
  const sessionOn = s => (s.picks || [s.id]).some(picked);
  function contexts() {
    return D.sessions.filter(sessionOn).map(s => ({id: s.id, name: s.name, st: s.stores.slice()}));
  }
  const storeLabel = s => (S.full ? D.storeFull : D.storeBrief)[s];
  function whoText(who) {
    return who.length > 3 ? who.length + ' sessions: ' + who.slice(0, 2).join(', ') + ' and ' + (who.length - 2) + ' more'
      : who.join(', ');
  }
  MM.whoText = whoText;
  function syncCompute() {
    const ctxs = contexts();
    if (S.scope !== 'both') ctxs.forEach(c => { c.st = c.st.filter(s => D.scope[s] === S.scope); });
    const cover = {};
    ctxs.forEach(c => c.st.forEach(s => (cover[s] = cover[s] || []).push(c.name)));
    const ins = [], sep = [];
    for (const [s, who] of Object.entries(cover)) (who.length === ctxs.length ? ins : sep).push([s, who]);
    return {ctxs, cover, ins, sep};
  }
  MM.syncCompute = syncCompute;
  MM.contexts = contexts; // unfiltered by scope: the drawings do not filter by the scope lens
  function renderSync() {
    const el = $('#sync');
    const {ctxs, cover, ins, sep} = syncCompute();
    if (!S.picks.size) { el.hidden = true; return; }
    el.hidden = false;
    const N = D.syncNotes, notes = [];
    if (ctxs.length === 1) notes.push(N.single);
    if (cover.repo) notes.push(N.repo);
    if (picked('remote_control')) notes.push(N.remote_control);
    if (picked('ch_project')) notes.push(N.ch_project);
    if (picked('pj_thread_local_wsl') || picked('pj_thread_local_win')) notes.push(N.thread_local);
    if (picked('duet')) notes.push(N.duet);
    const cwRemote = picked('cw_remote_project') || picked('cw_remote_noproj');
    if (cwRemote || picked('cw_local_project') || picked('cw_local_noproj')) notes.push(N.cw_any);
    if (cover.cwfi && cwRemote) notes.push(N.cwfi_remote);
    $('#sync-count').textContent = 'In sync: ' + ins.length + ' · Kept separate: ' + sep.length;
    $('#sync-body').innerHTML = '<div class="ins"><h3>In sync across your selection</h3>'
      + (ins.length ? '<ul>' + ins.map(([s]) => '<li data-store="' + esc(s) + '">' + esc(storeLabel(s)) + '</li>').join('') + '</ul>'
        : '<p class="none">Nothing</p>') + '</div>'
      + '<div class="sep"><h3>Kept separate</h3>'
      + (sep.length ? '<ul>' + sep.map(([s, who]) => '<li data-store="' + esc(s) + '">' + esc(storeLabel(s))
        + ' <span class="who">only in ' + esc(whoText(who)) + '</span></li>').join('') + '</ul>' : '<p class="none">Nothing</p>') + '</div>'
      + (notes.length ? '<div class="notes">' + notes.map(n => '<p>' + esc(n) + '</p>').join('') + '</div>' : '');
  }

  // ---------- picker: built once, then kept in step ----------
  function buildPicker() {
    const body = $('#picker-groups');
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
          // a heading marked "describes" names the rows under it: the rows point at it, so "In WSL" is read with its question
          const hid = 'psub-' + g.id + '-' + (n++);
          if (r.describes) describes = hid; else if (r.level === 1) describes = '';
          h += '<div class="psub' + (r.level ? ' l' + r.level : '') + '" id="' + hid + '">' + esc(r.heading) + '</div>';
          return;
        }
        h += '<label class="prow t-' + r.tick + (r.indent ? ' i' + r.indent : '') + '" data-row="' + r.id + '">'
          + '<input type="checkbox" id="' + r.id + '" data-pick="' + r.id + '"' + (describes && r.needs ? ' aria-describedby="' + describes + '"' : '') + '><span class="tick" aria-hidden="true"></span>'
          + '<span class="rl">' + esc(r.label) + (r.isNew ? ' <span class="newtag">NEW</span>' : '')
          + (r.note ? '<span class="rn">' + esc(r.note) + '</span>' : '')
          + '<span class="scopenote" data-scopenote="' + r.id + '"></span></span></label>';
      });
      if (inPlat) h += '</div></details>';
      return '<details class="pgroup" open data-group="' + g.id + '"><summary><span class="ph">' + esc(g.head) + '</span>'
        + '<span class="pc" data-count-group="' + g.id + '"></span>'
        + (g.sub ? '<span class="ps">' + esc(g.sub) + '</span>' : '') + '</summary>' + h + '</details>';
    }).join('');
  }
  // a row remembers nothing in this scope when every store of its session(s) is out of scope
  function rowLacks(id) {
    if (S.scope === 'both') return false;
    const ss = D.sessions.filter(s => (s.picks || [s.id]).includes(id));
    return ss.length > 0 && ss.every(s => s.stores.every(st => D.scope[st] !== S.scope));
  }
  const SCOPE_NOTE = {across: ' — remembers nothing across projects and repos', within: ' — remembers nothing project-scoped'};
  function syncPicker() {
    ROWS.forEach(r => {
      const el = document.getElementById(r.id);
      el.checked = picked(r.id);
      const lacks = rowLacks(r.id);
      el.disabled = lacks && !el.checked; // a checked row stays operable so it can be unchecked
      el.closest('.prow').classList.toggle('scopedim', lacks);
      $('[data-scopenote="' + r.id + '"]').textContent = lacks ? SCOPE_NOTE[S.scope] : '';
    });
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
    $('#selcount').textContent = n + ' picked';
    $('#picker-summary').textContent = n ? n + (n === 1 ? ' way' : ' ways') + ' picked' : 'nothing picked yet';
    $('#clearall').hidden = !n;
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
  }
  MM.setPickerOpen = setPickerOpen;

  // ---------- hints ----------
  function renderHints() {
    const hs = [];
    const anyComputerCode = COLS.some(c => c.side === 'computer' && colCodePicked(c));
    if (picked('remote_control') && !anyComputerCode) hs.push(D.pageHints.remote_control_needs_computer);
    $('#hints').innerHTML = hs.map(t => '<p class="hint">' + esc(t) + '</p>').join('');
  }

  // ---------- setup row (only "With my setup") ----------
  function renderSetupRow() {
    const el = $('#setuprow');
    el.hidden = !S.setup || !S.picks.size;
    if (el.hidden) return;
    const st = D.setup;
    el.innerHTML = '<h2 class="st"><span class="g" aria-hidden="true">⚙</span> ' + esc(st.title) + '</h2><p class="ss">' + esc(st.sub) + '</p>'
      + '<div class="setupitems">' + st.items.map(it => '<button type="button" class="setupitem" data-setupitem="' + it.id
        + '" aria-haspopup="dialog"><b>' + esc(it.name) + '</b><span>' + esc(it.sub) + '</span></button>').join('') + '</div>';
  }

  // ---------- the view switch, kept in the URL hash ----------
  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    const v = h.get('view');
    S.view = VIEWS.includes(v) ? v : 'columns';
  }
  function writeHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    if (S.view === 'columns') h.delete('view'); else h.set('view', S.view);
    const s = h.toString();
    history.replaceState(null, '', s ? '#' + s : location.pathname + location.search);
  }
  function applyView() {
    document.body.dataset.view = S.view;
    $$('[data-view]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.view === S.view)));
    $('#view-columns').hidden = S.view !== 'columns';
    $('#view-constellation').hidden = S.view !== 'constellation';
  }
  function setView(v) {
    if (!VIEWS.includes(v) || v === S.view) return;
    closeDossier(false);
    S.view = v;
    writeHash();
    applyView();
    renderView();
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
    $('#labelmode').textContent = S.full ? 'Brief labels' : 'Full labels';
    $('#labelmode').setAttribute('aria-pressed', String(S.full));
    renderView();
    if (S.open) refreshDossier();
  }
  MM.render = render;

  // ---------- dossier: one panel for chips, cards, nodes, setup items, Remote Control ----------
  const dossier = () => $('#dossier');
  function openDossier(target, opener) {
    S.open = target;
    S.opener = opener || document.activeElement;
    const html = MM.dossierHTML(target);
    if (!html) return;
    const d = dossier();
    $('#dossier-body').innerHTML = html;
    d.hidden = false;
    document.body.classList.add('dossier-open');
    $('#scrim').hidden = !isPhone();
    $$('[aria-expanded][data-target]').forEach(b => b.setAttribute('aria-expanded', String(b.dataset.target === target)));
    d.scrollTop = 0;
    const h = $('#dossier-body h2');
    if (h) h.focus({preventScroll: true});
    if (MM.graph) MM.graph.onDossier(target);
  }
  function refreshDossier() {
    const html = MM.dossierHTML(S.open);
    if (!html) { closeDossier(false); return; }
    $('#dossier-body').innerHTML = html;
  }
  function closeDossier(restore = true) {
    if (!S.open) return;
    const opener = S.opener;
    S.open = null;
    dossier().hidden = true;
    $('#scrim').hidden = true;
    document.body.classList.remove('dossier-open');
    $$('[aria-expanded][data-target]').forEach(b => b.setAttribute('aria-expanded', 'false'));
    if (MM.graph) MM.graph.onDossier(null);
    if (restore && opener && document.contains(opener)) opener.focus({preventScroll: true});
    else if (restore && opener && opener.dataset && opener.dataset.target) {
      const again = document.querySelector('[data-target="' + CSS.escape(opener.dataset.target) + '"]');
      if (again) again.focus({preventScroll: true});
    }
  }
  Object.assign(MM, {openDossier, closeDossier});
  const isPhone = () => window.matchMedia('(max-width: 640px)').matches;
  MM.isPhone = isPhone;

  // ---------- events ----------
  // a row that "needs" another (a thread on your computer belongs to a project) checks it too;
  // unchecking a row unchecks every row that needs it
  function addRow(id) {
    S.picks.add(id);
    ((ROW[id] && ROW[id].needs) || []).forEach(n => { if (!S.picks.has(n)) addRow(n); });
  }
  function dropRow(id) {
    S.picks.delete(id);
    ROWS.forEach(r => { if ((r.needs || []).includes(id) && S.picks.has(r.id)) dropRow(r.id); });
  }
  const setPicks = ids => { S.picks = new Set(); ids.forEach(addRow); };
  function onPickChange(id, on) {
    if (on) addRow(id); else dropRow(id);
    if (S.open) closeDossier(false);
    render();
  }
  MM.setPick = onPickChange;
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset && t.dataset.pick) onPickChange(t.dataset.pick, t.checked);
    else if (t.id === 'scope') { S.scope = t.value; render(); }
  });
  document.addEventListener('click', e => {
    const t = e.target.closest('button,[data-target]');
    if (!t) return;
    if (t.dataset.view) { setView(t.dataset.view); return; }
    if (t.dataset.setup !== undefined) { S.setup = t.dataset.setup === '1'; closeDossier(false); render(); return; }
    if (t.id === 'labelmode') { S.full = !S.full; render(); return; }
    if (t.id === 'clearall') { S.picks.clear(); closeDossier(false); setPickerOpen(true); render(); return; }
    if (t.id === 'picker-toggle') { setPickerOpen(!S.pickerOpen); return; }
    if (t.id === 'picker-done') {
      setPickerOpen(false);
      $('#main').scrollIntoView({block: 'start'});
      $('#view-switch [aria-checked="true"]').focus({preventScroll: true});
      return;
    }
    if (t.id === 'sync-toggle') {
      const open = t.getAttribute('aria-expanded') !== 'true';
      t.setAttribute('aria-expanded', String(open));
      $('#sync').classList.toggle('collapsed', !open);
      return;
    }
    if (t.dataset.close !== undefined) { closeDossier(); return; }
    if (t.dataset.addpick) { const el = document.getElementById(t.dataset.addpick); el.checked = true; onPickChange(t.dataset.addpick, true); return; }
    if (t.dataset.preset) {
      setPicks(t.dataset.preset.split(' '));
      setPickerOpen(false);
      render();
      return;
    }
    if (t.dataset.setupitem) { openDossier('setup|' + t.dataset.setupitem, t); return; }
    if (t.dataset.target) {
      if (S.open === t.dataset.target) closeDossier(); else openDossier(t.dataset.target, t);
    }
  });
  $('#scrim').addEventListener('click', () => closeDossier());
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && S.open) { e.preventDefault(); closeDossier(); }
  });
  // once something is picked and the reader turns to the map, the picker folds into a rail
  // on click, after the target's own handler, so the click that folds the picker still lands on what was clicked
  $('#main').addEventListener('click', e => {
    if (S.picks.size && S.pickerOpen && !isPhone() && !e.target.closest('#dossier')) setTimeout(() => setPickerOpen(false), 0);
  });
  window.addEventListener('hashchange', () => { const v = S.view; readHash(); if (v !== S.view) { closeDossier(false); applyView(); renderView(); } });
  let rt = null;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (S.view === 'columns') MM.columns.render(); else MM.graph.resize(); }, 120); });

  // ---------- boot ----------
  MM.boot = function () {
    buildPicker();
    readHash();
    // ?demo preselects a representative selection (used by the screenshot and test harnesses)
    const q = new URLSearchParams(location.search);
    if (q.has('demo')) {
      D.demo.forEach(addRow);
      if (q.get('demo') === 'setup') S.setup = true;
    }
    applyView();
    setPickerOpen(!S.picks.size);
    if (window.matchMedia('(max-width: 640px)').matches) {
      $('#sync-toggle').setAttribute('aria-expanded', 'false');
      $('#sync').classList.add('collapsed');
    }
    render();
    document.body.dataset.ready = '1';
  };
})();
