"""Unit tests for scripts/fetch_cloud_sessions.py. No network: a fake fetch
stands in for the API. Run with:

    python3 -m unittest discover -s tests -p 'test_*.py' -v
"""
import http.client
import io
import json
import sys
import tempfile
import unittest
import urllib.request
from contextlib import redirect_stdout
from pathlib import Path
from typing import Any
from unittest import mock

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


def stream_of(path: str) -> str:
    endpoint = path.split("/")[4].split("?")[0]
    return endpoint + "-subagents" if "subagents=true" in path else endpoint


class StreamApi(FakeApi):
    """Answers each of a session's three streams from its own table: ``main`` (the session's own
    transcript), ``subagents`` and ``events``. A value is an HTTP status, or "empty" for a 200 with
    no events; a session missing from a table gets one event that names its stream."""

    def __init__(self, sessions: list[dict[str, Any]], main: dict[str, Any] | None = None,
                 subagents: dict[str, Any] | None = None, events: dict[str, Any] | None = None) -> None:
        super().__init__(sessions)
        self.tables = {"teleport-events": main or {}, "teleport-events-subagents": subagents or {},
                       "events": events or {}}

    def __call__(self, path: str) -> tuple[int, dict[str, str], bytes]:
        if path.startswith("v1/code/sessions?"):
            return super().__call__(path)
        self.calls.append(path)
        sid, stream = path.split("/")[3], stream_of(path)
        answer = self.tables[stream].get(sid)
        if answer == "empty":
            return 200, {}, b'{"data": []}'
        if isinstance(answer, int):
            return answer, {}, b""
        event = {"event_type": "system", "payload": {"type": "system", "subtype": "init", "cwd": "", "from": stream}}
        return 200, {}, json.dumps({"data": [event], "next_cursor": None}).encode()


def run(api: Any, state: Path, max_sessions: int = 10, day: str = "2026-12-20", **extra: Any) -> tuple[str, list[str]]:
    reports: list[str] = []
    status = fc.refresh(state, api, max_sessions=max_sessions, max_wait=1, sleep=lambda _s: None, report=reports.append,
                        day=lambda: day, **extra)
    return status, reports


def transcript(state: Path, sid: str) -> list[dict[str, Any]]:
    return [json.loads(line) for line in (state / "transcripts" / (sid + ".jsonl")).read_text().splitlines()]


def shape(rows: list[dict[str, Any]]) -> list[str]:
    """A transcript file as a list: ``layout``, then ``[name]`` per section marker and ``name`` per event."""
    out = []
    for row in rows:
        if row.get("type") == "fetch_layout":
            out.append("layout " + str(row.get("version")))
        elif row.get("type") == "fetch_source":
            out.append("[" + row["source"] + "]")
        else:
            out.append(row["from"])
    return out


class Streams(unittest.TestCase):
    def test_the_main_thread_the_subagents_and_the_event_stream_are_all_saved(self) -> None:
        api = StreamApi([session("cse_a", "t1")])
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            self.assertEqual(run(api, state), ("complete", []))
            self.assertEqual(shape(transcript(state, "cse_a")), [
                "layout 2", "[teleport-events]", "teleport-events", "[teleport-events-subagents]",
                "teleport-events-subagents", "[events]", "events"])
            self.assertEqual(json.loads((state / "fetched.json").read_text()), {"cse_a": "t1"})
        main = [c for c in api.calls if "teleport-events" in c and "subagents" not in c]
        self.assertEqual(len(main), 1, "the session's own transcript is asked for without subagents=true")

    def test_a_stream_the_api_does_not_serve_is_left_out(self) -> None:
        # Duet's own chat: both teleport streams answer 403, the event stream is served.
        api = StreamApi([session("cse_ccs", "t1", environment_kind="ccs")],
                        main={"cse_ccs": 403}, subagents={"cse_ccs": 403})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            self.assertEqual(run(api, state), ("complete", []))
            self.assertEqual(shape(transcript(state, "cse_ccs")), ["layout 2", "[events]", "events"])
            self.assertEqual(json.loads((state / "fetched.json").read_text()), {"cse_ccs": "t1"})

    def test_a_stream_with_no_events_has_no_section(self) -> None:
        # A session that started no subagent.
        api = StreamApi([session("cse_a", "t1")], subagents={"cse_a": "empty"}, events={"cse_a": 404})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            self.assertEqual(run(api, state), ("complete", []))
            self.assertEqual(shape(transcript(state, "cse_a")), ["layout 2", "[teleport-events]", "teleport-events"])

    def test_a_failure_on_any_stream_does_not_save_a_partial_transcript(self) -> None:
        for stream in ("main", "subagents", "events"):
            with self.subTest(stream=stream), tempfile.TemporaryDirectory() as tmp:
                api = StreamApi([session("cse_a", "t1")], **{stream: {"cse_a": 500}})
                state = Path(tmp)
                self.assertEqual(run(api, state), ("partial (errors)", ["cloud fetch: not fetched this run: http 500 1"]))
                self.assertFalse((state / "fetched.json").exists())
                self.assertFalse((state / "transcripts").exists())
                # Not marked unserved: the next run tries it again, whatever the retry spacing.
                self.assertFalse((state / "empty.json").exists())
                api.tables = {k: {} for k in api.tables}
                api.calls.clear()
                self.assertEqual(run(api, state, retry_unserved_every=4)[0], "complete")
                self.assertTrue((state / "transcripts" / "cse_a.jsonl").exists())

    def test_every_stream_unserved_is_not_marked_fetched_and_is_counted_by_status(self) -> None:
        ids = ("cse_x", "cse_y", "cse_z")
        api = StreamApi([session("cse_x", "t1"), session("cse_y", "t2"), session("cse_z", "t3")],
                        main=dict.fromkeys(ids, 403), subagents=dict.fromkeys(ids, 403),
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
        self.assertEqual(sum(stream_of(c) == "teleport-events" for c in api.calls if "/cse_" in c), 3)

    def test_the_count_is_reported_when_a_login_error_ends_the_run(self) -> None:
        api = StreamApi([session("cse_b", "t2"), session("cse_a", "t1")],
                        main={"cse_b": 403, "cse_a": 401}, subagents={"cse_b": 403}, events={"cse_b": 404})
        reports: list[str] = []
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(fc.LoginError):
            fc.refresh(Path(tmp), api, max_sessions=10, max_wait=1, sleep=lambda _s: None, report=reports.append)
        self.assertEqual(reports, ["cloud fetch: not fetched this run: http 404 1"])

    def test_no_events_from_any_stream_is_not_marked_fetched_and_goes_last(self) -> None:
        api = StreamApi([session("cse_new", "t1"), session("cse_none", "t2")],
                        main={"cse_new": 403, "cse_none": "empty"}, subagents={"cse_new": 403, "cse_none": "empty"},
                        events={"cse_new": 403, "cse_none": "empty"})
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
            # answers 403 on every endpoint stays in it.
            api.tables["teleport-events"]["cse_none"] = None
            run(api, state)
            self.assertEqual(json.loads((state / "empty.json").read_text()), {"cse_new": "t1"})
            self.assertEqual(json.loads((state / "fetched.json").read_text()), {"cse_none": "t2"})

    def test_unserved_sessions_go_last_and_do_not_keep_the_run_partial(self) -> None:
        # Two sessions no endpoint serves (no events; 403 then 404) and one that has events.
        api = StreamApi([session("cse_none", "t3"), session("cse_ok", "t2"), session("cse_gone", "t1")],
                        main={"cse_none": "empty", "cse_gone": 403}, subagents={"cse_none": "empty", "cse_gone": 403},
                        events={"cse_none": "empty", "cse_gone": 404})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            # First run: the newest, then the oldest, so the session with events (in between) waits.
            self.assertEqual(run(api, state, max_sessions=2)[0], "partial (more next run)")
            self.assertEqual(json.loads((state / "empty.json").read_text()), {"cse_none": "t3", "cse_gone": "t1"})
            # Second run: the never-fetched session comes first, and the unserved one
            # left over does not make the run partial.
            api.calls.clear()
            self.assertEqual(run(api, state, max_sessions=2)[0], "complete")
            tried = [c.split("/")[3] for c in api.calls if "teleport-events" in c]
            self.assertEqual(tried[0], "cse_ok")
            self.assertEqual(json.loads((state / "fetched.json").read_text()), {"cse_ok": "t2"})
            # A new updated_at makes an unserved session due again, ahead of the rest.
            api.sessions[0]["updated_at"] = "t4"
            api.tables["teleport-events"]["cse_none"] = None
            api.calls.clear()
            self.assertEqual(run(api, state, max_sessions=1)[0], "complete")
            self.assertEqual(json.loads((state / "fetched.json").read_text()), {"cse_ok": "t2", "cse_none": "t4"})
            self.assertEqual(json.loads((state / "empty.json").read_text()), {"cse_gone": "t1"})

    def test_a_transcript_saved_in_an_older_layout_is_refetched(self) -> None:
        # Earlier versions saved one stream only: nothing at all, the subagents' transcripts with no
        # marker, or the event stream after an events-fallback marker. None held the main thread.
        old = {"cse_empty": "", "cse_subagents": '{"type": "user", "isSidechain": true}\n',
               "cse_events": '{"source": "events-fallback", "type": "fetch_source"}\n{"type": "system"}\n'}
        current = fc.LAYOUT_MARKER + "\n" + fc.section_marker("events") + '\n{"type": "system"}\n'
        api = StreamApi([session(sid, "t1") for sid in (*old, "cse_current")])
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            (state / "transcripts").mkdir()
            for sid, text in {**old, "cse_current": current}.items():
                (state / "transcripts" / (sid + ".jsonl")).write_text(text)
            (state / "fetched.json").write_text(json.dumps(dict.fromkeys((*old, "cse_current"), "t1")))
            self.assertEqual(run(api, state), ("complete", []))
            for sid in old:
                self.assertEqual(shape(transcript(state, sid))[:2], ["layout 2", "[teleport-events]"], sid)
            self.assertEqual((state / "transcripts" / "cse_current.jsonl").read_text(), current)
        fetched_ids = {c.split("/")[3] for c in api.calls if not c.startswith("v1/code/sessions?")}
        self.assertEqual(fetched_ids, set(old))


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
            self.assertFalse(any("/cse_" in c for c in api.calls), api.calls)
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

    def test_a_response_cut_off_part_way_is_a_network_error(self) -> None:
        response = mock.MagicMock()
        response.__enter__.return_value.read.side_effect = http.client.IncompleteRead(b"{", 100)
        with mock.patch.object(urllib.request, "urlopen", return_value=response), self.assertRaises(fc.ApiError):
            fc.http_fetcher("https://example.com", "tok", "org")("v1/code/sessions")

    def test_main_refuses_a_plain_http_base(self) -> None:
        self.assertEqual(fc.main(["--state", "/nonexistent", "--api-base", "http://example.com"]), 2)


class Clock:
    """A fake monotonic clock that each transcript request moves on by ``step`` seconds."""

    def __init__(self, step: float) -> None:
        self.now = 0.0
        self.step = step

    def __call__(self) -> float:
        return self.now


class TimedApi(FakeApi):
    def __init__(self, sessions: list[dict[str, Any]], clock: Clock, throttle_transcripts: int = 0) -> None:
        super().__init__(sessions)
        self.clock = clock
        self.throttle_transcripts = throttle_transcripts

    def __call__(self, path: str) -> tuple[int, dict[str, str], bytes]:
        if not path.startswith("v1/code/sessions?"):
            self.clock.now += self.clock.step
            if self.throttle_transcripts:
                self.throttle_transcripts -= 1
                self.calls.append(path)
                return 429, {"Retry-After": "600"}, b""
        return super().__call__(path)


def fetched_ids(api: FakeApi) -> list[str]:
    """Session ids in the order their first transcript request went out."""
    out: list[str] = []
    for call in api.calls:
        if not call.startswith("v1/code/sessions?") and call.split("/")[3] not in out:
            out.append(call.split("/")[3])
    return out


class Budget(unittest.TestCase):
    """Issue 153: a run is bounded by time, reaches old sessions, and says when it keeps falling behind."""

    def test_a_run_stops_at_its_time_budget_and_keeps_what_it_fetched(self) -> None:
        clock = Clock(step=10)  # three stream requests a session: 30 s each
        api = TimedApi([session("cse_" + str(i), "t" + str(i)) for i in range(5)], clock)
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            status = fc.refresh(state, api, 0, 1, lambda _s: None, lambda _l: None, time_budget=65, clock=clock)
            self.assertEqual(status, "partial (time budget)")
            self.assertEqual(len(json.loads((state / "fetched.json").read_text())), 3)
            # The next run picks up the rest and ends complete.
            clock.now = 0
            self.assertEqual(fc.refresh(state, api, 0, 1, lambda _s: None, lambda _l: None, time_budget=65,
                                        clock=clock), "complete")
            self.assertEqual(len(json.loads((state / "fetched.json").read_text())), 5)

    def test_no_budget_and_no_cap_fetches_everything(self) -> None:
        api = FakeApi([session("cse_" + str(i), "t" + str(i)) for i in range(7)])
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(fc.refresh(Path(tmp), api, 0, 1, lambda _s: None), "complete")
            self.assertEqual(len(fetched_ids(api)), 7)

    def test_a_429_wait_never_runs_past_the_budget(self) -> None:
        clock = Clock(step=1)
        api = TimedApi([session("cse_a", "t1")], clock, throttle_transcripts=1)
        waits: list[float] = []

        def sleep(seconds: float) -> None:
            waits.append(seconds)
            clock.now += seconds

        with tempfile.TemporaryDirectory() as tmp:
            fc.refresh(Path(tmp), api, 0, 300, sleep, lambda _l: None, time_budget=100, clock=clock)
        self.assertEqual(waits, [99])  # Retry-After 600, max-wait 300, 99 s of budget left

    def test_due_sessions_alternate_newest_and_oldest(self) -> None:
        rows = [{"id": i} for i in "abcdef"]  # newest first
        self.assertEqual([r["id"] for r in fc.fetch_order(rows, set())], list("afbecd"))
        self.assertEqual([r["id"] for r in fc.fetch_order(rows, {"a", "f"})], list("becdaf"))
        self.assertEqual(fc.fetch_order([], set()), [])

    def test_an_old_session_is_reached_while_newer_ones_keep_arriving(self) -> None:
        # Each run can fetch 2; 3 new sessions arrive before every run, so the
        # backlog grows. Newest-first alone would never reach cse_old.
        api = FakeApi([session("cse_old", "t000")])
        reached = None
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            for week in range(1, 6):
                api.sessions = [session("cse_w%d_%d" % (week, k), "t%d%02d" % (week, k)) for k in range(3)] \
                    + api.sessions
                api.calls.clear()
                run(api, state, max_sessions=2)
                if "cse_old" in fetched_ids(api):
                    reached = week
                    break
        self.assertEqual(reached, 1)

    def test_partial_runs_in_a_row_are_counted_and_a_complete_run_resets_them(self) -> None:
        api = FakeApi([session("cse_a", "t1")])
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            statuses = []
            for week in range(3):
                api.sessions = [session("cse_n%d_%d" % (week, k), "t9%d%d" % (week, k)) for k in range(2)] \
                    + api.sessions
                statuses.append(run(api, state, max_sessions=1, day="2026-12-0%d" % (week + 1))[0])
            self.assertEqual(statuses, ["partial (more next run)", "partial (more next run), 2 runs in a row",
                                        "partial (more next run), 3 runs in a row"])
            self.assertEqual(fc.partial_streak(state), 3)
            self.assertEqual(run(api, state, max_sessions=0, day="2026-12-04")[0], "complete")
            self.assertEqual(fc.partial_streak(state), 0)

    def test_a_same_day_rerun_does_not_lengthen_the_streak(self) -> None:
        # A rerun on the day of a partial run (by hand, or a scheduler restart) leaves the streak alone.
        api = FakeApi([session("cse_" + str(i), "t" + str(i)) for i in range(9)])
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            statuses = [run(api, state, max_sessions=1, day=d)[0]
                        for d in ("2026-12-06", "2026-12-06", "2026-12-06", "2026-12-13")]
            self.assertEqual(statuses, ["partial (more next run)"] * 3 + ["partial (more next run), 2 runs in a row"])
            self.assertEqual(fc.partial_streak(state), 2)
            self.assertEqual(fc.run_number(state), 4)

    def test_unserved_sessions_are_retried_on_one_run_in_n(self) -> None:
        api = StreamApi([session("cse_none", "t2"), session("cse_ok", "t1")],
                        main={"cse_none": 403}, subagents={"cse_none": 403}, events={"cse_none": 403})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            tried = []
            for _ in range(5):
                api.calls.clear()
                self.assertEqual(run(api, state, retry_unserved_every=3)[0], "complete")
                tried.append("cse_none" in fetched_ids(api))
            # Run 0 tries it (never tried before); then runs 3 and 0 mod 3 only.
            self.assertEqual(tried, [True, False, False, True, False])
            # A new updated_at makes it due at once, whatever the run.
            api.sessions[0]["updated_at"] = "t9"
            api.calls.clear()
            run(api, state, retry_unserved_every=3)
            self.assertIn("cse_none", fetched_ids(api))

    def test_a_session_that_always_errors_stops_keeping_the_run_partial(self) -> None:
        api = StreamApi([session("cse_bad", "t2"), session("cse_ok", "t1")], main={"cse_bad": 500})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            statuses = [run(api, state, day="2026-12-0%d" % week)[0] for week in range(1, 5)]
            self.assertEqual(statuses, ["partial (errors)", "partial (errors), 2 runs in a row", "complete", "complete"])
            self.assertEqual(json.loads((state / "empty.json").read_text()), {"cse_bad": "t2"})
            # A new updated_at starts the count again.
            api.sessions[0]["updated_at"] = "t3"
            self.assertEqual(run(api, state, day="2026-12-05")[0], "partial (errors)")
            # Once it is served it leaves both ledgers.
            api.tables["teleport-events"] = {}
            self.assertEqual(run(api, state, day="2026-12-06")[0], "complete")
            self.assertEqual(json.loads((state / "errors.json").read_text()), {})
            self.assertEqual(json.loads((state / "empty.json").read_text()), {})

    def test_an_outage_of_every_transcript_keeps_the_run_partial(self) -> None:
        api = StreamApi([session("cse_a", "t2"), session("cse_b", "t1")], main={"cse_a": 500, "cse_b": 500})
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            statuses = [run(api, state, day="2026-12-0%d" % week)[0] for week in range(1, 6)]
            self.assertEqual(statuses[-1], "partial (errors), 5 runs in a row")
            self.assertFalse((state / "empty.json").exists())

    def test_one_answered_session_does_not_hide_an_outage(self) -> None:
        bad = ["cse_a", "cse_b", "cse_c"]
        api = StreamApi([session(i, "t1") for i in bad] + [session("cse_ok", "t1")], main={i: 500 for i in bad})
        with tempfile.TemporaryDirectory() as tmp:
            for week in range(1, 6):
                api.sessions[-1]["updated_at"] = "t%d" % week
                status = run(api, Path(tmp), day="2026-12-0%d" % week)[0]
            self.assertEqual(status, "partial (errors), 5 runs in a row")

    def test_same_day_reruns_do_not_set_a_session_aside(self) -> None:
        api = StreamApi([session("cse_bad", "t1")], main={"cse_bad": 500})
        with tempfile.TemporaryDirectory() as tmp:
            for _ in range(4):
                self.assertEqual(run(api, Path(tmp), day="2026-12-01")[0], "partial (errors)")

    def test_the_status_line_carries_no_session_count(self) -> None:
        api = FakeApi([session("cse_" + str(i), "t" + str(i)) for i in range(12)])
        with tempfile.TemporaryDirectory() as tmp:
            status = run(api, Path(tmp), max_sessions=5)[0]
        self.assertNotRegex(status.replace(" runs in a row", ""), r"\d")


class Main(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        (self.tmp / "c.json").write_text(json.dumps({"claudeAiOauth": {"accessToken": "tok"}}))
        (self.tmp / "a.json").write_text(json.dumps({"oauthAccount": {"organizationUuid": "org"}}))
        self.api = FakeApi([session("cse_a", "t1"), session("cse_b", "t2")])
        self.real = fc.http_fetcher, fc.utc_day
        self.day = "2026-12-01"
        fc.http_fetcher = lambda *_a, **_k: self.api  # type: ignore[assignment]
        fc.utc_day = lambda: self.day  # type: ignore[assignment]

    def tearDown(self) -> None:
        fc.http_fetcher, fc.utc_day = self.real  # type: ignore[assignment]

    def main(self, *extra: str) -> tuple[int, str]:
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = fc.main(["--state", str(self.tmp / "state"), "--credentials", str(self.tmp / "c.json"),
                          "--claude-json", str(self.tmp / "a.json"), *extra])
        return rc, buf.getvalue()

    def test_exit_4_once_the_fetch_has_been_partial_too_many_runs_in_a_row(self) -> None:
        codes = []
        for week in range(fc.PARTIAL_ALERT_RUNS):
            self.api.sessions = [session("cse_n%d" % week, "t9%d" % week)] + self.api.sessions
            self.day = "2026-12-0%d" % (week + 1)
            codes.append(self.main("--max-sessions", "1")[0])
        self.assertEqual(codes, [0] * (fc.PARTIAL_ALERT_RUNS - 1) + [4])
        rc, out = self.main()
        self.assertEqual((rc, out), (0, "cloud fetch: complete\n"))

    def test_a_login_that_keeps_failing_counts_toward_exit_4(self) -> None:
        self.api.sessions = []
        (self.tmp / "c.json").write_text("{}")
        codes = []
        for week in range(fc.PARTIAL_ALERT_RUNS):
            self.day = "2026-12-1%d" % week
            codes.append(self.main()[0])
        self.assertEqual(codes, [3] * (fc.PARTIAL_ALERT_RUNS - 1) + [4])

    def test_main_applies_the_time_budget(self) -> None:
        rc, out = self.main("--time-budget", "0")
        self.assertEqual((rc, out), (0, "cloud fetch: partial (time budget)\n"))

    def test_main_spaces_out_unserved_retries_by_default(self) -> None:
        unserved = StreamApi([session("cse_x", "t1")], main={"cse_x": 404}, subagents={"cse_x": 404},
                             events={"cse_x": 404})
        self.api = unserved
        tried = []
        for week in range(fc.DEFAULT_RETRY_UNSERVED_EVERY + 1):
            self.day = "2026-12-1%d" % week
            unserved.calls.clear()
            self.main()
            tried.append("cse_x" in fetched_ids(unserved))
        self.assertEqual(tried, [True] + [False] * (fc.DEFAULT_RETRY_UNSERVED_EVERY - 1) + [True])


if __name__ == "__main__":
    unittest.main()
