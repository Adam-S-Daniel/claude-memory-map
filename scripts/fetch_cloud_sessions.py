#!/usr/bin/env python3
"""Fetch the account's cloud Claude Code sessions for the observed-memory collector.

Read-only: it sends GET requests to the Claude Code sessions API, the same
reads ai-usage-dashboard's collector makes. No model runs, so it uses no
tokens and no plan allowance.

It writes, under ``--state DIR`` (keep it outside any repository):

* ``sessions_list.jsonl``: one line per listed session, in the shape
  ``observe_memory.py --cloud-session-list`` reads (``id``, ``origin_kind``,
  ``environment_kind``, ``tags``, ``cc_version``, ``created_at``,
  ``updated_at``, ``f.cfg.memory_mode``, ``f.chat_project_id``). It is the
  union of the four listings ai-usage-dashboard makes (the default listing
  leaves out Projects, Cowork and routine sessions), plus the rows of earlier
  runs for sessions the service no longer lists;
* ``transcripts/<id>.jsonl``: everything the API serves about one session, as
  ``observe_memory.py --cloud-transcripts`` reads it. The first line is the
  layout marker ``{"type": "fetch_layout", "version": 2}``. Up to three
  sections follow, each a marker line ``{"type": "fetch_source", "source":
  NAME}`` and then one event payload per line:

  - ``teleport-events``: the session's own transcript (its main thread), with
    the records a local transcript has: ``instructions`` attachments, hook
    attachments, the skills listing, the system prompt snapshot;
  - ``teleport-events-subagents``: the transcripts of the subagents the
    session started (the same endpoint with ``subagents=true``; every record
    in it is a sidechain record with an ``agentId``);
  - ``events``: the session's event stream (``v1/code/sessions/<id>/events``):
    the start-up ``init`` event, hook responses, memory recalls, control
    requests and the environment's own log.

  A section the API does not serve (HTTP 403 or 404) or that has no events is
  left out. Duet's own chat, for one, serves only ``events``. Files written
  before layout 2 held one stream only: the subagent transcripts (no marker)
  or the event stream (after an ``events-fallback`` marker). A run refetches
  them;
* ``fetched.json``: the ``updated_at`` each transcript was fetched at, so a
  later run fetches only sessions that changed. A session whose fetch gave no
  events is never in it, so a later run tries it again;
* ``empty.json``: the ``updated_at`` at which no endpoint last served a
  session (every stream answered 403, 404 or no events). A network, server or
  bad-response failure leaves the session due and makes the run ``partial``.
  Such sessions are tried again only after every session not yet tried at its
  ``updated_at``, so they cannot crowd the others out of a run's time, and
  one left untried does not make the run ``partial``. With no session cap,
  retrying every one of them each run would re-ask for a set that only grows,
  so ``--retry-unserved-every N`` retries them on one run in N (a session
  whose ``updated_at`` changed is due at once, whatever N);
* ``errors.json``: per session, the ``updated_at`` it last failed at and how
  many days it has failed there. From the third it joins
  ``empty.json``'s slow retry cycle and no longer makes a run ``partial``; a
  new ``updated_at`` starts the count again. When several fail in a run, and
  more than are answered, none is set aside and the run stays ``partial``;
* ``runs.json``: how many runs in a row have ended ``partial`` (counted at most
  once a UTC day, so a same-day rerun does not lengthen the streak), the day of
  the last partial run, and how many runs there have been.

A run fetches due transcripts until none is due or ``--time-budget`` seconds
(counted from the start, listing included) are spent; ``--max-sessions``, when
above 0, also caps the count. Due sessions are taken alternately from the
newest and the oldest end, so a session never waits behind newer ones run after
run: every run takes at least half its share from the oldest end. On HTTP 429 it
waits for Retry-After (at most ``--max-wait`` seconds, and never past the time
budget) up to three times, then stops and keeps what it has. The budget is
checked between sessions, so a run can end one session's fetch past it.
A session that no endpoint serves is skipped for this run; the number of
those, by HTTP status, goes to stderr (never an id or title), not to the
status line.

It reads the Claude Code login that already exists (``~/.claude/.credentials.json``
and ``~/.claude.json``) and never refreshes it. Its output is one status line,
with no count, id, title or path (the weekly refresh copies it into a public
pull request); a partial run that follows other partial runs says for how many
runs in a row. A run that a login, rate-limit or other error ends counts as
partial too. Exit codes: 0 done or partial, 4 partial for
``PARTIAL_ALERT_RUNS`` or more runs in a row (the work is still saved; the code
is there so the task-health check flags a fetch that cannot keep up), 2 bad
usage, 3 login missing or expired, 1 any other failure.
"""
from __future__ import annotations

import argparse
import collections
import http.client
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

PAGE_LIMIT = 100
EVENTS_LIMIT = 1000
MAX_RETRIES = 3
LAYOUT_VERSION = 2
# First line of a transcript file; observe_memory.py reads it and the section markers.
LAYOUT_MARKER = json.dumps({"type": "fetch_layout", "version": LAYOUT_VERSION}, sort_keys=True)
# (section name, query after v1/code/sessions/<id>/), in file order.
STREAMS = (
    ("teleport-events", "teleport-events?limit={n}&from_first_event=true"),
    ("teleport-events-subagents", "teleport-events?limit={n}&from_first_event=true&subagents=true"),
    ("events", "events?limit={n}"),
)
# An endpoint that answers one of these does not serve this session; that is not a failure.
UNSERVED_STATUSES = (403, 404)
# Seconds a run may spend listing and fetching. The weekly task stops at 60 minutes
# and the collector and the pull request step still have to run after the fetch.
DEFAULT_TIME_BUDGET = 35 * 60
# A fetch partial this many runs in a row exits 4, which the task-health check reports.
PARTIAL_ALERT_RUNS = 3
# A session that failed this many times at one updated_at is retried like an unserved one.
ERROR_LIMIT = 3
# Sessions no endpoint served at their updated_at are retried on one run in this many.
DEFAULT_RETRY_UNSERVED_EVERY = 4


def section_marker(name: str) -> str:
    return json.dumps({"source": name, "type": "fetch_source"}, sort_keys=True)


# (status, headers, body) for one GET of a path under the API base.
Fetch = Callable[[str], tuple[int, dict[str, str], bytes]]


class LoginError(Exception):
    """The Claude Code login is missing or expired."""


class RateLimited(Exception):
    """The API kept answering 429."""


class ApiError(Exception):
    """Any other failed request. ``status`` is the HTTP status when there was one."""

    def __init__(self, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status


def http_fetcher(api_base: str, token: str, org: str, timeout: int = 30) -> Fetch:
    headers = {
        "Authorization": "Bearer " + token,
        "anthropic-version": "2023-06-01",
        "x-organization-uuid": org,
        "User-Agent": "claude-memory-map-refresh/1",
    }

    def fetch(path: str) -> tuple[int, dict[str, str], bytes]:
        request = urllib.request.Request(api_base.rstrip("/") + "/" + path, headers=headers, method="GET")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 (https base only)
                return response.status, dict(response.headers), response.read()
        except urllib.error.HTTPError as err:
            return err.code, dict(err.headers or {}), b""
        # HTTPException is not an OSError: a response cut off part way raises IncompleteRead.
        except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException) as err:
            raise ApiError("network: " + type(err).__name__) from None

    return fetch


def get_json(fetch: Fetch, path: str, max_wait: int, sleep: Callable[[float], None]) -> dict[str, Any]:
    for _ in range(MAX_RETRIES + 1):
        status, headers, body = fetch(path)
        if status == 429:
            try:
                wait = int(headers.get("Retry-After") or headers.get("retry-after") or 60)
            except ValueError:
                wait = 60
            sleep(min(max(wait, 1), max_wait))
            continue
        if status == 401:
            raise LoginError("login expired")
        if not 200 <= status < 300:
            raise ApiError("http " + str(status), status)
        try:
            data = json.loads(body)
        except ValueError:
            raise ApiError("bad response") from None
        if not isinstance(data, dict):
            raise ApiError("bad response")
        return data
    raise RateLimited("rate limited")


def list_row(session: dict[str, Any]) -> dict[str, Any]:
    config = session.get("config") if isinstance(session.get("config"), dict) else {}
    meta = session.get("external_metadata") if isinstance(session.get("external_metadata"), dict) else {}
    row = {
        "id": session.get("id"),
        "origin_kind": config.get("origin"),
        "environment_kind": session.get("environment_kind"),
        "tags": session.get("tags") if isinstance(session.get("tags"), list) else [],
        "cc_version": meta.get("container_cc_version"),
        "created_at": session.get("created_at"),
        "updated_at": session.get("updated_at"),
    }
    if config.get("memory_mode") is not None:
        row["f.cfg.memory_mode"] = config["memory_mode"]
    if session.get("chat_project_id"):
        row["f.chat_project_id"] = session["chat_project_id"]
    return row


# The default listing leaves out Projects, Cowork and routine sessions; these are
# the four queries ai-usage-dashboard's Get-CloudSessionList (collector/Timeline.psm1) makes.
LIST_QUERIES = (
    "limit={n}",
    "limit={n}&tags=hearth-thread&tags=cowork-local&tags=cowork-remote",
    "limit={n}&tags=hearth-overview",
    "limit={n}&only_trigger_sessions=true",
)


def list_sessions(fetch: Fetch, max_wait: int, sleep: Callable[[float], None]) -> list[dict[str, Any]]:
    rows: dict[str, dict[str, Any]] = {}
    for query in LIST_QUERIES:
        cursor = ""
        while True:
            path = "v1/code/sessions?" + query.format(n=PAGE_LIMIT)
            if cursor:
                path += "&cursor=" + urllib.parse.quote(cursor, safe="")
            page = get_json(fetch, path, max_wait, sleep)
            for session in page.get("data") or []:
                if isinstance(session, dict) and isinstance(session.get("id"), str):
                    rows.setdefault(session["id"], list_row(session))
            cursor = page.get("next_cursor") if isinstance(page.get("next_cursor"), str) else ""
            if not cursor or not page.get("data"):
                break
    return list(rows.values())


def previous_rows(path: Path) -> list[dict[str, Any]]:
    """Rows of an earlier list, kept for sessions the service no longer lists."""
    rows: list[dict[str, Any]] = []
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return rows
    for line in text.splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict) and isinstance(row.get("id"), str):
            rows.append(row)
    return rows


def fetch_events(fetch: Fetch, base: str, max_wait: int, sleep: Callable[[float], None]) -> list[str]:
    """Every event payload of one paged events endpoint, one JSON line each."""
    lines: list[str] = []
    cursor = ""
    while True:
        path = base + ("&cursor=" + urllib.parse.quote(cursor, safe="") if cursor else "")
        page = get_json(fetch, path, max_wait, sleep)
        for event in page.get("data") or []:
            payload = event.get("payload") if isinstance(event, dict) else None
            if isinstance(payload, dict):
                lines.append(json.dumps(payload, sort_keys=True))
        cursor = page.get("next_cursor") if isinstance(page.get("next_cursor"), str) else ""
        if not cursor or not page.get("data"):
            return lines


def fetch_transcript(fetch: Fetch, session_id: str, max_wait: int,
                     sleep: Callable[[float], None]) -> tuple[list[str], str]:
    """A session's transcript file lines, and why there are none when there are none.

    Every stream in ``STREAMS`` is read: the session's own transcript, its
    subagents' transcripts and its event stream. Each stream with events
    becomes a section (a marker line, then its lines) after the layout marker.
    A 403 or 404 means the endpoint does not serve this session; any other
    failure raises ``ApiError``, so the session is tried again later rather
    than saved without a stream it has. With no section at all the list is
    empty and the reason is the last such status, or ``no events``.
    """
    quoted = "v1/code/sessions/" + urllib.parse.quote(session_id, safe="") + "/"
    out: list[str] = []
    reason = "no events"
    for name, query in STREAMS:
        try:
            lines = fetch_events(fetch, quoted + query.format(n=EVENTS_LIMIT), max_wait, sleep)
        except ApiError as err:
            if err.status not in UNSERVED_STATUSES:
                raise
            reason = "http " + str(err.status)
            continue
        if lines:
            out += [section_marker(name)] + lines
    return ([LAYOUT_MARKER] + out if out else []), reason


def write_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)


def read_ledger(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def requeue_old_layout(state: Path, fetched: dict[str, Any]) -> bool:
    """Drop from ``fetched`` every session whose saved transcript is not in the current layout.

    Earlier versions saved one stream per session (its subagents' transcripts,
    or its event stream) and never the session's own transcript, and the
    earliest marked a session fetched with an empty file. Such a session is
    read again. Returns whether anything changed.
    """
    changed = False
    for session_id in list(fetched):
        try:
            with (state / "transcripts" / (session_id + ".jsonl")).open(encoding="utf-8") as handle:
                current = handle.readline().rstrip("\n") == LAYOUT_MARKER
        except (OSError, ValueError):
            current = True  # no file to judge: leave the ledger entry alone
        if not current:
            del fetched[session_id]
            changed = True
    return changed


def fetch_order(due: list[dict[str, Any]], unserved: set[str]) -> list[dict[str, Any]]:
    """The order to fetch ``due`` (newest first) in: alternately its newest and its oldest.

    Taking from both ends means the oldest due session is always among the first
    two fetched, so newer sessions arriving every week cannot keep an old one
    waiting for ever. Sessions in ``unserved`` (no endpoint served them at this
    ``updated_at``) go last, in the same newest-first order.
    """
    fresh = [r for r in due if r["id"] not in unserved]
    out: list[dict[str, Any]] = []
    lo, hi = 0, len(fresh) - 1
    while lo <= hi:
        out.append(fresh[lo])
        lo += 1
        if lo <= hi:
            out.append(fresh[hi])
            hi -= 1
    return out + [r for r in due if r["id"] in unserved]


def utc_day() -> str:
    return time.strftime("%Y-%m-%d", time.gmtime())


def _count(runs: dict[str, Any], key: str) -> int:
    value = runs.get(key)
    return value if isinstance(value, int) and value >= 0 else 0


def partial_streak(state: Path) -> int:
    """How many runs in a row, up to the last one, ended partial (at most one a day)."""
    return _count(read_ledger(state / "runs.json"), "partial_in_a_row")


def run_number(state: Path) -> int:
    """How many runs have been recorded before this one."""
    return _count(read_ledger(state / "runs.json"), "runs")


def record_run(state: Path, partial: bool, day: str) -> int:
    """Count this run into ``runs.json`` and return the partial streak it leaves.

    A partial run on the same UTC day as the last partial run leaves the streak
    as it was, so a rerun (by hand, or a scheduler restart) does not make a
    streak of runs out of one day.
    """
    runs = read_ledger(state / "runs.json")
    streak = _count(runs, "partial_in_a_row")
    last_day = runs.get("last_partial_day")
    if not partial:
        streak, last_day = 0, None
    elif last_day != day or streak == 0:
        streak, last_day = streak + 1, day
    write_atomic(state / "runs.json", json.dumps(
        {"partial_in_a_row": streak, "last_partial_day": last_day, "runs": _count(runs, "runs") + 1},
        sort_keys=True))
    return streak


def refresh(state: Path, fetch: Fetch, max_sessions: int, max_wait: int,
            sleep: Callable[[float], None] = time.sleep,
            report: Callable[[str], None] = lambda line: print(line, file=sys.stderr),
            time_budget: float | None = None,
            clock: Callable[[], float] = time.monotonic,
            retry_unserved_every: int = 1,
            day: Callable[[], str] | None = None) -> str:
    """Update the list and the changed transcripts. Returns a status word.

    It stops fetching once ``time_budget`` seconds have passed since it started
    (``None``: no limit) or ``max_sessions`` transcripts are fetched (0: no cap).
    Sessions no endpoint served at their current ``updated_at`` are retried
    only on one run in ``retry_unserved_every``.
    ``report`` gets one count-only line about sessions it could not fetch.
    """
    deadline = None if time_budget is None else clock() + time_budget

    def pause(seconds: float) -> None:
        """A 429 wait that never runs past the time budget."""
        sleep(seconds if deadline is None else max(0.0, min(seconds, deadline - clock())))

    rows = list_sessions(fetch, max_wait, pause)
    listed = {r["id"] for r in rows}
    kept = [r for r in previous_rows(state / "sessions_list.jsonl") if r["id"] not in listed]
    write_atomic(state / "sessions_list.jsonl",
                 "".join(json.dumps(r, sort_keys=True) + "\n" for r in rows + kept))
    fetched_path = state / "fetched.json"
    empty_path = state / "empty.json"
    failures_path = state / "errors.json"
    fetched = read_ledger(fetched_path)
    empty = read_ledger(empty_path)
    failures = read_ledger(failures_path)
    if requeue_old_layout(state, fetched):
        write_atomic(fetched_path, json.dumps(fetched, sort_keys=True))
    due = [r for r in rows if fetched.get(r["id"]) != r.get("updated_at")]
    due.sort(key=lambda r: str(r.get("updated_at") or ""), reverse=True)
    # Never-tried sessions first, alternately newest and oldest; then the ones that were empty at this updated_at.
    unserved = {r["id"] for r in due if r["id"] in empty and empty[r["id"]] == r.get("updated_at")}
    if retry_unserved_every > 1 and run_number(state) % retry_unserved_every:
        due = [r for r in due if r["id"] not in unserved]  # not their run to be retried
    due = fetch_order(due, unserved)
    status = "complete"
    failed: collections.Counter[str] = collections.Counter()
    done = 0
    answered = 0
    today = (day or utc_day)()
    errored: dict[str, int] = {}  # session id -> runs in a row that ended in an error
    # Report even when a login or rate-limit error ends the run early.
    try:
        for row in due:
            if (max_sessions > 0 and done >= max_sessions) or (deadline is not None and clock() >= deadline):
                # Sessions already unserved at this updated_at do not make the run partial:
                # some never will be served, and the status would never read complete.
                if any(r["id"] not in unserved for r in due[done:]):
                    status = "partial (time budget)" if max_sessions <= 0 or done < max_sessions \
                        else "partial (more next run)"
                break
            done += 1
            try:
                lines, reason = fetch_transcript(fetch, row["id"], max_wait, pause)
            except RateLimited:
                status = "partial (rate limited)"
                break
            except ApiError as err:
                # A network, server or bad-response failure says nothing about whether the
                # session is served: it stays due (not in empty.json) and the run is partial.
                failed["http " + str(err.status) if err.status else "other error"] += 1
                before = failures.get(row["id"])
                same = bool(before) and before[0] == row.get("updated_at")
                # Counted once a day, as the streak is, so same-day reruns in a short fault do not add up.
                count = (before[1] + (before[2] != today) if same else 1)
                failures[row["id"]] = [row.get("updated_at"), count, today]
                write_atomic(failures_path, json.dumps(failures, sort_keys=True))
                errored[row["id"]] = count
                continue
            answered += 1
            if not lines:
                failed[reason] += 1
                empty[row["id"]] = row.get("updated_at")
                write_atomic(empty_path, json.dumps(empty, sort_keys=True))
                continue
            write_atomic(state / "transcripts" / (row["id"] + ".jsonl"), "".join(line + "\n" for line in lines))
            fetched[row["id"]] = row.get("updated_at")
            write_atomic(fetched_path, json.dumps(fetched, sort_keys=True))
            if empty.pop(row["id"], None) is not None:
                write_atomic(empty_path, json.dumps(empty, sort_keys=True))
            if failures.pop(row["id"], None) is not None:
                write_atomic(failures_path, json.dumps(failures, sort_keys=True))
    finally:
        if failed:
            report("cloud fetch: not fetched this run: "
                   + ", ".join(k + " " + str(v) for k, v in sorted(failed.items())))
    # A session that keeps failing would keep every run partial, so from ERROR_LIMIT it waits like an
    # unserved one. When several fail, and more than are answered, the fault is not theirs: none is set aside.
    outage = len(errored) > 1 and len(errored) > answered
    parked = set() if outage else {i for i, count in errored.items() if count >= ERROR_LIMIT}
    if parked:
        empty.update({r["id"]: r.get("updated_at") for r in due if r["id"] in parked})
        write_atomic(empty_path, json.dumps(empty, sort_keys=True))
    if len(errored) > len(parked) and status == "complete":
        status = "partial (errors)"
    streak = record_run(state, status != "complete", today)
    if streak > 1:
        status += ", " + str(streak) + " runs in a row"
    return status


def read_login(credentials: Path, claude_json: Path, now_ms: int) -> tuple[str, str]:
    try:
        cred = json.loads(credentials.read_text(encoding="utf-8"))
        account = json.loads(claude_json.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise LoginError("no login") from None
    oauth = cred.get("claudeAiOauth") if isinstance(cred, dict) else None
    token = oauth.get("accessToken") if isinstance(oauth, dict) else None
    org = (account.get("oauthAccount") or {}).get("organizationUuid") if isinstance(account, dict) else None
    if not isinstance(token, str) or not token or not isinstance(org, str) or not org:
        raise LoginError("no login")
    if any(c in token + org for c in "\r\n"):
        raise LoginError("no login")
    expires = oauth.get("expiresAt")
    if isinstance(expires, (int, float)) and expires <= now_ms:
        raise LoginError("login expired")
    return token, org


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--state", required=True, help="folder for the list, transcripts and fetch state")
    parser.add_argument("--max-sessions", type=int, default=0, help="most transcripts a run fetches; 0: no cap")
    parser.add_argument("--time-budget", type=int, default=DEFAULT_TIME_BUDGET,
                        help="seconds a run may spend listing and fetching")
    parser.add_argument("--retry-unserved-every", type=int, default=DEFAULT_RETRY_UNSERVED_EVERY,
                        help="retry sessions no endpoint served on one run in this many")
    parser.add_argument("--max-wait", type=int, default=300, help="longest wait on one 429, in seconds")
    parser.add_argument("--api-base", default="https://api.anthropic.com")
    parser.add_argument("--credentials", default=str(Path.home() / ".claude" / ".credentials.json"))
    parser.add_argument("--claude-json", default=str(Path.home() / ".claude.json"))
    args = parser.parse_args(argv)
    if not args.api_base.startswith("https://"):
        print("cloud fetch: --api-base must be https")
        return 2
    state = Path(args.state)

    def failed_run(line: str, code: int) -> int:
        """A run that ended on an error fetched nothing more: it counts as partial, so a
        login that keeps expiring reaches exit 4 like any other fetch that falls behind."""
        state.mkdir(parents=True, exist_ok=True)
        streak = record_run(state, True, utc_day())
        print("cloud fetch: " + line + (", " + str(streak) + " runs in a row" if streak > 1 else ""))
        return 4 if streak >= PARTIAL_ALERT_RUNS else code

    try:
        token, org = read_login(Path(args.credentials), Path(args.claude_json), int(time.time() * 1000))
        status = refresh(state, http_fetcher(args.api_base, token, org), args.max_sessions, args.max_wait,
                         time_budget=args.time_budget, retry_unserved_every=args.retry_unserved_every)
    except LoginError as err:
        return failed_run(str(err), 3)
    except RateLimited:
        return failed_run("rate limited while listing sessions", 1)
    except ApiError as err:
        return failed_run(str(err), 1)
    print("cloud fetch: " + status)
    return 4 if partial_streak(state) >= PARTIAL_ALERT_RUNS else 0


if __name__ == "__main__":
    sys.exit(main())
