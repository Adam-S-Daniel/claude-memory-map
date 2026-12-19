# Brief: mockups of the redesigned Claude Memory Map (issue 138)

You are building **mockups**, not the product. Adam (the owner) asked: "make mockups of the whole
ui/experience in different scenarios and stages". The layout itself was settled with him over 16
drawing rounds; your job is to show the WHOLE page (picker, summary, map, tap-through details,
setup toggle) as it would look and behave, in several scenarios and stages.

## Inputs (read these first)
- Settled layout, both views: `/mnt/project-files/claude-memory-map-138/proposed-layout-v16-setup.svg`
  and `...-v16-stock.svg` (PNGs beside them). The generator with every chip, column, band and
  state is `/mnt/project-files/claude-memory-map-138/gen_layout.py` — treat its STRIPS / COLS /
  BANDS / setup lists as the content source of truth.
- Today's live page: `/home/user/claude-memory-map/index.html` (built from `src/build_picker3.py`,
  data in `data/model.json`, `data/observed-memory.json`, `data/sources.json`). Reuse its picker
  checkbox tree, its "I'm interested in" scope select, "Full labels", sync summary ("In sync across
  your selection / Kept separate"), and its paper palette (`--paper:#FDFBF7 --ink:#3D3A34
  --line:#E4DFD4`) and per-side accent colors as the starting look. To render it locally, cdnjs is
  blocked: route `**/mermaid.min.js` to `/home/user/claude-memory-map/node_modules/mermaid/dist/mermaid.min.js`
  with Playwright `page.route`.

## Decisions already made (do not reopen)
- Top split by **where it runs**: "Runs in Anthropic's cloud" | "Runs on your computer".
- Columns by **kind of session**: Chat and tasks · Projects and Duet (coordinator and Duet, no repo
  checkout) · Claude Code (fresh cloud sandbox) · Claude Code on WSL · on Windows · on a Mac.
  How you reach it (claude.ai, apps, CLI) is a subtitle, never a column.
- Each column holds session cards, then three **bands** at the same height across columns:
  AT START (before your first message) · DURING THE SESSION (when needed) · AFTER EACH TURN.
- Chips are noun phrases (like things), same label for the same thing in every column.
  Solid teal = seen in a real session (`data/observed-memory.json`); dashed gray = documented, not
  seen; no mark = only read; ✎ = the session also writes it. Chips draw no arrows.
- Stores: account and project stores on top; `~/.claude` per computer column and the repo band
  ("CLAUDE.md ✎ · AGENTS.md * ✎ · nested CLAUDE.md") below, joined by plain lines (no arrowheads).
- AGENTS.md footnote: read only when no CLAUDE.md/.claude/CLAUDE.md/CLAUDE.local.md exists
  (v2.1.277+); otherwise only via an `@AGENTS.md` import or /config → Project instructions.
- Remote Control: one band across the computer columns — started from a Projects thread ("Work
  locally"), claude.ai/code or the phone app; needs the desktop app's "start sessions here" switch or
  `claude remote-control`; runs on that machine with its memory; Duet: not documented, not seen.
- Toggle at top: **Claude as shipped** (default, public readers) | **With my setup**. Setup adds a
  pink row "Your setup: the self-improvement system" (Git hooks · Skills registry · Fleet guidance ·
  Repo stub · Startup hooks; skills-evals measures each, keeps/edits/removes it) and pink ⚙ chips
  (list git hooks first wherever hooks, skills and guidance are listed together).
- Classic projects: label "Classic project chats"; Anthropic is moving Pro/Max projects to the new
  version in stages.

## What to make
One self-contained HTML file `/mnt/project-files/claude-memory-map-138/mockups/index.html`
(inline CSS/JS, no CDN, works from file://) that is a clickable mockup with a small control strip
(clearly outside the mock page) to switch **scenario** and **stage**. Then PNG screenshots of every
scenario × stage at deviceScaleFactor 2 into `/mnt/project-files/claude-memory-map-138/mockups/shots/`,
named `<nn>-<scenario>-<stage>.png`, plus a contact sheet `00-overview.png`.

Scenarios (columns and stores appear ONLY for what the reader picked; chips light only for picked
sessions):
1. `first-visit` — nothing picked: empty, inviting state that explains what to do.
2. `chat-only` — standalone chats, classic project chats, tasks in the cloud.
3. `mac-dev` — Claude Code CLI + VS Code on a Mac, plus Claude Code on the web (dashed Mac chips).
4. `windows-wsl-dev` — CLI in WSL, VS Code (WSL), Windows desktop app, Remote Control from the
   phone, Projects with a thread on the device.
5. `adam-everything` — every box picked, "With my setup" ON.
6. `phone` — scenario 4 at 390 px wide (stacked layout, 44 px touch targets, no sideways page scroll).

Stages (at least for scenarios 4 and 5; 1–3 and 6 may have fewer):
a. `picking` — partway through checking boxes; the map has assembled only those columns.
b. `assembled` — full selection with the sync summary above the map.
c. `chip-detail` — a chip tapped: a detail panel naming which picked sessions it reaches, when,
   read or written, and its evidence (observed in which surface@side, and/or the quoted Anthropic
   sentence from `data/sources.json`, or "inferred"). Use a real chip, e.g. "AGENTS.md *" or
   "auto memory files ✎".
d. `setup-on` — the same selection with "With my setup" toggled on.

## Quality bar
- Follow the owner's taste: no generic AI look (no Inter/Roboto/Arial/system-font defaults, no
  purple gradients, no cookie-cutter cards). Keep the calm paper aesthetic of today's page; add
  small purposeful motion (chips fading in as columns assemble). Look up telltale signs of
  AI-generated UI quickly and avoid them.
- Text: plain American English, no jargon, sentence case, chips as noun phrases.
- Accessibility: keyboard-focusable chips, visible focus, color never the only signal.
- Facts must match the generator and data files; don't invent stores or flows.

## Rules
- `/mnt/project-files` is a network mount: use trailing slashes on its paths, never search the
  whole folder, re-read a shared file ~10 s after writing it. Write only under
  `/mnt/project-files/claude-memory-map-138/mockups/`. Scratch work elsewhere.
- Don't touch git or push anything. Don't modify `/home/user/claude-memory-map`.
- Playwright and Chromium are preinstalled (`require('playwright')`); never install Playwright.

## Done means
Report back: the list of PNG files (count them with `ls .../shots/ | wc -l` and give the number), any
fact you were unsure of, and anything in the layout that didn't work once drawn as a real page.
