# Claude Memory Map

**What Claude remembers — an interactive map.** Check the ways you use Claude (chat, Claude Duet, Claude Projects, tasks (Cowork, now part of chat), Claude Code) and the map assembles live: what each kind of session reads at start, during and after, where each of those memories lives, and what evidence backs every link.

**[Open the map → `index.html`](./index.html)** (one self-contained file; works from a local clone or GitHub Pages)

## What it answers

- Which memories follow you across projects and repos, and which stay in one?
- Work in WSL *and* native Windows: which stores are you keeping twice?
- What does Claude Code on the web (cloud sessions) actually read? (The repository's `CLAUDE.md` and, as real sessions showed, your Instructions for Claude; never your computer's user `CLAUDE.md` or auto memory, unless a setup script writes a user file into that one sandbox.)
- What do chats remember that classic project chats don't, and the other way round?
- Do tasks know what chat knows? (Tasks in the cloud do, and a classic project's memory is shared by its chats and tasks. Anthropic: "Memory is shared between Chat and Claude Cowork when Cowork runs in the cloud; Cowork sessions that run locally on your computer don't use memory." Real tasks on a computer still had your memory in their prompt and read it; none was seen writing it.)
- In a Claude Project with a coordinator, what does a thread start with, and what does a thread on your own computer miss? (Project instructions reach both. Anthropic says a thread on your computer starts without the project's memory files, and no real session there had the project's memory folder.)
- What does Claude Duet remember? (It uses and adds to the same memory as chat, searches your past chats under the same toggle, and keeps working notes that don't appear in Settings.)

## Features

- **Two ways in.** *How I use Claude*: tick the ways you use Claude and see what each kind of session reads and writes. *A memory source*: pick one or more sources (the repo's `AGENTS.md`, your memory, auto memory, …) and see their reach: which kinds of session each one reaches, when, from which place, and which kinds nothing on the map shows it reaching. Every count of kinds of session reached says how many of them were seen in a real session.
- **Two views of one selection.** *Columns* (the default) lays your sessions out cloud | computer, one column per kind of session, with chips banded by when they reach the session (at start, during, after). *Constellation* draws the same links as a graph: your sessions in one lane, and each store in a captioned box for the place it is kept.
- **Evidence on every chip and link.** Teal chips were seen in a real session (`data/observed-memory.json`, presence only), dashed chips are documented but not yet seen, and anything neither seen nor quoted says "Inferred" and why. Select a chip, a session or a node for its details: the groups of real sessions it was seen in, named in plain words, and the sentence from Anthropic's page with its link.
- **Reads and writes told apart.** A pencil marks a write. The details say whether a real session was seen making that write or only Anthropic's page describes it, and a chip with no pencil says "no write seen or documented", not "read only".
- **"Claude as shipped" / "With an example setup".** Off by default. Turning it on adds the pink ⚙ chips and nodes that exist only because of one person's setup (git hooks, shared rules, synced skills, startup hooks).
- **Classic projects are an option, off by default.** Tick "Include classic projects" in the picker to add the earlier kind of project (no coordinator, no threads) to the picker and the map.
- **A summary above both views.** Which stores all of your picked kinds of session share, which only some share, and which only one uses. It opens as one line of counts, so the map itself is on the first screen.
- **A filter.** "Show: everything", "only what carries across projects" or "only what stays in one project or repo". Picker rows that remember nothing under the filter turn themselves off and say why, a band the filter emptied says so, and the counts say they are counts under the filter.
- **Full labels.** Short names with a key, or names that explain themselves.
- **Every selection is a link.** The page keeps its state in the address, so Back and Forward step through what you looked at and "Copy link" gives someone else the same map. See [Link format](#link-format).
- **Accessible.** Every chip is a button; the graph takes keyboard focus (arrows move between nodes, Enter opens, Escape closes) and "Show as a list" gives the same graph as text; reduced motion is honored; text meets WCAG AA; the home colors pass a color-vision check and never carry meaning alone.
- **Anthropic's own names.** Each store carries the name the product uses ("Your memory", "Instructions for Claude", "auto memory", "folder instructions").
- **Built for a phone as much as a desktop.** The picker folds away, each column stacks with its own band labels, details open as a bottom sheet, a swipe on the graph scrolls the page, 44px touch targets and no sideways scroll at 360–393px. The two sizes it is reviewed at are 1920×1080 and 393×852.
- **Self-contained.** No CDN and no network request: fonts (see `src/fonts/LICENSES.md`) and data are inlined.

### Link format

Everything after `#` is the selection. Each part is optional, and an address with none of them is the empty map.

| Part | Meaning |
| --- | --- |
| `use=ch_standalone.win_cli_wsl` | the picker rows that are ticked, by id, joined by dots |
| `classic=1` | "Include classic projects" is on |
| `view=constellation` | the Constellation view (Columns when absent) |
| `scope=across` or `scope=within` | the Show filter (everything when absent) |
| `setup=1` | "With an example setup" |
| `labels=full` | Full labels |
| `mode=sources` | the second way in, "A memory source" ("How I use Claude" when absent) |
| `src=agents_md.your_memory` | the memory sources that are picked, by id, joined by dots |
| `open=chip:wsl:user_claude_md` | the details that are open: `chip:<column>:<chip>`, `card:<session>`, `node:<chip>@<home>`, `top:<home>`, `setup:<item>`, `source:<source>` or `rc` (Remote Control) |

`?demo` before the `#` ticks a representative selection, and `?demo=setup` also turns the example setup on. An id the page does not know is dropped, so an old link still opens.

Claude Code on the web (cloud sessions) starts in a fresh task sandbox and does not inherit your laptop's User `CLAUDE.md` or machine-local auto memory. A configured SessionStart hook, such as [`fleet-memory.sh`](https://github.com/Adam-S-Daniel/_agent-guidance/blob/main/.claude/hooks/fleet-memory.sh), can create `~/.claude/CLAUDE.md` before memory assembly, so the same session reads it. That user file lives only in the sandbox and is not synced to your laptop. The map shows that file only with the example setup on, and its notes explain why.

The repo store shows `CLAUDE.md (repo; AGENTS.md fallback)`. By default, Claude Code v2.1.277+ reads `AGENTS.md` when no project `CLAUDE.md` or `CLAUDE.local.md` exists in the working directory or above. When both files exist, `CLAUDE.md` takes precedence; they are not combined automatically. Project instructions in `/config` can change this choice. The [Claude Code v2.1.281 changelog entry](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21281) documents that the fallback also applies to Amazon Bedrock, Google Vertex AI, Microsoft Foundry, LLM gateways, and sessions with telemetry disabled. The [instruction-file docs](https://code.claude.com/docs/en/memory#agents-md) describe the fallback and [provider support](https://code.claude.com/docs/en/memory#when-agents-md-support-is-unavailable).

## Repository layout

```
index.html            the map (build output — fully self-contained, committed)
data/
  model.json          the model's text and evidence: picker rows, sessions, the
                      Columns layout (columns, cards, chips and their reach, each
                      reach naming its observed keys, quotes or inference), homes,
                      setup items, sync-summary tables, legend; the page slice is
                      inlined into index.html as MM_DATA
  sources.json        the Anthropic sentences the map quotes (see below)
  observed-memory.json  presence-only observations the teal chips point at
  reach-sources.json  the second way in: which chips fold into one memory source,
                      and that mode's own sentences (no facts about reach: a
                      source's reach is the reach entries of its chips in model.json)
src/
  build_map.py        builds index.html from src/page/ + data/ + src/fonts/
  page/               the page: index.html template, map.css, core.js (state,
                      picker, sync summary, the address), columns.js, dossier.js,
                      constellation.js, sources.js (start from a memory source),
                      notes.html (fine print)
  fonts/              self-hosted WOFF2 fonts and their licenses
tests/
  run_e2e.js          what npm test runs: the three browser suites below, in a row
  tests_map.js        the map: views, picker, summary, details, keyboard, phones
  tests_reach.js      the second way in, held to the same model
  tests_permutations.js  hundreds of selections, typed and clicked as a reader
                      might, each compared with the oracle (--deep for more)
  oracle.js           what the page should show for a selection, worked out from
                      model.json alone, with no code shared with the page
  harness.js, reach_harness.js  read the page and compare it with the oracle
  tests_model.js      checks model.json: evidence on every chip and link
  tests_sources.js, tests_source_issue.js  the quoted sentences and the source check
  test_*.py           the scripts that record what real sessions were seen with
scripts/
  dev-server.js       zero-dep dev server: serve + live-reload + auto-rebuild
  observe_memory.py   reads local session records and writes presence-only facts
  fetch_cloud_sessions.py, weekly_refresh.py  the weekly refresh of those facts
  check_sources.js    confirms each quoted sentence is still on Anthropic's page
docs/
  observed-memory.md  how the observations are made and what stays private
  audits/             dated audits of the map against real sessions and the docs
```

## Build & test

```bash
npm run build                    # python3 src/build_map.py: writes index.html
npm install                      # puppeteer-core + chromium for tests
npm test                         # the three browser suites: the map, the second way in, and the permutations
npm run test:permutations:deep   # a longer walk through more selections
npm run test:sources             # the quoted sentences and model.json, offline, no browser
npm run test:observe             # the scripts that record what real sessions were seen with
```

`index.html` is committed: after changing anything in `src/` or `data/`, rebuild and commit it with the change (CI fails on drift). The page loads nothing from the network. `?demo` preselects a representative selection and `?demo=setup` also turns on "With an example setup" (the screenshot and test harnesses use them).

## Local development & debugging

CI runs serverless Chromium (`@sparticuz/chromium` at `/tmp/chromium`). Locally the harness auto-detects a desktop Chrome, so a one-time install is all you need:

```bash
npm install
npm run setup:browser    # Chrome-for-Testing into ~/.cache/puppeteer (Linux/WSL)
npm test
npm run test:sources     # cited-sentence registry, offline — no browser needed
npm run check:sources    # fetches Anthropic's pages and confirms each cited sentence is still there
```

**Run the suite:** `npm test` picks a browser in this order — `CHROMIUM_PATH` → newest Chrome under `~/.cache/puppeteer` → a Playwright Chromium under `$PLAYWRIGHT_BROWSERS_PATH` (pre-installed in cloud sessions at `/opt/pw-browsers`, so `npm install && npm test` just works there) → `/tmp/chromium` (CI). To watch it drive the UI:

```bash
npm run test:headed      # visible browser window
npm run test:debug       # visible + DevTools + 150ms slow-mo per step
# ad hoc:  HEADED=1 DEVTOOLS=1 SLOWMO=200 node tests/tests_map.js
#          CHROMIUM_PATH=/path/to/chrome node tests/tests_map.js
```

**Debug the page:** a zero-dependency dev server serves `index.html` over HTTP (a real origin, not `file://`), re-runs the build whenever `src/*.py`, `src/page/` or `data/*.json` changes, and live-reloads:

```bash
npm run dev              # build once, then serve on http://localhost:8000 with watch + reload
npm run serve            # serve current index.html, no initial build
# options:  node scripts/dev-server.js --port 9000 --no-build
```

On WSL, open the printed URL in your Windows browser — `localhost` is forwarded. Edit a file in `src/page/` or `data/` and save: the server rebuilds `index.html` and the page reloads itself.

## Publishing to adamdaniel.ai

The map is embedded on [adamdaniel.ai/tools/claude-memory-map](https://adamdaniel.ai/tools/claude-memory-map/) as a vendored copy of `index.html` (the site stays hermetic — it never fetches this repo at build time). Two workflows here keep that copy current; the site repo needs no machinery of its own beyond its normal PR pipeline:

- **`site-sync.yml`** — on every push to `main` that changes `index.html`: force-pushes the file + a provenance record (`_data/tool_sources/claude-memory-map.yml`) to the site branch `tool-sync/claude-memory-map`, opens/reuses a PR, and enables auto-merge. The site's own CI + deploy take it live with no manual step.
- **`site-preview.yml`** — on every PR here that changes `index.html`: mirrors the PR's file to the site branch `tool-preview/claude-memory-map-pr-<n>` as a **draft** PR, which the site's existing deploy-preview pipeline publishes at `https://preview-pr<N>.adamdaniel.ai/tools/claude-memory-map/`. The URL is commented on the PR here and updates on every push. Closing the PR closes the mirror and tears the preview down; merging it lands via `site-sync` instead (never merge the draft mirror).
- **`site-watch.yml`** — every half hour (dispatched by the fleet scheduler from `.github/scheduler.yml`): both workflows above report green as soon as they push, so this one reads what the site did with it ([#156](https://github.com/Adam-S-Daniel/claude-memory-map/issues/156)). Each open PR with a preview mirror gets a `site-checks` commit status: `site-preview` sets it pending on every mirrored head, and the watch turns it green or red from the site's own checks on the mirror. It is not a required check; a red one means the merge would not go live, so fix it before merging. After a merge, when the site's `main` still holds a different `index.html` than this repo's `main` three hours on, counted from when an open sync PR was opened (or at once if the sync PR's checks or the `site-sync` run failed, or the sync PR was closed and no newer run is in progress), the watch opens one `site-sync` issue here, keeps its body current and closes it once the live copy matches. Its logic is `scripts/site_watch.js`; everything tool-specific is in the workflow's `env`.

These two workflows (plus `scripts/sync-to-site.sh` / `scripts/upsert-comment.sh`) are the **reference implementation for any tool repo** that vendors onto the site's `/tools/` section — a new tool's repo copies them and changes the slug/paths; the branch conventions generalize to `tool-sync/<slug>` and `tool-preview/<slug>-pr-<n>` (the site side is documented in its embeddable-tool-pages skill and AGENTS.md).

From the next cms-platform release, the site's visual-regression gate auto-passes any tool-sync PR — from any tool repo — that only brings an existing tool's vendored asset (+ provenance record) up to date with its source repo. That's by design, not a gap: the substantive review already happened in the tool's own repo — its PR and preview mirror. A PR that *adds a new tool* still gets the full regression review (its `_tools/<slug>.md` entry is salient).

Both copy the **committed** `index.html` — safe because CI's drift check fails any PR where the committed file doesn't match the deterministic `npm run build` output.

Setup (one-time): a fine-grained PAT scoped to `Adam-S-Daniel/adamdaniel.ai` with **Contents** and **Pull requests** read-write (`site-watch` also reads the site's **Checks** and **Commit statuses**; a site read the PAT is refused, because it lacks them or has expired, is retried with `GITHUB_TOKEN`, which a public site answers, so the PAT needs them only if the site goes private), stored as the `SITE_SYNC_TOKEN` Actions secret in this repo. The token's grant is entirely site-side, so one shared PAT can serve every tool repo (each stores the same value as its own `SITE_SYNC_TOKEN`; the PAT's description tracks which repos hold it). A PAT (not `GITHUB_TOKEN`) is required so the PRs it opens still trigger the site's CI. Auto-merge assumes "Allow auto-merge" is enabled on the site repo; if it isn't, the sync PR stays open with a warning in the run log. Until the secret exists, `site-preview` **soft-skips** with a warning (a preview is a nice-to-have) while `site-sync` **fails loudly** (a silently stale live site would be worse). Fork PRs are skipped (no secret access). If the vendored directory doesn't exist on the site's `main` (it landed in adamdaniel.ai#2280; the guard matters again if the tool is ever unvendored), both workflows no-op with a warning.

## Guides

- [Claude Duet channels](./docs/claude-duet-channels.md) — how Duet's channels map to projects and sessions, with what was observed versus inferred.
- [Portable memory across machines](./docs/portable-memory.md) — why auto memory is machine-local by default, the startup index limits, and why relocating it into the repo via `autoMemoryDirectory` is not recommended.

## Sourcing conventions

Every store, link and term traces to a sentence on one of Anthropic's pages, to a real session, or to an inference that says it is one. The Projects rows follow the [Claude Projects docs](https://code.claude.com/docs/en/claude-projects); the shared memory across chat, Claude Duet and tasks in the cloud follows the [memory help article](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context) and the [one-Claude help article](https://support.claude.com/en/articles/16761823). A link marked "seen" was seen in the author's own sessions, which [`docs/observed-memory.md`](./docs/observed-memory.md) explains; the last full check of the map against those records is [`docs/audits/2026-12-21-real-data-audit.md`](./docs/audits/2026-12-21-real-data-audit.md). Where a real session contradicted a page, the map shows what was seen and quotes the page beside it. Where official docs and the shipping UI disagreed, the shipping UI won. One person's configuration appears only behind the "With an example setup" switch. The [v2.1.277 release](https://github.com/anthropics/claude-code/releases/tag/v2.1.277) documents the default fallback tracked in [issue #47](https://github.com/Adam-S-Daniel/claude-memory-map/issues/47). The provider-support documentation above corroborates that version boundary.

### Checking the map against Anthropic's pages

[`data/sources.json`](./data/sources.json) lists each sentence the map quotes or relies on, the page it comes from and the part of the map it backs. `npm run check:sources` fetches those pages and exits 1 when a sentence is gone, naming what it backed, so a changed product fact gets noticed. It needs the network, so CI does not run it; [`source-check.yml`](./.github/workflows/source-check.yml) runs it every day instead. A gone sentence opens one issue labeled `source-check` at once, a page that can't be fetched opens it only on the second run in a row, and a clean run closes it. `npm run test:sources` is the offline half that CI runs, and it covers that issue logic too. When a check fails, re-read the page, then fix the map or the registry.

## License

Apache-2.0. See [LICENSE](LICENSE).
