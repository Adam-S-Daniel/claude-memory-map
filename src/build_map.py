#!/usr/bin/env python3
"""Build index.html: the memory map's one self-contained page (Columns and Constellation views).

The page's sources are real files in src/page/ (index.html, map.css, *.js, notes.html). This script
inlines them, the slice of data/model.json the page reads, the data/sources.json quotes the model
cites, and the fonts in src/fonts/ as data: URLs, so the page works from file:// with no network.
The output is deterministic: the same inputs give the same bytes.
"""

from __future__ import annotations

import base64
import html
import json
import logging
import sys
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
PAGE = HERE / 'page'
FONTS = HERE / 'fonts'
OUT = ROOT / 'index.html'

# the order matters: core.js defines MM, the others add to it
SCRIPTS = ['core.js', 'columns.js', 'dossier.js', 'constellation.js']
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
# the model keys the page reads; the Mermaid-only keys (nodes, edges, ...) stay out
PAGE_KEYS = ['picker', 'sessions', 'stores', 'columns', 'chips', 'homes', 'setup',
             'remoteControl', 'topStores', 'footnotes', 'pageHints', 'syncNotes', 'observedLabels']

log = logging.getLogger('build_map')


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


def page_data(model: dict[str, Any], sources: dict[str, Any], observed: dict[str, Any]) -> dict[str, Any]:
    data = {key: model[key] for key in PAGE_KEYS}
    data['demo'] = model['picker']['demo']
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
    data = page_data(model, sources, observed)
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
    page = build()
    OUT.write_text(page, encoding='utf-8')
    log.info('index.html written: %d bytes', len(page.encode('utf-8')))
    return 0


if __name__ == '__main__':
    sys.exit(main())
