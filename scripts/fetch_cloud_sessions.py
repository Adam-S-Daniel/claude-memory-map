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
* ``transcripts/<id>.jsonl``: a session's transcript rows (the payloads of its
  ``teleport-events``), which ``observe_memory.py --cloud-transcripts`` reads.
  Sessions on the ``ccs`` runtime (Claude Duet's threads and routines) answer
  ``teleport-events`` with 403 or with no events; for those, and for any other
  session that does, the rows come from ``v1/code/sessions/<id>/events``
  instead, and the file's first line is the marker
  ``{"type": "fetch_source", "source": "events-fallback"}``. That endpoint
  carries no attachment or hook records, so a reader must treat their absence
  in such a file as missing, not as not having happened;
* ``fetched.json``: the ``updated_at`` each transcript was fetched at, so a
  later run fetches only sessions that changed. A session whose fetch gave no
  events is never in it, so a later run tries it again;
* ``empty.json``: the ``updated_at`` at which neither endpoint last served a
  session (no events, or an HTTP error other than a login or rate-limit one).
  Such sessions are tried again only after every session not yet tried at its
  ``updated_at``, so they cannot crowd the others out of ``--max-sessions``,
  and one left untried does not make the run ``partial``.

At most ``--max-sessions`` transcripts are fetched per run, newest first; the
rest wait for the next run. On HTTP 429 it waits for Retry-After (at most
``--max-wait`` seconds) up to three times, then stops and keeps what it has.
A session that neither endpoint serves is skipped for this run; the number of
those, by HTTP status, goes to stderr (never an id or title), not to the
status line.

It reads the Claude Code login that already exists (``~/.claude/.credentials.json``
and ``~/.claude.json``) and never refreshes it. Its output is one status line,
with no count, id, title or path (the weekly refresh copies it into a public
pull request). Exit codes: 0 done or partial, 2 bad usage,
3 login missing or expired, 1 any other failure.
"""
from __future__ import annotations

import argparse
import collections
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
FALLBACK_SOURCE = "events-fallback"
# First line of a transcript fetched from the fallback endpoint; observe_memory.py reads it.
FALLBACK_MARKER = json.dumps({"source": FALLBACK_SOURCE, "type": "fetch_source"}, sort_keys=True)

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
        except (urllib.error.URLError, TimeoutError, OSError) as err:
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
    """A session's transcript lines and the endpoint they came from.

    ``teleport-events`` first. When it answers 403 or has no events (the ``ccs``
    runtime does both), ``events`` instead, whose lines start with the
    fallback marker. Either endpoint's other failures raise ``ApiError``; an
    empty list means neither had an event.
    """
    quoted = "v1/code/sessions/" + urllib.parse.quote(session_id, safe="")
    try:
        lines = fetch_events(fetch, quoted + "/teleport-events?limit=" + str(EVENTS_LIMIT)
                             + "&from_first_event=true&subagents=true", max_wait, sleep)
    except ApiError as err:
        if err.status != 403:
            raise
        lines = []
    if lines:
        return lines, "teleport-events"
    lines = fetch_events(fetch, quoted + "/events?limit=" + str(EVENTS_LIMIT), max_wait, sleep)
    return ([FALLBACK_MARKER] + lines if lines else []), FALLBACK_SOURCE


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


def requeue_empty(state: Path, fetched: dict[str, Any]) -> bool:
    """Drop from ``fetched`` every session whose saved transcript is empty.

    Earlier versions marked a session fetched even when ``teleport-events`` gave
    no events, so it was never read again. Returns whether anything changed.
    """
    changed = False
    for session_id in list(fetched):
        try:
            empty = (state / "transcripts" / (session_id + ".jsonl")).stat().st_size == 0
        except (OSError, ValueError):
            empty = False
        if empty:
            del fetched[session_id]
            changed = True
    return changed


def refresh(state: Path, fetch: Fetch, max_sessions: int, max_wait: int,
            sleep: Callable[[float], None] = time.sleep,
            report: Callable[[str], None] = lambda line: print(line, file=sys.stderr)) -> str:
    """Update the list and up to ``max_sessions`` changed transcripts. Returns a status word.

    ``report`` gets one count-only line about sessions it could not fetch.
    """
    rows = list_sessions(fetch, max_wait, sleep)
    listed = {r["id"] for r in rows}
    kept = [r for r in previous_rows(state / "sessions_list.jsonl") if r["id"] not in listed]
    write_atomic(state / "sessions_list.jsonl",
                 "".join(json.dumps(r, sort_keys=True) + "\n" for r in rows + kept))
    fetched_path = state / "fetched.json"
    empty_path = state / "empty.json"
    fetched = read_ledger(fetched_path)
    empty = read_ledger(empty_path)
    if requeue_empty(state, fetched):
        write_atomic(fetched_path, json.dumps(fetched, sort_keys=True))
    due = [r for r in rows if fetched.get(r["id"]) != r.get("updated_at")]
    due.sort(key=lambda r: str(r.get("updated_at") or ""), reverse=True)
    # Stable: never-tried sessions first, newest first; then the ones that were empty at this updated_at.
    unserved = {r["id"] for r in due if r["id"] in empty and empty[r["id"]] == r.get("updated_at")}
    due.sort(key=lambda r: r["id"] in unserved)
    status = "complete"
    failed: collections.Counter[str] = collections.Counter()
    # Report even when a login or rate-limit error ends the run early.
    try:
        for row in due[:max_sessions]:
            try:
                lines, _source = fetch_transcript(fetch, row["id"], max_wait, sleep)
            except RateLimited:
                status = "partial (rate limited)"
                break
            except ApiError as err:
                failed["http " + str(err.status) if err.status else "other error"] += 1
                empty[row["id"]] = row.get("updated_at")
                write_atomic(empty_path, json.dumps(empty, sort_keys=True))
                continue
            if not lines:
                failed["no events"] += 1
                empty[row["id"]] = row.get("updated_at")
                write_atomic(empty_path, json.dumps(empty, sort_keys=True))
                continue
            write_atomic(state / "transcripts" / (row["id"] + ".jsonl"), "".join(line + "\n" for line in lines))
            fetched[row["id"]] = row.get("updated_at")
            write_atomic(fetched_path, json.dumps(fetched, sort_keys=True))
            if empty.pop(row["id"], None) is not None:
                write_atomic(empty_path, json.dumps(empty, sort_keys=True))
        else:
            # Sessions already unserved at this updated_at do not make the run partial:
            # some never will be served, and the status would never read complete.
            if any(r["id"] not in unserved for r in due[max_sessions:]):
                status = "partial (more next run)"
    finally:
        if failed:
            report("cloud fetch: not fetched this run: "
                   + ", ".join(k + " " + str(v) for k, v in sorted(failed.items())))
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
    parser.add_argument("--max-sessions", type=int, default=400)
    parser.add_argument("--max-wait", type=int, default=300, help="longest wait on one 429, in seconds")
    parser.add_argument("--api-base", default="https://api.anthropic.com")
    parser.add_argument("--credentials", default=str(Path.home() / ".claude" / ".credentials.json"))
    parser.add_argument("--claude-json", default=str(Path.home() / ".claude.json"))
    args = parser.parse_args(argv)
    if not args.api_base.startswith("https://"):
        print("cloud fetch: --api-base must be https")
        return 2
    try:
        token, org = read_login(Path(args.credentials), Path(args.claude_json), int(time.time() * 1000))
        status = refresh(Path(args.state), http_fetcher(args.api_base, token, org), args.max_sessions, args.max_wait)
    except LoginError as err:
        print("cloud fetch: " + str(err))
        return 3
    except RateLimited:
        print("cloud fetch: rate limited while listing sessions")
        return 1
    except ApiError as err:
        print("cloud fetch: " + str(err))
        return 1
    print("cloud fetch: " + status)
    return 0


if __name__ == "__main__":
    sys.exit(main())
