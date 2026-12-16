"""Unit tests for scripts/fetch_cloud_sessions.py. No network: a fake fetch
stands in for the API. Run with:

    python3 -m unittest discover -s tests -p 'test_*.py' -v
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import fetch_cloud_sessions as fc  # noqa: E402


def session(sid: str, updated: str, **extra: Any) -> dict[str, Any]:
    row = {"id": sid, "updated_at": updated, "created_at": "2026-12-01T00:00:00Z", "environment_kind": "anthropic_cloud",
           "tags": ["hearth-thread"], "config": {"origin": "claude-in-hearth"},
           "external_metadata": {"container_cc_version": "2.1.300"}, "title": "secret title"}
    row.update(extra)
    return row


class FakeApi:
    def __init__(self, sessions: list[dict[str, Any]], throttle: int = 0) -> None:
        self.sessions = sessions
        self.throttle = throttle
        self.calls: list[str] = []

    def __call__(self, path: str) -> tuple[int, dict[str, str], bytes]:
        self.calls.append(path)
        if self.throttle:
            self.throttle -= 1
            return 429, {"Retry-After": "7"}, b""
        if path.startswith("v1/code/sessions?"):
            if "cursor=" not in path:
                return 200, {}, json.dumps({"data": self.sessions[:1], "next_cursor": "c2"}).encode()
            return 200, {}, json.dumps({"data": self.sessions[1:], "next_cursor": None}).encode()
        sid = path.split("/")[3]
        events = [{"payload": {"type": "user", "sessionId": sid, "message": {"content": "hi"}}}]
        return 200, {}, json.dumps({"data": events, "next_cursor": None}).encode()


class DuetApi(FakeApi):
    """``teleport`` answers teleport-events per session: an HTTP status, or "empty" for a 200 with no events.
    ``events`` does the same for the fallback endpoint; a session missing from it gets one event."""

    def __init__(self, sessions: list[dict[str, Any]], teleport: dict[str, Any], events: dict[str, Any]) -> None:
        super().__init__(sessions)
        self.teleport = teleport
        self.events = events

    def __call__(self, path: str) -> tuple[int, dict[str, str], bytes]:
        if path.startswith("v1/code/sessions?"):
            return super().__call__(path)
        self.calls.append(path)
        sid, endpoint = path.split("/")[3], path.split("/")[4].split("?")[0]
        answer = (self.teleport if endpoint == "teleport-events" else self.events).get(sid)
        if answer == "empty":
            return 200, {}, b'{"data": []}'
        if isinstance(answer, int):
            return answer, {}, b""
        event = {"event_type": "system", "payload": {"type": "system", "subtype": "init", "cwd": "", "from": endpoint}}
        return 200, {}, json.dumps({"data": [event], "next_cursor": None}).encode()


def run(api: Any, state: Path, max_sessions: int = 10) -> tuple[str, list[str]]:
    reports: list[str] = []
    status = fc.refresh(state, api, max_sessions=max_sessions, max_wait=1, sleep=lambda _s: None, report=reports.append)
    return status, reports


def transcript(state: Path, sid: str) -> list[dict[str, Any]]:
    return [json.loads(line) for line in (state / "transcripts" / (sid + ".jsonl")).read_text().splitlines()]


class DuetFallback(unittest.TestCase):
    def test_a_403_falls_back_to_events_and_marks_the_source(self) -> None:
        api = DuetApi([session("cse_ccs", "t1", environment_kind="ccs")], teleport={"cse_ccs": 403}, events={})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            self.assertEqual(run(api, state), ("complete", []))
            rows = transcript(state, "cse_ccs")
            self.assertEqual(rows[0], {"type": "fetch_source", "source": "events-fallback"})
            self.assertEqual(rows[1]["from"], "events")
            self.assertEqual(json.loads((state / "fetched.json").read_text()), {"cse_ccs": "t1"})
        self.assertTrue(any("/events?" in c for c in api.calls))

    def test_an_empty_200_falls_back_to_events(self) -> None:
        api = DuetApi([session("cse_ccs", "t1")], teleport={"cse_ccs": "empty"}, events={})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            self.assertEqual(run(api, state), ("complete", []))
            self.assertEqual([r.get("source") or r.get("from") for r in transcript(state, "cse_ccs")],
                             ["events-fallback", "events"])

    def test_teleport_events_with_events_is_used_as_is(self) -> None:
        api = DuetApi([session("cse_a", "t1")], teleport={}, events={"cse_a": 500})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            self.assertEqual(run(api, state), ("complete", []))
            self.assertEqual([r["from"] for r in transcript(state, "cse_a")], ["teleport-events"])
        self.assertFalse(any("/events?" in c for c in api.calls))

    def test_a_teleport_error_other_than_403_does_not_fall_back(self) -> None:
        api = DuetApi([session("cse_a", "t1")], teleport={"cse_a": 500}, events={})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            self.assertEqual(run(api, state), ("complete", ["cloud fetch: not fetched this run: http 500 1"]))
            self.assertFalse((state / "fetched.json").exists())
        self.assertFalse(any("/events?" in c for c in api.calls))

    def test_both_failing_is_not_marked_fetched_and_is_counted_by_status(self) -> None:
        api = DuetApi([session("cse_x", "t1"), session("cse_y", "t2"), session("cse_z", "t3")],
                      teleport={"cse_x": 403, "cse_y": 403, "cse_z": 403},
                      events={"cse_x": 403, "cse_y": 404, "cse_z": 403})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            status, reports = run(api, state)
            self.assertEqual(status, "complete")
            self.assertEqual(reports, ["cloud fetch: not fetched this run: http 403 2, http 404 1"])
            self.assertFalse((state / "fetched.json").exists())
            self.assertFalse((state / "transcripts").exists())
            api.calls.clear()
            run(api, state)
        self.assertEqual(sum("teleport-events" in c for c in api.calls), 3)

    def test_the_count_is_reported_when_a_login_error_ends_the_run(self) -> None:
        api = DuetApi([session("cse_b", "t2"), session("cse_a", "t1")],
                      teleport={"cse_b": 403, "cse_a": 401}, events={"cse_b": 404})
        reports: list[str] = []
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(fc.LoginError):
            fc.refresh(Path(tmp), api, max_sessions=10, max_wait=1, sleep=lambda _s: None, report=reports.append)
        self.assertEqual(reports, ["cloud fetch: not fetched this run: http 404 1"])

    def test_no_events_from_either_is_not_marked_fetched_and_goes_last(self) -> None:
        api = DuetApi([session("cse_new", "t1"), session("cse_none", "t2")],
                      teleport={"cse_new": 403, "cse_none": "empty"}, events={"cse_new": 403, "cse_none": "empty"})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            self.assertEqual(run(api, state, max_sessions=1),
                             ("partial (more next run)", ["cloud fetch: not fetched this run: no events 1"]))
            self.assertFalse((state / "transcripts" / "cse_none.jsonl").exists())
            self.assertFalse((state / "fetched.json").exists())
            self.assertEqual(json.loads((state / "empty.json").read_text()), {"cse_none": "t2"})
            # The newer session was empty last run, so the one never tried comes first now.
            api.calls.clear()
            run(api, state, max_sessions=1)
            self.assertEqual({c.split("/")[3] for c in api.calls if not c.startswith("v1/code/sessions?")}, {"cse_new"})
            # Once it has events, it is fetched and leaves the ledger; the one that
            # answers 403 on both endpoints stays in it.
            api.teleport["cse_none"] = None
            run(api, state)
            self.assertEqual(json.loads((state / "empty.json").read_text()), {"cse_new": "t1"})
            self.assertEqual(json.loads((state / "fetched.json").read_text()), {"cse_none": "t2"})

    def test_unserved_sessions_go_last_and_do_not_keep_the_run_partial(self) -> None:
        # Two sessions no endpoint serves (no events; 403 then 404) and one that has events.
        api = DuetApi([session("cse_none", "t3"), session("cse_gone", "t2"), session("cse_ok", "t1")],
                      teleport={"cse_none": "empty", "cse_gone": 403}, events={"cse_none": "empty", "cse_gone": 404})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            # First run: newest first, so the session with events waits for the next run.
            self.assertEqual(run(api, state, max_sessions=2)[0], "partial (more next run)")
            self.assertEqual(json.loads((state / "empty.json").read_text()), {"cse_none": "t3", "cse_gone": "t2"})
            # Second run: the never-fetched session comes first, and the unserved one
            # left over does not make the run partial.
            api.calls.clear()
            self.assertEqual(run(api, state, max_sessions=2)[0], "complete")
            tried = [c.split("/")[3] for c in api.calls if "teleport-events" in c]
            self.assertEqual(tried[0], "cse_ok")
            self.assertEqual(json.loads((state / "fetched.json").read_text()), {"cse_ok": "t1"})
            # A new updated_at makes an unserved session due again, ahead of the rest.
            api.sessions[0]["updated_at"] = "t4"
            api.teleport["cse_none"] = None
            api.calls.clear()
            self.assertEqual(run(api, state, max_sessions=1)[0], "complete")
            self.assertEqual(json.loads((state / "fetched.json").read_text()), {"cse_ok": "t1", "cse_none": "t4"})
            self.assertEqual(json.loads((state / "empty.json").read_text()), {"cse_gone": "t2"})

    def test_a_saved_empty_transcript_is_requeued_and_refetched(self) -> None:
        api = DuetApi([session("cse_empty", "t1", environment_kind="ccs"), session("cse_full", "t2")],
                      teleport={"cse_empty": "empty"}, events={})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            (state / "transcripts").mkdir()
            (state / "transcripts" / "cse_empty.jsonl").write_text("")
            (state / "transcripts" / "cse_full.jsonl").write_text('{"type": "user"}\n')
            (state / "fetched.json").write_text(json.dumps({"cse_empty": "t1", "cse_full": "t2"}))
            self.assertEqual(run(api, state), ("complete", []))
            self.assertEqual(transcript(state, "cse_empty")[0]["source"], "events-fallback")
            self.assertEqual(json.loads((state / "fetched.json").read_text()), {"cse_empty": "t1", "cse_full": "t2"})
        fetched_ids = {c.split("/")[3] for c in api.calls if not c.startswith("v1/code/sessions?")}
        self.assertEqual(fetched_ids, {"cse_empty"})


class Refresh(unittest.TestCase):
    def test_list_pages_transcripts_and_incremental_runs(self) -> None:
        api = FakeApi([session("cse_a", "t1", config={"origin": "ios", "memory_mode": "MEMORY_MODE_ENABLED"},
                               chat_project_id="p"), session("cse_b", "t2")])
        waits: list[float] = []
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            self.assertEqual(fc.refresh(state, api, max_sessions=10, max_wait=60, sleep=waits.append), "complete")
            rows = [json.loads(line) for line in (state / "sessions_list.jsonl").read_text().splitlines()]
            self.assertEqual([r["id"] for r in rows], ["cse_a", "cse_b"])
            self.assertEqual((rows[0]["origin_kind"], rows[0]["f.cfg.memory_mode"], rows[0]["f.chat_project_id"]),
                             ("ios", "MEMORY_MODE_ENABLED", "p"))
            self.assertNotIn("title", rows[0])
            self.assertEqual(sorted(p.name for p in (state / "transcripts").iterdir()), ["cse_a.jsonl", "cse_b.jsonl"])
            api.calls.clear()
            self.assertEqual(fc.refresh(state, api, max_sessions=10, max_wait=60, sleep=waits.append), "complete")
            self.assertFalse(any("teleport-events" in c for c in api.calls), api.calls)
        self.assertEqual(waits, [])

    def test_four_listings_and_earlier_rows_kept(self) -> None:
        api = FakeApi([session("cse_a", "t1")])
        trigger = session("cse_r", "t3", config={"origin": "fire_routine"}, tags=[])
        real = api.__call__

        def fetch(path: str) -> tuple[int, dict[str, str], bytes]:
            if "only_trigger_sessions=true" in path:
                api.calls.append(path)
                return 200, {}, json.dumps({"data": [trigger], "next_cursor": None}).encode()
            return real(path)

        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            (state / "sessions_list.jsonl").write_text(json.dumps({"id": "cse_old", "origin_kind": "ios"}) + "\n")
            fc.refresh(state, fetch, max_sessions=10, max_wait=1, sleep=lambda _s: None)
            ids = [json.loads(line)["id"] for line in (state / "sessions_list.jsonl").read_text().splitlines()]
        self.assertEqual(ids, ["cse_a", "cse_r", "cse_old"])
        lists = [c for c in api.calls if c.startswith("v1/code/sessions?") and "cursor=" not in c]
        self.assertEqual(len(lists), 4)
        self.assertTrue(any("tags=hearth-overview" in c for c in lists))

    def test_a_429_waits_then_continues(self) -> None:
        api = FakeApi([session("cse_a", "t1")], throttle=2)
        waits: list[float] = []
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(fc.refresh(Path(tmp), api, max_sessions=10, max_wait=5, sleep=waits.append), "complete")
        self.assertEqual(waits, [5, 5])

    def test_steady_429_stops_the_run(self) -> None:
        api = FakeApi([session("cse_a", "t1")], throttle=99)
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(fc.RateLimited):
            fc.refresh(Path(tmp), api, max_sessions=10, max_wait=1, sleep=lambda _s: None)

    def test_max_sessions_leaves_the_rest_for_next_run(self) -> None:
        api = FakeApi([session("cse_a", "t1"), session("cse_b", "t2")])
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(fc.refresh(Path(tmp), api, max_sessions=1, max_wait=1, sleep=lambda _s: None),
                             "partial (more next run)")
            self.assertEqual([p.name for p in (Path(tmp) / "transcripts").iterdir()], ["cse_b.jsonl"])

    def test_a_401_is_a_login_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(fc.LoginError):
            fc.refresh(Path(tmp), lambda _p: (401, {}, b""), 1, 1, lambda _s: None)

    def test_an_expired_login_is_refused_before_any_request(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cred, acct = Path(tmp) / "c.json", Path(tmp) / "a.json"
            cred.write_text(json.dumps({"claudeAiOauth": {"accessToken": "tok", "expiresAt": 1000}}))
            acct.write_text(json.dumps({"oauthAccount": {"organizationUuid": "org"}}))
            with self.assertRaises(fc.LoginError):
                fc.read_login(cred, acct, now_ms=2000)
            self.assertEqual(fc.read_login(cred, acct, now_ms=500), ("tok", "org"))

    def test_main_refuses_a_plain_http_base(self) -> None:
        self.assertEqual(fc.main(["--state", "/nonexistent", "--api-base", "http://example.com"]), 2)


if __name__ == "__main__":
    unittest.main()
