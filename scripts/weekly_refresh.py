#!/usr/bin/env python3
"""Refresh the observed-memory data and open a pull request when it changes.

Run weekly by a scheduled task on the owner's laptop (wsl-automation's
run-memory-map-refresh.sh), in a fresh clone of this repository's main:

  1. scripts/fetch_cloud_sessions.py refreshes the cloud session list and
     transcripts under STATE/cloud (read-only GETs; no model, no tokens);
  2. scripts/observe_memory.py reruns the collector over every input: the cloud
     data just fetched, plus the inputs named by the OBSERVE_MEMORY_* variables
     (local transcripts, the desktop app folder, the claude.ai export, the older
     cloud extract). The private report goes to STATE; the public, presence-only
     data/observed-memory.json and the table in docs/observed-memory.md are
     rewritten in the clone;
  3. when either public file changed, it commits them on a fresh branch, pushes
     the branch and opens a pull request against main. It never pushes to main,
     and opens nothing while an earlier refresh pull request is still open. The
     pull request lists the cells and flags that went away and the new ones, by
     the key the map cites them with (a key holds no count, id or path).

Output is one status line with no count, session id, title or path, so the
task's log carries no personal data. The collector's own output (it prints
session counts) is discarded.

Exit codes: 0 done (changed or not), 1 a step failed, 2 bad arguments, 4 done, but
the cloud fetch has ended partial for several runs in a row (fetch_cloud_sessions.py's
PARTIAL_ALERT_RUNS), so it is not keeping up; the task-health check reports any
non-zero exit.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from collections.abc import Callable, Sequence
from datetime import datetime, timezone
from pathlib import Path

PUBLIC_FILES = ("data/observed-memory.json", "docs/observed-memory.md")
BRANCH_PREFIX = "observed-memory/refresh-"
LABEL = "automated-refresh"

Runner = Callable[[Sequence[str], Path], "subprocess.CompletedProcess[str]"]


def run(cmd: Sequence[str], cwd: Path) -> "subprocess.CompletedProcess[str]":
    """Run a command quietly, never prompting for credentials."""
    return subprocess.run(
        list(cmd), cwd=cwd, capture_output=True, text=True, check=False, timeout=3600,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GH_PROMPT_DISABLED": "1"},
    )


# The keys of tests/tests_model.js, without the "observed-memory:" prefix: a name made of anything else is not printed.
KEY_RE = re.compile(r"^[a-z0-9:_-]+@[a-z0-9_-]+:[a-z0-9_]+\.[a-z0-9_]+$")
KEYS_LISTED = 60


def presence_keys(path: Path) -> set[str] | None:
    """What a public file marks as seen, as the keys the map cites; None when it cannot be read.

    ``<surface>@<side>:<store>.<mode>``, ``...:flag.<flag>`` and ``...:att.<attachment>``.
    """
    try:
        with path.open(encoding="utf-8") as handle:
            groups = json.load(handle)["groups"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if not isinstance(groups, list):
        return None
    keys: set[str] = set()
    for group in groups:
        if not isinstance(group, dict):
            return None
        name = str(group.get("surface")) + "@" + str(group.get("side")) + ":"
        stores = group.get("stores")
        for store, modes in stores.items() if isinstance(stores, dict) else ():
            for mode, seen in modes.items() if isinstance(modes, dict) else ():
                if seen is True:
                    keys.add(name + str(store) + "." + str(mode))
        for field, prefix in (("flags", "flag."), ("attachment_types", "att.")):
            marks = group.get(field)
            for mark, seen in marks.items() if isinstance(marks, dict) else ():
                if seen is True:
                    keys.add(name + prefix + str(mark))
    return keys


def key_changes(before: set[str] | None, after: set[str] | None) -> list[str]:
    """The pull request's lines on what went away and what is new."""
    if before is None or after is None:
        return ["### Cells and flags that changed", "",
                "Not compared: the public file could not be read " + ("before" if before is None else "after")
                + " the run. Read the diff."]
    lines = ["### Cells and flags that changed", ""]
    for title, keys in (("Went away", before - after), ("New", after - before)):
        printable = sorted(key for key in keys if KEY_RE.match(key))
        lines.append("**" + title + ": " + str(len(keys)) + "**")
        lines.append("")
        lines += ["- `" + key + "`" for key in printable[:KEYS_LISTED]]
        if len(keys) > len(printable[:KEYS_LISTED]):
            lines.append("- and " + str(len(keys) - len(printable[:KEYS_LISTED])) + " more: read the diff")
        if keys:
            lines.append("")
    if before - after:
        lines += ["Read why each one went away before merging. The records mostly grow, so a cell that",
                  "vanishes means that the records behind it were removed or that the collector misread",
                  "them, then or now. It has been a collector defect more than once. CI fails when the",
                  "map still cites a key that went away."]
    else:
        lines.append("Nothing went away.")
    return lines


def pr_body(fetch_status: str, changes: Sequence[str] = ()) -> str:
    return "\n".join([
        "## TLDR",
        "",
        "The weekly refresh reran the observed-memory collector on the owner's laptop and the",
        "presence-only data changed. This updates `data/observed-memory.json` and the table in",
        "`docs/observed-memory.md`. The cells and flags that went away and the new ones are listed",
        "below; review the diff with them.",
        "",
        "- Cloud fetch: " + fetch_status,
        "- Opened by wsl-automation's weekly `Memory Map Refresh` task, from a fresh clone of `main`.",
        "- Presence only: counts, session ids and titles stay in the private report on the laptop.",
        "",
        *changes,
        *([""] if changes else []),
        "Part of #136.",
        "",
        "<sub>🤖 Opened by a scheduled script on behalf of @Adam-S-Daniel</sub>",
    ]) + "\n"


def status_lines(proc: "subprocess.CompletedProcess[str]") -> list[str]:
    return [ln for ln in (proc.stdout or "").splitlines() if ln.startswith("cloud fetch: ")]


def fetch_status_line(proc: "subprocess.CompletedProcess[str]") -> str:
    """The fetch prints one count-free status line; keep only a known prefix."""
    lines = status_lines(proc)
    if lines:
        return lines[-1][len("cloud fetch: "):]
    return "failed (exit " + str(proc.returncode) + ")"


FETCH_BEHIND = 4  # fetch_cloud_sessions.py: partial too many runs in a row


def refresh(repo: Path, state: Path, runner: Runner, today: str, dry_run: bool,
            fetch_args: Sequence[str] = ()) -> tuple[int, str]:
    """Fetch, collect and open a pull request. A run that otherwise succeeds exits 4
    (``FETCH_BEHIND``) when the fetch says it has fallen behind, and 1 when the
    fetch ended with no status line: it crashed, so it recorded no partial run."""
    py = sys.executable
    cloud = state / "cloud"
    cloud.mkdir(parents=True, exist_ok=True)

    fetch = runner([py, "-I", str(repo / "scripts" / "fetch_cloud_sessions.py"),
                    "--state", str(cloud), *fetch_args], repo)
    fetch_status = fetch_status_line(fetch)
    ok = FETCH_BEHIND if fetch.returncode == FETCH_BEHIND else 0 if status_lines(fetch) else 1

    collect_cmd = [py, "-I", str(repo / "scripts" / "observe_memory.py"),
                   "--public-out", str(repo / PUBLIC_FILES[0]),
                   "--private-out", str(state / "observed-memory-private.jsonl"),
                   "--private-counts-out", str(state / "observed-memory-counts-private.json"),
                   "--update-doc", str(repo / PUBLIC_FILES[1])]
    if (cloud / "sessions_list.jsonl").is_file():
        collect_cmd += ["--cloud-session-list", str(cloud / "sessions_list.jsonl")]
    if (cloud / "transcripts").is_dir():
        collect_cmd += ["--cloud-transcripts", str(cloud / "transcripts")]
    before = presence_keys(repo / PUBLIC_FILES[0])
    collect = runner(collect_cmd, repo)
    if collect.returncode != 0:
        return 1, "memory map refresh: collector failed (exit " + str(collect.returncode) + "); cloud fetch " + fetch_status

    status = runner(["git", "status", "--porcelain", "--", *PUBLIC_FILES], repo)
    if status.returncode != 0:
        return 1, "memory map refresh: git status failed"
    if not status.stdout.strip():
        return ok, "memory map refresh: no change; cloud fetch " + fetch_status
    if dry_run:
        return ok, "memory map refresh: changed (dry run, nothing pushed); cloud fetch " + fetch_status

    open_prs = runner(["gh", "pr", "list", "--state", "open", "--search", "head:" + BRANCH_PREFIX,
                       "--json", "number", "--jq", "length"], repo)
    if open_prs.returncode != 0:
        return 1, "memory map refresh: could not list open pull requests"
    if open_prs.stdout.strip() not in ("", "0"):
        return ok, "memory map refresh: changed, but an earlier refresh pull request is still open; cloud fetch " + fetch_status

    branch = BRANCH_PREFIX + today
    changes = key_changes(before, presence_keys(repo / PUBLIC_FILES[0]))
    steps: list[tuple[str, list[str]]] = [
        ("create the branch", ["git", "checkout", "-q", "-b", branch]),
        ("commit", ["git", "commit", "-q", "-m",
                    "data: weekly observed-memory refresh\n\nPresence only; rerun by the weekly refresh task.",
                    "--", *PUBLIC_FILES]),
        ("push the branch", ["git", "push", "-q", "-u", "origin", "HEAD:refs/heads/" + branch]),
        ("open the pull request", ["gh", "pr", "create", "--base", "main", "--head", branch,
                                   "--title", "Weekly observed-memory refresh " + today,
                                   "--body", pr_body(fetch_status, changes)]),
    ]
    for what, cmd in steps:
        if runner(cmd, repo).returncode != 0:
            return 1, "memory map refresh: could not " + what
    # Labels and the assignee are best effort; the pull request already exists.
    runner(["gh", "pr", "edit", branch, "--add-label", LABEL, "--add-assignee", "Adam-S-Daniel"], repo)
    return ok, "memory map refresh: changed; opened a pull request; cloud fetch " + fetch_status


def main(argv: Sequence[str] | None = None, runner: Runner = run,
         now: Callable[[], datetime] = lambda: datetime.now(timezone.utc)) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--state", required=True,
                        help="private state folder (cloud fetch and private report), outside the repository")
    parser.add_argument("--repo", default=str(Path(__file__).resolve().parent.parent))
    parser.add_argument("--max-sessions", type=int, help="passed to fetch_cloud_sessions.py (default there: no cap)")
    parser.add_argument("--time-budget", type=int,
                        help="seconds the cloud fetch may run; passed to fetch_cloud_sessions.py (default there: 35 minutes)")
    parser.add_argument("--dry-run", action="store_true", help="collect, but commit, push and open nothing")
    args = parser.parse_args(argv)
    repo = Path(args.repo).resolve()
    state = Path(args.state).expanduser().resolve()
    if state == repo or repo in state.parents:
        print("memory map refresh: --state must be outside the repository")
        return 2
    fetch_args: list[str] = []
    if args.max_sessions is not None:
        fetch_args += ["--max-sessions", str(args.max_sessions)]
    if args.time_budget is not None:
        fetch_args += ["--time-budget", str(args.time_budget)]
    rc, line = refresh(repo, state, runner, now().strftime("%Y-%m-%d"), args.dry_run, fetch_args)
    print(line)
    return rc


if __name__ == "__main__":
    sys.exit(main())
