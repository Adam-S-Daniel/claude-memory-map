# Fonts

The page is self-contained: `src/build_map.py` inlines these files into
`index.html` as `data:` URLs, so the page makes no font requests and works from
`file://`. All of them are subsets (Latin text, plus the few symbols the map
uses), taken from `prototypes/layout-138/mockup.html` and kept here as the
source files. The license and copyright of each one is the one recorded in the
font's own `name` table.

| File | Font | Used as | License | Upstream |
| --- | --- | --- | --- | --- |
| `Carlito-Regular.woff2`, `Carlito-Bold.woff2`, `Carlito-Italic.woff2` | Carlito 1.104, © 2013 The Carlito Project Authors | body text (`MM Sans`) | SIL Open Font License 1.1 (OFL-1.1) | https://github.com/googlefonts/carlito |
| `Caladea-Regular.woff2`, `Caladea-Bold.woff2` | Caladea 1.001, © 2012 The Caladea Project Authors | headings (`MM Serif`) | SIL Open Font License 1.1 (OFL-1.1). Caladea was first released under Apache-2.0; this 1.001 build from the upstream repository carries OFL-1.1 in its `name` table | https://github.com/huertatipografica/Caladea |
| `JetBrainsMono-Regular.woff2` | JetBrains Mono 2.304, © 2020 The JetBrains Mono Project Authors | paths and file names (`MM Mono`) | SIL Open Font License 1.1 (OFL-1.1) | https://github.com/JetBrains/JetBrainsMono |
| `Glyphs.woff2` | an 8-glyph subset (× → ↳ ▸ ● ⚙ ✎ ✓) of DejaVu Sans 2.37 | symbols (`MM Glyphs`) | DejaVu Fonts License: Bitstream Vera Fonts copyright terms, with DejaVu changes in the public domain (glyphs from Arev fonts © Tavmjong Bah) | https://dejavu-fonts.github.io/License.html |

The OFL-1.1 text: https://openfontlicense.org/open-font-license-official-text/
