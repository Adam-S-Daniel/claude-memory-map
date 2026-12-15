# Issue 138 layout: the settled design

Design record for [#138](https://github.com/Adam-S-Daniel/claude-memory-map/issues/138),
agreed with the owner on Dec 15, 2026 over 16 drawing rounds and one round of
clickable mockups.

## Files

| File | What it is |
| --- | --- |
| `proposed-layout-v16-stock.svg`, `proposed-layout-v16-setup.svg` | The settled drawing, in the "Claude as shipped" and "With my setup" views |
| `gen_layout.py` | Generator for those SVGs (`SETUP=1` gives the setup view, `OUT=` sets the path and is required). Its `COLS`, `STRIPS`, `BANDS` and `GLYPH` lists are the content source |
| `mockup.html` | Self-contained clickable mockup of the whole page. Switch scenario and stage with the strip at the top, or use `#s=<scenario>&st=<stage>` |
| `mockup-build/` | The script that built `mockup.html` from the generator, `data/*.json` and `src/fonts/` (all found relative to the script): `python3 mockup-build/build.py <out.html>` |
| `MOCKUP-BRIEF.md` | The brief the mockups were made from |
| `render_svg.js` | Playwright renderer for the SVGs |

## Decisions (do not reopen)

1. **Two views with a switch: Constellation and Columns.** The owner chose
   "Constellation + Columns" on Dec 15 at 12:23 PM ET. That reverses his 12:11 PM
   pick, which would have kept the Mermaid arrow graph.
   - **Constellation:** `prototypes/constellation.html`, issue 126. It is rebuilt
     on `data/model.json` (no inline `MODEL`) and regrouped per decision 2. It
     becomes the graph view, because it shows what is shared and what is kept
     separate.
   - **Columns:** the chip grid from `mockup.html`. It shows when each thing
     reaches a session.
   - **Mermaid:** the arrow-graph path is retired, along with the cdnjs
     script. That happens only after the new tests cover what
     `tests/tests_picker.js` covered.
   - **Promotion needs (from `prototypes/README.md`):**
     - the scope lens
     - brief and full labels
     - keyboard and screen-reader access (the canvas needs a DOM equivalent)
     - a rewritten picker test suite
   - **Issues:** the PR closes #126 and #138 together.
2. **Grouping, from first principles.**
   - **Top split: where a session runs.** "Runs in Anthropic's cloud" or "Runs on your computer".
   - **Columns: kind of session.**
     - Chat and tasks
     - Projects and Duet (the coordinator and Duet, no repo checkout of their own)
     - Claude Code in a fresh cloud sandbox
     - Claude Code on WSL
     - Claude Code on Windows
     - Claude Code on a Mac (docs only, no data yet)
   - **Subtitle: how you reach it.**
   - **Folded in:** Remote Cowork goes into "Tasks in the cloud", and the name "ccs" is not used.
   - **Graph view:** the same regrouping applies to the arrow graph.
3. **Chip bands by when they reach a session:**
   - **At start**, before your first message.
   - **During the session**, when needed.
   - **After each turn.**

   Auto memory is two chips: the index at start, and the files during the session.
4. **Chips are noun phrases.** The same thing gets the same label in every
   column, for example "hook-made user CLAUDE.md", "recent chat (routines)" and
   "startup hook output".
5. **Chip styles:**
   - **Teal:** seen in a real session, per `data/observed-memory.json`.
   - **Gray, dashed:** documented but not yet seen.
   - **✎ after a chip:** the session also writes that store. No mark means it only reads it.
   - **No arrows** on chips or on the plain connector lines to stores.
6. **"Claude as shipped" / "With my setup" toggle,** off by default. The setup
   view adds one pink row plus pink chips marked ⚙ for:
   - git hooks
   - skills registry
   - fleet guidance
   - repo stub plus `@AGENTS.md` import
   - startup hooks
   - Stop hook checks

   The color is pink, not red, because red clashed with the Windows color.
7. **Remote Control is one band** under "Runs on your computer". It can be
   started from a Projects thread ("Work locally"), from claude.ai/code, or
   from the phone app. That needs the desktop app's "start sessions here"
   switch or `claude remote-control`. It runs on that machine, with that
   machine's memory. Duet starting one is neither documented nor seen.
8. **AGENTS.md footnote:** AGENTS.md is read only when no CLAUDE.md,
   `.claude/CLAUDE.md` or `CLAUDE.local.md` exists in that folder or above
   (Claude Code v2.1.277 and later). Otherwise it is read only through an
   `@AGENTS.md` import, or when `/config` → Project instructions is set to read
   both. Source: code.claude.com/docs/en/memory.md. Add a `data/sources.json`
   quote for the `/config` setting.
9. **Classic projects:** label them "Classic project chats". Their checkbox
   notes that Anthropic is moving Pro and Max projects to the new version in
   stages.
10. **Picker changes:**
    - Don't add a checkbox for subagents or for Duet's own chat unless a reader would pick it.
    - The "desktop app remote-controls WSL" box becomes one "Remote Control" box.
    - Threads on your computer split into "In WSL" and "On Windows".
    - Projects: one row for the conversation and its cloud threads; the question is whether some threads run on your computer, through Remote Control ("In WSL" / "On Windows": a Claude Code session started from the project, by its conversation or one of its threads). Checking either also checks the project row.
11. **Evidence:** every new chip, node or edge needs evidence in
    `data/model.json`, meaning an observed key that `tests/tests_model.js`
    checks, a quote in `data/sources.json`, or both. Inferred links say
    "Inferred" in their detail panel. Mac chips stay dashed until a doc quote
    backs them.

## What the mockups showed (fix in the build)

- **Picker:** with it beside the map, six columns are about 180 px each.
  Collapse it to a rail once the map is built.
- **Remote Control band:** spans only the computer columns whose sessions the reader checked.
- **Phone:** bands can't line up across columns at 390 px. Each column stacks
  with its own "At start / During / After" labels.
- **Sync summary:** past three names, it reads "only in N sessions: A, B and N-2 more".
- **Top stores:** say "Used by …" in text, not with lines that cross columns.
- **Guessed links, to confirm or mark Inferred:**
  - "Stop hook checks" under Startup hooks.
  - "Project thread on device" getting that machine's memory files.
