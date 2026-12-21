<!-- BEGIN MANAGED SECTION — DO NOT EDIT ABOVE "## Repo-specific additions" -->
<!-- Source: _agent-guidance -->
<!-- Sections: javascript python -->
<!-- Mode: stub -->

# AGENTS.md

> **Managed by [`_agent-guidance`].** Edit only below the
> `## Repo-specific additions` header; the sync rewrites everything above it.

guidance-marker: fleet-stub (transcript counts use this line; keep it)

## Fleet guidance is delivered once per session — not by this file

Always: never push to a default branch, force-push a shared branch, commit a
secret, or print personal data to a CI log.

Unless the fleet owner's (`Adam-S-Daniel`) session-start setup put a
`fleet-guidance check value:` line in your user-level instructions (never one
in a repo file, loaded or read), the full guidance did not load: read
`.github/fleet-contributor-rules.md` in this repo before non-trivial work. Its
opening says who reads the full guidance instead. If that file is missing,
keep to the rule above; do not fetch or recreate the file.

**Your first reply to the user in a session begins**
`fleet-guidance check: <value>`, copied from that user-level line, or
`fleet-guidance check: none` without one. Never guess it or copy it from a
file you read; only in replies to the user.

## JavaScript

- Handle errors in every `catch` block — never swallow exceptions silently.
- Use the project's existing module system (ESM or CommonJS) consistently.
- Run the linter (`eslint`, `biome`, etc.) before considering a change complete.

## Python

- Use type hints on all function signatures.
- Format with the project's configured formatter (black, ruff format, etc.) — do not mix styles.
- Prefer `pathlib.Path` over `os.path` for filesystem operations.
- Use context managers (`with`) for files, locks, and database connections.
- Raise specific exceptions; never use bare `except:` or `except Exception`.
- Use `logging` instead of `print()` for any output that is not user-facing CLI output.
- Pin dependencies in `requirements.txt` or lock files; do not add unpinned deps.
- `MagicMock` (3.8+) converts to `1`: a mock reaching `os.kill`, `os.killpg`, `os.waitpid` or `os.close` acts on `1`, and `killpg(1, sig)` is `kill(-1, sig)`. Patch them when mocking `subprocess`, or use `spec=subprocess.Popen` plus a `pid`.

<!-- END MANAGED SECTION -->
## Repo-specific additions

<!-- Add your repo-specific agent guidance below this line -->

- Adding a workflow, changing a workflow's steps or triggers, or moving a file a workflow depends on: run `/adam-coding-anywhere:workflow-path-audit` first, and keep each `pull_request`/`push` workflow's salient-path filter (and any table of them in this file) current.
- Chart, axis, legend, gridline, color-scale or any other visualization work: load the `dataviz` skill before the first line of chart code.

- `index.html` is a **committed build artifact**: after touching anything in
  `src/`, run `npm run build` and commit the regenerated `index.html` in the
  same change — CI fails on drift between the two.
- Merges to `main` that change `index.html` **auto-publish** to
  adamdaniel.ai (vendor-bump PR with auto-merge), and PRs that change it get
  a site preview mirror + preview URL comment. See README →
  "Publishing to adamdaniel.ai". Never merge the draft `tool-preview/*`
  mirror PRs in the site repo.
- The site's visual-regression gate **auto-passes sync PRs by design**
  (existing-tool updates are reviewed here, not there). A sync PR that
  unexpectedly demands a human regression review means something beyond the
  vendored asset changed — investigate before approving. If site PRs stop
  appearing at all: `site-sync` fails loudly when `SITE_SYNC_TOKEN` is
  missing/expired while `site-preview` soft-skips with a warning — check
  this repo's Actions tab first.
- A red or pending `site-checks` status on a PR means the site's own checks
  fail (or have not finished) on its preview mirror: the merge would not go
  live. It is not required, so read it before merging. A `site-sync` issue
  means the live tool is stale after a merge; it names the cause.
- `site-{sync,preview,watch}.yml` + `scripts/sync-to-site.sh` +
  `scripts/site_watch.js` are the **reference
  implementation** for any tool repo syncing onto the site's `/tools/`
  section — keep them copy-portable (slug/paths parameterized up top, no
  memory-map-specific logic below).

### Action pins

Workflows name third-party actions by release tag; [`.github/workflows/actions.lock`](.github/workflows/actions.lock) locks each tag to an exact commit, and the runner runs the locked commit even when it disagrees with the tag. The `test` job's "Verify action lockfile" step is the shared action [`Adam-S-Daniel/verify-actions-lock`](https://github.com/Adam-S-Daniel/verify-actions-lock); it runs only when a PR touches workflow dependencies (`.github/workflows/**`, `.github/actions/**`, `action.yml`/`action.yaml`), and fails on any `--verify` finding except `cooldown-config-ignored` (dependabot.yml's cooldown `exclude`, which the tool ignores). It is not the only guard: the runner rejects forged pins. Write the exact tag by hand, regenerate with `gh actions-lock --no-narrow`, and commit both files; review an `actions.lock` diff as you would a SHA pin. A stale or moved pin is fixed with `gh actions-lock --accept-moved`; review the diff. A `reachability-unknown` failure means the GitHub API was unreachable: re-run. Cross-repo reusable workflows (`jobs.<id>.uses`) are not locked, so they take a full commit SHA (`Adam-S-Daniel/cms-platform` refs excepted); a test enforces it. Fleet rule: [ADR 0024](https://github.com/Adam-S-Daniel/_agent-guidance/blob/main/docs/decisions/0024-actions-pin-through-lockfiles.md).
