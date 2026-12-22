#!/usr/bin/env python3
"""Build index.html: the memory map's one self-contained page (Columns and Constellation views).

The page's sources are real files in src/page/ (index.html, map.css, *.js, notes.html). This script
inlines them, the slice of data/model.json the page reads, the data/sources.json quotes the model
cites, and the fonts in src/fonts/ as data: URLs, so the page works from file:// with no network.
It also makes the list of memory sources a reader can start from: one per chip of the model, except
where data/reach-sources.json folds several chips into one source.
The output is deterministic: the same inputs give the same bytes.
"""

from __future__ import annotations

import base64
import html
import json
import logging
import re
import sys
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
PAGE = HERE / 'page'
FONTS = HERE / 'fonts'
OUT = ROOT / 'index.html'

# the order matters: core.js defines MM, the others add to it
SCRIPTS = ['core.js', 'columns.js', 'dossier.js', 'constellation.js', 'sources.js']
# (CSS family, file, weight, style)
FACES = [
    ('MM Sans', 'Carlito-Regular.woff2', 'normal', 'normal'),
    ('MM Sans', 'Carlito-Bold.woff2', 'bold', 'normal'),
    ('MM Sans', 'Carlito-Italic.woff2', 'normal', 'italic'),
    ('MM Serif', 'Caladea-Regular.woff2', 'normal', 'normal'),
    ('MM Serif', 'Caladea-Bold.woff2', 'bold', 'normal'),
    ('MM Mono', 'JetBrainsMono-Regular.woff2', 'normal', 'normal'),
    ('MM Glyphs', 'Glyphs.woff2', 'normal', 'normal'),
]
# the model keys the page reads; any other key stays out of the page
PAGE_KEYS = ['picker', 'sessions', 'stores', 'columns', 'chips', 'homes', 'setup',
             'remoteControl', 'topStores', 'footnotes', 'pageHints', 'syncNotes', 'observedLabels']

# a source id travels in the address (src=<ids joined by dots>)
SOURCE_ID = re.compile(r'[a-z0-9_]+')
REACH_SOURCES = 'data/reach-sources.json'

log = logging.getLogger('build_map')


class ReachSourcesError(ValueError):
    """data/reach-sources.json does not fit data/model.json."""


def read_json(path: Path) -> Any:
    with path.open(encoding='utf-8') as f:
        return json.load(f)


def font_css() -> str:
    faces = []
    for family, name, weight, style in FACES:
        data = base64.b64encode((FONTS / name).read_bytes()).decode('ascii')
        faces.append(f"@font-face{{font-family:'{family}';src:url(data:font/woff2;base64,{data}) format('woff2');"
                     f'font-weight:{weight};font-style:{style};font-display:swap}}')
    return '\n'.join(faces)


def cited_quotes(node: Any, found: set[str]) -> set[str]:
    """Every '<source>/<quote>' id under a 'quote' or 'quotes' key, anywhere in the page data."""
    if isinstance(node, dict):
        for key, value in node.items():
            if key in ('quote', 'quotes') and isinstance(value, list):
                found.update(v for v in value if isinstance(v, str))
            else:
                cited_quotes(value, found)
    elif isinstance(node, list):
        for value in node:
            cited_quotes(value, found)
    return found


def reach_sources(model: dict[str, Any], spec: dict[str, Any]) -> list[dict[str, Any]]:
    """The memory sources of source mode, in the order of model.chips.

    Every chip is one source by itself, with the chip's own id, label and full text, unless a merged
    source of data/reach-sources.json names it; a merged source stands where its first chip stands,
    and its full text is its chips' full texts joined.
    """
    chips = model['chips']
    owner: dict[str, dict[str, Any]] = {}
    seen_ids: set[str] = set()
    for src in spec['merged']:
        sid = src['id']
        if not SOURCE_ID.fullmatch(sid):
            raise ReachSourcesError(f"{REACH_SOURCES}: the source id '{sid}' may hold only lowercase letters, digits and underscores")
        if sid in seen_ids:
            raise ReachSourcesError(f"{REACH_SOURCES}: two merged sources are called '{sid}'")
        seen_ids.add(sid)
        if not src['chips']:
            raise ReachSourcesError(f"{REACH_SOURCES}: the merged source '{sid}' names no chips")
        for chip in src['chips']:
            if chip not in chips:
                raise ReachSourcesError(
                    f"{REACH_SOURCES}: the merged source '{sid}' names the chip '{chip}', which data/model.json does not have. "
                    f"Take '{chip}' out of that source, or put in the chip that replaced it.")
            if chip in owner:
                raise ReachSourcesError(f"{REACH_SOURCES}: the chip '{chip}' is in two merged sources, '{owner[chip]['id']}' and '{sid}'")
            owner[chip] = src
    for sid in seen_ids:
        if sid in chips and sid not in owner:
            raise ReachSourcesError(f"{REACH_SOURCES}: the merged source '{sid}' has the id of a chip it does not hold, so two sources would share that id")
    out: list[dict[str, Any]] = []
    placed: set[str] = set()
    for chip_id, chip in chips.items():
        src = owner.get(chip_id)
        if src is None:
            if not SOURCE_ID.fullmatch(chip_id):
                raise ReachSourcesError(f"data/model.json: the chip id '{chip_id}' cannot be a source id (lowercase letters, digits and underscores only)")
            out.append({'id': chip_id, 'label': chip['label'], 'full': chip['full'], 'chips': [chip_id]})
        elif src['id'] not in placed:
            placed.add(src['id'])
            # a merged source says what its chips say: their own full texts, joined
            full = '; '.join(chips[c]['full'] for c in src['chips'])
            out.append({'id': src['id'], 'label': src['label'], 'full': full, 'chips': list(src['chips'])})
    return out


def source_mode(model: dict[str, Any], spec: dict[str, Any], listed: list[dict[str, Any]]) -> dict[str, Any]:
    """The sentences and lists of source mode, checked against the model and the sources just made."""
    mode = spec['sourceMode']
    ids = {s['id'] for s in listed}
    unknown = [sid for sid in mode['starts'] if sid not in ids]
    if unknown:
        raise ReachSourcesError(f"{REACH_SOURCES}: sourceMode.starts names sources that do not exist: {unknown}")
    for note, chip_ids in mode['footnoteChips'].items():
        if note not in model['footnotes']:
            raise ReachSourcesError(f"{REACH_SOURCES}: sourceMode.footnoteChips names the footnote '{note}', which data/model.json does not have")
        missing = [c for c in chip_ids if c not in model['chips']]
        if missing:
            raise ReachSourcesError(f"{REACH_SOURCES}: sourceMode.footnoteChips.{note} names chips data/model.json does not have: {missing}")
    card_ids = {card['id'] for col in model['columns']['list'] for card in col['cards']}
    in_family: set[str] = set()
    for family in mode['families']:
        bad = [c for c in family['cards'] if c not in card_ids or c in in_family]
        if bad:
            raise ReachSourcesError(f"{REACH_SOURCES}: sourceMode.families '{family['id']}' names session cards that data/model.json does not have, or that another family holds: {bad}")
        in_family.update(family['cards'])
    for sid, others in mode['relatedSources'].items():
        unknown = [x for x in [sid, *others] if x not in ids]
        if unknown or sid in others:
            raise ReachSourcesError(f"{REACH_SOURCES}: sourceMode.relatedSources.{sid} must name other sources that exist: {unknown or [sid]}")
    return mode


def page_data(model: dict[str, Any], sources: dict[str, Any], observed: dict[str, Any], reach: dict[str, Any]) -> dict[str, Any]:
    data = {key: model[key] for key in PAGE_KEYS}
    data['demo'] = model['picker']['demo']
    data['sources'] = reach_sources(model, reach)
    data['sourceMode'] = source_mode(model, reach, data['sources'])
    index = {f"{s['id']}/{q['id']}": {'text': q['text'], 'url': s['url']} for s in sources['sources'] for q in s['quotes']}
    wanted = sorted(cited_quotes(data, set()))
    missing = [q for q in wanted if q not in index]
    if missing:
        raise KeyError(f'model.json cites quotes missing from sources.json: {missing}')
    data['quotes'] = {q: index[q] for q in wanted}
    # observed data reaches the page as presence only: the mode words, never counts
    data['observedModes'] = observed['modes']
    return data


def script_json(value: Any) -> str:
    """JSON for a <script> block: '</' is escaped so no text can close the tag."""
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), sort_keys=False).replace('</', '<\\/')


def legend_html(model: dict[str, Any]) -> str:
    # an entry about classic projects shows only while the reader has that option on (map.css hides it otherwise)
    items = ''.join(
        f"<dt{' data-classic' if entry.get('classic') else ''}>{html.escape(entry['term'])}</dt>"
        f"<dd{' data-classic' if entry.get('classic') else ''}>{entry['html']}</dd>"
        for entry in model['legend'])
    return f'<details class="mmlegend"><summary>What each store in the summary is</summary><dl>{items}</dl></details>'


def build() -> str:
    model = read_json(ROOT / 'data' / 'model.json')
    sources = read_json(ROOT / 'data' / 'sources.json')
    observed = read_json(ROOT / 'data' / 'observed-memory.json')
    reach = read_json(ROOT / REACH_SOURCES)
    data = page_data(model, sources, observed, reach)
    template = (PAGE / 'index.html').read_text(encoding='utf-8')
    js = '\n'.join((PAGE / name).read_text(encoding='utf-8') for name in SCRIPTS)
    notes = (PAGE / 'notes.html').read_text(encoding='utf-8') + legend_html(model)
    parts = {
        '/*@@FONTS@@*/': font_css(),
        '/*@@CSS@@*/': (PAGE / 'map.css').read_text(encoding='utf-8'),
        '/*@@LEDE@@*/': html.escape(model['picker']['lede']),
        '/*@@NOTES@@*/': notes,
        '/*@@DATA@@*/': 'const MM_DATA = ' + script_json(data) + ';',
        '/*@@JS@@*/': js,
    }
    out = template
    for marker, text in parts.items():
        if out.count(marker) != 1:
            raise ValueError(f'{marker} must appear exactly once in src/page/index.html')
        out = out.replace(marker, text)
    return out


def main() -> int:
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    try:
        page = build()
    except ReachSourcesError as err:
        log.error('index.html not written. %s', err)
        return 1
    OUT.write_text(page, encoding='utf-8')
    log.info('index.html written: %d bytes', len(page.encode('utf-8')))
    return 0


if __name__ == '__main__':
    sys.exit(main())
